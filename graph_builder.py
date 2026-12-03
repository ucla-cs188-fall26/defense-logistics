"""
graph_builder.py
----------------
V1 graph builder: one report file in, one graph dict out.

Three LLM extractors (Scout, Receiver, Auditor) each read the same report and
return sites, transfers, and stock counts. Their outputs are merged by simple
majority vote: a site, edge, or claim is kept only if at least 2 of the 3
extractors produced it. No disagreement weights, no tabular parsing. The kept
claims then go through ORB's L1 check (orb/estimate.py), which uses
conservation to work out which claims don't add up.

Output shape (orb/estimate.py adapts it for orb/compile.py):
  {
    "nodes":  [{"id": "DEPOT"}, ...],
    "edges":  [{"id": "e0", "from": "DEPOT", "to": "BASE_A"}, ...],
    "claims": [{"id": "c0", "type": "node", "ref": "DEPOT", "value": 740.0,
                "source": "SGT Price", "weight": 1.0,
                "reports": 1,                 # separate reports that stated it
                "stock_kind": "opening"}, ...],   # node claims: opening | closing | other
    "dropped": [...],   # things only one extractor saw
    "conflicts": [{"id": "x0", "type": "edge", "ref": "e1", "values": [60.0, 58.0],
                   "sources": ["PFC Okafor", "SGT Dunn"], "spread": 2.0,
                   "claims": ["c5", "c6"]}, ...],  # kept claims that disagree on one thing
    "estimate": {"flagged": [...], "ambiguous": [...], "report": {...}, ...}
                        # L1 check: claims that can't be right vs. ties it can't settle
  }

Usage:
  python graph_builder.py tests/fixtures/example_report.txt -o graph.json
  python graph_builder.py --events a.txt b.txt    # NDJSON progress on stdout (the UI uses this)
  cd ui && npm run dev                            # upload reports in the browser and watch the build
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Callable, Literal, Optional

import anthropic
from dotenv import load_dotenv
from pydantic import BaseModel, ConfigDict

from orb.estimate import estimate, format_estimate

MODEL = "claude-opus-5"
MAJORITY = 2  # out of 3 extractors
STOCK_KINDS = ("opening", "closing", "other")


# ── what each extractor returns ──────────────────────────────────────────────

def _require_kind(schema: dict) -> None:
    # The model must always fill `kind`; the default only covers Stock(...) built in code.
    schema["properties"]["kind"].pop("default", None)
    schema.setdefault("required", []).append("kind")


class Stock(BaseModel):
    model_config = ConfigDict(json_schema_extra=_require_kind)

    site: str
    value: float
    reporter: str
    kind: Literal["opening", "closing", "other"] = "other"


class Transfer(BaseModel):
    from_site: str
    to_site: str
    value: float
    reporter: str


class Extraction(BaseModel):
    sites: list[str]
    stocks: list[Stock]
    transfers: list[Transfer]


# ── the three agents ─────────────────────────────────────────────────────────

SHARED_RULES = """
You are reading a raw logistics report and turning it into structured claims.

Rules:
- Site IDs are the uppercase codes written in the report (e.g. DEPOT, BASE_A, POST_1).
  Copy them exactly. Never invent or rename a site.
- Only include a site in `sites` if it reports a stock count or actually sends or
  receives a transfer in this report. A site that is merely mentioned (planned,
  cancelled, no movement) is NOT included.
- `stocks`: one entry each time someone states how much a site currently has on hand.
  Set `kind` to "opening" for the first count of the day at a site, taken before
  anything moved (opening count, morning count, start of day); "closing" for an
  end-of-day or closing count; "other" for any other on-hand count (e.g. on hand
  after a receipt).
- `transfers`: one entry each time someone states an amount that moved from one site
  to another. If the sender and the receiver each report the same shipment, that is
  TWO transfer entries (one per reporter), even if the numbers differ.
- `value` is the number as stated. Do not add, net, or correct numbers.
- `reporter` is a short label for who said it (a name or role from the report).
"""

AGENTS = {
    "scout": "You are the Scout. Sweep the whole report and list every site and every "
             "movement between sites. Be complete.",
    "receiver": "You are the Receiver. Focus on what each site says it has on hand and "
                "what it signed for on arrival. Report numbers exactly as counted.",
    "auditor": "You are the Auditor. Be strict: only extract a stock or transfer when the "
               "report states an explicit number for it. Ignore plans and hearsay.",
}


def run_agent(client: anthropic.Anthropic, name: str, report: str) -> Extraction:
    response = client.messages.parse(
        model=MODEL,
        max_tokens=16000,
        system=AGENTS[name] + "\n" + SHARED_RULES,
        messages=[{"role": "user", "content": f"<report>\n{report}\n</report>"}],
        output_format=Extraction,
    )
    if response.stop_reason == "refusal":
        raise RuntimeError(f"{name}: model refused ({response.stop_details})")
    return response.parsed_output


# ── majority merge ───────────────────────────────────────────────────────────

def _norm(site: str) -> str:
    return site.strip().upper().replace(" ", "_")


def merge(extractions: dict[str, Extraction]) -> dict:
    """Keep anything that at least MAJORITY extractors agree on exactly."""
    site_votes: Counter = Counter()
    claim_votes: Counter = Counter()      # key -> number of agents that produced it
    claim_sources: dict = {}              # key -> first reporter label seen
    claim_reports: dict = {}              # key -> [times each agent listed it]
    stock_kinds: dict = {}                # node key -> Counter of opening / closing / other

    for ext in extractions.values():
        seen_claims: Counter = Counter()  # key -> times this agent listed it (once per reporter)
        for s in set(_norm(x) for x in ext.sites):
            site_votes[s] += 1
        for st in ext.stocks:
            key = ("node", _norm(st.site), round(st.value, 2))
            seen_claims[key] += 1
            claim_sources.setdefault(key, st.reporter)
            stock_kinds.setdefault(key, Counter())[st.kind] += 1
        for tr in ext.transfers:
            key = ("edge", (_norm(tr.from_site), _norm(tr.to_site)), round(tr.value, 2))
            seen_claims[key] += 1
            claim_sources.setdefault(key, tr.reporter)
        for key, times in seen_claims.items():   # one vote per agent per claim
            claim_votes[key] += 1
            claim_reports.setdefault(key, []).append(times)

    nodes = sorted(s for s, n in site_votes.items() if n >= MAJORITY)
    kept = [k for k, n in claim_votes.items() if n >= MAJORITY]
    dropped = [k for k, n in claim_votes.items() if n < MAJORITY]
    dropped += [("site", s) for s, n in site_votes.items() if n < MAJORITY]

    # Edges come from the surviving transfer claims.
    edge_pairs = sorted({k[1] for k in kept if k[0] == "edge"})
    edge_id = {pair: f"e{i}" for i, pair in enumerate(edge_pairs)}
    edges = [{"id": edge_id[p], "from": p[0], "to": p[1]} for p in edge_pairs]

    claims = []
    for i, key in enumerate(sorted(kept, key=str)):
        kind, ref, value = key
        claim = {
            "id": f"c{i}",
            "type": kind,
            "ref": ref if kind == "node" else edge_id[ref],
            "value": value,
            "source": claim_sources[key],
            "weight": 1.0,
            "reports": _reports(claim_reports[key]),
        }
        if kind == "node":
            claim["stock_kind"] = _stock_kind(stock_kinds[key])
        claims.append(claim)

    graph = {
        "nodes": [{"id": n} for n in nodes],
        "edges": edges,
        "claims": claims,
        "dropped": [json.loads(json.dumps(d)) for d in dropped],
        "conflicts": find_conflicts(claims),
    }
    graph["estimate"] = l1_check(graph)
    return graph


def _reports(times: list[int]) -> int:
    """
    How many separate reports stated a claim (sender and receiver both saying
    80 is two). Each agent lists the claim once per reporter it found; take the
    lower median over the agents that kept it.
    """
    s = sorted(times)
    return s[(len(s) - 1) // 2]


def _stock_kind(votes: Counter) -> str:
    """Majority stock kind; a tie goes to "other", which assumes the least."""
    top = max(votes.values())
    winners = [k for k in STOCK_KINDS if votes.get(k) == top]
    return winners[0] if len(winners) == 1 else "other"


# ── L1 check ─────────────────────────────────────────────────────────────────

def l1_check(graph: dict) -> dict:
    """
    ORB's weighted-L1 estimate over the kept claims (see orb/estimate.py):
    `flagged` claims can't be right given the rest of the network, `ambiguous`
    groups are ties the reports can't settle. A solver failure is reported in
    the graph instead of failing the build.
    """
    try:
        return estimate(graph)
    except Exception as e:
        return {"error": f"{type(e).__name__}: {e}"}


# ── disagreements ────────────────────────────────────────────────────────────

def find_conflicts(claims: list[dict]) -> list[dict]:
    """
    Flag every node or edge that carries more than one distinct kept value.

    On an edge that is usually the sender and the receiver reporting different
    numbers for the same shipment (driver loaded 60, gate counted 58). On a node
    it is two different on-hand counts for one site, which may be a genuine
    disagreement or just an opening and a closing count -- the reader decides.
    `spread` is max - min, so it is the size of the discrepancy.
    """
    by_ref: dict[tuple, list[dict]] = {}
    for c in claims:
        by_ref.setdefault((c["type"], c["ref"]), []).append(c)

    conflicts = []
    for (kind, ref), group in sorted(by_ref.items(), key=lambda kv: (kv[0][0], kv[0][1])):
        values = [c["value"] for c in group]
        if len(set(values)) < 2:
            continue
        conflicts.append({
            "id": f"x{len(conflicts)}",
            "type": kind,
            "ref": ref,
            "values": values,
            "sources": [c["source"] for c in group],
            "spread": round(max(values) - min(values), 2),
            "claims": [c["id"] for c in group],
        })
    return conflicts


# ── entry point ──────────────────────────────────────────────────────────────

def build_graph_from_text(report: str, on_event: Optional[Callable[[dict], None]] = None) -> dict:
    """
    Run the three agents on `report` and merge. `on_event` (optional) receives
    progress dicts as things happen, so a UI can watch the build:
      {"event": "agent_start", "agent": name}
      {"event": "agent_done",  "agent": name, "extraction": {...}, "seconds": s}
      {"event": "agent_error", "agent": name, "error": "..."}
      {"event": "merged", "graph": {...}}
    """
    emit = on_event or (lambda e: None)
    load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"))
    client = anthropic.Anthropic()

    def timed(name):
        emit({"event": "agent_start", "agent": name})
        t0 = time.time()
        return name, run_agent(client, name, report), time.time() - t0

    extractions = {}
    with ThreadPoolExecutor(max_workers=len(AGENTS)) as pool:
        futures = {pool.submit(timed, name): name for name in AGENTS}
        for fut in as_completed(futures):
            try:
                name, ext, secs = fut.result()
            except Exception as e:            # one bad agent shouldn't kill the build
                emit({"event": "agent_error", "agent": futures[fut],
                      "error": f"{type(e).__name__}: {e}"})
                continue
            extractions[name] = ext
            emit({"event": "agent_done", "agent": name, "extraction": ext.model_dump(),
                  "seconds": round(secs, 1)})

    if not extractions:
        raise RuntimeError("all agents failed")

    graph = merge(extractions)
    graph["agents"] = {name: ext.model_dump() for name, ext in extractions.items()}
    emit({"event": "merged", "graph": graph})
    return graph


def read_reports(paths: list[str]) -> str:
    """One file is passed through as-is; several are concatenated with a header each."""
    if len(paths) == 1:
        with open(paths[0]) as f:
            return f.read()
    parts = []
    for p in paths:
        with open(p) as f:
            parts.append(f"=== {os.path.basename(p)} ===\n{f.read()}")
    return "\n\n".join(parts)


def build_graph(report_path: str) -> dict:
    return build_graph_from_text(read_reports([report_path]))


def main():
    ap = argparse.ArgumentParser(description="Build a supply graph from one or more report files.")
    ap.add_argument("report", nargs="+")
    ap.add_argument("-o", "--out", default="graph.json")
    ap.add_argument("--events", action="store_true",
                    help="stream progress as newline-delimited JSON on stdout instead of writing a file")
    args = ap.parse_args()

    report = read_reports(args.report)

    if args.events:
        def emit(ev: dict):
            sys.stdout.write(json.dumps(ev) + "\n")
            sys.stdout.flush()
        try:
            build_graph_from_text(report, on_event=emit)
        except Exception as e:
            emit({"event": "error", "error": f"{type(e).__name__}: {e}"})
            emit({"event": "done"})
            return 1
        emit({"event": "done"})
        return 0

    graph = build_graph_from_text(report)
    with open(args.out, "w") as f:
        json.dump(graph, f, indent=2)

    print(f"{len(graph['nodes'])} nodes, {len(graph['edges'])} edges, "
          f"{len(graph['claims'])} claims, {len(graph['dropped'])} dropped, "
          f"{len(graph['conflicts'])} conflicts, "
          f"{len(graph['estimate'].get('flagged', []))} flagged by L1 -> {args.out}")
    for n in graph["nodes"]:
        print(f"  node {n['id']}")
    for e in graph["edges"]:
        print(f"  edge {e['id']}: {e['from']} -> {e['to']}")
    for c in graph["claims"]:
        print(f"  claim {c['id']}: {c['type']:4s} {c['ref']:6s} = {c['value']:<8g} ({c['source']})")
    if graph["dropped"]:
        print("  dropped (no majority):")
        for d in graph["dropped"]:
            print(f"    {d}")
    if graph["conflicts"]:
        edge_label = {e["id"]: f"{e['from']}->{e['to']}" for e in graph["edges"]}
        print("  conflicts (reporters disagree):")
        for x in graph["conflicts"]:
            ref = edge_label.get(x["ref"], x["ref"])
            pairs = ", ".join(f"{v:g} ({s})" for v, s in zip(x["values"], x["sources"]))
            print(f"    {x['id']}: {x['type']:4s} {ref:16s} {pairs}  spread {x['spread']:g}")
    for line in format_estimate(graph, graph["estimate"]):
        print(line)


if __name__ == "__main__":
    sys.exit(main())

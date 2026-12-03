"""
orb/estimate.py
---------------
Run ORB's L1 check on a graph built by graph_builder.py.

graph_builder.merge() keeps every claim the extractors agree on. This module
asks which of those claims fit together under conservation and which do not:
it adapts the builder's graph to the schema in orb/compile.py, runs the
weighted-L1 solve from orb/run_graph.py, and maps the answer back onto the
builder's claim ids.

How a builder graph becomes an ORB graph
  - An opening count (stock claim with stock_kind == "opening") is a constant,
    not a claim: it becomes the site's initial stock (median if two reports give
    different openings, listed under opening_conflicts). As in ORB, a wrong
    opening count can't be flagged by the balance equation.
  - A site with no opening count gets initial = "unknown" (a free amount >= 0)
    instead of ORB's default of 0. Field reports rarely give every site's
    opening count, and assuming 0 would flag every honest on-hand count.
  - Every other stock count is a claim on the site's final quantity, and every
    transfer is a claim on the edge's total flow.
  - A claim the builder kept from n separate reports becomes n rows, the same
    as ORB's merge keeping each sender / receiver / file as its own row. Two
    reporters who agree outweigh one who doesn't.
  - Strict conservation (no sinks), so a real loss (dented cans refused at a
    gate) shows up as a flagged or ambiguous claim, which is where a
    coordinator should look anyway.

Threshold
  ORB flags |residual| > 5 because its synthetic claims carry noise with
  sigma = 1. Counts in a report are exact, so being off by one whole unit is a
  real discrepancy; the default here is 0.5.

Ties
  L1 can have several equally good answers. With two reporters and nothing
  else to break the tie (driver loaded 60, gate counted 58) the solver just
  picks one, which would blame a reporter at random. So each flag is checked
  again: is there an answer with the same total residual in which this claim
  is exactly right? If so it moves to `ambiguous`, grouped with the claims that
  answer blames instead (the answer closest to the first one, so unrelated
  ties are not pulled into the group).

estimate(graph, threshold=0.5) -> {
    "threshold": 0.5,
    "report":    identifiability summary from compile() (correctable_k, rank, ...),
    "nodes":     [{"id", "qty", "initial", "initial_known"}],
    "edges":     [{"id", "from", "to", "flow"}],
                 A quantity is None when the reports don't pin it down. When a tie
                 leaves it anywhere in a range, it is None and "<field>_range" gives
                 [low, high] over every equally good answer.
    "flagged":   [{"claim_id", "type", "ref", "value", "expected", "residual", "source"}],
    "ambiguous": [{"claims": [claim_id, ...]}],
    "status":    {claim_id: "ok" | "flagged" | "ambiguous" | "opening"},
    "opening_conflicts": {site: [values]},
}

    python -m orb.estimate graph.json [--threshold 0.5]    # re-check a saved graph
"""

from __future__ import annotations

import argparse
import json
import sys
from statistics import median

import numpy as np
from scipy.optimize import linprog

from .compile import compile as compile_graph
from .run_graph import _l1_solve, nonnegative_columns

THRESHOLD = 0.5   # counts are exact, so one whole unit off is a real discrepancy
_TOL = 1e-6       # relative slack when comparing two totals of weighted residuals
_SETTLED = 1e-3   # a range narrower than this is solver noise, not a tie


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def estimate(graph: dict, threshold: float = THRESHOLD) -> dict:
    """L1 estimate for a builder graph. See the module docstring for the output."""
    claims_by_id = {c["id"]: c for c in graph["claims"]}
    order = {c["id"]: i for i, c in enumerate(graph["claims"])}
    orb_graph, row_claim, opening_conflicts = to_orb_graph(graph)
    compiled = compile_graph(orb_graph)
    report = {k: (v.item() if isinstance(v, np.generic) else v)
              for k, v in compiled["report"].items()}

    status = {c["id"]: "opening" if _is_opening(c) else "ok" for c in graph["claims"]}
    out = {
        "threshold": threshold,
        "report": report,
        "nodes": [],
        "edges": [],
        "flagged": [],
        "ambiguous": [],
        "status": status,
        "opening_conflicts": opening_conflicts,
    }
    if not row_claim:                       # only opening counts: nothing to check
        out["nodes"] = [{"id": n["id"], "qty": None,
                         "initial": None if n["initial"] == "unknown" else n["initial"],
                         "initial_known": n["initial"] != "unknown"} for n in orb_graph["nodes"]]
        out["edges"] = [{**e, "flow": None} for e in orb_graph["edges"]]
        return out

    x_hat, residuals = _l1_solve(compiled)
    best = _cost(compiled, x_hat)

    # One residual per builder claim: all of a claim's rows read the same value.
    resid: dict[str, float] = {}
    for cid, r in zip(row_claim, residuals):
        resid.setdefault(cid, float(r))
    off = [cid for cid, r in resid.items() if abs(r) > threshold]

    flagged_ids: list[str] = []
    groups: list[list[str]] = []
    for cid in off:
        rows = [i for i, c in enumerate(row_claim) if c == cid]
        alt = _optimal_face(compiled, best, held_rows=rows, anchor=x_hat)
        if alt is None:                     # every equally good answer gets it wrong
            flagged_ids.append(cid)
            continue
        alt_res = compiled["y"] - compiled["H"] @ alt
        blamed = {row_claim[i] for i, r in enumerate(alt_res) if abs(r) > threshold}
        group = sorted({cid} | (blamed - set(off)), key=order.get)
        if group not in groups:
            groups.append(group)

    for cid in flagged_ids:
        c, r = claims_by_id[cid], resid[cid]
        out["flagged"].append({
            "claim_id": cid,
            "type": c["type"],
            "ref": c["ref"],
            "value": c["value"],
            "expected": _r(c["value"] - r),
            "residual": _r(r),
            "source": c.get("source", "?"),
        })
        status[cid] = "flagged"
    out["flagged"].sort(key=lambda f: abs(f["residual"]), reverse=True)

    for group in groups:
        out["ambiguous"].append({"claims": group})
        for cid in group:
            status[cid] = "ambiguous"

    # Report a quantity only if the claims and the balance pin it down, and as
    # a range if a tie leaves it open. With nothing off, the best answer fits
    # every claim, so a pinned quantity has exactly one value.
    idx = compiled["index"]
    M = np.vstack([compiled["H"], compiled["A_eq"]])

    def put(row: dict, field: str, key: str) -> None:
        col = idx[key]
        if not _pinned(M, report["rank"], col):
            row[field] = None
            return
        lo = hi = float(x_hat[col])
        if off:
            for sign in (1.0, -1.0):
                objective = np.zeros(len(x_hat))
                objective[col] = sign
                x = _optimal_face(compiled, best, objective=objective)
                if x is not None:
                    lo, hi = min(lo, float(x[col])), max(hi, float(x[col]))
        if hi - lo > _SETTLED:
            row[field] = None
            row[f"{field}_range"] = [_r(lo), _r(hi)]
        else:
            row[field] = _r(x_hat[col])

    for n in orb_graph["nodes"]:
        known = n["initial"] != "unknown"
        row = {"id": n["id"]}
        put(row, "qty", f"qty_{n['id']}")
        if known:
            row["initial"] = n["initial"]
        else:
            put(row, "initial", f"init_{n['id']}")
        row["initial_known"] = known
        out["nodes"].append(row)
    for e in orb_graph["edges"]:
        row = dict(e)
        put(row, "flow", f"flow_{e['id']}")
        out["edges"].append(row)
    return out


def to_orb_graph(graph: dict) -> tuple[dict, list[str], dict]:
    """
    Builder graph -> (ORB graph for compile(), the builder claim id behind each
    ORB claim row, {site: [distinct opening counts]} where openings disagree).
    """
    openings: dict[str, list[float]] = {}
    rows: list[dict] = []
    row_claim: list[str] = []
    for c in graph["claims"]:
        if _is_opening(c):
            openings.setdefault(c["ref"], []).append(float(c["value"]))
            continue
        for k in range(max(1, int(c.get("reports", 1)))):
            rows.append({
                "id": c["id"] if k == 0 else f"{c['id']}#{k}",
                "type": c["type"],
                "ref": c["ref"],
                "value": float(c["value"]),
                "source": c.get("source", "?"),
                "weight": float(c.get("weight", 1.0)),
            })
            row_claim.append(c["id"])

    # Every site an edge or a count touches gets a balance row, even one the
    # majority vote left out of `nodes`.
    site_ids = [n["id"] for n in graph["nodes"]]
    for e in graph["edges"]:
        site_ids += [e["from"], e["to"]]
    site_ids += [c["ref"] for c in graph["claims"] if c["type"] == "node"]

    nodes = []
    for site in dict.fromkeys(site_ids):
        vals = openings.get(site)
        nodes.append({"id": site, "sinks": "none",
                      "initial": float(median(vals)) if vals else "unknown"})

    conflicts = {s: sorted(set(v)) for s, v in openings.items() if len(set(v)) > 1}
    edges = [{"id": e["id"], "from": e["from"], "to": e["to"]} for e in graph["edges"]]
    return {"nodes": nodes, "edges": edges, "claims": rows}, row_claim, conflicts


def format_estimate(graph: dict, est: dict) -> list[str]:
    """Readable lines for a terminal (graph_builder.py and the CLI below)."""
    if "error" in est:
        return [f"  L1 check failed: {est['error']}"]

    edge_label = {e["id"]: f"{e['from']}->{e['to']}" for e in graph["edges"]}
    claims = {c["id"]: c for c in graph["claims"]}

    def show(cid: str) -> str:
        c = claims[cid]
        ref = edge_label.get(c["ref"], c["ref"])
        return f"{cid}: {c['type']} {ref} = {c['value']:g} ({c.get('source', '?')})"

    rep = est["report"]
    k = rep["correctable_k"]
    guarantee = (f"survives any {k} wrong report{'s' if k > 1 else ''}" if k
                 else "no worst-case guarantee on this graph")
    lines = [
        f"  L1 check (conservation; flagged if off by more than {est['threshold']:g}):",
        f"    correctable k = {k} ({guarantee}), rank {rep['rank']}/{rep['n_vars']}"
        + ("" if rep["identifiable"] else ", some quantities not pinned down"),
    ]
    for f in est["flagged"]:
        lines.append(f"    flagged     {show(f['claim_id'])}, the network says {f['expected']:g}")
    for g in est["ambiguous"]:
        lines.append("    can't tell  " + "  |  ".join(show(cid) for cid in g["claims"]))
    for site, vals in est["opening_conflicts"].items():
        lines.append(f"    opening counts disagree at {site}: "
                     + ", ".join(f"{v:g}" for v in vals) + " (median used)")
    if not est["flagged"] and not est["ambiguous"]:
        lines.append("    every claim fits")
    return lines


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _is_opening(claim: dict) -> bool:
    return claim["type"] == "node" and claim.get("stock_kind") == "opening"


def _cost(compiled: dict, x: np.ndarray) -> float:
    """The L1 objective at x: weighted absolute residuals plus sink penalties."""
    r = compiled["y"] - compiled["H"] @ x
    return float(compiled["w"] @ np.abs(r) + compiled["w_sink"] @ x)


def _optimal_face(compiled: dict, best: float, objective: np.ndarray | None = None,
                  held_rows: list[int] = (), anchor: np.ndarray | None = None) -> np.ndarray | None:
    """
    Search the answers that are as good as the L1 optimum (total weighted
    residual <= best). Returns the state x of the one found, or None if there
    is none (or the solver gives up).

      held_rows   claim rows that must match exactly in the answer
      anchor      return the answer closest to this state (L1 distance), so
                  ties elsewhere in the network stay as they were
      objective   otherwise, minimise objective @ x (used for ranges)

    Variables [x (n), t (m), d (n)], with d >= |x - anchor| only when anchored:
      |y - H x| <= t,  t[held_rows] = 0,  w @ t + w_sink @ x <= best,
      A_eq x = b_eq,  sink / init cols >= 0
    """
    H, y, w, w_sink = compiled["H"], compiled["y"], compiled["w"], compiled["w_sink"]
    A_eq, b_eq = compiled["A_eq"], compiled["b_eq"]
    m, n = H.shape
    k = n if anchor is not None else 0          # d variables
    I_m, Z_mk = np.eye(m), np.zeros((m, k))

    A_ub = [
        np.hstack([H, -I_m, Z_mk]),
        np.hstack([-H, -I_m, Z_mk]),
        np.concatenate([w_sink, w, np.zeros(k)])[None, :],
    ]
    b_ub = [y, -y, [best + _TOL * max(1.0, abs(best))]]
    if anchor is not None:
        I_n, Z_nm = np.eye(n), np.zeros((n, m))
        A_ub += [np.hstack([I_n, Z_nm, -I_n]), np.hstack([-I_n, Z_nm, -I_n])]
        b_ub += [anchor, -anchor]
        c = np.concatenate([np.zeros(n + m), np.ones(n)])
    else:
        c = np.concatenate([objective, np.zeros(m)])

    nonneg, held = nonnegative_columns(compiled["index"]), set(held_rows)
    bounds = ([(0.0, None) if j in nonneg else (None, None) for j in range(n)]
              + [(0.0, 0.0) if i in held else (0.0, None) for i in range(m)]
              + [(0.0, None)] * k)

    result = linprog(c, A_ub=np.vstack(A_ub), b_ub=np.concatenate(b_ub),
                     A_eq=np.hstack([A_eq, np.zeros((A_eq.shape[0], m + k))]), b_eq=b_eq,
                     bounds=bounds, method="highs")
    # Infeasible means no equally good answer satisfies `held_rows`. Any other
    # failure also returns None, so a flag stands rather than being guessed away.
    return result.x[:n] if result.status == 0 else None


def _pinned(M: np.ndarray, rank: int, col: int) -> bool:
    """True if column `col` of the state is fixed by the rows of M."""
    e = np.zeros((1, M.shape[1]))
    e[0, col] = 1.0
    return int(np.linalg.matrix_rank(np.vstack([M, e]))) == rank


def _r(v) -> float:
    return round(float(v), 4)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Run the L1 check on a graph.json from graph_builder.py.")
    ap.add_argument("graph")
    ap.add_argument("--threshold", type=float, default=THRESHOLD,
                    help=f"flag claims off by more than this (default {THRESHOLD})")
    ap.add_argument("--json", action="store_true", help="print the estimate as JSON")
    args = ap.parse_args(argv)

    with open(args.graph) as fh:
        graph = json.load(fh)
    est = estimate(graph, threshold=args.threshold)
    if args.json:
        print(json.dumps(est, indent=2))
    else:
        print("\n".join(format_estimate(graph, est)))
    return 0


if __name__ == "__main__":
    sys.exit(main())

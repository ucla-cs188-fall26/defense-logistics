"""
Offline tests for the L1 check that runs after the majority merge
(orb/estimate.py, called from graph_builder.merge). No API key needed: the
extractions are built by hand, mirroring the demo fixtures.
"""

import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

import graph_builder  # noqa: E402
from graph_builder import Extraction, Stock, Transfer, merge  # noqa: E402
from orb.estimate import estimate  # noqa: E402

O, C, X = "opening", "closing", "other"


def _ext(stocks=(), transfers=()):
    sites = {s for s, *_ in stocks} | {f for f, *_ in transfers} | {t for _, t, *_ in transfers}
    return Extraction(
        sites=sorted(sites),
        stocks=[Stock(site=s, value=v, reporter=r, kind=k) for s, v, r, k in stocks],
        transfers=[Transfer(from_site=f, to_site=t, value=v, reporter=r) for f, t, v, r in transfers],
    )


def _merge_same(ext):
    return merge({"scout": ext, "receiver": ext, "auditor": ext})


def _claim(graph, ref_from_to_or_site, value):
    """The kept claim on a site (str) or an edge ((from, to)) with this value."""
    if isinstance(ref_from_to_or_site, tuple):
        eid = {(e["from"], e["to"]): e["id"] for e in graph["edges"]}[ref_from_to_or_site]
        matches = [c for c in graph["claims"] if c["type"] == "edge" and c["ref"] == eid]
    else:
        matches = [c for c in graph["claims"] if c["type"] == "node" and c["ref"] == ref_from_to_or_site]
    return next(c for c in matches if c["value"] == value)


def _edge(est, frm, to):
    return next(e for e in est["edges"] if (e["from"], e["to"]) == (frm, to))


def _node(est, site):
    return next(n for n in est["nodes"] if n["id"] == site)


def _medical_day(closing=120):
    """three_channels: dispatch log + driver manifests + receiving SITREP."""
    return _ext(
        stocks=[("DEPOT", 300, "SFC Ortega", O), ("DEPOT", closing, "SFC Ortega", C),
                ("BASE_A", 140, "SGT Pham", X), ("BASE_B", 105, "CPL Okoro", X),
                ("BASE_C", 72, "SSG Reyes", X), ("POST_1", 55, "SITREP", X),
                ("POST_2", 44, "SITREP", X), ("POST_3", 30, "SITREP", X)],
        transfers=[("DEPOT", "BASE_A", 80, "SFC Ortega"), ("DEPOT", "BASE_A", 80, "SGT Pham"),
                   ("DEPOT", "BASE_B", 60, "SFC Ortega"), ("DEPOT", "BASE_B", 60, "CPL Okoro"),
                   ("DEPOT", "BASE_C", 40, "SFC Ortega"), ("DEPOT", "BASE_C", 40, "SPC Grant"),
                   ("DEPOT", "BASE_C", 38, "SPC Grant"), ("DEPOT", "BASE_C", 38, "SSG Reyes"),
                   ("BASE_A", "POST_1", 25, "SFC Ortega"), ("BASE_A", "POST_1", 25, "SGT Pham"),
                   ("BASE_A", "POST_2", 20, "SFC Ortega"), ("BASE_A", "POST_2", 20, "SGT Pham"),
                   ("BASE_B", "POST_3", 15, "SFC Ortega"), ("BASE_B", "POST_3", 15, "CPL Okoro")],
    )


def test_medical_day_flags_the_short_receipt():
    """DEPOT opened at 300 and closed at 120 after sending 80 and 60, so 40 left for
    BASE_C. Two reports say 40, two say 38; the depot's books break the tie."""
    graph = _merge_same(_medical_day())
    est = graph["estimate"]
    short = _claim(graph, ("DEPOT", "BASE_C"), 38)

    assert [f["claim_id"] for f in est["flagged"]] == [short["id"]]
    f = est["flagged"][0]
    assert f["expected"] == 40 and f["residual"] == -2
    assert est["ambiguous"] == []
    assert _edge(est, "DEPOT", "BASE_C")["flow"] == 40
    assert _node(est, "DEPOT")["qty"] == 120
    assert est["status"][_claim(graph, "DEPOT", 300)["id"]] == "opening"


def test_sender_receiver_split_is_a_tie_not_a_flag():
    """Driver says 60 left DEPOT, the gate at BASE_B counted 58, nothing else
    to go on: the check must not pick a side."""
    graph = _merge_same(_ext(
        stocks=[("DEPOT", 740, "SGT Price", O), ("BASE_B", 100, "BASE_B CO", X)],
        transfers=[("DEPOT", "BASE_B", 60, "PFC Okafor"), ("DEPOT", "BASE_B", 58, "SGT Dunn")],
    ))
    est = graph["estimate"]
    pair = sorted([_claim(graph, ("DEPOT", "BASE_B"), 60)["id"], _claim(graph, ("DEPOT", "BASE_B"), 58)["id"]])

    assert est["flagged"] == []
    assert [sorted(g["claims"]) for g in est["ambiguous"]] == [pair]
    edge = _edge(est, "DEPOT", "BASE_B")
    assert edge["flow"] is None and edge["flow_range"] == [58, 60]
    assert all(est["status"][cid] == "ambiguous" for cid in pair)


def test_unrelated_ties_stay_separate():
    """ammo_report: three disagreements in different places give three groups."""
    graph = _merge_same(_ext(
        stocks=[("DEPOT", 1200, "SSG Whitaker", O), ("BASE_A", 410, "BASE_A CO", X),
                ("BASE_B", 290, "BASE_B CO", X), ("POST_1", 118, "SGT Bell", X),
                ("POST_1", 120, "PFC Adeyemi", X), ("POST_2", 95, "POST_2", X)],
        transfers=[("DEPOT", "BASE_A", 200, "SPC Grant"), ("DEPOT", "BASE_A", 196, "SGT Toro"),
                   ("DEPOT", "BASE_B", 150, "PFC Mbeki"), ("DEPOT", "BASE_B", 150, "CPL Haines"),
                   ("BASE_A", "POST_1", 60, "BASE_A dispatch"), ("BASE_A", "POST_1", 60, "SGT Bell"),
                   ("BASE_A", "POST_2", 50, "BASE_A dispatch"), ("BASE_A", "POST_2", 48, "POST_2")],
    ))
    est = graph["estimate"]
    by_id = {c["id"]: c for c in graph["claims"]}

    assert est["flagged"] == []
    assert len(est["ambiguous"]) == 3
    for group in est["ambiguous"]:
        refs = {(by_id[cid]["type"], by_id[cid]["ref"]) for cid in group["claims"]}
        assert len(group["claims"]) == 2 and len(refs) == 1
    assert _node(est, "DEPOT")["qty_range"] == [850, 854]


def test_two_reports_outweigh_one_bad_closing_count():
    """two_channels with DEPOT's closing count mistyped as 455 (620 - 90 - 70 = 460).
    Sender and receiver both back each convoy, so the closing count is the one out."""
    ext = _ext(
        stocks=[("DEPOT", 620, "SSG Alvarez", O), ("DEPOT", 455, "SSG Alvarez", C),
                ("BASE_A", 210, "1LT Moreno", X), ("BASE_B", 150, "SFC Oduya", X)],
        transfers=[("DEPOT", "BASE_A", 90, "DEPOT dispatch"), ("DEPOT", "BASE_A", 90, "1LT Moreno"),
                   ("DEPOT", "BASE_B", 70, "DEPOT dispatch"), ("DEPOT", "BASE_B", 70, "SFC Oduya")],
    )
    graph = _merge_same(ext)
    est = graph["estimate"]
    closing = _claim(graph, "DEPOT", 455)

    assert _claim(graph, ("DEPOT", "BASE_A"), 90)["reports"] == 2
    assert [f["claim_id"] for f in est["flagged"]] == [closing["id"]]
    assert est["flagged"][0]["expected"] == 460
    assert est["ambiguous"] == []


def test_stock_cannot_start_negative():
    """BASE_C signed for 50 (twice reported) but says it holds 10 and sent nothing.
    Its unreported opening stock would have to be -40, so the count is flagged."""
    graph = _merge_same(_ext(
        stocks=[("DEPOT", 500, "DEPOT", O), ("BASE_C", 10, "BASE_C", X)],
        transfers=[("DEPOT", "BASE_C", 50, "driver"), ("DEPOT", "BASE_C", 50, "BASE_C gate")],
    ))
    est = graph["estimate"]
    assert [f["claim_id"] for f in est["flagged"]] == [_claim(graph, "BASE_C", 10)["id"]]
    assert est["flagged"][0]["expected"] == 50
    assert _node(est, "BASE_C")["initial"] == 0


def test_site_with_no_count_is_not_pinned_down():
    """Nobody reports BASE_C's stock or opening count: its quantity is unknown, not 0."""
    graph = _merge_same(_ext(
        stocks=[("DEPOT", 500, "DEPOT", O)],
        transfers=[("DEPOT", "BASE_C", 50, "driver"), ("DEPOT", "BASE_C", 50, "gate")],
    ))
    est = graph["estimate"]
    assert _node(est, "BASE_C")["qty"] is None
    assert _node(est, "DEPOT")["qty"] == 450
    assert est["report"]["identifiable"] is False


def test_conflicting_openings_use_the_median_and_are_reported():
    graph = _merge_same(_ext(
        stocks=[("DEPOT", 600, "SSG Alvarez", O), ("DEPOT", 620, "SFC Oduya", O),
                ("DEPOT", 450, "SSG Alvarez", C)],
        transfers=[("DEPOT", "BASE_A", 160, "dispatch"), ("DEPOT", "BASE_A", 160, "1LT Moreno")],
    ))
    est = graph["estimate"]
    assert est["opening_conflicts"] == {"DEPOT": [600, 620]}
    assert _node(est, "DEPOT")["initial"] == 610 and _node(est, "DEPOT")["initial_known"]
    assert est["flagged"] == []     # 610 - 160 = 450


def test_merge_records_reports_and_stock_kind():
    """reports = lower median of how often each agent listed the claim;
    a stock-kind tie falls back to "other"."""
    a = _ext(stocks=[("DEPOT", 300, "x", O)],
             transfers=[("DEPOT", "BASE_A", 80, "s"), ("DEPOT", "BASE_A", 80, "r")])
    b = _ext(stocks=[("DEPOT", 300, "x", X)],
             transfers=[("DEPOT", "BASE_A", 80, "s"), ("DEPOT", "BASE_A", 80, "r")])
    c = _ext(stocks=[("DEPOT", 300, "x", O)], transfers=[("DEPOT", "BASE_A", 80, "s")])

    graph = merge({"scout": a, "receiver": b, "auditor": c})
    assert _claim(graph, ("DEPOT", "BASE_A"), 80)["reports"] == 2
    assert _claim(graph, "DEPOT", 300)["stock_kind"] == "opening"

    graph = merge({"scout": a, "receiver": b})
    assert _claim(graph, ("DEPOT", "BASE_A"), 80)["reports"] == 2
    assert _claim(graph, "DEPOT", 300)["stock_kind"] == "other"


def test_graph_with_estimate_is_json(monkeypatch):
    """--events streams the merged graph as JSON, estimate included, and a
    failing L1 pass is reported in the graph instead of failing the build."""
    graph = _merge_same(_medical_day())
    json.dumps(graph)

    def boom(_graph):
        raise RuntimeError("solver exploded")

    monkeypatch.setattr(graph_builder, "estimate", boom)
    graph = _merge_same(_medical_day())
    assert graph["estimate"] == {"error": "RuntimeError: solver exploded"}
    assert graph["claims"] and graph["conflicts"] is not None


def test_estimate_threshold_is_adjustable():
    graph = _merge_same(_medical_day())
    assert estimate(graph, threshold=5.0)["flagged"] == []   # ORB's synthetic-noise setting

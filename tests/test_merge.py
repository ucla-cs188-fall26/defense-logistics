"""
Offline tests for the majority merge and the conflict pass. No API key needed:
the three extractions are built by hand instead of asked of the model.
"""

import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from graph_builder import Extraction, Stock, Transfer, find_conflicts, merge  # noqa: E402


def _ext(sites, stocks=(), transfers=()):
    return Extraction(
        sites=list(sites),
        stocks=[Stock(site=s, value=v, reporter=r) for s, v, r in stocks],
        transfers=[Transfer(from_site=f, to_site=t, value=v, reporter=r) for f, t, v, r in transfers],
    )


def _three_agents_agree():
    """Driver says 60 left DEPOT, the gate at BASE_B counted 58. Everyone saw both."""
    ext = _ext(
        ["DEPOT", "BASE_B"],
        stocks=[("DEPOT", 740, "SGT Price"), ("BASE_B", 100, "BASE_B CO")],
        transfers=[("DEPOT", "BASE_B", 60, "PFC Okafor"), ("DEPOT", "BASE_B", 58, "SGT Dunn")],
    )
    return {"scout": ext, "receiver": ext, "auditor": ext}


def test_sender_receiver_disagreement_is_flagged():
    graph = merge(_three_agents_agree())

    assert [e["id"] for e in graph["edges"]] == ["e0"]
    assert len(graph["conflicts"]) == 1
    x = graph["conflicts"][0]
    assert x["type"] == "edge" and x["ref"] == "e0"
    assert sorted(x["values"]) == [58, 60]
    assert set(x["sources"]) == {"PFC Okafor", "SGT Dunn"}
    assert x["spread"] == 2
    # every claim id listed in the conflict is a real kept claim
    ids = {c["id"] for c in graph["claims"]}
    assert set(x["claims"]) <= ids


def test_agreeing_reporters_produce_no_conflict():
    ext = _ext(
        ["DEPOT", "BASE_A"],
        stocks=[("BASE_A", 185, "BASE_A CO")],
        transfers=[("DEPOT", "BASE_A", 80, "CPL Ruiz"), ("DEPOT", "BASE_A", 80, "SPC Lee")],
    )
    graph = merge({"scout": ext, "receiver": ext, "auditor": ext})
    assert graph["conflicts"] == []


def test_two_stock_counts_for_one_site_is_a_node_conflict():
    ext = _ext(["DEPOT"], stocks=[("DEPOT", 620, "SSG Alvarez"), ("DEPOT", 460, "SSG Alvarez")])
    graph = merge({"scout": ext, "receiver": ext, "auditor": ext})
    assert len(graph["conflicts"]) == 1
    x = graph["conflicts"][0]
    assert x["type"] == "node" and x["ref"] == "DEPOT" and x["spread"] == 160


def test_dropped_values_do_not_count_as_conflicts():
    """A value only one agent saw is dropped, so it cannot disagree with the kept one."""
    base = _ext(["DEPOT", "BASE_A"], transfers=[("DEPOT", "BASE_A", 80, "CPL Ruiz")])
    odd = _ext(["DEPOT", "BASE_A"], transfers=[("DEPOT", "BASE_A", 85, "CPL Ruiz")])
    graph = merge({"scout": base, "receiver": base, "auditor": odd})
    assert graph["conflicts"] == []
    assert ["edge", ["DEPOT", "BASE_A"], 85] in graph["dropped"]


def test_find_conflicts_orders_by_type_then_ref():
    claims = [
        {"id": "c0", "type": "node", "ref": "DEPOT", "value": 1.0, "source": "a"},
        {"id": "c1", "type": "node", "ref": "DEPOT", "value": 2.0, "source": "b"},
        {"id": "c2", "type": "edge", "ref": "e0", "value": 5.0, "source": "c"},
        {"id": "c3", "type": "edge", "ref": "e0", "value": 7.5, "source": "d"},
    ]
    out = find_conflicts(claims)
    assert [x["id"] for x in out] == ["x0", "x1"]
    assert [(x["type"], x["ref"], x["spread"]) for x in out] == [("edge", "e0", 2.5), ("node", "DEPOT", 1.0)]

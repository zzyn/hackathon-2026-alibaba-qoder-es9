from backend.agent.state import Evidence, Session


def test_refine_only_changes_distance():
    s = Session("t")
    f1, d1 = s.merge_filters({"dist_ly_max": 120, "rade_min": 0.8, "rade_max": 1.5}, refine=False)
    assert d1 == {}
    s.active_filters = f1
    f2, d2 = s.merge_filters({"dist_ly_max": 50}, refine=True)
    assert f2 == {"dist_ly_max": 50, "rade_min": 0.8, "rade_max": 1.5, "sort_by": "distance"}
    assert d2 == {"dist_ly_max": [120, 50]}


def test_refine_adds_sort():
    s = Session("t")
    s.active_filters, _ = s.merge_filters({"dist_ly_max": 120, "rade_min": 0.8, "rade_max": 1.5}, refine=False)
    f, d = s.merge_filters({"dist_ly_max": 50, "sort_by": "eqt_near_earth"}, refine=True)
    assert d == {"dist_ly_max": [120, 50], "sort_by": ["distance", "eqt_near_earth"]}
    assert f["rade_min"] == 0.8


def test_non_refine_replaces():
    s = Session("t")
    s.active_filters = {"dist_ly_max": 120, "rade_min": 0.8, "rade_max": 1.5, "sort_by": "distance"}
    f, d = s.merge_filters({"dist_ly_max": 30}, refine=False)
    assert f == {"dist_ly_max": 30, "sort_by": "distance"}
    assert set(d) == {"dist_ly_max", "rade_min", "rade_max"}


def test_target_switch_clears_bound_evidence():
    s = Session("t")
    s.set_target({"pl_name": "TRAPPIST-1 e"})
    s.evidence = [
        Evidence("ev_0001", "search_targets", None, "", 3, "", []),
        Evidence("ev_0002", "search_alerts", "TRAPPIST-1 e", "", 4, "", []),
    ]
    s.drafts["d1"] = {}
    assert s.set_target({"pl_name": "TRAPPIST-1 e"}) is False
    assert len(s.evidence) == 2
    assert s.set_target({"pl_name": "TOI-700 d"}) is True
    assert [e.evidence_id for e in s.evidence] == ["ev_0001"]
    assert s.drafts == {}

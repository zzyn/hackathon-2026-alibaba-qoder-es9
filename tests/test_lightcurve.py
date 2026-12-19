import pytest

from backend.agent.state import Session
from backend.es.client import es
from backend.tools.lightcurve import analyze_lightcurve, episodes


def pt(t, dev):
    return {"@timestamp": t, "flux": 1.0, "dev": dev}


def test_episode_grouping():
    pts = [pt("2017-01-01T00:00:00Z", 6), pt("2017-01-01T00:30:00Z", 9), pt("2017-01-01T01:00:00Z", 7),
           pt("2017-01-01T05:00:00Z", 8),   # gap 4 h > max(3×29.4 min, 1 h) → new episode
           pt("2017-01-01T05:30:00Z", -6)]  # direction change → new episode
    eps = episodes(pts, 29.4)
    assert [(e["n_points"], e["direction"], e["peak_dev_mad"]) for e in eps] == [(3, "增亮", 9), (1, "增亮", 8), (1, "变暗", -6)]
    assert eps[0]["duration_h"] == 1.0 and eps[0]["peak_time"] == "2017-01-01T00:30:00Z"


def test_sparse_sampling_uses_one_day_gap():
    eps = episodes([pt("2019-01-01T00:00:00Z", 6), pt("2019-01-01T20:00:00Z", 6), pt("2019-01-03T00:00:00Z", 6)], None)
    assert [e["n_points"] for e in eps] == [2, 1]


@pytest.mark.skipif(not es().ping() or not es().indices.exists(index="lightcurves"), reason="ES/lightcurves missing")
def test_trappist_and_no_data():
    r = analyze_lightcurve(Session("t"), {"target": "TRAPPIST-1 e"})
    k2 = next(s for s in r.extra["sectors"] if s["sector"] == "K2-C12")
    assert r.status == "ok" and k2["n_quality0"] == 3090 and k2["outlier_points"] == 47
    assert r.hits[0]["peak_dev_mad"] > 100 and r.hits[0]["direction"] == "增亮"
    assert "统计异常候选" in r.extra["label"]
    ztf = [s for s in r.extra["sectors"] if s["sector"].startswith("ZTF")]
    assert ztf and all("稀疏采样" in s["sampling_note"] for s in ztf)
    e = analyze_lightcurve(Session("t"), {"target": "TOI-700 d"})
    assert e.status == "empty" and "没有该目标的光变数据" in e.searched

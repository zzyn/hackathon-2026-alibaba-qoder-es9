"""Print doc counts and sample queries for every index (需求 8.7).  python -m ingest.verify"""
from backend.agent.state import Session
from backend.config import DS_ALERTS, DS_PROPOSALS, DS_TRACE, IDX_EXOPLANETS, IDX_LIGHTCURVES, IDX_PAPERS
from backend.es.client import es
from backend.tools.alerts import search_alerts
from backend.tools.targets import search_targets


def count(idx):
    try:
        return es().count(index=idx)["count"]
    except Exception as e:
        return f"n/a ({type(e).__name__})"


def main():
    print(f"ES {es().info()['version']['number']}  license={es().license.get()['license']['type']}")
    for idx in (IDX_EXOPLANETS, IDX_PAPERS, IDX_LIGHTCURVES, DS_ALERTS, DS_PROPOSALS, DS_TRACE):
        print(f"  {idx:38s} {count(idx)}")
    for idx in (DS_ALERTS, DS_PROPOSALS, DS_TRACE):
        try:
            s = es().indices.get_data_stream(name=idx)["data_streams"][0]
            print(f"  {idx}: index_mode={s.get('index_mode')}")
        except Exception:
            pass
    for name in ("TRAPPIST-1 e", "TOI-700 d"):
        d = es().search(index=IDX_EXOPLANETS, query={"term": {"pl_name_norm": name.lower().replace(' ', '').replace('-', '')}})
        s = d["hits"]["hits"][0]["_source"]
        print(f"  {name}: dist_ly={s['dist_ly']} pl_rade={s['pl_rade']} pl_eqt={s['pl_eqt']}")
    s = Session("verify")
    r1 = search_targets(s, {"refine": False, "dist_ly_max": 120, "rade_min": 0.8, "rade_max": 1.5, "size": 25})
    r2 = search_targets(s, {"refine": True, "dist_ly_max": 50, "size": 25})
    print(f"  search_targets 120ly: total={r1.total} excluded_missing={r1.extra['excluded_missing']}")
    print(f"  search_targets  50ly: total={r2.total} diff={r2.extra['filter_diff']}  names={[h['pl_name'] for h in r2.hits]}")
    print(f"  subset check: {set(h['pl_name'] for h in r2.hits) <= set(h['pl_name'] for h in r1.hits) or r1.total > 25}")
    for name in ("TRAPPIST-1 e", "TOI-700 d"):
        r = search_alerts(s, {"target": name})
        print(f"  search_alerts {name} 3′: status={r.status} total={r.total} by_year={r.extra['by_year']}")


if __name__ == "__main__":
    main()

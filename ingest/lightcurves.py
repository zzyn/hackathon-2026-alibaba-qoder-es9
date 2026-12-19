"""Import light curves of demo host stars into the TSDB index `lightcurves` (设计 3.7; 需求 11).

    python -m ingest.lightcurves
Sources (raw files cached in data/cache/lc/):
  - K2 Campaign 12 long cadence (30 min), PDCSAP flux, MAST — TRAPPIST-1 (EPIC 200164267)
  - ZTF DR photometry via IRSA (catflags as quality), converted from magnitude to relative flux
TSDB derives _id from (dimensions, @timestamp), so re-running is idempotent (duplicates return 409).
"""
import csv
import io
from datetime import datetime, timedelta, timezone

import httpx
import numpy as np
from astropy.io import fits
from elasticsearch.helpers import bulk

from backend.astro import mjd_to_iso
from backend.config import IDX_LIGHTCURVES, ROOT
from backend.es.client import es
from backend.tools.resolve import lookup

CACHE = ROOT / "data" / "cache" / "lc"
K2 = {  # host star -> (EPIC id, campaign, MAST url)
    "TRAPPIST-1": ("200164267", 12,
                   "https://archive.stsci.edu/missions/k2/lightcurves/c12/200100000/64000/ktwo200164267-c12_llc.fits"),
}
ZTF_HOSTS = ["TRAPPIST-1"]
ZTF_API = "https://irsa.ipac.caltech.edu/cgi-bin/ZTF/nph_light_curves"
BKJD0 = 2454833.0  # K2 time = BJD - 2454833


def fetch(url: str, path, timeout=300) -> bytes:
    CACHE.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        r = httpx.get(url, timeout=timeout, follow_redirects=True)
        r.raise_for_status()
        path.write_bytes(r.content)
    return path.read_bytes()


def jd_to_iso(jd: float) -> str:
    t = datetime(2000, 1, 1, 12, tzinfo=timezone.utc) + timedelta(days=jd - 2451545.0)
    return t.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def k2_docs(host: str) -> list[dict]:
    epic, campaign, url = K2[host]
    raw = fetch(url, CACHE / f"k2_{epic}_c{campaign}_llc.fits")
    d = fits.open(io.BytesIO(raw))[1].data
    docs = []
    for t, f, fe, q in zip(d["TIME"], d["PDCSAP_FLUX"], d["PDCSAP_FLUX_ERR"], d["SAP_QUALITY"]):
        if not (np.isfinite(t) and np.isfinite(f)):
            continue
        docs.append({"@timestamp": jd_to_iso(float(t) + BKJD0), "target": host, "sector": f"K2-C{campaign}",
                     "flux": float(f), "flux_err": float(fe) if np.isfinite(fe) else None, "quality": int(q),
                     "mission": "K2", "flux_unit": "e-/s (PDCSAP)", "cadence_min": 29.4, "source_url": url})
    return docs


def ztf_docs(host: str) -> list[dict]:
    t = lookup(host + " b") or lookup(host + " e")
    pos = f"CIRCLE {t['ra']} {t['dec']} 0.0014"  # 5″
    raw = fetch(f"{ZTF_API}?POS={pos}&FORMAT=csv".replace(" ", "%20"), CACHE / f"ztf_{host}.csv", timeout=120)
    rows = list(csv.DictReader(io.StringIO(raw.decode())))
    docs = []
    for band in sorted({r["filtercode"] for r in rows}):
        sub = [r for r in rows if r["filtercode"] == band]
        good = [float(r["mag"]) for r in sub if r["catflags"] == "0"]
        if len(good) < 10:
            continue
        ref = float(np.median(good))
        for r in sub:
            mag, err = float(r["mag"]), float(r["magerr"])
            flux = 10 ** (-0.4 * (mag - ref))  # relative to the band's median magnitude
            docs.append({"@timestamp": mjd_to_iso(float(r["mjd"])), "target": host, "sector": f"ZTF-{band}",
                         "flux": flux, "flux_err": flux * err * 0.921, "quality": int(r["catflags"]),
                         "mission": "ZTF", "flux_unit": f"相对流量（{band} 波段中位星等 = 1）",
                         "cadence_min": None, "source_url": "https://irsa.ipac.caltech.edu/Missions/ztf.html"})
    return docs


def main() -> None:
    docs = []
    for host in K2:
        docs += k2_docs(host)
    for host in ZTF_HOSTS:
        docs += ztf_docs(host)
    actions = [{"_op_type": "create", "_index": IDX_LIGHTCURVES, "_source": d} for d in docs]
    ok, errors = bulk(es(), actions, chunk_size=2000, raise_on_error=False, refresh="wait_for")
    dup = sum(1 for e in errors if e.get("create", {}).get("status") == 409) if errors else 0
    other = [e for e in (errors or []) if e.get("create", {}).get("status") != 409]
    if other:
        print("  first error:", other[0])
    r = es().search(index=IDX_LIGHTCURVES, size=0, aggs={"s": {"terms": {"field": "sector"}}})
    print(f"collected={len(docs)} created={ok} duplicates={dup} errors={len(other)} "
          f"by_sector={ {b['key']: b['doc_count'] for b in r['aggregations']['s']['buckets']} }")


if __name__ == "__main__":
    main()

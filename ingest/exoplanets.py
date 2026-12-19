"""Import NASA Exoplanet Archive `pscomppars` (one row per planet). 需求 8.1–8.3, 8.6.

    python -m ingest.exoplanets
"""
import csv
import io
import sys
import time
from urllib.parse import quote

import httpx
from elasticsearch.helpers import bulk

from backend.astro import norm_name, pc_to_ly, sky_pos
from backend.config import IDX_EXOPLANETS, ROOT
from backend.es.client import es

CACHE = ROOT / "data" / "cache"
TAP = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync"
COLS = [
    "pl_name", "hostname", "sy_dist", "pl_rade", "pl_bmasse", "pl_eqt", "pl_insol",
    "pl_orbper", "st_teff", "st_spectype", "sy_vmag", "ra", "dec", "sy_pmra", "sy_pmdec",
    "discoverymethod", "disc_year",
]


def fnum(v: str) -> float | None:
    v = (v or "").strip()
    return float(v) if v else None


def fetch_rows(refresh: bool = False) -> list[dict]:
    """Download pscomppars once and cache it (data/cache/pscomppars.csv); --refresh re-downloads."""
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / "pscomppars.csv"
    if refresh or not path.exists():
        q = f"select {','.join(COLS)} from pscomppars"
        for attempt in range(4):
            try:
                r = httpx.get(f"{TAP}?query={quote(q)}&format=csv", timeout=120)
                r.raise_for_status()
                path.write_text(r.text)
                break
            except httpx.HTTPError as e:
                if attempt == 3:
                    raise
                print(f"  retry after {type(e).__name__}")
                time.sleep(2 * (attempt + 1))
    return list(csv.DictReader(io.StringIO(path.read_text())))


def to_doc(row: dict) -> dict | None:
    ra, dec = fnum(row["ra"]), fnum(row["dec"])
    if ra is None or dec is None:
        return None
    dist_pc = fnum(row["sy_dist"])
    name = row["pl_name"]
    year = fnum(row["disc_year"])
    return {
        "pl_name": name,
        "pl_name_norm": norm_name(name),
        "hostname": row["hostname"],
        "hostname_norm": norm_name(row["hostname"]),
        "dist_pc": dist_pc,
        "dist_ly": round(pc_to_ly(dist_pc), 3) if dist_pc is not None else None,
        "pl_rade": fnum(row["pl_rade"]),
        "pl_bmasse": fnum(row["pl_bmasse"]),
        "pl_eqt": fnum(row["pl_eqt"]),
        "pl_insol": fnum(row["pl_insol"]),
        "pl_orbper": fnum(row["pl_orbper"]),
        "st_teff": fnum(row["st_teff"]),
        "st_spectype": row["st_spectype"] or None,
        "sy_vmag": fnum(row["sy_vmag"]),
        "ra": ra,
        "dec": dec,
        "sky_pos": sky_pos(ra, dec),
        "pm_ra": fnum(row["sy_pmra"]),
        "pm_dec": fnum(row["sy_pmdec"]),
        "discoverymethod": row["discoverymethod"] or None,
        "disc_year": int(year) if year else None,
        "source_url": "https://exoplanetarchive.ipac.caltech.edu/overview/" + quote(row["hostname"]),
    }


def main() -> None:
    rows = fetch_rows(refresh="--refresh" in sys.argv)
    actions = []
    for row in rows:
        doc = to_doc(row)
        if doc:
            actions.append({"_index": IDX_EXOPLANETS, "_id": doc["pl_name_norm"], "_source": doc})
    ok, errors = bulk(es(), actions, chunk_size=1000, raise_on_error=False)
    es().indices.refresh(index=IDX_EXOPLANETS)
    count = es().count(index=IDX_EXOPLANETS)["count"]
    print(f"fetched={len(rows)} indexed={ok} errors={len(errors) if errors else 0} count={count}")


if __name__ == "__main__":
    main()

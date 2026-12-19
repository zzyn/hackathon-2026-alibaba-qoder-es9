"""Import real ZTF alerts (via ALeRCE) around the demo targets into a LogsDB data stream. 需求 8.5, 8.6.

    python -m ingest.alerts                       # default demo targets
    python -m ingest.alerts "TRAPPIST-1 e" "LHS 1140 b"
Idempotent: each detection uses its ZTF candid as _id with op_type=create; re-runs only add new ones.
"""
import asyncio
import json
import sys

import httpx
from elasticsearch.helpers import bulk

from backend.astro import mjd_to_iso, sky_pos
from backend.config import DS_ALERTS, ROOT
from backend.es.client import es
from backend.tools.resolve import lookup

CACHE = ROOT / "data" / "cache" / "alerce"
API = "https://api.alerce.online/ztf/v1"
RADIUS_ARCSEC = 300  # 5′, so the 3′ default query and a widened query both have data
DEFAULT_TARGETS = ["TRAPPIST-1 e", "TOI-700 d", "Ross 128 b", "GJ 1002 b", "LHS 1140 b", "Wolf 1069 b"]
BAND = {1: "g", 2: "r", 3: "i"}


async def objects_near(client: httpx.AsyncClient, ra: float, dec: float) -> list[dict]:
    out, page = [], 1
    while True:
        for attempt in range(6):
            r = await client.get(f"{API}/objects/", params={
                "ra": ra, "dec": dec, "radius": RADIUS_ARCSEC, "page_size": 500, "page": page,
                "classifier": "stamp_classifier",
            })
            if r.status_code != 429:
                break
            await asyncio.sleep(2 ** (attempt + 2))
        r.raise_for_status()
        d = r.json()
        out += d["items"]
        if not d.get("has_next") or not d["items"]:
            return out
        page += 1


FAILED: list[str] = []


async def detections(client: httpx.AsyncClient, sem: asyncio.Semaphore, oid: str) -> list[dict]:
    """Per-object detections, cached on disk; backs off on HTTP 429."""
    path = CACHE / f"{oid}.json"
    if path.exists():
        return json.loads(path.read_text())
    async with sem:
        for attempt in range(6):
            try:
                r = await client.get(f"{API}/objects/{oid}/detections")
                if r.status_code == 429:
                    await asyncio.sleep(float(r.headers.get("Retry-After") or 2 ** (attempt + 1)))
                    continue
                r.raise_for_status()
                data = r.json()
                path.write_text(json.dumps(data))
                return data
            except (httpx.HTTPError, ValueError):
                await asyncio.sleep(2 ** attempt)
    FAILED.append(oid)
    return []


async def collect(names: list[str]) -> list[dict]:
    docs = []
    seen: set[str] = set()
    CACHE.mkdir(parents=True, exist_ok=True)
    sem = asyncio.Semaphore(4)
    async with httpx.AsyncClient(timeout=60, follow_redirects=True) as client:
        for name in names:
            t = lookup(name)
            if not t:
                print(f"  ? {name}: not in exoplanets index, skipped")
                continue
            cone = CACHE / f"cone_{t['pl_name_norm']}_{RADIUS_ARCSEC}.json"
            if cone.exists():
                objs = json.loads(cone.read_text())
            else:
                objs = await objects_near(client, t["ra"], t["dec"])
                cone.write_text(json.dumps(objs))
            dets = await asyncio.gather(*(detections(client, sem, o["oid"]) for o in objs))
            n = 0
            for o, ds in zip(objs, dets):
                for d in ds:
                    if d.get("candid") is None or d.get("ra") is None or str(d["candid"]) in seen:
                        continue
                    seen.add(str(d["candid"]))
                    docs.append({
                        "_id": str(d["candid"]),
                        "@timestamp": mjd_to_iso(d["mjd"]),
                        "event": {"dataset": "ztf"},
                        "object_id": o["oid"],
                        "candidate_id": str(d["candid"]),
                        "ra": d["ra"],
                        "dec": d["dec"],
                        "sky_pos": sky_pos(d["ra"], d["dec"]),
                        "mag": d.get("magpsf"),
                        "magerr": d.get("sigmapsf"),
                        "band": BAND.get(d.get("fid"), str(d.get("fid"))),
                        "event_type": o.get("class"),
                        "quality_score": d.get("drb") if d.get("drb") is not None else d.get("rb"),
                        "source_url": f"https://alerce.online/object/{o['oid']}",
                    })
                    n += 1
            print(f"  {name}: {len(objs)} objects, {n} detections within {RADIUS_ARCSEC}″")
    return docs


def main(names: list[str]) -> None:
    docs = asyncio.run(collect(names))
    actions = [{"_op_type": "create", "_index": DS_ALERTS, "_id": d.pop("_id"), "_source": d} for d in docs]
    ok, errors = bulk(es(), actions, chunk_size=1000, raise_on_error=False, refresh="wait_for")
    dup = sum(1 for e in errors if e.get("create", {}).get("status") == 409) if errors else 0
    other = (len(errors) - dup) if errors else 0
    if other:
        print("  first error:", [e for e in errors if e.get("create", {}).get("status") != 409][0])
    if FAILED:
        print(f"  ! {len(FAILED)} objects failed (rate limit?) — re-run later to fill the gap: {FAILED[:5]}…")
    print(f"collected={len(docs)} created={ok} duplicates_skipped={dup} errors={other} "
          f"count={es().count(index=DS_ALERTS)['count']}")


if __name__ == "__main__":
    main(sys.argv[1:] or DEFAULT_TARGETS)

"""Prefetch DSS2 cutouts for the demo targets so the sky image also works offline (回放模式).

    python -m ingest.skyimages
Uses the same cache as GET /api/skyimage (data/cache/sky/), at the two fields of view the UI asks for.
"""
from fastapi.testclient import TestClient

from backend.app import app
from backend.tools.alerts import DEFAULT_RADIUS_ARCMIN
from backend.tools.resolve import lookup
from ingest.alerts import DEFAULT_TARGETS

FOCUS_FOV = 0.3


def main() -> None:
    c = TestClient(app)
    c.get("/api/starmap")  # also caches the 3D background
    c.get("/api/milkyway")  # caches the galaxy-view facts
    r = c.get("/api/allsky", params={"survey": "mellinger", "w": 4096})  # Earth-view sky
    print(f"  allsky mellinger 4096: {r.status_code} {len(r.content)} B")
    alert_fov = max(0.15, DEFAULT_RADIUS_ARCMIN / 60 * 2.6)
    for name in DEFAULT_TARGETS:
        t = lookup(name)
        for fov in (FOCUS_FOV, alert_fov):
            r = c.get("/api/skyimage", params={"ra": f"{t['ra']:.4f}", "dec": f"{t['dec']:.4f}", "fov": f"{fov:.3f}",
                                               "w": 640, "h": 360})
            print(f"  {name:14s} fov={fov:.3f}  {r.status_code} {len(r.content)} B")


if __name__ == "__main__":
    main()

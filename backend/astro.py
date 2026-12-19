"""Pure astronomy helpers (unit-tested; 设计 3.1, 3.6, 11)."""
import math
import re

PC_TO_LY = 3.26156
EARTH_RADIUS_M = 6371008.8  # mean radius used by ES geo_distance (arc distance)


def pc_to_ly(pc: float | None) -> float | None:
    return None if pc is None else pc * PC_TO_LY


def norm_name(name: str) -> str:
    """'TRAPPIST-1 e' -> 'trappist1e'."""
    return re.sub(r"[\s\-_]", "", name or "").lower()


def sky_pos(ra: float, dec: float) -> dict:
    """Map equatorial coordinates (deg) onto a geo_point: lat=dec, lon=ra wrapped to [-180,180]."""
    lon = ra - 360.0 if ra > 180.0 else ra
    return {"lat": dec, "lon": lon}


def arcmin_to_meters(arcmin: float) -> float:
    return arcmin / 60.0 * math.pi / 180.0 * EARTH_RADIUS_M


def meters_to_arcsec(meters: float) -> float:
    return meters / EARTH_RADIUS_M * 180.0 / math.pi * 3600.0


def mjd_to_iso(mjd: float) -> str:
    from datetime import datetime, timedelta, timezone

    t = datetime(1858, 11, 17, tzinfo=timezone.utc) + timedelta(days=mjd)
    return t.isoformat().replace("+00:00", "Z")

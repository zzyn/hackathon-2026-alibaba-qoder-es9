from backend.astro import arcmin_to_meters, meters_to_arcsec, norm_name, pc_to_ly, sky_pos, mjd_to_iso


def test_pc_to_ly():
    assert abs(pc_to_ly(12.42988881) - 40.54) < 0.01  # TRAPPIST-1
    assert pc_to_ly(None) is None


def test_sky_pos_wraps_ra():
    assert sky_pos(346.6264, -5.0435) == {"lat": -5.0435, "lon": 346.6264 - 360}
    assert sky_pos(97.1, -65.6) == {"lat": -65.6, "lon": 97.1}
    assert sky_pos(180.0, 0)["lon"] == 180.0


def test_norm_name():
    assert norm_name("TRAPPIST-1 e") == "trappist1e"
    assert norm_name("Proxima Cen b") == "proximacenb"


def test_arcmin_conversion():
    assert abs(arcmin_to_meters(3) - 5560) < 2
    assert abs(meters_to_arcsec(arcmin_to_meters(3)) - 180) < 1e-6


def test_mjd():
    assert mjd_to_iso(51544.5).startswith("2000-01-01T12:00:00")

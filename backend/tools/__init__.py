from backend.tools import alerts, lightcurve, literature, milkyway, proposal, solar, targets, visibility

TOOLS = {
    "search_targets": (targets.SCHEMA, targets.search_targets),
    "search_literature": (literature.SCHEMA, literature.search_literature),
    "search_alerts": (alerts.SCHEMA, alerts.search_alerts),
    "save_proposal": (proposal.SCHEMA, proposal.save_proposal),
    "analyze_lightcurve": (lightcurve.SCHEMA, lightcurve.analyze_lightcurve),
    "show_solar_system": (solar.SCHEMA, solar.show_solar_system),
    "show_milky_way": (milkyway.SCHEMA, milkyway.show_milky_way),
    "check_visibility": (visibility.SCHEMA, visibility.check_visibility),
}
SCHEMAS = [s for s, _ in TOOLS.values()]

"""Create indices and the LogsDB template. Idempotent: `python -m backend.es.setup [--recreate]`."""
import json
import sys
from pathlib import Path

from backend.config import IDX_EXOPLANETS, IDX_LIGHTCURVES, IDX_PAPERS, settings
from backend.es.client import es

MAP = Path(__file__).parent / "mappings"


def load(name: str) -> dict:
    text = (MAP / name).read_text().replace('"__DIMS__"', str(settings.embed_dims))
    return json.loads(text)


def ensure_index(name: str, body: dict, recreate: bool) -> None:
    c = es()
    if c.indices.exists(index=name):
        if not recreate:
            print(f"  {name}: exists")
            return
        c.indices.delete(index=name)
    c.indices.create(index=name, **body)
    print(f"  {name}: created")


def main(recreate: bool = False) -> None:
    c = es()
    c.indices.put_index_template(name="logs-starwarp", **load("logs_starwarp_template.json"))
    print("  template logs-starwarp: put")
    # Existing data streams only pick up template changes on their next backing index.
    # Only when the write index still has the old `evidence` mapping (flattened → object, enabled=false).
    ds = "logs-starwarp.proposals-default"
    if c.indices.exists(index=ds):
        write_idx = c.indices.get_data_stream(name=ds)["data_streams"][0]["indices"][-1]["index_name"]
        ev = c.indices.get_mapping(index=write_idx)[write_idx]["mappings"]["properties"].get("evidence", {})
        if ev.get("type") == "flattened":
            c.indices.rollover(alias=ds)
            print(f"  {ds}: rolled over (evidence mapping changed)")
    ensure_index(IDX_EXOPLANETS, load("exoplanets.json"), recreate)
    ensure_index(IDX_PAPERS, load("papers.json"), recreate)
    ensure_index(IDX_LIGHTCURVES, load("lightcurves.json"), recreate)


if __name__ == "__main__":
    main(recreate="--recreate" in sys.argv)

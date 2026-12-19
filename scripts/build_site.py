#!/usr/bin/env python3
"""Build the static Qoder Site bundle in dist/: pitch homepage + workbench page (offline replay, no backend)."""
from pathlib import Path
import json
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "dist"
FE = ROOT / "frontend" / "dist"
API = OUT / "static-api"

subprocess.run(["pnpm", "build"], cwd=ROOT / "frontend", check=True)

if OUT.exists():
    shutil.rmtree(OUT)
OUT.mkdir(parents=True)

for name in ("assets", "data", "planets"):
    shutil.copytree(FE / name, OUT / name)

# Offline API assets: the workbench answers /api/* from these when no backend is reachable (frontend/src/staticApi.ts).
API.mkdir()
lines = [json.loads(l) for l in (ROOT / "backend" / "replay" / "recordings" / "demo.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
(API / "demo.json").write_text(json.dumps(lines, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
shutil.copy2(ROOT / "data" / "cache" / "milkyway.json", API / "milkyway.json")
hosts = json.loads((ROOT / "data" / "cache" / "starmap_v2.json").read_text(encoding="utf-8"))
(API / "starmap.json").write_text(
    json.dumps({"fields": ["hostname", "ra", "dec", "dist_ly", "n_planets", "st_teff"], "hosts": hosts}, separators=(",", ":")),
    encoding="utf-8",
)
shutil.copytree(ROOT / "data" / "cache" / "sky", API / "sky")
venv_py = ROOT / ".venv" / "bin" / "python"
py = str(venv_py if venv_py.exists() else Path(sys.executable))
solar = subprocess.run(
    [py, "-c", "import json; from backend.tools.solar import snapshot; print(json.dumps(snapshot(), ensure_ascii=False))"],
    cwd=ROOT, check=True, capture_output=True, text=True,
).stdout
(API / "solar.json").write_text(solar, encoding="utf-8")

workbench = (FE / "index.html").read_text(encoding="utf-8")
workbench = workbench.replace("<title>StarWarp 星跃</title>", "<title>StarWarp 星跃 · 工作台</title>", 1)
workbench = workbench.replace("</head>", "<script>window.__STARWARP_STATIC__=true;</script></head>", 1)
(OUT / "workbench.html").write_text(workbench, encoding="utf-8")

pitch = (ROOT / "docs" / "pitch.html").read_text(encoding="utf-8")
# Workbench entries in pitch.html point at "/" (the Vite dev root); on the static site the workbench is workbench.html.
pitch = pitch.replace('href="/" data-workbench', 'href="workbench.html" data-workbench')
pitch = pitch.replace("http://127.0.0.1:5173/", "workbench.html")
(OUT / "index.html").write_text(pitch, encoding="utf-8")
print(f"site assembled in {OUT}")

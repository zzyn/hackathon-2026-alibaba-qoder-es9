# StarWarp

An exoplanet observation-target research agent built on Elasticsearch 9.4 and a large language model (currently DeepSeek; any OpenAI-compatible API works). Ask in plain language to filter candidates, search the literature and check for alerts in the surrounding sky. It ends with an observation proposal in which every reason cites its source and can be looked up again by ID.

Plans and specs are in [docs/](docs/): `PLAN.md`, `requirements.md`, `design.md`, `tasks.md`. The M0 validation results are in [docs/m0-results.md](docs/m0-results.md).

## Links

- **GitHub repository**: <https://github.com/zzyn/hackathon-2026-alibaba-qoder-es9>
- **Roadshow page** (1-minute pitch: slides + speaker script): source in [docs/pitch.html](docs/pitch.html). After `make dev`, open <http://localhost:5173/roadshow>. The "Workbench →" button (top right) and "Watch the demo →" on the last slide open the workbench at <http://localhost:5173/>. Keys: ← → / Space to change slides, N for speaker notes, S for the full script, F for full screen. The page has a 中 / EN language switch.
- **Static site**: `make site` builds `dist/`, with the roadshow page as the homepage (`index.html`) and an offline replay of the workbench (`workbench.html`). It needs no backend and can be deployed as is (Qoder Site).

## Quick start

```bash
cp .env.example .env        # set LLM_API_KEY (DeepSeek); embeddings use a local model by default, no key needed
make install                # uv sync + pnpm install
make data                   # start ES 9.4 (trial license) → create indices → import catalog / alerts / papers → verify
make dev                    # backend :8000 + frontend http://localhost:5173
```

- The first import calls NASA Exoplanet Archive, ALeRCE, arXiv and CDS hips2fits. Responses are cached in `data/cache/`, so later runs need no network access and give the same results. Replay mode works offline only if `data/cache/` already holds the sky images and star map cache (`make data` creates them).
- `make test`: unit tests plus end-to-end tests against a real ES (using a scripted fake model; no key needed).
- `make eval`: regression over 10 fixed conversations, asserting tool choice and key arguments (needs a key; run it after every system-prompt change).

## Demo

| Round | Say |
|---|---|
| 1 | Find planets within 120 light-years of Earth that are close to Earth's size |
| 2 | Narrow the range to 50 light-years and sort by equilibrium temperature closest to Earth's |
| 3 | What research is there on TRAPPIST-1 e? Are there any alerts near it? |
| 4 | Compile an observation proposal and save it → it first computes the observing window at Xinglong Station, then drafts the proposal → click "Confirm & save" → "Export Markdown"; click "Session Audit" to read back the call chain |
| Encore | Are there any alerts near TOI-700 d? (0 hits; it states the search range honestly) |
| Encore 2 | Analyze the light curve of TRAPPIST-1 e's host star — are there any unusual brightness changes? (K2 + ZTF, statistical anomaly candidates) |
| Finale | Where is the Solar System in the Milky Way? How does the Sun orbit the galaxy? (Milky Way view → Follow the Sun → Earth view) |

**Record and replay**: open `http://localhost:5173/?record=demo` and run through the demo; every SSE event is written to `backend/replay/recordings/demo.jsonl`. If the network drops on stage, press **Ctrl+Shift+R** to switch to replay (no model or ES calls; the UI shows a "Replay" tag), or start straight in replay mode with `make replay`.

## Structure

```
backend/   app.py (routes and SSE)  agent/ (loop, prompt, session state)  tools/ (agent tools)  es/ (mappings, templates)  replay/
ingest/    exoplanets.py  alerts.py  papers.py  lightcurves.py  skyimages.py  verify.py
frontend/  Vite + TypeScript: chat, evidence panel, 3D star map (Three.js), sky images (DSS2 + alert overlay), Earth view,
           Solar System and Milky Way views, 2D sky, proposal draft card
eval/      cases.yaml  run.py
tests/     unit + real-ES integration
```

## Data

| Index / data stream | Source | Notes |
|---|---|---|
| `exoplanets` | NASA Exoplanet Archive `pscomppars` | All 6,477 planets, one document each; `dist_ly` = `sy_dist × 3.26156`; `sky_pos`: lat = Dec, lon = RA (minus 360 when > 180) |
| `papers` | arXiv | Abstracts related to the demo targets + local `jina-embeddings-v2-base-zh` 768-dim vectors |
| `lightcurves` | K2 C12 (MAST), ZTF DR (IRSA) | Time series index (TSDB); light curves of the TRAPPIST-1 host star |
| `logs-starwarp.alerts-default` | ZTF public alerts (via ALeRCE) | LogsDB; deduplicated by ZTF candid |
| `logs-starwarp.proposals-default` | Agent proposals | Append-only; stored separately from real alerts |
| `logs-starwarp.trace-default` | Every tool call | Session, tool, arguments, hit count, latency, mode |

## Visualizations and third-party assets

| View | Content | Data and asset sources |
|---|---|---|
| 3D star map | True positions of 4,840 known exoplanet systems, colored by host-star temperature; search-radius sweep and warp animation | NASA Exoplanet Archive |
| Earth view | The whole sky as seen from Earth: constellation lines and the zodiac, the 28 Chinese lunar mansions, the observatory horizon and target altitude | All-sky image: Mellinger all-sky color survey (via [CDS hips2fits](https://alasky.cds.unistra.fr/hips-image-services/hips2fits)); constellation lines: [d3-celestial](https://github.com/ofrohn/d3-celestial) (BSD-3-Clause, see `frontend/public/data/LICENSE-d3-celestial.txt`); lunar-mansion determinative-star coordinates: CDS Sesame / SIMBAD |
| Sky image | DSS2 color image around the target with alerts overlaid | CDS hips2fits |
| Solar System | Current positions of the eight planets (Astropy built-in ephemeris), with orbits, spins and axial tilts at their real periods | Planet textures: [Solar System Scope](https://www.solarsystemscope.com/textures/) (CC BY 4.0) |
| Milky Way | The Sun's position and orbit in the Milky Way; "Follow the Sun" shows the planets' helical paths, with the same planet textures | R0 = 8.178 kpc (GRAVITY 2019), z0 = 20.8 pc (Bennett & Bovy 2019), vc = 229 km/s (Eilers et al. 2019); spiral arms are a procedurally generated schematic |

Distances and sizes are compressed in the Solar System and Milky Way views; the UI says so.

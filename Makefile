PY := .venv/bin/python

.PHONY: install es data verify dev backend frontend test eval demo record replay site

install:            ## Python + frontend deps
	uv sync && cd frontend && pnpm install

es:                 ## start Elasticsearch 9.4 (trial license → ES RRF retriever available)
	docker compose up -d --wait

data: es            ## one command: ES up + indices + all imports (需求 N4)
	$(PY) -m backend.es.setup
	$(PY) -m ingest.exoplanets
	$(PY) -m ingest.alerts
	$(PY) -m ingest.papers
	$(PY) -m ingest.lightcurves
	$(PY) -m ingest.skyimages
	$(PY) -m ingest.verify

verify:
	$(PY) -m ingest.verify

dev:                ## one command: backend :8000 + frontend :5173
	$(PY) -m uvicorn backend.app:app --port 8000 --reload & \
	cd frontend && pnpm dev; kill %1

replay:             ## start in replay mode (no model, no ES)
	STARWARP_MODE=replay $(PY) -m uvicorn backend.app:app --port 8000 & \
	cd frontend && pnpm dev; kill %1

test:
	$(PY) -m pytest -q

eval:               ## 10 fixed conversations against the live model
	$(PY) -m eval.run

demo:               ## M2 acceptance: 4 rounds + encore over HTTP, 3 runs (backend must be running on :8000)
	$(PY) -m eval.demo --base http://127.0.0.1:8000 --runs 3

record:             ## re-record the replay scene "demo" (1 run)
	$(PY) -m eval.demo --base http://127.0.0.1:8000 --runs 1 --record demo

site:               ## build the static Qoder Site bundle in dist/ (pitch + workbench)
	$(PY) scripts/build_site.py

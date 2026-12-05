# ForestWatch AI

Deforestation detection and forest monitoring from Sentinel-2 imagery.
React + Tailwind + Recharts + Leaflet frontend, FastAPI backend. Runs on your own computer (SQLite, no setup) or on Vercel (Postgres).

## What it does

| Area | How it works |
|---|---|
| Imagery | Sentinel-2 L2A via the Sentinel Hub Process API. Works against **Copernicus Data Space (free)** or commercial Sentinel Hub (`SH_PROVIDER`). Least-cloudy mosaic in a date window, cloud-filtered. |
| Scene search | Copernicus Data Space OData catalogue (bbox, date range, cloud %). No key needed. |
| Detection | `NDVI = (B08 - B04) / (B08 + B04)` on both dates. Cloud, shadow, cirrus, snow and no-data pixels are masked with the Sentinel-2 scene classification layer (SCL). A pixel is **suspected loss** if it was forest (NDVI ≥ 0.60), fell by ≥ 0.25 and ended ≤ 0.35. Smaller drops are **uncertain** (possible seasonal change). Dark post-event pixels with a large NBR drop are **probable fire scars**, kept separate from clearing. Tiny clusters are removed. All thresholds are configurable. |
| Confidence | Not reported. This is a rule-based method with no validated model, so the app says "Not available" rather than inventing a number. |
| Global Forest Watch | Annual tree-cover loss (Data API) for any analysed area, plus the GFW loss tile layer (toggle in the map's layer control). |
| AI forest analysis | Per analysis: risk level (area band and share of forest), input reliability checks (cloud coverage, season match, time gap, pixel size, forest baseline), numbered hotspots with coordinates, findings, next steps and a trend for the same area. Rule-based and explainable; no model confidence is invented. |
| Alerts | Created when suspected loss ≥ `ALERT_MIN_HA`, located at the largest clearing. Re-running the same area and date updates the alert instead of duplicating it. Open / Reviewed / Dismissed, bulk review, CSV export, unread badge. Severity bands come from `.env`. Optional email via SMTP. |
| Analytics & reports | Date and source filters. Each area is counted once (latest analysis) by default so overlapping runs do not inflate totals. Summary PDF, per-analysis PDF (with hotspots and findings), CSV. |
| Place search | Type a place or `lat, lon`. OpenStreetMap Nominatim with a Photon fallback; results are de-duplicated, pinned on the map and shown with place names over the satellite imagery. |
| Monitoring | A scheduler checks saved locations every N days for a newer clear Sentinel-2 scene and compares it with the same season one year earlier. Sentinel-2 revisits about every 5 days; this is periodic monitoring, not live video. |
| Demo mode | If imagery is unavailable the UI offers a synthetic scene. Everything derived from it is flagged `is_demo`, labelled in the UI, and can be filtered out of the dashboard and analytics. |

## Folder structure

```
forestwatch/
├── backend/
│   ├── app/
│   │   ├── main.py        REST API, validation, auth wiring
│   │   ├── analysis.py    NDVI/NBR change detection, overlays, severity, report text
│   │   ├── providers.py   Sentinel Hub/CDSE, OData catalogue, GFW, place search
│   │   ├── labeling.py    connected-component labelling in plain NumPy (replaces SciPy)
│   │   ├── storage.py     analysis pictures kept in the database
│   │   ├── insights.py    risk, reliability, hotspots and findings for one analysis
│   │   ├── services.py    detection orchestration, alerts, email, monitoring scheduler
│   │   ├── reports.py     CSV, analysis PDF, summary PDF
│   │   ├── security.py    local workspace owner (no sign-in), rate limiting
│   │   ├── models.py  db.py  config.py
│   ├── sql/schema.sql     MySQL DDL (optional; tables are also created automatically)
│   ├── tests/test_analysis.py
│   ├── requirements.txt   .env.example
└── frontend/              Vite + React (5 pages: detection, AI analysis, alerts, analytics, locations)
```

## Run it locally

Prerequisites: Python 3.11+, Node 18+, MySQL 8.

**1. Database**
```bash
mysql -u root -p < backend/sql/schema.sql
mysql -u root -p -e "CREATE USER 'forestwatch'@'localhost' IDENTIFIED BY 'change_me'; GRANT ALL ON forestwatch.* TO 'forestwatch'@'localhost';"
```

**2. Credentials** (all optional, but real imagery needs a satellite client)
- *Copernicus Data Space (recommended, free):* register at dataspace.copernicus.eu, open the dashboard at shapps.dataspace.copernicus.eu/dashboard, create an **OAuth client**, and copy the id/secret. Set `SH_PROVIDER=cdse`.
- *Sentinel Hub (commercial):* dashboard.sentinel-hub.com → User settings → OAuth clients. Set `SH_PROVIDER=sentinelhub`.
- *Global Forest Watch:* create an API key at globalforestwatch.org (see their "create and use an API key" guide) and set `GFW_API_KEY`.

**3. Backend**
```bash
cd backend
python -m venv .venv && source .venv/bin/activate     # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env     # then edit: DATABASE_URL, SH_CLIENT_ID/SECRET, GFW_API_KEY
python -m pytest tests -q          # optional: pip install pytest; or python tests/test_analysis.py
uvicorn app.main:app --reload --port 8000
```
Check `http://localhost:8000/api/health` and the interactive docs at `/docs`.

**4. Frontend**
```bash
cd frontend
npm install
npm run dev          # http://localhost:5173 (proxies /api to :8000)
```
Open the site and draw an area on **Deforestation detection**, choose two dates in the same season, and run it.
Production: `npm run build`, serve `dist/` behind the same host as the API, set `CORS_ORIGINS`, and run uvicorn with a single worker (the rate limiter and scheduler are in-process).

## API

`GET|PUT /api/auth/me` (the local workspace owner) · `GET /api/health` · `GET /api/geocode` ·
`POST /api/satellite/compare` · `GET /api/forest/loss` ·
`POST /api/analysis/detect` · `GET /api/analysis/history|{id}|{id}/insights|{id}/overlay|{id}/image/{name}` · `DELETE /api/analysis/{id}` ·
`GET /api/alerts|alerts/summary|alerts/{id}` · `PUT /api/alerts/{id}/status|review` · `POST /api/alerts/review-all` ·
`GET|POST /api/locations` · `DELETE /api/locations/{id}` · `PUT /api/locations/{id}/monitoring` · `POST /api/locations/{id}/check` ·
`GET /api/analytics/summary` · `GET /api/reports/csv|pdf|summary-pdf`

## Deploy on Vercel

The repository root already contains everything Vercel needs: `vercel.json`, `api/index.py` (the FastAPI function), a lean root `requirements.txt` and the Vite frontend in `frontend/`.

**1. Push this folder to a Git repository** (the `forestwatch` folder is the repo root, next to `vercel.json`) and import it at vercel.com/new. Leave the framework preset on *Other*; the build settings come from `vercel.json`.

**2. Add a database.** Vercel has no persistent disk, so SQLite cannot work there. In the project open *Storage → Create → Neon (Postgres)* and connect it to the project. That sets `DATABASE_URL`. Tables are created on the first request.

**3. Add environment variables** (Settings → Environment Variables):

| Variable | Value |
|---|---|
| `SH_CLIENT_ID`, `SH_CLIENT_SECRET`, `SH_PROVIDER` | Your Copernicus Data Space (`cdse`) or Sentinel Hub OAuth client. Without them only the synthetic demo runs. |
| `ACCESS_CODE` | **Set this.** There is no sign-in, so without it anyone with the URL can use your satellite quota and see and change your data. The site asks for the code once per browser. (Vercel's own *Deployment Protection* is an alternative.) |
| `CRON_SECRET` | Any long random string. Lets only Vercel Cron call the daily monitoring job. |
| `GFW_API_KEY`, `GEOCODER_EMAIL` | Optional. |
| `ALERT_MIN_HA`, `SEV_*_HA`, `NDVI_*` ... | Optional; same names as in `backend/.env.example`. |

**4. Deploy**, then open `https://<your-app>.vercel.app/api/health`. It should show `"ok": true, "database": "connected"`. If it explains a database problem, fix `DATABASE_URL` and redeploy. (Or from a terminal: `npm i -g vercel`, then `vercel` and `vercel --prod`.)

What differs from running locally:
- **Monitoring** runs once a day through Vercel Cron (the Hobby plan allows one run per day; change `schedule` in `vercel.json` on Pro). Each run checks at most 3 due locations inside a 40 s budget and defers the rest to the next run. "Check now" on the Locations page works any time.
- **Request time limit** is set to 60 s in `vercel.json`, which is valid on every plan. A detection fetches both scenes in parallel and normally finishes well inside it; very large areas can time out, and the site then says so. If your plan allows more, raise `maxDuration`.
- **Response size limit** on Vercel is 4.5 MB, so pictures are stored as JPEG (the loss overlay stays PNG) and previews are capped at 900 px.
- **Storage**: one analysis uses roughly 1 to 6 MB of database space for its pictures. Neon's free tier has 0.5 GB; delete old analyses on the AI analysis page to free space.
- Data you created locally is not copied to the hosted database.
- Rate limits and the place-search cache are per server instance, so they are softer than on a single local server.

## Troubleshooting

**"Can't reach the ForestWatch backend" / "An old backend is still running" / any 404.** The website now checks `http://127.0.0.1:8000/api/health` before it does anything else and tells you what it found at each address. A healthy backend returns `{"ok": true, "api": 2, ...}`.
- *Old backend:* close every "ForestWatch Backend" window, then run `START_FORESTWATCH.bat` again (it now refuses to start while port 8000 is taken).
- *Another program on port 8000:* close it, or change both the uvicorn port and `frontend/vite.config.js`.
- *Dev proxy not applied:* restart `npm run dev`; the site also tries the backend directly on 127.0.0.1:8000.

**Search finds the wrong place.** Add the region ("Mysore, Karnataka"), or type coordinates (`12.97, 77.59`). If the first hit is not right, press "Not it? n more". Set `GEOCODER_EMAIL` in `backend/.env` if you search heavily.

The database (`forestwatch_dev.db`) now always lives inside `backend/`, whichever folder you start the server from. Pictures are stored in the database; analyses saved as files under `backend/data/images` by earlier versions are still shown.

## Security

ForestWatch has **no sign-in**: it is a single-user app that keeps everything on your own computer. The launcher binds both servers to `127.0.0.1`, so only this machine can open it. Do not expose port 8000 or 5173 to a network, a tunnel or the internet as it is; if you ever need shared or hosted access, put a login or an authenticating reverse proxy in front first. Secrets (satellite and GFW keys) live only in `backend/.env` (git-ignored). Other protections remain: pydantic validation (bbox range/order/size, dates, cloud %), per-IP rate limits on detection and place search, and restricted CORS.

## Calibration and limits (read before trusting numbers)

- Defaults suit humid tropical forest. Dry forest, savanna, plantations and cropland need different NDVI thresholds. Calibrate against places you can verify.
- Compare the **same season** in both years; otherwise leaf-off or drought can look like loss. The "uncertain" class exists to catch part of this, not all of it.
- Area per request is capped at 100,000 ha and the image is capped at 1024 px on its long side, so large boxes are analysed at coarser than 10 m.
- Results are suspected change from a rule-based method. Confirm hotspots with high-resolution imagery or field data before acting.

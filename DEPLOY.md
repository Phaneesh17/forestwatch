# Put ForestWatch AI on the internet

The app now ships as **one container**: the FastAPI backend also serves the website, so you get a single
HTTPS URL that opens in Chrome on any computer or phone. Accounts are required (each user only sees their own data).

## Option A - Render (easiest)

1. Create a free GitHub account and push this folder to a new repository.
2. On https://render.com choose **New > Blueprint** and select the repo. It reads `render.yaml`.
3. When asked, fill in `SH_CLIENT_ID` and `SH_CLIENT_SECRET` (free Copernicus Data Space OAuth client,
   https://dataspace.copernicus.eu). `JWT_SECRET` is generated for you. `GFW_API_KEY` is optional.
4. Wait for the first build (a few minutes). Open the `https://forestwatch-ai.onrender.com` URL it gives you.

`render.yaml` uses the paid *starter* plan because saved data needs a persistent disk. Free plan alternative:
remove the `disk:` block, create a free Render/Neon/Supabase Postgres database, and set `DATABASE_URL` to its
connection string. Free web services sleep when idle, so the first visit after a pause is slow, and the
monitoring scheduler only runs while the service is awake.

## Option B - Any Docker host (Railway, Fly.io, a VPS)

```bash
docker build -t forestwatch .
docker run -d -p 8000:8000 -v forestwatch-data:/data \
  -e JWT_SECRET=$(python3 -c "import secrets;print(secrets.token_hex(32))") \
  -e SH_CLIENT_ID=... -e SH_CLIENT_SECRET=... forestwatch
```
Put it behind HTTPS (the host usually does this; on a VPS use Caddy or nginx + Let's Encrypt).

## Use it like an app in Chrome

Open your deployed URL in Chrome, then click the **install** icon in the address bar (or menu > Cast, save and share >
Install page as app). It gets its own window and icon.

## Before sharing the link

- Anyone can register. Every analysis spends **your** Copernicus quota. Rate limits are on, but if the link is public
  consider limiting sign-ups.
- Keep to **one worker/instance**: the rate limiter and monitoring scheduler run in-process.
- Never commit `.env`. The server refuses to start without a `JWT_SECRET` of 32+ characters.
- The sign-in token is stored in the browser's localStorage (see README, Security).
- Results are rule-based estimates. Confirm hotspots before acting on them.

## Local testing

`START_FORESTWATCH.bat` still works on Windows. Auth is back on, so register an account on first run.

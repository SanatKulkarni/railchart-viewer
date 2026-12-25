# RailChart — Glitch-Free Indian Railways Reservation Chart Viewer

A fast, zero-dependency, local-first web app for viewing Indian Railways reservation charts (`irctc.co.in/online-charts/`), coach compositions, vacant berths, and multi-segment seat-hopping paths — without session resets, back-button glitches, or fragile dropdowns.

## Why run locally?

1. **No CORS errors** — browsers block direct client-side requests to `irctc.co.in`.
2. **No cloud 403 blocks** — IRCTC's edge WAF blocks cloud/datacenter IPs (Vercel, AWS, GCP) with HTTP 403. Running this tiny proxy on your own laptop or phone (via Termux) sends requests straight from your home Wi-Fi or mobile IP.
3. **No captcha, no login** — IRCTC's three online-charts endpoints are public JSON POST APIs.

## Quick start

Requires Node.js 18+ (zero `npm install` needed).

```bash
node server.js
```

Then open **http://localhost:3000** in your browser.

- **Demo Mode** (default): try `12952` (`NDLS`), `12301` (`HWH`), or `22436` (`NDLS`) offline.
- **Live IRCTC Mode**: toggle **Live IRCTC** in the top bar and search any train whose chart is prepared (typically 8–10 hours before departure; final chart ~30 minutes prior).

## Endpoints proxied

- `POST https://www.irctc.co.in/online-charts/api/trainComposition`
- `POST https://www.irctc.co.in/online-charts/api/vacantBerth`
- `POST https://www.irctc.co.in/online-charts/api/coachComposition`

Append `?debug=1` to any local `/api/*` request to inspect the raw upstream JSON alongside the normalized payload.

## Run tests

```bash
npm test
```

## Disclaimer

Not affiliated with, endorsed by, or connected to Indian Railways, CRIS, or IRCTC. Use this tool only for viewing publicly available reservation chart data. Always book tickets on official IRCTC channels or PRS counters.

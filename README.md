# RailChart — Glitch-Free Indian Railways Reservation Chart Viewer

A fast, zero-dependency viewer for Indian Railways reservation charts (`irctc.co.in/online-charts/`), coach compositions, vacant berths, and multi-segment seat-hopping paths — without session resets, back-button glitches, or fragile dropdowns.

## Recommended: Browser Extension (No Server, No Node.js!)

The extension runs on **your own browser's IP** and uses Manifest V3 `host_permissions` for `https://www.irctc.co.in/*`, so it talks directly to IRCTC's online-charts APIs with **zero CORS errors, zero cloud 403 blocks, and zero local server required**.

### Install in Chrome / Edge / Brave / Arc / Vivaldi (30 seconds)
1. Download **[railchart-extension.zip](https://sanatkulkarni.github.io/railchart-viewer/railchart-extension.zip)** and unzip it — **or** clone this repo and use the included `extension/` folder.
2. Open **`chrome://extensions`** (or `edge://extensions` / `brave://extensions`).
3. Turn on **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the extracted **`railchart-extension`** folder (or `extension/` from the repo).
5. Click the **RailChart** icon in your toolbar — it opens straight in **Live IRCTC Mode** ready for any train (e.g. `27651`, `12952`, `12301`).

> **Note:** On **Android**, Chromium-based browsers that support unpacked extensions (such as Kiwi Browser or Lemur) can load the exact same ZIP!

---

## Live Demo (GitHub Pages via GitHub Actions)

Every push to `main` runs `npm test`, builds both the unpacked extension (`./extension`) + downloadable ZIP (`dist/railchart-extension.zip`), and deploys the static demo site to GitHub Pages via `.github/workflows/pages.yml`:

- **Live Demo (Installable PWA):** `https://sanatkulkarni.github.io/railchart-viewer/`
- **Direct Extension ZIP:** `https://sanatkulkarni.github.io/railchart-viewer/railchart-extension.zip`
- **Install on phone:** Open the Live Demo URL in Chrome (Android) or Safari (iOS) → tap **Install app** / **Add to Home Screen** for a full-screen offline-ready app icon.
- **Important live-data note:** Because a PWA still runs inside a regular browser (without extension `host_permissions`), GitHub Pages cannot fetch `irctc.co.in` directly (CORS) and cloud servers are blocked by Akamai `403`. For live charts on mobile:
  - **Android (no server):** Install `railchart-extension.zip` inside Kiwi or Lemur Browser.
  - **Android (Termux + PWA):** Run `node server.js` in Termux and open/install `http://localhost:3000`.
  - **Demo Mode** (`12952`, `12301`, `22436`) works 100% offline inside the PWA.

---

## Alternative: Local Proxy (`node server.js`)

If you prefer not to install a browser extension (requires **Node.js 18+**, zero `npm install`):

- **Windows:** Double-click **`start.bat`**.
- **macOS / Linux:**
  ```bash
  git clone https://github.com/SanatKulkarni/railchart-viewer.git
  cd railchart-viewer
  ./start.sh
  ```
- **Android (Termux):**
  ```bash
  pkg install git nodejs -y
  git clone https://github.com/SanatKulkarni/railchart-viewer.git
  cd railchart-viewer
  node server.js
  ```
  Then open **http://localhost:3000** in Chrome on your phone.

*(Why can't a cloud server proxy IRCTC? IRCTC's Akamai WAF blocks datacenter/cloud IPs with HTTP 403. Running either the browser extension or `server.js` on your own network uses your residential/mobile IP.)*

## Endpoints used

- `POST https://www.irctc.co.in/online-charts/api/trainComposition`
- `POST https://www.irctc.co.in/online-charts/api/vacantBerth`
- `POST https://www.irctc.co.in/online-charts/api/coachComposition`

## Development

```bash
npm test              # run all unit, proxy, Pages, and MV3 extension tests
npm run build:extension  # rebuild ./extension/ from shared sources
npm run build:pages   # rebuild ./dist/ + ./dist/railchart-extension.zip
```

## Disclaimer

Not affiliated with, endorsed by, or connected to Indian Railways, CRIS, or IRCTC. Use this tool only for viewing publicly available reservation chart data. Always book tickets on official IRCTC channels or PRS counters.

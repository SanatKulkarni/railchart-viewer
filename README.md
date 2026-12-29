# RailChart — Glitch-Free Indian Railways Reservation Chart Viewer

A fast, zero-dependency viewer for Indian Railways reservation charts (`irctc.co.in/online-charts/`), coach compositions, vacant berths, and multi-segment seat-hopping paths — without session resets, back-button glitches, or fragile dropdowns.

## Download & Use Live (No Server Required!)

Both the **Android APK** and **Browser Extension** call IRCTC directly from **your own phone or laptop IP** — zero CORS errors, zero Akamai datacenter `403` blocks, zero Termux, zero Node.js.

### Android App (`~66 KB` APK — Android 7.0+)
1. Download **[railchart.apk](https://sanatkulkarni.github.io/railchart-viewer/railchart.apk)** on your Android phone.
2. Tap it to install (allow **Install unknown apps** for your browser once when prompted).
3. Open **RailChart** — defaults straight to **Live IRCTC Mode** (uses native `HttpsURLConnection` with `INTERNET`-only permission; no tracking, no ads).
4. Hardware Back button steps cleanly through tabs and coaches without resetting your session.

### Desktop Browser Extension (Chrome / Edge / Brave / Arc / Vivaldi)
1. Download and unzip **[railchart-extension.zip](https://sanatkulkarni.github.io/railchart-viewer/railchart-extension.zip)** — **or** use the `extension/` folder from this repo.
2. Open **`chrome://extensions`** (or `edge://extensions` / `brave://extensions`).
3. Turn on **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the extracted **`railchart-extension`** folder.
5. Click the **RailChart** icon in your toolbar — opens straight in **Live IRCTC Mode**.

*(On Android, Kiwi Browser and Lemur Browser can also load `railchart-extension.zip`.)*

---

## Live Demo (Installable PWA on GitHub Pages)

Every push to `main` runs `npm test`, builds the **Android APK** (`android/build/railchart.apk`), **extension** (`./extension` + `dist/railchart-extension.zip`), and deploys to GitHub Pages via `.github/workflows/pages.yml`:

- **Live Demo (PWA):** `https://sanatkulkarni.github.io/railchart-viewer/`
- **Android APK:** `https://sanatkulkarni.github.io/railchart-viewer/railchart.apk`
- **Browser Extension ZIP:** `https://sanatkulkarni.github.io/railchart-viewer/railchart-extension.zip`

*(Note: A regular PWA runs inside the browser sandbox without extension `host_permissions` or native networking, so the hosted GitHub Pages demo works offline in Demo Mode (`12952`, `12301`, `22436`) while live charts use the Android APK, browser extension, or local proxy below.)*

---

## Alternative: Local Proxy (`node server.js`)

If you prefer a local Node.js server (requires **Node.js 18+**, zero `npm install`):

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

## Endpoints used

- `POST https://www.irctc.co.in/online-charts/api/trainComposition`
- `POST https://www.irctc.co.in/online-charts/api/vacantBerth`
- `POST https://www.irctc.co.in/online-charts/api/coachComposition`

## Development

```bash
npm test                 # run all unit, proxy, PWA, extension, and Android bridge tests
npm run build:extension  # rebuild ./extension/
npm run build:android    # build & sign ./android/build/railchart.apk (~66 KB)
npm run build:pages      # rebuild ./dist/ (+ extension ZIP, and railchart.apk if built)
```

## Disclaimer

Not affiliated with, endorsed by, or connected to Indian Railways, CRIS, or IRCTC. Use this tool only for viewing publicly available reservation chart data. Always book tickets on official IRCTC channels or PRS counters.

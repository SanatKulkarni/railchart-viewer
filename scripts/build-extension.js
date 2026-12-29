'use strict';

/**
 * Builds the ready-to-load Manifest V3 browser extension into ./extension/.
 *
 * Zero npm dependencies: generates crisp PNG icons with Node zlib and copies
 * the shared UI, normalizer, and offline demo catalog so every runtime
 * (local server, GitHub Pages, browser extension) stays 100% in sync.
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { DEMO_TRAINS, buildDemoCoachLayout } = require('../demo-data');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const EXT_SRC_DIR = path.join(ROOT, 'extension-src');
const EXT_OUT_DIR = path.join(ROOT, 'extension');

// Minimal CRC32 for valid PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(size, renderPixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = renderPixel(x, y, size);
      const off = rowStart + 1 + x * 4;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
      raw[off + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function inRoundedRect(nx, ny, x0, y0, x1, y1, r) {
  const cx = Math.max(x0 + r, Math.min(x1 - r, nx));
  const cy = Math.max(y0 + r, Math.min(y1 - r, ny));
  const dx = nx - cx;
  const dy = ny - cy;
  return dx * dx + dy * dy <= r * r;
}

function renderRailChartIcon(px, py, size) {
  const nx = (px + 0.5) / size;
  const ny = (py + 0.5) / size;

  // Outer navy rounded square badge (#1a365d)
  if (!inRoundedRect(nx, ny, 0.04, 0.04, 0.96, 0.96, 0.22)) {
    return [0, 0, 0, 0];
  }

  // White train silhouette
  const body = inRoundedRect(nx, ny, 0.26, 0.19, 0.74, 0.70, 0.09);
  const windowLeft = inRoundedRect(nx, ny, 0.33, 0.27, 0.47, 0.45, 0.025);
  const windowRight = inRoundedRect(nx, ny, 0.53, 0.27, 0.67, 0.45, 0.025);
  const lampLeft = Math.hypot(nx - 0.39, ny - 0.58) <= 0.042;
  const lampRight = Math.hypot(nx - 0.61, ny - 0.58) <= 0.042;

  // Diagonal rails beneath train
  const railLeft = Math.abs((nx - 0.36) + (ny - 0.72) * 0.55) < 0.036 && ny >= 0.70 && ny <= 0.84;
  const railRight = Math.abs((nx - 0.64) - (ny - 0.72) * 0.55) < 0.036 && ny >= 0.70 && ny <= 0.84;

  if (body && !windowLeft && !windowRight && !lampLeft && !lampRight) {
    return [255, 255, 255, 255];
  }
  if (lampLeft || lampRight) {
    // Terracotta signal headlights (#ea7e4e)
    return [234, 126, 78, 255];
  }
  if (railLeft || railRight) {
    return [255, 255, 255, 255];
  }
  return [26, 54, 93, 255];
}

function renderRailChartMaskableIcon(px, py, size) {
  const nx = (px + 0.5) / size;
  const ny = (py + 0.5) / size;
  // Inset icon safely inside the 80% maskable safe zone on solid navy background
  const sx = (nx - 0.5) / 0.72 + 0.5;
  const sy = (ny - 0.5) / 0.72 + 0.5;
  if (sx >= 0 && sx <= 1 && sy >= 0 && sy <= 1) {
    const [r, g, b, a] = renderRailChartIcon(sx * size - 0.5, sy * size - 0.5, size);
    if (a === 255) return [r, g, b, 255];
  }
  return [26, 54, 93, 255];
}

function writePwaIcons(targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  fs.writeFileSync(path.join(targetDir, 'icon192.png'), encodePng(192, renderRailChartIcon));
  fs.writeFileSync(path.join(targetDir, 'icon512.png'), encodePng(512, renderRailChartIcon));
  fs.writeFileSync(path.join(targetDir, 'icon512-maskable.png'), encodePng(512, renderRailChartMaskableIcon));
  fs.writeFileSync(path.join(targetDir, 'apple-touch-icon.png'), encodePng(180, renderRailChartMaskableIcon));
}

function buildExtension() {
  fs.rmSync(EXT_OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(EXT_OUT_DIR, 'icons'), { recursive: true });

  // 1. PNG icons (16, 48, 128)
  for (const size of [16, 48, 128]) {
    fs.writeFileSync(path.join(EXT_OUT_DIR, 'icons', `icon${size}.png`), encodePng(size, renderRailChartIcon));
  }

  // 2. Demo data bundle (offline fallback)
  const layouts = {};
  for (const [trainNo, train] of Object.entries(DEMO_TRAINS)) {
    layouts[trainNo] = {};
    for (const coach of train.coaches) {
      layouts[trainNo][coach.coachName] = buildDemoCoachLayout(train, coach.coachName);
    }
  }
  const bundle = `window.RAILCHART_DEMO = ${JSON.stringify({ trains: DEMO_TRAINS, layouts })};\n`;
  fs.writeFileSync(path.join(EXT_OUT_DIR, 'demo-bundle.js'), bundle, 'utf8');

  // 3. Extension HTML (relative paths, zero inline scripts, no webmanifest link)
  let html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  html = html.replace('href="/styles.css"', 'href="./styles.css"');
  html = html.replace(/\s*<link rel="manifest"[^>]*>/i, '');
  html = html.replace(/\s*<link rel="apple-touch-icon"[^>]*>/i, '');
  html = html.replace(
    '<script src="/app.js"></script>',
    '<script src="./ext-init.js"></script>\n  <script src="./demo-bundle.js"></script>\n  <script src="./app.js"></script>'
  );
  fs.writeFileSync(path.join(EXT_OUT_DIR, 'index.html'), html, 'utf8');

  // 4. Shared assets & extension source files
  fs.copyFileSync(path.join(PUBLIC_DIR, 'styles.css'), path.join(EXT_OUT_DIR, 'styles.css'));
  fs.copyFileSync(path.join(PUBLIC_DIR, 'app.js'), path.join(EXT_OUT_DIR, 'app.js'));
  fs.copyFileSync(path.join(ROOT, 'normalizer.js'), path.join(EXT_OUT_DIR, 'normalizer.js'));
  fs.copyFileSync(path.join(EXT_SRC_DIR, 'manifest.json'), path.join(EXT_OUT_DIR, 'manifest.json'));
  fs.copyFileSync(path.join(EXT_SRC_DIR, 'background.js'), path.join(EXT_OUT_DIR, 'background.js'));
  fs.copyFileSync(path.join(EXT_SRC_DIR, 'ext-init.js'), path.join(EXT_OUT_DIR, 'ext-init.js'));

  // 5. Validate manifest references
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_OUT_DIR, 'manifest.json'), 'utf8'));
  const requiredFiles = [
    'manifest.json',
    'index.html',
    'styles.css',
    'app.js',
    'demo-bundle.js',
    'normalizer.js',
    'ext-init.js',
    manifest.background.service_worker,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon)
  ];
  for (const rel of new Set(requiredFiles)) {
    if (!fs.existsSync(path.join(EXT_OUT_DIR, rel))) {
      throw new Error(`Extension build missing required file: ${rel}`);
    }
  }

  console.log(`Built unpacked MV3 browser extension in ${EXT_OUT_DIR}`);
  return { extDir: EXT_OUT_DIR, manifest };
}

if (require.main === module) {
  writePwaIcons(path.join(PUBLIC_DIR, 'icons'));
  buildExtension();
}

module.exports = { buildExtension, writePwaIcons, encodePng, renderRailChartIcon, crc32 };

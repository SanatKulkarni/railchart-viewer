'use strict';

/**
 * Builds a self-contained static bundle in ./dist for GitHub Pages.
 *
 * - Copies public/ assets with relative paths (works under /<repo>/ subpaths).
 * - Exports demo-data.js into a browser script (demo-bundle.js) so Demo Mode
 *   runs 100% client-side with zero backend server required.
 * - Builds ./extension and packages it as ./dist/railchart-extension.zip so
 *   visitors can download and load the live IRCTC browser extension in 1 click.
 * - Adds .nojekyll so GitHub Pages serves files verbatim.
 */

const fs = require('node:fs');
const path = require('node:path');
const { DEMO_TRAINS, berthCodeFor, buildDemoCoachLayout } = require('../demo-data');
const { buildExtension, writePwaIcons, crc32 } = require('./build-extension');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DIST_DIR = path.join(ROOT, 'dist');

function listFilesRecursive(dir, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFilesRecursive(full, rel));
    else if (entry.isFile()) out.push({ full, rel });
  }
  return out;
}

// Pure-Node ZIP writer (STORE method — zero external dependencies, works everywhere)
function createZipBuffer(files, rootFolderName = 'railchart-extension') {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(`${rootFolderName}/${file.rel}`, 'utf8');
    const data = fs.readFileSync(file.full);
    const crc = crc32(data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(0, 8); // compression: STORE
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x5421, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra length

    localChunks.push(localHeader, nameBuf, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0, 8); // flags
    centralHeader.writeUInt16LE(0, 10); // compression: STORE
    centralHeader.writeUInt16LE(0, 12); // mod time
    centralHeader.writeUInt16LE(0x5421, 14); // mod date
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // local header offset

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + data.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

function build() {
  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  fs.mkdirSync(DIST_DIR, { recursive: true });

  // Build coach layouts ahead of time so the browser bundle is pure JSON + zero logic duplication
  const layouts = {};
  for (const [trainNo, train] of Object.entries(DEMO_TRAINS)) {
    layouts[trainNo] = {};
    for (const coach of train.coaches) {
      layouts[trainNo][coach.coachName] = buildDemoCoachLayout(train, coach.coachName);
    }
  }

  const bundle = `window.RAILCHART_DEMO = ${JSON.stringify({ trains: DEMO_TRAINS, layouts })};\n`;
  fs.writeFileSync(path.join(DIST_DIR, 'demo-bundle.js'), bundle, 'utf8');

  // Rewrite root-relative paths to relative paths for subpath hosting (e.g. /railchart-viewer/)
  let html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  html = html.replace('href="/styles.css"', 'href="./styles.css"');
  html = html.replace('href="/manifest.webmanifest"', 'href="./manifest.webmanifest"');
  html = html.replace('href="/icons/apple-touch-icon.png"', 'href="./icons/apple-touch-icon.png"');
  html = html.replace(
    '<script src="/app.js"></script>',
    '<script src="./demo-bundle.js"></script>\n  <script src="./app.js"></script>'
  );
  fs.writeFileSync(path.join(DIST_DIR, 'index.html'), html, 'utf8');

  fs.copyFileSync(path.join(PUBLIC_DIR, 'styles.css'), path.join(DIST_DIR, 'styles.css'));
  fs.copyFileSync(path.join(PUBLIC_DIR, 'app.js'), path.join(DIST_DIR, 'app.js'));
  fs.copyFileSync(path.join(PUBLIC_DIR, 'manifest.webmanifest'), path.join(DIST_DIR, 'manifest.webmanifest'));
  fs.copyFileSync(path.join(PUBLIC_DIR, 'sw.js'), path.join(DIST_DIR, 'sw.js'));
  writePwaIcons(path.join(PUBLIC_DIR, 'icons'));
  writePwaIcons(path.join(DIST_DIR, 'icons'));
  fs.writeFileSync(path.join(DIST_DIR, '.nojekyll'), '', 'utf8');

  // Build unpacked extension and package downloadable ZIP for GitHub Pages visitors
  const { extDir } = buildExtension();
  const zipBuf = createZipBuffer(listFilesRecursive(extDir));
  fs.writeFileSync(path.join(DIST_DIR, 'railchart-extension.zip'), zipBuf);

  // Include built Android APK if available
  const apkSrc = path.join(ROOT, 'android', 'build', 'railchart.apk');
  if (fs.existsSync(apkSrc)) {
    fs.copyFileSync(apkSrc, path.join(DIST_DIR, 'railchart.apk'));
  }

  // Sanity check that every referenced asset exists in dist/
  for (const file of [
    'index.html',
    'styles.css',
    'app.js',
    'demo-bundle.js',
    'manifest.webmanifest',
    'sw.js',
    'icons/icon192.png',
    'icons/icon512.png',
    'icons/icon512-maskable.png',
    'icons/apple-touch-icon.png',
    'railchart-extension.zip',
    '.nojekyll'
  ]) {
    const full = path.join(DIST_DIR, file);
    if (!fs.existsSync(full)) {
      throw new Error(`Expected built asset missing: ${file}`);
    }
  }

  console.log(`Built static GitHub Pages bundle + extension ZIP in ${DIST_DIR}`);
  return { berthCodeFor, distDir: DIST_DIR };
}

if (require.main === module) {
  build();
}

module.exports = { build };

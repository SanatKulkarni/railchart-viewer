'use strict';

/**
 * Zero-dependency Android APK builder for RailChart.
 *
 * Uses raw Android SDK build tools (aapt2 -> javac -> d8 -> zipalign -> apksigner)
 * so building requires zero Maven/Gradle downloads and finishes in ~2 seconds,
 * producing a tiny APK (~100 KB) wrapping RailChart's shared web UI.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DEMO_TRAINS, buildDemoCoachLayout } = require('../demo-data');
const { encodePng, renderRailChartIcon } = require('./build-extension');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const ANDROID_DIR = path.join(ROOT, 'android');
const BUILD_DIR = path.join(ANDROID_DIR, 'build');
const OUT_APK = path.join(BUILD_DIR, 'railchart.apk');

function findSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    '/opt/android-sdk',
    '/usr/local/lib/android/sdk'
  ].filter(Boolean);

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'build-tools')) && fs.existsSync(path.join(dir, 'platforms'))) {
      return dir;
    }
  }
  throw new Error('Android SDK not found. Set ANDROID_HOME or ANDROID_SDK_ROOT.');
}

function pickLatest(dir, prefix = '') {
  const items = fs.readdirSync(dir)
    .filter((name) => name.startsWith(prefix))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  if (items.length === 0) throw new Error(`No entries found in ${dir}`);
  return path.join(dir, items[0]);
}

function run(cmd, args, opts = {}) {
  execFileSync(cmd, args, { stdio: 'inherit', ...opts });
}

function ensureKeystore(keystorePath) {
  if (fs.existsSync(keystorePath)) return;
  fs.mkdirSync(path.dirname(keystorePath), { recursive: true });
  run('keytool', [
    '-genkeypair',
    '-v',
    '-keystore', keystorePath,
    '-storepass', process.env.RAILCHART_KEYSTORE_PASS || 'android',
    '-alias', process.env.RAILCHART_KEY_ALIAS || 'androiddebugkey',
    '-keypass', process.env.RAILCHART_KEY_PASS || 'android',
    '-keyalg', 'RSA',
    '-keysize', '2048',
    '-validity', '10000',
    '-dname', 'CN=RailChart,O=RailChart,C=IN'
  ]);
}

function renderRoundIcon(px, py, size) {
  const nx = (px + 0.5) / size;
  const ny = (py + 0.5) / size;
  if (Math.hypot(nx - 0.5, ny - 0.5) > 0.48) return [0, 0, 0, 0];
  const sx = (nx - 0.5) / 0.72 + 0.5;
  const sy = (ny - 0.5) / 0.72 + 0.5;
  if (sx >= 0 && sx <= 1 && sy >= 0 && sy <= 1) {
    const [r, g, b, a] = renderRailChartIcon(sx * size - 0.5, sy * size - 0.5, size);
    if (a === 255) return [r, g, b, 255];
  }
  return [26, 54, 93, 255];
}

function stageAssets(assetsWwwDir, resDir) {
  fs.mkdirSync(assetsWwwDir, { recursive: true });

  // Launcher mipmap icons across densities
  const densities = [
    ['mipmap-mdpi', 48],
    ['mipmap-hdpi', 72],
    ['mipmap-xhdpi', 96],
    ['mipmap-xxhdpi', 144],
    ['mipmap-xxxhdpi', 192]
  ];
  for (const [folder, size] of densities) {
    const dir = path.join(resDir, folder);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ic_launcher.png'), encodePng(size, renderRailChartIcon));
    fs.writeFileSync(path.join(dir, 'ic_launcher_round.png'), encodePng(size, renderRoundIcon));
  }

  // Demo data bundle (offline mode)
  const layouts = {};
  for (const [trainNo, train] of Object.entries(DEMO_TRAINS)) {
    layouts[trainNo] = {};
    for (const coach of train.coaches) {
      layouts[trainNo][coach.coachName] = buildDemoCoachLayout(train, coach.coachName);
    }
  }
  fs.writeFileSync(
    path.join(assetsWwwDir, 'demo-bundle.js'),
    `window.RAILCHART_DEMO = ${JSON.stringify({ trains: DEMO_TRAINS, layouts })};\n`,
    'utf8'
  );

  // Rewrite HTML paths for file:///android_asset/www/
  let html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  html = html.replace('href="/styles.css"', 'href="./styles.css"');
  html = html.replace(/\s*<link rel="manifest"[^>]*>/i, '');
  html = html.replace(/\s*<link rel="apple-touch-icon"[^>]*>/i, '');
  html = html.replace(
    '<script src="/app.js"></script>',
    '<script src="./normalizer.js"></script>\n  <script src="./android-init.js"></script>\n  <script src="./demo-bundle.js"></script>\n  <script src="./app.js"></script>'
  );
  fs.writeFileSync(path.join(assetsWwwDir, 'index.html'), html, 'utf8');

  fs.copyFileSync(path.join(PUBLIC_DIR, 'styles.css'), path.join(assetsWwwDir, 'styles.css'));
  fs.copyFileSync(path.join(PUBLIC_DIR, 'app.js'), path.join(assetsWwwDir, 'app.js'));
  fs.copyFileSync(path.join(ROOT, 'normalizer.js'), path.join(assetsWwwDir, 'normalizer.js'));
  fs.copyFileSync(path.join(ANDROID_DIR, 'android-init.js'), path.join(assetsWwwDir, 'android-init.js'));
}

function buildApk() {
  const sdk = findSdk();
  const buildToolsDir = pickLatest(path.join(sdk, 'build-tools'));
  const platformDir = pickLatest(path.join(sdk, 'platforms'), 'android-');
  const androidJar = path.join(platformDir, 'android.jar');
  const aapt2 = path.join(buildToolsDir, 'aapt2');
  const d8 = path.join(buildToolsDir, 'd8');
  const zipalign = path.join(buildToolsDir, 'zipalign');
  const apksigner = path.join(buildToolsDir, 'apksigner');

  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  const stageRes = path.join(BUILD_DIR, 'res');
  const stageAssetsDir = path.join(BUILD_DIR, 'assets');
  const genDir = path.join(BUILD_DIR, 'gen');
  const classesDir = path.join(BUILD_DIR, 'classes');
  const dexDir = path.join(BUILD_DIR, 'dex');
  const compiledRes = path.join(BUILD_DIR, 'compiled-res.zip');
  const unsignedApk = path.join(BUILD_DIR, 'railchart-unsigned.apk');
  const alignedApk = path.join(BUILD_DIR, 'railchart-aligned.apk');

  fs.mkdirSync(stageRes, { recursive: true });
  fs.mkdirSync(genDir, { recursive: true });
  fs.mkdirSync(classesDir, { recursive: true });
  fs.mkdirSync(dexDir, { recursive: true });

  // Copy XML resources & stage web assets + icons
  fs.cpSync(path.join(ANDROID_DIR, 'res'), stageRes, { recursive: true });
  stageAssets(path.join(stageAssetsDir, 'www'), stageRes);

  // 1. Compile Android resources
  run(aapt2, ['compile', '--dir', stageRes, '-o', compiledRes]);

  // 2. Link resources + manifest + assets into unsigned APK and emit R.java
  run(aapt2, [
    'link',
    '-o', unsignedApk,
    '-I', androidJar,
    '--manifest', path.join(ANDROID_DIR, 'AndroidManifest.xml'),
    '--java', genDir,
    '-A', stageAssetsDir,
    compiledRes,
    '--auto-add-overlay'
  ]);

  // 3. Compile Java sources against android.jar (target Java 11 bytecode for d8 compatibility)
  const javaFiles = [
    path.join(ANDROID_DIR, 'src', 'in', 'railchart', 'viewer', 'MainActivity.java'),
    path.join(genDir, 'in', 'railchart', 'viewer', 'R.java')
  ];
  run('javac', [
    '--release', '11',
    '-cp', androidJar,
    '-d', classesDir,
    ...javaFiles
  ]);

  // 4. Dex bytecode
  const classFiles = fs.readdirSync(path.join(classesDir, 'in', 'railchart', 'viewer'))
    .filter((f) => f.endsWith('.class'))
    .map((f) => path.join(classesDir, 'in', 'railchart', 'viewer', f));
  run(d8, ['--min-api', '24', '--lib', androidJar, '--output', dexDir, ...classFiles]);

  // 5. Add classes.dex to unsigned APK (Python zipfile avoids requiring `zip` binary)
  run('python3', [
    '-c',
    `import zipfile; z=zipfile.ZipFile(${JSON.stringify(unsignedApk)},'a'); z.write(${JSON.stringify(path.join(dexDir, 'classes.dex'))},'classes.dex'); z.close()`
  ]);

  // 6. Zipalign (4-byte alignment)
  run(zipalign, ['-f', '-p', '4', unsignedApk, alignedApk]);

  // 7. Sign APK (uses env keystore in release setups, or generates local debug keystore)
  const keystorePath = process.env.RAILCHART_KEYSTORE_PATH || path.join(BUILD_DIR, 'debug.keystore');
  ensureKeystore(keystorePath);
  run(apksigner, [
    'sign',
    '--ks', keystorePath,
    '--ks-pass', `pass:${process.env.RAILCHART_KEYSTORE_PASS || 'android'}`,
    '--ks-key-alias', process.env.RAILCHART_KEY_ALIAS || 'androiddebugkey',
    '--key-pass', `pass:${process.env.RAILCHART_KEY_PASS || 'android'}`,
    '--out', OUT_APK,
    alignedApk
  ]);

  // 8. Verify signature
  run(apksigner, ['verify', '--verbose', OUT_APK]);

  const sizeKb = (fs.statSync(OUT_APK).size / 1024).toFixed(1);
  console.log(`\nBuilt signed Android APK: ${OUT_APK} (${sizeKb} KB)\n`);
  return OUT_APK;
}

if (require.main === module) {
  buildApk();
}

module.exports = { buildApk };

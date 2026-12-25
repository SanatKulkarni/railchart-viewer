'use strict';

/**
 * Builds a self-contained static bundle in ./dist for GitHub Pages.
 *
 * - Copies public/ assets with relative paths (works under /<repo>/ subpaths).
 * - Exports demo-data.js into a browser script (demo-bundle.js) so Demo Mode
 *   runs 100% client-side with zero backend server required.
 * - Adds .nojekyll so GitHub Pages serves files verbatim.
 */

const fs = require('node:fs');
const path = require('node:path');
const { DEMO_TRAINS, berthCodeFor, buildDemoCoachLayout } = require('../demo-data');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DIST_DIR = path.join(ROOT, 'dist');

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
  html = html.replace(
    '<script src="/app.js"></script>',
    '<script src="./demo-bundle.js"></script>\n  <script src="./app.js"></script>'
  );
  fs.writeFileSync(path.join(DIST_DIR, 'index.html'), html, 'utf8');

  fs.copyFileSync(path.join(PUBLIC_DIR, 'styles.css'), path.join(DIST_DIR, 'styles.css'));
  fs.copyFileSync(path.join(PUBLIC_DIR, 'app.js'), path.join(DIST_DIR, 'app.js'));
  fs.writeFileSync(path.join(DIST_DIR, '.nojekyll'), '', 'utf8');

  // Sanity check that every referenced asset exists in dist/
  for (const file of ['index.html', 'styles.css', 'app.js', 'demo-bundle.js', '.nojekyll']) {
    const full = path.join(DIST_DIR, file);
    if (!fs.existsSync(full)) {
      throw new Error(`Expected built asset missing: ${file}`);
    }
  }

  console.log(`Built static GitHub Pages bundle in ${DIST_DIR}`);
  return { berthCodeFor, distDir: DIST_DIR };
}

if (require.main === module) {
  build();
}

module.exports = { build };

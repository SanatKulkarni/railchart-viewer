'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer, postIrctc, cache } = require('../server');
const {
  normalizeTrainComposition,
  normalizeVacantBerths,
  normalizeCoachComposition,
  findSeatGaps
} = require('../normalizer');

async function withServer(options, fn) {
  cache.clear();
  const server = createServer(options);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('normalizeTrainComposition parses CRIS shape and handles aliases', () => {
  const raw = {
    trainNo: '12952',
    trainName: 'MMCT TEJAS RAJ',
    from: 'ndls',
    to: 'mmct',
    remoteLocation: 'kota',
    chartOneDate: '2026-12-25 08:55',
    cdd: [
      { coachName: 'A1', classCode: '2A', positionFromEngine: 1, vacantBerths: 2 },
      { coachName: 'B1', classCode: '3A', positionFromEngine: 2, vacantBerths: 0 }
    ]
  };
  const out = normalizeTrainComposition(raw, { trainNo: '12952', jDate: '2026-12-25', boardingStation: 'NDLS' });
  assert.equal(out.trainNo, '12952');
  assert.equal(out.from, 'NDLS');
  assert.equal(out.to, 'MMCT');
  assert.equal(out.remoteStation, 'KOTA');
  assert.equal(out.chartPrepared, true);
  assert.equal(out.totalFullVacant, 2);
  assert.deepEqual(out.classes, ['2A', '3A']);
});

test('normalizeTrainComposition sets 404 for CHART_NOT_PREPARED and 422 for IRCTC_ERROR', () => {
  assert.throws(
    () => normalizeTrainComposition({ error: 'Chart not prepared' }),
    (err) => err.code === 'CHART_NOT_PREPARED' && err.status === 404
  );
  assert.throws(
    () => normalizeTrainComposition({ errorMessage: 'Invalid boarding station' }),
    (err) => err.code === 'IRCTC_ERROR' && err.status === 422
  );
});

test('normalizeVacantBerths infers full journey and propagates CHART_NOT_PREPARED', () => {
  const res = normalizeVacantBerths({
    from: 'NDLS',
    to: 'MMCT',
    vbd: [
      { coachName: 'B4', classCode: '3A', berthNumber: 7, berthCode: 'SL', from: 'ndls', to: 'brc' },
      { coachName: 'A1', classCode: '2A', berthNumber: 15, berthCode: 'LB', from: 'ndls', to: 'mmct' }
    ]
  });
  assert.equal(res[0].berthLabel, 'Side Lower');
  assert.equal(res[0].isFullJourney, false);
  assert.equal(res[1].isFullJourney, true);

  assert.throws(
    () => normalizeVacantBerths({ errorMessage: 'Chart not prepared for this train' }),
    (err) => err.code === 'CHART_NOT_PREPARED' && err.status === 404
  );
});

test('normalizeCoachComposition classifies vacant, partial, and occupied berths', () => {
  const out = normalizeCoachComposition(
    {
      bdd: [
        { berthNo: 1, berthCode: 'LB', bsd: [{ from: 'A', to: 'B', occupancy: false }, { from: 'B', to: 'C', occupancy: false }] },
        { berthNo: 2, berthCode: 'MB', bsd: [{ from: 'A', to: 'B', occupancy: true }, { from: 'B', to: 'C', occupancy: false }] },
        { berthNo: 3, berthCode: 'UB', bsd: [{ from: 'A', to: 'B', status: 'booked' }, { from: 'B', to: 'C', occupied: true }] }
      ]
    },
    { trainNo: '12952', coach: 'B1', cls: '3A' }
  );
  assert.equal(out.berths[0].status, 'vacant');
  assert.equal(out.berths[1].status, 'partial');
  assert.equal(out.berths[2].status, 'occupied');
});

test('findSeatGaps finds direct and minimal-hop same-coach paths', () => {
  const route = [
    { code: 'NDLS', name: 'New Delhi' },
    { code: 'KOTA', name: 'Kota' },
    { code: 'BRC', name: 'Vadodara' },
    { code: 'MMCT', name: 'Mumbai Central' }
  ];
  const segments = [
    { coachName: 'B4', classCode: '3A', berthNumber: 7, berthCode: 'SL', from: 'NDLS', to: 'BRC', quota: 'GN' },
    { coachName: 'B4', classCode: '3A', berthNumber: 22, berthCode: 'LB', from: 'BRC', to: 'MMCT', quota: 'GN' },
    { coachName: 'A1', classCode: '2A', berthNumber: 15, berthCode: 'SL', from: 'NDLS', to: 'MMCT', quota: 'CUR' }
  ];
  const gaps = findSeatGaps(route, segments, 'NDLS', 'MMCT', 'ALL');
  assert.equal(gaps.direct.length, 1);
  assert.equal(gaps.direct[0].coachName, 'A1');
  assert.equal(gaps.seatHops.length, 1);
  assert.equal(gaps.seatHops[0].sameCoach, true);
  assert.equal(gaps.seatHops[0].hopCount, 2);
});

test('postIrctc handles Akamai 403 without retry, retries 502/JSON glitches, and handles timeouts', async () => {
  // Akamai 403 -> fail immediately (1 call only)
  let calls = 0;
  await assert.rejects(
    () => postIrctc('trainComposition', { trainNo: '12952' }, {
      retries: 2,
      retryDelayMs: 1,
      fetchImpl: async () => {
        calls++;
        return new Response('<html><title>Access Denied</title>errors.edgesuite.net</html>', {
          status: 403,
          headers: { 'content-type': 'text/html' }
        });
      }
    }),
    (err) => err.code === 'DATACENTER_BLOCKED' && err.status === 403
  );
  assert.equal(calls, 1);

  // HTTP 200 valid JSON mentioning "access denied" MUST NOT be misclassified as Akamai block
  const jsonOk = await postIrctc('trainComposition', { trainNo: '12952' }, {
    retries: 0,
    fetchImpl: async () => new Response(JSON.stringify({ errorMessage: 'Access denied for this date' }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  });
  assert.equal(jsonOk.errorMessage, 'Access denied for this date');

  // HTTP 502 -> retry -> 200 success
  calls = 0;
  const recovered = await postIrctc('trainComposition', { trainNo: '12952' }, {
    retries: 2,
    retryDelayMs: 1,
    fetchImpl: async () => {
      calls++;
      if (calls === 1) return new Response('Bad Gateway', { status: 502 });
      return new Response(JSON.stringify({ trainNo: '12952' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
  });
  assert.equal(calls, 2);
  assert.equal(recovered.trainNo, '12952');

  // Non-JSON HTML maintenance page on HTTP 200 -> retries and fails with INVALID_JSON
  calls = 0;
  await assert.rejects(
    () => postIrctc('trainComposition', { trainNo: '12952' }, {
      retries: 1,
      retryDelayMs: 1,
      fetchImpl: async () => {
        calls++;
        return new Response('<html>Maintenance</html>', { status: 200, headers: { 'content-type': 'text/html' } });
      }
    }),
    (err) => err.code === 'INVALID_JSON' && err.status === 502
  );
  assert.equal(calls, 2);

  // AbortError timeout -> 504 UPSTREAM_TIMEOUT
  await assert.rejects(
    () => postIrctc('trainComposition', { trainNo: '12952' }, {
      retries: 0,
      timeoutMs: 25,
      fetchImpl: async (_url, init) => new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      })
    }),
    (err) => err.code === 'UPSTREAM_TIMEOUT' && err.status === 504
  );
});

test('HTTP validation, method checks, GET/POST parity, and static safety', async () => {
  await withServer({}, async (base) => {
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    assert.ok(health.headers.get('x-request-id'));
    const hJson = await health.json();
    assert.equal(hJson.ok, true);
    assert.equal(hJson.demoTrains.length, 3);

    // Wrong HTTP method -> 405 with Allow
    const badMethod = await fetch(`${base}/api/health`, { method: 'POST' });
    assert.equal(badMethod.status, 405);
    assert.equal(badMethod.headers.get('allow'), 'GET, HEAD');

    // Invalid calendar date (Feb 31) -> 400
    const badDate = await fetch(`${base}/api/train-composition?trainNo=12952&jDate=2026-02-31&boardingStation=NDLS&demo=1`);
    assert.equal(badDate.status, 400);

    // Invalid class code -> 400
    const badCls = await fetch(`${base}/api/vacant-berths?trainNo=12952&jDate=2026-12-25&boardingStation=NDLS&cls=ZZ&demo=1`);
    assert.equal(badCls.status, 400);

    // GET & POST parity on demo endpoints
    const getTc = await fetch(`${base}/api/train-composition?trainNo=12952&jDate=2026-12-25&boardingStation=NDLS&demo=1`).then((r) => r.json());
    const postTc = await fetch(`${base}/api/train-composition`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trainNo: '12952', jDate: '2026-12-25', boardingStation: 'NDLS', demo: true })
    }).then((r) => r.json());
    assert.equal(getTc.trainName, 'MMCT TEJAS RAJ');
    assert.equal(postTc.trainName, getTc.trainName);

    const vb = await fetch(`${base}/api/vacant-berths?trainNo=12952&jDate=2026-12-25&boardingStation=NDLS&cls=3A&demo=1`).then((r) => r.json());
    assert.ok(vb.vacantBerths.every((v) => v.classCode === '3A'));

    const cc = await fetch(`${base}/api/coach-composition?trainNo=12952&jDate=2026-12-25&boardingStation=NDLS&coach=B4&cls=3A&demo=1`).then((r) => r.json());
    assert.equal(cc.totalBerths, 72);

    // Invalid JSON array body -> 400
    const arrBody = await fetch(`${base}/api/train-composition`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '[]'
    });
    assert.equal(arrBody.status, 400);

    // HEAD static file returns 200 with empty body
    const headHtml = await fetch(`${base}/`, { method: 'HEAD' });
    assert.equal(headHtml.status, 200);
    assert.equal((await headHtml.text()), '');

    // Unknown API route -> 404 JSON
    const missingApi = await fetch(`${base}/api/does-not-exist`);
    assert.equal(missingApi.status, 404);
    assert.equal((await missingApi.json()).code, 'NOT_FOUND');

    // Malformed percent encoding -> 400
    const badUri = await fetch(`${base}/%E0%A4%A`);
    assert.equal(badUri.status, 400);
  });
});

test('Live proxy caching, refresh bypass, debug isolation, in-flight dedup, and 404 chart-not-prepared', async () => {
  let upstreamCalls = 0;
  const mockUpstream = async (endpoint, payload) => {
    upstreamCalls++;
    await new Promise((r) => setTimeout(r, 25));
    if (payload.trainNo === '99999') {
      return { error: 'Chart not prepared' };
    }
    if (endpoint === 'trainComposition') {
      return {
        trainNo: payload.trainNo,
        trainName: 'MOCK EXPRESS',
        from: 'NDLS',
        to: 'MMCT',
        remote: payload.boardingStation,
        cdd: [{ coachName: 'B1', classCode: '3A', vacantBerths: 3 }]
      };
    }
    if (endpoint === 'vacantBerth') {
      return {
        from: 'NDLS',
        to: 'MMCT',
        vbd: [{ coachName: 'B1', classCode: '3A', berthNumber: 7, berthCode: 'LB', from: payload.remoteStation, to: 'MMCT' }]
      };
    }
    return {
      bdd: [{ berthNo: 7, berthCode: 'LB', bsd: [{ from: 'NDLS', to: 'MMCT', occupancy: false }] }]
    };
  };

  await withServer({ upstreamPost: mockUpstream }, async (base) => {
    // 5 concurrent identical requests -> only 1 upstream call (deduplicated!)
    const concurrent = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`${base}/api/train-composition?trainNo=12951&jDate=2026-12-25&boardingStation=NDLS`).then(async (r) => ({
          cacheHdr: r.headers.get('x-cache'),
          body: await r.json()
        }))
      )
    );
    assert.equal(upstreamCalls, 1);
    const cachedTimestamps = new Set(concurrent.map((x) => x.body.cachedAt));
    assert.equal(cachedTimestamps.size, 1);

    // Subsequent call hits cache (still 1 upstream call)
    const hitRes = await fetch(`${base}/api/train-composition?trainNo=12951&jDate=2026-12-25&boardingStation=NDLS`);
    assert.equal(hitRes.headers.get('x-cache'), 'HIT');
    assert.equal((await hitRes.json())._raw, undefined);
    assert.equal(upstreamCalls, 1);

    // debug=1 bypasses cache and includes _raw WITHOUT polluting normal cache
    const dbgRes = await fetch(`${base}/api/train-composition?trainNo=12951&jDate=2026-12-25&boardingStation=NDLS&debug=1`);
    assert.equal(dbgRes.headers.get('x-cache'), 'BYPASS');
    assert.ok((await dbgRes.json())._raw);
    assert.equal(upstreamCalls, 2);

    const stillClean = await fetch(`${base}/api/train-composition?trainNo=12951&jDate=2026-12-25&boardingStation=NDLS`).then((r) => r.json());
    assert.equal(stillClean._raw, undefined);
    assert.equal(upstreamCalls, 2);

    // refresh=1 bypasses cache
    const refRes = await fetch(`${base}/api/train-composition?trainNo=12951&jDate=2026-12-25&boardingStation=NDLS&refresh=1`);
    assert.equal(refRes.headers.get('x-cache'), 'MISS');
    assert.equal(upstreamCalls, 3);

    // vacant-berths cache key includes remoteStation
    const vb1 = await fetch(`${base}/api/vacant-berths?trainNo=12951&jDate=2026-12-25&boardingStation=NDLS&remoteStation=NDLS&cls=3A`).then((r) => r.json());
    const vb2 = await fetch(`${base}/api/vacant-berths?trainNo=12951&jDate=2026-12-25&boardingStation=NDLS&remoteStation=KOTA&cls=3A`).then((r) => r.json());
    assert.equal(vb1.vacantBerths[0].from, 'NDLS');
    assert.equal(vb2.vacantBerths[0].from, 'KOTA');
    assert.equal(upstreamCalls, 5);

    // Chart not prepared -> HTTP 404 (not 500!)
    const notPrep = await fetch(`${base}/api/train-composition?trainNo=99999&jDate=2026-12-25&boardingStation=NDLS`);
    assert.equal(notPrep.status, 404);
    assert.equal((await notPrep.json()).code, 'CHART_NOT_PREPARED');
  });
});

test('CORS preflight allows GitHub Pages frontend and build:pages generates valid static bundle', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { build } = require('../scripts/build-pages');

  await withServer({}, async (base) => {
    const preflight = await fetch(`${base}/api/train-composition`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
    assert.match(preflight.headers.get('access-control-allow-methods') || '', /GET/);

    const health = await fetch(`${base}/api/health`);
    assert.equal(health.headers.get('access-control-allow-origin'), '*');
  });

  const { distDir } = build();
  const html = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
  assert.match(html, /\.\/styles\.css/);
  assert.match(html, /\.\/manifest\.webmanifest/);
  assert.match(html, /\.\/icons\/apple-touch-icon\.png/);
  assert.match(html, /\.\/demo-bundle\.js/);
  assert.match(html, /\.\/app\.js/);
  assert.ok(fs.existsSync(path.join(distDir, '.nojekyll')));
  assert.ok(fs.existsSync(path.join(distDir, 'sw.js')));
  const pwaManifest = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.webmanifest'), 'utf8'));
  assert.equal(pwaManifest.display, 'standalone');
  for (const icon of pwaManifest.icons) {
    const buf = fs.readFileSync(path.join(distDir, icon.src.replace(/^\.\//, '')));
    assert.deepEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  }
  assert.ok(fs.existsSync(path.join(distDir, 'railchart-extension.zip')));
  const zipBytes = fs.readFileSync(path.join(distDir, 'railchart-extension.zip'));
  assert.equal(zipBytes.readUInt32LE(0), 0x04034b50); // valid PK zip header
  const bundle = fs.readFileSync(path.join(distDir, 'demo-bundle.js'), 'utf8');
  assert.match(bundle, /window\.RAILCHART_DEMO\s*=/);
  assert.match(bundle, /MMCT TEJAS RAJ/);

  await withServer({}, async (base) => {
    const manifestRes = await fetch(`${base}/manifest.webmanifest`);
    assert.equal(manifestRes.status, 200);
    assert.match(manifestRes.headers.get('content-type') || '', /application\/manifest\+json/);
  });
});

test('MV3 extension build is valid, CSP-safe, and background worker handles cache/dedup/errors', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { buildExtension } = require('../scripts/build-extension');
  const normalizer = require('../normalizer');
  const worker = require('../extension-src/background');

  const { extDir, manifest } = buildExtension();
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.host_permissions.includes('https://www.irctc.co.in/*'));
  assert.ok(manifest.permissions.includes('declarativeNetRequest'));

  // Zero inline <script> bodies inside extension/index.html (strict MV3 CSP) and no webmanifest link
  const extHtml = fs.readFileSync(path.join(extDir, 'index.html'), 'utf8');
  assert.match(extHtml, /\.\/ext-init\.js/);
  assert.match(extHtml, /\.\/demo-bundle\.js/);
  assert.match(extHtml, /\.\/app\.js/);
  assert.doesNotMatch(extHtml, /rel="manifest"/i);
  const inlineScripts = [...extHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.equal(inlineScripts.length, 0);

  // PNG icons have valid PNG magic signature
  for (const iconRel of Object.values(manifest.icons)) {
    const buf = fs.readFileSync(path.join(extDir, iconRel));
    assert.deepEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  }

  // Background worker validates inputs, deduplicates concurrent requests, and caches results
  worker.cache.clear();
  let calls = 0;
  const mockUpstream = async (endpoint, payload) => {
    calls++;
    await new Promise((r) => setTimeout(r, 20));
    if (payload.trainNo === '99999') return { error: 'Chart not prepared' };
    if (endpoint === 'trainComposition') {
      return {
        trainNo: payload.trainNo,
        trainName: 'CSMT SMVT VB SL',
        from: 'CSMT',
        to: 'SMVB',
        remote: payload.boardingStation,
        cdd: [{ coachName: 'B1', classCode: '3A', vacantBerths: 2 }]
      };
    }
    if (endpoint === 'vacantBerth') {
      return {
        from: 'CSMT',
        to: 'SMVB',
        vbd: [{ coachName: 'B1', classCode: '3A', berthNumber: 7, berthCode: 'LB', from: 'CSMT', to: 'PUNE' }]
      };
    }
    return { bdd: [{ berthNo: 7, berthCode: 'LB', bsd: [{ from: 'CSMT', to: 'PUNE', occupancy: false }] }] };
  };

  await assert.rejects(
    () => worker.handleApiMessage('/api/train-composition', { trainNo: '12', jDate: '2026-12-25', boardingStation: 'CSMT' }, { upstreamPost: mockUpstream, normalizer }),
    (err) => err.code === 'INVALID_INPUT' && err.status === 400
  );

  const concurrent = await Promise.all(
    Array.from({ length: 4 }, () =>
      worker.handleApiMessage('/api/train-composition', { trainNo: '27651', jDate: '2026-12-25', boardingStation: 'CSMT' }, { upstreamPost: mockUpstream, normalizer })
    )
  );
  assert.equal(calls, 1);
  assert.equal(concurrent[0].trainName, 'CSMT SMVT VB SL');

  const hit = await worker.handleApiMessage('/api/train-composition', { trainNo: '27651', jDate: '2026-12-25', boardingStation: 'CSMT' }, { upstreamPost: mockUpstream, normalizer });
  assert.equal(hit.cached, true);
  assert.equal(calls, 1);

  const vb = await worker.handleApiMessage('/api/vacant-berths', { trainNo: '27651', jDate: '2026-12-25', boardingStation: 'CSMT', cls: '3A' }, { upstreamPost: mockUpstream, normalizer });
  assert.equal(vb.vacantBerths.length, 1);

  const cc = await worker.handleApiMessage('/api/coach-composition', { trainNo: '27651', jDate: '2026-12-25', boardingStation: 'CSMT', coach: 'B1', cls: '3A' }, { upstreamPost: mockUpstream, normalizer });
  assert.equal(cc.berths[0].status, 'vacant');

  await assert.rejects(
    () => worker.handleApiMessage('/api/train-composition', { trainNo: '99999', jDate: '2026-12-25', boardingStation: 'CSMT' }, { upstreamPost: mockUpstream, normalizer }),
    (err) => err.code === 'CHART_NOT_PREPARED' && err.status === 404
  );
});

test('Android WebView JS bridge handles validation, cache, dedup, retries, and Akamai 403', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const normalizer = require('../normalizer');

  let nativeCalls = 0;
  let responder = () => ({ status: 200, contentType: 'application/json', body: '{}' });

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    RailChartNormalizer: normalizer,
    RailChartAndroid: {
      postIrctc(requestId, endpoint, payloadJson) {
        nativeCalls++;
        const reply = responder(endpoint, JSON.parse(payloadJson));
        setTimeout(() => sandbox.__railchartNativeResolve(requestId, JSON.stringify(reply)), 5);
      }
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const code = fs.readFileSync(path.join(__dirname, '..', 'android', 'android-init.js'), 'utf8');
  vm.runInNewContext(code, sandbox, { filename: 'android-init.js' });
  assert.equal(sandbox.RAILCHART_ANDROID, true);

  // Invalid train number rejected before hitting native bridge
  await assert.rejects(
    () => sandbox.RailChartNativeApi('/api/train-composition', { trainNo: '99', jDate: '2026-12-25', boardingStation: 'CSMT' }),
    (err) => err.code === 'INVALID_INPUT' && err.status === 400
  );
  assert.equal(nativeCalls, 0);

  // Concurrent requests deduplicated + normalized
  responder = (_endpoint, payload) => ({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      trainNo: payload.trainNo,
      trainName: 'CSMT SMVT VB SL',
      from: 'CSMT',
      to: 'SMVB',
      cdd: [{ coachName: 'B1', classCode: '3A', vacantBerths: 2 }]
    })
  });
  const batch = await Promise.all([
    sandbox.RailChartNativeApi('/api/train-composition', { trainNo: '27651', jDate: '2026-12-25', boardingStation: 'CSMT' }),
    sandbox.RailChartNativeApi('/api/train-composition', { trainNo: '27651', jDate: '2026-12-25', boardingStation: 'CSMT' }),
    sandbox.RailChartNativeApi('/api/train-composition', { trainNo: '27651', jDate: '2026-12-25', boardingStation: 'CSMT' })
  ]);
  assert.equal(nativeCalls, 1);
  assert.equal(batch[0].trainName, 'CSMT SMVT VB SL');

  // Cached hit
  const hit = await sandbox.RailChartNativeApi('/api/train-composition', { trainNo: '27651', jDate: '2026-12-25', boardingStation: 'CSMT' });
  assert.equal(hit.cached, true);
  assert.equal(nativeCalls, 1);

  // Akamai 403 fails fast without retry
  nativeCalls = 0;
  responder = () => ({ status: 403, contentType: 'text/html', body: '<html>Access Denied errors.edgesuite.net</html>' });
  await assert.rejects(
    () => sandbox.RailChartNativeApi('/api/train-composition', { trainNo: '12952', jDate: '2026-12-25', boardingStation: 'NDLS' }),
    (err) => err.code === 'DATACENTER_BLOCKED' && err.status === 403
  );
  assert.equal(nativeCalls, 1);

  // Transient 502 retries and recovers
  nativeCalls = 0;
  responder = () => (nativeCalls === 1
    ? { status: 502, contentType: 'text/plain', body: 'Bad Gateway' }
    : { status: 200, contentType: 'application/json', body: JSON.stringify({ error: 'Chart not prepared' }) });
  await assert.rejects(
    () => sandbox.RailChartNativeApi('/api/train-composition', { trainNo: '12301', jDate: '2026-12-25', boardingStation: 'HWH' }),
    (err) => err.code === 'CHART_NOT_PREPARED' && err.status === 404
  );
  assert.equal(nativeCalls, 2);

  // UPSTREAM_TIMEOUT does not stack retries and preserves transport/phase diagnostics
  nativeCalls = 0;
  responder = () => ({
    status: 504,
    code: 'UPSTREAM_TIMEOUT',
    error: 'IRCTC did not respond within 18.0s.',
    transport: 'webview',
    phase: 'fetch',
    elapsedMs: 18042
  });
  await assert.rejects(
    () => sandbox.RailChartNativeApi('/api/train-composition', { trainNo: '22436', jDate: '2026-12-25', boardingStation: 'NDLS' }),
    (err) => err.code === 'UPSTREAM_TIMEOUT' && err.status === 504 && /webview · fetch · 18\.0s/.test(err.message)
  );
  assert.equal(nativeCalls, 1);
});




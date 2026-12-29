'use strict';

/**
 * RailChart — Zero-dependency local proxy server & static web app host.
 *
 * Why local-first?
 * 1. Browsers block direct fetch() calls to irctc.co.in via CORS.
 * 2. IRCTC's edge WAF (Akamai) blocks cloud datacenter IPs (Vercel/AWS/GCP) with HTTP 403.
 * 3. Running this tiny server on your own machine/home Wi-Fi/mobile hotspot sends
 *    requests from your residential IP — no CORS, no 403 block, no captcha, no login.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const {
  normalizeTrainComposition,
  normalizeVacantBerths,
  normalizeCoachComposition,
  findSeatGaps
} = require('./normalizer');
const { DEMO_TRAINS, buildDemoCoachLayout, getDemoTrainList } = require('./demo-data');

const IRCTC_BASE = 'https://www.irctc.co.in/online-charts/api';
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const VALID_CLASSES = new Set(['ALL', '1A', '2A', '3A', '3E', 'SL', 'CC', 'EC', '2S', 'EA', 'FC', 'VC']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};

// Lightweight TTL cache + in-flight request deduplication
const cache = new Map();
const inFlight = new Map();

function getCached(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  return entry;
}

function setCached(key, data, ttlMs) {
  if (cache.size >= 200) {
    const oldestKey = cache.keys().next().value;
    cache.delete(oldestKey);
  }
  const entry = { data, cachedAt: new Date().toISOString(), expiresAt: Date.now() + ttlMs };
  cache.set(key, entry);
  return entry;
}

function makeError(message, status, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function validateTrainNo(trainNo) {
  const t = String(trainNo ?? '').trim();
  if (!/^\d{5}$/.test(t)) {
    throw makeError('Please enter a valid 5-digit train number (e.g., 12952).', 400, 'INVALID_INPUT');
  }
  return t;
}

function validateDate(jDate) {
  const d = String(jDate ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    throw makeError('Please provide journey date in YYYY-MM-DD format.', 400, 'INVALID_INPUT');
  }
  const [y, m, day] = d.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== day) {
    throw makeError(`Invalid calendar date: ${d}.`, 400, 'INVALID_INPUT');
  }
  return d;
}

function validateStation(code, label = 'boarding station') {
  const s = String(code ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9]{2,6}$/.test(s)) {
    throw makeError(`Please provide a valid ${label} code (e.g., NDLS, MMCT).`, 400, 'INVALID_INPUT');
  }
  return s;
}

function validateClass(cls, { allowAll = true } = {}) {
  const c = String(cls ?? (allowAll ? 'ALL' : '')).trim().toUpperCase();
  if (!c || (!allowAll && c === 'ALL') || !VALID_CLASSES.has(c)) {
    throw makeError(`Invalid travel class code: ${c || '(empty)'}.`, 400, 'INVALID_INPUT');
  }
  return c;
}

function validateCoach(coach) {
  const c = String(coach ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9]{1,5}$/.test(c)) {
    throw makeError('Invalid coach code (e.g., B1, A1, H1, C2).', 400, 'INVALID_INPUT');
  }
  return c;
}

function parseBool(val) {
  return val === true || val === '1' || val === 'true';
}

function isAkamaiBlock(status, contentType, text) {
  if (status === 403) return true;
  const isHtml = /text\/html/i.test(contentType || '') || /^\s*<!doctype|^\s*<html/i.test(text || '');
  return isHtml && (/access denied/i.test(text) || /errors\.edgesuite\.net/i.test(text));
}

/**
 * Calls IRCTC online-charts API with browser-like headers, timeout, and retry.
 */
async function postIrctc(endpoint, payload, { retries = 2, timeoutMs = 12000, fetchImpl = fetch, retryDelayMs = 400 } = {}) {
  const url = `${IRCTC_BASE}/${endpoint}`;
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/plain, */*',
          Origin: 'https://www.irctc.co.in',
          Referer: 'https://www.irctc.co.in/online-charts/',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      clearTimeout(timer);

      const contentType = res.headers?.get?.('content-type') || '';
      const text = await res.text();

      if (isAkamaiBlock(res.status, contentType, text)) {
        throw makeError(
          'IRCTC blocked this IP with HTTP 403 (Access Denied). This typically happens on cloud/VPN/datacenter IPs. Run RailChart locally on your home Wi-Fi or mobile network, or switch to Demo Mode.',
          403,
          'DATACENTER_BLOCKED'
        );
      }

      if (!res.ok) {
        lastError = makeError(`IRCTC responded with HTTP ${res.status}.`, res.status >= 500 ? 502 : res.status, 'UPSTREAM_HTTP_ERROR');
        if (res.status >= 500 && attempt < retries) {
          await new Promise((r) => setTimeout(r, retryDelayMs * (attempt + 1)));
          continue;
        }
        throw lastError;
      }

      try {
        return JSON.parse(text);
      } catch {
        lastError = makeError('IRCTC returned non-JSON content (maintenance or temporary glitch).', 502, 'INVALID_JSON');
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, retryDelayMs * (attempt + 1)));
          continue;
        }
        throw lastError;
      }
    } catch (err) {
      clearTimeout(timer);
      if (err.code === 'DATACENTER_BLOCKED') throw err;
      if (err.code === 'UPSTREAM_HTTP_ERROR' && err.status < 500) throw err;

      if (err.name === 'AbortError') {
        lastError = makeError(`Request to IRCTC timed out after ${Math.max(1, Math.round(timeoutMs / 1000))}s.`, 504, 'UPSTREAM_TIMEOUT');
      } else {
        lastError = err;
        if (!lastError.code) lastError.code = 'NETWORK_ERROR';
        if (!lastError.status) lastError.status = 502;
      }
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, retryDelayMs * (attempt + 1)));
        continue;
      }
    }
  }

  throw lastError;
}

/**
 * Fetches with TTL caching and in-flight deduplication.
 * Debug raw responses are kept outside the shared cache so `_raw` never leaks into normal responses.
 */
async function cachedCall(cacheKey, ttlMs, bypassCache, fn) {
  if (!bypassCache) {
    const hit = getCached(cacheKey);
    if (hit) return { data: hit.data, cached: true, cachedAt: hit.cachedAt };
  }

  if (inFlight.has(cacheKey)) {
    const saved = await inFlight.get(cacheKey);
    return { data: saved.data, cached: true, cachedAt: saved.cachedAt };
  }

  const promise = (async () => {
    const data = await fn();
    return setCached(cacheKey, data, ttlMs);
  })();

  inFlight.set(cacheKey, promise);
  try {
    const saved = await promise;
    return { data: saved.data, cached: false, cachedAt: saved.cachedAt };
  } finally {
    inFlight.delete(cacheKey);
  }
}

function sendJson(res, status, payload, extraHeaders = {}, method = 'GET') {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Expose-Headers': 'X-Cache, X-Request-Id',
    ...extraHeaders
  });
  res.end(method === 'HEAD' ? undefined : body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 100_000) {
        reject(makeError('Request body too large.', 413, 'PAYLOAD_TOO_LARGE'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(makeError('Request body must be a JSON object.', 400, 'INVALID_JSON'));
        }
        resolve(parsed);
      } catch {
        reject(makeError('Invalid JSON request body.', 400, 'INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(reqPath, method, res) {
  let decoded;
  try {
    decoded = decodeURIComponent(reqPath === '/' ? '/index.html' : reqPath);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  const safePath = path.normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, `.${path.sep}${safePath.replace(/^[/\\]+/, '')}`);
  if (!fullPath.startsWith(PUBLIC_DIR + path.sep) && fullPath !== PUBLIC_DIR) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      if (err.code === 'ENOENT' && !path.extname(safePath)) {
        fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (err2, fallback) => {
          if (err2) {
            res.writeHead(404);
            res.end(method === 'HEAD' ? undefined : 'Not found');
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(method === 'HEAD' ? undefined : fallback);
        });
        return;
      }
      res.writeHead(404);
      res.end(method === 'HEAD' ? undefined : 'Not found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': content.length
    });
    res.end(method === 'HEAD' ? undefined : content);
  });
}

async function readParams(req, parsedUrl) {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return Object.fromEntries(parsedUrl.searchParams);
  }
  return readJsonBody(req);
}

function createServer({ upstreamPost = postIrctc, logger = null } = {}) {
  return http.createServer(async (req, res) => {
    const start = Date.now();
    const requestId = crypto.randomBytes(6).toString('hex');
    res.setHeader('X-Request-Id', requestId);

    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const debug = parseBool(parsedUrl.searchParams.get('debug'));

    res.on('finish', () => {
      if (logger) {
        logger(`[${requestId}] ${req.method} ${pathname} -> ${res.statusCode} (${Date.now() - start}ms)`);
      }
    });

    try {
      // CORS preflight for static GitHub Pages frontend calling a local proxy
      if (pathname.startsWith('/api/') && req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Max-Age': '86400'
        });
        res.end();
        return;
      }

      // /api/health
      if (pathname === '/api/health') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          return sendJson(res, 405, { error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, HEAD' }, req.method);
        }
        return sendJson(res, 200, {
          ok: true,
          cacheEntries: cache.size,
          inFlightRequests: inFlight.size,
          demoTrains: getDemoTrainList(),
          uptimeSec: Math.round(process.uptime())
        }, {}, req.method);
      }

      // /api/train-composition
      if (pathname === '/api/train-composition') {
        if (req.method !== 'GET' && req.method !== 'POST') {
          return sendJson(res, 405, { error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, POST' }, req.method);
        }
        const body = await readParams(req, parsedUrl);
        const trainNo = validateTrainNo(body.trainNo);
        const jDate = validateDate(body.jDate);
        const boardingStation = validateStation(body.boardingStation);
        const useDemo = parseBool(body.demo);
        const bypassCache = parseBool(body.refresh) || debug;

        if (useDemo) {
          const train = DEMO_TRAINS[trainNo];
          if (!train) {
            return sendJson(res, 404, {
              error: `Train ${trainNo} is not in the offline demo catalog. Try 12952, 12301, or 22436 — or switch to Live mode.`,
              code: 'DEMO_TRAIN_NOT_FOUND'
            });
          }
          const classes = Array.from(new Set(train.coaches.map((c) => c.classCode)));
          const totalFullVacant = train.coaches.reduce((acc, c) => acc + c.vacantBerths, 0);
          return sendJson(res, 200, {
            ...train,
            boardingStation: train.route.some((r) => r.code === boardingStation) ? boardingStation : train.boardingStation,
            classes,
            totalFullVacant,
            demo: true,
            cached: false,
            cachedAt: new Date().toISOString()
          });
        }

        const key = `tc:${trainNo}:${jDate}:${boardingStation}`;
        if (debug) {
          const raw = await upstreamPost('trainComposition', { trainNo, jDate, boardingStation });
          const normalized = normalizeTrainComposition(raw, { trainNo, jDate, boardingStation });
          return sendJson(
            res,
            200,
            { ...normalized, _raw: raw, demo: false, cached: false, cachedAt: new Date().toISOString() },
            { 'X-Cache': 'BYPASS' }
          );
        }

        const result = await cachedCall(key, 5 * 60 * 1000, bypassCache, async () => {
          const raw = await upstreamPost('trainComposition', { trainNo, jDate, boardingStation });
          return normalizeTrainComposition(raw, { trainNo, jDate, boardingStation });
        });

        return sendJson(
          res,
          200,
          { ...result.data, demo: false, cached: result.cached, cachedAt: result.cachedAt },
          { 'X-Cache': result.cached ? 'HIT' : 'MISS' }
        );
      }

      // /api/vacant-berths
      if (pathname === '/api/vacant-berths') {
        if (req.method !== 'GET' && req.method !== 'POST') {
          return sendJson(res, 405, { error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, POST' }, req.method);
        }
        const body = await readParams(req, parsedUrl);
        const trainNo = validateTrainNo(body.trainNo);
        const jDate = validateDate(body.jDate);
        const boardingStation = validateStation(body.boardingStation);
        const cls = validateClass(body.cls || 'ALL', { allowAll: true });
        const chartType = Number(body.chartType || 1) === 2 ? 2 : 1;
        const remoteStation = body.remoteStation ? validateStation(body.remoteStation, 'remote station') : boardingStation;
        const trainSourceStation = body.trainSourceStation ? validateStation(body.trainSourceStation, 'train source station') : boardingStation;
        const useDemo = parseBool(body.demo);
        const bypassCache = parseBool(body.refresh) || debug;

        if (useDemo) {
          const train = DEMO_TRAINS[trainNo];
          if (!train) {
            return sendJson(res, 404, { error: 'Demo train not found.', code: 'DEMO_TRAIN_NOT_FOUND' });
          }
          const segments = train.vacantSegments.filter((s) => cls === 'ALL' || s.classCode === cls);
          return sendJson(res, 200, {
            trainNo,
            cls,
            chartType,
            vacantBerths: segments,
            demo: true,
            cached: false,
            cachedAt: new Date().toISOString()
          });
        }

        const key = `vb:${trainNo}:${jDate}:${boardingStation}:${remoteStation}:${trainSourceStation}:${cls}:${chartType}`;
        const upstreamPayload = { trainNo, boardingStation, remoteStation, trainSourceStation, jDate, cls, chartType };
        if (debug) {
          const raw = await upstreamPost('vacantBerth', upstreamPayload);
          const vacantBerths = normalizeVacantBerths(raw, cls);
          return sendJson(
            res,
            200,
            { trainNo, cls, chartType, vacantBerths, _raw: raw, demo: false, cached: false, cachedAt: new Date().toISOString() },
            { 'X-Cache': 'BYPASS' }
          );
        }

        const result = await cachedCall(key, 2 * 60 * 1000, bypassCache, async () => {
          const raw = await upstreamPost('vacantBerth', upstreamPayload);
          const vacantBerths = normalizeVacantBerths(raw, cls);
          return { trainNo, cls, chartType, vacantBerths };
        });

        return sendJson(
          res,
          200,
          { ...result.data, demo: false, cached: result.cached, cachedAt: result.cachedAt },
          { 'X-Cache': result.cached ? 'HIT' : 'MISS' }
        );
      }

      // /api/coach-composition
      if (pathname === '/api/coach-composition') {
        if (req.method !== 'GET' && req.method !== 'POST') {
          return sendJson(res, 405, { error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, POST' }, req.method);
        }
        const body = await readParams(req, parsedUrl);
        const trainNo = validateTrainNo(body.trainNo);
        const jDate = validateDate(body.jDate);
        const boardingStation = validateStation(body.boardingStation);
        const coach = validateCoach(body.coach);
        const cls = body.cls ? validateClass(body.cls, { allowAll: false }) : '';
        const remoteStation = body.remoteStation ? validateStation(body.remoteStation, 'remote station') : boardingStation;
        const trainSourceStation = body.trainSourceStation ? validateStation(body.trainSourceStation, 'train source station') : boardingStation;
        const useDemo = parseBool(body.demo);
        const bypassCache = parseBool(body.refresh) || debug;

        if (useDemo) {
          const train = DEMO_TRAINS[trainNo];
          const layout = train ? buildDemoCoachLayout(train, coach) : null;
          if (!layout) {
            return sendJson(res, 404, { error: 'Demo coach not found.', code: 'DEMO_COACH_NOT_FOUND' });
          }
          return sendJson(res, 200, { ...layout, cached: false, cachedAt: new Date().toISOString() });
        }

        const key = `cc:${trainNo}:${jDate}:${boardingStation}:${remoteStation}:${trainSourceStation}:${coach}`;
        const upstreamPayload = { trainNo, boardingStation, remoteStation, trainSourceStation, jDate, coach, cls };
        if (debug) {
          const raw = await upstreamPost('coachComposition', upstreamPayload);
          const normalized = normalizeCoachComposition(raw, { trainNo, coach, cls });
          return sendJson(
            res,
            200,
            { ...normalized, _raw: raw, demo: false, cached: false, cachedAt: new Date().toISOString() },
            { 'X-Cache': 'BYPASS' }
          );
        }

        const result = await cachedCall(key, 5 * 60 * 1000, bypassCache, async () => {
          const raw = await upstreamPost('coachComposition', upstreamPayload);
          return normalizeCoachComposition(raw, { trainNo, coach, cls });
        });

        return sendJson(
          res,
          200,
          { ...result.data, demo: false, cached: result.cached, cachedAt: result.cachedAt },
          { 'X-Cache': result.cached ? 'HIT' : 'MISS' }
        );
      }

      // /api/seat-gaps
      if (pathname === '/api/seat-gaps') {
        if (req.method !== 'POST') {
          return sendJson(res, 405, { error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'POST' }, req.method);
        }
        const body = await readJsonBody(req);
        const route = Array.isArray(body.route) ? body.route : [];
        const segments = Array.isArray(body.segments) ? body.segments : [];
        const from = validateStation(body.from, 'from station');
        const to = validateStation(body.to, 'to station');
        const cls = validateClass(body.cls || 'ALL', { allowAll: true });
        return sendJson(res, 200, findSeatGaps(route, segments, from, to, cls));
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: 'API route not found.', code: 'NOT_FOUND' }, {}, req.method);
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        return serveStatic(pathname, req.method, res);
      }

      return sendJson(res, 405, { error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, HEAD' }, req.method);
    } catch (err) {
      const status = Number.isInteger(err.status) ? err.status : 500;
      const code = err.code || (status === 400 ? 'INVALID_INPUT' : 'SERVER_ERROR');
      return sendJson(res, status, { error: err.message || 'Unexpected error.', code, requestId }, {}, req.method);
    }
  });
}

if (require.main === module) {
  const server = createServer({ logger: (line) => console.log(line) });
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`\n🚆 RailChart running at http://localhost:${PORT}`);
    console.log('   Live mode proxies IRCTC online-charts from your own IP.');
    console.log('   Demo mode ships with trains 12952, 12301, and 22436.\n');
  });
}

module.exports = { createServer, postIrctc, cache, inFlight };

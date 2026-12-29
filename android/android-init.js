'use strict';

/**
 * RailChart Android WebView bridge bootstrap.
 * Reuses RailChartNormalizer directly so parsing, validation, caching,
 * deduplication, retries, and Akamai 403 detection stay identical to
 * the Node.js proxy and Chrome MV3 extension.
 */

(function () {
  if (!window.RailChartAndroid) return;

  window.RAILCHART_ANDROID = true;

  const VALID_CLASSES = new Set(['ALL', '1A', '2A', '3A', '3E', 'SL', 'CC', 'EC', '2S', 'EA', 'FC', 'VC']);
  const cache = new Map();
  const inFlight = new Map();
  const pendingNative = new Map();
  let reqSeq = 0;

  function makeError(message, status, code) {
    const err = new Error(message);
    err.status = status;
    err.code = code;
    return err;
  }

  window.__railchartNativeResolve = function (requestId, payloadJson) {
    const entry = pendingNative.get(requestId);
    if (!entry) return;
    pendingNative.delete(requestId);
    try {
      entry.resolve(JSON.parse(payloadJson));
    } catch {
      entry.reject(makeError('Invalid bridge response.', 502, 'BRIDGE_ERROR'));
    }
  };

  function nativePost(endpoint, payload, signal) {
    if (signal?.aborted) {
      const e = new Error('Aborted');
      e.name = 'AbortError';
      return Promise.reject(e);
    }

    return new Promise((resolve, reject) => {
      const requestId = `rc_${++reqSeq}_${Date.now()}`;
      const onAbort = () => {
        pendingNative.delete(requestId);
        const e = new Error('Aborted');
        e.name = 'AbortError';
        reject(e);
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });

      pendingNative.set(requestId, {
        resolve: (val) => {
          if (signal) signal.removeEventListener('abort', onAbort);
          resolve(val);
        },
        reject: (err) => {
          if (signal) signal.removeEventListener('abort', onAbort);
          reject(err);
        }
      });

      try {
        window.RailChartAndroid.postIrctc(requestId, endpoint, JSON.stringify(payload || {}));
      } catch (err) {
        pendingNative.delete(requestId);
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(makeError(err?.message || 'Native bridge call failed.', 502, 'BRIDGE_ERROR'));
      }
    });
  }

  function isAkamaiBlock(status, contentType, text) {
    if (status === 403) return true;
    const isHtml = /text\/html/i.test(contentType || '') || /^\s*<!doctype|^\s*<html/i.test(text || '');
    return isHtml && (/access denied/i.test(text) || /errors\.edgesuite\.net/i.test(text));
  }

  function formatDiag(res) {
    const parts = [];
    if (res?.transport) parts.push(res.transport);
    if (res?.phase) parts.push(res.phase);
    if (typeof res?.elapsedMs === 'number' && res.elapsedMs > 0) {
      parts.push(`${(res.elapsedMs / 1000).toFixed(1)}s`);
    }
    return parts.length ? ` (${parts.join(' · ')})` : '';
  }

  async function postIrctc(endpoint, payload, signal) {
    const retries = 1;
    let lastError;

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await nativePost(endpoint, payload, signal);
        const diag = formatDiag(res);
        if (res.code === 'UPSTREAM_TIMEOUT') {
          // Do not stack multiple long timeouts automatically — surface cleanly so user can tap Retry
          throw makeError(`${res.error || 'Request to IRCTC timed out.'}${diag}`, 504, 'UPSTREAM_TIMEOUT');
        } else if (res.code === 'NETWORK_ERROR') {
          lastError = makeError(`${res.error || 'Network error contacting IRCTC.'}${diag}`, 502, 'NETWORK_ERROR');
        } else if (isAkamaiBlock(res.status, res.contentType, res.body)) {
          throw makeError(
            `IRCTC blocked this request with HTTP 403 (Access Denied). Try turning off any VPN/Private DNS and retry on mobile data or home Wi-Fi.${diag}`,
            403,
            'DATACENTER_BLOCKED'
          );
        } else if (res.status < 200 || res.status >= 300) {
          lastError = makeError(`IRCTC responded with HTTP ${res.status}.${diag}`, res.status >= 500 ? 502 : res.status, 'UPSTREAM_HTTP_ERROR');
          if (res.status < 500) throw lastError;
        } else {
          try {
            return JSON.parse(res.body || '{}');
          } catch {
            lastError = makeError(`IRCTC returned non-JSON content (maintenance or temporary glitch).${diag}`, 502, 'INVALID_JSON');
          }
        }
      } catch (err) {
        if (err.name === 'AbortError' || err.code === 'DATACENTER_BLOCKED' || err.code === 'UPSTREAM_TIMEOUT') throw err;
        if (err.code === 'UPSTREAM_HTTP_ERROR' && err.status < 500) throw err;
        lastError = err;
      }

      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      }
    }

    throw lastError;
  }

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
    if (cache.size >= 150) cache.delete(cache.keys().next().value);
    const entry = { data, cachedAt: new Date().toISOString(), expiresAt: Date.now() + ttlMs };
    cache.set(key, entry);
    return entry;
  }

  async function cachedCall(key, ttlMs, bypassCache, fn) {
    if (!bypassCache) {
      const hit = getCached(key);
      if (hit) return { data: hit.data, cached: true, cachedAt: hit.cachedAt };
    }
    if (inFlight.has(key)) {
      const saved = await inFlight.get(key);
      return { data: saved.data, cached: true, cachedAt: saved.cachedAt };
    }
    const promise = (async () => setCached(key, await fn(), ttlMs))();
    inFlight.set(key, promise);
    try {
      const saved = await promise;
      return { data: saved.data, cached: false, cachedAt: saved.cachedAt };
    } finally {
      inFlight.delete(key);
    }
  }

  function validateTrainNo(trainNo) {
    const t = String(trainNo ?? '').trim();
    if (!/^\d{5}$/.test(t)) throw makeError('Please enter a valid 5-digit train number.', 400, 'INVALID_INPUT');
    return t;
  }

  function validateDate(jDate) {
    const d = String(jDate ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw makeError('Please provide journey date in YYYY-MM-DD format.', 400, 'INVALID_INPUT');
    const [y, m, day] = d.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, day));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== day) {
      throw makeError(`Invalid calendar date: ${d}.`, 400, 'INVALID_INPUT');
    }
    return d;
  }

  function validateStation(code, label = 'boarding station') {
    const s = String(code ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9]{2,6}$/.test(s)) throw makeError(`Please provide a valid ${label} code.`, 400, 'INVALID_INPUT');
    return s;
  }

  function validateClass(cls, allowAll = true) {
    const c = String(cls ?? (allowAll ? 'ALL' : '')).trim().toUpperCase();
    if (!c || (!allowAll && c === 'ALL') || !VALID_CLASSES.has(c)) {
      throw makeError(`Invalid travel class code: ${c || '(empty)'}.`, 400, 'INVALID_INPUT');
    }
    return c;
  }

  window.RailChartNativeApi = async function (path, body = {}, signal) {
    const norm = globalThis.RailChartNormalizer;
    const bypassCache = body.refresh === true || body.refresh === '1' || body.refresh === 'true';

    if (path === '/api/train-composition') {
      const trainNo = validateTrainNo(body.trainNo);
      const jDate = validateDate(body.jDate);
      const boardingStation = validateStation(body.boardingStation);
      const key = `tc:${trainNo}:${jDate}:${boardingStation}`;
      const result = await cachedCall(key, 5 * 60 * 1000, bypassCache, async () => {
        const raw = await postIrctc('trainComposition', { trainNo, jDate, boardingStation }, signal);
        return norm.normalizeTrainComposition(raw, { trainNo, jDate, boardingStation });
      });
      return { ...result.data, demo: false, cached: result.cached, cachedAt: result.cachedAt };
    }

    if (path === '/api/vacant-berths') {
      const trainNo = validateTrainNo(body.trainNo);
      const jDate = validateDate(body.jDate);
      const boardingStation = validateStation(body.boardingStation);
      const cls = validateClass(body.cls || 'ALL', true);
      const chartType = Number(body.chartType || 1) === 2 ? 2 : 1;
      const remoteStation = body.remoteStation ? validateStation(body.remoteStation, 'remote station') : boardingStation;
      const trainSourceStation = body.trainSourceStation ? validateStation(body.trainSourceStation, 'train source station') : boardingStation;
      const key = `vb:${trainNo}:${jDate}:${boardingStation}:${remoteStation}:${trainSourceStation}:${cls}:${chartType}`;
      const payload = { trainNo, boardingStation, remoteStation, trainSourceStation, jDate, cls, chartType };
      const result = await cachedCall(key, 2 * 60 * 1000, bypassCache, async () => {
        const raw = await postIrctc('vacantBerth', payload, signal);
        const vacantBerths = norm.normalizeVacantBerths(raw, cls);
        return { trainNo, cls, chartType, vacantBerths };
      });
      return { ...result.data, demo: false, cached: result.cached, cachedAt: result.cachedAt };
    }

    if (path === '/api/coach-composition') {
      const trainNo = validateTrainNo(body.trainNo);
      const jDate = validateDate(body.jDate);
      const boardingStation = validateStation(body.boardingStation);
      const coach = String(body.coach ?? '').trim().toUpperCase();
      if (!/^[A-Z0-9]{1,5}$/.test(coach)) throw makeError('Invalid coach code.', 400, 'INVALID_INPUT');
      const cls = body.cls ? validateClass(body.cls, false) : '';
      const remoteStation = body.remoteStation ? validateStation(body.remoteStation, 'remote station') : boardingStation;
      const trainSourceStation = body.trainSourceStation ? validateStation(body.trainSourceStation, 'train source station') : boardingStation;
      const key = `cc:${trainNo}:${jDate}:${boardingStation}:${remoteStation}:${trainSourceStation}:${coach}`;
      const payload = { trainNo, boardingStation, remoteStation, trainSourceStation, jDate, coach, cls };
      const result = await cachedCall(key, 5 * 60 * 1000, bypassCache, async () => {
        const raw = await postIrctc('coachComposition', payload, signal);
        return norm.normalizeCoachComposition(raw, { trainNo, coach, cls });
      });
      return { ...result.data, demo: false, cached: result.cached, cachedAt: result.cachedAt };
    }

    throw makeError(`Unknown Android bridge route: ${path}`, 404, 'NOT_FOUND');
  };
})();

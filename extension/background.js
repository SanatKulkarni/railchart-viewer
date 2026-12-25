'use strict';

/**
 * RailChart Manifest V3 Service Worker.
 *
 * - Opens/focuses index.html in a full browser tab when clicking the toolbar icon.
 * - Installs a session declarativeNetRequest rule scoped ONLY to this extension's
 *   own initiator domain so IRCTC online-charts API calls carry the expected
 *   Origin & Referer headers without affecting normal browsing.
 * - Fetches live IRCTC reservation charts using your own browser IP (no CORS,
 *   no datacenter 403 block, no local server required) with TTL caching,
 *   in-flight request deduplication, retries, and clean error classification.
 */

if (typeof importScripts === 'function') {
  importScripts('./normalizer.js');
}

const IRCTC_BASE = 'https://www.irctc.co.in/online-charts/api';
const DNR_RULE_ID = 1001;
const VALID_CLASSES = new Set(['ALL', '1A', '2A', '3A', '3E', 'SL', 'CC', 'EC', '2S', 'EA', 'FC', 'VC']);

const cache = new Map();
const inFlight = new Map();

function getNormalizer() {
  return globalThis.RailChartNormalizer;
}

function makeError(message, status, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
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
  if (cache.size >= 200) {
    cache.delete(cache.keys().next().value);
  }
  const entry = { data, cachedAt: new Date().toISOString(), expiresAt: Date.now() + ttlMs };
  cache.set(key, entry);
  return entry;
}

function validateTrainNo(trainNo) {
  const t = String(trainNo ?? '').trim();
  if (!/^\d{5}$/.test(t)) {
    throw makeError('Please enter a valid 5-digit train number (e.g., 27651 or 12952).', 400, 'INVALID_INPUT');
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
    throw makeError(`Please provide a valid ${label} code (e.g., CSMT, NDLS, MMCT).`, 400, 'INVALID_INPUT');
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

function isAkamaiBlock(status, contentType, text) {
  if (status === 403) return true;
  const isHtml = /text\/html/i.test(contentType || '') || /^\s*<!doctype|^\s*<html/i.test(text || '');
  return isHtml && (/access denied/i.test(text) || /errors\.edgesuite\.net/i.test(text));
}

async function ensureIrctcHeaderRule() {
  if (typeof chrome === 'undefined' || !chrome.declarativeNetRequest?.updateSessionRules || !chrome.runtime?.id) {
    return;
  }
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [DNR_RULE_ID],
      addRules: [
        {
          id: DNR_RULE_ID,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'Origin', operation: 'set', value: 'https://www.irctc.co.in' },
              { header: 'Referer', operation: 'set', value: 'https://www.irctc.co.in/online-charts/' }
            ]
          },
          condition: {
            urlFilter: '||www.irctc.co.in/online-charts/api/*',
            initiatorDomains: [chrome.runtime.id],
            resourceTypes: ['xmlhttprequest']
          }
        }
      ]
    });
  } catch (err) {
    console.warn('RailChart header rule setup skipped:', err?.message || err);
  }
}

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
          Accept: 'application/json, text/plain, */*'
        },
        body: JSON.stringify(payload),
        credentials: 'omit',
        signal: controller.signal
      });
      clearTimeout(timer);

      const contentType = res.headers?.get?.('content-type') || '';
      const text = await res.text();

      if (isAkamaiBlock(res.status, contentType, text)) {
        throw makeError(
          'IRCTC blocked this request with HTTP 403 (Access Denied). If you are on a VPN or corporate proxy, disable it and retry — IRCTC normally allows residential/mobile IPs.',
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

async function handleApiMessage(path, body = {}, { upstreamPost = postIrctc, normalizer = getNormalizer() } = {}) {
  const bypassCache = body.refresh === true || body.refresh === '1' || body.refresh === 'true';

  if (path === '/api/train-composition') {
    const trainNo = validateTrainNo(body.trainNo);
    const jDate = validateDate(body.jDate);
    const boardingStation = validateStation(body.boardingStation);
    const key = `tc:${trainNo}:${jDate}:${boardingStation}`;

    const result = await cachedCall(key, 5 * 60 * 1000, bypassCache, async () => {
      const raw = await upstreamPost('trainComposition', { trainNo, jDate, boardingStation });
      return normalizer.normalizeTrainComposition(raw, { trainNo, jDate, boardingStation });
    });

    return { ...result.data, demo: false, cached: result.cached, cachedAt: result.cachedAt };
  }

  if (path === '/api/vacant-berths') {
    const trainNo = validateTrainNo(body.trainNo);
    const jDate = validateDate(body.jDate);
    const boardingStation = validateStation(body.boardingStation);
    const cls = validateClass(body.cls || 'ALL', { allowAll: true });
    const chartType = Number(body.chartType || 1) === 2 ? 2 : 1;
    const remoteStation = body.remoteStation ? validateStation(body.remoteStation, 'remote station') : boardingStation;
    const trainSourceStation = body.trainSourceStation ? validateStation(body.trainSourceStation, 'train source station') : boardingStation;
    const key = `vb:${trainNo}:${jDate}:${boardingStation}:${remoteStation}:${trainSourceStation}:${cls}:${chartType}`;
    const payload = { trainNo, boardingStation, remoteStation, trainSourceStation, jDate, cls, chartType };

    const result = await cachedCall(key, 2 * 60 * 1000, bypassCache, async () => {
      const raw = await upstreamPost('vacantBerth', payload);
      const vacantBerths = normalizer.normalizeVacantBerths(raw, cls);
      return { trainNo, cls, chartType, vacantBerths };
    });

    return { ...result.data, demo: false, cached: result.cached, cachedAt: result.cachedAt };
  }

  if (path === '/api/coach-composition') {
    const trainNo = validateTrainNo(body.trainNo);
    const jDate = validateDate(body.jDate);
    const boardingStation = validateStation(body.boardingStation);
    const coach = validateCoach(body.coach);
    const cls = body.cls ? validateClass(body.cls, { allowAll: false }) : '';
    const remoteStation = body.remoteStation ? validateStation(body.remoteStation, 'remote station') : boardingStation;
    const trainSourceStation = body.trainSourceStation ? validateStation(body.trainSourceStation, 'train source station') : boardingStation;
    const key = `cc:${trainNo}:${jDate}:${boardingStation}:${remoteStation}:${trainSourceStation}:${coach}`;
    const payload = { trainNo, boardingStation, remoteStation, trainSourceStation, jDate, coach, cls };

    const result = await cachedCall(key, 5 * 60 * 1000, bypassCache, async () => {
      const raw = await upstreamPost('coachComposition', payload);
      return normalizer.normalizeCoachComposition(raw, { trainNo, coach, cls });
    });

    return { ...result.data, demo: false, cached: result.cached, cachedAt: result.cachedAt };
  }

  throw makeError(`Unknown extension API route: ${path}`, 404, 'NOT_FOUND');
}

async function openOrFocusAppTab() {
  const url = chrome.runtime.getURL('index.html');
  const tabs = await chrome.tabs.query({ url: `${url}*` });
  if (tabs.length > 0 && tabs[0].id !== undefined) {
    await chrome.tabs.update(tabs[0].id, { active: true });
    if (tabs[0].windowId !== undefined) {
      await chrome.windows.update(tabs[0].windowId, { focused: true });
    }
    return;
  }
  await chrome.tabs.create({ url });
}

if (typeof chrome !== 'undefined' && chrome.runtime) {
  chrome.runtime.onInstalled.addListener(() => {
    ensureIrctcHeaderRule();
  });
  chrome.runtime.onStartup?.addListener(() => {
    ensureIrctcHeaderRule();
  });
  ensureIrctcHeaderRule();

  chrome.action?.onClicked.addListener(() => {
    openOrFocusAppTab().catch((err) => console.error('Failed to open RailChart tab:', err));
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== 'RAILCHART_API') return false;
    (async () => {
      await ensureIrctcHeaderRule();
      const data = await handleApiMessage(message.path, message.body || {});
      sendResponse({ ok: true, data });
    })().catch((err) => {
      sendResponse({
        ok: false,
        error: err?.message || 'Unexpected extension error.',
        code: err?.code || 'EXTENSION_ERROR',
        status: Number.isInteger(err?.status) ? err.status : 502
      });
    });
    return true; // keep message channel open for async response
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { handleApiMessage, postIrctc, cache, inFlight };
}

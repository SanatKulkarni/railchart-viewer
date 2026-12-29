'use strict';

/**
 * RailChart — Glitch-free SPA controller.
 *
 * Anti-glitch guarantees:
 * 1. Every navigation state (mode, train, date, boarding station, class, tab, coach)
 *    is stored in the URL hash (#...) so Back/Forward and page refresh never reset your session.
 * 2. Native inputs + chip buttons replace fragile autocomplete dropdowns.
 * 3. In-memory cache + AbortController prevent race conditions when tapping quickly.
 * 4. Errors appear inline and NEVER wipe out the previously loaded chart.
 * 5. Recent searches and last form draft persist in localStorage.
 */

const STORAGE_RECENT_KEY = 'railchart.recent.v1';
const STORAGE_DRAFT_KEY = 'railchart.draft.v1';
const STORAGE_THEME_KEY = 'railchart.theme.v1';
const STORAGE_PROXY_KEY = 'railchart.proxy.v1';

const STATIC_DEMO = typeof window !== 'undefined' ? window.RAILCHART_DEMO || null : null;
const IS_EXTENSION = Boolean(
  typeof window !== 'undefined' &&
  window.RAILCHART_EXT &&
  typeof chrome !== 'undefined' &&
  chrome.runtime &&
  typeof chrome.runtime.sendMessage === 'function'
);
const IS_ANDROID_APP = Boolean(
  typeof window !== 'undefined' &&
  window.RAILCHART_ANDROID &&
  typeof window.RailChartNativeApi === 'function'
);
const IS_STATIC_PAGES = Boolean(STATIC_DEMO && !IS_EXTENSION && !IS_ANDROID_APP);

const state = {
  mode: 'demo',
  trainNo: '12952',
  boardingStation: 'NDLS',
  jDate: formatDateOffset(0),
  cls: 'ALL',
  tab: 'overview',
  coach: '',
  proxyBase: '',
  chart: null,
  vacantBerths: [],
  coachLayouts: new Map(),
  selectedBerthNo: null,
  lastCachedInfo: '',
  activeAbort: null
};

const el = (id) => document.getElementById(id);

function formatDateOffset(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function showToast(msg) {
  const node = el('toast');
  node.textContent = msg;
  node.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => node.classList.add('hidden'), 2400);
}

/* ---------------- Theme ---------------- */
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const isDark = theme === 'dark';
  el('theme-icon-sun').classList.toggle('hidden', isDark);
  el('theme-icon-moon').classList.toggle('hidden', !isDark);
  try { localStorage.setItem(STORAGE_THEME_KEY, theme); } catch {}
}

function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem(STORAGE_THEME_KEY); } catch {}
  if (!saved && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    saved = 'dark';
  }
  applyTheme(saved || 'light');
}

/* ---------------- History & URL Hash Sync ---------------- */
function readHashState() {
  const raw = window.location.hash.replace(/^#/, '');
  if (!raw) return null;
  const params = new URLSearchParams(raw);
  return {
    mode: params.get('mode') === 'live' ? 'live' : 'demo',
    trainNo: params.get('train') || '',
    boardingStation: (params.get('stn') || '').toUpperCase(),
    jDate: params.get('date') || '',
    cls: (params.get('cls') || 'ALL').toUpperCase(),
    tab: params.get('tab') || 'overview',
    coach: (params.get('coach') || '').toUpperCase()
  };
}

function writeHashState(replace = false) {
  if (!state.chart) {
    if (!replace && window.location.hash) {
      history.pushState({ view: 'home' }, '', window.location.pathname + window.location.search);
    }
    return;
  }
  const params = new URLSearchParams({
    mode: state.mode,
    train: state.chart.trainNo,
    date: state.jDate,
    stn: state.boardingStation,
    cls: state.cls,
    tab: state.tab
  });
  if (state.coach) params.set('coach', state.coach);
  const nextHash = `#${params.toString()}`;
  if (window.location.hash === nextHash) return;
  if (replace) {
    history.replaceState({ view: 'chart' }, '', nextHash);
  } else {
    history.pushState({ view: 'chart' }, '', nextHash);
  }
}

/* ---------------- Local Storage (Drafts & Recents) ---------------- */
function saveDraft() {
  try {
    localStorage.setItem(
      STORAGE_DRAFT_KEY,
      JSON.stringify({
        mode: state.mode,
        trainNo: el('input-train').value.trim(),
        boardingStation: el('input-station').value.trim().toUpperCase(),
        jDate: el('input-date').value
      })
    );
  } catch {}
}

function loadDraft() {
  try {
    const raw = localStorage.getItem(STORAGE_DRAFT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function loadProxyBase() {
  try {
    return (localStorage.getItem(STORAGE_PROXY_KEY) || '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function saveProxyBase(val) {
  const clean = String(val || '').trim().replace(/\/+$/, '');
  state.proxyBase = clean;
  try { localStorage.setItem(STORAGE_PROXY_KEY, clean); } catch {}
}

function getRecents() {
  try {
    const raw = localStorage.getItem(STORAGE_RECENT_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function pushRecent(entry) {
  const list = getRecents().filter(
    (item) => !(item.trainNo === entry.trainNo && item.boardingStation === entry.boardingStation && item.mode === entry.mode)
  );
  list.unshift({ ...entry, ts: Date.now() });
  try {
    localStorage.setItem(STORAGE_RECENT_KEY, JSON.stringify(list.slice(0, 6)));
  } catch {}
  renderRecents();
}

function renderRecents() {
  const list = getRecents();
  const wrap = el('recent-wrap');
  const container = el('recent-list');
  if (list.length === 0) {
    wrap.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden');
  container.innerHTML = list
    .map(
      (r) =>
        `<button type="button" class="chip chip-mono" data-recent-train="${escapeHtml(r.trainNo)}" data-recent-stn="${escapeHtml(r.boardingStation)}" data-recent-date="${escapeHtml(r.jDate)}" data-recent-mode="${escapeHtml(r.mode)}">${escapeHtml(r.trainNo)} · ${escapeHtml(r.boardingStation)} (${escapeHtml(r.mode)})</button>`
    )
    .join('');
}

/* ---------------- Mode & Errors ---------------- */
function setMode(mode) {
  state.mode = mode === 'live' ? 'live' : 'demo';
  el('mode-demo').classList.toggle('is-active', state.mode === 'demo');
  el('mode-live').classList.toggle('is-active', state.mode === 'live');
  const banner = el('mode-banner');
  const text = el('mode-banner-text');
  const proxyRow = el('proxy-row');
  banner.classList.toggle('is-live', state.mode === 'live');
  if (proxyRow) {
    proxyRow.classList.toggle('hidden', !(IS_STATIC_PAGES && state.mode === 'live'));
  }
  if (state.mode === 'live') {
    if (IS_ANDROID_APP) {
      text.innerHTML =
        '<strong>Live IRCTC Mode active (Android App)</strong> — calling <code>irctc.co.in/online-charts</code> directly from your phone. No server needed. Charts appear ~8–10 hrs before departure (final chart ~30 min prior).';
    } else if (IS_EXTENSION) {
      text.innerHTML =
        '<strong>Live IRCTC Mode active (Extension)</strong> — calling <code>irctc.co.in/online-charts</code> directly from your browser IP. No local server needed. Charts appear ~8–10 hrs before departure (final chart ~30 min prior).';
    } else if (IS_STATIC_PAGES) {
      text.innerHTML =
        '<strong>Live IRCTC Mode</strong> — for live charts with zero server setup, download the <a href="./railchart.apk" download style="color:inherit;font-weight:700;text-decoration:underline;">Android APK</a> or <a href="./railchart-extension.zip" download style="color:inherit;font-weight:700;text-decoration:underline;">Browser Extension ZIP</a>, or enter a local <code>node server.js</code> URL below.';
    } else {
      text.innerHTML =
        '<strong>Live IRCTC Mode active</strong> — proxying directly from your machine to <code>irctc.co.in/online-charts</code>. Charts are prepared ~8–10 hours before departure (final chart ~30 min prior).';
    }
  } else {
    text.innerHTML = IS_ANDROID_APP
      ? '<strong>Demo Mode active</strong> — offline sample charts (<code>12952</code>, <code>12301</code>, <code>22436</code>). Switch to <strong>Live IRCTC</strong> for any real train.'
      : IS_EXTENSION
        ? '<strong>Demo Mode active</strong> — offline sample charts (<code>12952</code>, <code>12301</code>, <code>22436</code>). Switch to <strong>Live IRCTC</strong> for any real train.'
        : IS_STATIC_PAGES
          ? '<strong>Demo Mode active</strong> — sample charts (<code>12952</code>, <code>12301</code>, <code>22436</code>). For live trains with no server: <a href="./railchart.apk" download style="color:inherit;font-weight:700;text-decoration:underline;">Android APK</a> · <a href="./railchart-extension.zip" download style="color:inherit;font-weight:700;text-decoration:underline;">Extension ZIP</a>.'
          : '<strong>Demo Mode active</strong> — exploring sample charts (<code>12952</code>, <code>12301</code>, <code>22436</code>). Switch to <strong>Live IRCTC</strong> when running locally on your home Wi-Fi or mobile network.';
  }
  saveDraft();
}

function showError(title, message, { allowDemoSwitch = false } = {}) {
  el('error-title').textContent = title;
  el('error-message').textContent = message;
  el('btn-error-demo').classList.toggle('hidden', !allowDemoSwitch);
  el('error-banner').classList.remove('hidden');
}

function hideError() {
  el('error-banner').classList.add('hidden');
}

function setLoading(loading) {
  const btn = el('btn-fetch');
  btn.disabled = loading;
  btn.querySelector('.spinner').classList.toggle('hidden', !loading);
  btn.querySelector('.btn-label').textContent = loading ? 'Loading…' : 'View Chart';
}

/* ---------------- API Helpers ---------------- */
function localStaticDemoApi(path, body) {
  if (path === '/api/train-composition') {
    const train = STATIC_DEMO.trains?.[body.trainNo];
    if (!train) {
      const err = new Error(`Train ${body.trainNo} is not in the offline demo catalog. Try 12952, 12301, or 22436 — or connect a local proxy in Live mode.`);
      err.code = 'DEMO_TRAIN_NOT_FOUND';
      err.status = 404;
      throw err;
    }
    const classes = Array.from(new Set(train.coaches.map((c) => c.classCode)));
    const totalFullVacant = train.coaches.reduce((acc, c) => acc + c.vacantBerths, 0);
    const boardingStation = train.route.some((r) => r.code === body.boardingStation)
      ? body.boardingStation
      : train.boardingStation;
    return { ...train, boardingStation, classes, totalFullVacant, demo: true, cached: false, cachedAt: new Date().toISOString() };
  }
  if (path === '/api/coach-composition') {
    const layout = STATIC_DEMO.layouts?.[body.trainNo]?.[body.coach];
    if (!layout) {
      const err = new Error('Demo coach not found.');
      err.code = 'DEMO_COACH_NOT_FOUND';
      err.status = 404;
      throw err;
    }
    return { ...layout, cached: false, cachedAt: new Date().toISOString() };
  }
  throw new Error('Unsupported offline demo endpoint.');
}

async function sendExtensionApi(path, body, signal) {
  if (signal?.aborted) {
    const e = new Error('Aborted');
    e.name = 'AbortError';
    throw e;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      const e = new Error('Aborted');
      e.name = 'AbortError';
      reject(e);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    chrome.runtime.sendMessage({ type: 'RAILCHART_API', path, body }, (response) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (settled) return;
      settled = true;

      if (chrome.runtime.lastError) {
        const err = new Error(chrome.runtime.lastError.message || 'Extension background worker unavailable.');
        err.code = 'EXTENSION_ERROR';
        err.status = 500;
        return reject(err);
      }
      if (!response || !response.ok) {
        const err = new Error(response?.error || 'Request failed in extension worker.');
        err.code = response?.code || 'API_ERROR';
        err.status = response?.status || 502;
        return reject(err);
      }
      resolve(response.data);
    });
  });
}

async function postApi(path, body, signal) {
  if (STATIC_DEMO && body?.demo) {
    return localStaticDemoApi(path, body);
  }
  if (IS_ANDROID_APP && !body?.demo) {
    return window.RailChartNativeApi(path, body, signal);
  }
  if (IS_EXTENSION && !body?.demo) {
    return sendExtensionApi(path, body, signal);
  }
  if (IS_STATIC_PAGES && !body?.demo && !state.proxyBase) {
    const err = new Error(
      'GitHub Pages only hosts static files, and IRCTC blocks direct browser requests (CORS) and cloud IPs (Akamai 403). Download the Browser Extension ZIP (no server needed) or enter a local node server.js URL above.'
    );
    err.code = 'PROXY_REQUIRED';
    err.status = 400;
    throw err;
  }

  const base = IS_STATIC_PAGES ? state.proxyBase : '';
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(body || {})) {
    if (v !== undefined && v !== null && v !== '') {
      params.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
    }
  }
  const url = `${base}${path}?${params.toString()}`;
  const res = await fetch(url, { method: 'GET', signal });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status}).`);
    err.code = data.code || 'API_ERROR';
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ---------------- Fetch Chart ---------------- */
async function fetchChart({ refresh = false, pushHistory = true } = {}) {
  const trainNo = el('input-train').value.trim();
  const boardingStation = el('input-station').value.trim().toUpperCase();
  const jDate = el('input-date').value;

  if (!/^\d{5}$/.test(trainNo)) {
    showError('Check train number', 'Enter a 5-digit Indian Railways train number (for example, 12952).');
    el('input-train').focus();
    return;
  }
  if (!/^[A-Z0-9]{2,6}$/.test(boardingStation)) {
    showError('Check station code', 'Enter a valid boarding station code (for example, NDLS, MMCT, HWH).');
    el('input-station').focus();
    return;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(jDate)) {
    showError('Check journey date', 'Select a valid journey date.');
    el('input-date').focus();
    return;
  }

  state.trainNo = trainNo;
  state.boardingStation = boardingStation;
  state.jDate = jDate;
  saveDraft();
  hideError();

  if (state.activeAbort) state.activeAbort.abort();
  const controller = new AbortController();
  state.activeAbort = controller;

  setLoading(true);
  try {
    const demo = state.mode === 'demo';
    const chart = await postApi(
      '/api/train-composition',
      { trainNo, boardingStation, jDate, demo, refresh },
      controller.signal
    );

    state.chart = chart;
    state.coachLayouts.clear();
    state.selectedBerthNo = null;
    if (chart.classes && chart.classes.length && state.cls !== 'ALL' && !chart.classes.includes(state.cls)) {
      state.cls = 'ALL';
    }
    if (!state.coach || !chart.coaches.some((c) => c.coachName === state.coach)) {
      state.coach = chart.coaches[0]?.coachName || '';
    }

    const timeLabel = chart.cachedAt ? new Date(chart.cachedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    const baseCachedInfo = chart.cached ? `Cached · ${timeLabel}` : `Fetched · ${timeLabel}`;
    state.lastCachedInfo = demo ? baseCachedInfo : `${baseCachedInfo} · Loading vacant list…`;
    state.vacantBerths = demo && Array.isArray(chart.vacantSegments) ? chart.vacantSegments : [];

    pushRecent({ trainNo, boardingStation, jDate, mode: state.mode });
    renderAll();
    if (pushHistory) writeHashState(false);

    if (state.tab === 'layout' && state.coach) {
      loadCoachLayout(state.coach, { refresh });
    }

    // Load live vacant berths without blocking initial chart render
    if (!demo) {
      const classes = chart.classes?.length ? chart.classes : ['ALL'];
      Promise.allSettled(
        classes.map((cls) =>
          postApi(
            '/api/vacant-berths',
            {
              trainNo,
              boardingStation,
              remoteStation: chart.remoteStation || boardingStation,
              trainSourceStation: chart.from || boardingStation,
              jDate,
              cls,
              chartType: 1,
              demo: false,
              refresh
            },
            controller.signal
          )
        )
      ).then((results) => {
        if (controller.signal.aborted || state.chart !== chart) return;
        const merged = [];
        for (const r of results) {
          if (r.status === 'fulfilled' && Array.isArray(r.value.vacantBerths)) {
            merged.push(...r.value.vacantBerths);
          }
        }
        const failedCount = results.filter((r) => r.status === 'rejected').length;
        state.vacantBerths = merged;
        state.lastCachedInfo = failedCount > 0 && merged.length === 0
          ? `${baseCachedInfo} · Vacant list unavailable`
          : baseCachedInfo;
        el('metric-vacant').textContent = String(getFilteredVacant().length);
        el('cache-info').textContent = state.lastCachedInfo;
        renderClassPills();
        renderVacantTable();
        populateGapStations();
      });
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
    const isBlocked = err.code === 'DATACENTER_BLOCKED';
    const isNotPrepared = err.code === 'CHART_NOT_PREPARED';
    const isTimeout = err.code === 'UPSTREAM_TIMEOUT';
    const title = isBlocked
      ? 'IRCTC blocked this server IP'
      : isNotPrepared
        ? 'Chart not prepared yet'
        : isTimeout
          ? 'IRCTC request timed out'
          : 'Unable to load reservation chart';
    showError(title, err.message, { allowDemoSwitch: isBlocked || state.mode === 'live' });
  } finally {
    if (state.activeAbort === controller) {
      state.activeAbort = null;
      setLoading(false);
    }
  }
}

/* ---------------- Rendering ---------------- */
function getFilteredCoaches() {
  if (!state.chart) return [];
  return state.chart.coaches.filter((c) => state.cls === 'ALL' || c.classCode === state.cls);
}

function getFilteredVacant() {
  return state.vacantBerths.filter((v) => state.cls === 'ALL' || v.classCode === state.cls);
}

function renderAll() {
  if (!state.chart) {
    el('empty-state').classList.remove('hidden');
    el('results-section').classList.add('hidden');
    return;
  }

  el('empty-state').classList.add('hidden');
  el('results-section').classList.remove('hidden');

  const c = state.chart;
  el('res-train-no').textContent = c.trainNo;
  el('res-train-name').textContent = c.trainName;
  el('res-chart-status').textContent = c.chartStatus || 'Chart Prepared';

  const sourceTag = el('res-source-tag');
  sourceTag.textContent = c.demo ? 'DEMO DATA' : 'LIVE IRCTC';
  sourceTag.classList.toggle('is-live', !c.demo);

  el('res-route-meta').textContent = `${c.from} → ${c.to} · Boarding ${c.boardingStation} · ${state.jDate}${c.chartOneDate ? ` · 1st chart ${c.chartOneDate}` : ''}`;

  el('metric-coaches').textContent = String(getFilteredCoaches().length);
  el('metric-vacant').textContent = String(getFilteredVacant().length);
  el('cache-info').textContent = state.lastCachedInfo;
  el('btn-refresh').classList.toggle('hidden', Boolean(c.demo));

  renderClassPills();
  renderTabs();
  renderCoachGrid();
  renderCoachRail();
  renderVacantTable();
  populateGapStations();
  renderRouteTimeline();
}

function renderTabs() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === state.tab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('hidden', panel.id !== `panel-${state.tab}`);
  });
}

function renderClassPills() {
  const classes = Array.from(new Set(state.chart.coaches.map((c) => c.classCode).filter(Boolean)));
  const items = ['ALL', ...classes];
  el('class-pills').innerHTML = items
    .map((cls) => {
      const count = cls === 'ALL'
        ? state.vacantBerths.length
        : state.vacantBerths.filter((v) => v.classCode === cls).length;
      const active = state.cls === cls ? 'is-active' : '';
      return `<button type="button" class="pill-btn ${active}" data-cls="${escapeHtml(cls)}">${escapeHtml(cls)}<span class="pill-count">${count}</span></button>`;
    })
    .join('');
}

function renderCoachGrid() {
  const coaches = getFilteredCoaches();
  el('coach-grid').innerHTML = coaches
    .map((coach) => {
      const segVacant = state.vacantBerths.filter((v) => v.coachName === coach.coachName).length;
      const count = Math.max(coach.vacantBerths || 0, segVacant);
      const pct = coach.totalBerths ? Math.min(100, Math.round((count / coach.totalBerths) * 100)) : 0;
      return `
        <button type="button" class="coach-card ${count > 0 ? 'has-vacant' : ''}" data-open-coach="${escapeHtml(coach.coachName)}">
          <div class="coach-card-top">
            <span class="coach-code">${escapeHtml(coach.coachName)}</span>
            <span class="coach-cls">${escapeHtml(coach.classCode)}</span>
          </div>
          <div class="coach-card-stats">
            <span class="coach-vacant-num">${count} vacant</span>
            <span>${coach.totalBerths ? `${coach.totalBerths} berths` : 'Tap to view'}</span>
          </div>
          <div class="coach-bar"><div class="coach-bar-fill" style="width:${pct}%"></div></div>
        </button>
      `;
    })
    .join('');
}

function renderCoachRail() {
  const coaches = getFilteredCoaches();
  el('coach-rail').innerHTML = coaches
    .map((c) => {
      const active = state.coach === c.coachName ? 'is-active' : '';
      const segVacant = state.vacantBerths.filter((v) => v.coachName === c.coachName).length;
      return `<button type="button" class="pill-btn ${active}" data-select-coach="${escapeHtml(c.coachName)}">${escapeHtml(c.coachName)}<span class="pill-count">${segVacant}</span></button>`;
    })
    .join('');
}

async function loadCoachLayout(coachName, { refresh = false } = {}) {
  if (!state.chart || !coachName) return;
  const coachMeta = state.chart.coaches.find((c) => c.coachName === coachName);
  if (!coachMeta) return;

  state.coach = coachName;
  renderCoachRail();

  const cached = !refresh && state.coachLayouts.get(coachName);
  if (cached) {
    renderBerthMap(cached);
    return;
  }

  el('layout-loading').classList.remove('hidden');
  el('berth-map').innerHTML = '';
  try {
    const layout = await postApi('/api/coach-composition', {
      trainNo: state.chart.trainNo,
      boardingStation: state.boardingStation,
      remoteStation: state.chart.remoteStation || state.boardingStation,
      trainSourceStation: state.chart.from || state.boardingStation,
      jDate: state.jDate,
      coach: coachName,
      cls: coachMeta.classCode,
      demo: Boolean(state.chart.demo),
      refresh
    });
    state.coachLayouts.set(coachName, layout);
    if (state.coach === coachName) {
      renderBerthMap(layout);
    }
  } catch (err) {
    showError('Coach layout failed', err.message, { allowDemoSwitch: state.mode === 'live' });
  } finally {
    el('layout-loading').classList.add('hidden');
  }
}

function renderBerthTile(b) {
  const cls = b.status === 'vacant' ? 'is-vacant' : b.status === 'partial' ? 'is-partial' : '';
  const sel = state.selectedBerthNo === b.berthNumber ? 'is-selected' : '';
  return `<button type="button" class="berth-tile ${cls} ${sel}" data-berth="${b.berthNumber}" aria-label="Berth ${b.berthNumber} ${escapeHtml(b.berthCode)} ${b.status}"><strong>${b.berthNumber}</strong><span>${escapeHtml(b.berthCode)}</span></button>`;
}

function renderBerthMap(layout) {
  const berths = layout.berths || [];
  el('layout-meta').textContent = `Coach ${layout.coachName} (${layout.classCode}) · ${berths.length} berths`;

  const mapEl = el('berth-map');
  if (berths.length === 0) {
    mapEl.innerHTML = '<div class="sub-empty">No berth-level layout returned for this coach.</div>';
    return;
  }

  const classCode = layout.classCode;
  let html = '';

  if (classCode === 'CC' || classCode === 'EC') {
    const perRow = classCode === 'EC' ? 4 : 5;
    for (let i = 0; i < berths.length; i += perRow) {
      const slice = berths.slice(i, i + perRow);
      const rowNo = Math.floor(i / perRow) + 1;
      html += `
        <div class="bay-row is-chair">
          <div class="bay-label">R${rowNo}</div>
          <div class="bay-main is-chair" style="grid-template-columns:repeat(${perRow},minmax(0,1fr))">
            ${slice.map(renderBerthTile).join('')}
          </div>
        </div>
      `;
    }
  } else if (classCode === '2A') {
    for (let i = 0; i < berths.length; i += 6) {
      const slice = berths.slice(i, i + 6);
      const main = slice.slice(0, 4);
      const side = slice.slice(4, 6);
      const bayNo = Math.floor(i / 6) + 1;
      html += `
        <div class="bay-row">
          <div class="bay-label">B${bayNo}</div>
          <div class="bay-main is-2a">${main.map(renderBerthTile).join('')}</div>
          <div class="bay-side">${side.map(renderBerthTile).join('')}</div>
        </div>
      `;
    }
  } else if (classCode === '1A') {
    for (let i = 0; i < berths.length; i += 4) {
      const slice = berths.slice(i, i + 4);
      const bayNo = Math.floor(i / 4) + 1;
      html += `
        <div class="bay-row is-chair">
          <div class="bay-label">C${bayNo}</div>
          <div class="bay-main is-2a">${slice.map(renderBerthTile).join('')}</div>
        </div>
      `;
    }
  } else {
    // 3A / 3E / SL — standard 8-berth bay (6 main + 2 side)
    for (let i = 0; i < berths.length; i += 8) {
      const slice = berths.slice(i, i + 8);
      const main = slice.slice(0, 6);
      const side = slice.slice(6, 8);
      const bayNo = Math.floor(i / 8) + 1;
      html += `
        <div class="bay-row">
          <div class="bay-label">B${bayNo}</div>
          <div class="bay-main">${main.map(renderBerthTile).join('')}</div>
          <div class="bay-side">${side.map(renderBerthTile).join('')}</div>
        </div>
      `;
    }
  }

  mapEl.innerHTML = html;

  const selected = berths.find((b) => b.berthNumber === state.selectedBerthNo)
    || berths.find((b) => b.status === 'vacant')
    || berths.find((b) => b.status === 'partial')
    || berths[0];
  if (selected) renderBerthInspector(layout, selected);
}

function renderBerthInspector(layout, berth) {
  state.selectedBerthNo = berth.berthNumber;
  document.querySelectorAll('.berth-tile').forEach((t) => {
    t.classList.toggle('is-selected', Number(t.dataset.berth) === berth.berthNumber);
  });

  const statusTag = berth.status === 'vacant'
    ? '<span class="tag-full">Vacant Full</span>'
    : berth.status === 'partial'
      ? '<span class="tag-part">Vacant Segment</span>'
      : '<span class="source-tag is-live">Occupied</span>';

  const segRows = (berth.segmentStatus || []).length > 0
    ? berth.segmentStatus
        .map(
          (s) =>
            `<div class="seg-row ${s.vacant ? 'is-vacant' : ''}"><span>${escapeHtml(s.from)} → ${escapeHtml(s.to)}</span><strong>${s.vacant ? 'EMPTY' : 'BOOKED'}</strong></div>`
        )
        .join('')
    : (berth.vacantSegments || []).length > 0
      ? berth.vacantSegments
          .map(
            (s) =>
              `<div class="seg-row is-vacant"><span>${escapeHtml(s.from)} → ${escapeHtml(s.to)}</span><strong>${escapeHtml(s.quota || 'EMPTY')}</strong></div>`
          )
          .join('')
      : '<p class="panel-note" style="margin-top:10px">No vacant segments listed for this berth.</p>';

  el('berth-inspector').innerHTML = `
    <div class="inspector-head">
      <div>
        <div class="inspector-title">${escapeHtml(layout.coachName)} · #${berth.berthNumber}</div>
        <div class="inspector-sub">${escapeHtml(berth.berthCode)}${berth.cabinCoupe ? ` · ${escapeHtml(berth.cabinCoupe)}` : ''}</div>
      </div>
      ${statusTag}
    </div>
    <div class="seg-list">${segRows}</div>
  `;
}

function renderVacantTable() {
  const berthType = el('filter-berth-type').value;
  const query = el('filter-station-search').value.trim().toUpperCase();
  const fullOnly = el('filter-full-only').checked;

  const list = getFilteredVacant().filter((v) => {
    if (berthType !== 'ALL' && v.berthCode !== berthType) return false;
    if (fullOnly && !v.isFullJourney) return false;
    if (query) {
      const hay = `${v.coachName} ${v.from} ${v.to} ${v.berthNumber}`.toUpperCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  el('vacant-empty').classList.toggle('hidden', list.length > 0);
  el('vacant-tbody').innerHTML = list
    .map(
      (v) => `
      <tr>
        <td class="mono"><strong>${escapeHtml(v.coachName)}</strong></td>
        <td class="mono">${escapeHtml(v.classCode)}</td>
        <td class="mono">#${v.berthNumber}</td>
        <td>${escapeHtml(v.berthCode)}</td>
        <td class="mono">${escapeHtml(v.from)} → ${escapeHtml(v.to)} ${v.isFullJourney ? '<span class="tag-full">Full</span>' : '<span class="tag-part">Gap</span>'}</td>
        <td class="mono">${escapeHtml(v.quota || 'GN')}</td>
        <td><button type="button" class="btn-secondary btn-sm" data-jump-coach="${escapeHtml(v.coachName)}" data-jump-berth="${v.berthNumber}">Inspect</button></td>
      </tr>
    `
    )
    .join('');
}

function populateGapStations() {
  const route = state.chart?.route || [];
  const fromSel = el('gap-from');
  const toSel = el('gap-to');
  if (route.length < 2) {
    fromSel.innerHTML = '<option value="">Route unavailable</option>';
    toSel.innerHTML = '<option value="">Route unavailable</option>';
    el('gap-results').innerHTML = '<div class="sub-empty">Route stops are needed to compute split-seat hopping paths.</div>';
    return;
  }

  const prevFrom = fromSel.value;
  const prevTo = toSel.value;
  const opts = route
    .map((s) => `<option value="${escapeHtml(s.code)}">${escapeHtml(s.code)} — ${escapeHtml(s.name)}</option>`)
    .join('');
  fromSel.innerHTML = opts;
  toSel.innerHTML = opts;
  fromSel.value = route.some((r) => r.code === prevFrom) ? prevFrom : route[0].code;
  toSel.value = route.some((r) => r.code === prevTo) ? prevTo : route[route.length - 1].code;
  runSeatGapFinder();
}

function computeSeatGaps(route, segments, fromCode, toCode, classFilter = 'ALL') {
  const from = String(fromCode || '').toUpperCase();
  const to = String(toCode || '').toUpperCase();
  const stationIdx = new Map(route.map((s, i) => [s.code.toUpperCase(), i]));
  const startIdx = stationIdx.get(from);
  const endIdx = stationIdx.get(to);
  if (startIdx === undefined || endIdx === undefined || startIdx >= endIdx) {
    return { direct: [], seatHops: [] };
  }

  const filtered = segments.filter((seg) => {
    if (classFilter && classFilter !== 'ALL' && seg.classCode !== classFilter) return false;
    const fi = stationIdx.get(String(seg.from || '').toUpperCase());
    const ti = stationIdx.get(String(seg.to || '').toUpperCase());
    return fi !== undefined && ti !== undefined && fi < ti;
  });

  const direct = [];
  const usableLegs = [];
  for (const seg of filtered) {
    const fi = stationIdx.get(seg.from.toUpperCase());
    const ti = stationIdx.get(seg.to.toUpperCase());
    if (fi <= startIdx && ti >= endIdx) {
      direct.push({ ...seg, coversFrom: from, coversTo: to });
    } else if (fi < endIdx && ti > startIdx) {
      usableLegs.push({ ...seg, fromIdx: Math.max(fi, startIdx), toIdx: Math.min(ti, endIdx) });
    }
  }

  const plans = [];
  const seenKeys = new Set();
  function dfs(currentIdx, path) {
    if (plans.length >= 25 || path.length >= 4) return;
    const candidates = usableLegs
      .filter((leg) => leg.fromIdx <= currentIdx && leg.toIdx > currentIdx)
      .sort((a, b) => {
        const lastCoach = path[path.length - 1]?.coachName;
        const aSame = lastCoach && a.coachName === lastCoach ? 1 : 0;
        const bSame = lastCoach && b.coachName === lastCoach ? 1 : 0;
        if (b.toIdx !== a.toIdx) return b.toIdx - a.toIdx;
        return bSame - aSame;
      })
      .slice(0, 6);

    for (const leg of candidates) {
      const nextLeg = {
        coachName: leg.coachName,
        classCode: leg.classCode,
        berthNumber: leg.berthNumber,
        berthCode: leg.berthCode,
        from: route[currentIdx].code,
        to: route[leg.toIdx].code,
        quota: leg.quota
      };
      const nextPath = [...path, nextLeg];
      if (leg.toIdx >= endIdx) {
        if (nextPath.length >= 2) {
          const key = nextPath.map((l) => `${l.coachName}:${l.berthNumber}:${l.from}-${l.to}`).join('|');
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            let coachChanges = 0;
            for (let i = 1; i < nextPath.length; i++) {
              if (nextPath[i].coachName !== nextPath[i - 1].coachName) coachChanges++;
            }
            plans.push({ legs: nextPath, hopCount: nextPath.length, coachChanges, sameCoach: coachChanges === 0 });
          }
        }
      } else {
        dfs(leg.toIdx, nextPath);
      }
    }
  }
  dfs(startIdx, []);
  plans.sort((a, b) => a.hopCount - b.hopCount || a.coachChanges - b.coachChanges || a.legs[0].coachName.localeCompare(b.legs[0].coachName));
  return { direct, seatHops: plans.slice(0, 6) };
}

function runSeatGapFinder() {
  if (!state.chart?.route || state.chart.route.length < 2) return;
  const from = el('gap-from').value;
  const to = el('gap-to').value;
  const out = el('gap-results');

  if (!from || !to || from === to) {
    out.innerHTML = '<div class="sub-empty">Pick two different stations along the route.</div>';
    return;
  }

  try {
    const res = computeSeatGaps(state.chart.route, state.vacantBerths, from, to, state.cls);

    const parts = [];
    if (res.direct.length > 0) {
      parts.push(`
        <div>
          <h3 class="gap-group-title">Direct Vacant Berths (${escapeHtml(from)} → ${escapeHtml(to)})</h3>
          ${res.direct
            .map(
              (d) => `
              <div class="gap-plan is-direct">
                <div class="gap-plan-head">
                  <span class="mono">${escapeHtml(d.coachName)} · #${d.berthNumber} (${escapeHtml(d.berthCode)}, ${escapeHtml(d.classCode)})</span>
                  <span class="tag-full">No seat switch</span>
                </div>
                <div class="route-meta" style="margin:0">Vacant segment: <strong class="mono">${escapeHtml(d.from)} → ${escapeHtml(d.to)}</strong> · Quota ${escapeHtml(d.quota || 'GN')}</div>
              </div>
            `
            )
            .join('')}
        </div>
      `);
    }

    if (res.seatHops.length > 0) {
      parts.push(`
        <div>
          <h3 class="gap-group-title">Multi-Segment Seat-Hopping Paths (${res.seatHops.length})</h3>
          ${res.seatHops
            .map(
              (plan, idx) => `
              <div class="gap-plan">
                <div class="gap-plan-head">
                  <span>Option ${idx + 1}: ${plan.hopCount} berths</span>
                  <span class="${plan.sameCoach ? 'tag-full' : 'tag-part'}">${plan.sameCoach ? 'Same coach' : `${plan.coachChanges} coach switch`}</span>
                </div>
                <div class="gap-legs">
                  ${plan.legs
                    .map(
                      (leg) => `
                      <div class="gap-leg">
                        <strong>${escapeHtml(leg.coachName)} · #${leg.berthNumber} (${escapeHtml(leg.berthCode)})</strong>
                        <span class="mono">${escapeHtml(leg.from)} → ${escapeHtml(leg.to)}</span>
                      </div>
                    `
                    )
                    .join('<span class="gap-arrow" aria-hidden="true">→</span>')}
                </div>
              </div>
            `
            )
            .join('')}
        </div>
      `);
    }

    if (parts.length === 0) {
      parts.push(`<div class="sub-empty">No full or connected vacant path found between ${escapeHtml(from)} and ${escapeHtml(to)} for class ${escapeHtml(state.cls)}. Try switching class to ALL or picking an intermediate station.</div>`);
    }

    out.innerHTML = parts.join('');
  } catch (err) {
    out.innerHTML = `<div class="sub-empty">${escapeHtml(err.message)}</div>`;
  }
}

function renderRouteTimeline() {
  const route = state.chart?.route || [];
  const wrap = el('route-timeline');
  if (route.length === 0) {
    wrap.innerHTML = '<span class="panel-note">Route timings are not included by this endpoint response.</span>';
    return;
  }
  wrap.innerHTML = route
    .map(
      (s) => `
      <div class="route-stop">
        <strong>${escapeHtml(s.code)}</strong>
        <div>${escapeHtml(s.name)}</div>
        <span>Arr ${escapeHtml(s.arr)} · Dep ${escapeHtml(s.dep)}</span>
      </div>
    `
    )
    .join('');
}

/* ---------------- Tab / Selection Actions ---------------- */
async function switchTab(tab, pushHistory = true) {
  state.tab = tab;
  renderTabs();
  if (tab === 'layout' && state.chart && state.coach) {
    await loadCoachLayout(state.coach);
  }
  if (tab === 'gaps' && state.chart) {
    runSeatGapFinder();
  }
  if (pushHistory) writeHashState(false);
}

async function openCoach(coachName, berthNumber = null) {
  state.coach = coachName;
  state.selectedBerthNo = berthNumber;
  state.tab = 'layout';
  renderTabs();
  renderCoachRail();
  await loadCoachLayout(coachName);
  writeHashState(false);
}

/* ---------------- Event Listeners ---------------- */
function bindEvents() {
  el('theme-toggle').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });

  el('mode-demo').addEventListener('click', () => setMode('demo'));
  el('mode-live').addEventListener('click', () => setMode('live'));

  el('brand-home').addEventListener('click', (e) => {
    e.preventDefault();
    state.chart = null;
    renderAll();
    writeHashState(false);
  });

  el('chart-form').addEventListener('submit', (e) => {
    e.preventDefault();
    fetchChart({ refresh: false, pushHistory: true });
  });

  el('input-train').addEventListener('input', (e) => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 5);
    saveDraft();
  });

  el('input-station').addEventListener('input', (e) => {
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    saveDraft();
  });

  el('input-date').addEventListener('change', saveDraft);

  document.querySelectorAll('[data-date-offset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      el('input-date').value = formatDateOffset(Number(btn.dataset.dateOffset));
      saveDraft();
    });
  });

  document.querySelectorAll('[data-demo-train]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setMode('demo');
      el('input-train').value = btn.dataset.demoTrain;
      el('input-station').value = btn.dataset.demoStn;
      el('input-date').value = formatDateOffset(0);
      fetchChart({ refresh: false, pushHistory: true });
    });
  });

  el('recent-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-recent-train]');
    if (!btn) return;
    setMode(btn.dataset.recentMode);
    el('input-train').value = btn.dataset.recentTrain;
    el('input-station').value = btn.dataset.recentStn;
    el('input-date').value = btn.dataset.recentDate || formatDateOffset(0);
    fetchChart({ refresh: false, pushHistory: true });
  });

  el('btn-clear-recent').addEventListener('click', () => {
    try { localStorage.removeItem(STORAGE_RECENT_KEY); } catch {}
    renderRecents();
    showToast('Recent searches cleared');
  });

  el('btn-retry').addEventListener('click', () => fetchChart({ refresh: true, pushHistory: false }));
  el('btn-error-demo').addEventListener('click', () => {
    setMode('demo');
    el('input-train').value = '12952';
    el('input-station').value = 'NDLS';
    hideError();
    fetchChart({ refresh: false, pushHistory: true });
  });
  el('btn-error-dismiss').addEventListener('click', hideError);

  el('btn-refresh').addEventListener('click', () => {
    fetchChart({ refresh: true, pushHistory: false });
    showToast('Refreshing live chart…');
  });

  el('btn-back-search').addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    el('input-train').focus();
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab, true));
  });

  el('class-pills').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cls]');
    if (!btn) return;
    state.cls = btn.dataset.cls;
    const filtered = getFilteredCoaches();
    if (filtered.length > 0 && !filtered.some((c) => c.coachName === state.coach)) {
      state.coach = filtered[0].coachName;
    }
    renderAll();
    if (state.tab === 'layout' && state.coach) loadCoachLayout(state.coach);
    writeHashState(false);
  });

  el('coach-grid').addEventListener('click', (e) => {
    const card = e.target.closest('[data-open-coach]');
    if (!card) return;
    openCoach(card.dataset.openCoach);
  });

  el('coach-rail').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-select-coach]');
    if (!btn) return;
    openCoach(btn.dataset.selectCoach);
  });

  el('berth-map').addEventListener('click', (e) => {
    const tile = e.target.closest('[data-berth]');
    if (!tile) return;
    const layout = state.coachLayouts.get(state.coach);
    const berth = layout?.berths?.find((b) => b.berthNumber === Number(tile.dataset.berth));
    if (layout && berth) renderBerthInspector(layout, berth);
  });

  el('filter-berth-type').addEventListener('change', renderVacantTable);
  el('filter-station-search').addEventListener('input', renderVacantTable);
  el('filter-full-only').addEventListener('change', renderVacantTable);

  el('vacant-tbody').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-jump-coach]');
    if (!btn) return;
    openCoach(btn.dataset.jumpCoach, Number(btn.dataset.jumpBerth));
  });

  el('btn-find-gaps').addEventListener('click', runSeatGapFinder);
  el('gap-from').addEventListener('change', runSeatGapFinder);
  el('gap-to').addEventListener('change', runSeatGapFinder);

  // Back/Forward button handler — NEVER resets session!
  window.addEventListener('popstate', async () => {
    const h = readHashState();
    if (!h || !h.trainNo) {
      state.chart = null;
      renderAll();
      return;
    }

    setMode(h.mode);
    el('input-train').value = h.trainNo;
    el('input-station').value = h.boardingStation || 'NDLS';
    el('input-date').value = h.jDate || formatDateOffset(0);
    state.cls = h.cls || 'ALL';
    state.tab = h.tab || 'overview';
    state.coach = h.coach || '';

    const sameChart =
      state.chart &&
      state.chart.trainNo === h.trainNo &&
      state.boardingStation === h.boardingStation &&
      state.jDate === h.jDate &&
      Boolean(state.chart.demo) === (h.mode === 'demo');

    if (sameChart) {
      renderAll();
      if (state.tab === 'layout' && state.coach) await loadCoachLayout(state.coach);
    } else {
      await fetchChart({ refresh: false, pushHistory: false });
    }
  });
}

/* ---------------- Boot ---------------- */
function init() {
  initTheme();
  renderRecents();
  bindEvents();

  state.proxyBase = loadProxyBase();
  const proxyInput = el('input-proxy-url');
  if (proxyInput) {
    proxyInput.value = state.proxyBase;
    proxyInput.addEventListener('input', (e) => saveProxyBase(e.target.value));
  }

  const h = readHashState();
  const draft = loadDraft();

  if (h && h.trainNo) {
    setMode(h.mode);
    el('input-train').value = h.trainNo;
    el('input-station').value = h.boardingStation || 'NDLS';
    el('input-date').value = h.jDate || formatDateOffset(0);
    state.cls = h.cls || 'ALL';
    state.tab = h.tab || 'overview';
    state.coach = h.coach || '';
    fetchChart({ refresh: false, pushHistory: false });
  } else {
    setMode(draft?.mode || (IS_STATIC_PAGES ? 'demo' : 'live'));
    el('input-train').value = draft?.trainNo || '12952';
    el('input-station').value = draft?.boardingStation || 'NDLS';
    el('input-date').value = draft?.jDate || formatDateOffset(0);
  }

  if (
    !IS_EXTENSION &&
    !IS_ANDROID_APP &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')
  ) {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Service worker registration is optional enhancement
    });
  }
}

init();

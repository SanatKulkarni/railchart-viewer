'use strict';

/**
 * Defensive normalizer for IRCTC online-charts API responses plus
 * a seat-hopping segment gap solver.
 */

const BERTH_LABELS = {
  LB: 'Lower Berth',
  MB: 'Middle Berth',
  UB: 'Upper Berth',
  SL: 'Side Lower',
  SU: 'Side Upper',
  SM: 'Side Middle',
  WS: 'Window Seat',
  MS: 'Middle Seat',
  AS: 'Aisle Seat',
  ST: 'Seat'
};

function asArray(val) {
  return Array.isArray(val) ? val : [];
}

function cleanStr(val, fallback = '') {
  if (val === null || val === undefined) return fallback;
  return String(val).trim();
}

function cleanNum(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Normalizes IRCTC /online-charts/api/trainComposition response.
 * Handles common CRIS field variants (`cdd`, `coachDetails`, `error`, etc.).
 */
function normalizeTrainComposition(raw, input = {}) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Empty or invalid response from upstream trainComposition API.');
  }

  const errorText = cleanStr(raw.error || raw.errorMessage || raw.message);
  if (errorText && /chart\s*not\s*prepared/i.test(errorText)) {
    const err = new Error(errorText);
    err.code = 'CHART_NOT_PREPARED';
    err.status = 404;
    throw err;
  }

  const rawCoaches = asArray(raw.cdd || raw.coaches || raw.coachDetails);
  const coaches = rawCoaches.map((c, idx) => ({
    coachName: cleanStr(c.coachName || c.coach || c.name),
    classCode: cleanStr(c.classCode || c.cls || c.class).toUpperCase(),
    position: cleanNum(c.positionFromEngine || c.position || idx + 1),
    totalBerths: cleanNum(c.totalBerths || c.berthCount || 0),
    vacantBerths: cleanNum(c.vacantBerths ?? c.vacantBerthCount ?? c.vacant ?? 0)
  })).filter((c) => c.coachName);

  const classes = Array.from(new Set(coaches.map((c) => c.classCode).filter(Boolean)));

  const rawRoute = asArray(raw.route || raw.stations || raw.stationList);
  const route = rawRoute.map((s) => ({
    code: cleanStr(s.code || s.stationCode || s.stnCode).toUpperCase(),
    name: cleanStr(s.name || s.stationName || s.stnName || s.code),
    arr: cleanStr(s.arr || s.arrivalTime || '—'),
    dep: cleanStr(s.dep || s.departureTime || '—'),
    day: cleanNum(s.day || 1),
    km: cleanNum(s.km || s.distance || 0)
  })).filter((s) => s.code);

  const chartOneDate = cleanStr(raw.chartOneDate || raw.firstChartDate);
  const chartTwoDate = cleanStr(raw.chartTwoDate || raw.secondChartDate);

  let chartStatus = cleanStr(raw.chartStatus);
  if (!chartStatus) {
    if (chartTwoDate) chartStatus = 'Final Chart Prepared';
    else if (chartOneDate || coaches.length > 0) chartStatus = 'First Chart Prepared';
    else chartStatus = 'Status Unknown';
  }

  if (coaches.length === 0 && errorText) {
    const err = new Error(errorText);
    err.code = 'IRCTC_ERROR';
    err.status = 422;
    throw err;
  }

  return {
    trainNo: cleanStr(raw.trainNo || raw.trainNumber || input.trainNo),
    trainName: cleanStr(raw.trainName || raw.name || `Train ${input.trainNo || ''}`),
    from: cleanStr(raw.from || raw.source || raw.trainSourceStation).toUpperCase(),
    to: cleanStr(raw.to || raw.destination).toUpperCase(),
    trainStartDate: cleanStr(raw.trainStartDate || raw.jDate || input.jDate),
    boardingStation: cleanStr(input.boardingStation || raw.boardingStation || raw.from).toUpperCase(),
    remoteStation: cleanStr(raw.remote || raw.remoteStation || raw.remoteLocation || input.boardingStation || raw.from).toUpperCase(),
    nextRemoteStation: cleanStr(raw.nextRemote || raw.nextRemoteStation).toUpperCase(),
    chartOneDate,
    chartTwoDate,
    chartStatus,
    chartPrepared: coaches.length > 0,
    classes,
    coaches,
    totalFullVacant: coaches.reduce((acc, c) => acc + c.vacantBerths, 0),
    route
  };
}

/**
 * Normalizes IRCTC /online-charts/api/vacantBerth response.
 */
function normalizeVacantBerths(raw, fallbackClass = '') {
  if (!raw || typeof raw !== 'object') return [];
  const errorText = cleanStr(raw.error || raw.errorMessage);
  if (errorText && /chart\s*not\s*prepared/i.test(errorText)) {
    const err = new Error(errorText);
    err.code = 'CHART_NOT_PREPARED';
    err.status = 404;
    throw err;
  }

  const list = asArray(raw.vbd || raw.vacantBerths || raw.berths);

  return list.map((v) => {
    const from = cleanStr(v.from || v.fromStation).toUpperCase();
    const to = cleanStr(v.to || v.toStation).toUpperCase();
    const berthCode = cleanStr(v.berthCode || v.berthType).toUpperCase();
    const classCode = cleanStr(v.classCode || v.cls || fallbackClass).toUpperCase();
    const rawFrom = cleanStr(raw.from || raw.trainSourceStation).toUpperCase();
    const rawTo = cleanStr(raw.to || raw.destination).toUpperCase();
    const inferredFull = Boolean(rawFrom && rawTo && from === rawFrom && to === rawTo);
    return {
      coachName: cleanStr(v.coachName || v.coach),
      classCode,
      berthNumber: cleanNum(v.berthNumber || v.berthNo),
      berthCode,
      berthLabel: BERTH_LABELS[berthCode] || berthCode || 'Berth',
      cabinCoupe: cleanStr(v.cabinCoupe || v.cabinCoupeNameNo),
      from,
      to,
      quota: cleanStr(v.quota || 'GN').toUpperCase(),
      isFullJourney: v.isFullJourney !== undefined ? Boolean(v.isFullJourney) : inferredFull
    };
  }).filter((v) => v.coachName && v.berthNumber > 0);
}

/**
 * Normalizes IRCTC /online-charts/api/coachComposition response.
 */
function normalizeCoachComposition(raw, input = {}) {
  if (!raw || typeof raw !== 'object') {
    const err = new Error('Empty or invalid response from upstream coachComposition API.');
    err.code = 'INVALID_UPSTREAM';
    err.status = 502;
    throw err;
  }

  const errorText = cleanStr(raw.error || raw.errorMessage);
  const rawBerths = asArray(raw.bdd || raw.berths || raw.coachBerths);
  if (rawBerths.length === 0 && errorText) {
    const err = new Error(errorText);
    err.code = /chart\s*not\s*prepared/i.test(errorText) ? 'CHART_NOT_PREPARED' : 'IRCTC_ERROR';
    err.status = err.code === 'CHART_NOT_PREPARED' ? 404 : 422;
    throw err;
  }

  const berths = rawBerths.map((b) => {
    const code = cleanStr(b.berthCode || b.berthType).toUpperCase();
    const bsd = asArray(b.bsd || b.segments);
    const isSegVacant = (s) => s.occupancy === false || s.vacant === true || /vacant|empty/i.test(cleanStr(s.status));
    const isSegOccupied = (s) => s.occupancy === true || s.occupied === true || /occupied|booked/i.test(cleanStr(s.status));

    const vacantSegments = bsd
      .filter(isSegVacant)
      .map((s) => ({
        from: cleanStr(s.from || s.fromStation).toUpperCase(),
        to: cleanStr(s.to || s.toStation).toUpperCase(),
        quota: cleanStr(s.quota || 'GN').toUpperCase()
      }));
    const occupiedCount = bsd.filter(isSegOccupied).length;

    let status = 'occupied';
    if (vacantSegments.length > 0 && occupiedCount === 0) status = 'vacant';
    else if (vacantSegments.length > 0) status = 'partial';

    return {
      berthNumber: cleanNum(b.berthNo || b.berthNumber),
      berthCode: code,
      cabinCoupe: cleanStr(b.cabinCoupe || b.cabinCoupeNo),
      status,
      vacantSegments,
      segmentStatus: bsd.map((s) => ({
        from: cleanStr(s.from || s.fromStation).toUpperCase(),
        to: cleanStr(s.to || s.toStation).toUpperCase(),
        vacant: isSegVacant(s)
      }))
    };
  }).filter((b) => b.berthNumber > 0);

  return {
    trainNo: cleanStr(input.trainNo || raw.trainNo),
    coachName: cleanStr(input.coach || raw.coachName),
    classCode: cleanStr(input.cls || raw.classCode).toUpperCase(),
    totalBerths: berths.length,
    berths
  };
}

/**
 * Finds direct vacant berths AND multi-segment seat-hopping paths between
 * `fromCode` and `toCode` along `route`.
 *
 * Uses shortest-path BFS/Dijkstra minimizing:
 *   1. Number of seat hops (legs)
 *   2. Coach changes (same coach strongly preferred)
 */
function findSeatGaps(route, segments, fromCode, toCode, classFilter = 'ALL') {
  const from = cleanStr(fromCode).toUpperCase();
  const to = cleanStr(toCode).toUpperCase();
  const stationIdx = new Map(route.map((s, i) => [s.code.toUpperCase(), i]));

  const startIdx = stationIdx.get(from);
  const endIdx = stationIdx.get(to);

  if (startIdx === undefined || endIdx === undefined || startIdx >= endIdx) {
    return { direct: [], seatHops: [], partialInRange: [] };
  }

  const filtered = segments.filter((seg) => {
    if (classFilter && classFilter !== 'ALL' && seg.classCode !== classFilter) return false;
    const fi = stationIdx.get(seg.from);
    const ti = stationIdx.get(seg.to);
    return fi !== undefined && ti !== undefined && fi < ti;
  });

  const direct = [];
  const partialInRange = [];

  for (const seg of filtered) {
    const fi = stationIdx.get(seg.from);
    const ti = stationIdx.get(seg.to);
    if (fi <= startIdx && ti >= endIdx) {
      direct.push({ ...seg, coversFrom: from, coversTo: to });
    } else if (fi < endIdx && ti > startIdx) {
      partialInRange.push({
        ...seg,
        overlapFromIdx: Math.max(fi, startIdx),
        overlapToIdx: Math.min(ti, endIdx),
        overlapFrom: route[Math.max(fi, startIdx)].code,
        overlapTo: route[Math.min(ti, endIdx)].code
      });
    }
  }

  // Build adjacency segments clipped to [startIdx, endIdx]
  const usableLegs = partialInRange.map((seg) => ({
    ...seg,
    fromIdx: seg.overlapFromIdx,
    toIdx: seg.overlapToIdx
  }));

  // Find best non-overlapping multi-leg paths (up to 4 legs, max 5 plans)
  const plans = [];
  const seenKeys = new Set();

  function dfs(currentIdx, path) {
    if (plans.length >= 25) return;
    if (path.length >= 4) return;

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
            plans.push({
              legs: nextPath,
              hopCount: nextPath.length,
              coachChanges,
              sameCoach: coachChanges === 0
            });
          }
        }
      } else {
        dfs(leg.toIdx, nextPath);
      }
    }
  }

  dfs(startIdx, []);

  plans.sort((a, b) => {
    if (a.hopCount !== b.hopCount) return a.hopCount - b.hopCount;
    if (a.coachChanges !== b.coachChanges) return a.coachChanges - b.coachChanges;
    return a.legs[0].coachName.localeCompare(b.legs[0].coachName);
  });

  return {
    direct,
    seatHops: plans.slice(0, 6),
    partialInRange: partialInRange.sort((a, b) => (b.overlapToIdx - b.overlapFromIdx) - (a.overlapToIdx - a.overlapFromIdx))
  };
}

const _railChartNormalizerApi = {
  BERTH_LABELS,
  normalizeTrainComposition,
  normalizeVacantBerths,
  normalizeCoachComposition,
  findSeatGaps
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = _railChartNormalizerApi;
} else {
  globalThis.RailChartNormalizer = _railChartNormalizerApi;
}

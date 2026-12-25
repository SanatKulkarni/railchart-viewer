'use strict';

/**
 * Built-in realistic demo datasets for offline exploration and testing.
 * Clearly labeled in the UI as "DEMO DATA" so it is never confused with live IRCTC data.
 */

const DEMO_TRAINS = {
  '12952': {
    trainNo: '12952',
    trainName: 'MMCT TEJAS RAJ',
    from: 'NDLS',
    to: 'MMCT',
    trainStartDate: '2026-12-25',
    boardingStation: 'NDLS',
    remoteStation: 'NDLS',
    nextRemoteStation: 'KOTA',
    chartStatus: 'First Chart Prepared',
    chartOneDate: '2026-12-25 08:55',
    chartTwoDate: '',
    chartPrepared: true,
    route: [
      { code: 'NDLS', name: 'New Delhi', arr: '—', dep: '16:55', day: 1, km: 0 },
      { code: 'KOTA', name: 'Kota Jn', arr: '21:30', dep: '21:40', day: 1, km: 465 },
      { code: 'RTM', name: 'Ratlam Jn', arr: '00:42', dep: '00:45', day: 2, km: 731 },
      { code: 'BRC', name: 'Vadodara Jn', arr: '04:00', dep: '04:10', day: 2, km: 993 },
      { code: 'ST', name: 'Surat', arr: '05:45', dep: '05:50', day: 2, km: 1122 },
      { code: 'BVI', name: 'Borivali', arr: '07:53', dep: '07:56', day: 2, km: 1355 },
      { code: 'MMCT', name: 'Mumbai Central', arr: '08:35', dep: '—', day: 2, km: 1384 }
    ],
    coaches: [
      { coachName: 'H1', classCode: '1A', position: 1, totalBerths: 24, vacantBerths: 1 },
      { coachName: 'A1', classCode: '2A', position: 2, totalBerths: 52, vacantBerths: 2 },
      { coachName: 'A2', classCode: '2A', position: 3, totalBerths: 52, vacantBerths: 1 },
      { coachName: 'A3', classCode: '2A', position: 4, totalBerths: 52, vacantBerths: 0 },
      { coachName: 'B1', classCode: '3A', position: 5, totalBerths: 72, vacantBerths: 3 },
      { coachName: 'B2', classCode: '3A', position: 6, totalBerths: 72, vacantBerths: 2 },
      { coachName: 'B3', classCode: '3A', position: 7, totalBerths: 72, vacantBerths: 0 },
      { coachName: 'B4', classCode: '3A', position: 8, totalBerths: 72, vacantBerths: 4 },
      { coachName: 'B5', classCode: '3A', position: 9, totalBerths: 72, vacantBerths: 1 },
      { coachName: 'B6', classCode: '3A', position: 10, totalBerths: 72, vacantBerths: 2 }
    ],
    vacantSegments: [
      { coachName: 'H1', classCode: '1A', berthNumber: 7, berthCode: 'LB', cabinCoupe: 'Cabin C', from: 'NDLS', to: 'KOTA', quota: 'EQ', isFullJourney: false },
      { coachName: 'H1', classCode: '1A', berthNumber: 12, berthCode: 'UB', cabinCoupe: 'Coupe E', from: 'BRC', to: 'MMCT', quota: 'GN', isFullJourney: false },
      { coachName: 'A1', classCode: '2A', berthNumber: 15, berthCode: 'SL', from: 'NDLS', to: 'MMCT', quota: 'CUR', isFullJourney: true },
      { coachName: 'A1', classCode: '2A', berthNumber: 28, berthCode: 'SU', from: 'NDLS', to: 'BRC', quota: 'GN', isFullJourney: false },
      { coachName: 'A2', classCode: '2A', berthNumber: 34, berthCode: 'LB', from: 'KOTA', to: 'MMCT', quota: 'GN', isFullJourney: false },
      { coachName: 'B1', classCode: '3A', berthNumber: 18, berthCode: 'UB', from: 'NDLS', to: 'MMCT', quota: 'CUR', isFullJourney: true },
      { coachName: 'B1', classCode: '3A', berthNumber: 41, berthCode: 'LB', from: 'NDLS', to: 'KOTA', quota: 'GN', isFullJourney: false },
      { coachName: 'B1', classCode: '3A', berthNumber: 68, berthCode: 'UB', from: 'KOTA', to: 'MMCT', quota: 'GN', isFullJourney: false },
      { coachName: 'B2', classCode: '3A', berthNumber: 12, berthCode: 'UB', from: 'NDLS', to: 'RTM', quota: 'GN', isFullJourney: false },
      { coachName: 'B2', classCode: '3A', berthNumber: 31, berthCode: 'SL', from: 'RTM', to: 'ST', quota: 'GN', isFullJourney: false },
      { coachName: 'B4', classCode: '3A', berthNumber: 7, berthCode: 'SL', from: 'NDLS', to: 'BRC', quota: 'GN', isFullJourney: false },
      { coachName: 'B4', classCode: '3A', berthNumber: 22, berthCode: 'LB', from: 'BRC', to: 'MMCT', quota: 'GN', isFullJourney: false },
      { coachName: 'B4', classCode: '3A', berthNumber: 46, berthCode: 'SU', from: 'NDLS', to: 'ST', quota: 'GN', isFullJourney: false },
      { coachName: 'B4', classCode: '3A', berthNumber: 55, berthCode: 'SL', from: 'ST', to: 'MMCT', quota: 'GN', isFullJourney: false },
      { coachName: 'B5', classCode: '3A', berthNumber: 63, berthCode: 'SL', from: 'KOTA', to: 'BRC', quota: 'GN', isFullJourney: false },
      { coachName: 'B6', classCode: '3A', berthNumber: 9, berthCode: 'LB', from: 'NDLS', to: 'KOTA', quota: 'GN', isFullJourney: false },
      { coachName: 'B6', classCode: '3A', berthNumber: 9, berthCode: 'LB', from: 'BRC', to: 'MMCT', quota: 'GN', isFullJourney: false },
      { coachName: 'B6', classCode: '3A', berthNumber: 39, berthCode: 'SL', from: 'NDLS', to: 'MMCT', quota: 'CUR', isFullJourney: true }
    ]
  },

  '12301': {
    trainNo: '12301',
    trainName: 'HWH NDLS RAJDHANI',
    from: 'HWH',
    to: 'NDLS',
    trainStartDate: '2026-12-25',
    boardingStation: 'HWH',
    remoteStation: 'HWH',
    nextRemoteStation: 'DDU',
    chartStatus: 'First Chart Prepared',
    chartOneDate: '2026-12-25 08:50',
    chartTwoDate: '',
    chartPrepared: true,
    route: [
      { code: 'HWH', name: 'Howrah Jn', arr: '—', dep: '16:50', day: 1, km: 0 },
      { code: 'ASN', name: 'Asansol Jn', arr: '18:55', dep: '18:57', day: 1, km: 200 },
      { code: 'DHN', name: 'Dhanbad Jn', arr: '19:50', dep: '19:55', day: 1, km: 259 },
      { code: 'GAYA', name: 'Gaya Jn', arr: '22:18', dep: '22:21', day: 1, km: 458 },
      { code: 'DDU', name: 'Pt. DD Upadhyaya Jn', arr: '00:40', dep: '00:50', day: 2, km: 662 },
      { code: 'PRYJ', name: 'Prayagraj Jn', arr: '02:43', dep: '02:45', day: 2, km: 814 },
      { code: 'CNB', name: 'Kanpur Central', arr: '04:50', dep: '04:55', day: 2, km: 1009 },
      { code: 'NDLS', name: 'New Delhi', arr: '10:05', dep: '—', day: 2, km: 1447 }
    ],
    coaches: [
      { coachName: 'H1', classCode: '1A', position: 1, totalBerths: 24, vacantBerths: 0 },
      { coachName: 'A1', classCode: '2A', position: 2, totalBerths: 52, vacantBerths: 2 },
      { coachName: 'A2', classCode: '2A', position: 3, totalBerths: 52, vacantBerths: 1 },
      { coachName: 'B1', classCode: '3A', position: 4, totalBerths: 72, vacantBerths: 2 },
      { coachName: 'B2', classCode: '3A', position: 5, totalBerths: 72, vacantBerths: 3 },
      { coachName: 'B3', classCode: '3A', position: 6, totalBerths: 72, vacantBerths: 1 },
      { coachName: 'B4', classCode: '3A', position: 7, totalBerths: 72, vacantBerths: 2 }
    ],
    vacantSegments: [
      { coachName: 'A1', classCode: '2A', berthNumber: 11, berthCode: 'SL', from: 'HWH', to: 'GAYA', quota: 'GN', isFullJourney: false },
      { coachName: 'A1', classCode: '2A', berthNumber: 24, berthCode: 'LB', from: 'GAYA', to: 'NDLS', quota: 'GN', isFullJourney: false },
      { coachName: 'A2', classCode: '2A', berthNumber: 40, berthCode: 'UB', from: 'DDU', to: 'NDLS', quota: 'GN', isFullJourney: false },
      { coachName: 'B1', classCode: '3A', berthNumber: 19, berthCode: 'MB', from: 'HWH', to: 'DDU', quota: 'GN', isFullJourney: false },
      { coachName: 'B1', classCode: '3A', berthNumber: 54, berthCode: 'SL', from: 'DDU', to: 'CNB', quota: 'GN', isFullJourney: false },
      { coachName: 'B2', classCode: '3A', berthNumber: 4, berthCode: 'LB', from: 'HWH', to: 'PRYJ', quota: 'GN', isFullJourney: false },
      { coachName: 'B2', classCode: '3A', berthNumber: 31, berthCode: 'SL', from: 'PRYJ', to: 'NDLS', quota: 'GN', isFullJourney: false },
      { coachName: 'B2', classCode: '3A', berthNumber: 66, berthCode: 'UB', from: 'HWH', to: 'NDLS', quota: 'CUR', isFullJourney: true },
      { coachName: 'B3', classCode: '3A', berthNumber: 29, berthCode: 'MB', from: 'CNB', to: 'NDLS', quota: 'GN', isFullJourney: false },
      { coachName: 'B4', classCode: '3A', berthNumber: 14, berthCode: 'SL', from: 'DHN', to: 'PRYJ', quota: 'GN', isFullJourney: false },
      { coachName: 'B4', classCode: '3A', berthNumber: 45, berthCode: 'LB', from: 'HWH', to: 'CNB', quota: 'GN', isFullJourney: false }
    ]
  },

  '22436': {
    trainNo: '22436',
    trainName: 'VANDE BHARAT EXP',
    from: 'NDLS',
    to: 'BSB',
    trainStartDate: '2026-12-25',
    boardingStation: 'NDLS',
    remoteStation: 'NDLS',
    nextRemoteStation: 'CNB',
    chartStatus: 'Final Chart Prepared',
    chartOneDate: '2026-12-24 20:00',
    chartTwoDate: '2026-12-25 05:30',
    chartPrepared: true,
    route: [
      { code: 'NDLS', name: 'New Delhi', arr: '—', dep: '06:00', day: 1, km: 0 },
      { code: 'CNB', name: 'Kanpur Central', arr: '10:08', dep: '10:10', day: 1, km: 440 },
      { code: 'PRYJ', name: 'Prayagraj Jn', arr: '12:08', dep: '12:10', day: 1, km: 635 },
      { code: 'BSB', name: 'Varanasi Jn', arr: '14:00', dep: '—', day: 1, km: 759 }
    ],
    coaches: [
      { coachName: 'C1', classCode: 'CC', position: 1, totalBerths: 44, vacantBerths: 2 },
      { coachName: 'C2', classCode: 'CC', position: 2, totalBerths: 78, vacantBerths: 3 },
      { coachName: 'C3', classCode: 'CC', position: 3, totalBerths: 78, vacantBerths: 0 },
      { coachName: 'C4', classCode: 'CC', position: 4, totalBerths: 78, vacantBerths: 4 },
      { coachName: 'E1', classCode: 'EC', position: 5, totalBerths: 52, vacantBerths: 1 },
      { coachName: 'C5', classCode: 'CC', position: 6, totalBerths: 78, vacantBerths: 1 }
    ],
    vacantSegments: [
      { coachName: 'C1', classCode: 'CC', berthNumber: 12, berthCode: 'WS', from: 'NDLS', to: 'BSB', quota: 'CUR', isFullJourney: true },
      { coachName: 'C1', classCode: 'CC', berthNumber: 28, berthCode: 'AS', from: 'CNB', to: 'BSB', quota: 'GN', isFullJourney: false },
      { coachName: 'C2', classCode: 'CC', berthNumber: 5, berthCode: 'WS', from: 'NDLS', to: 'CNB', quota: 'GN', isFullJourney: false },
      { coachName: 'C2', classCode: 'CC', berthNumber: 33, berthCode: 'MS', from: 'CNB', to: 'PRYJ', quota: 'GN', isFullJourney: false },
      { coachName: 'C2', classCode: 'CC', berthNumber: 61, berthCode: 'AS', from: 'PRYJ', to: 'BSB', quota: 'GN', isFullJourney: false },
      { coachName: 'C4', classCode: 'CC', berthNumber: 17, berthCode: 'WS', from: 'NDLS', to: 'PRYJ', quota: 'GN', isFullJourney: false },
      { coachName: 'C4', classCode: 'CC', berthNumber: 42, berthCode: 'AS', from: 'PRYJ', to: 'BSB', quota: 'GN', isFullJourney: false },
      { coachName: 'C4', classCode: 'CC', berthNumber: 58, berthCode: 'WS', from: 'NDLS', to: 'BSB', quota: 'CUR', isFullJourney: true },
      { coachName: 'C4', classCode: 'CC', berthNumber: 71, berthCode: 'AS', from: 'CNB', to: 'BSB', quota: 'GN', isFullJourney: false },
      { coachName: 'E1', classCode: 'EC', berthNumber: 9, berthCode: 'WS', from: 'CNB', to: 'BSB', quota: 'GN', isFullJourney: false },
      { coachName: 'C5', classCode: 'CC', berthNumber: 23, berthCode: 'MS', from: 'NDLS', to: 'CNB', quota: 'GN', isFullJourney: false }
    ]
  }
};

function berthCodeFor(classCode, berthNumber) {
  const n = Number(berthNumber);
  if (classCode === '3A' || classCode === 'SL' || classCode === '3E') {
    const mod = ((n - 1) % 8) + 1;
    if (mod === 1 || mod === 4) return 'LB';
    if (mod === 2 || mod === 5) return 'MB';
    if (mod === 3 || mod === 6) return 'UB';
    if (mod === 7) return 'SL';
    return 'SU';
  }
  if (classCode === '2A') {
    const mod = ((n - 1) % 6) + 1;
    if (mod === 1 || mod === 3) return 'LB';
    if (mod === 2 || mod === 4) return 'UB';
    if (mod === 5) return 'SL';
    return 'SU';
  }
  if (classCode === '1A') {
    return n % 2 === 1 ? 'LB' : 'UB';
  }
  if (classCode === 'CC') {
    const mod = ((n - 1) % 5) + 1;
    if (mod === 1 || mod === 5) return 'WS';
    if (mod === 2) return 'MS';
    return 'AS';
  }
  if (classCode === 'EC') {
    const mod = ((n - 1) % 4) + 1;
    return mod === 1 || mod === 4 ? 'WS' : 'AS';
  }
  return 'ST';
}

function buildDemoCoachLayout(train, coachName) {
  const coach = train.coaches.find((c) => c.coachName === coachName);
  if (!coach) return null;

  const vacantByBerth = new Map();
  for (const seg of train.vacantSegments) {
    if (seg.coachName !== coachName) continue;
    const list = vacantByBerth.get(seg.berthNumber) || [];
    list.push(seg);
    vacantByBerth.set(seg.berthNumber, list);
  }

  const berths = [];
  const route = train.route;
  const maxStops = route.length - 1;

  for (let b = 1; b <= coach.totalBerths; b++) {
    const segs = vacantByBerth.get(b) || [];
    const code = segs[0]?.berthCode || berthCodeFor(coach.classCode, b);
    let status = 'occupied';
    if (segs.some((s) => s.isFullJourney)) {
      status = 'vacant';
    } else if (segs.length > 0) {
      status = 'partial';
    }

    // Build deterministic per-segment occupancy flags for visual inspection
    const segmentStatus = [];
    for (let i = 0; i < maxStops; i++) {
      const stFrom = route[i].code;
      const stTo = route[i + 1].code;
      const isVacantHere = segs.some((s) => {
        const fi = route.findIndex((r) => r.code === s.from);
        const ti = route.findIndex((r) => r.code === s.to);
        return fi !== -1 && ti !== -1 && i >= fi && i < ti;
      });
      segmentStatus.push({ from: stFrom, to: stTo, vacant: isVacantHere });
    }

    berths.push({
      berthNumber: b,
      berthCode: code,
      cabinCoupe: segs[0]?.cabinCoupe || '',
      status,
      vacantSegments: segs.map((s) => ({ from: s.from, to: s.to, quota: s.quota })),
      segmentStatus
    });
  }

  return {
    trainNo: train.trainNo,
    coachName: coach.coachName,
    classCode: coach.classCode,
    totalBerths: coach.totalBerths,
    berths,
    route: train.route,
    demo: true
  };
}

function getDemoTrainList() {
  return Object.values(DEMO_TRAINS).map((t) => ({
    trainNo: t.trainNo,
    trainName: t.trainName,
    from: t.from,
    to: t.to,
    boardingStation: t.boardingStation,
    chartStatus: t.chartStatus
  }));
}

module.exports = {
  DEMO_TRAINS,
  berthCodeFor,
  buildDemoCoachLayout,
  getDemoTrainList
};

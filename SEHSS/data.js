/* ============================================================
   SEHSS Study Routine — Data Model & Default Schedules
   Faithfully encoded from Notes_261217_234429.pdf
   Study day coordinates: minutes since 00:00 of the day;
   times after midnight (00:00–04:59) are represented as 24:00–28:59
   (e.g. 1:15 AM = 1515, 3:00 AM = 1620) so sorting & math are exact.
   ============================================================ */

(function (global) {
  'use strict';

  const DAY_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

  const DAY_META = {
    mon: { short: 'Mon', name: 'Monday',    profile: 'monwed', subtitle: 'Only School + SEHSS Live' },
    tue: { short: 'Tue', name: 'Tuesday',   profile: 'tue',    subtitle: 'School + Vidyapeeth' },
    wed: { short: 'Wed', name: 'Wednesday', profile: 'monwed', subtitle: 'Only School + SEHSS Live' },
    thu: { short: 'Thu', name: 'Thursday',  profile: 'thufri', subtitle: 'School + Vidyapeeth + Sanskrit' },
    fri: { short: 'Fri', name: 'Friday',    profile: 'thufri', subtitle: 'School + Vidyapeeth + Sanskrit' },
    sat: { short: 'Sat', name: 'Saturday',  profile: 'thufri', subtitle: 'School + Vidyapeeth + Sanskrit' },
    sun: { short: 'Sun', name: 'Sunday',    profile: 'sun',    subtitle: 'Flexible Revision & Backlog (Customizable)' }
  };

  // Maps JS Date.getDay() (0=Sun .. 6=Sat) to DAY_ORDER keys
  const JS_DAY_TO_KEY = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

  const CATEGORIES = {
    'school':       { label: 'School',          colorVar: '--cat-school',       isStudy: false },
    'school-study': { label: 'School Study',    colorVar: '--cat-school-study', isStudy: true },
    'vidyapeeth':   { label: 'PW Vidyapeeth',   colorVar: '--cat-vidyapeeth',   isStudy: true },
    'sanskrit':     { label: 'Sanskrit',        colorVar: '--cat-sanskrit',     isStudy: true },
    'sehss-live':   { label: 'SEHSS Live',      colorVar: '--cat-sehss-live',   isStudy: true },
    'sehss-rec':    { label: 'SEHSS Recorded',  colorVar: '--cat-sehss-rec',    isStudy: true },
    'dpp':          { label: 'DPP & Practice',  colorVar: '--cat-dpp',          isStudy: true },
    'break':        { label: 'Break / Buffer',  colorVar: '--cat-break',        isStudy: false },
    'morning':      { label: 'Wake / Prep',     colorVar: '--cat-morning',      isStudy: false }
  };

  // Conditional toggle definitions per profile
  const PROFILE_SWITCHES = {
    monwed: [
      {
        key: 'class1',
        title: 'SEHSS Class 1 in schedule today?',
        onDesc: '3:30–5:00 PM runs SEHSS Class 1 (Live, 1.5h).',
        offDesc: '3:30–5:00 PM becomes a 1.5h buffer / free slot.',
        defaultValue: true
      }
    ],
    tue: [
      {
        key: 'class1',
        title: 'SEHSS Class 1 in schedule today?',
        onDesc: '9:00 Class 1 (Rec) · 10:40 Class 2 (Rec) · 12:30–2:00 AM DPP (~4h 15m sleep).',
        offDesc: '9:00 Class 2 (Rec) moves up · 10:40–12:10 AM DPP (finish early, ~6h 05m sleep).',
        defaultValue: true
      }
    ],
    thufri: [
      {
        key: 'class3',
        title: 'SEHSS Class 3 in schedule today?',
        onDesc: '11:45–1:15 AM Class 3 (Rec) · 1:20–3:00 AM DPP slot max (~3h 15m sleep).',
        offDesc: '11:45–1:15 AM becomes DPP & Q Practice (finish by 1:15 AM, ~5h 00m sleep).',
        defaultValue: true
      }
    ],
    sun: []
  };

  /**
   * Build the default schedule array for a given day key + switch state.
   * Each slot: { id, start, end, title, category, tag?, note?, isBuffer?, conditional?, switchKey?, pdfNote? }
   */
  function buildDefaultSlots(profile, switches) {
    const sw = switches || {};

    if (profile === 'monwed') {
      const hasClass1 = sw.class1 !== false;
      return [
        { id: 'mw-wake',    start: '06:15', end: '07:00', title: 'Wake up & get ready', category: 'morning', isBuffer: true, note: 'Daily 6:15 AM wake-up anchor.' },
        { id: 'mw-school',  start: '07:00', end: '12:30', title: 'School', category: 'school' },
        { id: 'mw-chill',   start: '12:30', end: '13:30', title: 'Chill & lunch', category: 'break', isBuffer: true, tag: '1 hr' },
        { id: 'mw-sstudy',  start: '13:30', end: '15:30', title: 'School Study', category: 'school-study', pdfNote: 'PDF wrote [3hr]; clock span is 2h.' },
        hasClass1
          ? { id: 'mw-c1', start: '15:30', end: '17:00', title: 'SEHSS Class 1', category: 'sehss-live', tag: 'Live', conditional: true, switchKey: 'class1' }
          : { id: 'mw-c1', start: '15:30', end: '17:00', title: 'Buffer / Free Time (No Class 1)', category: 'break', isBuffer: false, tag: 'Buffer', conditional: true, switchKey: 'class1', note: 'Class 1 not in schedule today.' },
        { id: 'mw-b1',      start: '17:00', end: '17:10', title: 'Short break', category: 'break', isBuffer: true },
        { id: 'mw-c2',      start: '17:10', end: '18:40', title: 'SEHSS Class 2', category: 'sehss-live', tag: 'Live' },
        { id: 'mw-b2',      start: '18:40', end: '18:50', title: 'Short break', category: 'break', isBuffer: true },
        { id: 'mw-c3',      start: '18:50', end: '20:20', title: 'SEHSS Class 3', category: 'sehss-live', tag: 'Live' },
        { id: 'mw-b3',      start: '20:20', end: '21:00', title: 'Buffer time for dinner', category: 'break', isBuffer: true, note: 'Buffer till 9:00 PM.' },
        { id: 'mw-dpp',     start: '21:00', end: '24:00', title: 'DPP & Question Practice', category: 'dpp', tag: 'Till 12 AM', note: 'Wind up DPP and Q practice by midnight.' }
      ];
    }

    if (profile === 'tue') {
      const hasClass1 = sw.class1 !== false;
      const base = [
        { id: 'tue-wake',   start: '06:15', end: '07:00', title: 'Wake up & get ready', category: 'morning', isBuffer: true, note: 'Daily 6:15 AM wake-up anchor.' },
        { id: 'tue-school', start: '07:00', end: '12:30', title: 'School', category: 'school' },
        { id: 'tue-chill',  start: '12:30', end: '13:30', title: 'Chill & lunch', category: 'break', isBuffer: true, tag: '1 hr' },
        { id: 'tue-sstudy', start: '13:30', end: '15:30', title: 'School Study', category: 'school-study', pdfNote: 'PDF wrote [3hr]; clock span is 2h.' },
        { id: 'tue-coffee', start: '15:30', end: '16:00', title: 'Coffee break', category: 'break', isBuffer: true },
        { id: 'tue-vp',     start: '16:00', end: '18:00', title: 'PW Vidyapeeth', category: 'vidyapeeth' },
        { id: 'tue-b1',     start: '18:00', end: '18:50', title: 'Transition / commute', category: 'break', isBuffer: true },
        { id: 'tue-c3',     start: '18:50', end: '20:20', title: 'SEHSS Class 3', category: 'sehss-live', tag: 'Live' },
        { id: 'tue-b2',     start: '20:20', end: '21:00', title: 'Buffer time for dinner', category: 'break', isBuffer: true, note: 'Buffer till 9:00 PM.' }
      ];

      if (hasClass1) {
        base.push(
          { id: 'tue-c1',   start: '21:00', end: '22:30', title: 'SEHSS Class 1', category: 'sehss-rec', tag: 'Rec', conditional: true, switchKey: 'class1' },
          { id: 'tue-b3',   start: '22:30', end: '22:40', title: '10 min buffer', category: 'break', isBuffer: true },
          { id: 'tue-c2',   start: '22:40', end: '24:10', title: 'SEHSS Class 2', category: 'sehss-rec', tag: 'Rec' },
          { id: 'tue-b4',   start: '24:10', end: '24:30', title: '20 min buffer', category: 'break', isBuffer: true, conditional: true, switchKey: 'class1' },
          { id: 'tue-dpp',  start: '24:30', end: '26:00', title: 'DPP or Question Practice', category: 'dpp', tag: 'Late', conditional: true, switchKey: 'class1' }
        );
      } else {
        base.push(
          { id: 'tue-c2-up', start: '21:00', end: '22:30', title: 'SEHSS Class 2 (Moved Up)', category: 'sehss-rec', tag: 'Rec', conditional: true, switchKey: 'class1', note: 'Replaced Class 1 slot since Class 1 is off.' },
          { id: 'tue-b3',    start: '22:30', end: '22:40', title: '10 min buffer', category: 'break', isBuffer: true },
          { id: 'tue-dpp',   start: '22:40', end: '24:10', title: 'DPP & Question Practice', category: 'dpp', tag: 'Early Finish', conditional: true, switchKey: 'class1', note: 'Fills next slot — done by 12:10 AM!' }
        );
      }
      return base;
    }

    if (profile === 'thufri') {
      const hasClass3 = sw.class3 !== false;
      const base = [
        { id: 'tf-wake',    start: '06:15', end: '07:00', title: 'Wake up & get ready', category: 'morning', isBuffer: true, note: 'Daily 6:15 AM wake-up anchor.' },
        { id: 'tf-school',  start: '07:00', end: '12:30', title: 'School', category: 'school' },
        { id: 'tf-chill',   start: '12:30', end: '13:30', title: 'Chill & lunch', category: 'break', isBuffer: true, tag: '1 hr' },
        { id: 'tf-sstudy',  start: '13:30', end: '15:30', title: 'School Study', category: 'school-study', pdfNote: 'PDF wrote [3hr]; clock span is 2h.' },
        { id: 'tf-coffee',  start: '15:30', end: '16:00', title: 'Coffee break', category: 'break', isBuffer: true },
        { id: 'tf-vp',      start: '16:00', end: '18:00', title: 'PW Vidyapeeth', category: 'vidyapeeth' },
        { id: 'tf-b1',      start: '18:00', end: '18:15', title: 'Transition', category: 'break', isBuffer: true },
        { id: 'tf-sans',    start: '18:15', end: '19:15', title: 'Sanskrit', category: 'sanskrit' },
        { id: 'tf-commute', start: '19:15', end: '19:30', title: 'Commute home', category: 'break', isBuffer: true, note: 'Reach home by 7:30 PM.' },
        { id: 'tf-dinner',  start: '19:30', end: '20:00', title: 'Dinner', category: 'break', isBuffer: true, pdfNote: 'PDF wrote [0.1hr]; clock span is 30m.' },
        { id: 'tf-b2',      start: '20:00', end: '20:15', title: '15 min buffer', category: 'break', isBuffer: true },
        { id: 'tf-c1',      start: '20:15', end: '21:45', title: 'SEHSS Class 1', category: 'sehss-rec', tag: 'Rec' },
        { id: 'tf-b3',      start: '21:45', end: '22:00', title: '15 min buffer', category: 'break', isBuffer: true },
        { id: 'tf-c2',      start: '22:00', end: '23:30', title: 'SEHSS Class 2', category: 'sehss-rec', tag: 'Rec' },
        { id: 'tf-b4',      start: '23:30', end: '23:45', title: '15 min buffer', category: 'break', isBuffer: true }
      ];

      if (hasClass3) {
        base.push(
          { id: 'tf-c3',  start: '23:45', end: '25:15', title: 'SEHSS Class 3', category: 'sehss-rec', tag: 'Rec', conditional: true, switchKey: 'class3' },
          { id: 'tf-b5',  start: '25:15', end: '25:20', title: '5 min buffer', category: 'break', isBuffer: true, conditional: true, switchKey: 'class3' },
          { id: 'tf-dpp', start: '25:20', end: '27:00', title: 'DPP & Question Practice', category: 'dpp', tag: 'Max 3 AM', conditional: true, switchKey: 'class3', note: 'Cap strictly at 3:00 AM to protect wake-up.' }
        );
      } else {
        base.push(
          { id: 'tf-dpp', start: '23:45', end: '25:15', title: 'DPP & Question Practice', category: 'dpp', tag: 'No Class 3', conditional: true, switchKey: 'class3', note: 'Class 3 not in schedule — finish by 1:15 AM!' }
        );
      }
      return base;
    }

    // Sunday — clean starter template since PDF covers Mon–Sat
    return [
      { id: 'sun-wake',    start: '06:15', end: '07:30', title: 'Wake up & slow morning', category: 'morning', isBuffer: true },
      { id: 'sun-rev',     start: '09:00', end: '11:30', title: 'Weekly Revision & Backlog', category: 'school-study', note: 'Catch up on weak topics or missed lectures.' },
      { id: 'sun-lunch',   start: '12:30', end: '14:00', title: 'Lunch & rest', category: 'break', isBuffer: true },
      { id: 'sun-mock',    start: '15:00', end: '18:00', title: 'Mock Test / Long Practice', category: 'dpp', tag: 'Suggested' },
      { id: 'sun-analyze', start: '19:00', end: '21:00', title: 'Test Analysis & Planning', category: 'dpp', note: 'Review mistakes & plan next week DPPs.' },
      { id: 'sun-sleep',   start: '22:00', end: '22:30', title: 'Wind down for early sleep', category: 'break', isBuffer: true }
    ];
  }

  const DEFAULT_DPP_ITEMS = [
    { id: 'dpp-sample-1', title: 'Clear pending SEHSS DPPs (from last lecture)', subject: 'Physics', status: 'pending', target: 15, solved: 0, day: 'all' },
    { id: 'dpp-sample-2', title: 'Daily question practice sheet', subject: 'Maths', status: 'pending', target: 20, solved: 0, day: 'all' },
    { id: 'dpp-sample-3', title: 'Sanskrit grammar / chapter revision', subject: 'Sanskrit', status: 'pending', target: 10, solved: 0, day: 'thu' }
  ];

  // Time conversion helpers (supports 00:00..28:59)
  function parseTimeToMins(str) {
    if (!str || typeof str !== 'string') return 0;
    const parts = str.split(':');
    const h = parseInt(parts[0], 10) || 0;
    const m = parseInt(parts[1], 10) || 0;
    return h * 60 + m;
  }

  // Convert HTML <input type="time"> (00:00..23:59) into study-day mins (00:00..04:59 => +24h)
  function inputTimeToStudyMins(str) {
    const mins = parseTimeToMins(str);
    return mins < 5 * 60 ? mins + 24 * 60 : mins;
  }

  // Convert study-day string (may have hour >= 24) to HH:MM (00:00..23:59) for <input type="time">
  function studyTimeToInputTime(str) {
    const total = parseTimeToMins(str) % 1440;
    const h = Math.floor(total / 60);
    const m = total % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }

  function minsToStudyTime(mins) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }

  function formatTime12(minsOrStr) {
    const total = (typeof minsOrStr === 'number' ? minsOrStr : parseTimeToMins(minsOrStr)) % 1440;
    const h24 = Math.floor(total / 60);
    const m = total % 60;
    const suffix = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return h12 + ':' + String(m).padStart(2, '0') + ' ' + suffix;
  }

  function formatDuration(mins) {
    if (mins <= 0) return '0m';
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h === 0) return m + 'm';
    if (m === 0) return h + 'h';
    return h + 'h ' + String(m).padStart(2, '0') + 'm';
  }

  function formatHoursDecimal(mins) {
    return (mins / 60).toFixed(1).replace(/\.0$/, '') + 'h';
  }

  global.SEHSS_DATA = {
    DAY_ORDER,
    DAY_META,
    JS_DAY_TO_KEY,
    CATEGORIES,
    PROFILE_SWITCHES,
    buildDefaultSlots,
    DEFAULT_DPP_ITEMS,
    parseTimeToMins,
    inputTimeToStudyMins,
    studyTimeToInputTime,
    minsToStudyTime,
    formatTime12,
    formatDuration,
    formatHoursDecimal
  };
})(window);

/* ============================================================
   SEHSS Study Routine Manager — Application Logic
   Pure vanilla JS, zero dependencies, localStorage persistence.
   ============================================================ */

(function () {
  'use strict';

  const D = window.SEHSS_DATA;
  const STORAGE_KEY = 'sehss-routine-state-v1';
  const THEME_KEY = 'sehss-color-scheme';
  const RING_CIRCUMFERENCE = 2 * Math.PI * 70; // 439.82

  // ----- Study-day date helpers (rollover at 05:00 AM) -----
  function getActiveStudyDate(now) {
    const d = new Date(now.getTime());
    if (d.getHours() < 5) {
      d.setDate(d.getDate() - 1);
    }
    return d;
  }

  function toDateKey(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getStudyDayKey(now) {
    return D.JS_DAY_TO_KEY[getActiveStudyDate(now).getDay()];
  }

  function getCurrentStudyMins(now) {
    const mins = now.getHours() * 60 + now.getMinutes();
    return mins < 5 * 60 ? mins + 1440 : mins;
  }

  function getCurrentStudySecs(now) {
    return getCurrentStudyMins(now) * 60 + now.getSeconds();
  }

  // ----- State management -----
  function createDefaultState() {
    return {
      wakeup: '06:15',
      showBuffers: true,
      soundEnabled: true,
      // Default switch settings per profile: { monwed: { class1: true }, ... }
      profileSwitches: {
        monwed: { class1: true },
        tue: { class1: true },
        thufri: { class3: true }
      },
      // Custom overrides per dayKey (only populated when user adds/edits/deletes a slot)
      customSchedules: {},
      // Checkoffs per dateKey: { '2026-12-19': { [slotId]: true } }
      checksByDate: {},
      // Per-slot user notes override (persisted across sessions): { [slotId]: 'text' }
      slotNotes: {},
      // DPP items
      dppItems: D.DEFAULT_DPP_ITEMS.map((item) => ({ ...item })),
      // Carry-over / remaining backlog items
      backlogItems: [],
      // Dates whose yesterday carry-over prompt was dismissed
      dismissedCarryoverDates: {}
    };
  }

  function loadState() {
    const fallback = createDefaultState();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        ...fallback,
        ...parsed,
        profileSwitches: {
          ...fallback.profileSwitches,
          ...(parsed.profileSwitches || {})
        },
        customSchedules: parsed.customSchedules || {},
        checksByDate: parsed.checksByDate || {},
        slotNotes: parsed.slotNotes || {},
        dppItems: Array.isArray(parsed.dppItems) ? parsed.dppItems : fallback.dppItems,
        backlogItems: Array.isArray(parsed.backlogItems) ? parsed.backlogItems : [],
        dismissedCarryoverDates: parsed.dismissedCarryoverDates || {}
      };
    } catch (e) {
      return fallback;
    }
  }

  let state = loadState();
  let saveTimer = null;

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      showToast('Could not save to browser storage.');
    }
  }

  function saveStateSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveState, 120);
  }

  // Runtime UI state
  const initNow = new Date();
  let selectedDayKey = getStudyDayKey(initNow);
  let activeView = 'today';
  let dppStatusFilter = 'all';
  let dppSubjectFilter = 'all';
  let backlogFilter = 'active';

  // Timer state
  let timer = {
    totalSecs: 25 * 60,
    remainingSecs: 25 * 60,
    running: false,
    label: 'Ready · Pick a preset or slot',
    intervalId: null,
    endAtMs: null
  };

  // ----- Schedule resolution -----
  function getSwitchesForDay(dayKey) {
    const profile = D.DAY_META[dayKey].profile;
    return state.profileSwitches[profile] || {};
  }

  function getSlotsForDay(dayKey) {
    const custom = state.customSchedules[dayKey];
    let slots;
    if (Array.isArray(custom)) {
      slots = custom.map((s) => ({ ...s }));
    } else {
      const profile = D.DAY_META[dayKey].profile;
      slots = D.buildDefaultSlots(profile, getSwitchesForDay(dayKey));
    }
    slots.sort((a, b) => D.parseTimeToMins(a.start) - D.parseTimeToMins(b.start));
    return slots;
  }

  function computeSleepInfo(slots) {
    const wakeMins = D.parseTimeToMins(state.wakeup || '06:15');
    const nextWake = 1440 + wakeMins;
    const lastActive = slots.reduce((max, s) => {
      const end = D.parseTimeToMins(s.end);
      return end > max ? end : max;
    }, 0);
    const sleepMins = Math.max(0, nextWake - lastActive);
    const level = sleepMins < 300 ? 'danger' : sleepMins < 360 ? 'warn' : 'ok';
    return { lastEnd: lastActive, sleepMins, level, wakeMins };
  }

  function getDateKeyForDay(dayKey) {
    const now = new Date();
    const activeStudyDate = getActiveStudyDate(now);
    const activeKey = D.JS_DAY_TO_KEY[activeStudyDate.getDay()];
    const activeIdx = D.DAY_ORDER.indexOf(activeKey);
    const targetIdx = D.DAY_ORDER.indexOf(dayKey);
    const diff = targetIdx - activeIdx;
    const d = new Date(activeStudyDate.getTime());
    d.setDate(d.getDate() + diff);
    return toDateKey(d);
  }

  function isSlotDone(dayKey, slotId) {
    const dk = getDateKeyForDay(dayKey);
    return Boolean(state.checksByDate[dk] && state.checksByDate[dk][slotId]);
  }

  function toggleSlotDone(dayKey, slotId, checked) {
    const dk = getDateKeyForDay(dayKey);
    if (!state.checksByDate[dk]) state.checksByDate[dk] = {};
    if (checked) {
      state.checksByDate[dk][slotId] = true;
    } else {
      delete state.checksByDate[dk][slotId];
    }
    saveState();
    renderAll();
  }

  function calcStudyMinutes(slots) {
    return slots.reduce((sum, s) => {
      const cat = D.CATEGORIES[s.category];
      if (!cat || !cat.isStudy) return sum;
      return sum + Math.max(0, D.parseTimeToMins(s.end) - D.parseTimeToMins(s.start));
    }, 0);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ----- Toast -----
  let toastTimeout = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
      el.hidden = true;
    }, 2600);
  }

  // ----- Theme handling (meta[name="color-scheme"]) -----
  const metaScheme = document.querySelector('meta[name="color-scheme"]');
  const darkMql = window.matchMedia('(prefers-color-scheme: dark)');

  function getStoredTheme() {
    try {
      const val = localStorage.getItem(THEME_KEY);
      return val === 'light' || val === 'dark' ? val : 'system';
    } catch (e) {
      return 'system';
    }
  }

  function getRenderedScheme() {
    const stored = getStoredTheme();
    if (stored === 'light' || stored === 'dark') return stored;
    return darkMql.matches ? 'dark' : 'light';
  }

  function applyTheme(mode) {
    const content = mode === 'light' || mode === 'dark' ? mode : 'light dark';
    if (metaScheme) metaScheme.content = content;
    try {
      if (mode === 'light' || mode === 'dark') {
        localStorage.setItem(THEME_KEY, mode);
      } else {
        localStorage.removeItem(THEME_KEY);
      }
    } catch (e) {}
    syncThemeRadios();
  }

  function syncThemeRadios() {
    const stored = getStoredTheme();
    const radios = document.querySelectorAll('input[name="theme-mode"]');
    radios.forEach((r) => {
      r.checked = r.value === stored;
    });
  }

  // 2-state comfort toggle follows modern-web-guidance: revert to system when target matches OS
  function toggleComfortTheme() {
    const current = getRenderedScheme();
    const target = current === 'dark' ? 'light' : 'dark';
    const system = darkMql.matches ? 'dark' : 'light';
    if (target === system) {
      applyTheme('system');
      showToast('Theme set to System default');
    } else {
      applyTheme(target);
      showToast(`Theme pinned to ${target}`);
    }
  }

  window.addEventListener('storage', (e) => {
    if (e.key === THEME_KEY) {
      const val = e.newValue === 'light' || e.newValue === 'dark' ? e.newValue : 'light dark';
      if (metaScheme) metaScheme.content = val;
      syncThemeRadios();
    }
  });

  // ----- Tabs navigation (accessible + hidden="until-found") -----
  const tabs = Array.from(document.querySelectorAll('#main-tablist [role="tab"]'));
  const panels = Array.from(document.querySelectorAll('[role="tabpanel"]'));

  function selectView(viewName, focusTab) {
    activeView = viewName;
    tabs.forEach((tab) => {
      const isSelected = tab.dataset.view === viewName;
      tab.setAttribute('aria-selected', String(isSelected));
      tab.tabIndex = isSelected ? 0 : -1;
      if (isSelected) {
        tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        if (focusTab) tab.focus();
      }
    });
    panels.forEach((panel) => {
      const isMatch = panel.dataset.panel === viewName;
      if (isMatch) {
        panel.removeAttribute('hidden');
      } else {
        panel.hidden = 'until-found';
      }
    });
    if (viewName === 'weekly') renderWeeklyView();
    if (viewName === 'backlog') renderBacklogView();
    if (viewName === 'dpp') renderDppView();
    if (viewName === 'stats') renderStatsView();
  }

  tabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => selectView(tab.dataset.view, false));
    tab.addEventListener('keydown', (e) => {
      let nextIdx = null;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = tabs.length - 1;
      if (nextIdx !== null) {
        e.preventDefault();
        selectView(tabs[nextIdx].dataset.view, true);
      }
    });
  });

  panels.forEach((panel) => {
    panel.addEventListener('beforematch', () => {
      selectView(panel.dataset.panel, false);
    });
  });

  // ----- Clock & Live Hero -----
  function updateClock() {
    const now = new Date();
    const clockTime = document.getElementById('clock-time');
    const clockMeta = document.getElementById('clock-meta');
    if (clockTime) {
      clockTime.textContent = D.formatTime12(now.getHours() * 60 + now.getMinutes());
    }
    if (clockMeta) {
      const studyDayKey = getStudyDayKey(now);
      const isLateNight = now.getHours() < 5;
      const dayLabel = D.DAY_META[studyDayKey].short;
      clockMeta.textContent = isLateNight ? `${dayLabel} night` : now.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    }
  }

  function formatCountdown(secs) {
    const s = Math.max(0, Math.floor(secs));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) {
      return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
    }
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function renderDayBar() {
    const pillsEl = document.getElementById('day-pills');
    const ctxEl = document.getElementById('day-context');
    const todayKey = getStudyDayKey(new Date());

    pillsEl.innerHTML = D.DAY_ORDER.map((dk) => {
      const meta = D.DAY_META[dk];
      const isToday = dk === todayKey;
      const isActive = dk === selectedDayKey;
      return `<button type="button" class="day-pill${isActive ? ' is-active' : ''}" data-day="${dk}" aria-pressed="${isActive}">
        ${isToday ? '<span class="today-dot" aria-hidden="true"></span>' : ''}
        <span>${meta.short}</span>
      </button>`;
    }).join('');

    pillsEl.querySelectorAll('.day-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedDayKey = btn.dataset.day;
        renderTodayView();
      });
    });

    const meta = D.DAY_META[selectedDayKey];
    const hasCustom = Array.isArray(state.customSchedules[selectedDayKey]);
    ctxEl.innerHTML = `
      <span>${escapeHtml(meta.subtitle)}</span>
      ${hasCustom ? `<button type="button" class="link-btn" id="reset-day-custom" title="Restore PDF template for ${meta.name}">Reset day</button>` : ''}
    `;
    const resetDayBtn = document.getElementById('reset-day-custom');
    if (resetDayBtn) {
      resetDayBtn.addEventListener('click', () => {
        delete state.customSchedules[selectedDayKey];
        saveState();
        renderAll();
        showToast(`${meta.name} reset to default schedule`);
      });
    }
  }

  function renderSwitchesBar() {
    const bar = document.getElementById('switches-bar');
    const profile = D.DAY_META[selectedDayKey].profile;
    const defs = D.PROFILE_SWITCHES[profile] || [];
    const hasCustom = Array.isArray(state.customSchedules[selectedDayKey]);

    if (defs.length === 0) {
      bar.hidden = true;
      bar.innerHTML = '';
      return;
    }

    const currentSw = getSwitchesForDay(selectedDayKey);
    bar.hidden = false;
    bar.innerHTML = defs.map((def) => {
      const isOn = currentSw[def.key] !== false;
      const desc = hasCustom
        ? 'Custom edits active for this day — click "Reset day" above to re-apply automatic conditional switching.'
        : (isOn ? def.onDesc : def.offDesc);
      return `<div class="switch-item">
        <label class="switch">
          <input type="checkbox" data-switch-profile="${profile}" data-switch-key="${def.key}" ${isOn ? 'checked' : ''} ${hasCustom ? 'disabled' : ''}>
          <span class="switch-track" aria-hidden="true"></span>
        </label>
        <div class="switch-text">
          <span class="switch-title">${escapeHtml(def.title)}</span>
          <span class="switch-desc">${escapeHtml(desc)}</span>
        </div>
      </div>`;
    }).join('');

    bar.querySelectorAll('input[data-switch-key]').forEach((input) => {
      input.addEventListener('change', () => {
        const prof = input.dataset.switchProfile;
        const key = input.dataset.switchKey;
        if (!state.profileSwitches[prof]) state.profileSwitches[prof] = {};
        state.profileSwitches[prof][key] = input.checked;
        saveState();
        renderAll();
        showToast(`${key === 'class1' ? 'SEHSS Class 1' : 'SEHSS Class 3'} marked ${input.checked ? 'ON' : 'OFF'} for ${prof === 'monwed' ? 'Mon & Wed' : prof === 'tue' ? 'Tuesday' : 'Thu–Sat'}`);
      });
    });
  }

  function renderHeroCards(slots) {
    const nowCard = document.getElementById('now-card');
    const summaryCard = document.getElementById('summary-card');
    const now = new Date();
    const todayKey = getStudyDayKey(now);
    const isViewingToday = selectedDayKey === todayKey;
    const nowSecs = getCurrentStudySecs(now);

    let currentSlot = null;
    let nextSlot = null;

    if (isViewingToday) {
      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        const st = D.parseTimeToMins(s.start) * 60;
        const en = D.parseTimeToMins(s.end) * 60;
        if (nowSecs >= st && nowSecs < en) {
          currentSlot = s;
          nextSlot = slots.slice(i + 1).find((x) => !x.isBuffer) || slots[i + 1] || null;
          break;
        }
        if (nowSecs < st && !nextSlot) {
          nextSlot = s;
        }
      }
    }

    if (isViewingToday && currentSlot) {
      const cat = D.CATEGORIES[currentSlot.category] || D.CATEGORIES.break;
      const st = D.parseTimeToMins(currentSlot.start) * 60;
      const en = D.parseTimeToMins(currentSlot.end) * 60;
      const pct = Math.min(100, Math.max(0, ((nowSecs - st) / Math.max(1, en - st)) * 100));
      const remSecs = en - nowSecs;
      const done = isSlotDone(selectedDayKey, currentSlot.id);
      const minsDur = Math.max(1, Math.round((en - st) / 60));

      nowCard.style.setProperty('--now-color', `var(${cat.colorVar})`);
      nowCard.innerHTML = `
        <div class="now-top">
          <div>
            <div class="now-eyebrow">
              <span class="pulse-dot" aria-hidden="true"></span>
              <span>Happening Now · ${escapeHtml(cat.label)}</span>
              ${currentSlot.tag ? `<span class="badge badge-neutral">${escapeHtml(currentSlot.tag)}</span>` : ''}
            </div>
            <h1 class="now-title">${escapeHtml(currentSlot.title)}</h1>
            <p class="now-time">${D.formatTime12(currentSlot.start)} – ${D.formatTime12(currentSlot.end)} (${D.formatDuration(minsDur)})</p>
          </div>
          <div class="now-countdown">
            <div class="countdown-num">${formatCountdown(remSecs)}</div>
            <div class="countdown-label">remaining</div>
          </div>
        </div>
        <div class="progress-track" role="progressbar" aria-valuenow="${Math.round(pct)}" aria-valuemin="0" aria-valuemax="100" aria-label="Current block progress">
          <div class="progress-fill" style="inline-size: ${pct.toFixed(1)}%"></div>
        </div>
        <div class="now-footer">
          <div class="now-actions">
            <button type="button" class="btn btn-primary btn-sm" id="hero-start-timer">Focus remaining (${Math.max(1, Math.ceil(remSecs / 60))}m)</button>
            <button type="button" class="btn btn-secondary btn-sm" id="hero-mark-done">${done ? 'Mark incomplete' : 'Mark done'}</button>
            <button type="button" class="btn btn-ghost btn-sm" id="hero-defer-btn" title="Move remaining part to backlog or Sunday">Leftover?</button>
          </div>
          ${nextSlot ? `<div class="now-next">Next: <strong>${escapeHtml(nextSlot.title)}</strong> at ${D.formatTime12(nextSlot.start)}</div>` : `<div class="now-next">Final slot of the day — sleep after this!</div>`}
        </div>
      `;

      document.getElementById('hero-start-timer')?.addEventListener('click', () => {
        loadTimer(Math.max(60, Math.round(remSecs)), currentSlot.title, true);
      });
      document.getElementById('hero-mark-done')?.addEventListener('click', () => {
        toggleSlotDone(selectedDayKey, currentSlot.id, !done);
      });
      document.getElementById('hero-defer-btn')?.addEventListener('click', () => {
        openCarryoverFromSlot(currentSlot, Math.max(5, Math.round(remSecs / 60 / 5) * 5));
      });
    } else if (isViewingToday && nextSlot) {
      const cat = D.CATEGORIES[nextSlot.category] || D.CATEGORIES.break;
      const st = D.parseTimeToMins(nextSlot.start) * 60;
      const waitSecs = st - nowSecs;
      nowCard.style.setProperty('--now-color', `var(${cat.colorVar})`);
      nowCard.innerHTML = `
        <div class="now-top">
          <div>
            <div class="now-eyebrow">
              <span>Up Next · ${escapeHtml(cat.label)}</span>
            </div>
            <h1 class="now-title">${escapeHtml(nextSlot.title)}</h1>
            <p class="now-time">Starts at ${D.formatTime12(nextSlot.start)} – ${D.formatTime12(nextSlot.end)}</p>
          </div>
          <div class="now-countdown">
            <div class="countdown-num">${formatCountdown(waitSecs)}</div>
            <div class="countdown-label">until start</div>
          </div>
        </div>
        <div class="now-footer">
          <div class="now-actions">
            <button type="button" class="btn btn-primary btn-sm" id="hero-start-next">Load in Focus Timer</button>
          </div>
          <div class="now-next">Use this gap to hydrate, stretch, or prepare notes.</div>
        </div>
      `;
      document.getElementById('hero-start-next')?.addEventListener('click', () => {
        const dur = Math.max(1, D.parseTimeToMins(nextSlot.end) - D.parseTimeToMins(nextSlot.start)) * 60;
        loadTimer(dur, nextSlot.title, false);
      });
    } else if (isViewingToday) {
      nowCard.style.setProperty('--now-color', 'var(--ok)');
      nowCard.innerHTML = `
        <div class="now-top">
          <div>
            <div class="now-eyebrow"><span>Rest &amp; Sleep Window</span></div>
            <h1 class="now-title">All scheduled slots finished</h1>
            <p class="now-time">Next wake-up anchor: ${D.formatTime12(state.wakeup)}</p>
          </div>
        </div>
        <div class="now-footer">
          <div class="now-next">Protect your sleep so tomorrow's <strong>6:15 AM</strong> start stays sharp.</div>
        </div>
      `;
    } else {
      const meta = D.DAY_META[selectedDayKey];
      const firstMain = slots.find((s) => !s.isBuffer) || slots[0];
      const sleep = computeSleepInfo(slots);
      nowCard.style.setProperty('--now-color', 'var(--accent)');
      nowCard.innerHTML = `
        <div class="now-top">
          <div>
            <div class="now-eyebrow"><span>Previewing ${escapeHtml(meta.name)}</span></div>
            <h1 class="now-title">${escapeHtml(meta.subtitle)}</h1>
            <p class="now-time">${firstMain ? `First block: ${D.formatTime12(firstMain.start)} · ` : ''}Last slot ends ${D.formatTime12(sleep.lastEnd)}</p>
          </div>
          <div class="now-actions">
            <button type="button" class="btn btn-secondary btn-sm" id="jump-back-today">Go to Today</button>
          </div>
        </div>
        <div class="now-footer">
          <div class="now-next">You can toggle optional classes or edit slots for <strong>${escapeHtml(meta.name)}</strong> directly below.</div>
        </div>
      `;
      document.getElementById('jump-back-today')?.addEventListener('click', () => {
        selectedDayKey = todayKey;
        renderTodayView();
      });
    }

    // Summary Card
    const mainSlots = slots.filter((s) => !s.isBuffer);
    const doneCount = mainSlots.filter((s) => isSlotDone(selectedDayKey, s.id)).length;
    const studyMins = calcStudyMinutes(slots);
    const sleep = computeSleepInfo(slots);
    const pctDone = mainSlots.length ? Math.round((doneCount / mainSlots.length) * 100) : 0;

    summaryCard.innerHTML = `
      <div class="summary-stats">
        <div class="mini-stat">
          <div class="mini-stat-label">Study Time</div>
          <div class="mini-stat-val">${D.formatDuration(studyMins)}</div>
        </div>
        <div class="mini-stat">
          <div class="mini-stat-label">Blocks Done</div>
          <div class="mini-stat-val">${doneCount}/${mainSlots.length}</div>
        </div>
      </div>
      <div>
        <div style="display:flex;justify-content:space-between;font-size:0.74rem;color:var(--text-muted);margin-block-end:0.3rem;">
          <span>Daily completion</span>
          <span style="font-family:var(--font-mono);font-weight:600;">${pctDone}%</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="--now-color: var(--ok); inline-size: ${pctDone}%"></div>
        </div>
      </div>
      <div class="sleep-banner is-${sleep.level}">
        <span>Sleep forecast (till ${D.formatTime12(state.wakeup)})</span>
        <strong>${D.formatDuration(sleep.sleepMins)}</strong>
      </div>
    `;
  }

  function renderTimeline(slots) {
    const list = document.getElementById('timeline-list');
    const heading = document.getElementById('timeline-heading');
    const subheading = document.getElementById('timeline-subheading');
    const meta = D.DAY_META[selectedDayKey];
    const sleep = computeSleepInfo(slots);
    const todayKey = getStudyDayKey(new Date());
    const nowSecs = getCurrentStudySecs(new Date());

    heading.textContent = `${meta.name} Timeline`;
    subheading.textContent = `Wake ${D.formatTime12(state.wakeup)} → Finish ${D.formatTime12(sleep.lastEnd)}`;

    const visibleSlots = state.showBuffers ? slots : slots.filter((s) => !s.isBuffer);

    if (visibleSlots.length === 0) {
      list.innerHTML = `<li class="card empty-state">No slots yet. Click <strong>Add slot</strong> to build this day's routine.</li>`;
      return;
    }

    list.innerHTML = visibleSlots.map((slot) => {
      const cat = D.CATEGORIES[slot.category] || D.CATEGORIES.break;
      const startMins = D.parseTimeToMins(slot.start);
      const endMins = D.parseTimeToMins(slot.end);
      const durMins = Math.max(0, endMins - startMins);
      const done = isSlotDone(selectedDayKey, slot.id);
      const isDeferred = isSlotDeferredForDay(selectedDayKey, slot.id);
      const isCurrent = selectedDayKey === todayKey && nowSecs >= startMins * 60 && nowSecs < endMins * 60;
      const userNote = state.slotNotes[slot.id] || slot.note || '';

      if (slot.isBuffer) {
        return `<li class="slot-row is-buffer${isCurrent ? ' is-current' : ''}">
          <div class="slot-time-col">
            <span class="slot-time-start">${D.formatTime12(slot.start)}</span>
          </div>
          <div class="buffer-row-wrap">
            <div class="buffer-pill">
              <span>${escapeHtml(slot.title)}</span>
              <span class="slot-duration">${D.formatDuration(durMins)}</span>
              ${slot.pdfNote ? `<span title="${escapeHtml(slot.pdfNote)}" aria-label="${escapeHtml(slot.pdfNote)}">ⓘ</span>` : ''}
            </div>
            <button type="button" class="icon-btn icon-btn-sm" data-edit-slot="${escapeHtml(slot.id)}" aria-label="Edit ${escapeHtml(slot.title)}" title="Edit">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>
            </button>
          </div>
        </li>`;
      }

      return `<li class="slot-row${isCurrent ? ' is-current' : ''}${done ? ' is-done' : ''}${slot.conditional ? ' is-conditional' : ''}" style="--slot-color: var(${cat.colorVar})">
        <div class="slot-time-col">
          <span class="slot-time-start">${D.formatTime12(slot.start)}</span>
          <span class="slot-time-end">${D.formatTime12(slot.end)}</span>
        </div>
        <div class="slot-card">
          <input type="checkbox" class="slot-check" data-check-slot="${escapeHtml(slot.id)}" ${done ? 'checked' : ''} aria-label="Mark ${escapeHtml(slot.title)} complete">
          <div class="slot-body">
            <div class="slot-title-row">
              <span class="slot-title">${escapeHtml(slot.title)}</span>
              ${slot.tag ? `<span class="badge badge-neutral">${escapeHtml(slot.tag)}</span>` : ''}
              ${slot.conditional ? `<span class="badge badge-conditional">Conditional</span>` : ''}
              ${isDeferred ? `<span class="badge badge-warn">In Backlog</span>` : ''}
              ${isCurrent ? `<span class="badge badge-ok">Now</span>` : ''}
            </div>
            <div class="slot-meta">
              <span>${escapeHtml(cat.label)}</span>
              <span>·</span>
              <span class="slot-duration">${D.formatDuration(durMins)}</span>
              ${slot.pdfNote ? `<span title="${escapeHtml(slot.pdfNote)}">· <em>${escapeHtml(slot.pdfNote)}</em></span>` : ''}
            </div>
            ${userNote ? `<div class="slot-note-line">${escapeHtml(userNote)}</div>` : ''}
          </div>
          <div class="slot-actions">
            <button type="button" class="icon-btn icon-btn-sm" data-defer-slot="${escapeHtml(slot.id)}" title="Carry leftover work to backlog / Sunday" aria-label="Carry over ${escapeHtml(slot.title)} to backlog">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
            </button>
            <button type="button" class="icon-btn icon-btn-sm" data-timer-slot="${escapeHtml(slot.id)}" title="Load ${D.formatDuration(durMins)} in focus timer" aria-label="Start timer for ${escapeHtml(slot.title)}">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M5 3 2 6M22 6l-3-3M9 2h6"/></svg>
            </button>
            <button type="button" class="icon-btn icon-btn-sm" data-edit-slot="${escapeHtml(slot.id)}" title="Edit slot" aria-label="Edit ${escapeHtml(slot.title)}">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>
            </button>
          </div>
        </div>
      </li>`;
    }).join('');

    list.querySelectorAll('[data-check-slot]').forEach((cb) => {
      cb.addEventListener('change', () => {
        toggleSlotDone(selectedDayKey, cb.dataset.checkSlot, cb.checked);
      });
    });

    list.querySelectorAll('[data-timer-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = slots.find((s) => s.id === btn.dataset.timerSlot);
        if (!slot) return;
        const secs = Math.max(60, (D.parseTimeToMins(slot.end) - D.parseTimeToMins(slot.start)) * 60);
        loadTimer(secs, slot.title, false);
        showToast(`Loaded "${slot.title}" in Focus Timer`);
      });
    });

    list.querySelectorAll('[data-defer-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const slot = slots.find((s) => s.id === btn.dataset.deferSlot);
        if (!slot) return;
        const dur = Math.max(15, D.parseTimeToMins(slot.end) - D.parseTimeToMins(slot.start));
        openCarryoverFromSlot(slot, dur);
      });
    });

    list.querySelectorAll('[data-edit-slot]').forEach((btn) => {
      btn.addEventListener('click', () => openSlotDialog(btn.dataset.editSlot));
    });
  }

  function renderQuickDpp() {
    const list = document.getElementById('quick-dpp-list');
    const items = state.dppItems.filter((it) => it.day === 'all' || it.day === selectedDayKey).slice(0, 6);
    if (items.length === 0) {
      list.innerHTML = `<li class="empty-state" style="padding:0.75rem 0.25rem;">No DPP items queued for ${D.DAY_META[selectedDayKey].short}.</li>`;
      return;
    }
    list.innerHTML = items.map((it) => {
      const done = it.status === 'done';
      return `<li class="quick-dpp-item${done ? ' is-done' : ''}">
        <input type="checkbox" data-quick-dpp="${escapeHtml(it.id)}" ${done ? 'checked' : ''} aria-label="Mark ${escapeHtml(it.title)} done">
        <span class="quick-dpp-title" title="${escapeHtml(it.title)}">${escapeHtml(it.title)}</span>
        <span class="badge badge-neutral">${it.solved}/${it.target}</span>
      </li>`;
    }).join('');

    list.querySelectorAll('[data-quick-dpp]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const item = state.dppItems.find((x) => x.id === cb.dataset.quickDpp);
        if (!item) return;
        item.status = cb.checked ? 'done' : 'pending';
        if (cb.checked && item.solved < item.target) item.solved = item.target;
        saveState();
        renderAll();
      });
    });
  }

  function renderTodayView() {
    const slots = getSlotsForDay(selectedDayKey);
    renderDayBar();
    renderSwitchesBar();
    renderCarryoverBanner();
    renderHeroCards(slots);
    renderTimeline(slots);
    renderQuickBacklog();
    renderQuickDpp();
    updateBacklogTabBadge();
  }

  // ----- Carry-Over & Backlog System -----
  function getYesterdayInfo() {
    const active = getActiveStudyDate(new Date());
    const y = new Date(active.getTime());
    y.setDate(y.getDate() - 1);
    return {
      dateObj: y,
      dateKey: toDateKey(y),
      dayKey: D.JS_DAY_TO_KEY[y.getDay()]
    };
  }

  function getUnfinishedFromYesterday() {
    const y = getYesterdayInfo();
    const checks = state.checksByDate[y.dateKey] || {};
    const slots = getSlotsForDay(y.dayKey);
    return slots.filter((s) => {
      const cat = D.CATEGORIES[s.category];
      if (!cat || !cat.isStudy || s.isBuffer) return false;
      if (checks[s.id]) return false;
      // Skip if already parked in backlog from yesterday
      const already = state.backlogItems.some((b) => b.originDate === y.dateKey && b.originSlotId === s.id);
      return !already;
    });
  }

  function isSlotDeferredForDay(dayKey, slotId) {
    const dk = getDateKeyForDay(dayKey);
    return state.backlogItems.some((b) => b.status !== 'done' && b.originDate === dk && b.originSlotId === slotId);
  }

  function updateBacklogTabBadge() {
    const badge = document.getElementById('backlog-tab-badge');
    if (!badge) return;
    const count = state.backlogItems.filter((b) => b.status !== 'done').length;
    badge.textContent = String(count);
    badge.hidden = count === 0;
  }

  function importUnfinishedFromYesterday(targetDay) {
    const y = getYesterdayInfo();
    const missed = getUnfinishedFromYesterday();
    if (missed.length === 0) {
      showToast('No unfinished study blocks found from yesterday.');
      return;
    }
    missed.forEach((s) => {
      const mins = Math.max(15, D.parseTimeToMins(s.end) - D.parseTimeToMins(s.start));
      state.backlogItems.unshift({
        id: 'bl-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
        title: `${s.title} (${D.DAY_META[y.dayKey].short})`,
        category: s.category,
        remainingMins: mins,
        targetDay: targetDay || 'sun',
        priority: 'high',
        note: `Carried over from ${D.DAY_META[y.dayKey].name} (${D.formatTime12(s.start)}–${D.formatTime12(s.end)}).`,
        status: 'open',
        originDate: y.dateKey,
        originSlotId: s.id,
        createdAt: Date.now()
      });
    });
    state.dismissedCarryoverDates[y.dateKey] = true;
    saveState();
    renderAll();
    showToast(`Moved ${missed.length} unfinished item${missed.length === 1 ? '' : 's'} to Backlog`);
  }

  function renderCarryoverBanner() {
    const banner = document.getElementById('carryover-banner');
    if (!banner) return;

    const todayKey = getStudyDayKey(new Date());
    const scheduledHere = state.backlogItems.filter((b) => b.status !== 'done' && b.targetDay === selectedDayKey);
    const y = getYesterdayInfo();
    const hasChecksYesterday = Object.keys(state.checksByDate[y.dateKey] || {}).length > 0;
    const missedYesterday = (selectedDayKey === todayKey && hasChecksYesterday && !state.dismissedCarryoverDates[y.dateKey])
      ? getUnfinishedFromYesterday()
      : [];

    if (missedYesterday.length > 0) {
      const totalMins = missedYesterday.reduce((sum, s) => sum + Math.max(0, D.parseTimeToMins(s.end) - D.parseTimeToMins(s.start)), 0);
      banner.hidden = false;
      banner.innerHTML = `
        <div class="carryover-info">
          <span class="carryover-title">${missedYesterday.length} unfinished study block${missedYesterday.length === 1 ? '' : 's'} from ${D.DAY_META[y.dayKey].name}</span>
          <span class="carryover-desc">~${D.formatDuration(totalMins)} left unchecked. Move them to your Backlog or Sunday pool to stay on track without losing sleep.</span>
        </div>
        <div class="carryover-actions">
          <button type="button" class="btn btn-primary btn-sm" id="pull-missed-sun">Send to Sunday pool</button>
          <button type="button" class="btn btn-secondary btn-sm" id="pull-missed-today">Do Today</button>
          <button type="button" class="btn btn-ghost btn-sm" id="dismiss-missed-btn">Dismiss</button>
        </div>
      `;
      document.getElementById('pull-missed-sun')?.addEventListener('click', () => importUnfinishedFromYesterday('sun'));
      document.getElementById('pull-missed-today')?.addEventListener('click', () => importUnfinishedFromYesterday(todayKey));
      document.getElementById('dismiss-missed-btn')?.addEventListener('click', () => {
        state.dismissedCarryoverDates[y.dateKey] = true;
        saveState();
        renderCarryoverBanner();
      });
      return;
    }

    if (scheduledHere.length > 0) {
      const totalMins = scheduledHere.reduce((sum, b) => sum + (Number(b.remainingMins) || 0), 0);
      banner.hidden = false;
      banner.innerHTML = `
        <div class="carryover-info">
          <span class="carryover-title">${scheduledHere.length} backlog item${scheduledHere.length === 1 ? '' : 's'} scheduled for ${D.DAY_META[selectedDayKey].name}</span>
          <span class="carryover-desc">Estimated catch-up time: ${D.formatDuration(totalMins)} (${scheduledHere.slice(0, 2).map((b) => escapeHtml(b.title)).join(', ')}${scheduledHere.length > 2 ? '…' : ''}).</span>
        </div>
        <div class="carryover-actions">
          <button type="button" class="btn btn-secondary btn-sm" id="open-backlog-from-banner">Open Backlog</button>
        </div>
      `;
      document.getElementById('open-backlog-from-banner')?.addEventListener('click', () => {
        backlogFilter = selectedDayKey === 'sun' ? 'sun' : 'today';
        selectView('backlog', false);
      });
      return;
    }

    banner.hidden = true;
    banner.innerHTML = '';
  }

  function renderQuickBacklog() {
    const list = document.getElementById('quick-backlog-list');
    if (!list) return;
    const openItems = state.backlogItems.filter((b) => b.status !== 'done').slice(0, 4);
    if (openItems.length === 0) {
      list.innerHTML = `<li class="empty-state" style="padding:0.5rem 0.25rem;">All caught up! Use the bookmark icon on any slot if something remains.</li>`;
      return;
    }
    list.innerHTML = openItems.map((b) => {
      const cat = D.CATEGORIES[b.category] || D.CATEGORIES.dpp;
      const targetLabel = b.targetDay === 'any' ? 'Anytime' : (b.targetDay === 'sun' ? 'Sunday' : D.DAY_META[b.targetDay]?.short || b.targetDay);
      return `<li class="quick-backlog-item" style="--slot-color: var(${cat.colorVar})">
        <input type="checkbox" data-quick-bl="${escapeHtml(b.id)}" aria-label="Mark ${escapeHtml(b.title)} cleared">
        <div class="quick-backlog-body">
          <span class="quick-backlog-title" title="${escapeHtml(b.title)}">${escapeHtml(b.title)}</span>
          <span class="quick-backlog-meta">${D.formatDuration(b.remainingMins)} · ${escapeHtml(targetLabel)}</span>
        </div>
        <button type="button" class="icon-btn icon-btn-sm" data-timer-bl="${escapeHtml(b.id)}" title="Run ${b.remainingMins}m timer" aria-label="Start timer for ${escapeHtml(b.title)}">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2"/></svg>
        </button>
      </li>`;
    }).join('');

    list.querySelectorAll('[data-quick-bl]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const it = state.backlogItems.find((x) => x.id === cb.dataset.quickBl);
        if (!it) return;
        it.status = cb.checked ? 'done' : 'open';
        saveState();
        renderAll();
        showToast('Backlog item cleared!');
      });
    });

    list.querySelectorAll('[data-timer-bl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const it = state.backlogItems.find((x) => x.id === btn.dataset.timerBl);
        if (!it) return;
        loadTimer(Math.max(60, (Number(it.remainingMins) || 30) * 60), `Backlog: ${it.title}`, false);
        showToast(`Loaded ${it.remainingMins}m catch-up timer`);
      });
    });
  }

  function renderBacklogView() {
    const statsRow = document.getElementById('backlog-stats-row');
    const container = document.getElementById('backlog-list-container');
    if (!statsRow || !container) return;

    const todayKey = getStudyDayKey(new Date());
    const active = state.backlogItems.filter((b) => b.status !== 'done');
    const totalMins = active.reduce((s, b) => s + (Number(b.remainingMins) || 0), 0);
    const highCount = active.filter((b) => b.priority === 'high').length;
    const sunMins = active.filter((b) => b.targetDay === 'sun').reduce((s, b) => s + (Number(b.remainingMins) || 0), 0);

    statsRow.innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">Active Leftovers</div>
        <div class="kpi-value">${active.length}</div>
        <div class="kpi-sub">${state.backlogItems.length - active.length} cleared</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Catch-Up Time</div>
        <div class="kpi-value">${D.formatDuration(totalMins)}</div>
        <div class="kpi-sub">Total remaining across queue</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">High Priority</div>
        <div class="kpi-value">${highCount}</div>
        <div class="kpi-sub">Clear in next free buffer</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Sunday Backlog Pool</div>
        <div class="kpi-value">${D.formatDuration(sunMins)}</div>
        <div class="kpi-sub">Fits inside Sunday revision</div>
      </div>
    `;

    // Sync filter pill active states
    document.querySelectorAll('#backlog-filters .filter-pill').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.filter === backlogFilter);
    });

    const filtered = state.backlogItems.filter((b) => {
      if (backlogFilter === 'active') return b.status !== 'done';
      if (backlogFilter === 'today') return b.status !== 'done' && b.targetDay === todayKey;
      if (backlogFilter === 'sun') return b.status !== 'done' && b.targetDay === 'sun';
      if (backlogFilter === 'done') return b.status === 'done';
      return true;
    });

    if (filtered.length === 0) {
      container.innerHTML = `<div class="empty-state">${backlogFilter === 'done' ? 'No cleared items yet.' : 'Queue is clear! If a slot ever overflows, hit the bookmark icon on that slot or click <strong>Add leftover</strong>.'}</div>`;
      return;
    }

    const prioBadge = {
      high: '<span class="badge badge-danger">High</span>',
      normal: '<span class="badge badge-neutral">Normal</span>',
      low: '<span class="badge badge-ok">Low</span>'
    };

    const dayOpts = [
      ['any', 'Anytime'],
      ['sun', 'Sunday'],
      ['mon', 'Mon'],
      ['tue', 'Tue'],
      ['wed', 'Wed'],
      ['thu', 'Thu'],
      ['fri', 'Fri'],
      ['sat', 'Sat']
    ];

    container.innerHTML = `<div class="backlog-list">${filtered.map((b) => {
      const cat = D.CATEGORIES[b.category] || D.CATEGORIES.dpp;
      return `<div class="backlog-row${b.status === 'done' ? ' is-done' : ''}" style="--slot-color: var(${cat.colorVar})">
        <input type="checkbox" class="slot-check" data-bl-toggle="${escapeHtml(b.id)}" ${b.status === 'done' ? 'checked' : ''} aria-label="Mark ${escapeHtml(b.title)} cleared">
        <div>
          <div class="backlog-row-title">${escapeHtml(b.title)}</div>
          <div class="backlog-row-meta">
            <span class="badge badge-accent">${escapeHtml(cat.label)}</span>
            ${prioBadge[b.priority] || prioBadge.normal}
            ${b.originDate ? `<span>From ${escapeHtml(b.originDate)}</span>` : ''}
          </div>
          ${b.note ? `<div class="backlog-row-note">${escapeHtml(b.note)}</div>` : ''}
        </div>
        <span class="badge badge-neutral backlog-est">${D.formatDuration(b.remainingMins)}</span>
        <select class="select select-sm backlog-move-select" data-bl-move="${escapeHtml(b.id)}" aria-label="Move ${escapeHtml(b.title)} to day">
          ${dayOpts.map(([val, lbl]) => `<option value="${val}"${b.targetDay === val ? ' selected' : ''}>${lbl}</option>`).join('')}
        </select>
        <div class="backlog-row-actions">
          <button type="button" class="icon-btn icon-btn-sm" data-bl-timer="${escapeHtml(b.id)}" title="Load ${b.remainingMins}m in Focus Timer" aria-label="Start timer for ${escapeHtml(b.title)}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2"/></svg>
          </button>
          <button type="button" class="icon-btn icon-btn-sm" data-bl-edit="${escapeHtml(b.id)}" title="Edit leftover item" aria-label="Edit ${escapeHtml(b.title)}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>
          </button>
        </div>
      </div>`;
    }).join('')}</div>`;

    container.querySelectorAll('[data-bl-toggle]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const it = state.backlogItems.find((x) => x.id === cb.dataset.blToggle);
        if (!it) return;
        it.status = cb.checked ? 'done' : 'open';
        saveState();
        renderAll();
      });
    });

    container.querySelectorAll('[data-bl-move]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const it = state.backlogItems.find((x) => x.id === sel.dataset.blMove);
        if (!it) return;
        it.targetDay = sel.value;
        saveState();
        renderAll();
        showToast(`Moved to ${sel.value === 'any' ? 'Anytime Backlog' : (sel.value === 'sun' ? 'Sunday Pool' : D.DAY_META[sel.value].name)}`);
      });
    });

    container.querySelectorAll('[data-bl-timer]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const it = state.backlogItems.find((x) => x.id === btn.dataset.blTimer);
        if (!it) return;
        loadTimer(Math.max(60, (Number(it.remainingMins) || 30) * 60), `Backlog: ${it.title}`, false);
        selectView('today', false);
        showToast(`Loaded "${it.title}" in Focus Timer`);
      });
    });

    container.querySelectorAll('[data-bl-edit]').forEach((btn) => {
      btn.addEventListener('click', () => openBacklogDialog(btn.dataset.blEdit));
    });
  }

  // ----- Weekly View -----
  function renderWeeklyView() {
    const legendEl = document.getElementById('category-legend');
    const gridEl = document.getElementById('weekly-grid');
    const tbody = document.getElementById('profile-table-body');
    const todayKey = getStudyDayKey(new Date());

    const legendCats = ['school', 'school-study', 'vidyapeeth', 'sanskrit', 'sehss-live', 'sehss-rec', 'dpp'];
    legendEl.innerHTML = legendCats.map((k) => {
      const c = D.CATEGORIES[k];
      return `<span class="legend-item"><span class="legend-dot" style="background: var(${c.colorVar})"></span>${escapeHtml(c.label)}</span>`;
    }).join('');

    gridEl.innerHTML = D.DAY_ORDER.map((dk) => {
      const meta = D.DAY_META[dk];
      const slots = getSlotsForDay(dk).filter((s) => !s.isBuffer);
      const studyMins = calcStudyMinutes(slots);
      const sleep = computeSleepInfo(getSlotsForDay(dk));
      const isToday = dk === todayKey;

      const blocks = slots.map((s) => {
        const c = D.CATEGORIES[s.category] || D.CATEGORIES.break;
        return `<div class="week-block${s.conditional ? ' is-conditional' : ''}" style="--slot-color: var(${c.colorVar})">
          <div class="week-block-time">${D.formatTime12(s.start)} – ${D.formatTime12(s.end)}</div>
          <div class="week-block-title">${escapeHtml(s.title)}${s.tag ? ` <span style="opacity:0.7">(${escapeHtml(s.tag)})</span>` : ''}</div>
        </div>`;
      }).join('');

      return `<div class="week-col${isToday ? ' is-today' : ''}" data-week-day="${dk}" tabindex="0" role="button" aria-label="Open ${meta.name} in Today view">
        <div class="week-col-head">
          <div class="week-col-day">
            <span>${meta.name}</span>
            ${isToday ? '<span class="badge badge-accent">Today</span>' : ''}
          </div>
          <div class="week-col-meta">${escapeHtml(meta.subtitle.replace(' (Customizable)', ''))}</div>
        </div>
        <div class="week-col-body">${blocks}</div>
        <div class="week-col-foot">
          <span title="Total study time">${D.formatHoursDecimal(studyMins)} study</span>
          <span title="Sleep forecast" style="color: var(--${sleep.level})">💤 ${D.formatHoursDecimal(sleep.sleepMins)}</span>
        </div>
      </div>`;
    }).join('');

    gridEl.querySelectorAll('[data-week-day]').forEach((col) => {
      const open = () => {
        selectedDayKey = col.dataset.weekDay;
        selectView('today', false);
        renderTodayView();
      };
      col.addEventListener('click', open);
      col.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      });
    });

    const rows = [
      {
        name: 'Only School',
        days: 'Mon, Wed',
        fixed: 'School (7–12:30), School Study (1:30–3:30), SEHSS 2 & 3 Live, DPP till 12 AM',
        cond: '3:30–5:00 PM: SEHSS Class 1 (Live) if scheduled, else buffer',
        ends: '12:00 AM',
        sleep: '6h 15m',
        badge: 'badge-ok'
      },
      {
        name: 'School + Vidyapeeth',
        days: 'Tuesday',
        fixed: 'School, School Study, PW Vidyapeeth (4–6 PM), SEHSS 3 Live (6:50–8:20)',
        cond: 'If Class 1 off: Class 2 moves to 9:00 PM, DPP moves to 10:40 PM (done 12:10 AM)',
        ends: state.profileSwitches.tue?.class1 === false ? '12:10 AM' : '2:00 AM',
        sleep: state.profileSwitches.tue?.class1 === false ? '6h 05m' : '4h 15m',
        badge: state.profileSwitches.tue?.class1 === false ? 'badge-ok' : 'badge-danger'
      },
      {
        name: 'School + Vidyapeeth + Sanskrit',
        days: 'Thu, Fri, Sat',
        fixed: 'School, School Study, PW Vidyapeeth, Sanskrit (6:15–7:15), SEHSS 1 & 2 Rec',
        cond: '11:45–1:15 AM: Class 3 (Rec) if scheduled (then DPP till 3 AM max), else DPP directly',
        ends: state.profileSwitches.thufri?.class3 === false ? '1:15 AM' : '3:00 AM',
        sleep: state.profileSwitches.thufri?.class3 === false ? '5h 00m' : '3h 15m',
        badge: state.profileSwitches.thufri?.class3 === false ? 'badge-warn' : 'badge-danger'
      },
      {
        name: 'Flexible Revision',
        days: 'Sunday',
        fixed: 'Not specified in PDF — starter revision/mock template',
        cond: 'Fully customizable',
        ends: '10:30 PM',
        sleep: '7h 45m',
        badge: 'badge-ok'
      }
    ];

    tbody.innerHTML = rows.map((r) => `<tr>
      <td><strong>${escapeHtml(r.name)}</strong></td>
      <td>${escapeHtml(r.days)}</td>
      <td>${escapeHtml(r.fixed)}</td>
      <td>${escapeHtml(r.cond)}</td>
      <td><code>${escapeHtml(r.ends)}</code></td>
      <td><span class="badge ${r.badge}">${escapeHtml(r.sleep)}</span></td>
    </tr>`).join('');
  }

  // ----- DPP & Qs View -----
  function renderDppView() {
    const statsRow = document.getElementById('dpp-stats-row');
    const container = document.getElementById('dpp-list-container');

    const total = state.dppItems.length;
    const done = state.dppItems.filter((i) => i.status === 'done').length;
    const totalQ = state.dppItems.reduce((s, i) => s + (Number(i.target) || 0), 0);
    const solvedQ = state.dppItems.reduce((s, i) => s + (Number(i.solved) || 0), 0);
    const pct = totalQ > 0 ? Math.round((solvedQ / totalQ) * 100) : 0;

    statsRow.innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">Total Sheets</div>
        <div class="kpi-value">${total}</div>
        <div class="kpi-sub">${done} completed</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Questions Solved</div>
        <div class="kpi-value">${solvedQ}/${totalQ}</div>
        <div class="kpi-sub">${pct}% target hit</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Pending Items</div>
        <div class="kpi-value">${total - done}</div>
        <div class="kpi-sub">Ready for practice slots</div>
      </div>
    `;

    const filtered = state.dppItems.filter((it) => {
      if (dppStatusFilter !== 'all' && it.status !== dppStatusFilter) return false;
      if (dppSubjectFilter !== 'all' && it.subject !== dppSubjectFilter) return false;
      return true;
    });

    if (filtered.length === 0) {
      container.innerHTML = `<div class="empty-state">No DPP items match this filter. Click <strong>New item</strong> to add one.</div>`;
      return;
    }

    const statusBadge = {
      pending: '<span class="badge badge-neutral dpp-status-badge">Pending</span>',
      in_progress: '<span class="badge badge-warn dpp-status-badge">In Progress</span>',
      done: '<span class="badge badge-ok dpp-status-badge">Done</span>'
    };

    container.innerHTML = `<div class="dpp-table-list">${filtered.map((it) => `
      <div class="dpp-row${it.status === 'done' ? ' is-done' : ''}">
        <input type="checkbox" class="slot-check" data-dpp-toggle="${escapeHtml(it.id)}" ${it.status === 'done' ? 'checked' : ''} aria-label="Toggle ${escapeHtml(it.title)} done">
        <div>
          <div class="dpp-row-title">${escapeHtml(it.title)}</div>
          <div class="dpp-row-sub">
            <span class="badge badge-accent">${escapeHtml(it.subject)}</span>
            <span>${it.day === 'all' ? 'Any / Daily' : D.DAY_META[it.day]?.name || it.day}</span>
          </div>
        </div>
        <div class="q-stepper" aria-label="Solved questions counter">
          <button type="button" class="q-step-btn" data-q-step="${escapeHtml(it.id)}" data-delta="-1" aria-label="Decrease solved questions">−</button>
          <span>${it.solved}/${it.target} Qs</span>
          <button type="button" class="q-step-btn" data-q-step="${escapeHtml(it.id)}" data-delta="1" aria-label="Increase solved questions">+</button>
        </div>
        ${statusBadge[it.status] || statusBadge.pending}
        <div class="dpp-row-actions">
          <button type="button" class="icon-btn icon-btn-sm" data-edit-dpp="${escapeHtml(it.id)}" aria-label="Edit ${escapeHtml(it.title)}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>
          </button>
        </div>
      </div>
    `).join('')}</div>`;

    container.querySelectorAll('[data-dpp-toggle]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const it = state.dppItems.find((x) => x.id === cb.dataset.dppToggle);
        if (!it) return;
        it.status = cb.checked ? 'done' : 'pending';
        if (cb.checked && it.solved < it.target) it.solved = it.target;
        saveState();
        renderAll();
      });
    });

    container.querySelectorAll('[data-q-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const it = state.dppItems.find((x) => x.id === btn.dataset.qStep);
        if (!it) return;
        const delta = parseInt(btn.dataset.delta, 10);
        it.solved = Math.max(0, Math.min(999, (Number(it.solved) || 0) + delta));
        if (it.target > 0 && it.solved >= it.target) it.status = 'done';
        else if (it.solved > 0) it.status = 'in_progress';
        else it.status = 'pending';
        saveState();
        renderAll();
      });
    });

    container.querySelectorAll('[data-edit-dpp]').forEach((btn) => {
      btn.addEventListener('click', () => openDppDialog(btn.dataset.editDpp));
    });
  }

  // ----- Stats View -----
  function renderStatsView() {
    const kpisEl = document.getElementById('stats-kpis');
    const catChartEl = document.getElementById('category-chart');
    const sleepChartEl = document.getElementById('sleep-chart');
    const totalBadge = document.getElementById('weekly-study-total');
    const heatmapEl = document.getElementById('history-heatmap');
    const streakLabel = document.getElementById('streak-label');

    const catTotals = {};
    let totalStudyMins = 0;
    let totalSleepMins = 0;
    const sleepByDay = [];

    D.DAY_ORDER.forEach((dk) => {
      const slots = getSlotsForDay(dk);
      slots.forEach((s) => {
        const mins = Math.max(0, D.parseTimeToMins(s.end) - D.parseTimeToMins(s.start));
        catTotals[s.category] = (catTotals[s.category] || 0) + mins;
        if (D.CATEGORIES[s.category]?.isStudy) totalStudyMins += mins;
      });
      const sleep = computeSleepInfo(slots);
      totalSleepMins += sleep.sleepMins;
      sleepByDay.push({ dk, ...sleep });
    });

    const avgSleep = Math.round(totalSleepMins / 7);
    const liveMins = catTotals['sehss-live'] || 0;
    const recMins = catTotals['sehss-rec'] || 0;
    const dppMins = catTotals['dpp'] || 0;

    kpisEl.innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">Weekly Study + Coaching</div>
        <div class="kpi-value">${D.formatHoursDecimal(totalStudyMins)}</div>
        <div class="kpi-sub">Excludes school &amp; breaks</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">SEHSS (Live / Rec)</div>
        <div class="kpi-value">${D.formatHoursDecimal(liveMins)} / ${D.formatHoursDecimal(recMins)}</div>
        <div class="kpi-sub">${D.formatHoursDecimal(liveMins + recMins)} total classes</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Weekly DPP &amp; Practice</div>
        <div class="kpi-value">${D.formatHoursDecimal(dppMins)}</div>
        <div class="kpi-sub">Dedicated question slots</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Avg Sleep Forecast</div>
        <div class="kpi-value" style="color: var(--${avgSleep < 300 ? 'danger' : avgSleep < 360 ? 'warn' : 'ok'})">${D.formatDuration(avgSleep)}</div>
        <div class="kpi-sub">Based on ${D.formatTime12(state.wakeup)} wake-up</div>
      </div>
    `;

    totalBadge.textContent = D.formatHoursDecimal(totalStudyMins);

    const chartCats = ['school', 'school-study', 'vidyapeeth', 'sanskrit', 'sehss-live', 'sehss-rec', 'dpp'];
    const maxCat = Math.max(60, ...chartCats.map((k) => catTotals[k] || 0));
    catChartEl.innerHTML = chartCats.map((k) => {
      const c = D.CATEGORIES[k];
      const mins = catTotals[k] || 0;
      const pct = Math.round((mins / maxCat) * 100);
      return `<div class="bar-row">
        <span class="bar-label">${escapeHtml(c.label)}</span>
        <div class="bar-track"><div class="bar-fill" style="inline-size:${pct}%; background: var(${c.colorVar})"></div></div>
        <span class="bar-val">${D.formatHoursDecimal(mins)}</span>
      </div>`;
    }).join('');

    sleepChartEl.innerHTML = sleepByDay.map((d) => {
      const pct = Math.min(100, Math.round((d.sleepMins / 480) * 100)); // 8h max bar
      const color = d.level === 'danger' ? 'var(--danger)' : d.level === 'warn' ? 'var(--warn)' : 'var(--ok)';
      return `<div class="sleep-bar-col">
        <span class="sleep-bar-val">${D.formatHoursDecimal(d.sleepMins)}</span>
        <div class="sleep-bar-track">
          <div class="sleep-bar-fill" style="block-size:${pct}%; background:${color}"></div>
        </div>
        <span class="sleep-bar-day">${D.DAY_META[d.dk].short}</span>
      </div>`;
    }).join('');

    // 14-day history heatmap
    const activeToday = getActiveStudyDate(new Date());
    const cells = [];
    let streak = 0;
    let streakOpen = true;

    for (let offset = 13; offset >= 0; offset--) {
      const d = new Date(activeToday.getTime());
      d.setDate(d.getDate() - offset);
      const dkStr = toDateKey(d);
      const dayKey = D.JS_DAY_TO_KEY[d.getDay()];
      const mainCount = getSlotsForDay(dayKey).filter((s) => !s.isBuffer).length || 1;
      const checkedMap = state.checksByDate[dkStr] || {};
      const count = Object.keys(checkedMap).length;
      const ratio = count / mainCount;
      const lvl = count === 0 ? 0 : ratio >= 0.75 ? 3 : ratio >= 0.35 ? 2 : 1;
      cells.push({
        label: d.getDate(),
        dayShort: D.DAY_META[dayKey].short[0],
        count,
        mainCount,
        lvl,
        isToday: offset === 0,
        title: `${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}: ${count}/${mainCount} blocks done`
      });
    }

    for (let i = cells.length - 1; i >= 0; i--) {
      if (cells[i].count > 0 && streakOpen) streak++;
      else if (i < cells.length - 1) streakOpen = false;
    }

    streakLabel.textContent = `${streak} day${streak === 1 ? '' : 's'} streak`;
    heatmapEl.innerHTML = cells.map((c) => `
      <div class="heat-cell${c.lvl ? ` lvl-${c.lvl}` : ''}${c.isToday ? ' is-today' : ''}" title="${escapeHtml(c.title)}">
        <span>${c.dayShort}</span>
        <strong>${c.label}</strong>
      </div>
    `).join('');
  }

  // ----- Focus Timer -----
  function playChime() {
    if (!state.soundEnabled) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const notes = [523.25, 659.25, 783.99];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.001, ctx.currentTime + idx * 0.16);
        gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + idx * 0.16 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + idx * 0.16 + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + idx * 0.16);
        osc.stop(ctx.currentTime + idx * 0.16 + 0.5);
      });
    } catch (e) {}
  }

  function renderTimerUI() {
    const readout = document.getElementById('timer-readout');
    const progress = document.getElementById('timer-progress');
    const labelEl = document.getElementById('timer-label');
    const startBtn = document.getElementById('timer-start-btn');

    readout.textContent = formatCountdown(timer.remainingSecs);
    labelEl.textContent = timer.label;
    startBtn.textContent = timer.running ? 'Pause' : (timer.remainingSecs < timer.totalSecs && timer.remainingSecs > 0 ? 'Resume' : 'Start');

    const ratio = timer.totalSecs > 0 ? timer.remainingSecs / timer.totalSecs : 1;
    progress.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - ratio));
  }

  function pauseTimer() {
    timer.running = false;
    clearInterval(timer.intervalId);
    timer.intervalId = null;
    timer.endAtMs = null;
    renderTimerUI();
  }

  function startTimer() {
    if (timer.remainingSecs <= 0) {
      timer.remainingSecs = timer.totalSecs;
    }
    timer.running = true;
    timer.endAtMs = Date.now() + timer.remainingSecs * 1000;
    clearInterval(timer.intervalId);
    timer.intervalId = setInterval(() => {
      const rem = Math.max(0, Math.round((timer.endAtMs - Date.now()) / 1000));
      timer.remainingSecs = rem;
      renderTimerUI();
      if (rem <= 0) {
        pauseTimer();
        playChime();
        showToast(`Timer complete: ${timer.label}`);
      }
    }, 250);
    renderTimerUI();
  }

  function loadTimer(secs, label, autoStart) {
    pauseTimer();
    timer.totalSecs = secs;
    timer.remainingSecs = secs;
    timer.label = label;
    document.querySelectorAll('.preset-btn').forEach((b) => {
      b.classList.toggle('is-active', Number(b.dataset.preset) * 60 === secs);
    });
    renderTimerUI();
    if (autoStart) startTimer();
  }

  document.getElementById('timer-start-btn').addEventListener('click', () => {
    if (timer.running) pauseTimer();
    else startTimer();
  });

  document.getElementById('timer-reset-btn').addEventListener('click', () => {
    pauseTimer();
    timer.remainingSecs = timer.totalSecs;
    renderTimerUI();
  });

  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mins = Number(btn.dataset.preset);
      loadTimer(mins * 60, `Focus session · ${mins} min`, false);
    });
  });

  const soundBtn = document.getElementById('sound-toggle');
  soundBtn.setAttribute('aria-pressed', String(state.soundEnabled));
  soundBtn.addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    soundBtn.setAttribute('aria-pressed', String(state.soundEnabled));
    saveState();
    showToast(state.soundEnabled ? 'Timer chime enabled' : 'Timer chime muted');
  });

  // ----- Dialog Light-Dismiss Fallback (for browsers without closedby) -----
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const isOutside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    document.querySelectorAll('dialog[closedby="any"]').forEach((dialog) => {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => { pressedOutside = isOutside(e, dialog); });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e, dialog)) dialog.close();
      });
    });
  }

  document.querySelectorAll('dialog').forEach((dialog) => {
    dialog.addEventListener('close', () => {
      dialog.returnValue = '';
    });
  });

  // ----- Slot CRUD Dialog -----
  const slotDialog = document.getElementById('slot-dialog');
  const slotForm = document.getElementById('slot-form');
  const slotDeleteBtn = document.getElementById('slot-delete-btn');

  function ensureCustomSchedule(dayKey) {
    if (!Array.isArray(state.customSchedules[dayKey])) {
      state.customSchedules[dayKey] = getSlotsForDay(dayKey);
    }
    return state.customSchedules[dayKey];
  }

  function openSlotDialog(slotId) {
    const slots = getSlotsForDay(selectedDayKey);
    const existing = slotId ? slots.find((s) => s.id === slotId) : null;
    document.getElementById('slot-dialog-title').textContent = existing ? 'Edit time slot' : 'Add time slot';
    document.getElementById('slot-id').value = existing ? existing.id : '';
    document.getElementById('slot-title').value = existing ? existing.title : '';
    document.getElementById('slot-start').value = existing ? D.studyTimeToInputTime(existing.start) : '16:00';
    document.getElementById('slot-end').value = existing ? D.studyTimeToInputTime(existing.end) : '17:00';
    document.getElementById('slot-category').value = existing ? existing.category : 'dpp';
    document.getElementById('slot-tag').value = existing ? (existing.tag || '') : '';
    document.getElementById('slot-note').value = existing ? (state.slotNotes[existing.id] || existing.note || '') : '';
    document.getElementById('slot-is-buffer').checked = existing ? Boolean(existing.isBuffer) : false;
    slotDeleteBtn.hidden = !existing;
    slotDialog.showModal();
  }

  document.getElementById('add-slot-btn').addEventListener('click', () => openSlotDialog(null));
  document.getElementById('slot-dialog-close').addEventListener('click', () => slotDialog.close());
  document.getElementById('slot-cancel-btn').addEventListener('click', () => slotDialog.close());

  slotForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('slot-id').value.trim();
    const title = document.getElementById('slot-title').value.trim();
    const startInput = document.getElementById('slot-start').value;
    const endInput = document.getElementById('slot-end').value;
    const category = document.getElementById('slot-category').value;
    const tag = document.getElementById('slot-tag').value.trim();
    const note = document.getElementById('slot-note').value.trim();
    const isBuffer = document.getElementById('slot-is-buffer').checked;

    if (!title || !startInput || !endInput) return;

    const startMins = D.inputTimeToStudyMins(startInput);
    let endMins = D.inputTimeToStudyMins(endInput);
    if (endMins <= startMins) endMins += 1440;

    const list = ensureCustomSchedule(selectedDayKey);
    const slotObj = {
      id: id || ('custom-' + Date.now().toString(36)),
      start: D.minsToStudyTime(startMins),
      end: D.minsToStudyTime(endMins),
      title,
      category,
      tag: tag || undefined,
      note: note || undefined,
      isBuffer
    };

    const idx = list.findIndex((s) => s.id === slotObj.id);
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...slotObj };
    } else {
      list.push(slotObj);
    }

    if (note) state.slotNotes[slotObj.id] = note;
    else delete state.slotNotes[slotObj.id];

    saveState();
    slotDialog.close();
    renderAll();
    showToast(idx >= 0 ? 'Slot updated' : 'Slot added');
  });

  slotDeleteBtn.addEventListener('click', () => {
    const id = document.getElementById('slot-id').value;
    if (!id) return;
    const list = ensureCustomSchedule(selectedDayKey);
    state.customSchedules[selectedDayKey] = list.filter((s) => s.id !== id);
    saveState();
    slotDialog.close();
    renderAll();
    showToast('Slot deleted');
  });

  // ----- Backlog / Carry-Over Dialog -----
  const backlogDialog = document.getElementById('backlog-dialog');
  const backlogForm = document.getElementById('backlog-form');
  const backlogDeleteBtn = document.getElementById('backlog-delete-btn');
  let pendingOriginSlotId = null;

  function openCarryoverFromSlot(slot, suggestedMins) {
    pendingOriginSlotId = slot.id;
    document.getElementById('backlog-dialog-title').textContent = 'Carry over unfinished work';
    document.getElementById('backlog-id').value = '';
    document.getElementById('backlog-origin-date').value = getDateKeyForDay(selectedDayKey);
    document.getElementById('backlog-title').value = `${slot.title} — remaining`;
    document.getElementById('backlog-category').value = D.CATEGORIES[slot.category] && slot.category !== 'break' && slot.category !== 'morning' ? slot.category : 'dpp';
    document.getElementById('backlog-mins').value = Math.max(5, suggestedMins || 30);
    // Smart default: park Thu-Sat/Tue late items into Sunday Pool, or next day on Mon/Wed
    document.getElementById('backlog-target-day').value = selectedDayKey === 'sun' ? 'any' : 'sun';
    document.getElementById('backlog-priority').value = 'high';
    document.getElementById('backlog-note').value = '';
    backlogDeleteBtn.hidden = true;
    backlogDialog.showModal();
  }

  function openBacklogDialog(itemId) {
    pendingOriginSlotId = null;
    const existing = itemId ? state.backlogItems.find((x) => x.id === itemId) : null;
    document.getElementById('backlog-dialog-title').textContent = existing ? 'Edit backlog item' : 'Add leftover / backlog item';
    document.getElementById('backlog-id').value = existing ? existing.id : '';
    document.getElementById('backlog-origin-date').value = existing ? (existing.originDate || '') : '';
    document.getElementById('backlog-title').value = existing ? existing.title : '';
    document.getElementById('backlog-category').value = existing ? existing.category : 'sehss-rec';
    document.getElementById('backlog-mins').value = existing ? existing.remainingMins : 30;
    document.getElementById('backlog-target-day').value = existing ? existing.targetDay : 'sun';
    document.getElementById('backlog-priority').value = existing ? existing.priority : 'normal';
    document.getElementById('backlog-note').value = existing ? (existing.note || '') : '';
    backlogDeleteBtn.hidden = !existing;
    backlogDialog.showModal();
  }

  document.getElementById('open-backlog-modal')?.addEventListener('click', () => openBacklogDialog(null));
  document.getElementById('jump-backlog-btn')?.addEventListener('click', () => selectView('backlog', false));
  document.getElementById('backlog-dialog-close')?.addEventListener('click', () => backlogDialog.close());
  document.getElementById('backlog-cancel-btn')?.addEventListener('click', () => backlogDialog.close());
  document.getElementById('scan-missed-btn')?.addEventListener('click', () => importUnfinishedFromYesterday('sun'));

  document.querySelectorAll('#backlog-filters .filter-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      backlogFilter = btn.dataset.filter;
      renderBacklogView();
    });
  });

  backlogForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('backlog-id').value.trim();
    const title = document.getElementById('backlog-title').value.trim();
    if (!title) return;

    const existing = id ? state.backlogItems.find((x) => x.id === id) : null;
    const item = {
      id: id || ('bl-' + Date.now().toString(36)),
      title,
      category: document.getElementById('backlog-category').value,
      remainingMins: Math.max(5, parseInt(document.getElementById('backlog-mins').value, 10) || 30),
      targetDay: document.getElementById('backlog-target-day').value,
      priority: document.getElementById('backlog-priority').value,
      note: document.getElementById('backlog-note').value.trim(),
      status: existing ? existing.status : 'open',
      originDate: document.getElementById('backlog-origin-date').value || (existing ? existing.originDate : ''),
      originSlotId: pendingOriginSlotId || (existing ? existing.originSlotId : ''),
      createdAt: existing ? existing.createdAt : Date.now()
    };

    const idx = state.backlogItems.findIndex((x) => x.id === item.id);
    if (idx >= 0) state.backlogItems[idx] = item;
    else state.backlogItems.unshift(item);

    pendingOriginSlotId = null;
    saveState();
    backlogDialog.close();
    renderAll();
    showToast(idx >= 0 ? 'Backlog item updated' : 'Saved to Backlog');
  });

  backlogDeleteBtn.addEventListener('click', () => {
    const id = document.getElementById('backlog-id').value;
    state.backlogItems = state.backlogItems.filter((x) => x.id !== id);
    saveState();
    backlogDialog.close();
    renderAll();
    showToast('Backlog item deleted');
  });

  // ----- DPP CRUD Dialog -----
  const dppDialog = document.getElementById('dpp-dialog');
  const dppForm = document.getElementById('dpp-form');
  const dppDeleteBtn = document.getElementById('dpp-delete-btn');

  function openDppDialog(itemId) {
    const existing = itemId ? state.dppItems.find((x) => x.id === itemId) : null;
    document.getElementById('dpp-dialog-title').textContent = existing ? 'Edit DPP item' : 'Add DPP / Question Practice';
    document.getElementById('dpp-id').value = existing ? existing.id : '';
    document.getElementById('dpp-title').value = existing ? existing.title : '';
    document.getElementById('dpp-subject').value = existing ? existing.subject : 'Physics';
    document.getElementById('dpp-status').value = existing ? existing.status : 'pending';
    document.getElementById('dpp-target').value = existing ? existing.target : 15;
    document.getElementById('dpp-solved').value = existing ? existing.solved : 0;
    document.getElementById('dpp-day').value = existing ? existing.day : 'all';
    dppDeleteBtn.hidden = !existing;
    dppDialog.showModal();
  }

  document.getElementById('open-dpp-modal').addEventListener('click', () => openDppDialog(null));
  document.getElementById('dpp-dialog-close').addEventListener('click', () => dppDialog.close());
  document.getElementById('dpp-cancel-btn').addEventListener('click', () => dppDialog.close());

  dppForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const id = document.getElementById('dpp-id').value.trim();
    const title = document.getElementById('dpp-title').value.trim();
    if (!title) return;

    const item = {
      id: id || ('dpp-' + Date.now().toString(36)),
      title,
      subject: document.getElementById('dpp-subject').value,
      status: document.getElementById('dpp-status').value,
      target: Math.max(0, parseInt(document.getElementById('dpp-target').value, 10) || 0),
      solved: Math.max(0, parseInt(document.getElementById('dpp-solved').value, 10) || 0),
      day: document.getElementById('dpp-day').value
    };

    const idx = state.dppItems.findIndex((x) => x.id === item.id);
    if (idx >= 0) state.dppItems[idx] = item;
    else state.dppItems.unshift(item);

    saveState();
    dppDialog.close();
    renderAll();
    showToast(idx >= 0 ? 'DPP updated' : 'DPP added');
  });

  dppDeleteBtn.addEventListener('click', () => {
    const id = document.getElementById('dpp-id').value;
    state.dppItems = state.dppItems.filter((x) => x.id !== id);
    saveState();
    dppDialog.close();
    renderAll();
    showToast('DPP deleted');
  });

  // Quick add DPP in right rail
  document.getElementById('quick-dpp-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('quick-dpp-input');
    const title = input.value.trim();
    if (!title) return;
    state.dppItems.unshift({
      id: 'dpp-' + Date.now().toString(36),
      title,
      subject: 'General',
      status: 'pending',
      target: 15,
      solved: 0,
      day: selectedDayKey
    });
    input.value = '';
    saveState();
    renderAll();
    showToast(`Added to ${D.DAY_META[selectedDayKey].short} DPP queue`);
  });

  document.getElementById('jump-dpp-btn').addEventListener('click', () => selectView('dpp', false));

  // DPP filters
  document.querySelectorAll('#dpp-status-filters .filter-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      dppStatusFilter = btn.dataset.status;
      document.querySelectorAll('#dpp-status-filters .filter-pill').forEach((b) => {
        b.classList.toggle('is-active', b === btn);
      });
      renderDppView();
    });
  });

  document.getElementById('dpp-subject-filter').addEventListener('change', (e) => {
    dppSubjectFilter = e.target.value;
    renderDppView();
  });

  // Buffer toggle
  const bufferToggle = document.getElementById('toggle-buffers');
  bufferToggle.checked = state.showBuffers;
  bufferToggle.addEventListener('change', () => {
    state.showBuffers = bufferToggle.checked;
    saveState();
    renderTodayView();
  });

  // ----- Settings & Backup Dialog -----
  const settingsDialog = document.getElementById('settings-dialog');
  const wakeupInput = document.getElementById('wakeup-input');

  document.getElementById('open-settings').addEventListener('click', () => {
    syncThemeRadios();
    wakeupInput.value = state.wakeup || '06:15';
    settingsDialog.showModal();
  });
  document.getElementById('settings-dialog-close').addEventListener('click', () => settingsDialog.close());
  document.getElementById('theme-toggle').addEventListener('click', toggleComfortTheme);

  document.querySelectorAll('input[name="theme-mode"]').forEach((r) => {
    r.addEventListener('change', () => {
      if (r.checked) applyTheme(r.value);
    });
  });

  wakeupInput.addEventListener('change', () => {
    if (!wakeupInput.value) return;
    state.wakeup = wakeupInput.value;
    saveState();
    renderAll();
  });

  document.getElementById('export-data-btn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sehss-routine-backup-${toDateKey(new Date())}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Backup JSON exported');
  });

  document.getElementById('import-data-input').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || typeof parsed !== 'object') throw new Error('Invalid JSON');
        state = { ...createDefaultState(), ...parsed };
        saveState();
        renderAll();
        settingsDialog.close();
        showToast('Backup imported successfully');
      } catch (err) {
        showToast('Invalid backup file');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  document.getElementById('reset-today-checks-btn').addEventListener('click', () => {
    const dk = getDateKeyForDay(selectedDayKey);
    delete state.checksByDate[dk];
    saveState();
    renderAll();
    settingsDialog.close();
    showToast(`Cleared checks for ${D.DAY_META[selectedDayKey].name}`);
  });

  document.getElementById('reset-defaults-btn').addEventListener('click', () => {
    state = createDefaultState();
    saveState();
    bufferToggle.checked = state.showBuffers;
    soundBtn.setAttribute('aria-pressed', String(state.soundEnabled));
    renderAll();
    settingsDialog.close();
    showToast('Restored PDF default routine');
  });

  // ----- Render Orchestration -----
  function renderAll() {
    updateClock();
    renderTodayView();
    updateBacklogTabBadge();
    if (activeView === 'weekly') renderWeeklyView();
    if (activeView === 'backlog') renderBacklogView();
    if (activeView === 'dpp') renderDppView();
    if (activeView === 'stats') renderStatsView();
  }

  // Initial render & 1-second live tick for clock & hero countdown
  renderAll();
  renderTimerUI();

  let lastMinuteKey = '';
  setInterval(() => {
    updateClock();
    const now = new Date();
    const minuteKey = `${now.getHours()}:${now.getMinutes()}`;
    if (activeView === 'today') {
      const slots = getSlotsForDay(selectedDayKey);
      renderHeroCards(slots);
      // Re-render full timeline only when the minute changes (keeps focus/inputs steady)
      if (minuteKey !== lastMinuteKey) {
        lastMinuteKey = minuteKey;
        renderTimeline(slots);
      }
    }
  }, 1000);
})();

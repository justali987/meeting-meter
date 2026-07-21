/* ============================================================
 * Meeting Meter — app logic
 *
 * Design notes worth knowing before you change anything:
 *
 * 1. TIME IS WALL-CLOCK, NOT ACCUMULATED TICKS.
 *    Elapsed time is derived from Date.now() against an anchor,
 *    never by adding up interval deltas. A phone that locks or a
 *    tab that gets suspended stops firing timers entirely; the
 *    meeting still happened, so it must still be billed. Deriving
 *    from the clock makes suspend/resume exact instead of lossy.
 *
 * 2. RENDERING IS requestAnimationFrame, THROTTLED TO ~10Hz.
 *    rAF pauses automatically when the tab is hidden, which is
 *    what we want — combined with (1) there is nothing to catch
 *    up on, we just re-render on visibilitychange.
 *
 * 3. MILESTONE CROSSING TIMES ARE COMPUTED, NOT OBSERVED.
 *    We solve for the instant a threshold was crossed rather than
 *    stamping "now" when we notice. Backfilling after the tab was
 *    hidden for an hour then prints correct times, not eleven
 *    milestones all stamped with the same moment.
 * ============================================================ */

(() => {
  'use strict';

  const STORE_KEY = 'meeting-meter:v1';
  const THEME_KEY = 'meeting-meter:theme';
  /* A meeting left running longer than this is assumed to be an
   * abandoned tab, not a genuinely 12-hour meeting. Restoring it
   * would greet the user with a horrifying and meaningless number. */
  const MAX_SESSION_MS = 12 * 60 * 60 * 1000;
  const RENDER_INTERVAL_MS = 100;
  const ANNOUNCE_INTERVAL_MS = 30000;
  const OVERHEAD_MULTIPLIER = 1.4;

  /* Approximate nominal units per 1 USD, used ONLY to scale the
   * joke milestones so "a fancy latte" costs about a latte in the
   * selected currency. These are deliberately static — the app
   * makes no network requests, so there are no live FX rates and
   * none are needed for a gag about coffee. AED and SAR are pegged;
   * the rest are round numbers and will drift. */
  const CURRENCIES = {
    USD: { rate: 1,      locale: 'en-US' },
    EUR: { rate: 0.92,   locale: 'de-DE' },
    GBP: { rate: 0.79,   locale: 'en-GB' },
    AED: { rate: 3.6725, locale: 'en-AE' },
    SAR: { rate: 3.75,   locale: 'en-SA' },
    INR: { rate: 83,     locale: 'en-IN' },
    PKR: { rate: 278,    locale: 'en-PK' },
    CAD: { rate: 1.36,   locale: 'en-CA' },
    AUD: { rate: 1.5,    locale: 'en-AU' },
    SGD: { rate: 1.34,   locale: 'en-SG' },
    JPY: { rate: 157,    locale: 'ja-JP' }
  };

  /* Thresholds in USD; scaled per currency at runtime. */
  const MILESTONES = [
    [15,    'Fancy latte, extra shot'],
    [47,    'A month of streaming'],
    [90,    'Nice dinner for two'],
    [150,   'Decent pair of headphones'],
    [210,   'Pair of AirPods'],
    [350,   'Weekend hotel night'],
    [550,   'New office chair'],
    [999,   'Flight somewhere sunny'],
    [1800,  'The latest smartphone'],
    [2600,  'A very good laptop'],
    [3500,  'Used car down payment'],
    [5000,  'A month of rent, somewhere nice'],
    [7000,  'One quarter of an intern'],
    [12000, 'A small wedding'],
    [25000, 'A year of tuition']
  ];

  const VERDICTS = [
    [0,    'Barely a rounding error. Well done.'],
    [50,   'That could have been an email.'],
    [250,  'That could have been a very short email.'],
    [1000, 'Somebody should probably have chaired this.'],
    [5000, 'This meeting had a budget. Nobody told it.'],
    [20000, 'Please consider a written memo. Any memo.']
  ];

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const state = {
    phase: 'setup',       // 'setup' | 'running' | 'summary'
    people: 6,
    salary: 85000,
    currency: 'USD',
    hoursPerYear: 2080,
    overhead: false,
    hourlyBurn: 0,
    accumulatedMs: 0,     // time banked from completed run segments
    runningSince: null,   // epoch ms while ticking, null while paused
    printed: []           // [{ amount, label, atMs }]
  };

  let rafId = null;
  let lastRenderAt = 0;
  let lastAnnouncedAt = 0;
  let wakeLock = null;
  let formatter = null;
  let toastTimer = null;
  let shareText = '';

  const $ = (id) => document.getElementById(id);
  const el = {};
  ['setup', 'meter', 'summary', 'people', 'peopleRange', 'salary', 'currency', 'hours',
   'overhead', 'formError', 'startBtn', 'pauseBtn', 'endBtn', 'shareBtn', 'newBtn',
   'cost', 'elapsed', 'rate', 'lines', 'rTotal', 'finalLines', 'finalTotal', 'verdict',
   'toast', 'srStatus', 'themeToggle', 'themeIcon', 'meterHeading', 'summaryHeading']
    .forEach((id) => { el[id] = $(id); });

  // ---------------------------------------------------------------
  // Storage — must never throw. Private browsing, disabled cookies,
  // and sandboxed iframes all make localStorage unavailable.
  // ---------------------------------------------------------------
  const storage = {
    get(key) {
      try { return localStorage.getItem(key); } catch { return null; }
    },
    set(key, value) {
      try { localStorage.setItem(key, value); } catch { /* non-fatal */ }
    },
    remove(key) {
      try { localStorage.removeItem(key); } catch { /* non-fatal */ }
    }
  };

  function save() {
    if (state.phase === 'setup') { storage.remove(STORE_KEY); return; }
    storage.set(STORE_KEY, JSON.stringify({
      phase: state.phase,
      people: state.people,
      salary: state.salary,
      currency: state.currency,
      hoursPerYear: state.hoursPerYear,
      overhead: state.overhead,
      hourlyBurn: state.hourlyBurn,
      accumulatedMs: state.accumulatedMs,
      runningSince: state.runningSince,
      printed: state.printed
    }));
  }

  function restore() {
    const raw = storage.get(STORE_KEY);
    if (!raw) return false;

    let saved;
    try { saved = JSON.parse(raw); } catch { storage.remove(STORE_KEY); return false; }
    if (!saved || (saved.phase !== 'running' && saved.phase !== 'summary')) {
      storage.remove(STORE_KEY);
      return false;
    }
    if (!Number.isFinite(saved.hourlyBurn) || saved.hourlyBurn <= 0) {
      storage.remove(STORE_KEY);
      return false;
    }

    Object.assign(state, saved);
    state.printed = Array.isArray(saved.printed) ? saved.printed : [];
    if (!CURRENCIES[state.currency]) state.currency = 'USD';

    // Drop abandoned sessions rather than restoring an absurd total.
    if (elapsedMs() > MAX_SESSION_MS) {
      reset();
      return false;
    }
    return true;
  }

  // ---------------------------------------------------------------
  // Core maths
  // ---------------------------------------------------------------
  function elapsedMs() {
    const live = state.runningSince ? Date.now() - state.runningSince : 0;
    return state.accumulatedMs + Math.max(0, live);
  }

  function costAt(ms) {
    return state.hourlyBurn * (ms / 3600000);
  }

  function money(amount) {
    if (!formatter) formatter = buildFormatter(state.currency);
    return formatter.format(amount);
  }

  function buildFormatter(code) {
    const meta = CURRENCIES[code] || CURRENCIES.USD;
    try {
      // Intl picks the right number of decimals per currency
      // (JPY has none) — do not override it.
      return new Intl.NumberFormat(meta.locale, { style: 'currency', currency: code });
    } catch {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
    }
  }

  function clockString(ms) {
    const total = Math.floor(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
    return (h > 0 ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
  }

  function durationWords(ms) {
    const mins = Math.round(ms / 60000);
    if (mins < 1) return 'under a minute';
    if (mins < 60) return mins + (mins === 1 ? ' minute' : ' minutes');
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h + (h === 1 ? ' hour' : ' hours') + (m ? ' ' + m + ' min' : '');
  }

  function scaledMilestones() {
    const rate = (CURRENCIES[state.currency] || CURRENCIES.USD).rate;
    return MILESTONES.map(([usd, label]) => [usd * rate, label]);
  }

  // ---------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------
  function render() {
    const ms = elapsedMs();
    const cost = costAt(ms);

    el.cost.textContent = money(cost);
    el.rTotal.textContent = money(cost);
    el.elapsed.textContent = clockString(ms);

    if (state.phase === 'running') {
      document.title = money(cost) + ' — Meeting Meter';
    }

    checkMilestones(cost);
    maybeAnnounce(ms, cost);
  }

  function checkMilestones(cost) {
    const already = new Set(state.printed.map((p) => p.label));
    let crossed = false;

    for (const [amount, label] of scaledMilestones()) {
      if (cost < amount || already.has(label)) continue;
      // Solve for the exact instant this threshold was crossed so
      // backfilled milestones get truthful timestamps.
      const atMs = state.hourlyBurn > 0 ? (amount / state.hourlyBurn) * 3600000 : 0;
      state.printed.push({ amount, label, atMs });
      already.add(label);
      crossed = true;
    }

    if (!crossed) return;
    renderReceipt(el.lines, state.printed);
    pulse();
    save();

    const latest = state.printed[state.printed.length - 1];
    announce(latest.label + ', ' + money(latest.amount) + ' spent.');
  }

  function renderReceipt(container, items) {
    container.textContent = '';
    if (!items.length) {
      const p = document.createElement('p');
      p.className = 'r-empty';
      p.textContent = 'Milestones will print here as money burns…';
      container.appendChild(p);
      return;
    }
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'r-line';

      const left = document.createElement('span');
      left.className = 'r-item';
      left.textContent = item.label;

      const at = document.createElement('span');
      at.className = 'r-at';
      at.textContent = ' @ ' + clockString(item.atMs);
      left.appendChild(at);

      const right = document.createElement('span');
      right.className = 'r-amt';
      right.textContent = money(item.amount);

      row.append(left, right);
      container.appendChild(row);
    }
  }

  function pulse() {
    el.cost.classList.remove('pulse');
    void el.cost.offsetWidth; // force reflow so the animation restarts
    el.cost.classList.add('pulse');
  }

  /* The big counter changes ~10x a second. Marking it as a live
   * region would make a screen reader unusable, so it is role=timer
   * (implicitly aria-live="off") and we push a calm summary to a
   * separate polite region every 30 seconds instead. */
  function maybeAnnounce(ms, cost) {
    if (ms - lastAnnouncedAt < ANNOUNCE_INTERVAL_MS) return;
    lastAnnouncedAt = ms - (ms % ANNOUNCE_INTERVAL_MS);
    announce(durationWords(ms) + ' elapsed, ' + money(cost) + ' spent.');
  }

  function announce(message) {
    el.srStatus.textContent = message;
  }

  function loop(now) {
    if (state.phase !== 'running' || !state.runningSince) { rafId = null; return; }
    if (now - lastRenderAt >= RENDER_INTERVAL_MS) {
      lastRenderAt = now;
      render();
    }
    rafId = requestAnimationFrame(loop);
  }

  function startLoop() {
    if (rafId === null) rafId = requestAnimationFrame(loop);
  }

  function stopLoop() {
    if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
  }

  // ---------------------------------------------------------------
  // Screen wake lock — a meeting timer is useless if the phone
  // sleeps. Entirely best-effort; unsupported everywhere it isn't.
  // ---------------------------------------------------------------
  async function acquireWakeLock() {
    if (!('wakeLock' in navigator) || wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch { /* denied or unsupported — not worth surfacing */ }
  }

  function releaseWakeLock() {
    if (!wakeLock) return;
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }

  // ---------------------------------------------------------------
  // Phase transitions
  // ---------------------------------------------------------------
  function showPhase(phase) {
    state.phase = phase;
    el.setup.hidden = phase !== 'setup';
    el.meter.hidden = phase !== 'running';
    el.summary.hidden = phase !== 'summary';
  }

  function showError(message) {
    el.formError.textContent = message;
    el.formError.hidden = false;
  }

  function clearError() {
    el.formError.textContent = '';
    el.formError.hidden = true;
  }

  function readForm() {
    const people = parseInt(el.people.value, 10);
    const salary = parseFloat(el.salary.value);
    const hours = parseInt(el.hours.value, 10);

    if (!Number.isFinite(people) || people < 1) {
      return { error: 'Add at least one person — a meeting of nobody costs nothing.', focus: el.people };
    }
    if (people > 500) {
      return { error: 'That is not a meeting, that is a conference. Try 500 or fewer.', focus: el.people };
    }
    if (!Number.isFinite(salary) || salary <= 0) {
      return { error: 'Enter an average salary above zero.', focus: el.salary };
    }
    if (!Number.isFinite(hours) || hours < 1 || hours > 8760) {
      return { error: 'Working hours per year must be between 1 and 8,760.', focus: el.hours };
    }
    return { people, salary, hours };
  }

  function startMeeting() {
    const form = readForm();
    if (form.error) {
      showError(form.error);
      form.focus.focus();
      return;
    }
    clearError();

    state.people = form.people;
    state.salary = form.salary;
    state.hoursPerYear = form.hours;
    state.currency = el.currency.value;
    state.overhead = el.overhead.checked;
    formatter = buildFormatter(state.currency);

    const multiplier = state.overhead ? OVERHEAD_MULTIPLIER : 1;
    state.hourlyBurn = (state.salary / state.hoursPerYear) * state.people * multiplier;

    state.accumulatedMs = 0;
    state.runningSince = Date.now();
    state.printed = [];
    lastAnnouncedAt = 0;

    el.rate.textContent = money(state.hourlyBurn / 60);
    renderReceipt(el.lines, []);
    setPauseLabel(true);
    showPhase('running');
    el.meterHeading.focus();
    render();
    startLoop();
    acquireWakeLock();
    save();
  }

  function setPauseLabel(running) {
    el.pauseBtn.textContent = running ? 'Pause' : 'Resume';
    el.pauseBtn.setAttribute('aria-pressed', String(!running));
  }

  function togglePause() {
    if (state.phase !== 'running') return;
    if (state.runningSince) {
      state.accumulatedMs += Date.now() - state.runningSince;
      state.runningSince = null;
      stopLoop();
      releaseWakeLock();
      setPauseLabel(false);
      announce('Paused at ' + money(costAt(elapsedMs())) + '.');
    } else {
      state.runningSince = Date.now();
      setPauseLabel(true);
      startLoop();
      acquireWakeLock();
      announce('Resumed.');
    }
    render();
    save();
  }

  function endMeeting() {
    if (state.phase !== 'running') return;
    if (state.runningSince) {
      state.accumulatedMs += Date.now() - state.runningSince;
      state.runningSince = null;
    }
    stopLoop();
    releaseWakeLock();
    showPhase('summary');
    renderSummary();
    el.summaryHeading.focus();
    document.title = 'Meeting Meter';
    save();
  }

  function renderSummary() {
    const ms = elapsedMs();
    const cost = costAt(ms);

    const facts = [
      ['Duration', durationWords(ms)],
      ['Attendees', String(state.people)],
      ['Burn rate', money(state.hourlyBurn / 60) + ' / min'],
      ['Hourly', money(state.hourlyBurn)]
    ];
    if (state.overhead) facts.push(['Overhead', '× ' + OVERHEAD_MULTIPLIER + ' applied']);

    el.finalLines.textContent = '';
    for (const [label, value] of facts) {
      const row = document.createElement('div');
      row.className = 'r-line faded';
      const a = document.createElement('span');
      a.textContent = label;
      const b = document.createElement('span');
      b.textContent = value;
      row.append(a, b);
      el.finalLines.appendChild(row);
    }

    for (const item of state.printed) {
      const row = document.createElement('div');
      row.className = 'r-line';
      const a = document.createElement('span');
      a.className = 'r-item';
      a.textContent = item.label;
      const b = document.createElement('span');
      b.className = 'r-amt';
      b.textContent = money(item.amount);
      row.append(a, b);
      el.finalLines.appendChild(row);
    }

    el.finalTotal.textContent = money(cost);

    const usd = cost / (CURRENCIES[state.currency] || CURRENCIES.USD).rate;
    let verdict = VERDICTS[0][1];
    for (const [threshold, text] of VERDICTS) if (usd >= threshold) verdict = text;
    el.verdict.textContent = verdict;

    shareText = 'Our ' + durationWords(ms) + ' meeting with ' + state.people +
      ' people cost ' + money(cost) + '. Measured with Meeting Meter.';
  }

  function reset() {
    stopLoop();
    releaseWakeLock();
    storage.remove(STORE_KEY);
    state.phase = 'setup';
    state.accumulatedMs = 0;
    state.runningSince = null;
    state.printed = [];
    state.hourlyBurn = 0;
    lastAnnouncedAt = 0;
    document.title = 'Meeting Meter — watch your meeting burn money in real time';
    showPhase('setup');
  }

  function newMeeting() {
    reset();
    el.people.focus();
  }

  // ---------------------------------------------------------------
  // Sharing
  // ---------------------------------------------------------------
  async function share() {
    const text = shareText || '';
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Meeting Meter', text });
        return;
      } catch (err) {
        // AbortError means the user dismissed the sheet on purpose.
        if (err && err.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      toast('Summary copied to clipboard');
    } catch {
      toast('Could not copy — select the receipt and copy it manually');
    }
  }

  function toast(message) {
    el.toast.textContent = message;
    el.toast.hidden = false;
    // Let the browser paint the hidden->shown state before animating.
    requestAnimationFrame(() => el.toast.classList.add('show'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.classList.remove('show');
      setTimeout(() => { el.toast.hidden = true; }, 300);
    }, 2600);
  }

  // ---------------------------------------------------------------
  // Theme
  // ---------------------------------------------------------------
  function effectiveTheme() {
    const stored = storage.get(THEME_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    el.themeIcon.textContent = theme === 'dark' ? '☾' : '☀';
    el.themeToggle.setAttribute(
      'aria-label',
      theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'
    );
  }

  function toggleTheme() {
    const next = effectiveTheme() === 'dark' ? 'light' : 'dark';
    storage.set(THEME_KEY, next);
    applyTheme(next);
  }

  // ---------------------------------------------------------------
  // Wiring
  // ---------------------------------------------------------------
  function syncPeople(source, target) {
    const value = parseInt(source.value, 10);
    if (!Number.isFinite(value)) return;
    target.value = String(Math.min(Math.max(value, 2), Number(target.max) || 50));
  }

  el.peopleRange.addEventListener('input', () => { el.people.value = el.peopleRange.value; clearError(); });
  el.people.addEventListener('input', () => { syncPeople(el.people, el.peopleRange); clearError(); });
  el.salary.addEventListener('input', clearError);
  el.hours.addEventListener('input', clearError);
  el.currency.addEventListener('change', () => {
    state.currency = el.currency.value;
    formatter = buildFormatter(state.currency);
  });

  el.startBtn.addEventListener('click', startMeeting);
  el.pauseBtn.addEventListener('click', togglePause);
  el.endBtn.addEventListener('click', endMeeting);
  el.shareBtn.addEventListener('click', share);
  el.newBtn.addEventListener('click', newMeeting);
  el.themeToggle.addEventListener('click', toggleTheme);

  document.addEventListener('keydown', (e) => {
    if (state.phase !== 'running') return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.key === ' ' || e.code === 'Space') {
      // Space on a focused button should press the button, not pause.
      if (document.activeElement && document.activeElement.tagName === 'BUTTON') return;
      e.preventDefault();
      togglePause();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      endMeeting();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      save();
      return;
    }
    if (state.phase === 'running' && state.runningSince) {
      render();
      startLoop();
      acquireWakeLock();
    }
  });

  window.addEventListener('pagehide', save);

  // ---------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------
  applyTheme(effectiveTheme());

  if (restore()) {
    formatter = buildFormatter(state.currency);
    el.people.value = String(state.people);
    syncPeople(el.people, el.peopleRange);
    el.salary.value = String(state.salary);
    el.hours.value = String(state.hoursPerYear);
    el.currency.value = state.currency;
    el.overhead.checked = state.overhead;
    el.rate.textContent = money(state.hourlyBurn / 60);

    if (state.phase === 'running') {
      renderReceipt(el.lines, state.printed);
      setPauseLabel(Boolean(state.runningSince));
      showPhase('running');
      lastAnnouncedAt = elapsedMs();
      render();
      if (state.runningSince) { startLoop(); acquireWakeLock(); }
    } else {
      showPhase('summary');
      renderSummary();
    }
  } else {
    showPhase('setup');
  }

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => { /* offline is a bonus, not a requirement */ });
    });
  }

  // Exposed purely so the Playwright suite can assert on internals.
  window.__meetingMeter = {
    state, CURRENCIES, MILESTONES,
    elapsedMs, costAt, clockString, durationWords, render,
    get shareText() { return shareText; }
  };
})();

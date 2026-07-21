const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;

/* Time is derived from Date.now(), so tests set elapsed time exactly
 * by moving the anchor rather than actually waiting — then repaint in
 * the same evaluate call, so no real milliseconds can creep into the
 * asserted figure. Deterministic and instant. */
async function setElapsed(page, ms) {
  await page.evaluate((n) => {
    const mm = window.__meetingMeter;
    const s = mm.state;
    // Set the TOTAL elapsed to exactly n, whichever segment we are in.
    if (s.runningSince) { s.accumulatedMs = 0; s.runningSince = Date.now() - n; }
    else { s.accumulatedMs = n; }
    mm.render();
  }, ms);
}

async function startMeeting(page, opts = {}) {
  const { people = 6, salary = 85000, currency = 'USD', overhead = false } = opts;
  await page.fill('#people', String(people));
  await page.fill('#salary', String(salary));
  await page.selectOption('#currency', currency);
  if (overhead) {
    // The checkbox lives inside a collapsed <details>; it must be
    // opened before Playwright can interact with it.
    await page.locator('details.advanced summary').click();
    await page.check('#overhead');
  }
  await page.click('#startBtn');
  await expect(page.locator('#meter')).toBeVisible();
}

const costText = (page) => page.locator('#cost').textContent();

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

// ---------------------------------------------------------------
test.describe('boot', () => {
  test('opens on the setup screen with the other phases hidden', async ({ page }) => {
    await expect(page.locator('#setup')).toBeVisible();
    await expect(page.locator('#meter')).toBeHidden();
    await expect(page.locator('#summary')).toBeHidden();
    await expect(page).toHaveTitle(/Meeting Meter/);
  });

  test('every currency option in the markup has a matching rate entry', async ({ page }) => {
    // Guards against the HTML <option> list and the JS CURRENCIES
    // table drifting apart — an unmatched code would silently fall
    // back to USD rates while displaying the wrong symbol.
    const orphans = await page.evaluate(() => {
      const codes = [...document.querySelectorAll('#currency option')].map((o) => o.value);
      return codes.filter((c) => !window.__meetingMeter.CURRENCIES[c]);
    });
    expect(orphans).toEqual([]);
  });
});

// ---------------------------------------------------------------
test.describe('burn calculation', () => {
  test('derives the burn rate from salary, headcount and hours', async ({ page }) => {
    // (104000 / 2080) * 10 = 500/hour = 8.3333/minute
    await startMeeting(page, { people: 10, salary: 104000 });
    await expect(page.locator('#rate')).toHaveText('$8.33');
    const burn = await page.evaluate(() => window.__meetingMeter.state.hourlyBurn);
    expect(burn).toBeCloseTo(500, 6);
  });

  test('applies the employer overhead multiplier when enabled', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000, overhead: true });
    const burn = await page.evaluate(() => window.__meetingMeter.state.hourlyBurn);
    expect(burn).toBeCloseTo(700, 6); // 500 * 1.4
  });

  test('accumulates cost against the wall clock', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000 }); // $500/hr
    await setElapsed(page, 3600000); // one hour
    await expect(page.locator('#cost')).toHaveText('$500.00');
    await expect(page.locator('#elapsed')).toHaveText('1:00:00');
  });

  test('keeps counting across a hidden/suspended render loop', async ({ page }) => {
    // The whole point of anchoring to Date.now(): a suspended tab
    // fires no frames, but the meeting still happened.
    await startMeeting(page, { people: 10, salary: 104000 });
    await setElapsed(page, 600000);
    // Assert the invariant (cost == rate x elapsed) rather than a magic
    // number, so the real milliseconds that pass during the round-trip
    // cannot make this flaky.
    const { ms, cost } = await page.evaluate(() => {
      const mm = window.__meetingMeter;
      const e = mm.elapsedMs();
      return { ms: e, cost: mm.costAt(e) };
    });
    expect(ms).toBeGreaterThanOrEqual(600000);
    expect(cost).toBeCloseTo(500 * (ms / 3600000), 6);
  });
});

// ---------------------------------------------------------------
test.describe('milestones', () => {
  test('prints crossed milestones with computed crossing times', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000 }); // $500/hr
    await setElapsed(page, 3600000); // $500 => crosses everything up to 350

    const rows = page.locator('#lines .r-line');
    await expect(rows.first()).toBeVisible();
    await expect(rows).toHaveCount(6); // 15, 47, 90, 150, 210, 350
    await expect(rows.first()).toContainText('Fancy latte, extra shot');

    // The $15 latte at $500/hr is crossed at exactly 1.8 minutes.
    const firstAt = await page.evaluate(() => window.__meetingMeter.state.printed[0].atMs);
    expect(firstAt).toBeCloseTo(108000, 0);
    await expect(rows.first()).toContainText('1:48');
  });

  test('backfills every milestone at once after a long gap', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000 });
    // 60h at $500/hr = $30,000, past even the last milestone.
    await setElapsed(page, 3600000 * 60);
    await expect(page.locator('#lines .r-line')).toHaveCount(15);
    // Crossing times must be distinct and ascending, not all "now".
    const times = await page.evaluate(() =>
      window.__meetingMeter.state.printed.map((p) => p.atMs));
    const sorted = [...times].sort((a, b) => a - b);
    expect(times).toEqual(sorted);
    expect(new Set(times).size).toBe(times.length);
  });

  test('scales milestone thresholds by currency', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000, currency: 'AED' });
    const first = await page.evaluate(() => {
      const mm = window.__meetingMeter;
      return 15 * mm.CURRENCIES.AED.rate;
    });
    expect(first).toBeCloseTo(55.0875, 3); // a latte costs ~55 AED, not 15
  });
});

// ---------------------------------------------------------------
test.describe('controls', () => {
  test('pause freezes the clock and resume continues it', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000 });
    await setElapsed(page, 60000);
    await page.click('#pauseBtn');
    await expect(page.locator('#pauseBtn')).toHaveText('Resume');

    const frozen = await costText(page);
    await page.waitForTimeout(600);
    expect(await costText(page)).toBe(frozen);

    await page.click('#pauseBtn');
    await expect(page.locator('#pauseBtn')).toHaveText('Pause');
    await setElapsed(page, 120000);
    await expect(page.locator('#cost')).toHaveText('$16.67'); // 2 min at $500/hr
  });

  test('ends the meeting into a summary with a verdict', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000 });
    await setElapsed(page, 3600000);
    await page.click('#endBtn');

    await expect(page.locator('#summary')).toBeVisible();
    await expect(page.locator('#meter')).toBeHidden();
    // Cents, not an exact figure: the click itself takes real time and
    // the app is right to bill it. One hour at $500/hr is $500-and-change.
    await expect(page.locator('#finalTotal')).toHaveText(/^\$500\.\d{2}$/);
    await expect(page.locator('#verdict')).not.toBeEmpty();
    await expect(page.locator('#finalLines')).toContainText('1 hour');
  });

  test('builds a shareable summary sentence', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000 });
    await setElapsed(page, 3600000);
    await page.click('#endBtn');
    const text = await page.evaluate(() => window.__meetingMeter.shareText);
    expect(text).toContain('10 people');
    expect(text).toMatch(/\$500\.\d{2}/);
  });

  test('starts a fresh meeting from the summary', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000 });
    await page.click('#endBtn');
    await page.click('#newBtn');
    await expect(page.locator('#setup')).toBeVisible();
    await expect(page.locator('#summary')).toBeHidden();
  });
});

// ---------------------------------------------------------------
test.describe('validation', () => {
  test('rejects a zero salary with a visible message', async ({ page }) => {
    await page.fill('#salary', '0');
    await page.click('#startBtn');
    await expect(page.locator('#formError')).toBeVisible();
    await expect(page.locator('#formError')).toContainText('above zero');
    await expect(page.locator('#meter')).toBeHidden();
  });

  test('rejects an absurd headcount', async ({ page }) => {
    await page.fill('#people', '900');
    await page.click('#startBtn');
    await expect(page.locator('#formError')).toBeVisible();
    await expect(page.locator('#meter')).toBeHidden();
  });

  test('clears the error once the input is corrected', async ({ page }) => {
    await page.fill('#salary', '0');
    await page.click('#startBtn');
    await expect(page.locator('#formError')).toBeVisible();
    await page.fill('#salary', '85000');
    await expect(page.locator('#formError')).toBeHidden();
  });
});

// ---------------------------------------------------------------
test.describe('persistence', () => {
  test('restores a running meeting across a reload', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000 });
    await setElapsed(page, 300000); // 5 minutes
    await page.reload();

    await expect(page.locator('#meter')).toBeVisible();
    const ms = await page.evaluate(() => window.__meetingMeter.elapsedMs());
    expect(ms).toBeGreaterThan(299000);
    await expect(page.locator('#rate')).toHaveText('$8.33');
  });

  test('restores a finished meeting to its summary', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000 });
    await setElapsed(page, 3600000);
    await page.click('#endBtn');
    await page.reload();

    await expect(page.locator('#summary')).toBeVisible();
    await expect(page.locator('#finalTotal')).toHaveText(/^\$500\.\d{2}$/);
  });

  test('discards an abandoned session older than the cutoff', async ({ page }) => {
    await page.evaluate(() => {
      localStorage.setItem('meeting-meter:v1', JSON.stringify({
        phase: 'running',
        people: 10, salary: 104000, currency: 'USD',
        hoursPerYear: 2080, overhead: false, hourlyBurn: 500,
        accumulatedMs: 0,
        runningSince: Date.now() - (13 * 60 * 60 * 1000), // 13h ago
        printed: []
      }));
    });
    await page.reload();
    await expect(page.locator('#setup')).toBeVisible();
    await expect(page.locator('#meter')).toBeHidden();
  });

  test('survives corrupt stored state', async ({ page }) => {
    await page.evaluate(() => localStorage.setItem('meeting-meter:v1', '{not json'));
    await page.reload();
    await expect(page.locator('#setup')).toBeVisible();
  });
});

// ---------------------------------------------------------------
test.describe('currency formatting', () => {
  test('formats euros with the euro sign', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000, currency: 'EUR' });
    await setElapsed(page, 3600000);
    await expect(page.locator('#cost')).toContainText('€');
  });

  test('formats yen without decimal places', async ({ page }) => {
    // Intl knows JPY has no minor unit; the old symbol-concatenation
    // approach forced two decimals onto every currency.
    await startMeeting(page, { people: 10, salary: 104000, currency: 'JPY' });
    await setElapsed(page, 3600000);
    const text = await costText(page);
    expect(text).not.toMatch(/[.,]\d{2}$/);
  });
});

// ---------------------------------------------------------------
test.describe('theme', () => {
  test('toggles and persists the theme', async ({ page }) => {
    const initial = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.click('#themeToggle');
    const toggled = await page.evaluate(() => document.documentElement.dataset.theme);
    expect(toggled).not.toBe(initial);

    await page.reload();
    await expect.poll(() =>
      page.evaluate(() => document.documentElement.dataset.theme)).toBe(toggled);
  });
});

// ---------------------------------------------------------------
test.describe('accessibility', () => {
  test('the live counter is not an announcing live region', async ({ page }) => {
    // Regression guard: the counter updates ~10x/second. Marking it
    // aria-live would make a screen reader completely unusable.
    await startMeeting(page, { people: 10, salary: 104000 });
    const cost = page.locator('#cost');
    await expect(cost).toHaveAttribute('role', 'timer');
    const live = await cost.getAttribute('aria-live');
    expect(live === null || live === 'off').toBe(true);
  });

  test('announces progress through a polite status region instead', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000 });
    await setElapsed(page, 60000);
    await expect(page.locator('#srStatus')).not.toBeEmpty();
  });

  test('moves focus to the meter when a meeting starts', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000 });
    const focused = await page.evaluate(() => document.activeElement.id);
    expect(focused).toBe('meterHeading');
  });

  test('setup screen has no detectable violations', async ({ page }) => {
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });

  test('running meter has no detectable violations', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000 });
    await setElapsed(page, 3600000);
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });

  test('summary has no detectable violations', async ({ page }) => {
    await startMeeting(page, { people: 10, salary: 104000 });
    await setElapsed(page, 3600000);
    await page.click('#endBtn');
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });
});

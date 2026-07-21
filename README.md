<p align="center">
  <img src="web/icons/icon-192.png" width="96" height="96" alt="Meeting Meter icon — a gauge with its needle buried in the red">
</p>

<h1 align="center">Meeting Meter</h1>

<p align="center">
  <strong>Watch your meeting burn money in real time.</strong><br>
  Enter the headcount and the average salary, hit start, and watch a receipt of
  everything this meeting could have paid for instead.
</p>

<p align="center">
  <a href="https://github.com/justali987/meeting-meter/actions/workflows/ci.yml"><img src="https://github.com/justali987/meeting-meter/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <img src="https://img.shields.io/badge/license-MIT-green" alt="MIT license">
  <img src="https://img.shields.io/badge/dependencies-zero-blue" alt="Zero runtime dependencies">
</p>

---

## What it does

- **Live burn counter** — cost ticks up in real time from headcount × average salary.
- **Receipt of regrets** — as the total passes each milestone ("a fancy latte",
  "a used car down payment", "one quarter of an intern"), it prints on a receipt
  with the exact time it was crossed.
- **Survives everything** — locks, sleeps, tab suspends, reloads. Time is anchored
  to the wall clock, not a fragile interval, so the total is always truthful.
- **A verdict** — end the meeting and get the final damage plus an assessment.
  ("That could have been an email.")
- **Share the damage** — one tap to share the summary via the native share sheet,
  or copy it to the clipboard.

## Privacy is the feature

Meeting Meter is a single static page. **No accounts, no ads, no analytics,
no cookies, no network requests after load.** A strict Content-Security-Policy
is baked into the page; there are no third-party origins, not even webfonts.
Your salary figures never leave the device — meeting state lives in
`localStorage` and nowhere else.

It is also an installable PWA: add it to your home screen and it works fully
offline, in your language's currency format, in light or dark mode.

## Running it

It is plain HTML/CSS/JS — any static server works:

```bash
npm start            # serves web/ at http://localhost:4173
```

or just open `web/index.html` in a browser (the service worker needs http(s),
everything else works from file://).

## Development

```bash
npm install                              # dev tooling only (Playwright, ESLint)
npx playwright install chromium
npm test                                 # 29 scenarios x 2 profiles, incl. axe-core a11y audits
npm run lint
python tools/make-icons.py               # regenerate all raster icons
```

The test suite covers the burn maths, milestone backfill after suspend,
pause/resume, persistence and corrupt-state recovery, currency formatting
(including zero-decimal JPY), keyboard control, and WCAG 2.1 AA checks via
axe on all three screens in both themes' contrast tokens.

## Repository layout

```
web/          the entire app (index.html, styles.css, app.js, sw.js, manifest, icons)
tests/        Playwright + axe-core suite
tools/        serve.js (dev server), make-icons.py (icon generation)
ios/          reserved for the native SwiftUI app — see docs/ROADMAP.md
docs/         roadmap and decisions
```

## Sensible defaults, honest numbers

- The default 2,080 hours/year is 40 h × 52 weeks; adjustable under **Advanced**.
- Optional **employer overhead multiplier (×1.4)** — salary understates what a
  person-hour actually costs once benefits, payroll tax and office space are in.
- Milestone prices are rough USD figures scaled by static conversion factors so
  the jokes land in your currency. They are gags, not market data.

## License

[MIT](LICENSE) © 2026 Ali Arshad

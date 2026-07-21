# Meeting Meter — Roadmap

## Where we are (v1.0, 2026-07-21)

The web app is the product: a static, offline-capable PWA with zero runtime
dependencies, deployed to GitHub Pages by CI on every green `main` build.
Free, no paywall — the Pro tier that existed in the prototype was removed
deliberately (see Decisions).

## Phase 2 — App Store (deferred, planned)

The decision on 2026-07-21 was **web only for now**. When the App Store step
is picked up, the plan of record is:

### Native SwiftUI, not a WebView wrapper

A WKWebView wrapper of a single-screen utility is a textbook
**Guideline 4.2 (Minimum Functionality)** rejection, and would forfeit the
things that make a native version worth building at all:

- **Live Activity + Dynamic Island** — the burn counter on the Lock Screen is
  the killer native feature; a meeting timer you have to keep the app open for
  is strictly worse than the web version.
- **Background-accurate timing** — the wall-clock-anchored model ports
  directly (store the anchor date, derive on wake).
- **Haptics** on milestone crossings; StandBy mode as a desk meter.

### Toolchain (same as Relay / Niyyah)

Windows dev machine, no local Xcode. XcodeGen `project.yml`, GitHub Actions
macOS runners for build + test (`CODE_SIGNING_ALLOWED=NO` on the simulator),
Codemagic for signed TestFlight/App Store builds once there is a paid
developer account for this app. Bundle id reserved: `app.meetingmeter`
(placeholder until registered).

### Port map

| Web concept              | iOS equivalent                            |
|--------------------------|-------------------------------------------|
| `state` + localStorage   | `@Observable` store + App Group UserDefaults |
| Wall-clock anchor        | `Date` anchor, identical maths            |
| Milestones + receipt     | Shared `MeterCore` module (unit-tested)   |
| Service worker           | n/a — native is inherently offline        |
| Web Share API            | ShareLink                                 |
| Screen Wake Lock         | `UIApplication.isIdleTimerDisabled`       |
| Live counter rendering   | `TimelineView(.periodic)`                 |
| Lock Screen presence     | **ActivityKit Live Activity** (new)       |

### App Store checklist (when the time comes)

- [ ] Register bundle id, app record in App Store Connect
- [ ] `PrivacyInfo.xcprivacy` — trivially clean: no data collected at all
      (Relay lesson: its absence is an ITMS-91053 upload rejection)
- [ ] Screenshots 6.7" + 6.1", App Privacy "Data Not Collected"
- [ ] If monetization is ever revisited: StoreKit 2 IAP only — an external
      payment link inside the app is an automatic Guideline 3.1.1 rejection

## Decisions

| Date       | Decision | Why |
|------------|----------|-----|
| 2026-07-21 | Web first, App Store deferred | Ship value now; native done properly later |
| 2026-07-21 | No paywall, fully free | The prototype's $5 Pro gated features that didn't exist; honesty > a dead button |
| 2026-07-21 | No webfonts, system fonts only | Zero external requests makes the privacy claim literal and the PWA truly offline |
| 2026-07-21 | Wall-clock anchor, not interval accumulation | Suspended tabs lose interval ticks; the meeting still happened |
| 2026-07-21 | Static FX factors for milestone scaling | The app makes no network requests; live FX for a joke about lattes is not worth a tracker surface |

## Ideas parked (not commitments)

- Meeting history + monthly totals (needs an export/import story first)
- Calendar integration ("auto-start when the invite starts") — privacy-sensitive, needs careful scoping
- Shareable receipt as an image (canvas render of the receipt)
- A "cost of this recurring series per year" projection

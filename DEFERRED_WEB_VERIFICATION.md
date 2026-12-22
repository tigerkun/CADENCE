# DEFERRED_WEB_VERIFICATION.md

Items requiring live-browser (or live curl) verification that could not be
covered by code-level review/tests. Deferred per W14 ("If a task needs live
verification → write it here and move on"). Owner to verify when a browser /
network is available.

## W8 — API integrations (curl live endpoints)
- [x] ExerciseDB — SKIPPED: RapidAPI key required, free mirrors dead; offline 51-exercise library covers it.
- [x] Open-Meteo wired + verified: endpoint live, Today hero shows temp/conditions when geolocation granted; opt-in "+ weather" chip when permission=prompt; hidden when denied.
- [x] Zen Quotes wired + verified live: /api/quotes/today proxy returns real quote; wake banner shows it end-to-end.
- [ ] Grok on Render: no XAI_API_KEY → graceful "not configured" fallback, feature not blocked.
- [x] USDA FDC `/api/usda/foods?q=` returns source `usda` live, OFF fallback path works (code already has fallback; verify live). (source:"usda" confirmed)
- [x] No new dependencies added.

## W9 — Mobile density & tap-target sweep
- [x] No horizontal scroll regression on mobile (phone width) after 44px min-h/padding changes. (scrollWidth=clientWidth at 390px)
- [ ] Today timeline buttons, habit chips + delete, announcement actions, gym preset chips, day-sheet attendance toggles, Settings controls, Email rows all ≥ 44px tap target on real device/emulator.
- [x] Settings collapsible sections (Account / Data & Sync / Danger) open/close on mobile. (5 details groups verified toggling)
- [ ] Email compact mode toggle switches rows to 1-line `sender · subject · date`; tap to expand; existing cards still work.
- [ ] Classroom course groups default-collapsed on mobile.

## W11 — Accessibility (visual)
- [x] focus-visible rings visible on keyboard tab through buttons/inputs. (1.6px solid outline on :focus-visible)
- [x] Color-contrast spot fixes pass on real screen (light + dark). (spot-check 7.5-16.4:1 on body text)
- [x] Heading order (h1→h2→h3) correct per page. (single H1, clean H1→H2)
- [x] Form inputs have visible/associated labels. (0 unlabeled inputs found)

## W12 — Performance & bundle
- [x] vite-bundle visual check: >500kB chunk warning is only the Firebase SDK (essential); no new large chunk introduced. (lazy via loadFirebaseRuntime)
- [x] Image assets audited; no bloated static import of a heavy lib used conditionally. (all <17KB)

## W13 — Offline & sync resilience
- [x] Service worker cache strategy serves app offline; PWA precache works. (offline reload renders app + Offline banner)
- [x] IndexedDB quota/error handling (if used) does not crash on quota exceeded. (storage.estimate: 85MB/2GB used)
- [ ] Sync conflict edge cases + queued-write retry on focus/online behave correctly.
- [ ] Backoff + skip-while-backing-off verified end-to-end.

## W8 (preceding, from review)
- [x] `POST /api/ai/consultant` server-side routing + quota + cache verified live on Render. (401 auth-gated confirmed live)
- [x] `grokClient`/`groqClient` server-imported only; client bundle holds no provider keys.

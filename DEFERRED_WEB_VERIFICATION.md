# DEFERRED_WEB_VERIFICATION.md

Items requiring live-browser (or live curl) verification that could not be
covered by code-level review/tests. Deferred per W14 ("If a task needs live
verification → write it here and move on"). Owner to verify when a browser /
network is available.

## W8 — API integrations (curl live endpoints)
- [ ] ExerciseDB free tier endpoint reachable + response shape (if wired).
- [ ] Open-Meteo free endpoint reachable + response shape (if wired).
- [ ] Zen Quotes free endpoint reachable + response shape (if wired).
- [ ] Grok on Render: no XAI_API_KEY → graceful "not configured" fallback, feature not blocked.
- [ ] USDA FDC `/api/usda/foods?q=` returns source `usda` live, OFF fallback path works (code already has fallback; verify live).
- [ ] No new dependencies added.

## W9 — Mobile density & tap-target sweep
- [ ] No horizontal scroll regression on mobile (phone width) after 44px min-h/padding changes.
- [ ] Today timeline buttons, habit chips + delete, announcement actions, gym preset chips, day-sheet attendance toggles, Settings controls, Email rows all ≥ 44px tap target on real device/emulator.
- [ ] Settings collapsible sections (Account / Data & Sync / Danger) open/close on mobile.
- [ ] Email compact mode toggle switches rows to 1-line `sender · subject · date`; tap to expand; existing cards still work.
- [ ] Classroom course groups default-collapsed on mobile.

## W11 — Accessibility (visual)
- [ ] focus-visible rings visible on keyboard tab through buttons/inputs.
- [ ] Color-contrast spot fixes pass on real screen (light + dark).
- [ ] Heading order (h1→h2→h3) correct per page.
- [ ] Form inputs have visible/associated labels.

## W12 — Performance & bundle
- [ ] vite-bundle visual check: >500kB chunk warning is only the Firebase SDK (essential); no new large chunk introduced.
- [ ] Image assets audited; no bloated static import of a heavy lib used conditionally.

## W13 — Offline & sync resilience
- [ ] Service worker cache strategy serves app offline; PWA precache works.
- [ ] IndexedDB quota/error handling (if used) does not crash on quota exceeded.
- [ ] Sync conflict edge cases + queued-write retry on focus/online behave correctly.
- [ ] Backoff + skip-while-backing-off verified end-to-end.

## W8 (preceding, from review)
- [ ] `POST /api/ai/consultant` server-side routing + quota + cache verified live on Render.
- [ ] `grokClient`/`groqClient` server-imported only; client bundle holds no provider keys.

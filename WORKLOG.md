# Cadence Autonomous Build Worklog

## Stage 1 — D1–D9 Hardening & Rules Verification (GREEN)
- **D1 (`allow list`)**: Simplified all user-scoped `allow list` rules in `firestore.rules` to `allow list: if isOwner(userId)` so unfiltered `collection()` queries and live listeners succeed while preserving owner isolation.
- **D2 & D3 (Full Rules Suite + Update Immutability)**: Expanded `firestore.rules.test.ts` to cover all 13 user collections (`settings/profile`, `settings/academicTerm`, `settings/messSchedule`, `academicEvents`, `dayOrderOverrides`, `courses`, `attendanceLogs`, `tasks`, `gymDays`, `workoutLogs`, `payments`, `recurringDues`, `dailyMetrics`), legacy denied `exams`, and server-only `tokenHashes`, including unfiltered `list` queries and update immutability checks (`ownerId`, `id`, `dateLocal`, `schemaVersion`, ghost fields).
- **D4 (Single Source of Truth)**: Removed legacy `holidays[]` and `examWeeks[]` from `AcademicTerm` everywhere and wired idempotent `migrateLegacyAcademicTermToEvents` + `migrateDoc` cleanup into local snapshot hydration.
- **D5 & D8 (Idempotent Re-Import & Term Bounds Confirmation)**: Built `src/lib/academicImport.ts` with deterministic IDs and non-destructive merge preview (`+N new · N updated · N unchanged · N existing kept`), preserving `confirmed` and `calendarEventId`, plus an explicit unchecked-by-default checkbox before overwriting existing semester start/end dates.
- **D6 (`/api/ai/import-schedule` Server Hardening)**: Added strict RSA-SHA256 Firebase ID token verification, 5 MB decoded size + magic-byte + 10-page PDF validation, per-user rate limiting, and strict Zod + control-char output sanitization in `src/lib/importScheduleHardening.ts` and `server.ts`.
- **D7 (CI Workflow)**: Verified `.github/workflows/firestore-rules-tests.yml` steps locally (`npm run lint`, `npm test`, `eslint firestore.rules`, Firestore emulator `npm run test:rules`).
- **D9 (Extra Rules Checks)**: Added `calendarEventIds` value validation (1–160 chars, max 20 entries) and `cycleStartDate` ISO date validation in `firestore.rules` and tests.
- **Verification**: `tsc --noEmit` 0 errors · `npm test` 38/38 passed · `eslint firestore.rules` 0 errors · Firestore emulator rules tests 15/15 passed · `deploy_firebase` succeeded · `vite build` succeeded.

## Stage 2 — M1c Semester Calendar UI (GREEN)
- Added `src/lib/calendarViewHelpers.ts` & `src/lib/__tests__/calendarViewHelpers.test.ts` for Sunday/Monday month grids, term month enumeration, local date Google event/task matching, and layer-aware `DayCalendarBundle` aggregation.
- Built `src/components/SemesterCalendarView.tsx` (Month View + Semester Overview wall grid, persisted layer toggles with Meals OFF by default, merged crunch-week banner strip, intensity heat-bands, offline cache indicator, print button).
- Built `src/components/DayDetailSheet.tsx` (tap-any-day bottom sheet / modal showing intensity bar, crunch alert, day-order swap banner, "Show all layers" reveal, Academic Events with confirm/delete/maps links, Classes with inline attendance toggles, Tasks with inline completion, Gym & `workoutLogs` sessions, Mess meals, Google Calendar events, inline quick-add academic event form, and Voice-to-Task trigger).
- Added landscape monochrome-safe `@media print` stylesheet in `src/index.css` and wired `'month'` and `'semester'` subtabs into `src/components/TimetableView.tsx` (keeping `'grid'` Weekly Grid as default).
- **Verification**: `tsc --noEmit` 0 errors · `npm test` 41/41 passed (19 suites) · `vite build` succeeded.

---

## Master Build Stage S1 — Verify, Simplify (Personal-Use Mode), Efficiency & M2 Code (GREEN)

### Non-Negotiables (N1–N3) Verified
- **N1 (Firestore Rules)**: Replaced per-field whitelists with a single 40-line personal owner rule (`MY_UID()` + verified `tejasgaur94@gmail.com` fallback) and default deny (`/{document=**}`) in `firestore.rules`; deployed live via `deploy_firebase`. Replaced full rules suite with 1 focused N1 emulator smoke test (`firestore.rules.test.ts`, 84 lines) and deleted `.github/workflows/firestore-rules-tests.yml`.
- **N2 (Gemini API Key)**: `GEMINI_API_KEY` remains strictly server-side in `server.ts`. Verified via `grep -rn 'GEMINI_API_KEY' dist` → **0 matches**.
- **N3 (Server & Shortcut Auth)**: Added `src/lib/personalAuth.ts` enforcing Firebase ID token verification restricted to `ALLOWED_USER_EMAIL` / `ALLOWED_USER_UID` on all in-app AI/inbox routes, plus constant-time `SHORTCUT_SECRET` (`crypto.timingSafeEqual` on SHA-256 digests) on Shortcut webhooks (`/api/health`, `/api/ai/extract`). Removed hashed capture-token store (`src/lib/captureTokens.ts`) and per-user rate limiters; replaced with 1 global daily AI cap (`AI_DAILY_CALL_CAP=150`, 80% budget alert), content-hash LRU AI response cache, and 30s Gemini timeout/fallback.

### Measured Before vs After Efficiency Metrics
- **Initial Eager JS Bundle (files loaded by `dist/index.html`)**:
  - **BEFORE**: `2,872.9 KB` raw / **`577.6 KB` gzipped**
  - **AFTER**: `592.8 KB` raw / **`175.3 KB` gzipped** (**−69.7%**, well under the `<= 250 KB` gzipped target)
  - Lazy-loaded out of critical boot path: `vendor-firebase` (`203.7 KB` gzip), `vendor-ical` (`23.1 KB` gzip), `LifeView`, `TimetableView`, `SemesterCalendarView`, `TasksView`, `GymMessView`, `VoiceCaptureSheet`, `SetupWizardModal`, `AcademicCalendarImportModal`, `CalendarConfirmModal`, `virtual:pwa-register`.
- **Initial CSS Bundle**:
  - **BEFORE**: `111.4 KB` raw / **`36.7 KB` gzipped**
  - **AFTER**: `47.3 KB` raw / **`9.3 KB` gzipped** (**−74.7%** via latin-only `@fontsource` subsets)
- **Removed unused dependency**: `motion` removed from `package.json`.
- **Local-First Firestore & Scoped Listeners**: Enabled `persistentLocalCache` + `persistentMultipleTabManager`, removed `/test/connection` boot probe, deferred scoped/bounded listeners via `requestIdleCallback` (`payments` limit 60, `dailyMetrics` limit 30, `workoutLogs` limit 45, `attendanceLogs` scoped to `semesterStartDate`), tracked `window.__cadenceColdOpenReads`, switched bulk habit check-offs to `writeBatch`, paused background Shortcut polling and 8 PM nudge timers when `document.hidden`.
- **Cached Google Reads & Media Compression**: 5-min Calendar TTL + 15-min Classroom TTL + minimal `fields=` + headers-only Gmail in `src/services/googleWorkspace.ts`; 1600px JPEG client-side compression (`src/lib/imageCompress.ts`) on schedule & Screen Time uploads; Workbox runtime caching (`NetworkFirst` for Google APIs, `StaleWhileRevalidate` for fonts/images); memoized calendar grids; persisted last-used tab (`cadence_last_nav_v1`).

### M2 Code & Daily Habits / 8 PM Nudge
- **M2 Sync Engine & `.ics` Export**: Built `src/services/cadenceCalendarSync.ts` + `src/lib/featureFlags.ts` (`googleCalendarWritesEnabled: false`, `trustRoutineReminderWrites: false` by default). All Google write calls throw `WorkspaceWriteFlagError` when OFF; verified idempotent double-sync, 409 recovery (`status: 'confirmed'`), 429 retry, sample/low-confidence skipping, and `.ics` exclusive/inclusive date round-trips via mocked-client tests. Added working **Export .ics** button to `SemesterCalendarView` and flag toggles + dry-run counts in `LifeView → Settings`.
- **Daily Habits & 8:00 PM Nudge**: Wired 60s evening Homework & Gym nudge banner (1-tap check-off + single-per-day browser Notification) in `App.tsx`, `DailyHabitsPanel.tsx`, and `LifeView.tsx → Settings`.

### Stage S1 Green Gate Evidence
- `npm run lint` (`tsc --noEmit`): **PASS (0 errors)**
- `npm test`: **PASS (60/60 tests across 24 suites)** — includes N3 auth/cap/cache tests, M2 mocked Google Calendar sync & TTL cache tests, `.ics` round-trip tests, and 8 main-view SSR smoke tests (`TodayView`, `TimetableView`, `SemesterCalendarView` month/semester, `TasksView`, `GymMessView` gym/mess, `LifeView` all 5 subtabs, `DailyHabitsPanel`, `DayDetailSheet`) with **0 `console.error` calls**.
- `npx eslint firestore.rules`: **PASS (0 errors)**
- Firestore Emulator N1 smoke test (`npm run test:rules`): **PASS (1/1)**
- `npm run build` (`vite build`): **PASS (1.25s)** · `deploy_firebase`: **PASS** · `restart_dev_server`: **PASS**

### NEEDS-USER
1. Set `SHORTCUT_SECRET` (16+ random chars) in server environment secrets / `.env` and add it as an `X-Shortcut-Secret` header in your iPhone Health Shortcut.
2. After signing in with Google once, optionally pin your Firebase UID in `MY_UID()` inside `firestore.rules` and `ALLOWED_USER_UID` in `.env` (currently allowlisted to verified `tejasgaur94@gmail.com`).
3. Leave **Allow Google Calendar Writes** OFF in `Life → Settings → Calendar Sync & Efficiency Flags` until you are ready to test live writes to your dedicated `Cadence` secondary calendar.

### UNVERIFIED-NEEDS-DEVICE
- Real iPhone Safari PWA cold-start latency on 4x CPU / Fast 4G throttling.
- Live Firestore cold-open read count (`window.__cadenceColdOpenReads`) against your signed-in account and real Google OAuth Workspace sync session.
- Live iPhone Apple Health Shortcut webhook delivery into `/api/health`.

---

## Master Build Stage S2 — Spikes (a)/(b), Voice-to-Task & 5 Adjustments (GREEN)

### Pre-UI Spikes (Untested iPhone Behaviors Marked UNVERIFIED-NEEDS-DEVICE)
- **Spike (a) — iOS Safari Audio Format & Gemini Acceptance**:
  - **Implemented defensively (device behavior UNVERIFIED-NEEDS-DEVICE)**: Based on WebKit/iOS documentation (not tested on a physical iPhone), `src/lib/voiceAudio.ts`, `src/components/VoiceCaptureSheet.tsx`, and `/api/ai/voice-task` avoid `recorder.start(250)` timeslices for `audio/mp4`/`audio/aac`, strip codec parameters (`audio/mp4;codecs=mp4a.40.2` → `audio/mp4`), run primary single-pass `gemini-4-hydrogen` (transient fallback `gemini-3.1-flash-lite`), auto-fallback to two-step `gemini-3.5-transcribe` → `gemini-4-hydrogen` on audio-format errors, and return `422 { retryWithWav: true }` so the client transcodes to 16 kHz mono PCM `audio/wav` only on genuine format rejections (never on 401/403/429/503). Container synthesis (`audio/mp4` 2.6 KB, `audio/wav` 13 KB) was verified locally via `ffmpeg`/`ffprobe`. Real iPhone `MediaRecorder` output, whether `start(250)` breaks iOS MP4 headers on your iOS version, and live Gemini API acceptance of real iPhone Safari `audio/mp4` are all **UNVERIFIED-NEEDS-DEVICE / NEEDS-USER** (`GEMINI_API_KEY` is not set in the container shell).
- **Spike (b) — iPhone Shortcut `Open URL ?dictate=1` (Safari vs Installed PWA)**:
  - **Device behavior UNVERIFIED-NEEDS-DEVICE**: The expectation that iOS Shortcuts `"Open URL"` opens Mobile Safari (with storage isolated from an installed Home Screen PWA) has **not** been tested on a physical iPhone. To cover both cases safely: (1) **Recommended Lock-Screen Shortcut (`Dictate Text` → `POST /api/ai/extract` with `X-Shortcut-Secret`)** feeds directly into the installed PWA's **iPhone Shortcut Inbox** inside `TasksView` (`/api/extract/pending` + `/api/extract/ack`) for 1-tap Save/Dismiss; (2) **`/?dictate=1` Safari status strip** inside `VoiceCaptureSheet` explains potential Safari vs installed PWA isolation with 1-tap Sign-In (or Firestore sync confirmation when signed in). Note: Apple Dictation text is fast/cheap but may be less accurate on course codes/Indian English names than Gemini audio; compare accuracy on device.

### Adjustments 1–5 Completed
1. **Persistent Firestore Daily AI Call Counter (`src/lib/firestoreAiQuota.ts`, `server.ts`)**: Single Firestore doc `users/{uid}/settings/aiDailyQuota` updated via atomic Firestore REST v1 transactions (`beginTransaction` → IST local-date check/reset → cap check → `commit`, 409 retry). **Updated in S2 follow-up (`efedb23`)**: removed ALL local disk write fallbacks; BOTH Firebase ID-token requests AND Shortcut-only webhook calls route strictly through Firestore (via Cloud Run ADC metadata token or configured service account, failing closed if Firestore is unreachable; in-memory cache is read-through hint only). Verified across simulated server restarts in unit tests and Firestore emulator.
2. **Today Time-to-Useful-Content (Emulated Chromium ONLY — 4x CPU Throttle + Fast 4G = 1.6 Mbps / 750 Kbps / 150ms RTT; Real iPhone Safari is UNVERIFIED-NEEDS-DEVICE)**:
   - Added `performance.mark('cadence:today-useful-content')` (`window.__cadenceTodayUsefulMs`) on first `requestAnimationFrame` showing cached classes & tasks in `TodayView.tsx`.
   - **BEFORE optimization (emulated Chromium)**: Cold `6630.9 ms` (`fcp 6432 ms`) · Warm1 (HTTP cache) `1571.2 ms` (`fcp 1384 ms`) · Warm2 (SW) **`1220.5 ms`** (`fcp 876 ms`) — exceeded the `1.2 s` warm budget.
   - **Fixes**: Deferred 9 `@fontsource` CSS imports (`src/fonts.ts`) via `requestIdleCallback`, deferred `loadFirebaseRuntime()` via `requestIdleCallback`, skipped redundant initial-mount `localStorage.setItem`, and added built-in `node:zlib` gzip compression for production static assets in `server.ts` (zero new dependencies).
   - **AFTER optimization (emulated Chromium)**: Cold **`2062.4 ms`** (`fcp 2036 ms`, 0 errors) · Warm1 (HTTP cache) **`1061.6 ms`** (`fcp 1028 ms`, 0 errors) · Warm2 (SW) **`902.2 ms`** (`fcp 828 ms`, 0 errors). Eager JS gzipped: `171.7 KB`, Eager CSS gzipped: `9.8 KB`. Real iPhone Safari numbers remain **UNVERIFIED-NEEDS-DEVICE**.
3. **8:00 PM Habit Nudges Strictly In-App Banner Only**: Removed all `window.Notification` / `Notification.requestPermission()` calls from `App.tsx` and `DailyHabitsPanel.tsx`; updated Habits and Settings copy to state clearly that nudges are in-app banners only while Cadence is open (no closed-app alerts) and toggleable in Settings. Verified by automated source check in `s2VoiceAndQuota.test.ts`.
4. **Expanded Firestore Rules Smoke Test (`firestore.rules.test.ts`)**: Covers all 4 requested cases plus persistent quota transactions — (1) owner read/write/list/update/delete allowed, (2) different authenticated account denied, (3) unauthenticated denied, (4) unknown root paths denied, (5) atomic `settings/aiDailyQuota` persistence across restarts, (6) Shortcut-only server-auth `settings/aiDailyQuota` persistence across simulated restart.
5. **Dev WebSocket Fix (`server.ts`)**: Added dev-only no-WebSocket `/@vite/client` shim ahead of `vite.middlewares` so Vite 8 middleware mode no longer throws `Error: WebSocket closed without opened.`; verified `devErrors: []` in Chromium.

### S2 Acceptance Follow-Ups (Commits `6788571`, `efedb23`, `408d0a2`)
- **Version Control**: Initialized local git repository on `main`, committed S2 baseline (`6788571`), added `ROLLBACK.md` with per-stage changed files, rollback commands, and `git archive` source backup instructions.
- **9-Item S2 Evidence Checklist (All `MET`)**:
  1. **Voice-to-task review sheet before saving**: `MET` — `src/lib/voiceReview.ts`, `src/components/VoiceCaptureSheet.tsx` — test: `builds editable review-sheet items before saving with deterministic dates and past-date guard` (`src/lib/__tests__/s2VoiceAndQuota.test.ts`).
  2. **Course linking & ambiguity handling**: `MET` — `src/lib/voiceReview.ts`, `src/components/VoiceCaptureSheet.tsx` — test: `links courses by code, acronym (DBMS), and professor, and flags ambiguous multi-course matches` (`src/lib/__tests__/s2VoiceAndQuota.test.ts`).
  3. **Relative-date resolution in code (`next Tuesday`, `Friday midnight`)**: `MET` — `src/lib/dates.ts` — tests: `resolves "next Tuesday" across month end cleanly` & `resolves "Friday midnight" to Friday 23:59 (L6)` (`src/lib/__tests__/cadence.test.ts`).
  4. **Reminder later that day (flag-gated Cadence calendar event)**: `MET` — `src/lib/voiceReview.ts`, `src/components/VoiceCaptureSheet.tsx`, `src/lib/featureFlags.ts` — test: `resolves reminder later that day and respects flag-gated Google Calendar writes (OFF by default)` (`src/lib/__tests__/s2VoiceAndQuota.test.ts`).
  5. **Typed fallback**: `MET` — `src/lib/voiceReview.ts`, `src/components/VoiceCaptureSheet.tsx` — test: `supports typed fallback offline with automatic course linking` (`src/lib/__tests__/s2VoiceAndQuota.test.ts`).
  6. **Share Sheet capture endpoint**: `MET` — `server.ts` (`/api/ai/extract`), `vite.config.ts` (`share_target`), `src/App.tsx`, `src/lib/voiceReview.ts` — test: `parses Web Share Target query params and exposes /api/ai/extract Share Sheet endpoint` (`src/lib/__tests__/s2VoiceAndQuota.test.ts`).
  7. **Recording capped near 90 s and audio deleted after saving**: `MET` — `src/lib/voiceAudio.ts` (`MAX_VOICE_RECORD_SECONDS = 90`), `src/components/VoiceCaptureSheet.tsx` — test: `enforces 90s recording cap and deletes raw audio on save and discard` (`src/lib/__tests__/s2VoiceAndQuota.test.ts`).
  8. **Offline queue with processing on reconnect**: `MET` — `src/lib/voiceReview.ts`, `src/components/VoiceCaptureSheet.tsx`, `src/App.tsx` — test: `triggers offline voice queue processing automatically on reconnect when sheet is closed` (`src/lib/__tests__/s2VoiceAndQuota.test.ts`).
  9. **Single multimodal call returning transcript**: `MET` — `src/lib/voiceExtraction.ts`, `server.ts` — test: `runs a single multimodal Gemini call returning both transcript and structured tasks` (`src/lib/__tests__/s2VoiceAndQuota.test.ts`).
- **Model Benchmark Script**: Added `npm run benchmark:voice-models` (`scripts/benchmarkVoiceModels.ts` + 10 fixtures in `src/lib/voiceBenchmarkFixtures.ts`) comparing `gemini-4-hydrogen` vs `gemini-3.1-flash-lite` once `GEMINI_API_KEY` is set. Default model remains unchanged (`gemini-4-hydrogen`). `--dry-run` verified.

---

## Master Build Stage S3a — Typed Action Layer, 20-Item Undo Stack & Read-Only Queries (GREEN)

### Delivered (Commit `359e797`, S3a ONLY — No S3b Voice Assistant UI or Pipeline)
- **Typed Action Registry (`src/actions/types.ts`, `src/actions/registry.ts`)**: Zero-dependency registry covering all **32 Cadence mutations** (`profile.update`, `academicTerm.update`, `course.save/delete`, `attendance.setStatus`, `task.save/delete/markOpened`, `academicEvent.save/delete`, `dayOrderOverride.save/delete`, `workoutLog.save/delete`, `messSchedule.save`, `gymDay.save`, `payment.save/delete`, `paymentReview.add/approve/dismiss`, `recurringDue.save/delete`, `dailyMetric.save`, `habit.save/toggle/setAllForDate/delete`, `email.markOpened`, `calendarEvent.linkCourse`, `sampleData.loadWeek/clear`), each with runtime schema validation, JSON Schema, risk level (`low`/`medium`/`high`), human summary, `execute`, and exact state + Firestore `undo`.
- **20-Item Undo Stack (`src/actions/undoStack.ts`)**: `ActionUndoStack` (`MAX_UNDO_STACK_SIZE = 20`) with FIFO eviction above 20 entries and LIFO reverse rollback.
- **All Existing UI Buttons Routed (`src/services/store.tsx`)**: All 32 mutation callbacks in `CadenceProvider` now execute via `createActionDispatcher` with zero visible UI behavior change; exposed `dispatchAction`, `undoLastAction`, `undoStack`, `canUndo`, and `getStateSnapshot` on `CadenceContextValue` for S3b.
- **Read-Only Deterministic Queries (`src/actions/queries.ts`)**: 10 pure read-only query functions over `CadenceStateSnapshot` (`queryTodaySchedule`, `queryNextClass`, `queryPendingTasks`, `queryUpcomingDeadlines`, `queryAttendanceSummary`, `queryCourseAttendanceRisk`, `querySpendingSummary`, `queryDailyHabitsStatus`, `queryWorkoutSummary`, `queryLocalSearch`).
- **Comprehensive Unit Tests (`src/lib/__tests__/actions.test.ts`)**: Verifies 100% of all 32 registered actions (metadata, invalid-input schema rejection, execution, persistence, and exact undo), 20-item FIFO/LIFO undo cap, all 10 read-only deterministic queries, and UI store routing.

### Stage S3a Green Gate Evidence
- `npm run lint` (`tsc --noEmit`): **PASS (0 errors)**
- `npm test`: **PASS (118/118 tests across 30 suites, 0 failures)** — includes 41 new S3a action/undo/query tests, all 9 S2 checklist tests, Shortcut Firestore-only quota tests, and all 8 main-view smoke tests with 0 `console.error` calls.
- `npx eslint firestore.rules`: **PASS (0 errors)**
- `npm run benchmark:voice-models -- --dry-run`: **PASS (10/10 fixtures ready)**
- Firestore Emulator rules + Shortcut restart quota test (`npm run test:rules`): **PASS (6/6 tests)**
- `vite build` (`compile_applet`): **PASS** · `grep -rn 'GEMINI_API_KEY' dist`: **0 hits**

### NEEDS-USER
1. Set `GEMINI_API_KEY` and `SHORTCUT_SECRET` (16+ random chars) in server environment secrets so live voice extraction, Lock-Screen Shortcut delivery, and `npm run benchmark:voice-models` can run against live Gemini models.
2. On non-GCP hosting, set `FIREBASE_SERVICE_ACCOUNT_JSON` (or `GOOGLE_APPLICATION_CREDENTIALS`) so Shortcut-only calls can authenticate Firestore quota transactions (Cloud Run uses ADC automatically).
3. Test the real iPhone voice/Shortcut checklist items on device and report any misheard words or mislinked courses before switching models.

### UNVERIFIED-NEEDS-DEVICE
- Real iPhone Safari `MediaRecorder` (`audio/mp4`) recording behavior, whether `start(250)` breaks iOS MP4 headers, and live Gemini API acceptance of real iPhone audio.
- Real iPhone Shortcuts `"Open URL"` (`/?dictate=1`) Safari vs installed Home Screen PWA behavior and Lock-Screen Shortcut delivery into `Tasks → iPhone Shortcut Inbox`.
- Real iPhone Safari cold/warm Today time-to-useful-content (reported numbers are emulated Chromium 4x CPU + Fast 4G only).
- Live model comparison (`gemini-4-hydrogen` vs `gemini-3.1-flash-lite`) via `npm run benchmark:voice-models` (requires live `GEMINI_API_KEY`).

---

## Master Build Stage S4a — Gym Library, Deterministic Planner, Workout Logging, Rest Timer & Gym Voice (GREEN)

### Delivered
- **Curated Exercise Library (`src/data/exercises.ts`)**: **50 hand-written original exercises** authored for Cadence (zero third-party dataset / zero external license risk) with unique IDs, primary & secondary muscles, equipment category (`barbell`, `dumbbell`, `machine`, `cable`, `bodyweight`), 1–2 line form cues, default sets/reps/rest, `beginner`/`intermediate` level, valid curated `substitutions`, and 4 editable 7-day weekly split presets (`Push/Pull/Legs`, `Upper/Lower`, `Bro Split`, `Full Body`) + Custom.
- **Deterministic Best-Exercise Selection (`src/lib/gymEngine.ts`, `src/components/TodayView.tsx`, `src/components/GymMessView.tsx`)**: Muscle-group match, available equipment filter with automatic curated substitution swaps, deterministic ISO-week accessory rotation, and recovery awareness (`<6h` sleep or same muscle group trained in the last `48h` lowers volume/suggests gentler swaps with clear reasons). AI `/api/ai/workout-suggest` strictly orders/picks curated catalog IDs only with `"Informational only — not medical advice."` visible everywhere.
- **Workout Logging & Progression (`src/components/GymMessView.tsx`, `src/actions/registry.ts`, `src/services/store.tsx`)**: Multi-session `{dateLocal}_{sessionIndex}` logs (`workoutLogs`), per-set reps/weight/completed rows, `kg`/`lb` toggle & round-trip conversion, `"Same as last time"` prefill, progressive-overload hints, PR detection & display, live session duration, notes, and calendar check marks derived directly from `workoutLogs`.
- **Rest Timer (`src/components/GymMessView.tsx`, `src/lib/gymEngine.ts`)**: Driven by end timestamp (`createRestTimerEndMs` / `computeRestRemainingSeconds`) to survive backgrounding, presets + custom seconds, Screen Wake Lock gated by preference with graceful fallback & clean unmount cleanup, Web Audio chime on completion (no `navigator.vibrate`).
- **Voice Commands (`src/actions/queries.ts`, `src/actions/registry.ts`, `src/voice/answerCards.ts`)**: Added `queryTodayWorkout` (13th registered query) and verified `startWorkout`, `logWorkoutSet` (with `kg`/`lb` & fuzzy exercise matching), `finishWorkout`, `startRestTimer`, and `queryTodayWorkout` through 9 gym voice fixtures.

### Checkpoint S4a Green Gate Evidence
- `npm run lint` (`tsc --noEmit`): **PASS (0 errors)**
- `npm test`: **PASS (159/159 tests across 35 suites, 0 failures)** — includes `gymS4a.test.ts` (library integrity, equipment/rotation/recovery selection, progression/PRs, rest timer end-timestamp math, multi-session IDs, `kg`↔`lb` round trip), 9 gym voice fixtures in `voiceCommandEngine.test.ts`, and 8 view smoke tests.
- `npm run build` (`vite build`): **PASS (1.20s)**
- Playwright iPhone viewport (`390×844`): **PASS** — opened Today (`Today's Gym` + `Recovery` cards, `overflowX: false`), tapped `Start Workout`, logged 2 sets, started `60s` rest timer (`Rest Timer · Wake Lock requested · Sound cue on finish`), saved notes, tapped `Finish & Save` -> `2026-12-02_1` logged (`1 total logged`, 0 console errors, 0 warnings).

---

## Master Build Stage S4b — Health Webhook, 14-Day Recovery, Screen Time Confirm Sheet & S4 Settings (GREEN)

### Delivered
- **Health Webhook Validation & Idempotent Per-Field Merge (`src/lib/healthWebhook.ts`, `server.ts`, `src/actions/registry.ts`, `src/services/store.tsx`)**:
  - `POST /api/health` and `POST /api/health/test` validate all 6 daily fields (`steps`, `activeCaloriesKcal`, `sleepHours`, `restingHeartRateBpm`, `waterLiters`, `proteinGrams`) with strict Zod range bounds and constant-time `X-Shortcut-Secret` comparison (`>= 16` chars).
  - Idempotent per-field merge by `dateLocal` preserves unrelated fields (`screenTimeMinutes`, `topApps`, manual water/protein) and updates `lastWebhookReceivedAtUtc`.
  - Verified by static unit test + runtime inspection: `/api/health` **never** calls `consumeDailyAiQuota`.
- **Health & Shortcuts UI (`src/components/LifeView.tsx`)**:
  - Displays `Last webhook received` timestamp, `"Does not count toward daily AI cap"` badge, `"Send Test Health Payload"` button with inline status banner, full iPhone Personal Automation Shortcut recipe (`"Asleep"` only — NOT `"In Bed"`, **Run Immediately**, **Notify When Run = OFF**, morning schedule, all 6 JSON fields), and 6-field Manual Daily Health Logger.
- **Today Recovery Card (`src/components/TodayView.tsx`, `src/lib/gymEngine.ts`)**:
  - Compares today's sleep, steps, and resting heart rate against personal 14-day averages with calm summary copy and visible `"Informational only — not medical advice."` line.
- **Manual Screen Time Screenshot Import (`src/lib/screenTime.ts`, `server.ts`, `src/components/LifeView.tsx`)**:
  - Explicitly states iOS gives web apps no automatic Screen Time access; compresses image via `prepareFileForAiUpload` (`maxDimensionPx: 1600`), extracts `dateLocal`, `totalMinutes`, `topApps[]`, `confidence`, and `summary` (cached by content hash, counts as 1 AI call).
  - Always opens an **Editable Confirm Sheet** (`Confirm Screen Time Before Saving`) before writing to `dailyMetrics`, plus 7-day weekly trend bars against `profile.screenTimeGoalMinutes`.
- **S4 Settings & Backup Round-Trip (`src/components/LifeView.tsx`, `src/services/store.tsx`)**:
  - Added `s4-settings-section` in `Life → Settings` for Available Gym Equipment, Weight Unit (`kg`/`lb`), Default Rest Timer (sec), Gentle Daily Screen Time Goal (min), Recovery-Aware Workout Suggestions toggle, and Keep Screen Awake During Workouts (Wake Lock) toggle.
  - Verified JSON Backup export/import and `deleteAllUserData` cover all S4 profile fields, `gymDays`, `workoutLogs`, and `dailyMetrics` (`topApps`, `lastWebhookReceivedAtUtc`).

### Checkpoint S4b Green Gate Evidence
- `npm run lint` (`tsc --noEmit`): **PASS (0 errors)**
- `npm test`: **PASS (166/166 tests across 39 suites, 0 failures)** — includes `healthAndScreenTimeS4b.test.ts` (webhook auth + zero-AI-quota static guard, range rejections, idempotent per-field merge, 14-day recovery fixtures, Screen Time schema + confirm-before-save + weekly trend, S4 backup JSON round-trip) and all S4a/S3b/S3a/S2/smoke suites.
- `PATH="/tmp/jre/bin:$PATH" firebase emulators:exec --only firestore "npm run test:rules" && npx eslint firestore.rules`: **PASS (6/6 rules tests, 0 ESLint errors)**
- `POST /api/health` live probe without secret: `HTTP/1.1 503 Service Unavailable` (`SHORTCUT_SECRET is not configured on the server (must be >= 16 random characters).`)
- Playwright iPhone viewport (`390×844`): **PASS** — verified `Life → Health & Shortcuts` (`overflowX: false`, webhook metadata + Shortcut recipe + inline test status + 6-field Manual Daily Health Log), Screen Time mocked screenshot upload -> editable confirm sheet opened without auto-saving -> edited `215` to `200` min (`3h 20m`) -> confirmed & saved with `YouTube` & `Instagram` visible in trend, `Life → Settings` (`s4-settings-section` all 6 controls, `overflowX: false`), and `Today` Recovery Card updated live (`7.5h`, `8,420` steps, `56 bpm`, `"Informational only — not medical advice."`, `overflowX: false`).

### NEEDS-USER
1. Set `SHORTCUT_SECRET` (16+ random chars) and `GEMINI_API_KEY` on your deployed server to enable live Apple Health webhook delivery and live Screen Time screenshot extraction.
2. Create the iPhone Personal Automation Shortcut following `Life → Health & Shortcuts` (`Value is "Asleep"` only, **Run Immediately**, **Notify When Run = OFF**).

### UNVERIFIED-NEEDS-DEVICE
- Real iPhone Shortcuts Personal Automation background delivery to `POST /api/health` (and verifying `"Asleep"` filter excludes `"In Bed"` on iOS Health).
- Real iOS Safari Screen Wake Lock behavior during an active workout and whether the rest timer Web Audio chime plays reliably after backgrounding or locking the iPhone screen.
- Real iOS Settings → Screen Time screenshot OCR/extraction accuracy against live Gemini models (`POST /api/ai/screen-time`).

---

## Master Build Stage S4 Fixes + S5a (Read-Only Gmail Digest) + S5b (Money, Mess & Campus Maps) (GREEN)

### Delivered
- **S4 Fixes**:
  - Documented the iOS locked-screen rest-timer chime limitation directly beside the Wake Lock toggle (`Keep screen on during workouts`) in `GymMessView` and `Life → Settings`.
  - Displayed explicit 14-day baseline progress (`Collecting data (X of 14 days)`) in `TodayView`'s recovery card until 14 full days of health history exist (`src/lib/gymEngine.ts`).
- **S5a — Read-Only Gmail Digest & Review Queue (`src/lib/emailDigest.ts`, `src/services/googleWorkspace.ts`, `server.ts`, `src/actions/registry.ts`, `src/services/store.tsx`, `src/components/LifeView.tsx`, `src/components/TodayView.tsx`)**:
  - Strict read-only Gmail access (`gmail.readonly` only; Google Calendar writes flag remains OFF).
  - Headers-first pull with 15-minute TTL cache, automatic newsletter/bulk skipping before AI (preserving critical academic/exam/fee notices), batched AI extraction (`<= 10` emails/call via `POST /api/ai/email-digest-batch`), plain-text sanitization, and zero email-body persistence.
  - Full `EmailReviewItem` queue (`Accept` / `Edit` / `Dismiss` with undo via `acceptEmailItem` and `dismissEmailItem`) in `Life → Email` and top preview in `Today`, plus `"Paste Email Text"` fallback and token-expiry / college Workspace-blocked banner.
- **S5b — Money, Recurring Dues, Mess Realism & Campus Maps (`src/lib/payments.ts`, `src/lib/mess.ts`, `src/lib/dates.ts`, `src/actions/queries.ts`, `src/actions/registry.ts`, `src/components/LifeView.tsx`, `src/components/GymMessView.tsx`, `src/components/TodayView.tsx`, `src/components/TimetableView.tsx`, `src/components/DayDetailSheet.tsx`)**:
  - **Payments & Bank Alerts**: Local deterministic Indian bank/UPI regex parser first (`HDFC`, `SBI`, `ICICI`, `Axis`, `Kotak`, `Paytm`, `GPay`, `PhonePe`) with AI fallback only on regex miss; `paymentReviewQueue` (`acceptTransaction` / `dismissTransaction` with undo, merchant category memory, duplicate warning, never auto-posted); exact monthly budget cycle + per-category budgets + over-budget banner + CSV export; recurring dues with `Mark Paid` date rollover, `.ics` download when Calendar Writes are OFF, and Due-Soon chip on Today.
  - **Mess Realism**: 1–4 week rotating menu (`cycleWeeks`, `cycleStartDate`), dietary filter (`all`/`veg`/`eggetarian`/`non_veg`), favorite dishes (`★`), per-meal Skip/Unskip (`skipMeal`), Photo/PDF import review sheet (`parseMessImportDraft` / `mergeMessImportRowsIntoSchedule`, never auto-saves, flags low-confidence rows), and Today's Mess card with next-meal countdown.
  - **Campus Maps Prefix**: `profile.campusMapsPrefix` wired into `buildMapsUrl(query, { campusPrefix })` across Today, Timetable, and DayDetailSheet.
  - **Typed Actions & Queries**: Added `acceptEmailItem`, `dismissEmailItem`, `acceptTransaction`, `dismissTransaction` (46 total actions) and `queryNewEmails`, `queryMealsToday`, `queryBudgetStatus` (16 total read-only queries).

### Checkpoint S5a + S5b Green Gate Evidence
- `npm run lint` (`tsc --noEmit`): **PASS (0 errors)**
- `npm run build` (`vite build`): **PASS**
- `npm test`: **PASS (179/179 tests across 42 suites, 0 failures)** — includes `s5EmailMoneyMess.test.ts` and updated `actions.test.ts` covering all 46 actions and 16 queries.
- Dev server verified running cleanly on port `3000`.

### UNVERIFIED-NEEDS-DEVICE / NEEDS-USER
- Live Gmail OAuth pull against personal or college Workspace inbox (requires Google Cloud Gmail API enabled and OAuth consent screen in Production so refresh tokens do not expire weekly; Workspace admin policies may still block Gmail API, in which case `"Paste Email Text"` fallback handles extraction).
- Live Gemini AI extraction on real college emails, non-standard bank alerts, and real hostel mess menu photos (requires `GEMINI_API_KEY` set on server).

---

## STEP 0 — S5 Evidence & Settings Note (GREEN, Commit `6726062`)
- **Status**: GREEN — Added Settings & Email account-scope note (Gmail reads only the signed-in Google account, with paste/forward fallback), fixed `LifeView`/`TodayView` email review queue pending-status filter caught by Playwright, verified `tsc --noEmit` (0 errors), `npm test` (179/179 pass), Firestore rules tests (6/6 pass + ESLint 0 errors), `vite build` (initial JS `219.8 KB` gzipped / `238.8 KB` total eager), key-leak grep (0 leaks), and all 7 Playwright iPhone (`390x844`) S5 flows (`overflowX: false`, 0 console errors).

---

## Stage S6a — Extras Part 1 (X1–X6) (GREEN)

### Delivered
- **X1. Plan My Day / Week (`src/lib/studyPlanner.ts`, `src/components/StudyPlannerModal.tsx`, `src/components/TodayView.tsx`, `src/components/TasksView.tsx`, `src/components/SemesterCalendarView.tsx`, `src/components/DayDetailSheet.tsx`)**: Deterministic free-gap finder (`>= 45m` after class walk buffers, outside non-skipped meals, around gym slot, within configurable wake/sleep hours, midnight-safe), priority-ranked task allocation (low `45m`, medium `90m`, high up to `120m` split `<= 90m` with `10m` break), Accept/Skip/Shuffle/Re-plan preserving accepted blocks, stored in `studyBlocks`, shown on Today & Calendar layers, flag-gated Cadence calendar writes (OFF by default).
- **X2. Focus Sessions (`src/lib/focusSessions.ts`, `src/components/FocusSessionModal.tsx`, `src/components/TasksView.tsx`)**: End-timestamp timer (`25/5`, `50/10`, custom), Wake Lock with unmount cleanup, Web Audio chime, explicit iOS locked-screen audio note, logged in `focusSessions`, estimate-vs-actual, zero-dependency SVG/CSS weekly study chart by course, effort-change suggestion strictly after `>= 3` consistent sessions.
- **X3. Exam Prep Mode (`src/lib/examPrep.ts`, `src/components/ExamPrepPanel.tsx`, `src/components/TimetableView.tsx`, `server.ts`)**: Per-exam topic checklist (done + low/medium/high confidence), countdown, progress %, deterministic backward revision schedule (first pass, final review pass in last 2–3 days, weak-topic repeats, explicit no-gap fallback), plus optional pasted-syllabus extraction via 1 cached AI call (`POST /api/ai/syllabus-topics`, Firestore daily cap, strict Zod schema, review sheet before saving).
- **X4. Grades Tracker (`src/lib/grades.ts`, `src/components/GradesTrackerPanel.tsx`, `src/components/TimetableView.tsx`, `src/components/LifeView.tsx`)**: Per-course weighted components, standing, `"what do I need on the final"` (`achievable`/`guaranteed`/`impossible`), weight `!= 100%` warning, optional CGPA estimator, editable Settings grade scale (default 10-point) with `"Assumed scale - edit"` notice until confirmed.
- **X5. Personal Recurring Reminders (`src/lib/personalReminders.ts`, `src/components/PersonalRemindersPanel.tsx`, `src/components/LifeView.tsx`, `src/components/TodayView.tsx`, `src/components/SemesterCalendarView.tsx`, `src/components/DayDetailSheet.tsx`)**: `daily`, `weekdays`, `specific_weekdays`, `every_n_days`, `monthly_day` (month-end & leap-year safe), Complete & Snooze, Today & Calendar layers, in-app banners only notice, `.ics` download when Calendar Writes flag is OFF.
- **X6. Course Contacts (`src/lib/courseContacts.ts`, `src/components/CourseContactsPanel.tsx`, `src/components/TimetableView.tsx`, `src/components/TodayView.tsx`)**: Professor name/email/phone, office hours (day/time/room), 1-tap RFC-6068 `mailto:` draft with editable `[CODE]` subject template and header-injection guard, `"Office hours today"` chip on Today & Contacts, `"Open in Maps"` for office room using `campusMapsPrefix`.
- **Common S6a Controls & Plumbing (`src/lib/featureFlags.ts`, `src/actions/*`, `src/voice/*`, `src/services/store.tsx`)**: Feature flags (X1–X6 ON by default, `lectureRecapEnabled: false`, `whiteboardPhotosEnabled: false`, `googleCalendarWritesEnabled: false`), Settings toggles + Wake/Sleep hours + editable Grade Scale, JSON backup round-trip & `deleteAllUserData` coverage, +11 undoable actions (57 total, deletes `confirm`-gated), +6 read-only queries (22 total), 24 voice fixtures (4 per feature), and lazy-loaded UI chunks (`store.tsx` decoupled from `../actions` barrel to keep `queries.ts` out of eager boot).

### Stage S6a Green Gate Evidence
- `npx tsc --noEmit`: **PASS (0 errors)**
- `npm test`: **PASS (202/202 tests across 49 suites, 0 failures)** — includes `s6aExtras.test.ts` (X1–X6 unit tests, backup round-trip, flags, voice token cap, 24 voice fixtures) and updated `actions.test.ts` (57 actions + 22 queries).
- `npx eslint firestore.rules` & Firestore Emulator `npm run test:rules`: **PASS (0 ESLint errors, 6/6 rules tests)**
- `npm run build` (`vite build`): **PASS (1.34s)** — Initial eager JS gzipped (**before S6a**: `238.8 KB` total eager / `219.8 KB` `index+vendor-react`; **after S6a**: **`243.16 KB`** total eager / `226.06 KB` `index+vendor-react`, strictly `<= 250 KB` gzipped). Lazy S6a chunks: `StudyPlannerModal` `3.13 kB`, `FocusSessionModal` `5.13 kB`, `ExamPrepPanel` `5.82 kB`, `GradesTrackerPanel` `3.28 kB`, `PersonalRemindersPanel` `2.95 kB`, `CourseContactsPanel` `2.73 kB`.
- Key-leak grep (`src index.html server.ts`): **PASS (`NO_SECRET_MATCHES`)**
- Playwright iPhone viewport (`390×844`, `Asia/Kolkata`): **PASS (8/8 flows, `overflowX: false`, `consoleErrors: []`, `pageErrors: []`)** — X1 Plan My Day/Week (accept + re-plan stability), X2 Focus Sessions (iOS audio note + log + SVG weekly chart), X3 Exam Prep (manual topic + mocked `/api/ai/syllabus-topics` review sheet + 7 backward revision sessions), X4 Grades Tracker (`Assumed scale - edit` + weight `!= 100%` warning + final-needed + Settings `Confirm Scale` clearing notice), X5 Personal Reminders (in-app notice + create/snooze/complete + `.ics`), X6 Course Contacts (`mailto:`, `Open in Maps`, `Office hours today` chip), Settings S6 controls.
- **Status**: S6a GREEN (`b26a9df`, X1–X6 complete).

---

## Stage S6b Pre-Fixes (F1–F5) (GREEN)

### Delivered & Committed
- **F1 (`f4dbfb2`) — Bundle Trim**: Decoupled `src/services/store.tsx` and `src/components/TodayView.tsx` from eager runtime imports of `actions/registry`, `zod`-dependent helpers (`emailDigest`, `payments`, `mess`, `healthWebhook`), and `googleWorkspace` (`src/lib/todayLightHelpers.ts`). Initial eager JS gzipped dropped from **`243.16 KB`** to **`195.06 KB`** (`195.12 KB` after F4/F5, well under `<= 225 KB` target).
- **F2 (`f0988ae`) — Voice Overwrite Safety**: Audited all voice-safe actions; added `computeVoiceOverwriteDiffs` & `OVERWRITE_GUARDED_VOICE_ACTIONS` in `src/voice/executor.ts` covering all 7 overwrite-capable save actions (`payment.save`, `workoutLog.save`, `academicEvent.save`, `dailyMetric.save`, `task.save`, `course.updateContact`, `courseGrade.save`) plus `src/components/VoiceConfirmCard.tsx` (1-tap old → new diff card). Creating new items or filling previously empty/null fields runs directly; updating requires unique entity resolution (disambiguates if ambiguous, rejects unknown); replacing any existing non-empty value requires 1-tap confirmation showing old and new values. Verified with 10 fixtures in `src/lib/__tests__/s6bF2VoiceSafety.test.ts` + updated S6a fixture 23.
- **F3 (`a5e0a87`) — Backup**: Added `"backup:zip"` npm script (`git archive --format=zip -o cadence-backup.zip HEAD`) to `package.json` and updated `ROLLBACK.md`.
- **F4 (`b6abd2d`) — Today Timeline Polish**: Added `annotateTimelineTemporalStatus` in `src/lib/timeline.ts` and updated `src/components/TodayView.tsx` to dim past items (`opacity-55`), highlight ongoing/next item (`border-l-4`), and render a `"Now / Next"` marker while preserving exact chronological order. Verified via `src/lib/__tests__/s6bF4TodayPolish.test.ts` and Playwright at `390×844`.
- **F5 (`03a29bb`) — Published-URL Readiness**: Added `src/lib/deploymentCheck.ts`, non-secret `GET /api/deployment-check` in `server.ts`, lazy-loaded `src/components/DeploymentCheckCard.tsx` (`2.70 KB` gz) in `LifeView → Settings` (displaying strictly boolean env flags for `GEMINI_API_KEY`, `SHORTCUT_SECRET`, `ALLOWED_USER_EMAIL`, `ALLOWED_USER_UID`, `AI_DAILY_CALL_CAP`, server Firestore reachability, `window.location.origin`, iframe detection + published-URL sign-in note, and Publish checklist), and `src/lib/__tests__/s6bF5DeploymentCheck.test.ts`.

### Pre-Fixes F1–F5 Green Gate Evidence
- `npx tsc --noEmit`: **PASS (0 errors)**
- `npm test`: **PASS (218/218 tests across 52 suites, 0 failures)**
- Firestore Rules (`firebase emulators:exec --only firestore "npm run test:rules"` + `npx eslint firestore.rules`): **PASS (6/6 rules tests, 0 ESLint errors)**
- `vite build`: **PASS (`195.12 KB` eager JS gzipped, down from `243.16 KB`; `DeploymentCheckCard` lazy `2.70 KB` gz)**
- Key-leak grep (`src dist`): **PASS (0 matches)**
- Playwright iPhone viewport (`390×844`, `Asia/Kolkata`): **PASS** — F4 Today timeline (`8` items in exact order, past dimmed `opacity: 0.55`, active/next `4px` accent border, `Now / Next` marker visible, `overflow: 0`) & F5 Settings Deployment Check (`HTTP 200`, all 5 env flags strictly booleans, origin/iframe note + Publish checklist rendered, `overflow: 0`, `0` console errors).

---

## Stage S6b — Extras Part 2 (X10, Customization Pack, X9, X8, X7) (GREEN)

### Delivered
- **X10. Google Drive Backup (`src/lib/driveBackup.ts`, `src/services/driveBackupClient.ts`, `src/components/DriveBackupPanel.tsx`, `src/services/firebase.ts`)**: Provisioned `https://www.googleapis.com/auth/drive.file` (app-created files only, zero broader Drive access); Settings panel (`driveBackupEnabled: true`) with Backup Now, 24h auto-backup on open, max-14 retention pruning, local JSON download/upload, restore preview with `"Keep newer"` and `"Replace all"` strategies, secret/token key stripping, and default-OFF `"Include whiteboard photos"` toggle.
- **Customization Pack (`src/lib/uiPrefs.ts`, `src/lib/priority.ts`, `src/lib/globalSearch.ts`, `src/lib/quickAdd.ts`, `src/components/CustomizationPanel.tsx`, `src/components/GlobalSearchModal.tsx`, `src/index.css`)**: Single Firestore doc `users/{uid}/settings/uiPrefs` (`customizationPackEnabled: true`), 6 AA-verified accents (light & dark), text size (`small`/`default`/`large`), density (`comfortable`/`compact`), 12h/24h & Monday/Sunday week-start, per-course color/icon, reorder/hide Today cards, default Timetable view & layer visibility, Priority presets (`Balanced` 50/30/20, `Deadline-heavy` 65/20/15, `Grade-heavy` 35/50/15 with synchronized `"Why"` math), local global search + recent searches, local quick-add via `resolveRelativeDateExpression` (`Cmd/Ctrl+K` + mobile 44px button), and Reset to defaults.
- **X9. Bill Splitting (`src/lib/billSplits.ts`, `src/components/BillSplittingPanel.tsx`)**: People, expenses, exact integer-paise math across Equal / Exact / Percentage / Shares splits, minimal settle-up transfer graph, optional link to Payments (`payments`), CSV export, and `en-IN` rupee formatting (`billSplittingEnabled: true`).
- **X8. Whiteboard / Note Photos (`src/lib/whiteboardNotes.ts`, `src/components/WhiteboardPhotosPanel.tsx`, `server.ts`)**: Default-OFF (`whiteboardPhotosEnabled: false`), `~1600px` image compression, optional content-hash cached AI extraction (`POST /api/ai/whiteboard-extract`) with Firestore daily cap, strict JSON schema & review sheet before saving, 8 MB storage meter, individual delete, and backup image exclusion unless checked.
- **X7. Lecture Recap (`src/lib/lectureRecap.ts`, `src/components/LectureRecapPanel.tsx`, `server.ts`)**: Default-OFF (`lectureRecapEnabled: false`), strict 30:00 (`1800s`) audio cap, ONE content-hash cached AI call (`POST /api/ai/lecture-recap`) with Firestore daily cap and strict JSON schema, review sheet before creating any task, automatic audio deletion after processing unless `"Keep audio"` is checked, and persistent college recording policy notice.
- **Action Layer, Voice, Backup & Safety**: +11 undoable actions (`68` total actions = `52` voice-exposed actions [`37` voice-safe, `7` overwrite-confirm saves, `8` 1-tap confirm deletes/resets] + `16` blocked from voice) + 5 read-only queries (`27` total queries), totaling **`79` voice tools** (`52` exposed actions + `27` queries, strictly under 3,000-token context cap), 20 S6b voice fixtures (4 per feature), full JSON backup round-trip & Delete All Data coverage, and defensive `subtasksById || {}` normalization in `TasksView.tsx` for legacy/restored tasks.

### Stage S6b Green Gate Evidence
- `npx tsc --noEmit`: **PASS (0 errors)**
- `npm test`: **PASS (243/243 tests across 58 suites, 0 failures)**
- Firestore Rules (`PATH="/tmp/jre/bin:$PATH" firebase emulators:exec --only firestore "npm run test:rules"` + `npx eslint firestore.rules`): **PASS (6/6 rules tests, 0 ESLint errors)**
- `npm run build` (`vite build`): **PASS (1.27s)** — Initial eager JS gzipped: **`200.84 KB`** (before F1: `243.16 KB`; after F1: `195.06 KB`; after S6b: `200.84 KB`, strictly `<= 250 KB`). All 6 S6b UI panels lazy-loaded (`DriveBackupPanel` `4.19 KB`, `CustomizationPanel` `3.19 KB`, `GlobalSearchModal` `6.04 KB`, `BillSplittingPanel` `4.29 KB`, `WhiteboardPhotosPanel` `4.19 KB`, `LectureRecapPanel` `4.57 KB` gz).
- Key-leak grep (`src dist`): **PASS (0 leaked server secrets or OAuth tokens)**
- Playwright iPhone viewport (`390×844`, `Asia/Kolkata`): **PASS (5/5 S6b flows, `scrollWidth === 390` / 0 overflow, `0` console errors, `0` page errors)** — X10 Drive Backup (default-OFF include-images, restore preview with Keep newer / Replace all), Customization Pack (accent/priority/density live DOM updates, Local Search, Quick-Add preview & save, Reset to defaults), X9 Bill Splitting (add person, ₹450 equal split → ₹225 transfer, settle up, CSV export), X8 Whiteboard Photos (default-OFF flag check, enable, 8 MB meter, upload + mocked AI review sheet + save + delete), X7 Lecture Recap (default-OFF flag check, recording policy notice, keep-audio default OFF, mocked AI review sheet before task save, `"Audio deleted"` indicator, delete).
- **Status**: S6b GREEN (`685c2ae` + Playwright hardening & docs commit).

---

## Stage S7 — Background Alerts (S7-lite: No Google Cloud Console Required) (GREEN)

### Pre-Fixes P1–P3 (Commit `a1c66ee`)
- **P1 — Deterministic Voice Tool Subsetting (`src/voice/intentRouter.ts`, `src/lib/__tests__/s7PreFixes.test.ts`)**:
  - Measured full 79-tool declaration set (`52` voice-exposed actions + `27` queries): **`7,413` estimated tokens** (`29,651` chars).
  - Implemented deterministic local intent router selecting **8–15** relevant tools per utterance (transcript keywords + active screen + always-on core set `navigateTo`, `queryTodaySchedule`, `queryPendingTasks`, `queryNextClass`, `undo`) with a single automatic full-set fallback retry if the first model response indicates a missing tool or low confidence.
  - Measured routed declaration payload across all 16 voice fixture categories: **avg `1,258` tokens, max `1,374` tokens** (**83% reduction**, strictly `<= 1,500` tokens/request). All 40+ existing voice fixtures pass.
- **P2 — Voice Exposure Heading Arithmetic (`WORKLOG.md`)**: Fixed to `68` total actions = `52` voice-exposed (`37` voice-safe + `7` overwrite-confirm saves + `8` 1-tap confirm deletes/resets) + `16` blocked from voice; `52 + 27` queries = **`79` voice tools**.
- **P3 — Authoritative Backup Notice (`ROLLBACK.md`)**: Documented that the AI Studio GitHub export is the authoritative long-term backup since container snapshot reloads strip `.git`.

### S7-lite Architecture (Builds on `1d9b1a9`, `3f0ada1`, `d5f745c`; finalized in S7-lite commit)
- **Skipped & Cleanly Removed (Zero Half-Wired Code)**:
  - Removed server-side Google OAuth routes (`/api/google/oauth/start`, `/api/google/oauth/callback`), HMAC OAuth state signing, Gmail/Classroom background polling, `src/lib/tokenCrypto.ts`, `TOKEN_ENCRYPTION_KEY`, `serverOnly/{uid}/docs/googleTokens`, `serverOnly/{uid}/docs/backgroundQueue`, and Cloud Scheduler instructions. `GOOGLE_OAUTH_CLIENT_ID="unused"` and `GOOGLE_OAUTH_CLIENT_SECRET="unused"` are ignored.
- **Kept & Built — Cron Tick & 48h Reminder Plan (`server.ts`, `src/lib/backgroundAlertsEngine.ts`, `src/lib/reminderPlan.ts`, `src/lib/serverFirestoreStore.ts`, `src/App.tsx`)**:
  - `GET/POST /api/cron/tick` enforces constant-time `X-Cron-Secret`, `BACKGROUND_ALERTS=on` switch, and user kill switch (`prefs.enabled: false` default OFF).
  - 48-hour deterministic reminder plan stored in `serverOnly/{uid}/docs/reminderPlan` (strictly client-denied by `firestore.rules` Test #7), rebuilt lazily (`import('./lib/reminderPlan')`, 0 KB eager cost) on data changes and nightly local-date rollover when enabled. Covers 7 Cadence-originated kinds: `class` (walk+lead, skipping holidays/exam weeks), `meal` (skipping off-dates/skips), `task` (due-soon + 8 PM homework nudge), `reminder` (personal recurring), `study_block`, `gym`, and `exam` (24h & 3h countdown).
  - Enforces overnight-safe quiet hours, per-kind toggles, daily push cap (default `30`), 5-min per-kind burst grouping, dedupe/idempotency, dry-run (`POST /api/cron/dry-run`) + Settings `"Preview upcoming alerts"`, and **≤ 3 Firestore reads per tick** (budget `<= 5`).
- **Explicit Server-to-Firestore Auth Diagnostics (`src/lib/serverFirestoreStore.ts`, `src/lib/deploymentCheck.ts`, `src/components/DeploymentCheckCard.tsx`)**:
  - Authenticates in strict order: (1) `FIREBASE_SERVICE_ACCOUNT_JSON` / `GOOGLE_APPLICATION_CREDENTIALS` (RS256 JWT → OAuth2 access token) → (2) Cloud Run ADC metadata server (`http://metadata.google.internal/...`).
  - `diagnoseAuth()` actively probes Firestore REST and surfaces exact status (`service_account_json`, `service_account_file`, `adc_metadata`, `missing`, or HTTP `401`/`403` IAM error) in `DeploymentCheckCard` and returns explicit `503` on `/api/cron/tick` — never fails silently.
- **Standard Web Push & Lazy Settings UI (`web-push@3.6.7`, `public/sw-push.js`, `src/lib/webPushServer.ts`, `src/lib/webPushClient.ts`, `src/components/NotificationsSettingsPanel.tsx`)**:
  - **New Dependency Justification**: Exact-pinned **`web-push@3.6.7`** (published `2024-01-16`, >2 years old, well above the 14-day rule; `0` advisories in `bun audit`; paired with `@types/web-push`). Required for RFC 8291/8292 VAPID encryption and Apple/FCM push delivery without third-party push SaaS.
  - Workbox `generateSW` imports `/sw-push.js` (`push` + `notificationclick` with `tag` dedupe, `renotify: false`, safe same-origin `deepLink`). Per-device subscriptions stored in `serverOnly/{uid}/docs/pushSubscriptions` with automatic `404`/`410` pruning.
  - `NotificationsSettingsPanel` (lazy `5.88 KB` gz) documents clearly what background alerts cover (7 Cadence reminder kinds) and what they do NOT (new Gmail & Classroom assignments → use native iPhone Mail/Gmail & Classroom apps; Cadence shows `"New since last open"` markers and digest when opened). Includes iOS Home Screen install banner, default-OFF master switch, tap-gated `"Enable notifications"`, `"Send test push"`, `"Unsubscribe this device"`, per-kind toggles, quiet hours, daily cap, `"Preview upcoming alerts"`, and 50-entry `"Alerts activity"` log.
- **S7-lite Setup Guide (`docs/BACKGROUND_ALERTS_SETUP.md`)**:
  - Replaces Cloud Scheduler with two free options: **(Option A)** free external cron service (`POST /api/cron/tick` every 5 min with `X-Cron-Secret`) step-by-step, and **(Option B)** scheduled GitHub Actions workflow (noting timing is best-effort) using repository secrets, reminding the user to check each service's current limits. Includes exact Firestore cron auth fix steps, `< 1 min` kill switch, and installed iPhone Home Screen Web Push confirmation steps.

### Stage S7-lite Green Gate Evidence
- `npx tsc --noEmit`: **PASS (0 errors)**
- `npm test`: **PASS (260/260 tests across 61 suites, 0 failures)** — includes `s7PreFixes.test.ts`, `s7aBackgroundAlerts.test.ts` (7 S7-lite tests), `s7bWebPush.test.ts` (6 tests), and `s6bF5DeploymentCheck.test.ts` (3 S7-lite tests).
- Firestore Rules (`PATH="/tmp/jre/bin:$PATH" npx firebase emulators:exec --only firestore "npm run test:rules"` + `npx eslint firestore.rules`): **PASS (7/7 rules tests including `/serverOnly/**` client denial, 0 ESLint errors; deployed via `deploy_firebase`)**.
- `npm run build` (`vite build`): **PASS (1.22s)** — Initial eager JS gzipped: **`201.70 KB`** (before S7: `200.84 KB` → `+0.86 KB`, strictly `<= 225 KB`). Lazy chunks: `NotificationsSettingsPanel` `5.88 KB` gz, `DeploymentCheckCard` `3.75 KB` gz, `reminderPlan` `2.38 KB` gz; `dist/sw.js` line 72 verified containing `importScripts("/sw-push.js")`.
- Key-leak & OAuth-leftover grep (`src dist server.ts`): **PASS (0 leaked server secrets, 0 `VAPID_PRIVATE_KEY`, 0 `CRON_SECRET` values, 0 `FIREBASE_SERVICE_ACCOUNT_JSON` values, 0 `web-push` in `dist/`, 0 `/api/google/oauth`, 0 `tokenCrypto`, 0 `googleTokens`)**.
- Playwright iPhone viewport (`390×844`, `Asia/Kolkata`): **PASS (`scrollWidth: 390`, `0` console/page errors)** — verified default-OFF master toggle, zero Google OAuth / email-poll / Classroom-poll controls, native apps + `"New since last open"` note, Cron Firestore Auth status box in Deployment Check, mocked `Notification`/`PushManager` subscribe → Send test push → activity log → unsubscribe, and iOS Safari not-installed Home Screen banner.
- **Status**: S7-lite GREEN. Stopping here and awaiting `"continue"`.

---

## Stage S8b & S8c — Performance (DEF-06), Accessibility & E2E Polish (DEF-09), Documentation (GREEN)

### Delivered
- **S8b Performance (`DEF-06`)**:
  - **Cached Formatters (`src/lib/dates.ts`)**: Added bounded module-level `Intl.DateTimeFormat` caches for `getLocalDateParts` and `formatUtcForDisplay`, plus cached `Intl.NumberFormat` instances for `formatInr`.
  - **O(N + D) Calendar Pre-Indexing (`src/lib/semesterCalendar.ts`, `src/lib/calendarViewHelpers.ts`, `src/components/SemesterCalendarView.tsx`)**: Added `computeDayWorkloadFromBuckets`, `buildDayWorkloadMap`, `indexTasksByDateLocal`, `indexAcademicEventsByDateLocal`, and `indexGoogleEventsByDateLocal` so Month and Semester views compute workloads and cell lookups in $O(T + E + G + D)$, plus `content-visibility: auto` (`containIntrinsicSize: auto 280px`) on Semester overview month cards.
  - **Debounced Storage (`src/lib/debouncedStorage.ts`, `src/services/store.tsx`)**: Deferred `JSON.stringify` and `localStorage.setItem` on snapshot updates (`300 ms` debounce) with immediate synchronous flush on `visibilitychange` (`hidden`), `pagehide`, `beforeunload`, and unmount (plus `.cancel()` in `deleteAllUserData`).
- **S8c Accessibility, Touch Targets & E2E Polish (`DEF-09`)**:
  - Upgraded interactive controls in `PWAHelpers.tsx`, `SemesterCalendarView.tsx`, `GymMessView.tsx`, `TasksView.tsx`, and `DailyHabitsPanel.tsx` to `min-h-[44px]`.
  - Added `aria-label`s to Gym/Mess `type="time"` inputs, fixed WCAG AA contrast on Today past timeline items (`TodayView.tsx`), Tasks Focus/completed items (`TasksView.tsx`), and Habit 7-day cells (`DailyHabitsPanel.tsx`), and enforced `16px` mobile input font-size under `@media (max-width: 767px)` in `src/index.css` to prevent iOS Safari focus auto-zoom.
- **Documentation & Wrap-up**: Added `README.md` and `MANUAL_TEST_IPHONE.md`, verified `.env.example`, and updated `AUDIT.md`, `WORKLOG.md`, and `ROLLBACK.md`.

### Stage S8b & S8c Green Gate Evidence
- `npx tsc --noEmit`: **PASS (0 errors)**
- `npm test`: **PASS (275/275 tests across 67 suites, 0 failures)** — includes `s8AuditHardening.test.ts` Fix 6 (`debouncedStorage` coalescing/flush/cancel + 500-task/180-day $O(N+D)$ parity & speed check).
- `npx eslint firestore.rules`: **PASS (0 errors)** *(Note: `npm run test:rules` requires Firebase CLI / Firestore Emulator, not installed in this local environment.)*
- `npm run build`: **PASS (0.90s)** — `index` `67.01 KB` gz + `vendor-react` `65.73 KB` gz + `vendor-icons` `9.95 KB` gz (`142.69 KB` eager JS gz).
- **Playwright (390×844, 4× CPU, Fast 4G)**: Cold Today `2122 ms`, Warm Today `832 ms` (`FCP 832 ms`), Month View (500 tasks) `997 ms`, Semester Overview (500 tasks / 180d) `167 ms`.
- **Playwright E2E & `axe-core` (Light & Dark across all 5 tabs)**: **0** serious/critical violations, **0** `smallInputs` (`< 16px`), **0** horizontal overflow (`overflowX: false`), **0** console/page errors.
- **Mobile Lighthouse (`vite preview`)**: Performance **100** (`FCP 1280 ms`, `LCP 1280 ms`, `TBT 91 ms`, `CLS 0.002`), Accessibility **95**, Best Practices **100**, SEO **91**.



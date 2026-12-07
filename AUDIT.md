# Cadence — Stage S8a Final Audit, Traceability Matrix & Defect Hunt

**Audit Baseline Commit:** `6616ad6` (snapshot of accepted Stage S7-lite commit `58e7739`)  
**Audit Date:** 2026-12-05  
**Scope:** Strictly read-only audit & defect hunt across Cadence codebase (`src/`, `server.ts`, `firestore.rules`, `public/`, `vite.config.ts`, `docs/`). Feature freeze is active — no new features, screens, packages, or settings.

---

## 1. Complete Requirement Traceability Matrix

Status Legend:
- **`MET`** — Implemented and verified by automated unit/integration/rules/Playwright tests.
- **`PARTIAL`** — Core logic exists, but an integration gap, edge case, or missing runtime wiring was found (see Section 3 Defects).
- **`MISSING`** — Not implemented or unwired end-to-end.
- **`LIMITED-BY-PLATFORM`** — Constrained by iOS Safari / Apple / Google Workspace platform policies or unavailable Google Cloud Console access (see Section 2).
- **`UNVERIFIED-NEEDS-DEVICE`** — Code & mocked tests pass, but real-world verification requires physical iPhone, live Gemini API, or live Google/Cloud Run environment.

| # | Requirement Area | Status | Key Implementation Files | Proving Tests |
|---|---|---|---|---|
| 1 | **Today Dashboard & Now/Next Timeline** (zero-tap Today, dimmed past, highlighted active/next, Tomorrow view, recovery/mess/habits/deadlines/office-hours cards) | `MET` (real iPhone perf `UNVERIFIED-NEEDS-DEVICE`) | `src/components/TodayView.tsx`, `src/lib/timeline.ts`, `src/lib/todayLightHelpers.ts`, `src/lib/priority.ts` | `s6bF4TodayPolish.test.ts` (3 tests), `viewSmoke.test.tsx` (`renders TodayView cleanly`), `cadence.test.ts` |
| 2 | **Timetable (Weekly Grid) & Attendance** (weekly classes, walk time, 1-tap attendance + undo, 75% threshold, safe-bunk / classes-needed math, Working-Saturday swaps) | `PARTIAL` (see `DEF-05`: out-of-term logs counted against in-term occurrences) | `src/components/TimetableView.tsx`, `src/lib/attendance.ts`, `src/lib/semesterCalendar.ts` | `cadence.test.ts`, `semesterCalendar.test.ts` (`A11: Working-Saturday...`), `actions.test.ts` (`attendance.setStatus`) |
| 3 | **Semester Calendar (Month & Semester Wall View + Academic Calendar Import + Day Detail Sheet)** (multi-day breaks/exam weeks, day-order swaps, intensity bar, crunch-week detection, `.ics` export, print CSS) | `PARTIAL` (see `DEF-06`: O(D×T) `computeDayWorkload` per cell causes heavy render on 500-task fixture) | `src/components/SemesterCalendarView.tsx`, `src/components/DayDetailSheet.tsx`, `src/components/AcademicCalendarImportModal.tsx`, `src/lib/semesterCalendar.ts`, `src/lib/academicImport.ts`, `src/lib/calendarViewHelpers.ts`, `src/lib/ics.ts` | `semesterCalendar.test.ts` (16 tests), `academicImport.test.ts`, `calendarViewHelpers.test.ts`, `viewSmoke.test.tsx` |
| 4 | **Tasks, Priority Engine & Google Classroom (Read-Only)** (1-tap complete + undo, balanced/deadline/grade priority presets with "Why" math, subtasks, AI split-task, Classroom read-only 15-min TTL sync) | `MET` (live Classroom sync `UNVERIFIED-NEEDS-DEVICE`) | `src/components/TasksView.tsx`, `src/lib/priority.ts`, `src/services/googleWorkspace.ts`, `server.ts` (`/api/ai/split-task`) | `cadence.test.ts`, `s6bExtras.test.ts` (priority presets), `googleSync.test.ts`, `viewSmoke.test.tsx` |
| 5 | **Voice-to-Task Capture** (review sheet before save, course linking & ambiguity chips, relative-date resolution in code, later-today reminder, typed fallback, Share Sheet `/api/ai/extract`, 90s cap & raw audio deletion, IndexedDB offline queue, single multimodal Gemini call) | `MET` (iOS Safari `audio/mp4` & live Gemini `UNVERIFIED-NEEDS-DEVICE`) | `src/components/VoiceCaptureSheet.tsx`, `src/lib/voiceReview.ts`, `src/lib/voiceAudio.ts`, `src/lib/voiceExtraction.ts`, `src/lib/audioQueue.ts`, `server.ts` (`/api/ai/voice-task`, `/api/ai/extract`) | `s2VoiceAndQuota.test.ts` (all 9 checklist tests), `cadence.test.ts` |
| 6 | **Typed Action Layer & 20-Item Undo Stack** (68 typed actions, 27 read-only queries, runtime validation, LIFO/FIFO 20-item undo) | `MET` | `src/actions/types.ts`, `src/actions/registry.ts`, `src/actions/queries.ts`, `src/actions/undoStack.ts`, `src/services/store.tsx` | `actions.test.ts` (43 tests covering all 68 actions + 27 queries + 20-item stack) |
| 7 | **Voice Command Assistant** (52 voice-exposed actions, 27 queries, deterministic intent router `<= 1,500` tokens + 1 retry, entity resolver with ambiguity chips, `VoiceConfirmCard` overwrite/delete confirm, Answer Cards, Command History + latency stats) | `PARTIAL` — **CRITICAL GAP (`DEF-01`)**: Core engine (`src/voice/*`, `VoiceConfirmCard.tsx`, `store.commandHistory`) is built & unit-tested, **but `/api/ai/voice-command` and the in-app Voice Command UI mode were never wired into `server.ts` or `VoiceCaptureSheet.tsx`!** | `src/voice/declarations.ts`, `src/voice/entityResolver.ts`, `src/voice/executor.ts`, `src/voice/answerCards.ts`, `src/voice/intentRouter.ts`, `src/components/VoiceConfirmCard.tsx` | `voiceCommandEngine.test.ts` (18 tests), `s6aExtras.test.ts` (24 voice fixtures), `s6bF2VoiceSafety.test.ts` (11 tests), `s6bExtras.test.ts` (20 voice fixtures), `s7PreFixes.test.ts` (3 tests) |
| 8 | **Gym Planner, Workout Logging & Rest Timer** (50 original exercises, 4 split presets, equipment filter/swaps, ISO-week rotation, recovery-aware scaling, multi-session `{dateLocal}_{sessionIndex}`, kg/lb, PRs, end-timestamp rest timer, Wake Lock, Web Audio chime) | `MET` (iOS locked-screen chime `LIMITED-BY-PLATFORM`; real Wake Lock `UNVERIFIED-NEEDS-DEVICE`) | `src/data/exercises.ts`, `src/lib/gymEngine.ts`, `src/components/GymMessView.tsx` | `gymS4a.test.ts` (all S4a tests), `voiceCommandEngine.test.ts` (9 gym voice fixtures) |
| 9 | **Apple Health Webhook, 14-Day Recovery & Screen Time Confirm Sheet** (`POST /api/health` with `X-Shortcut-Secret`, 0 AI quota cost, idempotent per-field merge, 14-day baseline progress, manual Screen Time screenshot confirm sheet) | `MET` (automatic Screen Time `LIMITED-BY-PLATFORM`; iPhone Shortcut automation `UNVERIFIED-NEEDS-DEVICE`) | `src/lib/healthWebhook.ts`, `src/lib/screenTime.ts`, `server.ts`, `src/components/LifeView.tsx`, `src/components/TodayView.tsx` | `healthAndScreenTimeS4b.test.ts`, `s5EmailMoneyMess.test.ts` (14-day progress) |
| 10 | **Read-Only Gmail Digest & Review Queue** (`gmail.readonly`, headers-first, 15-min TTL, newsletter/bulk skip, batched `<= 10` AI extraction, Accept/Edit/Dismiss + undo, Paste Email Text fallback, account-scope note) | `PARTIAL` (see `DEF-04`: `sanitizePlainText` entity-decode order; `/api/ai/email-digest-batch` lacks `withTimeout`; live Gmail OAuth `UNVERIFIED-NEEDS-DEVICE`) | `src/lib/emailDigest.ts`, `src/services/googleWorkspace.ts`, `server.ts`, `src/components/LifeView.tsx`, `src/components/TodayView.tsx` | `s5EmailMoneyMess.test.ts` |
| 11 | **Money, Indian Bank/UPI Alerts, Budget & Recurring Dues** (deterministic regex parser first, AI fallback, review queue with duplicate warning & merchant memory, budget cycle + over-budget bar, CSV export, recurring due rollover + `.ics`) | `PARTIAL` (see `DEF-04` / `DEF-07`: `buildPaymentsCsv` lacks CSV formula-injection guard; `computeBudgetStatus` & `formatInr` don't guard `NaN`; `paymentReviewQueue` missing from JSON backup) | `src/lib/payments.ts`, `src/lib/dates.ts`, `src/components/LifeView.tsx`, `src/components/TodayView.tsx` | `s5EmailMoneyMess.test.ts` |
| 12 | **Hostel Mess Realism** (1–4 week rotating menu, dietary filter, favorite dishes, per-meal skip/unskip, photo/PDF import review sheet, Today countdown) | `MET` (real mess photo OCR `UNVERIFIED-NEEDS-DEVICE`) | `src/lib/mess.ts`, `src/components/GymMessView.tsx`, `src/components/TodayView.tsx` | `s5EmailMoneyMess.test.ts` |
| 13 | **Campus Maps Prefix (`Open in Maps`)** (`profile.campusMapsPrefix` applied across Today, Timetable, DayDetailSheet, Course Contacts) | `MET` (Apple/Google Maps handoff on iOS `UNVERIFIED-NEEDS-DEVICE`) | `src/lib/dates.ts` (`buildMapsUrl`), `src/components/TodayView.tsx`, `src/components/TimetableView.tsx`, `src/components/DayDetailSheet.tsx`, `src/components/CourseContactsPanel.tsx` | `s5EmailMoneyMess.test.ts`, `s6aExtras.test.ts` |
| 14 | **Daily Habits & 8:00 PM In-App Nudge** (in-app banner only, no `Notification.requestPermission`, toggleable in Settings) | `MET` | `src/components/DailyHabitsPanel.tsx`, `src/App.tsx`, `src/components/LifeView.tsx` | `s2VoiceAndQuota.test.ts`, `viewSmoke.test.tsx` |
| 15 | **X1 Plan My Day / Week** (deterministic free gaps `>= 45m`, priority allocation, Accept/Skip/Shuffle/Re-plan preserving accepted blocks) | `MET` | `src/lib/studyPlanner.ts`, `src/components/StudyPlannerModal.tsx` | `s6aExtras.test.ts` |
| 16 | **X2 Focus Sessions** (end-timestamp Pomodoro/custom timer, Wake Lock, chime, iOS locked-screen note, weekly SVG chart, effort suggestion after `>= 3` sessions) | `MET` (iOS locked-screen chime `LIMITED-BY-PLATFORM`) | `src/lib/focusSessions.ts`, `src/components/FocusSessionModal.tsx` | `s6aExtras.test.ts` |
| 17 | **X3 Exam Prep Mode** (per-exam topic checklist, confidence, countdown, deterministic backward revision plan, cached AI pasted-syllabus review sheet) | `MET` | `src/lib/examPrep.ts`, `src/components/ExamPrepPanel.tsx`, `server.ts` (`/api/ai/syllabus-topics`) | `s6aExtras.test.ts` |
| 18 | **X4 Grades Tracker** (weighted components, standing, final-needed calculator, weight `!= 100%` warning, CGPA estimator, editable grade scale with `"Assumed scale - edit"` notice) | `MET` | `src/lib/grades.ts`, `src/components/GradesTrackerPanel.tsx` | `s6aExtras.test.ts` |
| 19 | **X5 Personal Recurring Reminders** (daily/weekdays/specific/every-N/month-end safe, complete/snooze, `.ics` download, in-app notice) | `MET` | `src/lib/personalReminders.ts`, `src/components/PersonalRemindersPanel.tsx` | `s6aExtras.test.ts` |
| 20 | **X6 Course Contacts** (prof email/phone, office hours, RFC-6068 `mailto:` header-injection safe, `"Office hours today"` chip, Maps link) | `MET` | `src/lib/courseContacts.ts`, `src/components/CourseContactsPanel.tsx` | `s6aExtras.test.ts` |
| 21 | **X7 Lecture Recap (Default OFF)** (30:00 cap, 1 cached AI call, review sheet before task save, auto-delete audio unless kept, college policy notice) | `MET` (real long iOS audio recording `UNVERIFIED-NEEDS-DEVICE`) | `src/lib/lectureRecap.ts`, `src/components/LectureRecapPanel.tsx`, `server.ts` (`/api/ai/lecture-recap`) | `s6bExtras.test.ts` |
| 22 | **X8 Whiteboard / Note Photos (Default OFF)** (`~1600px` compression, cached AI extraction review sheet, 8 MB meter, backup exclusion default) | `MET` | `src/lib/whiteboardNotes.ts`, `src/components/WhiteboardPhotosPanel.tsx`, `server.ts` (`/api/ai/whiteboard-extract`) | `s6bExtras.test.ts` |
| 23 | **X9 Bill Splitting** (exact integer-paise math across Equal/Exact/Percentage/Shares, minimal settle-up transfers, Payments link, CSV formula-safe export) | `MET` | `src/lib/billSplits.ts`, `src/components/BillSplittingPanel.tsx` | `s6bExtras.test.ts` |
| 24 | **X10 Google Drive Backup & Local JSON Backup/Restore** (`drive.file` scope, 24h auto-backup, 14-copy retention, secret stripping, Keep newer / Replace all restore) | `PARTIAL` (see `DEF-02`: `importJsonBackup` does not persist restored collections to Firestore when signed in, and misses `paymentReviewQueue`; live Drive OAuth `UNVERIFIED-NEEDS-DEVICE`) | `src/lib/driveBackup.ts`, `src/services/driveBackupClient.ts`, `src/components/DriveBackupPanel.tsx`, `src/services/store.tsx` | `s6bExtras.test.ts` |
| 25 | **Customization Pack, Local Global Search & Quick-Add** (6 AA accents, text size, density, 12h/24h, week start, course color/icon, Today reorder/hide, `Cmd/Ctrl+K`, natural quick-add, Reset to defaults) | `MET` | `src/lib/uiPrefs.ts`, `src/lib/globalSearch.ts`, `src/lib/quickAdd.ts`, `src/components/CustomizationPanel.tsx`, `src/components/GlobalSearchModal.tsx` | `s6bExtras.test.ts` |
| 26 | **Background Alerts & Web Push (S7-lite)** (`POST /api/cron/tick` with `X-Cron-Secret`, `BACKGROUND_ALERTS` switch, default-OFF kill switch, 48h deterministic plan across 7 kinds, quiet hours, daily cap, 5-min grouping, dedupe, dry-run, `<= 3` reads/tick, VAPID Web Push, `/sw-push.js`, Deployment Check Firestore auth diagnostics, free cron setup guide) | `MET` (real iOS 16.4+ Home Screen push & Cloud Run cron credentials `UNVERIFIED-NEEDS-DEVICE`; background Gmail/Classroom polling `LIMITED-BY-PLATFORM` per S7-lite) | `src/lib/backgroundAlertsEngine.ts`, `src/lib/reminderPlan.ts`, `src/lib/serverFirestoreStore.ts`, `src/lib/webPushServer.ts`, `src/lib/webPushClient.ts`, `public/sw-push.js`, `src/components/NotificationsSettingsPanel.tsx`, `src/components/DeploymentCheckCard.tsx`, `docs/BACKGROUND_ALERTS_SETUP.md`, `server.ts` | `s7aBackgroundAlerts.test.ts` (7 tests), `s7bWebPush.test.ts` (6 tests), `s6bF5DeploymentCheck.test.ts` (3 tests), `firestore.rules.test.ts` (Test #7) |
| 27 | **Security, Personal-Use Mode (N1–N3), AI Daily Cap & Delete All Data** (owner Firestore rules, `/serverOnly/**` client-denied, server-only `GEMINI_API_KEY`, atomic Firestore daily AI cap failing closed, Delete All My Data) | `PARTIAL` — **P0 GAP (`DEF-00`)**: `deleteAllUserData` does not delete `/serverOnly/{uid}/docs/*` (`pushSubscriptions`, `alertState`, `reminderPlan`), does not unsubscribe browser `PushManager`, does not clear IndexedDB voice queue or auxiliary `localStorage` keys, does not chunk Firestore batches `> 500`, and omits the Drive backup manual-delete note. | `firestore.rules`, `src/lib/personalAuth.ts`, `src/lib/firestoreAiQuota.ts`, `src/services/store.tsx`, `src/components/LifeView.tsx`, `server.ts` | `firestore.rules.test.ts` (7 tests), `s2VoiceAndQuota.test.ts`, `s6bExtras.test.ts` |
| 28 | **PWA, Offline Shell, Onboarding Wizard & Error Recovery** (Workbox precache + prompt SW update, offline banner & cached views, first-run onboarding wizard, ErrorBoundary) | `PARTIAL` (see `DEF-08`: ErrorBoundary lacks a Safe Mode local-cache reset button for corrupted local preferences; SW update toast buttons are `36px` instead of `44px`) | `vite.config.ts`, `src/components/PWAHelpers.tsx`, `src/components/SetupWizardModal.tsx`, `src/components/ErrorBoundary.tsx` | `viewSmoke.test.tsx`, `s2VoiceAndQuota.test.ts` |

---

## 2. Known Gaps and Platform Limits

1. **No Background Gmail or Google Classroom Polling (S7-lite — `LIMITED-BY-PLATFORM` / User Scope Choice):**
   - *Why:* Because Google Cloud Console is inaccessible, server-side Google OAuth client credentials and Cloud Scheduler cannot be provisioned. Per the S7-lite decision, server-side Google OAuth and Gmail/Classroom polling were intentionally excluded (zero half-wired code).
   - *Recommended workflow:* Use native iPhone **Gmail / Mail** and **Google Classroom** apps for instant background notifications of new emails/assignments; Cadence displays `"New since last open"` highlights and a read-only Gmail digest when opened.
2. **Server-to-Firestore Credentials for `/api/cron/tick` (`UNVERIFIED-NEEDS-DEVICE`):**
   - *Why:* In the builder sandbox, ADC metadata is unavailable (`hasFirestoreAuthError: true`), so `/api/cron/tick` returns `503` until deployed on Cloud Run with working ADC or configured with `FIREBASE_SERVICE_ACCOUNT_JSON`.
   - *Recommended fix:* After publishing, check **Settings → Deployment Check** first (Cloud Run may already provide working ADC). If `Cron Firestore Auth` still flags missing credentials, generate a service account key in **Firebase Console → Project settings → Service accounts** and paste it into `FIREBASE_SERVICE_ACCOUNT_JSON`.
3. **iPhone Web Push Requires Installed Home Screen PWA on iOS 16.4+ (`LIMITED-BY-PLATFORM` + `UNVERIFIED-NEEDS-DEVICE`):**
   - *Why:* Apple WebKit only supports Web Push (`PushManager` / `Notification`) when installed via **Safari → Share → Add to Home Screen** from the stable HTTPS published URL on iOS 16.4+. Reinstalling deletes the push subscription and requires re-enabling.
4. **External Cron Timing & GitHub Actions Delays (`LIMITED-BY-PLATFORM`):**
   - *Why:* Free external cron services polling every 5 minutes mean reminders can arrive up to ~5 minutes late; GitHub Actions scheduled workflows can be delayed longer or auto-paused on inactive repos.
   - *Recommended fix:* Prefer a free external cron service supporting custom headers (`X-Cron-Secret`) and add a 5-minute margin to class/meal lead times.
5. **iOS Locked-Screen Audio Chime & Screen Wake Lock (`LIMITED-BY-PLATFORM` + `UNVERIFIED-NEEDS-DEVICE`):**
   - *Why:* iOS Safari suspends Web Audio and releases Screen Wake Lock when the screen locks or switches apps. Rest/Focus timers use end-timestamp math so remaining time never drifts, and an explicit iOS note is shown beside the Wake Lock toggle.
6. **No Automatic iOS Screen Time Access (`LIMITED-BY-PLATFORM`):**
   - *Why:* Apple does not expose iOS Screen Time data to web apps or Shortcuts. Cadence provides manual screenshot upload with a mandatory editable confirm sheet.
7. **Gmail Single-Account Scope & College Workspace Admin Policies (`LIMITED-BY-PLATFORM` + `UNVERIFIED-NEEDS-DEVICE`):**
   - *Why:* Client-side `gmail.readonly` reads only the signed-in Google account; college Workspace admins may block third-party Gmail API access. Cadence includes an explicit Settings note and `"Paste Email Text"` fallback.
8. **iOS Safari `MediaRecorder` (`audio/mp4`) & Shortcuts Storage Isolation (`UNVERIFIED-NEEDS-DEVICE`):**
   - *Why:* Defensive handling (omitting timeslice for `audio/mp4`, WAV fallback on `422`, and Lock-Screen Shortcut webhook `/api/ai/extract` into Shortcut Inbox) is implemented and unit-tested, but must be confirmed on physical iPhone hardware.
9. **Google Calendar Writes Flag Intentionally OFF (`Personal-Use Mode`):**
   - *Why:* All Google Calendar write paths stay gated OFF by default (`googleCalendarWritesEnabled: false`), with `.ics` export available as the zero-write fallback.
10. **Transitive `bun audit` Advisories in Build/Firebase Tooling (`P2 — Documented under Feature Freeze`):**
    - `bun audit` reports 9 transitive advisories: `@grpc/grpc-js` (`firebase > @firebase/firestore-compat`, Node gRPC server-side only — unused in browser bundle), `websocket-driver` (`firebase > @firebase/database-compat`, RTDB unused), `glob` & `minimatch` (build-time `vite-plugin-pwa`/`eslint` only — never shipped to `dist/`). Under S8 strict feature/package freeze, `package.json` is not modified; none of these code paths execute in production browser or server routes.

---

## 3. Defect Hunt Registry (Prioritized P0 → P3)

| ID | Severity | Area | Finding & Exact Location | Planned S8b Fix |
|---|---|---|---|---|
| **DEF-00** | **P0** (Data Lifecycle / Privacy) | `Delete All My Data` | `src/services/store.tsx:3032–3155`, `server.ts:507`, `src/components/LifeView.tsx:3273–3341`: (1) Does NOT delete `/serverOnly/{uid}/docs/{pushSubscriptions,alertState,reminderPlan}`; (2) Does NOT unsubscribe browser `PushManager`; (3) Does NOT clear IndexedDB voice queue (`cadence_voice_queue_v1`) or secondary `localStorage` keys (`cadence_bg_alerts_enabled_v1`, `cadence_last_nav_v1`, `cadence_habit_nudge_dismissed_v1`, `cadence_feature_flags_v1`, `cadence_local_client_id`); (4) Single `writeBatch` per collection crashes if any collection has `> 500` docs; (5) UI copy omits explicit notice that Google Drive backup files (`cadence-backup-*.json`) remain in Drive until deleted manually, and still mentions removed "capture token hashes". | Add `DELETE /api/account/delete-all` in `server.ts` (deleting `serverOnly/{uid}/docs/*` + inbox), add `clearAllPendingVoiceRecordings()` in `audioQueue.ts`, chunk Firestore batch deletes at 450, unsubscribe `PushManager`, clear all `cadence_*` `localStorage` keys + IndexedDB, update `LifeView.tsx` Delete All copy to include Google Drive notice. |
| **DEF-01** | **P1** (Unwired Core Requirement) | Voice Command Assistant & Latency Stats | `src/voice/*`, `src/components/VoiceConfirmCard.tsx`, `src/components/VoiceCaptureSheet.tsx`, `server.ts`: S3b Part A engine (`executeVoiceCommandPlan`, `VoiceConfirmCard`, `selectToolsForUtterance`, `commandHistory.latencyMs`) exists and passes unit tests, **but `/api/ai/voice-command` and the Voice Command UI mode were never wired** into `server.ts` or `VoiceCaptureSheet.tsx`! Users cannot execute voice commands, see Answer Cards / ambiguity chips / overwrite `VoiceConfirmCard`, or view local p50/p95 voice latency stats. | Wire `POST /api/ai/voice-command` in `server.ts` (using existing `selectToolsForUtterance` + 1 full-set retry + Firestore daily AI cap + `sanitizePlainText`), wire a `"Command"` mode tab inside lazy-loaded `VoiceCaptureSheet.tsx` (dynamically importing `../voice` & `VoiceConfirmCard` — 0 KB eager bundle cost!) with Answer Cards, ambiguity chips, overwrite/delete confirm card, undo toast, and `latencyMs` recording + p50/p95 stats helper. |
| **DEF-02** | **P1** (Data Loss on Restore) | JSON Backup Export / Import Round-Trip | `src/services/store.tsx:2871–2971`: (1) `importJsonBackup` only writes `profile`, `academicTerm`, and `uiPrefs` to Firestore when signed in — all 18 restored collections (`courses`, `tasks`, `academicEvents`, `payments`, `workoutLogs`, etc.) stay React-memory-only and get overwritten by Firestore on reload! (2) `paymentReviewQueue` is omitted from `exportJsonBackup` / `importJsonBackup`. | Include `paymentReviewQueue` in backup payload and chunk-write all restored collections to Firestore via `writeBatch` (450 ops/batch) when signed in. Verify exact round-trip equality on large fixture. |
| **DEF-03** | **P1** (Cost / Sync Bug) | Firestore Cold-Open Read Budget (`>= 150`) & Deletion Sync | `src/services/store.tsx:1009–1141`: (1) `attendanceLogs` query has **no `.limit()`** (unbounded); (2) 21 eager collection limits sum to `1,065+` docs (`>= 150` reads on full-semester data); (3) `if (!snap.empty)` prevents clearing local state when another device deletes the last doc in a collection; (4) single-doc listeners (`uiPrefs`, `driveBackupMeta`) and empty-query minimum reads aren't counted in `window.__cadenceColdOpenReads`; (5) `[academicTerm.semesterStartDate, user]` dependency tears down & re-attaches all 23 listeners on `semesterStartDate` edit. | Enforce bounded cold-open read budget (`sum of limits <= 145` on cold-open listeners, or lazy-hydrate secondary collections only on tab visit), bound `attendanceLogs`, count every listener's server read (`Math.max(1, snap.size)`) in `__cadenceColdOpenReads`, allow server-confirmed empty snapshots to clear non-sample state, and isolate `attendanceLogs` listener dependency. |
| **DEF-04** | **P1** (Security / Prompt Injection) | AI Output Plain-Text Sanitization & Batch Timeout | (1) `src/lib/emailDigest.ts:64–85`: `sanitizePlainText` strips `<[^>]+>` **before** decoding `&lt;`/`&gt;`, so `&lt;script&gt;alert(1)&lt;/script&gt;` outputs literal `<script>alert(1)</script>`; (2) `server.ts:1379` (`/api/ai/email-digest-batch`) constructs raw `new GoogleGenAI` without `withTimeout` / `generateWithFallback`; (3) AI string outputs from `/api/ai/voice-task`, `/api/ai/extract`, `/api/ai/import-schedule`, `/api/ai/split-task`, `/api/ai/screen-time`, `/api/ai/email-extract` don't run through `sanitizePlainText`. | Decode HTML entities before stripping tags (and strip a second pass) in `sanitizePlainText`, recursively sanitize AI text outputs across all AI endpoints in `server.ts`, and route `/api/ai/email-digest-batch` through `generateWithFallback` + `withTimeout`. |
| **DEF-05** | **P1** (Logic Accuracy) | Attendance Term Boundary Mismatch | `src/lib/attendance.ts:189–191, 219–221`: `countTermOccurrences` strictly filters to `[semesterStartDate, semesterEndDate]`, whereas `computeCourseAttendance` and `computeOverallAttendance` count logs outside the term bounds, skewing attended/missed vs total term sessions. | Filter `logs` in `computeCourseAttendance` / `computeOverallAttendance` to `[semesterStartDate, semesterEndDate]` whenever `term` bounds are valid (keeping existing fixture tests green). |
| **DEF-06** | **P1** (Performance) — **RESOLVED (S8b)** | Month & Semester Calendar O(D × T) Render Bottleneck | `src/components/SemesterCalendarView.tsx`, `src/lib/semesterCalendar.ts`, `src/lib/calendarViewHelpers.ts`, `src/lib/dates.ts`, `src/lib/debouncedStorage.ts`, `src/services/store.tsx` | Cached `Intl.DateTimeFormat`/`Intl.NumberFormat` in `dates.ts`, added $O(N+D)$ pre-indexers (`buildDayWorkloadMap`, `indexTasksByDateLocal`, `indexAcademicEventsByDateLocal`, `indexGoogleEventsByDateLocal`) + `content-visibility: auto` on Semester cards, and debounced `localStorage` snapshot writes (`300ms` + flush on `visibilitychange`/`pagehide`/`beforeunload`). Verified with 500-task/180-day Node + Playwright benchmarks. |
| **DEF-07** | **P1** (Input Validation / Security) | Date, Number & CSV Edge Cases | (1) `src/lib/dates.ts:320`: `resolveRelativeDateExpression` (`kind === 'absolute'`) does not validate `isValidCalendarDate(expr.isoDate)` (e.g., `2026-02-31` silently rolls over to March 3) or `isValidTimeLocal`; (2) `src/lib/dates.ts:232`: `formatInr` doesn't guard `NaN`/`Infinity`; (3) `src/lib/payments.ts:430`: `computeBudgetStatus` sums raw `NaN`/negative amounts; (4) `src/lib/payments.ts:492`: `buildPaymentsCsv` `escapeCsvCell` doesn't neutralize CSV formula injection (`=`, `+`, `-`, `@`). | Reject impossible dates/times in `resolveRelativeDateExpression`, guard `NaN`/`Infinity` in `formatInr` and `computeBudgetStatus`, and neutralize leading formula characters in `buildPaymentsCsv`. |
| **DEF-08** | **P2** (Resilience / UX) | Corrupted Local Preferences Recovery (`ErrorBoundary`) | `src/components/ErrorBoundary.tsx`: Only offers `"Reload Cadence"`; if corrupted local preferences/state ever trigger a render crash, reloading hits the same crash loop. | Add `"Reset Local Cache (Safe Mode)"` button inside `ErrorBoundary` clearing local `cadence_*` UI/cache keys without deleting cloud Firestore data, then reloading. |
| **DEF-09** | **P2** (Accessibility / Touch Targets) — **RESOLVED (S8c)** | Sub-44px Controls & 16px Mobile Inputs | `src/components/PWAHelpers.tsx`, `src/components/SemesterCalendarView.tsx`, `src/components/GymMessView.tsx`, `src/components/TodayView.tsx`, `src/components/TasksView.tsx`, `src/components/DailyHabitsPanel.tsx`, `src/index.css` | Upgraded controls to `min-h-[44px]`, added `aria-label` to Gym/Mess time inputs, fixed light/dark WCAG AA contrast on Today past items / Tasks Focus & completed text / Habit 7-day cells, and enforced `16px` mobile input font-size (`@media (max-width: 767px)`). Verified **0 serious/critical `axe-core` violations** across all 5 tabs in both light & dark modes. |

---

## 4. Firestore Reads Audit

### 4.1 Current Listener Inventory (`src/services/store.tsx:1049–1118`)
- **Total active listeners on signed-in cold open:** `23` (`21` collection queries + `2` single-doc listeners `uiPrefs`, `driveBackupMeta`, plus `3` initial `getDoc` calls for `profile`, `academicTerm`, `messSchedule` on sign-in).
- **Composite Index Check:** Every query uses **at most 1 field** (`orderBy('dateLocal', 'desc')`, `orderBy('timestampUtc', 'desc')`, or `where('dateLocal', '>=', ...)`). **0 composite Firestore indexes** are required; all queries run on automatic single-field indexes.
- **Unsubscribe Cleanup:** All 23 listener unsubscribe functions are pushed to `unsubs[]` and invoked in the `useEffect` cleanup function, plus a `cancelled` guard prevents leaked listeners if unmount happens during lazy `loadFirebaseRuntime()`.
- **Cold-Open Read Budget Violation (`DEF-03`):**
  - Currently `attendanceLogs` has **no `.limit()`** (unbounded!).
  - Combined collection `.limit()` ceilings total **`1,065 + ∞` reads** on a populated semester (far exceeding the `< 150` cold-open budget).
  - `window.__cadenceColdOpenReads` currently omits single-doc listener reads (`uiPrefs`, `driveBackupMeta`) and empty-query minimum 1-read charges.
  - **Fix in S8b:** Keep cold-open eager listeners scoped strictly to Today-essential collections with tightened caps totaling **`<= 140` docs** (and lazy-attach secondary/archive collections only when their tab or modal is opened, or enforce a strict `< 150` cap across cold-open queries), count every server read accurately in `window.__cadenceColdOpenReads`, and decouple `attendanceLogs` from tearing down all other listeners when `semesterStartDate` changes.
- **Cron Tick Read Budget (S7-lite):** Verified by `s7aBackgroundAlerts.test.ts` Test #3: `/api/cron/tick` performs **`<= 3` Firestore reads per tick** (budget `<= 5`).

---

## 5. Key-Leak & Dependency Audit

- **Production build (`NODE_ENV=production npm run build`):**
  - `dist/assets/index-*.js`: `47.39 kB` gz · `vendor-react`: `65.73 kB` gz · `vendor-icons`: `9.95 kB` gz · `habits`: `14.14 kB` gz (exact eager total measured in S8b perf audit).
  - `grep` over `src/` and `dist/` for `process.env.(GEMINI_API_KEY|SHORTCUT_SECRET|CRON_SECRET|VAPID_PRIVATE_KEY|FIREBASE_SERVICE_ACCOUNT_JSON)` and `BEGIN PRIVATE KEY`:
    - `dist/`: **0 matches** (zero server secrets or private keys in built client assets; only public Firebase Web App config in `firebase-*.js` and static UI label strings in `DeploymentCheckCard`).
    - `src/`: Only server-only modules `src/lib/serverFirestoreStore.ts:95` and `src/lib/firestoreAiQuota.ts:93` reference `process.env.FIREBASE_SERVICE_ACCOUNT_JSON` (never bundled into `dist/`).
- **Dependency Audit (`bun audit`):** 9 transitive advisories in `firebase` compat packages (`@grpc/grpc-js`, `websocket-driver`) and dev/build tooling (`glob`, `minimatch` under `eslint`/`vite-plugin-pwa`). None execute in browser runtime or production Express routes; `package.json` kept frozen per S8 rules.

---

## 6. Complete Test Inventory (Baseline `6616ad6`: 260 Unit/Integration Tests across 61 Suites + 7 Firestore Rules Tests)

*(Exact test names captured from live `npm test` and `firestore.rules.test.ts`.)*
### S3a/S3b/S5/S6a/S6b Typed Action Layer — Registry, Validation, Execution & Undo (72)
1. covers 100% of registered actions with valid metadata (description, riskLevel, jsonSchema)
2. action "profile.update" validates input, executes, summarizes, and undoes cleanly
3. action "academicTerm.update" validates input, executes, summarizes, and undoes cleanly
4. action "course.save" validates input, executes, summarizes, and undoes cleanly
5. action "course.delete" validates input, executes, summarizes, and undoes cleanly
6. action "attendance.setStatus" validates input, executes, summarizes, and undoes cleanly
7. action "task.save" validates input, executes, summarizes, and undoes cleanly
8. action "task.delete" validates input, executes, summarizes, and undoes cleanly
9. action "task.markOpened" validates input, executes, summarizes, and undoes cleanly
10. action "academicEvent.save" validates input, executes, summarizes, and undoes cleanly
11. action "academicEvent.delete" validates input, executes, summarizes, and undoes cleanly
12. action "dayOrderOverride.save" validates input, executes, summarizes, and undoes cleanly
13. action "dayOrderOverride.delete" validates input, executes, summarizes, and undoes cleanly
14. action "workoutLog.save" validates input, executes, summarizes, and undoes cleanly
15. action "workoutLog.delete" validates input, executes, summarizes, and undoes cleanly
16. action "messSchedule.save" validates input, executes, summarizes, and undoes cleanly
17. action "gymDay.save" validates input, executes, summarizes, and undoes cleanly
18. action "payment.save" validates input, executes, summarizes, and undoes cleanly
19. action "payment.delete" validates input, executes, summarizes, and undoes cleanly
20. action "paymentReview.add" validates input, executes, summarizes, and undoes cleanly
21. action "paymentReview.approve" validates input, executes, summarizes, and undoes cleanly
22. action "paymentReview.dismiss" validates input, executes, summarizes, and undoes cleanly
23. action "recurringDue.save" validates input, executes, summarizes, and undoes cleanly
24. action "recurringDue.delete" validates input, executes, summarizes, and undoes cleanly
25. action "dailyMetric.save" validates input, executes, summarizes, and undoes cleanly
26. action "habit.save" validates input, executes, summarizes, and undoes cleanly
27. action "habit.toggle" validates input, executes, summarizes, and undoes cleanly
28. action "habit.setAllForDate" validates input, executes, summarizes, and undoes cleanly
29. action "habit.delete" validates input, executes, summarizes, and undoes cleanly
30. action "email.markOpened" validates input, executes, summarizes, and undoes cleanly
31. action "calendarEvent.linkCourse" validates input, executes, summarizes, and undoes cleanly
32. action "sampleData.loadWeek" validates input, executes, summarizes, and undoes cleanly
33. action "sampleData.clear" validates input, executes, summarizes, and undoes cleanly
34. action "navigateTo" validates input, executes, summarizes, and undoes cleanly
35. action "setLayer" validates input, executes, summarizes, and undoes cleanly
36. action "startRestTimer" validates input, executes, summarizes, and undoes cleanly
37. action "startFocusTimer" validates input, executes, summarizes, and undoes cleanly
38. action "skipMeal" validates input, executes, summarizes, and undoes cleanly
39. action "logWater" validates input, executes, summarizes, and undoes cleanly
40. action "logProtein" validates input, executes, summarizes, and undoes cleanly
41. action "startWorkout" validates input, executes, summarizes, and undoes cleanly
42. action "logWorkoutSet" validates input, executes, summarizes, and undoes cleanly
43. action "finishWorkout" validates input, executes, summarizes, and undoes cleanly
44. action "acceptEmailItem" validates input, executes, summarizes, and undoes cleanly
45. action "dismissEmailItem" validates input, executes, summarizes, and undoes cleanly
46. action "acceptTransaction" validates input, executes, summarizes, and undoes cleanly
47. action "dismissTransaction" validates input, executes, summarizes, and undoes cleanly
48. action "studyBlock.save" validates input, executes, summarizes, and undoes cleanly
49. action "studyBlock.delete" validates input, executes, summarizes, and undoes cleanly
50. action "focusSession.log" validates input, executes, summarizes, and undoes cleanly
51. action "focusSession.delete" validates input, executes, summarizes, and undoes cleanly
52. action "examPrep.save" validates input, executes, summarizes, and undoes cleanly
53. action "courseGrade.save" validates input, executes, summarizes, and undoes cleanly
54. action "personalReminder.save" validates input, executes, summarizes, and undoes cleanly
55. action "personalReminder.complete" validates input, executes, summarizes, and undoes cleanly
56. action "personalReminder.snooze" validates input, executes, summarizes, and undoes cleanly
57. action "personalReminder.delete" validates input, executes, summarizes, and undoes cleanly
58. action "course.updateContact" validates input, executes, summarizes, and undoes cleanly
59. action "driveBackup.recordMeta" validates input, executes, summarizes, and undoes cleanly
60. action "uiPrefs.update" validates input, executes, summarizes, and undoes cleanly
61. action "uiPrefs.reset" validates input, executes, summarizes, and undoes cleanly
62. action "billSplit.savePerson" validates input, executes, summarizes, and undoes cleanly
63. action "billSplit.saveExpense" validates input, executes, summarizes, and undoes cleanly
64. action "billSplit.deleteExpense" validates input, executes, summarizes, and undoes cleanly
65. action "billSplit.recordSettlement" validates input, executes, summarizes, and undoes cleanly
66. action "whiteboardNote.save" validates input, executes, summarizes, and undoes cleanly
67. action "whiteboardNote.delete" validates input, executes, summarizes, and undoes cleanly
68. action "lectureRecap.save" validates input, executes, summarizes, and undoes cleanly
69. action "lectureRecap.delete" validates input, executes, summarizes, and undoes cleanly
70. rejects unknown action names without throwing
71. handles update-vs-create undo for task.save and attendance.setStatus (overwrite + clear)
72. enforces the 20-item FIFO undo stack cap and LIFO reverse rollback order

### S3a Read-Only Deterministic Query Functions (7)
1. queryTodaySchedule respects normal days, day-order overrides, and holidays without mutating state
2. queryNextClass accurately detects upcoming, in_progress, and done_for_today states
3. queryPendingTasks, queryUpcomingDeadlines, queryAttendanceSummary, and queryCourseAttendanceRisk return deterministic metrics
4. querySpendingSummary, queryDailyHabitsStatus, queryWorkoutSummary, and queryLocalSearch work deterministically
5. queryFreeSlots finds deterministic gaps >= minMinutes excluding classes, exams, gym, and timed Google events
6. queryWeekWorkload and queryTodayWorkout work deterministically and register all 16 queries
7. routes all UI mutations in store.tsx through dispatchAction and keeps components free of direct Firestore writes

### 1. Urgency & Priority Score Edges (L1, L2) (4)
1. enforces exact inclusive-exclusive urgency boundaries
2. matches exact math for weight 0% vs null and dashboard example (46+15+20=81)
3. excludes completed/TURNED_IN tasks and partitions 14d+ overdue into Stale
4. clamps subtask mini-deadlines to never exceed parent due date (L2)

### 2. Attendance Formulas, Holidays, Cancellations & Undo (B6) (2)
1. matches all three worked examples from B6 exactly
2. excludes holidays and cancelled logs from denominator and supports undo

### 3. Study-Gap Detection with Walk Buffers, Meals & Movable Gym (L3) (2)
1. subtracts walk time on both sides, excludes meal windows, and flags movable gym overlaps
2. rejects gaps under 45 minutes after walk buffers

### 4. Deterministic Relative-Date Resolver (L6, L7) (4)
1. resolves "next Tuesday" across month end cleanly
2. resolves "Friday midnight" to Friday 23:59 (L6)
3. resolves "tomorrow before lab" using matched course schedule across month end
4. rejects resolved dates in the past (L7)

### 5. N3 Shortcut Secret Constant-Time Verification (1)
1. validates long random Shortcut secrets in constant time and rejects short, missing, or mismatched values

### 6. Classroom UTC Due-Date Conversion (L6) (2)
1. converts UTC dueDate + dueTime accurately
2. converts no-time Classroom dueDate to 23:59 IST with hasDueTime = false

### M1c: Calendar Grid, Term Months & Day Bundle Aggregation (3)
1. builds 35/42-cell month grids cleanly across Sunday-first and Monday-first starts, including leap Feb 2028
2. lists exact months spanning a semester across year boundaries
3. builds a unified Day Sheet bundle honoring day-order overrides, workoutLogs check marks, and layer toggles

### D4: Single Source of Truth for Holidays & Exam Weeks Migration (1)
1. migrates legacy academicTerm.holidays[] and examWeeks[] into academicEvents and strips them from academicTerm

### D5 & D8: Idempotent Academic Calendar Re-Import & Explicit Term Confirmation (2)
1. derives deterministic IDs independent of title casing/punctuation and merges photo + .ics without duplicates
2. skips unchanged rows, preserves confirmed & calendarEventId, never auto-deletes missing rows, and gates term overwrite on confirmTermUpdate (D8)

### D6: /api/ai/import-schedule Server-Side Hardening (5)
1. verifies Firebase ID tokens with real RSA-SHA256 signatures and rejects missing, expired, wrong-audience, or tampered tokens
2. rejects oversized uploads (>5 MB), >10 page PDFs, and spoofed image MIME types
3. enforces N3 personal email/uid allowlist on verified Firebase ID tokens
4. enforces single global daily AI call cap with 80% budget alert and resets on next local day
5. caches AI results by content hash with LRU eviction

### S4a — Curated Exercise Library Integrity (2)
1. contains 40-60 curated hand-written exercises with unique IDs, valid muscles, valid equipment, cues, and valid substitutions
2. generates valid 7-day weekly split presets referencing only curated exercise IDs

### S4a — Deterministic Best-Exercise Selection (Equipment, Rotation, Recovery) (4)
1. filters out unavailable equipment and swaps in valid curated substitutions with explicit reason
2. rotates accessory movements deterministically across ISO weeks while staying stable on the same date
3. reduces volume and explains why when last night sleep is below 6 hours
4. detects muscle groups trained in the last 48h and trims volume or swaps for recovery

### S4a — Progression, PR Detection, Rest Timer, Multi-Session IDs & kg/lb Round-Trip (4)
1. prefills "same as last time", gives progressive overload hint when all sets completed, and detects PRs
2. computes rest timer remaining seconds from end timestamp across backgrounding gaps
3. generates sequential {dateLocal}_{sessionIndex} log IDs for multiple sessions per day and drives calendar check marks
4. round-trips kg <-> lb conversions accurately across realistic gym weights

### Daily Habits & Progress Streaks (5)
1. seeds core student habits including Homework and Gym
2. computes current streak, yesterday-alive streak, best streak, and 7-day count accurately
3. toggles dates idempotently, sorts ascending, deduplicates, and ignores impossible dates
4. computes overall all-habits completion percentage and all-done streak across Homework & Gym
5. evaluates 8:00 PM evening habit nudge for unchecked Homework and Gym goals

### S4b — Health Webhook Auth, Range Validation & Idempotent Per-Field Merge (3)
1. enforces constant-time SHORTCUT_SECRET verification and never counts /api/health toward AI quota
2. rejects out-of-range, invalid-date, and empty health payloads with clear errors
3. merges repeated health webhooks idempotently per field (last write wins per field) and tracks lastWebhookReceivedAtUtc

### S4b — Recovery Summary vs 14-Day Personal Baseline (1)
1. compares today sleep, steps, and resting HR against 14-day average with plain non-medical wording

### S4b — Screen Time Schema Validation, Confirm-Before-Save & Weekly Trend (2)
1. validates mocked model output with totalMinutes + topApps[] and rejects malformed output
2. only writes Screen Time upon explicit confirm and computes 7-day trend vs gentle daily goal

### S4b — Backup JSON Round-Trip Includes All S4 Fields (1)
1. preserves S4 profile preferences, setLogs/prHit on workoutLogs, and topApps/lastWebhookReceivedAtUtc on dailyMetrics

### M2: Feature-Flagged Google Calendar Sync & Mocked Client Tests (2)
1. keeps googleCalendarWritesEnabled OFF by default and blocks live writes
2. executes idempotent double-sync with 409 recovery, 429 retry, and zero duplicates via mocked transport

### Efficiency \#3: Cached Google Calendar (5m) & Classroom (15m) Reads (2)
1. caches Primary Calendar reads for 5 minutes and passes minimal fields= parameter
2. caches Classroom sync for 15 minutes and refetches only on expiry or forceRefresh

### M2 Fallback: .ics Export & Re-Import Round-Trip (1)
1. converts inclusive endDate to exclusive ICS DTEND (+1d) and back to inclusive on import, skipping sample & unconfirmed rows

### Adjustment \#1 — Persistent Firestore Daily AI Call Counter (5)
1. persists counts across simulated server restarts, enforces cap, and resets on IST local date rollover
2. retries cleanly on Firestore 409 transaction contention
3. routes Shortcut-only calls through Firestore and holds the cap across a simulated restart (no disk fallback)
4. fails closed (never falls back to ephemeral local disk) if Firestore auth is unavailable on Shortcut path
5. reports accurate Quota/Firestore health diagnostics for ok, permission_denied, and no_credentials states

### Spike (a) — iOS Safari Audio MIME Normalization & Fallback Guards (3)
1. normalizes iOS Safari MP4/M4A MIME types cleanly for Gemini inlineData
2. disables MediaRecorder timeslice for iOS audio/mp4 to prevent fragmented MP4 containers
3. only flags genuine audio format rejections for WAV fallback (never 401/403/429)

### Adjustment \#3 — 8:00 PM Habit Nudges are strictly in-app banner only (1)
1. contains zero browser Notification API calls in App.tsx and DailyHabitsPanel.tsx

### S2 Evidence Checklist — Voice-to-Task End-to-End Verification (9)
1. builds editable review-sheet items before saving with deterministic dates and past-date guard
2. links courses by code, acronym (DBMS), and professor, and flags ambiguous multi-course matches
3. resolves reminder later that day and respects flag-gated Google Calendar writes (OFF by default)
4. supports typed fallback offline with automatic course linking
5. parses Web Share Target query params and exposes /api/ai/extract Share Sheet endpoint
6. enforces 90s recording cap and deletes raw audio on save and discard
7. triggers offline voice queue processing automatically on reconnect when sheet is closed
8. runs a single multimodal Gemini call returning both transcript and structured tasks
9. scores voice model benchmark fixtures deterministically (including Friday midnight and ambiguous lab)

### S4 Fixes — 14-day Recovery Baseline Progress (1)
1. shows Collecting data (X of 14 days) until 14 full days of sleep/RHR history exist

### S5a — Read-Only Gmail Digest, Newsletter Skip, Batching & Review Queue (5)
1. strips HTML/scripts/markdown cleanly and builds safe Gmail deep links
2. skips newsletters/bulk emails before AI while preserving critical academic notices
3. matches sender whitelist + course professor emails and caps batch size at 10
4. classifies token expiry and workspace admin blocks cleanly
5. converts accepted email review items to tasks or exam events without duplicating messageId

### S5b — Money, Recurring Dues, Mess Realism & Campus Maps (3)
1. parses Indian bank/UPI alerts locally with regex first and learns merchant categories
2. detects duplicate payments, computes exact monthly budget cycle, exports CSV and .ics dues
3. handles 1-4 week rotating mess menu, dietary filters, favorites, and photo import review merge

### X1: Plan My Day / Week — Free Gaps, Priority Allocation & Re-plan Stability (2)
1. respects wake/sleep hours, class walk buffers, back-to-back classes, meals, gym, midnight clamp, and >=45m gap minimum
2. allocates deterministically by priority, splits high-effort <=90m + 10m break, avoids overlap, and preserves accepted blocks on re-plan

### X2: Focus Sessions — End-Timestamp Math, Weekly Aggregation & Effort Suggestions (2)
1. computes accurate remaining and elapsed time across backgrounding
2. aggregates weekly minutes by course and suggests effort updates only after >=3 consistent sessions

### X3: Exam Prep Mode — Progress, Backward Revision Schedule & Syllabus Schema (1)
1. calculates progress, builds backward first-pass + final-review + weak-topic schedule, and validates syllabus JSON

### X4: Grades Tracker — Weighted Standing, Final-Needed & CGPA (1)
1. calculates standing, weight != 100% warnings, final-needed outcomes, and CGPA with custom scale

### X5: Personal Recurring Reminders — Month-End/Leap-Year Math, Snooze & .ics Export (1)
1. handles daily, weekdays, specific_weekdays, every_n_days, and monthly_day across leap/non-leap years

### X6: Course Contacts — Mailto Templates, Header Safety & Office Hours Today (1)
1. renders subject templates safely, rejects CRLF header injection, and filters office hours for today

### S6a Common Requirements — Feature Flags, Backup Round-Trip, Voice Registry & 24+ Voice Fixtures (4)
1. keeps S6a flags ON by default, S6b lecture/whiteboard OFF, and Google Calendar Writes OFF
2. round-trips all 5 S6a collections in CadenceBackupPayload JSON export/import
3. enforces destructive confirmation on S6a deletes and keeps voice declarations compact
4. executes 24 voice fixtures (4 per feature X1–X6) end-to-end with confirmation gates & undo

### S6b Feature Flags Defaults (1)
1. sets X10, Customization Pack, X9 ON by default, and X8, X7, Google WRITES OFF by default

### X10 — Google Drive Backup & Preview-First Restore (3)
1. sanitizes secrets/tokens recursively, omits whiteboard images by default, and preserves schemaVersion
2. triggers 24h auto-backup only when enabled and > 24h elapsed, and prunes beyond 14 backups
3. builds restore preview counts and merges by id with keep_newer vs replace

### Customization Pack — Validated UI Prefs, WCAG AA, Priority Presets, Search & Quick-Add (4)
1. validates corrupt/unknown uiPrefs fields and falls back safely to defaults
2. guarantees WCAG 2.1 AA (>= 4.5:1) contrast for every accent preset in light and dark modes
3. ranks tasks accurately under Balanced (50/30/20), Deadline-heavy (65/20/15), and Grade-heavy (35/50/15) with matching Why math
4. runs purely local global search across collections and parses local quick-add tasks & expenses

### X9 — Bill Splitting (Exact Integer Paise, Minimal Settle-Up, CSV, en-IN) (2)
1. maintains exact paise sum invariant across equal, exact, percentage, and share splits
2. computes minimal settle-up transfers, zeroes out after settlement, formats en-IN, and sanitizes CSV

### X8 (Whiteboard Photos) & X7 (Lecture Recap) Guardrails (2)
1. scales whiteboard photos to <= 1600px, tracks 8MB budget, strips images on backup, and validates AI schema
2. enforces 30-min lecture cap, persistent college notice, audio purge by default, and strict JSON schema

### S6b Backup Round-Trip, Delete All Data Coverage & Voice Fixtures (20 fixtures + 3,000-token cap) (2)
1. verifies store.tsx covers all S6b collections in exportJsonBackup, importJsonBackup, and deleteAllUserData
2. keeps voice context summary well within the 3,000-token cap and executes >= 20 S6b voice fixtures (4+ per feature)

### F2 — Voice Overwrite Confirmation Safety Gate (11 fixtures) (11)
1. lists all 7 overwrite-capable voice-safe actions in OVERWRITE_GUARDED_VOICE_ACTIONS
2. Fixture 1 (payment.save CREATE): creating a new payment executes directly without confirm
3. Fixture 2 (payment.save OVERWRITE + AMBIGUOUS): ambiguous query disambiguates, replacing non-empty amount requires confirm with old/new
4. Fixture 3 (workoutLog.save OVERWRITE): replacing existing workout duration/notes shows old/new confirm card
5. Fixture 4 (academicEvent.save OVERWRITE): changing existing exam room/date shows old/new confirm card
6. Fixture 5 (dailyMetric.save FILL EMPTY): adding previously unset waterLiters runs immediately
7. Fixture 6 (dailyMetric.save OVERWRITE): replacing existing sleepHours (6.5 -> 8) requires confirm with old/new
8. Fixture 7 (task.save FILL EMPTY vs OVERWRITE): filling null weightPct runs immediately; replacing weightPct 10 -> 20 requires confirm
9. Fixture 8 (course.updateContact FILL EMPTY vs OVERWRITE): filling empty email runs directly; replacing existing email requires confirm
10. Fixture 9 (courseGrade.save FILL NULL SCORE vs OVERWRITE SCORE): filling ungraded Endsem runs directly; replacing graded Midsem 38 -> 44 requires confirm
11. Fixture 10 (unknown update target rejected): unknown paymentQuery/eventQuery/logQuery never silently creates or mutates

### F4 — Today Timeline Polish (dim past, highlight next, Now / Next marker, stable order) (3)
1. dims items whose end time has passed, highlights the next upcoming item, places Now / Next marker, and keeps order unchanged
2. marks an ongoing item as now with the Now marker AND still highlights the following item as next
3. flags allFinishedToday when every scheduled item has ended and never dims Tomorrow view

### F5 + S7-lite — Published-URL Deployment Check (non-secret booleans + Firestore cron auth diagnostics) (3)
1. returns exact presence booleans and NEVER leaks secret values, emails, UIDs, or raw errors
2. flags missing or weak secrets accurately, ignores unused Google OAuth vars, and defaults S7-lite OFF
3. reports S7-lite health, Firestore cron auth mode, 20-min scheduler window, stale plan flag, and redacts sensitive tokens

### S7 Pre-Fixes (P1 Voice Tool Subsetting & P2 Voice Exposure Arithmetic) (3)
1. P2: exact voice exposure arithmetic (68 actions = 52 exposed + 16 blocked; + 27 queries = 79 tools)
2. P1: routes 8-15 relevant tools <= 1,500 tokens with always-on set across all 16 fixture categories
3. P1: executes in 1 attempt when subset suffices, and retries once with full set on missing tool or low confidence

### S7-lite — Cron Tick, 48h Reminder Plan, Quiet Hours, Cap, Grouping, Dry-Run & Firestore Auth Diagnostics (7)
1. 1. enforces constant-time X-Cron-Secret matching and strictly excludes Google OAuth / polling alert kinds
2. 2. respects env kill switch (BACKGROUND_ALERTS=off) and user kill switch (prefs.enabled=false) with zero sends
3. 3. delivers due reminders, stays strictly <= 5 Firestore reads/tick, and deduplicates across repeated ticks
4. 4. enforces overnight quiet hours, per-kind toggles, daily push cap, and 5-min burst grouping
5. 5. dry-run simulates what would be sent without sending pushes or mutating Firestore state
6. 6. builds deterministic 48h reminder plan across all 7 kinds (walk time, holidays, skipped meals, 20:00 homework nudge, exam 24h & 3h)
7. 7. diagnoseAuth() surfaces clear actionable error when production Firestore credentials are missing (never silent)

### S7b — Web Push Subscriptions, 404/410 Pruning, Payloads, Deep Links & Permission States (6)
1. 1. validates HTTPS PushSubscription inputs and rejects insecure or malformed endpoints
2. 2. saves, deduplicates, unsubscribes, and prunes 404/410 gone subscriptions cleanly
3. 3. builds plain-text length-capped push payloads with renotify: false and strips HTML
4. 4. enforces safe same-origin deepLink routing and blocks external/javascript URLs
5. 5. detects iOS not-installed vs standalone PWA and browser permission states accurately
6. 6. caps alertState activity log strictly at 50 entries across test pushes

### SC-1. Class Expansion with Holidays, Breaks & Working-Saturday Day-Order Override (A11) (2)
1. expands only visible range, marks holidays/breaks, and swaps a Working Saturday to Wednesday timetable
2. A11: Working-Saturday produces a valid attendance log id {courseId}_{blockId}_{dateLocal} and denominator counts it once

### SC-2. Multi-Day Events Across Month Boundaries & Timezone-Invariant Local Dates (A3) (2)
1. projects multi-day breaks and exam weeks accurately across Nov -> Dec boundary
2. A3: converts exclusive all-day end dates in BOTH directions for ICS and Google Calendar without timezone shifts

### SC-3. Vetted ical.js Parser: Folded Lines, RRULE, EXDATE & Timezone Warnings (A8) (1)
1. parses RFC 5545 folded lines, weekly RRULE + EXDATE, and emits warnings for unsupported DST VTIMEZONE

### SC-4. Capped Workload Intensity & Merged Crunch-Week Detection (A7) (2)
1. computes capped intensity = min(100, top + 0.25 * sum(rest)) + exam bonus using constants file
2. detects exactly 3 graded items in 3 days (even across a holiday), excludes 0%/completed/TURNED_IN, and merges overlapping windows

### SC-5. Single workoutLogs Collection Check-Mark Derivation (A1) (1)
1. supports multiple sessions per day with {dateLocal}_{sessionIndex} IDs and derives calendar check marks

### SC-6. Idempotent Semester Calendar Sync, Deterministic IDs, 409 Recovery & Series EXDATE (A4, A5) (4)
1. generates valid Google base32hex deterministic event IDs (a-v, 0-9, 5..1024 chars)
2. skips isSample and unconfirmed low-confidence items, defaults class sync off, and builds recurring series with EXDATE when enabled
3. A4: running sync twice creates zero duplicates, 409 recovers via update, edits update single event, deletes remove it, and 429 retries with backoff
4. C6: deleted-event recovery sends status="confirmed" on 409 so re-syncing a deleted Google event brings back exactly 1 active event

### SC-7. Calendar-Date Validation Rejecting Impossible Dates & Cross-Field Checks (C4) (2)
1. rejects impossible calendar dates like 2026-02-31, 2026-04-31, and non-leap 2026-02-29 while accepting 2028-02-29
2. validates AcademicEvent forms against impossible dates, length caps, and allDay time rules

### SC-8. Schema Migration Path migrateDoc v0 -> v1 & Forward-Compatible SchemaVersion (C5) (1)
1. migrates legacy v0 task and exam documents to v1 cleanly and permits SchemaVersion = 2

### SC-9. Timed Google Calendar Events Converted to Asia/Kolkata Local Dates Including Midnight Spans (C9) (1)
1. converts timed events spanning midnight (23:00 IST -> 01:00 IST next day) and UTC evening shifts accurately

### Green Gate Smoke Tests: Render Every Main View Without Console Errors (8)
1. renders TodayView cleanly
2. renders TimetableView cleanly
3. renders SemesterCalendarView in both Month and Semester modes cleanly
4. renders TasksView cleanly
5. renders GymMessView in Gym and Mess subtabs cleanly
6. renders LifeView across all subtabs (habits, payments, health, email, settings) cleanly
7. renders DailyHabitsPanel with 8 PM nudge control cleanly
8. renders DayDetailSheet cleanly for a selected date

### S3b Part A — Voice Command Declarations & Execution Engine (9)
1. generates function declarations directly from ACTION_REGISTRY & QUERY_REGISTRY with dangerous actions blocked
2. fuzzy-resolves courses by acronym/code/professor, flags ambiguity with choice chips, and rejects unknown IDs
3. rejects blocked actions and utterances exceeding max 5 calls
4. executes read-only queries into Answer Cards with zero state mutations and zero undo entries
5. runs safe undoable mutations immediately with Done toast, resolves relative dates in code, and undoes cleanly
6. requires 1-tap confirmation for task.delete and for bulk changes affecting > 3 items
7. shows editable review card on low confidence before mutating
8. stops sequentially on first runtime failure and reports completed, failed, and skipped steps clearly
9. detects ambiguous task references (Lab Report 4 vs Lab Report 5) and returns choice chips

### S4a — Gym Voice Command Fixtures (9 commands) (9)
1. Fixture 1: "What is today's workout?" runs queryTodayWorkout with answer card and non-medical disclaimer
2. Fixture 2: "Start today's workout" creates an active workout session with default day focus
3. Fixture 3: "Start a Push Day workout" sets custom focusTitle on activeWorkout
4. Fixture 4: "Log bench press 8 reps at 60 kg" records exercise setLogs in kg
5. Fixture 5: "Log 2 sets of squats 5 reps at 185 lb" converts lb to kg cleanly
6. Fixture 6: "Start a 90 second rest timer" sets activeRestTimer with end-timestamp metadata
7. Fixture 7: "Finish my workout, felt strong" persists {dateLocal}_{sessionIndex} log and clears activeWorkout
8. Fixture 8: "How many workouts did I do this week?" runs queryWorkoutSummary after logging
9. Fixture 9: Chained gym flow ("Start workout, log set, 60s rest") and undo finishWorkout restores active session

### Firestore Emulator Security Rules (`firestore.rules.test.ts` — 7 tests)
1. allows personal owner read, write, list, update, and delete under /users/{ownerUid}/**
2. denies a different authenticated account on owner path and on its own path
3. denies unauthenticated callers on all user paths
4. denies unknown root paths even for the personal owner
5. atomically increments and resets users/{ownerUid}/settings/aiDailyQuota across restarts in Firestore
6. enforces shared Firestore aiDailyQuota cap across simulated server restart for Shortcut-only calls
7. explicitly denies all client read/write/list/delete access to /serverOnly/** (owner, other, anon)

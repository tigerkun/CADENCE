# Cadence Rollback & Source Backup Guide

Git is maintained locally on branch `main` inside the workspace root (`/app/applet`) and updated with small, reversible commits after each green milestone.

> **Authoritative Backup Notice**: Because AI Studio container snapshot reloads can strip the local `.git` directory between sessions, your **AI Studio GitHub export** (via the GitHub button) is the authoritative long-term source backup. Local `main` commits are kept for incremental per-checkpoint safety and `npm run backup:zip` exports within an active session, and you should push/export to GitHub after each major stage.

## Commit History & Files Changed per Stage

### 1. Baseline — Stage S2 Green State (`6788571`)
- **Commit**: `6788571` (`baseline: Stage S2 green state (67 unit tests, 5 rules tests)`)
- **Scope**: Clean snapshot of all 79 project files at the end of Stage S2 (prior to S2 follow-ups and S3a).

### 2. S2 Follow-Up — Firestore-Only AI Cap for All Paths Including Shortcuts (`efedb23`)
- **Commit**: `efedb23` (`fix(quota): route all AI calls including Shortcuts strictly through Firestore`)
- **Files Changed**:
  - `src/lib/firestoreAiQuota.ts` — removed local disk fallback; all callers (Firebase ID token + Shortcut-only webhooks) use atomic Firestore REST v1 transactions on `users/{ownerUid}/settings/aiDailyQuota`; fails closed if Firestore is unreachable.
  - `server.ts` — routes `/api/ai/extract` Shortcut-only calls through Firestore quota with server ADC / service-account token resolution.
  - `.env.example` — documented optional `FIREBASE_SERVICE_ACCOUNT_JSON` / `GOOGLE_APPLICATION_CREDENTIALS` for non-GCP hosts.
  - `firestore.rules.test.ts` — added Test #6 proving Shortcut-only AI quota persists across simulated server restart in the Firestore emulator.
  - `src/lib/__tests__/s2VoiceAndQuota.test.ts` — added unit tests proving Shortcut-path restart persistence and fail-closed behavior.

### 3. S2 Follow-Up — Voice-to-Task Checklist Gaps & Model Benchmark (`408d0a2`)
- **Commit**: `408d0a2` (`feat(s2): fill S2 voice-to-task checklist gaps and add model benchmark script`)
- **Files Created**:
  - `src/lib/voiceReview.ts` — deterministic course matching (code, name, acronym e.g. `DBMS`, professor, multi-course ambiguity detection), later-today reminder resolution, review-sheet normalization, offline typed fallback, Web Share Target parsing, auto-reconnect queue helper.
  - `src/lib/voiceExtraction.ts` — shared single-call multimodal Gemini voice-to-task prompt, schema, and `executeSingleMultimodalVoiceExtraction` returning `{ transcript, tasks }`.
  - `src/lib/voiceBenchmarkFixtures.ts` — 10 typed Indian-college homework fixtures + deterministic scorer.
  - `scripts/benchmarkVoiceModels.ts` — `npm run benchmark:voice-models` comparing `gemini-4-hydrogen` vs `gemini-3.1-flash-lite` once `GEMINI_API_KEY` is set (`--dry-run` supported; default model unchanged).
- **Files Modified**:
  - `src/lib/voiceAudio.ts` — added `MAX_VOICE_RECORD_SECONDS = 90` and `shouldAutoStopRecording`.
  - `server.ts` — wired `voiceExtraction.ts` into `/api/ai/voice-task`.
  - `src/components/VoiceCaptureSheet.tsx` — ambiguity quick-pick chips, later-today reminder input + flag-gated Cadence calendar alert scheduling, `initialTypedText` share handoff.
  - `src/App.tsx` — Web Share Target (`?share_text=`) handoff and automatic offline voice queue processing on `offline -> online` reconnect.
  - `vite.config.ts` — PWA `share_target` manifest entry.
  - `package.json` — added `"benchmark:voice-models"` script.
  - `src/lib/__tests__/s2VoiceAndQuota.test.ts` — added tests covering all 9 S2 checklist items and benchmark fixture scoring.

### 4. Stage S3a — Typed Action Layer, 20-Item Undo Stack & Read-Only Queries (`359e797`)
- **Commit**: `359e797` (`feat(s3a): add typed action layer, 20-item undo stack, deterministic queries, and route all UI mutations`)
- **Files Created**:
  - `src/actions/types.ts` — zero-dependency typed action interfaces (`ActionName`, `ActionRiskLevel`, `ActionSchema`, `ActionDefinition`, `CadenceStateSnapshot`, `UndoEntry`, `ActionDispatchResult`).
  - `src/actions/undoStack.ts` — `ActionUndoStack` with `MAX_UNDO_STACK_SIZE = 20` (LIFO pop, FIFO eviction).
  - `src/actions/registry.ts` — `ACTION_REGISTRY` with all 32 Cadence mutations (runtime schema validator, JSON Schema, risk level, human summary, `execute`, exact state + Firestore `undo`) and `createActionDispatcher`.
  - `src/actions/queries.ts` — 10 pure read-only deterministic query functions over `CadenceStateSnapshot`.
  - `src/actions/index.ts` — barrel export.
  - `src/lib/__tests__/actions.test.ts` — unit tests for all 32 actions + their undos, 20-item FIFO/LIFO undo stack, all 10 deterministic queries, and UI store routing.
- **Files Modified**:
  - `src/services/store.tsx` — wired `createActionDispatcher` + `ActionUndoStack` and routed all 32 existing UI mutation callbacks through `dispatchAction` with zero visible UI behavior change; exposed `dispatchAction`, `undoLastAction`, `undoStack`, `canUndo`, `getStateSnapshot` on `CadenceContextValue`.

### 5. Stage S3b — Pre-Fixes & Voice Command Execution Engine (`542130d`, `c12b25b`)
- **Commits**:
  - `542130d` (`S3b pre-fixes (P1-P3): Firestore quota health probe, 10 UI/fitness actions, freeSlots/weekWorkload queries, gemini-3.5-flash-lite benchmark candidate`)
  - `c12b25b` (`S3b Part A: voice command execution engine, registry-generated declarations, fuzzy entity resolver, answer cards, safety gates`)

### 6. Stage S4a — Gym Library, Deterministic Planner, Workout Logging, Rest Timer & Gym Voice (`70a72a4`)
- **Commit**: `70a72a4` (`feat(s4a): curated gym library, deterministic recovery/rotation planner, workout logging, rest timer, and gym voice commands`)
- **Files Created**:
  - `src/data/exercises.ts` — 50 hand-written original curated exercises + 4 weekly split presets.
  - `src/lib/gymEngine.ts` — deterministic equipment/rotation/recovery planner, progression & PR detection, end-timestamp rest timer math, `kg`↔`lb` conversion, 14-day recovery summary.
  - `src/lib/__tests__/gymS4a.test.ts` — S4a unit test suite.
- **Files Modified**: `src/types/cadence.ts`, `src/actions/queries.ts`, `src/actions/registry.ts`, `src/voice/answerCards.ts`, `src/components/TodayView.tsx`, `src/components/GymMessView.tsx`, `src/services/store.tsx`, `server.ts`, `src/lib/__tests__/actions.test.ts`, `src/lib/__tests__/voiceCommandEngine.test.ts`, `WORKLOG.md`.

### 7. Stage S4b — Health Webhook, 14-Day Recovery, Screen Time Confirm Sheet & S4 Settings
- **Files Created**:
  - `src/lib/healthWebhook.ts` — Zod range validation for all 6 daily metrics, constant-time secret check, idempotent per-field merge.
  - `src/lib/screenTime.ts` — Zod response schema, confirm-before-save helper, 7-day trend calculator.
  - `src/lib/__tests__/healthAndScreenTimeS4b.test.ts` — S4b unit test suite (webhook auth/zero-quota/merge, 14d recovery, Screen Time confirm sheet & trends, S4 backup round-trip).
- **Files Modified**: `server.ts`, `src/actions/registry.ts`, `src/services/store.tsx`, `src/components/LifeView.tsx`, `WORKLOG.md`, `ROLLBACK.md`.

### 8. Stage S4 Fixes + S5a + S5b + STEP 0 (`6726062`)
- **Commit**: `6726062` (`chore(step0): S5 evidence, Gmail account-scope note, and pending review queue filter`) — baseline commit in this workspace containing S4 fixes, S5a, S5b, and STEP 0 evidence.
- **Files Created**:
  - `src/lib/emailDigest.ts` — privacy-minimized Gmail digest helpers, newsletter/bulk skip filter, `<=10` batching & Zod schema, plain-text sanitization, deduplication, and review-to-task/event conversion.
  - `src/lib/payments.ts` — deterministic Indian bank/UPI alert regex parser, merchant category memory, duplicate detection, exact monthly budget cycle & category budgets, CSV export, recurring due rollover & `.ics` generator.
  - `src/lib/mess.ts` — 1–4 week rotating mess menu resolution, dietary filter, favorite dish matching, next-meal countdown, and photo/PDF import review parser & merger.
  - `src/lib/__tests__/s5EmailMoneyMess.test.ts` — unit test suite covering S4 fixes, S5a, and S5b.

### 9. Stage S6a — Extras Part 1 (X1–X6) (`b26a9df`)
- **Commit**: `b26a9df` (`feat(s6a): implement X1-X6 extras pack with action/voice/backup/Playwright coverage`)
- **Files Created**:
  - `src/lib/studyPlanner.ts` & `src/components/StudyPlannerModal.tsx` (X1 Plan My Day / Week)
  - `src/lib/focusSessions.ts` & `src/components/FocusSessionModal.tsx` (X2 Focus Sessions)
  - `src/lib/examPrep.ts` & `src/components/ExamPrepPanel.tsx` (X3 Exam Prep Mode + AI syllabus review sheet)
  - `src/lib/grades.ts` & `src/components/GradesTrackerPanel.tsx` (X4 Grades Tracker)
  - `src/lib/personalReminders.ts` & `src/components/PersonalRemindersPanel.tsx` (X5 Personal Recurring Reminders)
  - `src/lib/courseContacts.ts` & `src/components/CourseContactsPanel.tsx` (X6 Course Contacts)
  - `src/lib/__tests__/s6aExtras.test.ts` (X1–X6 unit tests, backup round-trip, flags, voice token cap, 24 voice fixtures)
- **Files Modified**: `server.ts`, `src/types/cadence.ts`, `src/lib/featureFlags.ts`, `src/actions/types.ts`, `src/actions/registry.ts`, `src/actions/queries.ts`, `src/voice/declarations.ts`, `src/voice/answerCards.ts`, `src/voice/executor.ts`, `src/services/store.tsx`, `src/components/TodayView.tsx`, `src/components/TasksView.tsx`, `src/components/TimetableView.tsx`, `src/components/SemesterCalendarView.tsx`, `src/components/DayDetailSheet.tsx`, `src/components/LifeView.tsx`, `src/lib/__tests__/actions.test.ts`, `WORKLOG.md`, `ROLLBACK.md`.

### 10. Stage S6b Pre-Fixes (F1–F5)
- **F1 (`f4dbfb2`)**: Lazy-loaded action registry, zod schemas, and Google Workspace sync out of the eager boot bundle (`243.16 KB` → `195.06 KB` gzipped, `<= 225 KB` target). Created `src/lib/todayLightHelpers.ts`.
- **F2 (`f0988ae`)**: Added voice overwrite confirmation gate with old → new value diffs across all 7 overwrite-capable save actions (`payment.save`, `workoutLog.save`, `academicEvent.save`, `dailyMetric.save`, `task.save`, `course.updateContact`, `courseGrade.save`) + `src/components/VoiceConfirmCard.tsx` + 10 fixtures in `src/lib/__tests__/s6bF2VoiceSafety.test.ts`.
- **F3 (`a5e0a87`)**: Added `"backup:zip"` npm script and updated `ROLLBACK.md`.
- **F4 (`b6abd2d`)**: Dimmed past Today timeline items, highlighted next upcoming/active item, added `"Now / Next"` marker while preserving order (`src/lib/timeline.ts`, `src/components/TodayView.tsx`, `src/lib/__tests__/s6bF4TodayPolish.test.ts`).
- **F5 (`03a29bb`)**: Added non-secret `GET /api/deployment-check` (`src/lib/deploymentCheck.ts`, `server.ts`), lazy-loaded `src/components/DeploymentCheckCard.tsx` in `LifeView → Settings` with Publish checklist, and `src/lib/__tests__/s6bF5DeploymentCheck.test.ts`.

### 11. Stage S6b — Extras Part 2 (X10, Customization Pack, X9, X8, X7) (`685c2ae` + Playwright fix)
- **Commit**: `685c2ae` (`feat(s6b): implement X10 Drive backup, Customization Pack, X9 Bill Splitting, X8 Whiteboard Photos, and X7 Lecture Recap`; local `main` re-initialized cleanly after AI Studio container snapshot reload stripped `.git`) + follow-up commit for `TasksView.tsx` legacy restored-task guard and `WORKLOG.md`/`ROLLBACK.md`.
- **Files Created**:
  - `src/lib/driveBackup.ts`, `src/services/driveBackupClient.ts`, `src/components/DriveBackupPanel.tsx` (X10 Google Drive Backup)
  - `src/lib/uiPrefs.ts`, `src/lib/globalSearch.ts`, `src/lib/quickAdd.ts`, `src/components/CustomizationPanel.tsx`, `src/components/GlobalSearchModal.tsx` (Customization Pack, Local Search, Quick-Add)
  - `src/lib/billSplits.ts`, `src/components/BillSplittingPanel.tsx` (X9 Bill Splitting)
  - `src/lib/whiteboardNotes.ts`, `src/components/WhiteboardPhotosPanel.tsx` (X8 Whiteboard / Note Photos, default OFF)
  - `src/lib/lectureRecap.ts`, `src/components/LectureRecapPanel.tsx` (X7 Lecture Recap, default OFF)
  - `src/lib/__tests__/s6bExtras.test.ts` (X10, Customization Pack, X9, X8, X7 unit tests, backup/delete-all coverage, token cap, 20 voice fixtures)
- **Files Modified**: `server.ts`, `src/types/cadence.ts`, `src/services/firebase.ts`, `src/lib/priority.ts`, `src/actions/types.ts`, `src/actions/registry.ts`, `src/actions/queries.ts`, `src/voice/declarations.ts`, `src/voice/answerCards.ts`, `src/voice/executor.ts`, `src/voice/index.ts`, `src/services/store.tsx`, `src/index.css`, `src/App.tsx`, `src/components/LifeView.tsx`, `src/components/TodayView.tsx`, `src/components/TasksView.tsx`, `src/components/TimetableView.tsx`, `src/lib/__tests__/actions.test.ts`, `WORKLOG.md`, `ROLLBACK.md`.

### 12. Stage S7 — Background Alerts (S7-lite: P1–P3, Cron Reminders, Web Push, Free Cron Setup)
- **Pre-Fixes P1–P3 (`a1c66ee`)**: Deterministic local voice intent router (`src/voice/intentRouter.ts`, `src/lib/__tests__/s7PreFixes.test.ts`) cutting voice declaration payload from `7,413` → avg `1,258` tokens (`<= 1,500`), fixed voice exposure heading arithmetic, added GitHub-backup notice.
- **S7a (`1d9b1a9`) & S7b (`3f0ada1`) & S7c (`d5f745c`)**: Initial cron tick, `firestore.rules` `/serverOnly/**` deny rule (Rules Test #7), 48h reminder plan (`src/lib/reminderPlan.ts`), exact-pinned `web-push@3.6.7`, Service Worker `/sw-push.js`, `NotificationsSettingsPanel.tsx`, `DeploymentCheckCard.tsx`, and `docs/BACKGROUND_ALERTS_SETUP.md`.
- **S7-lite Pivot (HEAD)**: Cleanly removed server-side Google OAuth (`/api/google/oauth/*`), Gmail/Classroom background polling, `src/lib/tokenCrypto.ts`, `TOKEN_ENCRYPTION_KEY`, and Cloud Scheduler instructions. Kept 7 Cadence reminder kinds (`class`, `meal`, `task`, `reminder`, `study_block`, `gym`, `exam`), automatic debounced data-change + nightly 48h plan sync in `src/App.tsx`, `<= 3` Firestore reads/tick, explicit Firestore cron auth diagnostics (`diagnoseAuth()` in `src/lib/serverFirestoreStore.ts` + `DeploymentCheckCard.tsx`), Settings coverage note (native Mail/Gmail & Classroom apps + `"New since last open"`), and rewrote `docs/BACKGROUND_ALERTS_SETUP.md` for free external cron or GitHub Actions.

### 13. Stage S8b & S8c — Performance (DEF-06), A11y Polish (DEF-09) & Docs (`antigravity/finish-s8`)
- **Files Created**:
  - `src/lib/debouncedStorage.ts` — 300 ms debounced `localStorage` writer with deferred serialization and `flush()`/`cancel()`.
  - `README.md`, `MANUAL_TEST_IPHONE.md` — project overview, env setup, and physical iPhone verification checklist.
- **Files Modified**:
  - `src/lib/dates.ts`, `src/lib/semesterCalendar.ts`, `src/lib/calendarViewHelpers.ts`, `src/components/SemesterCalendarView.tsx`, `src/services/store.tsx` — `Intl.DateTimeFormat`/`Intl.NumberFormat` caching, $O(N+D)$ calendar pre-indexing, `content-visibility: auto`, and debounced snapshot persistence with flush on `visibilitychange`/`pagehide`/`beforeunload`.
  - `src/index.css`, `src/components/PWAHelpers.tsx`, `src/components/GymMessView.tsx`, `src/components/TodayView.tsx`, `src/components/TasksView.tsx`, `src/components/DailyHabitsPanel.tsx` — `min-h-[44px]` touch targets, `16px` mobile input font-size, time input `aria-label`s, and WCAG AA contrast fixes.
  - `src/lib/__tests__/s8AuditHardening.test.ts`, `AUDIT.md`, `WORKLOG.md`, `ROLLBACK.md`.

---

## How to Roll Back Safely

- **Instant Background Alerts Kill Switch (< 1 minute, no code rollback needed)**:
  1. Toggle **Background alerts master switch** to **Off** in `Life → Settings → Background Alerts & Web Push`, OR
  2. Set server env `BACKGROUND_ALERTS=off` (makes `/api/cron/tick` return `503`), OR
  3. Pause/disable your external cron job (e.g. cron-job.org) or disable the GitHub Actions workflow (`Actions → Cadence Background Alerts Tick → Disable workflow`).
- **Revert a single stage safely (non-destructive, creates a revert commit)**:
  ```bash
  git revert <commit-hash>
  ```
- **Roll back strictly to Stage S6b green baseline (before S7)**:
  ```bash
  git revert HEAD~4..HEAD
  ```
- **Roll back strictly to Stage S6a green baseline (`b26a9df`)**:
  ```bash
  git reset --hard b26a9df
  ```
- **Roll back strictly to STEP 0 / S5 baseline (`6726062`, discarding S6a X1–X6)**:
  ```bash
  git reset --hard 6726062
  ```

## How to Export a Full Source Backup Archive

You can back up via the **AI Studio GitHub button**, or run the npm script from the workspace root to generate a clean `.zip` archive of the tracked repository (excluding `node_modules` and `dist`):
```bash
npm run backup:zip
# Equivalent to: git archive --format=zip -o cadence-backup.zip HEAD
```


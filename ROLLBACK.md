# Cadence Rollback & Source Backup Guide

Git is initialized locally on branch `main` inside the workspace root (`/app/applet`) and updated with small, reversible commits after each green milestone.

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

### 7. Stage S4b — Health Webhook, 14-Day Recovery, Screen Time Confirm Sheet & S4 Settings (HEAD)
- **Files Created**:
  - `src/lib/healthWebhook.ts` — Zod range validation for all 6 daily metrics, constant-time secret check, idempotent per-field merge.
  - `src/lib/screenTime.ts` — Zod response schema, confirm-before-save helper, 7-day trend calculator.
  - `src/lib/__tests__/healthAndScreenTimeS4b.test.ts` — S4b unit test suite (webhook auth/zero-quota/merge, 14d recovery, Screen Time confirm sheet & trends, S4 backup round-trip).
- **Files Modified**: `server.ts`, `src/actions/registry.ts`, `src/services/store.tsx`, `src/components/LifeView.tsx`, `WORKLOG.md`, `ROLLBACK.md`.

---

## How to Roll Back Safely

- **Revert a single stage safely (non-destructive, creates a revert commit)**:
  ```bash
  git revert <commit-hash>
  ```
- **Roll back strictly to Checkpoint S4a (keeping Gym, discarding Health & Screen Time S4b)**:
  ```bash
  git reset --hard 70a72a4
  ```
- **Roll back strictly to before Stage S4 (keeping S3b)**:
  ```bash
  git reset --hard c12b25b
  ```
- **Roll back strictly to the S2 baseline**:
  ```bash
  git reset --hard 6788571
  ```

## How to Export a Full Source Backup Archive

Run from the workspace root to generate a clean `.zip` archive of the tracked repository (excluding `node_modules` and `dist`):
```bash
git archive --format=zip -o cadence-backup.zip HEAD
```

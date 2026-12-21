# Workstream 7 — Motivational Notifications Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship client-side local notifications (Notification API) for morning brief, pre-class reminders, exam nudges (T-7/T-3/T-1), and evening day recap — respecting visibility-gated polling, per-date dedupe, per-day cap, quiet hours, per-type toggles, and permission-requested-only-from-toggle.

**Architecture:** `src/lib/notificationScheduler.ts` polls `/api/alerts/reminder-plan` every 60s only when the tab is visible; builds composite notifications (morning_brief, exam, day_recap) from store data and fires `new Notification(...)`; dedupe key `${kind}:${localDate}` in localStorage pruned >2 days; `localFiredToday` counter resets on localDate change; permission requested only from the morning-brief toggle in Settings when state === 'default'. Wired into App.tsx (start when granted) and NotificationsSettingsPanel (per-type toggles + permission request + restart).

**Tech Stack:** React, TypeScript, Notification API, localStorage, existing `/api/alerts/reminder-plan` endpoint. No new deps.

**Spec:** docs/superpowers/specs/2026-12-21-workstream-7-notifications-design.md

## Global Constraints
- Mobile-first 390px; 44px targets; no horizontal scroll.
- No new deps without asking.
- No framer-motion; CSS springs only.
- Don't touch: firestore.rules, voice executor internals, auth internals, server.ts API contracts.
- Gates after EVERY commit: `npx tsc --noEmit` clean / `npm test` green / `npm run build` green.
- Commits: feat(notifications):/fix(ux):/style(ux): — small. Local only; no push unless told.

## Review Focus
1. Poll stops when tab hidden; restarts once on visibilitychange→visible (no background polling).
2. Dedupe key `${kind}:${localDate}`; entries older than 2 days pruned each tick.
3. `localFiredToday` resets on localDate change; never reuse server `pushesSentToday`.
4. Never auto-prompt permission on app open; request only from morning-brief toggle when `Notification.permission === 'default'`.
5. Quiet hours check before firing any notification.
6. Per-type toggles (localStorage) gate each notification kind.

---

### Task 1: notificationScheduler pure functions + tests

**Files:**
- Create: `src/lib/notificationScheduler.ts`
- Create: `src/lib/__tests__/notificationScheduler.test.ts`

**Interfaces:**
- Produces: pure functions `isVisibleNow()`, `inQuietHours(start, end)`, `shouldSuppress(key, dedupeMap)`, `recordDedupe(key, map)`, `isDayReset(stored, todayLocal)`, `resetIfNewDay(stored)`, `buildMorningBrief(courses, academicEvents, todayLocal)`, `buildExamNudges(academicEvents, todayLocal)`, `buildDayRecap(tasks, dailyMetrics, todayLocal)`, `classEntriesForToday(plan, todayLocal)`.

- [ ] **Step 1: Write the failing test**

Pure function tests: quiet-hours boundary (in/out), dedupe suppress/record, day-reset detection, morning-brief builds classes+exam, exam nudges T-7/T-3/T-1, day-recap counts done/missed/streak.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx tsx --test src/lib/__tests__/notificationScheduler.test.ts` → FAIL (module not found).

- [ ] **Step 3: Implement pure functions**

`isVisibleNow()` returns `document.visibilityState === 'visible'` (guard for non-browser).
`inQuietHours(start, end)` compares current local HH:mm against window, handling overnight (start > end).
`shouldSuppress(key, map)` true if map[key] exists.
`recordDedupe(key, map)` sets map[key] = todayLocal; prune entries with value < todayLocal - 2 days.
`isDayReset(stored, todayLocal)` true if stored.dateLocal !== todayLocal.
`resetIfNewDay(stored)` returns {dateLocal: todayLocal, count: 0} if reset else stored.
Class entries: filter plan.entries where kind==='class' and atUtc date === todayLocal.
Morning brief: today's classes (filter scheduleBlocksById to today's weekday, map to title+time) + next exam (nearest academicEvent with startDate >= today, not all-day). ONE push.
Exam nudges: for each academicEvent with startDate in [today+7, today+3, today+1] and not yet passed, title "Exam in N days".
Day recap: count tasks completed today (dueAtUtc date === todayLocal && completed), streak from dailyMetrics consecutive days.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx tsx --test src/lib/__tests__/notificationScheduler.test.ts` → PASS; then `npm test` → total green.

- [ ] **Step 5: Commit**

```bash
git add src/lib/notificationScheduler.ts src/lib/__tests__/notificationScheduler.test.ts
git commit -m "feat(notifications): add notificationScheduler pure functions + tests"
```

---

### Task 2: Scheduler main loop (visibility-gated poll + fire)

**Files:**
- Modify: `src/lib/notificationScheduler.ts`

**Interfaces:**
- Consumes: pure functions from Task 1; store `tasks`, `academicEvents`, `courses`, `dailyMetrics` (passed in).
- Produces: `startScheduler(opts)` / `stopScheduler()`; 60s unref'd setInterval; visibility listener; fetches `/api/alerts/reminder-plan`; fires `new Notification(...)`; maintains dedupe map + localFiredToday in localStorage; respects kindToggles/quietHours/per-type toggles/local cap.

- [ ] **Step 1: Write the failing test**

Test that scheduler doesn't fetch when hidden; fires Notification when entry due and not suppressed; respects quiet hours; respects per-day cap; dedupes per date.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test` → FAIL (fetch mock / Notification not available in jsdom-less env — test the pure orchestration via mocking fetch and Notification global).

- [ ] **Step 3: Implement scheduler**

`startScheduler({onEntry, getPrefs, getToggles})` → sets interval; on tick: if `!isVisibleNow()` return; fetch plan; for each entry where `atUtc` is within next 60s: compute key `${kind}:${localDate(atUtc)}`; if `shouldSuppress` skip; if `inQuietHours` skip; if `localFiredToday.count >= cap` skip; fire `new Notification`; `recordDedupe`; increment `localFiredToday`. On `visibilitychange` → visible: run one tick immediately.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test` → green.

- [ ] **Step 5: Commit**

```bash
git add src/lib/notificationScheduler.ts
git commit -m "feat(notifications): visibility-gated scheduler + fire loop"
```

---

### Task 3: Composite notifications (morning_brief / exam / day_recap)

**Files:**
- Modify: `src/lib/notificationScheduler.ts`

**Interfaces:**
- Produces: `buildCompositeNotifications(courses, academicEvents, tasks, dailyMetrics, todayLocal)` → array of `{title, body, deepLink, kind, atUtc}`.

- [ ] **Step 1: Implement + test**

Morning brief at 08:00: today's classes + next exam countdown, ONE push.
Exam nudges at T-7/T-3/T-1.
Day recap at 20:00: attended/missed, tasks done, streak.

- [ ] **Step 2: Run gates**

`npx tsc --noEmit` / `npm test` / `npm run build` green.

- [ ] **Step 3: Commit**

```bash
git add src/lib/notificationScheduler.ts
git commit -m "feat(notifications): composite morning_brief/exam/day_recap notifications"
```

---

### Task 4: Wire into App.tsx (start when granted)

**Files:**
- Modify: `src/App.tsx`

**Interfaces:**
- Consumes: `startScheduler`/`stopScheduler` from `../lib/notificationScheduler`; `Notification.permission`.
- Produces: start scheduler on mount when `permission === 'granted'`; stop on unmount; restart when permission changes to granted.

- [ ] **Step 1: Implement wiring**

Add `useEffect`: if `Notification.permission === 'granted'` → `startScheduler(...)` passing store getters for tasks/academicEvents/courses/dailyMetrics and prefs from NotificationsSettingsPanel localStorage keys. Cleanup → `stopScheduler()`.

- [ ] **Step 2: Run gates**

`npx tsc --noEmit` / `npm test` / `npm run build` green.

- [ ] **Step 3: Commit**

```bash
git add src/App.tsx
git commit -m "fix(ux): start notification scheduler when permission granted"
```

---

### Task 5: Settings UI — per-type toggles + morning-brief permission request

**Files:**
- Modify: `src/components/NotificationsSettingsPanel.tsx`

**Interfaces:**
- Consumes: existing `prefs` (kindToggles, quietHours) + `updatePrefs`.
- Produces: per-type toggles for morning_brief / exam / day_recap / pre_class (localStorage `cadence_notif_per_type_v1`); "Enable notifications" toggle requests `Notification.permission` only when `=== 'default'`; never auto-prompt on open; restart scheduler on change.

- [ ] **Step 1: Implement per-type toggles + permission request**

Add a "Local notifications" subsection with 4 toggles (default on) persisted to localStorage. Add "Enable browser notifications" toggle that calls `Notification.requestPermission()` only when `permission === 'default'`; on 'denied' show toast; on 'granted' start scheduler.

- [ ] **Step 2: Run gates**

`npx tsc --noEmit` / `npm test` / `npm run build` green.

- [ ] **Step 3: Commit**

```bash
git add src/components/NotificationsSettingsPanel.tsx
git commit -m "feat(notifications): per-type toggles + permission request from toggle only"
```

---

### Task 6: Gates + DESIGN_NOTES.md + per-workstream report

**Files:**
- Modify: `DESIGN_NOTES.md`
- Create: `docs/superpowers/reports/2026-12-21-workstream-7-notifications.md`

- [ ] **Step 1: Final gates**

`npx tsc --noEmit` / `npm test` (expect 455+ pass, 0 fail) / `npm run build` green.

- [ ] **Step 2: Update DESIGN_NOTES.md**

Workstream 7 section, gate count, commits.

- [ ] **Step 3: Write per-workstream report**

- [ ] **Step 4: Commit**

```bash
git add DESIGN_NOTES.md docs/superpowers/reports/2026-12-21-workstream-7-notifications.md
git commit -m "docs(ux): record Workstream 7 notifications design notes and report"
```

---

**Execution:** Native — I implement every task in this session, then one fresh reviewer checks the whole branch.

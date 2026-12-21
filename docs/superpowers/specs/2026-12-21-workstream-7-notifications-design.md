# Design: Motivational Notifications (Workstream 7)

## Intent / why
Proactive, personalized, mobile-first notifications so Cadence nudges the user at the right moment without spamming: morning brief (today's classes + next exam countdown + ONE push), pre-class reminders, exam nudges (T-7/T-3/T-1), evening day recap (attended/missed, tasks done, streak).

## Goals
- Local notifications (Notification API) as reliable baseline — works in installed PWA without server push.
- Web Push closed-app where possible (existing VAPID keys, sw-push.js push handler, cron tick) — NOT duplicated here.
- Honest iOS constraint: closed-app push ONLY via Web Push to installed PWA; local notifications cannot wake a closed iOS PWA.
- Morning brief at a fixed local time (one push); pre-class reminders reuse reminder-plan scheduler entries; exam nudges T-7/T-3/T-1; day recap evening.
- Per-type toggles + quiet hours + per-date dedupe + per-day cap. No auto-prompt on app open; permission requested from morning-brief toggle in Settings only when state === 'default'.
- Deterministic templates first; AI-personalized copy via cached consultant path never blocks scheduling.

## Non-goals
- No new server route (existing /api/alerts/reminder-plan + cron tick cover server side).
- No new deps; no framer-motion; no server.ts API contract change.
- No claiming local notifications work when app closed on iOS.

## Constraints
- Mobile-first 390px; 44px targets; no horizontal scroll.
- No new deps without asking.
- No framer-motion; CSS springs only.
- Don't touch: firestore.rules, voice executor internals, auth internals, server.ts API contracts.
- Gates after EVERY commit: `npx tsc --noEmit` clean / `npm test` green / `npm run build` green.
- Commits local only, conventional feat(notifications):/fix(ux):/style(ux):, no push unless told.

## Approach (one sensible way)
Client-side `notificationScheduler.ts`:

- Poll `/api/alerts/reminder-plan` every 60s ONLY when `document.visibilityState === 'visible'`; poll once on `visibilitychange` → visible. No background polling (local notifications only fire while PWA is open; closed-app is Web Push's job).
- Dedupe per-date: key = `${kind}:${localDate}` in localStorage; prune entries older than 2 days on each tick.
- Per-day local cap: `localFiredToday` counter in localStorage, resets on localDate change. Separate from server `pushesSentToday` (don't reuse).
- Permission: never auto-prompt on app open. If `Notification.permission === 'default'`, request only from the morning-brief toggle in Settings.
- Composite notifications built from store data:
  - morning_brief: today's classes (from courses.scheduleBlocksById filtered to today's weekday) + next exam countdown (from academicEvents) at fixed local time.
  - exam: T-7/T-3/T-1 nudges from academicEvents.
  - day_recap: evening — attended/missed classes, tasks done, streak from tasks + dailyMetrics.
  - pre-class: reuse reminder-plan `class` entries (kind === 'class') fired at atUtc.
- Each notification: `new Notification(title, {body, tag, icon: /mascot-192.png, badge: /mascot-192.png, data: {deepLink}})`; click deep-links.
- Respect existing `kindToggles`/`quietHours`/`dailyPushCap` (server) + new W7 per-type toggles (localStorage) + quiet hours check before firing.
- Wire into App.tsx (start scheduler when permission === 'granted') and NotificationsSettingsPanel (add per-type toggles + morning-brief permission request + restart scheduler).

## Decided (builder calls)
- Poll interval 60s, visibility-gated.
- localStorage keys: `cadence_notif_per_type_v1` (per-type toggles), `cadence_notif_deduped_v1` (dedupe map), `cadence_notif_fired_today_v1` ({dateLocal, count}).
- Morning brief time: 08:00 local (configurable via prefs later; hardcode for now).
- Day recap time: 20:00 local.
- Scheduler ticks every 60s via unref'd setInterval; stops when tab hidden, restarts on visible.

## What's left to builder
- Write notificationScheduler.ts + tests (pure functions for dedupe/date-reset/quiet-hours checks).
- Wire into App.tsx + NotificationsSettingsPanel.
- Run gates; commit; update DESIGN_NOTES.md + per-workstream report.

## Approval
You approved W7 with three adjustments (visibility-gated polling, per-date dedupe key + localFiredToday counter, permission-from-toggle-only). Incorporated above. Proceeding to plan.

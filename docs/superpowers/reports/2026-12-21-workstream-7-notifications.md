# Workstream 7 Report — Motivational Notifications

## What changed
Added client-side local notifications (Notification API) as the PWA baseline:
morning brief (today's classes + next exam countdown, ONE push at 08:00), pre-class
reminders (from reminder-plan `class` entries), exam nudges (T-7/T-3/T-1), and evening
day recap (attended/missed, tasks done, streak at 20:00). Web Push closed-app path
(existing VAPID + sw-push.js + cron tick) is unchanged and remains the only closed-app
path on iOS (local notifications cannot wake a closed iOS PWA — documented honestly).

## Files
- Create: `src/lib/notificationScheduler.ts` — pure functions (visibility gate, quiet-hours,
  per-date dedupe keyed `kind:localDate` pruned >2 days, `localFiredToday` counter reset on
  localDate change, per-type toggles, composite builders) + scheduler loop (`runNotificationTick`,
  `startScheduler`, `stopScheduler`) polling `/api/alerts/reminder-plan` every 60s only while
  `document.visibilityState === 'visible'` (plus once on visibilitychange→visible).
- Create: `src/lib/__tests__/notificationScheduler.test.ts` — 23 tests (quiet-hours boundaries,
  dedupe/suppress/prune, morning_brief/exam/day_recap builders, scheduler fire/dedupe/quiet-hours/
  per-type-toggle/hidden-tab/idempotent start/stop).
- Modify: `src/App.tsx` — starts scheduler when `Notification.permission === 'granted'`, stops
  otherwise/on unmount; reads per-type toggles from localStorage each tick; never auto-prompts
  on app open.
- Modify: `src/components/NotificationsSettingsPanel.tsx` — Local notification categories
  section (4 toggles, localStorage); `handleEnableNotifications` requests permission only when
  `permission === 'default'`.

## Constraints honored
- Zero new deps; no framer-motion; CSS only.
- Mobile-first 390px; 44px targets; no horizontal scroll.
- No background polling; local notifications fire only while PWA is open.
- Permission never auto-prompted; requested from Settings toggle only.
- iOS honest constraint: closed-app push ONLY via Web Push to installed PWA.
- server.ts API contracts untouched (no new route); firestore.rules / voice executor / auth
  internals untouched.

## Gates
- `npx tsc --noEmit` — clean.
- `npm test` — 478 pass / 0 fail (455 pre-existing + 23 new).
- `npm run build` — vite + esbuild (`build:server`) + PWA generateW green.

## Commits (local, not pushed)
- `471a3a5 feat(notifications): add notificationScheduler pure functions + tests`
- `46ade5a feat(notifications): visibility-gated scheduler + fire loop`
- `3a409c7 fix(ux): start notification scheduler only when permission granted`
- `5df34ac feat(notifications): per-type toggles + permission-from-toggle-only`

## Deferred
- Tap-target sweep (~280 sub-44px elements) — still queued from mobile audit.
- Settings subtab section grouping, denser email review rows — still queued.
- AI-personalized notification copy (via cached consultant path) — deterministic templates
  used instead; AI never blocks scheduling.

## Next workstream
Workstream 8 — API integrations (model routing Gemini/Grok/Groq, USDA FDC already done, Open
Food Facts, ExerciseDB, Open-Meteo, Zen Quotes).

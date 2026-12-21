# Design: Global Pagination (Workstream 4)

## Intent / why
Mobile audit at 390×844 found zero pagination: Email queue ~87 phone screens, Tasks ~24, announcements ~22, Classroom ~18, Synced Mail ~12, Timetable term ~8. Every long list renders all items, blowing past ~2 phone screens. Fix: cap each list at ~6-8 items with "Show more" / sentinel, and compress email-queue rows to sender·subject·date·1-line expandable on tap.

## Goals
- No screen > ~2 phone screens except intentional detail views.
- Email queue rows compress to sender · subject · date · 1 line, expand on tap (not just windowed tall cards).
- Instant, offline-capable (data already in memory cache).
- Zero new deps. No server.ts contract change. Mobile-first 390px, 44px targets, no horizontal scroll.

## Non-goals
- Virtual scrolling (react-window) — barred: new dep.
- Server cursor pagination — barred: server.ts contract frozen; slower over network.

## Constraints
- No new deps without asking.
- No framer-motion; CSS springs only.
- Gates every commit: `npx tsc --noEmit` clean, `npm test` 428 green, `npm run build` (includes build:server) green.
- Commits local only; no push unless told.
- Small conventional commits (fix(ux): / style(ux):).
- Do not touch: firestore.rules, voice executor internals, auth internals, server.ts API contracts (new /api routes OK).

## Approach (one sensible way)
Shared client-side hook `useListWindow(items, { initial = 6, step = 6 })` → returns visible slice + `showMore()` / `showLess()` / `hasMore`. Renders first N items; "Show more (+N)" button expands; "Show less" collapses.

Applied to:
1. TasksView — tasks list (`filteredList.map`) and announcements list (`filteredAnnouncements.map`). Replace render-all with window.
2. MailSyncPanel — email queue. Replace hard `filtered.slice(0, 100)` with window AND compress rows to sender · subject · date · 1 line, expandable on tap to reveal snippet + why-not-shown reason.
3. ClassroomFeedPanel — per-course posts. Replace hard `g.posts.slice(0, 20)` with window.

Already bounded (no change): TodayView (`+N more` sentinel, unread mail `slice(0,5)`); TimetableView/LifeView — audit per view during implementation, apply window where a single list can exceed ~8 items.

## Decided (builder calls, theirs if contested)
- Hook lives in `src/lib/useListWindow.ts` with test `src/lib/__tests__/useListWindow.test.ts`.
- Row compression lives in MailSyncPanel only (email queue), not TasksView/Classroom.
- initial=6, step=6.

## What's left to builder
- Write hook + tests.
- Edit TasksView, MailSyncPanel, ClassroomFeedPanel; audit TimetableView/LifeView.
- Run gates; commit; update DESIGN_NOTES.md + per-workstream report.

## Approval
Say yes to implement; otherwise list changes.

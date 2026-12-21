# Workstream 4 Report — Global Pagination (clutter fix)

## What changed
Added a shared client-side `useListWindow` hook and applied it to the long lists flagged in the 390×844 mobile audit (Email queue ~87 screens, Tasks ~24, announcements ~22, Classroom ~18, Synced Mail ~12). Each list now renders ~6 items with "Show more"/"Show less"; email-queue rows are compressed to `sender · subject · date` (1 line) and expand on tap to reveal the full snippet + why-not-shown reason + "Open in Gmail".

## Files
- Create: `src/lib/useListWindow.ts` — pure `windowSlice(items, shown)` + thin React hook (`visible`, `shown`, `hasMore`, `showMore`, `showLess`, `reset`).
- Create: `src/lib/__tests__/useListWindow.test.ts` — 9 tests (clamp, empty, negative shown, initial render via `renderToString`).
- Modify: `src/components/TasksView.tsx` — tasks + announcements windowed; window resets on tab/course-filter change.
- Modify: `src/components/MailSyncPanel.tsx` — compressed rows + per-doc expand + window replaces hard `slice(0, 100)`.
- Modify: `src/components/ClassroomFeedPanel.tsx` — per-course posts windowed via `CoursePosts` subcomponent; replaces hard `slice(0, 20)`.
- Modify: `DESIGN_NOTES.md` — Workstream 4 section, gate count 428→437, commits added.
- Create: `docs/superpowers/plans/2026-12-21-global-pagination.md` (implementation plan).
- Create: `docs/superpowers/specs/2026-12-21-global-pagination-design.md` (design doc).

## Constraints honored
- Zero new deps; no server.ts API contract change.
- No framer-motion; CSS only.
- Mobile-first 390px; 44px tap targets; no horizontal scroll.
- Data painted from in-memory cache (instant, offline-capable).

## Gates
- `npx tsc --noEmit` — clean.
- `npm test` — 437 pass / 0 fail (428 pre-existing + 9 new).
- `npm run build` — vite + esbuild (`build:server`) + PWA generateW green.

## Commits (local, not pushed)
- `4f47137 feat(ux): add useListWindow hook for bounded lists`
- `81ba0b9 fix(ux): window TasksView task and announcement lists`
- `901fc52 fix(ux): window email queue + compress rows to sender·subject·date`
- `e37e863 fix(ux): window ClassroomFeedPanel per-course posts`

## Deferred
- LifeView `payments.slice(0, 20)` and `screenTimeTrend.days.map` are already capped (not unbounded render-all); left as-is per YAGNI.
- Timetable term (~8 items) already small; no change.

## Next workstream
Workstream 5 — Gym × Mess intertwined (gym schedule + mess schedule, NL routine blob, daily recommendation, supplement reminders, USDA FDC macros, "My Week" plan).

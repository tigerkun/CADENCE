# Workstream 5 Report — Gym × Mess intertwined

## What changed
Intertwined Gym & Mess: an NL routine blob becomes a per-day gym plan scheduled at timetable free periods; daily recommendation shows what/when/why; supplements get scheduled reminders; mess meals get cal/protein estimates vs target via USDA FDC; one minimal editable "My Week" view.

## Files
- Create: `src/lib/gymRoutineParser.ts` — pure parser: blob → terms → matched `CURATED_EXERCISES` → per-day `GymDay[]` (avoid same muscle group consecutive days, max 3/day, default 17:30–18:30 slot).
- Create: `src/lib/__tests__/gymRoutineParser.test.ts` — 12 tests (terms, match, planWeek day-fill, empty blob, unmatched terms).
- Modify: `src/components/GymMessView.tsx` — routine-blob textarea + Build plan; supplement CRUD + reminders; MessNutritionBadge per meal; daily rec when/why; My Week subtab; `Calendar` import.
- Create: `src/lib/usdaClient.ts` — USDA FDC search with 2x retry + fallback (never throws).
- Create: `src/lib/__tests__/usdaClient.test.ts` — 4 tests (success map, 400 fallback, network fallback, missing key/empty query no-fetch).
- Modify: `server.ts` — new `GET /api/usda/foods?query=` (USDA_FDC_KEY server-side, retry, fallback, never throws).
- Modify: `src/types/cadence.ts` — `Supplement` interface.
- Modify: `src/services/store.tsx` — `supplements` state + `saveSupplements`, exposed in CadenceContextValue + snapshot.
- Modify: `src/actions/types.ts` — `'supplements.save'` ActionName + CadenceStateSnapshot field.
- Modify: `src/actions/registry.ts` — `supplements.save` action (persist + undo).
- Modify: `src/voice/declarations.ts` — `supplements.save` voice policy blocked.
- Modify: `src/lib/__tests__/actions.test.ts` — supplements.save spec + registry count 68→69.
- Modify: `src/lib/__tests__/s7PreFixes.test.ts` — voice arithmetic 68→69 actions, blocked 16→17.
- Modify: `DESIGN_NOTES.md` — Workstream 5 section, gate count 437→454, commits.
- Create: `docs/superpowers/plans/2026-12-21-gym-mess.md` (plan).
- Create: `docs/superpowers/specs/2026-12-21-gym-mess-design.md` (design).

## Constraints honored
- Zero new deps; one new server route (`/api/usda/foods?query=`).
- No framer-motion; CSS only.
- Mobile-first 390px; 44px tap targets; no horizontal scroll.
- Data painted from in-memory cache (instant, offline-capable).
- server.ts API contracts otherwise unchanged; firestore.rules / voice executor / auth internals untouched.
- Sample data never renders (supplements init empty).

## Gates
- `npx tsc --noEmit` — clean.
- `npm test` — 454 pass / 0 fail.
- `npm run build` — vite + esbuild (`build:server`) + PWA generateW green.

## Commits (local, not pushed)
- `5dda369 feat(ux): add gymRoutineParser — NL blob → per-day gym plan`
- `dae0da8 feat(ux): Gym Mess — build weekly plan from NL routine blob`
- `0b6ff18 feat(ux): store — supplements list + saveSupplements action`
- `55d94a7 feat(ux): supplement list + scheduled reminders in Gym Mess`
- `eb7e4b9 feat(ux): mess nutrition estimates via USDA FDC`
- `67c80a3 fix(ux): daily gym recommendation shows when + why`
- `3d99082 feat(ux): My Week plan subtab, editable per day`

## Deferred
- Timetable free-period "when" uses a coarse longest-gap computation; could be refined to per-block gaps.
- Supplement reminders write to Google Calendar only when calendar-write flag is ON (existing guard).
- USDA estimate is per-100g, labeled estimate, no medical claims.

## Next workstream
Workstream 6 — Living Background + Animated Mascot (Cady idle animations, event reactions, contrast fix, orbs/tint/parallax).

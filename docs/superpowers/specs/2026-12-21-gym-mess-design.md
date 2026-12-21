# Design: Gym × Mess Intertwined (Workstream 5)

## Intent / why
Gym & Mess currently live as two isolated subtabs (manual gym-day entry, mess import). Workstream 5 intertwines them: an NL routine blob becomes a per-day gym plan scheduled around timetable free periods; daily recommendations explain "what/when/why"; supplements get scheduled reminders; mess meals get cal/protein estimates vs target via USDA FDC; one minimal "My Week" view lets the user see/edit the whole week per day.

## Goals
- NL blob ("push-ups, bench, squats, planks") → categorized per-day gym plan w/ sets/reps, scheduled at timetable free periods.
- Daily recommendation shows what to train, when, why (recovery + timetable slot + mess window).
- Supplement list → scheduled reminders alongside workouts/meals.
- Mess nutrition: cal/protein estimate per dish via USDA FDC, vs daily protein target, labeled "estimate", FITNESS_DISCLAIMER, no medical claims, retry + graceful fallback (never crash).
- Minimal "My Week" plan view, editable per day.
- Mobile-first 390px, 44px targets, no horizontal scroll.

## Non-goals
- No AI/LLM for blob parsing (server key never exposed to client, no new deps) — deterministic parser.
- No medical claims, no macro precision promises ("estimate" only).

## Constraints
- Zero new deps without asking.
- No framer-motion; CSS springs only.
- server.ts: existing route contracts unchanged; ONE new GET route `/api/usda/foods?query=` OK (USDA_FDC_KEY server-side only).
- Do NOT touch: firestore.rules, voice executor internals, auth internals.
- Gates every commit: `npx tsc --noEmit` clean / `npm test` green / `npm run build` (incl build:server) green.
- Commits local only, small conventional (feat(ux):/fix(ux):), no push unless told.
- Sample data never renders for real users (supplements init empty).

## Files
- Create: `src/lib/gymRoutineParser.ts` — pure parser: blob → per-day plan (exercise mapping, sets/reps/rest, muscle-balance across days, timetable free-period scheduling). Unit-tested.
- Create: `src/lib/__tests__/gymRoutineParser.test.ts`.
- Create: `src/lib/usdaClient.ts` — USDA FDC search with retry + fallback.
- Modify: `server.ts` — add `GET /api/usda/foods?query=` proxy (USDA_FDC_KEY), retry, fallback.
- Modify: `src/services/store.tsx` — add `supplements: Supplement[]` + `saveSupplements(supplements)`.
- Create: `src/types/cadence.ts` addition — `Supplement` interface.
- Modify: `src/components/GymMessView.tsx` — NL blob input → plan; daily rec why; supplement list + reminders; My Week subtab; MessNutritionBadge per meal.
- Create: `src/lib/__tests__/usdaClient.test.ts` (mocked fetch).

## Decided (builder calls)
- Parser is deterministic keyword mapping; no model calls.
- USDA route returns `{ foods: [{name, brand, calories, proteinGram}], source: 'usda'|'fallback' }`.
- Supplement reminders use `scheduleCadenceAlert` with `RRULE:FREQ=DAILY` limited to daysOfWeek, `popupMinutesBefore`.
- My Week lives as a third subtab ("week") in GymMessView, editable per day via inline toggle.

## What's left to builder
- Write parser + tests; wire into GymMessView blob input.
- Add store supplements field + setter + tests.
- Add USDA route + client badge + tests.
- Build My Week subtab.
- Run gates; commit; update DESIGN_NOTES.md + per-workstream report.

## Approval
You said "Continue with Workstream 5" — proceeding. Correct on any commit before the next one.

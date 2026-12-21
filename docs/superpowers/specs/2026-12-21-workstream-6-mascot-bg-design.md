# Design: Living Background + Animated Mascot (Workstream 6)

## Intent / why
Mascot "Cady" currently only floats + blinks. Background has static drifting orbs. Workstream 6 gives Cady persistent personality (idle fidgets + event reactions: celebration on task done, thinking on sync), fixes the beige-on-white low contrast, and makes the background subtly time-of-day tinted + gently parallax on scroll. CSS/SVG only, battery-cheap, prefers-reduced-motion respected.

## Goals
- Mascot contrast fixed (visible on white and dark).
- Idle fidget: subtle head tilt/nod in addition to float + blink.
- Event reactions: celebration (bounce) on task done; thinking (sway + pupil dart) while sync runs.
- Background: time-of-day tint shifts (morning/midday/evening/night) + gentle scroll parallax on orbs.
- prefers-reduced-motion disables all motion.
- CSS/SVG only; no new deps; no framer-motion.

## Non-goals
- No mascot state machine beyond celebrate/thinking booleans.
- No sound.
- No replacing Cady.

## Constraints
- Mobile-first 390px; 44px targets; no horizontal scroll.
- No new deps without asking.
- No framer-motion; CSS transforms only (battery-cheap).
- Do NOT touch: firestore.rules, voice executor, auth internals, server.ts API contracts.
- Gates every commit: `npx tsc --noEmit` clean / `npm test` green / `npm run build` green.
- Commits local only; no push unless told.

## Files
- Modify: `src/components/CadenceMascot.tsx` — restructure to nested transform layers (wrap float, inner fidget, eyes blink, pupils think-dart); add `--celebrate`/`--thinking` class support; contrast fix (gradient stops + body stroke per theme).
- Modify: `src/index.css` — contrast gradient stops per theme, fidget keyframe, celebrate keyframe, think-sway + think-dart keyframes, time-of-day orb tint overrides, reduced-motion overrides.
- Modify: `src/App.tsx` — destructure `fullSyncRunning`/`syncStatus`/`tasks`; reaction state (celebrateUntil, thinking); effect: celebrate when a task completes; thinking while fullSyncRunning/sync error; time-of-day class on root; throttled scroll parallax on orbs.

## Decided (builder calls)
- Mascot restructure: `<div className="cadence-mascot-wrap">` (float) > `<div className="cadence-mascot-inner">` (fidget rotate) > svg (eyes blink scaleY, pupils think-dart translateX). Nested transforms compose.
- Celebrate: wrap gets `animation: celebrate 1.2s` (overrides float during reaction). Thinking: inner gets `animation: think-sway 3s` (overrides fidget) + pupils `animation: think-dart 0.6s`.
- Task-complete detection: ref of previous `tasks` map (id→completed); on any incomplete→complete transition, set celebrate for 1.2s.
- Time-of-day: `data-cadence-tod` on root (morning/midday/evening/night) from local hour; CSS overrides orb colors + subtle root bg tint.
- Scroll parallax: throttled rAF listener moves orbs by ~0.04×scrollY; cleaned up on unmount.

## What's left to builder
- Write CSS + mascot restructure; verify contrast visually (can't see image — rely on contrast-aware color picks).
- Wire reactions in App.tsx; add unit-ish coverage where pure (none — mascot is presentational).
- Run gates; commit; update DESIGN_NOTES.md + per-workstream report.

## Approval
Proceeding per order rule (W6 after W5). Say stop if you want changes first.

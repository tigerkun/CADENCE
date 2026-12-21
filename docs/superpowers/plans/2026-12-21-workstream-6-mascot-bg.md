# Workstream 6 — Living Background + Animated Mascot Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Cady persistent personality (idle fidgets + event reactions: celebration on task done, thinking on sync), fix beige-on-white low contrast, and add time-of-day tint shifts + gentle scroll parallax to the background. CSS/SVG only, battery-cheap, prefers-reduced-motion respected.

**Architecture:** Nested transform layers in CadenceMascot (wrap=float, inner=fidget, eyes=blink, pupils=think-dart) so animations compose. Reaction classes (`--celebrate`, `--thinking`) toggled from App.tsx state: celebrate fires on any task incomplete→complete transition; thinking while `fullSyncRunning`/sync error. Time-of-day class on root + throttled scroll parallax on orbs.

**Tech Stack:** React, TypeScript, inline SVG, CSS. No new deps.

**Spec:** docs/superpowers/specs/2026-12-21-workstream-6-mascot-bg-design.md

## Global Constraints
- Mobile-first 390px; 44px targets; no horizontal scroll.
- No new deps without asking.
- No framer-motion; CSS transforms only.
- Do NOT touch: firestore.rules, voice executor internals, auth internals, server.ts API contracts.
- Gates after EVERY commit: `npx tsc --noEmit` clean / `npm test` green / `npm run build` green.
- Commits: fix(ux):/feat(ux): — small. Local only; no push unless told.

## Review Focus
1. Mascot still renders (svg present, viewBox intact) after restructure — viewSmoke static markup check.
2. Contrast: body not beige-on-white on light theme; visible on dark theme.
3. prefers-reduced-motion disables all mascot/orb motion.
4. Celebrate triggers exactly on task complete (not every render).
5. Thinking triggers while sync runs, stops when idle.
6. No transform conflicts between nested layers.

---

### Task 1: Mascot restructure + contrast fix + fidgets (CSS)

**Files:**
- Modify: `src/components/CadenceMascot.tsx`
- Modify: `src/index.css`

**Interfaces:**
- Consumes: none (presentational).
- Produces: restructured mascot with `cadence-mascot-wrap` (float) > `cadence-mascot-inner` (fidget) > svg (eyes blink + pupils), `--celebrate`/`--thinking` class support.

- [ ] **Step 1: Restructure CadenceMascot** — wrap svg in `.cadence-mascot-wrap` > `.cadence-mascot-inner`; move pupils into own `.cadence-mascot-pupils` group inside eyes; keep headphone band/body/gloss/smirk/ear cups.

- [ ] **Step 2: Contrast fix** — darken body gradient light stop + add hairline stroke per theme (`#cadenceMascotBody` stops + `.dark` overrides); body `stroke`.

- [ ] **Step 3: Fidget keyframe** — `cadence-mascot-fidget` (slow rotate ±2deg + tiny translate) on `.cadence-mascot-inner`; respects reduced-motion.

- [ ] **Step 4: Gates** — `npx tsc --noEmit` / `npm test` / `npm run build` green.

- [ ] **Step 5: Commit** `feat(ux): mascot contrast fix + idle fidgets`.

---

### Task 2: Event reaction CSS classes (celebrate + thinking)

**Files:**
- Modify: `src/index.css`

**Interfaces:**
- Produces: `@keyframes cadence-mascot-celebrate` (bounce+rotate), `.cadence-mascot-wrap.cadence-mascot--celebrate`; `@keyframes cadence-mascot-think-sway` + `cadence-mascot-think-dart`, `.cadence-mascot--thinking` overrides on inner/pupils.

- [ ] **Step 1: Write reaction keyframes + class overrides** in index.css; reduced-motion disables them.

- [ ] **Step 2: Gates** — tsc / test / build green.

- [ ] **Step 3: Commit** `style(ux): mascot reaction keyframes (celebrate + thinking)`.

---

### Task 3: Wire reactions in App.tsx (celebrate on task done, thinking on sync)

**Files:**
- Modify: `src/App.tsx`

**Interfaces:**
- Consumes: `tasks`, `fullSyncRunning`, `syncStatus` from `useCadence()`.
- Produces: `celebrateUntil`/`thinking` state; effect detects incomplete→complete task transition → celebrate 1.2s; effect sets thinking while sync running/error; passes classes to CadenceMascot instances.

- [ ] **Step 1: Destructure tasks/fullSyncRunning/syncStatus** in App.tsx.

- [ ] **Step 2: Celebrate effect** — ref of previous task completion map; on transition, setCelebrate(1200ms); timeout clears.

- [ ] **Step 3: Thinking effect** — thinking = fullSyncRunning || any syncStatus source state === 'syncing' || error.

- [ ] **Step 4: Pass `className`** to the 3 CadenceMascot usages conditionally.

- [ ] **Step 5: Gates** — tsc / test / build green.

- [ ] **Step 6: Commit** `fix(ux): mascot celebrates task done, thinks while syncing`.

---

### Task 4: Background time-of-day tints + scroll parallax

**Files:**
- Modify: `src/App.tsx`
- Modify: `src/index.css`

**Interfaces:**
- Produces: `data-cadence-tod` attribute on root (morning/midday/evening/night from local hour); CSS orb tint overrides per tod; throttled rAF scroll listener moves orbs ~0.04×scrollY, cleaned up on unmount.

- [ ] **Step 1: Time-of-day** — compute hour in App.tsx, set attribute on document.documentElement; CSS overrides orb backgrounds per tod (subtle).

- [ ] **Step 2: Scroll parallax** — useEffect with throttled rAF scroll handler updating orb inline transform (translate by fraction of scrollY); remove listener on cleanup; respects reduced-motion (skip parallax).

- [ ] **Step 3: Gates** — tsc / test / build green.

- [ ] **Step 4: Commit** `feat(ux): time-of-day tint + scroll parallax background`.

---

### Task 5: Gates + DESIGN_NOTES.md + per-workstream report

**Files:**
- Modify: `DESIGN_NOTES.md`
- Create: `docs/superpowers/reports/2026-12-21-workstream-6-mascot-bg.md`

- [ ] **Step 1: Final gates** — tsc / test (454+) / build green.

- [ ] **Step 2: DESIGN_NOTES.md** — Workstream 6 section, gate count, commits.

- [ ] **Step 3: Report** — `docs/superpowers/reports/2026-12-21-workstream-6-mascot-bg.md`.

- [ ] **Step 4: Commit** `docs(ux): record Workstream 6 mascot/background design notes and report`.

---

**Execution:** Native — I implement every task in this session, then one fresh reviewer checks the whole branch.

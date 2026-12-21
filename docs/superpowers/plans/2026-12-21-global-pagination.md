# Global Pagination Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cap every long list in Cadence at ~6–8 items with "Show more" / sentinel, and compress email-queue rows to sender · subject · date · 1 line (expandable on tap), so no screen exceeds ~2 phone screens on 390×844 mobile.

**Architecture:** One shared client-side hook `useListWindow(items, { initial, step })` returning a visible slice plus `showMore()` / `showLess()` / `hasMore`. Data already lives in memory cache, so windowing is instant and offline-capable. Zero new deps; no server.ts contract change. Applied to TasksView (tasks + announcements), MailSyncPanel (email queue — window + row compression), ClassroomFeedPanel (per-course posts). Audit TimetableView/LifeView during implementation.

**Tech Stack:** React (existing), TypeScript, lucide-react (existing). No new deps.

**Spec:** docs/superpowers/specs/2026-12-21-global-pagination-design.md

## Global Constraints
- Mobile-first 390px; 44px targets; no horizontal scroll.
- No new deps without asking.
- No framer-motion; CSS springs only.
- Do NOT touch: firestore.rules, voice executor internals, auth internals beyond what's needed, server.ts API contracts (env reads + new /api routes OK).
- Gates after EVERY commit: `npx tsc --noEmit` clean / `npm test` 428 green / `npm run build` (includes build:server) green. Never commit red.
- Commits: fix(ux):/style(ux): — small. Local only; no push unless told.
- Order: pagination → gym×mess → mascot/bg → notifications → API integrations → leftovers.

## Review Focus
1. Empty list: hook returns empty slice, no "Show more" rendered when hasMore false.
2. Initial render exactly `initial` items even when list is smaller (no crash, no blank).
3. `showMore()` beyond list length clamps to full list; `hasMore` becomes false.
4. `showLess()` resets to `initial`.
5. Compressed email row: tapping shows full snippet + why-not-shown reason; second tap collapses.
6. Filter change (TasksView tab/course, MailSync filter) resets window to initial (don't show stale expanded window over newly filtered data).

---

### Task 1: useListWindow hook + tests

**Files:**
- Create: `src/lib/useListWindow.ts`
- Create: `src/lib/__tests__/useListWindow.test.ts`

**Interfaces:**
- Produces: `useListWindow<T>(items: T[], opts?: { initial?: number; step?: number }): { visible: T[]; shown: number; hasMore: boolean; showMore: () => void; showLess: () => void; reset: () => void }`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, it, expect } from 'vitest' // or tsx --test style per codebase
import { renderHook, act } from '@testing-library/react' // check codebase test style; adapt to existing tsx test runner
```

Use the codebase's existing test style (tsx --test, plain asserts per package.json test script). Example assertions:
- `visible` length equals `initial` on mount.
- `hasMore` true when items > initial.
- After `showMore()`, `visible` length = initial + step (clamped at items.length), `hasMore` false when exhausted.
- After `showLess()`, `visible` length = initial.
- `reset()` returns to initial.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/lib/__tests__/useListWindow.test.ts` (or full `npm test`)
Expected: FAIL — `useListWindow` not defined / no such module.

- [ ] **Step 3: Implement `useListWindow`**

```ts
import { useCallback, useState } from 'react'

export function useListWindow<T>(items: T[], { initial = 6, step = 6 } = {}) {
  const [shown, setShown] = useState(Math.min(initial, items.length))
  const visible = items.slice(0, shown)
  const hasMore = shown < items.length
  const showMore = useCallback(() => setShown(s => Math.min(s + step, items.length)), [items.length, step])
  const showLess = useCallback(() => setShown(Math.min(initial, items.length)), [initial, items.length])
  const reset = useCallback(() => setShown(Math.min(initial, items.length)), [initial, items.length])
  return { visible, shown, hasMore, showMore, showLess, reset }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test` → `tests 429 pass 0 fail` (428 + new hook tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/useListWindow.ts src/lib/__tests__/useListWindow.test.ts
git commit -m "feat(ux): add useListWindow hook for bounded lists"
```

---

### Task 2: TasksView — window tasks + announcements

**Files:**
- Modify: `src/components/TasksView.tsx`

**Interfaces:**
- Consumes: `useListWindow` from `../lib/useListWindow`
- Produces: windowed `filteredList` and `filteredAnnouncements` rendering with "Show more" / "Show less" buttons.

- [ ] **Step 1: Write the failing test**

Existing TasksView tests (if any) assert full list render. Add assertion that only `initial` items render by default and a "Show more" button exists. Check `src/lib/__tests__` for TasksView coverage; add if missing.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test` → relevant TasksView test FAILS.

- [ ] **Step 3: Implement windowing in TasksView**

Wrap `filteredList` and `filteredAnnouncements` with `useListWindow`; render `visible` slice; add "Show more (+N)" / "Show less" buttons below each list; reset window on `tab` or `courseFilter` change.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test` → all TasksView tests pass; total 429+ green.

- [ ] **Step 5: Commit**

```bash
git add src/components/TasksView.tsx
git commit -m "fix(ux): window TasksView task and announcement lists"
```

---

### Task 3: MailSyncPanel — window email queue + compress rows

**Files:**
- Modify: `src/components/MailSyncPanel.tsx`

**Interfaces:**
- Consumes: `useListWindow` from `../lib/useListWindow`
- Produces: email queue rendered as compressed rows (sender · subject · date · 1 line) with tap-to-expand showing snippet + why-not-shown reason; windowed via `useListWindow`, replacing hard `slice(0, 100)`.

- [ ] **Step 1: Write the failing test**

Assert compressed row renders sender/subject/date on one line; tap expands to show snippet; window caps at `initial` items with "Show more".

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test` → new MailSyncPanel row-compression/window test FAILS.

- [ ] **Step 3: Implement compressed rows + window**

Replace `filtered.slice(0, 100).map(...)` with `useListWindow(filtered)`. Render each row compressed: `sender · subject · date` on one line, truncate subject; expandable on tap to reveal snippet + `whyNotShown(d)` reason. Keep 44px tap target.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test` → all green.

- [ ] **Step 5: Commit**

```bash
git add src/components/MailSyncPanel.tsx
git commit -m "fix(ux): compress email-queue rows and window the list"
```

---

### Task 4: ClassroomFeedPanel — window per-course posts

**Files:**
- Modify: `src/components/ClassroomFeedPanel.tsx`

**Interfaces:**
- Consumes: `useListWindow` from `../lib/useListWindow`
- Produces: per-course posts windowed at `initial`, replacing hard `g.posts.slice(0, 20)`.

- [ ] **Step 1: Write the failing test**

Assert only `initial` posts render per course by default; "Show more" expands.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test` → FAILS.

- [ ] **Step 3: Implement windowing**

Wrap per-course `g.posts` with `useListWindow`; render visible slice; add per-course "Show more"/"Show less".

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test` → all green.

- [ ] **Step 5: Commit**

```bash
git add src/components/ClassroomFeedPanel.tsx
git commit -m "fix(ux): window ClassroomFeedPanel per-course posts"
```

---

### Task 5: Audit TimetableView + LifeView; apply window where >8 items

**Files:**
- Modify: `src/components/TimetableView.tsx` (if needed)
- Modify: `src/components/LifeView.tsx` (if needed)

**Interfaces:**
- Consumes: `useListWindow` from `../lib/useListWindow`
- Produces: any single list exceeding ~8 items windowed; otherwise unchanged.

- [ ] **Step 1: Audit**

Render-trace TimetableView and LifeView lists (TimetableView.tsx ~1851 lines, LifeView.tsx ~3595 lines). Identify lists without `slice`/`window` caps that can exceed ~8 items.

- [ ] **Step 2: Apply window where needed**

Add `useListWindow` to each over-long list with "Show more"/"Show less".

- [ ] **Step 3: Run gates**

Run: `npx tsc --noEmit` clean / `npm test` 429+ green / `npm run build` green.

- [ ] **Step 4: Commit**

```bash
git add src/components/TimetableView.tsx src/components/LifeView.tsx
git commit -m "style(ux): window long lists in TimetableView and LifeView"
```

---

### Task 6: Gates + DESIGN_NOTES.md + per-workstream report

**Files:**
- Modify: `DESIGN_NOTES.md` (root)
- Create: `docs/superpowers/reports/2026-12-21-workstream-4-pagination.md` (per-workstream report)

**Interfaces:** none (documentation).

- [ ] **Step 1: Run final gates**

Run: `npx tsc --noEmit` / `npm test` (expect 429+ pass, 0 fail) / `npm run build` (includes build:server) green.

- [ ] **Step 2: Update DESIGN_NOTES.md**

Record pagination hook, applied views, row-compression behavior, and the "no screen > ~2 phone screens" rule.

- [ ] **Step 3: Write per-workstream report**

Summarize Workstream 4: what changed, before/after screen counts, gates results, what's deferred.

- [ ] **Step 4: Commit**

```bash
git add DESIGN_NOTES.md docs/superpowers/reports/2026-12-21-workstream-4-pagination.md
git commit -m "docs(ux): record pagination design notes and workstream 4 report"
```

---

**Execution method:** You have not specified subagent-driven or native. Plan complete and saved to `docs/superpowers/plans/2026-12-21-global-pagination.md`. Please review the plan. Does it capture what you want, and which execution approach should we use?

- **Subagent-driven** — fresh subagent per task + fresh reviewer between tasks; whole-branch review at end. Most thorough; fresh context per task/review.
- **Native** — I implement every task myself in this session, then one fresh reviewer checks the whole branch. Cheapest/fastest; no independent review until the end.

For this plan I recommend **Native** — 6 tightly coupled tasks sharing the `useListWindow` interface; a shipped mistake (e.g., stale window over filtered data) is cheap to catch with one end-to-end gate run, and the plan already pins every interface.

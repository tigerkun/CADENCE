# DESIGN_NOTES — Cadence "Warm Editorial Minimalism" UI overhaul

## Token system (extends existing files — no parallel system created)

**src/index.css** (`:root` / `.dark` CSS vars):
- Surfaces: `--cadence-bg` #FFFFFF/#181614, `--cadence-bg-soft` #FAF9F7/#211E1B, `--cadence-bg-linen` #F6F4F0/#2A2723
- Ink: `--cadence-ink` #1F1D1B/#EDEADD, `--cadence-ink-soft` #6E6962/#A8A29A, `--cadence-ink-faint` #9E968A/#7A7268
- Accent (one warm sage): `--cadence-accent` #6F745B/#8A917B, `--cadence-accent-hover` #5C614A/#A3AB94, `--cadence-accent-text` #6F745B/#A3AB94, `--cadence-accent-bg` #EAE5DC/#3A342C
- Hairline: `--cadence-border` #E7E3DA/#33302C, `--cadence-border-focus` #6F745B/#8A917B
- Type scale: `--text-eyebrow` 0.75rem, `--text-display-sm` 1.5rem, `--text-display` 2rem, `--text-display-lg` 2.75rem
- `--font-display` switched to `ui-serif, Georgia, ...` (serif display for titles); `--font-body` stays DM Sans. Already-loaded fonts in `src/fonts.ts` reused — no new dependency added (serif via system stack per brief fallback guidance).

New utilities: `.text-eyebrow`, `.text-display-sm/lg`, `.text-ink-soft`, `.text-ink-faint`, `.cadence-hairline`, `.cadence-panel` (soft fill + hairline border, no shadow), `.cadence-hero-card` (flat panel, gradient removed).

Motion: kept existing gentle cubic-bezier (<350ms) and spring overshoot only for mascot/button press; `prefers-reduced-motion` respected (existing `index.css` block).

**src/lib/uiPrefs.ts** — untouched (accent presets remain for user theme picker; `--cadence-accent` vars now drive defaults).

## Before/after per screen

**TodayView** (`src/components/TodayView.tsx`)
- Before: bordered card chrome (`bg-white/border-[#E4E7EF]`), heavy shadows, blue `#2563EB`/`#DDD6FE` gradients, `text-xl` sans headlines.
- After: flat `cadence-panel` surfaces, hairline borders, sage accent, editorial hero (`text-eyebrow` "YOUR DAY" + serif `text-display` headline + mono date line), flat warm wake banner (gradient removed), soft timeline panel, `cadence-hairline` section dividers.

**TasksView**
- Before: pill-shaped filter bar, 10 bordered cards, blue accents.
- After: hairline-underline filter tabs (Pending/Missed/Completed/Announcements, `border-b-2` active indicator), `cadence-panel` inbox/extractor/form sections, eyebrow + serif `text-display` header, serif `text-display-sm` section titles.

**TimetableView**
- Before: pill-shaped 8-subtab bar, 20 bordered cards, blue accents.
- After: hairline-underline subtab bar (all 8 subtabs), flat panels, sage accent borders/dividers, serif header.

**GymMessView**
- Before: pill-shaped gym/mess switch, 11 bordered cards, blue/violet accents.
- After: hairline-underline gym/mess subtabs, day selector keeps `cadence-accent-bg` active pill, flat panels, serif section titles ( eyebrow "GYM & MESS", "EXERCISE LIBRARY", "MESS IMPORT").

**LifeView**
- Before: pill-shaped 8-subtab bar, 36 bordered cards, blue accents.
- After: hairline-underline 8-subtab bar (habits/reminders/payments/health/email/mail/classroom/settings), flat panels, serif header + section titles (eyebrow "LIFE", "HEALTH").

**Shared shell (`src/App.tsx`, `src/index.css`, `src/components/CadenceMascot.tsx`)**
- `cadence-app-bg` now warm linen surfaces; orbs/splash warmed to sage/linen tints; mascot SVG re-colored to warm earthy gradient (#EAE5DC/#6F745B/#5C614A, espresso ink eyes, warm sand ear cups); focus ring uses `--cadence-accent-text`; shadows removed in favor of hairline borders.

## What was deliberately kept (no behavior change)
- All status semantics: attendance green/red, missed/cancelled amber/red, overdue red, synced-green chips — kept as functional meaning, not "decorative accent".
- Splash, mascot float/blink/wave, wake quotes, motivation strip, right-now board, ambient orbs — kept, re-harmonized.
- Dark mode preserved with warm charcoal/espresso surfaces + cream ink.
- `server.ts`, `firestore.rules`, voice executor, auth flows untouched.

## Deferred
- CSP (from earlier PRs, not part of this UI task).
- `@fontsource` serif package (Fraunces/Playfair): not added; Georgia/ui-serif system stack used per brief fallback guidance. Add only if user explicitly approves the dependency.
- Visual screenshot verification via Playwright: app is auth-gated (Google sign-in); no session available, so no fake sign-in. Verification done via code-level audit + grep sweeps of hardcoded colors + tsc/test/build gates. Remaining hardcoded colors are all semantic status colors, intentionally kept.

## Commits (local, not pushed)
- 7c0946b style(ux): warm editorial tokens + TodayView overhaul
- 1928741 style(ux): TasksView editorial overhaul
- f487f41 style(ux): TimetableView editorial overhaul
- 4c884ac style(ux): GymMessView editorial overhaul
- cd90006 style(ux): LifeView editorial overhaul
- 4603dc5 fix(ui): sage default accent preset
- 69c2ab0 docs: record editorial design token system and per-screen rationale
- 84b2bd8 fix(sync): tombstone deleted Classroom tasks to prevent ghost resurrection
- 55a4ec2 fix(sync): local edits survive Firestore watcher round-trip (Bug B)
- dae541c fix(auth): stay signed in until logout; silent Google token refresh
- 5898256 feat(sync): tiered visibility-aware auto refresh + updated Xs ago
- ed37e29 feat(today): allowlist + declutter per Workstream 3
- e7eb6fc style(ux): Timetable + SemesterCalendar declutter

## Final gate status
- `npx tsc --noEmit` — clean
- `npm test` — 421 pass, 0 fail
- `npm run build` — vite + esbuild + PWA generateSW succeeded

Push left to the user (not pushed; `keepalive.yml` and scratch files intentionally uncommitted as before).

## Workstream 1 — Data bugs (root causes & fixes)
**Bug A — Ghost/duplicate tasks resurrect after deletion.** Root cause: `fetchClassroomSync` re-imported every Classroom courseWork on each sync with no deletion record, so a user-deleted task (externalId `classroom_<course>_<cw>`) came back as a brand-new `task_gc_<cw>` on the next sync.
Fix: Added `UserProfile.deletedClassroomExternalIds` tombstone set. `task.delete` records classroom-sourced externalIds (removed on undo). `fetchClassroomSync` skips courseWork whose externalId is tombstoned. Store passes `profile.deletedClassroomExternalIds` to the sync call. Regression test: delete → resync → no reappear; same externalId = one task.

**Bug B — User's own settings/changes disappear intermittently.** Root cause: Firestore collection watchers in `store.tsx` called `setCourses`/`setTasks`/etc. with the raw server array, last-write-wins clobbering local edits (attendance, meals, habits, courses, uiPrefs, tasks, study blocks).
Fix: `mergeServerDocs`/`mergeServerDoc` timestamp-aware merge — server replaces a local doc only when strictly newer by `updatedAtUtc`; ties and missing timestamps keep local; docs created locally but not yet pushed are preserved. Applied to all 17 collection watchers + the uiPrefs single-doc watcher. Per-type merge keys: `id` default, `dateLocal` (DailyMetric/DayOrderOverride), `dayOfWeek` (GymDay). Regression test: local newer wins, server newer wins, tie keeps local, local-only docs preserved, uiPrefs single-doc merge.

## Workstream 2 — Auth & auto-refresh
**Bug C — Repeated "Connect Google" re-auth.** Root cause: on reload after the 55-minute Workspace access-token TTL, `initAuth` reported no token and set `hasGoogleToken=false` even though the Firebase session was still valid, forcing re-auth.
Fix: `hasGoogleToken` now driven by `auth.currentUser` (Firebase session), so reload/tab restore keeps the user signed in until logout. Added `refreshGoogleAccessTokenSilently()` (prompt:'none') used in `runWorkspaceSync`/`runBoundedSync` before declaring expired. `getAccessToken()` no longer destroys the stored token on TTL. Reconnect prompt only when no Firebase session (disconnected) or silent refresh fails (expired). Replaced empty catch blocks on `setPersistence` and Firebase runtime load with logged errors.

**Feature D — Tiered visibility-aware auto refresh.** Replaced fixed 15-min Workspace sync interval:
- Visible/foreground: cheap Firestore-backed state (~15s) + Google-backed sync starting at 1 minute.
- Hidden/background: cheap polling paused; Google sync slows to ~60s.
- Triggers: app open + visibilitychange→visible fire immediate refresh; manual "Sync now" still forces full refresh.
- Adaptive backoff: consecutive Google-sync errors lengthen interval up to 15 min; success resets to foreground interval.
- TodayView sync status shows "updated Xs ago" derived from each source's `lastSyncedAtUtc`.
- Quota ceiling: foreground Google sync starts at 1/min (60/hr per source) with exponential backoff on 429/error; background at 1/min. Cheap Firestore reads at 15s while visible. Real ceiling measured via sync cursors + 429 backoff machinery; document in per-run syncState.

## Workstream 3 — Today allowlist + Timetable/Semester declutter
**TodayView allowlist** (in order): Hero (date + next-class/live banner); Today's Timeline; Next gym/workout focus (one line + start button); Upcoming exam countdown (next exam only); Today's assignments; Unread Gmail today only (capped ~5, merged both duplicate mail blocks, link to full digest in Life → Email). Removed/relocated: Planned Study Blocks → Tasks, Reminders → Life → Reminders, Office Hours Today → Timetable, Recovery & Today's Spend → Life → Health, due-soon recurring chip, both duplicate mail sections. Wake quote + motivation kept as single-line dismissible strips.

**TimetableView:** Weekly grid cell = color chip + name + time + room only (dropped redundant `course.name`). **SemesterCalendarView:** Month cells show workload dot + total count instead of text lines; detail on tap. Focus ring/today badge/override badge use `--cadence-accent*` vars.

## Deferred
- `@fontsource` serif package: not added; Georgia/ui-serif system stack used.
- Playwright visual verification: app is auth-gated; code-level audit + gates used instead.

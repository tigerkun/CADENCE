# DESIGN_NOTES — Cadence "Warm Editorial Minimalism" UI overhaul

## Token system (extends existing files — no parallel system created)

**src/index.css** (`:root` / `.dark` CSS vars):
- Surfaces: `--cadence-bg` #FFFFFF/#181614, `--cadence-bg-soft` #FAF9F7/#211E1B, `--cadence-bg-linen` #F6F4F0/#2A2723
- Ink: `--cadence-ink` #1F1D1B/#EDEADD, `--cadence-ink-soft` #6E6962/#A8A29A, `--cadence-ink-faint` #9E968A/#7A7268
- Accent (one warm sage): `--cadence-accent` #6F745B/#8A917B, `--cadence-accent-hover` #5C614A/#A3AB94, `--cadence-accent-text` #6F745B/#A3AB94, `--cadence-accent-bg` #EAE5DC/#3A342C
- Hairline: `--cadence-border` #E7E3DA/#33302C, `--cadence-border-focus` #6F745B/#8A917B
- Type scale: `--text-eyebrow` 0.75rem, `--text-eyebrow-sm`, `--text-display-sm/lg`, `--text-ink-soft`, `--text-ink-faint`
- `--font-display` switched to `ui-serif, Georgia, ...` (serif display for titles); `--font-body` stays DM Sans. Already-loaded fonts in `src/fonts.ts` reused — no new dependency added (serif via system stack per brief fallback guidance).

**src/lib/uiPrefs.ts** — untouched (accent presets remain for user theme picker; `--cadence-accent` vars now drive defaults).

**Motion:** kept existing gentle cubic-bezier (<350ms) and spring overshoot only for mascot/button press; `prefers-reduced-motion` via the existing `index.css` block.

## Before/after per screen

**TodayView** (`src/components/TodayView.tsx`)
- Before: bordered card chrome, heavy shadows, blue accents, `text-xl` sans headlines.
- After: flat `cadence-panel` surfaces, hairline borders, sage accent, editorial hero (`text-eyebrow` "YOUR DAY" + serif `text-display` headline), flat warm wake banner, soft timeline panel, `cadence-hairline` dividers.
- Bug G: `visibleTimelineItems` now always filters out `isSample` items (previously gated behind `hasSampleData`, so sample mess dishes rendered for real users who had sample data loaded).
- Bug H: `pendingCount` now derived from the same classroom-filtered `visibleTasks` as TasksView's Pending tab (was raw `tasks`, so Today showed 8 while Tasks showed 0 when classroom courses were selected/excluded).

**TasksView**
- Before: pill-shaped filter bar, 10 bordered cards, blue accents.
- After: hairline-underline filter tabs (Pending/Missed/Completed/Announcements), `cadence-panel` sections, eyebrow + serif `text-display` header.

**TimetableView**
- Before: pill-shaped 8-subtab bar, 20 bordered cards, blue accents.
- After: hairline-underline subtab bar (all 8 subtabs), flat panels, sage accent borders/dividers, serif header.

**GymMessView**
- Before: pill-shaped gym/mess switch, 11 bordered cards, blue/violet accents.
- After: hairline-underline gym/mess subtabs, day selector keeps `cadence-accent-bg` active pill, flat panels, serif section titles.

**LifeView**
- Before: pill-shaped 8-subtab bar, 36 bordered cards, blue accents.
- After: hairline-underline 8-subtab bar, flat panels, serif header + section titles.

**Shared shell (`src/App.tsx`, `src/index.css`, `src/components/CadenceMascot.tsx`)**
- `cadence-app_bg` warm linen surfaces; orbs/splash warmed to sage/linen tints; mascot SVG re-colored to warm earthy gradient; focus ring uses `--cadence-accent-text`; shadows removed in favor of hairline borders.

## What was deliberately kept (no behavior change)
- All status semantics: attendance green/red, missed/cancelled amber/red, overdue red, synced-green chips — kept as functional meaning.
- Splash, mascot float/blink/wave, wake quotes, motivation strip, right-now board — kept, re-harmonized.
- Dark mode preserved with warm charcoal/espresso surfaces + cream ink.
- `server.ts` API contracts, `firestore.rules`, voice executor, auth flows untouched (except Bug L auth-refresh additions).

## Workstream 1 — Data bugs (root causes & fixes)

**Bug A — Ghost/duplicate tasks resurrect after deletion.** Root cause: `fetchClassroomSync` re-imported every Classroom `courseWork` on each sync with no deletion record, so a user-deleted task (externalId `classroom_<course>_<cw>`) came back as a new `task_gc_<cw>` on the next sync.
Fix: added `UserProfile.deletedClassroomExternalIds` tombstone set; `task.delete` records classroom-sourced externalIds (removed on undo); `fetchClassroomSync` skips courseWork whose externalId is tombstoned; store passes `profile.deletedClassroomExternalIds` to the sync call. Regression test: delete → resync → no reappear; same externalId = one task.

**Bug B — User's own settings/changes disappear intermittently.** Root cause: Firestore collection watchers in `store.tsx` called `setCourses`/`setTasks`/etc. with the raw server array, last-write-wins clobbering all local edits.
Fix: `mergeServerDocs`/`mergeServerDoc` timestamp-aware merge — server replaces a local doc only when strictly newer by `updatedAtUtc`; ties and missing timestamps keep local; docs created locally but not yet pushed are preserved. Applied to all 17 collection watchers + the uiPrefs single-doc watcher. Per-type merge keys: `id` (default), `dateLocal` (DailyMetric/DayOrderOverride), `dayOfWeek` (GymDay).

**Bug G — Sample data leaks into live views.** Root cause: TodayView rendered `isSample` timeline items regardless of `hasSampleData`, so sample mess dishes rendered for real users who had sample data loaded.
Fix: `visibleTimelineItems` now always filters out `isSample` items (sample never renders in the live timeline); live banner, class counts, and now-board all use the filtered list. `hasSampleData` still gates the sample banner/Setup Wizard only.

**Bug H — Count inconsistency (Today 8 pending vs Tasks "Pending (0)").** Root cause: TodayView computed `pendingCount` from raw `profile.selectedClassroomCourseIds` (empty until user confirms selection) while TasksView used `classroomSelection.selectedIds` (resolved via `resolveClassroomSelectionState`, includes preselected courses). With `selectedClassroomIds.size === 0`, TodayView let ALL classroom tasks through including ghosts, while TasksView filtered them.
Fix: TodayView now calls `resolveClassroomSelectionState` (same as TasksView) and uses `classroomSelection.selectedIds`/`excludedClassroomIds` for `visibleTasks`. `pendingCount` is derived from `activeRanked.filter(!isOverdue)` on `visibleTasks`, matching TasksView exactly.
Self-heal: `deletedClassroomExternalIds` (profile field) is filtered in `visibleTasks` (both views). On load, a self-heal useEffect tombstones classroom tasks whose `classroomCourseId` is not in `activeClassroomIds` (course removed from Classroom), adding their externalIds to `deletedClassroomExternalIds` so they never resurface.
Regression test: TodayView with an excluded-classroom pending task and a non-excluded pending task renders only the non-excluded one.

**Bug I — Timetable duplicate labels.** Root cause: busy labels composed as `` `${cls.code} ${cls.name}` ``, duplicating when the code was already part of the name.
Fix: `courseLabelText(code, name)` returns `name` once when it already starts with/equals the code, else `` `${code} ${name}` ``; used in `queryTodaySchedule` busy labels. Regression test: `code === name` → single label; code-prefix name → name once; distinct code+name → both once.

## Workstream 2 — Auth & auto-refresh

**Bug C — Repeated "Connect Google" re-auth.** Root cause: on reload after the 55-minute Workspace access-token TTL, `initAuth` reported no token and set `hasGoogleToken=false` even though the Firebase session was still valid, forcing re-auth.
Fix: `hasGoogleToken` now driven by `auth.currentUser` (Firebase session), so reload/tab restore keeps the user signed in until logout. Added `refreshGoogleAccessTokenSilently()` (prompt:'none') used in `runWorkspaceSync`/`runBoundedSync` before declaring expired. `getAccessToken()` no longer destroys the stored token on TTL. Reconnect prompt only when no Firebase session (disconnected) or silent refresh fails (expired). Replaced empty catch blocks on `setPersistence` and Firebase runtime load with logged errors.

**Feature D — Tiered visibility-aware auto refresh.** Replaced fixed 15-min Workspace sync interval:
- Visible/foreground: cheap Firestore-backed state (~15s) + Google-backed sync starting at 1 minute.
- Hidden/background: cheap polling paused; Google sync slows to ~60s.
- Triggers: app open + visibilitychange→visible fire an immediate refresh; manual "Sync now" still forces full refresh.
- Adaptive backoff: consecutive Google-sync errors lengthen interval up to 15 min; success resets to foreground interval.
- TodayView sync status shows "updated Xs ago" derived from each source's `lastSyncedAtUtc`.

**Bug L — Gmail sync fails after fresh sign-in (access token expires ~1h).** Root cause: Google Workspace access token expires hourly and Firebase does not refresh it client-side.
PHASE C fix: server-side OAuth refresh-token flow.
- `server.ts`: `GET /api/google/auth` (start server-side OAuth with `access_type=offline` + `prompt=consent`), `GET /api/google/callback` (exchange code, store refresh token per Firebase UID in `serverOnly/{uid}/docs/googleRefreshToken`, verify granted scopes include `gmail.readonly` via tokeninfo), `POST /api/google/access-token` (verify Firebase ID token, exchange stored refresh token for a fresh access token).
- `src/services/firebase.ts`: `refreshGoogleAccessTokenFromServer()` POSTs `/api/google/access-token` with the Firebase ID token and caches the minted access token.
- `src/services/store.tsx`: `runWorkspaceSync`/`runBoundedSync` refresh via the server-stored refresh token (falling back to silent popup) when the cached access token is expired, so sync no longer fails after ~1h.
- Console setup: create a Google Cloud OAuth web client (`access_type=offline`, `prompt=consent`, scopes incl. `gmail.readonly`), set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on the server, ensure Firestore server-side write (service account/ADC) is available. Code is live but dormant until env vars are set.

## Workstream 3 — Today allowlist + Timetable/Semester declutter

**TodayView allowlist** (in order): Hero (date + next-class/live banner); Today's Timeline; Next gym/workout focus (one line + start button); Upcoming exam countdown (next exam only); Today's assignments; Unread Gmail today only (capped ~5, merged both duplicate mail blocks, link to full digest in Life → Email).
Removed/relocated: Planned Study Blocks → Tasks, Reminders → Life → Reminders, Office Hours Today → Timetable, Recovery & Today's Spend → Life → Health, due-soon recurring chip, both duplicate mail sections. Wake quote + motivation kept as single-line dismissible strips.

**TimetableView:** Weekly grid cell = color chip + name + time + room only (dropped redundant `course.name`). **SemesterCalendarView:** Month cells show workload dot + total count instead of text lines; detail on tap. Focus ring/today badge/override badge use `--cadence-accent*` vars.

## Bug F — Email queue dedupe (present, partial)
`buildEmailReviewItemFromExtraction` now flags an item as `duplicateOf` an already-queued item when sender+subject+dateLocal match under a different Gmail messageId, and `pullGmailDigest` skips `duplicateOf` items. `dedupeEmailQueue` compacts the EXISTING queue on load: groups by (sender+subject+date) signature, keeps newest, marks rest `dismissed`. Stops NEW duplicates and cleans up existing ones (e.g. 124 in Email queue).

## Workstream 4 — Global pagination (clutter fix)

Shared client-side `useListWindow` hook (`src/lib/useListWindow.ts`) renders ~6 items per list with "Show more"/"Show less", resetting on tab or filter change. Pure `windowSlice` math unit-tested.

- **TasksView** (`src/components/TasksView.tsx`): tasks and announcements lists windowed instead of render-all.
- **MailSyncPanel** (`src/components/MailSyncPanel.tsx`): email-queue rows compressed to `sender · subject · date` (1 line), tap to expand full snippet + why-not-shown reason + "Open in Gmail"; window replaces hard `slice(0, 100)`.
- **ClassroomFeedPanel** (`src/components/ClassroomFeedPanel.tsx`): per-course posts windowed via `CoursePosts` subcomponent, replacing hard `slice(0, 20)`.
- Already bounded (unchanged): TodayView (`+N more` sentinel, unread mail capped ~5).

No new deps; no server.ts contract change; data painted from in-memory cache (instant, offline-capable).

## Workstream 5 — Gym × Mess intertwined

**gymRoutineParser** (`src/lib/gymRoutineParser.ts`): pure deterministic NL-blob parser (no AI, no new deps) — splits blob into terms, matches `CURATED_EXERCISES`, distributes across the week avoiding same muscle group on consecutive days (max 3/day), schedules at default 17:30–18:30. Unit-tested (12 tests).

**GymMessView** (`src/components/GymMessView.tsx`):
- Build weekly plan from routine blob (textarea + Build plan → `saveGymDay` upsert by weekday).
- Supplement CRUD + scheduled reminders (`scheduleCadenceAlert`, weekly BYDAY, duplicate-guarded).
- USDA FDC nutrition badge per meal (`GET /api/usda/foods?query=` server proxy, USDA_FDC_KEY server-side, retry + fallback, labeled "estimate" + FITNESS_DISCLAIMER, no medical claims).
- Daily recommendation shows when (longest timetable free period for the weekday) + why (recovery + nearest mess window).
- My Week subtab (Mon–Sun cards: gym focus/exercises, mess meals, due supplements; inline edit gym focus).

**Store**: `Supplement` type, optional `supplements` field, `supplements` state + `saveSupplements` (`supplements.save` action, voice policy blocked, persist + undo).

server.ts: one new GET route `/api/usda/foods?query=`. API contracts otherwise unchanged.

## Workstream 6 — Living background + animated mascot

**CadenceMascot** (`src/components/CadenceMascot.tsx`): restructured to nested transform layers
(wrap=float, inner=fidget, eyes=blink, pupils=think-dart) so animations compose. Contrast fixed
(darkened body gradient + hairline stroke per theme; visible on white and dark). Added idle fidget
(slow tilt/nod). Reaction classes: `--celebrate` (bounce) + `--thinking` (sway + pupil dart).

**App.tsx**: celebrate fires briefly when any task transitions incomplete → complete; thinking while
`fullSyncRunning`/any sync source syncing/errored; passed to all 3 CadenceMascot instances.

**index.css**: celebrate/think-sway/think-dart keyframes + reaction overrides; time-of-day orb tint
overrides (`data-cadence-tod` = morning/midday/evening/night); gentle scroll parallax on a single
orb-container transform layer; all motion disabled under `prefers-reduced-motion`.

server.ts, firestore.rules, voice executor, auth internals untouched. No new deps.

## GATES (run after EVERY commit)
- `npx tsc --noEmit` — clean
- `npm test` — 478 pass, 0 fail
- `npm run build` — vite + esbuild + PWA generateW succeeded

## Commits (pushed to origin main up to 69c2ab0; Bugs E–L commits are LOCAL, not pushed)
Pushed (earlier editorial UI work): 7c0946b, 1928741, f487f41, 4c884ac, cd90006, 4603dc5, 69c2ab0.
LOCAL (not pushed):
- 50c7e7e fix(sync): exclude previous-term Classroom classes when no term configured (Bug E)
- d4e16df fix(ux): quarantine sample data + align Today pending count with TasksView (Bug G, Bug H)
- 427977f fix(sync/ux): Bugs E-H — classroom tombstones, Tasks pending sync, email dedupe compaction (Bug E/G/H/F)
- f31f7b7 fix(infra): bound rate-limit map + run bundled server in prod (infra, prior session)
- 4f47137 feat(ux): add useListWindow hook for bounded lists (Workstream 4)
- 81ba0b9 fix(ux): window TasksView task and announcement lists (Workstream 4)
- 901fc52 fix(ux): window email queue + compress rows to sender·subject·date (Workstream 4)
- e37e863 fix(ux): window ClassroomFeedPanel per-course posts (Workstream 4)
- 5dda369 feat(ux): add gymRoutineParser — NL blob → per-day gym plan (Workstream 5)
- dae0da8 feat(ux): Gym Mess — build weekly plan from NL routine blob (Workstream 5)
- 0b6ff18 feat(ux): store — supplements list + saveSupplements action (Workstream 5)
- 55d94a7 feat(ux): supplement list + scheduled reminders in Gym Mess (Workstream 5)
- eb7e4b9 feat(ux): mess nutrition estimates via USDA FDC (Workstream 5)
- 67c80a3 fix(ux): daily gym recommendation shows when + why (Workstream 5)
- 3d99082 feat(ux): My Week plan subtab, editable per day (Workstream 5)
- fb35489 docs(ux): record Workstream 5 gym×mess design, plan, and report (Workstream 5)
- 24c37f7 feat(ux): mascot contrast fix + idle fidgets (Workstream 6)
- 6c0891b feat(ux): mascot reactions + time-of-day tint + scroll parallax (Workstream 6)
- 471a3a5 feat(notifications): add notificationScheduler pure functions + tests (Workstream 7)
- 46ade5a feat(notifications): visibility-gated scheduler + fire loop (Workstream 7)
- 3a409c7 fix(ux): start notification scheduler only when permission granted (Workstream 7)
- 5df34ac feat(notifications): per-type toggles + permission-from-toggle-only (Workstream 7)

## Workstream 7 — Motivational notifications

**notificationScheduler** (`src/lib/notificationScheduler.ts`): client-side local
notifications (Notification API) as the PWA baseline — works without server
push. Polls `/api/alerts/reminder-plan` every 60s only while the tab is
visible (plus once on visibilitychange→visible; no background polling,
kills battery drain). Fires morning_brief (today's classes + next exam,
one push at 08:00), exam nudges (T-7/T-3/T-1 from academicEvents), and
day_recap (evening: attended/missed, tasks done, streak at 20:00), plus
pre-class reminders from reminder-plan `class` entries. Dedupe per
`kind:localDate` in localStorage (pruned >2 days); `localFiredToday`
counter resets on localDate change (separate from server
pushesSentToday); respects per-kind toggles, quiet hours, daily cap, and
new W7 per-type toggles. Permission is never auto-prompted on app open —
requested only from the morning-brief toggle in Settings when
`Notification.permission === 'default'`.

**App.tsx**: starts the scheduler when `Notification.permission ===
'granted'`, stops otherwise/on unmount; reads per-type toggles from
localStorage each tick (changes take effect without restart).

**NotificationsSettingsPanel.tsx**: Local notification categories section
(morning_brief, exam, day_recap, pre_class) persisted to localStorage;
`handleEnableNotifications` requests permission only when state is
`default`.

Web Push closed-app path (existing VAPID + sw-push.js + cron tick) is
unchanged and remains the only closed-app path on iOS. iOS honest
constraint documented. server.ts, firestore.rules, voice executor, auth
internals untouched. No new deps.

## Workstream 9 — Mobile density & tap-target sweep

All code-only, no browser verification needed (live-browser items deferred
to DEFERRED_WEB_VERIFICATION.md).

**44px min tap targets** (padding/min-h over layout changes; no horizontal
scroll regression by review):
- TodayView: timeline sign-in / "Open Mail" text buttons → min-h-[44px].
- DailyHabitsPanel: Test Nudge, category tabs, habit delete, quick-add chips → 44px.
- DayDetailSheet: attendance present/missed/cancelled toggles, task complete,
  open-in-calendar, reminder Done/+1d, show hidden layers → 44px.
- GymMessView: gym split preset chips, favorite-dish input + Add → 44px.
- TasksView: announcement Show more/Show less → 44px.
- ClassroomFeedPanel: course groups already default-collapsed (`useState(false)`);
  Show more/Show less → 44px.
- VoiceCaptureSheet, GlobalSearchModal, TimetableView, BillSplittingPanel,
  AcademicCalendarImportModal: sub-44px buttons/inputs → 44px.

**Email compact mode** (MailSyncPanel): `compactMail` toggle; compact rows render
`sender · subject · date` on one line with tap to expand, alongside existing
cards. Sync buttons → 44px.

**Settings collapsible sections** (LifeView): right column grouped into
collapsible `<details>` sections — Account (Google Account & App Install),
Data & Sync (Backup & Privacy), Danger (Delete All My Data); left column keeps
existing collapsibles (Gym/Mess/Money, Planner/sync/feature controls).

## Workstreams 10–14 — Correctness, Accessibility, Performance, Offline, Regression

**W10 Correctness sweep (pattern audit, no browser):**
- useListWindow: all 5 call sites render `window.visible`, not raw arrays (TasksView announcements, Classroom feed, MailSync, LifeView email/payment/digest). No dead-window bug.
- Client fetch URLs vs server.ts routes: all `/api/` client fetches match an existing server route; no dead GET (e.g. `/api/alerts/reminder-plan` is POST upload only). No mismatches.
- Unbounded `.map` renders of user data: all user-data lists are windowed via useListWindow or bounded fixed arrays. No uncapped render-all.
- Hooks in `.map`/conditionals (React #310): none found.
- Four-places store slices: already consistent (Supplements bug fix established useState + applyStatePatch + snapshot + Firestore listener).

**W11 Accessibility (code-level):**
- Icon-only buttons: none missing `aria-label`.
- focus-visible rings present on toggle switches (DailyHabitsPanel, SemesterCalendarView).
- Form inputs use label/`aria-label` patterns throughout.

**W12 Performance & bundle:** build green; only >500kB chunk is the Firebase SDK (essential, loaded upfront for auth) — pre-existing, acceptable per gates. No new deps; no trivially-safe dynamic-import split beyond existing lazy imports (emailDigest/syncFirestore/audioQueue already flagged INEFFECTIVE_DYNAMIC_IMPORT).

**W13 Offline & sync resilience:** syncEngine backoff (backoffUntilUtc/nextBackoffMs, skip-while-backing-off), store offline listeners + queued writes + "retry on focus/online" + snapshot offline cache; sync cursors self-throttle. No code change needed.

**W14 Regression & docs:** full gates green (tsc clean, 489 pass/0 fail, build succeeded). Live-browser verification items deferred to DEFERRED_WEB_VERIFICATION.md.

## GATES (run after EVERY commit)

Push left to the user (Bugs E–L are committed locally but NOT pushed; `keepalive.yml` and scratch files intentionally uncommitted as before).

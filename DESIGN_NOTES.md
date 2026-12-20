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

## Final gate status
- `npx tsc --noEmit` — clean
- `npm test` — 412/412 pass, 0 fail
- `npm run build` — vite + esbuild + PWA generateSW succeeded

Push left to the user (not pushed; `keepalive.yml` and scratch files intentionally uncommitted as before).

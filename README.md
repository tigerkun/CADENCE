# Cadence — Personal Student Hub PWA

Cadence is a local-first, single-user iPhone PWA built for Indian college students to manage classes, attendance, deadlines, voice-to-task capture, gym workouts, hostel mess menus, personal finances, and background Web Push reminders.

## Key Capabilities
- **Zero-Tap Today Dashboard:** Chronological Now/Next timeline (dimmed past, highlighted active/next), Tomorrow preview, Recovery baseline, Mess countdown, Daily Habits, and 8:00 PM in-app nudge.
- **Timetable, Attendance & Semester Calendar:** Weekly grid with Working-Saturday day-order swaps, 75% attendance target & safe-bunk math, Month View, Semester Wall Overview, crunch-week detection, `.ics` export, and landscape print CSS.
- **Voice-to-Task & Voice Command Assistant:** Single multimodal Gemini call (`gemini-4-hydrogen` / `gemini-3.1-flash-lite`), deterministic relative-date resolution in code, course acronym/professor linking with ambiguity chips, 68 typed actions + 27 read-only queries, 20-item LIFO/FIFO undo stack, and offline IndexedDB queue.
- **Gym, Health & Mess:** 50 curated exercises with deterministic equipment/rotation/recovery selection, multi-session logging (`kg`/`lb`, PRs), end-timestamp rest timer, Apple Health iOS Shortcut webhook (`POST /api/health`, 0 AI quota), manual Screen Time confirm sheet, and 1–4 week rotating mess menu.
- **Money, Gmail Digest & Extras (X1–X10):** Local Indian bank/UPI regex parser, read-only Gmail digest (`gmail.readonly` + Paste Email fallback), Plan My Day/Week, Focus Sessions, Exam Prep, Grades Tracker, Personal Reminders, Course Contacts, Bill Splitting, Google Drive Backup (`drive.file`), Customization Pack, and S7-lite Web Push (`POST /api/cron/tick`).

## Architecture & AI Studio Compatibility
- **Frontend:** React 19, Vite 8, Tailwind CSS v4, `vite-plugin-pwa` (Workbox `generateSW` + `public/sw-push.js`).
- **Backend (`server.ts`):** Express server serving Vite in dev and gzipped `dist/` in production on `PORT` (default `3000`).
- **Security (Personal-Use Mode N1–N3):**
  - `GEMINI_API_KEY`, `SHORTCUT_SECRET`, `CRON_SECRET`, and `VAPID_PRIVATE_KEY` stay strictly server-side.
  - Owner-only `firestore.rules` with `/serverOnly/**` client-denied.
  - Atomic Firestore REST daily AI call quota (`users/{uid}/settings/aiDailyQuota`, fail-closed).

## Environment Setup
Copy `.env.example` to `.env` and fill in your values:
- `GEMINI_API_KEY` — Server-side Gemini API key.
- `ALLOWED_USER_EMAIL` / `ALLOWED_USER_UID` — Personal Google account allowlist.
- `SHORTCUT_SECRET` — Random `>= 16` char secret for iOS Shortcuts (`/api/health`, `/api/ai/extract`).
- `BACKGROUND_ALERTS`, `CRON_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` — Optional S7-lite Web Push alerts (see [docs/BACKGROUND_ALERTS_SETUP.md](docs/BACKGROUND_ALERTS_SETUP.md)).

## Installing
Use **Bun** (recommended — matches Google AI Studio's build environment and uses `bun.lock`):
```bash
bun install --frozen-lockfile
```
If you use **npm** locally instead of Bun, pass `--legacy-peer-deps`:
```bash
npm install --legacy-peer-deps
```
This is required because `@firebase/rules-unit-testing@4.0.0` declares `peer firebase@"^11.0.0"` while the app uses `firebase@^13.4.0`, which causes a strict `ERESOLVE` peer-dependency conflict under plain `npm install`.

## Local Development & Verification
```bash
npm install --legacy-peer-deps
npm run dev          # Express + Vite middleware on http://localhost:3000
npm run lint         # tsc --noEmit
npm test             # tsx --test unit & integration suites
npm run build        # Production Vite + Workbox PWA build
npm run test:rules   # Firestore emulator rules tests (requires Java + Firebase CLI)
```

## Documentation
- [WORKLOG.md](WORKLOG.md) — Stage-by-stage build log and metrics.
- [AUDIT.md](AUDIT.md) — Requirement traceability matrix and defect resolution log.
- [ROLLBACK.md](ROLLBACK.md) — Per-stage commit history and rollback procedures.
- [MANUAL_TEST_IPHONE.md](MANUAL_TEST_IPHONE.md) — Physical iPhone Safari & Home Screen PWA verification checklist.

# Cadence S7-lite Background Alerts — Setup Guide (No Google Cloud Console Required)

**S7-lite** sends background Web Push notifications for **Cadence-originated reminders** while the app is closed — **without** needing Google Cloud Console, OAuth Web Clients, or Cloud Scheduler.

- **Defaults OFF:** Until you set the server secrets below, flip `BACKGROUND_ALERTS=on`, and enable the in-app **Background alerts master switch**, Cadence sends **zero** background notifications and behaves identically to before.
- **Unused variables:** `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and `TOKEN_ENCRYPTION_KEY` are intentionally **unused** in S7-lite (setting them to `"unused"` or leaving them blank is completely ignored).

---

## What S7-lite Covers (and What It Does Not)

- **Covered (Cadence-originated reminders, rebuilt on data changes and nightly for the next 48 hours):**
  - Upcoming classes (with walk time + lead minutes, skipping holidays and exam weeks)
  - Mess meal windows (respecting skipped meals and off-dates)
  - Task due-soon reminders & 8:00 PM homework nudge
  - Personal recurring reminders
  - Study plan blocks
  - Gym sessions
  - Exam countdowns (24h and 3h before)
- **Not covered (new emails & Google Classroom assignments):**
  - S7-lite does **not** poll Gmail or Google Classroom in the background.
  - Keep notifications enabled in the native iPhone **Mail / Gmail** and **Google Classroom** apps for instant background alerts.
  - When you open Cadence, it still displays **"New since last open"** markers and your Gmail digest as before.

---

## Step 1 — Generate VAPID Keys & `CRON_SECRET` (`NEEDS-USER`)

Run these two commands in any terminal (never commit the outputs to git):

```bash
# 1. Generate standard Web Push VAPID public + private keys
npx web-push generate-vapid-keys

# 2. Generate a strong shared secret (>= 32 chars) for X-Cron-Secret
openssl rand -hex 32
```

---

## Step 2 — Configure Server Environment Variables (`NEEDS-USER`)

Set these server-side environment variables in your AI Studio Publish / hosting environment:

| Variable | Example / Value | Notes |
| --- | --- | --- |
| `ALLOWED_USER_EMAIL` | `you@gmail.com` | Your Google sign-in email |
| `ALLOWED_USER_UID` | `abc123...` | Your Firebase Auth UID |
| `CRON_SECRET` | `<64-char hex>` | From Step 1 (sent via `X-Cron-Secret` header) |
| `VAPID_PUBLIC_KEY` | `B...` | From Step 1 (public key served via `/api/push/vapid-public-key`) |
| `VAPID_PRIVATE_KEY` | `...` | From Step 1 (server-only, never in client bundle) |
| `VAPID_SUBJECT` | `mailto:you@gmail.com` | Contact URI required by the Web Push spec |
| `BACKGROUND_ALERTS` | `off` → set `on` in Step 5 | Global server kill switch (defaults `off`) |

> Leave `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and `TOKEN_ENCRYPTION_KEY` unset or `"unused"`.

---

## Step 3 — Verify Production Server-to-Firestore Auth for `/api/cron/tick`

Cadence stores your 48-hour reminder plan (`serverOnly/{uid}/docs/reminderPlan`), push subscriptions (`serverOnly/{uid}/docs/pushSubscriptions`), and alert state (`serverOnly/{uid}/docs/alertState`) under `/serverOnly/**`, which Firestore security rules deny to all browser clients.

Because cron requests (`POST /api/cron/tick`) arrive with `X-Cron-Secret` (no logged-in browser Firebase ID token), the Node server authenticates to Firestore in this exact order:

1. **Service Account JSON (if provided):** Reads `FIREBASE_SERVICE_ACCOUNT_JSON` (inline JSON) or `GOOGLE_APPLICATION_CREDENTIALS` (file path) and exchanges a signed RS256 JWT for a Firestore `datastore` OAuth token.
2. **Cloud Run Application Default Credentials (ADC — automatic on Cloud Run / AI Studio Publish):** Requests a short-lived access token from the GCP Metadata Server (`http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token`).
3. **Never fails silently:** If neither credential works (or if Firestore returns HTTP 401/403), both **Life → Settings → Deployment Check** (under *Cron Firestore Auth*) and `POST /api/cron/tick` (HTTP `503`) show the exact failure reason.

### How to Check & Fix Production Firestore Auth
1. Open your published URL → **Life → Settings → Deployment Check** and inspect **Cron Firestore Auth**.
2. If it says **`Ready`** (`adc_metadata` or `service_account_json`), no extra credential work is needed!
3. If it shows **`Credentials Missing / Error`**:
   - **If you have a Firebase Service Account JSON key** (downloaded from Firebase Console → Project Settings → Service Accounts → *Generate new private key*): paste the minified single-line JSON into the server env var `FIREBASE_SERVICE_ACCOUNT_JSON` and redeploy.
   - **If you are on Cloud Run with ADC returning HTTP 403:** the Cloud Run runtime service account needs Firestore read/write permission (`roles/datastore.user`), or you can supply `FIREBASE_SERVICE_ACCOUNT_JSON` as above.

---

## Step 4 — Pick ONE Free 5-Minute Cron Trigger (`NEEDS-USER`)

Choose **either** Option A (recommended for sharper 5-minute timing) or Option B (GitHub Actions, zero extra accounts if you already export to GitHub). **Always check each provider's current free-tier limits and terms yourself before enabling.**

### Option A (Recommended) — Free External Cron Service (e.g., cron-job.org / UptimeRobot / EasyCron)

1. Sign up for a free account on your chosen external cron service (for example, `cron-job.org`) and check its current free-tier request limits.
2. Create a new cron job with these exact settings:
   - **Title:** `Cadence Background Alerts`
   - **URL:** `<PUBLISHED_URL>/api/cron/tick` (no trailing slash before `/api`)
   - **Schedule:** Every **5 minutes** (`*/5 * * * *`)
   - **Request Method:** `POST`
   - **Custom HTTP Header:**
     - Name: `X-Cron-Secret`
     - Value: `<YOUR_CRON_SECRET>`
   - **Timeout:** `15` seconds (ticks do `<= 3` Firestore reads and finish in ~100–400 ms)
   - **Failure alerts:** Optional (pause or notify if repeated 5xx errors occur)
3. Save and click **Test Run** once to confirm HTTP `200` (after setting `BACKGROUND_ALERTS=on` in Step 5).

### Option B — Scheduled GitHub Actions Workflow (Best-Effort Timing)

> **Important timing caveat:** GitHub Actions `schedule` triggers are **best-effort** — during busy periods GitHub may delay runs by 3–15+ minutes (or drop runs on inactive repositories after 60 days). Check GitHub's current free Actions minutes and scheduled-workflow limits yourself.

1. In your GitHub repository (from the AI Studio GitHub export), open **Settings → Secrets and variables → Actions → New repository secret** and add two secrets:
   - `CADENCE_APP_URL` = `<PUBLISHED_URL>` (e.g. `https://your-app.run.app`, no trailing slash)
   - `CADENCE_CRON_SECRET` = `<YOUR_CRON_SECRET>`
2. Create `.github/workflows/cadence-cron.yml` in your repo:

```yaml
name: Cadence Background Alerts Tick

on:
  schedule:
    - cron: '*/5 * * * *'
  workflow_dispatch: {}

jobs:
  tick:
    runs-on: ubuntu-latest
    timeout-minutes: 2
    steps:
      - name: Trigger Cadence S7-lite cron tick
        run: |
          curl --fail --silent --show-error --max-time 20 \
            -X POST "${{ secrets.CADENCE_APP_URL }}/api/cron/tick" \
            -H "X-Cron-Secret: ${{ secrets.CADENCE_CRON_SECRET }}" \
            -H "Content-Length: 0"
```

3. Use the **Actions → Cadence Background Alerts Tick → Run workflow** button to verify HTTP `200`.

### Optional Dry-Run Check (Sends Nothing, Mutates Nothing)
```bash
curl -sS -X POST "<PUBLISHED_URL>/api/cron/dry-run" \
  -H "Content-Type: application/json" \
  -H "X-Cron-Secret: <YOUR_CRON_SECRET>" \
  -d '{"simulatedAtUtc":"2026-12-05T03:15:00.000Z"}'
```

---

## Step 5 — Confirm Web Push Works on Your Installed iPhone App (`NEEDS-USER`)

1. Set `BACKGROUND_ALERTS=on` in your server environment and publish/redeploy.
2. On your iPhone, open `<PUBLISHED_URL>` in **Safari**.
3. Tap **Share → Add to Home Screen** (iOS strictly requires Home Screen installation for Web Push).
4. Close Safari and launch **Cadence** from your **Home Screen icon**, then sign in.
5. Go to **Life → Settings → Background Alerts & Web Push (S7-lite)**:
   - Confirm the iOS Home Screen warning is gone.
   - Tap **Enable notifications** and tap **Allow** on the iOS permission prompt.
   - Tap **Send test push** — confirm the `"Cadence test alert"` banner arrives on your iPhone, and tap it to confirm Cadence opens cleanly to Settings.
   - Toggle **Background alerts master switch** to **Enabled** (this also syncs your next-48h reminder plan immediately; Cadence then rebuilds and syncs it automatically on data changes and nightly).
   - Check **Preview upcoming alerts (next 48h)** to verify your upcoming classes, meals, tasks, reminders, study blocks, gym, and exams appear with accurate IST times.
6. After 5–10 minutes, check **Life → Settings → Deployment Check**:
   - `BACKGROUND_ALERTS: ON`, `CRON_SECRET: Set`, `VAPID Web Push: Configured`
   - `Cron Firestore Auth: Ready`
   - `Cron active (<20m)`

---

## How to Turn Everything Off in Under 1 Minute (Emergency Kill Switch)

Use **any** of these three independent stops — each takes under 60 seconds:

1. **In-App Instant Stop (~5 seconds):** Open **Life → Settings → Background Alerts & Web Push** and flip **Background alerts master switch** to **Off**. All future cron ticks become no-ops immediately.
2. **Server Env Kill Switch (~30 seconds):** Set `BACKGROUND_ALERTS=off` in your server environment. `/api/cron/tick` immediately returns HTTP `503` and performs zero work.
3. **Disable Your Cron Trigger (~15 seconds):**
   - **Option A:** Toggle the job **Disabled / Paused** in your external cron dashboard.
   - **Option B:** Open GitHub → **Actions → Cadence Background Alerts Tick → `...` → Disable workflow**.
4. *(Optional)* Tap **Unsubscribe this device** in Settings to remove your iPhone's push subscription immediately.

---

## Firestore Usage Budget (S7-lite)
- Each cron tick performs **at most 3 Firestore reads** (`alertState`, `reminderPlan`, plus `pushSubscriptions` only when an alert is actually due — strictly `<= 5` reads/tick).
- At 5-minute intervals (~288 ticks/day), that is `< 900` Firestore reads/day (confirm current Firebase/Firestore free-tier quotas yourself).

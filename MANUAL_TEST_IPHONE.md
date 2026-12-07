# Cadence — Physical iPhone Manual Test Checklist

Use this checklist on your physical iPhone (iOS 16.4+) against the **published HTTPS URL** (or local LAN HTTPS tunnel) to verify the platform-specific behaviors that cannot be emulated in desktop Chromium.

---

## 1. Install as Home Screen PWA & Offline Shell
1. Open the published HTTPS URL in **Mobile Safari**.
2. Tap **Share → Add to Home Screen → Add**.
3. Launch **Cadence** from the Home Screen icon (standalone PWA mode).
4. **Verify:**
   - `Today` renders immediately with cached classes/tasks (`0` taps).
   - No horizontal overflow; inputs focus without Safari auto-zooming (`>= 16px`).
   - Enable **Airplane Mode** and reopen Cadence: the yellow offline banner appears and cached `Today`, `Timetable`, `Tasks`, and `Gym & Mess` remain usable.

---

## 2. Google Sign-In & Firestore Sync
1. Tap **Connect Google** on `Today` (or `Life → Settings`).
2. Complete Google OAuth sign-in with your allowlisted account (`ALLOWED_USER_EMAIL`).
3. **Verify:**
   - Sign-in persists across closing and reopening the Home Screen PWA.
   - `Life → Settings → Deployment Check` shows green booleans for `GEMINI_API_KEY`, `SHORTCUT_SECRET`, `ALLOWED_USER_EMAIL`, and **Cron Firestore Auth**.

---

## 3. Voice-to-Task & Voice Command (`audio/mp4` MediaRecorder)
1. Tap the **Voice** button (`1` tap), allow microphone permission, and record a 5–10 second Indian-college homework prompt (e.g., *"Remind me DBMS Lab 4 is due next Tuesday before lab"*).
2. **Verify:**
   - Recording stops cleanly (or auto-stops at `90s` cap) and uploads `audio/mp4` without header corruption.
   - Review sheet opens with linked course, resolved date, and `"Audio deleted"` indicator after saving.
   - Switch to **Command** mode and run a read-only query (*"What is my next class?"*) and an undoable mutation (*"Log 500ml water"* -> **Undo**).
3. **Offline Queue Test:** Turn on Airplane Mode, record a voice note, close the sheet, then turn Airplane Mode OFF — verify the queued recording processes automatically on reconnect.

---

## 4. iPhone Shortcuts (Lock-Screen Dictation & Apple Health)
1. **Lock-Screen Voice Shortcut (`POST /api/ai/extract`)**:
   - Create an iOS Shortcut: `Dictate Text` → `Get Contents of URL` (`POST https://<your-app>/api/ai/extract`, Header `X-Shortcut-Secret: <SHORTCUT_SECRET>`, JSON `{ "text": <Dictated Text> }`).
   - Run from Lock Screen / Action Button, then open `Tasks → iPhone Shortcut Inbox` inside the installed PWA and tap **Save** or **Dismiss**.
2. **Apple Health Morning Automation (`POST /api/health`)**:
   - Create a Personal Automation (e.g., daily 07:30 AM) fetching Sleep (`Value is "Asleep"` — NOT `"In Bed"`), Steps, Active Energy, and Resting Heart Rate, with **Run Immediately** ON and **Notify When Run** OFF.
   - Verify `Life → Health & Shortcuts` updates `Last webhook received` and `Today → Recovery` reflects the new numbers without consuming daily AI quota.

---

## 5. Background Alerts & Web Push (iOS 16.4+ Standalone PWA)
1. In the **Home Screen PWA** (not Mobile Safari tab), open `Life → Settings → Background Alerts & Web Push`.
2. Toggle **Background alerts master switch** ON, tap **Enable notifications**, and allow iOS notifications.
3. Tap **Send test push** and lock the screen.
4. **Verify:**
   - Test push notification arrives on the iPhone Lock Screen.
   - Tapping the notification opens Cadence to the expected deep-link route.
   - External cron (`POST /api/cron/tick` with `X-Cron-Secret`) delivers due reminders within the configured 5-minute window and respects quiet hours.

---

## 6. Gym Rest Timer & Screen Wake Lock
1. Open `Gym & Mess → Start Workout` and start a `60s` Rest Timer.
2. **Verify:**
   - Screen stays awake while Cadence is foregrounded (when Wake Lock toggle is ON).
   - If you background/lock the iPhone and return after 60s, the remaining time never drifts (end-timestamp math), noting that iOS suspends the Web Audio chime while locked.

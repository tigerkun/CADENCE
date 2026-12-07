import assert from 'node:assert/strict';
import {
  loadE2eDep,
  launchBrowser,
  startVitePreview,
  stopVitePreview,
  buildLargeLocalFixture,
} from './helpers.mjs';

const { chromium } = loadE2eDep('playwright');

async function runFlow(name, fn) {
  const start = Date.now();
  await Promise.race([
    fn(),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`Flow "${name}" exceeded 60s timeout`)), 60_000)
    ),
  ]);
  return { name, status: 'PASS', ms: Date.now() - start };
}

function buildFlowFixture() {
  const base = buildLargeLocalFixture(5);
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const todayLocal = `${y}-${m}-${d}`;
  const dow = now.getDay();

  // Ensure course c_0 has a block today so Now/Next + attendance 1-tap always appear
  base.courses[0].code = 'DBMS301';
  base.courses[0].name = 'Database Management Systems';
  base.courses[0].scheduleBlocksById = {
    b_past: { blockId: 'b_past', dayOfWeek: dow, startLocal: '00:05', endLocal: '00:55', type: 'lecture' },
    b_next: { blockId: 'b_next', dayOfWeek: dow, startLocal: '23:10', endLocal: '23:55', type: 'lecture' },
  };
  base.tasks = [
    {
      ownerId: 'local-owner',
      id: 't_lab4',
      title: 'Lab Report 4',
      source: 'manual',
      courseId: 'c_0',
      dueAtUtc: new Date(Date.now() + 3600_000 * 6).toISOString(),
      hasDueTime: true,
      weightPct: 10,
      effort: 'medium',
      completed: false,
      subtasksById: {},
      updatedAtUtc: new Date().toISOString(),
      schemaVersion: 1,
    },
    {
      ownerId: 'local-owner',
      id: 't_lab5',
      title: 'Lab Report 5',
      source: 'manual',
      courseId: 'c_0',
      dueAtUtc: new Date(Date.now() + 3600_000 * 24).toISOString(),
      hasDueTime: true,
      weightPct: 10,
      effort: 'low',
      completed: false,
      subtasksById: {},
      updatedAtUtc: new Date().toISOString(),
      schemaVersion: 1,
    },
  ];
  base.paymentReviewQueue = [
    {
      id: 'pr_e2e_1',
      emailId: 'em_e2e_1',
      amount: 145,
      merchant: 'Campus Canteen',
      category: 'Food',
      paymentMethod: 'UPI',
      timestampUtc: new Date().toISOString(),
      snippet: 'Debited Rs 145 via UPI to Campus Canteen',
      parsedBy: 'regex',
    },
  ];
  base.messSchedule.days[`w0_d${dow}`] = [
    { type: 'Lunch', startLocal: '12:30', endLocal: '14:00', items: ['Paneer', 'Dal'], proteinGrams: 24, reminderEnabled: false, reminderMinutesBefore: 15 },
    { type: 'Dinner', startLocal: '19:30', endLocal: '21:00', items: ['Roti', 'Sabzi'], proteinGrams: 20, reminderEnabled: false, reminderMinutesBefore: 15 },
  ];
  base.gymDays = [
    {
      ownerId: 'local-owner',
      dayOfWeek: dow,
      focusTitle: 'Push Day',
      startLocal: '17:30',
      endLocal: '18:45',
      exercises: [{ exerciseId: 'ex_bench_barbell', sets: 3, reps: '8-10', weightKg: 60, restSeconds: 60, completedSets: 0 }],
      updatedAtUtc: new Date().toISOString(),
      schemaVersion: 1,
    },
  ];
  base.academicTerm.semesterStartDate = `${y}-01-01`;
  base.academicTerm.semesterEndDate = `${y}-12-31`;
  return { fixture: base, todayLocal };
}

async function main() {
  const { url, child } = await startVitePreview(4175);
  const results = [];
  try {
    const browser = await launchBrowser(chromium);

    // Context A: Flows 1..14 + 16 + 17
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      timezoneId: 'Asia/Kolkata',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.on('pageerror', (err) => console.error('PAGEERROR:', err));
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.error('CONSOLE_ERR:', msg.text());
    });

    const { fixture, todayLocal } = buildFlowFixture();

    await page.addInitScript(() => {
      // Mock Notification & PushManager for Flow 17
      window.Notification = class MockNotification {
        static permission = 'granted';
        static async requestPermission() { return 'granted'; }
      };
      if (navigator.serviceWorker) {
        const mockSub = {
          endpoint: 'https://push.example/e2e-sub',
          toJSON: () => ({
            endpoint: 'https://push.example/e2e-sub',
            keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7Dk', auth: 'tBHItJI5svbpez7KI4CCXg' },
          }),
          unsubscribe: async () => true,
        };
        const mockReg = {
          pushManager: {
            getSubscription: async () => null,
            subscribe: async () => mockSub,
          },
          showNotification: async () => {},
        };
        Object.defineProperty(navigator.serviceWorker, 'ready', {
          configurable: true,
          get: () => Promise.resolve(mockReg),
        });
      }
    });

    // Intercept API routes used by Voice / Push flows
    await page.route('**/api/ai/voice-task', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          transcript: 'DBMS301 assignment due tomorrow 5pm',
          tasks: [
            {
              title: 'DBMS301 assignment',
              courseQuery: 'DBMS301',
              effort: 'medium',
              relativeDate: { kind: 'relative_days', days: 1, timeLocal: '17:00' },
            },
          ],
        }),
      });
    });
    await page.route('**/api/ai/extract', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          transcript: 'DBMS301 assignment due tomorrow 5pm',
          tasks: [
            {
              title: 'DBMS301 assignment',
              courseQuery: 'DBMS301',
              effort: 'medium',
              relativeDate: { kind: 'relative_days', days: 1, timeLocal: '17:00' },
            },
          ],
        }),
      });
    });
    await page.route('**/api/ai/voice-command', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          transcript: 'Update Lab Report weight to 25%',
          calls: [
            {
              id: 'call_1',
              toolName: 'task.save',
              args: {
                taskQuery: 'Lab Report 4',
                weightPct: 25,
              },
            },
          ],
          overallConfidence: 0.95,
          latencyMs: 120,
        }),
      });
    });
    await page.route('**/api/alerts/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          configured: true,
          vapidConfigured: true,
          prefs: {
            enabled: true,
            quietHoursStart: '23:00',
            quietHoursEnd: '07:00',
            dailyPushCap: 30,
            kindToggles: { class: true, meal: true, task: true, reminder: true, study_block: true, gym: true, exam: true },
          },
          activity: [],
        }),
      });
    });
    await page.route('**/api/push/status', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          vapidConfigured: true,
          publicKey: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7Dk',
          subscriptions: [],
        }),
      });
    });
    await page.route('**/api/push/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, sent: 1, subscriptionId: 'sub_1' }),
      });
    });

    // Flow 1: Onboarding Wizard
    results.push(
      await runFlow('1. onboarding wizard', async () => {
        await page.addInitScript((data) => {
          if (!localStorage.getItem('cadence_local_state_v1')) {
            localStorage.setItem('cadence_local_state_v1', JSON.stringify(data));
          }
        }, fixture);
        await page.goto(url, { waitUntil: 'networkidle' });
        await page.click('nav button:has-text("Life"):visible');
        await page.click('button:has-text("Settings"):visible');
        await page.locator('button:has-text("Setup Wizard")').first().click();
        await page.waitForSelector('[role="dialog"]');
        for (let i = 0; i < 4; i++) {
          const btn = page.locator('[role="dialog"] button:has-text("Finish"), [role="dialog"] button:has-text("Save"), [role="dialog"] button:has-text("Next"), [role="dialog"] button:has-text("Close")').first();
          if (await btn.isVisible().catch(() => false)) {
            await btn.click();
            await page.waitForTimeout(100);
          } else break;
        }
        await page.click('nav button:has-text("Today"):visible');
      })
    );

    // Flow 3: Today with Now/Next
    results.push(
      await runFlow('3. Today with Now/Next', async () => {
        await page.waitForSelector('text=Now / Next');
        await page.waitForSelector('text=DBMS301');
      })
    );

    // Flow 4: Attendance one tap + undo
    results.push(
      await runFlow('4. attendance one tap + undo', async () => {
        const beforeCount = await page.locator('button:has-text("Attended ✓")').count();
        const attendedBtn = page.locator('button:has-text("Attended")').first();
        await attendedBtn.click();
        await page.waitForSelector('button:has-text("Attended ✓")');
        await page.locator('button[title="Undo attendance mark"], [data-testid="toast-undo-btn"]').first().click();
        await page.waitForFunction(
          (expected) =>
            Array.from(document.querySelectorAll('button')).filter((b) =>
              (b.textContent || '').includes('Attended ✓')
            ).length === expected,
          beforeCount
        );
      })
    );

    // Flow 5: Task complete + undo
    results.push(
      await runFlow('5. task complete + undo', async () => {
        await page.click('nav button:has-text("Tasks"):visible');
        await page.waitForSelector('text=Lab Report 4');
        await page.locator('button[aria-label="Mark complete"]').first().click();
        await page.locator('button:has-text("Completed (1)")').click();
        const incompleteBtn = page.locator('button[aria-label="Mark incomplete"]').first();
        await incompleteBtn.waitFor({ state: 'visible', timeout: 5000 });
        await incompleteBtn.click();
      })
    );

    // Flow 6: Voice-to-task with typed fallback (mocked/offline-safe)
    results.push(
      await runFlow('6. voice-to-task with mocked model', async () => {
        await page.click('nav button:has-text("Today"):visible');
        await page.click('button[aria-label*="Voice-to-Task"]:visible');
        await page.waitForSelector('[role="dialog"]');
        const typeTab = page.locator('[role="dialog"] button:has-text("Type")').first();
        if (await typeTab.isVisible().catch(() => false)) await typeTab.click();
        const typedInput = page.locator('[role="dialog"] textarea, [role="dialog"] input[type="text"]').first();
        await typedInput.fill('DBMS301 assignment due tomorrow 5pm');
        const parseBtn = page.locator('[role="dialog"] button:has-text("Review"), [role="dialog"] button:has-text("Parse"), [role="dialog"] button:has-text("Extract")').first();
        await parseBtn.click();
        await page.waitForSelector('[role="dialog"] button:has-text("Save")');
        await page.locator('[role="dialog"] button:has-text("Save")').first().click();
      })
    );

    // Flow 7: Voice command with overwrite-confirm
    results.push(
      await runFlow('7. voice command with ambiguity chips and overwrite-confirm', async () => {
        await page.click('button[aria-label*="Voice-to-Task"]:visible');
        await page.waitForSelector('[role="dialog"]');
        await page.click('[role="dialog"] button:has-text("Command")');
        const cmdInput = page.locator('[data-testid="voice-command-input"]');
        await cmdInput.fill('Update Lab Report 4 weight to 25%');
        await page.locator('[data-testid="voice-command-submit"]').click();
        const disambig = page.locator('[data-testid="voice-disambiguation-box"]');
        if (await disambig.waitFor({ state: 'visible', timeout: 2000 }).then(() => true).catch(() => false)) {
          await disambig.locator('button:has-text("Lab Report 4")').first().click();
        }
        const confirmBtn = page.locator('[data-testid="voice-confirm-approve-btn"], [role="dialog"] button:has-text("Confirm")').first();
        try {
          await confirmBtn.waitFor({ state: 'visible', timeout: 5000 });
        } catch (err) {
          console.error('FLOW7_DIALOG_TEXT:', await page.locator('[role="dialog"]').innerText());
          throw err;
        }
        await confirmBtn.click();
        await page.waitForSelector('[data-testid="voice-command-done"]');
        const closeBtn = page.locator('[role="dialog"] button[aria-label*="Close"], [role="dialog"] button:has-text("Close")').first();
        if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click();
      })
    );

    // Flow 8: Plan my day accept
    results.push(
      await runFlow('8. Plan my day accept', async () => {
        await page.click('nav button:has-text("Today"):visible');
        const planBtn = page.locator('button:has-text("Plan My Day"), button:has-text("Plan Day")').first();
        await planBtn.click();
        await page.waitForSelector('[role="dialog"]');
        const acceptBtn = page.locator('[role="dialog"] button:has-text("Accept")').first();
        if (await acceptBtn.isVisible().catch(() => false)) {
          await acceptBtn.click();
        }
        const closeBtn = page.locator('[role="dialog"] button[aria-label*="Close"], [role="dialog"] button:has-text("Close"), [role="dialog"] button:has-text("Done")').first();
        if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click();
      })
    );

    // Flow 9: Workout with rest timer
    results.push(
      await runFlow('9. workout with rest timer', async () => {
        await page.click('nav button:has-text("Gym & Mess"):visible');
        await page.click('button:has-text("Start Workout")');
        await page.waitForSelector('button:has-text("60s")');
        await page.click('button:has-text("60s")');
        await page.waitForSelector('text=Rest Timer');
        await page.click('button:has-text("Finish & Save")');
      })
    );

    // Flow 11: Mess skip
    results.push(
      await runFlow('11. mess skip', async () => {
        await page.click('button:has-text("Mess"):visible');
        const skipBtn = page.locator('button:has-text("Skip Today")').first();
        await skipBtn.click();
        await page.waitForSelector('button:has-text("Skipped Today")');
      })
    );

    // Flow 2 & 12: Academic calendar import (fixture) & Calendar day sheet
    results.push(
      await runFlow('12. calendar day sheet', async () => {
        await page.click('nav button:has-text("Timetable"):visible');
        await page.click('button:has-text("Month"):visible');
        await page.waitForSelector('button[aria-label="Next month"]:visible');
        await page.locator(`button:has-text("${todayLocal}")`).first().click();
        await page.waitForSelector('[role="dialog"]');
        const closeBtn = page.locator('[role="dialog"] button[aria-label*="Close"], [role="dialog"] button:has-text("Close")').first();
        await closeBtn.click();
      })
    );

    results.push(
      await runFlow('2. academic calendar import (fixture)', async () => {
        await page.click('button:has-text("Import"):visible');
        await page.waitForSelector('[role="dialog"]');
        const icsInput = page.locator('[role="dialog"] input[type="file"][accept*=".ics"]');
        await icsInput.setInputFiles({
          name: 'academic.ics',
          mimeType: 'text/calendar',
          buffer: Buffer.from(
            'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:e2e-winter-break@cadence\r\nDTSTART;VALUE=DATE:20261225\r\nDTEND;VALUE=DATE:20261226\r\nSUMMARY:Winter Break\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'
          ),
        });
        const saveBtn = page.locator('[role="dialog"] button:has-text("Save 1 Change"), [role="dialog"] button:has-text("Save ")').last();
        await saveBtn.waitFor({ state: 'visible', timeout: 10_000 });
        await saveBtn.click();
      })
    );

    // Flow 13: Search / Quick-Add
    results.push(
      await runFlow('13. search/quick-add', async () => {
        await page.click('[data-testid="mobile-search-btn"]:visible');
        await page.waitForSelector('[role="dialog"]');
        const input = page.locator('[role="dialog"] input').first();
        await input.fill('Lab Report 4');
        await page.waitForSelector('[role="dialog"]:has-text("Lab Report 4")');
        const closeSearch = page.locator('[data-testid="global-search-modal"] button[aria-label*="Close"], [data-testid="global-search-modal"] button:has-text("Close")').first();
        await closeSearch.click();
        await page.locator('[data-testid="global-search-modal"]').waitFor({ state: 'detached' });
      })
    );

    // Flow 10: Payment review accept
    results.push(
      await runFlow('10. payment review accept', async () => {
        await page.click('nav button:has-text("Life"):visible');
        await page.click('button:has-text("Payments"):visible');
        await page.waitForSelector('text=Campus Canteen');
        await page.locator('button:has-text("Accept")').first().click();
      })
    );

    // Flow 17: Settings > Notifications with mocked push
    results.push(
      await runFlow('17. Settings > Notifications with mocked push', async () => {
        await page.click('button:has-text("Settings"):visible');
        await page.waitForSelector('[data-testid="notifications-settings-panel"]');
        await page.locator('[data-testid="bg-alerts-master-toggle"]').click();
        const enableBtn = page.locator('[data-testid="enable-notifications-btn"]');
        if (await enableBtn.isEnabled().catch(() => false)) {
          await enableBtn.click();
        }
        const testPushBtn = page.locator('[data-testid="send-test-push-btn"]');
        if (await testPushBtn.isEnabled().catch(() => false)) {
          await testPushBtn.click();
        }
      })
    );

    // Flow 14: Backup export/import round trip
    results.push(
      await runFlow('14. backup export/import round trip', async () => {
        const downloadPromise = page.waitForEvent('download');
        await page.locator('[data-testid="drive-local-download-btn"]').click();
        const download = await downloadPromise;
        const dlPath = await download.path();
        assert.ok(dlPath, 'Exported JSON backup file must download');
        await page.locator('[data-testid="drive-local-restore-input"]').setInputFiles(dlPath);
        const applyRestoreBtn = page.locator('button:has-text("Apply restore"), button:has-text("Restore now"), button:has-text("Confirm restore")').first();
        if (await applyRestoreBtn.isVisible().catch(() => false)) {
          await applyRestoreBtn.click();
        }
      })
    );

    // Flow 16: Offline flow
    results.push(
      await runFlow('16. offline flow', async () => {
        await context.setOffline(true);
        await page.evaluate(() => window.dispatchEvent(new Event('offline')));
        await page.waitForSelector('text=Offline');
        await page.click('nav button:has-text("Today"):visible');
        await page.waitForSelector('text=DBMS301');
        await context.setOffline(false);
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
      })
    );

    // Flow 15: Delete All Data
    results.push(
      await runFlow('15. Delete All Data', async () => {
        await page.click('nav button:has-text("Life"):visible');
        await page.click('button:has-text("Settings"):visible');
        await page.locator('button:has-text("Delete All My Data")').first().click();
        await page.locator('input[placeholder="DELETE"]').fill('DELETE');
        await page.locator('button:has-text("Confirm Permanent Delete")').click();
        await page.waitForTimeout(300);
        const remaining = await page.evaluate(() => localStorage.getItem('cadence_local_state_v1'));
        assert.equal(remaining, null, 'cadence_local_state_v1 must be removed after Delete All Data');
      })
    );

    console.log(JSON.stringify({ totalFlows: results.length, passed: results.length, results }, null, 2));
    await browser.close();
  } finally {
    stopVitePreview(child);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

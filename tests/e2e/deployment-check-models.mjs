// Focused 390x844 check: Deployment Check card shows Gemini model chains and
// the Test AI button works against mocked /api endpoints.
// Run: E2E_NODE_MODULES=<dir>/node_modules node tests/e2e/deployment-check-models.mjs
import assert from 'node:assert/strict';
import { loadE2eDep, launchBrowser, startVitePreview, stopVitePreview } from './helpers.mjs';

const { chromium } = loadE2eDep('playwright');

const MOCK_DEPLOYMENT_CHECK = {
  env: {
    GEMINI_API_KEY: true,
    SHORTCUT_SECRET: true,
    ALLOWED_USER_EMAIL: true,
    ALLOWED_USER_UID: false,
    AI_DAILY_CALL_CAP: true,
  },
  firestore: { reachable: true, summary: 'Firestore reachable from server.' },
  backgroundAlerts: {
    mode: 's7-lite',
    envBackgroundAlertsOn: false,
    envCronSecretSet: true,
    vapidConfigured: true,
    firestoreAuthMode: 'service_account_json',
    firestoreAuthSummary: 'mock',
    firestoreAuthError: null,
    alertStoreReachable: true,
    userKillSwitchEnabled: false,
    lastTickAtUtc: null,
    lastPlanGeneratedAtUtc: null,
    reminderPlanStale: true,
    lastError: null,
    pushesSentToday: 0,
    dailyPushCap: 30,
    schedulerAppearsActive: false,
    activeSubscriptionCount: 0,
  },
  models: {
    text: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-4-hydrogen'],
    vision: ['gemini-4-hydrogen', 'gemini-4-neon'],
    transcribe: ['gemini-3.5-transcribe', 'gemini-3.5-flash-lite'],
  },
  checkedAtUtc: new Date().toISOString(),
};

const MOCK_TEST_AI = {
  ok: true,
  capCallsConsumed: 1,
  results: [
    { role: 'text', model: 'gemini-3.5-flash-lite', ok: true, reason: null },
    { role: 'vision', model: 'gemini-4-hydrogen', ok: true, reason: null },
    { role: 'transcribe', model: 'gemini-3.5-transcribe', ok: false, reason: 'probe unsupported for audio-only model' },
  ],
};

async function main() {
  const { url, child } = await startVitePreview(4176);
  try {
    const browser = await launchBrowser(chromium);
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      timezoneId: 'Asia/Kolkata',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.on('pageerror', (err) => console.error('PAGEERROR:', err));

    await page.addInitScript(() => {
      if (!localStorage.getItem('cadence_local_state_v1')) {
        localStorage.setItem('cadence_local_state_v1', JSON.stringify({}));
      }
    });
    await page.route('**/api/deployment-check*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_DEPLOYMENT_CHECK) })
    );
    await page.route('**/api/ai/test-models*', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_TEST_AI) })
    );

    await page.goto(url, { waitUntil: 'networkidle' });
    // Dismiss any setup wizard if it appears.
    for (let i = 0; i < 4; i++) {
      const btn = page.locator('[role="dialog"] button:has-text("Finish"), [role="dialog"] button:has-text("Save"), [role="dialog"] button:has-text("Next"), [role="dialog"] button:has-text("Close")').first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await page.waitForTimeout(150);
      } else break;
    }

    await page.click('nav button:has-text("Life"):visible');
    await page.click('button:has-text("Settings"):visible');
    await page.waitForSelector('[data-testid="deployment-check-card"]', { timeout: 20_000 });

    // Model chains section visible with role names.
    const chains = page.locator('[data-testid="deployment-model-chains"]');
    await chains.waitFor({ state: 'visible' });
    const chainText = (await chains.innerText()).toLowerCase();
    assert.ok(chainText.includes('gemini-3.5-flash-lite'), 'text chain must show flash-lite');
    assert.ok(chainText.includes('gemini-4-hydrogen'), 'vision chain must show hydrogen');
    assert.ok(chainText.includes('gemini-3.5-transcribe'), 'transcribe chain must show transcribe');
    assert.ok(!chainText.includes('gemini-2.5'), 'no retired 2.5 models in chains');

    // Test AI button -> mocked results render.
    await page.locator('[data-testid="deployment-test-ai-btn"]').click();
    await page.waitForSelector('[data-testid="deployment-test-ai-results"]', { timeout: 10_000 });
    const resultsText = (await page.locator('[data-testid="deployment-test-ai-results"]').innerText()).toLowerCase();
    assert.ok(resultsText.includes('gemini-3.5-flash-lite'));
    assert.ok(resultsText.includes('failed'));

    console.log('PASS: deployment-check model chains + Test AI render at 390x844');
    await browser.close();
  } finally {
    stopVitePreview(child);
  }
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});

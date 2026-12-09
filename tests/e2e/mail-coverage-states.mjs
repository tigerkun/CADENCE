// 390x844 check: Synced Mail panel shows a visible Reconnect Google state when
// no Google token is present (Bug A regression — Sync now used to no-op silently).
// Run: E2E_NODE_MODULES=<dir>/node_modules node tests/e2e/mail-coverage-states.mjs
import assert from 'node:assert/strict';
import { loadE2eDep, launchBrowser, startVitePreview, stopVitePreview } from './helpers.mjs';

const { chromium } = loadE2eDep('playwright');

async function main() {
  const { url, child } = await startVitePreview(4178);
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

    await page.goto(url, { waitUntil: 'networkidle' });
    for (let i = 0; i < 4; i++) {
      const btn = page.locator('[role="dialog"] button:has-text("Finish"), [role="dialog"] button:has-text("Save"), [role="dialog"] button:has-text("Next"), [role="dialog"] button:has-text("Close")').first();
      if (await btn.isVisible().catch(() => false)) {
        await btn.click();
        await page.waitForTimeout(150);
      } else break;
    }

    await page.click('nav button:has-text("Life"):visible, button:has-text("Life"):visible');
    await page.waitForSelector('[data-testid="life-subtab-mail"]', { timeout: 20_000 });
    await page.click('[data-testid="life-subtab-mail"]');
    await page.waitForSelector('[data-testid="mail-sync-panel"]', { timeout: 10_000 });

    // No Google token in preview → Reconnect Google must be visible instead of
    // the old silent no-op.
    const reconnect = page.locator('[data-testid="reconnect-google-btn"]');
    assert.ok(await reconnect.isVisible(), 'Reconnect Google button visible without token');
    assert.ok((await reconnect.innerText()).includes('Reconnect Google'));

    // Sync now still renders and is clickable.
    assert.ok(await page.locator('[data-testid="run-bounded-sync-btn"]').isVisible(), 'Sync now visible');

    // Coverage report requires a syncState doc (Firestore); absent in preview —
    // the incomplete/complete states themselves are covered by fullSync unit
    // tests (cursor lastError / backfillComplete / pageToken).
    assert.equal(await page.locator('[data-testid="sync-coverage-report"]').count(), 0, 'no coverage report without sync state');

    console.log('PASS: mail panel reconnect state at 390x844');
    await browser.close();
  } finally {
    stopVitePreview(child);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

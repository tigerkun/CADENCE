// 390x844 check: Phase B panels render in Life subtabs (empty Firestore state).
// Run: E2E_NODE_MODULES=<dir>/node_modules node tests/e2e/phaseb-panels.mjs
import assert from 'node:assert/strict';
import { loadE2eDep, launchBrowser, startVitePreview, stopVitePreview } from './helpers.mjs';

const { chromium } = loadE2eDep('playwright');

async function main() {
  const { url, child } = await startVitePreview(4177);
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

    // Synced Mail subtab
    await page.click('[data-testid="life-subtab-mail"]');
    await page.waitForSelector('[data-testid="mail-sync-panel"]', { timeout: 10_000 });
    const mailText = await page.locator('[data-testid="mail-sync-panel"]').innerText();
    assert.ok(mailText.toLowerCase().includes('synced mail'), 'mail panel title');
    for (const f of ['all', 'unread', 'actionable', 'skipped']) {
      assert.ok(await page.locator(`[data-testid="mail-filter-${f}"]`).isVisible(), `filter ${f}`);
    }
    // No Firestore in preview → empty state, no crash.
    assert.ok(mailText.includes('No synced mail yet'), 'empty state copy');

    // Classroom subtab
    await page.click('[data-testid="life-subtab-classroom"]');
    await page.waitForSelector('[data-testid="classroom-feed-panel"]', { timeout: 10_000 });
    const clsText = await page.locator('[data-testid="classroom-feed-panel"]').innerText();
    assert.ok(clsText.includes('Classroom Feed'), 'classroom panel title');
    assert.ok(clsText.includes('No classroom posts synced yet'), 'empty state copy');

    console.log('PASS: Phase B mail + classroom panels render at 390x844');
    await browser.close();
  } finally {
    stopVitePreview(child);
  }
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});

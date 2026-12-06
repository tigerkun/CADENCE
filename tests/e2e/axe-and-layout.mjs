import assert from 'node:assert/strict';
import {
  loadE2eDep,
  launchBrowser,
  startVitePreview,
  stopVitePreview,
  buildLargeLocalFixture,
} from './helpers.mjs';

const { chromium } = loadE2eDep('playwright');
const { AxeBuilder } = loadE2eDep('@axe-core/playwright');

async function auditView(page, label) {
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const layout = await page.evaluate(() => {
    const overflowX = document.documentElement.scrollWidth > window.innerWidth;
    const smallInputs = Array.from(document.querySelectorAll('input, textarea, select'))
      .filter((el) => {
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && el.offsetParent !== null;
      })
      .filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16)
      .map((el) => el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.tagName);
    return { overflowX, scrollWidth: document.documentElement.scrollWidth, smallInputs };
  });

  if (axe.violations.length > 0) {
    console.error(`AXE VIOLATIONS in ${label}:`, JSON.stringify(axe.violations, null, 2));
  }
  assert.equal(axe.violations.length, 0, `${label}: expected 0 axe violations, got ${axe.violations.length}`);
  assert.equal(layout.overflowX, false, `${label}: horizontal overflow (${layout.scrollWidth}px)`);
  assert.equal(layout.smallInputs.length, 0, `${label}: inputs < 16px: ${layout.smallInputs.join(', ')}`);
  return { label, axeViolations: axe.violations.length, overflowX: layout.overflowX, smallInputs: layout.smallInputs.length };
}

async function runThemePass(page, theme) {
  const results = [];
  if (theme === 'dark') {
    await page.click('button[aria-label*="light and dark mode"]:visible');
    await page.waitForTimeout(100);
  }

  // 1. Today
  await page.click('nav button:has-text("Today"):visible');
  await page.waitForSelector('button[aria-label*="Voice-to-Task"]:visible');
  results.push(await auditView(page, `${theme} - Today`));

  // 2. Timetable (Weekly Grid)
  await page.click('nav button:has-text("Timetable"):visible');
  await page.waitForSelector('button:has-text("Month"):visible');
  results.push(await auditView(page, `${theme} - Timetable`));

  // 3. Timetable / Month
  await page.click('button:has-text("Month"):visible');
  await page.waitForSelector('button[aria-label="Next month"]:visible');
  results.push(await auditView(page, `${theme} - Timetable/Month`));

  // 4. Timetable / Semester
  await page.click('button:has-text("Semester"):visible');
  await page.waitForSelector('text=Semester Overview');
  results.push(await auditView(page, `${theme} - Timetable/Semester`));

  // 5. Tasks
  await page.click('nav button:has-text("Tasks"):visible');
  await page.waitForTimeout(150);
  results.push(await auditView(page, `${theme} - Tasks`));

  // 6. Gym & Mess
  await page.click('nav button:has-text("Gym & Mess"):visible');
  await page.waitForTimeout(150);
  results.push(await auditView(page, `${theme} - Gym & Mess`));

  // 7. Life
  await page.click('nav button:has-text("Life"):visible');
  await page.waitForTimeout(150);
  results.push(await auditView(page, `${theme} - Life`));

  return results;
}

async function main() {
  const { url, child } = await startVitePreview(4174);
  try {
    const browser = await launchBrowser(chromium);
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      timezoneId: 'Asia/Kolkata',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);

    const consoleErrors = [];
    const pageErrors = [];
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    page.on('pageerror', (e) => pageErrors.push(String(e)));

    await page.addInitScript((fixture) => {
      if (!localStorage.getItem('cadence_local_state_v1')) {
        localStorage.setItem('cadence_local_state_v1', JSON.stringify(fixture));
      }
    }, buildLargeLocalFixture(20));

    await page.goto(url, { waitUntil: 'networkidle' });

    // Tap-count checks: Today at 0 taps, Voice in 1 tap
    const todayActive = await page.locator('button[aria-label*="Voice-to-Task"]:visible').first().isVisible();
    assert.equal(todayActive, true, 'Today must be active on cold load (0 taps)');
    await page.click('button[aria-label*="Voice-to-Task"]:visible');
    await page.waitForSelector('[role="dialog"]');
    const dialogCount = await page.locator('[role="dialog"]').count();
    assert.equal(dialogCount, 1, 'Voice sheet must open in 1 tap');
    await page.keyboard.press('Escape');
    await page.locator('[role="dialog"]').waitFor({ state: 'detached', timeout: 5000 }).catch(async () => {
      const closeBtn = page.locator('[role="dialog"] button[aria-label*="Close"], [role="dialog"] button:has-text("Close")').first();
      if (await closeBtn.isVisible()) await closeBtn.click();
    });

    const lightResults = await runThemePass(page, 'light');
    const darkResults = await runThemePass(page, 'dark');

    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join('; ')}`);
    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join('; ')}`);

    console.log(
      JSON.stringify(
        {
          tapCounts: { todayOnLoad: 0, voiceOpenTaps: 1 },
          viewsChecked: lightResults.length + darkResults.length,
          consoleErrors: consoleErrors.length,
          pageErrors: pageErrors.length,
          results: [...lightResults, ...darkResults],
        },
        null,
        2
      )
    );

    await browser.close();
  } finally {
    stopVitePreview(child);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

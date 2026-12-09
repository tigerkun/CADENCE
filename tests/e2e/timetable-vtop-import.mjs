// Phase E1: VTOP timetable import at 390x844 — mocked /api/ai/import-schedule,
// editable review sheet, save, blocks visible on Timetable/Today.
// Run: E2E_NODE_MODULES=<dir>/node_modules node tests/e2e/timetable-vtop-import.mjs
import assert from 'node:assert/strict';
import { loadE2eDep, launchBrowser, startVitePreview, stopVitePreview, buildLargeLocalFixture } from './helpers.mjs';

const { chromium } = loadE2eDep('playwright');

const TODAY_DOW = new Date().getDay(); // 0=Sun..6=Sat matches app convention

const MOCK_VTOP = {
  courses: [
    { code: 'CS9001', title: 'Database Systems', lectures: 3, tutorials: 1, practices: 0, jams: 0, credits: 4, faculty: 'Dr. Sharma', slots: ['A1'] },
    { code: 'MA9001', title: 'Linear Algebra', lectures: 3, tutorials: 0, practices: 0, jams: 0, credits: 3, faculty: 'Prof. Iyer', slots: ['B1'] },
  ],
  blocks: [
    { courseCode: 'CS9001', blockType: 'theory', slot: 'A1', venue: 'LH-201', dayOfWeek: TODAY_DOW, startLocal: '09:00', endLocal: '10:00', confidence: 'high' },
    { courseCode: 'MA9001', blockType: 'theory', slot: 'B1', venue: 'LH-105', dayOfWeek: TODAY_DOW, startLocal: '10:00', endLocal: '11:00', confidence: 'low', lowConfidenceFields: ['venue'] },
    { courseCode: 'CS9001', blockType: 'lab', slot: 'L1', venue: 'LAB-3', dayOfWeek: TODAY_DOW, startLocal: '14:00', endLocal: '15:00', confidence: 'high' },
    { courseCode: 'CS9001', blockType: 'lab', slot: 'L2', venue: 'LAB-3', dayOfWeek: TODAY_DOW, startLocal: '15:00', endLocal: '16:00', confidence: 'high' },
  ],
};

// 1x1 transparent PNG
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function main() {
  const { url, child } = await startVitePreview(4177);
  try {
    const browser = await launchBrowser(chromium);
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      timezoneId: 'Asia/Kolkata',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.on('pageerror', (err) => console.error('PAGEERROR:', err));

    const fixture = buildLargeLocalFixture(10);
    fixture.courses = []; // start with no courses so import creates them
    await page.addInitScript((data) => {
      if (!localStorage.getItem('cadence_local_state_v1')) {
        localStorage.setItem('cadence_local_state_v1', JSON.stringify(data));
      }
    }, fixture);

    let sawVtopKind = false;
    await page.route('**/api/ai/import-schedule*', async (route) => {
      const body = route.request().postDataJSON?.() ?? {};
      if (body.kind === 'vtop_timetable') {
        sawVtopKind = true;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(MOCK_VTOP),
        });
      } else {
        await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'unexpected kind' }) });
      }
    });

    await page.goto(url, { waitUntil: 'networkidle' });
    await page.click('nav button:has-text("Timetable"):visible');

    // VTOP mode is the default; upload a (tiny) image file.
    await page.locator('input[accept="image/*,application/pdf"]').setInputFiles({
      name: 'timetable.png',
      mimeType: 'image/png',
      buffer: Buffer.from(PNG_B64, 'base64'),
    });

    await page.waitForSelector('[data-testid="timetable-import-review"]', { timeout: 20_000 });
    assert.ok(sawVtopKind, 'client must POST kind=vtop_timetable');

    const review = page.locator('[data-testid="timetable-import-review"]');
    const reviewText = await review.innerText();
    assert.ok(reviewText.includes('CS9001'), 'review shows course code');
    assert.ok(reviewText.includes('low confidence'), 'low-confidence cell flagged');

    // Adjacent lab merge: L1+L2 same course/day/venue → one merged block row.
    const blockRows = await page.locator('[data-testid^="review-block-"]').count();
    assert.equal(blockRows, 3, 'theory + theory + merged lab = 3 block rows');

    // Edit the flagged (low-confidence) cell — block index 1 is the MA9001 theory row.
    const lowRow = page.locator('[data-testid="review-block-1"]');
    await lowRow.locator('input[placeholder="10:00"]').fill('10:30');

    await page.locator('[data-testid="import-review-confirm"]').click();
    await page.waitForSelector('[data-testid="timetable-import-review"]', { state: 'detached', timeout: 15_000 });

    // Verify persisted courses in local state (snapshot writer is debounced).
    await page.waitForFunction(
      () => (localStorage.getItem('cadence_local_state_v1') || '').includes('CS9001'),
      { timeout: 10_000 }
    );
    const state = await page.evaluate(() => JSON.parse(localStorage.getItem('cadence_local_state_v1') || '{}'));
    const saved = (state.courses ?? []).filter((c) => ['CS9001', 'MA9001'].includes((c.code ?? '').toUpperCase()));
    assert.equal(saved.length, 2, 'both courses saved');
    const cs = saved.find((c) => c.code.toUpperCase() === 'CS9001');
    const blockCount = Object.keys(cs.scheduleBlocksById ?? {}).length;
    assert.equal(blockCount, 2, 'CS9001 has theory + merged lab block');
    const times = Object.values(cs.scheduleBlocksById).map((b) => `${b.startLocal}-${b.endLocal}`).sort();
    assert.deepEqual(times, ['09:00-10:00', '14:00-16:00'], 'lab periods merged into 14:00-16:00');

    // Blocks visible on Timetable (mobile day agenda defaults to today).
    await page.waitForSelector('text=CS9001', { timeout: 10_000 });

    // And on Today.
    await page.click('nav button:has-text("Today"):visible');
    await page.waitForSelector('text=CS9001', { timeout: 10_000 });

    console.log('PASS: VTOP import → review sheet → edit → save → blocks on Timetable & Today (390x844)');
    await browser.close();
  } finally {
    stopVitePreview(child);
  }
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});

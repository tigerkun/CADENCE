import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadE2eDep, launchBrowser, startVitePreview, stopVitePreview, buildLargeLocalFixture } from './helpers.mjs';

const { chromium } = loadE2eDep('playwright');
const lighthouseMod = loadE2eDep('lighthouse');
const lighthouse = lighthouseMod.default ?? lighthouseMod;

async function runLighthouse(url) {
  // Launch Chrome with explicit remote-debugging-port via chrome-launcher if available, else Playwright executable
  const exePath = chromium.executablePath?.() || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cadance-lh-'));
  const chromeProc = spawn(
    fs.existsSync(exePath) ? exePath : 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--remote-debugging-port=9223',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: 'ignore' }
  );
  try {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch('http://127.0.0.1:9223/json/version');
        if (res.ok) break;
      } catch {
        // wait
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    return await lighthouse(url, {
      port: 9223,
      output: 'json',
      onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
      formFactor: 'mobile',
      screenEmulation: { mobile: true, width: 390, height: 844, deviceScaleFactor: 3, disabled: false },
    });
  } finally {
    stopVitePreview(chromeProc);
    await new Promise((r) => setTimeout(r, 300));
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // Windows Chrome may briefly hold temp lock
    }
  }
}

async function main() {
  const { url, child } = await startVitePreview(4173);
  try {
    const browser = await launchBrowser(chromium);

    // 1) Cold & Warm Today under 4x CPU + Fast 4G
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      timezoneId: 'Asia/Kolkata',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
      latency: 150,
    });

    // Seed 500-task fixture
    await page.addInitScript((fixture) => {
      if (!localStorage.getItem('cadence_local_state_v1')) {
        localStorage.setItem('cadence_local_state_v1', JSON.stringify(fixture));
      }
    }, buildLargeLocalFixture(500));

    const tCold0 = performance.now();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('button[aria-label*="Voice-to-Task"]:visible');
    const coldTodayMs = Math.round(performance.now() - tCold0);

    // Warm Today (HTTP cache)
    const tWarm0 = performance.now();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('button[aria-label*="Voice-to-Task"]:visible');
    const warmTodayMs = Math.round(performance.now() - tWarm0);

    // 2) First render of Timetable -> Month (includes lazy chunk fetch + initial mount)
    await page.click('nav button:has-text("Timetable"):visible');
    await page.waitForSelector('button:has-text("Month"):visible');
    const tMonthFirst0 = performance.now();
    await page.click('button:has-text("Month"):visible');
    await page.waitForSelector('text=Crunch');
    const monthFirstRenderMs = Math.round(performance.now() - tMonthFirst0);

    // 3) View switch: Month -> Semester Overview
    const tSem0 = performance.now();
    await page.click('button:has-text("Semester"):visible');
    await page.waitForSelector('text=Semester Overview');
    const semesterSwitchMs = Math.round(performance.now() - tSem0);

    // 4) View switch: Semester -> Month (already-mounted chunk, pure React re-render)
    const tMonthSwitch0 = performance.now();
    await page.click('button:has-text("Month"):visible');
    await page.waitForSelector('button[aria-label="Next month"]:visible');
    const monthViewSwitchMs = Math.round(performance.now() - tMonthSwitch0);

    await context.close();
    await browser.close();

    // 5) Mobile Lighthouse on vite preview
    const lhResult = await runLighthouse(url);
    const cats = lhResult.lhr.categories;
    const audits = lhResult.lhr.audits;

    const summary = {
      perf_4x_fast4g: {
        coldTodayMs,
        warmTodayMs,
        monthFirstRenderMs,
        monthViewSwitchMs,
        semesterSwitchMs,
      },
      lighthouse_mobile: {
        performance: Math.round((cats.performance.score ?? 0) * 100),
        accessibility: Math.round((cats.accessibility.score ?? 0) * 100),
        bestPractices: Math.round((cats['best-practices'].score ?? 0) * 100),
        seo: Math.round((cats.seo.score ?? 0) * 100),
        fcpMs: Math.round(audits['first-contentful-paint']?.numericValue ?? 0),
        lcpMs: Math.round(audits['largest-contentful-paint']?.numericValue ?? 0),
        tbtMs: Math.round(audits['total-blocking-time']?.numericValue ?? 0),
        cls: Number((audits['cumulative-layout-shift']?.numericValue ?? 0).toFixed(3)),
      },
    };
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    stopVitePreview(child);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

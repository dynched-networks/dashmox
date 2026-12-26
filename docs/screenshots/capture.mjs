// Captures the README screenshots from the running demo build.
//
// Usage (from the repo root):
//   1. Start a built demo server. Start from a fresh server: the capture runs
//      one demo storage move, which changes the demo cluster and history.
//        npm run build
//        DASHMOX_ADMIN_PASSWORD=dashmox-demo PORT=3000 npm start
//   2. Install Playwright and Chromium. Playwright is not a Dashmox dependency,
//      so install it without saving it to package.json:
//        npm install --no-save playwright && npx playwright install chromium
//   3. Capture:
//        node docs/screenshots/capture.mjs
//
// Environment: DASHMOX_URL (default http://127.0.0.1:3000) and
// DASHMOX_ADMIN_PASSWORD (default dashmox-demo).
//
// The desktop images are 1440 px wide and the phone images are 390 px wide.
// The heights in HEIGHTS are chosen so each image ends in the gap between
// cards, rows, or panels instead of cutting content in half. If the UI changes,
// look at the bottom edge of each image and adjust HEIGHTS.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.DASHMOX_URL ?? 'http://127.0.0.1:3000';
const PASSWORD = process.env.DASHMOX_ADMIN_PASSWORD ?? 'dashmox-demo';
const OUT = dirname(fileURLToPath(import.meta.url));
mkdirSync(OUT, { recursive: true });

const DESKTOP = 1440;
const PHONE = 390;
const HEIGHTS = {
  overview: 843, // gap below the Cluster nodes and Workload groups panels
  vms: 878, // row boundary in the guest table (after worker-pool)
  storage: 897, // bottom of the expanded ceph-hdd panel
  wizard: 900, // full modal with backdrop
  migrations: 892, // row boundary in the job list (after scsi10 and scsi11)
  phoneOverview: 806, // gap between the Compute and Memory cards
  phoneStorage: 835, // end of the local-zfs row in the device list
  phoneMigrations: 846, // gap between the finish notice and the warnings box
};

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: DESKTOP, height: HEIGHTS.overview }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

const captured = {};
async function setViewport(width, height) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(200);
}
async function shot(name, width, height, wait = 400) {
  if (page.viewportSize().width !== width || page.viewportSize().height !== height) await setViewport(width, height);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(wait);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
  captured[name] = `${width}x${height}`;
}
async function dismissToasts() {
  for (const close of await page.locator('.toast__close').all()) await close.click().catch(() => {});
  await page.waitForTimeout(120);
}
async function blur() {
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
}
async function setTheme(theme) {
  await page.evaluate((value) => {
    const prefs = JSON.parse(localStorage.getItem('dashmox.prefs.v1') || '{}');
    prefs.theme = value;
    localStorage.setItem('dashmox.prefs.v1', JSON.stringify(prefs));
  }, theme);
  await page.goto(`${BASE}/#/overview`, { waitUntil: 'domcontentloaded' });
  await page.reload({ waitUntil: 'domcontentloaded' });
}
const nav = (label) => page.locator('.nav__item', { hasText: label }).click();

// ---------- Sign in on the fresh demo ----------
await page.goto(`${BASE}/#/overview`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.login-card', { timeout: 8000 });
await page.fill('#login-password', PASSWORD);
await page.click('.login-submit');
await page.waitForSelector('.hero', { timeout: 10000 });
await page.waitForTimeout(1500);

// 1. Cluster overview (dark theme, fresh demo)
await shot('overview', DESKTOP, HEIGHTS.overview, 250);

// 2. Customize drawer (same height as the overview so the README row lines up)
await page.locator('.topbar__customize').click();
await page.waitForSelector('.modal-surface.customize', { timeout: 5000 });
await shot('customize', DESKTOP, HEIGHTS.overview, 600);
await page.keyboard.press('Escape');
await page.waitForSelector('.modal-surface.customize', { state: 'detached', timeout: 4000 });
await blur();

// 3. Virtual machines
await nav('Virtual machines');
await page.waitForSelector('.vm-table', { timeout: 8000 });
await shot('virtual-machines', DESKTOP, HEIGHTS.vms, 800);

// 4. Storage devices with ceph-hdd expanded
await nav('Storage');
await page.waitForSelector('.storage-item', { timeout: 8000 });
await page.waitForTimeout(600);
const cephHdd = page.locator('.storage-item').filter({ has: page.locator('.storage-item__name', { hasText: /^ceph-hdd$/ }) });
await cephHdd.locator('.storage-item__toggle').click();
await page.waitForTimeout(600);
await shot('storage-devices', DESKTOP, HEIGHTS.storage, 350);

// 5. Storage move wizard: Production core (5 VMs) -> ceph-nvme, Review step
await setViewport(DESKTOP, HEIGHTS.wizard);
await page.locator('.topbar__cta').click();
await page.waitForSelector('.modal-surface.wizard', { timeout: 8000 });
await page.waitForTimeout(400);
await page.locator('.quick-group').first().click();
await page.waitForTimeout(300);
await page.locator('.wizard__foot-right .btn--primary').click();
await page.waitForTimeout(700);
await page.locator('.target-card', { hasText: 'ceph-nvme' }).click();
await page.waitForTimeout(300);
await page.locator('.wizard__foot-right .btn--primary').click();
await page.waitForSelector('.verdict', { timeout: 8000 });
await page.waitForTimeout(700);
const storageVerdict = (await page.locator('.verdict').innerText()).replace(/\s+/g, ' ').trim();
const startLabel = (await page.locator('.wizard__foot-right .btn--primary').innerText()).replace(/\s+/g, ' ').trim();
await shot('storage-move-wizard', DESKTOP, HEIGHTS.wizard, 200);

// 6. Start the run and capture the Migrations page while disks still move.
await page.locator('.wizard__foot-right .btn--primary').click();
await setViewport(DESKTOP, HEIGHTS.migrations);
await page.waitForSelector('.run-detail', { timeout: 8000 });
await page.waitForFunction(
  () => {
    const text = document.querySelector('.run-detail')?.textContent ?? '';
    const m = text.match(/(\d+)\s*\/\s*(\d+)\s+disks complete/);
    return Boolean(m) && Number(m[1]) >= 3 && Number(m[1]) <= Number(m[2]) - 2;
  },
  null,
  { polling: 80, timeout: 9000 },
);
await dismissToasts();
const running = await page.evaluate(() => {
  const text = document.querySelector('.run-detail')?.textContent ?? '';
  const m = text.match(/(\d+)\s*\/\s*(\d+)\s+disks complete/);
  return {
    complete: m ? `${m[1]}/${m[2]}` : null,
    toasts: document.querySelectorAll('.toast').length,
    stopButton: Boolean([...document.querySelectorAll('.run-detail button')].find((b) => /Stop run/.test(b.textContent ?? ''))),
  };
});
await shot('migration-running', DESKTOP, HEIGHTS.migrations, 150);

// 7. Wait for the run to finish, dismiss toasts, and capture the finished run.
await page.waitForFunction(
  () => (document.querySelector('.run-detail')?.textContent ?? '').includes('Storage move complete'),
  null,
  { polling: 150, timeout: 40000 },
);
await page.waitForTimeout(700);
await dismissToasts();
const finished = await page.evaluate(() => {
  const detail = document.querySelector('.run-detail')?.textContent ?? '';
  const m = detail.match(/(\d+)\s*\/\s*(\d+)\s+disks complete/);
  return {
    complete: m ? `${m[1]}/${m[2]}` : null,
    succeeded: /Succeeded/.test(detail),
    history: [...document.querySelectorAll('.run-card__title')].map((el) => el.textContent?.trim()),
    toasts: document.querySelectorAll('.toast').length,
  };
});
await shot('migration-complete', DESKTOP, HEIGHTS.migrations, 150);

// 8. Host migration wizard on the Review step (do not start it).
await setViewport(DESKTOP, HEIGHTS.wizard);
await page.locator('.topbar__cta').click();
await page.waitForSelector('.modal-surface.wizard', { timeout: 8000 });
await page.locator('.wizard-kind button', { hasText: 'Host migration' }).click();
await page.waitForTimeout(400);
await page.locator('.quick-group').first().click();
await page.waitForTimeout(300);
await page.locator('.wizard__foot-right .btn--primary').click();
await page.waitForTimeout(700);
await page.locator('.target-card').first().click();
await page.waitForTimeout(300);
await page.locator('.wizard__foot-right .btn--primary').click();
await page.waitForSelector('.verdict', { timeout: 8000 });
await page.waitForTimeout(700);
const hostTitle = (await page.locator('.wizard__rail-head h2').innerText()).replace(/\s+/g, ' ').trim();
const hostVerdict = (await page.locator('.verdict').innerText()).replace(/\s+/g, ' ').trim();
await shot('host-migration-wizard', DESKTOP, HEIGHTS.wizard, 200);
await page.click('.wizard__close');
await page.waitForSelector('.modal-surface.wizard', { state: 'detached', timeout: 5000 });

// 9. Overview in the light theme (with the finished run in recent history)
await setViewport(DESKTOP, HEIGHTS.overview);
await setTheme('light');
await page.waitForSelector('.hero', { timeout: 10000 });
await page.waitForTimeout(1300);
const lightTheme = await page.evaluate(() => document.documentElement.dataset.theme);
await shot('overview-light', DESKTOP, HEIGHTS.overview, 200);

// 10. Phone layout (390 px wide), back in the default dark theme
await setViewport(PHONE, HEIGHTS.phoneOverview);
await setTheme('dark');
await page.waitForSelector('.hero', { timeout: 10000 });
await page.waitForTimeout(1100);
await shot('mobile-overview', PHONE, HEIGHTS.phoneOverview, 200);
await nav('Storage');
await page.waitForSelector('.storage-item', { timeout: 8000 });
await shot('mobile-storage', PHONE, HEIGHTS.phoneStorage, 800);
await nav('Migrations');
await page.waitForSelector('.run-detail', { timeout: 8000 });
await shot('mobile-migrations', PHONE, HEIGHTS.phoneMigrations, 800);

const report = { captured, storageVerdict, startLabel, running, finished, hostTitle, hostVerdict, lightTheme, errors };
console.log(JSON.stringify(report, null, 2));
await browser.close();
if (errors.length > 0 || lightTheme !== 'light' || !finished.succeeded || !running.stopButton) process.exit(1);

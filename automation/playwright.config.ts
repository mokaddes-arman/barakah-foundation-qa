import { defineConfig, devices } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { env } from './src/config/env';
import { ADMIN_STATE, DONOR_STATE, ORG_STATE, REPORTS_DIR } from './src/config/paths';

/**
 * One run = one folder under reports/: dashboard.html, test-report.xlsx, bug-report.{md,html},
 * results.json, evidence/ and the Playwright HTML report (traces).
 * QA_RUN_ID is set once in the main process; workers inherit it through the environment.
 */
if (!process.env.QA_RUN_ID) {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  process.env.QA_RUN_ID = `run-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
const RUN_DIR = path.join(REPORTS_DIR, process.env.QA_RUN_ID);

// Speed groups (owner request 2026-12-16): the slow read-only cases (slow-cases.json, built by scripts/build-slow-cases.cjs) run in a LATER
// group of their portal. QA_SPEED=fast skips them (the per-type quick groups), QA_SPEED=slow runs only them; unset = everything.
// A type tag given with --grep on the command line is combined with grepInvert from here, so fast + @Functional works.
const slowIds = Object.keys(JSON.parse(fs.readFileSync(path.join(__dirname, "slow-cases.json"), "utf8")).cases);
const slowRe = slowIds.length ? new RegExp("\\b(" + slowIds.join("|") + ")(?!\\d)") : null;
const speed = process.env.QA_SPEED;

export default defineConfig({
  testDir: './tests',
  outputDir: path.join(RUN_DIR, 'artifacts'),
  globalTeardown: './src/support/global-teardown.ts',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  // Gentle on the shared staging site.
  workers: process.env.CI ? 2 : 3,
  // Owner decision 2026-12-14: no retries. A case that fails once is reported as failed (never "flaky"); a skipped case is reported as failed too (reporters/qa-reporter.ts).
  retries: 0,
  ...(slowRe && speed === "fast" ? { grepInvert: slowRe } : {}),
  ...(slowRe && speed === "slow" ? { grep: slowRe } : {}),
  forbidOnly: !!process.env.CI,
  reporter: [
    ['list'],
    ['html', { outputFolder: path.join(RUN_DIR, 'playwright-html'), open: 'never' }],
    ['./reporters/qa-reporter.ts', { runDir: RUN_DIR }],
  ],
  use: {
    baseURL: env.BASE_URL,
    trace: 'retain-on-failure',
    // QA_SCREENSHOTS=1 (the CI portal workflows): a screenshot at the end of EVERY test; the reports are screenshots only.
    screenshot: process.env.QA_SCREENSHOTS === '1' ? 'on' : 'only-on-failure',
    video: 'off',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    ...devices['Desktop Chrome'],
  },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    // Creates the extra QA accounts (src/config/accounts.ts) once, idempotently, so no case has to skip for lack of data.
    { name: 'provision', testMatch: /provision\.setup\.ts/, dependencies: ['setup'] },
    // public: a few cases cross-check the admin ledger (TC-AP-04-003/009, TC-BS-05-047, TC-BS-06-011), so the admin session is set up first.
    { name: 'public', testDir: './tests/public', dependencies: ['setup'] },
    { name: 'api', testDir: './tests/api' },
    // Donor portal: auth pages logged out (donor), signed-in pages with the verified QA donor (donor-portal).
    { name: 'donor', testDir: './tests/donor', testIgnore: /donor-portal\.spec\.ts$/ },
    {
      name: 'donor-portal',
      testDir: './tests/donor',
      testMatch: /donor-portal\.spec\.ts$/,
      dependencies: ['setup', 'provision'],
      use: { storageState: DONOR_STATE },
    },
    {
      name: 'org',
      testDir: './tests/org',
      dependencies: ['setup', 'provision'],
      use: { storageState: ORG_STATE },
    },
    {
      name: 'admin',
      testDir: './tests/admin',
      dependencies: ['setup'],
      use: { storageState: ADMIN_STATE },
    },
    // Record-creating org flows (registration + lifecycle, submissions, uploads, messages): weekly (owner decision
    // 2026-11-30), opt-in with QA_ORG_WRITE=1 / `npm run test:org-write`. Ordered, one worker, no retries.
    ...(process.env.QA_ORG_WRITE === '1' ? [{
      name: 'org-write',
      // Weekly record-creating flows: org portal (tests/org-write) + public site (tests/weekly: Checkout sessions,
      // contact submissions, chat conversations that cost AI usage).
      testDir: './tests',
      testMatch: /[\\/](org-write|weekly)[\\/].*\.spec\.ts$/,
      dependencies: ['setup'],
      timeout: 5 * 60_000,
      retries: 0,
      fullyParallel: false,
      use: { storageState: ORG_STATE },
    }] : []),
    // Year-end run (owner decision 2026-12-11): TC-DP-13-013 once a year, phase picked from the date
    // (.github/workflows/qa-year-end.yml; QA_YEARLY=1 / `npm run test:yearly`). Pays/refunds sandbox gifts: one worker, no retries.
    ...(process.env.QA_YEARLY === '1' ? [{
      name: 'yearly',
      testDir: './tests/yearly',
      dependencies: ['setup'],
      timeout: 40 * 60_000,
      retries: 0,
      fullyParallel: false,
    }] : []),
    // Lockout / rate-limit checks lock QA accounts for ~15 min, so they run only on request
    // (QA_SECURITY=1, `npm run test:security`) and never alongside the regression projects.
    ...(process.env.QA_SECURITY === '1' ? [{
      name: 'security',
      testDir: './tests/security',
      dependencies: ['setup'],
      timeout: 5 * 60_000,
      retries: 0,
      fullyParallel: false, // file order; run with --workers=1 (scripts/run-security.cjs and CI do)
      use: { storageState: ADMIN_STATE },
    }] : []),
  ],
});

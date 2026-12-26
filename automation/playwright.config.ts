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
// Regression skips (owner decision 2026-12-22, QA_SKIP=regression in the CI type jobs): the slow cases, every P3 case and the cases whose bug
// was rated Low in the last report (ci/low-severity.json). They are reported as "Skipped on purpose" by the merge (reporters/merge-reports.ts).
// The one-time last-failures workflow does not set QA_SKIP, so it re-checks the P3 / Low-severity failures too.
const lowIds: string[] = process.env.QA_SKIP === 'regression' ? JSON.parse(fs.readFileSync(path.join(__dirname, 'ci', 'low-severity.json'), 'utf8')).ids : [];
const skipRes: RegExp[] = process.env.QA_SKIP === 'regression'
  ? [...(slowRe ? [slowRe] : []), /@P3\b/, ...(lowIds.length ? [new RegExp('\\b(' + lowIds.join('|') + ')(?!\\d)')] : [])]
  : [];
// QA_NO_SHOTS=1 (CI, owner request 2026-12-22): no screenshots and no traces; the reports are results only.
const noShots = process.env.QA_NO_SHOTS === '1';
// Stripe is LIVE since 2026-12-26 (owner): the specs in ci/stripe-live.json (payments, Checkout sessions, Stripe API) are left out of
// every run unless QA_STRIPE=1 (only ever on a sandbox). They are tested by hand: docs/qa/09-stripe-manual-tests.md.
const stripeLive = JSON.parse(fs.readFileSync(path.join(__dirname, 'ci', 'stripe-live.json'), 'utf8')).specs as string[];
const stripeIgnore = process.env.QA_STRIPE === '1' ? [] : stripeLive.map(s => new RegExp(`[\\\\/]${s.replace('/', '[\\\\/]')}\\.spec\\.ts$`));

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
  ...(skipRes.length ? { grepInvert: skipRes } : slowRe && speed === "fast" ? { grepInvert: slowRe } : {}),
  ...(slowRe && speed === "slow" ? { grep: slowRe } : {}),
  forbidOnly: !!process.env.CI,
  reporter: [
    ['list'],
    ['html', { outputFolder: path.join(RUN_DIR, 'playwright-html'), open: 'never' }],
    ['./reporters/qa-reporter.ts', { runDir: RUN_DIR }],
  ],
  use: {
    baseURL: env.BASE_URL,
    trace: noShots ? 'off' : 'retain-on-failure',
    // QA_SCREENSHOTS=1: a screenshot at the end of EVERY test. QA_NO_SHOTS=1 (CI since 2026-12-22): none at all.
    screenshot: noShots ? 'off' : process.env.QA_SCREENSHOTS === '1' ? 'on' : 'only-on-failure',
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
      testIgnore: stripeIgnore,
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
      testIgnore: stripeIgnore,
      dependencies: ['setup'],
      timeout: 40 * 60_000,
      retries: 0,
      fullyParallel: false,
    }] : []),
    // Audit-report gaps (2026-12-26): read-only cases from the external audit, run by their own workflow (qa-audit-gaps.yml, every push
    // to main) and not by the portal regression. QA_AUDIT=1 / `npm run test:audit`. No payment, no Checkout.
    ...(process.env.QA_AUDIT === '1' ? [{
      name: 'audit',
      testDir: './tests/audit',
      // No setup dependency: public pages are read logged out and the receipt case signs the QA donor in itself.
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

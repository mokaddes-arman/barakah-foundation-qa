import { test as setup, expect, type Browser } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { env } from '../../src/config/env';
import { account, accountsOf, type QaAccount } from '../../src/config/accounts';
import { ADMIN_STATE } from '../../src/config/paths';
import { OrgLoginPage } from '../../src/pages/org/OrgPages';
import { recordNewAccount } from '../../src/support/new-accounts';
import { ensureVerifiedDonor } from '../../src/support/donor-accounts';

/**
 * Creates the extra QA accounts (src/config/accounts.ts) the first time they are needed and saves their sign-in state, so cases
 * that need a particular data state never skip. Idempotent: an account that already signs in is left alone. Runs inside the
 * `provision` project, after `setup`. Each portal workflow provisions only its own accounts (QA_PORTAL=org|donor; unset = all),
 * so the four parallel CI workers never create the same account at once.
 *   - org  : register at /organization/register, approve as Super Admin (reason "QA: ..."), sign in, save state
 *   - donor: sign up through the API, read the verification mail from the QA inbox (IMAP), open the link, sign in, save state
 * Never prints addresses or passwords.
 */
setup.describe.configure({ mode: 'serial', timeout: 8 * 60_000 });
const portal = process.env.QA_PORTAL;
const mine = (kind: 'org' | 'donor') => !portal || portal === kind;

// ---------- organizations ----------
async function orgSignsIn(browser: Browser, a: QaAccount): Promise<boolean> {
  const ctx = await browser.newContext({ baseURL: env.BASE_URL });
  const page = await ctx.newPage();
  try {
    const login = new OrgLoginPage(page);
    await login.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await login.signIn(a.email, a.password);
    const ok = await page.waitForURL(u => !u.pathname.startsWith('/organization/login'), { timeout: 20_000 }).then(() => true, () => false);
    // A registered but not yet approved org lands on /pending: it must be approved before its state is useful.
    if (ok && new URL(page.url()).pathname === '/organization') {
      fs.mkdirSync(path.dirname(a.state), { recursive: true });
      await ctx.storageState({ path: a.state });
      return true;
    }
    return false;
  } finally { await ctx.close(); }
}

async function registerOrg(browser: Browser, a: QaAccount) {
  const ctx = await browser.newContext({ baseURL: env.BASE_URL });
  const p = await ctx.newPage();
  try {
    await p.goto('/organization/register');
    await p.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await p.fill('input[name=legalNameEnglish]', a.legalName!);
    await p.fill('input[name=registrationNumber]', a.registrationNumber!);
    await p.selectOption('select[name=country]', { label: 'Bangladesh' });
    await p.fill('input[name=fullName]', a.name);
    await p.fill('input[name=email]', a.email);
    await p.fill('input[name=password]', a.password);
    await p.fill('input[name=confirmPassword]', a.password);
    await p.check('input[name=consent]');
    await p.click('main form button[type=submit]');
    await p.waitForURL(/\/organization\/pending/, { timeout: 30_000 });
    recordNewAccount(a, 'approved organization with an empty data state (empty-state cases)');
  } finally { await ctx.close(); }
}

async function approveOrg(browser: Browser, a: QaAccount) {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  const admin = await ctx.newPage();
  try {
    await admin.goto('/admin/recipients');
    await admin.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    const row = admin.locator('main tr', { hasText: a.legalName! }).first();
    await expect(row, `registered org ${a.tag} is listed`).toBeVisible({ timeout: 20_000 });
    if ((await row.innerText()).includes('Approved')) return;
    await row.locator('a[href^="/admin/recipients/"]').first().click();
    await admin.waitForLoadState('networkidle');
    const form = admin.locator('form', { has: admin.getByRole('button', { name: 'Change status' }) });
    await form.locator('select').selectOption({ label: 'Approved' });
    await form.locator('textarea, input[type=text]').first().fill(`QA: approve ${a.tag} (automatic test account, empty data state)`);
    await form.getByRole('button', { name: 'Change status' }).click();
    await admin.waitForLoadState('networkidle');
    await expect(admin.locator('main')).toContainText(/Approved/, { timeout: 20_000 });
  } finally { await ctx.close(); }
}

for (const a of accountsOf('org')) {
  setup(`provision org account ${a.tag}`, async ({ browser }) => {
    if (!mine('org')) return; // another portal's worker owns it
    if (await orgSignsIn(browser, a)) return;
    await registerOrg(browser, a).catch(async e => { // a half-created earlier run: registration is refused, approval below still applies
      if (!/duplicate|already|exists/i.test(String(e)) && !(await orgExists(browser, a))) throw e;
    });
    await approveOrg(browser, a);
    expect(await orgSignsIn(browser, a), `${a.tag} signs in after approval`).toBe(true);
  });
}
async function orgExists(browser: Browser, a: QaAccount): Promise<boolean> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  try {
    const p = await ctx.newPage();
    await p.goto('/admin/recipients'); await p.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    return (await p.locator('main tr', { hasText: a.legalName! }).count()) > 0;
  } finally { await ctx.close(); }
}

// ---------- donors ----------
for (const a of accountsOf('donor')) {
  setup(`provision donor account ${a.tag}`, async ({ browser }) => {
    if (!mine('donor')) return;
    await ensureVerifiedDonor(browser, a);
  });
}

export { account };

import { expect, type Browser } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { env } from '../config/env';
import type { QaAccount } from '../config/accounts';
import { ADMIN_STATE } from '../config/paths';
import { OrgLoginPage } from '../pages/org/OrgPages';
import { recordNewAccount } from './new-accounts';

/**
 * QA organization accounts created on demand (tests/setup/provision.setup.ts, and cases that need their own org such as
 * TC-OP-01-023's 72-byte-password org): register at /organization/register, approve as Super Admin with a "QA:" reason, sign in,
 * save the state at `a.state`. Idempotent: an org that already signs in is left alone. Never prints addresses or passwords.
 */
export async function ensureApprovedOrg(browser: Browser, a: QaAccount): Promise<void> {
  if (await orgSignsIn(browser, a)) return;
  await registerOrg(browser, a).catch(async e => { // a half-created earlier run: registration is refused, approval below still applies
    if (!/duplicate|already|exists/i.test(String(e)) && !(await orgExists(browser, a))) throw e;
  });
  await approveOrg(browser, a);
  expect(await orgSignsIn(browser, a), `${a.tag} signs in after approval`).toBe(true);
}

export async function orgSignsIn(browser: Browser, a: QaAccount): Promise<boolean> {
  const ctx = await browser.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } }) /* never inherit the project's saved session */;
  const page = await ctx.newPage();
  try {
    const login = new OrgLoginPage(page);
    await login.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await login.signIn(a.email, a.password);
    const ok = await page.waitForURL(u => !u.pathname.startsWith('/organization/login'), { timeout: 20_000 }).then(() => true, () => false);
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined); // a pending org is redirected on to /pending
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
  const ctx = await browser.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } }) /* never inherit the project's saved session */;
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
    recordNewAccount(a, a.purpose || 'approved QA organization');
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
    // goto the detail URL (a click sometimes left the list page open) and confirm on the LIST row: "Approved" is also an option
    // of the status dropdown, so finding the word on the detail page proved nothing (false pass on 2026-12-26).
    await admin.goto((await row.locator('a[href^="/admin/recipients/"]').first().getAttribute('href'))!);
    await admin.waitForLoadState('networkidle').catch(() => undefined);
    const form = admin.locator('main form', { has: admin.getByRole('button', { name: 'Change status' }) });
    await form.locator('select[name=toStatus]').selectOption({ label: 'Approved' });
    await form.locator('textarea[name=reason]').fill(`QA: approve ${a.tag} (automatic test account: ${a.purpose || 'QA data state'})`);
    await form.getByRole('button', { name: 'Change status' }).click();
    await admin.waitForLoadState('networkidle').catch(() => undefined);
    await expect(async () => {
      await admin.goto('/admin/recipients');
      expect(await admin.locator('main tr', { hasText: a.legalName! }).first().innerText()).toMatch(/\bApproved\b/);
    }).toPass({ timeout: 30_000 });
  } finally { await ctx.close(); }
}

async function orgExists(browser: Browser, a: QaAccount): Promise<boolean> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  try {
    const p = await ctx.newPage();
    await p.goto('/admin/recipients'); await p.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    return (await p.locator('main tr', { hasText: a.legalName! }).count()) > 0;
  } finally { await ctx.close(); }
}

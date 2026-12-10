import { test as setup, expect } from '@playwright/test';
import { env } from '../../src/config/env';
import { signInAdmin } from '../../src/pages/admin/AdminPages';
import { OrgLoginPage } from '../../src/pages/org/OrgPages';
import fs from 'fs';
import path from 'path';
import { ADMIN_STATE, DONOR_STATE, ORG_B_STATE, ORG_STATE } from '../../src/config/paths';
import { DonorLoginPage } from '../../src/pages/donor/DonorPages';

/**
 * One sign-in per run for each portal; sessions are reused by the admin/org projects.
 * (Every admin sign-in writes an "Admin signed in" audit entry, so we keep it to one.)
 */
setup('authenticate admin (Super Admin, read-only use)', async ({ page }) => {
  // MFA-aware: once the owner turns on MFA for ADMIN_USER, put its setup key in ADMIN_TOTP_SECRET (NOTES O2).
  await signInAdmin(page, env.ADMIN_USER, env.ADMIN_PASSWORD, env.opt('ADMIN_TOTP_SECRET'));
  await expect(page).toHaveURL(/\/admin\/?$/, { timeout: 30_000 });
  await page.context().storageState({ path: ADMIN_STATE });
});

setup('authenticate QA organization', async ({ page }) => {
  const login = new OrgLoginPage(page);
  await login.open();
  await login.signIn(env.ORG_EMAIL, env.ORG_PASSWORD);
  await expect(page).toHaveURL(/\/organization\/?$/, { timeout: 30_000 });
  await page.context().storageState({ path: ORG_STATE });
});

setup('authenticate QA organization B (isolation tests)', async ({ page }) => {
  const login = new OrgLoginPage(page);
  await login.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await login.signIn(env.get('ORG_B_EMAIL'), env.get('ORG_B_PASSWORD'));
  await expect(page).toHaveURL(/\/organization\/?$/, { timeout: 30_000 });
  await page.context().storageState({ path: ORG_B_STATE });
});

/**
 * QA donor (signed-in donor pages, donor-portal project + weekly donor-writes). Correct password only. This sign-in must
 * never block the admin/org projects that share the setup project: on failure it saves an EMPTY state, and the donor
 * specs skip with "Blocked: QA donor not signed in".
 */
setup('authenticate QA donor (portal tests)', async ({ page }) => {
  const password = env.opt('DONOR_PASSWORD');
  fs.mkdirSync(path.dirname(DONOR_STATE), { recursive: true });
  let ok = false;
  if (password) {
    const login = new DonorLoginPage(page);
    await login.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await login.signIn(env.DONOR_EMAIL, password);
    ok = await page.waitForURL(u => !u.pathname.startsWith('/portal/login'), { timeout: 30_000 }).then(() => true, () => false);
  }
  if (ok) await page.context().storageState({ path: DONOR_STATE });
  else {
    fs.writeFileSync(DONOR_STATE, JSON.stringify({ cookies: [], origins: [] }));
    setup.info().annotations.push({ type: 'evidence', description: `QA donor sign-in failed (${password ? (await page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(-160) : 'DONOR_PASSWORD not set'}); donor portal specs will skip` });
  }
});

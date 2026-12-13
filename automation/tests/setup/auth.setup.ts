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

/**
 * The four portal workflows run side by side (QA_PORTAL=base|donor|admin|org in CI). The org lockout check locks ORG_EMAIL for
 * ~15 min on purpose, so in the OTHER portals' workflows an org sign-in failure must not block their tests: save an empty
 * state and let only the specs that need that session skip. In the org workflow (or locally) a failure still fails the setup.
 */
const orgSessionOptional = !!process.env.QA_PORTAL && process.env.QA_PORTAL !== 'org';
async function saveOptional(statePath: string, label: string, signIn: () => Promise<void>, page: import('@playwright/test').Page) {
  try {
    await signIn();
    await page.context().storageState({ path: statePath });
  } catch (e) {
    if (!orgSessionOptional) throw e;
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify({ cookies: [], origins: [] }));
    setup.info().annotations.push({ type: 'evidence', description: `${label} sign-in failed in a non-org workflow (maybe locked by the lockout job); specs that need it will skip` });
  }
}

setup('authenticate QA organization', async ({ page }) => {
  await saveOptional(ORG_STATE, 'QA org', async () => {
    const login = new OrgLoginPage(page);
    await login.open();
    await login.signIn(env.ORG_EMAIL, env.ORG_PASSWORD);
    await expect(page).toHaveURL(/\/organization\/?$/, { timeout: 30_000 });
  }, page);
});

setup('authenticate QA organization B (isolation tests)', async ({ page }) => {
  await saveOptional(ORG_B_STATE, 'QA org B', async () => {
    const login = new OrgLoginPage(page);
    await login.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await login.signIn(env.get('ORG_B_EMAIL'), env.get('ORG_B_PASSWORD'));
    await expect(page).toHaveURL(/\/organization\/?$/, { timeout: 30_000 });
  }, page);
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

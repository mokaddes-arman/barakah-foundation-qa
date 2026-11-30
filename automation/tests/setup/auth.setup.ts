import { test as setup, expect } from '@playwright/test';
import { env } from '../../src/config/env';
import { AdminLoginPage } from '../../src/pages/admin/AdminPages';
import { OrgLoginPage } from '../../src/pages/org/OrgPages';
import { ADMIN_STATE, ORG_B_STATE, ORG_STATE } from '../../src/config/paths';

/**
 * One sign-in per run for each portal; sessions are reused by the admin/org projects.
 * (Every admin sign-in writes an "Admin signed in" audit entry, so we keep it to one.)
 */
setup('authenticate admin (Super Admin, read-only use)', async ({ page }) => {
  const login = new AdminLoginPage(page);
  await login.open();
  await login.signIn(env.ADMIN_USER, env.ADMIN_PASSWORD);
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

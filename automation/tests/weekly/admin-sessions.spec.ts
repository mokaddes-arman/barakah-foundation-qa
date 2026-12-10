import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { AdminLoginPage, AdminPage, UsersPage } from '../../src/pages/admin/AdminPages';

/**
 * WEEKLY admin session checks on a temporary user "qa_tmp_<short>s" (Donor Support), soft-deleted in `finally`;
 * global-teardown's "qa_tmp_<short>" pattern is the safety net. The shared QA role users are never changed.
 * Correct passwords only: the old password is tried once after the change (an expected refusal, not a lockout test).
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 240_000 });

const STAMP = (process.env.QA_RUN_ID || `local${Date.now()}`).replace(/\D/g, '').slice(0, 12);
const SHORT = STAMP.slice(-8);
const USER = `qa_tmp_${SHORT}s`;
const PASSWORD = `QaSess#${STAMP}x`;
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });

async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  const page = await ctx.newPage();
  page.on('dialog', d => d.accept());
  return { ctx, page };
}
async function editHref(page: Page): Promise<string | null> {
  const u = new UsersPage(page); await u.open();
  return u.main.locator('tr', { hasText: `@${USER}` }).first().locator('a[href$="/edit"]').getAttribute('href', { timeout: 5_000 }).catch(() => null);
}
async function signIn(browser: Browser, password: string): Promise<{ ok: boolean; ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, baseURL: env.BASE_URL });
  const page = await ctx.newPage();
  const l = new AdminLoginPage(page); await l.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await l.signIn(USER, password);
  const ok = await page.waitForURL(u => !u.pathname.startsWith('/admin/login'), { timeout: 15_000 }).then(() => true, () => false);
  return { ok, ctx, page };
}

test.describe('AP-19 Admin sessions (temporary user, deleted at the end)', () => {
  test(...tc('TC-AP-19-007', `temp user ${USER} (Donor Support) signed in; Super Admin sets a new password; the open session reloads`), async ({ browser }) => {
    const a = await admin(browser);
    const opened: BrowserContext[] = [];
    try {
      expect(await editHref(a.page), `${USER} exists from an earlier run`).toBeNull();
      await new AdminPage(a.page, '/admin/users/new').open();
      const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Create user' }) });
      await f.locator('[name="fullName"]').fill(`QA Temp ${USER}`);
      await f.locator('[name="username"]').fill(USER);
      await f.locator('[name="email"]').fill(env.ORG_EMAIL.replace(/\+[^@]*@/, `+qatmps${SHORT}@`));
      await f.locator('[name="roleId"]').selectOption({ label: 'Donor Support' });
      await f.locator('[name="password"]').fill(PASSWORD);
      await f.getByRole('button', { name: 'Create user' }).click();
      await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1500);
      const href = await editHref(a.page);
      expect(href, 'temp user created').toBeTruthy();

      const live = await signIn(browser, PASSWORD); opened.push(live.ctx);
      expect(live.ok, 'temp user signs in').toBe(true);
      expect((await live.ctx.request.get('/admin/donors', { maxRedirects: 0 })).status(), 'session works before the change').toBe(200);

      await a.page.goto(href!);
      const e = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Save changes' }) });
      await e.locator('[name="password"]').fill(`${PASSWORD}2`);
      await e.getByRole('button', { name: 'Save changes' }).click();
      await a.page.waitForLoadState('load'); await a.page.waitForTimeout(2000);

      const res = await live.ctx.request.get('/admin/donors', { maxRedirects: 0 });
      await live.page.goto('/admin/donors');
      const at = new URL(live.page.url()).pathname;
      evidence(`open session after the password change: GET /admin/donors → ${res.status()} ${res.headers()['location'] ?? ''}; reload ended at ${at}`);
      const old = await signIn(browser, PASSWORD); opened.push(old.ctx);
      const neu = await signIn(browser, `${PASSWORD}2`); opened.push(neu.ctx);
      evidence(`old password accepted: ${old.ok}; new password accepted: ${neu.ok}`);
      expect.soft(old.ok, 'old password still works').toBe(false);
      expect.soft(neu.ok, 'new password works').toBe(true);
      expect(at, 'existing session ended after another admin changed the password').toMatch(/^\/admin\/login/);
    } finally {
      for (const c of opened) await c.close().catch(() => undefined);
      const href = await editHref(a.page);
      if (href) {
        await a.page.goto(href);
        await a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Delete' }) }).getByRole('button', { name: 'Delete' }).click();
        await a.page.waitForTimeout(2000);
      }
      await a.ctx.close();
    }
  });
});

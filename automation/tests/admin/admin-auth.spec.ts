import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { AdminLoginPage, signInAdmin } from '../../src/pages/admin/AdminPages';

/**
 * Admin login, logged out. Safety rules:
 *  - never send a wrong password for ADMIN_USER (8 tries / 15 min locks the shared Super Admin);
 *  - TC-AP-01-003 uses the dedicated QA admin, one attempt per run; other negative cases use non-existent usernames.
 */
test.use(LOGGED_OUT);

test.describe('AP-01 Authentication (logged out)', () => {
  test.beforeEach(async ({ adminLogin }) => { await adminLogin.open(); });

  test(...tc('TC-AP-01-002'), async ({ adminLogin: l, page }) => {
    await expect(l.h1).toHaveText('Super Admin');
    await expect(l.username).toBeVisible();
    await expect(l.password.input).toBeVisible();
    await expect(l.password.toggle).toBeVisible();
    await expect(l.submit).toBeVisible();
    expect(await page.title()).toMatch(/Admin Login/);
  });

  test(...tc('TC-AP-01-003', 'uses QA_ADMIN_USER (not the shared Super Admin), one attempt per run'), async ({ adminLogin: l, page }) => {
    await l.signIn(env.QA_ADMIN_USER, `Wrong-${Date.now()}`);
    const msg = await l.errorText();
    expect(msg).not.toMatch(/username|user not found|no such|password is wrong|incorrect password/i);
    await expect(page).toHaveURL(/\/admin\/login/);
  });

  test(...tc('TC-AP-01-004'), async ({ adminLogin: l, page }) => {
    await l.signIn(`qa_nonexistent_${Date.now()}`, 'Wrong-Password-123');
    const msg = await l.errorText();
    expect(msg).not.toMatch(/user not found|no such user|unknown user|does not exist/i);
    await expect(page).toHaveURL(/\/admin\/login/);
  });

  test(...tc('TC-AP-01-005'), async ({ adminLogin: l, page }) => {
    await l.submit.click();
    await expect(l.username).toHaveJSProperty('validity.valueMissing', true);
    await l.username.fill('someone');
    await l.submit.click();
    await expect(l.password.input).toHaveJSProperty('validity.valueMissing', true);
    await expect(page).toHaveURL(/\/admin\/login/);
  });

  test(...tc('TC-AP-01-006'), async ({ adminLogin: l }) => {
    await l.password.input.fill('QaToggle#2026');
    await l.password.toggle.click();
    await expect(l.password.input).toHaveAttribute('type', 'text');
    await l.password.toggle.click();
    await expect(l.password.input).toHaveAttribute('type', 'password');
  });

  test(...tc('TC-AP-01-017'), async ({ adminLogin: l, page }) => {
    let dialog = false;
    page.on('dialog', d => { dialog = true; d.dismiss(); });
    for (const u of [`' OR 1=1 -- ${Date.now()}`, `<script>alert(1)</script>${Date.now()}`]) {
      const resp = page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes('/admin/login'));
      await l.signIn(u, 'x-not-a-password');
      const r = await resp;
      expect.soft(r.status(), `server status for ${u.slice(0, 12)}…`).toBeLessThan(500);
      await l.errorText();
      await l.open();
    }
    expect(dialog, 'script executed').toBe(false);
  });

  test(...tc('TC-AP-20-018'), async ({ adminLogin: l }) => {
    await expect(l.password.toggle).toHaveAccessibleName(/show password/i);
    await l.password.toggle.click();
    await expect(l.password.toggle).toHaveAccessibleName(/hide password/i);
  });
});

test.describe('AP-01 Valid sign-in (fresh session)', () => {
  test(...tc('TC-AP-01-001'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await ctx.newPage();
    await signInAdmin(page, env.ADMIN_USER, env.ADMIN_PASSWORD, env.opt('ADMIN_TOTP_SECRET')); // MFA step answered once O2 is fixed
    await expect(page).toHaveURL(/\/admin\/?$/, { timeout: 30_000 });
    await expect(page.locator('h1')).toHaveText('Overview');
    await ctx.close();
  });
});

import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { AdminLoginPage, AdminPage, AuditTrailPage, UsersPage } from '../../src/pages/admin/AdminPages';
import { siteNow, syncSiteClock, totp, totpSecondsLeft, wrongTotp } from '../../src/utils/totp';

/**
 * WEEKLY admin MFA on a temporary user "qa_tmpm_<short>" (soft-deleted by global-teardown). Never touches
 * ADMIN_USER, QA_ADMIN_USER or the shared role users. The login limit is per username (8 / 15 min, shown on
 * /admin/security), so the brute-force case can only lock this temporary user; it runs last.
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 240_000 });

const STAMP = (process.env.QA_RUN_ID || `local${Date.now()}`).replace(/\D/g, '').slice(0, 12);
const SHORT = STAMP.slice(-8);
const USER = `qa_tmpm_${SHORT}`;
const PASSWORD = `QaMfa#${STAMP}x`;
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });
let secret = '';

const codeInput = (page: Page) => page.locator('main input[autocomplete="one-time-code"], main input[name*="code" i], main input[name*="totp" i], main input[inputmode="numeric"]').first();
const mainText = async (page: Page) => (await page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ');

async function fresh(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } }); return { ctx, page: await ctx.newPage() };
}
/** Username + password only. Returns where it ended: 'admin' (signed in), 'code' (MFA step shown) or 'refused'. */
async function passwordStep(page: Page, password = PASSWORD): Promise<'admin' | 'code' | 'refused'> {
  const l = new AdminLoginPage(page); await l.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await l.signIn(USER, password);
  const r = await Promise.race([
    page.waitForURL(u => !u.pathname.startsWith('/admin/login'), { timeout: 20_000 }).then(() => 'admin' as const),
    codeInput(page).waitFor({ state: 'visible', timeout: 20_000 }).then(() => 'code' as const),
  ]).catch(() => 'refused' as const);
  if (r === 'admin' && await codeInput(page).isVisible().catch(() => false)) return 'code'; // MFA step on its own URL
  return r;
}
/** Enters a code on the MFA step; true when an admin page opened. */
async function codeStep(page: Page, code: string): Promise<boolean> {
  const input = codeInput(page);
  await input.fill(code);
  await input.press('Enter'); // the button is "Confirm and enable" on /admin/security; Enter submits either form
  return page.waitForURL(u => !/\/admin\/(login|mfa)/.test(u.pathname) && !u.pathname.includes('verify'), { timeout: 15_000 })
    .then(async () => !(await codeInput(page).isVisible().catch(() => false)), () => false);
}
/**
 * A code with at least `min` seconds left in its window, never from a window already used: the site refuses a used
 * code (TC-AP-01-019), so the code that confirmed the setup cannot sign in as well.
 */
let usedWindow = 0;
async function freshCode(page: Page, min = 8): Promise<string> {
  const window = () => Math.floor(siteNow() / 30_000);
  if (totpSecondsLeft() < min || window() <= usedWindow) await page.waitForTimeout(totpSecondsLeft() * 1000 + 500);
  usedWindow = window();
  return totp(secret);
}

test.describe('AP-01.5 MFA (temporary admin user, deleted at the end)', () => {
  test.beforeAll(async ({ browser }) => {
    await syncSiteClock(env.BASE_URL);
    const ctx = await browser.newContext({ storageState: ADMIN_STATE }); const page = await ctx.newPage();
    const users = new UsersPage(page); await users.open();
    if (!(await users.main.locator('tr', { hasText: `@${USER}` }).count())) {
      await new AdminPage(page, '/admin/users/new').open();
      const f = page.locator('main form', { has: page.getByRole('button', { name: 'Create user' }) });
      await f.locator('[name="fullName"]').fill(`QA Temp MFA ${SHORT}`);
      await f.locator('[name="username"]').fill(USER);
      await f.locator('[name="email"]').fill(env.ORG_EMAIL.replace(/\+[^@]*@/, `+qamfa${SHORT}@`));
      await f.locator('[name="roleId"]').selectOption({ label: 'Board / Auditor' });
      await f.locator('[name="password"]').fill(PASSWORD);
      await f.getByRole('button', { name: 'Create user' }).click();
      await page.waitForLoadState('load'); await page.waitForTimeout(1500);
    }
    await ctx.close();
  });

  test(...tc('TC-AP-01-014', 'temporary user: setup key generated, wrong code confirmed'), async ({ browser }) => {
    const s = await fresh(browser);
    expect(await passwordStep(s.page), 'temp user signs in without MFA').toBe('admin');
    const sec = new AdminPage(s.page, '/admin/security'); await sec.open();
    await s.page.getByRole('button', { name: 'Generate setup key' }).click();
    await codeInput(s.page).waitFor({ state: 'visible', timeout: 20_000 });
    const t = await mainText(s.page);
    const uri = await s.page.locator('main').evaluate(m => m.innerHTML.match(/otpauth:\/\/[^"'<\s]+/)?.[0] ?? '');
    secret = (uri && new URL(uri.replace(/&amp;/g, '&')).searchParams.get('secret')) || (t.match(/\b([A-Z2-7]{4}[\s-]?){4,}[A-Z2-7]*\b/)?.[0] ?? '');
    secret = secret.replace(/[\s-]/g, '');
    evidence(`setup key shown (${secret.length} chars, value not logged); otpauth URI: ${!!uri}`);
    expect(secret.length, 'setup key found on the page').toBeGreaterThanOrEqual(16);
    expect(await codeStep(s.page, wrongTotp(secret)), 'wrong code accepted').toBe(false);
    const after = await mainText(s.page);
    evidence(`after a wrong code: "${after.match(/[^.|]*(not valid|invalid|incorrect|wrong|did not match|try again)[^.|]*/i)?.[0]?.trim() ?? after.slice(0, 160)}"`);
    await sec.open();
    expect(await mainText(s.page), 'MFA still off').toMatch(/does not have MFA|MFA stays off|Generate setup key/i);
    await s.ctx.close();
    const again = await fresh(browser);
    expect(await passwordStep(again.page), 'sign-in still needs no code').toBe('admin');
    await again.ctx.close();
  });

  test(...tc('TC-AP-01-013', 'temporary user: valid code confirms; next sign-in asks for a code'), async ({ browser }) => {
    expect(secret, 'setup key from TC-AP-01-014').not.toBe('');
    const s = await fresh(browser);
    expect(await passwordStep(s.page)).toBe('admin');
    const sec = new AdminPage(s.page, '/admin/security'); await sec.open();
    if (!(await codeInput(s.page).isVisible().catch(() => false))) {
      // the pending key did not survive navigation: generate a new one
      await s.page.getByRole('button', { name: 'Generate setup key' }).click();
      await codeInput(s.page).waitFor({ state: 'visible', timeout: 20_000 });
      const uri = await s.page.locator('main').evaluate(m => m.innerHTML.match(/otpauth:\/\/[^"'<\s]+/)?.[0] ?? '');
      const t = await mainText(s.page);
      secret = ((uri && new URL(uri.replace(/&amp;/g, '&')).searchParams.get('secret')) || (t.match(/\b([A-Z2-7]{4}[\s-]?){4,}[A-Z2-7]*\b/)?.[0] ?? '')).replace(/[\s-]/g, '');
    }
    const input = codeInput(s.page);
    await input.fill(await freshCode(s.page));
    await s.page.getByRole('button', { name: 'Confirm and enable' }).click();
    await s.page.waitForTimeout(2500);
    await sec.open();
    const t = await mainText(s.page);
    evidence(`/admin/security after confirming: "${t.slice(0, 200)}"`);
    expect(t, 'MFA shown as on').not.toMatch(/does not have MFA yet/i);
    expect(t).toMatch(/MFA (is )?(on|enabled|active)|authenticator (is )?(on|enabled|active)|turn off|disable/i);
    await s.ctx.close();
    const next = await fresh(browser);
    expect(await passwordStep(next.page), 'password alone now leads to the code step').toBe('code');
    expect(await codeStep(next.page, await freshCode(next.page)), 'valid code signs in').toBe(true);
    await next.ctx.close();
  });

  test(...tc('TC-AP-01-015', 'temporary user: wrong code, and /admin before the code'), async ({ browser }) => {
    const s = await fresh(browser);
    expect(await passwordStep(s.page)).toBe('code');
    for (const u of ['/admin', '/admin/donors', '/admin/security']) {
      const res = await s.ctx.request.get(u, { maxRedirects: 0 });
      evidence(`${u} before the code → HTTP ${res.status()} ${res.headers()['location'] ?? ''}`);
      expect.soft(res.status(), `${u} opened before the code`).not.toBe(200);
    }
    expect(await codeStep(s.page, wrongTotp(secret)), 'wrong code accepted').toBe(false);
    const t = await mainText(s.page);
    evidence(`message: "${t.match(/[^.|]*(not valid|invalid|incorrect|wrong|did not match|try again)[^.|]*/i)?.[0]?.trim() ?? t.slice(0, 120)}"`);
    const res = await s.ctx.request.get('/admin', { maxRedirects: 0 });
    expect(res.status(), 'admin session after a wrong code').not.toBe(200);
    await s.ctx.close();
    const a = await browser.newContext({ storageState: ADMIN_STATE }); const ap = await a.newPage();
    const audit = new AuditTrailPage(ap); await audit.open();
    const rows = (await audit.rows().allInnerTexts()).slice(0, 15).join('\n');
    evidence(`audit mentions ${USER}'s failed code: ${/sign-in failed|mfa|code/i.test(rows)}`);
    expect.soft(rows, 'failed code audited').toMatch(/sign-in failed|MFA|authenticator|code/i);
    await a.close();
  });

  test(...tc('TC-AP-01-019', 'temporary user: the same code in two browsers within one window'), async ({ browser }) => {
    const A = await fresh(browser); const Bx = await fresh(browser);
    expect(await passwordStep(A.page)).toBe('code');
    expect(await passwordStep(Bx.page)).toBe('code');
    const code = await freshCode(A.page, 15);
    const first = await codeStep(A.page, code);
    const second = await codeStep(Bx.page, code);
    evidence(`first use: ${first ? 'accepted' : 'refused'}; same code again (${totpSecondsLeft()} s left in the window): ${second ? 'ACCEPTED' : 'refused'}`);
    expect(first, 'first use').toBe(true);
    expect(second, 'replayed code accepted in a second browser').toBe(false);
    await A.ctx.close(); await Bx.ctx.close();
  });

  test(...tc('TC-AP-01-018', 'temporary user: 10 wrong codes, then the right one'), async ({ browser }) => {
    const s = await fresh(browser);
    const first = await passwordStep(s.page);
    expect(first).toBe('code');
    const log: string[] = [];
    for (let i = 1; i <= 10; i++) {
      if (!(await codeInput(s.page).isVisible().catch(() => false))) {
        const st = await passwordStep(s.page);
        if (st !== 'code') { log.push(`#${i}: password step ${st}`); break; }
      }
      await codeStep(s.page, wrongTotp(secret));
      const m = (await mainText(s.page)).match(/[^.|]*(too many|locked|wait|try again later|rate)[^.|]*/i)?.[0]?.trim();
      if (m) { log.push(`#${i}: "${m}"`); break; }
    }
    evidence(log.join(' | ') || 'no throttling message after 10 wrong codes');
    expect.soft(log.length, 'wrong codes throttled after a threshold (A22)').toBeGreaterThan(0);
    // Right password + right code straight after: expected to be refused during the cool-down.
    const s2 = await fresh(browser);
    const st = await passwordStep(s2.page);
    const ok = st === 'code' ? await codeStep(s2.page, await freshCode(s2.page)) : st === 'admin';
    evidence(`right code straight after: ${ok ? 'accepted' : 'refused (cool-down)'}`);
    expect.soft(ok, 'correct code accepted during the cool-down').toBe(false);
    await s.ctx.close(); await s2.ctx.close();
  });
});

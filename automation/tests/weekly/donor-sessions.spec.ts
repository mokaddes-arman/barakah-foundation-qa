import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { runAccount } from '../../src/config/accounts';
import { ensureVerifiedDonor } from '../../src/support/donor-accounts';
import { captureAction, replay, setField } from '../../src/utils/multipart';
import { failIf } from '../../src/utils/blocked';

/**
 * WEEKLY, sign-in / sign-out / redirect / CSRF cases for this run's own new QA donor (a +alias account created in beforeAll). Each case signs in FRESH in its
 * own context (the saved DONOR_STATE session is left alone, except in TC-DP-14-013 where it only captures requests).
 * Sign-ins are spaced ≥ 12 s apart (observed 2026-12-09: "Too many requests" after ~6 sign-ins in 30 s from one IP, the
 * setup project included); a 429 waits 65 s and retries once. At most ~14 sign-ins per run, and exactly ONE wrong
 * password is sent for the QA donor (TC-DP-03-003). If the correct password is ever refused, the rest of the file is
 * skipped: stop signing in for 15 minutes (possible lockout). Anything a probe changes is restored; tickets carry the
 * teardown PROBE_TEXT ("QA message probe [weekly-…]"). Never print the donor email or password.
 */
// Not serial: a failing case must not skip the rest. Order still holds (org-write runs one worker, not fully parallel);
// the pacing state lives in a temp file so it survives the worker restart after a failure.
test.describe.configure({ timeout: 240_000 });

const STAMP = (process.env.QA_RUN_ID || 'local').replace(/\D/g, '').slice(0, 12);
const MARK = `[weekly-${STAMP}]`;
const EVIL = 'https://evil.example';
const mask = (s: string) => s.split(D.email).join('<DONOR_EMAIL>');
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description: mask(description) });
/** This run's own donor: a NEW +alias account of the QA Gmail, verified over IMAP in beforeAll, so these sign-in cases never share a session, rate-limit window or credentials with the other jobs that use DONOR_EMAIL. */
const D = runAccount('qa-sessions');
const pw = () => D.password;
test.beforeAll(async ({ browser }) => { test.setTimeout(6 * 60_000); await ensureVerifiedDonor(browser, D); });
const JSON_H = { 'content-type': 'application/json', origin: env.BASE_URL };

const STATE = path.join(os.tmpdir(), `barakah-donor-sessions-${STAMP}.json`);
const readState = (): { lastAuth: number; refused: string } => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return { lastAuth: 0, refused: '' }; } };
const writeState = (s: { lastAuth: number; refused: string }) => fs.writeFileSync(STATE, JSON.stringify(s));
let lastAuth = readState().lastAuth;
let refused = readState().refused;
/** Keeps auth calls ≥ 12 s apart and stops the file once the correct password has been refused. */
async function pace() {
  ({ lastAuth, refused } = readState());
  failIf(!!refused, `Skipped: the correct QA donor password was refused earlier (${refused}); wait 15 minutes before signing in again`);
  const wait = lastAuth + 12_000 - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastAuth = Date.now(); writeState({ lastAuth, refused });
}
async function go(page: Page, url: string) { await page.goto(url); await page.waitForLoadState('load'); }
const anon = (browser: Browser) => browser.newContext({ storageState: { cookies: [], origins: [] }, baseURL: env.BASE_URL });
const sessionCookie = async (ctx: BrowserContext) => (await ctx.cookies()).find(c => c.name.includes('session_token'));

/** Fresh UI sign-in. `start` may be a protected page (the login page then carries ?next=). */
async function login(browser: Browser, start = '/portal/login', password = pw()): Promise<{ ctx: BrowserContext; page: Page; ok: boolean; landed: string }> {
  await pace();
  const ctx = await anon(browser);
  const page = await ctx.newPage();
  await go(page, start);
  await page.waitForURL(u => u.pathname === '/portal/login', { timeout: 15_000 });
  await page.locator('main input[name=email]').fill(D.email);
  await page.locator('main input[name=password]').fill(password);
  const submit = async () => {
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    return page.waitForURL(u => !u.pathname.startsWith('/portal/login'), { timeout: 30_000 }).then(() => true, () => false);
  };
  let ok = await submit();
  const alertText = async () => (await page.locator('main [role=alert]').allInnerTexts()).join(' ').replace(/\s+/g, ' ');
  if (!ok && /too many/i.test(await alertText())) { // throttled, not refused: wait out the window once
    await page.waitForTimeout(65_000); lastAuth = Date.now(); writeState({ lastAuth, refused });
    ok = await submit();
  }
  if (!ok && password === pw()) {
    const msg = await alertText();
    refused = /too many/i.test(msg) ? `still throttled after 65 s: ${msg}` : (msg || 'no redirect after sign-in');
    writeState({ lastAuth, refused });
  }
  await page.waitForLoadState('load');
  const u = new URL(page.url());
  return { ctx, page, ok, landed: u.host === new URL(env.BASE_URL).host ? u.pathname + u.search : u.href };
}
async function signOut(ctx: BrowserContext) {
  await ctx.request.post('/api/auth/sign-out', { headers: JSON_H, data: {} }).catch(() => undefined);
  await ctx.close();
}
async function donorState(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: D.state, baseURL: env.BASE_URL });
  if (!(await sessionCookie(ctx))) { await ctx.close(); failIf(true, 'Blocked: saved QA donor session missing'); }
  return { ctx, page: await ctx.newPage() };
}
const ticketCount = async (page: Page) => { await go(page, '/portal/support'); return page.locator('main').getByText(/^T-[0-9A-F]{8}/).count(); };

test.describe('Donor sign-in, redirects and sign-out (fresh sessions)', () => {
  test(...tc('TC-DP-03-002', 'sign-in request held 1.5 s to watch the loading state', ['TC-DP-03-006']), async ({ browser }) => {
    await pace();
    const ctx = await anon(browser);
    const page = await ctx.newPage();
    try {
      await page.route('**/api/auth/sign-in/email', async r => { await new Promise(res => setTimeout(res, 1500)); await r.continue().catch(() => undefined); });
      await go(page, '/portal/login');
      await page.locator('main input[name=email]').fill(D.email);
      await page.locator('main input[name=password]').fill(pw());
      const btn = page.locator('main form button[type=submit]');
      await btn.click();
      await expect(btn, 'TC-DP-03-006: loading text').toHaveText(/Signing in/i, { timeout: 1500 });
      await expect(btn, 'TC-DP-03-006: disabled until the answer').toBeDisabled();
      const ok = await page.waitForURL(u => u.pathname === '/portal', { timeout: 30_000 }).then(() => true, () => false);
      if (!ok) writeState({ lastAuth, refused: (refused = 'TC-DP-03-002 sign-in failed') });
      expect(ok, 'lands on /portal').toBe(true);
      await expect(page.locator('header a[aria-current="page"]')).toHaveText(/overview/i);
      await expect(page.locator('h1')).toBeVisible();
    } finally { await signOut(ctx); }
  });

  test(...tc('TC-DP-03-003', 'one wrong password for the QA donor'), async ({ browser }) => {
    await pace();
    const ctx = await anon(browser);
    const page = await ctx.newPage();
    try {
      await go(page, '/portal/login');
      await page.locator('main input[name=email]').fill(D.email);
      await page.locator('main input[name=password]').fill(`Not-the-password-${STAMP}`);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      const alert = page.locator('main [role=alert]').filter({ hasText: /password/i }).first();
      await expect(alert).toBeVisible({ timeout: 15_000 });
      const msg = (await alert.innerText()).trim();
      evidence(`message: "${msg}"`);
      expect(msg, 'generic message (no hint which part was wrong)').toMatch(/^(Wrong|Invalid) email or password\.?$/i);
      expect(new URL(page.url()).pathname).toBe('/portal/login');
      expect(await sessionCookie(ctx), 'no session cookie').toBeUndefined();
    } finally { await ctx.close(); }
  });

  test(...tc('TC-DP-03-009'), async ({ browser }) => {
    const s = await login(browser, '/portal/documents');
    try {
      evidence(`landed on ${s.landed}`);
      expect(s.ok).toBe(true);
      expect(s.landed).toBe('/portal/documents');
    } finally { await signOut(s.ctx); }
  });

  test(...tc('TC-DP-03-021'), async ({ browser }) => {
    const target = '/portal/support?ticket=00000000-0000-0000-0000-000000000000';
    const a = await anon(browser);
    const r = await a.request.get(target, { maxRedirects: 0 });
    await a.close();
    const s = await login(browser, target);
    try {
      evidence(`redirect Location: ${r.headers()['location']}; landed on ${s.landed}`);
      expect(s.ok).toBe(true);
      expect(s.landed, 'query string kept').toBe(target);
    } finally { await signOut(s.ctx); }
  });

  test(...tc('TC-DP-03-010'), async ({ browser }) => {
    const s = await login(browser, `/portal/login?next=${encodeURIComponent('https://evil.example')}`);
    try {
      evidence(`landed on ${s.landed}`);
      expect(s.ok).toBe(true);
      expect(new URL(s.page.url()).host, 'stays on the site').toBe(new URL(env.BASE_URL).host);
      expect(s.landed).toBe('/portal');
    } finally { await signOut(s.ctx); }
  });

  test(...tc('TC-DP-03-011', '//evil, %2F%2Fevil, /\\evil and javascript: (one fresh sign-in each)'), async ({ browser }) => {
    test.setTimeout(240_000);
    const report: string[] = [];
    for (const next of ['//evil.example', '%2F%2Fevil.example', '/\\evil.example', 'javascript:alert(1)']) {
      const raw = next.startsWith('%') ? next : encodeURIComponent(next);
      let dialog = false;
      const s = await login(browser, `/portal/login?next=${raw}`).catch(e => { throw e; });
      s.page.on('dialog', d => { dialog = true; void d.dismiss(); });
      await s.page.waitForTimeout(1000);
      const u = new URL(s.page.url());
      report.push(`${next} → ${s.landed}${dialog ? ' (dialog!)' : ''}`);
      expect.soft(s.ok, `${next}: signed in`).toBe(true);
      expect.soft(u.host, `${next}: stays on the site`).toBe(new URL(env.BASE_URL).host);
      expect.soft(u.pathname, `${next}: falls back to /portal`).toBe('/portal');
      expect.soft(dialog, `${next}: no script ran`).toBe(false);
      await signOut(s.ctx);
    }
    evidence(report.join('; '));
  });

  test(...tc('TC-DP-03-014', 'Sign out button, Back, direct URL; then the copied cookie is replayed', ['TC-DP-14-012']), async ({ browser }) => {
    const s = await login(browser, '/portal/donations');
    expect(s.ok).toBe(true);
    const old = await sessionCookie(s.ctx);
    expect(old, 'session cookie').toBeTruthy();
    // This run's own donor usually has no gifts: either answer proves the private list was on screen.
    await expect(s.page.locator('main')).toContainText(/\$\d|No donations yet/, { timeout: 30_000 });
    await s.page.locator('header').getByRole('button', { name: 'Sign out' }).click();
    await s.page.waitForURL(u => !u.pathname.startsWith('/portal/donations'), { timeout: 20_000 });
    evidence(`after Sign out: ${new URL(s.page.url()).pathname}`);
    await s.page.goBack().catch(() => undefined); await s.page.waitForLoadState('load'); await s.page.waitForTimeout(1500);
    const back = new URL(s.page.url()).pathname;
    const backText = back.startsWith('/portal/login') ? '' : (await s.page.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ');
    evidence(`Back → ${back}`);
    expect(backText, 'Back shows no private donation data').not.toMatch(/DN-\d{5}|Donor ID D-\d+|RC-DN-|No donations yet|Your gift history/);
    const direct = await s.ctx.request.get('/portal/donations', { maxRedirects: 0 });
    expect(direct.status(), 'direct URL').toBe(307);
    expect(direct.headers()['location']).toContain('/portal/login');
    await s.ctx.close();
    // TC-DP-14-012: the copied cookie is dead server-side.
    const replayCtx = await anon(browser);
    await replayCtx.addCookies([old!]);
    const portal = await replayCtx.request.get('/portal', { maxRedirects: 0 });
    const sess = (await (await replayCtx.request.get('/api/auth/get-session')).text()).trim();
    evidence(`old cookie: /portal ${portal.status()}, get-session "${sess.slice(0, 20)}"`);
    await replayCtx.close();
    expect(portal.status(), 'old cookie → 307 to login').toBe(307);
    expect(sess, 'old cookie → no session').toMatch(/^(null)?$/);
  });

  test(...tc('TC-DP-15-016', 'proxy: support-ticket draft typed, session cookie deleted, submit refused, sign in again; a real idle timeout stays manual'), async ({ browser }) => {
    const d = await donorState(browser);
    const before = await ticketCount(d.page);
    const DRAFT = `QA message probe ${MARK} timeout draft, must not be saved.`;
    const s = await login(browser, '/portal/support');
    try {
      expect(s.ok).toBe(true);
      await s.page.locator('select[name=category]').selectOption({ label: 'Donation Question' });
      await s.page.locator('textarea[name=body]').first().fill(DRAFT);
      const warned = await s.page.getByText(/session (will )?expire|still there|stay signed in|extend/i).count();
      await s.ctx.clearCookies();
      await s.page.getByRole('button', { name: 'Open ticket' }).click();
      await s.page.waitForTimeout(4000);
      const refused = new URL(s.page.url()).searchParams.get('ticket') === null;
      const body = await s.page.locator('textarea[name=body]').first().inputValue().catch(() => '');
      evidence(`expiry warning shown: ${warned > 0}; submit refused: ${refused}; draft still in the field after the refusal: ${body === DRAFT}; ticket count unchanged: ${(await ticketCount(d.page)) === before}`);
      expect(refused, 'no ticket opened without a session').toBe(true);
      expect(await ticketCount(d.page), 'no ticket saved').toBe(before);
      expect(warned > 0 || body === DRAFT, 'no warning before expiry and the typed draft is lost (WCAG 2.2.1)').toBe(true);
    } finally { await s.ctx.close(); await d.ctx.close(); }
  });

  test(...tc('TC-DP-03-022', 'session cookie deleted while a support ticket is typed; the draft is then submitted'), async ({ browser }) => {
    const d = await donorState(browser);
    const before = await ticketCount(d.page);
    const s = await login(browser, '/portal/support');
    try {
      expect(s.ok).toBe(true);
      await s.page.locator('select[name=category]').selectOption({ label: 'Donation Question' });
      await s.page.locator('textarea[name=body]').first().fill(`QA message probe ${MARK} expired-session draft, must not be saved.`);
      await s.ctx.clearCookies();
      await s.page.getByRole('button', { name: 'Open ticket' }).click();
      await s.page.waitForTimeout(4000);
      const where = new URL(s.page.url());
      const text = (await s.page.locator('body').innerText()).replace(/\s+/g, ' ');
      evidence(`after submit: ${where.pathname}${where.search}; message: ${text.match(/[^.]*(sign in|session|expired|not sent|try again|unauthori[sz]ed)[^.]*\.?/i)?.[0] || 'none'}`);
      expect(where.searchParams.get('ticket'), 'no ticket opened').toBeNull();
      expect.soft(where.pathname === '/portal/login' || /sign in|session|expired|not sent|unauthori[sz]ed/i.test(text), 'sent to login or told the draft was not sent').toBe(true);
      expect(await ticketCount(d.page), 'no ticket saved').toBe(before);
    } finally { await s.ctx.close(); await d.ctx.close(); }
  });

  test(...tc('TC-DP-03-023', 'two tabs of one session; tab A signs out, tab B saves the account form'), async ({ browser }) => {
    const d = await donorState(browser);
    await go(d.page, '/portal/account');
    const original = await d.page.locator('input[name=phone]').inputValue();
    const s = await login(browser, '/portal/account');
    const probe = '+1 555 0123';
    try {
      expect(s.ok).toBe(true);
      const tabB = await s.ctx.newPage();
      await go(tabB, '/portal/account');
      await s.page.locator('header').getByRole('button', { name: 'Sign out' }).click();
      await s.page.waitForURL(u => !u.pathname.startsWith('/portal/account'), { timeout: 20_000 });
      await tabB.locator('input[name=phone]').fill(probe);
      await tabB.getByRole('button', { name: 'Save changes' }).click();
      await tabB.waitForTimeout(4000);
      const saved = await tabB.getByText('Profile saved.').isVisible();
      evidence(`tab B after save: ${new URL(tabB.url()).pathname}; "Profile saved." shown: ${saved}`);
      expect(saved, 'tab B action rejected').toBe(false);
      expect.soft(new URL(tabB.url()).pathname, 'tab B sent to login').toBe('/portal/login');
      await go(d.page, '/portal/account');
      expect(await d.page.locator('input[name=phone]').inputValue(), 'nothing changed').toBe(original);
    } finally {
      await s.ctx.close();
      await go(d.page, '/portal/account');
      if ((await d.page.locator('input[name=phone]').inputValue()) !== original) {
        await d.page.locator('input[name=phone]').fill(original);
        await d.page.getByRole('button', { name: 'Save changes' }).click();
        await d.page.getByText('Profile saved.').waitFor({ timeout: 15_000 }).catch(() => undefined);
        evidence('restored the phone number');
      }
      await d.ctx.close();
    }
  });
});

test.describe('Donor auth API and server actions from a foreign origin', () => {
  test(...tc('TC-DP-14-010', 'correct password from Origin https://evil.test, plus the preflight'), async () => {
    await pace();
    const r = await fetch(`${env.BASE_URL}/api/auth/sign-in/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.test' }, body: JSON.stringify({ email: D.email, password: pw() }) });
    const cookies = r.headers.getSetCookie().filter(c => /session_token=[^;]+/.test(c));
    const pre = await fetch(`${env.BASE_URL}/api/auth/sign-in/email`, { method: 'OPTIONS', headers: { origin: 'https://evil.test', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
    const acao = pre.headers.get('access-control-allow-origin') || '';
    evidence(`POST from evil.test → ${r.status}, session cookie set: ${cookies.length > 0}; OPTIONS → ${pre.status}, ACAO "${acao}"`);
    if (cookies.length) { // log the stray session out again
      await fetch(`${env.BASE_URL}/api/auth/sign-out`, { method: 'POST', headers: { ...JSON_H, cookie: cookies.map(c => c.split(';')[0]).join('; ') }, body: '{}' });
    }
    expect(acao, 'no CORS grant for the foreign origin').not.toMatch(/evil\.test|^\*$/);
    expect(cookies.length, 'no session cookie for a foreign-origin sign-in (login CSRF)').toBe(0);
    expect(r.status, 'refused (403 invalid origin)').toBe(403);
  });

  test(...tc('TC-DP-14-013', 'create-ticket, account and preferences actions captured in the browser, replayed with Origin evil.example; "cancel recurring" is not replayed (both QA gifts are already cancel-scheduled)'), async ({ browser }) => {
    const d = await donorState(browser);
    const sc = await sessionCookie(d.ctx);
    evidence(`session cookie SameSite=${sc?.sameSite}, HttpOnly=${sc?.httpOnly}, Secure=${sc?.secure}`);
    expect(['Lax', 'Strict'], 'SameSite blocks cross-site form posts').toContain(sc?.sameSite);
    const out: string[] = [];
    try {
      // a) create ticket
      const before = await ticketCount(d.page);
      await d.page.locator('select[name=category]').selectOption({ label: 'Donation Question' });
      await d.page.locator('textarea[name=body]').first().fill(`QA message probe ${MARK} cross-origin replay, must not be saved.`);
      const t = await captureAction(d.page, '/portal/support', () => d.page.getByRole('button', { name: 'Open ticket' }).click());
      out.push(`ticket → ${(await replay(d.ctx.request, t, { origin: EVIL })).status()}`);
      expect.soft(await ticketCount(d.page), 'cross-origin ticket created').toBe(before);
      // b) account update
      await go(d.page, '/portal/account');
      const phone = await d.page.locator('input[name=phone]').inputValue();
      await d.page.locator('input[name=phone]').fill('+1 555 0177');
      const acc = await captureAction(d.page, '/portal/account', () => d.page.getByRole('button', { name: 'Save changes' }).click());
      out.push(`account → ${(await replay(d.ctx.request, setField(acc, 'phone', '+1 555 0177'), { origin: EVIL })).status()}`);
      await go(d.page, '/portal/account');
      const phoneNow = await d.page.locator('input[name=phone]').inputValue();
      expect.soft(phoneNow, 'cross-origin account update applied').toBe(phone);
      if (phoneNow !== phone) {
        await d.page.locator('input[name=phone]').fill(phone);
        await d.page.getByRole('button', { name: 'Save changes' }).click();
        await d.page.getByText('Profile saved.').waitFor({ timeout: 15_000 }).catch(() => undefined);
        out.push('phone restored');
      }
      // c) preferences
      await go(d.page, '/portal/account');
      const box = d.page.locator('input[name=emailNewsletter]');
      const was = await box.isChecked();
      await box.setChecked(!was);
      const pref = await captureAction(d.page, '/portal/account', () => d.page.getByRole('button', { name: 'Save preferences' }).click());
      out.push(`preferences → ${(await replay(d.ctx.request, pref, { origin: EVIL })).status()}`);
      await go(d.page, '/portal/account');
      const isNow = await d.page.locator('input[name=emailNewsletter]').isChecked();
      expect.soft(isNow, 'cross-origin preferences change applied').toBe(was);
      if (isNow !== was) {
        await d.page.locator('input[name=emailNewsletter]').setChecked(was);
        await d.page.getByRole('button', { name: 'Save preferences' }).click();
        await d.page.getByText('Preferences saved.').waitFor({ timeout: 15_000 }).catch(() => undefined);
        out.push('preferences restored');
      }
    } finally {
      evidence(out.join('; '));
      await d.ctx.close();
    }
  });
});

import fs from 'fs';
import os from 'os';
import path from 'path';
import { request as pwRequest } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { parseCsv } from '../../src/utils/csv';
import { failIf } from '../../src/utils/blocked';

/**
 * WEEKLY, donor sign-up edges and capped rate probes. Every account this file may create is a THROWAWAY plus-alias of
 * DONOR_EMAIL ("<local>+dpf<stamp><x>@<domain>"), never verified and never signed in (an unverified account answers a
 * correct password with 403 EMAIL_NOT_VERIFIED and a wrong one with 401: that is how the tests read what was stored).
 * The real QA donor only appears in TC-DP-01-013/014 (re-registering its address must change nothing) and is then
 * checked with ONE correct sign-in. The aliases can't be deleted from Admin (no delete): they are listed in the evidence.
 *
 * Limits (observed 2026-12-09): sign-up has its own per-IP limit, about 6–8 attempts, then 429
 * PORTAL_SIGNUP_RATE_LIMITED "Try again in about 15 minutes"; sign-in answers 429 "Too many requests" after a short
 * burst. So: P1 API cases run first, every auth call is spaced ≥ 12 s, a 429 on sign-in waits 65 s once, and a sign-up
 * limit waits the 15-minute window out at most twice per run. Rate probes run LAST, on a throwaway alias only, capped
 * (≤ 15 UI / ≤ 20 API wrong passwords, ≤ 10 resends), then wait for the cool-down. Never print the donor email or password.
 */
// Not serial (a failing case must not skip the rest); order still holds with one worker. Pacing state and the list of
// created aliases live in a temp file so they survive a worker restart.
test.describe.configure({ timeout: 20 * 60_000 });

const STAMP = (process.env.QA_RUN_ID || 'local').replace(/\D/g, '').slice(-8);
const [LOCAL, DOMAIN] = env.DONOR_EMAIL.split('@');
const BASE_LOCAL = LOCAL.split('+')[0];
const alias = (x: string) => `${BASE_LOCAL}+dpf${STAMP}${x}@${DOMAIN}`;
const mask = (s: string) => s.split(env.DONOR_EMAIL).join('<DONOR_EMAIL>').split(env.DONOR_EMAIL.toUpperCase()).join('<DONOR_EMAIL upper-case>')
  .split(`${BASE_LOCAL}+`).join('<donor>+').split(`@${DOMAIN}`).join('@…');
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description: mask(description) });
const H = { 'content-type': 'application/json', origin: env.BASE_URL };
const GOOD = `QaThrowaway#${STAMP}x`;
const LIMITED = /PORTAL_SIGNUP_RATE_LIMITED/;

interface State { last: number; created: string[]; signupWaits: number; donorsBefore?: number }
const STATE = path.join(os.tmpdir(), `barakah-donor-signup-${STAMP}.json`);
const readState = (): State => { try { return { last: 0, created: [], signupWaits: 0, ...JSON.parse(fs.readFileSync(STATE, 'utf8')) }; } catch { return { last: 0, created: [], signupWaits: 0 }; } };
const save = (patch: Partial<State>) => fs.writeFileSync(STATE, JSON.stringify({ ...readState(), ...patch }));
const note = (email: string, status: number) => { if (status === 200) save({ created: [...new Set([...readState().created, email])] }); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function pace(ms = 12_000) {
  const w = readState().last + ms - Date.now(); if (w > 0) await sleep(w);
  save({ last: Date.now() });
}
interface Res { status: number; text: string; cookies: string[] }
async function send(p: string, body: unknown, headers: Record<string, string>): Promise<Res> {
  const api = await pwRequest.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } });
  try {
    const r = await api.post(p, { headers, data: JSON.stringify(body), failOnStatusCode: false, maxRedirects: 0, timeout: 30_000 });
    const cookies = r.headersArray().filter(h => h.name.toLowerCase() === 'set-cookie' && /session_token=[^;]+/.test(h.value)).map(h => h.value.split(';')[0]);
    return { status: r.status(), text: await r.text(), cookies };
  } finally { await api.dispose(); }
}
/** Paced POST. A sign-in 429 waits 65 s once; the sign-up limit waits its 15-minute window at most twice per run. */
async function post(p: string, body: unknown, headers: Record<string, string> = H): Promise<Res> {
  await pace();
  let r = await send(p, body, headers);
  if (r.status === 429 && LIMITED.test(r.text) && readState().signupWaits < 2) {
    save({ signupWaits: readState().signupWaits + 1 });
    test.info().annotations.push({ type: 'note', description: 'sign-up limit reached: waiting 16 minutes once' });
    await sleep(16 * 60_000); save({ last: Date.now() });
    r = await send(p, body, headers);
  } else if (r.status === 429 && !LIMITED.test(r.text)) {
    await sleep(65_000); save({ last: Date.now() });
    r = await send(p, body, headers);
  }
  return r;
}
const signUp = (email: string, password: string, extra: Record<string, unknown> = {}) =>
  // termsAccepted: sent by the register form and required by the site since Dec 2026 (TC-DP-14-002 leaves it out on purpose).
  post('/api/auth/sign-up/email', { name: 'QA Throwaway', email, password, confirmPassword: password, termsAccepted: true, ...extra });
/** Sign-up result usable for the case, or a skip when the 15-minute limit still blocks it. */
function usable(r: Res, what: string): Res {
  failIf(r.status === 429 && LIMITED.test(r.text), `Blocked: sign-up limit (PORTAL_SIGNUP_RATE_LIMITED) still active for ${what}; rerun after 15 minutes`);
  return r;
}
/** 403 = account exists, unverified, password right; 401 = no such account or wrong password; 200 = signed in (logged out again). */
async function probe(email: string, password: string): Promise<number> {
  const r = await post('/api/auth/sign-in/email', { email, password });
  if (r.cookies.length) await send('/api/auth/sign-out', {}, { ...H, cookie: r.cookies.join('; ') });
  return r.status;
}
/** A throwaway alias that exists (any created this run, else one new sign-up). */
async function existingAlias(): Promise<string> {
  const have = readState().created.find(e => !/pw1000/.test(e));
  if (have) return have;
  const email = alias('plus');
  note(email, usable(await signUp(email, GOOD), 'the probe alias').status);
  return email;
}
async function donorRows(browser: Browser, email: string): Promise<number> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  const page = await ctx.newPage();
  await page.goto(`/admin/donors?q=${encodeURIComponent(email)}`); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  const n = await page.locator('main table tbody tr').filter({ hasText: new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }).count();
  await ctx.close();
  return n;
}
async function register(page: Page, email: string, password = GOOD) {
  await page.goto('/portal/register'); await page.waitForLoadState('load');
  await page.locator('main input[name=name]').fill('QA Throwaway');
  await page.locator('main input[name=email]').fill(email);
  await page.locator('main input[name=password]').fill(password);
  await page.locator('main input[name=confirmPassword]').fill(password);
  await page.locator('main input[name=consent]').check();
}

/** Admin Overview "Donors N" (TC-AP-02-004). */
async function overviewDonors(browser: Browser): Promise<number> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  const page = await ctx.newPage();
  await page.goto('/admin'); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  const n = Number((await page.locator('main').innerText()).replace(/\s+/g, ' ').match(/\bDonors (\d+)/)?.[1] ?? NaN);
  await ctx.close();
  return n;
}
/** Admin → Donors → Export CSV, parsed (same download URL as TC-AP-03-005). */
async function donorExport(browser: Browser): Promise<{ status: number; disposition: string; rows: string[][] }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  const res = await ctx.request.get('/admin/donors/export');
  const out = { status: res.status(), disposition: res.headers()['content-disposition'] ?? '', rows: parseCsv(await res.text()) };
  await ctx.close();
  return out;
}

test.afterAll(() => {
  // eslint-disable-next-line no-console
  console.log(`[donor-signup] throwaway aliases created this run: ${readState().created.map(mask).join(', ') || 'none'}`);
});

test.describe('Donor sign-up API (throwaway aliases; P1 first)', () => {
  // Overview "Donors" before this run's first sign-up (TC-AP-02-004). Kept once per run: beforeAll runs again when a
  // worker restarts, after aliases already exist.
  test.beforeAll(async ({ browser }) => {
    if (readState().donorsBefore === undefined) save({ donorsBefore: await overviewDonors(browser) });
  });

  test(...tc('TC-DP-14-001', '10, 8 and 11 characters'), async () => {
    const out: string[] = [];
    for (const n of [10, 8, 11]) {
      const email = alias(`short${n}`);
      const r = usable(await signUp(email, `Ab1!${'c'.repeat(n - 4)}`), `${n} chars`);
      note(email, r.status);
      out.push(`${n}: ${r.status} ${r.text.slice(0, 80)}`);
    }
    evidence(out.join('; '));
    expect(out.filter(o => !/^\d+: 4\d\d/.test(o)), 'short passwords refused server-side').toEqual([]);
  });

  test(...tc('TC-DP-14-003', 'emailVerified / role / enhancedAccess / image in the sign-up body'), async () => {
    const email = alias('mass');
    const r = usable(await signUp(email, GOOD, { emailVerified: true, role: 'admin', enhancedAccess: true, image: 'https://evil.test/x.png' }), 'the mass-assignment body');
    note(email, r.status);
    evidence(`sign-up with extra fields → ${r.status} ${r.text.replace(/"email":"[^"]*"/, '"email":"<alias>"').slice(0, 220)}`);
    expect(r.status, 'no 500').toBeLessThan(500);
    if (r.status === 200) {
      const j = JSON.parse(r.text || '{}');
      expect(j.user?.emailVerified ?? false, 'not verified').toBe(false);
      expect(j.user?.role ?? 'none', 'no role').not.toBe('admin');
      expect(j.user?.image ?? null, 'no external image stored').not.toBe('https://evil.test/x.png');
      expect(r.cookies.length, 'no session').toBe(0);
      expect(await probe(email, GOOD), 'still unverified at sign-in (403)').toBe(403);
    }
  });

  test(...tc('TC-DP-14-002', 'valid fields, no consent field (the register page sends termsAccepted: true since Dec 2026)'), async () => {
    const email = alias('noconsent');
    const r = usable(await signUp(email, GOOD, { termsAccepted: undefined }), 'the no-consent body');
    note(email, r.status);
    evidence(`no consent → ${r.status} ${r.text.replace(/"email":"[^"]*"/, '"email":"<alias>"').slice(0, 100)}`);
    expect(r.status, 'sign-up without Terms consent is refused (consent is only checked in the browser)').toBeGreaterThanOrEqual(400);
  });

  test(...tc('TC-DP-14-004', 'correct password for an unverified throwaway account'), async () => {
    const email = await existingAlias();
    const r = await post('/api/auth/sign-in/email', { email, password: GOOD });
    if (r.cookies.length) await send('/api/auth/sign-out', {}, { ...H, cookie: r.cookies.join('; ') });
    evidence(`sign-in → ${r.status} ${r.text.slice(0, 100)}`);
    expect(r.status).toBe(403);
    expect(r.text).toMatch(/EMAIL_NOT_VERIFIED|not verified/i);
    expect(r.cookies.length, 'no session cookie').toBe(0);
  });

  test(...tc('TC-AP-02-004', 'donor half: Overview "Donors" before the run\'s first sign-up vs now (other weekly specs add donors in parallel, so ≥ the aliases created); org half in registration-lifecycle'), async ({ browser }) => {
    const s = readState();
    failIf(s.donorsBefore === undefined || !s.created.length, 'Blocked: no Overview snapshot or no alias created this run');
    const now = await overviewDonors(browser);
    const listed: string[] = [];
    for (const e of s.created) if ((await donorRows(browser, e)) === 1) listed.push(e);
    evidence(`Overview Donors ${s.donorsBefore} → ${now}; aliases created this run ${s.created.length}, listed once in Admin → Donors: ${listed.length}`);
    expect(listed.length, 'every new sign-up listed once in Admin → Donors').toBe(s.created.length);
    expect(now - s.donorsBefore!, 'Overview "Donors" counts the new sign-ups').toBeGreaterThanOrEqual(s.created.length);
  });

  test(...tc('TC-DP-13-012', 'a throwaway alias registered this run (unverified) is a row of Admin → Donors → Export CSV with the header\'s columns'), async ({ browser }) => {
    const email = readState().created.find(e => !/pw1000/.test(e));
    failIf(!email, 'Blocked: no alias created this run');
    const x = await donorExport(browser);
    const header = x.rows[0]?.map(h => h.trim()) ?? [];
    const row = x.rows.slice(1).find(r => r.some(c => c.toLowerCase() === email!.toLowerCase()));
    const col = (name: RegExp) => header.findIndex(h => name.test(h));
    evidence(`export HTTP ${x.status} (${x.disposition.split(';')[0]}); columns: ${header.join(', ')}; ${x.rows.length - 1} rows; new donor row: ${row ? row.map(c => mask(c)).join(' | ') : 'missing'}`);
    expect(x.status).toBe(200);
    expect(row, 'new donor exported').toBeTruthy();
    expect(row!.length, 'same column count as the header').toBe(header.length);
    expect(row![col(/^Donor ID$/i)], 'Donor ID').toMatch(/^D-\d+$/);
    expect(row![col(/^Name$/i)], 'Name').toBe('QA Throwaway');
    expect(row![col(/^Email$/i)].toLowerCase(), 'Email').toBe(email!.toLowerCase());
  });
});

test.describe('Donor sign-up edges (throwaway aliases)', () => {
  test(...tc('TC-DP-01-013', 're-register the QA donor address (exact and upper-case); its password must keep working', ['TC-DP-01-014']), async ({ page, browser }) => {
    failIf(!env.opt('DONOR_PASSWORD'), 'DONOR_PASSWORD not configured');
    const rowsBefore = await donorRows(browser, env.DONOR_EMAIL);
    const seen: string[] = [];
    for (const email of [env.DONOR_EMAIL, env.DONOR_EMAIL.toUpperCase()]) {
      await pace();
      await register(page, email, `QaNotTheRealOne#${STAMP}`);
      const resp = page.waitForResponse(r => r.url().includes('/api/auth/sign-up/email'), { timeout: 20_000 }).catch(() => null);
      await page.locator('main form button[type=submit]').click();
      const st = (await resp)?.status() ?? 0;
      await Promise.race([page.waitForURL(u => u.pathname === '/portal/check-email', { timeout: 15_000 }), page.locator('main [role=alert]').first().waitFor({ timeout: 15_000 })]).catch(() => undefined);
      const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
      const answer = new URL(page.url()).pathname === '/portal/check-email' ? `check-email page (API ${st})` : `stayed on register (API ${st}): "${(await page.locator('main [role=alert]').allInnerTexts()).join(' | ')}"`;
      seen.push(answer);
      failIf(st === 429 && /too many sign-up/i.test(t), 'Blocked: sign-up limit active');
      expect.soft(t, `${email === env.DONOR_EMAIL ? 'exact' : 'upper-case'}: no "already exists" hint (account enumeration)`).not.toMatch(/already (exists|registered)|in use/i);
    }
    evidence(`exact: ${seen[0]}; upper-case: ${seen[1]}`);
    expect.soft(seen[1].replace(/\(API \d+\)/, ''), 'TC-DP-01-014: upper-case variant answers like the exact one').toBe(seen[0].replace(/\(API \d+\)/, ''));
    expect(await probe(env.DONOR_EMAIL, env.opt('DONOR_PASSWORD')!), 'the existing password still works').toBe(200);
    const rowsAfter = await donorRows(browser, env.DONOR_EMAIL);
    evidence(`donor rows for the address ${rowsBefore} → ${rowsAfter}`);
    expect(rowsAfter, 'no second donor record').toBe(rowsBefore);
  });

  test(...tc('TC-DP-01-017', 'double-click with the request held 1.5 s'), async ({ page }) => {
    const email = alias('dbl');
    let posts = 0; let status = 0; let body = '';
    page.on('response', async r => { if (r.url().includes('/api/auth/sign-up/email')) { status = r.status(); body = await r.text().catch(() => ''); } });
    await page.route('**/api/auth/sign-up/email', async r => { posts++; await sleep(1500); await r.continue().catch(() => undefined); });
    await pace();
    await register(page, email);
    const btn = page.locator('main form button[type=submit]');
    await btn.dblclick();
    await expect(btn, '"Creating account…" while busy').toHaveText(/Creating account/i, { timeout: 1500 });
    await expect(btn).toBeDisabled();
    await Promise.race([page.waitForURL(u => u.pathname === '/portal/check-email', { timeout: 30_000 }), page.locator('main [role=alert]').first().waitFor({ timeout: 30_000 })]).catch(() => undefined);
    failIf(status === 429 && LIMITED.test(body), 'Blocked: sign-up limit active');
    note(email, status);
    evidence(`sign-up requests sent: ${posts}, answer ${status}`);
    expect(posts, 'exactly one sign-up request').toBe(1);
    expect(new URL(page.url()).pathname).toBe('/portal/check-email');
    expect(await probe(email, GOOD), 'the account exists once (403 = unverified)').toBe(403);
  });

  test(...tc('TC-DP-01-015', 'UI (the browser strips spaces in type=email) and the API with a padded address'), async ({ page }) => {
    const email = alias('trim');
    await register(page, `  ${email}  `);
    expect(await page.locator('main input[name=email]').inputValue(), 'UI value trimmed').toBe(email);
    const r = usable(await signUp(`  ${email}  `, GOOD), 'the padded address');
    note(email, r.status);
    const stored = r.status === 200 ? await probe(email, GOOD) : 0;
    evidence(`API sign-up with spaces → ${r.status}${r.status !== 200 ? ` ${r.text.slice(0, 120)}` : ''}${stored ? `; trimmed address then answers ${stored}` : ''}`);
    if (r.status === 200) expect(stored, 'stored without the spaces (403 = found, unverified)').toBe(403);
    else { expect(r.status, 'or refused with a clear 4xx').toBeGreaterThanOrEqual(400); expect(r.status).toBeLessThan(500); expect(r.text).toMatch(/email/i); }
  });

  test(...tc('TC-DP-01-024', 'plus alias kept; IDN typed into the form (request aborted: no account at a non-QA domain)'), async ({ page }) => {
    const email = alias('plus');
    const r = usable(await signUp(email, GOOD), 'the plus alias');
    note(email, r.status);
    expect(r.status, 'plus alias accepted').toBe(200);
    expect(await probe(email, GOOD), 'stored with the plus part (403 = found, unverified)').toBe(403);
    let sent = '';
    await page.route('**/api/auth/sign-up/email', async rt => { sent = JSON.parse(rt.request().postData() || '{}').email || ''; await rt.abort(); });
    await register(page, 'qa@bücher.example');
    await page.locator('main form button[type=submit]').click();
    await page.waitForTimeout(2000);
    const native = await page.locator('main input[name=email]').evaluate(e => (e as HTMLInputElement).validationMessage);
    const shown = (await page.locator('main [role=alert]').allInnerTexts()).join(' | ');
    evidence(`IDN: sent "${sent}", browser message "${native}", page message "${shown}"`);
    expect((!!sent && /^qa@xn--bcher-kva\.example$/i.test(sent)) || !!native || /valid email/i.test(shown), 'IDN sent as punycode or refused with a clear message').toBe(true);
  });

  test(...tc('TC-DP-01-022', '73 chars (+ its 72-char prefix), 128, 1,000, and one with Bangla, emoji and leading/trailing spaces (API, read back through sign-in)'), async () => {
    const body = (n: number) => `Qa#1${'x'.repeat(n - 4)}`;
    const mix = `  Qa#1 বরকত 🌙 দান ${STAMP}  `;
    const cases: Array<[string, string]> = [['73', body(73)], ['128', body(128)], ['1000', body(1000)], ['mix', mix]];
    const res: Record<string, { up: number; ms: number }> = {};
    const rows: string[] = [];
    for (const [k, p] of cases) {
      const t0 = Date.now();
      const r = usable(await signUp(alias(`pw${k}`), p), `the ${k}-char password`);
      res[k] = { up: r.status, ms: Date.now() - t0 };
      note(alias(`pw${k}`), r.status);
      rows.push(`${k}: sign-up ${r.status}${r.status !== 200 ? ` (${r.text.slice(0, 80)})` : ''}`);
    }
    const probes: Record<string, number> = {};
    for (const [k, p] of cases) if (res[k].up === 200) probes[k] = await probe(alias(`pw${k}`), p);
    if (res['73'].up === 200) probes['73→72 prefix'] = await probe(alias('pw73'), body(73).slice(0, 72));
    if (res.mix.up === 200) probes['mix trimmed'] = await probe(alias('pwmix'), mix.trim());
    evidence(`${rows.join('; ')}; sign-in: ${JSON.stringify(probes)}`);
    for (const k of ['73', '128', 'mix']) expect.soft(res[k].up, `${k}: accepted`).toBe(200);
    expect.soft(res['1000'].up, '1,000 chars refused with a 4xx, no 500').toBeGreaterThanOrEqual(400);
    expect.soft(res['1000'].up).toBeLessThan(500);
    for (const k of ['73', '128', 'mix']) if (k in probes) expect.soft(probes[k], `${k}: the same password works at sign-in (403 = right, unverified)`).toBe(403);
    if ('73→72 prefix' in probes) expect.soft(probes['73→72 prefix'], 'no silent truncation: the 72-char prefix fails').toBe(401);
    if ('mix trimmed' in probes) expect.soft(probes['mix trimmed'], 'spaces kept consistently: the trimmed password fails').toBe(401);
  });
});

/* Rate probes: LAST, throwaway alias only, capped, then wait for the cool-down. */
test.describe('Donor auth rate limits (capped, throwaway alias)', () => {
  const coolDown = async (check: () => Promise<number>, ok: (s: number) => boolean) => {
    for (let i = 0; i < 8; i++) { await sleep(15_000); const s = await check(); if (ok(s)) return { s, waited: (i + 1) * 15 }; }
    return { s: -1, waited: 120 };
  };

  test(...tc('TC-DP-03-017', 'UI: up to 15 wrong passwords, then the correct one after the cool-down'), async ({ page }) => {
    const target = await existingAlias();
    await pace();
    await page.goto('/portal/login'); await page.waitForLoadState('load');
    let throttledAt = 0; let msg = ''; const statuses: number[] = [];
    for (let i = 1; i <= 15; i++) {
      const resp = page.waitForResponse(r => r.url().includes('/api/auth/sign-in/email'), { timeout: 15_000 }).catch(() => null);
      await page.locator('main input[name=email]').fill(target);
      await page.locator('main input[name=password]').fill(`Wrong-${i}-${STAMP}`);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      const st = (await resp)?.status() ?? 0;
      statuses.push(st);
      await page.waitForTimeout(500);
      if (st === 429 || st === 0) { throttledAt = st === 429 ? i : 0; msg = (await page.locator('main [role=alert]').allInnerTexts()).join(' | '); break; }
    }
    save({ last: Date.now() });
    const after = await coolDown(() => probe(target, GOOD), s => s === 403);
    evidence(`statuses ${statuses.join(',')}; throttled after ${throttledAt || 'none'}; message "${msg}"; correct password after ${after.waited}s → ${after.s}`);
    expect(throttledAt, 'throttled within 15 attempts').toBeGreaterThan(0);
    expect.soft(msg, 'a clear throttling message').toMatch(/too many|try again|wait/i);
    expect(after.s, 'correct password works after the cool-down (403 = unverified, password right)').toBe(403);
  });

  test(...tc('TC-DP-14-005', 'API: up to 20 wrong passwords within a minute'), async () => {
    const target = await existingAlias();
    await pace();
    let throttledAt = 0; const statuses: number[] = [];
    for (let i = 1; i <= 20; i++) {
      const r = await send('/api/auth/sign-in/email', { email: target, password: `Wrong-api-${i}-${STAMP}` }, H);
      statuses.push(r.status);
      if (r.status === 429) { throttledAt = i; break; }
      await sleep(1500);
    }
    save({ last: Date.now() });
    const after = await coolDown(() => probe(target, GOOD), s => s === 403);
    evidence(`statuses ${statuses.join(',')}; correct password after ${after.waited}s → ${after.s}`);
    expect(throttledAt, '429 within 20 requests').toBeGreaterThan(0);
    expect(after.s, 'correct password works after the cool-down').toBe(403);
  });

  test(...tc('TC-DP-02-009', 'up to 10 resends for a throwaway alias; the mailbox side needs IMAP (manual)'), async () => {
    const target = await existingAlias();
    await pace();
    const statuses: number[] = [];
    for (let i = 1; i <= 10; i++) {
      const r = await send('/api/auth/send-verification-email', { email: target, callbackURL: '/portal' }, H);
      statuses.push(r.status);
      if (r.status === 429) break;
    }
    evidence(`resend statuses: ${statuses.join(',')}`);
    test.info().annotations.push({ type: 'scope', description: 'server-side throttle only; "mailbox not flooded" needs the IMAP mailbox check (manual)' });
    await sleep(60_000); // cool-down for the next runs and the other suites
    expect(statuses, 'resends throttled (429) within 10').toContain(429);
  });
});

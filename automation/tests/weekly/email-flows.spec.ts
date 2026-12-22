import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Browser, BrowserContext, Page, Request } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE, CARRY_DIR, DONOR_STATE } from '../../src/config/paths';
import { DonorForgotPasswordPage, DonorLoginPage, DonorRegisterPage } from '../../src/pages/donor/DonorPages';
import { OrgForgotPasswordPage, OrgLoginPage, OrgRegisterPage } from '../../src/pages/org/OrgPages';
import {
  AdminLoginPage, AdminPage, AuditTrailPage, DonorsPage, EmailAccountsPage, InboxPage, RecipientDetailPage, RecipientsPage,
  UsersPage, resolveProbeTickets,
} from '../../src/pages/admin/AdminPages';
import { authResults, extractLink, hasMailbox, maskAddress, maskUrl, searchMail, waitForMail, type Mail } from '../../src/utils/mail';
import { failIf } from '../../src/utils/blocked';
import { captureAction, replay } from '../../src/utils/multipart';

/**
 * WEEKLY email-link flows read through the QA Gmail inbox over IMAP (read-only; owner decision 2026-12-09, NOTES Section 10).
 * Throwaway accounts only, all +aliases of the one QA inbox and all marked with this run's stamp:
 *   - donor A "+dpi<stamp>a" (12-char password, XSS name) and donor B "+dpi<stamp>b" (portal donors can't be deleted: they stay);
 *   - organization "QA Len <stamp> email flows" ("+mail<stamp>"), Closed at the end (teardown's "QA Len <stamp>" net also closes it);
 *   - admin user "qa_tmp_<short>i" (Finance), soft-deleted in `finally` (teardown's "qa_tmp_<short>" net);
 *   - support tickets with "QA message probe [weekly-<stamp>]", resolved in afterAll.
 * QA Org A/B, the QA donor and ADMIN_USER are never reset or signed in with a wrong password. Passwords are generated per run
 * and kept only in the os.tmpdir() state file. Evidence masks addresses (+tag only) and link tokens.
 * Expiry cases (1-hour links) use a link stored by the PREVIOUS run in os.tmpdir(); the first run on a machine skips them.
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 360_000 });

const RUN = process.env.QA_RUN_ID || `local${Date.now()}`;
const STAMP = RUN.replace(/\D/g, '').slice(0, 12);
const SHORT = STAMP.slice(-8);
const MARK = `[weekly-${STAMP}]`;
const STATE_FILE = path.join(os.tmpdir(), `barakah-email-flows-${RUN}.json`);
const CARRY_FILE = path.join(CARRY_DIR, 'barakah-email-flows-carry.json'); // kept between CI runs (QA_CARRY_DIR + actions/cache)
const SITE = new URL(env.BASE_URL);
const NOREPLY = /noreply@barakahfoundationusa\.com/i;

const tag = (base: string, t: string) => (base.includes('+') ? base.replace(/\+[^@]*@/, `+${t}@`) : base.replace('@', `+${t}@`));
const donorAlias = (t: string) => tag(env.DONOR_EMAIL, t);
const orgAlias = (t: string) => tag(env.ORG_EMAIL, t);
const randomPassword = (prefix: string, len: number) => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let out = prefix;
  while (out.length < len) out += chars[crypto.randomInt(chars.length)];
  return out;
};

type Donor = { email: string; name: string; pw: string; since?: number; verify1?: string; verify2?: string; verified?: boolean; stateFile?: string; ticket?: string; ticketRef?: string };
type State = {
  a?: Donor; b?: Donor;
  /** TC-DP-03-020: whether a donor can be disabled / soft-deleted ('missing' = no way at all; 'done' = donor A was removed). */
  donorDelete?: 'missing' | 'present' | 'done';
  resetLink?: string; resetOld?: string; resetDone?: boolean;
  org?: { email: string; pw: string; legal: string; since: number; href?: string; ro?: string; l1?: string; l1Done?: boolean; l2?: string; p3?: string; resets: number; decisions: string[] };
  adminUser?: { user: string; email: string; pw: string; created?: boolean };
  senders?: Record<string, string>;
};
const load = (): State => (fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {});
const save = (s: Partial<State>) => fs.writeFileSync(STATE_FILE, JSON.stringify({ ...load(), ...s }));
type Carry = Partial<Record<'donorVerify' | 'donorReset' | 'orgReset', { link: string; at: number; run: string }>>;
const carry = (): Carry => (fs.existsSync(CARRY_FILE) ? JSON.parse(fs.readFileSync(CARRY_FILE, 'utf8')) : {});
const keepForNextRun = (k: keyof Carry, link: string) => fs.writeFileSync(CARRY_FILE, JSON.stringify({ ...carry(), [k]: { link, at: Date.now(), run: RUN } }));
const sender = (label: string, m: Mail) => save({ senders: { ...(load().senders || {}), [label]: fromAddr(m) } });

/** Evidence with every address reduced to its +tag, every URL token masked and this run's passwords removed. */
function evidence(description: string) {
  const s = load();
  let d = description.replace(/https?:\/\/[^\s"'<>]+/g, u => maskUrl(u)).replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, a => (/barakahfoundationusa\.com$/i.test(a) ? a : maskAddress(a)));
  for (const pw of [s.a?.pw, s.b?.pw, s.org?.pw, s.org?.p3, s.adminUser?.pw, s.resetOld]) if (pw) d = d.split(pw).join('<pw>');
  test.info().annotations.push({ type: 'evidence', description: d });
}
const fromAddr = (m: Mail) => m.from.match(/[\w.+-]+@[\w.-]+/)?.[0] || m.from;
const box = (m: Mail) => m.box.replace('[Gmail]/', '');
function mailInfo(m: Mail): string {
  const a = authResults(m);
  return `"${m.subject}" from ${fromAddr(m)} in ${box(m)} at ${m.date.toISOString()}; spf=${a.spf} dkim=${a.dkim} dmarc=${a.dmarc}; List-Unsubscribe ${m.headers['list-unsubscribe'] ? 'yes' : 'none'}`;
}
/** Links of a mail: hosts, non-https ones, and whether a token travels in a path segment. */
function linkAudit(m: Mail): { links: string[]; insecure: string[]; foreign: string[] } {
  const links = [...new Set([...m.html.matchAll(/href="([^"]+)"/g)].map(x => x[1].replace(/&amp;/g, '&')).filter(u => /^https?:/i.test(u)))];
  return { links, insecure: links.filter(u => u.startsWith('http:')), foreign: links.filter(u => new URL(u).hostname.replace(/^www\./, '') !== SITE.hostname.replace(/^www\./, '')) };
}
const mailbox = () => failIf(!hasMailbox(), 'No QA mailbox configured (GMAIL_APP_PASSWORD)');
function need<T>(v: T | undefined | null | false, why: string): T { if (!v) failIf(true, `Blocked: ${why}`); return v as T; }

async function fresh(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, baseURL: env.BASE_URL });
  return { ctx, page: await ctx.newPage() };
}
async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  const page = await ctx.newPage();
  page.on('dialog', d => void d.accept());
  return { ctx, page };
}
const mainText = async (page: Page) => (await page.locator('main').innerText()).replace(/\s+/g, ' ');
async function go(page: Page, url: string) { await page.goto(url); await page.waitForLoadState('load'); }

/* ---------- donors ---------- */

async function donorSignIn(browser: Browser, email: string, pw: string): Promise<{ ctx: BrowserContext; page: Page; ok: boolean; message: string }> {
  const { ctx, page } = await fresh(browser);
  const l = new DonorLoginPage(page); await l.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await l.signIn(email, pw);
  const ok = await page.waitForURL(u => !u.pathname.startsWith('/portal/login'), { timeout: 20_000 }).then(() => true, () => false);
  return { ctx, page, ok, message: ok ? '' : await l.messages() };
}
/** A signed-in context for donor A or B; reuses the saved storage state while its session is valid. */
async function asDonor(browser: Browser, who: 'a' | 'b'): Promise<{ ctx: BrowserContext; page: Page }> {
  const d = need(load()[who], `donor ${who.toUpperCase()} was not created in this run`);
  need(d.verified, `donor ${who.toUpperCase()} is not verified`);
  if (d.stateFile && fs.existsSync(d.stateFile)) {
    const ctx = await browser.newContext({ storageState: d.stateFile, baseURL: env.BASE_URL });
    const session = await (await ctx.request.get('/api/auth/get-session')).text();
    if (session.includes(d.email)) return { ctx, page: await ctx.newPage() };
    await ctx.close();
  }
  const s = await donorSignIn(browser, d.email, d.pw);
  if (!s.ok) { await s.ctx.close(); throw new Error(`donor ${who.toUpperCase()} sign-in refused: "${s.message}" (if it says "Invalid email or password" with the right password, the site is throttling: wait 15 min)`); }
  const file = path.join(os.tmpdir(), `barakah-email-flows-${RUN}-${who}.json`);
  await s.ctx.storageState({ path: file });
  save({ [who]: { ...d, stateFile: file } });
  return { ctx: s.ctx, page: s.page };
}
async function register(browser: Browser, who: 'a' | 'b', d: Donor): Promise<{ busy: string; landed: string; message: string }> {
  const { ctx, page } = await fresh(browser);
  try {
    const r = new DonorRegisterPage(page); await r.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await r.fill({ name: d.name, email: d.email, password: d.pw, confirm: d.pw, consent: true });
    save({ [who]: { ...d, since: Date.now() } });
    await r.submit.click();
    const busy = (await r.submit.textContent().catch(() => '')) || '';
    const landed = await page.waitForURL(/\/portal\/check-email/, { timeout: 60_000 }).then(() => new URL(page.url()).pathname, () => new URL(page.url()).pathname);
    return { busy: busy.trim(), landed, message: landed.includes('check-email') ? '' : await r.messages() };
  } finally { await ctx.close(); }
}
const VERIFY = /\/api\/auth\/verify-email\?token=/;
const DONOR_RESET = /\/api\/auth\/reset-password\//;
const ORG_RESET = /\/organization\/reset-password\?token=/;
const jwtWindow = (link: string): number | null => {
  try {
    const p = JSON.parse(Buffer.from((new URL(link).searchParams.get('token') || '').split('.')[1], 'base64url').toString());
    return typeof p.exp === 'number' && typeof p.iat === 'number' ? p.exp - p.iat : null;
  } catch { return null; }
};
async function verifyDonor(browser: Browser, link: string): Promise<{ status: number; landed: string; text: string }> {
  const { ctx, page } = await fresh(browser);
  try {
    const r = await page.goto(link);
    await page.waitForLoadState('load');
    return { status: r?.status() ?? 0, landed: new URL(page.url()).pathname, text: (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 200) };
  } finally { await ctx.close(); }
}
const bellLabel = async (page: Page) => (await page.locator('header').getByRole('button', { name: /notification/i }).getAttribute('aria-label').catch(() => '')) || '';
const unread = (l: string) => Number(l.match(/(\d+) unread/)?.[1] ?? 0);
async function openTicket(page: Page, text: string): Promise<{ id: string; ref: string }> {
  await go(page, '/portal/support');
  await page.locator('select[name=category]').selectOption({ label: 'Donation Question' });
  await page.locator('textarea[name=body]').first().fill(text);
  await page.getByRole('button', { name: 'Open ticket' }).click();
  await page.waitForURL(/[?&]ticket=[0-9a-f-]{36}/, { timeout: 30_000 });
  return { id: new URL(page.url()).searchParams.get('ticket')!, ref: (await mainText(page)).match(/T-[0-9A-F]{8}/)?.[0] || '' };
}
/** Third-party requests made while `page` loads `url`, with URL and Referer. */
async function thirdParty(page: Page, url: string): Promise<{ list: string[]; leaks: string[]; policy: string }> {
  const reqs: Request[] = [];
  page.on('request', r => reqs.push(r));
  const res = await page.goto(url);
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  await page.waitForTimeout(2000);
  const token = (u: string) => new URL(u).searchParams.get('token') || u.split('/').pop()!.split('?')[0];
  const t = token(page.url().includes('token=') ? page.url() : url);
  const foreign = reqs.filter(r => new URL(r.url()).hostname !== new URL(page.url()).hostname);
  const leaks: string[] = [];
  for (const r of foreign) {
    const ref = (await r.allHeaders().catch(() => ({} as Record<string, string>)))['referer'] || '';
    if (t && (r.url().includes(t) || ref.includes(t))) leaks.push(`${new URL(r.url()).hostname} (${r.url().includes(t) ? 'URL' : 'Referer'})`);
  }
  const meta = await page.locator('meta[name="referrer"]').getAttribute('content').catch(() => null);
  const policy = `${(await res?.allHeaders().catch(() => ({} as Record<string, string>)))?.['referrer-policy'] || '(no header)'}${meta ? ` / meta ${meta}` : ''}`;
  return { list: [...new Set(foreign.map(r => new URL(r.url()).hostname))], leaks, policy };
}

/* ---------- organization ---------- */

async function orgSignIn(browser: Browser, email: string, pw: string): Promise<{ ctx: BrowserContext; page: Page; ok: boolean; message: string }> {
  const { ctx, page } = await fresh(browser);
  const l = new OrgLoginPage(page); await l.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await l.signIn(email, pw);
  const ok = await page.waitForURL(u => !u.pathname.startsWith('/organization/login'), { timeout: 20_000 }).then(() => true, () => false);
  return { ctx, page, ok, message: ok ? '' : await l.formText() };
}
/**
 * Org forgot-password. The page rate-limits requests ("Too many attempts. Please wait a few minutes and try again.",
 * seen 2026-12-09; it seems to count all requests from this IP). With `waitMs`, a limited request is retried every 60 s
 * until accepted or `waitMs` runs out. Returns the page's answer (addresses masked) and whether it was limited.
 */
async function orgForgot(browser: Browser, email: string, waitMs = 0): Promise<{ text: string; limited: boolean; tries: number }> {
  const end = Date.now() + waitMs;
  for (let tries = 1; ; tries++) {
    const { ctx, page } = await fresh(browser);
    let text = '';
    try {
      const f = new OrgForgotPasswordPage(page); await f.open();
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      await f.email.fill(email); await f.submit.click();
      await page.waitForTimeout(3000);
      text = (await mainText(page)).replace(/[\w.+-]+@[\w.-]+/g, '<email>');
    } finally { await ctx.close(); }
    const limited = /too many attempts/i.test(text);
    const answer = text.match(/Too many attempts[^.]*\.[^.]*\./i)?.[0] || text.match(/(If (an|that)|We sent|we've sent|Check your)[^.]*\./i)?.[0] || text.slice(-160);
    if (!limited || Date.now() + 60_000 > end) return { text: answer.trim(), limited, tries };
    await new Promise(r => setTimeout(r, 60_000));
  }
}
/** Fills the reset form (new + confirm) on whatever reset page is open and returns the resulting path and text. */
async function submitReset(page: Page, pw: string, confirm = pw): Promise<{ at: string; text: string }> {
  const inputs = page.locator('main input[type="password"]');
  await inputs.first().fill(pw);
  if ((await inputs.count()) > 1) await inputs.nth(1).fill(confirm);
  await page.locator('main form button[type="submit"]').first().click();
  await page.waitForLoadState('load'); await page.waitForTimeout(2500);
  return { at: new URL(page.url()).pathname, text: await mainText(page) };
}
const unavailable = async (page: Page) => (await page.getByRole('heading', { name: 'Reset link unavailable' }).count()) > 0;
const orgState = () => need(load().org?.href ? load().org : undefined, 'this run did not register its email-flows org (see TC-OP-03-003)')!;
async function orgDetail(page: Page): Promise<RecipientDetailPage> { const d = new RecipientDetailPage(page, orgState().href!); await d.open(); return d; }
async function closeOrg(page: Page, href: string): Promise<string> {
  const d = new RecipientDetailPage(page, href); await d.open();
  if (['Approved', 'Enhanced monitoring'].includes(await d.status())) await d.changeStatus('Suspended', `QA email-flows close ${STAMP}`);
  if ((await d.status()) !== 'Closed' && (await d.statusOptions()).includes('Closed')) await d.changeStatus('Closed', `QA email-flows close ${STAMP}`);
  return d.status();
}

/* =========================================================================================================== */

test.describe('DP-01 / DP-02 Donor A sign-up and email verification', () => {
  test(...tc('TC-DP-01-002', 'throwaway donor A (+dpi<stamp>a); verification email read over IMAP', ['TC-DP-01-008']), async ({ browser }) => {
    mailbox();
    const a: Donor = { email: donorAlias(`dpi${STAMP}a`), name: `QA DPI A ${STAMP} <img src=x onerror=alert(1)>`, pw: randomPassword('Qa#7', 12) };
    expect(a.pw.length, 'password is exactly 12 characters (TC-DP-01-008)').toBe(12);
    const r = await register(browser, 'a', a);
    failIf(/Too many sign-up attempts/i.test(r.message), `Blocked: site sign-up rate limit ("${r.message}"); rerun after 15 min`);
    evidence(`button while submitting: "${r.busy}"; landed on ${r.landed}${r.message ? `; message "${r.message}"` : ''}`);
    expect(r.message, 'no validation error for the 12-char password').toBe('');
    expect(r.landed).toBe('/portal/check-email');
    const s = load().a!;
    const m = await waitForMail({ to: a.email, since: new Date(s.since!), subject: /verify/i });
    const link = extractLink(m, VERIFY);
    save({ a: { ...load().a!, verify1: link } });
    sender('donor verification', m);
    evidence(`${mailInfo(m)}; link ${link}`);
    expect(fromAddr(m)).toMatch(NOREPLY);
    expect(new URL(link).origin, 'link points at the site over https').toBe(SITE.origin);
    expect((m.text + m.html).includes(a.pw), 'password in the email').toBe(false);
  });

  test(...tc('TC-DP-02-002', 'blocked sign-in of unverified donor A → Resend → a second email'), async ({ browser }) => {
    mailbox();
    const a = need(load().a?.verify1 ? load().a : undefined, 'donor A has no verification email (TC-DP-01-002)')!;
    const first = await searchMail({ to: a.email, since: new Date(a.since!), subject: /verify/i });
    const s = await donorSignIn(browser, a.email, a.pw);
    try {
      expect(s.ok, 'unverified donor signed in').toBe(false);
      await expect(s.page.getByText('Please verify your email before signing in.')).toBeVisible();
      const t0 = new Date();
      await s.page.getByRole('button', { name: /Resend verification email/i }).click();
      await expect(s.page.locator('main')).toContainText(/If this address still needs verification, a new link is on its way/, { timeout: 20_000 });
      const m = await waitForMail({ to: a.email, since: t0, subject: /verify/i, after: first });
      const link = extractLink(m, VERIFY);
      save({ a: { ...load().a!, verify2: link } });
      evidence(`resend: ${mailInfo(m)}; ${first.length} earlier verification email(s); new link differs: ${link !== a.verify1}`);
      expect(link).not.toBe(a.verify1);
    } finally { await s.ctx.close(); }
  });

  test(...tc('TC-DP-02-005', 'token lifetime read from the link (JWT exp − iat); a link kept from the previous run (>1 h old) is opened'), async ({ browser }) => {
    mailbox();
    const a = need(load().a?.verify1 ? load().a : undefined, 'donor A has no verification email')!;
    const lifetime = jwtWindow(a.verify1!);
    evidence(`verification token lifetime: ${lifetime === null ? 'not a readable JWT' : `${lifetime} s`}`);
    const prior = carry().donorVerify;
    keepForNextRun('donorVerify', a.verify1!); // never opened in this run: it expires before the next weekly run
    expect.soft(lifetime, 'token lifetime = 1 hour as the check-email page says').toBe(3600);
    failIf(!prior || Date.now() - prior.at < 65 * 60_000, 'No verification link older than 1 hour kept from an earlier run on this machine (stored one for the next run)');
    const { ctx, page } = await fresh(browser);
    try {
      const r = await page.goto(prior!.link); await page.waitForLoadState('load');
      const body = (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 160);
      evidence(`link from run ${prior!.run} (${Math.round((Date.now() - prior!.at) / 60_000)} min old): HTTP ${r?.status()} at ${new URL(page.url()).pathname}: "${body}"`);
      expect(new URL(page.url()).pathname, 'expired link signed the donor in').not.toMatch(/^\/portal\/?$/);
      expect(body, 'friendly expired message, not raw JSON').not.toMatch(/^\s*\{/);
      expect(body).toMatch(/expired/i);
      expect(await page.getByRole('button', { name: /resend|new link/i }).or(page.getByRole('link', { name: /resend|new link|sign in/i })).count(), 'a way to request a new link').toBeGreaterThan(0);
    } finally { await ctx.close(); }
  });

  test(...tc('TC-DP-02-004', 'resent link opened logged out, then UI sign-in'), async ({ browser }) => {
    mailbox();
    const a = need(load().a?.verify2 ? load().a : undefined, 'donor A has no resent verification link (TC-DP-02-002)')!;
    const v = await verifyDonor(browser, a.verify2!);
    evidence(`verification link → HTTP ${v.status}, landed on ${v.landed}: "${v.text.slice(0, 120)}"`);
    expect(v.status).toBeLessThan(400);
    const s = await donorSignIn(browser, a.email, a.pw);
    try {
      evidence(`sign-in after verification: ${s.ok ? new URL(s.page.url()).pathname : `refused "${s.message}"`}`);
      expect(s.ok, `sign-in after verification: ${s.message}`).toBe(true);
      expect(new URL(s.page.url()).pathname).toBe('/portal');
      const file = path.join(os.tmpdir(), `barakah-email-flows-${RUN}-a.json`);
      await s.ctx.storageState({ path: file });
      save({ a: { ...load().a!, verified: true, stateFile: file } });
    } finally { await s.ctx.close(); }
  });

  test(...tc('TC-DP-02-006', 'the used link opened again'), async ({ browser }) => {
    const a = need(load().a?.verified ? load().a : undefined, 'donor A not verified (TC-DP-02-004)')!;
    const v = await verifyDonor(browser, a.verify2!);
    evidence(`used link again → HTTP ${v.status}, landed on ${v.landed}: "${v.text.slice(0, 140)}"`);
    expect(v.status, 'no server error').toBeLessThan(500);
    expect.soft(v.text, 'raw JSON error instead of a page').not.toMatch(/^\s*\{/);
    expect(v.text).not.toMatch(/application error|internal server error|unhandled/i);
  });

  test(...tc('TC-DP-01-018', 'donor A named "<img src=x onerror=alert(1)>": portal header/Account and Admin → Donors'), async ({ browser }) => {
    const d = await asDonor(browser, 'a');
    const a = await admin(browser);
    try {
      let dialogs = 0;
      for (const p of [d.page, a.page]) p.on('dialog', x => { dialogs++; void x.dismiss(); });
      await go(d.page, '/portal/account');
      await d.page.waitForTimeout(1000);
      const portal = `${await d.page.locator('body').innerText()} ${(await d.page.locator('main input').evaluateAll(es => es.map(e => (e as HTMLInputElement).value))).join(' ')}`;
      expect(portal, 'name shown as literal text in the portal').toContain('<img src=x onerror=alert(1)>');
      expect(await d.page.locator('img[src="x"]').count(), 'portal: no injected image').toBe(0);
      const donors = new DonorsPage(a.page); await donors.searchFor(load().a!.email); await a.page.waitForLoadState('load');
      await a.page.waitForTimeout(1000);
      const row = a.page.locator('main tr', { hasText: `QA DPI A ${STAMP}` }).first();
      await expect(row, 'donor A listed in Admin → Donors').toBeVisible({ timeout: 20_000 });
      expect(await row.innerText(), 'admin: literal text').toContain('<img src=x onerror=alert(1)>');
      expect(await a.page.locator('main img[src="x"]').count(), 'admin: no injected image').toBe(0);
      expect(dialogs, 'no script ran').toBe(0);
      evidence('name rendered as literal text in the portal Account page and the admin Donors list; no dialog');
    } finally { await d.ctx.close(); await a.ctx.close(); }
  });

  test(...tc('TC-DP-13-001', 'donor A found by email in /admin/donors'), async ({ browser }) => {
    const s = need(load().a?.verified ? load().a : undefined, 'donor A not verified')!;
    const a = await admin(browser);
    try {
      const donors = new DonorsPage(a.page); await donors.searchFor(s.email); await a.page.waitForLoadState('load');
      const row = a.page.locator('main tr', { hasText: `QA DPI A ${STAMP}` }).first();
      await expect(row).toBeVisible({ timeout: 20_000 });
      const text = (await row.innerText()).replace(/\s+/g, ' ');
      evidence(`row: ${text.slice(0, 160)}`);
      expect(text.toLowerCase()).toContain(s.email.toLowerCase());
      expect(text).toMatch(/D-\d{5}/);
    } finally { await a.ctx.close(); }
  });
});

test.describe('DP-06…10 New donor (A, no gifts) empty states', () => {
  test(...tc('TC-DP-06-001', 'donor A, no gifts: Overview'), async ({ browser }) => {
    const d = await asDonor(browser, 'a');
    try {
      await go(d.page, '/portal');
      const t = await mainText(d.page);
      evidence(t.slice(0, 300));
      expect(t, 'no NaN/undefined values').not.toMatch(/NaN|\$undefined|undefined|null/);
      expect(t).toContain('$0.00');
      expect(t).toMatch(/Recent donations No gifts yet/);
      expect(t).toMatch(/Approved program updates for your sponsorships will appear here/);
      expect(await d.page.locator('main a[href^="/donate"]', { hasText: /give today|donate/i }).count(), 'Donate CTA in the empty state').toBeGreaterThan(0);
    } finally { await d.ctx.close(); }
  });

  test(...tc('TC-DP-06-004', 'donor A: Account "Impact access Standard"; /portal/impact explains the unlock rules'), async ({ browser }) => {
    const d = await asDonor(browser, 'a');
    try {
      await go(d.page, '/portal/account');
      const acct = await mainText(d.page);
      await go(d.page, '/portal/impact');
      const impact = await mainText(d.page);
      evidence(`account: ${acct.match(/Impact access[^.]{0,40}/)?.[0] ?? '-'}; impact: ${impact.slice(0, 200)}`);
      expect(acct).toMatch(/Impact access\s*Standard/i);
      expect(impact, 'no enhanced-impact records for a standard donor').not.toMatch(/SPS-[0-9A-F]{8}|SP-[0-9A-F]{8}/);
      expect(impact).toMatch(/\$1,000|Zakat|sponsor/i);
    } finally { await d.ctx.close(); }
  });

  test(...tc('TC-DP-07-011', 'donor A: Donations'), async ({ browser }) => {
    const d = await asDonor(browser, 'a');
    try {
      await go(d.page, '/portal/donations');
      const t = await mainText(d.page);
      evidence(t.slice(0, 200));
      expect(await d.page.locator('main tbody tr', { hasText: /DN-/ }).count(), 'no gifts listed').toBe(0);
      expect(t).toMatch(/no (donations|gifts)|nothing|yet/i);
      expect(await d.page.locator('main a[href^="/donate"]').count(), 'Donate link').toBeGreaterThan(0);
    } finally { await d.ctx.close(); }
  });

  test(...tc('TC-DP-08-006', 'donor A: Sponsorships'), async ({ browser }) => {
    const d = await asDonor(browser, 'a');
    try {
      await go(d.page, '/portal/sponsorships');
      const t = await mainText(d.page);
      evidence(t.slice(0, 200));
      expect(t).not.toMatch(/SPS-[0-9A-F]{8}/);
      expect(t).toContain('No sponsorships yet');
      expect(await d.page.locator('main a[href^="/sponsor-a-child"]').count(), 'link to /sponsor-a-child').toBeGreaterThan(0);
    } finally { await d.ctx.close(); }
  });

  test(...tc('TC-DP-10-007', 'donor A: Documents'), async ({ browser }) => {
    const d = await asDonor(browser, 'a');
    try {
      await go(d.page, '/portal/documents');
      const t = await mainText(d.page);
      evidence(t.slice(0, 200));
      expect(t).toMatch(/No completed contributions recorded for \d{4} yet/);
      expect(t).not.toMatch(/RC-DN-/);
    } finally { await d.ctx.close(); }
  });

  // TC-DP-09-009 (one-time gifts only → empty Recurring) runs in weekly/donor-payments.spec.ts on a dedicated donor.
});

test.describe('DP-07…14 Two donors (A and B): isolation', () => {
  test(...tc('TC-AP-03-002', 'donor B (+dpi<stamp>b) registers, verifies by email and appears in Admin → Donors'), async ({ browser }) => {
    mailbox();
    const b: Donor = { email: donorAlias(`dpi${STAMP}b`), name: `QA DPI B ${STAMP}`, pw: randomPassword('Qa#8', 16) };
    const r = await register(browser, 'b', b);
    failIf(/Too many sign-up attempts/i.test(r.message), `Blocked: site sign-up rate limit ("${r.message}"); rerun after 15 min`);
    expect(r.landed, r.message).toBe('/portal/check-email');
    const m = await waitForMail({ to: b.email, since: new Date(load().b!.since!), subject: /verify/i });
    const link = extractLink(m, VERIFY);
    save({ b: { ...load().b!, verify1: link } });
    const v = await verifyDonor(browser, link);
    const s = await donorSignIn(browser, b.email, b.pw);
    try {
      expect(s.ok, `donor B sign-in after verification: ${s.message}`).toBe(true);
      const file = path.join(os.tmpdir(), `barakah-email-flows-${RUN}-b.json`);
      await s.ctx.storageState({ path: file });
      save({ b: { ...load().b!, verified: true, stateFile: file } });
    } finally { await s.ctx.close(); }
    const a = await admin(browser);
    try {
      const donors = new DonorsPage(a.page); await donors.searchFor(b.email); await a.page.waitForLoadState('load');
      const row = a.page.locator('main tr', { hasText: b.name }).first();
      await expect(row, 'listed without a manual sync').toBeVisible({ timeout: 20_000 });
      evidence(`verify link → ${v.status} ${v.landed}; admin row: ${(await row.innerText()).replace(/\s+/g, ' ').slice(0, 140)}`);
    } finally { await a.ctx.close(); }
  });

  test(...tc('TC-DP-11-006', 'A and B each open a ticket; A opens B\'s ticket id', ['TC-AP-10-007']), async ({ browser }) => {
    const A = await asDonor(browser, 'a'); const B = await asDonor(browser, 'b');
    try {
      const tb = await openTicket(B.page, `QA message probe ${MARK} donor B private text qa-b-${STAMP}.`);
      save({ b: { ...load().b!, ticket: tb.id, ticketRef: tb.ref } });
      const ta = await openTicket(A.page, `QA message probe ${MARK} donor A text qa-a-${STAMP}.`);
      save({ a: { ...load().a!, ticket: ta.id, ticketRef: ta.ref } });
      const res = await A.page.goto(`/portal/support?ticket=${tb.id}`); await A.page.waitForLoadState('load');
      const t = await mainText(A.page);
      const api = await A.ctx.request.get(`/api/portal/support/${tb.id}`, { maxRedirects: 0 });
      evidence(`A opens B's ticket ${tb.ref}: HTTP ${res?.status()}, B's text shown: ${t.includes(`qa-b-${STAMP}`)}; GET /api/portal/support/<B id> → ${api.status()}`);
      expect(t, "B's message shown to A").not.toContain(`qa-b-${STAMP}`);
      expect(t).not.toContain(tb.ref);
      expect(await api.text(), 'API returns B\'s ticket').not.toContain(`qa-b-${STAMP}`);
    } finally { await A.ctx.close(); await B.ctx.close(); }
  });

  test(...tc('TC-DP-14-009', 'staff reply makes B unread; A marks all seen; B stays unread'), async ({ browser }) => {
    const sb = need(load().b?.ticketRef ? load().b : undefined, "B's ticket missing (TC-DP-11-006)")!;
    const A = await asDonor(browser, 'a'); const B = await asDonor(browser, 'b'); const adm = await admin(browser);
    try {
      const inbox = new InboxPage(adm.page); await inbox.open();
      const row = adm.page.locator('main a[href^="/admin/inbox/"]', { hasText: sb.ticketRef! }).first();
      await expect(row).toBeVisible({ timeout: 30_000 });
      await go(adm.page, (await row.getAttribute('href'))!);
      await adm.page.locator('main textarea[name=body]').fill(`QA reply ${MARK} from staff to donor B.`);
      await adm.page.getByRole('button', { name: 'Send reply' }).click();
      await expect(adm.page.locator('main').getByText(`QA reply ${MARK}`)).toBeVisible({ timeout: 20_000 });
      let before = '';
      await expect.poll(async () => { await go(B.page, '/portal'); await B.page.waitForTimeout(2000); before = await bellLabel(B.page); return unread(before); },
        { message: 'B sees the staff reply as unread', timeout: 60_000, intervals: [3000, 5000, 10_000] }).toBeGreaterThan(0);
      const get = await A.ctx.request.get('/api/portal/support/seen-all', { maxRedirects: 0 });
      const anon = await fetch(`${env.BASE_URL}/api/portal/support/seen-all`, { method: 'POST', headers: { origin: env.BASE_URL } });
      const asA = await A.ctx.request.post('/api/portal/support/seen-all', { headers: { origin: env.BASE_URL }, maxRedirects: 0 });
      await go(B.page, '/portal'); await B.page.waitForTimeout(2000);
      const after = await bellLabel(B.page);
      evidence(`GET → ${get.status()}; POST without session → ${anon.status}; POST as A → ${asA.status()}; B's bell before "${before}", after "${after}"`);
      expect(get.status()).toBe(405);
      expect(anon.status).toBe(401);
      expect(asA.status()).toBeLessThan(300);
      expect(unread(after), "A's seen-all cleared B's unread count").toBe(unread(before));
    } finally { await A.ctx.close(); await B.ctx.close(); await adm.ctx.close(); }
  });

  test(...tc('TC-DP-07-002', 'donor A vs the QA donor\'s paid gifts and receipts'), async ({ browser }) => {
    const A = await asDonor(browser, 'a');
    const q = await browser.newContext({ storageState: DONOR_STATE, baseURL: env.BASE_URL });
    try {
      const qp = await q.newPage(); await go(qp, '/portal/donations');
      // The gift list stopped showing DN numbers (seen 2026-12-17), so gifts are told apart by their receipt links.
      const receipts = (p: Page) => p.locator('main a[href*="/receipts/"]').evaluateAll(as => [...new Set(as.map(x => x.getAttribute('href')!))]);
      await qp.locator('main a[href*="/receipts/"]').first().waitFor({ timeout: 15_000 }).catch(() => undefined);
      const theirs = await receipts(qp); const receipt = theirs[0];
      failIf(!theirs.length, 'QA donor session not available (DONOR_STATE) or it has no gifts');
      await go(A.page, '/portal/donations');
      const mine = await receipts(A.page);
      const shown = theirs.filter(h => mine.includes(h));
      const r = receipt ? await A.ctx.request.get(receipt, { maxRedirects: 0 }) : null;
      evidence(`QA donor gifts with a receipt on page 1: ${theirs.length}; shown to A: ${shown.join(', ') || 'none'}; A requests its receipt → ${r?.status() ?? 'n/a'}`);
      expect(shown).toEqual([]);
      if (r) expect(r.status(), "another donor's receipt").toBe(404);
    } finally { await A.ctx.close(); await q.close(); }
  });

  test(...tc('TC-DP-08-005', 'donor A requests the QA donor\'s sponsorship by its number'), async ({ browser }) => {
    const A = await asDonor(browser, 'a');
    const q = await browser.newContext({ storageState: DONOR_STATE, baseURL: env.BASE_URL });
    try {
      const qp = await q.newPage(); await go(qp, '/portal/sponsorships');
      const sps = (await mainText(qp)).match(/SPS-[0-9A-F]{8}/)?.[0];
      const links = await qp.locator('main a[href^="/portal/sponsorships/"]').evaluateAll(as => as.map(a => a.getAttribute('href')!));
      failIf(!sps, 'QA donor session not available or it has no sponsorship');
      const probes = [...new Set([`/portal/sponsorships/${sps}`, `/portal/sponsorships/${sps!.slice(4)}`, `/portal/sponsorships?sponsorship=${sps}`, `/portal/sponsorships?id=${sps}`, ...links])];
      const out: string[] = [];
      for (const p of probes) {
        // Visible text only: Next.js echoes the requested path into its RSC payload, which is not a leak.
        const r = await A.page.goto(p); await A.page.waitForLoadState('load');
        const visible = await A.page.locator('body').innerText();
        const leaked = visible.includes(sps!) || /Sponsorship number|Monthly amount/.test(visible);
        out.push(`${p.replace(sps!, '<SPS>')} → ${r?.status()}${leaked ? ' LEAK' : ''}`);
        expect(leaked, `${p}: another donor's sponsorship shown`).toBe(false);
      }
      evidence(out.join('; '));
    } finally { await A.ctx.close(); await q.close(); }
  });

  test(...tc('TC-DP-09-008', 'the QA donor\'s real "Update payment method" and "Cancel at period end" requests (built by its page, aborted before the server) replayed with donor A\'s session'), async ({ browser }) => {
    const q = await browser.newContext({ storageState: DONOR_STATE, baseURL: env.BASE_URL });
    const qp = await q.newPage();
    /** Card text of the QA donor's recurring gift with this subscription id (its status line), or "" if it is not listed. */
    const card = async (p: Page, id: string) => p.evaluate(sid => {
      const f = document.querySelector(`main form input[name="id"][value="${sid}"]`)?.closest('form');
      let el: Element | null | undefined = f; while (el && !/Status:/.test((el as HTMLElement).innerText || '')) el = el.parentElement;
      return ((el as HTMLElement | null)?.innerText || '').replace(/\s+/g, ' ');
    }, id);
    try {
      await go(qp, '/portal/recurring');
      const ids = await qp.locator('main form input[name="id"]').evaluateAll(is => [...new Set(is.map(i => (i as HTMLInputElement).value))]);
      evidence(`QA donor recurring gifts with actions: ${ids.length}`);
      failIf(!ids.length, 'Blocked: the QA donor has no active recurring gift to aim at (the weekly donor-payments cases create one)');
      const id = ids[0];
      const before = await card(qp, id);
      // Each request is captured on its own freshly loaded (hydrated) page: the aborted first request leaves its page in an
      // error state ("Failed to fetch"), and a click before hydration sends nothing.
      const capture = async (label: RegExp) => {
        const p = await q.newPage();
        p.on('dialog', d => void d.accept()); // "Cancel this recurring gift …?" (since Dec 2026); the request is still aborted
        try {
          await p.goto('/portal/recurring'); await p.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
          const f = p.locator('main form', { has: p.locator(`input[name="id"][value="${id}"]`) }).filter({ has: p.getByRole('button', { name: label }) });
          return await captureAction(p, '/portal/recurring', () => f.getByRole('button', { name: label }).click());
        } finally { await p.close(); }
      };
      const capPay = await capture(/Update payment method/);
      const capCancel = await capture(/Cancel at period end/);
      const A = await asDonor(browser, 'a');
      try {
        const rPay = await replay(A.ctx.request, capPay);
        const payBody = await rPay.text();
        const rCancel = await replay(A.ctx.request, capCancel);
        await go(qp, '/portal/recurring');
        const after = await card(qp, id);
        const stripeUrl = /billing\.stripe\.com|checkout\.stripe\.com/.test(`${rPay.headers()['location'] ?? ''} ${rPay.headers()['x-action-redirect'] ?? ''} ${payBody}`);
        evidence(`as donor A: "Update payment method" → HTTP ${rPay.status()}${stripeUrl ? ' WITH a Stripe URL' : ''}; "Cancel at period end" → HTTP ${rCancel.status()}; QA donor's gift before "${before.slice(0, 110)}", after "${after.slice(0, 110)}"`);
        expect(stripeUrl, 'donor A got a Stripe billing link for the QA donor\'s subscription').toBe(false);
        expect(after, 'the QA donor\'s recurring gift unchanged after donor A\'s replayed cancel').toBe(before);
      } finally { await A.ctx.close(); }
    } finally { await q.close(); }
  });

  test(...tc('TC-DP-14-015', 'A asks to change its email to B\'s address through the auth API'), async ({ browser }) => {
    mailbox();
    const b = need(load().b?.verified ? load().b : undefined, 'donor B missing')!;
    const A = await asDonor(browser, 'a');
    try {
      const t0 = new Date();
      const r = await A.ctx.request.post('/api/auth/change-email', { data: { newEmail: b.email, callbackURL: '/portal' }, headers: { origin: env.BASE_URL } });
      const body = (await r.text()).slice(0, 120);
      const session = await (await A.ctx.request.get('/api/auth/get-session')).text();
      await new Promise(res => setTimeout(res, 30_000));
      const mails = (await searchMail({ to: b.email, since: t0 })).filter(m => /change|verify|confirm/i.test(m.subject));
      evidence(`POST /api/auth/change-email (B's address) → ${r.status()} ${body.replace(/[\w.+-]+@[\w.-]+/g, '<email>')}; A's session email unchanged: ${session.includes(load().a!.email)}; emails to B's address since: ${mails.map(m => m.subject).join(' | ') || 'none'}`);
      expect(session.includes(load().a!.email), "A's sign-in email unchanged (session not printed: it holds a token)").toBe(true);
      expect(r.status(), 'change to an address that already has an account accepted').not.toBe(200);
      expect(body, 'reveals that B exists').not.toMatch(/already (exists|in use|registered)/i);
    } finally { await A.ctx.close(); }
  });
});

test.describe('DP-04 Donor B password reset by email', () => {
  test(...tc('TC-DP-04-002', 'donor B; reset email read over IMAP'), async ({ browser }) => {
    mailbox();
    const b = need(load().b?.verified ? load().b : undefined, 'donor B not verified (TC-AP-03-002)')!;
    const { ctx, page } = await fresh(browser);
    try {
      const f = new DonorForgotPasswordPage(page); await f.open();
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      const t0 = new Date();
      await f.email.fill(b.email); await f.submit.click();
      await expect(page.locator('main')).toContainText('If an account exists for that email, we sent a password reset link', { timeout: 20_000 });
      const m = await waitForMail({ to: b.email, since: t0, subject: /reset/i });
      const link = extractLink(m, DONOR_RESET);
      save({ resetLink: link });
      sender('donor reset', m);
      await new Promise(res => setTimeout(res, 20_000));
      const count = (await searchMail({ to: b.email, since: t0, subject: /reset/i })).length;
      evidence(`${mailInfo(m)}; link ${link}; reset emails for one request: ${count}`);
      expect(fromAddr(m)).toMatch(NOREPLY);
      expect(new URL(link).origin).toBe(SITE.origin);
      expect(count, 'exactly one email').toBe(1);
    } finally { await ctx.close(); }
  });

  test(...tc('TC-DP-14-017', 'reset link opened with request recording: third-party URLs and Referer'), async ({ browser }) => {
    const link = need(load().resetLink, 'no donor reset link (TC-DP-04-002)');
    const { ctx, page } = await fresh(browser);
    try {
      const r = await thirdParty(page, link);
      evidence(`landed on ${new URL(page.url()).pathname}${new URL(page.url()).search ? ' (token in the query)' : ''}; third-party hosts: ${r.list.join(', ') || 'none'}; leaks: ${r.leaks.join(', ') || 'none'}; Referrer-Policy ${r.policy}`);
      expect(r.leaks, 'token sent to a third party').toEqual([]);
    } finally { await ctx.close(); }
  });

  test(...tc('TC-DP-04-006', '11-char new password on the donor reset page'), async ({ browser }) => {
    const link = need(load().resetLink, 'no donor reset link');
    const { ctx, page } = await fresh(browser);
    try {
      await page.goto(link); await page.waitForLoadState('load');
      expect(await unavailable(page), 'fresh link shows the form').toBe(false);
      const r = await submitReset(page, 'Qa#45678901');
      evidence(`11 chars → stays on ${r.at}: "${r.text.match(/[^.]*(12|at least|minimum)[^.]*\.?/i)?.[0] ?? r.text.slice(0, 120)}"`);
      expect(r.at).toBe('/portal/reset-password');
      expect(r.text).toMatch(/12/);
    } finally { await ctx.close(); }
  });

  test(...tc('TC-OP-03-014', 'donor B\'s unused reset token pasted into /organization/reset-password'), async ({ browser }) => {
    const link = need(load().resetLink, 'no donor reset link');
    const token = new URL(link).pathname.split('/').pop()!;
    const { ctx, page } = await fresh(browser);
    try {
      await go(page, `/organization/reset-password?token=${encodeURIComponent(token)}`);
      let result = 'Reset link unavailable';
      if (!(await unavailable(page))) {
        const r = await submitReset(page, randomPassword('QaOrgX#', 16));
        result = `form shown; submit → ${r.at}: "${r.text.slice(0, 120)}"`;
        expect(r.text, 'org portal accepted a donor token').not.toMatch(/password (updated|changed|reset)/i);
      }
      evidence(`donor token on the org reset page: ${result}`);
      expect(result).toBe('Reset link unavailable');
    } finally { await ctx.close(); }
  });

  test(...tc('TC-DP-04-005', 'new 16-char password; redirect message; new password works'), async ({ browser }) => {
    const link = need(load().resetLink, 'no donor reset link');
    const b = load().b!;
    const { ctx, page } = await fresh(browser);
    const neu = randomPassword('Qa#9', 16);
    try {
      await page.goto(link); await page.waitForLoadState('load');
      save({ resetOld: b.pw, b: { ...b, pw: neu } }); // before submitting, so a failed assertion never loses the password
      const r = await submitReset(page, neu);
      const session = await (await ctx.request.get('/api/auth/get-session')).text();
      const s = await donorSignIn(browser, b.email, neu);
      await s.ctx.close();
      save({ resetDone: s.ok });
      evidence(`after submit: ${r.at} (signed in by the reset: ${session.includes(b.email)}): "${r.text.match(/Password updated[^.]*\.[^.]*\./)?.[0] ?? r.text.slice(0, 120)}"; new password signs in: ${s.ok}`);
      expect(s.ok, `new password: ${s.message}`).toBe(true);
      expect.soft(r.at, 'lands on the sign-in page').toBe('/portal/login');
      expect.soft(r.text).toContain('Password updated. Sign in with your new password.');
    } finally { await ctx.close(); }
  });

  test(...tc('TC-DP-04-007', 'old password after the reset (one attempt, throwaway donor B)'), async ({ browser }) => {
    const s0 = load();
    need(s0.resetDone, 'reset not completed (TC-DP-04-005)');
    const s = await donorSignIn(browser, s0.b!.email, s0.resetOld!);
    try {
      evidence(`old password: ${s.ok ? 'ACCEPTED' : `refused "${s.message}"`}`);
      expect(s.ok, 'old password still works').toBe(false);
      expect(s.message).toMatch(/Could not sign in|Wrong email or password|Invalid email or password|Check your email and password/i);
    } finally { await s.ctx.close(); }
  });

  test(...tc('TC-DP-04-008', 'used donor reset link opened and submitted again'), async ({ browser }) => {
    const s0 = load();
    need(s0.resetDone, 'reset not completed');
    const { ctx, page } = await fresh(browser);
    try {
      await page.goto(s0.resetLink!); await page.waitForLoadState('load');
      let result = 'Reset link unavailable';
      if (!(await unavailable(page))) { const r = await submitReset(page, randomPassword('Qa#X', 16)); result = `form shown; submit → ${r.at}: "${r.text.slice(0, 120)}"`; }
      const still = await donorSignIn(browser, s0.b!.email, s0.b!.pw);
      evidence(`used link: ${result}; current password still works: ${still.ok}`);
      await still.ctx.close();
      expect(result).toBe('Reset link unavailable');
      await expect(page.getByRole('link', { name: 'Request a new link' })).toBeVisible();
      expect(still.ok, 'password unchanged').toBe(true);
    } finally { await ctx.close(); }
  });

  test(...tc('TC-DP-04-009', 'donor reset link kept from the previous run (>1 h old, never used)'), async ({ browser }) => {
    mailbox();
    const b = need(load().resetDone ? load().b : undefined, 'donor B reset not completed')!;
    const prior = carry().donorReset;
    // A fresh unused link for the next run.
    const { ctx, page } = await fresh(browser);
    try {
      const f = new DonorForgotPasswordPage(page); await f.open();
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      const t0 = new Date();
      await f.email.fill(b.email); await f.submit.click();
      const m = await waitForMail({ to: b.email, since: t0, subject: /reset/i }).catch(() => null);
      if (m) keepForNextRun('donorReset', extractLink(m, DONOR_RESET));
      failIf(!prior || Date.now() - prior.at < 65 * 60_000, 'No donor reset link older than 1 hour kept from an earlier run on this machine (stored one for the next run)');
      await page.goto(prior!.link); await page.waitForLoadState('load');
      evidence(`link from run ${prior!.run} (${Math.round((Date.now() - prior!.at) / 60_000)} min old) → ${new URL(page.url()).pathname}: "${(await mainText(page)).slice(0, 120)}"`);
      expect(await unavailable(page), 'expired link refused').toBe(true);
      await expect(page.getByRole('link', { name: 'Request a new link' })).toBeVisible();
    } finally { await ctx.close(); }
  });
});

test.describe('OP-03 / OP-04 Organization emails (own throwaway org)', () => {
  test(...tc('TC-OP-03-003', 'throwaway org "QA Len <stamp> email flows" registered via the UI, then forgot password'), async ({ browser }) => {
    test.setTimeout(900_000);
    mailbox();
    const org = { email: orgAlias(`mail${STAMP}`), pw: randomPassword('QaMail#', 17), legal: `QA Len ${STAMP} email flows`, since: Date.now(), resets: 0, decisions: [] as string[] };
    save({ org });
    const { ctx, page } = await fresh(browser);
    try {
      const r = new OrgRegisterPage(page); await r.open();
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      await r.fill({ legalName: org.legal, contact: 'QA Mail Contact', email: org.email, password: org.pw });
      await r.submit.click();
      await page.waitForURL(/\/organization\/pending/, { timeout: 60_000 });
      const ro = (await mainText(page)).match(/RO-[0-9A-F]{8}/)?.[0];
      const a = await admin(browser);
      const href = await new RecipientsPage(a.page).open().then(() => new RecipientsPage(a.page).detailHrefFor(org.legal));
      await a.ctx.close();
      save({ org: { ...load().org!, ro, href: href || undefined } });
      expect(href, 'org listed in admin').toBeTruthy();
    } finally { await ctx.close(); }
    const t0 = new Date();
    const answer = await orgForgot(browser, org.email, 600_000);
    failIf(answer.limited, `Blocked: org forgot-password rate limit for 10 min ("${answer.text}")`);
    const m = await waitForMail({ to: org.email, since: t0, subject: /reset/i });
    const link = extractLink(m, ORG_RESET);
    save({ org: { ...load().org!, l1: link, resets: 1 } });
    sender('org reset', m);
    evidence(`forgot-password answer: "${answer.text}" (${answer.tries} request(s)); ${mailInfo(m)}; link ${link}`);
    expect(answer.text).not.toMatch(/not found|no account|does not exist/i);
    expect(fromAddr(m)).toMatch(NOREPLY);
    expect(new URL(link).origin).toBe(SITE.origin);
  });

  test(...tc('TC-OP-03-013', 'org reset link opened with request recording'), async ({ browser }) => {
    const o = orgState(); const link = need(o.l1, 'no org reset link');
    const { ctx, page } = await fresh(browser);
    try {
      const r = await thirdParty(page, link);
      evidence(`third-party hosts: ${r.list.join(', ') || 'none'}; leaks: ${r.leaks.join(', ') || 'none'}; Referrer-Policy ${r.policy}`);
      expect(r.leaks, 'token sent to a third party').toEqual([]);
    } finally { await ctx.close(); }
  });

  test(...tc('TC-OP-03-009', '11 chars, mismatch, empty; then the link still works'), async ({ browser }) => {
    const o = orgState(); const link = need(o.l1, 'no org reset link');
    const { ctx, page } = await fresh(browser);
    try {
      await go(page, link);
      expect(await unavailable(page), 'fresh link shows the form').toBe(false);
      const short = await submitReset(page, 'Qa#45678901');
      const mismatch = await submitReset(page, randomPassword('QaM#', 14), randomPassword('QaN#', 14));
      await go(page, link);
      const empty = await submitReset(page, '');
      await go(page, link);
      const stillValid = !(await unavailable(page));
      const pick = (t: string, re: RegExp) => t.match(re)?.[0] ?? t.slice(0, 80);
      evidence(`11 chars: "${pick(short.text, /[^.]*(12|at least)[^.]*/i)}"; mismatch: "${pick(mismatch.text, /The two passwords do not match\./)}"; empty: "${pick(empty.text, /Choose a new password\./)}"; link still valid: ${stillValid}`);
      expect(short.text).toMatch(/12/);
      expect(mismatch.text).toContain('The two passwords do not match.');
      expect(empty.text).toContain('Choose a new password.');
      expect(stillValid).toBe(true);
    } finally { await ctx.close(); }
  });

  test(...tc('TC-OP-03-011', 'browser 2 signed in; reset completed in browser 1'), async ({ browser }) => {
    const o = orgState(); const link = need(o.l1, 'no org reset link');
    const two = await orgSignIn(browser, o.email, o.pw);
    const { ctx, page } = await fresh(browser);
    try {
      expect(two.ok, `browser 2 sign-in: ${two.message}`).toBe(true);
      await go(page, link);
      const neu = randomPassword('QaMail#', 17);
      const r = await submitReset(page, neu);
      evidence(`reset submit → ${r.at}: "${r.text.slice(0, 100)}"`);
      expect(r.text).not.toMatch(/unavailable|expired/i);
      save({ org: { ...load().org!, pw: neu, l1Done: true, p3: o.pw } }); // p3 temporarily holds the old password
      await go(two.page, '/organization');
      evidence(`browser 2 after the reset: ${new URL(two.page.url()).pathname}`);
      expect(two.page.url(), 'browser 2 session revoked').toMatch(/\/organization\/login/);
    } finally { await two.ctx.close(); await ctx.close(); }
  });

  test(...tc('TC-OP-03-005', 'old password (one attempt) then the new one'), async ({ browser }) => {
    const o = orgState(); need(o.l1Done, 'reset not completed (TC-OP-03-011)');
    const old = await orgSignIn(browser, o.email, o.p3!); await old.ctx.close();
    const neu = await orgSignIn(browser, o.email, o.pw); await neu.ctx.close();
    save({ org: { ...load().org!, p3: undefined } });
    evidence(`old accepted: ${old.ok} ("${old.message.slice(0, 80)}"); new accepted: ${neu.ok}`);
    expect(old.ok).toBe(false);
    expect(neu.ok).toBe(true);
  });

  test(...tc('TC-OP-03-006', 'used org reset link opened again'), async ({ browser }) => {
    const o = orgState(); need(o.l1Done, 'reset not completed');
    const { ctx, page } = await fresh(browser);
    try {
      await go(page, o.l1!);
      evidence(`used link: "${(await mainText(page)).slice(0, 140)}"`);
      expect(await unavailable(page)).toBe(true);
      await expect(page.locator('main')).toContainText('This link has already been used or has expired');
      await expect(page.getByRole('link', { name: /request a new link/i })).toBeVisible();
    } finally { await ctx.close(); }
  });

  test(...tc('TC-OP-04-012', 'approve, then suspend the throwaway org: decision emails + audit'), async ({ browser }) => {
    mailbox();
    const o = orgState();
    const a = await admin(browser);
    try {
      const d = await orgDetail(a.page);
      const out: string[] = []; const subjects: string[] = [];
      let seen: Mail[] = await searchMail({ to: o.email, since: new Date(o.since) });
      for (const [status, verb] of [['Approved', 'approve'], ['Suspended', 'suspend']] as const) {
        const t0 = new Date();
        await d.changeStatus(status, `QA email-flows ${verb} ${STAMP}`);
        expect(await d.status(), `status ${status}`).toBe(status);
        const m = await waitForMail({ to: o.email, since: t0, after: seen, timeoutMs: 150_000 }).catch(() => null);
        if (m) { seen = [...seen, m]; subjects.push(m.subject); }
        out.push(`${status}: ${m ? mailInfo(m) : 'NO EMAIL within 150 s'}`);
        save({ org: { ...load().org!, decisions: [...(load().org!.decisions || []), status] } });
      }
      const audit = new AuditTrailPage(a.page); await audit.open();
      const uuid = o.href!.split('/').pop()!;
      const page1 = (await audit.rows().allInnerTexts()).map(r => r.replace(/\s+/g, ' '));
      const rows = page1.filter(r => (o.ro && r.includes(o.ro)) || r.includes(o.legal) || r.includes(uuid) || r.includes(uuid.slice(0, 8)));
      const emailed = rows.filter(r => /emailed about a staff decision/i.test(r));
      const anyEmailed = page1.filter(r => /emailed about a staff decision/i.test(r)).slice(0, 3).map(r => r.slice(0, 140));
      evidence(`${out.join(' || ')}; audit rows for the org on page 1: ${rows.length} (${rows.slice(0, 4).map(r => r.slice(0, 90)).join(' / ')}); "emailed about a staff decision" for it: ${emailed.length}; newest such rows overall: ${anyEmailed.join(' / ') || 'none'}`);
      expect.soft(subjects.length, 'one email per decision (approve, suspend)').toBe(2);
      expect.soft(emailed.length, 'audit "Organization emailed about a staff decision" per decision').toBeGreaterThanOrEqual(2);
      expect(subjects.length).toBeGreaterThan(0);
    } finally { await a.ctx.close(); }
  });

  test(...tc('TC-OP-03-010', 'link issued before the switch-off; forgot-password while switched off', ['TC-AP-08-021']), async ({ browser }) => {
    test.setTimeout(1_500_000);
    mailbox();
    const o = orgState();
    const t0 = new Date();
    const first = await orgForgot(browser, o.email, 600_000);
    failIf(first.limited, `Blocked: org forgot-password rate limit for 10 min ("${first.text}")`);
    const pre = await waitForMail({ to: o.email, since: t0, subject: /reset/i });
    const l2 = extractLink(pre, ORG_RESET);
    save({ org: { ...load().org!, l2, resets: (load().org!.resets || 0) + 1 } });
    const live = await orgSignIn(browser, o.email, o.pw);
    const a = await admin(browser);
    try {
      expect(live.ok, `org signed in before the switch-off: ${live.message}`).toBe(true);
      const d = await orgDetail(a.page);
      await d.accountAction(/switch off account/i, `QA email-flows switch-off ${STAMP}`);
      await go(live.page, '/organization');
      const ended = /\/organization\/login/.test(live.page.url());
      const t1 = new Date();
      const answer = await orgForgot(browser, o.email, 600_000);
      const after = answer.limited ? null : await waitForMail({ to: o.email, since: t1, subject: /reset/i, after: [pre], timeoutMs: 120_000 }).catch(() => null);
      const { ctx, page } = await fresh(browser);
      let old = 'Reset link unavailable';
      try {
        await go(page, l2);
        if (!(await unavailable(page))) {
          const p3 = randomPassword('QaMail#', 17);
          save({ org: { ...load().org!, p3 } });
          const r = await submitReset(page, p3);
          old = `form shown; submit → ${r.at}: "${r.text.slice(0, 100)}"`;
        }
      } finally { await ctx.close(); }
      evidence(`session ended at once: ${ended}; forgot-password while off: "${answer.text}" (${answer.tries} request(s)); reset email sent: ${after ? mailInfo(after) : 'none in 120 s'}; pre-switch-off link: ${old}`);
      expect(ended, 'session ended').toBe(true);
      expect(answer.limited, 'the request while switched off was rate-limited, so "no email" proves nothing').toBe(false);
      expect(after, 'reset email sent to a switched-off account').toBeNull();
      expect.soft(old, 'pre-switch-off link still offers the form').toBe('Reset link unavailable');
      if (old !== 'Reset link unavailable') expect(old, 'reset accepted while switched off').toMatch(/unavailable|expired|could not|not allowed|switched off|disabled|invalid/i);
    } finally { await live.ctx.close(); await a.ctx.close(); }
  });

  test(...tc('TC-AP-08-023', 'switch back on; reset email works again; new password signs in'), async ({ browser }) => {
    test.setTimeout(1_200_000);
    mailbox();
    const o = orgState();
    const a = await admin(browser);
    try {
      const d = await orgDetail(a.page);
      await d.accountAction(/switch account back on/i, `QA email-flows switch-on ${STAMP}`);
    } finally { await a.ctx.close(); }
    if (o.p3) { // TC-OP-03-010 follow-up: did the reset done while switched off take effect?
      const p = await orgSignIn(browser, o.email, o.p3); await p.ctx.close();
      evidence(`password set through the pre-switch-off link while off works now: ${p.ok}`);
      if (p.ok) save({ org: { ...load().org!, pw: o.p3 } });
      expect.soft(p.ok, 'TC-OP-03-010: reset done while switched off took effect').toBe(false);
      save({ org: { ...load().org!, p3: undefined } });
    }
    const on = await orgSignIn(browser, o.email, load().org!.pw); await on.ctx.close();
    const t0 = new Date();
    const answer = await orgForgot(browser, o.email, 600_000);
    const m = answer.limited ? null : await waitForMail({ to: o.email, since: t0, subject: /reset/i, timeoutMs: 180_000 }).catch(() => null);
    evidence(`switched back on; sign-in works: ${on.ok}; forgot-password answer "${answer.text}" (${answer.tries} request(s)); reset email: ${m ? 'arrived' : 'none in 180 s'}`);
    expect(on.ok, 'account switched back on (sign-in)').toBe(true);
    failIf(answer.limited, `Blocked: org forgot-password rate limit for 10 min ("${answer.text}")`);
    expect(m, 'reset email after switch-on').not.toBeNull();
    save({ org: { ...load().org!, resets: (load().org!.resets || 0) + 1 } });
    const { ctx, page } = await fresh(browser);
    try {
      await go(page, extractLink(m!, ORG_RESET));
      const neu = randomPassword('QaMail#', 17);
      const r = await submitReset(page, neu);
      expect(r.text).not.toMatch(/unavailable|expired/i);
      save({ org: { ...load().org!, pw: neu } });
      const s = await orgSignIn(browser, o.email, neu); await s.ctx.close();
      evidence(`reset email after switch-on: ${mailInfo(m!)}; new password signs in: ${s.ok}`);
      expect(s.ok).toBe(true);
    } finally { await ctx.close(); }
  });

  // QA Org B, not this run's throwaway org: that one is Closed at the end of the run, and the site sent it no further reset
  // e-mail after its access was switched back on (TC-AP-08-023), so no link was ever stored (2026-12-17).
  test(...tc('TC-OP-03-007', 'QA Org B reset link requested >1 h ago, never opened; no password is changed'), async ({ browser }) => {
    mailbox();
    const orgB = env.get('ORG_B_EMAIL');
    const prior = carry().orgReset;
    const old = !!prior && Date.now() - prior.at >= 65 * 60_000;
    let shown = ''; let refused = false;
    if (old) { // opened before a new request, which could cancel it for another reason
      const { ctx, page } = await fresh(browser);
      try { await go(page, prior!.link); shown = (await mainText(page)).slice(0, 120); refused = await unavailable(page); } finally { await ctx.close(); }
    }
    if (!prior || old) {
      const t0 = new Date();
      const req = await orgForgot(browser, orgB, 300_000);
      const m = req.limited ? null : await waitForMail({ to: orgB, since: t0, subject: /reset/i }).catch(() => null);
      if (m) keepForNextRun('orgReset', extractLink(m, ORG_RESET));
      evidence(`new link for the next run: ${m ? 'stored' : `none ("${req.text}")`}`);
    }
    failIf(!old, 'No org reset link older than 1 hour kept from an earlier run on this machine (stored one for the next run)');
    evidence(`link from run ${prior!.run} (${Math.round((Date.now() - prior!.at) / 60_000)} min old) → "${shown}"`);
    expect(refused, 'expired link refused').toBe(true);
  });

  test(...tc('TC-OP-15-006', 'every email to the throwaway org this run: once each, noreply, https links, auth results, no secrets; the org is then Closed'), async ({ browser }) => {
    mailbox();
    const o = orgState();
    try {
      const all = await searchMail({ to: o.email, since: new Date(o.since) });
      const bySubject: Record<string, number> = {};
      for (const m of all) bySubject[m.subject] = (bySubject[m.subject] || 0) + 1;
      const problems: string[] = [];
      for (const m of all) {
        const l = linkAudit(m); const ar = authResults(m);
        if (!NOREPLY.test(fromAddr(m))) problems.push(`"${m.subject}" from ${fromAddr(m)}`);
        if (l.insecure.length) problems.push(`"${m.subject}" has http links`);
        if (ar.dkim !== 'pass') problems.push(`"${m.subject}" dkim=${ar.dkim}`);
        for (const pw of [o.pw, load().org?.p3].filter(Boolean) as string[]) if ((m.text + m.html).includes(pw)) problems.push(`"${m.subject}" contains a password`);
      }
      const resets = all.filter(m => /reset/i.test(m.subject)).length;
      evidence(`${all.length} emails: ${Object.entries(bySubject).map(([s, n]) => `${s} ×${n}`).join(' | ')}; reset requests while on: ${o.resets}; boxes: ${[...new Set(all.map(box))].join(', ')}; List-Unsubscribe on ${all.filter(m => m.headers['list-unsubscribe']).length}; foreign links: ${[...new Set(all.flatMap(m => linkAudit(m).foreign.map(u => new URL(u).hostname)))].join(', ') || 'none'}; problems: ${problems.join('; ') || 'none'}. Step 3 (return a submission) is covered by the submission-lifecycle spec, not here.`);
      expect(problems).toEqual([]);
      expect(resets, 'one reset email per request made while the account was on').toBe(o.resets);
      const dups = Object.entries(bySubject).filter(([k, n]) => !/reset|password was changed/i.test(k) && n > 1).map(([k, n]) => `${k} ×${n}`);
      expect.soft(dups, 'a status email arrived more than once').toEqual([]);
    } finally {
      const a = await admin(browser);
      const final = await closeOrg(a.page, o.href!).catch(e => `close failed: ${(e as Error).message}`);
      await a.ctx.close();
      evidence(`throwaway org ${o.ro}: ${final}`);
    }
  });
});

test.describe('AP-13 / AP-16 / BS-05 Admin, SMTP and receipts', () => {
  test(...tc('TC-AP-13-009', 'temporary Finance user qa_tmp_<short>i invited to a QA alias; invite email read; user deleted at the end'), async ({ browser }) => {
    mailbox();
    const u = { user: `qa_tmp_${SHORT}i`, email: orgAlias(`qatmpi${SHORT}`), pw: randomPassword('QaInv#', 16) };
    save({ adminUser: u });
    const a = await admin(browser);
    const editHref = async () => {
      const list = new UsersPage(a.page); await list.open();
      return a.page.locator('main tr', { hasText: `@${u.user}` }).first().locator('a[href$="/edit"]').getAttribute('href', { timeout: 5_000 }).catch(() => null);
    };
    try {
      expect(await editHref(), `${u.user} exists from an earlier run`).toBeNull();
      await new AdminPage(a.page, '/admin/users/new').open();
      const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Create user' }) });
      await f.locator('[name="fullName"]').fill(`QA Temp ${u.user}`);
      await f.locator('[name="username"]').fill(u.user);
      await f.locator('[name="email"]').fill(u.email);
      await f.locator('[name="roleId"]').selectOption({ label: 'Finance' });
      await f.locator('[name="password"]').fill(u.pw);
      const t0 = new Date();
      await f.getByRole('button', { name: 'Create user' }).click();
      await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1500);
      expect(await editHref(), 'user created').toBeTruthy();
      save({ adminUser: { ...u, created: true } });
      const row = (await a.page.locator('main tr', { hasText: `@${u.user}` }).first().innerText()).replace(/\s+/g, ' ');
      const m = await waitForMail({ to: u.email, since: t0, subject: /invite/i });
      sender('admin invite', m);
      const l = linkAudit(m);
      const { ctx, page } = await fresh(browser);
      const login = new AdminLoginPage(page); await login.open();
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      await login.signIn(u.user, u.pw);
      const ok = await page.waitForURL(x => !x.pathname.startsWith('/admin/login'), { timeout: 20_000 }).then(() => true, () => false);
      await ctx.close();
      evidence(`row: ${row.replace(/[\w.+-]+@[\w.-]+/g, '<email>').slice(0, 120)}; ${mailInfo(m)}; links: ${l.links.map(maskUrl).join(', ')}; invitee signs in: ${ok}`);
      expect(row).toMatch(/Active/);
      expect(row).toMatch(/Finance/);
      expect(fromAddr(m)).toMatch(NOREPLY);
      expect(l.links.some(x => new URL(x).origin === SITE.origin && /\/admin/.test(x)), 'https link to the admin sign-in').toBe(true);
      expect((m.text + m.html).includes(u.pw), 'password in the invite email (value not printed)').toBe(false);
      expect(ok, 'invitee signs in').toBe(true);
    } finally {
      const href = await editHref();
      if (href) {
        await a.page.goto(href);
        await a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Delete' }) }).getByRole('button', { name: 'Delete' }).click();
        await a.page.waitForTimeout(2000);
      }
      evidence(`clean-up: ${u.user} ${(await editHref()) ? 'STILL LISTED' : 'deleted'}`);
      await a.ctx.close();
    }
  });

  test(...tc('TC-AP-16-006', 'Send test from the Noreply and Support cards to QA aliases; credentials untouched'), async ({ browser }) => {
    mailbox();
    const a = await admin(browser);
    try {
      const page = new EmailAccountsPage(a.page); await page.open();
      const out: string[] = [];
      for (const [label, re, t] of [['Noreply', /noreply@/i, 'n'], ['Support', /support@/i, 's']] as const) {
        const card = a.page.locator('main :is(li, article, section, div)').filter({ hasText: re }).filter({ has: a.page.locator('input[name="testTo"]') }).last();
        if (!(await card.count())) { out.push(`${label}: no card with Send test`); continue; }
        const to = donorAlias(`smtp${STAMP}${t}`);
        await card.locator('input[name="testTo"]').fill(to);
        const t0 = new Date();
        await card.getByRole('button', { name: 'Send test' }).click();
        await a.page.waitForTimeout(6000);
        // The banner echoes the test address: mask addresses before cutting the sentence at a dot.
        const banner = (await mainText(a.page)).replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, x => maskAddress(x)).match(/(Test email sent|[^.]*(fail|error|could not))[^.]*?(\.\s|$)/i)?.[0] ?? '';
        const m = await waitForMail({ to, since: t0, timeoutMs: 120_000 }).catch(() => null);
        if (m) sender(`SMTP test ${label}`, m);
        out.push(`${label}: banner "${banner.slice(0, 80)}"; ${m ? mailInfo(m) : 'NO EMAIL in 120 s'}`);
        expect.soft(m, `${label} test email arrives`).not.toBeNull();
        if (m) expect.soft(fromAddr(m), `${label} test sent from its own mailbox`).toMatch(re);
      }
      evidence(out.join(' || '));
    } finally { await a.ctx.close(); }
  });

  test(...tc('TC-AP-16-011', 'senders of every email this run read (verification, reset, org reset, invite, SMTP tests) + receipts'), async () => {
    mailbox();
    const s = load().senders || {};
    const since = new Date(Date.now() - 7 * 86_400_000);
    const receipts: Mail[] = [];
    for (const to of [orgAlias('pay'), orgAlias('checkout'), env.DONOR_EMAIL]) receipts.push(...(await searchMail({ to, since }).catch(() => [] as Mail[])).filter(m => /receipt|thank you/i.test(m.subject)));
    evidence(`${Object.entries(s).map(([k, v]) => `${k}: ${v}`).join('; ') || 'none'}; receipt emails to +pay/+checkout/+donor in 7 days: ${receipts.length}. Contact-form mail is checked by the contact spec.`);
    for (const [k, v] of Object.entries(s)) expect.soft(v, k).toMatch(/SMTP test Support/.test(k) ? /support@barakahfoundationusa\.com/i : NOREPLY);
    expect(Object.keys(s).length, 'emails observed this run').toBeGreaterThanOrEqual(4);
    expect(receipts.length, 'donation receipt emails delivered (see TC-BS-05-038)').toBeGreaterThan(0);
  });

  test(...tc('TC-BS-05-038', 'receipt emails to the automation donor aliases (+pay, +checkout, +donor) in the last 7 days'), async ({ browser }) => {
    mailbox();
    const since = new Date(Date.now() - 7 * 86_400_000);
    const found: string[] = []; const all: string[] = [];
    for (const [t, to] of [['pay', orgAlias('pay')], ['checkout', orgAlias('checkout')], ['donor', env.DONOR_EMAIL]]) {
      const mails = await searchMail({ to, since }).catch(() => [] as Mail[]);
      all.push(`+${t}: ${mails.length}`);
      for (const m of mails.filter(x => /receipt|thank you/i.test(x.subject))) found.push(`${m.subject} (${box(m)})`);
    }
    const a = await admin(browser);
    let paid = '';
    try {
      await go(a.page, '/admin/donations?q=%2Bpay');
      paid = (await a.page.locator('main tbody tr').filter({ hasText: /Completed|Paid|Succeeded/i }).allInnerTexts().catch(() => [] as string[])).slice(0, 3).map(r => r.replace(/\s+/g, ' ').replace(/[\w.+-]+@[\w.-]+/g, '<alias>').slice(0, 80)).join(' / ');
    } finally { await a.ctx.close(); }
    evidence(`Barakah emails by alias: ${all.join(', ')}; receipts: ${found.join(' | ') || 'none'}; paid +pay gifts in the ledger: ${paid || 'none listed'}`);
    expect(found.length, 'no receipt email delivered for paid sandbox gifts').toBeGreaterThan(0);
  });

  test(...tc('TC-BS-05-063', 'authentication + folder of this run\'s Barakah email (no receipt arrives, so donor A\'s verification email stands in)'), async () => {
    mailbox();
    const a = need(load().a?.since ? load().a : undefined, 'donor A not created')!;
    const mails = await searchMail({ to: a.email, since: new Date(a.since!) });
    const m = need(mails[0], 'no Barakah email to donor A');
    const r = authResults(m);
    evidence(`${mailInfo(m)}; ${r.raw.replace(/[\w.+-]+@[\w.-]+/g, '<addr>').slice(0, 220)}`);
    expect.soft(r.dkim).toBe('pass');
    expect.soft(r.dmarc).toBe('pass');
    expect.soft(r.spf, 'SPF').toBe('pass');
    expect(m.box, 'delivered to Spam (O59)').not.toBe('[Gmail]/Spam');
  });
});

test.describe('DP-03 / DP-01 Donor account lifecycle (admin side)', () => {
  test(...tc('TC-DP-03-020', 'donor A: the admin donor record, the donor Account page and the auth delete-user endpoint are checked for a disable / soft-delete; when one exists it is used on donor A, whose session and sign-in must then fail'), async ({ browser }) => {
    const s = need(load().a?.verified ? load().a : undefined, 'donor A not verified')!;
    const a = await admin(browser);
    try {
      const donors = new DonorsPage(a.page); await donors.searchFor(s.email); await a.page.waitForLoadState('load');
      const link = await a.page.locator('main tr', { hasText: `QA DPI A ${STAMP}` }).first().locator('a[href^="/admin/donors/"]').first().getAttribute('href').catch(() => null);
      need(link, 'donor A has no admin detail link');
      await go(a.page, link!);
      const buttons = [...new Set((await a.page.locator('main button, main a[role=button]').allInnerTexts()).map(b => b.trim()).filter(Boolean))];
      const adminControl = buttons.find(b => /delete|disable|deactivate|switch off|suspend|block/i.test(b));
      const A = await asDonor(browser, 'a');
      await go(A.page, '/portal/account');
      const own = [...new Set((await A.page.locator('main button, main a').allInnerTexts()).map(b => b.trim()).filter(Boolean))];
      const ownControl = own.find(b => /delete|close|deactivate|remove/i.test(b));
      // The auth library's own endpoint (no password sent: with it switched off the site answers 404).
      const api = await A.ctx.request.post('/api/auth/delete-user', { data: {}, headers: { origin: env.BASE_URL }, failOnStatusCode: false });
      evidence(`admin donor record actions: ${buttons.join(' | ').slice(0, 200)}; donor Account page actions: ${own.join(' | ').slice(0, 200)}; POST /api/auth/delete-user → HTTP ${api.status()}`);
      const gap = !adminControl && !ownControl && api.status() >= 400;
      save({ donorDelete: gap ? 'missing' : 'present' });
      expect(gap, 'a donor can be disabled or soft-deleted (admin donor record, donor Account page or the auth API): none of them offers it, so a donor who must be removed keeps signing in').toBe(false);
      // A control exists: use it on donor A (a throwaway donor of this run).
      a.page.on('dialog', d => void d.accept()); A.page.on('dialog', d => void d.accept());
      if (adminControl) await a.page.getByRole('button', { name: adminControl }).first().click();
      else if (ownControl) await A.page.getByRole('button', { name: ownControl }).first().click();
      const ok = (adminControl ? a.page : A.page).getByRole('dialog').getByRole('button', { name: /delete|disable|deactivate|confirm|yes/i }).last();
      if (await ok.isVisible().catch(() => false)) await ok.click();
      await a.page.waitForTimeout(3000);
      await go(A.page, '/portal');
      const session = await (await A.ctx.request.get('/api/auth/get-session')).text();
      await A.ctx.close();
      const again = await donorSignIn(browser, s.email, s.pw);
      await again.ctx.close();
      save({ donorDelete: 'done' });
      evidence(`used "${adminControl || ownControl || 'auth API'}"; existing session after: ${session.includes(s.email) ? 'still valid' : 'ended'}; sign-in after: ${again.ok ? 'ACCEPTED' : `refused ("${again.message.slice(0, 80)}")`}`);
      expect(session.includes(s.email), 'existing session invalidated').toBe(false);
      expect(again.ok, 'disabled / deleted donor signs in').toBe(false);
    } finally { await a.ctx.close(); }
  });

  test(...tc('TC-DP-01-023', 'donor A, removed in TC-DP-03-020, registers again with the same email'), async ({ browser }) => {
    const st = load();
    failIf(!st.donorDelete, 'Blocked: TC-DP-03-020 did not run');
    expect(st.donorDelete, 'a donor can be soft-deleted (precondition of this case): the site has no donor disable / delete at all (see TC-DP-03-020)').not.toBe('missing');
    failIf(st.donorDelete !== 'done', 'Blocked: TC-DP-03-020 did not remove donor A');
    const s = st.a!;
    const { ctx, page } = await fresh(browser);
    try {
      const r = new DonorRegisterPage(page); await r.open();
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      const pw = randomPassword('Qa#9', 16);
      const res = page.waitForResponse(x => x.request().method() === 'POST', { timeout: 30_000 }).catch(() => null);
      await r.fill({ name: s.name, email: s.email, password: pw, confirm: pw, consent: true });
      await r.submit.click();
      const status = (await res)?.status() ?? 0;
      const landed = await page.waitForURL(/\/portal\/check-email/, { timeout: 30_000 }).then(() => 'check-email', () => '');
      const text = await mainText(page);
      evidence(`re-register → HTTP ${status}; ${landed ? 'new account flow (check-email)' : `stayed: "${(await r.messages()).slice(0, 120)}"`}`);
      expect(status, 'no server error').toBeLessThan(500);
      expect(landed || /support|contact|cannot|can't|deleted|disabled|already/i.test(text), 'a defined outcome: a support message, or a new account').toBeTruthy();
    } finally { await ctx.close(); }
  });
});

test.afterAll(async ({ browser }) => {
  // Runs whenever a worker ends (also after a failure mid-file), so it never closes the org: TC-OP-15-006 does, and
  // global-teardown's "QA Len <stamp>" net catches it if that test never runs.
  const s = load();
  if (!s.a?.ticket && !s.b?.ticket && !s.adminUser?.created) return;
  const a = await admin(browser);
  try {
    const resolved = await resolveProbeTickets(a.page, /QA DPI/).catch(() => [] as string[]);
    if (resolved.length) console.log(`[email-flows] resolved tickets: ${resolved.join(', ')}`);
    if (s.adminUser?.created) {
      const list = new UsersPage(a.page); await list.open();
      const href = await a.page.locator('main tr', { hasText: `@${s.adminUser.user}` }).first().locator('a[href$="/edit"]').getAttribute('href', { timeout: 5_000 }).catch(() => null);
      if (href) {
        await a.page.goto(href);
        await a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Delete' }) }).getByRole('button', { name: 'Delete' }).click();
        await a.page.waitForTimeout(2000);
        console.log(`[email-flows] deleted ${s.adminUser.user}`);
      }
    }
  } finally { await a.ctx.close(); }
});

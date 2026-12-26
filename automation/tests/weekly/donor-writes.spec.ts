import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE, DONOR_STATE } from '../../src/config/paths';
import { InboxPage, resolveProbeTickets } from '../../src/pages/admin/AdminPages';
import { failIf } from '../../src/utils/blocked';

/**
 * WEEKLY, signed-in donor portal WRITES as the verified QA donor D-35390 (owner verified it 2026-12-08). Every change
 * is restored in `finally`: the support ticket is resolved (teardown's PROBE_TEXT also matches its body), the profile and
 * preferences go back to their earlier values, and the password goes back to DONOR_PASSWORD through
 * `POST /api/auth/change-password`. Payments, recurring pause/cancel and refunds are NOT automated on this donor:
 * teardown never refunds its address (observed manually 2026-12-08, see the test cases).
 * The password case runs LAST: changing the password signs out every other session, DONOR_STATE included, so it
 * re-saves DONOR_STATE afterwards. Never print the donor email or password.
 */
// Ordered (one worker, fullyParallel off in the org-write project) but NOT serial: every case restores its own changes, so one
// failure must not skip the cases after it (owner rule 2026-12-14: no skipped cases; run 49191559214 lost 5 cases to a serial skip).
test.describe.configure({ mode: 'default', timeout: 300_000 });

const STAMP = (process.env.QA_RUN_ID || 'local').replace(/\D/g, '').slice(0, 12);
const MARK = `[weekly-${STAMP}]`;
const RECOVERY = path.join(os.tmpdir(), 'barakah-donor-password-recovery.json');
const H = { 'content-type': 'application/json', origin: env.BASE_URL };
const mask = (s: string) => s.split(env.DONOR_EMAIL).join('<DONOR_EMAIL>');
const evidence = (description: string) => { test.info().annotations.push({ type: 'evidence', description: mask(description) }); console.log(`[evidence] ${test.info().title.slice(0, 12)} ${mask(description)}`); };
const donorPassword = () => { const p = env.opt('DONOR_PASSWORD'); if (!p) throw new Error('DONOR_PASSWORD not configured'); return p; };

async function donor(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: DONOR_STATE, baseURL: env.BASE_URL });
  const signedIn = (await ctx.cookies()).some(c => c.name.includes('session_token'));
  if (!signedIn) { await ctx.close(); failIf(true, 'Blocked: QA donor not signed in (see the setup evidence)'); }
  return { ctx, page: await ctx.newPage() };
}
async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  return { ctx, page: await ctx.newPage() };
}
async function go(page: Page, url: string) { await page.goto(url); await page.waitForLoadState('load'); }
const bellLabel = async (page: Page) => (await page.locator('header').getByRole('button', { name: /notification/i }).getAttribute('aria-label')) || '';

/** API sign-in; returns the status and the session cookie header. */
async function apiSignIn(password: string): Promise<{ status: number; cookie: string }> {
  const r = await fetch(`${env.BASE_URL}/api/auth/sign-in/email`, { method: 'POST', headers: H, body: JSON.stringify({ email: env.DONOR_EMAIL, password }) });
  return { status: r.status, cookie: r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ') };
}
/** Puts DONOR_PASSWORD back when a temporary password from the recovery file is active. Proven path (2026-12-08). */
async function restorePassword(): Promise<string> {
  if (!fs.existsSync(RECOVERY)) return 'no recovery file';
  const temp = JSON.parse(fs.readFileSync(RECOVERY, 'utf8')).temp as string;
  const t = await apiSignIn(temp);
  let note = `temp sign-in ${t.status}`;
  if (t.status === 200) {
    const c = await fetch(`${env.BASE_URL}/api/auth/change-password`, { method: 'POST', headers: { ...H, cookie: t.cookie }, body: JSON.stringify({ currentPassword: temp, newPassword: donorPassword(), revokeOtherSessions: false }) });
    note += `; change-password ${c.status}`;
  }
  const o = await apiSignIn(donorPassword());
  note += `; original sign-in ${o.status}`;
  if (o.status === 200) fs.rmSync(RECOVERY, { force: true });
  else throw new Error(`QA donor password NOT restored (${note}); temporary password kept in ${RECOVERY}`);
  return note;
}
async function uiSignIn(browser: Browser, password: string): Promise<{ ctx: BrowserContext; page: Page; ok: boolean }> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, baseURL: env.BASE_URL });
  const page = await ctx.newPage();
  await go(page, '/portal/login');
  await page.locator('main input[name=email]').fill(env.DONOR_EMAIL);
  await page.locator('main input[name=password]').fill(password);
  const submit = async () => {
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    return page.waitForURL(u => !u.pathname.startsWith('/portal/login'), { timeout: 30_000 }).then(() => true, () => false);
  };
  const limited = page.waitForResponse(r => r.url().includes('/api/auth/sign-in') && r.status() === 429, { timeout: 30_000 }).then(() => true, () => false);
  let ok = await submit();
  // Several sign-ins close together answer 429 (retry-after 8 s): that is the rate limit, not a refused password.
  if (!ok && await limited) { await page.waitForTimeout(65_000); ok = await submit(); }
  return { ctx, page, ok };
}

test.describe('Donor portal writes (QA donor, restored)', () => {
  test(...tc('TC-DP-11-002', 'empty and 5-char messages are refused before sending'), async ({ browser }) => {
    const d = await donor(browser);
    try {
      await go(d.page, '/portal/support');
      const before = await d.page.locator('main').getByText(/^T-[0-9A-F]{8}/).count();
      const body = d.page.locator('textarea[name=body]').first();
      await d.page.getByRole('button', { name: 'Open ticket' }).click();
      expect(await body.evaluate(e => (e as HTMLTextAreaElement).validationMessage), 'empty message refused').not.toBe('');
      await body.fill('QA 12345');
      await d.page.getByRole('button', { name: 'Open ticket' }).click();
      expect(await body.evaluate(e => (e as HTMLTextAreaElement).validationMessage), 'message under 10 characters refused').not.toBe('');
      await d.page.waitForTimeout(1500);
      expect(new URL(d.page.url()).searchParams.get('ticket'), 'no ticket opened').toBeNull();
      await go(d.page, '/portal/support');
      expect(await d.page.locator('main').getByText(/^T-[0-9A-F]{8}/).count(), 'ticket count unchanged').toBe(before);
    } finally { await d.ctx.close(); }
  });

  test(...tc('TC-DP-13-006', 'donor ticket → admin inbox → staff reply → unread badge → resolve → donor Reopen',
    // TC-AP-10-002 is covered as re-baselined: donors can't pick a priority, so the ticket is NORMAL and is listed under All
    // and Normal only (the doc's "priority High" can't be produced from the donor portal).
    ['TC-DP-11-001', 'TC-DP-11-003', 'TC-DP-11-004', 'TC-DP-11-005', 'TC-DP-11-008', 'TC-DP-11-009', 'TC-DP-05-005',
      'TC-AP-10-002', 'TC-AP-10-003', 'TC-AP-10-004', 'TC-AP-10-006']), async ({ browser }) => {
    const d = await donor(browser); const a = await admin(browser);
    a.page.on('dialog', x => void x.accept());
    let ref = '';
    try {
      // 1. Donor opens a ticket; the body carries markup that must stay text (TC-DP-11-008).
      await go(d.page, '/portal/support');
      await d.page.evaluate(() => { (window as unknown as { __qaXss?: number }).__qaXss = 0; });
      await d.page.locator('select[name=category]').selectOption({ label: 'Donation Question' });
      await d.page.locator('textarea[name=body]').first().fill(`QA message probe ${MARK} donor portal ticket <b>qa-bold</b><img src=x onerror="window.__qaXss=1"> automated weekly check.`);
      await d.page.getByRole('button', { name: 'Open ticket' }).click();
      await d.page.waitForURL(/[?&]ticket=[0-9a-f-]{36}/, { timeout: 30_000 });
      const ticketUrl = new URL(d.page.url()).pathname + new URL(d.page.url()).search;
      ref = (await d.page.locator('main').innerText()).match(/T-[0-9A-F]{8}/)?.[0] || '';
      expect(ref, 'ticket reference').toMatch(/^T-/);
      await expect(d.page.locator('main').getByText(MARK).first()).toBeVisible();
      expect(await d.page.locator('main img[src="x"]').count(), 'donor side: markup rendered as text').toBe(0);
      expect(await d.page.locator('main b', { hasText: 'qa-bold' }).count()).toBe(0);
      expect(await d.page.evaluate(() => (window as unknown as { __qaXss?: number }).__qaXss)).toBe(0);
      // 2. Donor follow-up in the thread (TC-DP-11-005); the admin bell must count it (TC-AP-10-004).
      const adminUnread = async () => {
        await go(a.page, '/admin'); await a.page.waitForTimeout(2000);
        const l = (await a.page.getByRole('button', { name: /notification/i }).first().getAttribute('aria-label')) || '';
        return Number(l.match(/(\d+)\+? unread/)?.[1] ?? 0);
      };
      await d.page.waitForTimeout(3000); // let the "new ticket" notification land before the baseline
      const adminBefore = await adminUnread();
      const thread = d.page.locator('main form').filter({ has: d.page.locator('textarea') }).filter({ hasNot: d.page.locator('select[name=category]') }).last();
      await thread.locator('textarea').fill(`QA follow-up ${MARK} from the donor.`);
      await thread.locator('button[type=submit], button').last().click();
      await expect(d.page.locator('main').getByText(`QA follow-up ${MARK}`)).toBeVisible({ timeout: 20_000 });
      let adminAfter = adminBefore;
      for (let i = 0; i < 5 && adminAfter <= adminBefore; i++) { if (i) await a.page.waitForTimeout(5000); adminAfter = await adminUnread(); }
      evidence(`admin bell unread before the donor reply ${adminBefore}, after ${adminAfter}`);
      expect.soft(adminAfter, 'admin bell increments after the donor reply (TC-AP-10-004)').toBeGreaterThan(adminBefore);
      // 3. Admin inbox: routed by category, NORMAL priority (donors don't pick one), listed under Normal (TC-DP-11-003).
      const inbox = new InboxPage(a.page); await inbox.open();
      const row = a.page.locator('main a[href^="/admin/inbox/"]', { hasText: ref }).first();
      await expect(row).toBeVisible({ timeout: 30_000 });
      const rowText = (await row.innerText()).replace(/\s+/g, ' ');
      evidence(`admin row: ${rowText.slice(0, 160)}`);
      expect(rowText).toMatch(/Routed to Donor Support/);
      expect(rowText).toMatch(/NORMAL/);
      await inbox.tab('Normal').click(); await a.page.waitForLoadState('load');
      await expect(a.page.locator('main a[href^="/admin/inbox/"]', { hasText: ref }).first(), 'listed under Normal').toBeVisible({ timeout: 20_000 });
      const href = (await a.page.locator('main a[href^="/admin/inbox/"]', { hasText: ref }).first().getAttribute('href'))!;
      // TC-AP-10-002 (re-baselined): in All and its own priority tab only.
      for (const other of ['Urgent', 'High', 'Low'] as const) {
        await inbox.open(); await inbox.tab(other).click(); await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1000);
        expect(await a.page.locator('main a[href^="/admin/inbox/"]', { hasText: ref }).count(), `not listed under ${other}`).toBe(0);
      }
      await go(a.page, href);
      await expect(a.page.locator('main').getByText(`QA follow-up ${MARK}`)).toBeVisible();
      expect(await a.page.locator('main img[src="x"]').count(), 'admin side: markup rendered as text').toBe(0);
      // 4. Staff reply while the donor is elsewhere → unread badge (TC-DP-11-004, TC-DP-11-009, TC-DP-05-005).
      await go(d.page, '/portal'); await d.page.waitForTimeout(2000);
      const before = await bellLabel(d.page);
      await a.page.locator('main textarea[name=body]').fill(`QA reply ${MARK} from staff. Automated weekly check.`);
      await a.page.getByRole('button', { name: 'Send reply' }).click();
      await expect(a.page.locator('main').getByText(`QA reply ${MARK}`)).toBeVisible({ timeout: 20_000 });
      // The unread count is fetched after the page loads: poll with reloads.
      let after = '';
      await expect.poll(async () => { await go(d.page, '/portal'); await d.page.waitForTimeout(2000); after = await bellLabel(d.page); return after; },
        { message: 'bell shows the unread staff reply', timeout: 60_000, intervals: [3000, 5000, 10_000] }).toMatch(/\d+ unread/);
      evidence(`bell before "${before}", after the staff reply "${after}"`);
      await expect(d.page.locator('header a', { hasText: /^SUPPORT\s*\d+/i }).first(), 'count on SUPPORT').toBeVisible();
      // TC-DP-15-019: the count on SUPPORT must be announced with words, not a bare number.
      const supportName = await d.page.locator('header a[href="/portal/support"]').first().evaluate(e => (e.getAttribute('aria-label') || (e as HTMLElement).innerText).replace(/\s+/g, ' ').trim());
      evidence(`SUPPORT link accessible name with an unread reply: "${supportName}"`);
      expect.soft(supportName, 'TC-DP-15-019: SUPPORT count in words (e.g. "Support, 1 unread")').toMatch(/unread|new/i);
      await go(d.page, ticketUrl);
      await expect(d.page.locator('main').getByText(`QA reply ${MARK}`)).toBeVisible();
      await expect(d.page.locator('main').getByText(/Staff · /).first()).toBeVisible();
      // TC-AP-10-003: thread in time order (opening message, donor follow-up, staff reply).
      const thr = await d.page.locator('main').innerText();
      const pos = [`donor portal ticket`, `QA follow-up ${MARK}`, `QA reply ${MARK}`].map(s => thr.indexOf(s));
      expect(pos.every(p => p >= 0) && pos[0] < pos[1] && pos[1] < pos[2], `thread order ${pos.join(' < ')}`).toBe(true);
      const unread = (l: string) => Number(l.match(/(\d+) unread/)?.[1] ?? 0);
      await expect.poll(async () => { await go(d.page, '/portal'); await d.page.waitForTimeout(2000); return unread(await bellLabel(d.page)); },
        { message: 'reading the thread clears its notification', timeout: 45_000, intervals: [3000, 5000, 10_000] }).toBeLessThan(unread(after));
      // 5. Resolve → donor sees Reopen.
      await go(a.page, href);
      await a.page.getByRole('button', { name: /mark resolved/i }).click();
      await expect(a.page.getByRole('button', { name: /^reopen$/i })).toBeVisible({ timeout: 20_000 });
      await go(d.page, ticketUrl);
      await expect(d.page.getByText('Resolved — reopen to keep chatting on this ticket.')).toBeVisible();
      await expect(d.page.getByRole('button', { name: 'Reopen ticket' })).toBeVisible();
    } finally {
      const resolved = await resolveProbeTickets(a.page, /QA Donor Test/).catch(() => [] as string[]);
      if (resolved.length) evidence(`clean-up resolved: ${resolved.join(', ')}`);
      await d.ctx.close(); await a.ctx.close();
    }
  });

  test(...tc('TC-DP-12-002', 'phone + address saved, shown in admin, then restored', ['TC-DP-12-007']), async ({ browser }) => {
    const d = await donor(browser); const a = await admin(browser);
    await go(d.page, '/portal/account');
    const original = {
      name: await d.page.locator('input[name=fullName]').inputValue(),
      phone: await d.page.locator('input[name=phone]').inputValue(),
      address: await d.page.locator('textarea[name=mailingAddress]').inputValue(),
    };
    const save = async (v: { name: string; phone: string; address: string }) => {
      await go(d.page, '/portal/account');
      await d.page.locator('input[name=fullName]').fill(v.name);
      await d.page.locator('input[name=phone]').fill(v.phone);
      await d.page.locator('textarea[name=mailingAddress]').fill(v.address);
      await d.page.getByRole('button', { name: 'Save changes' }).click();
    };
    try {
      const probe = { name: original.name, phone: '+1 555 0100', address: `QA <b>addr</b> ${MARK} 1 Test St, Testville, NY 10001` };
      await save(probe);
      await expect(d.page.getByText('Profile saved.')).toBeVisible({ timeout: 15_000 });
      await go(d.page, '/portal/account');
      expect(await d.page.locator('input[name=phone]').inputValue()).toBe(probe.phone);
      expect(await d.page.locator('textarea[name=mailingAddress]').inputValue(), 'markup kept as plain text').toBe(probe.address);
      await go(a.page, '/admin/donors');
      await go(a.page, (await a.page.locator('main tr', { hasText: env.DONOR_EMAIL }).getByRole('link', { name: 'View' }).first().getAttribute('href'))!);
      expect((await a.page.locator('main').innerText()), 'phone shown to staff').toContain('+1 555 0100');
      // TC-DP-12-007: empty name refused, nothing saved.
      await go(d.page, '/portal/account');
      await d.page.locator('input[name=fullName]').fill('');
      await d.page.getByRole('button', { name: 'Save changes' }).click();
      expect(await d.page.locator('input[name=fullName]').evaluate(e => (e as HTMLInputElement).validationMessage), 'empty name refused').not.toBe('');
      await go(d.page, '/portal/account');
      expect(await d.page.locator('input[name=fullName]').inputValue()).toBe(original.name);
    } finally {
      await save(original);
      await d.page.getByText('Profile saved.').waitFor({ timeout: 15_000 }).catch(() => undefined);
      await go(d.page, '/portal/account');
      const now = { name: await d.page.locator('input[name=fullName]').inputValue(), phone: await d.page.locator('input[name=phone]').inputValue(), address: await d.page.locator('textarea[name=mailingAddress]').inputValue() };
      await d.ctx.close(); await a.ctx.close();
      expect(now, 'profile restored').toEqual(original);
    }
  });

  test(...tc('TC-DP-12-009'), async ({ browser }) => {
    const d = await donor(browser);
    await go(d.page, '/portal/account');
    const boxes = d.page.locator('main input[type=checkbox]');
    const original = await boxes.evaluateAll(es => es.map(e => [(e as HTMLInputElement).name, (e as HTMLInputElement).checked] as [string, boolean]));
    const apply = async (state: Array<[string, boolean]>) => {
      await go(d.page, '/portal/account');
      for (const [n, c] of state) await d.page.locator(`input[name=${n}]`).setChecked(c);
      await d.page.getByRole('button', { name: 'Save preferences' }).click();
      await expect(d.page.getByText('Preferences saved.')).toBeVisible({ timeout: 15_000 });
    };
    try {
      const flipped = original.map(([n, c]) => [n, n === 'emailNewsletter' ? !c : c] as [string, boolean]);
      await apply(flipped);
      await go(d.page, '/portal/account');
      expect(await boxes.evaluateAll(es => es.map(e => [(e as HTMLInputElement).name, (e as HTMLInputElement).checked]))).toEqual(flipped);
    } finally {
      await apply(original).catch(() => undefined);
      await go(d.page, '/portal/account');
      const now = await boxes.evaluateAll(es => es.map(e => [(e as HTMLInputElement).name, (e as HTMLInputElement).checked]));
      await d.ctx.close();
      expect(now, 'preferences restored').toEqual(original);
    }
  });

  // Just before TC-DP-14-011, which re-saves DONOR_STATE afterwards (an accepted "change" may revoke other sessions).
  test(...tc('TC-DP-12-010', 'new = current password in the Account form of a fresh session; the password value never changes'), async ({ browser }) => {
    const original = donorPassword();
    const S = await uiSignIn(browser, original);
    try {
      expect(S.ok, 'fresh sign-in').toBe(true);
      await go(S.page, '/portal/account');
      await S.page.getByRole('button', { name: 'Change password' }).click();
      const i = S.page.locator('main input[type=password]');
      await i.nth(0).fill(original); await i.nth(1).fill(original); await i.nth(2).fill(original);
      await S.page.getByRole('button', { name: 'Update password' }).click();
      await S.page.waitForTimeout(3000);
      const msg = (await S.page.locator('main [role=alert], main [role=status], main [aria-live]').allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
      evidence(`reuse attempt answer: "${msg}"`);
      expect((await apiSignIn(original)).status, 'the password still works').not.toBe(401);
      expect(msg, 'reuse refused with a clear message').not.toContain('Password updated.');
      expect(msg).toMatch(/different|same as|reuse|must differ/i);
    } finally { await S.ctx.close(); }
  });

  // LAST in the file: signs out every other donor session (DONOR_STATE included), then re-saves DONOR_STATE.
  test(...tc('TC-DP-14-011', 'password changed in session A signs out session B; restored via the auth API', ['TC-DP-12-004', 'TC-DP-03-024']), async ({ browser }) => {
    const original = donorPassword();
    const pre = await restorePassword(); // an earlier crashed run may have left a temporary password
    if (pre !== 'no recovery file') evidence(`restored a leftover temporary password first: ${pre}`);
    const temp = `QaTempDonor#${STAMP}${Math.random().toString(36).slice(2, 8)}`;
    let A: Awaited<ReturnType<typeof uiSignIn>> | undefined; let B: Awaited<ReturnType<typeof uiSignIn>> | undefined;
    try {
      A = await uiSignIn(browser, original); B = await uiSignIn(browser, original);
      expect(A.ok && B.ok, 'two separate sign-ins').toBe(true);
      const tok = async (c: BrowserContext) => (await c.cookies()).find(x => x.name.includes('session_token'))?.value;
      expect(await tok(A.ctx), 'distinct sessions').not.toBe(await tok(B.ctx));
      // TC-DP-03-024: both sessions work side by side.
      for (const s of [A, B]) { await go(s.page, '/portal/donations'); expect(new URL(s.page.url()).pathname).toBe('/portal/donations'); }
      const form = async (cur: string, nw: string, conf: string) => {
        await go(A!.page, '/portal/account');
        await A!.page.getByRole('button', { name: 'Change password' }).click();
        const i = A!.page.locator('main input[type=password]');
        await i.nth(0).fill(cur); await i.nth(1).fill(nw); await i.nth(2).fill(conf);
        await A!.page.getByRole('button', { name: 'Update password' }).click();
        await A!.page.waitForTimeout(3000);
        return { i, msg: (await A!.page.locator('main [role=alert], main [role=status], main [aria-live]').allInnerTexts()).join(' | ') };
      };
      // TC-DP-12-004 validation (nothing changes).
      const short = await form(original, 'Short#1', 'Short#1');
      expect(await short.i.nth(1).evaluate(e => (e as HTMLInputElement).validationMessage), 'min 12').not.toBe('');
      expect((await form(original, temp, `${temp}x`)).msg).toContain('Passwords do not match.');
      expect((await form(`Not-${STAMP}-current`, temp, temp)).msg).toContain('Current password is incorrect.');
      // The real change: write the recovery file FIRST.
      fs.writeFileSync(RECOVERY, JSON.stringify({ temp, at: new Date().toISOString() }));
      expect((await form(original, temp, temp)).msg).toContain('Password updated.');
      await go(B.page, '/portal/donations');
      expect(new URL(B.page.url()).pathname, 'session B signed out').toBe('/portal/login');
      expect((await (await B.ctx.request.get('/api/auth/get-session')).text()).trim(), 'session B invalid server-side').toMatch(/^(null)?$/);
      await go(A.page, '/portal/donations');
      expect(new URL(A.page.url()).pathname, 'the changing session stays signed in').toBe('/portal/donations');
      expect((await apiSignIn(original)).status, 'old password refused').toBe(401);
    } finally {
      await A?.ctx.close(); await B?.ctx.close();
      const note = await restorePassword();
      evidence(`restore: ${note}`);
      // Every other session was revoked: re-save DONOR_STATE for later donor tests.
      const R = await uiSignIn(browser, original);
      if (R.ok) await R.ctx.storageState({ path: DONOR_STATE });
      await R.ctx.close();
      expect(fs.existsSync(RECOVERY), 'recovery file removed once the original password works').toBe(false);
    }
  });

  // After the password case on purpose: DONOR_STATE was re-saved by then.
  test(...tc('TC-DP-05-006', 'QA probe tickets, one staff reply in each (the bell counts conversations, not messages), until it shows 9 then 10+ unread; badge text read at each step; first thread read and all tickets resolved in-test'), async ({ browser }) => {
    test.setTimeout(900_000);
    const d = await donor(browser); const a = await admin(browser);
    a.page.on('dialog', x => void x.accept());
    const unread = (l: string) => Number(l.match(/(\d+)\+? unread/)?.[1] ?? 0);
    const bell = (p: Page) => p.locator('header').getByRole('button', { name: /notification/i });
    /** Bell label and its visible badge text, after the client fetched the count. */
    const read = async (): Promise<{ label: string; badge: string; support: string }> => {
      await go(d.page, '/portal'); await d.page.waitForTimeout(2500);
      const b = bell(d.page);
      return {
        label: (await b.getAttribute('aria-label')) || '',
        badge: ((await b.locator('span').last().innerText().catch(() => '')) || '').trim(),
        support: ((await d.page.locator('header a[href="/portal/support"]').first().innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim(),
      };
    };
    const steps: string[] = [];
    let at9: { label: string; badge: string } | undefined; let at10: { label: string; badge: string } | undefined;
    let ticketUrl = ''; let firstHref = '';
    /** Opens a probe ticket as the donor; returns its staff-inbox link. */
    const openTicket = async (n: number): Promise<string> => {
      await go(d.page, '/portal/support');
      await d.page.locator('select[name=category]').selectOption({ label: 'Donation Question' });
      await d.page.locator('textarea[name=body]').first().fill(`QA message probe ${MARK} unread badge cap check ${n} (automated weekly, a staff reply follows).`);
      await d.page.getByRole('button', { name: 'Open ticket' }).click();
      const opened = await d.page.waitForURL(/[?&]ticket=[0-9a-f-]{36}/, { timeout: 30_000 }).then(() => true, () => false);
      const said = (await d.page.locator('main [role=alert], main [role=status]').allInnerTexts()).join(' ').replace(/\s+/g, ' ');
      failIf(!opened && /too many|try again/i.test(said), `Blocked: the site limits new tickets after ${n - 1}: ${said}`);
      expect(opened, `ticket ${n} opened`).toBe(true);
      ticketUrl ||= new URL(d.page.url()).pathname + new URL(d.page.url()).search;
      const ref = (await d.page.locator('main').innerText()).match(/T-[0-9A-F]{8}/)?.[0] || '';
      expect(ref, 'ticket reference').toMatch(/^T-/);
      await go(a.page, '/admin/inbox');
      const row = a.page.locator('main a[href^="/admin/inbox/"]', { hasText: ref }).first();
      await expect(row).toBeVisible({ timeout: 30_000 });
      return (await row.getAttribute('href'))!;
    };
    try {
      let s = await read();
      steps.push(`start ${unread(s.label)} ("${s.badge}")`);
      for (let n = 1; n <= 12 && !at10; n++) {
        const href = await openTicket(n);
        firstHref ||= href;
        await go(a.page, href);
        await a.page.locator('main textarea[name=body]').fill(`QA reply ${n} ${MARK} (badge cap check).`);
        await a.page.getByRole('button', { name: 'Send reply' }).click();
        await expect(a.page.locator('main').getByText(`QA reply ${n} ${MARK}`)).toBeVisible({ timeout: 20_000 });
        const was = unread(s.label);
        for (let i = 0; i < 6; i++) { s = await read(); if (unread(s.label) > was || /9\+/.test(s.badge)) break; await d.page.waitForTimeout(3000); }
        steps.push(`reply ${n}: ${unread(s.label)} ("${s.badge}", support "${s.support}")`);
        if (unread(s.label) === 9 && !/9\+/.test(s.label)) at9 = { label: s.label, badge: s.badge };
        if (unread(s.label) >= 10 || /9\+/.test(s.label + s.badge)) at10 = { label: s.label, badge: s.badge };
      }
      evidence(`bell after each staff reply: ${steps.join('; ')}`);
      expect(at10, 'the bell reached 10+ unread').toBeTruthy();
      if (at9) expect.soft(at9.badge, 'exactly 9 unread shows "9"').toBe('9');
      expect(at10!.badge, '10+ unread shows "9+"').toBe('9+');
      // Read the thread, then resolve.
      await go(d.page, ticketUrl);
      await expect(d.page.locator('main').getByText(`QA reply 1 ${MARK}`)).toBeVisible();
      await go(a.page, firstHref);
      await a.page.getByRole('button', { name: /mark resolved/i }).click();
      await expect(a.page.getByRole('button', { name: /^reopen$/i })).toBeVisible({ timeout: 20_000 });
      const end = await read();
      evidence(`after reading the thread: ${end.label} ("${end.badge}")`);
    } finally {
      const resolved = await resolveProbeTickets(a.page, /QA Donor Test/).catch(() => [] as string[]);
      if (resolved.length) evidence(`clean-up resolved: ${resolved.join(', ')}`);
      await d.ctx.close(); await a.ctx.close();
    }
  });
});

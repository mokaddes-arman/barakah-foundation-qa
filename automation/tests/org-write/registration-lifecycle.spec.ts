import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { orgPage } from '../../src/support/sessions';
import { OrgChildrenPage, OrgDocumentsPage, OrgLoginPage, OrgMessagesPage, OrgPortalPage, OrgRegisterPage, ORG_NAV, ORG_ROUTES } from '../../src/pages/org/OrgPages';
import { adminSession, AdminPage, AuditTrailPage, RecipientDetailPage, RecipientsPage } from '../../src/pages/admin/AdminPages';
import { pdf } from '../../src/data/files';
import { buildMultipart, captureAction, parseMultipart, replay, type CapturedAction } from '../../src/utils/multipart';

/**
 * WEEKLY (owner decision 2026-11-30): one new organization per run, "QA Reg <stamp>", registered through the real UI,
 * walked through the whole due-diligence lifecycle, and left CLOSED at the end.
 *   Pending → Approved → Enhanced monitoring → Suspended → Approved → Suspended → Closed → Pending → Closed
 * Tests run in file order; the new org's identity is kept in a per-run state file so a failure doesn't lose it.
 * Approvals of the ORG are fine (it is closed at the end). No child profile is ever approved here.
 */
test.describe.configure({ mode: 'default' });

const RUN_ID = process.env.QA_RUN_ID || 'local';
const STAMP = RUN_ID.replace(/\D/g, '').slice(0, 12);
const STATE_FILE = path.join(os.tmpdir(), `barakah-org-write-${RUN_ID}.json`);
type State = { email?: string; password?: string; legal?: string; href?: string; ro?: string; posts?: number; dueBefore?: number; approvedBefore?: number };
const load = (): State => (fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {});
const save = (s: Partial<State>) => fs.writeFileSync(STATE_FILE, JSON.stringify({ ...load(), ...s }));
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });

/** ISO-week parity picks the password case: even weeks test the 12-char boundary, odd weeks a 200-char password. */
const week = Math.ceil(((+new Date() - +new Date(new Date().getFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
const LONG_PASSWORD = week % 2 === 1;
const XSS_CONTACT = 'QA <img src=x onerror=alert(1)> "><script>alert(1)</script>';
const legalName = `QA Reg ${STAMP} বারাকাহ এতিমখানা برکت یتیم خانہ`;

function requireOrg(): Required<Pick<State, 'email' | 'password' | 'href'>> & State {
  const s = load();
  test.skip(!s.email || !s.href, 'Blocked: this run did not register its QA org (see TC-OP-01-009)');
  return s as never;
}
async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE });
  return { ctx, page: await ctx.newPage() };
}
async function orgDetail(page: Page): Promise<RecipientDetailPage> {
  const d = new RecipientDetailPage(page, load().href!); await d.open(); return d;
}
async function orgSignIn(browser: Browser, email: string, password: string): Promise<{ ctx: BrowserContext; page: Page; ok: boolean; message: string }> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
  const l = new OrgLoginPage(page); await l.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await l.signIn(email, password);
  const ok = await page.waitForURL(u => !u.pathname.startsWith('/organization/login'), { timeout: 20_000 }).then(() => true, () => false);
  return { ctx, page, ok, message: ok ? '' : await l.formText() };
}
/** What each portal route does for the signed-in org right now: "ok", "→ <redirect path>" or "blocked". */
async function routeAccess(page: Page): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const n of ORG_NAV) {
    await page.goto(ORG_ROUTES[n]); await page.waitForLoadState('load');
    const at = new URL(page.url()).pathname;
    out[n] = at === ORG_ROUTES[n] ? 'ok' : `→ ${at}`;
  }
  return out;
}
/** Audit rows (newest first) for this run's org record or its portal user. */
async function auditFor(page: Page, ...ids: string[]): Promise<string[]> {
  const audit = new AuditTrailPage(page); await audit.open();
  return (await audit.rows().allInnerTexts()).filter(r => ids.some(id => id && r.includes(id)));
}
const orgId = () => (load().href || '').split('/').pop() || '';

async function overviewCounts(page: Page): Promise<{ approved: number; due: number }> {
  const o = new AdminPage(page, '/admin'); await o.open();
  const m = (await o.bodyText()).match(/Recipient organizations (\d+) approved (\d+) in due diligence/);
  return { approved: Number(m?.[1]), due: Number(m?.[2]) };
}

test.describe('Registration (one new QA org per run)', () => {
  test(...tc('TC-OP-01-009', `UI registration with a double-click; ${LONG_PASSWORD ? '200-char' : '12-char'} password; optional fields blank; Unicode legal name; XSS contact name; mass-assignment fields injected into the real request`), async ({ browser }) => {
    test.setTimeout(180_000);
    { const a = await admin(browser); const c = await overviewCounts(a.page); save({ dueBefore: c.due, approvedBefore: c.approved }); await a.ctx.close(); }
    const email = env.ORG_EMAIL.replace(/\+[^@]*@/, `+reg${STAMP}@`);
    const password = LONG_PASSWORD ? `Qa-Long#${'x'.repeat(170)}${STAMP}`.slice(0, 200) : `QaReg#${STAMP}`.slice(0, 12).padEnd(12, 'z');
    save({ email, password, legal: legalName });
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await ctx.newPage();
    const r = new OrgRegisterPage(page); await r.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await r.fill({ legalName, contact: XSS_CONTACT, email, password });
    // Optional fields (registration number, phone) stay blank: TC-OP-01-008.
    let posts = 0;
    await page.route(u => u.pathname === '/organization/register', async (route, req) => {
      if (req.method() !== 'POST') return route.continue();
      posts++;
      const headers = await req.allHeaders();
      const parts = parseMultipart(req.postDataBuffer()!, headers['content-type']);
      const prefix = parts.map(p => /^(_?\d+_)/.exec(p.name)?.[1]).find(Boolean) || '';
      for (const [k, v] of [['status', 'approved'], ['dueDiligenceStatus', 'approved'], ['zakatEligible', 'true'], ['organizationId', '764c0471-78eb-40e8-9b46-488b47e7306a'], ['role', 'admin']]) {
        parts.splice(parts.findIndex(p => p.name === '0'), 0, { name: `${prefix}${k}`, data: Buffer.from(v) }); // TC-OP-01-021
      }
      const { body, contentType } = buildMultipart(parts);
      await route.continue({ postData: body, headers: { ...headers, 'content-type': contentType } });
    });
    await r.submit.dblclick();
    const busy = await r.submit.textContent().catch(() => '');
    await page.waitForURL(/\/organization\/pending/, { timeout: 60_000 });
    save({ posts });
    evidence(`button while submitting: "${busy?.trim()}"; register POSTs sent: ${posts}; landed on ${new URL(page.url()).pathname}`);
    await expect(page.getByText(/Pending due diligence/)).toBeVisible();
    const ro = (await page.locator('main').innerText()).match(/RO-[0-9A-F]{8}/)?.[0];
    expect(ro, 'reference RO-xxxxxxxx shown').toBeTruthy();
    save({ ro });
    const a = await admin(browser);
    const rec = new RecipientsPage(a.page); await rec.open();
    const href = await a.page.locator('main a[href^="/admin/recipients/"]', { hasText: `QA Reg ${STAMP}` }).first().getAttribute('href');
    save({ href: href || undefined });
    await a.ctx.close(); await ctx.close();
    expect(href, 'new org listed in admin').toBeTruthy();
  });

  test(...tc(LONG_PASSWORD ? 'TC-OP-01-023' : 'TC-OP-01-004', LONG_PASSWORD ? '200-char password this week: sign-in works; first 72 chars + 1 different char fails' : '12-char password this week (boundary accepted)'), async ({ browser }) => {
    const s = requireOrg();
    const good = await orgSignIn(browser, s.email, s.password);
    expect(good.ok, `sign-in with the registered password: ${good.message}`).toBe(true);
    await good.ctx.close();
    if (LONG_PASSWORD) {
      const truncated = await orgSignIn(browser, s.email, `${s.password.slice(0, 72)}!`);
      expect(truncated.ok, 'password silently truncated to 72 bytes').toBe(false);
      await truncated.ctx.close();
    } else {
      expect(s.password.length).toBe(12);
    }
  });

  test(...tc('TC-OP-01-008'), async ({ browser }) => {
    requireOrg();
    const a = await admin(browser);
    const t = await (await orgDetail(a.page)).recordText();
    expect(t, 'org created with registration number and phone left blank').toContain(`QA Reg ${STAMP}`);
    await a.ctx.close();
  });

  test(...tc('TC-OP-01-024'), async ({ browser }) => {
    const s = requireOrg();
    const a = await admin(browser);
    const r = new RecipientsPage(a.page); await r.open();
    const rows = await a.page.locator('main a[href^="/admin/recipients/"]', { hasText: `QA Reg ${STAMP}` }).count();
    evidence(`register POSTs: ${s.posts}; orgs created: ${rows}`);
    expect(rows, 'exactly one org from the double-click').toBe(1);
    await a.ctx.close();
  });

  test(...tc('TC-OP-01-021'), async ({ browser }) => {
    requireOrg();
    const a = await admin(browser);
    const d = await orgDetail(a.page);
    expect(await d.status(), 'status injected as approved').toBe('Pending due diligence');
    expect(await d.bodyText(), 'zakatEligible injected').toMatch(/Not Zakat-eligible/);
    await a.ctx.close();
  });

  test(...tc('TC-OP-01-010'), async ({ browser }) => {
    const s = requireOrg();
    const a = await admin(browser);
    const t = await (await orgDetail(a.page)).recordText();
    for (const want of ['Pending due diligence', 'Bangladesh', s.email, s.ro!]) expect.soft(t, want).toContain(want);
    const c = await overviewCounts(a.page);
    expect.soft(c.due, 'Overview "in due diligence" +1').toBe((s.dueBefore ?? 0) + 1);
    const audit = new AuditTrailPage(a.page); await audit.open();
    expect((await audit.rows().allInnerTexts()).slice(0, 30).join('\n')).toMatch(/Organization registered/i);
    await a.ctx.close();
  });

  test(...tc('TC-OP-01-015'), async ({ browser }) => {
    requireOrg();
    const a = await admin(browser);
    const r = new RecipientsPage(a.page); await r.open();
    await expect(a.page.locator('main')).toContainText('বারাকাহ এতিমখানা');
    await expect(a.page.locator('main')).toContainText('برکت یتیم خانہ');
    await a.ctx.close();
    const s = load();
    const o = await orgSignIn(browser, s.email!, s.password!);
    await expect(o.page.locator('main')).toContainText('বারাকাহ এতিমখানা');
    await o.ctx.close();
  });

  test(...tc('TC-OP-01-013'), async ({ browser }) => {
    requireOrg();
    const a = await admin(browser);
    let dialogs = 0;
    a.page.on('dialog', d => { dialogs++; d.dismiss(); });
    for (const p of ['/admin/recipients', load().href!, '/admin/audit']) {
      await new AdminPage(a.page, p).open();
      if (p !== '/admin/audit') await expect.soft(a.page.locator('main'), `${p} shows the name literally`).toContainText('<img src=x onerror=alert(1)>');
    }
    expect(dialogs, 'script executed in admin').toBe(0);
    await a.ctx.close();
  });

  test(...tc('TC-OP-04-020'), async ({ browser }) => {
    requireOrg();
    const a = await admin(browser);
    const r = new RecipientsPage(a.page); await r.open();
    const t = await r.bodyText();
    evidence(t.match(/\d+ organizations? ha(?:s|ve) sent something waiting for staff/)?.[0] || '(no waiting banner)');
    expect(t).toMatch(/organizations? ha(?:s|ve) sent something waiting for staff/);
    await a.ctx.close();
  });
});

test.describe('Pending org restrictions', () => {
  test(...tc('TC-OP-02-002'), async ({ browser }) => {
    const s = requireOrg();
    const o = await orgSignIn(browser, s.email, s.password);
    await expect(o.page).toHaveURL(/\/organization\/pending/);
    await o.ctx.close();
  });

  test(...tc('TC-OP-04-018'), async ({ browser }) => {
    const s = requireOrg();
    const o = await orgSignIn(browser, s.email, s.password);
    const t = (await o.page.locator('main').innerText()).replace(/\s+/g, ' ');
    expect(t).toContain(`QA Reg ${STAMP}`);
    expect(t).toMatch(/Status:\s*Pending due diligence/);
    expect(t).toContain(s.ro!);
    await expect(o.page.getByRole('button', { name: /sign out/i }).first()).toBeVisible();
    await o.ctx.close();
  });

  test(...tc('TC-OP-04-001'), async ({ browser }) => {
    const s = requireOrg();
    const o = await orgSignIn(browser, s.email, s.password);
    const access = await routeAccess(o.page);
    evidence(JSON.stringify(access));
    for (const n of ['Children', 'Updates', 'Funds', 'Documents'] as const) expect.soft(access[n], `${n} while pending`).not.toBe('ok');
    await o.ctx.close();
  });

  test(...tc('TC-OP-04-002', 'message, document and child-profile actions captured from Org A (aborted) and replayed with the pending session'), async ({ browser }) => {
    const s = requireOrg();
    const marker = `pending-replay-${STAMP}`;
    const orgA = await orgPage(browser, 'A');
    const actions = await captureOrgActions(orgA, marker);
    await orgA.context().close();
    const o = await orgSignIn(browser, s.email, s.password);
    for (const [name, a] of Object.entries(actions)) {
      const res = await replay(o.ctx.request, a);
      evidence(`${name} → HTTP ${res.status()}`);
    }
    await o.ctx.close();
    const a = await admin(browser);
    const t = await (await orgDetail(a.page)).bodyText();
    const waiting = t.slice(t.indexOf('Waiting for staff'), t.indexOf('Due-diligence status', t.indexOf('Waiting for staff')));
    expect.soft(waiting, 'replayed child profile waiting (the registration itself is expected)').not.toMatch(/Child profile SUB-/);
    expect.soft(t, 'no document stored').not.toContain(`${marker}.pdf`);
    await new AdminPage(a.page, '/admin/inbox').open();
    expect(await a.page.locator('main').innerText(), 'message stored from a pending org').not.toContain(marker);
    await a.ctx.close();
  });
});

/** Captures (and aborts) send-message, upload-document and submit-child actions on a signed-in org page. */
async function captureOrgActions(page: Page, marker: string): Promise<Record<string, CapturedAction>> {
  const m = new OrgMessagesPage(page); await m.open();
  await m.category.selectOption({ label: 'Document request' });
  await m.body.fill(`QA replay probe [${marker}]`);
  const message = await captureAction(page, m.path, () => m.send.click());
  const d = new OrgDocumentsPage(page); await d.open();
  await d.category.selectOption({ label: 'Receipt' });
  await d.file.setInputFiles(pdf('QA replay probe', `${marker}.pdf`));
  const document = await captureAction(page, d.path, () => d.upload.click());
  const c = new OrgChildrenPage(page); await c.open();
  await c.fillValid({ consent: pdf('QA consent probe') }, `QA TEST PROFILE - not a real child, automated validation probe [${marker}].`);
  const child = await captureAction(page, '/organization/children', () => c.submitForReview.click());
  return { message, document, child };
}

test.describe('Lifecycle (OP-04 / OP-15-003)', () => {
  test.describe.configure({ timeout: 180_000 });

  test(...tc('TC-OP-04-003', 'approved by the Compliance role user'), async ({ browser }) => {
    requireOrg();
    const { context, admin: comp } = await adminSession(browser, env.get('QA_ROLE_COMPLIANCE_USER'), env.QA_ROLE_PASSWORD);
    const d = new RecipientDetailPage(comp.page, load().href!); await d.open();
    expect(await d.statusOptions(), 'Pending: allowed transitions').toEqual(['Approved', 'Closed']);
    await d.changeStatus('Approved', `QA approve ${STAMP} (weekly lifecycle test)`);
    expect(await d.status()).toBe('Approved');
    await context.close();
    const s = load();
    const o = await orgSignIn(browser, s.email!, s.password!);
    await expect(o.page).toHaveURL(/\/organization\/?$/);
    const access = await routeAccess(o.page);
    for (const n of ORG_NAV) expect.soft(access[n], `${n} after approval`).toBe('ok');
    await o.ctx.close();
    const a = await admin(browser);
    const c = await overviewCounts(a.page);
    expect.soft(c.approved, 'Overview approved +1').toBe((s.approvedBefore ?? 0) + 1);
    const audit = new AuditTrailPage(a.page); await audit.open();
    expect((await audit.rows().allInnerTexts()).slice(0, 20).join('\n')).toMatch(/Pending due diligence → Approved/);
    await a.ctx.close();
  });

  test(...tc('TC-OP-02-021', 'switch off while the org is signed in; reset half checks the neutral response only (no mailbox)'), async ({ browser }) => {
    const s = requireOrg();
    const o = await orgSignIn(browser, s.email, s.password);
    const a = await admin(browser);
    const d = await orgDetail(a.page);
    await d.accountAction(/switch off account/i, `QA switch-off ${STAMP}`);
    evidence(`admin card: ${(await d.accountForm.or(a.page.locator('main')).first().innerText()).replace(/\s+/g, ' ').slice(0, 160)}`);
    await o.page.goto('/organization/children');
    await expect(o.page, 'session ended right away').toHaveURL(/\/organization\/login/);
    const again = await orgSignIn(browser, s.email, s.password);
    expect(again.ok, 'switched-off account signed in').toBe(false);
    expect(again.message).not.toMatch(/switched off|disabled|deactivated/i);
    await again.ctx.close(); await o.ctx.close(); await a.ctx.close();
  });

  test(...tc('TC-OP-02-022'), async ({ browser }) => {
    const s = requireOrg();
    const a = await admin(browser);
    const d = await orgDetail(a.page);
    await d.accountAction(/switch account back on/i, `QA switch-on ${STAMP}`);
    const o = await orgSignIn(browser, s.email, s.password);
    expect(o.ok, 'existing password works again').toBe(true);
    await o.ctx.close();
    const audit = new AuditTrailPage(a.page); await audit.open();
    const rows = (await audit.rows().allInnerTexts()).slice(0, 20).join('\n');
    expect(rows, 'switch-off audited').toMatch(/switched off|disabled|turned off/i);
    expect(rows, 'switch-on audited').toMatch(/switched (back )?on|reactivated|turned on/i);
    expect.soft(rows, 'reason shown in the audit (O27: reasons are not displayed)').toContain(`QA switch-off ${STAMP}`);
    await a.ctx.close();
  });

  test(...tc('TC-OP-02-020', 'two contexts stand in for two browsers'), async ({ browser }) => {
    const s = requireOrg();
    const one = await orgSignIn(browser, s.email, s.password);
    const two = await orgSignIn(browser, s.email, s.password);
    const a = await admin(browser);
    await (await orgDetail(a.page)).accountAction(/sign out everywhere/i, `QA sign-out-everywhere ${STAMP}`);
    for (const [n, o] of [['browser 1', one], ['browser 2', two]] as const) {
      await o.page.goto('/organization/funds');
      await expect.soft(o.page, `${n} signed out`).toHaveURL(/\/organization\/login/);
    }
    const audit = new AuditTrailPage(a.page); await audit.open();
    const rows = (await audit.rows().allInnerTexts()).slice(0, 20).join('\n');
    expect(rows, 'sign-out-everywhere audited with the admin name').toMatch(/Super Admin\s+Organization portal account signed out everywhere/);
    expect.soft(rows, 'reason shown in the audit (O27: reasons are not displayed)').toContain(`QA sign-out-everywhere ${STAMP}`);
    await one.ctx.close(); await two.ctx.close(); await a.ctx.close();
  });

  test(...tc('TC-OP-04-004', 'records what the org is told'), async ({ browser }) => {
    const s = requireOrg();
    const a = await admin(browser);
    const d = await orgDetail(a.page);
    expect(await d.statusOptions(), 'Approved: allowed transitions').toEqual(['Enhanced monitoring', 'Suspended']);
    await d.changeStatus('Enhanced monitoring', `QA enhanced ${STAMP}`);
    expect(await d.status()).toBe('Enhanced monitoring');
    const o = await orgSignIn(browser, s.email, s.password);
    const access = await routeAccess(o.page);
    for (const n of ORG_NAV) expect.soft(access[n], `${n} under enhanced monitoring`).toBe('ok');
    await o.page.goto('/organization');
    evidence(`org header: ${(await new OrgPortalPage(o.page).status.innerText().catch(() => '?'))}`);
    await o.ctx.close(); await a.ctx.close();
  });

  test(...tc('TC-OP-04-014', 'message form open when the admin suspends'), async ({ browser }) => {
    const s = requireOrg();
    const o = await orgSignIn(browser, s.email, s.password);
    const m = new OrgMessagesPage(o.page); await m.open();
    await m.category.selectOption({ label: 'Document request' });
    await m.body.fill(`QA stale-form probe ${STAMP}`);
    const a = await admin(browser);
    const d = await orgDetail(a.page);
    expect(await d.statusOptions(), 'Enhanced: allowed transitions').toEqual(['Approved', 'Suspended']);
    await d.changeStatus('Suspended', `QA suspend ${STAMP}`);
    await m.send.click();
    await o.page.waitForTimeout(2500);
    evidence(`after submit: ${(await m.main.innerText()).replace(/\s+/g, ' ').slice(0, 200)}`);
    await new AdminPage(a.page, '/admin/inbox').open();
    expect(await a.page.locator('main').innerText(), 'stale form accepted after suspension').not.toContain(`QA stale-form probe ${STAMP}`);
    await o.page.goto('/organization/children');
    expect.soft(new URL(o.page.url()).pathname, 'next navigation shows the suspended view').not.toBe('/organization/children');
    await o.ctx.close(); await a.ctx.close();
  });

  test(...tc('TC-OP-04-005'), async ({ browser }) => {
    const s = requireOrg();
    const o = await orgSignIn(browser, s.email, s.password);
    const access = await routeAccess(o.page);
    evidence(JSON.stringify(access));
    for (const n of ['Children', 'Updates', 'Funds', 'Documents'] as const) expect.soft(access[n], `${n} while suspended`).not.toBe('ok');
    await o.ctx.close();
  });

  test(...tc('TC-OP-04-006', 'Org A actions replayed with the suspended session'), async ({ browser }) => {
    const s = requireOrg();
    const marker = `suspended-replay-${STAMP}`;
    const orgA = await orgPage(browser, 'A');
    const actions = await captureOrgActions(orgA, marker);
    await orgA.context().close();
    const o = await orgSignIn(browser, s.email, s.password);
    for (const [name, a] of Object.entries(actions)) evidence(`${name} → HTTP ${(await replay(o.ctx.request, a)).status()}`);
    await o.ctx.close();
    const a = await admin(browser);
    expect.soft(await (await orgDetail(a.page)).bodyText(), 'no document stored').not.toContain(`${marker}.pdf`);
    await new AdminPage(a.page, '/admin/inbox').open();
    expect(await a.page.locator('main').innerText(), 'message stored from a suspended org').not.toContain(marker);
    await a.ctx.close();
  });

  test(...tc('TC-OP-09-003'), async ({ browser }) => {
    const s = requireOrg();
    const o = await orgSignIn(browser, s.email, s.password);
    // Observed 2026-11-30: a suspended org lands on its restricted page, which carries a "Report a safeguarding
    // concern" form ("Send to Compliance"); the Messages page is not available.
    await expect(o.page.getByRole('heading', { name: 'Report a safeguarding concern' })).toBeVisible();
    const text = `QA TEST safeguarding concern ${STAMP}: automated check, no real concern. Please ignore.`;
    await o.page.getByRole('textbox', { name: 'Safeguarding concern' }).fill(text);
    await o.page.getByRole('button', { name: 'Send to Compliance' }).click();
    await o.page.waitForTimeout(3000);
    evidence(`after sending: ${(await o.page.locator('main').innerText()).replace(/\s+/g, ' ').match(/[^.]*(sent|received|thank|compliance)[^.]*\./i)?.[0] || '(no confirmation text)'}`);
    await o.ctx.close();
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/inbox').open();
    expect(await a.page.locator('main').innerText(), 'concern reached the staff inbox').toContain(`QA TEST safeguarding concern ${STAMP}`);
    await a.ctx.close();
  });

  test(...tc('TC-OP-04-007'), async ({ browser }) => {
    const s = requireOrg();
    const a = await admin(browser);
    const d = await orgDetail(a.page);
    expect(await d.statusOptions(), 'Suspended: allowed transitions').toEqual(['Approved', 'Closed']);
    await d.changeStatus('Approved', `QA reinstate ${STAMP}`);
    await d.changeStatus('Suspended', `QA suspend again ${STAMP}`);
    await d.changeStatus('Closed', `QA close ${STAMP}`);
    expect(await d.status()).toBe('Closed');
    const o = await orgSignIn(browser, s.email, s.password);
    const access = o.ok ? await routeAccess(o.page) : { signIn: `refused: ${o.message.slice(0, 80)}` };
    evidence(JSON.stringify(access));
    if (o.ok) for (const n of ['Children', 'Updates', 'Funds', 'Documents'] as const) expect.soft(access[n as keyof typeof access], `${n} while closed`).not.toBe('ok');
    for (const section of ['Organization ID', 'Organization Portal account', 'Documents']) expect.soft(await d.bodyText(), `admin record kept: ${section}`).toContain(section);
    await o.ctx.close(); await a.ctx.close();
  });

  test(...tc('TC-OP-04-008', 'reopened to Pending due diligence, then closed again (end state)'), async ({ browser }) => {
    const s = requireOrg();
    const a = await admin(browser);
    const d = await orgDetail(a.page);
    expect(await d.statusOptions(), 'Closed: allowed transitions').toEqual(['Approved', 'Pending due diligence']);
    await d.changeStatus('Pending due diligence', `QA reopen ${STAMP}`);
    const o = await orgSignIn(browser, s.email, s.password);
    if (o.ok) await expect.soft(o.page, 'access matches Pending').toHaveURL(/\/organization\/pending/);
    else evidence(`sign-in after reopen refused: ${o.message.slice(0, 80)}`);
    await o.ctx.close();
    await d.changeStatus('Closed', `QA end of weekly run ${STAMP}`);
    expect(await d.status(), 'run leaves the QA org closed').toBe('Closed');
    await a.ctx.close();
  });

  test(...tc('TC-OP-15-003', 'every transition of this run is in the Audit Trail (reasons: O27)'), async ({ browser }) => {
    requireOrg();
    const a = await admin(browser);
    const rows = (await auditFor(a.page, orgId())).reverse().join('\n'); // oldest first
    const chain = ['Pending due diligence → Approved', 'Approved → Enhanced monitoring', 'Enhanced monitoring → Suspended', 'Suspended → Approved', 'Approved → Suspended', 'Suspended → Closed', 'Closed → Pending due diligence', 'Pending due diligence → Closed'];
    let from = 0;
    for (const step of chain) {
      const at = rows.indexOf(`Due-diligence status: ${step}`, from);
      expect.soft(at, `transition "${step}" audited (in order)`).toBeGreaterThanOrEqual(0);
      if (at >= 0) from = at + 1;
    }
    expect.soft(rows, 'reasons shown in the audit (O27: reasons are not displayed)').toContain(`QA approve ${STAMP}`);
    await a.ctx.close();
  });
});

// Safety net (close this run's org, resolve its tickets) lives in src/support/global-teardown.ts: a file-level
// afterAll would run whenever the worker restarts after a failure and close the org mid-run.

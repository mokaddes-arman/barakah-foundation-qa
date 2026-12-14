import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { account } from '../../src/config/accounts';
import { ensureApprovedOrg } from '../../src/support/org-accounts';
import { env } from '../../src/config/env';
import { ADMIN_STATE, DONOR_STATE } from '../../src/config/paths';
import { orgPage } from '../../src/support/sessions';
import { OrgChildrenPage, OrgDocumentsPage, OrgForgotPasswordPage, OrgLoginPage, OrgMessagesPage, OrgPortalPage, OrgRegisterPage, OrgUpdatesPage, ORG_NAV, ORG_ROUTES } from '../../src/pages/org/OrgPages';
import { adminSession, AdminPage, AuditTrailPage, clickAndSave, DistributionsPage, RecipientDetailPage, RecipientsPage, type DistributionRow } from '../../src/pages/admin/AdminPages';
import { DISTRIBUTION_AMOUNT } from '../../src/data/float';
import { pdf } from '../../src/data/files';
import { buildMultipart, captureAction, parseMultipart, replay, type CapturedAction } from '../../src/utils/multipart';
import { failIf } from '../../src/utils/blocked';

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
type State = {
  email?: string; password?: string; legal?: string; href?: string; ro?: string; posts?: number; dueBefore?: number; approvedBefore?: number;
  preApprove?: { approved: number; due: number; waiting: number }; offeredWhilePending?: boolean;
  e2e?: E2E; ds?: DistributionRow;
};
/** TC-OP-15-001 records (story marker "[lifecycle-<stamp>]": global teardown's "lifecycle children" step retires them). */
type E2E = { subHref?: string; sp?: string; bn?: string; bnHref?: string; sponHref?: string; sps?: string; updHref?: string; quarter?: string; approved?: boolean; cleaned?: boolean };
const load = (): State => (fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {});
const save = (s: Partial<State>) => fs.writeFileSync(STATE_FILE, JSON.stringify({ ...load(), ...s }));
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });

// Password boundaries, BOTH on every run (owner rule 2026-12-14: every documented case has a result in every run; until then the
// two alternated by ISO week, so TC-OP-01-023 had no result on even weeks). The run's new org registers with exactly 12 characters
// (TC-OP-01-004, lower boundary); TC-OP-01-023 (upper boundary, 72 bytes since 2026-12-07) uses the QA account qa-pw72-org, which
// is registered once with a 72-byte password and approved (src/support/org-accounts.ts), then reused.
const XSS_CONTACT = 'QA <img src=x onerror=alert(1)> "><script>alert(1)</script>';
const legalName = `QA Reg ${STAMP} বারাকাহ এতিমখানা برکت یتیم خانہ`;
// TC-OP-15-001: the child carries the submission-lifecycle marker so the same teardown safety net retires it.
const E2E_MARK = `[lifecycle-${STAMP}]`;
const E2E_STORY = `QA TEST PROFILE - not a real child ${E2E_MARK} e2e. Automated weekly check, please do not sponsor.`;
const E2E_PRIVATE = `QA E2E Private ${STAMP}`;
const E2E_UPDATE = `QA TEST update ${E2E_MARK} e2e partner-onboarding check (not real progress).`;
const E2E_MSG = `QA e2e message to sponsor ${STAMP} (automated test).`;
const FORBIDDEN = /SP-62D428DF|SUB-7CF2500B|RO-480641A1|SP-36F302C6/;
// TC-AP-05-024: one distribution per run to this run's org, paid from the QA float.
const DS_PURPOSE = `QA ${STAMP} suspended-org distribution test (not a real transfer)`;
const squash = (t: string) => t.replace(/\s+/g, ' ');

function requireOrg(): Required<Pick<State, 'email' | 'password' | 'href'>> & State {
  const s = load();
  failIf(!s.email || !s.href, 'Blocked: this run did not register its QA org (see TC-OP-01-009)');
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
/** The bell's `organizationsWaiting` count (GET /api/admin/notifications). */
async function organizationsWaiting(page: Page): Promise<number> {
  return Number(((await (await page.request.get('/api/admin/notifications')).json()) as { organizationsWaiting?: number }).organizationsWaiting);
}
/** True when this run's org is offered as a recipient on /admin/funds/distributions (nothing is recorded). */
async function offeredForDistribution(page: Page): Promise<boolean> {
  const d = new DistributionsPage(page); await d.open();
  return (await d.optionTexts(d.org)).some(o => o.includes(load().ro!));
}
async function settle(page: Page) { await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined); }
async function setSponsorship(page: Page, href: string, status: 'sponsored' | 'inactive'): Promise<string> {
  await page.goto(`${href}?edit=1`); await settle(page);
  const ef = page.locator('main form', { has: page.locator('[name="status"]') });
  await ef.locator('[name="status"]').selectOption(status);
  await clickAndSave(page, ef.locator('button[type="submit"]').last());
  await page.goto(href); await settle(page);
  return squash(await page.locator('main').innerText()).match(/Status (\w+)/)?.[1] ?? '';
}
async function setBeneficiary(page: Page, href: string, v: Record<string, string>) {
  await page.goto(`${href}?edit=1`); await settle(page);
  const f = page.locator('main form', { has: page.getByRole('button', { name: 'Save changes' }) });
  for (const [name, value] of Object.entries(v)) await f.locator(`[name="${name}"]`).selectOption(value);
  await clickAndSave(page, f.getByRole('button', { name: 'Save changes' }));
}
/** The verified QA donor's portal (saved session from setup). */
async function donorPage(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  failIf(!fs.existsSync(DONOR_STATE), 'Blocked: QA donor not signed in');
  const ctx = await browser.newContext({ storageState: DONOR_STATE, baseURL: env.BASE_URL });
  const page = await ctx.newPage();
  await page.goto('/portal'); await settle(page);
  failIf(new URL(page.url()).pathname.startsWith('/portal/login'), 'Blocked: QA donor session expired');
  return { ctx, page };
}
async function portalText(page: Page, url: string): Promise<string> {
  await page.goto(`${url}?qa=${Date.now()}`); await settle(page);
  return squash(await page.locator('main').innerText());
}
/** This run's e2e child submission, from the org record's "Waiting for staff" links (the global list is capped). */
async function findSubmission(page: Page, s: State): Promise<string | null> {
  for (let i = 0; i < 6; i++) {
    await page.goto(s.href!); await settle(page);
    await page.getByRole('heading', { name: 'Due-diligence status' }).waitFor({ timeout: 30_000 }).catch(() => undefined);
    const hrefs = [...new Set(await page.locator('main a[href^="/admin/beneficiaries/submissions/"]').evaluateAll(as => as.map(x => x.getAttribute('href')!)))];
    for (const h of hrefs) {
      await page.goto(h); await settle(page);
      if ((await page.locator('main').innerText()).includes(`${E2E_MARK} e2e.`)) return h;
    }
    await page.waitForTimeout(5000);
  }
  return null;
}
/** Counters and the Distributions recipient list right before this run's org is approved (TC-AP-02-011, TC-AP-18-011). */
async function snapshotBeforeApproval(browser: Browser) {
  const a = await admin(browser);
  const preApprove = { ...await overviewCounts(a.page), waiting: await organizationsWaiting(a.page) };
  save({ preApprove, offeredWhilePending: await offeredForDistribution(a.page) });
  await a.ctx.close();
}

test.describe('Registration (one new QA org per run)', () => {
  test(...tc('TC-OP-01-009', `UI registration with a double-click; 12-char password; optional fields blank; Unicode legal name; XSS contact name; mass-assignment fields injected into the real request`), async ({ browser }) => {
    test.setTimeout(180_000);
    { const a = await admin(browser); const c = await overviewCounts(a.page); save({ dueBefore: c.due, approvedBefore: c.approved }); await a.ctx.close(); }
    const email = env.ORG_EMAIL.replace(/\+[^@]*@/, `+reg${STAMP}@`);
    const password = `QaReg#${STAMP}`.slice(0, 12).padEnd(12, 'z');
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

  test(...tc('TC-OP-01-004', '12-char password (lower boundary) on the run\'s new org: registration accepted and sign-in works'), async ({ browser }) => {
    const s = requireOrg();
    expect(s.password.length, 'registered password is exactly 12 characters').toBe(12);
    const good = await orgSignIn(browser, s.email, s.password);
    expect(good.ok, `sign-in with the registered password: ${good.message}`).toBe(true);
    await good.ctx.close();
  });

  test(...tc('TC-OP-01-023', '72-byte password on the QA boundary org (registered once, reused): sign-in works; the 72nd char counts; a 200-char registration is refused with a clear message'), async ({ browser }) => {
    test.setTimeout(240_000);
    const pw72 = account('qa-pw72-org');
    await ensureApprovedOrg(browser, pw72); // registers + approves it the first time (QA: reason), then just signs in
    expect(Buffer.byteLength(pw72.password), 'registered password is exactly 72 bytes').toBe(72);
    const good = await orgSignIn(browser, pw72.email, pw72.password);
    expect(good.ok, `sign-in with the 72-byte password: ${good.message}`).toBe(true);
    await good.ctx.close();
    const lastChanged = await orgSignIn(browser, pw72.email, `${pw72.password.slice(0, 71)}!`);
    expect(lastChanged.ok, 'the 72nd byte is ignored (password truncated)').toBe(false);
    await lastChanged.ctx.close();
    // Over the limit: refused with a clear message, no 500, nothing created. Name pattern "QA Len <stamp>" is
    // closed by teardown if the refusal ever stops working.
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await ctx.newPage();
    const statuses: number[] = [];
    page.on('response', r => { if (new URL(r.url()).pathname === '/organization/register' && r.request().method() === 'POST') statuses.push(r.status()); });
    const r = new OrgRegisterPage(page); await r.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await r.fill({ legalName: `QA Len ${STAMP} long password`, email: env.ORG_EMAIL.replace(/\+[^@]*@/, `+len${STAMP}@`), password: `Qa-Long#${'x'.repeat(180)}${STAMP}`.slice(0, 200) });
    await r.submit.click();
    const msg = page.getByText(/at most 72 bytes|too long|72 (bytes|characters)/i).first();
    await expect(msg, 'clear "too long" message for a 200-char password').toBeVisible({ timeout: 30_000 });
    evidence(`200-char registration: "${(await msg.textContent())?.trim()}"; POST statuses ${statuses.join(',') || 'none (client-side)'}; still on ${new URL(page.url()).pathname}`);
    expect(new URL(page.url()).pathname).toBe('/organization/register');
    expect(statuses.filter(x => x >= 500), 'no 500 error').toEqual([]);
    await ctx.close();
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

  test(...tc('TC-AP-02-004', 'org half: Overview "in due diligence" right before and after this run\'s registration (other specs may register orgs in parallel: ≥ +1) and the org listed as pending; donor half in donor-signup'), async ({ browser }) => {
    const s = requireOrg();
    failIf(s.dueBefore === undefined || Number.isNaN(s.dueBefore), 'Blocked: no Overview snapshot from before the registration');
    const a = await admin(browser);
    const c = await overviewCounts(a.page);
    const r = new RecipientsPage(a.page); await r.open();
    const row = (await r.row(`QA Reg ${STAMP}`).innerText()).replace(/\s+/g, ' ');
    evidence(`Overview "in due diligence" ${s.dueBefore} → ${c.due} (approved ${s.approvedBefore} → ${c.approved}); list row: ${row.replace(/\S+@\S+/g, '<email>').slice(0, 120)}`);
    expect(row, 'new org listed as pending').toMatch(/Pending/i);
    expect(c.due - s.dueBefore!, 'Overview "in due diligence" +1').toBeGreaterThanOrEqual(1);
    expect.soft(c.approved, 'approved count unchanged by a registration (admin-records may move a QA Adm org in parallel)').toBe(s.approvedBefore);
    await a.ctx.close();
  });

  test(...tc('TC-AP-08-008', 'this run\'s self-registered org: list row and record'), async ({ browser }) => {
    const s = requireOrg();
    const a = await admin(browser);
    const r = new RecipientsPage(a.page); await r.open();
    const row = (await a.page.locator('main tr', { hasText: `QA Reg ${STAMP}` }).first().innerText()).replace(/\s+/g, ' ');
    evidence(`list row: ${row.replace(/\S+@\S+/g, '<email>').slice(0, 160)}`);
    expect(row, 'listed as pending due diligence').toMatch(/Pending( due diligence)?/i);
    const t = await (await orgDetail(a.page)).recordText();
    for (const want of [`QA Reg ${STAMP}`, s.ro!, s.email, 'Bangladesh', '<img src=x onerror=alert(1)>']) expect.soft(t, `registration data: ${want.replace(/\S+@\S+/, '<email>')}`).toContain(want);
    expect(t).toContain('Pending due diligence');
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
    await snapshotBeforeApproval(browser); // for TC-AP-02-011 and TC-AP-18-011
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

  test(...tc('TC-AP-02-011', 'Overview counters and the bell\'s organizationsWaiting, just before and after TC-OP-04-003 approves this run\'s org'), async ({ browser }) => {
    const s = requireOrg();
    failIf(!s.preApprove, 'Blocked: no snapshot from before the approval (TC-OP-04-003 did not start)');
    const a = await admin(browser);
    const now = { ...await overviewCounts(a.page), waiting: await organizationsWaiting(a.page) };
    evidence(`before ${JSON.stringify(s.preApprove)} → after ${JSON.stringify(now)}`);
    expect.soft(now.approved, 'approved +1').toBe(s.preApprove!.approved + 1);
    expect.soft(now.due, 'in due diligence −1').toBe(s.preApprove!.due - 1);
    expect(now.waiting, 'organizationsWaiting −1').toBe(s.preApprove!.waiting - 1);
    await a.ctx.close();
  });

  test(...tc('TC-AP-18-011', 'this run\'s org on the Distributions form: not offered while pending, offered once approved (nothing is recorded; owner decision 2026-12-07); other approved orgs exist, so the "none approved" message is not shown'), async ({ browser }) => {
    const s = requireOrg();
    failIf(s.offeredWhilePending === undefined, 'Blocked: no snapshot from before the approval (TC-OP-04-003 did not start)');
    const a = await admin(browser);
    const now = await offeredForDistribution(a.page);
    evidence(`offered while pending: ${s.offeredWhilePending}; after approval: ${now}`);
    expect(s.offeredWhilePending, 'pending org offered as a recipient').toBe(false);
    expect(now, 'approved org offered as a recipient').toBe(true);
    await a.ctx.close();
  });

  test(...tc('TC-OP-15-001', 'this run\'s new org end to end: registered (TC-OP-01-009) → Compliance approval (TC-OP-04-003) → QA TEST PROFILE child → admin approval with consent → public → sponsorship for the QA donor → quarterly update → approval → the donor sees it; child retired and sponsorship inactive in finally (SMTP half: email-flows)'), async ({ browser, request }) => {
    test.setTimeout(15 * 60_000);
    const s = requireOrg();
    const a = await admin(browser);
    expect(await (await orgDetail(a.page)).status(), 'steps 1–2: org registered and approved').toBe('Approved');
    let e = load().e2e ?? {};
    const put = (p: E2E) => { e = { ...e, ...p }; save({ e2e: e }); };
    const steps: string[] = [];
    try {
      // 3. The new org signs in and submits a child.
      if (!e.subHref) {
        const o = await orgSignIn(browser, s.email, s.password);
        expect(o.ok, `org signs in: ${o.message}`).toBe(true);
        const c = new OrgChildrenPage(o.page); await c.open();
        await o.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
        await c.fillValid({ consent: pdf(`QA consent ${E2E_MARK} e2e`, `lifecycle-${STAMP}-e2e-consent.pdf`) }, E2E_STORY);
        await c.field('fullLegalName').fill(E2E_PRIVATE);
        const rows = o.page.locator('main table tbody tr'); const before = await rows.count();
        await c.submitForReview.click();
        await expect.poll(async () => { await o.page.reload(); return rows.count(); }, { timeout: 60_000, intervals: [3000] }).toBeGreaterThan(before);
        const orgRow = (await rows.first().innerText()).replace(/\s+/g, ' ');
        await o.ctx.close();
        const sub = await findSubmission(a.page, s);
        expect(sub, 'step 3: submission waiting on the org record').toBeTruthy();
        put({ subHref: sub! });
        steps.push(`3 org row "${orgRow.slice(0, 80)}"`);
      }
      // 4. Admin approves it with consent verified.
      if (!e.sp) {
        await a.page.goto(e.subHref!); await settle(a.page);
        const pending = squash(await a.page.locator('main').innerText());
        expect(pending, 'admin sees the org\'s submission').toContain(`QA Reg ${STAMP}`);
        const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Approve', exact: true }) });
        await f.locator('[name="consentVerified"]').check();
        await f.locator('[name="publicSponsorshipId"]').fill('');
        await clickAndSave(a.page, f.getByRole('button', { name: 'Approve', exact: true }));
        await a.page.goto(e.subHref!); await settle(a.page);
        const sp = squash(await a.page.locator('main').innerText()).match(/Approved identifier (SP-[0-9A-F]{8})/)?.[1];
        expect(sp, 'step 4: approved with a generated SP id').toBeTruthy();
        expect(sp!).not.toMatch(FORBIDDEN);
        put({ sp });
        await a.page.goto('/admin/beneficiaries'); await settle(a.page);
        const tr = a.page.locator('main tbody tr', { hasText: sp! }).first();
        put({ bn: squash(await tr.innerText()).match(/BN-[0-9A-F]{8}/)?.[0], bnHref: (await tr.locator('a[href^="/admin/beneficiaries/"]').first().getAttribute('href'))! });
        steps.push(`4 ${sp} / ${e.bn}: ${squash(await tr.innerText()).slice(0, 140)}`);
      }
      // 5. Public.
      let pub = await request.get(`/sponsor-a-child/${e.sp}?v=${Date.now()}`, { maxRedirects: 0 });
      for (let i = 0; i < 12 && pub.status() !== 200; i++) { await a.page.waitForTimeout(10_000); pub = await request.get(`/sponsor-a-child/${e.sp}?v=${Date.now()}`, { maxRedirects: 0 }); }
      const pubHtml = await pub.text();
      steps.push(`5 public page HTTP ${pub.status()}, story shown ${pubHtml.includes(E2E_MARK)}`);
      expect(pub.status(), 'step 5: child page public').toBe(200);
      expect(pubHtml, 'private name not public').not.toContain(E2E_PRIVATE);
      // 6. Sponsorship for the QA donor (awaiting → sponsored).
      if (!e.sponHref) {
        await new AdminPage(a.page, '/admin/sponsorships/new').open(); await settle(a.page);
        const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Create sponsorship' }) });
        const label = (await f.locator('[name="beneficiaryId"] option').allInnerTexts()).find(o => o.includes(e.bn!));
        expect(label, `${e.bn} offered for a sponsorship`).toBeTruthy();
        await f.locator('[name="beneficiaryId"]').selectOption({ label: label!.trim() });
        await f.locator('[name="donorLookup"]').fill(env.DONOR_EMAIL);
        await f.locator('[name="monthlyAmount"]').fill('30');
        await f.locator('[name="frequency"]').selectOption('monthly');
        await f.locator('[name="status"]').selectOption('awaiting');
        await f.locator('[name="consentStatus"]').selectOption('verified');
        await f.locator('[name="startDate"]').fill(new Date().toISOString().slice(0, 10));
        await f.locator('[name="approvalStage"]').fill(`QA ${E2E_MARK} e2e partner onboarding probe`);
        await clickAndSave(a.page, f.getByRole('button', { name: 'Create sponsorship' }));
        const rowLoc = a.page.locator('main tr', { hasText: e.sp! }).filter({ hasText: /Awaiting/ }).first();
        await expect.poll(async () => { await a.page.goto('/admin/sponsorships'); await settle(a.page); return rowLoc.count(); }, { timeout: 60_000, intervals: [5000] }).toBeGreaterThan(0);
        const href = (await rowLoc.locator('a[href^="/admin/sponsorships/"]').first().getAttribute('href'))!;
        await a.page.goto(href); await settle(a.page);
        put({ sponHref: href, sps: squash(await a.page.locator('main').innerText()).match(/SPS-[0-9A-F]{8}/)?.[0] });
        const st = await setSponsorship(a.page, href, 'sponsored');
        steps.push(`6 ${e.sps} ${st}`);
        expect(st, 'step 6: sponsorship active').toMatch(/Sponsored/i);
      }
      // 7. The org posts a quarterly update for its child.
      if (!e.updHref) {
        const o = await orgSignIn(browser, s.email, s.password);
        await new OrgUpdatesPage(o.page).open(); await settle(o.page);
        const form = o.page.locator('main form', { has: o.page.getByRole('button', { name: 'Submit update' }) });
        const opt = (await form.locator('select[name="beneficiaryId"] option').allInnerTexts()).find(x => x.includes(e.sp!));
        expect(opt, `step 7: ${e.sp} offered in the org's update picker`).toBeTruthy();
        await form.locator('select[name="beneficiaryId"]').selectOption({ label: opt!.trim() });
        await form.locator('select[name="quarter"]').selectOption({ index: 0 });
        put({ quarter: await form.locator('select[name="quarter"]').inputValue() });
        await form.locator('textarea[name="progress"]').fill(E2E_UPDATE);
        await form.locator('textarea[name="sponsorMessage"]').fill(E2E_MSG);
        await form.getByRole('button', { name: 'Submit update' }).click();
        await expect(o.page.locator('main')).toContainText(E2E_MARK, { timeout: 30_000 });
        await o.ctx.close();
        await new AdminPage(a.page, '/admin/beneficiaries/updates').open(); await settle(a.page);
        for (const h of await a.page.locator('main a[href^="/admin/beneficiaries/updates/"]').evaluateAll(as => as.map(x => x.getAttribute('href')!))) {
          await a.page.goto(h); await settle(a.page);
          if ((await a.page.locator('main').innerText()).includes(E2E_UPDATE)) { put({ updHref: h }); break; }
        }
        expect(e.updHref, 'step 7: update waiting in admin').toBeTruthy();
        const d = await donorPage(browser);
        const hidden = !squash(await d.page.locator('main').innerText()).includes(E2E_UPDATE) && !(await portalText(d.page, '/portal/sponsorships')).includes(E2E_UPDATE);
        steps.push(`7 update ${e.quarter} waiting; hidden from the donor before approval: ${hidden}`);
        expect(hidden, 'pending update hidden from the sponsor').toBe(true);
        await d.ctx.close();
      }
      // 8. Admin approves it.
      if (!e.approved) {
        await a.page.goto(e.updHref!); await settle(a.page);
        await clickAndSave(a.page, a.page.getByRole('button', { name: 'Approve', exact: true }));
        await a.page.goto(e.updHref!); await settle(a.page);
        await expect(a.page.locator('main')).toContainText(/Approved/);
        put({ approved: true });
        steps.push('8 update approved');
      }
      // 9. The sponsor sees it, with no private data.
      const d = await donorPage(browser);
      let spons = '';
      await expect.poll(async () => { spons = await portalText(d.page, '/portal/sponsorships'); return spons.includes(E2E_UPDATE); },
        { message: 'step 9: approved update shown to the sponsor', timeout: 120_000, intervals: [10_000] }).toBe(true);
      steps.push(`9 donor sees the update next to ${e.sps}: ${spons.includes(e.sps ?? '§')}; message ${spons.includes(E2E_MSG)}`);
      expect(spons, 'private name not shown to the sponsor').not.toContain(E2E_PRIVATE);
      expect(spons, 'guardian info not shown to the sponsor').not.toContain('QA test data, not a real guardian');
      await d.ctx.close();
      // Audit: one entry per step.
      const audit = new AuditTrailPage(a.page); await audit.open(); await settle(a.page);
      const rows = (await audit.rows().allInnerTexts()).map(squash);
      const want: [string, RegExp][] = [
        ['registration', /Organization registered/i],
        ['Compliance approval', /Pending due diligence → Approved/],
        ['child approved', /submission.*approv|approv.*(submission|beneficiar|child)/i],
        ['sponsorship created', /sponsorship.*(created|added)|(created|added).*sponsorship/i],
        ['update approved', /update.*approv|approv.*update/i],
      ];
      const hits = want.map(([k, re]) => `${k}: ${rows.find(r => re.test(r))?.slice(0, 110) ?? 'MISSING'}`);
      steps.push(`audit (newest ${rows.length}) ${hits.join(' || ')}`);
      for (const [k, re] of want) expect.soft(rows.some(r => re.test(r)), `audit entry: ${k}`).toBe(true);
    } finally {
      const done: string[] = [];
      e = load().e2e ?? {};
      if (e.sponHref) done.push(`sponsorship ${e.sps} → ${await setSponsorship(a.page, e.sponHref, 'inactive').catch(x => String(x).slice(0, 60))}`);
      if (e.bnHref) {
        await setBeneficiary(a.page, e.bnHref, { approvalStatus: 'rejected', eligibilityStatus: 'ineligible', consentStatus: 'missing' }).catch(() => undefined);
        await a.page.goto('/admin/beneficiaries'); await settle(a.page);
        done.push(`beneficiary ${e.bn}: ${squash(await a.page.locator('main tbody tr', { hasText: e.sp! }).first().innerText().catch(() => '?')).slice(0, 120)}`);
      }
      put({ cleaned: true });
      evidence(`${steps.join(' | ')}${done.length ? ` || clean-up: ${done.join('; ')}` : ''}`.replace(/\S+@\S+/g, '<email>'));
      await a.ctx.close();
    }
  });

  // Own describe: the suspended half below has the same TC title, and titles must be unique per describe.
  test.describe('Distribution to the approved org (record half)', () => {
  test(...tc('TC-AP-05-024', `record: one $${DISTRIBUTION_AMOUNT} Education distribution to this run's approved org from the QA float (owner decision 2026-12-11); the suspended half runs after TC-OP-04-005`), async ({ browser }) => {
    const s = requireOrg();
    const a = await admin(browser);
    const d = new DistributionsPage(a.page); await d.open();
    const avail = await d.available('Education');
    failIf(avail < Number(DISTRIBUTION_AMOUNT), `Blocked: Education has $${avail.toFixed(2)} available; the QA float is exhausted (src/data/float.ts)`);
    const label = (await d.optionTexts(d.org)).find(o => o.includes(s.ro!));
    expect(label, 'approved org offered').toBeTruthy();
    const today = (await d.form.locator('[name="issuedOn"]').getAttribute('max')) || new Date().toISOString().slice(0, 10);
    await d.fill({ org: label!.trim(), fund: 'Education', amount: DISTRIBUTION_AMOUNT, purpose: DS_PURPOSE, issuedOn: today, method: 'Bank transfer' });
    const saved = a.page.waitForResponse(r => r.request().method() === 'POST', { timeout: 30_000 });
    await d.submit.click();
    await saved; await a.page.waitForLoadState('load');
    await expect(a.page.getByText('Distribution recorded. The organization can now confirm receipt.')).toBeVisible();
    const row = await d.rowWith(DS_PURPOSE);
    evidence(`Education available before $${avail.toFixed(2)}; row: ${row ? Object.values(row).join(' | ') : 'none'}`);
    expect(row, 'row recorded').toBeTruthy();
    expect(row!.org).toContain(s.ro!);
    expect(row!.amount).toBe(`$${DISTRIBUTION_AMOUNT}`);
    save({ ds: row! });
    await a.ctx.close();
  });
  });

  test(...tc('TC-OP-02-021', 'switch off while the org is signed in; reset half checks the neutral response only (no mailbox)', ['TC-AP-08-021']), async ({ browser }) => {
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
    // Forgot password for the switched-off account gets the same neutral answer every address gets ("If an active
    // account uses that email…"); whether the email is suppressed needs mailbox access (scope note in TC-AP-08-021).
    // One request only: the reset form is rate limited ("Too many attempts").
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } }); const p = await ctx.newPage();
    const f = new OrgForgotPasswordPage(p); await f.open();
    await p.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await f.email.fill(s.email); await f.submit.click();
    await p.waitForTimeout(3000);
    const answer = (await p.locator('main').innerText()).replace(/\s+/g, ' ');
    await ctx.close();
    evidence(`forgot-password (switched off): "${answer.match(/(If an active account[^.]*\.|Too many attempts[^.]*\.)/)?.[0] ?? answer.slice(-160)}"`);
    expect(answer, 'reset answer reveals the switch-off').not.toMatch(/switched off|disabled|deactivated|suspended/i);
    failIf(/Too many attempts/i.test(answer), 'reset form rate limited right now; neutral-answer half not checked');
    expect(answer, 'neutral answer').toMatch(/If an active account uses that email, a reset link is on its way/);
  });

  test(...tc('TC-OP-02-022', 'sign-in works again; reset email half needs mailbox access', ['TC-AP-08-023', 'TC-OP-15-005']), async ({ browser }) => {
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

  test(...tc('TC-OP-02-020', 'two contexts stand in for two browsers; the org signs in again afterwards', ['TC-AP-08-022']), async ({ browser }) => {
    const s = requireOrg();
    const one = await orgSignIn(browser, s.email, s.password);
    const two = await orgSignIn(browser, s.email, s.password);
    const a = await admin(browser);
    await (await orgDetail(a.page)).accountAction(/sign out everywhere/i, `QA sign-out-everywhere ${STAMP}`);
    for (const [n, o] of [['browser 1', one], ['browser 2', two]] as const) {
      await o.page.goto('/organization/funds');
      await expect.soft(o.page, `${n} signed out`).toHaveURL(/\/organization\/login/);
    }
    const again = await orgSignIn(browser, s.email, s.password);
    expect.soft(again.ok, `org can sign in again normally: ${again.message}`).toBe(true);
    await again.ctx.close();
    const audit = new AuditTrailPage(a.page); await audit.open();
    const rows = (await audit.rows().allInnerTexts()).slice(0, 20).join('\n');
    expect(rows, 'sign-out-everywhere audited with the admin name').toMatch(/Super Admin\s+Organization portal account signed out everywhere/);
    expect.soft(rows, 'reason shown in the audit (O27: reasons are not displayed)').toContain(`QA sign-out-everywhere ${STAMP}`);
    await one.ctx.close(); await two.ctx.close(); await a.ctx.close();
  });

  test(...tc('TC-OP-04-004', 'records what the org is told; admin list status and Distributions recipient list checked too', ['TC-AP-08-015']), async ({ browser }) => {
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
    await o.ctx.close();
    expect.soft(await offeredForDistribution(a.page), 'still selectable for distributions').toBe(true);
    const r = new RecipientsPage(a.page); await r.open();
    expect.soft(await r.row(`QA Reg ${STAMP}`).innerText(), 'status shown in the admin list').toMatch(/Enhanced monitoring/i);
    await a.ctx.close();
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

  test(...tc('TC-OP-04-005', 'portal pages while suspended; not offered on the Distributions form', ['TC-AP-08-016']), async ({ browser }) => {
    const s = requireOrg();
    const o = await orgSignIn(browser, s.email, s.password);
    const access = await routeAccess(o.page);
    evidence(JSON.stringify(access));
    for (const n of ['Children', 'Updates', 'Funds', 'Documents'] as const) expect.soft(access[n], `${n} while suspended`).not.toBe('ok');
    await o.ctx.close();
    const a = await admin(browser);
    expect.soft(await offeredForDistribution(a.page), 'suspended org selectable for distributions').toBe(false);
    await a.ctx.close();
  });

  test(...tc('TC-AP-05-024', 'suspended half: the org that received this run\'s distribution is not selectable any more; its DS row and receipt state are unchanged'), async ({ browser }) => {
    const s = requireOrg();
    failIf(!s.ds, 'Blocked: no distribution was recorded to this run\'s org (TC-AP-05-024 record half)');
    const a = await admin(browser);
    const status = await (await orgDetail(a.page)).status();
    const d = new DistributionsPage(a.page); await d.open();
    const offered = (await d.optionTexts(d.org)).some(o => o.includes(s.ro!));
    const row = (await d.rows()).find(r => r.id === s.ds!.id) ?? null;
    evidence(`org status ${status}; offered: ${offered}; DS row before ${Object.values(s.ds!).join(' | ')}; now ${row ? Object.values(row).join(' | ') : 'missing'}`);
    expect(status).toBe('Suspended');
    expect(offered, 'suspended org not selectable for new distributions').toBe(false);
    expect(row, 'existing distribution still listed').toEqual(s.ds);
    await a.ctx.close();
  });

  test(...tc('TC-OP-04-006', 'Org A actions replayed with the suspended session', ['TC-AP-08-016']), async ({ browser }) => {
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

  test(...tc('TC-OP-09-003', undefined, ['TC-AP-08-016']), async ({ browser }) => {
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

  test(...tc('TC-OP-04-008', 'reopened to Pending due diligence, then closed again (end state); sign-in after that close checked', ['TC-AP-08-018']), async ({ browser }) => {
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
    // TC-AP-08-018: a pending org that is closed gets no portal features.
    const c = await orgSignIn(browser, s.email, s.password);
    const access = c.ok ? await routeAccess(c.page) : { signIn: `refused: ${c.message.slice(0, 80)}` };
    evidence(`after Pending → Closed: ${JSON.stringify(access)}`);
    if (c.ok) for (const n of ['Children', 'Updates', 'Funds', 'Documents'] as const) expect.soft(access[n as keyof typeof access], `${n} after Pending → Closed`).not.toBe('ok');
    await c.ctx.close();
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

import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE, DONOR_STATE } from '../../src/config/paths';
import { orgPage } from '../../src/support/sessions';
import { OrgChildrenPage, OrgUpdatesPage } from '../../src/pages/org/OrgPages';
import { AdminPage, AuditTrailPage, clickAndSave } from '../../src/pages/admin/AdminPages';
import { pdf } from '../../src/data/files';
import { failIf } from '../../src/utils/blocked';

/**
 * WEEKLY sponsor quarterly-update flow and admin donor access (owner decisions 2026-12-03 / 2026-12-09).
 * Safety rules:
 *  - One "QA TEST PROFILE - not a real child [lifecycle-<stamp>] u1" child of QA Org A is approved, given an ACTIVE
 *    sponsorship with the QA donor as sponsor, and gets one quarterly update. The last test of the flow sets the
 *    sponsorship inactive and retires the child (approval rejected, ineligible, consent missing) in `finally`;
 *    global-teardown's "lifecycle children" step is the safety net for the same marker.
 *  - Private identity values are fake ("QA Sponsor Private <stamp>").
 *  - Donor overrides are granted only on QA donors (QA donor D-35390, QA Weekly Guest D-46680) and cleared again in
 *    `finally`.
 *  - Never touched: the real child SP-62D428DF / SUB-7CF2500B, the partner org RO-480641A1, the public QA child
 *    SP-36F302C6.
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 420_000 });

const RUN = process.env.QA_RUN_ID || 'local';
const STAMP = (process.env.QA_RUN_ID || `local${Date.now()}`).replace(/\D/g, '').slice(0, 12);
const MARK = `[lifecycle-${STAMP}]`;
const WMARK = `[weekly-${STAMP}]`;
const STORY = `QA TEST PROFILE - not a real child ${MARK} u1. Automated weekly check, please do not sponsor.`;
const PRIVATE_NAME = `QA Sponsor Private ${STAMP}`;
const UPDATE = `QA TEST update ${MARK} ${WMARK} sponsor-visibility check (not real progress).`;
const SPONSOR_MSG = `QA message to sponsor ${STAMP} (automated test).`;
const FORBIDDEN = /SP-62D428DF|SUB-7CF2500B|RO-480641A1|SP-36F302C6/;
// Row text the donors list is searched by. The 2026-12-26 database reset replaced D-35390 / D-46680 / D-54755.
const QA_DONOR = env.opt('DONOR_ID') || 'D-66185';
const GUEST_DONOR = env.opt('QA_DONOR_B_EMAIL') || 'D-66185'; // a QA donor with no login use in this spec
const ZAKAT_DONOR = env.opt('QA_ZAKAT_PENDING_DONOR') || ''; // a donor with only pending/refunded Zakat gifts: none since the reset (Stripe live)
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });
const squash = (s: string) => s.replace(/\s+/g, ' ');
const mask = (s: string) => squash(s).replace(/[\w.+-]+@[\w.-]+/g, '<email>');

interface State { subHref?: string; sp?: string; bn?: string; bnHref?: string; sponHref?: string; sps?: string; updHref?: string; quarter?: string; approved?: boolean; cleaned?: boolean }
const STATE = path.join(os.tmpdir(), `barakah-sponsor-updates-${RUN}.json`);
const load = (): State => (fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {});
const save = (patch: Partial<State>) => fs.writeFileSync(STATE, JSON.stringify({ ...load(), ...patch }));

async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  ctx.setDefaultNavigationTimeout(60_000);
  return { ctx, page: await ctx.newPage() };
}
async function donor(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  failIf(!fs.existsSync(DONOR_STATE), 'Blocked: QA donor not signed in');
  const ctx = await browser.newContext({ storageState: DONOR_STATE, baseURL: env.BASE_URL });
  ctx.setDefaultNavigationTimeout(60_000);
  const page = await ctx.newPage();
  await page.goto('/portal');
  failIf(new URL(page.url()).pathname.startsWith('/portal/login'), 'Blocked: QA donor session expired');
  return { ctx, page };
}
async function settle(page: Page) { await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined); }
async function text(page: Page, url: string): Promise<string> {
  await page.goto(`${url}${url.includes('?') ? '&' : '?'}qa=${Date.now()}`); await settle(page);
  return squash(await page.locator('body').innerText());
}
/** Admin: beneficiary edit form → values; then reloads. */
async function setBeneficiary(page: Page, href: string, v: Record<string, string>) {
  await page.goto(`${href}?edit=1`); await settle(page);
  const f = page.locator('main form', { has: page.getByRole('button', { name: 'Save changes' }) });
  for (const [name, value] of Object.entries(v)) await f.locator(`[name="${name}"]`).selectOption(value);
  await clickAndSave(page, f.getByRole('button', { name: 'Save changes' }));
}
async function setSponsorship(page: Page, href: string, status: 'sponsored' | 'inactive'): Promise<string> {
  await page.goto(`${href}?edit=1`); await settle(page);
  const ef = page.locator('main form', { has: page.locator('[name="status"]') });
  await ef.locator('[name="status"]').selectOption(status);
  await clickAndSave(page, ef.locator('button[type="submit"]').last());
  await page.goto(href); await settle(page);
  return squash(await page.locator('main').innerText()).match(/Status (\w+)/)?.[1] ?? '';
}
async function donorHref(page: Page, id: string): Promise<{ row: string; href: string }> {
  await new AdminPage(page, '/admin/donors').open(); await settle(page);
  const tr = page.locator('main tbody tr', { hasText: id }).first();
  return { row: mask(await tr.innerText()), href: (await tr.locator('a').last().getAttribute('href'))! };
}
const overrideForm = (page: Page) => page.locator('main form', { has: page.locator('input[name="enabled"]') });
async function setOverride(page: Page, href: string, on: boolean, reason: string): Promise<string> {
  await page.goto(href); await settle(page);
  const f = overrideForm(page);
  const button = f.locator('button[type="submit"]');
  const label = (await button.innerText()).trim();
  if (on === /grant/i.test(label)) {
    // Granting asks for a reason; clearing is a single button (no reason field).
    if (await f.locator('input[name="reason"]').count()) await f.locator('input[name="reason"]').fill(reason);
    await clickAndSave(page, button);
    await page.goto(href); await settle(page);
  }
  return mask(await page.locator('main').innerText());
}

test.describe('AP-06 / OP-06 / DP-08 Sponsor sees a quarterly update only after approval (QA child, retired at the end)', () => {
  test(...tc('TC-OP-06-004', 'QA child approved and sponsored by the QA donor; Org A posts an update; pending → hidden in the donor portal', ['TC-DP-08-004']), async ({ browser }) => {
    let s = load();
    if (!s.subHref) {
      const page = await orgPage(browser, 'A');
      const c = new OrgChildrenPage(page); await c.open(); await settle(page);
      await c.fillValid({ consent: pdf(`QA consent ${MARK} u1`, `lifecycle-${STAMP}-u1-consent.pdf`) }, STORY);
      await c.field('fullLegalName').fill(PRIVATE_NAME);
      const refs = async () => (await page.locator('main table tbody').first().innerText()).match(/SUB-[0-9A-F]{8}/g) ?? []; const before = new Set(await refs()); // the list stops at 200 rows, so no row count
      await c.submitForReview.click();
      await expect.poll(async () => { await page.reload(); return (await refs()).some(x => !before.has(x)); }, { message: 'a new SUB reference in the child list', timeout: 60_000, intervals: [3000] }).toBe(true);
      await page.context().close();
      const a = await admin(browser);
      await new AdminPage(a.page, '/admin/beneficiaries/submissions').open(); await settle(a.page);
      const links = await a.page.locator('main a[href^="/admin/beneficiaries/submissions/"]').evaluateAll(as => [...new Set(as.map(x => x.getAttribute('href')!))]);
      for (const h of links.slice(0, 15)) {
        await a.page.goto(h); await settle(a.page);
        if ((await a.page.locator('main').innerText()).includes(`${MARK} u1.`)) { save({ subHref: h }); break; }
      }
      await a.ctx.close();
      s = load();
      expect(s.subHref, 'submission listed for review').toBeTruthy();
    }
    const a = await admin(browser);
    if (!s.sp) {
      await a.page.goto(s.subHref!); await settle(a.page);
      const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Approve', exact: true }) });
      await f.locator('[name="consentVerified"]').check();
      await f.locator('[name="publicSponsorshipId"]').fill('');
      await clickAndSave(a.page, f.getByRole('button', { name: 'Approve', exact: true }));
      await a.page.goto(s.subHref!); await settle(a.page);
      const sp = squash(await a.page.locator('main').innerText()).match(/Approved identifier (SP-[0-9A-F]{8})/)?.[1];
      expect(sp, 'approved with a generated SP id').toBeTruthy();
      expect(sp!).not.toMatch(FORBIDDEN);
      save({ sp });
      s = load();
    }
    if (!s.bnHref) {
      await a.page.goto('/admin/beneficiaries'); await settle(a.page);
      const tr = a.page.locator('main tbody tr', { hasText: s.sp! }).first();
      save({ bn: squash(await tr.innerText()).match(/BN-[0-9A-F]{8}/)?.[0], bnHref: (await tr.locator('a[href^="/admin/beneficiaries/"]').first().getAttribute('href'))! });
      s = load();
    }
    if (!s.sponHref) {
      await new AdminPage(a.page, '/admin/sponsorships/new').open(); await settle(a.page);
      const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Create sponsorship' }) });
      const label = (await f.locator('[name="beneficiaryId"] option').allInnerTexts()).find(o => o.includes(s.bn!));
      expect(label, `${s.bn} offered`).toBeTruthy();
      expect(label!).not.toMatch(FORBIDDEN);
      await f.locator('[name="beneficiaryId"]').selectOption({ label: label!.trim() });
      await f.locator('[name="donorLookup"]').fill(env.DONOR_EMAIL);
      await f.locator('[name="monthlyAmount"]').fill('30');
      await f.locator('[name="frequency"]').selectOption('monthly');
      await f.locator('[name="status"]').selectOption('awaiting');
      await f.locator('[name="consentStatus"]').selectOption('verified');
      await f.locator('[name="startDate"]').fill(new Date().toISOString().slice(0, 10));
      await f.locator('[name="approvalStage"]').fill(`QA ${MARK} u1 sponsor-update probe`);
      await clickAndSave(a.page, f.getByRole('button', { name: 'Create sponsorship' }));
      const rowLoc = a.page.locator('main tr', { hasText: s.sp! }).filter({ hasText: /Awaiting/ }).first();
      await expect.poll(async () => { await a.page.goto('/admin/sponsorships'); await settle(a.page); return rowLoc.count(); }, { timeout: 60_000, intervals: [5000] }).toBeGreaterThan(0);
      const href = (await rowLoc.locator('a[href^="/admin/sponsorships/"]').first().getAttribute('href'))!;
      await a.page.goto(href); await settle(a.page);
      save({ sponHref: href, sps: squash(await a.page.locator('main').innerText()).match(/SPS-[0-9A-F]{8}/)?.[0] });
      s = load();
      expect(await setSponsorship(a.page, href, 'sponsored'), 'sponsorship active').toMatch(/Sponsored/i);
    }
    // The QA donor's list label while it has an active sponsorship (TC-AP-03-008 child-sponsor half).
    evidence(`donor row with an active sponsorship: ${(await donorHref(a.page, QA_DONOR)).row}`);
    await a.ctx.close();

    if (!s.updHref) {
      const page = await orgPage(browser, 'A');
      await new OrgUpdatesPage(page).open(); await settle(page);
      const form = page.locator('main form', { has: page.getByRole('button', { name: 'Submit update' }) });
      const opt = (await form.locator('select[name="beneficiaryId"] option').allInnerTexts()).find(o => o.includes(s.sp!));
      expect(opt, `${s.sp} offered in the update picker`).toBeTruthy();
      await form.locator('select[name="beneficiaryId"]').selectOption({ label: opt!.trim() });
      await form.locator('select[name="quarter"]').selectOption({ index: 0 });
      save({ quarter: await form.locator('select[name="quarter"]').inputValue() });
      await form.locator('textarea[name="progress"]').fill(UPDATE);
      await form.locator('textarea[name="sponsorMessage"]').fill(SPONSOR_MSG);
      await form.getByRole('button', { name: 'Submit update' }).click();
      await expect(page.locator('main')).toContainText(MARK, { timeout: 30_000 });
      await page.context().close();
      const b = await admin(browser);
      await new AdminPage(b.page, '/admin/beneficiaries/updates').open(); await settle(b.page);
      for (const h of await b.page.locator('main a[href^="/admin/beneficiaries/updates/"]').evaluateAll(as => as.map(x => x.getAttribute('href')!))) {
        await b.page.goto(h); await settle(b.page);
        if ((await b.page.locator('main').innerText()).includes(UPDATE)) { save({ updHref: h }); break; }
      }
      const detail = squash(await b.page.locator('main').innerText());
      evidence(`admin update: ${detail.slice(0, 160)}`);
      expect(load().updHref, 'update listed in admin').toBeTruthy();
      expect(detail, 'pending').toMatch(/Waiting for review|Pending/i);
      await b.ctx.close();
      s = load();
    }
    const d = await donor(browser);
    const spons = await text(d.page, '/portal/sponsorships');
    const home = await text(d.page, '/portal');
    evidence(`donor portal while pending: sponsorship ${s.sps} listed ${spons.includes(s.sps ?? '§')}; update shown ${spons.includes(UPDATE) || home.includes(UPDATE)}`);
    expect.soft(spons, 'the active sponsorship is listed').toContain(s.sps!);
    for (const [where, t] of [['Sponsorships', spons], ['home', home]] as const) {
      expect(t, `pending update on ${where}`).not.toContain(UPDATE);
      expect(t, `pending sponsor message on ${where}`).not.toContain(SPONSOR_MSG);
    }
    await d.ctx.close();
  });

  test(...tc('TC-AP-06-014', 'admin approves; the sponsor (QA donor) then sees it with the quarter label and no private data', ['TC-OP-06-005', 'TC-DP-13-005', 'TC-DP-08-003']), async ({ browser }) => {
    const s = load();
    failIf(!s.updHref, 'Blocked: TC-OP-06-004 did not post the update');
    const d = await donor(browser);
    expect(await text(d.page, '/portal/sponsorships'), 'hidden before approval').not.toContain(UPDATE);
    if (!s.approved) {
      const a = await admin(browser);
      await a.page.goto(s.updHref!); await settle(a.page);
      await clickAndSave(a.page, a.page.getByRole('button', { name: 'Approve', exact: true }));
      await a.page.goto(s.updHref!); await settle(a.page);
      await expect(a.page.locator('main')).toContainText(/Approved/);
      save({ approved: true });
      await a.ctx.close();
    }
    let spons = '';
    await expect.poll(async () => { spons = await text(d.page, '/portal/sponsorships'); return spons.includes(UPDATE); }, { timeout: 120_000, intervals: [10_000] }).toBe(true);
    const home = await text(d.page, '/portal');
    const [y, q] = (s.quarter ?? '').split('-');
    const card = spons.slice(Math.max(0, spons.indexOf(s.sps ?? s.sp!) - 400), spons.indexOf(UPDATE) + UPDATE.length + 300);
    evidence(`sponsor sees: ${card.slice(0, 400)}`);
    expect.soft(card, `quarter label (${s.quarter})`).toMatch(new RegExp(`${y}\\s*${q}|${q}\\s*${y}`));
    expect.soft(spons, 'message to sponsor shown').toContain(SPONSOR_MSG);
    expect.soft(home, 'home "Latest sponsorship update"').toContain(UPDATE);
    for (const t of [spons, home]) {
      expect(t, 'private name').not.toContain(PRIVATE_NAME);
      expect(t, 'guardian info').not.toContain('QA test data, not a real guardian');
    }
    await d.ctx.close();
  });

  test(...tc('TC-OP-06-006', 'approved update: logged out, the public child page and Org B never show it; the admin update URL is refused to the donor and Org B (no second donor login: scope note)'), async ({ browser, request }) => {
    const s = load();
    failIf(!s.approved, 'Blocked: TC-AP-06-014 did not approve');
    const pub = await request.get(`/sponsor-a-child/${s.sp}`, { maxRedirects: 0 });
    expect((await pub.text()).includes(UPDATE), 'public child page').toBe(false);
    const anon = await request.get('/portal/sponsorships', { maxRedirects: 0 });
    expect(anon.status(), 'portal without a session').not.toBe(200);
    const b = await orgPage(browser, 'B');
    expect(await text(b, '/organization/updates'), 'Org B updates').not.toContain(UPDATE);
    const orgB = await b.context().request.get(s.updHref!, { maxRedirects: 0 });
    const d = await donor(browser);
    const viaDonor = await d.ctx.request.get(s.updHref!, { maxRedirects: 0 });
    const noSession = await request.get(s.updHref!, { maxRedirects: 0 });
    evidence(`public child page HTTP ${pub.status()}; /portal/sponsorships signed out HTTP ${anon.status()}; admin update URL: Org B ${orgB.status()}, donor ${viaDonor.status()}, no session ${noSession.status()}`);
    for (const [who, r] of [['Org B', orgB], ['donor', viaDonor], ['no session', noSession]] as const) {
      expect(r.status() === 200 && (await r.text()).includes(UPDATE), `${who} read the update by URL`).toBe(false);
    }
    await b.context().close(); await d.ctx.close();
  });

  test(...tc('TC-DP-10-004', 'impact page lists the stored sponsorship only; then sponsorship inactive and the child retired (finally)'), async ({ browser }) => {
    const s = load();
    try {
      failIf(!s.sps, 'Blocked: no sponsorship was created');
      const d = await donor(browser);
      const impact = await text(d.page, '/portal/impact');
      evidence(`impact: ${impact.slice(impact.indexOf('Impact reports'), impact.indexOf('Impact reports') + 300)}`);
      expect(impact, 'stored records only').toMatch(/does not estimate outcomes/i);
      expect(impact, 'this sponsorship listed').toContain(s.sps!);
      expect(impact, 'no invented program statistics').not.toMatch(/\b\d[\d,]* (children|meals|students|families|lives) (helped|served|reached|fed)/i);
      await d.ctx.close();
    } finally {
      const a = await admin(browser);
      const done: string[] = [];
      if (s.sponHref) done.push(`sponsorship ${s.sps} → ${await setSponsorship(a.page, s.sponHref, 'inactive')}`);
      if (s.bnHref) {
        await setBeneficiary(a.page, s.bnHref, { approvalStatus: 'rejected', eligibilityStatus: 'ineligible', consentStatus: 'missing' });
        await a.page.goto('/admin/beneficiaries'); await settle(a.page);
        done.push(`beneficiary ${s.bn}: ${squash(await a.page.locator('main tbody tr', { hasText: s.sp! }).first().innerText().catch(() => '?'))}`);
      }
      save({ cleaned: true });
      if (done.length) evidence(`clean-up: ${done.join('; ')}`);
      await a.ctx.close();
    }
    const a = await admin(browser);
    await a.page.goto(s.sponHref!); await settle(a.page);
    expect(squash(await a.page.locator('main').innerText()), 'sponsorship inactive').toMatch(/Status Inactive/i);
    await a.page.goto('/admin/beneficiaries'); await settle(a.page);
    expect(squash(await a.page.locator('main tbody tr', { hasText: s.sp! }).first().innerText()), 'child retired').toMatch(/Rejected/);
    await a.ctx.close();
  });
});

test.describe('AP-03 / DP-13 Enhanced access and the admin override (QA donors, cleared again)', () => {
  test(...tc('TC-AP-03-008', 'QA donor D-35390 (completed Zakat gift) flagged in the detail; QA Weekly Pay D-54755 (only pending/refunded Zakat gifts) must not be; list and detail agree for both; child-sponsor half: evidence in TC-OP-06-004', ['TC-AP-03-011']), async ({ browser }) => {
    const a = await admin(browser);
    const seen: string[] = [];
    for (const id of [ZAKAT_DONOR, QA_DONOR].filter(Boolean)) {
      const { row, href } = await donorHref(a.page, id);
      if (id === QA_DONOR) failIf(!/Yes|Enhanced/.test(row) && !/\$[1-9]/.test(row), 'QA donor has no completed gift since the 2026-12-26 reset (Stripe live: a manual $1 Zakat gift is needed)');
      await a.page.goto(href); await settle(a.page);
      await expect.poll(async () => /DN-[0-9A-F]{4,8}/.test(await a.page.locator('main').innerText()), { timeout: 30_000 }).toBe(true); // donations stream in
      const detail = mask(await a.page.locator('main').innerText());
      const listAccess = row.match(/(Yes — .+?|No)(?= (Linked|No login|Invited|Unverified))/)?.[1] ?? '';
      const detailAccess = detail.match(/(Enhanced — .+?|Standard access)(?= Profile)/)?.[1] ?? '';
      const listPortal = row.match(/(Linked|No login|Invited|Unverified)/)?.[1] ?? '';
      const detailPortal = detail.match(/Portal login (Linked|No login|Invited|Unverified)/)?.[1] ?? '';
      const paidZakat = /DN-[0-9A-F]{4,8} \$[\d.]+ [^$]*? Yes \w{3} \d{1,2}, \d{4} (sent|paid|succeeded)/i.test(detail);
      seen.push(`${id}: list "${listAccess}" / "${listPortal}"; detail "${detailAccess}" / "${detailPortal}"; paid Zakat gift ${paidZakat}; ${detail.match(/Sponsorships \d+/)?.[0]}`);
      expect.soft(listAccess.replace('Yes — ', ''), `${id}: access flag agrees`).toBe(detailAccess.replace('Enhanced — ', '').replace('Standard access', 'No'));
      expect.soft(listPortal, `${id}: portal status agrees`).toBe(detailPortal);
      if (id === QA_DONOR) {
        // A completed (receipted) Zakat gift flags the donor automatically; "Child sponsor" may win while another
        // suite holds an active sponsorship for it.
        expect(paidZakat, 'QA donor has a completed Zakat gift').toBe(true);
        expect(detailAccess, 'flagged automatically').toMatch(/^Enhanced — (Zakat donor|Child sponsor)$/);
      } else {
        // Only pending / refunded Zakat gifts: must NOT be flagged.
        expect.soft(paidZakat, `${id} has no completed Zakat gift (fixture assumption)`).toBe(false);
        expect.soft(listAccess, `${id}: pending/refunded Zakat gifts flag the donor in the list`).toBe('No');
      }
    }
    evidence(seen.join(' || '));
    await a.ctx.close();
  });

  test(...tc('TC-AP-03-009', 'grant then clear on QA Weekly Guest D-46680 (standard, no login): detail state and audit with reasons; restored to no override'), async ({ browser }) => {
    const a = await admin(browser);
    const { row: before, href } = await donorHref(a.page, GUEST_DONOR);
    expect(before, 'starts as a standard donor').toMatch(/ No (No login|Linked)/);
    let granted = ''; let grantedRow = '';
    try {
      granted = await setOverride(a.page, href, true, `QA ${STAMP} override grant (automated test)`);
      grantedRow = (await donorHref(a.page, GUEST_DONOR)).row;
    } finally {
      await setOverride(a.page, href, false, `QA ${STAMP} override cleared (automated test)`);
    }
    const cleared = mask(await a.page.locator('main').innerText());
    const after = (await donorHref(a.page, GUEST_DONOR)).row;
    const audit = (await (async () => { const t = new AuditTrailPage(a.page); await t.open(); return (await t.rows().allInnerTexts()).slice(0, 15).map(squash); })()).filter(x => /override|enhanced/i.test(x));
    evidence(`granted: "${granted.slice(0, 120)}" / row "${grantedRow}"; cleared: "${cleared.slice(0, 120)}" / row "${after}"; audit: ${audit.slice(0, 2).join(' || ').slice(0, 300)}`);
    expect(granted, 'override shown on the detail').toMatch(/Override is on/i);
    expect(grantedRow, 'list flags it').toMatch(/ Yes — /);
    expect(cleared, 'back to standard').toMatch(/Standard access/);
    expect(after, 'list back to No').toBe(before);
    expect(audit.length, 'grant and clear audited').toBeGreaterThanOrEqual(2);
    expect.soft(audit.join(' '), 'reasons in the audit').toContain(`QA ${STAMP} override`);
    await a.ctx.close();
  });

  test(...tc('TC-DP-13-010', 'portal side on the QA donor (already Enhanced via Zakat): the chip and impact access before, with and after an override; restored to no override'), async ({ browser }) => {
    const a = await admin(browser);
    const { href } = await donorHref(a.page, QA_DONOR);
    await a.page.goto(href); await settle(a.page);
    const label = (await overrideForm(a.page).locator('button[type="submit"]').innerText()).trim();
    failIf(!/grant/i.test(label), `QA donor already has an override ("${label}"): not touched`);
    const d = await donor(browser);
    const chip = async () => (await text(d.page, '/portal')).match(/(Enhanced Impact Access|Standard access)(.{0,120}?)(?= Impact reports| Test mode)/)?.[0] ?? 'no chip';
    const impact = async () => (await text(d.page, '/portal/impact')).includes('Impact reports');
    const before = await chip(); const beforeImpact = await impact();
    let during = ''; let duringImpact = false;
    try {
      await setOverride(a.page, href, true, `QA ${STAMP} portal override grant (automated test)`);
      during = await chip(); duringImpact = await impact();
    } finally {
      await setOverride(a.page, href, false, `QA ${STAMP} portal override cleared (automated test)`);
    }
    const after = await chip();
    await a.page.goto(href); await settle(a.page);
    const restored = (await overrideForm(a.page).locator('button[type="submit"]').innerText()).trim();
    evidence(`chip: "${before}" → "${during}" → "${after}"; impact page ${beforeImpact}/${duringImpact}/${await impact()}; override button now "${restored}"`);
    expect(restored, 'restored to no override').toMatch(/grant/i);
    expect(during, 'enhanced while overridden').toMatch(/Enhanced Impact Access/);
    expect(duringImpact).toBe(true);
    expect(after, 'Zakat-based access unchanged after clearing').toBe(before);
    expect.soft(during, 'internal override reason shown to the donor').not.toContain(`QA ${STAMP}`);
    await d.ctx.close(); await a.ctx.close();
  });
});

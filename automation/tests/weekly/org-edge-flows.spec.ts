import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE, DONOR_STATE } from '../../src/config/paths';
import { DISTRIBUTION_AMOUNT, DISTRIBUTION_ORG } from '../../src/data/float';
import { AuditTrailPage, DistributionsPage, RecipientDetailPage, SettingsPage } from '../../src/pages/admin/AdminPages';
import { OrgFundsPage } from '../../src/pages/org/OrgPages';
import { orgPage } from '../../src/support/sessions';
import { captureAction, replay, setField, type CapturedAction } from '../../src/utils/multipart';
import { failIf } from '../../src/utils/blocked';

/**
 * WEEKLY cross-panel edge flows on QA Org A (owner decisions 2026-12-07 / 2026-12-09).
 * Safety rules:
 *  - ONE real distribution per run: $0.01 from the Zakat fund to QA Test Organization (RO-3E03AEEA) only, paid from the
 *    QA float (src/data/float.ts). Distributions cannot be deleted, so it stays in the list for good.
 *  - QA Org A's Zakat eligibility is switched on only for the moment the distribution is recorded and is put back to
 *    its original value in `finally`. Its due-diligence status is Suspended for under a minute (TC-OP-07-010) and put
 *    back to Approved in `finally`; the last test re-reads both from a fresh page.
 *  - Settings → tax-exempt status is restored in `finally` and re-read afterwards (TC-DP-13-011).
 *  - The real partner RO-480641A1 is never selected.
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 300_000 });

const RUN = process.env.QA_RUN_ID || 'local';
const STAMP = (process.env.QA_RUN_ID || `local${Date.now()}`).replace(/\D/g, '').slice(0, 12);
const PURPOSE = `QA ${STAMP} weekly Zakat distribution test (not a real transfer)`;
const PROBE = (what: string) => `QA ${STAMP} probe ${what} (must be refused)`;
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });
const squash = (s: string) => s.replace(/\s+/g, ' ');

/** Run state (temp file: Playwright restarts the worker after a failure). */
interface State {
  orgHref?: string; eligibleBefore?: boolean; ds?: string; today?: string;
  zakatBefore?: number; zakatAfterRecord?: number; confirmCap?: string; confirmed?: boolean; restoredStatus?: string;
}
const STATE = path.join(os.tmpdir(), `barakah-org-edge-${RUN}.json`);
const load = (): State => (fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {});
const save = (patch: Partial<State>) => fs.writeFileSync(STATE, JSON.stringify({ ...load(), ...patch }));
const ser = (a: CapturedAction) => JSON.stringify({ ...a, headers: Object.fromEntries(Object.entries(a.headers).filter(([k]) => k.toLowerCase() !== 'cookie')), parts: a.parts.map(p => ({ ...p, data: p.data.toString('base64') })) });
const de = (s: string): CapturedAction => { const r = JSON.parse(s); return { ...r, parts: r.parts.map((p: { data: string }) => ({ ...p, data: Buffer.from(p.data, 'base64') })) }; };

async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page; d: DistributionsPage }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  ctx.setDefaultNavigationTimeout(60_000);
  const page = await ctx.newPage();
  const d = new DistributionsPage(page); await d.open();
  return { ctx, page, d };
}
async function orgA(page: Page, d: DistributionsPage): Promise<RecipientDetailPage> {
  let href = load().orgHref;
  if (!href) { await d.open(); href = `/admin/recipients/${await d.optionValue(d.org, DISTRIBUTION_ORG)}`; save({ orgHref: href }); }
  const r = new RecipientDetailPage(page, href); await r.open();
  await page.getByText('Zakat eligibility').first().waitFor({ timeout: 30_000 });
  return r;
}
const isEligible = async (r: RecipientDetailPage) => !/Not Zakat-eligible/.test(await r.bodyText());
async function setEligible(r: RecipientDetailPage, on: boolean, reason: string) {
  if ((await isEligible(r)) === on) return;
  await r.zakatForm.locator('input[name="reason"]').fill(reason);
  await r.zakatForm.getByRole('button', { name: on ? 'Mark Zakat-eligible' : /Mark not Zakat-eligible/ }).click();
  await r.page.waitForLoadState('load'); await r.page.waitForTimeout(1500); await r.open();
  await r.page.getByText('Zakat eligibility').first().waitFor({ timeout: 30_000 });
}
async function today(d: DistributionsPage): Promise<string> {
  return (await d.form.locator('[name="issuedOn"]').getAttribute('max')) || new Date().toISOString().slice(0, 10);
}
async function auditTop(page: Page, n = 30): Promise<string[]> {
  const a = new AuditTrailPage(page); await a.open();
  return (await a.rows().allInnerTexts()).slice(0, n).map(squash);
}
const receiptOf = async (d: DistributionsPage, ds: string) => { await d.open(); return (await d.rows()).find(r => r.id === ds)?.receipt ?? ''; };

test.describe('OP-04 / OP-07 / OP-15 Zakat eligibility, suspension and the Zakat trace (QA Org A, $0.01)', () => {
  test(...tc('TC-OP-04-016', `UI and replayed Zakat $${DISTRIBUTION_AMOUNT} refused while not eligible; allowed once marked eligible (reason) and audited`), async ({ browser }) => {
    const a = await admin(browser);
    const zakat = await a.d.available('Zakat');
    failIf(zakat < Number(DISTRIBUTION_AMOUNT), `Blocked: Zakat has $${zakat.toFixed(2)} available (QA float exhausted)`);
    const r = await orgA(a.page, a.d);
    const s0 = load();
    const eligibleBefore = s0.eligibleBefore ?? await isEligible(r);
    save({ eligibleBefore });
    expect(await r.status(), 'QA Org A approved').toBe('Approved');
    try {
      // Precondition of the case: approved org, NOT Zakat-eligible.
      await setEligible(r, false, `QA ${STAMP} precondition: not Zakat-eligible`);
      expect(await isEligible(r), 'not eligible now').toBe(false);
      if (!s0.ds) {
        // 1. UI: the form submits, the server refuses.
        await a.d.open();
        const day = await today(a.d); save({ today: day });
        await a.d.fill({ org: DISTRIBUTION_ORG, fund: 'Zakat', amount: DISTRIBUTION_AMOUNT, purpose: PROBE('zakat ui'), issuedOn: day, method: 'Bank transfer' });
        const posted = a.page.waitForResponse(x => x.request().method() === 'POST', { timeout: 30_000 }).catch(() => null);
        await a.d.submit.click(); await posted; await a.page.waitForTimeout(1500);
        const msg = squash((await a.page.locator('[role=alert], [role=status]').allInnerTexts()).join(' ')).trim();
        expect(await a.d.rowWith(PROBE('zakat ui')), 'UI: no row').toBeNull();
        expect(await a.d.available('Zakat'), 'UI: Zakat unchanged').toBeCloseTo(zakat, 2);
        // 2. Replays (the browser is bypassed): the captured Zakat request itself, and an Education request (allowed for
        //    this org) forged to the Zakat fund. No other QA org is Zakat-eligible, so an eligible org's request with a
        //    swapped organizationId cannot be built without selecting the real partner (scope note).
        await a.d.fill({ org: DISTRIBUTION_ORG, fund: 'Zakat', amount: DISTRIBUTION_AMOUNT, purpose: PROBE('zakat replay'), issuedOn: day, method: 'Bank transfer' });
        const zcap = await captureAction(a.page, a.d.path, () => a.d.submit.click());
        await a.d.open();
        await a.d.fill({ org: DISTRIBUTION_ORG, fund: 'Education', amount: DISTRIBUTION_AMOUNT, purpose: PROBE('zakat forged fund'), issuedOn: day, method: 'Bank transfer' });
        const ecap = await captureAction(a.page, a.d.path, () => a.d.submit.click());
        await a.d.open();
        const zakatId = await a.d.optionValue(a.d.fund, 'Zakat · ');
        const res = [await replay(a.ctx.request, zcap), await replay(a.ctx.request, setField(ecap, 'fundId', zakatId))];
        await a.page.waitForTimeout(1500);
        expect(await a.d.rowWith(PROBE('zakat replay')), 'replay: no row').toBeNull();
        expect(await a.d.rowWith(PROBE('zakat forged fund')), 'forged fund: no row').toBeNull();
        expect(await a.d.available('Zakat'), 'replays: Zakat unchanged').toBeCloseTo(zakat, 2);
        evidence(`not eligible: UI message "${msg}"; replays HTTP ${res.map(x => x.status()).join('/')}; Zakat $${zakat}`);
        expect.soft(msg, 'reason shown in the UI').toMatch(/Zakat/i);

        // 3. Mark eligible with a reason → the same $0.01 is allowed (the one real distribution of this spec).
        await r.open();
        expect(await r.zakatForm.locator('input[name="reason"]').evaluate(e => (e as HTMLInputElement).required), 'reason required').toBe(true);
        await setEligible(r, true, `QA ${STAMP} eligible for one $0.01 Zakat test distribution`);
        expect(await isEligible(r), 'eligible now').toBe(true);
        await a.d.open();
        save({ zakatBefore: await a.d.available('Zakat') });
        await a.d.fill({ org: DISTRIBUTION_ORG, fund: 'Zakat', amount: DISTRIBUTION_AMOUNT, purpose: PURPOSE, issuedOn: day, method: 'Bank transfer' });
        const saved = a.page.waitForResponse(x => x.request().method() === 'POST', { timeout: 30_000 });
        await a.d.submit.click(); await saved; await a.page.waitForLoadState('load');
        const row = await a.d.rowWith(PURPOSE);
        expect(row, 'recorded once eligible').toBeTruthy();
        save({ ds: row!.id, zakatAfterRecord: await a.d.available('Zakat') });
        evidence(`eligible: ${Object.values(row!).join(' | ')}`);
      }
    } finally {
      // Back to the original eligibility right away (the confirmation does not need it).
      await setEligible(await orgA(a.page, a.d), eligibleBefore, `QA ${STAMP} restore original Zakat eligibility`);
    }
    const audit = await auditTop(a.page);
    const zak = audit.filter(x => /zakat/i.test(x));
    evidence(`audit (zakat): ${zak.slice(0, 3).join(' || ').slice(0, 400)}`);
    expect(zak.length, 'eligibility changes audited').toBeGreaterThanOrEqual(2);
    expect(await isEligible(await orgA(a.page, a.d)), 'eligibility restored').toBe(eligibleBefore);
    await a.ctx.close();
  });

  test(...tc('TC-OP-07-010', 'Org A suspended for under a minute with this run\'s open Zakat distribution: UI and replayed confirm refused; Approved again'), async ({ browser }) => {
    const s = load();
    failIf(!s.ds, 'Blocked: TC-OP-04-016 did not record');
    failIf(!!s.confirmed, 'already confirmed in an earlier attempt');
    // Capture a valid confirmation while still approved (aborted: nothing is sent).
    const org = await orgPage(browser, 'A');
    const f = new OrgFundsPage(org); await f.open();
    const form = f.confirmForm(s.ds!);
    await form.locator('[name="amountReceived"]').fill(DISTRIBUTION_AMOUNT);
    await form.locator('[name="receivedOn"]').fill(s.today!);
    await form.locator('[name="note"]').fill(`QA ${STAMP} Zakat confirmation`);
    const cap = await captureAction(org, f.path, () => form.getByRole('button', { name: 'Confirm receipt' }).click());
    save({ confirmCap: ser(cap) });
    const a = await admin(browser);
    const r = await orgA(a.page, a.d);
    expect(await r.status(), 'starts Approved').toBe('Approved');
    let ui = ''; let res = 0; let sessionAlive = false;
    try {
      await r.changeStatus('Suspended', `QA ${STAMP} brief suspension: confirm-receipt probe`);
      expect(await r.status()).toBe('Suspended');
      sessionAlive = (await org.context().request.get('/organization/funds', { maxRedirects: 0 })).status() === 200;
      await f.open().catch(() => undefined);
      const offered = await f.confirmForm(s.ds!).count();
      ui = `${new URL(org.url()).pathname}; confirm form ${offered ? 'STILL OFFERED' : 'not offered'}`;
      res = (await replay(org.context().request, cap)).status();
      await org.waitForTimeout(1500);
      expect(await receiptOf(a.d, s.ds!), 'still awaiting after the replay').toBe('Awaiting confirmation');
      expect.soft(offered, 'suspended org still offered Confirm receipt').toBe(0);
    } finally {
      const now = new RecipientDetailPage(a.page, load().orgHref!); await now.open();
      if ((await now.status()) === 'Suspended') await now.changeStatus('Approved', `QA ${STAMP} restore Approved after the suspension probe`);
    }
    const fresh = await admin(browser);
    const back = await orgA(fresh.page, fresh.d);
    const status = await back.status();
    save({ restoredStatus: status });
    evidence(`suspended: session ${sessionAlive ? 'still valid' : 'ended'}; portal ${ui}; replayed confirm HTTP ${res}; status now ${status} (fresh read)`);
    expect(status, 'Approved again').toBe('Approved');
    await fresh.ctx.close(); await a.ctx.close(); await org.context().close();
  });

  test(...tc('TC-OP-15-002', `Zakat trace at $${DISTRIBUTION_AMOUNT} (doc: $100, Zakat ≥ $100): −amount once at recording, receipt confirmed, audit shows eligibility, distribution, confirmation`), async ({ browser }) => {
    const s = load();
    failIf(!s.ds, 'Blocked: TC-OP-04-016 did not record');
    const org = await orgPage(browser, 'A');
    const f = new OrgFundsPage(org); await f.open();
    if (!s.confirmed && await f.confirmForm(s.ds!).count()) {
      const form = f.confirmForm(s.ds!);
      await form.locator('[name="amountReceived"]').fill(DISTRIBUTION_AMOUNT);
      await form.locator('[name="receivedOn"]').fill(s.today!);
      await form.locator('[name="note"]').fill(`QA ${STAMP} Zakat confirmation`);
      const posted = org.waitForResponse(x => x.request().method() === 'POST', { timeout: 30_000 });
      await form.getByRole('button', { name: 'Confirm receipt' }).click(); await posted;
      save({ confirmed: true });
    }
    const a = await admin(browser);
    const receipt = await receiptOf(a.d, s.ds!);
    await a.d.open();
    const zakatNow = await a.d.available('Zakat');
    const audit = await auditTop(a.page, 40);
    evidence(`Zakat ${s.zakatBefore} → ${s.zakatAfterRecord} (recorded) → ${zakatNow} (confirmed); receipt "${receipt}"`);
    expect(receipt).toMatch(new RegExp(`^Confirmed \\$${DISTRIBUTION_AMOUNT.replace('.', '\\.')} on `));
    expect(s.zakatAfterRecord! - s.zakatBefore!, 'debited once at recording').toBeCloseTo(-Number(DISTRIBUTION_AMOUNT), 2);
    expect(zakatNow, 'no second debit at confirmation').toBeCloseTo(s.zakatAfterRecord!, 2);
    const has = (re: RegExp) => audit.some(x => re.test(x));
    evidence(`audit: eligibility ${has(/zakat/i)}, distribution ${has(/Distribution issued/i)}, confirmation ${has(/confirmed receipt of funds/i)}`);
    expect.soft(has(/zakat/i), 'eligibility change in the audit').toBe(true);
    expect(has(/Distribution issued/i), 'distribution in the audit').toBe(true);
    expect(has(/confirmed receipt of funds/i), 'confirmation in the audit').toBe(true);
    // Final state of everything this describe changed, from a fresh page.
    const r = await orgA(a.page, a.d);
    const status = await r.status(); const eligible = await isEligible(r);
    evidence(`QA Org A now ${status}, Zakat-eligible ${eligible} (original ${s.eligibleBefore})`);
    expect(status, 'QA Org A Approved').toBe('Approved');
    expect(eligible, 'original Zakat eligibility').toBe(s.eligibleBefore);
    await a.ctx.close(); await org.context().close();
  });
});

test.describe('DP-13 Settings → donor portal (restored)', () => {
  async function orgForm(page: Page) {
    const s = new SettingsPage(page); await s.open();
    const f = page.locator('main form', { has: page.getByRole('button', { name: 'Save organization' }) });
    return { f, tax: f.locator('[name="taxExemptStatus"]') };
  }
  async function saveTax(page: Page, value: string) {
    const o = await orgForm(page);
    await o.tax.selectOption(value);
    await o.f.getByRole('button', { name: 'Save organization' }).click();
    await page.waitForLoadState('load'); await page.waitForTimeout(1500);
  }
  async function portalText(page: Page) {
    const out: Record<string, string> = {};
    for (const p of ['/portal', '/portal/documents']) {
      await page.goto(`${p}?qa=${Date.now()}`); await page.waitForLoadState('load');
      out[p] = squash(await page.locator('body').innerText());
    }
    const view = page.locator('main a', { hasText: /view \/ print/i }).first();
    if (await view.count()) { await view.click(); await page.waitForLoadState('load'); out.receipt = squash(await page.locator('body').innerText()); }
    return out;
  }

  test(...tc('TC-DP-13-011', 'Settings tax status pending → approved → original: donor home, Tax documents and a receipt view; audit'), async ({ browser }) => {
    failIf(!fs.existsSync(DONOR_STATE), 'Blocked: QA donor not signed in');
    const a = await admin(browser);
    const donor = await browser.newContext({ storageState: DONOR_STATE, baseURL: env.BASE_URL });
    const d = await donor.newPage();
    await d.goto('/portal');
    failIf(new URL(d.url()).pathname.startsWith('/portal/login'), 'Blocked: QA donor session expired');
    const o = await orgForm(a.page);
    const before = await o.tax.inputValue();
    const approved = (await o.tax.locator('option', { hasText: 'approved' }).getAttribute('value'))!;
    failIf(before === approved, 'already approved: the pending → approved change cannot be shown');
    const pending = await portalText(d);
    let after: Record<string, string> = {};
    try {
      await saveTax(a.page, approved);
      after = await portalText(d);
    } finally {
      await saveTax(a.page, before);
    }
    const restoredValue = await (await orgForm(a.page)).tax.inputValue();
    const restored = await portalText(d);
    const pend = /pending/i;
    evidence(`home: pending ${pend.test(pending['/portal'])} → ${pend.test(after['/portal'] ?? '')} → ${pend.test(restored['/portal'])}; documents: ${pend.test(pending['/portal/documents'])} → ${pend.test(after['/portal/documents'] ?? '')} → ${pend.test(restored['/portal/documents'])}; receipt view ${pending.receipt ? 'checked' : 'none'}; setting restored to "${restoredValue}"`);
    expect(restoredValue, 'setting restored').toBe(before);
    expect(pending['/portal'], 'starts with the pending disclosure').toMatch(/application is pending|has applied/i);
    expect.soft(after['/portal'], 'home: pending wording gone').not.toMatch(/application is pending|has applied for recognition/i);
    expect.soft(after['/portal/documents'], 'documents: pending wording gone').not.toMatch(/application is pending/i);
    if (pending.receipt) expect.soft(after.receipt, 'receipt: pending wording gone').not.toMatch(/application is pending|pending/i);
    expect(restored['/portal'], 'home: pending wording back').toMatch(/application is pending|has applied/i);
    expect(restored['/portal/documents'], 'documents: pending wording back').toMatch(/application is pending/i);
    const audit = (await auditTop(a.page, 15)).filter(x => /setting|organization profile|tax/i.test(x));
    evidence(`audit: ${audit.slice(0, 2).join(' || ').slice(0, 300)}`);
    expect.soft(audit.length, 'both changes audited').toBeGreaterThanOrEqual(2);
    await donor.close(); await a.ctx.close();
  });
});

/* ---------- Device proxies that write (weekly): touch reorder of the public menu, Stripe Checkout on phone engines ---------- */

/** Site Content order (handles are "Drag to reorder <Page>"). */
async function menuOrder(page: Page): Promise<string[]> {
  await page.goto('/admin/content'); await page.waitForLoadState('load');
  await page.locator('main [aria-roledescription="sortable"]').first().waitFor({ timeout: 30_000 });
  // Keys pressed before the list is interactive are ignored: without this wait the order was never restored (2026-12-16).
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  return page.locator('main [aria-roledescription="sortable"]').evaluateAll(hs => hs.map(h => (h.getAttribute('aria-label') || '').replace('Drag to reorder ', '')));
}
const menuHandle = (page: Page, label: string) => page.getByRole('button', { name: `Drag to reorder ${label}`, exact: true });
/** Keyboard move, one slot per lift (several arrows in one lift land unpredictably: see admin-site-content.spec.ts). */
async function keyboardMoveTo(page: Page, label: string, index: number) {
  for (let guard = 0; guard < 20; guard++) {
    const now = await menuOrder(page);
    const from = now.indexOf(label);
    if (from === index || from < 0) return;
    await menuHandle(page, label).focus();
    await page.keyboard.press('Space'); await page.waitForTimeout(400);
    await page.keyboard.press(index < from ? 'ArrowUp' : 'ArrowDown'); await page.waitForTimeout(400);
    await page.keyboard.press('Space'); await page.waitForTimeout(2500);
  }
  throw new Error(`could not move ${label} to ${index}`);
}

test.describe('AP-21 / BS-11 Device proxies that write (restored / unpaid)', () => {
  test(...tc('TC-AP-21-007', 'iPad-sized Chromium with touch: Contact dragged one slot up by touch events on its handle; order restored by keyboard in finally'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL, viewport: { width: 1024, height: 1366 }, hasTouch: true, isMobile: false });
    ctx.setDefaultNavigationTimeout(60_000);
    const page = await ctx.newPage();
    const original = await menuOrder(page);
    const from = original.indexOf('Contact');
    failIf(from < 1, `Contact is at position ${from}: nothing above it to swap with`);
    const above = original[from - 1];
    let after: string[] = [];
    try {
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined); // the list re-renders once after load
      await menuHandle(page, 'Contact').scrollIntoViewIfNeeded();
      const a = (await menuHandle(page, 'Contact').boundingBox())!;
      const b = (await menuHandle(page, above).boundingBox())!;
      const touchAction = await menuHandle(page, 'Contact').evaluate(h => getComputedStyle(h).touchAction);
      evidence(`handle touch-action: ${touchAction}`);
      const cdp = await ctx.newCDPSession(page);
      const x = a.x + a.width / 2; const y0 = a.y + a.height / 2; const y1 = b.y + b.height / 2 - 4;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
      await page.waitForTimeout(350); // covers a press-and-hold activation delay
      for (let i = 1; i <= 12; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 + ((y1 - y0) * i) / 12 }] });
        await page.waitForTimeout(40);
      }
      await page.waitForTimeout(300);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(3000);
      after = await menuOrder(page);
      evidence(`touch drag: "${above}, Contact" → ${after.slice(Math.max(0, from - 1), from + 1).join(', ')} (full order ${after.join(' / ')})`);
      expect(after.indexOf('Contact'), 'touch drag moved Contact up one slot (and it persisted after a reload)').toBe(from - 1);
    } finally {
      // Restore from a desktop context: the keyboard sensor did not move items inside the touch context (2026-12-09).
      await ctx.close();
      const desk = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL, viewport: { width: 1280, height: 900 } });
      const dp = await desk.newPage();
      try {
        // Move the dragged item back (lifting its neighbour with the keyboard did not move it: 2026-12-09).
        await keyboardMoveTo(dp, 'Contact', original.indexOf('Contact'));
        const restored = await menuOrder(dp);
        evidence(`order restored: ${JSON.stringify(restored) === JSON.stringify(original)}`);
        expect(restored, 'menu order restored').toEqual(original);
      } finally { await desk.close(); }
    }
  });

  test(...tc('TC-BS-11-005', 'WebKit iPhone 13 and Chromium Pixel 7 emulation: /donate $1 → Stripe Checkout (test mode) in the same tab, fits the screen, wallet buttons recorded; never paid (2 unpaid sessions, QA alias)'), async () => {
    const { webkit, chromium, devices } = await import('@playwright/test');
    const { openCheckout } = await import('../../src/pages/public/StripeCheckout');
    const report: string[] = [];
    for (const [label, engine, device] of [['iPhone 13 / WebKit', webkit, devices['iPhone 13']], ['Pixel 7 / Chromium', chromium, devices['Pixel 7']]] as const) {
      const b = await engine.launch();
      try {
        const ctx = await b.newContext({ ...device, baseURL: env.BASE_URL });
        const page = await ctx.newPage();
        const pagesBefore = ctx.pages().length;
        const s = await openCheckout(page, { cause: 'Education', amount: '1', name: 'QA Weekly Mobile Checkout', email: env.ORG_EMAIL.replace(/\+[^@]*@/, '+checkout@') });
        const sameTab = ctx.pages().length === pagesBefore && /checkout\.stripe\.com/.test(page.url());
        const fit = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
        const body = await s.summaryText();
        const wallets = ['Apple Pay', 'Google Pay', 'Link'].filter(w => body.includes(w));
        const back = await s.cancelUrl();
        evidence(`${label}: test mode ${s.isTestMode()}, same tab ${sameTab}, width ${fit.sw}/${fit.w}, amount ${await s.amount()}, wallets [${wallets.join(', ') || 'none shown'}], back link ${back ? new URL(back).pathname : '-'}`);
        if (!s.isTestMode()) report.push(`${label}: not a test-mode session`);
        if (!sameTab) report.push(`${label}: Checkout not in the same tab`);
        if (fit.sw > fit.w + 1) report.push(`${label}: Checkout ${fit.sw}px wide on a ${fit.w}px screen`);
        if (await s.amount() !== '$1.00') report.push(`${label}: amount ${await s.amount()}`);
        await ctx.close();
      } finally { await b.close(); }
    }
    expect(report, 'mobile Checkout problems').toEqual([]);
  });
});

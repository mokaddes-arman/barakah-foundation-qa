import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Browser, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { openCheckout, type CheckoutOptions, type StripeCheckout } from '../../src/pages/public/StripeCheckout';
import {
  AdminPage, DonationsPage, RefundForm, donationDetail, fundBalances, money, reconciliationRow, type DonationDetail,
} from '../../src/pages/admin/AdminPages';
import { captureAction, replay, setField } from '../../src/utils/multipart';

/**
 * WEEKLY, Stripe SANDBOX payments (owner decision 2026-12-03): pays real site-created Checkout sessions with Stripe
 * TEST cards through the hosted form, then checks the result on the site only (ledger, gift detail, funds, overview,
 * audit). No Stripe API key is used here. $1 gifts on the automation alias +pay@; global teardown full-refunds every
 * confirmed +pay@ gift and cancels the run's test subscription. If Stripe hides its form from automation, the tests fail
 * with "not bypassed" instead of working around it.
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 240_000 });

const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });
const STAMP = (process.env.QA_RUN_ID || 'local').replace(/\D/g, '').slice(0, 12);
const EMAIL = () => env.ORG_EMAIL.replace(/\+[^@]*@/, '+pay@');
const CARD = { ok: '4242424242424242', decline: '4000000000000002', funds: '4000000000009995', expired: '4000000000000069', threeDs: '4000002500003155' };
const PAID = /^(Sent|Completed|Confirmed|Paid|Succeeded|Settled)$/i;
/**
 * Gifts paid in this file, shared by later tests. Kept in a per-run temp file because Playwright restarts the worker
 * after a failed test (module state would be lost). No session cookie is stored.
 */
const STATE = path.join(os.tmpdir(), `barakah-payments-${process.env.QA_RUN_ID || 'local'}.json`);
const gifts: Record<string, string> = new Proxy(fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {}, {
  set(t, k, v) { t[k as string] = v; fs.writeFileSync(STATE, JSON.stringify(t)); return true; },
});
/** A recorded paid gift for the refund cases: the one-time Education gift, else the first monthly payment. */
const refundable = () => gifts.education || gifts.monthly;

async function adminPage(browser: Browser): Promise<{ page: Page; close: () => Promise<void> }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  return { page: await ctx.newPage(), close: () => ctx.close() };
}
/** Opens Checkout, records the DN-… of the session (from the success/cancel links the site gave Stripe). */
async function checkout(page: Page, o: Omit<CheckoutOptions, 'email'>): Promise<{ c: StripeCheckout; dn: () => string }> {
  let dn = '';
  page.on('request', r => { dn ||= r.url().match(/[?&]donation=(DN-\w+)/)?.[1] ?? ''; });
  const c = await openCheckout(page, { name: 'QA Weekly Pay', ...o, email: EMAIL() });
  dn ||= (await c.cancelUrl())?.match(/[?&]donation=(DN-\w+)/)?.[1] ?? '';
  expect(dn, 'DN-… reference in the Checkout back link').toMatch(/^DN-/);
  return { c, dn: () => dn };
}
/** Pays and waits until Stripe hands the browser back to the site. */
async function pay(page: Page, o: Omit<CheckoutOptions, 'email'>, card = CARD.ok): Promise<{ dn: string; landed: string }> {
  const { c, dn } = await checkout(page, o);
  await c.payWithCard(card);
  await page.waitForURL(u => !/checkout\.stripe\.com/.test(u.href), { timeout: 90_000 });
  await page.waitForLoadState('load');
  return { dn: dn(), landed: page.url() };
}
/** Polls the gift until the webhook has settled it (or `ms` passes). */
async function settled(page: Page, dn: string, ms = 120_000): Promise<DonationDetail | null> {
  const end = Date.now() + ms;
  let d: DonationDetail | null = null;
  while (Date.now() < end) {
    d = await donationDetail(page, dn);
    if (d && d.credited > 0) return d;
    await page.waitForTimeout(5000);
  }
  return d;
}
const gross = async (page: Page) => {
  const o = new AdminPage(page, '/admin'); await o.open();
  return money((await o.bodyText()).match(/Gross gifts this month (\$[\d,.]+)/)?.[1]);
};

test.describe('BS-05 / AP-04 / AP-05 Sandbox payments with Stripe test cards', () => {
  test(...tc('TC-BS-05-021', '$1 Education, card 4242 through the hosted form'), async ({ page, browser }) => {
    const a = await adminPage(browser);
    test.setTimeout(360_000);
    const before = { funds: await fundBalances(a.page), gross: await gross(a.page) };
    const { dn, landed } = await pay(page, { cause: 'Education', amount: '1', frequency: 'One-Time' });
    evidence(`${dn} paid; landed on ${landed.replace(/session_id=[^&]+/, 'session_id=…')}`);
    const d = await settled(a.page, dn, 180_000);
    if (d && d.credited > 0) { gifts.education = dn; gifts.educationBefore = JSON.stringify(before); }
    expect.soft(gifts.education ?? `${dn} still Pending`, 'paid gift recorded by the webhook within 3 min (NOTES O40)').toBe(dn);
    // Expected: a thank-you / confirmation page on the site, no error.
    const body = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    expect(body, 'no error after paying').not.toMatch(/something went wrong|error 500|payment failed/i);
    expect(body, 'thank-you / confirmation shown to the donor after paying').toMatch(/thank you|thanks for|confirmation|received your (gift|donation)|DN-\w+/i);
    await a.close();
  });

  test(...tc('TC-BS-05-022', 'ledger row of the paid $1 Education gift'), async ({ browser }) => {
    test.skip(!gifts.education, 'Blocked: the paid one-time gift was not recorded (TC-BS-05-021, NOTES O40)');
    const a = await adminPage(browser);
    const row = await new DonationsPage(a.page).row(gifts.education);
    const d = await donationDetail(a.page, gifts.education);
    evidence(`row: ${row && [row.gross, row.fund, row.status, row.receipt].join(' | ')}; detail: ${d?.frequency}, ${d?.email.replace(/^[^+]*/, '<u>')}`);
    expect(row?.gross).toBe('$1.00');
    expect(row?.fund).toBe('Education');
    expect(d?.frequency).toMatch(/one.?time/i);
    expect(d?.email.toLowerCase()).toBe(EMAIL().toLowerCase());
    expect(row?.status, 'payment status confirmed').toMatch(PAID);
    await a.close();
  });

  test(...tc('TC-AP-04-002', 'the paid $1 Education gift (doc: $25)'), async ({ browser }) => {
    test.skip(!gifts.education, 'Blocked: the paid one-time gift was not recorded (TC-BS-05-021, NOTES O40)');
    const a = await adminPage(browser);
    const row = await new DonationsPage(a.page).row(gifts.education);
    const d = await donationDetail(a.page, gifts.education);
    evidence(`Payment status "${row?.status}", Receipt "${row?.receipt}", detail status "${d?.status}"`);
    expect(row?.receipt, 'receipt number').toMatch(/RC-DN-\w+/);
    expect(d?.events, 'payment event recorded').toMatch(/payment\.succeeded credited \$1\.00/);
    // Payment status must be a payment state, separate from the receipt acknowledgment state.
    expect.soft(row?.status, 'Payment status column shows a payment state (completed/confirmed), not the receipt state')
      .toMatch(/Completed|Confirmed|Paid|Succeeded|Settled/i);
    await a.close();
  });

  test(...tc('TC-BS-05-023', 'Education balance, verified activity and reconciliation after the $1 gift'), async ({ browser }) => {
    test.skip(!gifts.education, 'Blocked: the paid one-time gift was not recorded (TC-BS-05-021, NOTES O40)');
    const a = await adminPage(browser);
    const before = JSON.parse(gifts.educationBefore ?? '{}').funds as Record<string, number> | undefined;
    const d = (await donationDetail(a.page, gifts.education))!;
    const now = await fundBalances(a.page);
    const activity = (await a.page.locator('main').innerText()).replace(/\s+/g, ' ');
    evidence(`Education ${before?.Education} → ${now.Education}; credited ${d.credited}, fee ${d.fee}, subsidy ${d.subsidy}`);
    expect(d.credited, 'credited = gross − processor fee + subsidy').toBeCloseTo(d.gross - d.fee + d.subsidy, 2);
    if (before) expect(now.Education - before.Education, 'Education balance moved by the credited amount').toBeCloseTo(d.credited, 2);
    expect(activity, 'one verified credit row for the gift').toMatch(new RegExp(`Education Donation credit ${gifts.education} \\$${d.credited.toFixed(2)}`));
    const rec = await reconciliationRow(a.page, 'Education');
    evidence(`reconciliation Education: ${rec.join(' | ')}`);
    expect(rec.length, 'Education reconciliation row').toBeGreaterThan(0);
    expect(money(rec[rec.length - 1]), 'Discrepancy').toBe(0);
    await a.close();
  });

  test(...tc('TC-AP-05-002', 'Education +credited, other funds unchanged (site credits non-Zakat gifts net of the processor fee)'), async ({ browser }) => {
    test.skip(!gifts.education, 'Blocked: the paid one-time gift was not recorded (TC-BS-05-021, NOTES O40)');
    const a = await adminPage(browser);
    const before = JSON.parse(gifts.educationBefore ?? '{}').funds as Record<string, number>;
    const now = await fundBalances(a.page);
    const changed = Object.keys(now).filter(k => k !== 'Education' && k !== 'Zakat' && Math.abs((now[k] ?? 0) - (before[k] ?? 0)) > 0.001);
    expect(changed, 'other funds moved').toEqual([]);
    await a.close();
  });

  test(...tc('TC-BS-05-025', 'Overview gross +$1.00 while the fund gets the net credit'), async ({ browser }) => {
    test.skip(!gifts.education, 'Blocked: the paid one-time gift was not recorded (TC-BS-05-021, NOTES O40)');
    const a = await adminPage(browser);
    const before = JSON.parse(gifts.educationBefore ?? '{}').gross as number;
    const now = await gross(a.page);
    const d = (await donationDetail(a.page, gifts.education))!;
    evidence(`gross ${before} → ${now}; Education credited ${d.credited} (fee ${d.fee})`);
    expect(now - before, 'Overview counts the gross amount').toBeCloseTo(1, 2);
    expect(d.fee, 'processor fee recorded').toBeGreaterThan(0);
    await a.close();
  });

  test(...tc('TC-BS-05-024', '$1 Zakat: fund +$1.00 exactly, fee recorded separately'), async ({ page, browser }) => {
    const a = await adminPage(browser);
    const before = await fundBalances(a.page);
    const { dn } = await pay(page, { cause: 'Zakat', amount: '1', frequency: 'One-Time' });
    gifts.zakat = dn;
    const d = await settled(a.page, dn);
    const now = await fundBalances(a.page);
    evidence(`${dn}: credited ${d?.credited}, fee ${d?.fee}, subsidy ${d?.subsidy}; Zakat ${before.Zakat} → ${now.Zakat}`);
    expect(d?.credited ?? 0, `paid Zakat gift ${dn} recorded by the webhook (NOTES O40)`).toBeGreaterThan(0);
    expect(d?.credited, 'Zakat credited 100%').toBeCloseTo(1, 2);
    expect(now.Zakat - before.Zakat, 'Zakat fund +$1.00').toBeCloseTo(1, 2);
    expect(d?.fee ?? 0, 'processor fee recorded').toBeGreaterThan(0);
    expect(d?.subsidy, 'fee covered by the (non-Zakat) subsidy').toBeCloseTo(d?.fee ?? -1, 2);
    await a.close();
  });

  test(...tc('TC-AP-05-003', 'Zakat accounting detail after the $1 Zakat gift'), async ({ browser }) => {
    test.skip(!gifts.zakat, 'Blocked: TC-BS-05-024 did not pay');
    const a = await adminPage(browser);
    await fundBalances(a.page);
    const t = (await a.page.locator('main').innerText()).replace(/\s+/g, ' ');
    const detail = t.slice(t.indexOf('Zakat accounting detail'), t.indexOf('Verified fund activity'));
    evidence(detail.slice(0, 400));
    expect(detail, 'latest Zakat gift shown with its fee breakdown').not.toMatch(/No completed Zakat gifts yet/);
    expect(detail).toMatch(/\$1\.00/);
    await a.close();
  });

  for (const [id, card, re] of [
    ['TC-BS-05-030', CARD.decline, /declined/i],
    ['TC-BS-05-031', CARD.funds, /insufficient|declined/i],
    ['TC-BS-05-032', CARD.expired, /expired/i],
  ] as const) {
    test(...tc(id, 'Stripe test card on the hosted form; ledger stays unpaid'), async ({ page, browser }) => {
      const { c, dn } = await checkout(page, { cause: 'Education', amount: '1' });
      await c.payWithCard(card);
      const msg = await c.paymentError();
      evidence(`${dn()}: "${msg}"`);
      expect(msg, 'decline message').toMatch(re);
      expect(page.url(), 'still on Checkout (user can retry)').toMatch(/checkout\.stripe\.com/);
      const a = await adminPage(browser);
      await a.page.waitForTimeout(15_000); // give a (wrong) webhook time to arrive
      const row = await new DonationsPage(a.page).row(dn());
      expect(row?.status ?? 'no row', 'not confirmed').toMatch(/Pending/i);
      const f = new RefundForm(a.page); await f.open();
      expect((await f.options()).map(o => o.label.split(' ')[0]), 'not refundable').not.toContain(dn());
      await a.close();
    });
  }

  test(...tc('TC-BS-05-033', 'card 4000 0025 0000 3155: Fail auth → unpaid; Complete auth → paid'), async ({ page, browser }) => {
    const first = await checkout(page, { cause: 'Education', amount: '1' });
    await first.c.payWithCard(CARD.threeDs);
    expect(await first.c.answer3ds('Fail'), '3-D Secure challenge shown').toBe(true);
    const msg = await first.c.paymentError();
    evidence(`fail: ${first.dn()} "${msg}"`);
    expect(msg).toMatch(/unable to authenticate|authentication/i);
    const ctx = await browser.newContext({ baseURL: env.BASE_URL });
    const p2 = await ctx.newPage();
    const second = await checkout(p2, { cause: 'Education', amount: '1' });
    await second.c.payWithCard(CARD.threeDs);
    expect(await second.c.answer3ds('Complete')).toBe(true);
    await p2.waitForURL(u => !/checkout\.stripe\.com/.test(u.href), { timeout: 90_000 });
    gifts.threeDs = second.dn();
    const a = await adminPage(browser);
    const d = await settled(a.page, second.dn());
    const failed = await new DonationsPage(a.page).row(first.dn());
    evidence(`complete: ${second.dn()} credited ${d?.credited}; failed attempt row: ${failed?.status}`);
    expect(d?.credited ?? 0, 'authenticated payment settled').toBeGreaterThan(0);
    expect(failed?.status ?? 'no row', 'failed authentication not confirmed').toMatch(/Pending/i);
    await a.close(); await ctx.close();
  });

  test(...tc('TC-BS-05-026', 'Monthly $1 paid with 4242; ledger shows a monthly gift (teardown cancels the test subscription)'), async ({ page, browser }) => {
    const { dn } = await pay(page, { cause: 'General', amount: '1', frequency: 'Monthly' });
    gifts.monthly = dn;
    const a = await adminPage(browser);
    const d = await settled(a.page, dn);
    evidence(`${dn}: frequency "${d?.frequency}", credited ${d?.credited}, status ${d?.status}`);
    expect(d?.credited ?? 0, 'first monthly payment settled').toBeGreaterThan(0);
    expect(d?.frequency).toMatch(/month/i);
    await a.close();
  });

  test(...tc('TC-AP-02-002', 'Overview gross = confirmed gifts this month, after this run\'s paid and declined gifts'), async ({ browser }) => {
    const a = await adminPage(browser);
    const rows = await new DonationsPage(a.page).allRows();
    const month = new Date().toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
    const year = String(new Date().getUTCFullYear());
    const confirmed = rows.filter(r => PAID.test(r.status) && r.date.startsWith(month) && r.date.endsWith(year));
    const shown = await gross(a.page);
    evidence(`Overview $${shown.toFixed(2)}; confirmed rows this month ${confirmed.length} = $${confirmed.reduce((t, r) => t + money(r.gross), 0).toFixed(2)}`);
    expect(shown).toBeCloseTo(confirmed.reduce((t, r) => t + money(r.gross), 0), 2);
    await a.close();
  });

  test(...tc('TC-AP-04-009', 'a Pending gift is not listed, and a replayed refund of it is refused'), async ({ browser }) => {
    test.skip(!refundable(), 'Blocked: no recorded paid gift to build a real refund request from');
    const a = await adminPage(browser);
    const pending = (await new DonationsPage(a.page).allRows(2)).find(r => /Pending/.test(r.status));
    test.skip(!pending, 'Not applicable: no Pending gift');
    const pd = (await donationDetail(a.page, pending!.id))!;
    const pendingUuid = pd.href.split('/').pop()!;
    const f = new RefundForm(a.page); await f.open();
    expect((await f.options()).map(o => o.label.split(' ')[0]), 'pending gift not offered').not.toContain(pending!.id);
    await f.fill(refundable(), `QA ${STAMP} probe (aborted)`);
    const cap = await captureAction(a.page, '/admin/donations', () => f.submit.click());
    const res = await replay(a.page.request, setField(cap, 'donationId', pendingUuid));
    const body = await res.text();
    const after = await donationDetail(a.page, pending!.id);
    evidence(`${pending!.id}: HTTP ${res.status()}, refunds "${after?.refunds.slice(0, 60)}"`);
    expect(after?.refunds, 'no refund row on the pending gift').toMatch(/No refund rows/);
    expect(body).not.toMatch(/Refund (issued|created)/i);
    await a.close();
  });

  test(...tc('TC-AP-04-008', 'full refund of this run’s recorded $1 gift through the ledger form'), async ({ browser }) => {
    test.skip(!refundable(), 'Blocked: no recorded paid gift (NOTES O40)');
    const a = await adminPage(browser);
    const before = await fundBalances(a.page);
    const d0 = (await donationDetail(a.page, refundable()))!;
    const f = new RefundForm(a.page); await f.open();
    const label = (await f.options()).find(o => o.label.startsWith(refundable() + ' '))?.label;
    evidence(`listed as "${label}" (gross $${d0.gross.toFixed(2)}, credited $${d0.credited.toFixed(2)})`);
    await f.fill(refundable(), `QA ${STAMP} weekly refund test`);
    // Keep a copy of the real request for the double-refund case.
    const cap = await captureAction(a.page, '/admin/donations', () => f.submit.click());
    gifts.refundRequest = JSON.stringify({ ...cap, headers: Object.fromEntries(Object.entries(cap.headers).filter(([k]) => k.toLowerCase() !== 'cookie')), parts: cap.parts.map(p => ({ ...p, data: p.data.toString('base64') })) });
    const res = await replay(a.page.request, cap);
    expect(res.status(), 'refund request accepted').toBeLessThan(400);
    let d = d0;
    for (let i = 0; i < 12; i++) { await a.page.waitForTimeout(5000); d = (await donationDetail(a.page, refundable()))!; if (!/No refund rows/.test(d.refunds) && !PAID.test(d.status)) break; }
    const now = await fundBalances(a.page);
    evidence(`status ${d.status}; refunds: ${d.refunds.slice(0, 160)}; ${d0.fund} ${before[d0.fund]} → ${now[d0.fund]}`);
    expect(d.refunds, 'refund row').not.toMatch(/No refund rows/);
    expect(d.status, 'gift refunded').toMatch(/refund/i);
    expect(now[d0.fund] - before[d0.fund], `${d0.fund} debited by the credited amount`).toBeCloseTo(-d0.credited, 2);
    expect.soft(d.refunds, 'full refund returns the gross $1.00 to the donor').toMatch(/\$1\.00/);
    await fundBalances(a.page);
    expect((await a.page.locator('main').innerText()).replace(/\s+/g, ' '), 'debit row in verified activity').toMatch(new RegExp(`${refundable()}`));
    await a.close();
  });

  test(...tc('TC-AP-04-010', 'the real refund request replayed twice at once after the refund'), async ({ browser }) => {
    test.skip(!gifts.refundRequest, 'Blocked: TC-AP-04-008 did not refund');
    const a = await adminPage(browser);
    const raw = JSON.parse(gifts.refundRequest);
    const cap = { ...raw, parts: raw.parts.map((p: { data: string }) => ({ ...p, data: Buffer.from(p.data, 'base64') })) };
    const before = await fundBalances(a.page);
    await Promise.all([replay(a.page.request, cap), replay(a.page.request, cap)]);
    await a.page.waitForTimeout(10_000);
    const d = (await donationDetail(a.page, refundable()))!;
    const now = await fundBalances(a.page);
    const refundRows = (d.refunds.match(/\$\d+\.\d{2}/g) ?? []).length;
    evidence(`refunds section: ${d.refunds.slice(0, 200)}; ${d.fund} ${before[d.fund]} → ${now[d.fund]}`);
    expect(now[d.fund], 'no second debit').toBeCloseTo(before[d.fund], 2);
    expect(refundRows, 'one refund row').toBeLessThanOrEqual(2); // amount may be listed as requested + refunded
    await a.close();
  });

  test(...tc('TC-AP-12-003', 'refund half: the run\'s refund appears in the Audit Trail'), async ({ browser }) => {
    test.skip(!gifts.refundRequest, 'Blocked: TC-AP-04-008 did not refund');
    const a = await adminPage(browser);
    const uuid = (await donationDetail(a.page, refundable()))?.href.split('/').pop() ?? '-';
    const audit = new AdminPage(a.page, '/admin/audit'); await audit.open();
    const t = (await audit.bodyText()).slice(0, 8000);
    const entry = t.match(new RegExp(`[^.]{0,120}refund[^.]{0,80}${uuid}`, 'i'))?.[0] ?? '';
    evidence(entry ? `audit: ${entry.slice(-160)}` : 'no refund entry for the gift');
    expect(entry, `refund audited with user and the gift record (${uuid})`).toMatch(/Super Admin|admin/i);
    await a.close();
  });

  test(...tc('TC-AP-18-010', 'chain for this run’s recorded $1 gift: ledger, balance, verified activity, audit (portal half needs a verified donor)'), async ({ browser }) => {
    test.skip(!gifts.refundRequest, 'Blocked: TC-AP-04-008 did not refund');
    const a = await adminPage(browser);
    const row = await new DonationsPage(a.page).row(refundable());
    evidence(`ledger: ${row?.status} | ${row?.receipt}`);
    expect(row?.status, 'ledger shows refunded').toMatch(/refund/i);
    await a.close();
  });
});

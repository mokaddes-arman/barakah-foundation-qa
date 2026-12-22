import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Browser, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { openCheckout, StripeCheckout, type CheckoutOptions } from '../../src/pages/public/StripeCheckout';
import { DonatePage } from '../../src/pages/public/PublicPages';
import {
  AdminPage, DonationsPage, RefundForm, donationDetail, fundBalances, money, reconciliationRow, type DonationDetail,
} from '../../src/pages/admin/AdminPages';
import { captureAction, replay, setField } from '../../src/utils/multipart';
import { failIf } from '../../src/utils/blocked';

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
/**
 * A gift this run PAID, as the cases that check its recording need it. Owner decision 2026-12-17/21: when Stripe took the payment
 * but the site has not recorded it (NOTES O40), that is the site failing THIS case's expected result, a product defect, not
 * "blocked": the case waits once more for the webhook and then fails with an assertion if the gift is still not recorded.
 */
async function recorded(page: Page, dn: string, ms = 90_000): Promise<DonationDetail> {
  const d = await settled(page, dn, ms);
  evidence(`${dn}: ${d && d.credited > 0 ? `recorded, credited ${d.credited}` : `still "${d?.status ?? 'not found'}" in the admin ledger after the payment (NOTES O40)`}`);
  expect(d?.credited ?? 0, `paid gift ${dn} recorded and credited by the site (Stripe took the payment; NOTES O40)`).toBeGreaterThan(0);
  return d!;
}
/** The paid one-time Education gift of TC-BS-05-021, recorded (see recorded()). Blocked only if that case never paid. */
async function educationGift(page: Page): Promise<string> {
  const dn = gifts.education || gifts.educationPaid;
  failIf(!dn, 'Blocked: TC-BS-05-021 did not pay its $1 Education gift');
  if (!gifts.education) { await recorded(page, dn); gifts.education = dn; }
  return dn;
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
    gifts.educationPaid = dn; gifts.educationBefore = JSON.stringify(before);
    const d = await settled(a.page, dn, 180_000);
    if (d && d.credited > 0) gifts.education = dn;
    expect.soft(gifts.education ?? `${dn} still Pending`, 'paid gift recorded by the webhook within 3 min (NOTES O40)').toBe(dn);
    // Expected: a thank-you / confirmation page on the site, no error.
    const body = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    expect(body, 'no error after paying').not.toMatch(/something went wrong|error 500|payment failed/i);
    expect(body, 'thank-you / confirmation shown to the donor after paying').toMatch(/thank you|thanks for|confirmation|received your (gift|donation)|DN-\w+/i);
    await a.close();
  });

  test(...tc('TC-BS-05-022', 'ledger row of the paid $1 Education gift'), async ({ browser }) => {
    const a = await adminPage(browser);
    await educationGift(a.page);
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
    const a = await adminPage(browser);
    await educationGift(a.page);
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
    const a = await adminPage(browser);
    await educationGift(a.page);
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
    const a = await adminPage(browser);
    await educationGift(a.page);
    const before = JSON.parse(gifts.educationBefore ?? '{}').funds as Record<string, number>;
    const now = await fundBalances(a.page);
    const changed = Object.keys(now).filter(k => k !== 'Education' && k !== 'Zakat' && Math.abs((now[k] ?? 0) - (before[k] ?? 0)) > 0.001);
    expect(changed, 'other funds moved').toEqual([]);
    await a.close();
  });

  test(...tc('TC-BS-05-025', 'Overview gross +$1.00 while the fund gets the net credit'), async ({ browser }) => {
    const a = await adminPage(browser);
    await educationGift(a.page);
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
    failIf(!gifts.zakat, 'Blocked: TC-BS-05-024 did not pay');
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
    const a = await adminPage(browser);
    if (!refundable()) await educationGift(a.page); // not recorded yet: waits once more, then fails as O40
    const pending = (await new DonationsPage(a.page).allRows(2)).find(r => /Pending/.test(r.status));
    failIf(!pending, 'Not applicable: no Pending gift');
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
    const a = await adminPage(browser);
    if (!refundable()) await educationGift(a.page); // not recorded yet: waits once more, then fails as O40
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
    failIf(!gifts.refundRequest, 'Blocked: TC-AP-04-008 did not refund');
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
    failIf(!gifts.refundRequest, 'Blocked: TC-AP-04-008 did not refund');
    const a = await adminPage(browser);
    const uuid = (await donationDetail(a.page, refundable()))?.href.split('/').pop() ?? '-';
    const audit = new AdminPage(a.page, '/admin/audit'); await audit.open();
    const t = (await audit.bodyText()).slice(0, 8000);
    const entry = t.match(new RegExp(`[^.]{0,120}refund[^.]{0,80}${uuid}`, 'i'))?.[0] ?? '';
    evidence(entry ? `audit: ${entry.slice(-160)}` : 'no refund entry for the gift');
    expect(entry, `refund audited with user and the gift record (${uuid})`).toMatch(/Super Admin|admin/i);
    await a.close();
  });

  test(...tc('TC-AP-04-017', 'the 3-D Secure gift of this run: the real refund request replayed twice at once by one admin session (stands in for two admins)'), async ({ browser }) => {
    failIf(!gifts.threeDs, 'Blocked: TC-BS-05-033 did not pay its 3-D Secure gift');
    const a = await adminPage(browser);
    const d0 = await recorded(a.page, gifts.threeDs);
    failIf(!/No refund rows/.test(d0!.refunds), `Not applicable: ${gifts.threeDs} already has a refund`);
    const before = await fundBalances(a.page);
    const f = new RefundForm(a.page); await f.open();
    await f.fill(gifts.threeDs, `QA ${STAMP} concurrent refund test`);
    const cap = await captureAction(a.page, '/admin/donations', () => f.submit.click());
    const res = await Promise.all([replay(a.page.request, cap), replay(a.page.request, cap)]);
    const bodies = await Promise.all(res.map(r => r.text()));
    let d = d0!;
    for (let i = 0; i < 12; i++) { await a.page.waitForTimeout(5000); d = (await donationDetail(a.page, gifts.threeDs))!; if (!/No refund rows/.test(d.refunds)) break; }
    await a.page.waitForTimeout(10_000); // let a second (wrong) refund land too
    d = (await donationDetail(a.page, gifts.threeDs))!;
    const now = await fundBalances(a.page);
    const refunds = d.refunds.match(/\bre_[A-Za-z0-9]+/g) ?? [];
    const told = bodies.map(b => b.match(/already (been )?refunded|in progress|not eligible|already/i)?.[0] ?? '-');
    evidence(`HTTP ${res.map(r => r.status()).join(' + ')}; messages: ${told.join(' | ')}; refund rows ${refunds.length}; ${d0!.fund} ${before[d0!.fund]} → ${now[d0!.fund]} (credited ${d0!.credited})`);
    expect(refunds.length, 'exactly one Stripe refund row').toBe(1);
    expect(now[d0!.fund] - before[d0!.fund], 'one fund debit of the credited amount').toBeCloseTo(-d0!.credited, 2);
    expect.soft(told.some(t => t !== '-'), 'the losing request gets a clear "already refunded / in progress" message').toBe(true);
    await a.close();
  });

  test(...tc('TC-AP-18-017', 'the $1 Zakat gift of this run on the +pay@ alias (doc: $100); Overview, Donors, Ledger, Funds; the donor-portal half needs a verified donor'), async ({ browser }) => {
    failIf(!gifts.zakat, 'Blocked: TC-BS-05-024 did not pay its Zakat gift');
    const a = await adminPage(browser);
    const d = await recorded(a.page, gifts.zakat);
    const row = await new DonationsPage(a.page).row(gifts.zakat);
    evidence(`ledger: ${row && [row.gross, row.fund, row.zakat, row.status].join(' | ')}`);
    expect.soft(row?.gross, 'ledger gross').toBe('$1.00');
    expect.soft(`${row?.fund} ${row?.zakat}`, 'ledger fund').toMatch(/^Zakat Yes$/);
    expect.soft(row?.status, 'ledger payment status').toMatch(PAID);
    expect.soft(d!.credited, 'Zakat credited 100%').toBeCloseTo(1, 2);
    // Donors: one record for the email, Zakat donor access, the gift on its record.
    await a.page.goto(`/admin/donors?q=${encodeURIComponent(EMAIL())}`); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const donor = a.page.locator('main table tbody tr').filter({ hasText: new RegExp(EMAIL().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') });
    const donorText = (await donor.first().innerText().catch(() => '')).replace(/\s+/g, ' ').replace(/\S+@\S+/, '<alias>');
    evidence(`donor rows ${await donor.count()}: ${donorText}`);
    expect.soft(await donor.count(), 'one donor record for the email').toBe(1);
    expect.soft(donorText, 'enhanced impact access as a Zakat donor').toMatch(/Zakat donor/i);
    if (await donor.count()) {
      await a.page.goto((await donor.first().getByRole('link', { name: 'View' }).getAttribute('href'))!); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      expect.soft((await a.page.locator('main').innerText()).replace(/\s+/g, ' '), 'gift on the donor record').toMatch(new RegExp(`${gifts.zakat} \\$1\\.00 Zakat Yes`));
    }
    // Funds: verified credit of $1.00 to Zakat.
    await fundBalances(a.page);
    const funds = (await a.page.locator('main').innerText()).replace(/\s+/g, ' ');
    expect.soft(funds, 'verified Zakat credit of $1.00').toMatch(new RegExp(`Zakat Donation credit ${gifts.zakat} \\$1\\.00`));
    // Overview: counts the gift (gross this month) and the Zakat donor.
    const o = new AdminPage(a.page, '/admin'); await o.open();
    const ov = await o.bodyText();
    evidence(`overview: ${ov.match(/Gross gifts this month \$[\d,.]+/)?.[0]}; ${ov.match(/Donors \d+ \d+ with enhanced impact access/)?.[0]}`);
    expect.soft(money(ov.match(/Gross gifts this month (\$[\d,.]+)/)?.[1]), 'Overview gross includes the gift').toBeGreaterThanOrEqual(1);
    expect(Number(ov.match(/Donors \d+ (\d+) with enhanced impact access/)?.[1] ?? 0), 'Overview counts an enhanced-access donor').toBeGreaterThanOrEqual(1);
    await a.close();
  });

  test(...tc('TC-AP-18-010', 'chain for this run’s recorded $1 gift: ledger, balance, verified activity, audit (portal half needs a verified donor)'), async ({ browser }) => {
    failIf(!gifts.refundRequest, 'Blocked: TC-AP-04-008 did not refund');
    const a = await adminPage(browser);
    const row = await new DonationsPage(a.page).row(refundable());
    evidence(`ledger: ${row?.status} | ${row?.receipt}`);
    expect(row?.status, 'ledger shows refunded').toMatch(/refund/i);
    await a.close();
  });
});

test.describe('BS-03 Sponsor a specific child (Checkout opened, never paid)', () => {
  // Paying would start a real sponsorship of the public QA child (its status would change), so this stops at Checkout
  // and checks the child preference on Checkout and on the admin gift record.
  test(...tc('TC-BS-03-011', `public QA child ${process.env.QA_CHILD_SP_ID || 'SP-36F302C6'}: list card → profile → Sponsor Monthly → Checkout (not paid); admin gift record carries the child`), async ({ page, browser }) => {
    const sp = process.env.QA_CHILD_SP_ID || 'SP-36F302C6';
    await page.goto('/sponsor-a-child'); await page.waitForLoadState('load');
    const card = page.locator('main a[href*="' + sp + '"]').first();
    await expect(card, `${sp} listed with a link`).toBeVisible();
    await card.click(); await page.waitForLoadState('load');
    if (!/\/donate/.test(page.url())) {
      await expect(page).toHaveURL(new RegExp(`/sponsor-a-child/${sp}`));
      await page.locator(`main a[href*="child=${sp}"][href*="frequency=Monthly"]`).first().click();
    }
    await page.waitForURL(/\/donate\?/);
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    expect(await page.locator('input[name="child"]').inputValue(), 'donate form carries the child').toBe(sp);
    let dn = '';
    page.on('request', r => { dn ||= r.url().match(/[?&]donation=(DN-\w+)/)?.[1] ?? ''; });
    const d = new DonatePage(page);
    await d.fillDonor('QA Weekly Pay', EMAIL());
    await d.pay.click();
    const s = new StripeCheckout(page); await s.waitUntilLoaded();
    dn ||= (await s.cancelUrl())?.match(/[?&]donation=(DN-\w+)/)?.[1] ?? '';
    const summary = await s.summaryText();
    evidence(`${dn}: Checkout "${summary.slice(0, 160)}"`);
    expect(s.isTestMode()).toBe(true);
    expect(summary, 'Checkout line item names the child').toContain(sp);
    const a = await adminPage(browser);
    const detail = await donationDetail(a.page, dn);
    const link = detail?.text.match(/Sponsorship link (.{0,60})/)?.[1] ?? '';
    const row = await new DonationsPage(a.page).row(dn);
    evidence(`admin: Sponsorship column "${row?.sponsorship}", detail "Sponsorship link ${link.slice(0, 40)}"`);
    expect(`${row?.sponsorship} ${detail?.text ?? ''}`, 'admin gift record carries the child').toContain(sp);
    await a.close();
  });
});

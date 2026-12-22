import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE, DONOR_STATE } from '../../src/config/paths';
import { openCheckout, StripeCheckout, type CheckoutOptions } from '../../src/pages/public/StripeCheckout';
import { DonatePage } from '../../src/pages/public/PublicPages';
import { AdminPage, DonationsPage, RefundForm, clickAndSave, deactivateProbeSponsorships, donationDetail, fundBalances, money, type DonationDetail } from '../../src/pages/admin/AdminPages';
import { hasStripeSandbox, stripe, type StripeInvoice } from '../../src/utils/stripe';
import { hasMailbox, searchMail } from '../../src/utils/mail';
import { failIf } from '../../src/utils/blocked';
import { adHocAccount } from '../../src/config/accounts';
import { ensureVerifiedDonor } from '../../src/support/donor-accounts';

/**
 * WEEKLY, Stripe SANDBOX gifts as the QA donor (owner decision 2026-12-09, NOTES Section 10): every gift this file pays
 * is listed in a per-run state file BEFORE it is paid, refunded through the admin ledger inside the test, and its
 * subscription cancelled from the portal. Global teardown step "QA donor run gifts" refunds/cancels whatever this file
 * listed and did not undo (it never touches DN-42362, the $1 Zakat gift that keeps the donor's Enhanced access).
 * Stripe's hosted form is filled like a person would; if Stripe hides it from automation the test fails ("not bypassed").
 * Never print the donor email or password: evidence masks them.
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 420_000 });

const RUN = process.env.QA_RUN_ID || 'local';
const STAMP = RUN.replace(/\D/g, '').slice(0, 12);
const STATE = path.join(os.tmpdir(), `barakah-donor-payments-${RUN}.json`);
const CARD = { ok: '4242424242424242', decline: '4000000000000002', refundFails: '4000000000005126' };
const PAID = /^(Sent|Completed|Confirmed|Paid|Succeeded|Settled)$/i;
const KEEP = 'DN-42362';
const QA_CHILD = process.env.QA_CHILD_SP_ID || 'SP-36F302C6';

// pis: Stripe PaymentIntents of extra charges (renewals billed with stripe.billNow) that the site did not record, so the
// ledger can't refund them: the test (or teardown) refunds them in Stripe.
type Gift = { dn: string; kind: string; session?: string; sub?: string; sps?: string; refunded?: boolean; pis?: string[] };
type State = { gifts: Gift[]; flags: Record<string, string> };
const load = (): State => (fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { gifts: [], flags: {} });
const save = (s: State) => fs.writeFileSync(STATE, JSON.stringify(s));
const record = (g: Gift) => { const s = load(); const i = s.gifts.findIndex(x => x.dn === g.dn); if (i >= 0) s.gifts[i] = { ...s.gifts[i], ...g }; else s.gifts.push(g); save(s); };
const gift = (kind: string): Gift | undefined => load().gifts.find(g => g.kind === kind);
const flag = (k: string, v?: string): string | undefined => { const s = load(); if (v !== undefined) { s.flags[k] = v; save(s); } return s.flags[k]; };

const mask = (t: string) => t.split(env.DONOR_EMAIL).join('<DONOR_EMAIL>').split(env.DONOR_EMAIL.toLowerCase()).join('<DONOR_EMAIL>');
const evidence = (description: string) => { test.info().annotations.push({ type: 'evidence', description: mask(description) }); console.log(`[evidence] ${test.info().title.slice(0, 12)} ${mask(description)}`); };
/** A per-run guest alias of the donor inbox (a standard donor record without a portal login). */
const alias = (tag: string) => env.DONOR_EMAIL.replace(/\+[^@]*@/, `+${tag}${STAMP}@`).replace(/^([^+@]+)@/, `$1+${tag}${STAMP}@`);

async function adminCtx(browser: Browser): Promise<{ page: Page; close: () => Promise<void> }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  return { page: await ctx.newPage(), close: () => ctx.close() };
}
async function donorCtx(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: DONOR_STATE, baseURL: env.BASE_URL });
  const page = await ctx.newPage();
  await page.goto('/portal'); await page.waitForLoadState('load');
  failIf(/\/portal\/login/.test(page.url()), 'Blocked: the QA donor session from setup is not signed in');
  return { ctx, page };
}
async function guestCtx(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, baseURL: env.BASE_URL });
  return { ctx, page: await ctx.newPage() };
}

/** Opens Checkout and lists the DN in the state file BEFORE paying. */
async function checkout(page: Page, o: CheckoutOptions, kind: string): Promise<{ c: StripeCheckout; dn: string }> {
  let dn = '';
  page.on('request', r => { dn ||= r.url().match(/[?&]donation=(DN-\w+)/)?.[1] ?? ''; });
  const c = await openCheckout(page, o);
  dn ||= (await c.cancelUrl())?.match(/[?&]donation=(DN-\w+)/)?.[1] ?? '';
  expect(dn, 'DN-… reference in the Checkout back link').toMatch(/^DN-/);
  record({ dn, kind, session: c.sessionId() });
  return { c, dn };
}
async function pay(page: Page, o: CheckoutOptions, kind: string, card = CARD.ok): Promise<{ dn: string; landed: string }> {
  const { c, dn } = await checkout(page, o, kind);
  await c.payWithCard(card, o.name ?? 'QA Donor Test');
  await page.waitForURL(u => !/checkout\.stripe\.com/.test(u.href), { timeout: 120_000 });
  await page.waitForLoadState('load');
  if (o.frequency && o.frequency !== 'One-Time' && hasStripeSandbox()) {
    const sub = (await stripe.session(gift(kind)!.session!)).subscription ?? undefined;
    record({ dn, kind, sub });
  }
  return { dn, landed: page.url() };
}
async function settled(page: Page, dn: string, ms = 180_000): Promise<DonationDetail | null> {
  const end = Date.now() + ms; let d: DonationDetail | null = null;
  while (Date.now() < end) { d = await donationDetail(page, dn); if (d && d.credited > 0) return d; await page.waitForTimeout(5000); }
  return d;
}
/** Why a paid gift is still Pending: Stripe's checkout.session.completed delivery state for the gift's session. */
async function webhookNote(dn: string): Promise<string> {
  const g = load().gifts.find(x => x.dn === dn);
  if (!g?.session || !hasStripeSandbox()) return '';
  const ss = await stripe.session(g.session).catch(() => null);
  const ev = (await stripe.events(Date.now() / 1000 - 3600, 'checkout.session.completed').catch(() => [])).find(e => e.data.object.id === g.session);
  return `Stripe session ${ss?.payment_status ?? '?'}; checkout.session.completed ${ev ? `pending_webhooks=${ev.pending_webhooks}` : 'not found'}`;
}
/** Settles or fails with the reason (the ledger credits a gift only when the site processes Stripe's webhook). */
async function mustSettle(page: Page, dn: string, ms = 180_000): Promise<DonationDetail> {
  const d = await settled(page, dn, ms);
  if (d && d.credited > 0) return d;
  const why = await webhookNote(dn);
  evidence(`${dn} still ${d?.status ?? 'missing'} after ${ms / 1000}s; ${why}`);
  throw new Error(`${dn} paid in Stripe but still ${d?.status ?? 'missing'} in the ledger after ${ms / 1000}s (${why}); listed for the teardown carry-over`);
}
/**
 * A gift an EARLIER case paid, needed recorded by this case (owner decision 2026-12-17/21): if the earlier case gave up waiting for
 * the webhook (NOTES O40), wait once more here; still not recorded = mustSettle() fails this case as the product defect it is,
 * instead of "Not run / blocked". Blocked only when no gift was paid at all.
 */
async function recordedGift(page: Page, kind: string, flagKey: string, paidBy: string): Promise<DonationDetail> {
  const g = gift(kind);
  failIf(!g, `Blocked: ${paidBy} did not pay its gift`);
  const d = await mustSettle(page, g!.dn, flag(flagKey) === '1' ? 30_000 : 90_000);
  flag(flagKey, '1');
  return d;
}
/** Full refund through the admin ledger form; waits for the refund row. */
async function refund(a: Page, dn: string, why: string): Promise<{ before: Record<string, number>; after: Record<string, number>; d0: DonationDetail; d: DonationDetail }> {
  expect(dn, 'never refund the Enhanced-access gift').not.toBe(KEEP);
  const before = await fundBalances(a);
  const d0 = (await donationDetail(a, dn))!;
  const f = new RefundForm(a); await f.open();
  await f.fill(dn, `QA ${STAMP} ${why}`);
  await clickAndSave(a, f.submit);
  let d = d0;
  for (let i = 0; i < 12; i++) { await a.waitForTimeout(5000); d = (await donationDetail(a, dn))!; if (!/No refund rows/.test(d.refunds)) break; }
  record({ dn, kind: load().gifts.find(g => g.dn === dn)?.kind ?? 'other', refunded: !/No refund rows/.test(d.refunds) });
  return { before, after: await fundBalances(a), d0, d };
}
/** "Status: active · Next charge Mar 9, 2027" (or paused / cancel_scheduled · Ends …) from a recurring card. */
const SCHEDULE = /Status: \w+(?: · (?:Next charge|Ends) [A-Z][a-z]{2} \d+, \d{4})?/;
const uuidOf = (d: DonationDetail | null) => d?.href.split('/').pop() ?? '';
/** The donor's Donations row for a gift, found with the portal search (refunded rows have no receipt link). */
async function portalRow(p: Page, dn: string): Promise<string> {
  await p.goto(`/portal/donations?q=${encodeURIComponent(dn)}`); await p.waitForLoadState('load');
  const rows = p.locator('main tbody tr');
  if ((await rows.count()) !== 1) return '';
  const t = (await rows.first().innerText()).replace(/\s+/g, ' ').trim();
  return /No (matching )?donations/i.test(t) ? '' : t;
}
/** Admin Donors row for an email: [Enhanced access, Portal] cells and the row text. */
async function donorRow(a: Page, email: string): Promise<string> {
  await a.goto('/admin/donors'); await a.waitForLoadState('networkidle').catch(() => undefined);
  const row = a.locator('main tr').filter({ hasText: email }).first();
  return (await row.count()) ? (await row.innerText()).replace(/\s+/g, ' ').trim() : '';
}
/** The recurring card that contains `text` and has Pause/Resume/Cancel controls. */
// Newest gift first: older runs leave gifts stuck in "pending" at the bottom, so .last() read the wrong card (2026-12-16).
// A single card holds exactly one "$"; the list around the cards holds one per gift.
function recurringCard(p: Page, text: RegExp): Locator {
  return p.locator('main :is(li, article, section, div)').filter({ hasText: text }).filter({ hasText: /^[^$]*\$[^$]*$/ })
    .filter({ has: p.getByRole('button', { name: /^(Pause|Resume|Cancel at period end)$/ }) }).first();
}

test.describe('Donor payments (QA donor, sandbox, refunded in-test)', () => {
  test(...tc('TC-DP-07-008', 'one abandoned Checkout and one declined card (4000…0002), both as the signed-in QA donor'), async ({ browser }) => {
    const { ctx, page } = await donorCtx(browser);
    const a = await adminCtx(browser);
    const ab = await checkout(page, { cause: 'Education', amount: '1', frequency: 'One-Time', name: 'QA Donor Test', email: env.DONOR_EMAIL }, 'abandoned');
    await page.goto('/portal/donations'); // leave Checkout without paying
    const p2 = await ctx.newPage();
    const dc = await checkout(p2, { cause: 'Education', amount: '1', frequency: 'One-Time', name: 'QA Donor Test', email: env.DONOR_EMAIL }, 'declined');
    await dc.c.payWithCard(CARD.decline, 'QA Donor Test');
    const err = await dc.c.paymentError();
    evidence(`abandoned ${ab.dn}; declined ${dc.dn}: "${err}"`);
    expect(err, 'decline shown by Checkout').toMatch(/declined/i);
    for (const dn of [ab.dn, dc.dn]) {
      const row = await portalRow(page, dn);
      evidence(`${dn} portal row: ${row || '(not listed)'}`);
      expect(row, `${dn} is not shown as completed`).not.toMatch(/\bPaid\b|Completed/);
      if (row) expect(row, `${dn} labelled clearly`).toMatch(/Pending|Failed|Declined|Abandoned|Cancel/i);
    }
    const ack = await page.request.get(`/portal/receipts/${uuidOf(await donationDetail(a.page, ab.dn))}`);
    evidence(`abandoned gift's receipt view: HTTP ${ack.status()}${ack.ok() ? ` "${(await ack.text()).match(/CONTRIBUTION ACKNOWLEDGMENT/)?.[0] ?? ''}"` : ''}`);
    if (hasStripeSandbox()) for (const x of [ab.c, dc.c]) await stripe.expire(x.sessionId()).catch(() => undefined);
    await a.close(); await ctx.close();
  });

  test(...tc('TC-DP-06-007', 'signed-in QA donor pays $1 Zakat; thank-you on /portal and the gift at the top of Recent donations'), async ({ browser }) => {
    const { ctx, page } = await donorCtx(browser);
    const a = await adminCtx(browser);
    flag('zakatBefore', String((await fundBalances(a.page)).Zakat));
    const { dn, landed } = await pay(page, { cause: 'Zakat', amount: '1', frequency: 'One-Time', name: 'QA Donor Test', email: env.DONOR_EMAIL }, 'zakat');
    const body = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    evidence(`${dn} landed on ${landed.replace(env.BASE_URL, '').replace(/session_id=[^&]+/, 'session_id=…')}; "${body.match(/Thank you![^.]*\.[^.]*\./)?.[0] ?? '-'}"`);
    expect(new URL(landed).pathname).toBe('/portal');
    expect(landed).toContain(`donation=${dn}`);
    expect(body).toMatch(new RegExp(`Thank you! Your \\$1\\.00 gift to Zakat was received\\. Receipt ${dn} has been emailed`));
    expect(body.split('Recent donations')[1] ?? '', 'new gift first in Recent donations').toMatch(/^\s*Zakat — \$1\.00 [A-Z][a-z]{2} \d+, \d{4} · Paid/);
    const d = await settled(a.page, dn);
    flag('zakatSettled', d && d.credited > 0 ? '1' : '0');
    await a.close(); await ctx.close();
  });

  test(...tc('TC-DP-09-009', 'a dedicated verified QA donor with one-time gifts only (+qa-onetime-donor): $1 one-time Education, then Recurring must show its empty state; the gift is refunded in-test'), async ({ browser }) => {
    test.setTimeout(12 * 60_000); // first run also registers and verifies the donor over IMAP
    const acct = adHocAccount('qa-onetime-donor', 'donor', 'QA One-time Donor');
    await ensureVerifiedDonor(browser, acct);
    const ctx = await browser.newContext({ storageState: acct.state, baseURL: env.BASE_URL });
    const page = await ctx.newPage();
    const a = await adminCtx(browser);
    const recurring = async () => { await page.goto('/portal/recurring'); await page.waitForLoadState('load'); return (await page.locator('main').innerText()).replace(/\s+/g, ' '); };
    try {
      const before = await recurring();
      expect(before, 'the dedicated donor has no recurring gift (one-time gifts only)').toMatch(/No recurring gifts/);
      const { dn } = await pay(page, { cause: 'Education', amount: '1', frequency: 'One-Time', name: acct.name, email: acct.email }, 'onetime');
      await mustSettle(a.page, dn); // paid but not recorded (O40) = this case fails as the product defect it is
      const row = await portalRow(page, dn);
      const after = await recurring();
      evidence(`${dn}: Donations row "${row.slice(0, 90)}"; Recurring: "${after.slice(after.indexOf('Recurring gifts'), after.indexOf('Recurring gifts') + 160)}"`);
      expect(row, 'the one-time gift is in the donor\'s Donations').not.toBe('');
      expect(after, 'Recurring shows its empty state').toMatch(/No recurring gifts/);
      expect(after, 'the one-time gift is not listed under Recurring').not.toMatch(/Education — \$1\.00/);
    } finally {
      const g = gift('onetime');
      if (g && !g.refunded) { const d = await donationDetail(a.page, g.dn); if (d && d.credited > 0) await refund(a.page, g.dn, 'donor-payments refund (one-time-only donor)'); }
      await a.close(); await ctx.close();
    }
  });

  test(...tc('TC-DP-07-006', 'the run\'s $1 Zakat gift (doc: $100): receipt shows the full $1.00, not the net credited amount'), async ({ browser }) => {
    const a = await adminCtx(browser);
    const d = await recordedGift(a.page, 'zakat', 'zakatSettled', 'TC-DP-06-007'); // not recorded (O40) = this case fails
    const z = gift('zakat');
    const { ctx, page } = await donorCtx(browser);
    await page.goto(`/portal/receipts/${uuidOf(d)}`); await page.waitForLoadState('load');
    const receipt = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    evidence(`admin gross $${d.gross} credited $${d.credited} fee $${d.fee}; receipt: ${receipt.match(/RECEIPT[^]*?FREQUENCY \S+/)?.[0]?.slice(0, 200) ?? receipt.slice(0, 200)}`);
    expect(receipt).toMatch(new RegExp(`RC-${z!.dn}`));
    expect(receipt, 'receipt amount is the full gift').toMatch(/AMOUNT \$1\.00/);
    expect(receipt).toMatch(/DESIGNATION \/ FUND Zakat/);
    await a.close(); await ctx.close();
  });

  test(...tc('TC-DP-13-004', 'admin full refund of the run\'s Zakat gift: portal Refunded, fund debited, verified activity, Audit Trail'), async ({ browser }) => {
    const a = await adminCtx(browser);
    await recordedGift(a.page, 'zakat', 'zakatSettled', 'TC-DP-06-007'); // not recorded (O40) = this case fails
    const z = gift('zakat');
    const r = await refund(a.page, z!.dn, 'donor-payments refund (Zakat)');
    evidence(`refunds: ${r.d.refunds.slice(0, 160)}; Zakat ${r.before.Zakat} → ${r.after.Zakat} (credited ${r.d0.credited}); status ${r.d.status}`);
    expect(r.d.refunds, 'refund row').not.toMatch(/No refund rows/);
    expect(r.after.Zakat - r.before.Zakat, 'Zakat debited by the credited amount').toBeCloseTo(-r.d0.credited, 2);
    // The QA float (Zakat ≥ $1.00) is checked after the run; this gift must leave Zakat where it was before it.
    expect(r.after.Zakat, 'Zakat back to its balance before this run\'s gift').toBeCloseTo(Number(flag('zakatBefore') ?? NaN), 2);
    expect((await a.page.locator('main').innerText()).replace(/\s+/g, ' '), 'debit row in verified activity').toContain(z!.dn);
    const audit = new AdminPage(a.page, '/admin/audit'); await audit.open();
    expect((await audit.bodyText()).slice(0, 8000), 'refund in the Audit Trail').toMatch(new RegExp(`refund[^]{0,200}${uuidOf(r.d0)}|${uuidOf(r.d0)}[^]{0,200}refund`, 'i'));
    const { ctx, page } = await donorCtx(browser);
    const row = await portalRow(page, z!.dn);
    evidence(`portal row: ${row}`);
    flag('refundedRow', row);
    const rc = await page.request.get(`/portal/receipts/${uuidOf(r.d0)}`);
    evidence(`receipt view after refund: HTTP ${rc.status()}`);
    expect(row, 'portal shows Refunded').toMatch(/Refunded/i);
    await a.close(); await ctx.close();
  });

  test(...tc('TC-DP-07-009', 'the Zakat gift refunded by TC-DP-13-004'), async () => {
    const row = flag('refundedRow');
    failIf(!row, 'Blocked: TC-DP-13-004 did not refund');
    evidence(`portal row: ${row}`);
    expect(row).toMatch(/Refunded/i);
    expect(row, 'not shown as Paid any more').not.toMatch(/\bPaid\b/);
  });

  test(...tc('TC-DP-09-002', 'signed-in QA donor: Quarterly $1 Education (doc: $50)'), async ({ browser }) => {
    const { ctx, page } = await donorCtx(browser);
    const a = await adminCtx(browser);
    const { dn } = await pay(page, { cause: 'Education', amount: '1', frequency: 'Quarterly', name: 'QA Donor Test', email: env.DONOR_EMAIL }, 'quarterly');
    const d = await settled(a.page, dn);
    flag('quarterlySettled', d && d.credited > 0 ? '1' : '0');
    await page.goto('/portal/recurring'); await page.waitForLoadState('load');
    const card = recurringCard(page, /\$1\.00 \/ quarterly/i);
    await expect(card, 'quarterly schedule listed').toBeVisible({ timeout: 30_000 });
    const t = (await card.innerText()).replace(/\s+/g, ' ');
    evidence(`${dn} (${d?.frequency}, credited ${d?.credited}); card: ${t.slice(0, 200)}; Stripe sub ${gift('quarterly')?.sub ? 'recorded' : 'missing'}`);
    expect(t).toMatch(/Education/);
    expect(t).toMatch(/Status: active · Next charge [A-Z][a-z]{2} \d+, \d{4}/);
    await a.close(); await ctx.close();
  });

  test(...tc('TC-DP-09-003', 'Pause on the run\'s quarterly gift; Stripe pause_collection set'), async ({ browser }) => {
    const q = gift('quarterly');
    failIf(!q?.sub, 'Blocked: TC-DP-09-002 created no subscription');
    const { ctx, page } = await donorCtx(browser);
    await page.goto('/portal/recurring'); await page.waitForLoadState('load');
    let dialogs = 0; page.on('dialog', d => { dialogs++; void d.accept(); });
    const card = recurringCard(page, /\$1\.00 \/ quarterly/i);
    await card.getByRole('button', { name: 'Pause' }).click();
    await expect(card).toContainText('Status: paused', { timeout: 20_000 });
    const s = await stripe.subscription(q!.sub!);
    evidence(`dialogs ${dialogs}; Stripe status ${s.status}, pause_collection ${JSON.stringify(s.pause_collection)}`);
    flag('pauseConfirm', String(dialogs));
    expect(s.pause_collection, 'Stripe subscription paused').not.toBeNull();
    await ctx.close();
  });

  test(...tc('TC-DP-15-008', 'paused recurring item and refunded gift present: statuses readable as text'), async ({ browser }) => {
    failIf(!gift('quarterly')?.sub, 'Blocked: no subscription (TC-DP-09-002)');
    const { ctx, page } = await donorCtx(browser);
    await page.goto('/portal/recurring'); await page.waitForLoadState('load');
    const rec = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    expect(rec, 'paused shown as text').toMatch(/Status: paused/);
    await page.goto('/portal/donations'); await page.waitForLoadState('load');
    await page.emulateMedia({ forcedColors: 'active' });
    const statuses = await page.locator('main tbody tr').evaluateAll(trs => trs.map(tr => (tr.children[4]?.textContent ?? '').trim()));
    evidence(`recurring: ${rec.match(/Status: \w+/g)?.join(', ')}; donation statuses: ${[...new Set(statuses)].join(', ')}`);
    expect(statuses.length).toBeGreaterThan(0);
    expect(statuses.every(s => /\w/.test(s)), 'every status cell has text').toBe(true);
    expect.soft(statuses.some(s => /Refunded/i.test(s)) || !!flag('refundedRow'), 'a refunded gift is present with its text').toBe(true);
    await ctx.close();
  });

  test(...tc('TC-DP-09-012', 'Pause asked for confirmation? (O56) — read from TC-DP-09-003, then resume'), async () => {
    failIf(flag('pauseConfirm') === undefined, 'Blocked: TC-DP-09-003 did not run');
    evidence(`confirmation dialogs on Pause: ${flag('pauseConfirm')}`);
    expect.soft(Number(flag('pauseConfirm')), 'Pause asks for confirmation (O56)').toBeGreaterThan(0);
  });

  test(...tc('TC-DP-09-004', 'Resume the paused quarterly gift'), async ({ browser }) => {
    const q = gift('quarterly');
    failIf(!q?.sub, 'Blocked: TC-DP-09-002 created no subscription');
    const { ctx, page } = await donorCtx(browser);
    await page.goto('/portal/recurring'); await page.waitForLoadState('load');
    const card = recurringCard(page, /\$1\.00 \/ quarterly/i);
    await card.getByRole('button', { name: 'Resume' }).click();
    await expect(card).toContainText(/Status: active · Next charge/, { timeout: 20_000 });
    const s = await stripe.subscription(q!.sub!);
    evidence(`card: ${(await card.innerText()).replace(/\s+/g, ' ').match(SCHEDULE)?.[0]}; Stripe pause_collection ${JSON.stringify(s.pause_collection)}`);
    expect(s.pause_collection, 'Stripe collection resumed').toBeNull();
    await ctx.close();
  });

  test(...tc('TC-DP-09-010', 'Update payment method opens a Stripe page; the schedule is unchanged'), async ({ browser }) => {
    failIf(!gift('quarterly')?.sub, 'Blocked: no subscription (TC-DP-09-002)');
    const { ctx, page } = await donorCtx(browser);
    await page.goto('/portal/recurring'); await page.waitForLoadState('load');
    const card = recurringCard(page, /\$1\.00 \/ quarterly/i);
    const before = (await card.innerText()).replace(/\s+/g, ' ').match(SCHEDULE)?.[0];
    await card.getByRole('button', { name: 'Update payment method' }).click();
    await page.waitForURL(/checkout\.stripe\.com/, { timeout: 30_000 });
    const s = new StripeCheckout(page);
    const mode = hasStripeSandbox() ? (await stripe.session(s.sessionId())).mode : '?';
    evidence(`opened ${s.sessionId().slice(0, 12)}… mode ${mode}; schedule before "${before}"`);
    expect(s.isTestMode()).toBe(true);
    expect(mode, 'a setup session (card replacement), not a payment').toBe('setup');
    if (hasStripeSandbox()) await stripe.expire(s.sessionId()).catch(() => undefined);
    await page.goto('/portal/recurring'); await page.waitForLoadState('load');
    const after = (await recurringCard(page, /\$1\.00 \/ quarterly/i).innerText()).replace(/\s+/g, ' ').match(SCHEDULE)?.[0];
    expect(before, 'schedule read before').toMatch(/Status: active · Next charge/);
    expect(after, 'schedule unchanged').toBe(before);
    await ctx.close();
  });

  test(...tc('TC-DP-09-006', 'Cancel at period end with the confirmation dismissed (O56: there is none, so it cancels)'), async ({ browser }) => {
    failIf(!gift('quarterly')?.sub, 'Blocked: no subscription (TC-DP-09-002)');
    const { ctx, page } = await donorCtx(browser);
    await page.goto('/portal/recurring'); await page.waitForLoadState('load');
    let dialogs = 0; page.on('dialog', d => { dialogs++; void d.dismiss(); });
    const card = recurringCard(page, /\$1\.00 \/ quarterly/i);
    await card.getByRole('button', { name: 'Cancel at period end' }).click();
    await page.waitForTimeout(5000);
    await page.reload(); await page.waitForLoadState('load');
    const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    const q = t.match(/\$1\.00 \/ quarterly Status: (\w+)/i)?.[1] ?? '?';
    flag('cancelClicked', '1');
    evidence(`dialogs ${dialogs}; status after dismiss: ${q}`);
    expect.soft(dialogs, 'a confirmation was offered (O56)').toBeGreaterThan(0);
    expect.soft(q, 'dismissing leaves the gift active').toBe('active');
    await ctx.close();
  });

  test(...tc('TC-DP-09-005', 'Cancel at period end (clicked in TC-DP-09-006): portal + Stripe; past gift stays in history'), async ({ browser }) => {
    const q = gift('quarterly');
    failIf(!q?.sub || flag('cancelClicked') !== '1', 'Blocked: TC-DP-09-006 did not click Cancel');
    const { ctx, page } = await donorCtx(browser);
    await page.goto('/portal/recurring'); await page.waitForLoadState('load');
    const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    const s = await stripe.subscription(q!.sub!);
    evidence(`portal: ${t.match(/\$1\.00 \/ quarterly Status: [^.]*\./i)?.[0]}; Stripe cancel_at_period_end ${s.cancel_at_period_end}, status ${s.status}`);
    expect(t).toMatch(/\$1\.00 \/ quarterly Status: cancel_scheduled · Ends [A-Z][a-z]{2} \d+, \d{4}/i);
    expect(s.cancel_at_period_end, 'Stripe set to cancel at period end').toBe(true);
    const a = await adminCtx(browser);
    const row = await portalRow(page, q!.dn);
    expect(row, 'the paid quarterly gift stays in Donations').toMatch(/\$1\.00 Education/);
    // Undo the money side now (the subscription ends at period end; teardown cancels it outright).
    if (flag('quarterlySettled') === '1') await refund(a.page, q!.dn, 'donor-payments refund (quarterly)');
    await a.close(); await ctx.close();
  });

  test(...tc('TC-DP-13-003', 'signed out, $1 General Fund with the QA donor\'s email (doc: $25); also proves TC-BS-05-039 and the linking half of TC-DP-07-003'), async ({ browser }) => {
    const g = await guestCtx(browser);
    const a = await adminCtx(browser);
    const before = await fundBalances(a.page);
    const { dn, landed } = await pay(g.page, { cause: 'General', amount: '1', frequency: 'One-Time', name: 'QA Donor Test', email: env.DONOR_EMAIL }, 'guestDonor');
    // Signed out, Stripe returns to /portal?donation=…&session_id=… (sign-in). First see whether the site credits it unaided.
    let d = await settled(a.page, dn, 90_000);
    const unaided = !!d && d.credited > 0;
    const why = unaided ? '' : await webhookNote(dn);
    const { ctx, page } = await donorCtx(browser);
    if (!unaided) {
      // The donor signs in and lands on the return URL (the same session cookie stands in for typing the password).
      await page.goto(`/portal?donation=${dn}&session_id=${gift('guestDonor')!.session}`); await page.waitForLoadState('load');
      d = await settled(a.page, dn, 60_000);
    }
    const mid = await fundBalances(a.page);
    evidence(`${dn} signed-out return ${landed.replace(env.BASE_URL, '').replace(/session_id=[^&]+/, 'session_id=…')}; credited without sign-in: ${unaided}${why ? ` (${why})` : ''}; after the donor's return: ${d?.status}`);
    try {
      const row = await portalRow(page, dn);
      await page.goto('/portal/documents'); await page.waitForLoadState('load');
      const docs = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
      evidence(`${dn}: portal row "${row}"; Documents ${docs.includes(`RC-${dn}`) ? 'lists' : 'misses'} RC-${dn}; General Fund ${before['General Fund']} → ${mid['General Fund']} (credited ${d?.credited})`);
      flag('guestLinked', row ? '1' : '0');
      expect(row, 'gift in the donor\'s Donations').toMatch(/\$1\.00 General Fund .*Paid/);
      expect(docs, 'receipt in Documents').toContain(`RC-${dn}`);
      expect(mid['General Fund'] - before['General Fund'], 'General Fund credited').toBeCloseTo(d?.credited ?? -1, 2);
      expect(d?.status, 'ledger status').toMatch(PAID);
      expect.soft(unaided, 'guest gift credited without the donor signing in (Stripe webhook)').toBe(true);
    } finally {
      if (d && d.credited > 0) await refund(a.page, dn, 'donor-payments refund (guest gift, donor email)');
      await a.close(); await ctx.close(); await g.ctx.close();
    }
  });

  test(...tc('TC-BS-05-039', 'guest gift with the QA donor\'s email (TC-DP-13-003) appears in the donor\'s history'), async () => {
    failIf(!flag('guestLinked'), 'Blocked: TC-DP-13-003 did not run');
    expect(flag('guestLinked'), 'linked to the existing donor account').toBe('1');
  });

  test(...tc('TC-DP-07-003', 'linking half: a guest gift with the QA donor\'s email shows in the portal (registering after the gift needs a fresh mailbox: email-link workstream)'), async () => {
    failIf(!flag('guestLinked'), 'Blocked: TC-DP-13-003 did not run');
    expect(flag('guestLinked')).toBe('1');
  });

  test(...tc('TC-DP-07-004', 'guest $1 General Fund with a different +alias of the same inbox is not shown to the QA donor'), async ({ browser }) => {
    const g = await guestCtx(browser);
    const a = await adminCtx(browser);
    const other = alias('other');
    const { dn } = await pay(g.page, { cause: 'General', amount: '1', frequency: 'One-Time', name: 'QA Other Guest', email: other }, 'guestOther');
    const d = await settled(a.page, dn);
    const { ctx, page } = await donorCtx(browser);
    const row = await portalRow(page, dn);
    const r = await page.request.get(`/portal/receipts/${uuidOf(d)}`, { maxRedirects: 0 });
    evidence(`${dn} (${d?.status}${d && d.credited > 0 ? '' : `; ${await webhookNote(dn)}`}): portal row "${row || '(not listed)'}"; receipt view ${r.status()}`);
    expect(row, 'other email\'s gift not listed').toBe('');
    expect(r.status(), 'its receipt is not served to the QA donor').toBe(404);
    if (d && d.credited > 0) await refund(a.page, dn, 'donor-payments refund (guest gift, other alias)');
    await a.close(); await ctx.close(); await g.ctx.close();
  });

  test(...tc('TC-AP-03-007', 'per-run guest alias: $999.99 General Fund → not flagged (the split-year half stays manual)'), async ({ browser }) => {
    const g = await guestCtx(browser);
    const a = await adminCtx(browser);
    const std = alias('std');
    flag('std', std);
    const { dn } = await pay(g.page, { cause: 'General', amount: '999.99', frequency: 'One-Time', name: 'QA Standard Donor', email: std }, 'std999');
    const d = await mustSettle(a.page, dn);
    flag('std999Settled', '1');
    const row = await donorRow(a.page, std);
    flag('stdRow999', row);
    evidence(`${dn} gross ${d?.gross} credited ${d?.credited}; donor row: ${row.replace(std, '<std alias>')}`);
    expect(d?.gross).toBeCloseTo(999.99, 2);
    expect(row, 'donor record exists').not.toBe('');
    expect(row, '$999.99 is not enhanced').not.toMatch(/Yes —|Enhanced/);
    await a.close(); await g.ctx.close();
  });

  test(...tc('TC-DP-13-009', 'per-run guest alias: $999.99 then $1 more in the same year (doc: $999 + $1); admin flag, the donor has no portal login'), async ({ browser }) => {
    const g = await guestCtx(browser);
    const a = await adminCtx(browser);
    await recordedGift(a.page, 'std999', 'std999Settled', 'TC-AP-03-007');
    const std = flag('std')!;
    if (!flag('stdRow999')) flag('stdRow999', await donorRow(a.page, std)); // recorded only now: the row before the top-up
    const { dn } = await pay(g.page, { cause: 'General', amount: '1', frequency: 'One-Time', name: 'QA Standard Donor', email: std }, 'std1');
    await mustSettle(a.page, dn);
    flag('std1Settled', '1');
    let row = '';
    for (let i = 0; i < 6; i++) { row = await donorRow(a.page, std); if (/Yes —|Enhanced/.test(row)) break; await a.page.waitForTimeout(5000); }
    flag('stdRow1000', row);
    evidence(`before: ${flag('stdRow999')!.replace(std, '<std>')}; after ${dn}: ${row.replace(std, '<std>')}`);
    expect(flag('stdRow999'), 'not enhanced at $999.99').not.toMatch(/Yes —|Enhanced/);
    expect(row, 'enhanced at $1,000.99').toMatch(/Yes —/);
    await a.close(); await g.ctx.close();
  });

  /** The standard donor's admin row after the $1 top-up: from TC-DP-13-009, or read now when that case failed (its gifts are re-checked here). */
  async function rowAt1000(browser: Browser): Promise<string> {
    if (flag('stdRow1000')) return flag('stdRow1000')!;
    const a = await adminCtx(browser);
    try {
      await recordedGift(a.page, 'std999', 'std999Settled', 'TC-AP-03-007');
      await recordedGift(a.page, 'std1', 'std1Settled', 'TC-DP-13-009');
      return await donorRow(a.page, flag('std')!);
    } finally { await a.close(); }
  }

  test(...tc('TC-AP-03-006', 'same donor as TC-DP-13-009: $999.99 + $1 completed in one year (doc: $600 + $400)'), async ({ browser }) => {
    const row = await rowAt1000(browser);
    evidence(`donor row: ${row.replace(flag('std')!, '<std>')}`);
    expect(row, 'flagged "enhanced impact access"').toMatch(/Yes —/);
  });

  test(...tc('TC-BS-05-041', 'threshold half from TC-DP-13-009 (below → not enhanced, ≥ $1,000 → enhanced); Zakat half from TC-DP-13-007'), async ({ browser }) => {
    const row = await rowAt1000(browser);
    expect(flag('stdRow999'), 'the $999.99 row was read').toBeTruthy();
    expect(flag('stdRow999')).not.toMatch(/Yes —|Enhanced/);
    expect(row).toMatch(/Yes —/);
  });

  test(...tc('TC-DP-13-014', 'refund the $1 gift so the year drops to $999.99: access revoked, or kept consistently'), async ({ browser }) => {
    const a = await adminCtx(browser);
    await recordedGift(a.page, 'std999', 'std999Settled', 'TC-AP-03-007');
    await recordedGift(a.page, 'std1', 'std1Settled', 'TC-DP-13-009');
    const std = flag('std')!;
    await refund(a.page, gift('std1')!.dn, 'donor-payments refund (threshold top-up)');
    let row = '';
    for (let i = 0; i < 4; i++) { row = await donorRow(a.page, std); if (!/Yes —/.test(row)) break; await a.page.waitForTimeout(5000); }
    evidence(`after refund: ${row.replace(std, '<std>')}`);
    const ytd = money(row.match(/\$[\d,]+\.\d{2}/)?.[0]);
    expect(ytd, 'YTD giving back below $1,000').toBeLessThan(1000);
    expect.soft(row, 'enhanced access follows the year total after a refund').not.toMatch(/Yes — .*(1,000|\$1k|threshold|giving)/i);
    // Undo the $999.99 gift too.
    if (flag('std999Settled') === '1') await refund(a.page, gift('std999')!.dn, 'donor-payments refund (threshold base)');
    await a.close();
  });

  test(...tc('TC-DP-13-007', 'per-run guest alias, standard donor: $1 Zakat (doc: $25) → admin "Yes — Zakat donor"; QA donor portal half seen in TC-DP-06-007'), async ({ browser }) => {
    const g = await guestCtx(browser);
    const a = await adminCtx(browser);
    const z = alias('stdz');
    const before = await donorRow(a.page, z);
    const { dn } = await pay(g.page, { cause: 'Zakat', amount: '1', frequency: 'One-Time', name: 'QA Zakat Donor', email: z }, 'stdZakat');
    const d = await mustSettle(a.page, dn);
    let row = '';
    for (let i = 0; i < 6; i++) { row = await donorRow(a.page, z); if (/Zakat donor/.test(row)) break; await a.page.waitForTimeout(5000); }
    evidence(`before: "${before.replace(z, '<z>') || '(no record)'}"; after ${dn}: ${row.replace(z, '<z>')}`);
    try { expect(row, 'flagged as Zakat donor').toMatch(/Yes — Zakat donor/); } finally {
      await refund(a.page, dn, 'donor-payments refund (standard Zakat)');
      await a.close(); await g.ctx.close();
    }
  });

  test(...tc('TC-DP-13-008', `signed-in QA donor sponsors ${QA_CHILD} monthly; sponsorship visible; then inactive + refunded + cancelled in-test`), async ({ browser }) => {
    const { ctx, page } = await donorCtx(browser);
    const a = await adminCtx(browser);
    await page.goto(`/sponsor-a-child/${QA_CHILD}`); await page.waitForLoadState('load');
    await page.locator(`main a[href*="child=${QA_CHILD}"][href*="frequency=Monthly"]`).first().click();
    await page.waitForURL(/\/donate\?/); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    let dn = '';
    page.on('request', r => { dn ||= r.url().match(/[?&]donation=(DN-\w+)/)?.[1] ?? ''; });
    await new DonatePage(page).fillDonor('QA Donor Test', env.DONOR_EMAIL);
    await new DonatePage(page).pay.click();
    const c = new StripeCheckout(page); await c.waitUntilLoaded();
    dn ||= (await c.cancelUrl())?.match(/[?&]donation=(DN-\w+)/)?.[1] ?? '';
    expect(dn).toMatch(/^DN-/);
    record({ dn, kind: 'sponsor', session: c.sessionId() });
    await c.payWithCard(CARD.ok, 'QA Donor Test');
    await page.waitForURL(u => !/checkout\.stripe\.com/.test(u.href), { timeout: 120_000 });
    if (hasStripeSandbox()) record({ dn, kind: 'sponsor', sub: (await stripe.session(gift('sponsor')!.session!)).subscription ?? undefined });
    const d = await settled(a.page, dn);
    let card = '';
    for (let i = 0; i < 12; i++) {
      await page.goto('/portal/sponsorships'); await page.waitForLoadState('load');
      // One card per sponsorship: the outermost element holding the child id and exactly one SPS- number, not inactive.
      const cards = page.locator('main :is(article, li, section, div)').filter({ hasText: QA_CHILD }).filter({ hasText: /SPS-[0-9A-F]{8}/ })
        .filter({ hasNotText: /SPS-[0-9A-F]{8}[\s\S]*SPS-[0-9A-F]{8}/ });
      const texts = await cards.evaluateAll(els => els.map(e => (e as HTMLElement).innerText.replace(/\s+/g, ' ')));
      card = texts.find(t => /\bactive\b/i.test(t.replace(/\binactive\b/gi, ''))) ?? texts[0] ?? '';
      if (/\bactive\b/i.test(card.replace(/\binactive\b/gi, ''))) break;
      await page.waitForTimeout(5000);
    }
    const sps = card.match(/SPS-[0-9A-F]{8}/)?.[0];
    if (sps) record({ dn, kind: 'sponsor', sps });
    const acct = (await (await page.goto('/portal/account'), page.locator('main')).innerText()).replace(/\s+/g, ' ');
    evidence(`${dn} credited ${d?.credited}; card: ${card.slice(0, 220)}; account: ${acct.match(/Impact access [^D]*/)?.[0]}`);
    try {
      expect(card, 'sponsorship of the child visible').toContain(QA_CHILD);
      expect(card.replace(/\binactive\b/gi, ''), 'and active').toMatch(/\bactive\b/i);
      expect(acct, 'enhanced access').toMatch(/Impact access Enhanced/);
    } finally {
      // Undo in-test: sponsorship inactive (child listed again), gift refunded, subscription cancelled from the portal.
      const n = await deactivateProbeSponsorships(a.page, [sps, QA_CHILD].filter((x): x is string => !!x));
      if (d && d.credited > 0) await refund(a.page, dn, 'donor-payments refund (sponsorship)');
      await page.goto('/portal/recurring'); await page.waitForLoadState('load');
      const rc = recurringCard(page, /\$30\.00 \/ monthly/i).filter({ hasText: /Status: active/ });
      if (await rc.count()) await rc.getByRole('button', { name: 'Cancel at period end' }).click().catch(() => undefined);
      let listed = false;
      for (let i = 0; i < 12 && !listed; i++) {
        const r = await page.request.get(`/sponsor-a-child?v=${Date.now()}`);
        listed = (await r.text()).includes(QA_CHILD);
        if (!listed) await page.waitForTimeout(5000);
      }
      evidence(`sponsorships set inactive: ${n}; ${QA_CHILD} listed again: ${listed}`);
      expect(listed, `${QA_CHILD} back on /sponsor-a-child`).toBe(true);
      await a.close(); await ctx.close();
    }
  });

  test(...tc('TC-AP-04-011', 'refund of a gift paid with 4000…5126: Stripe accepts the refund, then it fails ~2 min later; the ledger must not keep the debit'), async ({ browser }) => {
    failIf(!hasStripeSandbox(), 'Blocked: needs the Stripe sandbox key to see the refund fail');
    const { ctx, page } = await donorCtx(browser);
    const a = await adminCtx(browser);
    const { dn } = await pay(page, { cause: 'Education', amount: '1', frequency: 'One-Time', name: 'QA Donor Test', email: env.DONOR_EMAIL }, 'refundfail', CARD.refundFails);
    const d0 = await mustSettle(a.page, dn);
    const before = await fundBalances(a.page);
    const f = new RefundForm(a.page); await f.open();
    await f.fill(dn, `QA ${STAMP} refund-failure probe (4000…5126)`);
    await clickAndSave(a.page, f.submit);
    let d = d0;
    for (let i = 0; i < 12; i++) { await a.page.waitForTimeout(5000); d = (await donationDetail(a.page, dn))!; if (/re_\w+/.test(d.refunds)) break; }
    const re = d.refunds.match(/re_\w+/)?.[0];
    expect(re, 'refund row with the Stripe reference').toBeTruthy();
    const debited = await fundBalances(a.page);
    // Stripe flips a 5126 refund from succeeded to failed after about two minutes.
    let st = '';
    for (let i = 0; i < 30 && st !== 'failed'; i++) { st = (await stripe.refund(re!)).status; if (st !== 'failed') await a.page.waitForTimeout(10_000); }
    expect(st, 'Stripe refund failed (test card behaviour)').toBe('failed');
    await a.page.waitForTimeout(30_000);
    d = (await donationDetail(a.page, dn))!;
    const after = await fundBalances(a.page);
    const activity = (await a.page.locator('main').innerText()).replace(/\s+/g, ' ');
    evidence(`Stripe ${re!.slice(0, 10)}… ${st}; ledger refunds: ${d.refunds.slice(0, 160)}; status ${d.status}; Education ${before.Education} → ${debited.Education} (refund accepted) → ${after.Education} (after Stripe failed it), credited ${d0.credited}`);
    expect.soft(d.refunds, 'ledger shows the refund failed').toMatch(/failed/i);
    expect.soft(activity, 'verified activity drops the debit ("failed refunds are omitted")').not.toContain(dn);
    expect(after.Education, 'Education back to its balance before the failed refund').toBeCloseTo(before.Education, 2);
    await a.close(); await ctx.close();
  });

  // ---------------------------------------------------------------------------------------------------------------
  // Webhook idempotency, renewals and failed renewals (owner decision 2026-12-11, NOTES Section 10): test-mode Stripe
  // API writes on THIS run's own QA donor gifts only (re-send a delivered event, bill a subscription now, switch it to
  // the always-decline test card). Every charge is refunded in-test; teardown refunds/cancels what a failure left.
  // ---------------------------------------------------------------------------------------------------------------

  test(...tc('TC-BS-05-034', 'QA donor $1 Education; its credited checkout.session.completed re-sent to the site webhook through Stripe (retry API): one credit, one row', ['TC-AP-04-015']), async ({ browser }) => {
    failIf(!hasStripeSandbox(), 'Blocked: needs the Stripe sandbox key to re-send the event');
    const { ctx, page } = await donorCtx(browser);
    const a = await adminCtx(browser);
    const { dn } = await pay(page, { cause: 'Education', amount: '1', frequency: 'One-Time', name: 'QA Donor Test', email: env.DONOR_EMAIL }, 'webhook');
    const d0 = await mustSettle(a.page, dn);
    const evt = d0.events.match(/evt_\w+/)?.[0];
    expect(evt, 'the crediting Stripe event is listed under Payment events').toBeTruthy();
    const ev = await stripe.event(evt!);
    flag('webhookEvt', evt!); flag('webhookEvtCreated', String(ev.created));
    const ep = await stripe.webhookEndpointFor(WEBHOOK_URL);
    const before = await fundBalances(a.page);
    await stripe.resendEvent(evt!, ep.id);
    flag('resent1', String(Date.now()));
    const d1 = await afterResend(a.page, dn, evt!);
    const after = await fundBalances(a.page);
    evidence(`${dn}: re-sent ${ev.type} ${evt!.slice(0, 12)}… (delivered ${Math.round(Date.now() / 1000 - ev.created)}s after it was created); credited ${d0.credited} → ${d1.d.credited}; crediting event rows ${credits(d0)} → ${credits(d1.d)}; ledger rows ${d1.rows}; Education ${before.Education} → ${after.Education}; pending_webhooks ${d1.pending}`);
    expect(d1.d.credited, 'credited amount unchanged').toBeCloseTo(d0.credited, 2);
    expect(credits(d1.d), 'still exactly one crediting payment event').toBe(1);
    expect(d1.rows, 'one ledger row for the gift').toBe(1);
    expect(d1.d.status, 'status unchanged').toBe(d0.status);
    // Other weekly files may move Education at the same time (2 workers), so the fund total is a soft check.
    expect.soft(after.Education, 'Education balance unchanged by the duplicate').toBeCloseTo(before.Education, 2);
    await a.close(); await ctx.close();
  });

  /** The crediting Stripe event of TC-BS-05-034's gift; when that case gave up on the webhook, its gift is re-checked here (O40 = this case fails). */
  async function webhookEvent(page: Page): Promise<string> {
    if (flag('webhookEvt')) return flag('webhookEvt')!;
    const d = await recordedGift(page, 'webhook', 'webhookSettled', 'TC-BS-05-034');
    const evt = d.events.match(/evt_\w+/)?.[0];
    expect(evt, 'the crediting Stripe event is listed under Payment events').toBeTruthy();
    flag('webhookEvt', evt!); flag('webhookEvtCreated', String((await stripe.event(evt!)).created));
    return evt!;
  }

  test(...tc('TC-BS-05-060', 'the same event re-sent again ≥ 5 min after it was created; Stripe re-signs a re-delivery, so this checks the "accepted only idempotently" half (a stale signature needs the webhook secret: manual)'), async ({ browser }) => {
    failIf(!hasStripeSandbox(), 'Blocked: needs the Stripe sandbox key to re-send the event');
    const w = gift('webhook');
    test.setTimeout(14 * 60_000); // waits out the 5-minute tolerance, then refunds
    const a = await adminCtx(browser);
    const evt = await webhookEvent(a.page);
    const wait = Number(flag('webhookEvtCreated')) * 1000 + 5 * 60_000 + 5000 - Date.now();
    if (wait > 0) await a.page.waitForTimeout(wait);
    const d0 = (await donationDetail(a.page, w!.dn))!;
    const before = await fundBalances(a.page);
    await stripe.resendEvent(evt!, (await stripe.webhookEndpointFor(WEBHOOK_URL)).id);
    const d1 = await afterResend(a.page, w!.dn, evt!);
    const after = await fundBalances(a.page);
    evidence(`${w!.dn}: ${evt!.slice(0, 12)}… re-sent ${Math.round(Date.now() / 1000 - Number(flag('webhookEvtCreated')))}s after creation; credited ${d0.credited} → ${d1.d.credited}; crediting rows ${credits(d1.d)}; ledger rows ${d1.rows}; Education ${before.Education} → ${after.Education}; pending_webhooks ${d1.pending}`);
    try {
      expect(d1.d.credited, 'no second credit').toBeCloseTo(d0.credited, 2);
      expect(credits(d1.d), 'one crediting event').toBe(1);
      expect(d1.rows).toBe(1);
      expect.soft(after.Education, 'Education unchanged').toBeCloseTo(before.Education, 2);
    } finally {
      const r = await refund(a.page, w!.dn, 'donor-payments refund (webhook idempotency gift)');
      flag('webhookRefunded', /No refund rows/.test(r.d.refunds) ? '0' : '1');
      await a.close();
    }
  });

  test(...tc('TC-AP-04-014', 'the run\'s gift, now Refunded (terminal): its checkout.session.completed re-sent; listed under Ignored terminal events, gift not re-credited'), async ({ browser }) => {
    failIf(!hasStripeSandbox(), 'Blocked: needs the Stripe sandbox key to re-send the event');
    test.setTimeout(6 * 60_000);
    const w = gift('webhook');
    const a = await adminCtx(browser);
    const evt = await webhookEvent(a.page);
    if (flag('webhookRefunded') !== '1') { // TC-BS-05-060 did not get to its refund: refund here, the case needs a terminal gift
      const r = await refund(a.page, w!.dn, 'donor-payments refund (webhook idempotency gift)');
      flag('webhookRefunded', /No refund rows/.test(r.d.refunds) ? '0' : '1');
      expect(flag('webhookRefunded'), `${w!.dn} refunded (terminal) before the replay`).toBe('1');
    }
    const d0 = (await donationDetail(a.page, w!.dn))!;
    const before = await fundBalances(a.page);
    await stripe.resendEvent(evt!, (await stripe.webhookEndpointFor(WEBHOOK_URL)).id);
    const d1 = await afterResend(a.page, w!.dn, evt!);
    const after = await fundBalances(a.page);
    const ignored = await ignoredEvents(a.page);
    const line = ignored.match(new RegExp(`${w!.dn}[^]{0,120}?${evt}[^]{0,40}`))?.[0] ?? '';
    evidence(`${w!.dn} ${d0.status} → ${d1.d.status}; credited ${d0.credited} → ${d1.d.credited}; crediting rows ${credits(d0)} → ${credits(d1.d)}; Education ${before.Education} → ${after.Education}; Ignored terminal events: ${line || `not listed (${ignored.match(/\d+ recorded/)?.[0]})`}; pending_webhooks ${d1.pending}`);
    expect(d1.d.status, 'still Refunded').toBe(d0.status);
    expect(credits(d1.d), 'not credited again').toBe(credits(d0));
    expect.soft(after.Education, 'Education unchanged').toBeCloseTo(before.Education, 2);
    expect(line, 'the replayed event is listed under Ignored terminal events').not.toBe('');
    await a.close();
  });

  test(...tc('TC-AP-04-016', 'QA donor $1 monthly Education (doc: test clock, which can\'t hold a Checkout customer); renewed through the Stripe API by a trial ending in 60 s (a real subscription_cycle invoice): new completed ledger row, fund credited again'), async ({ browser }) => {
    failIf(!hasStripeSandbox(), 'Blocked: needs the Stripe sandbox key to bill the subscription');
    test.setTimeout(15 * 60_000);
    const { ctx, page } = await donorCtx(browser);
    const a = await adminCtx(browser);
    const { dn } = await pay(page, { cause: 'Education', amount: '1', frequency: 'Monthly', name: 'QA Donor Test', email: env.DONOR_EMAIL }, 'monthly');
    const m = gift('monthly')!;
    expect(m.sub, 'subscription recorded').toBeTruthy();
    await mustSettle(a.page, dn);
    const known = new Set((await new DonationsPage(a.page).allRows(1)).map(r => r.id));
    const seen = new Set((await stripe.invoices(m.sub!)).map(i => i.id));
    const before = await fundBalances(a.page);
    const since = Date.now() / 1000 - 60;
    const inv = await renewal$(a.page, m.sub!, seen, x => x.status === 'paid');
    expect(inv?.status, 'Stripe billed and paid the renewal invoice').toBe('paid');
    const pis = await stripe.invoicePaymentIntents(inv!.id);
    record({ dn, kind: 'monthly', pis });
    // The site's ledger: a new completed QA donor row for $1.00 Education (newest first, page 1).
    let renewal: { id: string; status: string } | undefined; let d: DonationDetail | null = null;
    for (let i = 0; i < 24 && !(d && d.credited > 0); i++) {
      await a.page.waitForTimeout(5000);
      renewal ??= (await new DonationsPage(a.page).allRows(1)).find(r => !known.has(r.id) && /QA Donor Test/.test(r.donor) && /\$1\.00/.test(r.gross) && /Education/.test(r.fund));
      if (renewal) { record({ dn: renewal.id, kind: 'renewal' }); d = await donationDetail(a.page, renewal.id); }
    }
    const after = await fundBalances(a.page);
    const ev = (await stripe.events(since, 'invoice.paid')).find(e => e.data.object.id === inv!.id);
    const parent = await donationDetail(a.page, dn);
    flag('renewalRecorded', d && d.credited > 0 ? '1' : '0');
    evidence(`${dn} sub billed now: invoice ${inv!.billing_reason} $${inv!.amount_paid / 100} paid; invoice.paid ${ev ? `pending_webhooks=${ev.pending_webhooks}` : 'event not found'}; renewal ledger row: ${renewal ? `${renewal.id} ${d?.status} credited ${d?.credited}` : 'none after 120 s'}; parent ${dn} payment events: ${parent?.events.slice(14, 200)}; Education ${before.Education} → ${after.Education}`);
    try {
      expect(renewal?.id, 'a new ledger row for the renewal').toBeTruthy();
      expect(d?.credited ?? 0, 'renewal credited to Education').toBeGreaterThan(0);
      expect(d?.status, 'renewal completed').toMatch(PAID);
    } finally {
      // Undo the renewal charge: through the ledger when the site recorded it, else in Stripe.
      if (d && d.credited > 0) await refund(a.page, renewal!.id, 'donor-payments refund (renewal)');
      else for (const pi of pis) evidence(`renewal ${pi.slice(0, 10)}… not in the ledger: Stripe refund ${await stripe.refundPaymentIntent(pi)}`);
      await a.close(); await ctx.close();
    }
  });

  test(...tc('TC-DP-09-007', 'the run\'s monthly gift switched to the always-decline test card (pm_card_chargeCustomerFail) and billed now: past-due/failed state on Recurring and a donor notice; then cancelled + refunded'), async ({ browser }) => {
    const m = gift('monthly');
    failIf(!m?.sub, 'Blocked: TC-AP-04-016 created no subscription');
    const { ctx, page } = await donorCtx(browser);
    const a = await adminCtx(browser);
    test.setTimeout(15 * 60_000);
    const t0 = new Date();
    try {
      const seen = new Set((await stripe.invoices(m!.sub!)).map(i => i.id));
      await stripe.useDeclineCard(m!.sub!);
      const inv = await renewal$(a.page, m!.sub!, seen, x => x.attempt_count > 0);
      const billed = inv?.billing_reason ?? 'no renewal invoice';
      const sub = await stripe.subscription(m!.sub!);
      let ev: Awaited<ReturnType<typeof stripe.events>>[number] | undefined;
      for (let i = 0; i < 12 && !ev; i++) {
        ev = (await stripe.events(t0.getTime() / 1000 - 60, 'invoice.payment_failed')).find(e => e.data.object.id === inv?.id);
        if (!ev) await a.page.waitForTimeout(5000);
      }
      await a.page.waitForTimeout(10_000);
      if (ev) ev = await stripe.event(ev.id);
      // The portal: the monthly Education card (newest first) should show a payment problem.
      let card = '';
      for (let i = 0; i < 12; i++) {
        await page.goto('/portal/recurring'); await page.waitForLoadState('load');
        card = (await recurringCard(page, /Education — \$1\.00 \/ monthly/i).first().innerText().catch(() => '')).replace(/\s+/g, ' ');
        if (FAILED.test(card)) break;
        await page.waitForTimeout(5000);
      }
      await page.goto('/portal'); await page.waitForLoadState('load');
      const overview = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
      const bell = (await page.getByRole('link', { name: /notification/i }).first().getAttribute('aria-label').catch(() => null)) ?? '';
      let mails = '';
      if (hasMailbox()) {
        await page.waitForTimeout(30_000);
        mails = (await searchMail({ to: env.DONOR_EMAIL, since: new Date(t0.getTime() - 60_000) }).catch(() => []))
          .map(x => x.subject).filter(s => /fail|declin|unsuccessful|past due|update.*payment|problem/i.test(s)).join(' | ');
      }
      evidence(`renewal invoice (${billed}); invoice ${inv?.status} attempts ${inv?.attempt_count}; Stripe sub ${sub.status}; invoice.payment_failed ${ev ? `pending_webhooks=${ev.pending_webhooks}` : 'not found'}; card: ${card.slice(0, 160)}; overview notice: ${overview.match(/[^.]*(fail|declin|past due|update your payment)[^.]*\./i)?.[0] ?? '-'}; bell "${bell}"; emails: ${mails || '-'}`);
      expect(sub.status, 'Stripe: subscription past due after the declined renewal').toMatch(/past_due|unpaid|incomplete/);
      expect(card, 'Recurring shows the failed payment / past-due state').toMatch(FAILED);
      expect.soft(FAILED.test(overview) || !!mails, 'the donor is told (portal notice or email)').toBe(true);
    } finally {
      evidence(`cancel ${m!.sub!.slice(0, 12)}…: ${await stripe.cancelSubscription(m!.sub!).catch(e => String(e.message).slice(0, 80))}`);
      const d = await donationDetail(a.page, m!.dn);
      if (d && d.credited > 0 && /No refund rows/.test(d.refunds)) await refund(a.page, m!.dn, 'donor-payments refund (monthly)');
      await a.close(); await ctx.close();
    }
  });
});

const WEBHOOK_URL = `${env.BASE_URL}/api/stripe/webhook`;
const FAILED = /past[_ ]?due|payment failed|failed|declined|unpaid|update (your )?payment|action required|incomplete/i;
/**
 * Renews a test subscription now (trial ending in 60 s → a subscription_cycle invoice; if Stripe hasn't billed it after
 * 6 min, billing_cycle_anchor=now instead) and returns the new invoice once `done` holds (or the last one seen).
 */
async function renewal$(a: Page, sub: string, seen: Set<string>, done: (i: StripeInvoice) => boolean): Promise<StripeInvoice | null> {
  const fresh = async () => (await stripe.invoices(sub)).find(x => !seen.has(x.id) && (x.amount_due > 0 || x.billing_reason === 'subscription_cycle')) ?? null;
  await stripe.renewSoon(sub);
  let inv: StripeInvoice | null = null;
  for (const [ms, fallback] of [[6 * 60_000, true], [90_000, false]] as const) {
    const end = Date.now() + ms;
    while (Date.now() < end && !(inv && done(inv))) { await a.waitForTimeout(10_000); inv = await fresh(); }
    if (inv && done(inv)) break;
    if (fallback) { console.log('[evidence] trial end not billed after 6 min: billing_cycle_anchor=now instead'); await stripe.billNow(sub).catch(() => undefined); }
  }
  return inv;
}
/** Payment events that credited the fund. */
const credits = (d: DonationDetail): number => (d.events.match(/payment\.succeeded credited/g) ?? []).length;
/** The ledger's "Ignored terminal events" section text. */
async function ignoredEvents(a: Page): Promise<string> {
  const l = new DonationsPage(a); await l.open();
  return ((await (await l.expand('Ignored terminal events')).innerText())).replace(/\s+/g, ' ');
}
/** Waits for Stripe to deliver the re-sent event (pending_webhooks 0, up to 60 s), then reads the gift and its ledger rows. */
async function afterResend(a: Page, dn: string, evt: string): Promise<{ d: DonationDetail; rows: number; pending: number }> {
  let pending = -1;
  for (let i = 0; i < 12; i++) { await a.waitForTimeout(5000); pending = (await stripe.event(evt)).pending_webhooks; if (pending === 0 && i >= 2) break; }
  const d = (await donationDetail(a, dn))!;
  await a.goto(`/admin/donations?q=${encodeURIComponent(dn)}`);
  await a.getByText(/Showing \d|No matching donations|No donations/).first().waitFor({ timeout: 30_000 });
  const rows = await a.locator('main table').first().locator('tbody tr').filter({ hasText: dn }).count();
  return { d, rows, pending };
}

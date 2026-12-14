import type { Browser } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { openCheckout, type CheckoutOptions } from '../../src/pages/public/StripeCheckout';
import { DonationsPage, type LedgerRow } from '../../src/pages/admin/AdminPages';
import { stripe, hasStripeSandbox, publicIdOf, type StripeSession } from '../../src/utils/stripe';
import { failIf } from '../../src/utils/blocked';

/**
 * WEEKLY, Stripe sandbox (STRIPE_SECRET_KEY = sk_test_). Opens real site-created Checkout sessions and reads them back
 * through Stripe's documented API to check what the site asked Stripe for (amount, currency, fund, frequency, links,
 * DN reference), then expires them. Nothing is paid: completing a Checkout needs a person (NOTES 2026-12-03), so
 * paid-gift outcomes (ledger "completed", fund credit, receipts, refunds) are not covered here.
 * Gifts use a dedicated QA alias (+stripe@) and $1 amounts. Every session is expired in `finally`.
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 180_000 });
test.beforeEach(() => failIf(!hasStripeSandbox(), 'Not applicable: STRIPE_SECRET_KEY (sk_test_) is not configured'));

const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });
const email = () => env.ORG_EMAIL.replace(/\+[^@]*@/, '+stripe@');
const WEBHOOK_EVENTS = ['checkout.session.completed', 'invoice.paid', 'invoice.payment_failed', 'customer.subscription.updated', 'customer.subscription.deleted'];

/** Opens Checkout through the real /donate form, returns the Stripe session as Stripe stores it. */
async function open(page: import('@playwright/test').Page, o: Omit<CheckoutOptions, 'email'>) {
  const c = await openCheckout(page, { name: 'QA Weekly Stripe', ...o, email: email() });
  const id = c.sessionId();
  expect(id, 'test-mode session id in the Checkout URL').toMatch(/^cs_test_/);
  return { checkout: c, session: await stripe.session(id) };
}
async function expireQuietly(s?: StripeSession) {
  if (!s) return;
  const now = await stripe.session(s.id).catch(() => undefined);
  if (now?.status === 'open') await stripe.expire(s.id).catch(() => undefined);
}
async function ledgerRow(browser: Browser, publicId: string): Promise<LedgerRow | null> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE });
  try { return await new DonationsPage(await ctx.newPage()).row(publicId); } finally { await ctx.close(); }
}

test.describe('BS-05 Stripe sandbox: what the site sends to Stripe (never paid)', () => {
  test(...tc('TC-BS-05-061', 'unpaid half: session vs ledger row (amount, USD, fund, frequency, DN, email, links); paid-gift totals need a person'), async ({ page, browser }) => {
    let s: StripeSession | undefined;
    try {
      ({ session: s } = await open(page, { cause: 'Education', amount: '1', frequency: 'One-Time' }));
      const dn = publicIdOf(s);
      const [li] = await stripe.lineItems(s.id);
      evidence(`${dn}: mode ${s.mode}, ${s.amount_total} ${s.currency}, line "${li?.description}", metadata keys ${Object.keys(s.metadata).join('+')}`);
      expect(s.livemode, 'sandbox session').toBe(false);
      expect(dn, 'DN-… reference in session metadata').toMatch(/^DN-\w+$/);
      expect(s.metadata.donationId, 'ledger UUID in session metadata').toMatch(/^[0-9a-f-]{36}$/);
      expect(s.mode).toBe('payment');
      expect(s.currency).toBe('usd');
      expect(s.amount_total).toBe(100);
      expect(li?.description).toBe('Education');
      expect(li?.price.recurring, 'one-time price').toBeNull();
      expect((s.customer_details?.email ?? s.customer_email ?? '').toLowerCase(), 'donor email carried to Stripe').toBe(email().toLowerCase());
      expect(s.success_url ?? '').toContain(`donation=${dn}`);
      expect(s.cancel_url ?? '').toMatch(new RegExp(`/donate/return\\?donation=${dn}&status=cancelled`));
      const row = await ledgerRow(browser, dn);
      evidence(`ledger: ${row ? `${row.gross} | ${row.fund} | ${row.restricted} | ${row.status}` : 'no row'}`);
      expect(row, `ledger row for ${dn}`).not.toBeNull();
      expect(row!.gross).toBe('$1.00');
      expect(row!.fund).toBe('Education');
      expect(row!.status, 'unpaid session stays unconfirmed').toMatch(/Pending/i);
      expect(row!.receipt, 'no receipt number before payment').toMatch(/No receipt number|Pending/i);
      // Anonymous / tribute live only in the site's record (Stripe holds the DN id): reconcile through the DN id.
    } finally { await expireQuietly(s); }
  });

  for (const [id, frequency, interval, count] of [
    ['TC-BS-05-026', 'Monthly', 'month', 1],
    ['TC-BS-05-027', 'Quarterly', 'month', 3],
    ['TC-BS-05-028', 'Annual', 'year', 1],
  ] as const) {
    test(...tc(id, `Stripe half: ${frequency} $1 opens a subscription Checkout (every ${count} ${interval}); paying and the next charge date need a person`), async ({ page, browser }) => {
      let s: StripeSession | undefined;
      try {
        ({ session: s } = await open(page, { cause: 'General', amount: '1', frequency }));
        const [li] = await stripe.lineItems(s.id);
        const rec = li?.price.recurring;
        evidence(`${publicIdOf(s)}: mode ${s.mode}, ${li?.price.unit_amount} ${li?.price.currency}, recurring ${rec ? `${rec.interval_count}×${rec.interval}` : 'none'}`);
        expect(s.mode, 'subscription Checkout').toBe('subscription');
        expect(rec, 'recurring price').not.toBeNull();
        expect(rec!.interval).toBe(interval);
        expect(rec!.interval_count).toBe(count);
        expect(li!.price.unit_amount).toBe(100);
        expect(li!.price.currency).toBe('usd');
        expect(publicIdOf(s)).toMatch(/^DN-/);
        const row = await ledgerRow(browser, publicIdOf(s));
        expect(row?.status ?? 'no row', 'ledger row exists and is unpaid').toMatch(/Pending/i);
      } finally { await expireQuietly(s); }
    });
  }

  test(...tc('TC-BS-05-053', 'session expired through the Stripe API instead of waiting 24 h'), async ({ page, browser }) => {
    let s: StripeSession | undefined;
    try {
      const o = await open(page, { cause: 'Education', amount: '1' });
      s = o.session;
      const url = page.url();
      const expired = await stripe.expire(s.id);
      expect(expired.status).toBe('expired');
      expect(expired.payment_status).toBe('unpaid');
      // Stripe's own page may still render its form after an API expiry (observed 2026-12-03; the refusal comes on
      // submit). That is Stripe's UI, not the site's, so only the session state and the ledger are asserted.
      await page.goto(url);
      await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);
      evidence(`Stripe page after expiry: ${(await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 120)}`);
      expect((await stripe.session(s.id)).status, 'session stays expired').toBe('expired');
      const row = await ledgerRow(browser, publicIdOf(s));
      evidence(`ledger after expiry: ${row?.status ?? 'no row'}`);
      expect(row?.status ?? 'no row', 'expired session never shows as paid').not.toMatch(/Completed|Confirmed|Paid|Succeeded/i);
    } finally { await expireQuietly(s); }
  });

  test(...tc('TC-BS-05-062', 'API half: endpoint URL, enabled, sandbox, events; no deliveries left pending (the delivery log itself is Dashboard-only)'), async () => {
    const want = `${env.BASE_URL}/api/stripe/webhook`;
    const eps = await stripe.webhookEndpoints();
    const ep = eps.find(e => e.url === want);
    evidence(`endpoints: ${eps.map(e => `${e.url} [${e.status}] ${e.enabled_events.length} events`).join('; ')}`);
    expect(ep, `endpoint ${want}`).toBeDefined();
    expect(ep!.status).toBe('enabled');
    expect(ep!.livemode).toBe(false);
    expect(ep!.enabled_events.includes('*') ? WEBHOOK_EVENTS : ep!.enabled_events, 'subscribed events').toEqual(expect.arrayContaining(WEBHOOK_EVENTS));
    // Events from the last 7 days that the endpoint receives, older than 1 h, must have no deliveries left pending.
    const since = Date.now() / 1000 - 7 * 86400;
    const events = (await stripe.events(since)).filter(e => WEBHOOK_EVENTS.includes(e.type) && e.created < Date.now() / 1000 - 3600);
    evidence(`${events.length} subscribed events in 7 days; pending: ${events.filter(e => e.pending_webhooks > 0).map(e => e.type).join(', ') || 'none'}`);
    expect(events.filter(e => e.pending_webhooks > 0).map(e => `${e.type} ${e.id}`), 'events still waiting for delivery').toEqual([]);
  });
});

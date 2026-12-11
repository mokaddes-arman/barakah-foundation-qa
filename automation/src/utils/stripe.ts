import { env } from '../config/env';

/**
 * Minimal Stripe API client for the SANDBOX key (`STRIPE_SECRET_KEY`, `sk_test_`), documented endpoints only.
 * Reads sessions, line items, webhook endpoints and events, expires open test sessions and cancels test subscriptions
 * the QA run created. It never creates or confirms payments (those go through the hosted Checkout form, NOTES 2026-12-03).
 * Owner decision 2026-12-11 (NOTES Section 10): on the run's OWN QA gifts only, it may also re-send a delivered event to
 * the site's webhook, bill a test subscription now, switch it to the always-decline test card, and refund charges the
 * site did not record. Every write first checks that the object is test mode (livemode false).
 * Prefer checking results on the site; use this only where the site can't show or undo something (owner, 2026-12-03).
 * The key is never logged; errors carry only the HTTP status and Stripe's message.
 */
const API = 'https://api.stripe.com/v1';

export const hasStripeSandbox = (): boolean => !!env.opt('STRIPE_SECRET_KEY')?.startsWith('sk_test_');

function key(): string {
  const k = env.opt('STRIPE_SECRET_KEY');
  if (!k?.startsWith('sk_test_')) throw new Error('STRIPE_SECRET_KEY is missing or not a sandbox (sk_test_) key');
  return k;
}

async function call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, form?: Record<string, string>): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${key()}` };
  if (form) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  const r = await fetch(`${API}${path}`, { method, headers, body: form ? new URLSearchParams(form).toString() : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Stripe ${method} ${path.split('?')[0]} → ${r.status}: ${j?.error?.message ?? 'error'}`);
  return j as T;
}

export interface StripePrice { unit_amount: number | null; currency: string; recurring: { interval: string; interval_count: number } | null }
export interface StripeLineItem { description: string; amount_total: number; quantity: number; price: StripePrice }
export interface StripeSession {
  id: string; mode: 'payment' | 'subscription' | 'setup'; status: 'open' | 'complete' | 'expired';
  payment_status: string; amount_total: number | null; currency: string; livemode: boolean;
  metadata: Record<string, string>; success_url: string | null; cancel_url: string | null;
  customer_email: string | null; customer_details: { email: string | null } | null; customer: string | null; subscription: string | null; expires_at: number; url: string | null;
}
export interface StripeWebhookEndpoint { id: string; url: string; status: string; enabled_events: string[]; livemode: boolean }
export interface StripeEvent { id: string; type: string; created: number; pending_webhooks: number; livemode: boolean; data: { object: { id?: string; metadata?: Record<string, string>; billing_reason?: string; subscription?: string } } }
export interface StripeSubscription {
  id: string; status: string; livemode: boolean; cancel_at_period_end: boolean; pause_collection: { behavior: string } | null;
  customer: string; default_payment_method: string | null; latest_invoice: string | null;
}
export interface StripeInvoice { id: string; status: string; amount_paid: number; amount_due: number; billing_reason: string; livemode: boolean; created: number; attempt_count: number }

/** Refuses a live-mode object (defence in depth: the key is already sk_test_). */
const testOnly = <T extends { livemode: boolean }>(o: T, what: string): T => { if (o.livemode) throw new Error(`refusing: ${what} is live mode`); return o; };

export const stripe = {
  session: (id: string) => call<StripeSession>('GET', `/checkout/sessions/${encodeURIComponent(id)}`),
  lineItems: async (id: string) =>
    (await call<{ data: StripeLineItem[] }>('GET', `/checkout/sessions/${encodeURIComponent(id)}/line_items?expand[]=data.price`)).data,
  /** Test sessions created since `sinceSec` (newest first, up to 100). */
  sessionsSince: async (sinceSec: number) =>
    (await call<{ data: StripeSession[] }>('GET', `/checkout/sessions?limit=100&created[gte]=${Math.floor(sinceSec)}`)).data,
  webhookEndpoints: async () => (await call<{ data: StripeWebhookEndpoint[] }>('GET', '/webhook_endpoints')).data,
  events: async (sinceSec: number, type?: string) =>
    (await call<{ data: StripeEvent[] }>('GET', `/events?limit=100&created[gte]=${Math.floor(sinceSec)}${type ? `&type=${type}` : ''}`)).data,
  /** Expires an OPEN test-mode session (documented API). Refuses anything else. */
  async expire(id: string): Promise<StripeSession> {
    if (!id.startsWith('cs_test_')) throw new Error('refusing to expire a non-test session');
    return call<StripeSession>('POST', `/checkout/sessions/${encodeURIComponent(id)}/expire`);
  },
  /**
   * Cancels active TEST subscriptions whose customer email passes `isOurs` (the site has no admin cancel, and the
   * QA donor can't sign in yet). Returns the cancelled ids. Stripe then sends customer.subscription.deleted to the site.
   */
  /** One TEST subscription (status, pause_collection, cancel_at_period_end, customer, default card, latest invoice). */
  subscription: (id: string) => call<StripeSubscription>('GET', `/subscriptions/${encodeURIComponent(id)}`),
  event: (id: string) => call<StripeEvent>('GET', `/events/${encodeURIComponent(id)}`),
  /** Invoices of one subscription, newest first. */
  invoices: async (subId: string) =>
    (await call<{ data: StripeInvoice[] }>('GET', `/invoices?limit=20&subscription=${encodeURIComponent(subId)}`)).data,
  /** PaymentIntent ids that paid (or tried to pay) one invoice (API 2026: invoice.payments, not invoice.payment_intent). */
  invoicePaymentIntents: async (invoiceId: string) =>
    (await call<{ data: { status: string; payment: { type: string; payment_intent?: string } }[] }>(
      'GET', `/invoice_payments?limit=10&invoice=${encodeURIComponent(invoiceId)}`)).data
      .map(p => p.payment.payment_intent).filter((x): x is string => !!x),
  /** The test-mode endpoint Stripe delivers to for `url`. */
  async webhookEndpointFor(url: string): Promise<StripeWebhookEndpoint> {
    const e = (await stripe.webhookEndpoints()).find(x => x.url === url && !x.livemode);
    if (!e) throw new Error(`no test-mode webhook endpoint for ${url}`);
    return e;
  },
  /**
   * Re-sends a delivered TEST event to one endpoint (what "Resend" in the Stripe dashboard and `stripe events resend`
   * do). Stripe signs the re-delivery with a fresh timestamp.
   */
  async resendEvent(eventId: string, endpointId: string): Promise<void> {
    testOnly(await stripe.event(eventId), eventId);
    await call('POST', `/events/${encodeURIComponent(eventId)}/retry`, { webhook_endpoint: endpointId });
  },
  /** Bills a TEST subscription now (new invoice, charged at once) instead of at its next period. */
  async billNow(subId: string): Promise<StripeSubscription> {
    testOnly(await stripe.subscription(subId), subId);
    return call<StripeSubscription>('POST', `/subscriptions/${encodeURIComponent(subId)}`,
      { billing_cycle_anchor: 'now', proration_behavior: 'none' });
  },
  /**
   * Makes a TEST subscription renew within about a minute, the way a real renewal does: a trial ending `inSec` from now
   * (no proration), after which Stripe starts the next period and bills it (billing_reason subscription_cycle).
   */
  async renewSoon(subId: string, inSec = 60): Promise<StripeSubscription> {
    testOnly(await stripe.subscription(subId), subId);
    return call<StripeSubscription>('POST', `/subscriptions/${encodeURIComponent(subId)}`,
      { trial_end: String(Math.floor(Date.now() / 1000) + inSec), proration_behavior: 'none' });
  },
  /** Makes Stripe's "attaches, then every charge fails" test card the TEST subscription's default payment method. */
  async useDeclineCard(subId: string): Promise<string> {
    const s = testOnly(await stripe.subscription(subId), subId);
    const pm = await call<{ id: string; livemode: boolean }>('POST', '/payment_methods/pm_card_chargeCustomerFail/attach', { customer: s.customer });
    testOnly(pm, 'payment method');
    await call('POST', `/subscriptions/${encodeURIComponent(subId)}`, { default_payment_method: pm.id });
    return pm.id;
  },
  /**
   * Full refund of one TEST PaymentIntent the site did not record (so its admin ledger can't refund it).
   * Returns 'refunded', 'already refunded' or 'not paid'.
   */
  async refundPaymentIntent(piId: string): Promise<string> {
    const pi = testOnly(await call<{ id: string; status: string; livemode: boolean; amount_received: number; latest_charge: string | null }>(
      'GET', `/payment_intents/${encodeURIComponent(piId)}`), piId);
    if (pi.status !== 'succeeded' || !pi.latest_charge) return 'not paid';
    const ch = await call<{ refunded: boolean; amount_refunded: number }>('GET', `/charges/${encodeURIComponent(pi.latest_charge)}`);
    if (ch.refunded || ch.amount_refunded >= pi.amount_received) return 'already refunded';
    await call('POST', '/refunds', { payment_intent: piId });
    return 'refunded';
  },
  /** Cancels ONE test subscription by id, now (teardown safety net of tests/weekly/donor-payments.spec.ts). */
  /** A test refund (read only), e.g. to see a 4000…5126 refund turn `failed`. */
  refund: (id: string) => call<{ id: string; status: string; amount: number; livemode: boolean }>('GET', `/refunds/${encodeURIComponent(id)}`),
  async cancelSubscription(id: string): Promise<string> {
    const s = await stripe.subscription(id);
    if (s.livemode) throw new Error('refusing to cancel a live-mode subscription');
    if (s.status === 'canceled') return 'already canceled';
    await call('DELETE', `/subscriptions/${encodeURIComponent(id)}`);
    return 'canceled';
  },
  async cancelSubscriptions(isOurs: (email: string) => boolean): Promise<string[]> {
    const subs = (await call<{ data: { id: string; livemode: boolean; customer: { email?: string | null } }[] }>(
      'GET', '/subscriptions?status=active&limit=100&expand[]=data.customer')).data;
    const ours = subs.filter(x => !x.livemode && isOurs(x.customer?.email ?? ''));
    for (const x of ours) await call('DELETE', `/subscriptions/${encodeURIComponent(x.id)}`);
    return ours.map(x => x.id);
  },
};

/** True for the automation's own aliases of ORG_EMAIL (never the QA donor or real donors). */
export function isAutomationAlias(email: string, tags = ['checkout', 'formula', 'stripe', 'pay', 'guest']): boolean {
  const base = env.ORG_EMAIL.replace(/\+[^@]*@/, '@').toLowerCase();
  const m = email.toLowerCase().match(/^([^+@]+)\+([a-z0-9-]+)@(.+)$/);
  return !!m && tags.includes(m[2]) && `${m[1]}@${m[3]}` === base;
}

/** The DN-… public ID the site stores on its Checkout session. */
export const publicIdOf = (s: StripeSession): string => s.metadata?.publicId ?? '';

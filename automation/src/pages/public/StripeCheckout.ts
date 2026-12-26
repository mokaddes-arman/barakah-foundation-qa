import type { Frame, Locator, Page } from '@playwright/test';
import { DonatePage } from './PublicPages';

/**
 * Stripe-hosted Checkout (test mode), read-only. Stripe's bot protection keeps the payment form hidden and disabled
 * for automated browsers, so tests only READ the page (amount, product, sandbox badge, prefilled email, Back link).
 * Never try to bypass that protection; completing payments needs a person (NOTES, 2026-12-02 / 2026-12-03).
 */
export class StripeCheckout {
  constructor(readonly page: Page) {}

  async waitUntilLoaded() {
    await this.page.waitForURL(/checkout\.stripe\.com\/.*cs_(test|live)_/, { timeout: 60_000 });
    await this.page.getByText(/\$[\d,]+\.\d{2}/).first().waitFor({ timeout: 60_000 });
  }
  /** cs_test_… / cs_live_… from the URL. */
  sessionId(): string { return this.page.url().match(/cs_(test|live)_[A-Za-z0-9]+/)?.[0] ?? ''; }
  isTestMode(): boolean { return this.sessionId().startsWith('cs_test_'); }
  async summaryText(): Promise<string> { return (await this.page.locator('body').innerText()).replace(/\s+/g, ' '); }
  /** The largest amount shown in the order summary, e.g. "$5.00". */
  async amount(): Promise<string> { return (await this.summaryText()).match(/\$[\d,]+\.\d{2}/)?.[0] ?? ''; }
  get backLink(): Locator { return this.page.locator('a[href]').filter({ hasText: /^$|back/i }).first(); }
  async cancelUrl(): Promise<string | null> {
    return this.page.locator('a[href*="barakahfoundationusa.com"]').first().getAttribute('href').catch(() => null);
  }
  private paymentFrame(): Frame | undefined { return this.page.frames().find(f => /elements-inner-(habanero|payment)/.test(f.url())); }
  private async form(): Promise<Frame> {
    for (let i = 0; i < 40; i++) {
      const f = this.paymentFrame();
      if (f && await f.locator('#billingAddress-nameInput').isVisible().catch(() => false)) return f;
      await this.page.waitForTimeout(500);
    }
    throw new Error('Stripe payment form not available (hidden or disabled for this browser): not bypassed');
  }
  /**
   * Pays with a Stripe TEST card (sandbox only; owner decision 2026-12-03). Fills the visible hosted form like a person
   * would; if Stripe hides or disables the form, this throws instead of working around it.
   */
  async payWithCard(card: string, name = 'QA Weekly Pay'): Promise<void> {
    if (!this.isTestMode()) throw new Error('refusing to pay a live-mode session');
    const f = await this.form();
    await f.getByText('Card', { exact: true }).first().click();
    await f.locator('#payment-numberInput').fill(card);
    await f.locator('#payment-expiryInput').fill('12 / 34');
    await f.locator('#payment-cvcInput').fill('123');
    await f.locator('#billingAddress-nameInput').fill(name);
    await f.locator('#billingAddress-addressLine1Input').fill('1 QA Test Street');
    await f.locator('#billingAddress-localityInput').fill('New York');
    await f.locator('#billingAddress-administrativeAreaInput').selectOption('NY');
    await f.locator('#billingAddress-postalCodeInput').fill('10001');
    // Since 2026-12-14 Checkout pre-ticks Link's "Save my information for faster checkout", which makes a mobile number required
    // ("Your phone number is incomplete"), so Pay never went through. A guest donor does not opt in to Link: untick it.
    await this.declineLink(f);
    await this.page.waitForTimeout(1000); // let Stripe validate the fields, as a person would pause
    const payBtn = f.getByRole('button', { name: /^(Pay|Subscribe|Donate)$/ });
    await payBtn.click();
    let first = await this.outcome(30_000);
    if (first === 'error' && /phone number/i.test(await this.paymentError(2_000))) { // Link re-ticked itself: untick and pay again
      await this.declineLink(f);
      await payBtn.click();
      first = await this.outcome(30_000);
    }
    if (first) return;
    // Nothing happened (no redirect, error or challenge): click once more, like a person would.
    await payBtn.click().catch(() => undefined);
    if (await this.outcome(60_000)) return;
    throw new Error('Stripe did not react to Pay (no redirect, error or 3-D Secure): not retried further');
  }
  /** Unticks Link's "Save my information for faster checkout" wherever Checkout renders it (payment frame or page). */
  private async declineLink(f: Frame): Promise<void> {
    const name = /save my (information|info)|faster checkout/i;
    for (const scope of [f, ...this.page.frames().filter(x => x !== f)]) {
      const box = scope.getByRole('checkbox', { name }).first();
      if (!(await box.count().catch(() => 0))) continue;
      if (await box.isChecked().catch(() => false)) {
        await box.uncheck({ timeout: 5_000 }).catch(async () => { await scope.getByText(name).first().click({ timeout: 5_000 }).catch(() => undefined); });
      }
      return;
    }
  }
  /** Waits for a visible result of Pay. Throws if Stripe shows a CAPTCHA (never solved or bypassed). */
  private async outcome(ms: number): Promise<'left' | 'error' | '3ds' | null> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (!/checkout\.stripe\.com/.test(this.page.url())) return 'left';
      if (this.page.frames().some(x => /3d_secure|three-ds|acs\.stripe/.test(x.url()))) return '3ds';
      const f = this.paymentFrame();
      if (f && await f.locator('[role="alert"], .p-FieldError').filter({ hasText: /\w/ }).count().catch(() => 0)) return 'error';
      for (const x of this.page.frames()) {
        if (/hcaptcha\.com/.test(x.url()) && /frame=challenge/.test(x.url()) && await x.locator('body').isVisible().catch(() => false)
          && await x.frameElement().then(e => e.isVisible()).catch(() => false)) {
          throw new Error('Stripe showed a CAPTCHA challenge: stopped (not bypassed)');
        }
      }
      await this.page.waitForTimeout(1000);
    }
    return null;
  }
  /** Error shown by the payment form (decline, expired card…), or '' after `ms`. */
  async paymentError(ms = 30_000): Promise<string> {
    const f = await this.form();
    const err = f.locator('[role="alert"], .p-FieldError, .FieldError, [class*="Error"]').filter({ hasText: /\w/ }).first();
    await err.waitFor({ timeout: ms }).catch(() => undefined);
    if (await err.count()) return (await err.innerText()).replace(/\s+/g, ' ').trim();
    const t = (await this.page.locator('body').innerText()).replace(/\s+/g, ' ');
    return t.match(/[^.]*\b(declined|insufficient|expired|could not be|failed)\b[^.]*\.?/i)?.[0]?.trim() ?? '';
  }
  /** Answers Stripe's TEST 3-D Secure page ("Complete" / "Fail"). Returns false if no challenge appeared. */
  async answer3ds(outcome: 'Complete' | 'Fail', ms = 45_000): Promise<boolean> {
    const end = Date.now() + ms;
    let clicked = false;
    while (Date.now() < end) {
      let open = false;
      for (const f of this.page.frames()) {
        const b = f.getByRole('button', { name: new RegExp(`^${outcome}( authentication)?$`, 'i') }).first();
        if (!(await b.isVisible().catch(() => false))) continue;
        open = true;
        await this.page.waitForTimeout(1000); // the dialog animates in; an early click is lost
        await b.click().catch(() => undefined);
        clicked = true;
        await this.page.waitForTimeout(2000);
      }
      if (clicked && !open) return true; // the challenge has closed after our click
      await this.page.waitForTimeout(1000);
    }
    return clicked;
  }
  /** Email prefilled into Checkout (lives in the payment-form iframe). */
  async prefilledEmail(): Promise<string> {
    for (let i = 0; i < 20; i++) {
      const f = this.paymentFrame();
      const v = f ? await f.locator('input[name="email"]').inputValue().catch(() => '') : '';
      if (v) return v;
      await this.page.waitForTimeout(500);
    }
    return '';
  }
}

export interface CheckoutOptions {
  cause?: string; amount?: string; name?: string; email: string;
  frequency?: 'One-Time' | 'Monthly' | 'Quarterly' | 'Annual';
}
/** Fills /donate and clicks Pay; returns the Checkout page once Stripe has loaded (creates one unpaid ledger row). */
export async function openCheckout(page: Page, o: CheckoutOptions): Promise<StripeCheckout> {
  // Stripe is live since 2026-12-26 (ci/stripe-live.json): a Checkout session would be a real one. QA_STRIPE=1 only on a sandbox.
  if (process.env.QA_STRIPE !== '1') throw new Error('Stripe is live (production) since 2026-12-26: Checkout cases are manual only (docs/qa/09-stripe-manual-tests.md). Set QA_STRIPE=1 only against a Stripe sandbox.');
  const d = new DonatePage(page); await d.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  if (o.cause) await d.selectCause(o.cause);
  if (o.frequency) await d.frequency(o.frequency).click();
  await d.otherAmount.fill(o.amount ?? '5');
  await d.fillDonor(o.name ?? 'QA Weekly Donate', o.email);
  await d.pay.click();
  const s = new StripeCheckout(page); await s.waitUntilLoaded();
  return s;
}

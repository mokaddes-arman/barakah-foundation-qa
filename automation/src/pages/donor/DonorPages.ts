import type { Locator, Page } from '@playwright/test';
import { BasePage, PasswordField } from '../BasePage';

/** Donor auth pages share field names and the error banner. */
abstract class DonorAuthPage extends BasePage {
  readonly email: Locator;
  readonly submit: Locator;
  constructor(page: Page) {
    super(page);
    this.email = page.locator('main input[name="email"]');
    this.submit = page.locator('main form button[type="submit"]');
  }
  /** All visible error/alert texts inside the form area. */
  async messages(): Promise<string> {
    await this.page.waitForTimeout(300);
    return (await this.main.locator('[role="alert"], .text-destructive, [aria-live]').allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
  }
}

export class DonorLoginPage extends DonorAuthPage {
  readonly path = '/portal/login';
  readonly password: PasswordField;
  readonly google: Locator;
  readonly forgotLink: Locator;
  readonly registerLink: Locator;
  constructor(page: Page) {
    super(page);
    const input = page.locator('main input[name="password"]');
    this.password = new PasswordField(input, page.locator('main').getByRole('button', { name: /show password|hide password/i }).first());
    this.google = page.getByRole('button', { name: /continue with google/i });
    this.forgotLink = page.getByRole('link', { name: /forgot password/i });
    this.registerLink = page.locator('main').getByRole('link', { name: /create an account|register|sign up/i }).first();
  }
  async signIn(email: string, password: string) {
    await this.email.fill(email);
    await this.password.input.fill(password);
    await this.submit.click();
  }
}

export class DonorRegisterPage extends DonorAuthPage {
  readonly path = '/portal/register';
  readonly fullName: Locator;
  readonly password: Locator;
  readonly confirm: Locator;
  readonly consent: Locator;
  readonly google: Locator;
  readonly toggles: Locator;
  readonly signInLink: Locator;
  constructor(page: Page) {
    super(page);
    this.fullName = page.locator('main input[name="name"]');
    this.password = page.locator('main input[name="password"]');
    this.confirm = page.locator('main input[name="confirmPassword"]');
    this.consent = page.locator('main input[name="consent"]');
    this.google = page.getByRole('button', { name: /sign up with google/i });
    this.toggles = page.locator('main').getByRole('button', { name: /show password|hide password/i });
    this.signInLink = page.locator('main').getByRole('link', { name: /^sign in$/i });
  }
  /** Fill with valid data; override single fields to test one rule at a time. Uses a non-deliverable example.com address. */
  async fill(o: Partial<{ name: string; email: string; password: string; confirm: string; consent: boolean }> = {}) {
    const pw = o.password ?? 'QaValidPass#2026';
    await this.fullName.fill(o.name ?? 'QA Validation');
    await this.email.fill(o.email ?? 'qa-validation@example.com');
    await this.password.fill(pw);
    await this.confirm.fill(o.confirm ?? pw);
    if (o.consent ?? true) await this.consent.check(); else await this.consent.uncheck();
  }
}

export class DonorForgotPasswordPage extends DonorAuthPage {
  readonly path = '/portal/forgot-password';
}

import type { Locator, Page } from '@playwright/test';
import { BasePage, PasswordField } from '../BasePage';

/* ---------- Logged-out auth pages ---------- */

abstract class OrgAuthPage extends BasePage {
  readonly form: Locator;
  readonly submit: Locator;
  readonly sidePanel: Locator;
  constructor(page: Page) {
    super(page);
    this.form = page.locator('main form').first();
    this.submit = this.form.locator('button[type="submit"]');
    this.sidePanel = page.locator('main');
  }
  /** Field-level error text linked to an input (via aria-describedby or the next error element). */
  async fieldError(input: Locator): Promise<string> {
    const ids = (await input.getAttribute('aria-describedby')) || '';
    const texts: string[] = [];
    for (const id of ids.split(/\s+/).filter(Boolean)) {
      const t = await this.page.locator(`[id="${id}"]`).innerText().catch(() => '');
      texts.push(t);
    }
    return texts.join(' ').trim();
  }
  async formText(): Promise<string> { return (await this.form.innerText()).replace(/\s+/g, ' '); }
}

export class OrgLoginPage extends OrgAuthPage {
  readonly path = '/organization/login';
  readonly email: Locator;
  readonly password: PasswordField;
  readonly forgotLink: Locator;
  readonly registerLink: Locator;
  constructor(page: Page) {
    super(page);
    this.email = this.form.locator('input[name="email"]');
    this.password = new PasswordField(this.form.locator('input[name="password"]'),
      this.form.getByRole('button', { name: /show password|hide password/i }));
    this.forgotLink = page.getByRole('link', { name: /forgot password/i });
    this.registerLink = page.locator('main').getByRole('link', { name: /^register$/i });
  }
  async signIn(email: string, password: string) {
    await this.email.fill(email);
    await this.password.input.fill(password);
    await this.submit.click();
  }
}

export class OrgRegisterPage extends OrgAuthPage {
  readonly path = '/organization/register';
  readonly legalName: Locator; readonly registrationNumber: Locator; readonly country: Locator; readonly phone: Locator;
  readonly contactName: Locator; readonly email: Locator; readonly password: Locator; readonly confirm: Locator;
  readonly consent: Locator; readonly toggles: Locator;
  constructor(page: Page) {
    super(page);
    this.legalName = this.form.locator('input[name="legalNameEnglish"]');
    this.registrationNumber = this.form.locator('input[name="registrationNumber"]');
    this.country = this.form.locator('select[name="country"]');
    this.phone = this.form.locator('input[name="phone"]');
    this.contactName = this.form.locator('input[name="fullName"]');
    this.email = this.form.locator('input[name="email"]');
    this.password = this.form.locator('input[name="password"]');
    this.confirm = this.form.locator('input[name="confirmPassword"]');
    this.consent = this.form.locator('input[name="consent"]');
    this.toggles = this.form.getByRole('button', { name: /show password|hide password/i });
  }
  /** Valid data with a non-deliverable example.com email; override one field per test. */
  async fill(o: Partial<{ legalName: string; country: string; contact: string; email: string; password: string; confirm: string; consent: boolean }> = {}) {
    const pw = o.password ?? 'QaValidPass#2026';
    await this.legalName.fill(o.legalName ?? 'QA Validation Org');
    if (o.country !== '') await this.country.selectOption({ label: o.country ?? 'Bangladesh' });
    await this.contactName.fill(o.contact ?? 'QA Validation');
    await this.email.fill(o.email ?? 'qa-validation@example.com');
    await this.password.fill(pw);
    await this.confirm.fill(o.confirm ?? pw);
    if (o.consent ?? true) await this.consent.check(); else await this.consent.uncheck();
  }
  async optgroupLabels(): Promise<string[]> { return this.country.locator('optgroup').evaluateAll(gs => gs.map(g => g.getAttribute('label') || '')); }
  async optgroupOptions(label: string): Promise<string[]> {
    return (await this.country.locator(`optgroup[label="${label}"] option`).allInnerTexts()).map(s => s.trim());
  }
}

export class OrgForgotPasswordPage extends OrgAuthPage {
  readonly path = '/organization/forgot-password';
  readonly email: Locator;
  constructor(page: Page) { super(page); this.email = this.form.locator('input[name="email"]'); }
  /** After a request the site replaces the form with the neutral message, so the whole main area is read then. */
  async formText(): Promise<string> { return (await ((await this.form.count()) ? this.form : this.page.locator('main')).innerText()).replace(/\s+/g, ' '); }
}

export class OrgResetPasswordPage extends OrgAuthPage {
  readonly path = '/organization/reset-password';
  readonly requestNewLink: Locator;
  constructor(page: Page) { super(page); this.requestNewLink = page.getByRole('link', { name: /request a new link/i }); }
}

/* ---------- Signed-in portal ---------- */

export const ORG_NAV = ['Home', 'Profile', 'Children', 'Updates', 'Funds', 'Documents', 'Messages'] as const;
export const ORG_ROUTES: Record<(typeof ORG_NAV)[number], string> = {
  Home: '/organization', Profile: '/organization/profile', Children: '/organization/children',
  Updates: '/organization/updates', Funds: '/organization/funds', Documents: '/organization/documents', Messages: '/organization/messages',
};

/** Header band, nav and sign-out shared by every signed-in org page. */
export class OrgPortalPage extends BasePage {
  readonly status: Locator;
  readonly signOut: Locator;
  constructor(page: Page, readonly path: string = '/organization') {
    super(page);
    this.status = page.getByText(/^Status:\s/).first();
    this.signOut = page.getByRole('button', { name: /sign out/i }).first();
  }
  /** Desktop and mobile navs both exist in the DOM; use whichever is visible at the current width. */
  navLink(name: string): Locator { return this.page.locator(`a[href="${ORG_ROUTES[name as keyof typeof ORG_ROUTES]}"]:visible`).first(); }
  async navHrefs(): Promise<string[]> {
    return this.page.locator('a[href^="/organization"]').evaluateAll(as => [...new Set(as.map(a => a.getAttribute('href') || ''))]);
  }
  kpi(label: RegExp): Locator { return this.page.getByText(label).first(); }
}

export class OrgChildrenPage extends OrgPortalPage {
  readonly openForm: Locator; readonly hideForm: Locator; readonly table: Locator;
  constructor(page: Page) {
    super(page, '/organization/children');
    this.openForm = page.getByRole('button', { name: /submit new child profile/i });
    this.hideForm = page.getByRole('button', { name: /hide form/i });
    this.table = page.locator('main table').first();
  }
  /** The "New profile submission" form. Returned profiles each render their own "Submit again for review" form. */
  get newForm(): Locator { return this.page.locator('main form', { has: this.page.getByRole('button', { name: 'Submit for review', exact: true }) }); }
  field(name: string): Locator { return this.newForm.locator(`[name="${name}"]`); }
  get submitForReview(): Locator { return this.newForm.getByRole('button', { name: 'Submit for review', exact: true }); }
  async showForm() { if (await this.openForm.isVisible()) await this.openForm.click(); }
  /** Fills every required field with clearly labelled QA data (consent defaults to a small PDF). Nothing is submitted. */
  async fillValid(files: { consent?: { name: string; mimeType: string; buffer: Buffer }; photo?: { name: string; mimeType: string; buffer: Buffer } }, story = 'QA TEST PROFILE - not a real child, automated validation probe.') {
    await this.showForm();
    await this.field('fullLegalName').fill('QA Probe Child (not a real person)');
    await this.field('guardianInfo').fill('QA test data, not a real guardian');
    await this.field('age').fill('9');
    await this.field('city').fill('QA Test City');
    await this.field('country').selectOption({ label: 'Bangladesh' });
    await this.field('program').selectOption({ label: 'Education' });
    await this.field('story').fill(story);
    if (files.consent) await this.field('consent').setInputFiles(files.consent);
    if (files.photo) await this.field('photo').setInputFiles(files.photo);
  }
  /** Rows in the org's own child list ("No child profiles submitted yet." when empty). */
  rows(): Locator { return this.table.locator('tbody tr').filter({ hasText: /SUB-|SP-|\d/ }); }
}

export class OrgUpdatesPage extends OrgPortalPage { constructor(page: Page) { super(page, '/organization/updates'); } }
export class OrgFundsPage extends OrgPortalPage {
  constructor(page: Page) { super(page, '/organization/funds'); }
  /**
   * The "Confirm receipt" card of one open distribution. The DS-… reference is shown next to the form, not inside it,
   * so the card is the smallest block holding both the reference and a Confirm receipt form.
   */
  card(ds: string): Locator {
    return this.main.locator(':is(li, article, section, div)').filter({ hasText: ds })
      .filter({ has: this.page.getByRole('button', { name: 'Confirm receipt' }) }).last();
  }
  confirmForm(ds: string): Locator { return this.card(ds).locator('form', { has: this.page.getByRole('button', { name: 'Confirm receipt' }) }); }
  /** Confirmed receipts table: Amount | Date received | Purpose | Child / program | Confirmed by. */
  async receipts(): Promise<string[][]> {
    return this.main.locator('table').last().locator('tbody tr')
      .evaluateAll(rs => rs.map(r => [...(r as HTMLTableRowElement).cells].map(c => (c as HTMLElement).innerText.replace(/\s+/g, ' ').trim())).filter(c => c.length > 1));
  }
}

export class OrgDocumentsPage extends OrgPortalPage {
  readonly category: Locator; readonly file: Locator; readonly upload: Locator;
  constructor(page: Page) {
    super(page, '/organization/documents');
    this.category = page.locator('main select[name="category"]');
    this.file = page.locator('main input[type="file"][name="file"]');
    this.upload = page.locator('main').getByRole('button', { name: /^upload$/i });
  }
}

export class OrgMessagesPage extends OrgPortalPage {
  readonly category: Locator; readonly body: Locator; readonly send: Locator;
  constructor(page: Page) {
    super(page, '/organization/messages');
    this.category = page.locator('main select[name="category"]');
    this.body = page.locator('main textarea[name="body"]');
    this.send = page.getByRole('button', { name: /send message/i });
  }
}

export class OrgProfilePage extends OrgPortalPage {
  readonly legalName: Locator; readonly registrationNumber: Locator; readonly propose: Locator;
  constructor(page: Page) {
    super(page, '/organization/profile');
    this.legalName = page.getByLabel('Legal name', { exact: true });
    this.registrationNumber = page.getByLabel('Registration / ID number', { exact: true });
    this.propose = page.getByRole('button', { name: /propose changes/i });
  }
  field(name: string): Locator { return this.page.locator(`main [name="${name}"]`); }
}

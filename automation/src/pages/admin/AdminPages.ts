import type { Locator, Page } from '@playwright/test';
import { BasePage, PasswordField } from '../BasePage';

export class AdminLoginPage extends BasePage {
  readonly path = '/admin/login';
  readonly username: Locator;
  readonly password: PasswordField;
  readonly submit: Locator;
  constructor(page: Page) {
    super(page);
    this.username = page.locator('input[name="username"]');
    this.password = new PasswordField(page.locator('input[name="password"]'),
      page.getByRole('button', { name: /show password|hide password/i }));
    this.submit = page.getByRole('button', { name: /^sign in$/i });
  }
  async signIn(user: string, password: string) {
    await this.username.fill(user);
    await this.password.input.fill(password);
    await this.submit.click();
  }
  async errorText(): Promise<string> {
    const alert = this.page.locator('[role="alert"], .text-destructive').first();
    await alert.waitFor({ state: 'visible', timeout: 15_000 });
    return (await alert.innerText()).trim();
  }
}

export const ADMIN_AREAS: Array<[string, string]> = [
  ['Overview', '/admin'], ['Donors', '/admin/donors'], ['Donations Ledger', '/admin/donations'],
  ['Fund Accounting', '/admin/funds'], ['Beneficiaries', '/admin/beneficiaries'], ['Sponsorships', '/admin/sponsorships'],
  ['Recipient Organizations', '/admin/recipients'], ['Contact', '/admin/contact'], ['Support Inbox', '/admin/inbox'],
  ['Audit Trail', '/admin/audit'], ['Users & Roles', '/admin/users'], ['Site Content', '/admin/content'],
  ['Custom Code', '/admin/custom-code'], ['Email Accounts', '/admin/email-accounts'], ['Security', '/admin/security'],
  ['Settings', '/admin/settings'],
];

/** Any signed-in admin page: sidebar, header pill, notifications, sign-out. */
export class AdminPage extends BasePage {
  readonly sidebar: Locator;
  readonly taxPill: Locator;
  readonly notifications: Locator;
  readonly signOut: Locator;
  constructor(page: Page, readonly path: string = '/admin') {
    super(page);
    this.sidebar = page.locator('aside nav, nav').first();
    this.taxPill = page.getByRole('button', { name: /501\(c\)\(3\)/i });
    this.notifications = page.getByRole('button', { name: /notifications/i });
    this.signOut = page.getByRole('button', { name: /sign out/i });
  }
  /** Admin pages stream their content after the shell; wait until the network settles. */
  override async open(query = '') {
    const resp = await super.open(query);
    await this.page.waitForLoadState('networkidle');
    return resp;
  }
  override async bodyText(): Promise<string> { return (await this.main.innerText()).replace(/\s+/g, ' '); }
  async sidebarLinks(): Promise<Array<[string, string]>> {
    return this.page.locator('aside a[href^="/admin"]').evaluateAll(as =>
      as.map(a => [(a as HTMLElement).innerText.trim(), a.getAttribute('href') || ''] as [string, string]));
  }
  table(): Locator { return this.main.locator('table').first(); }
  async columnHeaders(table: Locator = this.table()): Promise<string[]> {
    return (await table.locator('thead th, tr th').allInnerTexts()).map(s => s.trim()).filter(Boolean);
  }
}

export class RecipientsPage extends AdminPage {
  constructor(page: Page) { super(page, '/admin/recipients'); }
  row(name: string): Locator { return this.main.locator('tr', { hasText: name }).first(); }
  async detailHrefFor(name: string): Promise<string | null> {
    return this.row(name).locator('a[href^="/admin/recipients/"]').first().getAttribute('href');
  }
}

export class RecipientDetailPage extends AdminPage {
  readonly statusForm: Locator;
  constructor(page: Page, path: string) {
    super(page, path);
    this.statusForm = page.locator('form', { has: page.getByRole('button', { name: 'Change status' }) });
  }
}

export class DistributionsPage extends AdminPage {
  readonly org: Locator; readonly fund: Locator; readonly paymentMethod: Locator;
  constructor(page: Page) {
    super(page, '/admin/funds/distributions');
    this.org = page.locator('main select[name="organizationId"]');
    this.fund = page.locator('main select[name="fundId"]');
    this.paymentMethod = page.locator('main select[name="paymentMethod"]');
  }
  async optionTexts(select: Locator): Promise<string[]> { return (await select.locator('option').allInnerTexts()).map(s => s.trim()); }
}

export class AuditTrailPage extends AdminPage {
  constructor(page: Page) { super(page, '/admin/audit'); }
  rows(): Locator { return this.table().locator('tbody tr'); }
}

export class SecurityPage extends AdminPage { constructor(page: Page) { super(page, '/admin/security'); } }
export class SettingsPage extends AdminPage {
  constructor(page: Page) { super(page, '/admin/settings'); }
  /** Settings sections are in-page buttons (Organization, Email accounts, Email templates, Security, Payments). */
  async section(name: 'Organization' | 'Email accounts' | 'Email templates' | 'Security' | 'Payments') {
    await this.main.getByRole('button', { name: new RegExp('^' + name) }).first().click();
    await this.page.waitForLoadState('networkidle');
  }
}

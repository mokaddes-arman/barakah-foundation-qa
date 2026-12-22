import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { BasePage, PasswordField } from '../BasePage';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { siteNow, syncSiteClock, totp, totpSecondsLeft } from '../../utils/totp';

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

/**
 * Password step, then the MFA step if the account has MFA on ("Check your authenticator"). With `totpSecret`
 * (the base32 setup key, e.g. ADMIN_TOTP_SECRET) a fresh TOTP code is entered; without it a clear error is thrown,
 * so turning on MFA for the automation account fails loudly instead of as a timeout. Correct credentials only.
 */
export async function signInAdmin(page: Page, user: string, password: string, totpSecret?: string) {
  const login = new AdminLoginPage(page);
  await login.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined); // fields filled before hydration get cleared
  await login.signIn(user, password);
  const code = page.locator('main input[autocomplete="one-time-code"], main input[name*="code" i], main input[name*="totp" i], main input[inputmode="numeric"]').first();
  const step = await Promise.race([
    page.waitForURL(u => !/\/admin\/(login|mfa)/.test(u.pathname) && !u.pathname.includes('verify'), { timeout: 30_000 }).then(() => 'admin' as const),
    code.waitFor({ state: 'visible', timeout: 30_000 }).then(() => 'mfa' as const),
  ]);
  if (step === 'admin' && !(await code.isVisible().catch(() => false))) return;
  if (!totpSecret) throw new Error(`Admin "${user}" asks for an MFA code. Add its setup key to .env / CI secrets as ADMIN_TOTP_SECRET (see automation/README.md).`);
  await syncSiteClock(new URL(page.url()).origin);
  if (totpSecondsLeft() < 8) await page.waitForTimeout(totpSecondsLeft() * 1000 + 500); // don't submit a code about to expire
  // The site refuses a code that was already used (TC-AP-01-019), and setup + TC-AP-01-001 sign in within seconds of
  // each other in separate processes: remember the last window used and wait for the next one if needed.
  const used = path.join(os.tmpdir(), `barakah-totp-${crypto.createHash('sha256').update(totpSecret).digest('hex').slice(0, 12)}.txt`);
  const window = () => Math.floor(siteNow() / 30_000);
  const last = Number(fs.existsSync(used) ? fs.readFileSync(used, 'utf8') : 0);
  if (window() <= last) await page.waitForTimeout(totpSecondsLeft() * 1000 + 500);
  fs.writeFileSync(used, String(window()));
  await code.fill(totp(totpSecret));
  await code.press('Enter');
  await page.waitForURL(u => !/\/admin\/(login|mfa)/.test(u.pathname) && !u.pathname.includes('verify'), { timeout: 30_000 });
}

/**
 * Signs in as another admin (QA role users only, correct password only) in a fresh context,
 * so the shared Super Admin session stays untouched. Caller closes the context.
 */
export async function adminSession(browser: Browser, user: string, password: string): Promise<{ context: BrowserContext; admin: AdminPage }> {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  const login = new AdminLoginPage(page);
  await login.open();
  await page.waitForLoadState('networkidle'); // fields filled before hydration get cleared
  await login.signIn(user, password);
  await page.waitForURL(u => !u.pathname.startsWith('/admin/login'), { timeout: 30_000 });
  return { context, admin: new AdminPage(page) };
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
  readonly menuButton: Locator;
  readonly signOut: Locator;
  constructor(page: Page, readonly path: string = '/admin') {
    super(page);
    this.sidebar = page.locator('aside nav, nav').first();
    this.taxPill = page.getByRole('button', { name: /501\(c\)\(3\)/i });
    // Name is "Notifications" or "1 unread notification" / "N unread notifications".
    this.notifications = page.getByRole('button', { name: /notification/i });
    this.menuButton = page.getByRole('button', { name: /open menu|close menu/i });
    this.signOut = page.getByRole('button', { name: /sign out/i });
  }
  /** Admin pages stream their content after the shell; wait until the network settles. */
  override async open(query = '') {
    const resp = await super.open(query);
    // Some pages poll in the background, so network-idle may never come; cap the wait.
    await this.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    return resp;
  }
  override async bodyText(): Promise<string> { return (await this.main.innerText()).replace(/\s+/g, ' '); }
  /** True once the signed-in shell (sidebar) is showing. */
  async hasShell(timeout = 20_000): Promise<boolean> {
    return this.page.locator('aside a[href^="/admin"]').first().waitFor({ timeout }).then(() => true, () => false);
  }
  async sidebarLinks(): Promise<Array<[string, string]>> {
    await this.page.locator('aside a[href^="/admin"]').first().waitFor();
    // Labels can carry a notification badge ("Recipient Organizations\n1"); keep the label only.
    return this.page.locator('aside a[href^="/admin"]').evaluateAll(as =>
      as.map(a => [(a as HTMLElement).innerText.split('\n')[0].trim(), a.getAttribute('href') || ''] as [string, string]));
  }
  /** The notifications popover (role=dialog, referenced by the bell's aria-controls). */
  async notificationsPanel(): Promise<Locator> {
    const id = await this.notifications.getAttribute('aria-controls');
    return id ? this.page.locator(`[id="${id}"]`) : this.page.getByRole('dialog', { name: /notifications/i });
  }
  /** The off-canvas sidebar, used at widths below the lg breakpoint. */
  get aside(): Locator { return this.page.locator('aside').first(); }
  /** Native GET filter form: pick option labels, then Apply. */
  async applyFilters(selects: Record<string, string>, query?: string) {
    if (query !== undefined) await this.main.locator('input[name="q"]').fill(query);
    for (const [name, label] of Object.entries(selects)) await this.main.locator(`select[name="${name}"]`).selectOption({ label });
    const before = this.page.url();
    await this.main.getByRole('button', { name: /^(apply|search)$/i }).first().click();
    // Unchanged filters keep the same URL, so a missing change is not an error.
    await this.page.waitForURL(u => u.href !== before, { timeout: 15_000 }).catch(() => undefined);
    await this.page.waitForLoadState('load');
  }
  async optionTexts(select: Locator): Promise<string[]> { return (await select.locator('option').allInnerTexts()).map(s => s.trim()); }
  table(): Locator { return this.main.locator('table').first(); }
  bodyRows(table: Locator = this.table()): Locator { return table.locator('tbody tr'); }
  async columnHeaders(table: Locator = this.table()): Promise<string[]> {
    return (await table.locator('thead th, tr th').allInnerTexts()).map(s => s.trim()).filter(Boolean);
  }
}

export class RecipientsPage extends AdminPage {
  constructor(page: Page) { super(page, '/admin/recipients'); }
  row(name: string): Locator { return this.main.locator('tr', { hasText: name }).first(); }
  /** Detail link of the org row, or null. Closed orgs are hidden behind "Show closed organizations (N)". */
  async detailHrefFor(name: string): Promise<string | null> {
    const link = () => this.row(name).locator('a[href^="/admin/recipients/"]').first();
    await this.main.locator('tr').first().waitFor({ timeout: 15_000 }).catch(() => undefined);
    if (await link().count()) return link().getAttribute('href');
    const toggle = this.main.getByRole('link', { name: /show closed organizations/i }).or(this.main.getByRole('button', { name: /show closed organizations/i })).first();
    if (!(await toggle.count())) return null;
    await toggle.click();
    await this.page.waitForLoadState('load');
    return link().waitFor({ timeout: 10_000 }).then(() => link().getAttribute('href'), () => null);
  }
}

export class RecipientDetailPage extends AdminPage {
  readonly statusForm: Locator;
  readonly accountForm: Locator;
  readonly zakatForm: Locator;
  constructor(page: Page, path: string) {
    super(page, path);
    this.statusForm = page.locator('form', { has: page.getByRole('button', { name: 'Change status' }) });
    this.accountForm = page.locator('main form', { has: page.getByRole('button', { name: /sign out everywhere/i }) });
    this.zakatForm = page.locator('main form', { has: page.getByRole('button', { name: /zakat-eligible/i }) });
  }
  async status(): Promise<string> {
    return ((await this.bodyText()).match(/Due-diligence status\s+([A-Za-z ]+?)\s+Last review/)?.[1] || '').trim();
  }
  /** Visible text plus the values of the record's editable fields (legal name, email etc. live in inputs). */
  async recordText(): Promise<string> {
    const values = await this.main.locator('input:not([type=hidden]), textarea, select').evaluateAll(es => es.map(e =>
      e.tagName === 'SELECT' ? ((e as HTMLSelectElement).selectedOptions[0]?.text || '') : (e as HTMLInputElement).value));
    return `${await this.bodyText()} ${values.join(' ')}`;
  }
  async statusOptions(): Promise<string[]> {
    await this.statusForm.locator('select option').nth(1).waitFor({ state: 'attached', timeout: 30_000 }).catch(() => undefined);
    return (await this.statusForm.locator('select option').allInnerTexts()).map(s => s.trim()).filter(s => !/^Choose/.test(s));
  }
  /** QA orgs only. Selects the new status by label, enters the reason, submits and reloads. */
  async changeStatus(label: string, reason: string) {
    await this.statusForm.locator('select[name="toStatus"]').selectOption({ label });
    await this.statusForm.locator('textarea[name="reason"]').fill(reason);
    await this.statusForm.getByRole('button', { name: 'Change status' }).click();
    await this.page.waitForLoadState('load'); await this.page.waitForTimeout(1500);
    await this.open();
  }
  /** Portal-account actions: "Sign out everywhere" / "Switch off account" (and "Switch on" once off). QA orgs only. */
  async accountAction(button: RegExp, reason: string) {
    const form = this.page.locator('main form', { has: this.page.getByRole('button', { name: button }) });
    await form.locator('input[name="reason"]').fill(reason);
    await form.getByRole('button', { name: button }).click();
    await this.page.waitForLoadState('load'); await this.page.waitForTimeout(1500);
    await this.open();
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
  get form(): Locator { return this.page.locator('main form', { has: this.page.getByRole('button', { name: 'Record distribution' }) }); }
  get submit(): Locator { return this.form.getByRole('button', { name: 'Record distribution' }); }
  /** "Education · $4.00 available" → 4 (read from the Fund dropdown). */
  async available(fund: string): Promise<number> {
    const label = (await this.optionTexts(this.fund)).find(o => o.startsWith(`${fund} · `));
    return money(label?.match(/\$([\d,.]+) available/)?.[1]);
  }
  /** Option value (UUID) of an org or fund by the start of its label. */
  async optionValue(select: Locator, labelStart: string): Promise<string> {
    const v = await select.locator('option').evaluateAll((os, s) =>
      (os as HTMLOptionElement[]).find(o => (o.textContent ?? '').trim().startsWith(s))?.value ?? '', labelStart);
    if (!v) throw new Error(`no option starting "${labelStart}"`);
    return v;
  }
  /**
   * Fills the form (nothing is submitted). `org` and `fund` are label starts, e.g. "QA Test Organization (RO-3E03AEEA)",
   * "Education". Schedule F fields are optional.
   */
  async fill(v: { org: string; fund: string; amount: string; purpose: string; issuedOn: string; method: string;
    localCurrencyAmount?: string; exchangeRate?: string; exchangeRateDate?: string }) {
    await this.org.selectOption(await this.optionValue(this.org, v.org));
    await this.fund.selectOption(await this.optionValue(this.fund, `${v.fund} · `));
    await this.form.locator('[name="amount"]').fill(v.amount);
    await this.form.locator('[name="purpose"]').fill(v.purpose);
    await this.form.locator('[name="issuedOn"]').fill(v.issuedOn);
    await this.paymentMethod.selectOption({ label: v.method });
    for (const k of ['localCurrencyAmount', 'exchangeRate', 'exchangeRateDate'] as const) if (v[k] !== undefined) await this.form.locator(`[name="${k}"]`).fill(v[k]!);
  }
  /** Distribution rows: ID | Organization | Fund / purpose | Amount | Issued (+ method) | Receipt. */
  async rows(): Promise<DistributionRow[]> {
    const cells = await this.main.locator('table').first().locator('tbody tr')
      .evaluateAll(rs => rs.map(r => [...(r as HTMLTableRowElement).cells].map(c => (c as HTMLElement).innerText.replace(/\s+/g, ' ').trim())));
    return cells.filter(c => /^DS-/.test(c[0] ?? '')).map(c => ({ id: c[0], org: c[1], fundPurpose: c[2], amount: c[3], issued: c[4], receipt: c[5] }));
  }
  /** The row whose Fund / purpose cell contains `text` (e.g. a run-unique purpose), or null. */
  async rowWith(text: string): Promise<DistributionRow | null> {
    await this.open();
    return (await this.rows()).find(r => r.fundPurpose.includes(text)) ?? null;
  }
}
export interface DistributionRow { id: string; org: string; fundPurpose: string; amount: string; issued: string; receipt: string }

export class DonorsPage extends AdminPage {
  readonly search: Locator;
  constructor(page: Page) { super(page, '/admin/donors'); this.search = page.locator('main input[name="q"]'); }
  /** Search runs as a GET (?q=). */
  async searchFor(q: string) { await this.page.goto(`${this.path}?q=${encodeURIComponent(q)}`); }
}

export class DonationsPage extends AdminPage {
  readonly fund: Locator; readonly restricted: Locator; readonly sort: Locator;
  constructor(page: Page) {
    super(page, '/admin/donations');
    this.fund = page.locator('main select[name="fund"]');
    this.restricted = page.locator('main select[name="restricted"]');
    this.sort = page.locator('main select[name="sort"]');
  }
  section(title: 'Fund reconciliation' | 'Ignored terminal events'): Locator {
    return this.main.locator('details', { has: this.page.locator('summary', { hasText: title }) });
  }
  async expand(title: 'Fund reconciliation' | 'Ignored terminal events'): Promise<Locator> {
    const d = this.section(title);
    if (!(await d.evaluate(e => (e as HTMLDetailsElement).open))) await d.locator('summary').click();
    return d;
  }
  /** One ledger row by its DN-… public ID (search), or null. */
  async row(publicId: string): Promise<LedgerRow | null> {
    await this.page.goto(`/admin/donations?q=${encodeURIComponent(publicId)}`);
    await this.page.getByText(/Showing \d|No donations/).first().waitFor({ timeout: 30_000 });
    return (await this.readRows()).find(r => r.id === publicId) ?? null;
  }
  /** Every ledger row (follows ?page=N, 25 per page). */
  async allRows(maxPages = 40): Promise<LedgerRow[]> {
    const out: LedgerRow[] = [];
    for (let n = 1; n <= maxPages; n++) {
      await this.page.goto(`/admin/donations?page=${n}`);
      await this.page.getByText(/Showing \d|No donations/).first().waitFor({ timeout: 30_000 });
      const rows = await this.readRows();
      out.push(...rows);
      const m = (await this.main.innerText()).match(/Page (\d+) of (\d+)/);
      if (!rows.length || !m || Number(m[1]) >= Number(m[2])) break;
    }
    return out;
  }
  private async readRows(): Promise<LedgerRow[]> {
    const cells = await this.main.locator('table').first().locator('tbody tr')
      .evaluateAll(rs => rs.map(r => [...(r as HTMLTableRowElement).cells].map(c => (c.textContent ?? '').replace(/\s+/g, ' ').trim())));
    // Columns: Donation ID | Donor | Gross | Fund | Zakat | Restricted | Sponsorship | Date | Payment status | Receipt | (View)
    return cells.filter(c => /^DN-/.test(c[0] ?? '')).map(c => ({
      id: c[0], donor: c[1], gross: c[2], fund: c[3], zakat: c[4], restricted: c[5], sponsorship: c[6], date: c[7], status: c[8], receipt: c[9],
    }));
  }
}
export interface LedgerRow {
  id: string; donor: string; gross: string; fund: string; zakat: string; restricted: string;
  sponsorship: string; date: string; status: string; receipt: string;
}
/** Donation detail page (/admin/donations/<uuid>), flattened to text plus the labelled values. */
export interface DonationDetail {
  href: string; text: string; status: string; gross: number; fund: string; frequency: string; email: string;
  credited: number; fee: number; subsidy: number; receiptNumber: string; refunds: string; events: string;
}
export async function donationDetail(page: Page, publicId: string): Promise<DonationDetail | null> {
  await page.goto(`/admin/donations?q=${encodeURIComponent(publicId)}`);
  await page.getByText(/Showing \d|No matching donations|No donations/).first().waitFor({ timeout: 30_000 });
  const href = await page.locator('main table tbody tr').filter({ hasText: publicId }).first()
    .getByRole('link', { name: 'View' }).getAttribute('href').catch(() => null);
  if (!href) return null;
  await page.goto(href); await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.getByText('Gross amount').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  const after = (label: string, re = '\\$[\\d,.]+') => text.match(new RegExp(`${label} (${re})`))?.[1] ?? '';
  return {
    href, text,
    status: text.match(/· USD (\S+)/)?.[1] ?? '',
    gross: money(after('Gross amount')), fund: after('Fund', '[^$]+?(?= [a-z_]+ Frequency| Frequency)'),
    frequency: after('Frequency', '[a-z ]+?(?= Zakat)'), email: text.match(/[\w.+-]+@[\w.-]+\.\w+/)?.[0] ?? '',
    credited: money(after('Credited to fund')), fee: money(after('Processor fee')), subsidy: money(after('Fee subsidy')),
    receiptNumber: after('Receipt number', 'RC-[\\w-]+'),
    refunds: text.slice(text.indexOf('Refunds'), text.indexOf('Payment events') > 0 ? text.indexOf('Payment events') : undefined),
    events: text.slice(text.indexOf('Payment events')),
  };
}
/** Refund form on /admin/donations ("Full refunds"). */
export class RefundForm {
  constructor(readonly page: Page) {}
  get form(): Locator { return this.page.locator('main form').filter({ has: this.page.locator('select[name="donationId"]') }).first(); }
  async open() { await this.page.goto('/admin/donations'); await this.page.waitForLoadState('networkidle').catch(() => undefined); }
  /** Eligible gifts as listed: [{ value (uuid), label "DN-… · $x" }]. */
  async options(): Promise<{ value: string; label: string }[]> {
    if (!(await this.form.count())) return [];
    return this.form.locator('select[name="donationId"] option')
      .evaluateAll(os => os.map(o => ({ value: (o as HTMLOptionElement).value, label: (o.textContent ?? '').replace(/\s+/g, ' ').trim() })));
  }
  async fill(publicId: string, reason: string) {
    const o = (await this.options()).find(x => x.label.startsWith(publicId + ' '));
    if (!o) throw new Error(`${publicId} is not listed as eligible for a full refund`);
    await this.form.locator('select[name="donationId"]').selectOption(o.value);
    await this.form.locator('input[name="reason"], textarea[name="reason"]').fill(reason);
  }
  get submit(): Locator { return this.form.getByRole('button', { name: /Issue full refund/ }); }
}
/** Fund card balances on /admin/funds, e.g. { Education: 0.67, Zakat: 1 }. */
export async function fundBalances(page: Page): Promise<Record<string, number>> {
  await page.goto('/admin/funds'); await page.waitForLoadState('networkidle').catch(() => undefined);
  const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  const cards = t.slice(t.indexOf('→') + 1, t.indexOf('Zakat fund ·') > 0 ? t.indexOf('Zakat fund ·') : undefined);
  const out: Record<string, number> = {};
  for (const m of cards.matchAll(/([A-Z][A-Za-z&/ ]+?) \$([\d,.]+)/g)) out[m[1].trim()] = money(m[2]);
  return out;
}
/** Fund reconciliation row cells for one fund (expands the section). */
export async function reconciliationRow(page: Page, fund: string): Promise<string[]> {
  const l = new DonationsPage(page); await l.open();
  const d = await l.expand('Fund reconciliation');
  return d.locator('tr').filter({ hasText: new RegExp(`^\\s*${fund}\\b`) }).first()
    .evaluate(r => [...(r as HTMLTableRowElement).cells].map(c => (c.textContent ?? '').replace(/\s+/g, ' ').trim())).catch(() => []);
}
/**
 * Teardown: full-refunds every confirmed gift of the automation's aliases (checked on each gift's detail page), so
 * QA payments don't pile up in fund balances. Never touches other donors.
 * `reserve` keeps a float per fund (owner decision 2026-12-07): a gift is skipped when refunding it would take the
 * fund's balance below the reserve (or below zero, for funds without one). The weekly $0.01 QA distributions are paid
 * from that float, so its gifts are never refunded.
 */
export async function refundQaGifts(page: Page, isOurs: (email: string) => boolean, reason: string,
  reserve: Record<string, number> = {}): Promise<{ refunded: string[]; kept: string[] }> {
  const done: string[] = []; const kept: string[] = [];
  const f = new RefundForm(page);
  for (let i = 0; i < 30; i++) {
    const balances = await fundBalances(page);
    await f.open();
    let target: string | undefined;
    for (const o of await f.options()) {
      const dn = o.label.split(' ')[0];
      if (done.includes(dn) || kept.includes(dn)) continue;
      await page.goto(`/admin/donations/${o.value}`);
      await page.getByText('Gross amount').first().waitFor({ timeout: 30_000 });
      const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
      if (!isOurs(text.match(/[\w.+-]+@[\w.-]+\.\w+/)?.[0] ?? '')) continue;
      const fund = text.match(/\bFund (.+?) [a-z_]+ Frequency/)?.[1] ?? '';
      const credited = money(text.match(/Credited to fund (\$[\d,.]+)/)?.[1]) || money(o.label.split('·')[1]);
      if ((balances[fund] ?? 0) - credited < (reserve[fund] ?? 0) - 0.001) { kept.push(dn); continue; }
      target = dn; break;
    }
    if (!target) break;
    await f.open(); await f.fill(target, reason);
    await clickAndSave(page, f.submit);
    done.push(target);
  }
  return { refunded: done, kept };
}

/**
 * Ledger rows that count towards Overview "Gross gifts this month": dated this month (US Eastern) and neither Pending,
 * Failed nor Refunded. Paid gifts show the receipt state "Sent" as their status (NOTES O41), so don't look for "Paid".
 * Observed 2026-12-10: Overview $5.00 = the 5 "Sent" rows of December; 33 Refunded and 80 Pending rows not counted.
 */
export function countedThisMonth(rows: LedgerRow[], now = new Date()): LedgerRow[] {
  const month = now.toLocaleString('en-US', { month: 'short', timeZone: 'America/New_York' });
  const year = now.toLocaleString('en-US', { year: 'numeric', timeZone: 'America/New_York' });
  return rows.filter(r => !/Pending|Failed|Refunded/i.test(r.status) && r.date.startsWith(month + ' ') && r.date.endsWith(year));
}
/** Overview "Gross gifts this month" in dollars. */
export async function overviewGross(page: Page): Promise<number> {
  const o = new AdminPage(page, '/admin'); await o.open();
  return money((await o.bodyText()).match(/Gross gifts this month (\$[\d,.]+)/)?.[1]);
}

/** "$1,234.50" → 1234.5 */
export const money = (s: string | undefined): number => Number((s ?? '').replace(/[^\d.]/g, '')) || 0;

export class FundsPage extends AdminPage {
  readonly fund: Locator; readonly sort: Locator;
  constructor(page: Page) {
    super(page, '/admin/funds');
    this.fund = page.locator('main select[name="fund"]');
    this.sort = page.locator('main select[name="sort"]');
  }
}

export class UsersPage extends AdminPage {
  readonly search: Locator; readonly status: Locator;
  constructor(page: Page) {
    super(page, '/admin/users');
    this.search = page.getByPlaceholder(/search name, username, or email/i);
    this.status = page.locator('main select').filter({ has: page.locator('option', { hasText: 'Inactive' }) });
  }
  async counter(): Promise<string> { return (await this.bodyText()).match(/\d+ of \d+ team members/)?.[0] || ''; }
  roleEditHref(role: string): Promise<string | null> {
    return this.main.locator('tr', { hasText: role }).first().locator('a[href^="/admin/users/roles/"]').getAttribute('href');
  }
  viewUsers(role: string): Locator { return this.main.locator('tr', { hasText: role }).first().getByRole('button', { name: 'View users' }); }
}

/** "Invite team member" form (/admin/users/new). Used to capture a real server-action payload; never submitted by tests. */
export class NewUserPage extends AdminPage {
  readonly form: Locator;
  constructor(page: Page) {
    super(page, '/admin/users/new');
    this.form = page.locator('main form', { has: page.getByRole('button', { name: 'Create user' }) });
  }
  /** Fills the form and returns its FormData (incl. the $ACTION_* fields) as a multipart body, without submitting. */
  async capturePayload(v: { fullName: string; username: string; email: string; role: string; password: string }): Promise<Record<string, string>> {
    await this.form.locator('[name=fullName]').fill(v.fullName);
    await this.form.locator('[name=username]').fill(v.username);
    await this.form.locator('[name=email]').fill(v.email);
    await this.form.locator('[name=roleId]').selectOption({ label: v.role });
    await this.form.locator('[name=password]').fill(v.password);
    const entries = await this.form.evaluate(f => [...new FormData(f as HTMLFormElement)].filter(([, x]) => typeof x === 'string') as Array<[string, string]>);
    return Object.fromEntries(entries);
  }
}

export class InboxPage extends AdminPage {
  constructor(page: Page) { super(page, '/admin/inbox'); }
  tab(name: 'All' | 'Urgent' | 'High' | 'Normal' | 'Low'): Locator { return this.main.getByRole('link', { name, exact: true }); }
}

export class CustomCodePage extends AdminPage {
  constructor(page: Page) { super(page, '/admin/custom-code'); }
  tab(name: 'All' | 'Header' | 'Body' | 'Footer'): Locator { return this.main.getByRole('button', { name, exact: true }); }
}

export class EmailAccountsPage extends AdminPage {
  constructor(page: Page) { super(page, '/admin/email-accounts'); }
  tab(name: 'All' | 'Noreply' | 'Support' | 'Custom'): Locator { return this.main.getByRole('button', { name, exact: true }); }
  editLinks(): Locator { return this.main.locator('a[href^="/admin/email-accounts/"][href$="/edit"]'); }
  testTo(): Locator { return this.main.locator('input[name="testTo"]'); }
}

/** SEO editor for one Site Content page (/admin/content/<slug>). View/typing only: never saved by tests. */
export class ContentEditPage extends AdminPage {
  readonly seoTitle: Locator; readonly seoDescription: Locator; readonly status: Locator;
  constructor(page: Page, slug: string) {
    super(page, `/admin/content/${slug}`);
    this.seoTitle = page.locator('main input[name="seoTitle"]');
    this.seoDescription = page.locator('main textarea[name="seoDescription"]');
    this.status = page.locator('main select[name="status"]');
  }
  /** Counter text next to a field label, e.g. "32/60". */
  async counter(label: 'SEO title' | 'Meta description'): Promise<string> {
    const re = label === 'SEO title' ? /SEO title\s*(\d+\/60)/ : /Meta description\s*(\d+\/160)/;
    return (await this.bodyText()).match(re)?.[1] || '';
  }
}

/**
 * Returns every still-pending child submission of `orgName` whose story contains `marker` (QA probe clean-up).
 * Only touches QA data: callers pass a QA org name and the QA probe marker. Returns the SUB references returned.
 */
/**
 * Clicks a server-action button and waits for its POST to finish. Navigating away right after the click cancelled
 * the action (probe tickets stayed "New" across many runs), so clean-ups must use this.
 */
export async function clickAndSave(page: Page, button: Locator) {
  const saved = page.waitForResponse(r => r.request().method() === 'POST', { timeout: 20_000 }).catch(() => null);
  await button.click();
  await saved;
  await page.waitForLoadState('load'); await page.waitForTimeout(500);
}

/** Any run's QA marker in a proposed profile change ("weekly-<stamp>" address, "+takeover<stamp>@" contact email). */
export const PROBE_PROFILE_CHANGE = /weekly-\d+|\+takeover\d+@/;

/** Opens a record and waits until its detail (matching `ready`) has streamed in: read right after "load", `main` can still be a skeleton. */
export async function openRecord(page: Page, href: string, ready: RegExp) {
  await page.goto(href); await page.waitForLoadState('load');
  await page.waitForFunction(re => new RegExp(re).test(document.querySelector('main')?.innerText ?? ''), ready.source, { timeout: 15_000 }).catch(() => undefined);
}

export async function returnProbeSubmissions(page: Page, orgName: string, marker: string): Promise<string[]> {
  // The submissions list is capped (no pagination), so also collect the "Waiting for staff" links from the org record(s).
  const list = new AdminPage(page, '/admin/beneficiaries/submissions'); await list.open();
  // Only rows still "Waiting for review" can be returned; opening all 200 listed rows took minutes and crashed the page (2026-12-17).
  const hrefs = new Set(await page.locator('main tbody tr', { hasText: /Waiting for review/ }).filter({ hasText: orgName })
    .locator('a[href^="/admin/beneficiaries/submissions/"]').evaluateAll(as => as.map(a => a.getAttribute('href')!)));
  const orgs = new RecipientsPage(page); await orgs.open();
  const orgHrefs = await orgs.bodyRows().filter({ hasText: orgName }).locator('a[href^="/admin/recipients/"]').evaluateAll(as => [...new Set(as.map(a => a.getAttribute('href')!))]);
  for (const o of orgHrefs) {
    await page.goto(o); await page.waitForLoadState('load');
    await page.getByRole('heading', { name: 'Due-diligence status' }).waitFor({ timeout: 30_000 }).catch(() => undefined); // record streams in
    for (const h of await page.locator('main a[href^="/admin/beneficiaries/submissions/"]').evaluateAll(as => as.map(a => a.getAttribute('href')!))) hrefs.add(h);
  }
  const done: string[] = [];
  for (const h of hrefs) {
    await openRecord(page, h, /SUB-[0-9A-F]{8}/);
    const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    if (!t.includes(orgName) || !t.includes(marker)) continue;
    const form = page.locator('main form', { has: page.getByRole('button', { name: 'Return with reason' }) });
    if (!(await form.count())) continue;
    await form.locator('textarea[name="reason"]').fill('QA automation artefact: validation probe, not a real child. Returned automatically.');
    await clickAndSave(page, form.getByRole('button', { name: 'Return with reason' }));
    done.push(t.match(/SUB-[0-9A-F]{8}/)?.[0] || h);
  }
  return done;
}

/** Returns this run's still-waiting program updates (progress text contains `marker`). Returns how many. */
export async function returnProbeUpdates(page: Page, marker: string): Promise<number> {
  let n = 0;
  for (let guard = 0; guard < 20; guard++) {
    const list = new AdminPage(page, '/admin/beneficiaries/updates'); await list.open();
    const hrefs = await page.locator('main a[href^="/admin/beneficiaries/updates/"]').evaluateAll(as => as.map(a => a.getAttribute('href')!));
    let did = false;
    for (const h of hrefs) {
      await openRecord(page, h, /SP-[0-9A-F]{8}/);
      const form = page.locator('main form', { has: page.getByRole('button', { name: 'Return with reason' }) });
      if (!(await page.locator('main').innerText()).includes(marker) || !(await form.count())) continue;
      await form.locator('textarea[name="reason"]').fill('QA automation artefact, returned automatically.');
      await clickAndSave(page, form.getByRole('button', { name: 'Return with reason' }));
      n++; did = true; break;
    }
    if (!did) break;
  }
  return n;
}

/** Declines a pending profile-change request on a QA org when the proposed values contain `marker`. */
export async function declineProbeProfileChange(page: Page, orgHref: string, marker: string | RegExp): Promise<boolean> {
  await page.goto(orgHref); await page.waitForLoadState('load');
  await page.getByRole('heading', { name: 'Due-diligence status' }).waitFor({ timeout: 30_000 }).catch(() => undefined);
  const form = page.locator('main form', { has: page.getByRole('button', { name: 'Do not approve' }) });
  if (!(await form.count())) return false;
  // Not filter({ has: form }): `form` starts at "main", so it never matches inside a section and nothing was ever declined (2026-12-17).
  const section = page.locator('#profile-change').filter({ hasText: marker });
  if (!(await section.count())) return false;
  await form.locator('input[name="note"]').fill('QA automation artefact, declined automatically.').catch(() => undefined);
  await clickAndSave(page, form.getByRole('button', { name: 'Do not approve' }));
  return true;
}

/** Probe texts the suites write into messages; only tickets matching these (from QA orgs) are ever resolved. */
export const PROBE_TEXT = /QA (server-action|replay|stale-form) probe|QA no-session repro|QA TEST safeguarding concern|QA message probe|\[weekly-\d+\]/;

/** Resolves open support tickets whose preview matches PROBE_TEXT and whose sender matches `who` (QA contacts only). */
export async function resolveProbeTickets(page: Page, who: RegExp = /QA Org (B )?Contact/): Promise<string[]> {
  const done: string[] = []; const seen: string[] = [];
  for (let guard = 0; guard < 40; guard++) { // re-read the list after each change
    const inbox = new AdminPage(page, '/admin/inbox'); await inbox.open();
    // Row textContent runs the cells together ("NORMALResolvedOpen chat"), so no \b before "Resolved".
    const row = page.locator('main a[href^="/admin/inbox/"]')
      .filter({ hasText: PROBE_TEXT }).filter({ hasText: who }).filter({ hasNotText: /Resolved\s*Open chat|\bResolved\b/ })
      .filter({ hasNotText: new RegExp(seen.join('|') || '^$') }).first();
    if (!(await row.count())) break;
    const ref = (await row.innerText()).match(/T-[0-9A-F]{8}/)?.[0] || `#${guard}`;
    seen.push(ref);
    // goto, not click: the row is a client-side link, so 'load' fired while the list was still showing.
    await page.goto((await row.getAttribute('href'))!); await page.waitForLoadState('load');
    const btn = page.getByRole('button', { name: /mark resolved/i });
    await btn.waitFor({ timeout: 15_000 }).catch(() => undefined);
    if (await btn.count()) {
      // Wait for the server action to finish: navigating away early cancelled it, so tickets stayed "New".
      await clickAndSave(page, btn);
      if (await page.getByRole('button', { name: /^reopen$/i }).waitFor({ timeout: 15_000 }).then(() => true, () => false)) done.push(ref);
    }
  }
  return done;
}

/** Marks "Pending review" documents of a QA org reviewed when their file name matches `name`. */
export async function reviewProbeDocuments(page: Page, orgHref: string, name: RegExp): Promise<number> {
  let n = 0;
  for (let guard = 0; guard < 25; guard++) {
    // networkidle, not just load: on 2026-12-09 the list was read before it had rendered, so only 1 of 3 probe
    // documents got reviewed.
    await page.goto(orgHref); await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    // Each document is an <li>: link (file name) + "type · date" + status + its own "Mark reviewed" form.
    const items = page.locator('main li').filter({ has: page.locator('a[href*="/documents/"]') });
    await items.first().waitFor({ timeout: 15_000 }).catch(() => undefined);
    const idx = await items.evaluateAll((lis, src) => lis.findIndex(li =>
      new RegExp(src).test(li.textContent || '') && !!li.querySelector('button') && /Mark reviewed/.test(li.textContent || '')), name.source);
    if (idx < 0) break;
    await clickAndSave(page, items.nth(idx).getByRole('button', { name: 'Mark reviewed' }));
    n++;
  }
  return n;
}

/**
 * Beneficiaries cannot be deleted. Probe records whose Program matches `program` are set to approval "rejected",
 * eligibility "ineligible", consent "missing" (never public). The QA child and the real child are always skipped.
 * Returns how many were changed and the internal IDs (BN-…) of every matching record.
 */
export async function retireProbeBeneficiaries(page: Page, program: RegExp): Promise<{ changed: number; ids: string[] }> {
  await page.goto('/admin/beneficiaries'); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  const rows = await page.locator('main tr').evaluateAll((trs, src) => trs.filter(tr => new RegExp(src).test(tr.textContent || ''))
    .map(tr => ({ text: tr.textContent || '', href: tr.querySelector('a[href^="/admin/beneficiaries/"]')?.getAttribute('href') || '' })), program.source);
  const probes = rows.filter(r => r.href && !/SP-62D428DF|SP-36F302C6/.test(r.text));
  const ids = probes.map(r => r.text.match(/BN-[0-9A-F]{8}/)?.[0] ?? '').filter(Boolean);
  let changed = 0;
  for (const href of [...new Set(probes.map(r => r.href))]) {
    await page.goto(`${href}?edit=1`); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const f = page.locator('main form', { has: page.getByRole('button', { name: 'Save changes' }) });
    if ((await f.locator('[name="approvalStatus"]').inputValue()) === 'rejected') continue;
    await f.locator('[name="approvalStatus"]').selectOption('rejected');
    await f.locator('[name="eligibilityStatus"]').selectOption('ineligible');
    await f.locator('[name="consentStatus"]').selectOption('missing');
    await f.getByRole('button', { name: 'Save changes' }).click();
    await page.waitForLoadState('load'); await page.waitForTimeout(1500);
    changed++;
  }
  return { changed, ids };
}

/** Seeded values of the public QA child (scripts/seed-test-data.cjs). */
export const QA_CHILD_BASELINE = {
  privateFullLegalName: 'QA Test Child (not a real person)',
  privateDateOfBirth: '',
  privateGuardianInfo: 'QA test data, not a real guardian',
  storyPublic: 'QA TEST PROFILE. This is not a real child. It exists only so Barakah Foundation can run automated quality checks of the website. Please do not sponsor.',
};
/**
 * Safety net for the weekly exposure/XSS checks: if the public QA child still carries a QA probe value
 * ("QA Private Legal …", "QA Guardian …", "QA story …"), put the seeded values back. Returns the fields restored.
 */
export async function restoreQaChild(page: Page, spId: string): Promise<string[]> {
  await page.goto('/admin/beneficiaries'); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  const href = await page.locator('main tr', { hasText: spId }).first().locator('a[href^="/admin/beneficiaries/"]').first().getAttribute('href', { timeout: 15_000 });
  await page.goto(`${href}?edit=1`); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  const f = page.locator('main form', { has: page.getByRole('button', { name: 'Save changes' }) });
  const probe: Record<string, RegExp> = { privateFullLegalName: /^QA Private Legal/, privateDateOfBirth: /^2015-01-02$/, privateGuardianInfo: /^QA Guardian/, storyPublic: /^QA story /, };
  const fixed: string[] = [];
  for (const [name, re] of Object.entries(probe)) {
    const el = f.locator(`[name="${name}"]`);
    if (re.test(await el.inputValue())) { await el.fill(QA_CHILD_BASELINE[name as keyof typeof QA_CHILD_BASELINE]); fixed.push(name); }
  }
  if (fixed.length) {
    await f.getByRole('button', { name: 'Save changes' }).click();
    await page.waitForLoadState('load'); await page.waitForTimeout(2000);
  }
  return fixed;
}

/**
 * Sets every sponsorship of the given beneficiaries (BN-… internal IDs; the list shows IDs only, not the stage note)
 * to inactive. Returns how many were changed.
 */
export async function deactivateProbeSponsorships(page: Page, beneficiaryIds: string[]): Promise<number> {
  if (!beneficiaryIds.length) return 0;
  let n = 0;
  const done: string[] = [];
  for (let guard = 0; guard < 15; guard++) {
    await page.goto('/admin/sponsorships'); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    // Status is read from the column headed "Status" (it isn't always the last cell), and each sponsorship is handled
    // once: before 2026-12-08 the same row was set inactive up to 15 times.
    const href = await page.locator('main tr').evaluateAll((trs, [ids, skip]) => trs
      .filter(tr => {
        if (!ids.some(id => (tr.textContent || '').includes(id))) return false;
        const heads = [...(tr.closest('table')?.querySelectorAll('thead th') ?? [])].map(th => (th.textContent || '').trim());
        const col = heads.findIndex(h => /^status$/i.test(h));
        const cell = col >= 0 ? tr.children[col] : tr.lastElementChild;
        return !/Inactive/i.test(cell?.textContent || '');
      })
      .map(tr => tr.querySelector('a[href^="/admin/sponsorships/"]')?.getAttribute('href') || '')
      .find(h => /[0-9a-f-]{36}/.test(h) && !skip.includes(h)) ?? null, [beneficiaryIds, done] as const);
    if (!href) break;
    done.push(href);
    await page.goto(`${href}?edit=1`); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const f = page.locator('main form', { has: page.locator('[name="status"]') });
    if (!(await f.count())) break;
    await f.locator('[name="status"]').selectOption('inactive');
    await f.locator('button[type="submit"]').last().click();
    await page.waitForLoadState('load'); await page.waitForTimeout(1500);
    n++;
  }
  return n;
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

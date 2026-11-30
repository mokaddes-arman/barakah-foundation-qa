import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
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
  async detailHrefFor(name: string): Promise<string | null> {
    return this.row(name).locator('a[href^="/admin/recipients/"]').first().getAttribute('href');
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
}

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
}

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
export async function returnProbeSubmissions(page: Page, orgName: string, marker: string): Promise<string[]> {
  // The submissions list is capped (no pagination), so also collect the "Waiting for staff" links from the org record(s).
  const list = new AdminPage(page, '/admin/beneficiaries/submissions'); await list.open();
  const hrefs = new Set(await page.locator('main a[href^="/admin/beneficiaries/submissions/"]').evaluateAll(as => as.map(a => a.getAttribute('href')!)));
  const orgs = new RecipientsPage(page); await orgs.open();
  const orgHrefs = await orgs.bodyRows().filter({ hasText: orgName }).locator('a[href^="/admin/recipients/"]').evaluateAll(as => [...new Set(as.map(a => a.getAttribute('href')!))]);
  for (const o of orgHrefs) {
    await page.goto(o); await page.waitForLoadState('load');
    await page.getByRole('heading', { name: 'Due-diligence status' }).waitFor({ timeout: 30_000 }).catch(() => undefined); // record streams in
    for (const h of await page.locator('main a[href^="/admin/beneficiaries/submissions/"]').evaluateAll(as => as.map(a => a.getAttribute('href')!))) hrefs.add(h);
  }
  const done: string[] = [];
  for (const h of hrefs) {
    await page.goto(h); await page.waitForLoadState('load');
    const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    if (!t.includes(orgName) || !t.includes(marker)) continue;
    const form = page.locator('main form', { has: page.getByRole('button', { name: 'Return with reason' }) });
    if (!(await form.count())) continue;
    await form.locator('textarea[name="reason"]').fill('QA automation artefact: validation probe, not a real child. Returned automatically.');
    await form.getByRole('button', { name: 'Return with reason' }).click();
    await page.waitForLoadState('load'); await page.waitForTimeout(1000);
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
      await page.goto(h); await page.waitForLoadState('load');
      const form = page.locator('main form', { has: page.getByRole('button', { name: 'Return with reason' }) });
      if (!(await page.locator('main').innerText()).includes(marker) || !(await form.count())) continue;
      await form.locator('textarea[name="reason"]').fill('QA automation artefact, returned automatically.');
      await form.getByRole('button', { name: 'Return with reason' }).click();
      await page.waitForLoadState('load'); await page.waitForTimeout(800);
      n++; did = true; break;
    }
    if (!did) break;
  }
  return n;
}

/** Declines a pending profile-change request on a QA org when the proposed values contain `marker`. */
export async function declineProbeProfileChange(page: Page, orgHref: string, marker: string): Promise<boolean> {
  await page.goto(orgHref); await page.waitForLoadState('load');
  await page.getByRole('heading', { name: 'Due-diligence status' }).waitFor({ timeout: 30_000 }).catch(() => undefined);
  const form = page.locator('main form', { has: page.getByRole('button', { name: 'Do not approve' }) });
  if (!(await form.count())) return false;
  const section = page.locator('main :is(section, div)').filter({ has: form }).filter({ hasText: marker }).last();
  if (!(await section.count())) return false;
  await form.locator('input[name="note"]').fill('QA automation artefact, declined automatically.').catch(() => undefined);
  await form.getByRole('button', { name: 'Do not approve' }).click();
  await page.waitForLoadState('load'); await page.waitForTimeout(800);
  return true;
}

/** Probe texts the suites write into messages; only tickets matching these (from QA orgs) are ever resolved. */
export const PROBE_TEXT = /QA (server-action|replay|stale-form) probe|QA no-session repro|QA TEST safeguarding concern|QA message probe|\[weekly-\d+\]/;

/** Resolves open support tickets whose preview matches PROBE_TEXT and whose sender matches `who` (QA contacts only). */
export async function resolveProbeTickets(page: Page, who: RegExp = /QA Org (B )?Contact/): Promise<string[]> {
  const done: string[] = [];
  for (let guard = 0; guard < 40; guard++) { // re-read the list after each change
    const inbox = new AdminPage(page, '/admin/inbox'); await inbox.open();
    const row = page.locator('main a[href^="/admin/inbox/"]')
      .filter({ hasText: PROBE_TEXT }).filter({ hasText: who }).filter({ hasNotText: /\bResolved\b/ })
      .filter({ hasNotText: new RegExp(done.join('|') || '^$') }).first();
    if (!(await row.count())) break;
    const ref = (await row.innerText()).match(/T-[0-9A-F]{8}/)?.[0] || `#${guard}`;
    done.push(ref);
    await row.click(); await page.waitForLoadState('load');
    const btn = page.getByRole('button', { name: /mark resolved/i });
    if (await btn.count()) { await btn.click(); await page.waitForLoadState('load'); await page.waitForTimeout(800); }
  }
  return done;
}

/** Marks "Pending review" documents of a QA org reviewed when their file name matches `name`. */
export async function reviewProbeDocuments(page: Page, orgHref: string, name: RegExp): Promise<number> {
  let n = 0;
  for (let guard = 0; guard < 25; guard++) {
    await page.goto(orgHref); await page.waitForLoadState('load');
    // Each document is an <li>: link (file name) + "type · date" + status + its own "Mark reviewed" form.
    const items = page.locator('main li').filter({ has: page.locator('a[href*="/documents/"]') });
    const idx = await items.evaluateAll((lis, src) => lis.findIndex(li =>
      new RegExp(src).test(li.textContent || '') && !!li.querySelector('button') && /Mark reviewed/.test(li.textContent || '')), name.source);
    if (idx < 0) break;
    await items.nth(idx).getByRole('button', { name: 'Mark reviewed' }).click();
    await page.waitForLoadState('load'); await page.waitForTimeout(800);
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

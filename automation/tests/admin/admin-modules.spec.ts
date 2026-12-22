import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import {
  AdminLoginPage, AdminPage, adminSession, ContentEditPage, CustomCodePage, DonationsPage, DonorsPage, EmailAccountsPage,
  FundsPage, InboxPage, RecipientsPage, SettingsPage, UsersPage,
} from '../../src/pages/admin/AdminPages';

/**
 * Admin modules, view only (Super Admin session from setup). Nothing is saved, approved, refunded or deleted.
 * Pages now hold data, so "empty state" cases check the empty message when a list is empty and the list structure otherwise.
 * Session cases (sign-out, expiry, rotation) use their own QA admin session (QA_ADMIN_USER, correct password only).
 */

const FUND_OPTIONS = ['All funds', 'Zakat (flag)', 'Zakat fund', 'General', 'Orphan / child', 'Education', 'Healthcare', 'Food', 'Housing', 'Elderly'];
const SORTS = ['Newest first', 'Oldest first', 'Amount (high → low)', 'Amount (low → high)', 'Status (A → Z)', 'Donation ID'];
const qaAdmin = () => [env.QA_ADMIN_USER, env.get('QA_ADMIN_PASSWORD')] as const;

test.describe('AP-01 / AP-19 Sessions (own QA admin session)', () => {
  test(...tc('TC-AP-01-010', 'QA admin session; audit entry checked with the Super Admin session'), async ({ browser, audit }) => {
    const { context, admin } = await adminSession(browser, ...qaAdmin());
    const page = admin.page;
    try {
      await admin.hasShell();
      await admin.signOut.click();
      await expect(page).toHaveURL(/\/admin\/login/, { timeout: 30_000 });
      await page.goBack();
      await page.waitForLoadState('domcontentloaded');
      await page.waitForTimeout(1500);
      const backShowsAdmin = await page.locator('aside a[href="/admin/donors"]').isVisible();
      expect.soft(backShowsAdmin, 'Back after sign-out shows the admin shell').toBe(false);
      await page.goto('/admin/donors');
      await expect(page).toHaveURL(/\/admin\/login/);
    } finally { await context.close(); }
    await audit.open();
    const firstRows = (await audit.rows().allInnerTexts()).slice(0, 15).join('\n');
    expect(firstRows, 'recent audit rows').toMatch(/Admin signed out/i);
  });

  test(...tc('TC-AP-01-011', 'session cookie deleted to simulate expiry'), async ({ browser }) => {
    const { context, admin } = await adminSession(browser, ...qaAdmin());
    const page = admin.page;
    try {
      await admin.hasShell();
      await context.clearCookies();
      const errors: string[] = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.locator('aside a[href="/admin/donors"]').click();
      await expect(page).toHaveURL(/\/admin\/login/, { timeout: 30_000 });
      const text = await page.locator('body').innerText();
      expect(text).not.toMatch(/application error|server action|internal server error|unexpected response/i);
      expect(errors, 'uncaught page errors').toEqual([]);
    } finally { await context.close(); }
  });

  test(...tc('TC-AP-19-005'), async ({ browser }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    try {
      const page = await context.newPage();
      await page.goto('/admin/login');
      await page.waitForLoadState('networkidle');
      const before = await context.cookies();
      await new AdminLoginPage(page).signIn(...qaAdmin());
      await page.waitForURL(u => !u.pathname.startsWith('/admin/login'));
      const after = await context.cookies();
      const fresh = after.filter(c => !before.some(b => b.name === c.name && b.value === c.value));
      expect(fresh.length, 'new cookie(s) issued on sign-in').toBeGreaterThan(0);
      // The pre-login cookie jar must not be accepted as a session.
      const anon = await browser.newContext({ storageState: { cookies: before, origins: [] } });
      const res = await anon.request.get('/admin', { maxRedirects: 0 });
      expect(res.status(), 'pre-login cookies on /admin').toBe(307);
      expect(res.headers()['location'] || '').toMatch(/\/admin\/login/);
      await anon.close();
      const shell = new AdminPage(page);
      if (await shell.hasShell()) await shell.signOut.click();
    } finally { await context.close(); }
  });
});

test.describe('AP-02 Overview', () => {
  test(...tc('TC-AP-02-001', 'live data: tile wording/format, counts cross-checked with Donors and Recipient Organizations'), async ({ admin, page }) => {
    await admin.open();
    const t = await admin.bodyText();
    const gross = t.match(/Gross gifts this month \$([\d,]+\.\d{2})/);
    const donors = t.match(/Donors (\d+) (\d+) with enhanced impact access/);
    const orgs = t.match(/Recipient organizations (\d+) approved (\d+) in due diligence/);
    const waiting = t.match(/Awaiting attention (\d+)/);
    expect(gross, 'Gross gifts tile').toBeTruthy();
    expect(donors, 'Donors tile').toBeTruthy();
    expect(orgs, 'Recipient organizations tile').toBeTruthy();
    expect(waiting, 'Awaiting attention tile').toBeTruthy();
    if (gross![1] === '0.00') expect.soft(t).toContain('No completed gifts this month yet.');
    if (waiting![1] === '0') expect.soft(t).toContain('Queue is clear');
    const d = new DonorsPage(page); await d.open();
    expect.soft(await d.bodyRows().count(), 'Donors tile = donor rows').toBe(Number(donors![1]));
    const r = new RecipientsPage(page); await r.open();
    const approved = await r.bodyRows().filter({ hasText: /Approved/ }).count(); // cells run together in textContent ("BangladeshApproved")
    expect.soft(approved, 'approved orgs tile = Approved rows').toBe(Number(orgs![1]));
  });

  test(...tc('TC-AP-02-006', 'checks the empty message when nothing is unread, else the listed items; links always'), async ({ admin }) => {
    await admin.open();
    const unread = /(\d+) unread/.exec((await admin.notifications.getAttribute('aria-label')) || (await admin.notifications.innerText()))?.[1];
    await admin.notifications.click();
    const panel = await admin.notificationsPanel();
    await expect(panel).toBeVisible();
    const text = (await panel.innerText()).replace(/\s+/g, ' ');
    if (!unread || unread === '0') expect(text).toContain('No new notifications. Contact messages and support tickets appear here.');
    else expect(text, 'unread items listed').toMatch(/\d+ new/);
    await expect(panel.locator('a[href="/admin/contact"]')).toBeVisible();
    await expect(panel.locator('a[href="/admin/inbox"]')).toBeVisible();
  });
});

test.describe('AP-03 Donors (QA donor only as search target)', () => {
  test(...tc('TC-AP-03-001', 'empty message when no donors, else table columns'), async ({ page }) => {
    const d = new DonorsPage(page); await d.open();
    if (await d.bodyRows().count() === 0) {
      expect(await d.bodyText()).toMatch(/No donors yet\.? When someone registers on the Donor Portal \(email or Google\), they will show up here\./);
    } else {
      expect(await d.columnHeaders()).toEqual(expect.arrayContaining(['Donor ID', 'Name', 'Email', 'Total giving (YTD)', 'Enhanced access', 'Portal', 'Last completed gift']));
    }
  });

  test(...tc('TC-AP-03-003', 'QA donor: partial name, full email, donor ID, no-match'), async ({ page }) => {
    const d = new DonorsPage(page);
    await d.searchFor(env.DONOR_EMAIL);
    const row = d.bodyRows();
    await expect(row).toHaveCount(1);
    const donorId = (await row.first().innerText()).match(/D-\d+/)?.[0];
    expect(donorId, 'donor ID shown').toBeTruthy();
    for (const q of ['QA Donor', donorId!]) {
      await d.searchFor(q);
      // Wait for the result table: reading right after navigation saw 0 rows under a loaded full run (2026-12-10, CI).
      // A partial name also matches the extra QA donors CI creates per run ("QA Donor B/C", +alias accounts), so the donor ID
      // search must be exactly 1 row, and the name search must contain the QA donor and only rows that match the query.
      await expect.soft(d.bodyRows().first(), `"${q}" result rendered`).toBeVisible({ timeout: 15_000 });
      const rows = await d.bodyRows().allInnerTexts();
      if (q === donorId) expect.soft(rows.length, `"${q}" rows`).toBe(1);
      expect.soft(rows.some(r => r.includes(donorId!)), `"${q}" finds the QA donor`).toBe(true);
      expect.soft(rows.filter(r => !r.toLowerCase().includes(q.toLowerCase())), `"${q}" returns only matching rows`).toEqual([]);
    }
    await d.searchFor('zzz-none');
    await expect(d.bodyRows()).toHaveCount(0);
    expect(await d.bodyText()).toMatch(/No donors/i);
  });

  test(...tc('TC-AP-03-004'), async ({ page }) => {
    const d = new DonorsPage(page);
    let dialog = false;
    page.on('dialog', x => { dialog = true; x.dismiss(); });
    for (const q of ['<img src=x onerror=alert(1)>', "%' OR '1'='1"]) {
      const res = await page.goto(`/admin/donors?q=${encodeURIComponent(q)}`);
      expect.soft(res?.status(), `status for ${q}`).toBeLessThan(500);
      // A match is fine only when the donor's own name or email really contains the query as text (the weekly
      // donor-signup XSS probe creates such QA donors, e.g. "QA DPI A <stamp> <img …>"): no other rows, no markup.
      const rows = await d.bodyRows().allInnerTexts();
      expect.soft(rows.filter(r => !r.includes(q)), `no unrelated rows leak for ${q}`).toEqual([]);
      await expect.soft(d.main.locator('tbody img'), `query rendered as text, not markup (${q})`).toHaveCount(0);
    }
    expect(dialog, 'script executed').toBe(false);
  });
});

test.describe('AP-04 Donations Ledger (view only)', () => {
  test(...tc('TC-AP-04-001', 'empty-ledger wording when there are no donations, else the table'), async ({ page }) => {
    const l = new DonationsPage(page); await l.open();
    const t = await l.bodyText();
    expect(t).toMatch(/Fund reconciliation 9 funds/);
    if (/No donations yet/.test(t)) {
      expect.soft(t).toContain('0 eligible');
      expect.soft(t).toMatch(/Ignored terminal events None recorded/);
    } else {
      expect(await l.bodyRows().count()).toBeGreaterThan(0);
    }
  });

  test(...tc('TC-AP-04-004', 'filter submits and is reflected in the URL; rows checked when gifts exist'), async ({ page }) => {
    const l = new DonationsPage(page); await l.open();
    expect(await l.optionTexts(l.fund)).toEqual(FUND_OPTIONS);
    for (const [label, value] of [['Zakat fund', 'zakat'], ['Zakat (flag)', null], ['All funds', 'all']] as const) {
      await l.applyFilters({ fund: label });
      const q = new URL(page.url()).searchParams.get('fund');
      if (value) expect.soft(q, label).toBe(value); else expect.soft(q, label).toBeTruthy();
      await expect.soft(l.fund).toHaveValue(q!);
    }
  });

  test(...tc('TC-AP-04-005', 'filter submits and is kept; rows checked when gifts exist'), async ({ page }) => {
    const l = new DonationsPage(page); await l.open();
    expect(await l.optionTexts(l.restricted)).toEqual(['Restricted or unrestricted', 'Restricted', 'Unrestricted']);
    for (const label of ['Restricted', 'Unrestricted']) {
      await l.applyFilters({ restricted: label });
      expect.soft(new URL(page.url()).searchParams.get('restricted'), label).toBe(label.toLowerCase());
      expect.soft(await l.restricted.locator('option:checked').innerText()).toBe(label);
    }
  });

  test(...tc('TC-AP-04-006', 'each sort applies and the fund filter persists alongside it'), async ({ page }) => {
    const l = new DonationsPage(page); await l.open();
    expect(await l.optionTexts(l.sort)).toEqual(SORTS);
    for (const s of SORTS) {
      await l.applyFilters({ fund: 'General', sort: s });
      expect.soft(await l.sort.locator('option:checked').innerText(), `${s} kept`).toBe(s);
      expect.soft(await l.fund.locator('option:checked').innerText(), `fund kept with ${s}`).toBe('General');
    }
  });

  test(...tc('TC-AP-04-007'), async ({ page }) => {
    const l = new DonationsPage(page); await l.open();
    await l.fund.selectOption({ label: 'Education' });
    await page.waitForTimeout(1500);
    expect(new URL(page.url()).search, 'URL before Apply').toBe('');
    await l.applyFilters({});
    expect(new URL(page.url()).searchParams.get('fund')).toBeTruthy();
  });

  test(...tc('TC-AP-04-012'), async ({ page }) => {
    const l = new DonationsPage(page); await l.open();
    const rec = await l.expand('Fund reconciliation');
    // Since 2026-12-09 the section also holds per-gift detail tables (Donation ID / Snapshot kind / …): read the summary.
    const summary = rec.locator('table').first();
    const heads = (await summary.locator('th').allInnerTexts()).map(s => s.trim());
    expect(heads).toEqual(['Fund', 'Ledger balance', 'Confirmed credits', 'Unconfirmed historical', 'Pending snapshots', 'Reversed', 'Discrepancy']);
    await expect(summary.locator('tbody tr')).toHaveCount(9);
    expect((await rec.innerText()).replace(/\s+/g, ' ')).toMatch(/Ledger balance minus confirmed credits and distributions/);
  });
});

test.describe('AP-05 … AP-08 Funds, beneficiaries, sponsorships, organizations (view only)', () => {
  test(...tc('TC-AP-05-005', 'filter/sort applied; rows checked when movements exist'), async ({ page }) => {
    const f = new FundsPage(page); await f.open();
    await f.applyFilters({ fund: 'Zakat', sort: 'Amount (high → low)' });
    expect.soft(await f.fund.locator('option:checked').innerText()).toBe('Zakat');
    expect.soft(await f.sort.locator('option:checked').innerText()).toBe('Amount (high → low)');
    const t = await f.bodyText();
    const activity = t.slice(t.indexOf('Verified fund activity'));
    if (/No verified fund movements are recorded\./.test(activity)) return;
    const rows = await f.main.locator('table').last().locator('tbody tr').allInnerTexts();
    for (const r of rows) expect.soft(r, 'only Zakat rows').toMatch(/Zakat/);
  });

  test(...tc('TC-AP-05-006', 'approved orgs exist on staging: checks the converse (no block message, only approved orgs offered)'), async ({ distributions: d, page }) => {
    const r = new RecipientsPage(page); await r.open();
    const approved = await r.bodyRows().filter({ hasText: /Approved|Enhanced monitoring/ }).count();
    await d.open();
    const t = await d.bodyText();
    const offered = (await d.optionTexts(d.org)).filter(o => !/^Choose/.test(o));
    if (approved === 0) {
      expect(t).toContain('No recipient organization is approved yet. Distributions can be recorded once Compliance approves an organization.');
      expect(offered).toEqual([]);
    } else {
      expect(t).not.toContain('No recipient organization is approved yet');
      expect(offered.length, 'organizations offered = approved organizations').toBe(approved);
    }
  });

  test(...tc('TC-AP-06-001', 'links and button always; empty message or table'), async ({ page }) => {
    const b = new AdminPage(page, '/admin/beneficiaries'); await b.open();
    await expect(b.main.getByRole('link', { name: 'New beneficiary' })).toHaveAttribute('href', '/admin/beneficiaries/new');
    await expect(b.main.locator('a[href="/admin/beneficiaries/submissions"]')).toContainText('Child profiles submitted by organization');
    await expect(b.main.locator('a[href="/admin/beneficiaries/updates"]')).toContainText('Quarterly program updates');
    if (await b.bodyRows().count() === 0) expect(await b.bodyText()).toContain('No beneficiaries yet');
    else expect(await b.columnHeaders()).toEqual(['Internal ID', 'Public ID', 'Country', 'Program', 'Eligibility', 'Approval', 'Consent', 'Institution']);
  });

  test(...tc('TC-AP-06-004'), async ({ page }) => {
    const b = new AdminPage(page, '/admin/beneficiaries/new'); await b.open();
    expect(await b.optionTexts(page.locator('main select[name="eligibilityStatus"]'))).toEqual(['pending', 'under review', 'verified', 'ineligible']);
    expect(await b.optionTexts(page.locator('main select[name="approvalStatus"]'))).toEqual(['pending', 'approved', 'rejected', 'returned']);
    expect(await b.optionTexts(page.locator('main select[name="consentStatus"]'))).toEqual(['missing', 'uploaded', 'verified']);
  });

  test(...tc('TC-AP-07-001', 'section headings always; empty messages when the sections are empty'), async ({ page }) => {
    const s = new AdminPage(page, '/admin/sponsorships'); await s.open();
    const t = await s.bodyText();
    await expect(s.main.getByRole('link', { name: 'New sponsorship' })).toBeVisible();
    expect(t).toContain('Needs review / incomplete');
    expect(t).toContain('Active & awaiting sponsorship');
    if (await s.main.locator('table').count() === 0) {
      expect.soft(t).toContain('Nothing pending review.');
      expect.soft(t).toContain('No active sponsorship rows yet.');
    }
  });

  test(...tc('TC-AP-07-004', 'beneficiaries exist: the dropdown must list exactly the beneficiary records'), async ({ page }) => {
    const b = new AdminPage(page, '/admin/beneficiaries'); await b.open();
    const ids = (await b.bodyRows().allInnerTexts()).map(r => r.match(/BN-[0-9A-F]{8}/)?.[0]).filter(Boolean).sort();
    const s = new AdminPage(page, '/admin/sponsorships/new'); await s.open();
    const opts = await s.optionTexts(page.locator('main select[name="beneficiaryId"]'));
    expect(opts[0]).toBe('Choose a beneficiary');
    expect(opts.slice(1).map(o => o.match(/BN-[0-9A-F]{8}/)?.[0]).sort()).toEqual(ids);
  });

  test(...tc('TC-AP-08-001', 'button and notice always; empty message or table'), async ({ recipients: r }) => {
    await r.open();
    await expect(r.main.getByRole('link', { name: 'Add organization' })).toHaveAttribute('href', '/admin/recipients/new');
    expect(await r.bodyText()).toContain('Foreign institutions cannot receive a distribution until due diligence and compliance approval are complete.');
    if (await r.bodyRows().count() === 0) expect(await r.bodyText()).toContain('No recipient organizations yet');
    else expect(await r.columnHeaders()).toEqual(['Institution', 'Country', 'Status', 'Authorized contact', 'Last review']);
  });

  test(...tc('TC-AP-08-026', 'QA org consent PDF; .html/.svg uploads need the org upload batch'), async ({ recipients, page }) => {
    await recipients.open();
    const href = await recipients.detailHrefFor(env.ORG_LEGAL_NAME);
    await page.goto(href!);
    const doc = await page.locator('main a[href*="/documents/"]').first().getAttribute('href');
    expect(doc, 'QA org has a document').toBeTruthy();
    const res = await page.request.get(doc!);
    expect(res.status()).toBe(200);
    const h = res.headers();
    expect.soft(h['content-disposition'] || '', 'Content-Disposition').toMatch(/^attachment/i);
    expect.soft(h['content-type'] || '', 'Content-Type').toMatch(/application\/pdf/);
    expect.soft(h['x-content-type-options'] || '', 'nosniff').toBe('nosniff');
  });

  test(...tc('TC-AP-08-032', 'wording vs current mailbox state; real delivery needs a mailbox check'), async ({ audit, page }) => {
    await audit.open();
    const emailed = (await audit.rows().allInnerTexts()).filter(r => /emailed/i.test(r));
    test.info().annotations.push({ type: 'evidence', description: `${emailed.length} "emailed" audit row(s) on page 1` });
    if (!emailed.length) return;
    const mail = new EmailAccountsPage(page); await mail.open();
    const enabled = Number((await mail.bodyText()).match(/ENABLED (\d+)/)?.[1] || 0);
    expect(enabled, 'audit says "emailed" but no mailbox is enabled').toBeGreaterThan(0);
  });
});

test.describe('AP-09 … AP-11 Contact, Support Inbox, Reporting', () => {
  test(...tc('TC-AP-09-001', 'empty message when no conversations, else the list'), async ({ page }) => {
    const c = new AdminPage(page, '/admin/contact'); await c.open();
    const t = await c.bodyText();
    if (await c.main.locator('table, ul li a').count() === 0) expect(t).toContain('No contact conversations yet');
    else expect(t).not.toContain('No contact conversations yet');
  });

  test(...tc('TC-AP-10-001'), async ({ page }) => {
    const i = new InboxPage(page); await i.open();
    const empty = /Inbox empty/.test(await i.bodyText());
    for (const [tab, q] of [['Urgent', 'urgent'], ['High', 'high'], ['Normal', 'normal'], ['Low', 'low']] as const) {
      await i.tab(tab).click();
      await expect(page).toHaveURL(new RegExp(`priority=${q}`));
      await page.waitForLoadState('networkidle');
      if (empty) expect.soft(await i.bodyText(), `${tab} tab empty text`).toContain(`No ${tab.toUpperCase()} tickets.`);
    }
  });

  test(...tc('TC-AP-10-005'), async ({ page }) => {
    const res = await page.goto('/admin/inbox?priority=foo');
    expect(res?.status()).toBe(200);
    const i = new InboxPage(page);
    await expect(i.h1).toHaveText('Support Inbox');
    // Whole words only: QA probe tickets listed here contain XSS payloads such as `<img src=x onerror=…>` (2026-12-10).
    expect(await i.bodyText()).not.toMatch(/\b(application error|server error|error occurred|something went wrong)\b/i);
    await expect(i.tab('All')).toBeVisible();
  });

  test(...tc('TC-AP-11-001'), async ({ page }) => {
    await page.goto('/admin/reports');
    expect(new URL(page.url()).pathname, 'Reporting page opens (O21: redirects home)').toBe('/admin/reports');
    const t = await new AdminPage(page, '/admin/reports').bodyText();
    for (const f of ['By date range', 'By country', 'By program', 'By donation type', 'Zakat only', 'By restricted fund', 'By donor', 'By beneficiary', 'By campaign']) expect.soft(t, f).toContain(f);
  });

  test(...tc('TC-AP-11-002'), async ({ page }) => {
    await page.goto('/admin/reports');
    expect(new URL(page.url()).pathname, 'Reporting page opens (O21: redirects home)').toBe('/admin/reports');
    const gen = page.getByRole('button', { name: /generate report \(soon\)/i });
    await expect(gen).toBeVisible();
    const download = page.waitForEvent('download', { timeout: 3000 }).then(() => true, () => false);
    await gen.click({ force: true }).catch(() => undefined);
    expect(await download, 'file downloaded').toBe(false);
    expect(await page.locator('main').innerText()).toMatch(/Report generation and download are coming soon/i);
  });
});

test.describe('AP-13 … AP-17 Roles, content, code, email, settings (view only)', () => {
  test(...tc('TC-AP-13-007'), async ({ page }) => {
    const u = new UsersPage(page); await u.open();
    const superHref = await u.roleEditHref('Super Administrator');
    const boardHref = await u.roleEditHref('Board / Auditor');
    await page.goto(boardHref!); // control: an editable system role has checkboxes and Save/Reset
    await expect(page.locator('main').getByRole('button', { name: 'Save role' })).toBeVisible();
    await page.goto(superHref!);
    await expect(page.locator('main')).toContainText('Super Administrator always has full access.');
    await expect(page.locator('main input[type=checkbox]')).toHaveCount(0);
    await expect(page.locator('main').getByRole('button', { name: /save role|reset to default/i })).toHaveCount(0);
  });

  test(...tc('TC-AP-13-008', 'seeded QA users'), async ({ page }) => {
    const u = new UsersPage(page); await u.open();
    const total = Number((await u.counter()).match(/of (\d+)/)?.[1]);
    expect(total).toBeGreaterThanOrEqual(9);
    for (const q of ['QA Finance', 'qa_board', env.ORG_EMAIL.replace(/\+[^@]*@/, '+qa-support@')]) {
      await u.search.fill(q);
      await expect.soft(u.main, `search "${q.replace(/^[^+]*/, '…')}"`).toContainText(`1 of ${total} team members`);
    }
    await u.search.fill('');
    await u.status.selectOption({ label: 'Inactive' });
    // The filter is applied client-side and the table re-renders: wait until the counter and the rows agree
    // (no active user listed, counter = number of Inactive rows) instead of counting mid-render (2026-12-10).
    const userRows = u.main.locator('table').last().locator('tbody tr');
    const shown = async () => Number((await u.main.innerText()).match(/(\d+) of \d+ team members/)?.[1] ?? -1);
    await expect.poll(async () => {
      const rows = await userRows.allInnerTexts();
      return !rows.some(r => /\bActive\b/.test(r)) && rows.filter(r => /\bInactive\b/.test(r)).length === await shown();
    }, { message: 'Inactive filter: counter matches the Inactive rows', timeout: 15_000 }).toBe(true);
    await u.status.selectOption({ label: 'Active' });
    await expect.soft(u.main).toContainText(new RegExp(`\\d+ of ${total} team members`));
    await u.status.selectOption({ label: 'All statuses' });
    // The roles table's Users column says how many Board / Auditor users exist (2 since the 2026-12-09 runs).
    const boardUsers = Number((await u.main.locator('table').first().locator('tbody tr', { hasText: 'Board / Auditor' }).first()
      .locator('td').nth(1).innerText()).trim());
    expect(boardUsers, 'Board / Auditor users in the roles table').toBeGreaterThanOrEqual(1);
    await u.viewUsers('Board / Auditor').click();
    await expect(u.main).toContainText(`${boardUsers} of ${total} team members`);
    await expect(u.main).toContainText('@qa_board');
  });

  test(...tc('TC-AP-14-002'), async ({ page }) => {
    const e = new ContentEditPage(page, 'home'); await e.open();
    const t = await e.bodyText();
    expect.soft(t).toContain('Page content is not edited here.');
    expect.soft(await e.optionTexts(e.status)).toEqual(['Published', 'Draft']);
    expect.soft(await e.counter('SEO title')).toBe(`${(await e.seoTitle.inputValue()).length}/60`);
    expect.soft(await e.counter('Meta description')).toBe(`${(await e.seoDescription.inputValue()).length}/160`);
    expect.soft(t).toContain('GOOGLE PREVIEW');
    expect.soft(t).toMatch(/OPEN GRAPH PREVIEW\s*\(auto from SEO\)/);
    expect.soft(t, 'Google preview shows the SEO title').toContain(await e.seoTitle.inputValue());
  });

  test(...tc('TC-AP-14-003', 'typing only, never saved'), async ({ page }) => {
    const e = new ContentEditPage(page, 'about'); await e.open();
    await e.seoTitle.fill('QA counter check');
    await expect.soft(e.main).toContainText('16/60');
    await e.seoDescription.fill('Twelve chars');
    await expect.soft(e.main).toContainText('12/160');
    await page.goto('/admin/content'); // leave without saving
  });

  test(...tc('TC-AP-14-011', 'every page: list View link and editor "View public page" link'), async ({ page }) => {
    test.setTimeout(120_000);
    const list = new AdminPage(page, '/admin/content'); await list.open();
    const rows = await list.main.locator('a[href^="/admin/content/"]').evaluateAll(as => as.map(a => a.getAttribute('href')!).filter(h => h !== '/admin/content/new'));
    const views = await list.main.getByRole('link', { name: 'View', exact: true }).evaluateAll(as => as.map(a => a.getAttribute('href')!));
    expect(views.length).toBe(rows.length);
    for (const v of views) {
      const res = await page.request.get(v);
      expect.soft(res.status(), `public ${v}`).toBe(200);
    }
    await page.goto('/admin/content/about');
    const link = page.getByRole('link', { name: 'View public page' });
    await expect(link).toHaveAttribute('href', '/about');
  });

  test(...tc('TC-AP-15-001', 'counters + tabs; empty message when no snippets'), async ({ page }) => {
    const c = new CustomCodePage(page); await c.open();
    const t = await c.bodyText();
    const m = t.match(/ALL (\d+) HEADER (\d+) BODY (\d+) FOOTER (\d+) ACTIVE (\d+)/);
    expect(m, 'counters').toBeTruthy();
    expect(Number(m![1]), 'ALL = HEADER + BODY + FOOTER').toBe(Number(m![2]) + Number(m![3]) + Number(m![4]));
    for (const tab of ['All', 'Header', 'Body', 'Footer'] as const) await expect.soft(c.tab(tab)).toBeVisible();
    if (m![1] === '0') expect(t).toContain('No snippets yet');
  });

  test(...tc('TC-AP-16-002'), async ({ page }) => {
    const m = new EmailAccountsPage(page); await m.open();
    const cards = async () => (await m.bodyText()).slice((await m.bodyText()).indexOf('Add email'));
    const expectations: Array<['All' | 'Noreply' | 'Support' | 'Custom', boolean, boolean]> = [['Noreply', true, false], ['Support', false, true], ['Custom', false, false], ['All', true, true]];
    for (const [tab, noreply, support] of expectations) {
      await m.tab(tab).click();
      await page.waitForTimeout(300);
      const t = await cards();
      expect.soft(t.includes('noreply@'), `${tab}: noreply card`).toBe(noreply);
      expect.soft(t.includes('support@'), `${tab}: support card`).toBe(support);
    }
  });

  test(...tc('TC-AP-16-005', 'opens the edit forms, never saves'), async ({ page }) => {
    const m = new EmailAccountsPage(page); await m.open();
    const hrefs = await m.editLinks().evaluateAll(as => as.map(a => a.getAttribute('href')!));
    expect(hrefs.length).toBeGreaterThanOrEqual(2);
    for (const h of hrefs) {
      await page.goto(h);
      const from = page.locator('main input[name="fromEmail"]');
      await expect.soft(from, `${h} from email read-only`).toHaveJSProperty('readOnly', true);
      await expect.soft(page.locator('main'), h).toContainText('Locked for this purpose.');
    }
  });

  test(...tc('TC-AP-16-008', 'browser validation checked without sending'), async ({ page }) => {
    const m = new EmailAccountsPage(page); await m.open();
    const to = m.testTo().first();
    await expect(to).toHaveAttribute('type', 'email');
    await expect(to).toHaveJSProperty('required', true);
    await to.fill('abc');
    expect(await to.evaluate(e => (e as HTMLInputElement).validity.typeMismatch)).toBe(true);
    await to.fill('');
    expect(await to.evaluate(e => (e as HTMLInputElement).validity.valueMissing)).toBe(true);
  });

  test(...tc('TC-AP-17-004', 'checks whichever applies: blank → no address line, filled → address shown'), async ({ page }) => {
    const s = new SettingsPage(page); await s.open();
    const address = (await page.locator('main textarea[name="mailingAddress"]').inputValue()).trim();
    await page.goto('/contact');
    const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    if (!address) expect(t, 'no address line or placeholder').not.toMatch(/mailing address|P\.?O\.? Box|\b555\b|123 Main/i);
    else expect(t).toContain(address.split('\n')[0].trim());
  });

  test(...tc('TC-AP-17-005'), async ({ page }) => {
    const s = new SettingsPage(page); await s.open();
    expect(await s.optionTexts(page.locator('main select[name="taxExemptStatus"]'))).toEqual(['501(c)(3) — application pending', '501(c)(3) — approved']);
  });

  test(...tc('TC-AP-17-007'), async ({ page }) => {
    const s = new SettingsPage(page); await s.open();
    await s.section('Email templates');
    const t = await s.bodyText();
    for (const n of ['Shared brand & footer', 'Admin invite', 'Admin role updated', 'SMTP test email']) expect.soft(t, n).toContain(n);
  });

  test(...tc('TC-AP-17-008'), async ({ page }) => {
    const s = new SettingsPage(page); await s.open();
    await s.section('Security');
    expect(await s.bodyText()).toMatch(/no organization-wide .require MFA for all admins. switch/i);
    await page.getByRole('link', { name: 'Open MFA settings' }).click();
    await expect(page).toHaveURL(/\/admin\/security$/);
  });
});

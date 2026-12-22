import { request as pwRequest, type Page } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ORG_STATE } from '../../src/config/paths';
import { failIf } from '../../src/utils/blocked';
import {
  AdminLoginPage, AdminPage, adminSession, AuditTrailPage, ContentEditPage, DistributionsPage, DonationsPage, fundBalances, money, RecipientsPage, type LedgerRow,
} from '../../src/pages/admin/AdminPages';

/** Admin checks that change nothing (daily). Sign-in cases use the QA admin, never ADMIN_USER. */
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });

/** Minimal CSV parser (RFC 4180 quotes). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c !== ''));
}

/** One row of "Verified fund activity" on /admin/funds (amount is negative for debits). */
interface ActivityRow { date: string; fund: string; type: string; ref: string; amount: number; href: string }
/**
 * Every verified-activity row (all pages, 25 per page). Pages are opened by URL (`?page=N`): the "Next" link is a
 * client-side navigation, and reading the table right after clicking it re-read page 1 (duplicates, 2026-12-10).
 */
async function verifiedActivity(page: Page): Promise<ActivityRow[]> {
  const out: ActivityRow[] = [];
  for (let n = 1; n <= 20; n++) {
    await page.goto(`/admin/funds?page=${n}`); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const table = page.locator('main table').filter({ has: page.locator('th', { hasText: 'Reference' }) }).first();
    out.push(...await table.locator('tbody tr').evaluateAll(rs => rs.map(r => {
      const c = [...(r as HTMLTableRowElement).cells].map(x => (x.textContent ?? '').replace(/\s+/g, ' ').trim());
      const amt = c[4] ?? '';
      return {
        date: c[0], fund: c[1], type: c[2], ref: c[3], href: r.querySelector('a')?.getAttribute('href') ?? '',
        amount: (/[−-]/.test(amt) ? -1 : 1) * (Number(amt.replace(/[^\d.]/g, '')) || 0),
      };
    })));
    const m = (await page.locator('main').innerText()).match(/Showing (\d+)–(\d+) of (\d+)/);
    if (m && Number(m[1]) !== (n - 1) * 25 + 1) throw new Error(`/admin/funds?page=${n} shows "${m[0]}"`);
    if (!m || Number(m[2]) >= Number(m[3])) break;
  }
  return out;
}
const round2 = (n: number) => Math.round(n * 100) / 100;

test.describe('AP admin read-only extras', () => {
  test(...tc('TC-AP-01-016', 'QA admin: one failed sign-in, one good sign-in, sign-out'), async ({ browser, audit }) => {
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await ctx.newPage();
    const l = new AdminLoginPage(page); await l.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await l.signIn(env.QA_ADMIN_USER, `Wrong-${Date.now()}`);
    await l.errorText();
    await l.open(); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await l.signIn(env.QA_ADMIN_USER, env.get('QA_ADMIN_PASSWORD'));
    await page.waitForURL(u => !u.pathname.startsWith('/admin/login'), { timeout: 30_000 });
    const shell = new AdminPage(page);
    if (await shell.hasShell()) await shell.signOut.click();
    await expect(page).toHaveURL(/\/admin\/login/);
    await ctx.close();
    await audit.open();
    const rows = (await audit.rows().allInnerTexts()).slice(0, 15).map(r => r.replace(/\s+/g, ' '));
    for (const want of ['Admin sign-in failed', 'Admin signed in', 'Admin signed out']) {
      expect.soft(rows.some(r => r.includes(want) && /admin_user [0-9a-f-]{36}/.test(r)), `"${want}" with an admin_user id`).toBe(true);
    }
  });

  test(...tc('TC-AP-12-006', 'the setup sign-in vs the displayed "Timestamp (ET)"'), async ({ audit }) => {
    await audit.open();
    const first = (await audit.rows().first().innerText()).replace(/\s+/g, ' ');
    const m = first.match(/(\w{3} \d{1,2}, \d{4}), (\d{1,2}):(\d{2}) (AM|PM) ET/);
    expect(m, `timestamp format in "${first.slice(0, 60)}"`).toBeTruthy();
    const nowEt = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }));
    const h = (Number(m![2]) % 12) + (m![4] === 'PM' ? 12 : 0);
    const shown = new Date(`${m![1]} ${h}:${m![3]}`);
    const diff = Math.abs(nowEt.getTime() - shown.getTime()) / 60_000;
    evidence(`newest row "${first.slice(0, 40)}"; minutes from now in ET: ${Math.round(diff)}`);
    expect(diff, 'newest audit row is within 3 h of now in ET (wrong zone shows 5+ h)').toBeLessThan(180);
  });

  test(...tc('TC-AP-02-005', 'Compliance sees the pending org items; Content Manager is kept off Overview'), async ({ browser }) => {
    const comp = await adminSession(browser, env.get('QA_ROLE_COMPLIANCE_USER'), env.QA_ROLE_PASSWORD);
    await comp.admin.page.goto('/admin');
    const t = (await comp.admin.page.locator('main').innerText()).replace(/\s+/g, ' ');
    evidence(`Compliance overview: ${t.match(/Awaiting attention \d+[^.]*/)?.[0]}`);
    expect(t).toMatch(/Awaiting attention \d+/);
    await comp.context.close();
    const cm = await adminSession(browser, env.get('QA_ROLE_CONTENT_USER'), env.QA_ROLE_PASSWORD);
    const res = await cm.context.request.get('/admin', { maxRedirects: 0 });
    expect(res.status(), 'Content Manager on /admin').toBe(307);
    expect(res.headers()['location'] ?? '').toMatch(/\/admin\/content/);
    await cm.context.close();
  });

  test(...tc('TC-AP-02-010', 'org session (donor half needs a verified donor)'), async () => {
    const org = await pwRequest.newContext({ baseURL: env.BASE_URL, storageState: ORG_STATE });
    const res = await org.get('/api/admin/notifications', { failOnStatusCode: false });
    const body = await res.text();
    evidence(`org cookie → HTTP ${res.status()}: ${body.slice(0, 120)}`);
    expect([401, 403]).toContain(res.status());
    expect(body).not.toMatch(/T-[0-9A-F]{8}|RO-[0-9A-F]{8}|@/);
    await org.dispose();
  });

  test(...tc('TC-AP-06-015', 'Finance opens the QA beneficiary URL'), async ({ browser, page }) => {
    await new AdminPage(page, '/admin/beneficiaries').open();
    const href = (await page.locator('main a[href^="/admin/beneficiaries/"]', { hasText: /BN-/ }).first().getAttribute('href'))!;
    const fin = await adminSession(browser, env.get('QA_ROLE_FINANCE_USER'), env.QA_ROLE_PASSWORD);
    for (const u of [href, `${href}/edit`]) {
      const res = await fin.context.request.get(u, { maxRedirects: 0 });
      const body = await res.text();
      expect.soft(res.status(), `${u} for Finance`).toBe(307);
      expect.soft(body, 'private data in the response').not.toMatch(/QA Test Child|Guardian|BN-[0-9A-F]{8}/);
    }
    await fin.context.close();
  });

  test(...tc('TC-AP-08-028', 'Org A document URL fetched by qa_finance and qa_content'), async ({ browser, page }) => {
    const r = new RecipientsPage(page); await r.open();
    await page.goto((await r.detailHrefFor(env.ORG_LEGAL_NAME))!);
    const doc = await page.locator('main a[href*="/documents/"]').first().getAttribute('href');
    failIf(!doc, 'QA Org A has no documents');
    for (const key of ['QA_ROLE_FINANCE_USER', 'QA_ROLE_CONTENT_USER']) {
      const s = await adminSession(browser, env.get(key), env.QA_ROLE_PASSWORD);
      const res = await s.context.request.get(doc!, { maxRedirects: 0 });
      const body = await res.body();
      evidence(`${key}: HTTP ${res.status()} ${res.headers()['location'] ?? ''}, ${body.length} bytes, type ${res.headers()['content-type'] ?? '-'}`);
      expect.soft([302, 303, 307, 401, 403, 404], `${key} status`).toContain(res.status());
      expect.soft(res.headers()['content-disposition'] ?? '', `${key} got a file`).not.toMatch(/attachment/i);
      await s.context.close();
    }
  });

  test(...tc('TC-AP-17-010'), async ({ browser }) => {
    const fin = await adminSession(browser, env.get('QA_ROLE_FINANCE_USER'), env.QA_ROLE_PASSWORD);
    const res = await fin.context.request.get('/admin/settings', { maxRedirects: 0 });
    expect(res.status()).toBe(307);
    expect(await res.text()).not.toMatch(/Save organization|legalName/);
    await fin.context.close();
  });

  test(...tc('TC-AP-03-005', 'export downloaded and parsed (no file left on disk)'), async ({ page }) => {
    await new AdminPage(page, '/admin/donors').open();
    const res = await page.request.get('/admin/donors/export');
    expect(res.status()).toBe(200);
    expect.soft(res.headers()['content-disposition'] ?? '', 'download').toMatch(/attachment/i);
    const rows = parseCsv(await res.text());
    const header = rows[0].map(h => h.trim());
    evidence(`columns: ${header.join(', ')}; data rows: ${rows.length - 1}`);
    for (const col of ['Donor ID', 'Name', 'Email']) expect.soft(header.join('|'), col).toMatch(new RegExp(col, 'i'));
    expect(header.join('|'), 'secret columns').not.toMatch(/password|hash|token|secret/i);
    for (const r of rows.slice(1)) expect.soft(r.length, 'every row has the header\'s column count').toBe(header.length);
    const formula = rows.slice(1).flat().filter(c => /^[=+\-@\t\r]/.test(c));
    expect(formula, 'unneutralised formula-like cells').toEqual([]);
  });

  test(...tc('TC-AP-03-010', 'checks every exported cell; a formula-named donor is created by the weekly donate run'), async ({ page }) => {
    const res = await page.request.get('/admin/donors/export');
    const cells = parseCsv(await res.text()).slice(1).flat();
    const risky = cells.filter(c => /^[=+\-@\t\r]/.test(c));
    const neutralised = cells.filter(c => /^'[=+\-@]/.test(c));
    evidence(`formula-like cells: ${risky.length}; neutralised with a leading quote: ${neutralised.length}`);
    expect(risky, 'cells that would run as a formula in Excel/Sheets').toEqual([]);
  });

  test(...tc('TC-BS-08-001', 'every Site Content page: public <title> vs admin SEO title'), async ({ page, request }) => {
    test.setTimeout(180_000);
    await new AdminPage(page, '/admin/content').open();
    const pages = await page.locator('main a').filter({ hasText: /^Edit$/ }).evaluateAll(as => as.map(a => a.getAttribute('href')!.replace('/admin/content/', '')));
    const diffs: string[] = [];
    for (const slug of pages) {
      const e = new ContentEditPage(page, slug); await e.open();
      const want = await e.seoTitle.inputValue();
      const path = (await e.main.getByRole('link', { name: 'View public page' }).getAttribute('href'))!;
      const html = await (await request.get(path)).text();
      const got = (html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '').replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"');
      if (!got.startsWith(want)) diffs.push(`${path}: admin "${want}" vs public "${got}"`);
    }
    expect(diffs).toEqual([]);
  });

  test(...tc('TC-BS-08-002', 'every Site Content page: public meta description vs admin'), async ({ page, request }) => {
    test.setTimeout(180_000);
    await new AdminPage(page, '/admin/content').open();
    const pages = await page.locator('main a').filter({ hasText: /^Edit$/ }).evaluateAll(as => as.map(a => a.getAttribute('href')!.replace('/admin/content/', '')));
    const diffs: string[] = [];
    for (const slug of pages) {
      const e = new ContentEditPage(page, slug); await e.open();
      const want = await e.seoDescription.inputValue();
      const path = (await e.main.getByRole('link', { name: 'View public page' }).getAttribute('href'))!;
      const html = await (await request.get(path)).text();
      const got = (html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '').replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"');
      if (got !== want) diffs.push(`${path}: differs`);
    }
    expect(diffs).toEqual([]);
  });

  test(...tc('TC-AP-05-004', 'every credit row checked against its gift: payment event present, gift not Pending, same credited amount'), async ({ page }) => {
    test.setTimeout(900_000);
    const rows = await verifiedActivity(page);
    const ledger = new Map<string, LedgerRow>((await new DonationsPage(page).allRows()).map(r => [r.id, r]));
    const credits = rows.filter(r => r.type === 'Donation credit');
    const pending = [...ledger.values()].filter(r => /Pending|Failed/i.test(r.status)).map(r => r.id);
    evidence(`activity rows ${rows.length} (credits ${credits.length}); ledger gifts ${ledger.size}, Pending/Failed ${pending.length}`);
    expect(pending.length, 'precondition: at least one Pending gift in the ledger').toBeGreaterThan(0);
    expect(rows.filter(r => pending.includes(r.ref)).map(r => `${r.type} ${r.ref}`), 'Pending/failed gifts listed in verified activity').toEqual([]);
    expect(rows.filter(r => !/^(Donation credit|Confirmed refund debit)$/.test(r.type)).map(r => r.type), 'unexpected row types').toEqual([]);
    const seen = new Set<string>();
    const todo: typeof credits = [];
    for (const r of credits) {
      if (seen.has(r.ref)) { expect.soft(r.ref, 'gift credited twice').toBe(''); continue; }
      seen.add(r.ref); todo.push(r);
      expect.soft(ledger.get(r.ref)?.status ?? 'not in ledger', `${r.ref} ledger status`).not.toMatch(/Pending|Failed|not in ledger/i);
    }
    // One detail page per gift and the ledger keeps growing: three tabs share the list (one tab passed 5 minutes, 2026-12-16).
    const text = new Map<string, string>(); const queue = [...todo];
    await Promise.all([0, 1, 2].map(async () => {
      const tab = await page.context().newPage();
      for (let r = queue.shift(); r; r = queue.shift()) {
        await tab.goto(r.href);
        await tab.getByText('Payment events').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
        await tab.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
        text.set(r.ref, (await tab.locator('main').innerText()).replace(/\s+/g, ' '));
      }
      await tab.close();
    }));
    for (const r of todo) {
      const t = text.get(r.ref) ?? '';
      expect.soft(t.slice(t.indexOf('Payment events')), `${r.ref}: payment event that credited the fund`).toMatch(/payment\.succeeded credited/);
      expect.soft(money(t.match(/Credited to fund (\$[\d,.]+)/)?.[1]), `${r.ref}: activity amount = credited to fund`).toBeCloseTo(r.amount, 2);
    }
    for (const r of rows.filter(x => x.type === 'Confirmed refund debit')) {
      expect.soft(seen.has(r.ref), `${r.ref}: debit has a matching credit`).toBe(true);
      expect.soft(credits.find(c => c.ref === r.ref)?.amount ?? 0, `${r.ref}: debit = the credited amount`).toBeCloseTo(-r.amount, 2);
    }
  });

  test(...tc('TC-AP-05-012', 'per fund: card = verified credits − confirmed refund debits − distributions; Zakat rows only for Zakat gifts'), async ({ page }) => {
    test.setTimeout(240_000);
    const cards = await fundBalances(page);
    const rows = await verifiedActivity(page);
    const ledger = new Map<string, LedgerRow>((await new DonationsPage(page).allRows()).map(r => [r.id, r]));
    const d = new DistributionsPage(page); await d.open();
    const names = Object.keys(cards).sort((a, b) => b.length - a.length);
    const distBy: Record<string, number> = {};
    for (const r of await d.rows()) {
      const f = names.find(n => r.fundPurpose.startsWith(n));
      expect.soft(f, `fund of ${r.id} ("${r.fundPurpose.slice(0, 40)}")`).toBeTruthy();
      if (f) distBy[f] = round2((distBy[f] ?? 0) + money(r.amount));
    }
    const lines: string[] = [];
    for (const f of names) {
      const credits = round2(rows.filter(r => r.fund === f && r.amount > 0).reduce((t, r) => t + r.amount, 0));
      const debits = round2(-rows.filter(r => r.fund === f && r.amount < 0).reduce((t, r) => t + r.amount, 0));
      const out = distBy[f] ?? 0;
      if (credits || debits || out || cards[f]) lines.push(`${f}: card $${cards[f].toFixed(2)} vs ${credits} − ${debits} − ${out}`);
      expect.soft(cards[f], `${f}: card = credits − refund debits − distributions (${credits} − ${debits} − ${out})`).toBeCloseTo(round2(credits - debits - out), 2);
    }
    evidence(lines.join(' | '));
    expect(rows.filter(r => !names.includes(r.fund)).map(r => r.fund), 'activity rows for an unknown fund').toEqual([]);
    // Restricted separation: a Zakat-fund row only for Zakat gifts, and every row sits in its gift's own fund.
    for (const r of rows) {
      const g = ledger.get(r.ref);
      if (!g) { expect.soft(r.ref, 'activity reference not found in the ledger').toBe(''); continue; }
      expect.soft(r.fund === 'Zakat', `${r.ref} (${g.fund}, Zakat ${g.zakat}) listed under ${r.fund}`).toBe(g.fund === 'Zakat' || g.zakat === 'Yes');
      expect.soft(r.fund, `${r.ref}: activity fund = gift fund`).toBe(g.fund);
    }
  });
});

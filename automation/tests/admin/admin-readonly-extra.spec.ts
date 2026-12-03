import { request as pwRequest } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ORG_STATE } from '../../src/config/paths';
import { AdminLoginPage, AdminPage, adminSession, AuditTrailPage, ContentEditPage, RecipientsPage } from '../../src/pages/admin/AdminPages';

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
    test.skip(!doc, 'QA Org A has no documents');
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
});

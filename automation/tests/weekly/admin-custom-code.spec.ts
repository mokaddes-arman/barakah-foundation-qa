import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { AdminPage, adminSession } from '../../src/pages/admin/AdminPages';
import { ChatWidget } from '../../src/pages/components/SiteChrome';

/**
 * WEEKLY Custom Code: snippets are invisible (<meta>, hidden <div>), labelled "QA <stamp> …" and deleted in `finally`
 * (global teardown is the backstop). Snippets are injected CLIENT-SIDE (the HTML carries them only in the RSC payload),
 * so placement is checked in the rendered DOM, not in view-source.
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 240_000 });

const STAMP = (process.env.QA_RUN_ID || `local${Date.now()}`).replace(/\D/g, '').slice(0, 12);
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });
type Dest = 'Header' | 'Body' | 'Footer';

async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE }); return { ctx, page: await ctx.newPage() };
}
async function addSnippet(page: Page, label: string, dest: Dest, code: string): Promise<string> {
  await new AdminPage(page, '/admin/custom-code/new').open();
  const serial = (await page.locator('main').innerText()).match(/saved as serial #(\d+)/i)?.[1] ?? '?';
  await page.locator('main [name="label"]').fill(label);
  await page.locator('main [name="destination"]').selectOption({ label: { Header: 'Header — Inside head tag', Body: 'Body — Right after body opens', Footer: 'Footer — Before body closes' }[dest] });
  await page.locator('main [name="code"]').fill(code);
  await page.getByRole('button', { name: /^Save as/ }).click();
  await page.waitForURL(/custom-code(\?saved=1)?$/, { timeout: 30_000 });
  return serial;
}
const snippetRow = (page: Page, label: string) =>
  page.locator('main :is(li, tr, article, section, div)').filter({ hasText: label }).filter({ has: page.getByRole('button', { name: 'Delete' }) }).last();
async function deleteSnippets(page: Page, labelPart: string) {
  page.on('dialog', d => d.accept());
  for (let i = 0; i < 15; i++) {
    await new AdminPage(page, '/admin/custom-code').open();
    const r = snippetRow(page, labelPart);
    if (!(await r.count())) break;
    await r.getByRole('button', { name: 'Delete' }).click();
    await page.waitForTimeout(2000);
  }
}
/** Loads a public page and returns where each marker element sits in the rendered DOM. */
async function where(page: Page, path: string, ids: string[]) {
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}qa=${Date.now()}`); await page.waitForLoadState('load'); await page.waitForTimeout(1500);
  return page.evaluate(list => list.map(id => {
    const el = document.getElementById(id) ?? document.querySelector(`meta[name="${id}"]`);
    if (!el) return { id, found: false, inHead: false, beforeMain: false, afterMain: false, index: -1 };
    const main = document.querySelector('main');
    const pos = main ? main.compareDocumentPosition(el) : 0;
    const all = [...document.querySelectorAll('[id^="qa-"], meta[name^="qa-"]')];
    return { id, found: true, inHead: !!el.closest('head'), beforeMain: !!(pos & Node.DOCUMENT_POSITION_PRECEDING), afterMain: !!(pos & Node.DOCUMENT_POSITION_FOLLOWING), index: all.indexOf(el) };
  }), ids);
}

test.describe('AP-15 / BS-08 / AP-18 Custom Code (snippets deleted afterwards)', () => {
  test(...tc('TC-AP-15-002', 'header <meta>; counters; tag in the rendered <head>', ['TC-BS-08-009']), async ({ browser, page }) => {
    const a = await admin(browser);
    const label = `QA ${STAMP} header`;
    try {
      const serial = await addSnippet(a.page, label, 'Header', `<meta name="qa-h-${STAMP}" content="1">`);
      const t = await new AdminPage(a.page, '/admin/custom-code').open().then(() => a.page.locator('main').innerText());
      evidence(`saved as #${serial}; ${t.replace(/\s+/g, ' ').match(/ALL \d+ HEADER \d+ BODY \d+ FOOTER \d+ ACTIVE \d+/)?.[0]}`);
      expect(t).toContain(label);
      const [m] = await where(page, '/', [`qa-h-${STAMP}`]);
      expect(m.found && m.inHead, 'meta tag inside <head>').toBe(true);
    } finally { await deleteSnippets(a.page, label); await a.ctx.close(); }
  });

  test(...tc('TC-AP-18-016', 'header + body + footer snippets on /, /about, /donate; placement and order'), async ({ browser, page }) => {
    const a = await admin(browser);
    const base = `QA ${STAMP} trio`;
    try {
      await addSnippet(a.page, `${base} H`, 'Header', `<meta name="qa-th-${STAMP}" content="1">`);
      await addSnippet(a.page, `${base} B`, 'Body', `<div id="qa-tb-${STAMP}" hidden></div>`);
      await addSnippet(a.page, `${base} F`, 'Footer', `<div id="qa-tf-${STAMP}" hidden></div>`);
      for (const path of ['/', '/about', '/donate']) {
        const [h, b, f] = await where(page, path, [`qa-th-${STAMP}`, `qa-tb-${STAMP}`, `qa-tf-${STAMP}`]);
        expect.soft(h.found && h.inHead, `${path}: header snippet in <head>`).toBe(true);
        expect.soft(b.found && !b.inHead && b.beforeMain, `${path}: body snippet right after <body> opens (before main)`).toBe(true);
        expect.soft(f.found && !f.inHead && f.afterMain, `${path}: footer snippet before </body> (after main)`).toBe(true);
      }
    } finally { await deleteSnippets(a.page, base); await a.ctx.close(); }
  });

  test(...tc('TC-AP-15-003', 'body and footer destinations', ['TC-BS-08-010']), async ({ browser, page }) => {
    const a = await admin(browser);
    const base = `QA ${STAMP} bf`;
    try {
      await addSnippet(a.page, `${base} B`, 'Body', `<div id="qa-body-${STAMP}" hidden></div>`);
      await addSnippet(a.page, `${base} F`, 'Footer', `<div id="qa-foot-${STAMP}" hidden></div>`);
      const [b, f] = await where(page, '/zakat', [`qa-body-${STAMP}`, `qa-foot-${STAMP}`]);
      expect(b.found && b.beforeMain, 'body snippet before the page content').toBe(true);
      expect(f.found && f.afterMain, 'footer snippet after the page content').toBe(true);
    } finally { await deleteSnippets(a.page, base); await a.ctx.close(); }
  });

  test(...tc('TC-AP-15-004', 'two header snippets: #1 before #2', ['TC-BS-08-011']), async ({ browser, page }) => {
    const a = await admin(browser);
    const base = `QA ${STAMP} order`;
    try {
      await addSnippet(a.page, `${base} 1`, 'Header', `<meta name="qa-o1-${STAMP}" content="1">`);
      await addSnippet(a.page, `${base} 2`, 'Header', `<meta name="qa-o2-${STAMP}" content="2">`);
      const [one, two] = await where(page, '/', [`qa-o1-${STAMP}`, `qa-o2-${STAMP}`]);
      expect(one.found && two.found).toBe(true);
      expect(one.index, '#1 loads before #2').toBeLessThan(two.index);
    } finally { await deleteSnippets(a.page, base); await a.ctx.close(); }
  });

  test(...tc('TC-AP-15-005'), async ({ browser }) => {
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/custom-code/new').open();
    await a.page.locator('main [name="label"]').fill(`QA ${STAMP} empty`);
    await a.page.getByRole('button', { name: /^Save as/ }).click();
    await expect(a.page.locator('main [name="code"]')).toHaveJSProperty('validity.valueMissing', true);
    await new AdminPage(a.page, '/admin/custom-code').open();
    expect(await a.page.locator('main').innerText()).not.toContain(`QA ${STAMP} empty`);
    await a.ctx.close();
  });

  test(...tc('TC-AP-15-006', 'public page vs /admin, /portal/login, /organization/login'), async ({ browser, page }) => {
    const a = await admin(browser);
    const label = `QA ${STAMP} scope`;
    try {
      await addSnippet(a.page, label, 'Body', `<div id="qa-scope-${STAMP}" hidden></div>`);
      expect((await where(page, '/', [`qa-scope-${STAMP}`]))[0].found, 'runs on public pages').toBe(true);
      for (const p of ['/portal/login', '/organization/login']) evidence(`${p}: snippet ${(await where(page, p, [`qa-scope-${STAMP}`]))[0].found ? 'PRESENT' : 'absent'}`);
      await a.page.goto('/admin'); await a.page.waitForTimeout(1500);
      expect(await a.page.locator(`#qa-scope-${STAMP}`).count(), 'snippet loaded inside /admin').toBe(0);
    } finally { await deleteSnippets(a.page, label); await a.ctx.close(); }
  });

  test(...tc('TC-BS-08-013', '/admin, /portal/login, /organization/login'), async ({ browser, page }) => {
    const a = await admin(browser);
    const label = `QA ${STAMP} admin-scope`;
    try {
      await addSnippet(a.page, label, 'Header', `<meta name="qa-as-${STAMP}" content="1">`);
      await a.page.goto('/admin'); await a.page.waitForTimeout(1500);
      expect(await a.page.locator(`meta[name="qa-as-${STAMP}"]`).count(), 'in /admin').toBe(0);
      const found: string[] = [];
      for (const p of ['/portal/login', '/organization/login']) if ((await where(page, p, [`qa-as-${STAMP}`]))[0].found) found.push(p);
      evidence(`present on portal logins: ${found.join(', ') || 'none'}`);
    } finally { await deleteSnippets(a.page, label); await a.ctx.close(); }
  });

  test(...tc('TC-AP-15-008', 'Disable, then Delete; public output and counters checked'), async ({ browser, page }) => {
    const a = await admin(browser);
    const label = `QA ${STAMP} disable`;
    try {
      await addSnippet(a.page, label, 'Body', `<div id="qa-dis-${STAMP}" hidden></div>`);
      expect((await where(page, '/', [`qa-dis-${STAMP}`]))[0].found).toBe(true);
      await new AdminPage(a.page, '/admin/custom-code').open();
      await snippetRow(a.page, label).getByRole('button', { name: 'Disable' }).click();
      await a.page.waitForTimeout(2000);
      await new AdminPage(a.page, '/admin/custom-code').open();
      evidence(`row after Disable: ${(await snippetRow(a.page, label).innerText()).replace(/\s+/g, ' ').slice(0, 80)}`);
      expect((await where(page, '/', [`qa-dis-${STAMP}`]))[0].found, 'disabled snippet still served').toBe(false);
      await deleteSnippets(a.page, label);
      await new AdminPage(a.page, '/admin/custom-code').open();
      expect(await a.page.locator('main').innerText()).not.toContain(label);
      const audit = new AdminPage(a.page, '/admin/audit'); await audit.open();
      expect.soft((await audit.bodyText()).slice(0, 3000), 'snippet changes audited').toMatch(/snippet|custom code/i);
    } finally { await deleteSnippets(a.page, label); await a.ctx.close(); }
  });

  test(...tc('TC-BS-08-012', 'deleted snippet no longer served'), async ({ browser, page }) => {
    const a = await admin(browser);
    const label = `QA ${STAMP} removed`;
    await addSnippet(a.page, label, 'Footer', `<div id="qa-rm-${STAMP}" hidden></div>`);
    await deleteSnippets(a.page, label);
    expect((await where(page, '/about', [`qa-rm-${STAMP}`]))[0].found).toBe(false);
    await a.ctx.close();
  });

  test(...tc('TC-AP-15-009', 'unclosed <div><span> in Body; donate and chat still usable'), async ({ browser, page }) => {
    const a = await admin(browser);
    const label = `QA ${STAMP} broken`;
    try {
      await addSnippet(a.page, label, 'Body', `<div id="qa-broken-${STAMP}" hidden><span>`);
      await page.goto(`/donate?qa=${Date.now()}`);
      await page.locator('main input[type="number"]').first().fill('25');
      await expect(page.locator('aside').first()).toContainText('$25');
      await page.goto('/');
      await new ChatWidget(page).launcher.click();
      await expect(new ChatWidget(page).input).toBeVisible();
    } finally { await deleteSnippets(a.page, label); await a.ctx.close(); }
  });

  test(...tc('TC-BS-08-014', 'footer script that throws; pages keep working; error stays in the console'), async ({ browser, page }) => {
    const a = await admin(browser);
    const label = `QA ${STAMP} throws`;
    const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    try {
      await addSnippet(a.page, label, 'Footer', `<script>throw new Error('qa-snippet-${STAMP}')</script>`);
      await page.goto(`/donate?qa=${Date.now()}`); await page.waitForTimeout(1500);
      await page.locator('main input[type="number"]').first().fill('50');
      await expect(page.locator('aside').first()).toContainText('$50');
      await page.goto('/'); await new ChatWidget(page).launcher.click();
      await expect(new ChatWidget(page).input).toBeVisible();
      evidence(`snippet script ${errors.some(e => e.includes(`qa-snippet-${STAMP}`)) ? 'ran (error isolated to the console)' : 'did not run (scripts in snippets are not executed)'}`);
    } finally { await deleteSnippets(a.page, label); await a.ctx.close(); }
  });

  test(...tc('TC-AP-15-007', 'Finance and Donor Support role users'), async ({ browser }) => {
    for (const key of ['QA_ROLE_FINANCE_USER', 'QA_ROLE_SUPPORT_USER']) {
      const { context, admin: s } = await adminSession(browser, env.get(key), env.QA_ROLE_PASSWORD);
      for (const p of ['/admin/custom-code', '/admin/custom-code/new']) {
        const res = await context.request.get(p, { maxRedirects: 0 });
        expect.soft(res.status(), `${key} ${p}`).toBeGreaterThanOrEqual(300);
        expect.soft(res.status(), `${key} ${p}`).toBeLessThan(400);
      }
      void s; await context.close();
    }
  });
});

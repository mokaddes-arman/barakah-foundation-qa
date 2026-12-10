import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { ADMIN_STATE } from '../../src/config/paths';
import { AdminPage, ContentEditPage } from '../../src/pages/admin/AdminPages';
import { SiteHeader } from '../../src/pages/components/SiteChrome';

/**
 * WEEKLY Site Content changes that are visible on the public site. Each test snapshots what it changes and restores it
 * in `finally` (SEO values, index status, menu flag, menu order), so the public site differs for seconds only.
 * Deletion is only ever tried on a QA page the test creates itself.
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 600_000 }); // menu moves go one slot per lift

const STAMP = (process.env.QA_RUN_ID || `local${Date.now()}`).replace(/\D/g, '').slice(0, 12);
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });

async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE }); return { ctx, page: await ctx.newPage() };
}
async function seo(page: Page, slug: string) {
  const e = new ContentEditPage(page, slug); await e.open();
  return { e, title: await e.seoTitle.inputValue(), desc: await e.seoDescription.inputValue(), status: await e.status.inputValue() };
}
async function saveSeo(page: Page, slug: string, v: { title?: string; desc?: string; status?: string }) {
  const e = new ContentEditPage(page, slug); await e.open();
  if (v.title !== undefined) await e.seoTitle.fill(v.title);
  if (v.desc !== undefined) await e.seoDescription.fill(v.desc);
  if (v.status !== undefined) await e.status.selectOption(v.status);
  await e.main.getByRole('button', { name: 'Save SEO' }).click();
  await page.waitForLoadState('load'); await page.waitForTimeout(1500);
  return (await e.main.innerText()).replace(/\s+/g, ' ');
}
/** Public <head> values of a path, fetched without cache. */
async function head(page: Page, path: string) {
  const html = await (await page.request.get(`${path}?qa=${Date.now()}`)).text();
  const meta = (n: string) => html.match(new RegExp(`<meta[^>]+(?:name|property)="${n}"[^>]+content="([^"]*)"`))?.[1] ?? null;
  return { html, title: html.match(/<title>([^<]*)<\/title>/)?.[1] ?? '', description: meta('description'), ogTitle: meta('og:title'), ogDescription: meta('og:description'), robots: meta('robots') };
}
const unescape = (s: string) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/** Site Content list helpers: rows are <li> with a "Drag to reorder <Page>" handle and an ON/OFF menu button. */
const handle = (page: Page, label: string) => page.getByRole('button', { name: `Drag to reorder ${label}`, exact: true });
const row = (page: Page, label: string) => page.locator('main li', { has: handle(page, label) });
/** The ON/OFF menu toggle (its accessible name is not just "ON", so match the visible text). */
const menuButton = (page: Page, label: string) => row(page, label).locator('button').filter({ hasText: /^(on|off)$/i }); // text is "On", shown uppercase
/** Exact name: the drag handle ("Drag to reorder QA Delete Probe …") also contains "Delete". */
const deleteButton = (page: Page, label: string) => row(page, label).getByRole('button', { name: 'Delete', exact: true });
async function order(page: Page): Promise<string[]> {
  await new AdminPage(page, '/admin/content').open();
  return page.locator('main [aria-roledescription="sortable"]').evaluateAll(hs => hs.map(h => (h.getAttribute('aria-label') || '').replace('Drag to reorder ', '')));
}
async function menuFlag(page: Page, label: string): Promise<'ON' | 'OFF'> {
  await new AdminPage(page, '/admin/content').open();
  return (await menuButton(page, label).innerText()).trim().toUpperCase() as 'ON' | 'OFF';
}
async function setMenu(page: Page, label: string, want: 'ON' | 'OFF') {
  if (await menuFlag(page, label) === want) return;
  await menuButton(page, label).click();
  await expect.poll(() => menuFlag(page, label), { timeout: 20_000 }).toBe(want);
}
/**
 * Keyboard drag (dnd-kit): Space to lift, ONE arrow, Space to drop, then re-read the order. Several arrow presses in
 * one lift land unpredictably (it scrambled the public menu once), so the item moves one slot per lift.
 */
async function moveTo(page: Page, label: string, index: number) {
  for (let guard = 0; guard < 20; guard++) {
    const now = await order(page);
    const from = now.indexOf(label);
    if (from === index || from < 0) return;
    await handle(page, label).focus();
    await page.keyboard.press('Space'); await page.waitForTimeout(400);
    await page.keyboard.press(index < from ? 'ArrowUp' : 'ArrowDown'); await page.waitForTimeout(400);
    await page.keyboard.press('Space'); await page.waitForTimeout(300);
    // Screen-reader announcement of the drop (dnd-kit live region), for TC-AP-20-019.
    announced.push((await page.locator('[aria-live]').allInnerTexts()).map(t => t.trim()).filter(Boolean).join(' | '));
    await page.waitForTimeout(2200);
  }
  throw new Error(`could not move ${label} to position ${index}`);
}
/** Live-region text read right after each keyboard drop (latest last). */
const announced: string[] = [];
async function restoreOrder(page: Page, original: string[]) {
  for (const [i, label] of original.entries()) await moveTo(page, label, i);
  expect(await order(page), 'menu order restored').toEqual(original);
}
async function publicNav(page: Page, width = 1280): Promise<string[]> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`/?qa=${Date.now()}`);
  return new SiteHeader(page).navHrefs();
}

test.describe('AP-14 / BS-01 / BS-08 Site Content → public site (restored after each test)', () => {
  test(...tc('TC-AP-14-005', 'About SEO title + description saved; <title>, description and OG tags checked'), async ({ browser, page }) => {
    const a = await admin(browser);
    const before = await seo(a.page, 'about');
    try {
      await saveSeo(a.page, 'about', { title: `QA About Title ${STAMP}`, desc: `QA About description ${STAMP} (weekly check, restored).` });
      const h = await head(page, '/about');
      expect.soft(unescape(h.title)).toContain(`QA About Title ${STAMP}`);
      expect.soft(unescape(h.description ?? '')).toBe(`QA About description ${STAMP} (weekly check, restored).`);
      expect.soft(unescape(h.ogTitle ?? '')).toContain(`QA About Title ${STAMP}`);
      expect.soft(unescape(h.ogDescription ?? '')).toBe(`QA About description ${STAMP} (weekly check, restored).`);
    } finally {
      await saveSeo(a.page, 'about', { title: before.title, desc: before.desc });
      await a.ctx.close();
    }
  });

  test(...tc('TC-BS-08-005', 'About title live, then reverted (live title checked after the revert too)'), async ({ browser, page }) => {
    const a = await admin(browser);
    const before = await seo(a.page, 'about');
    try {
      await saveSeo(a.page, 'about', { title: `QA BS-08 ${STAMP}` });
      expect(unescape((await head(page, '/about')).title)).toContain(`QA BS-08 ${STAMP}`);
    } finally {
      await saveSeo(a.page, 'about', { title: before.title });
      await a.ctx.close();
    }
    expect(unescape((await head(page, '/about')).title), 'title restored').toContain(before.title);
  });

  test(...tc('TC-AP-18-014', 'Zakat SEO; admin Google preview compared with the live tags'), async ({ browser, page }) => {
    const a = await admin(browser);
    const before = await seo(a.page, 'zakat');
    try {
      const text = await saveSeo(a.page, 'zakat', { title: `QA Zakat ${STAMP}`, desc: `QA Zakat description ${STAMP}.` });
      expect.soft(text, 'Google preview shows the new title').toContain(`QA Zakat ${STAMP}`);
      const h = await head(page, '/zakat');
      expect(unescape(h.title)).toContain(`QA Zakat ${STAMP}`);
      expect(unescape(h.description ?? '')).toBe(`QA Zakat description ${STAMP}.`);
      expect.soft(unescape(h.ogTitle ?? '')).toContain(`QA Zakat ${STAMP}`);
    } finally {
      await saveSeo(a.page, 'zakat', { title: before.title, desc: before.desc });
      await a.ctx.close();
    }
  });

  test(...tc('TC-AP-14-004', 'records whether 61/161 characters are blocked, warned or saved'), async ({ browser }) => {
    const a = await admin(browser);
    const before = await seo(a.page, 'about');
    try {
      const e = before.e;
      await e.seoTitle.fill('Q'.repeat(61));
      await e.seoDescription.fill('Q'.repeat(161));
      const warned = /61\/60|161\/160|too long|over|limit/i.test(await e.main.innerText());
      const text = await saveSeo(a.page, 'about', { title: 'Q'.repeat(61), desc: 'Q'.repeat(161) });
      const after = await seo(a.page, 'about');
      const saved = after.title.length === 61;
      evidence(`warning shown while typing: ${warned}; saved: ${saved}; message: "${text.match(/[^.]*(too long|limit|characters|exceed)[^.]*\./i)?.[0] ?? ''}"`);
      expect(warned || !saved, 'over-limit neither warned nor blocked').toBe(true);
    } finally {
      await saveSeo(a.page, 'about', { title: before.title, desc: before.desc });
      await a.ctx.close();
    }
  });

  test(...tc('TC-AP-14-010'), async ({ browser, page }) => {
    const a = await admin(browser);
    const before = await seo(a.page, 'about');
    const probe = `QA ${STAMP} "><script>alert(1)</script>`;
    try {
      await saveSeo(a.page, 'about', { title: probe, desc: `QA ${STAMP} "><img src=x onerror=alert(1)>` });
      const h = await head(page, '/about');
      expect(h.html, 'raw script tag in the page').not.toContain('"><script>alert(1)</script>');
      expect(h.html, 'raw img tag in a meta attribute').not.toMatch(/content="[^"]*"><img src=x/);
      let dialogs = 0; page.on('dialog', d => { dialogs++; d.dismiss(); });
      await page.goto('/about'); await page.waitForTimeout(1500);
      expect(dialogs).toBe(0);
    } finally {
      await saveSeo(a.page, 'about', { title: before.title, desc: before.desc });
      await a.ctx.close();
    }
  });

  test(...tc('TC-AP-14-006', 'Transparency set to Draft: public page and header recorded, then Published again'), async ({ browser, page }) => {
    const a = await admin(browser);
    const before = await seo(a.page, 'transparency');
    try {
      await saveSeo(a.page, 'transparency', { status: 'draft' });
      const res = await page.request.get(`/transparency?qa=${Date.now()}`);
      const h = await head(page, '/transparency');
      const nav = await publicNav(page);
      evidence(`draft /transparency → HTTP ${res.status()}, robots "${h.robots}", in header: ${nav.includes('/transparency')}`);
      expect(nav, 'draft page still in the header menu').not.toContain('/transparency');
      expect(res.status() === 404 || /noindex/.test(h.robots ?? ''), 'draft page neither hidden nor noindex').toBe(true);
    } finally {
      await saveSeo(a.page, 'transparency', { status: before.status });
      await a.ctx.close();
    }
  });

  test(...tc('TC-BS-08-006', 'Financial Reports set to Draft, then Published again'), async ({ browser, page }) => {
    const a = await admin(browser);
    const before = await seo(a.page, 'financial-reports');
    try {
      await saveSeo(a.page, 'financial-reports', { status: 'draft' });
      const res = await page.request.get(`/financial-reports?qa=${Date.now()}`);
      const h = await head(page, '/financial-reports');
      expect(res.status() === 404 || /noindex/.test(h.robots ?? ''), 'gets noindex or is unpublished').toBe(true);
      expect(await publicNav(page)).not.toContain('/financial-reports');
    } finally {
      await saveSeo(a.page, 'financial-reports', { status: before.status });
      await a.ctx.close();
    }
  });

  test(...tc('TC-BS-01-009', 'About set to Draft, then Published again'), async ({ browser, page }) => {
    const a = await admin(browser);
    const before = await seo(a.page, 'about');
    try {
      await saveSeo(a.page, 'about', { status: 'draft' });
      await expect.poll(() => publicNav(page), { message: 'About still in the header (polled 60 s for caching)', timeout: 60_000, intervals: [5000] }).not.toContain('/about');
    } finally {
      await saveSeo(a.page, 'about', { status: before.status });
      await a.ctx.close();
    }
    await expect.poll(() => publicNav(page), { message: 'About back after restoring (polled for caching)', timeout: 90_000, intervals: [5000] }).toContain('/about');
  });

  test(...tc('TC-AP-14-007', 'Contact menu OFF, then ON again'), async ({ browser, page }) => {
    const a = await admin(browser);
    try {
      await setMenu(a.page, 'Contact', 'OFF');
      expect(await publicNav(page)).not.toContain('/contact');
      expect((await page.request.get('/contact')).status(), 'still reachable by URL').toBe(200);
    } finally {
      await setMenu(a.page, 'Contact', 'ON');
      await a.ctx.close();
    }
  });

  test(...tc('TC-BS-01-008', 'Transparency menu OFF, then ON again'), async ({ browser, page }) => {
    const a = await admin(browser);
    try {
      await setMenu(a.page, 'Transparency', 'OFF');
      expect(await publicNav(page)).not.toContain('/transparency');
      expect((await page.request.get('/transparency')).status()).toBe(200);
      await page.goto('/');
      expect(await page.locator('footer a[href="/transparency"]').count(), 'footer link unaffected').toBeGreaterThan(0);
    } finally {
      await setMenu(a.page, 'Transparency', 'ON');
      await a.ctx.close();
    }
  });

  test(...tc('TC-AP-14-008', 'keyboard drag: Contact above About; order persists after admin reload; restored; the drop is announced', ['TC-AP-20-019']), async ({ browser, page }) => {
    const a = await admin(browser);
    const original = await order(a.page);
    try {
      announced.length = 0;
      await moveTo(a.page, 'Contact', original.indexOf('About'));
      evidence(`announced after the keyboard drop: "${announced.at(-1) ?? '(nothing)'}"`);
      expect.soft(announced.at(-1) ?? '', 'keyboard reorder result announced to screen readers (live region)').toMatch(/drop|moved|position|over/i);
      // Observed 2026-12-07: "Draggable item <uuid> was dropped over droppable area <uuid>" (ids, not page names).
      expect.soft(announced.at(-1) ?? '', 'announcement names the moved page').toContain('Contact');
      const now = await order(a.page);
      expect(now.indexOf('Contact'), 'admin order persisted').toBeLessThan(now.indexOf('About'));
      const nav = await publicNav(page);
      expect(nav.indexOf('/contact'), 'public header follows').toBeLessThan(nav.indexOf('/about'));
    } finally {
      await restoreOrder(a.page, original);
      expect(await order(a.page), 'order restored').toEqual(original);
      await a.ctx.close();
    }
  });

  test(...tc('TC-BS-01-007', 'covered by the same drag as TC-AP-14-008; public header compared with the admin order'), async ({ browser, page }) => {
    const a = await admin(browser);
    const original = await order(a.page);
    try {
      await moveTo(a.page, 'Contact', 1);
      const adminOrder = (await order(a.page)).filter(l => ['Home', 'About', 'Zakat', 'Sponsor a Child', 'Transparency', 'Financial Reports', 'Contact'].includes(l));
      const nav = await publicNav(page);
      const slug: Record<string, string> = { Home: '/', About: '/about', Zakat: '/zakat', 'Sponsor a Child': '/sponsor-a-child', Transparency: '/transparency', 'Financial Reports': '/financial-reports', Contact: '/contact' };
      expect(nav.filter(h => Object.values(slug).includes(h))).toEqual(adminOrder.map(l => slug[l]));
    } finally {
      await restoreOrder(a.page, original);
      await a.ctx.close();
    }
  });

  test(...tc('TC-AP-18-015', 'Transparency OFF + Contact moved to 2nd; desktop and mobile header; footer unaffected; all restored'), async ({ browser, page }) => {
    const a = await admin(browser);
    const original = await order(a.page);
    try {
      await setMenu(a.page, 'Transparency', 'OFF');
      await moveTo(a.page, 'Contact', 1);
      const desk = await publicNav(page);
      expect(desk).not.toContain('/transparency');
      expect(desk.indexOf('/contact')).toBeLessThan(desk.indexOf('/about'));
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/?qa=${Date.now()}`);
      await new SiteHeader(page).menuToggle.click();
      const mobile = await page.locator('header a:visible').evaluateAll(as => as.map(a => a.getAttribute('href')));
      expect.soft(mobile).not.toContain('/transparency');
      expect.soft(await page.locator('footer a[href="/transparency"]').count(), 'footer unaffected').toBeGreaterThan(0);
    } finally {
      await setMenu(a.page, 'Transparency', 'ON');
      await restoreOrder(a.page, original);
      await a.ctx.close();
    }
  });

  test(...tc('TC-AP-14-009', 'on a QA page created for the test; Home/core pages are only inspected'), async ({ browser, page }) => {
    const a = await admin(browser);
    const slug = `qa-delete-${STAMP}`;
    let created = false;
    try {
      await new AdminPage(a.page, '/admin/content/new').open();
      const f = a.page.locator('main form');
      await f.locator('[name="title"]').fill(`QA Delete Probe ${STAMP}`);
      await f.locator('[name="slug"]').fill(slug);
      await f.locator('[name="path"]').fill(`/pages/${slug}`).catch(() => undefined);
      await f.locator('[name="body"]').fill('QA page created by the weekly test; deleted at once.');
      await f.locator('[name="status"]').selectOption({ label: 'Draft' });
      await f.getByRole('button', { name: 'Create page' }).click();
      await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1500);
      await new AdminPage(a.page, '/admin/content').open();
      created = (await a.page.locator('main').innerText()).includes(`QA Delete Probe ${STAMP}`);
      expect(created, 'QA page created').toBe(true);
      const del = deleteButton(a.page, `QA Delete Probe ${STAMP}`);
      let confirmText = '';
      a.page.once('dialog', d => { confirmText = d.message(); d.dismiss(); });
      await del.click(); await a.page.waitForTimeout(1500);
      const modalCancel = a.page.getByRole('button', { name: /cancel|keep/i }).last();
      if (await modalCancel.isVisible().catch(() => false)) { confirmText = (await a.page.getByRole('dialog').innerText().catch(() => '')) || confirmText; await modalCancel.click(); }
      evidence(`confirmation: "${confirmText.replace(/\s+/g, ' ').slice(0, 120)}"`);
      expect(confirmText, 'a confirmation is asked before deleting').not.toBe('');
      await new AdminPage(a.page, '/admin/content').open();
      expect(await a.page.locator('main').innerText(), 'Cancel kept the page').toContain(`QA Delete Probe ${STAMP}`);
      a.page.once('dialog', d => d.accept());
      await deleteButton(a.page, `QA Delete Probe ${STAMP}`).click();
      const modalOk = a.page.getByRole('button', { name: /^(delete|confirm|yes)/i }).last();
      if (await modalOk.isVisible().catch(() => false)) await modalOk.click();
      await a.page.waitForTimeout(2000);
      await new AdminPage(a.page, '/admin/content').open();
      expect(await a.page.locator('main').innerText(), 'confirm removed the page').not.toContain(`QA Delete Probe ${STAMP}`);
      created = false;
      evidence(`public /pages/${slug} after delete → HTTP ${(await page.request.get(`/pages/${slug}`)).status()}`);
      evidence(`Home row has a Delete button: ${await deleteButton(a.page, 'Home').count() > 0} (O9)`);
    } finally {
      if (created) {
        a.page.once('dialog', d => d.accept());
        await new AdminPage(a.page, '/admin/content').open();
        await deleteButton(a.page, `QA Delete Probe ${STAMP}`).click().catch(() => undefined);
      }
      await a.ctx.close();
    }
  });
});

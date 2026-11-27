import { test, expect, tc } from '../../src/fixtures/test';
import { PublicPage, PUBLIC_PATHS } from '../../src/pages/public/PublicPages';
import { overflowSweep } from '../../src/utils/layout';

test.describe('BS-01 Global layout & navigation', () => {
  test(...tc('TC-BS-01-001'), async ({ home }) => {
    await home.open();
    expect(await home.header.navLabels()).toEqual(['HOME', 'ABOUT', 'ZAKAT', 'SPONSOR A CHILD', 'TRANSPARENCY', 'REPORTS', 'CONTACT']);
  });

  test(...tc('TC-BS-01-002'), async ({ home, page }) => {
    await home.open();
    const expected = ['/', '/about', '/zakat', '/sponsor-a-child', '/transparency', '/financial-reports', '/contact'];
    expect(await home.header.navHrefs()).toEqual(expected);
    for (const href of expected) {
      await home.open();
      await home.header.primaryNav.locator(`a[href="${href}"]`).first().click();
      await expect(page).toHaveURL(new RegExp(href === '/' ? '/$' : href + '$'));
      await expect(page.locator('h1').first(), `h1 on ${href}`).toBeVisible();
    }
  });

  test(...tc('TC-BS-01-003'), async ({ home, donate, page }) => {
    await home.open();
    await home.header.donate.click();
    await expect(page).toHaveURL(/\/donate$/);
    await expect(donate.cause('General Fund')).toBeChecked();
    expect(await donate.summaryText()).toMatch(/General Fund[\s\S]*One-Time[\s\S]*\$100/);
  });

  test(...tc('TC-BS-01-004'), async ({ home, page }) => {
    await home.open();
    await home.header.donorPortal.click();
    await expect(page).toHaveURL(/\/portal\/login/);
  });

  test(...tc('TC-BS-01-005'), async ({ home, request }) => {
    await home.open();
    expect(await home.footer.columnTitles()).toEqual(expect.arrayContaining(['EXPLORE', 'ACCOUNTABILITY', 'POLICIES']));
    const broken: string[] = [];
    for (const href of (await home.footer.hrefs()).filter(h => h.startsWith('/'))) {
      const res = await request.get(href);
      if (res.status() >= 400) broken.push(`${href} → ${res.status()}`);
    }
    expect(broken, 'footer links returning an error').toEqual([]);
  });

  test(...tc('TC-BS-01-006'), async ({ home, page }) => {
    await home.open();
    await home.footer.link('Organization Portal').click();
    await expect(page).toHaveURL(/\/organization\/login$/);
    await expect(page.getByText('Recipient Organization Portal').first()).toBeVisible();
  });

  test(...tc('TC-BS-01-011'), async ({ home, page }) => {
    await home.open();
    await page.keyboard.press('Tab');
    await expect(home.skipLink).toBeFocused();
    await expect(home.skipLink).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#main-content$/);
  });

  test(...tc('TC-BS-01-013'), async ({ page }) => {
    const problems = await overflowSweep(page, PUBLIC_PATHS, [360]);
    expect(problems, 'pages that scroll sideways at 360 px').toEqual([]);
  });

  test(...tc('TC-BS-01-015'), async ({ page }) => {
    const res = await page.goto('/this-page-does-not-exist');
    expect(res?.status()).toBe(404);
    const p = new PublicPage(page);
    await expect(p.header.root).toBeVisible();
    await expect(p.footer.root).toBeVisible();
    await expect(page.locator('main a[href="/"]').first()).toBeVisible();
  });

  test(...tc('TC-BS-01-016'), async ({ request }) => {
    const res = await request.get('http://barakahfoundationusa.com/', { maxRedirects: 0 });
    expect([301, 302, 307, 308]).toContain(res.status());
    expect(res.headers()['location'] || '').toMatch(/^https:\/\//);
  });

  test(...tc('TC-BS-01-017'), async ({ request }) => {
    const problems: string[] = [];
    for (const p of ['/', '/donate']) {
      const h = (await request.get(p)).headers();
      if (!/max-age=\d+/.test(h['strict-transport-security'] || '')) problems.push(`${p}: no HSTS`);
      if (h['x-content-type-options'] !== 'nosniff') problems.push(`${p}: no nosniff`);
      if (!h['x-frame-options'] && !/frame-ancestors/.test(h['content-security-policy'] || '')) problems.push(`${p}: no framing protection`);
      if (!h['referrer-policy']) problems.push(`${p}: no Referrer-Policy`);
      if (/\d/.test(h['server'] || '') || h['x-powered-by']) problems.push(`${p}: server version leak (${h['server']} ${h['x-powered-by'] || ''})`);
    }
    expect(problems).toEqual([]);
  });

  test(...tc('TC-BS-01-020'), async ({ page }) => {
    const titles = new Map<string, string>();
    for (const p of PUBLIC_PATHS) { await page.goto(p); titles.set(p, await page.title()); }
    const values = [...titles.values()];
    expect(values.filter(t => !t.trim()), 'empty titles').toEqual([]);
    const dupes = values.filter((t, i) => values.indexOf(t) !== i);
    expect(dupes, `duplicate titles: ${JSON.stringify(Object.fromEntries(titles))}`).toEqual([]);
    const icon = await page.locator('link[rel~="icon"]').first().getAttribute('href');
    expect(icon, 'favicon link').toBeTruthy();
  });
});

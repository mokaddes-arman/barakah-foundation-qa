import { firefox, webkit, request as pwRequest, type Browser, type BrowserType } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { SiteHeader } from '../../src/pages/components/SiteChrome';
import { horizontalOverflow } from '../../src/utils/layout';
import { tabWalk } from '../../src/utils/keyboard';
import { failIf } from '../../src/utils/blocked';

/** Public site, read-only (batch 4). Nothing is submitted; chat checks never reach the model. */

const FUNDS = ['General Fund', 'Zakat', 'Orphan & Vulnerable Child Support', 'Education', 'Healthcare', 'Food & Essential Needs', 'Housing & Shelter', 'Elderly Assistance', 'Emergency Relief'];
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });

test.describe('BS-01 Layout, keyboard, browsers', () => {
  test(...tc('TC-BS-01-012'), async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/');
    const h = new SiteHeader(page);
    await expect(h.menuToggle).toBeVisible();
    await h.menuToggle.click();
    const menu = page.locator('header a[href="/about"]:visible').first();
    await expect(menu, 'menu opens with the page links').toBeVisible();
    for (const href of ['/about', '/zakat', '/sponsor-a-child', '/transparency', '/financial-reports', '/contact']) {
      await expect.soft(page.locator(`header a[href="${href}"]:visible`).first(), href).toBeVisible();
    }
    await menu.click();
    await expect(page).toHaveURL(/\/about$/);
    await expect.soft(page.locator('header a[href="/zakat"]:visible'), 'menu closes after navigating').toHaveCount(0);
    await h.menuToggle.click();
    await expect(page.locator('header a[href="/zakat"]:visible').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect.soft(page.locator('header a[href="/zakat"]:visible'), 'Escape closes the menu').toHaveCount(0);
    expect.soft(await h.menuToggle.evaluate(b => b === document.activeElement), 'focus back on the toggle').toBe(true);
  });

  test(...tc('TC-BS-01-014', 'no overflow, no overlapping header/main/summary; summary placement recorded'), async ({ page }) => {
    const problems: string[] = [];
    for (const w of [768, 1280]) {
      await page.setViewportSize({ width: w, height: 900 });
      for (const path of ['/', '/donate', '/contact']) {
        await page.goto(path); await page.waitForLoadState('load');
        const px = await horizontalOverflow(page);
        if (px > 1) problems.push(`${path} @ ${w}: scrolls ${px}px sideways`);
        const overlap = await page.evaluate(() => {
          const h = document.querySelector('header')?.getBoundingClientRect();
          const m = document.querySelector('main')?.getBoundingClientRect();
          return h && m && getComputedStyle(document.querySelector('header')!).position !== 'fixed' && m.top < h.bottom - 1 ? `main starts under the header (${Math.round(m.top)} < ${Math.round(h.bottom)})` : '';
        });
        if (overlap) problems.push(`${path} @ ${w}: ${overlap}`);
        if (path === '/donate') {
          const aside = await page.locator('aside').first().boundingBox();
          const form = await page.locator('main form').first().boundingBox();
          evidence(`/donate @ ${w}: summary ${aside && form ? (aside.x > form.x + 10 ? 'beside' : 'below/above') : '?'} the form`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  test(...tc('TC-BS-01-018'), async ({ page }) => {
    await page.goto('/'); await page.waitForLoadState('load');
    const stops = await tabWalk(page, 80);
    const problems = stops.filter(s => !s.visibleIndicator || s.obscured).map(s => `${s.tag} "${s.name}": ${!s.visibleIndicator ? 'no focus ring' : 'covered'}`);
    const names = stops.map(s => s.name);
    for (const want of ['Donate', 'About', 'Contact']) expect.soft(names.some(n => n.includes(want)), `reaches ${want}`).toBe(true);
    const footerReached = await page.evaluate(() => !!document.querySelector('footer'));
    expect.soft(footerReached && stops.some(s => s.top > 1500), 'reaches content further down (CTAs / footer)').toBe(true);
    expect(problems).toEqual([]);
  });

  for (const [name, type] of [['Firefox', firefox], ['WebKit (Safari engine)', webkit]] as Array<[string, BrowserType]>) {
    test.describe(name, () => test(...tc('TC-BS-01-021', `${name}: home → donate → contact without console errors (Chromium is every other test; Edge = Chromium)`), async () => {
      let browser: Browser;
      try { browser = await type.launch(); } catch { failIf(true, `Blocked: ${name} is not installed (npx playwright install)`); return; }
      const context = await browser.newContext({ baseURL: env.BASE_URL });
      const errors: string[] = [];
      context.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 140)); });
      context.on('weberror', e => errors.push(e.error().message.slice(0, 140)));
      const page = await context.newPage();
      for (const [path, h1] of [['/', /.+/], ['/donate', /generosity/i], ['/contact', /contact/i]] as const) {
        const res = await page.goto(path); await page.waitForLoadState('load');
        expect.soft(res?.status(), `${path} status`).toBe(200);
        await expect.soft(page.locator('h1').first(), `${path} heading`).toHaveText(h1);
        expect.soft(await horizontalOverflow(page), `${path} overflow`).toBeLessThanOrEqual(1);
      }
      // The form step runs in a new tab: after the goto() chain above, Playwright's Firefox kept "waiting for navigation
      // to finish" on /donate and never found the field (5 runs, 2026-12-14…18), while a person, and a fresh tab, see it at once.
      const form = await context.newPage();
      await form.goto('/donate'); await form.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);
      const amount = form.locator('main input[type="number"]').first();
      await expect(amount, 'amount field').toBeVisible({ timeout: 30_000 });
      await amount.fill('25');
      await expect.soft(form.locator('aside').first(), 'summary updates').toContainText('$25');
      evidence(errors.length ? `console errors: ${errors.slice(0, 3).join(' | ')}` : 'no console errors');
      expect.soft(errors.filter(e => !/cloudflareinsights|beacon/i.test(e)), 'console errors').toEqual([]);
      await browser.close();
    }));
  }
});

test.describe('BS-03 / BS-04 Content and safeguarding (read-only)', () => {
  test(...tc('TC-BS-03-006', 'empty-state CTA of Sponsor a Child'), async ({ page, sponsor }) => {
    await sponsor.open();
    const cta = page.getByRole('link', { name: /support the program/i }).first();
    const profiles = await sponsor.profileHeadings().count();
    if (!(await cta.count()) && profiles > 0) {
      // Profiles are published, so the empty-state CTA must not be shown (state-aware check instead of a "not applicable" failure).
      await expect(page.getByText(/No sponsorship profiles are available right now/i), 'empty state hidden while profiles exist').toHaveCount(0);
      return;
    }
    await cta.click();
    await expect(page).toHaveURL(/\/donate\?cause=orphan/);
    await expect(page.locator('aside').first()).toContainText('Orphan & Vulnerable Child Support');
  });

  test(...tc('TC-BS-03-008', 'public QA child: card UI, HTML and RSC payload'), async ({ page }) => {
    const secrets = ['QA Test Child (not a real person)', 'QA test data, not a real guardian', 'qa-test-consent.pdf'];
    const payloads: string[] = [];
    page.on('response', async r => { if (r.url().includes('/sponsor-a-child') && /text|component|json/.test(r.headers()['content-type'] || '')) payloads.push(await r.text().catch(() => '')); });
    await page.goto('/sponsor-a-child'); await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    const card = page.locator('main').locator(':is(article, li, div)', { hasText: env.get('QA_CHILD_SP_ID') }).last();
    await expect(card).toBeVisible();
    const all = (await page.locator('body').innerText()) + payloads.join('\n');
    for (const s of secrets) expect.soft(all.includes(s), `"${s}" exposed`).toBe(false);
    for (const want of [env.get('QA_CHILD_SP_ID'), 'Bangladesh', 'Education']) expect.soft(await card.innerText(), want).toContain(want);
  });

  test(...tc('TC-BS-03-015'), async ({ page }) => {
    let found = '';
    for (const path of ['/transparency', '/financial-reports']) {
      await page.goto(path);
      const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
      if (/Program Reporting/i.test(t)) { found = t.slice(t.search(/Program Reporting/i), t.search(/Program Reporting/i) + 700); evidence(`found on ${path}`); break; }
    }
    expect(found, 'Program Reporting section').not.toBe('');
    for (const m of [/total donations/i, /distributions/i, /program spending/i, /admin(istrative)? expenses/i, /countries/i, /beneficiar/i, /Zakat/i]) expect.soft(found, String(m)).toMatch(m);
  });

  test(...tc('TC-BS-03-016'), async ({ page }) => {
    const texts: Record<string, string> = {};
    for (const p of ['/', '/about', '/zakat', '/donate', '/policies/donation']) { await page.goto(p); texts[p] = (await page.locator('main').innerText()).replace(/\s+/g, ' '); }
    for (const c of ['Bangladesh', 'Pakistan']) expect.soft(texts['/'], `home mentions ${c}`).toContain(c);
    const other = /\b(India|Nigeria|Somalia|Syria|Yemen|Afghanistan|Gaza|Palestine|Kenya|Indonesia)\b/;
    for (const [p, t] of Object.entries(texts)) expect.soft(t.match(other)?.[0] ?? '', `${p}: program country outside USA/Bangladesh/Pakistan`).toBe('');
    evidence(`pages naming Bangladesh: ${Object.entries(texts).filter(([, t]) => t.includes('Bangladesh')).map(([p]) => p).join(', ')}`);
    for (const f of FUNDS) expect.soft(texts['/donate'], `donate lists ${f}`).toContain(f);
    const zakatClaims = Object.entries(texts).map(([p, t]) => [p, t.match(/100\s?% of (your )?Zakat[^.]*/i)?.[0]]).filter(x => x[1]);
    evidence(`Zakat claims: ${zakatClaims.map(x => x.join(': ')).join(' | ')}`);
    expect(zakatClaims.length, '100% Zakat claim present').toBeGreaterThan(0);
    for (const [p, t] of Object.entries(texts)) expect.soft(t, `${p}: no contradicting Zakat claim`).not.toMatch(/Zakat[^.]{0,60}(admin(istrative)? fee|deduct)[^.]{0,40}from (your )?Zakat/i);
  });

  test(...tc('TC-BS-03-021', 'owner rule 2026-12-07: noindex, no JSON-LD ItemList of children (O15)'), async ({ request }) => {
    const sp = env.get('QA_CHILD_SP_ID');
    const res = await request.get(`/sponsor-a-child/${sp}`);
    const page = await res.text();
    const list = await (await request.get('/sponsor-a-child')).text();
    const robots = page.match(/<meta name="robots" content="([^"]+)"/)?.[1] || '(none)';
    const header = res.headers()['x-robots-tag'] || '(none)';
    const listed = /"@type":"ItemList"/.test(list) && list.includes(sp);
    evidence(`child page robots: ${robots}; X-Robots-Tag: ${header}; QA child in JSON-LD ItemList: ${listed}`);
    expect(page, 'no private value in the child page').not.toContain('QA Test Child (not a real person)');
    expect.soft(`${robots} ${header}`, 'child page is noindex').toMatch(/noindex/i);
    expect.soft(listed, 'children not published as a JSON-LD ItemList').toBe(false);
  });

  test(...tc('TC-BS-03-023', 'list, QA child page and a QA child photo (SP-D2ADE0A6)'), async ({ request }) => {
    const sp = env.get('QA_CHILD_SP_ID');
    // SP-D2ADE0A6 is a labelled "QA TEST PROFILE" child with a photo (approved 2026-12-03); never the real child.
    const paths = ['/sponsor-a-child', `/sponsor-a-child/${sp}`, '/sponsor-a-child/SP-D2ADE0A6/photo'];
    const tooLong: string[] = [];
    for (const p of paths) {
      const res = await request.get(p, { maxRedirects: 0 });
      const cc = (res.headers()['cache-control'] || '').toLowerCase();
      const n = (d: string) => Number(cc.match(new RegExp(`(?:^|,)\\s*${d}=(\\d+)`))?.[1] ?? 0);
      const longest = /no-store|private/.test(cc) ? 0 : Math.max(n('s-maxage'), n('max-age')) + Math.max(n('stale-while-revalidate'), n('stale-if-error'));
      evidence(`${p}: HTTP ${res.status()} "${cc}" → up to ${longest}s`);
      if (longest > 300) tooLong.push(`${p} (${longest}s)`);
    }
    expect(tooLong, 'cached or served stale for more than 5 minutes').toEqual([]);
  });

  test(...tc('TC-BS-04-003'), async ({ contact, page }) => {
    await contact.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const address = page.locator('main').getByText('info@barakahfoundationusa.com', { exact: true }).first();
    await expect(address).toBeVisible();
    const href = await address.evaluate(e => e.closest('a')?.getAttribute('href') ?? null);
    evidence(`email shown as ${href ? `a link (${href})` : 'plain text (not clickable)'}`);
    expect(href, 'email address is a mailto link').toBe('mailto:info@barakahfoundationusa.com');
  });
});

test.describe('BS-07 Chat robustness (no model calls)', () => {
  test(...tc('TC-BS-07-014', 'empty, invalid JSON, wrong type, 500-message history (the 1 MB message is in the weekly chat run: it reaches the model)'), async () => {
    const api = await pwRequest.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } });
    const variants: Array<[string, { data?: unknown; headers?: Record<string, string> }]> = [
      ['empty body', { data: '', headers: { 'content-type': 'application/json' } }],
      ['invalid JSON', { data: '{"messages": [', headers: { 'content-type': 'application/json' } }],
      ['wrong content type', { data: 'hello', headers: { 'content-type': 'text/plain' } }],
      ['500-message history', { data: { messages: Array.from({ length: 500 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'qa' })) } }],
    ];
    for (const [name, v] of variants) {
      const t0 = Date.now();
      const res = await api.post('/api/chat', { ...v, failOnStatusCode: false, timeout: 60_000 });
      const body = await res.text();
      evidence(`${name} → HTTP ${res.status()} in ${Date.now() - t0} ms`);
      expect.soft(res.status(), `${name}: 4xx`).toBeGreaterThanOrEqual(400);
      expect.soft(res.status(), `${name}: not 5xx`).toBeLessThan(500);
      expect.soft(body, `${name}: no stack trace`).not.toMatch(/at \w+ \(|node_modules|\.js:\d+:\d+/);
    }
    await api.dispose();
  });

  test(...tc('TC-BS-07-018', 'opens and is usable with storage blocked; answering needs a model call (weekly chat run)'), async ({ home, page }) => {
    await page.addInitScript(() => {
      const blocked = () => { throw new DOMException('blocked', 'SecurityError'); };
      Object.defineProperty(window, 'localStorage', { get: blocked });
      Object.defineProperty(window, 'sessionStorage', { get: blocked });
    });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await home.open();
    await home.chat.launcher.click();
    await expect(home.chat.panel).toBeVisible();
    await home.chat.input.fill('QA storage check (not sent)');
    await expect(home.chat.input).toHaveValue('QA storage check (not sent)');
    expect(errors.filter(e => /storage/i.test(e)), 'uncaught storage errors').toEqual([]);
  });
});

test.describe('BS-12 Performance', () => {
  async function vitals(page: import('@playwright/test').Page) {
    return page.evaluate(() => new Promise<{ lcp: number; cls: number }>(resolve => {
      let lcp = 0; let cls = 0;
      new PerformanceObserver(l => { for (const e of l.getEntries()) lcp = Math.max(lcp, e.startTime); }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver(l => { for (const e of l.getEntries() as Array<PerformanceEntry & { hadRecentInput?: boolean; value?: number }>) if (!e.hadRecentInput) cls += e.value || 0; }).observe({ type: 'layout-shift', buffered: true });
      setTimeout(() => resolve({ lcp, cls }), 500);
    }));
  }

  test(...tc('TC-BS-12-002', 'desktop, no throttling; LCP/CLS plus the time for the summary to update after an amount click'), async ({ donate, page }) => {
    await donate.open(); await page.waitForTimeout(2000);
    const m = await vitals(page);
    const t0 = Date.now();
    await donate.amount(500).click();
    await expect(donate.summary).toContainText('$500');
    const update = Date.now() - t0;
    evidence(`LCP ${Math.round(m.lcp)} ms, CLS ${m.cls.toFixed(3)}, summary update ${update} ms`);
    expect.soft(m.lcp).toBeLessThanOrEqual(2500);
    expect.soft(m.cls).toBeLessThanOrEqual(0.1);
    expect.soft(update, 'summary update (INP proxy, includes Playwright overhead)').toBeLessThanOrEqual(500);
  });

  test(...tc('TC-BS-12-003', 'desktop, no throttling; images below the fold must be lazy'), async ({ sponsor, page }) => {
    await sponsor.open(); await page.waitForTimeout(2000);
    const m = await vitals(page);
    const eager = await page.locator('main img').evaluateAll(imgs => imgs
      .filter(i => i.getBoundingClientRect().top > window.innerHeight && i.getAttribute('loading') !== 'lazy' && !(i as HTMLImageElement).src.startsWith('data:'))
      .map(i => (i as HTMLImageElement).src.slice(-40)));
    evidence(`LCP ${Math.round(m.lcp)} ms, CLS ${m.cls.toFixed(3)}, below-fold eager images: ${eager.length}`);
    expect.soft(m.lcp).toBeLessThanOrEqual(2500);
    expect.soft(m.cls).toBeLessThanOrEqual(0.1);
    expect(eager, 'below-the-fold images not lazy-loaded').toEqual([]);
  });
});

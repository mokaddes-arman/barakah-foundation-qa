import { test, expect, tc } from '../../src/fixtures/test';
import { PUBLIC_PATHS } from '../../src/pages/public/PublicPages';
import { formatAxe, seriousViolations } from '../../src/utils/a11y';
import { ALL_WIDTHS, overflowSweep } from '../../src/utils/layout';

test.describe('Public accessibility (WCAG 2.2 AA)', () => {
  test(...tc('TC-BS-01-019', 'axe-core scan, serious + critical violations'), async ({ page }) => {
    const report: string[] = [];
    for (const p of ['/', '/donate', '/zakat', '/contact']) {
      await page.goto(p); await page.waitForLoadState('networkidle');
      const v = await seriousViolations(page);
      if (v.length) report.push(formatAxe(p, v));
    }
    expect(report.join('\n'), 'axe serious/critical violations').toBe('');
  });

  test(...tc('TC-BS-10-004'), async ({ page }) => {
    const missing: string[] = [];
    const want: Record<string, Record<string, string>> = {
      '/donate': { fullName: 'name', email: 'email', phone: 'tel' },
      '/contact': { name: 'name', email: 'email' },
    };
    for (const [p, fields] of Object.entries(want)) {
      await page.goto(p);
      for (const [name, ac] of Object.entries(fields)) {
        const got = await page.locator(`main [name="${name}"]`).getAttribute('autocomplete');
        if (got !== ac) missing.push(`${p} ${name}: autocomplete="${got ?? ''}" (expected "${ac}")`);
      }
      const unlabeled = await page.locator('main input:not([type=hidden]):not([type=radio]):not([type=checkbox]), main select, main textarea').evaluateAll(els =>
        els.filter(e => !(e as HTMLInputElement).labels?.length && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && (e as HTMLElement).offsetParent !== null)
          .map(e => `${e.tagName.toLowerCase()}[type=${(e as HTMLInputElement).type}][name=${(e as HTMLInputElement).name}]`));
      for (const u of unlabeled) missing.push(`${p}: input without a label ${u}`);
    }
    expect(missing, 'missing autocomplete or label').toEqual([]);
  });

  test(...tc('TC-BS-10-005'), async ({ page }) => {
    const problems: string[] = [];
    for (const p of PUBLIC_PATHS) {
      await page.goto(p);
      const h1 = await page.locator('h1').count();
      if (h1 !== 1) problems.push(`${p}: ${h1} h1 elements`);
      for (const lm of ['header', 'main', 'footer']) if (!(await page.locator(lm).count())) problems.push(`${p}: no <${lm}>`);
      const navs = await page.locator('nav').count();
      const unlabeled = await page.locator('nav:not([aria-label]):not([aria-labelledby])').count();
      if (navs > 1 && unlabeled) problems.push(`${p}: ${unlabeled} of ${navs} nav landmarks have no label`);
    }
    expect(problems).toEqual([]);
  });

  test(...tc('TC-BS-10-006'), async ({ donate }) => {
    await donate.open();
    const states = await donate.page.locator('main button[type=button]').evaluateAll(bs => bs
      .filter(b => /^(One-Time|Monthly|Quarterly|Annual|\$\d+)$/.test((b as HTMLElement).innerText.trim()))
      .map(b => `${(b as HTMLElement).innerText.trim()}: aria-pressed=${b.getAttribute('aria-pressed')} aria-checked=${b.getAttribute('aria-checked')} role=${b.getAttribute('role')}`));
    const noState = states.filter(s => /aria-pressed=null aria-checked=null/.test(s));
    expect(noState, 'frequency/amount toggles that do not expose their selected state').toEqual([]);
  });

  test(...tc('TC-BS-10-009'), async ({ page }) => {
    const problems = await overflowSweep(page, PUBLIC_PATHS, [320]);
    expect(problems, 'reflow failures at 320 CSS px (≈400% zoom)').toEqual([]);
  });

  test(...tc('TC-BS-10-014'), async ({ home, page }) => {
    await home.open();
    expect(await page.locator('html').getAttribute('lang')).toBe('en-US');
    const arabic = await page.evaluate(() => {
      const out: string[] = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const n = walker.currentNode as Text;
        if (/[؀-ۿ]/.test(n.data) && !n.parentElement?.closest('script, style, noscript, template')) {
          const el = n.parentElement!;
          const lang = el.closest('[lang]')?.getAttribute('lang') || '';
          if (!lang.startsWith('ar')) out.push(n.data.trim().slice(0, 20));
        }
      }
      return out;
    });
    expect(arabic, 'Arabic text not marked with lang="ar"').toEqual([]);
  });
});

test.describe('Public responsive', () => {
  test(...tc('TC-BS-11-001'), async ({ page }) => {
    test.setTimeout(180_000);
    const problems = await overflowSweep(page, ['/', '/donate', '/sponsor-a-child', '/contact', '/zakat'], ALL_WIDTHS);
    expect(problems, 'page-level horizontal scroll').toEqual([]);
  });

  test(...tc('TC-BS-11-003'), async ({ donate, contact }) => {
    await donate.open();
    await expect(donate.email).toHaveAttribute('type', 'email');
    await expect(donate.phone).toHaveAttribute('type', 'tel');
    const other = await donate.otherAmount.evaluate(e => ({ type: (e as HTMLInputElement).type, im: (e as HTMLInputElement).inputMode }));
    expect(other.type === 'number' || other.im === 'decimal', `Other amount keyboard (type=${other.type}, inputmode=${other.im})`).toBe(true);
    await contact.open();
    await expect(contact.email).toHaveAttribute('type', 'email');
  });
});

test.describe('Public performance', () => {
  test(...tc('TC-BS-12-004', 'measured from the test machine, single region'), async ({ page }) => {
    const slow: string[] = [];
    for (const p of ['/', '/donate']) {
      const samples: number[] = [];
      for (let i = 0; i < 3; i++) {
        await page.goto(p, { waitUntil: 'load' });
        samples.push(await page.evaluate(() => {
          const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
          return n.responseStart - n.requestStart;
        }));
      }
      const median = samples.sort((a, b) => a - b)[1];
      if (median > 800) slow.push(`${p}: TTFB median ${Math.round(median)} ms`);
    }
    expect(slow, 'TTFB over 800 ms').toEqual([]);
  });

  test(...tc('TC-BS-12-001', 'desktop, no throttling; LCP + CLS from PerformanceObserver'), async ({ page }) => {
    await page.goto('/', { waitUntil: 'load' });
    await page.waitForTimeout(2500);
    const m = await page.evaluate(() => new Promise<{ lcp: number; cls: number }>(resolve => {
      let lcp = 0; let cls = 0;
      new PerformanceObserver(l => { for (const e of l.getEntries()) lcp = Math.max(lcp, e.startTime); }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver(l => { for (const e of l.getEntries() as any[]) if (!e.hadRecentInput) cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
      setTimeout(() => resolve({ lcp, cls }), 500);
    }));
    expect.soft(m.lcp, `LCP ${Math.round(m.lcp)} ms`).toBeLessThanOrEqual(2500);
    expect.soft(m.cls, `CLS ${m.cls.toFixed(3)}`).toBeLessThanOrEqual(0.1);
  });

  test(...tc('TC-BS-12-006'), async ({ page }) => {
    let bytes = 0;
    const pending: Promise<void>[] = [];
    page.on('requestfinished', req => {
      if (req.resourceType() === 'script') pending.push(req.sizes().then(s => { bytes += s.responseBodySize; }).catch(() => undefined));
    });
    await page.goto('/', { waitUntil: 'networkidle' });
    await Promise.all(pending);
    expect(Math.round(bytes / 1024), 'first-load JS (KB, compressed)').toBeLessThanOrEqual(300);
  });

  test(...tc('TC-BS-12-005'), async ({ page }) => {
    const heavy: string[] = [];
    const pending: Promise<void>[] = [];
    page.on('requestfinished', req => {
      if (req.resourceType() === 'image') pending.push(req.sizes().then(s => { if (s.responseBodySize > 200 * 1024) heavy.push(`${req.url()} ${Math.round(s.responseBodySize / 1024)} KB`); }).catch(() => undefined));
    });
    for (const p of ['/', '/sponsor-a-child']) { await page.goto(p, { waitUntil: 'networkidle' }); }
    await Promise.all(pending);
    expect(heavy, 'images over 200 KB').toEqual([]);
  });
});

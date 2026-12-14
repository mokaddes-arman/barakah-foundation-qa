import fs from 'fs';
import type { Page } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { ADMIN_STATE } from '../../src/config/paths';
import { env } from '../../src/config/env';
import { ChatWidget, SiteFooter, SiteHeader } from '../../src/pages/components/SiteChrome';
import { CAUSES, DRAFT_POLICY_SLUGS, POLICY_SLUGS } from '../../src/pages/public/PublicPages';
import { horizontalOverflow } from '../../src/utils/layout';
import { clippedText, TEXT_SPACING_CSS } from '../../src/utils/keyboard';
import { failIf } from '../../src/utils/blocked';

/**
 * Public site, read-only coverage (daily, logged out). GET only: nothing is submitted, no chat message is sent
 * (no model calls), no Checkout session is created. Automated proxies stand in for the manual checks the docs
 * describe; each test's `scope` note says what the proxy proves and what stays manual.
 */

const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });

/** The site uses `scroll-behavior: smooth`: positions read right after a Tab are mid-animation. The final position
 *  (what a user sees once scrolling settles) is the same with instant scrolling. */
const instantScroll = (page: Page) => page.addStyleTag({ content: 'html{scroll-behavior:auto !important}' });

const COUNTERS = 'main div.tabular-nums';

/** Page loaded and hydrated. networkidle alone can hang on the shared site (analytics beacon), so it is capped. */
async function ready(page: Page) {
  await page.waitForLoadState('load');
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
}

/** Interactive targets with their effective hit box: a visually hidden radio/checkbox counts as its <label>. */
async function undersizedTargets(page: Page, min: number): Promise<{ failing: string[]; under44: string[] }> {
  return page.evaluate(m => {
    const sel = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=radio], [role=checkbox], [role=link]';
    const seen = new Set<Element>();
    const targets: { label: string; r: DOMRect }[] = [];
    for (const e of Array.from(document.querySelectorAll(sel))) {
      const cs = getComputedStyle(e);
      if (cs.visibility === 'hidden' || cs.display === 'none' || (e as HTMLElement).closest('[aria-hidden="true"], [inert]')) continue;
      let box: Element = e;
      let r = e.getBoundingClientRect();
      const labels = (e as HTMLInputElement).labels;
      // sr-only or tiny native inputs: the clickable <label> is the target users hit.
      if (labels && labels.length && /^(radio|checkbox)$/.test((e as HTMLInputElement).type)) {
        const lr = labels[0].getBoundingClientRect();
        if (lr.width * lr.height > r.width * r.height) { box = labels[0]; r = lr; }
      }
      if (r.width < 1 || r.height < 1 || seen.has(box)) continue;
      // Inline links inside running text are exempt (WCAG 2.5.8 "inline" exception).
      if (e.tagName === 'A' && cs.display === 'inline' && e.parentElement && /^(P|SPAN|LI|TD)$/.test(e.parentElement.tagName)
        && (e.parentElement.textContent || '').trim().length > (e.textContent || '').trim().length + 10) continue;
      seen.add(box);
      const label = (e.getAttribute('aria-label') || (box as HTMLElement).innerText || (e as HTMLInputElement).name || e.tagName)
        .trim().replace(/\s+/g, ' ').slice(0, 30);
      targets.push({ label, r });
    }
    const centre = (r: DOMRect) => [r.left + r.width / 2, r.top + r.height / 2];
    const rectDist = (x: number, y: number, r: DOMRect) => Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
    const small = (t: { r: DOMRect }) => t.r.width < m || t.r.height < m;
    const failing = targets.filter(small).filter(t => {
      const [cx, cy] = centre(t.r);
      // Spacing exception: a 24px circle centred on the target may not intersect another target or another
      // undersized target's circle.
      return targets.some(o => {
        if (o === t) return false;
        const [ox, oy] = centre(o.r);
        return small(o) ? Math.hypot(ox - cx, oy - cy) < m : rectDist(cx, cy, o.r) < m / 2;
      });
    }).map(t => `${t.label} ${Math.round(t.r.width)}×${Math.round(t.r.height)}`);
    const under44 = targets.filter(t => t.r.width < 44 || t.r.height < 44).map(t => `${t.label} ${Math.round(t.r.width)}×${Math.round(t.r.height)}`);
    return { failing, under44 };
  }, min);
}

/** Running motion (transform/position) animations and transitions longer than 200 ms. Opacity fades are not motion. */
async function runningMotion(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const MOTION = /^(transform|translate|scale|rotate|left|top|right|bottom|margin|inset|offset|background-position)/i;
    const out: string[] = [];
    for (const a of document.getAnimations()) {
      if (a.playState !== 'running') continue;
      const timing = a.effect?.getComputedTiming();
      const dur = Number(timing?.duration) || 0;
      if (dur <= 200 && timing?.iterations !== Infinity) continue;
      const anyA = a as Animation & { transitionProperty?: string; animationName?: string };
      const props = anyA.transitionProperty
        ? [anyA.transitionProperty]
        : (a.effect as KeyframeEffect | null)?.getKeyframes().flatMap(k => Object.keys(k)) ?? [];
      if (!props.some(p => MOTION.test(p))) continue;
      const target = (a.effect as KeyframeEffect | null)?.target as HTMLElement | null;
      out.push(`${anyA.animationName || anyA.transitionProperty || 'animation'} ${Math.round(dur)}ms${timing?.iterations === Infinity ? ' infinite' : ''} on ${target?.tagName.toLowerCase()}.${String(target?.className || '').split(' ')[0]}`);
    }
    return out;
  });
}

/** Scrolls the page top to bottom in steps, collecting the motion that runs (scroll-reveal effects start on the way). */
async function motionWhileScrolling(page: Page): Promise<string[]> {
  const found = new Set<string>();
  const height = await page.evaluate(() => document.scrollingElement!.scrollHeight);
  for (let y = 0; y <= height; y += 500) {
    await page.evaluate(v => window.scrollTo(0, v), y);
    await page.waitForTimeout(120);
    for (const m of await runningMotion(page)) found.add(m);
  }
  return [...found];
}

interface FocusProblem { name: string; why: string }

/**
 * Tabs (or Shift+Tabs) through the page and reports focus stops that are entirely hidden: off screen, or covered at
 * every sampled point by another element (sticky header, chat launcher). Partly covered stops pass (2.4.11 AA).
 */
async function focusWalk(page: Page, key: 'Tab' | 'Shift+Tab', max: number, stopOnWrap = true): Promise<{ stops: number; problems: FocusProblem[] }> {
  const problems: FocusProblem[] = [];
  let stops = 0;
  let first = '';
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(key);
    const s = await page.evaluate(() => {
      const e = document.activeElement as HTMLElement | null;
      if (!e || e === document.body) return null;
      const r = e.getBoundingClientRect();
      const name = (e.getAttribute('aria-label') || e.innerText || (e as HTMLInputElement).name || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 30);
      const id = `${name}@${Math.round(r.top + scrollY)}:${Math.round(r.left)}`;
      if (r.width < 2 || r.height < 2) return { id, name, vis: 1, tot: 1, by: '' }; // sr-only (e.g. skip link before it shows)
      let vis = 0, tot = 0;
      const covers = new Set<string>();
      for (let x = 0.1; x < 1; x += 0.2) for (let y = 0.1; y < 1; y += 0.2) {
        const px = r.left + r.width * x, py = r.top + r.height * y;
        if (px < 0 || py < 0 || px >= innerWidth || py >= innerHeight) continue;
        tot++;
        const hit = document.elementFromPoint(px, py);
        const own = !!hit && (hit === e || e.contains(hit) || hit.contains(e) || Array.from((e as HTMLInputElement).labels || []).some(l => l.contains(hit)));
        if (own) vis++;
        else if (hit) { const c = (hit.closest('button, a, [class*="fixed"]') || hit) as HTMLElement; covers.add(hit.closest('header') ? 'sticky header' : `${c.tagName.toLowerCase()} "${(c.getAttribute('aria-label') || c.innerText || '').trim().slice(0, 25)}"`); }
      }
      return { id, name, vis, tot, by: [...covers].join(' + ') };
    });
    if (!s) continue;
    if (stopOnWrap && stops > 2 && s.id === first) break; // wrapped around
    if (!stops) first = s.id;
    stops++;
    if (s.tot === 0) problems.push({ name: s.name, why: 'focused element is off screen' });
    else if (s.vis === 0) problems.push({ name: s.name, why: `entirely covered by ${s.by}` });
  }
  return { stops, problems };
}

test.describe('BS-02 Home page', () => {
  test(...tc('TC-BS-02-005', 'counters read after scrolling into view; values observed 2026-12-07: 100% / 3 / 9'), async ({ page }) => {
    await page.goto('/'); await ready(page);
    const counters = page.locator(COUNTERS);
    await expect(counters).toHaveCount(3);
    await counters.first().scrollIntoViewIfNeeded();
    const seen = new Set<string>();
    await expect.poll(async () => { const t = (await counters.allInnerTexts()).join(' / '); seen.add(t); return t; },
      { timeout: 3000, intervals: [100] }).toBe('100% / 3 / 9');
    evidence(`counter readings while animating: ${[...seen].join(' → ')}`);
    await page.waitForTimeout(800);
    expect(await counters.allInnerTexts(), 'counters stay on their final values').toEqual(['100%', '3', '9']);
    const labels = await counters.evaluateAll(cs => cs.map(c => (c.nextElementSibling as HTMLElement | null)?.innerText.trim() || ''));
    evidence(`counter labels: ${labels.join(' | ')}`);
    expect(labels.every(Boolean), 'each counter has a caption').toBe(true);
  });

  test(...tc('TC-BS-02-006', 'prefers-reduced-motion emulated in the browser; real OS setting stays manual'), async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: env.BASE_URL, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    try {
      await page.goto('/'); await ready(page);
      const counters = page.locator(COUNTERS);
      await counters.first().scrollIntoViewIfNeeded();
      const readings: string[] = [];
      const t0 = Date.now();
      while (Date.now() - t0 < 1200) { readings.push((await counters.allInnerTexts()).join(' / ')); await page.waitForTimeout(40); }
      const distinct = [...new Set(readings)];
      evidence(`readings with reduced motion: ${distinct.join(' → ')}`);
      // Allowed: the pre-observer initial value, then the final one; no counting steps in between.
      const between = distinct.filter(t => t !== '100% / 3 / 9' && t !== '0% / 0 / 0');
      expect(between, 'no intermediate (animated) counter values').toEqual([]);
      const firstFinal = readings.indexOf('100% / 3 / 9');
      expect(firstFinal, 'final values shown').toBeGreaterThanOrEqual(0);
      expect(firstFinal * 40, 'final values appear at once (≈ under 500 ms)').toBeLessThan(500);
    } finally { await ctx.close(); }
  });

  test(...tc('TC-BS-02-009', 'program ("Who we help") and "Your generosity…" sections; each link clicked'), async ({ page }) => {
    await page.goto('/');
    const sections = [/Support that reaches the people/i, /Your generosity can become/i];
    const links: { section: string; name: string; href: string }[] = [];
    for (const h of sections) {
      const section = page.locator('main section', { has: page.getByRole('heading', { level: 2, name: h }) }).first();
      await expect(section, `section ${h}`).toBeVisible();
      const found = await section.locator('a[href], button').evaluateAll(es => es.map(e => ({ name: (e as HTMLElement).innerText.trim().replace(/\s+/g, ' '), href: e.getAttribute('href') || '' })));
      for (const f of found) links.push({ section: h.source, ...f });
    }
    evidence(`links: ${links.map(l => `${l.name} → ${l.href}`).join('; ')}`);
    const cards = await page.locator('main section', { has: page.getByRole('heading', { level: 2, name: sections[0] }) }).first().locator('h3').allInnerTexts();
    evidence(`program cards (not links, so no cause preselection): ${cards.join(', ')}`);
    expect(links.length, 'sections have call-to-action links').toBeGreaterThan(0);
    const dead: string[] = [];
    for (const l of links) {
      expect(l.href, `${l.name} has an href`).toMatch(/^\//);
      await page.goto('/');
      const link = page.locator('main section', { has: page.getByRole('heading', { level: 2, name: new RegExp(l.section, 'i') }) })
        .first().locator(`a[href="${l.href}"]`, { hasText: l.name }).first();
      await link.scrollIntoViewIfNeeded();
      const [res] = await Promise.all([page.waitForNavigation({ waitUntil: 'load' }).catch(() => null), link.click()]);
      const path = new URL(page.url()).pathname;
      const h1 = await page.locator('h1').first().innerText().catch(() => '');
      if (path !== l.href.split('?')[0] || !h1 || (res && res.status() >= 400)) dead.push(`${l.name} → ${l.href}: landed on ${path} (HTTP ${res?.status() ?? 'client'}), h1 "${h1}"`);
    }
    expect(dead, 'dead or wrong links').toEqual([]);
  });
});

test.describe('BS-06 Policies', () => {
  test(...tc('TC-BS-06-002', 'every link in the footer POLICIES column clicked; landing h1 checked'), async ({ page }) => {
    await page.goto('/');
    const footer = new SiteFooter(page);
    const column = footer.root.locator(':is(div, section, nav)', { has: page.locator('h3', { hasText: /^policies$/i }) }).last();
    const links = await column.locator('a[href]').evaluateAll(as => as.map(a => ({ name: (a as HTMLElement).innerText.trim(), href: a.getAttribute('href')! })));
    evidence(`POLICIES links: ${links.map(l => `${l.name} → ${l.href}`).join('; ')}`);
    expect(links.length, 'POLICIES column has links').toBeGreaterThanOrEqual(9);
    const wrong: string[] = [];
    for (const l of links) {
      await page.goto('/');
      await footer.root.locator(`a[href="${l.href}"]`, { hasText: l.name }).first().click();
      await page.waitForURL(u => u.pathname === l.href, { timeout: 15_000 }).catch(() => undefined);
      const h1 = (await page.locator('h1').first().innerText().catch(() => '')).trim();
      const key = l.name.replace(/\bpolicy\b/i, '').trim().split(/\s+/)[0].toLowerCase();
      if (new URL(page.url()).pathname !== l.href || !h1.toLowerCase().includes(key)) wrong.push(`${l.name} → ${new URL(page.url()).pathname} (h1 "${h1}")`);
    }
    expect(wrong, 'footer policy links that open the wrong page').toEqual([]);
    // Every public policy page is reachable from the footer.
    const hrefs = links.map(l => l.href);
    expect(POLICY_SLUGS.filter(s => !hrefs.includes(`/policies/${s}`)), 'policy pages missing from the footer').toEqual([]);
  });

  test(...tc('TC-BS-06-005'), async ({ page }) => {
    await page.goto('/policies/donation');
    await expect(page.locator('h1')).toHaveText(/Donation Policy/i);
    const section = page.locator('main').locator(':is(section, div)', { has: page.getByRole('heading', { name: /^Classification$/ }) }).last();
    const items = (await section.locator('li').allInnerTexts()).map(s => s.trim());
    evidence(`classification categories: ${items.join(' | ')}`);
    expect(items).toEqual([
      'Unrestricted general support', 'Zakat', 'Program-restricted gifts', 'Campaign-restricted gifts',
      'Institutional grant-restricted funds', 'Sponsorship preferences (non-binding)',
    ]);
    const refunds = (await page.locator('main').innerText()).match(/Refunds\s+([^\n]+)/)?.[1] || '';
    evidence(`refunds: ${refunds}`);
    expect(refunds).toMatch(/only in limited circumstances/i);
    expect(refunds).toMatch(/duplicate charges/i);
    expect(refunds).toMatch(/processor error/i);
  });

  test(...tc('TC-BS-06-009', 'robots meta, X-Robots-Tag and sitemap of the 4 "Foundation review note" pages; no owner decision yet, so drafts are expected to be noindex'), async ({ request }) => {
    const sitemap = await (await request.get('/sitemap.xml')).text();
    const indexable: string[] = [];
    for (const slug of DRAFT_POLICY_SLUGS) {
      const res = await request.get(`/policies/${slug}`);
      const html = await res.text();
      const robots = html.match(/<meta name="robots" content="([^"]+)"/)?.[1] || '(none)';
      const header = res.headers()['x-robots-tag'] || '(none)';
      const inSitemap = sitemap.includes(`/policies/${slug}<`);
      evidence(`/policies/${slug}: draft note ${/Foundation review note/.test(html)}; robots "${robots}"; X-Robots-Tag ${header}; in sitemap ${inSitemap}`);
      if (!/noindex/i.test(`${robots} ${header}`) || inSitemap) indexable.push(`${slug} (robots "${robots}", sitemap ${inSitemap})`);
    }
    expect.soft(indexable, 'draft policy pages that search engines may index').toEqual([]);
  });

  test(...tc('TC-BS-06-011', 'admin read only (stored admin session); Site Content list compared with the 9 public policies'), async ({ browser }) => {
    failIf(!fs.existsSync(ADMIN_STATE), 'no stored admin session (run the setup project first)');
    const ctx = await browser.newContext({ baseURL: env.BASE_URL, storageState: ADMIN_STATE });
    const page = await ctx.newPage();
    try {
      await page.goto('/admin/content'); await ready(page);
      failIf(await page.locator('input[type=password]').isVisible().catch(() => false), 'stored admin session expired (run the setup project)');
      const managed = await page.locator('a[href^="/admin/content/policies-"]').evaluateAll(as => [...new Set(as.map(a => a.getAttribute('href')!.replace('/admin/content/policies-', '')))]);
      evidence(`policies in Site Content: ${managed.join(', ')}`);
      const published = POLICY_SLUGS.filter(s => !DRAFT_POLICY_SLUGS.includes(s));
      expect(published.filter(s => !managed.includes(s)), 'published policies missing from Site Content').toEqual([]);
      // Known gap O5: the 4 draft pages exist publicly but can't be managed (no SEO/robots control).
      expect.soft(DRAFT_POLICY_SLUGS.filter(s => !managed.includes(s)), 'public policy pages not manageable in Site Content (O5)').toEqual([]);
    } finally { await ctx.close(); }
  });
});

test.describe('BS-09 Third-party scripts', () => {
  test(...tc('TC-BS-09-010', 'network inventory on /, /donate, /contact and both logins; CSP (Report-Only) and privacy policy read'), async ({ page }) => {
    const ALLOWED = [/^https:\/\/static\.cloudflareinsights\.com$/, /^https:\/\/([a-z]+\.)?stripe\.com$/, /^https:\/\/(accounts|apis|www)\.google(apis)?\.com$/, /^https:\/\/www\.(googletagmanager|google-analytics)\.com$/, /^https:\/\/fonts\.(googleapis|gstatic)\.com$/];
    const vendor = (o: string) => /cloudflare/.test(o) ? 'Cloudflare' : /stripe/.test(o) ? 'Stripe' : /google/.test(o) ? 'Google' : o;
    const origins = new Map<string, Set<string>>();
    const base = new URL(env.BASE_URL).origin;
    page.on('request', r => {
      const o = new URL(r.url()).origin;
      if (o !== base && /^https?:/.test(o)) (origins.get(o) ?? origins.set(o, new Set()).get(o)!).add(r.resourceType());
    });
    let csp = '';
    for (const p of ['/', '/donate', '/contact', '/portal/login', '/organization/login']) {
      const res = await page.goto(p); await ready(page);
      csp ||= res?.headers()['content-security-policy'] || res?.headers()['content-security-policy-report-only'] || '';
    }
    const list = [...origins].map(([o, t]) => `${o} (${[...t].join(', ')})`);
    evidence(`third-party origins: ${list.join('; ') || '-'}`);
    expect([...origins.keys()].filter(o => !ALLOWED.some(a => a.test(o))), 'third-party origins outside Stripe / Google / Cloudflare Insights').toEqual([]);
    const notInCsp = [...origins.keys()].filter(o => !csp.includes(new URL(o).host) && !csp.includes(`*.${new URL(o).host.split('.').slice(-2).join('.')}`));
    expect(notInCsp, 'origins missing from the CSP allowlist').toEqual([]);
    await page.goto('/policies/privacy');
    const privacy = await page.locator('main').innerText();
    const undisclosed = [...new Set([...origins.keys()].map(vendor))].filter(v => !new RegExp(v, 'i').test(privacy));
    evidence(`vendors not named in the privacy policy: ${undisclosed.join(', ') || '-'}`);
    expect.soft(undisclosed, 'third parties that load on the site but are not disclosed in the privacy policy').toEqual([]);
  });
});

test.describe('BS-10 Accessibility (automated proxies)', () => {
  test(...tc('TC-BS-10-003', 'Tab and Shift+Tab walks at 1280 and 360 px; a stop fails if off screen or covered at all 25 sample points (sticky header, chat launcher)'), async ({ page }) => {
    test.setTimeout(300_000);
    const report: string[] = [];
    for (const vp of [{ width: 1280, height: 720 }, { width: 360, height: 740 }]) {
      await page.setViewportSize(vp);
      for (const p of ['/zakat', '/policies/privacy', '/donate']) {
        await page.goto(p); await ready(page); await instantScroll(page);
        const fwd = await focusWalk(page, 'Tab', 140);
        // Backwards from the last focusable element, as many stops as the forward walk found.
        await page.evaluate(() => {
          const all = Array.from(document.querySelectorAll<HTMLElement>('a[href], button, input:not([type=hidden]), select, textarea, [tabindex]:not([tabindex="-1"])'))
            .filter(e => e.offsetParent !== null && !(e as HTMLButtonElement).disabled);
          all[all.length - 1]?.focus();
        });
        const back = await focusWalk(page, 'Shift+Tab', fwd.stops, false);
        evidence(`${p} @${vp.width}: ${fwd.stops} Tab stops, ${back.stops} Shift+Tab stops`);
        for (const [dir, w] of [['Tab', fwd], ['Shift+Tab', back]] as const)
          for (const pr of w.problems) report.push(`${p} @${vp.width} ${dir}: "${pr.name}" ${pr.why}`);
      }
    }
    expect([...new Set(report)], 'focused elements entirely hidden (WCAG 2.4.11)').toEqual([]);
  });

  test(...tc('TC-BS-10-007', 'native keyboard on /donate; arrow-key roving for the frequency/amount toggle buttons recorded as evidence (not required by 2.1.1)'), async ({ donate, page }) => {
    await donate.open(); await ready(page);
    const active = () => page.evaluate(() => {
      const e = document.activeElement as HTMLInputElement;
      return { tag: e.tagName, name: e.name, type: e.type, checked: e.checked, text: (e.innerText || '').trim(), label: e.labels?.[0]?.innerText.split('\n')[0].trim() || '' };
    });
    // Tab into the cause group from the top of the page.
    await page.locator('h1').first().click();
    let a = await active();
    for (let i = 0; i < 60 && a.name !== 'cause'; i++) { await page.keyboard.press('Tab'); a = await active(); }
    expect(a.name, 'Tab reaches the cause group').toBe('cause');
    expect(a.checked, 'Tab lands on the selected cause (one stop per group)').toBe(true);
    const start = a.label;
    await page.keyboard.press('ArrowDown');
    a = await active();
    expect(a.name, 'ArrowDown stays in the cause group').toBe('cause');
    expect(a.checked && a.label !== start, 'ArrowDown selects the next cause').toBe(true);
    await expect.poll(() => donate.summaryText(), { message: 'summary follows the arrow selection' }).toContain(a.label);
    await page.keyboard.press('ArrowUp');
    a = await active();
    expect(a.label, 'ArrowUp returns to the first cause').toBe(start);
    await page.keyboard.press('Tab');
    a = await active();
    expect(a.name, 'Tab leaves the cause group').not.toBe('cause');
    evidence(`after the cause group, Tab goes to "${a.text || a.tag}"`);
    // Frequency toggle buttons: Tab to Monthly, Space selects.
    for (let i = 0; i < 6 && a.text !== 'Monthly'; i++) { await page.keyboard.press('Tab'); a = await active(); }
    expect(a.text, 'Tab reaches Monthly').toBe('Monthly');
    await page.keyboard.press('Space');
    await expect(donate.frequency('Monthly')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => donate.summaryText()).toContain('Monthly');
    await page.keyboard.press('ArrowRight');
    const afterArrow = (await active()).text;
    evidence(`ArrowRight on "Monthly" moves focus to "${afterArrow}" (toggle buttons, not a radio group)`);
    // Amount: Tab to $50, Enter selects.
    a = await active();
    for (let i = 0; i < 10 && a.text !== '$50'; i++) { await page.keyboard.press('Tab'); a = await active(); }
    expect(a.text, 'Tab reaches $50').toBe('$50');
    await page.keyboard.press('Enter');
    await expect(donate.amount(50)).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => donate.summaryText()).toContain('$50');
    await page.keyboard.press(' ');
    await expect(donate.amount(50), 'Space keeps the amount selected').toHaveAttribute('aria-pressed', 'true');
  });

  test(...tc('TC-BS-10-008', 'measured at 1280 px with the chat open: /donate chips and toggles, chat launcher and close X, header and footer links; spacing exception applied'), async ({ page }) => {
    const report: string[] = [];
    for (const p of ['/donate', '/']) {
      await page.goto(p); await ready(page);
      const chat = new ChatWidget(page);
      if (p === '/') { await chat.launcher.click(); await expect(chat.input).toBeVisible(); }
      const { failing, under44 } = await undersizedTargets(page, 24);
      evidence(`${p}: targets under 44 px: ${under44.join(', ') || '-'}`);
      for (const f of failing) report.push(`${p}: ${f}`);
    }
    expect(report, 'targets under 24×24 CSS px without enough spacing (WCAG 2.5.8)').toEqual([]);
  });

  test(...tc('TC-BS-10-010', 'WCAG text-spacing values injected at 1280 and 390 px; reports only boxes that clip after the override (not before), plus sideways scroll'), async ({ page }) => {
    test.setTimeout(240_000);
    const report: string[] = [];
    for (const p of ['/', '/donate', '/zakat', '/sponsor-a-child', '/contact']) {
      for (const w of [1280, 390]) {
        await page.setViewportSize({ width: w, height: 800 });
        await page.goto(p); await page.waitForLoadState('load');
        await page.waitForTimeout(1500); // hero/reveal transitions settle
        const scope = page.locator(':is(header, main, footer) :not(svg):not(svg *)');
        const before = new Set(await clippedText(scope));
        await page.addStyleTag({ content: TEXT_SPACING_CSS });
        await page.waitForTimeout(300);
        const clamped = new Set(await page.locator(':is(header, main, footer) :not(svg):not(svg *)').evaluateAll(es => es
          .filter(e => { const cs = getComputedStyle(e) as CSSStyleDeclaration & { webkitLineClamp?: string }; return cs.webkitLineClamp && cs.webkitLineClamp !== 'none'; })
          .map(e => `${e.tagName.toLowerCase()} "${(e as HTMLElement).innerText.trim().replace(/\s+/g, ' ').slice(0, 30)}"`)));
        const after = (await clippedText(scope)).filter(c => !before.has(c));
        for (const c of after.filter(x => clamped.has(x))) evidence(`${p} @${w}: line-clamped preview ${c} truncates more (full text on the linked page)`);
        after.splice(0, after.length, ...after.filter(x => !clamped.has(x)));
        for (const c of after) report.push(`${p} @${w}: ${c} clipped`);
        const px = await horizontalOverflow(page);
        if (px > 1) report.push(`${p} @${w}: page scrolls ${px}px sideways with text spacing`);
      }
    }
    expect([...new Set(report)], 'text clipped by the text-spacing override (WCAG 1.4.12)').toEqual([]);
  });

  test(...tc('TC-BS-10-011', 'prefers-reduced-motion emulated: running motion animations/transitions (> 200 ms) sampled while scrolling home and /donate and opening/closing the chat'), async ({ browser }) => {
    const sample = async (reducedMotion: 'reduce' | 'no-preference') => {
      const ctx = await browser.newContext({ baseURL: env.BASE_URL, reducedMotion });
      const page = await ctx.newPage();
      const found: string[] = [];
      try {
        for (const p of ['/', '/donate']) {
          await page.goto(p); await ready(page);
          for (const m of await runningMotion(page)) found.push(`${p} on load: ${m}`);
          for (const m of await motionWhileScrolling(page)) found.push(`${p} scrolling: ${m}`);
        }
        const chat = new ChatWidget(page);
        await page.evaluate(() => window.scrollTo(0, 0));
        await chat.launcher.click();
        await page.waitForTimeout(60);
        for (const m of await runningMotion(page)) found.push(`chat open: ${m}`);
        await chat.closeButton.click();
        await page.waitForTimeout(60);
        for (const m of await runningMotion(page)) found.push(`chat close: ${m}`);
      } finally { await ctx.close(); }
      return [...new Set(found)];
    };
    const normal = await sample('no-preference');
    evidence(`motion without the preference (probe sanity check): ${normal.length} kinds, e.g. ${normal.slice(0, 4).join('; ')}`);
    const reduced = await sample('reduce');
    evidence(`motion with reduced motion: ${reduced.join('; ') || '-'}`);
    expect(reduced, 'non-essential motion still running with prefers-reduced-motion (WCAG 2.3.3)').toEqual([]);
  });

  test(...tc('TC-BS-10-013', 'panel semantics only: opened with the keyboard, no message sent (no model call); screen-reader announcement of replies stays manual'), async ({ home, page }) => {
    await home.open(); await ready(page);
    const chat = home.chat;
    await chat.launcher.focus();
    await page.keyboard.press('Enter');
    await expect(chat.input, 'panel opens from the keyboard').toBeVisible();
    await expect(chat.input, 'focus moves into the panel input').toBeFocused();
    const sem = await chat.input.evaluate(t => {
      // Walk up to the panel container: the first ancestor that also holds the close button.
      let panel: HTMLElement | null = t.parentElement;
      while (panel && !panel.querySelector('button[aria-label="Close chat"]')) panel = panel.parentElement;
      const scope = panel || document.body;
      const labelled = (e: Element | null) => !!e && !!(e.getAttribute('aria-label') || e.getAttribute('aria-labelledby'));
      let roleEl: Element | null = t;
      while (roleEl && !/^(dialog|region|complementary|log)$/.test(roleEl.getAttribute('role') || '') && roleEl !== document.body) roleEl = roleEl.parentElement;
      const role = roleEl && roleEl !== document.body ? roleEl.getAttribute('role') : null;
      const live = Array.from(scope.querySelectorAll('[aria-live], [role=log], [role=status]')).map(e => `${e.getAttribute('role') || ''} aria-live=${e.getAttribute('aria-live') || ''}`);
      const input = t as HTMLTextAreaElement;
      return { role, roleLabelled: labelled(roleEl), live, inputLabelled: !!(input.labels?.length || input.getAttribute('aria-label')) };
    });
    evidence(`chat panel: role=${sem.role ?? '(none)'}, labelled=${sem.roleLabelled}; live regions: ${sem.live.join(', ') || '(none)'}; input labelled=${sem.inputLabelled}`);
    expect(sem.inputLabelled, 'chat input has a label').toBe(true);
    expect.soft(sem.role !== null && sem.roleLabelled, 'panel exposed as a labelled dialog/region (WCAG 4.1.2)').toBe(true);
    expect.soft(sem.live.length, 'a polite live region (role=log/status or aria-live) for replies (WCAG 4.1.3)').toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    await expect(chat.input, 'Escape closes the panel').toBeHidden({ timeout: 3000 });
    await expect.soft(chat.launcher, 'focus returns to the launcher').toBeFocused();
  });

  test(...tc('TC-BS-10-015', 'listing (every card) and the QA TEST PROFILE child page SP-D2ADE0A6; names are not checked against records'), async ({ page }) => {
    // SP-D2ADE0A6: labelled "QA TEST PROFILE" child with a photo (approved 2026-12-03). QA_CHILD_SP_ID has no photo.
    const sp = 'SP-D2ADE0A6';
    const bad: string[] = [];
    await page.goto('/sponsor-a-child'); await ready(page);
    const listAlts = await page.locator('main img[src*="/sponsor-a-child/"]').evaluateAll(is => is.map(i => ({ alt: (i as HTMLImageElement).alt, src: i.getAttribute('src') || '' })));
    await page.goto(`/sponsor-a-child/${sp}`); await ready(page);
    const profileAlts = await page.locator('main img').evaluateAll(is => is.map(i => ({ alt: (i as HTMLImageElement).alt, src: i.getAttribute('src') || '' })));
    evidence(`listing alts: ${listAlts.map(a => a.alt).join(' | ')}; profile alts: ${profileAlts.map(a => a.alt).join(' | ')}`);
    expect(listAlts.some(a => a.src.includes(sp)), 'QA child photo on the listing').toBe(true);
    for (const a of [...listAlts, ...profileAlts]) {
      const id = a.src.match(/SP-[0-9A-F]{8}/)?.[0];
      if (!id) continue;
      // Meaningful (mentions the public ID) and non-identifying (nothing but "Photo of [child] <SP-ID>").
      if (!/^Photo of (child )?SP-[0-9A-F]{8}$/.test(a.alt) || !a.alt.endsWith(id)) bad.push(`${a.src}: alt "${a.alt}"`);
    }
    expect(profileAlts.some(a => a.src.includes(sp)), 'QA child photo on the profile').toBe(true);
    expect(bad, 'child photos with missing or identifying alt text').toEqual([]);
  });

  test(...tc('TC-BS-10-016', 'accessible names of every visible link on the public pages and both logins; new-window and off-site (Stripe/Google) cues; screen-reader listening stays manual'), async ({ page }) => {
    const report: string[] = [];
    const notes: string[] = [];
    for (const p of ['/', '/about', '/zakat', '/sponsor-a-child', '/transparency', '/financial-reports', '/contact', '/donate', '/policies/privacy', '/portal/login', '/organization/login']) {
      await page.goto(p); await page.waitForLoadState('load');
      const links = await page.evaluate(() => Array.from(document.querySelectorAll('a[href]')).filter(a => (a as HTMLElement).offsetParent !== null).map(a => {
        const by = (a.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ');
        const name = (by || a.getAttribute('aria-label') || (a as HTMLElement).innerText || Array.from(a.querySelectorAll('img[alt], svg title')).map(i => i.getAttribute('alt') || i.textContent).join(' ') || a.getAttribute('title') || '').trim().replace(/\s+/g, ' ');
        return { name, href: a.getAttribute('href')!, target: (a as HTMLAnchorElement).target, ext: (a as HTMLAnchorElement).origin !== location.origin && /^https?:/.test((a as HTMLAnchorElement).href) };
      }));
      const byName = new Map<string, Set<string>>();
      for (const l of links) {
        if (!l.name) report.push(`${p}: link to ${l.href} has no accessible name`);
        else if (/^(click here|here|read more|learn more|more|link)$/i.test(l.name)) report.push(`${p}: vague link text "${l.name}" → ${l.href}`);
        if (l.target === '_blank' && !/new (tab|window)|opens/i.test(l.name)) report.push(`${p}: "${l.name}" opens a new tab without saying so`);
        if (l.ext && !/stripe|google|external|opens|\.(com|org)/i.test(l.name)) report.push(`${p}: "${l.name}" leaves the site (${l.href}) without saying so`);
        (byName.get(l.name.toLowerCase()) ?? byName.set(l.name.toLowerCase(), new Set()).get(l.name.toLowerCase())!).add(l.href.split('#')[0]);
      }
      for (const [n, hrefs] of byName) if (hrefs.size > 1) notes.push(`${p}: "${n}" → ${[...hrefs].join(' / ')}`);
    }
    // Buttons that hand off to a third party must name it.
    await page.goto('/donate');
    await expect(page.getByRole('button', { name: /stripe/i }), 'payment button names Stripe').toBeVisible();
    await page.goto('/portal/login');
    const google = page.getByRole('button', { name: /google/i }).or(page.getByRole('link', { name: /google/i }));
    evidence(`Google sign-in control on /portal/login: ${await google.count() ? await google.first().innerText() : 'none'}`);
    evidence(`same link text, different destinations: ${notes.join('; ') || '-'}`);
    expect([...new Set(report)], 'links whose purpose or new-window behaviour is not clear (WCAG 2.4.4)').toEqual([]);
  });
});

test.describe('BS-11 Responsive (automated proxies)', () => {
  test(...tc('TC-BS-11-002', 'viewport swapped 390×844 → 844×390 → 390×844 (mobile emulation); real device rotation stays manual'), async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: env.BASE_URL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    try {
      await page.goto('/donate'); await ready(page);
      const cause = page.getByRole('radio', { name: /^Education/ });
      await page.locator('label', { has: cause }).click();
      await page.getByRole('button', { name: 'Monthly', exact: true }).click();
      const other = page.locator('main input[type="number"]').first();
      await other.fill('75');
      await page.locator('input[name="fullName"]').fill('QA Orientation');
      const summary = page.locator('aside').first();
      const check = async (label: string) => {
        await expect(cause, `${label}: cause kept`).toBeChecked();
        await expect(page.getByRole('button', { name: 'Monthly', exact: true }), `${label}: frequency kept`).toHaveAttribute('aria-pressed', 'true');
        await expect(other, `${label}: typed amount kept`).toHaveValue('75');
        await expect(page.locator('input[name="fullName"]'), `${label}: typed name kept`).toHaveValue('QA Orientation');
        await expect(summary, `${label}: summary visible`).toBeVisible();
        const text = (await summary.innerText()).replace(/\s+/g, ' ');
        for (const want of ['Education', 'Monthly', '$75']) expect(text, `${label}: summary shows ${want}`).toContain(want);
        expect(await horizontalOverflow(page), `${label}: no sideways scroll`).toBeLessThanOrEqual(1);
      };
      await check('portrait');
      await page.setViewportSize({ width: 844, height: 390 }); await page.waitForTimeout(500);
      await check('landscape');
      await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(500);
      await check('portrait again');
    } finally { await ctx.close(); }
  });

  test(...tc('TC-BS-11-004', 'phone emulation 390×844 with touch: sizes measured (≥ 24 px required, < 44 px listed), every chip, toggle and cause card tapped'), async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: env.BASE_URL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    try {
      await page.goto('/donate'); await ready(page);
      const { failing, under44 } = await undersizedTargets(page, 24);
      evidence(`targets under 44 px (recommended size): ${under44.join(', ') || '-'}`);
      expect(failing, 'touch targets under 24×24 CSS px without spacing (WCAG 2.5.8)').toEqual([]);
      const misTaps: string[] = [];
      for (const n of [25, 50, 100, 500, 1000]) {
        const b = page.getByRole('button', { name: `$${n.toLocaleString('en-US')}`, exact: true });
        await b.scrollIntoViewIfNeeded(); await b.tap();
        if ((await b.getAttribute('aria-pressed')) !== 'true') misTaps.push(`$${n}`);
      }
      for (const f of ['Monthly', 'Quarterly', 'Annual', 'One-Time']) {
        const b = page.getByRole('button', { name: f, exact: true });
        await b.scrollIntoViewIfNeeded(); await b.tap();
        if ((await b.getAttribute('aria-pressed')) !== 'true') misTaps.push(f);
      }
      for (const c of CAUSES) {
        const radio = page.getByRole('radio', { name: new RegExp('^' + c.replace(/[.*+?^${}()|[\]\\&]/g, '\\$&')) });
        const label = page.locator('label', { has: radio });
        await label.scrollIntoViewIfNeeded(); await label.tap();
        if (!(await radio.isChecked())) misTaps.push(c);
      }
      const anon = page.locator('input[name="anonymous"]');
      const anonLabel = page.locator('label', { has: anon });
      await anonLabel.scrollIntoViewIfNeeded(); await anonLabel.tap();
      if (!(await anon.isChecked())) misTaps.push('anonymous checkbox');
      expect(misTaps, 'taps that did not select the tapped control').toEqual([]);
    } finally { await ctx.close(); }
  });

  test(...tc('TC-BS-11-007', '360 px: page-level sideways scroll, wide tables/blocks without their own scroll container, text pushed off screen'), async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    const report: string[] = [];
    for (const p of ['/financial-reports', '/transparency', '/zakat', ...POLICY_SLUGS.map(s => `/policies/${s}`)]) {
      await page.goto(p); await page.waitForLoadState('load');
      const px = await horizontalOverflow(page);
      if (px > 1) report.push(`${p}: page scrolls ${px}px sideways`);
      const wide = await page.evaluate(() => {
        const scrolls = (e: Element | null): boolean => {
          for (let a = e?.parentElement; a && a !== document.body; a = a.parentElement) if (/auto|scroll/.test(getComputedStyle(a).overflowX)) return true;
          return false;
        };
        const out: string[] = [];
        for (const t of Array.from(document.querySelectorAll('main table, main pre'))) if (t.scrollWidth > innerWidth && !scrolls(t)) out.push(`<${t.tagName.toLowerCase()}> ${t.scrollWidth}px wide, no scroll container`);
        for (const e of Array.from(document.querySelectorAll('main *'))) {
          if (e.children.length || !(e as HTMLElement).innerText?.trim()) continue;
          const r = e.getBoundingClientRect();
          if (r.width && (r.right > innerWidth + 1 || r.left < -1) && !scrolls(e)) out.push(`"${(e as HTMLElement).innerText.trim().slice(0, 30)}" off screen (${Math.round(r.left)}–${Math.round(r.right)})`);
        }
        return out;
      });
      for (const w of wide) report.push(`${p}: ${w}`);
      const tables = await page.locator('main table').count();
      if (tables) evidence(`${p}: ${tables} table(s)`);
    }
    expect([...new Set(report)], 'content wider than a 360 px screen').toEqual([]);
  });

  test(...tc('TC-BS-11-008', '360 px phone: each required field and the submit button scrolled to the centre and the bottom edge; centre point and corners hit-tested against the chat launcher and sticky header'), async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: env.BASE_URL, viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    const report: string[] = [];
    try {
      for (const p of ['/donate', '/contact']) {
        await page.goto(p); await ready(page); await instantScroll(page);
        const launcher = await new ChatWidget(page).launcher.boundingBox();
        evidence(`${p}: chat launcher at ${JSON.stringify(launcher)}`);
        for (const block of ['center', 'end'] as const) {
          const hits = await page.locator('main :is(input[required], select[required], textarea[required], button[type=submit])').evaluateAll((els, b) => els
            .filter(e => (e as HTMLElement).offsetParent !== null)
            .map(e => {
              e.scrollIntoView({ block: b });
              const r = e.getBoundingClientRect();
              const covered = [[0.5, 0.5], [0.05, 0.15], [0.95, 0.15], [0.05, 0.85], [0.95, 0.85]].map(([x, y]) => {
                const h = document.elementFromPoint(r.left + r.width * x, r.top + r.height * y);
                const own = !!h && (h === e || e.contains(h) || Array.from((e as HTMLInputElement).labels || []).some(l => l.contains(h)));
                return own ? '' : ((h?.closest('button, header') as HTMLElement | null)?.getAttribute('aria-label') || h?.closest('header')?.tagName || h?.tagName || '?');
              });
              return { name: (e as HTMLInputElement).name || (e as HTMLElement).innerText.trim(), covered };
            }), block);
          for (const h of hits) {
            const n = h.covered.filter(Boolean).length;
            if (h.covered[0] || n >= 3) report.push(`${p} (${block}): "${h.name}" covered by ${[...new Set(h.covered.filter(Boolean))].join(', ')} (${n}/5 points${h.covered[0] ? ', incl. centre' : ''})`);
            else if (n) evidence(`${p} (${block}): "${h.name}" corner touched by ${h.covered.filter(Boolean)[0]}`);
          }
        }
      }
    } finally { await ctx.close(); }
    expect(report, 'Pay/Send buttons or required fields covered by floating elements').toEqual([]);
  });
});

/* ---------- 2026-12-09: error / status announcements, accessibility-tree proxy, phone engines ---------- */

/** Holds every same-origin POST (server actions) until the test ends, then aborts it: nothing reaches the server. */
async function holdPosts(page: Page): Promise<{ count: () => number; release: () => Promise<void> }> {
  const held: Array<() => Promise<void>> = [];
  await page.route('**/*', route => {
    const r = route.request();
    if (r.method() === 'POST' && new URL(r.url()).origin === new URL(env.BASE_URL).origin) { held.push(() => route.abort().catch(() => undefined)); return; }
    return route.continue();
  });
  return { count: () => held.length, release: async () => { for (const h of held.splice(0)) await h(); await page.unrouteAll({ behavior: 'ignoreErrors' }); } };
}
/** Error semantics of every invalid field in the first main form, plus the live regions and the focused element. */
async function errorSemantics(page: Page) {
  return page.evaluate(() => {
    const fields = Array.from(document.querySelectorAll<HTMLInputElement>('main form input:not([type=hidden]), main form textarea, main form select'))
      .filter(f => f.getAttribute('aria-invalid') === 'true' || !f.checkValidity());
    const a = document.activeElement as HTMLInputElement | null;
    return {
      fields: fields.map(f => {
        const ids = (f.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
        const msg = ids.map(id => document.getElementById(id)?.textContent?.trim() || '').join(' ').trim();
        const live = ids.some(id => !!document.getElementById(id)?.closest('[role=alert], [aria-live]'));
        return { name: f.name, ariaInvalid: f.getAttribute('aria-invalid'), msg, live, native: f.validationMessage };
      }),
      firstInvalid: fields[0]?.name ?? '',
      focused: a?.name || a?.tagName || '',
    };
  });
}

test.describe('BS-10 Error and status announcements (automated proxies, nothing submitted)', () => {
  test(...tc('TC-BS-10-001', 'empty submit on /contact and /donate (POSTs held and aborted): aria-invalid, aria-describedby message, role=alert/live region, focus on the first invalid field; NVDA listening stays manual'), async ({ page }) => {
    const report: string[] = [];
    for (const [path, submit] of [['/contact', /send message/i], ['/donate', /pay with stripe/i]] as const) {
      await page.goto(path); await ready(page);
      const hold = await holdPosts(page);
      await page.getByRole('button', { name: submit }).click();
      await page.waitForTimeout(1200);
      const s = await errorSemantics(page);
      await hold.release();
      evidence(`${path}: focus on "${s.focused}" (first invalid "${s.firstInvalid}"); ${s.fields.map(f => `${f.name}: aria-invalid=${f.ariaInvalid} msg="${f.msg || `(native) ${f.native}`}" live=${f.live}`).join('; ')}`);
      expect(s.fields.length, `${path}: required fields flagged`).toBeGreaterThan(0);
      for (const f of s.fields) {
        if (f.ariaInvalid !== 'true') report.push(`${path} ${f.name}: no aria-invalid="true"`);
        if (!f.msg) report.push(`${path} ${f.name}: no aria-describedby error text (only the browser bubble "${f.native}")`);
        else if (!f.live) report.push(`${path} ${f.name}: error text not in a role=alert / live region`);
      }
      if (s.focused !== s.firstInvalid) report.push(`${path}: focus on "${s.focused}", not the first invalid field "${s.firstInvalid}"`);
    }
    expect.soft(report, 'error identification gaps (3.3.1 / 3.3.3)').toEqual([]);
  });

  test(...tc('TC-BS-10-002', '/contact Send and /donate Pay with valid input; the POST is held (never sent) while the pending text is read; real announcement stays manual'), async ({ page }) => {
    const report: string[] = [];
    const cases = [
      { path: '/contact', button: /send message/i, fill: async () => {
        await page.locator('main form [name="name"]').fill('QA a11y status probe');
        await page.locator('main form [name="email"]').fill('qa-status-probe@example.com');
        await page.locator('main form [name="message"]').fill('QA status announcement probe (never sent).');
      } },
      { path: '/donate', button: /pay with stripe/i, fill: async () => {
        await page.locator('main input[type="number"]').first().fill('5');
        await page.locator('input[name="fullName"]').fill('QA a11y status probe');
        await page.locator('input[name="email"]').fill('qa-status-probe@example.com');
      } },
    ];
    for (const c of cases) {
      await page.goto(c.path); await ready(page);
      await c.fill();
      const hold = await holdPosts(page);
      const btn = page.getByRole('button', { name: c.button });
      await btn.click();
      await expect.poll(() => hold.count(), { timeout: 10_000 }).toBeGreaterThan(0);
      await page.waitForTimeout(500);
      const s = await page.evaluate(() => {
        const live = Array.from(document.querySelectorAll('[role=status], [role=alert], [aria-live]:not([aria-live=off])')).map(e => (e.textContent || '').trim()).filter(Boolean);
        const b = Array.from(document.querySelectorAll<HTMLButtonElement>('main form button[type=submit]')).pop();
        const act = document.activeElement as HTMLElement | null;
        return { live, button: b?.innerText.trim() ?? '', busy: b?.getAttribute('aria-busy') ?? b?.closest('form')?.getAttribute('aria-busy') ?? '', disabled: !!b?.disabled,
          focused: !act || act === document.body ? '<body> (focus lost)' : `${act.tagName} "${(act.innerText || act.getAttribute('aria-label') || '').trim().slice(0, 30)}"` };
      });
      await hold.release();
      evidence(`${c.path}: button "${s.button}" (disabled ${s.disabled}, aria-busy "${s.busy}"); live regions [${s.live.join(' | ').slice(0, 160)}]; focus "${s.focused}"`);
      expect(s.button, `${c.path}: pending text shown`).toMatch(/sending|redirecting|processing|opening|…|\.\.\./i);
      if (s.focused.startsWith('<body>')) report.push(`${c.path}: focus lost to <body> when the button is disabled (the pending text is not read out)`);
      if (!s.live.some(t => /sending|redirecting|processing|opening/i.test(t)) && !s.busy) report.push(`${c.path}: "${s.button}" is only a button label change (no role=status/aria-live region, no aria-busy)`);
    }
    expect.soft(report, 'status messages programmatically announced (4.1.3)').toEqual([]);
  });

  test(...tc('TC-BS-10-012', 'accessibility-tree proxy (aria snapshot): home → donate → contact → sponsor list → chat open; every link/button named, one h1, no ambiguous link text; NVDA/VoiceOver pass stays manual'), async ({ page }) => {
    const report: string[] = [];
    const AMBIGUOUS = /^(click here|here|read more|learn more|more|link|button)$/i;
    for (const path of ['/', '/donate', '/contact', '/sponsor-a-child']) {
      await page.goto(path); await ready(page);
      const tree = await page.locator('body').ariaSnapshot();
      const unnamed = tree.split('\n').filter(l => /^\s*- (link|button|textbox|combobox|checkbox|radio)\s*(\[|:|$)/.test(l));
      const h1 = (tree.match(/^\s*- heading .*\[level=1\]/gm) || []).length;
      const links = await page.locator('a[href]:visible').evaluateAll(as => as.map(a => ({ name: ((a.getAttribute('aria-label') || (a as HTMLElement).innerText || '').trim()), href: a.getAttribute('href') || '' })));
      const byName = new Map<string, Set<string>>();
      for (const l of links) if (AMBIGUOUS.test(l.name)) byName.set(l.name.toLowerCase(), (byName.get(l.name.toLowerCase()) ?? new Set()).add(l.href));
      for (const u of unnamed) report.push(`${path}: unnamed ${u.trim()}`);
      if (h1 !== 1) report.push(`${path}: ${h1} level-1 headings`);
      for (const [n, hrefs] of byName) if (hrefs.size > 1) report.push(`${path}: "${n}" links to ${hrefs.size} different places`);
      evidence(`${path}: ${tree.split('\n').length} tree lines, ${unnamed.length} unnamed controls, ${h1} h1`);
    }
    await page.goto('/'); await ready(page);
    const chat = new ChatWidget(page);
    await chat.launcher.focus(); await page.keyboard.press('Enter');
    await expect(chat.input).toBeVisible();
    const chatTree = await chat.panel.locator('xpath=..').ariaSnapshot();
    evidence(`chat panel: ${chatTree.replace(/\s+/g, ' ').slice(0, 200)}`);
    if (!/textbox "[^"]+"/.test(chatTree)) report.push('chat: message box has no accessible name');
    if (!/button "Send"/i.test(chatTree)) report.push('chat: Send button not named');
    expect(report, 'accessibility-tree problems').toEqual([]);
  });
});

test.describe('BS-11 Phone engines (WebKit iPhone + Chromium Android emulation, nothing submitted)', () => {
  test(...tc('TC-BS-11-006', 'WebKit iPhone 13 and Chromium Pixel 7 emulation: home, menu, donate up to Pay (not clicked), contact (not sent), sponsor list, chat opened (no message), a policy page; inputs ≥ 16 px, no sideways scroll; real devices stay manual'), async () => {
    test.setTimeout(240_000);
    const { webkit, chromium, devices } = await import('@playwright/test');
    const report: string[] = [];
    for (const [label, engine, device] of [['iPhone 13 / WebKit', webkit, devices['iPhone 13']], ['Pixel 7 / Chromium', chromium, devices['Pixel 7']]] as const) {
      const browser = await engine.launch();
      try {
        const ctx = await browser.newContext({ ...device, baseURL: env.BASE_URL });
        const page = await ctx.newPage();
        for (const path of ['/', '/donate', '/contact', '/sponsor-a-child', `/policies/${POLICY_SLUGS[0]}`]) {
          const res = await page.goto(path); await ready(page);
          if ((res?.status() ?? 0) >= 400) report.push(`${label} ${path}: HTTP ${res?.status()}`);
          const over = await horizontalOverflow(page);
          if (over > 1) report.push(`${label} ${path}: ${over}px sideways scroll`);
          const small = await page.locator('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea, select').evaluateAll(es => es
            .filter(e => (e as HTMLElement).offsetParent !== null)
            .map(e => ({ n: (e as HTMLInputElement).name || (e as HTMLInputElement).placeholder || e.tagName, px: parseFloat(getComputedStyle(e).fontSize) }))
            .filter(x => x.px < 16));
          // iOS Safari zooms into a focused field under 16 px; Android Chrome does not, so there it is evidence only.
          if (engine === webkit) for (const s of small) report.push(`${label} ${path}: "${s.n}" ${s.px}px (< 16 px zooms on focus in iOS Safari)`);
          else if (small.length) evidence(`${label} ${path}: ${small.length} fields under 16 px (${small[0].px}px)`);
        }
        await page.goto('/'); await ready(page);
        const header = new SiteHeader(page);
        await header.menuToggle.tap();
        await page.waitForTimeout(800);
        const navLinks = await page.locator('header a[href]:visible, [role=dialog] a[href]:visible, nav a[href]:visible').count();
        if (navLinks < 4) report.push(`${label}: menu opened with ${navLinks} visible links`);
        await page.goto('/donate'); await ready(page);
        await page.locator('main input[type="number"]').first().fill('5');
        await page.locator('input[name="fullName"]').fill('QA phone smoke');
        await page.locator('input[name="email"]').fill('qa-phone-smoke@example.com');
        const pay = page.getByRole('button', { name: /pay with stripe/i });
        await pay.scrollIntoViewIfNeeded();
        if (!(await pay.isVisible()) || !(await pay.isEnabled())) report.push(`${label}: Pay button not usable`);
        await page.goto('/'); await ready(page);
        const chat = new ChatWidget(page);
        await chat.launcher.tap();
        if (!(await chat.input.isVisible({ timeout: 10_000 }).catch(() => false))) report.push(`${label}: chat did not open`);
        else {
          const box = await chat.input.boundingBox(); const vp = page.viewportSize()!;
          if (!box || box.x < 0 || box.x + box.width > vp.width + 1) report.push(`${label}: chat input off screen ${JSON.stringify(box)}`);
        }
        evidence(`${label}: checked ${device.viewport.width}×${device.viewport.height}, menu links ${navLinks}`);
        await ctx.close();
      } finally { await browser.close(); }
    }
    expect(report, 'phone-engine problems').toEqual([]);
  });
});


import type { Page } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { DonorLoginPage } from '../../src/pages/donor/DonorPages';
import { failIf } from '../../src/utils/blocked';

/**
 * Gaps found by the external Website Audit and Production-Readiness Report (2026-12-25), read-only cases only.
 * Project `audit` (QA_AUDIT=1), run by .github/workflows/qa-audit-gaps.yml on every push to main.
 * Stripe is live (production) since 2026-12-26: nothing here clicks Pay or opens Checkout. The payment cases of the audit
 * are manual (docs/qa/09-stripe-manual-tests.md).
 */
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });
const mainText = async (page: Page) => (await page.locator('main').innerText()).replace(/\s+/g, ' ');
async function textOf(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
  return mainText(page);
}

test.describe('Audit gaps: public site (no checkout)', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test(...tc('TC-BS-01-022'), async ({ page }) => {
    const found: string[] = [];
    for (const path of ['/', '/about', '/zakat', '/sponsor-a-child', '/transparency', '/financial-reports', '/contact', '/donate']) {
      const text = await textOf(page, path);
      for (const m of text.matchAll(/\b([A-Za-z]{2,})\s+\1\b/gi)) found.push(`${path}: "${m[0]}"`);
    }
    evidence(found.length ? found.join('; ') : 'no doubled words');
    expect(found, 'doubled words').toEqual([]);
  });

  test(...tc('TC-BS-02-011'), async ({ page }) => {
    const text = await textOf(page, '/');
    evidence(text.match(/.{0,50}generosity ha(s|ve) helped.{0,20}/i)?.[0] ?? 'phrase not found');
    expect(text).not.toMatch(/generosity have helped/i);
  });

  test(...tc('TC-BS-02-012', 'reads the counters right after they scroll into view, then again 5 s later'), async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
    const read = async () => (await mainText(page)).match(/(\d+)%\s*of Zakat.*?(\d+)\s*Countries served.*?(\d+)\s*Charitable funds/i)?.slice(1, 4).join(' / ') ?? '';
    await page.getByText(/Countries served/i).first().scrollIntoViewIfNeeded();
    const atOnce = await read();
    await page.waitForTimeout(5_000);
    const settled = await read();
    evidence(`reduced motion: at once "${atOnce}", after 5 s "${settled}" (% Zakat / countries / funds)`);
    expect(settled, 'counters found').not.toBe('');
    expect(atOnce, 'final values at once, no count-up').toBe(settled);
  });

  test(...tc('TC-BS-02-013'), async ({ page }) => {
    await page.goto('/');
    const block = await page.evaluate(() => {
      const labels = [/of Zakat/i, /Countries served/i, /Charitable funds/i];
      let el = [...document.querySelectorAll('main *')].find(e => /Countries served/i.test(e.textContent || '') && !e.children.length) as HTMLElement | undefined;
      while (el && !labels.every(l => l.test(el!.innerText))) el = el.parentElement ?? undefined;
      if (!el) return null;
      return { text: el.innerText.replace(/\s+/g, ' '), links: el.querySelectorAll('a[href]').length };
    });
    evidence(block ? `counter block: "${block.text.slice(0, 200)}", ${block.links} link(s)` : 'counter block not found');
    expect(block, 'impact counters found').not.toBeNull();
    const dated = /as of|updated|reporting period|\b(19|20)\d{2}\b/i.test(block!.text) || block!.links > 0;
    expect(dated, 'each impact figure carries a date, period or evidence link').toBe(true);
  });

  test(...tc('TC-BS-03-024'), async ({ page }) => {
    const text = await textOf(page, '/sponsor-a-child');
    evidence(text.match(/.{0,30}monthly, quarter\w* or annual.{0,20}/i)?.[0] ?? 'phrase not found');
    expect(text).not.toMatch(/monthly, quarter or annual/i);
  });

  test(...tc('TC-BS-03-025'), async ({ page }) => {
    const text = await textOf(page, '/about');
    const leaders = text.match(/.{0,40}\b(board of directors|board members?|leadership|officers?|president|chair(man|person|woman)?|executive director|founders?|trustees?)\b.{0,40}/i)?.[0];
    const legal = text.match(/.{0,40}\b(incorporated|registered|nonprofit corporation|non-profit corporation|EIN)\b.{0,40}/i)?.[0];
    evidence(`leadership: ${leaders ?? 'none'}; legal registration: ${legal ?? 'none'}`);
    expect.soft(legal, 'legal name and registered state stated').toBeTruthy();
    expect(leaders, 'governing leadership named').toBeTruthy();
  });

  test(...tc('TC-BS-03-026'), async ({ page }) => {
    const text = await textOf(page, '/financial-reports');
    const status = text.match(/.{0,60}\b(as of|founded|established|fiscal year|schedule|expected|due|first (annual )?report)\b.{0,60}/i)?.[0];
    evidence(`status/schedule text: ${status ?? 'none'}`);
    expect(status && /\b(19|20)\d{2}\b/.test(status) ? status : null, 'a dated status statement and publishing schedule').toBeTruthy();
  });

  test(...tc('TC-BS-04-021'), async ({ page }) => {
    const text = await textOf(page, '/contact');
    const address = text.match(/\b(p\.?\s?o\.?\s?box\s*\d+|\d+\s+[\w .]+\b(street|st|avenue|ave|road|rd|boulevard|blvd|drive|dr|lane|ln|way|suite|ste)\b)[^|]{0,60}?\b[A-Z]{2}\s+\d{5}(-\d{4})?\b/i)?.[0];
    const phone = text.match(/\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/)?.[0];
    const supportRoute = /donor support/i.test(text);
    evidence(`address: ${address ?? 'none'}; phone: ${phone ?? 'none'}; "donor support" named: ${supportRoute}`);
    expect.soft(address, 'mailing address').toBeTruthy();
    expect(Boolean(address) && (Boolean(phone) || supportRoute), 'mailing address and a donor-support phone or route').toBe(true);
  });

  test(...tc('TC-BS-05-065', 'checks validity the way Pay would; never submits'), async ({ donate }) => {
    await donate.open();
    await donate.otherAmount.fill('12.34');
    const v = await donate.otherAmount.evaluate(e => { const i = e as HTMLInputElement; return { ok: i.checkValidity(), step: i.step, msg: i.validationMessage }; });
    evidence(`12.34: valid ${v.ok}, step "${v.step || '(none = 1)'}"${v.msg ? `, browser says "${v.msg}"` : ''}; summary ${(await donate.summaryText()).match(/Total \S+/)?.[0]}`);
    await expect(donate.summary).toContainText('$12.34');
    expect(v.ok, '12.34 is a valid amount (no stepMismatch)').toBe(true);
  });

  test(...tc('TC-BS-05-066', 'Monthly, Quarterly and Annual at $25; reads the form only, never pays'), async ({ donate, page }) => {
    await donate.open();
    const form = page.locator('form', { has: donate.pay });
    const missing: string[] = [];
    for (const [freq, unit] of [['Monthly', 'month'], ['Quarterly', 'quarter|3 months'], ['Annual', 'year']] as const) {
      await donate.frequency(freq).click();
      await donate.otherAmount.fill('25');
      const text = (await form.innerText()).replace(/\s+/g, ' ');
      const checks = {
        'amount per interval': new RegExp(`\\$25(\\.00)?\\s*(/|per|each|every|a)\\s*(${unit})`, 'i').test(text),
        'repeats until cancelled': /until (you )?cancel/i.test(text),
        'how to cancel': /cancel (any ?time|online|from|in|by|through)|donor portal/i.test(text),
        'link to the recurring & refund policy': (await form.locator('a[href*="refund"], a[href*="recurring"]').count()) > 0,
      };
      const absent = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
      if (absent.length) missing.push(`${freq}: ${absent.join(', ')}`);
    }
    evidence(missing.length ? `missing before Pay: ${missing.join(' · ')}` : 'all recurring terms shown for every interval');
    expect(missing, 'recurring terms shown before checkout').toEqual([]);
  });

  test(...tc('TC-BS-05-067', 'FormData of the donate form, never submitted'), async ({ donate, page }) => {
    await donate.open();
    await donate.selectCause('Zakat');
    const causes = await page.locator('form', { has: donate.pay }).evaluate(f => new FormData(f as HTMLFormElement).getAll('cause').map(String));
    evidence(`cause values the form would send: ${JSON.stringify(causes)}`);
    expect(causes, 'exactly one cause value, the selected fund').toHaveLength(1);
    expect(causes[0]).toMatch(/zakat/i);
  });
});

test.describe('Audit gaps: donor receipts (QA donor, read-only)', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  // Own sign-in (correct password only): the audit project has no setup dependency, so an org or admin sign-in problem never blocks it.
  test(...tc('TC-DP-07-016', 'receipt of the QA donor\'s paid baseline gift'), async ({ page }) => {
    const password = env.opt('DONOR_PASSWORD');
    failIf(!password, 'Blocked: DONOR_PASSWORD not set');
    const login = new DonorLoginPage(page);
    await login.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await login.signIn(env.DONOR_EMAIL, password!);
    const signedIn = await page.waitForURL(u => !u.pathname.startsWith('/portal/login'), { timeout: 30_000 }).then(() => true, () => false);
    failIf(!signedIn, 'Blocked: QA donor could not sign in');
    let href: string | null = null;
    for (let n = 1; n <= 10 && !href; n++) {
      await page.goto(`/portal/donations?page=${n}`);
      expect(new URL(page.url()).pathname, 'stays in the portal (session valid)').toBe('/portal/donations');
      const row = page.locator('main tbody tr', { hasText: 'Paid' }).first();
      if (await row.count()) href = await row.getByRole('link', { name: 'Download' }).getAttribute('href');
      else if (!(await page.locator('main').getByRole('link', { name: 'Next' }).count())) break;
    }
    failIf(!href, 'No paid gift on the QA donor (baseline DN-42362 / DN-71642 expected)');
    await page.goto(href!.replace(/\/download$/, ''));
    const text = await mainText(page);
    const goods = text.match(/.{0,30}goods (or|and) services.{0,60}/i)?.[0];
    evidence(`receipt ${text.match(/RC-DN-\w+/)?.[0] ?? '(no RC id)'}; goods/services statement: ${goods ?? 'none'}`);
    expect(text, 'foundation name').toMatch(/Barakah Foundation/i);
    expect(text, 'unique receipt ID').toMatch(/RC-DN-\w+/);
    expect(goods, 'goods-or-services statement').toBeTruthy();
  });
});

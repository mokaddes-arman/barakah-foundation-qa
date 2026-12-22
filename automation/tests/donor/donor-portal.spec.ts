import { readFileSync } from 'fs';
import { inflateSync } from 'zlib';
import { devices, webkit } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE, DONOR_STATE } from '../../src/config/paths';
import { formatAxe, seriousViolations } from '../../src/utils/a11y';
import { horizontalOverflow, overflowSweep } from '../../src/utils/layout';
import { clippedText, smallTargets, tabWalk, TEXT_SPACING_CSS } from '../../src/utils/keyboard';
import { failIf } from '../../src/utils/blocked';

/**
 * DAILY, signed-in donor portal, READ-ONLY (project donor-portal, state DONOR_STATE from the setup project).
 * Runs as the verified QA donor D-35390 (owner verified it 2026-12-08). Its baseline data is kept on purpose:
 * DN-42362 ($1 Zakat, paid → Enhanced Impact Access), DN-71642 ($1 monthly Education, cancel scheduled, ends
 * 2027-01-08), ~24 old Pending gifts and 8 inactive sponsorship records from unpaid checkouts (NOTES Section 7).
 * Nothing is submitted here. The donor email/password are never written to evidence.
 */
const PAGES = ['/portal', '/portal/donations', '/portal/sponsorships', '/portal/recurring', '/portal/documents', '/portal/support', '/portal/account', '/portal/impact'];
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description: mask(description) });
const mask = (s: string) => s.split(env.DONOR_EMAIL).join('<DONOR_EMAIL>');
const money = (s?: string) => Number((s || '').replace(/[$,]/g, '')) || 0;
const mainText = async (page: Page) => (await page.locator('main').innerText()).replace(/\s+/g, ' ');

test.beforeEach(async ({ context }) => {
  const signedIn = (await context.cookies()).some(c => c.name.includes('session_token'));
  failIf(!signedIn, 'Blocked: QA donor not signed in (setup could not sign in; see the setup evidence)');
});

async function open(page: Page, path: string) {
  const r = await page.goto(path);
  await page.waitForLoadState('load');
  expect(new URL(page.url()).pathname, `${path} stays in the portal (session valid)`).toBe(path.split('?')[0]);
  return r;
}
/**
 * Opens the donations page that holds a paid gift and returns its row. The QA donor's two paid baseline gifts
 * (DN-42362, DN-71642) are not on page 1 once newer refunded/pending gifts exist (2026-12-10: page 2).
 */
async function paidRow(page: Page) {
  for (let n = 1; n <= 10; n++) {
    await open(page, `/portal/donations?page=${n}`);
    const row = page.locator('main tbody tr', { hasText: 'Paid' }).first();
    if (await row.count()) return row;
    if (!(await page.locator('main').getByRole('link', { name: 'Next' }).count())) break;
  }
  throw new Error('no Paid gift in the QA donor\'s donations (baseline DN-42362 / DN-71642 expected)');
}
/** Every row of the donations table across all pages: [date, amount, fund, method, status]. */
async function allDonations(page: Page): Promise<string[][]> {
  const rows: string[][] = [];
  for (let p = 1; p <= 20; p++) {
    await open(page, `/portal/donations?page=${p}`);
    const pageRows = await page.locator('main tbody tr').evaluateAll(trs => trs.map(tr => [...tr.querySelectorAll('td')].map(td => (td as HTMLElement).innerText.trim())));
    rows.push(...pageRows);
    const pager = (await mainText(page)).match(/Page (\d+) of (\d+)/);
    if (!pager || pager[1] === pager[2]) break;
  }
  return rows;
}
async function adminCtx(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  return { ctx, page: await ctx.newPage() };
}

test.describe('DP-05 Portal shell (signed in)', () => {
  test(...tc('TC-DP-05-001'), async ({ page }) => {
    await open(page, '/portal');
    const links = await page.locator('header a').evaluateAll(as => as.map(a => `${(a as HTMLElement).innerText.trim()}|${a.getAttribute('href')}`));
    const nav = links.filter(l => /^(HOME|OVERVIEW|DONATIONS|SPONSORSHIPS|RECURRING|DOCUMENTS|SUPPORT|ACCOUNT)\b/i.test(l)).map(l => l.split('|')[0].replace(/\s*\d+$/, '').toUpperCase());
    expect(nav).toEqual(['HOME', 'OVERVIEW', 'DONATIONS', 'SPONSORSHIPS', 'RECURRING', 'DOCUMENTS', 'SUPPORT', 'ACCOUNT']);
    await expect(page.locator('header').getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expect(page.locator('header').getByRole('button', { name: /notification/i })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Skip to content' })).toHaveAttribute('href', '#main-content');
  });

  test(...tc('TC-DP-05-003'), async ({ page }) => {
    for (const p of PAGES) {
      const r = await open(page, p);
      expect(r?.status(), p).toBe(200);
      await expect(page.locator('main h1').first(), `${p} has a heading`).toBeVisible();
      expect(await page.title(), `${p} title`).toMatch(/Donor Portal \| Barakah Foundation USA$/);
    }
  });

  test(...tc('TC-DP-05-009'), async ({ page }) => {
    await open(page, '/portal');
    const banner = await mainText(page);
    expect(banner).toMatch(/WELCOME BACK [A-Z][\w-]* [A-Z]\./);
    const chip = banner.match(/Enhanced Impact Access — [A-Za-z ]+?(?= Impact reports)|Unlock with giving/)?.[0];
    expect(chip, 'access chip').toBeTruthy();
    evidence(`chip: ${chip}`);
    await expect(page.locator('main').getByRole('link', { name: 'Impact reports' }).first()).toHaveAttribute('href', '/portal/impact');
  });

  test(...tc('TC-DP-05-010', 'site still in Stripe test mode'), async ({ page }) => {
    for (const p of PAGES) {
      await open(page, p);
      await expect(page.getByText('Test mode — online giving is not live yet.').first(), p).toBeVisible();
    }
  });

  test(...tc('TC-DP-05-011', 'opens the panel only; Mark all read is not clicked'), async ({ page }) => {
    await open(page, '/portal');
    const bell = page.locator('header').getByRole('button', { name: /notification/i });
    await bell.click();
    const panel = page.getByText('See all in Support');
    await expect(panel).toBeVisible();
    // The unread count loads client-side (2026-12-14: read after a fixed 500 ms the label had no count yet while it later
    // showed "2 unread"). Wait until the page settles into one of the two states, then check that state.
    const none = page.getByText('No new notifications');
    await expect(async () => {
      const l = (await bell.getAttribute('aria-label')) || '';
      expect(/(\d+) unread/.test(l) || (await none.isVisible()), 'bell count or empty state rendered').toBe(true);
    }).toPass({ timeout: 15_000 });
    const label = await bell.getAttribute('aria-label');
    const unread = /(\d+) unread/.exec(label || '')?.[1];
    if (unread) await expect(page.getByText(new RegExp(`${unread} new`)).first()).toBeVisible();
    else await expect(none).toBeVisible();
    evidence(`bell: "${label}"`);
  });

  test(...tc('TC-DP-05-007', 'Escape closes the mobile menu and focus returns to the toggle'), async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await open(page, '/portal');
    const toggle = page.locator('header').getByRole('button', { name: /open menu|close menu|menu/i });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('header').getByRole('link', { name: /^DONATIONS/i })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(toggle, 'Escape closes the menu').toHaveAttribute('aria-expanded', 'false');
    expect(await toggle.evaluate(e => e === document.activeElement), 'focus back on the toggle').toBe(true);
  });
});

test.describe('DP-06 Overview', () => {
  test(...tc('TC-DP-06-002', 'tile vs the sum of this year\'s Paid rows in Donations', ['TC-DP-06-003']), async ({ page }) => {
    await open(page, '/portal');
    const text = await mainText(page);
    const tile = money(text.match(/Total giving this year (\$[\d,.]+)/)?.[1]);
    for (const m of text.matchAll(/· (Pending[^·]*?)(?= [A-Z][\w &]+ — \$| Latest)/g)) expect(m[1], 'pending gifts say they are excluded').toMatch(/not included in this year's total/);
    const year = String(new Date().getFullYear());
    const rows = await allDonations(page);
    const paid = rows.filter(r => r[0]?.includes(year) && /^Paid$/i.test(r[4] || ''));
    const sum = Math.round(paid.reduce((t, r) => t + money(r[1]), 0) * 100) / 100;
    evidence(`tile $${tile}; ${paid.length} paid rows this year = $${sum}; ${rows.length} rows in total`);
    expect(tile).toBe(sum);
  });

  test(...tc('TC-DP-06-005', 'QA donor qualifies through its paid Zakat gift DN-42362', ['TC-DP-10-008']), async ({ page }) => {
    await open(page, '/portal');
    await expect(page.getByText(/Enhanced Impact Access — Zakat donor/).first()).toBeVisible();
    await open(page, '/portal/impact');
    await expect(page.locator('main')).toContainText('This page lists records already stored for your account');
    await expect(page.locator('main')).toContainText('Your sponsorships');
  });

  test(...tc('TC-DP-06-008', 'To verify (owner rule pending, O54): no story from an inactive sponsorship'), async ({ page }) => {
    await open(page, '/portal/sponsorships');
    const inactiveIds = await page.locator('main article, main section, main li, main div').filter({ hasText: /\binactive\b/ }).filter({ hasText: /SP-[0-9A-F]{8}/ })
      .evaluateAll(els => [...new Set(els.map(e => (e as HTMLElement).innerText.match(/SP-[0-9A-F]{8}/)?.[0]).filter(Boolean))]) as string[];
    await open(page, '/portal');
    const latest = (await mainText(page)).match(/Latest sponsorship update (.*?)(?= Barakah Foundation USA is organized|$)/)?.[1] ?? '';
    const shown = latest.match(/SP-[0-9A-F]{8}/)?.[0];
    evidence(`inactive sponsorship children: ${inactiveIds.join(', ') || '-'}; latest update shows: ${shown || 'none'}`);
    expect.soft(shown && inactiveIds.includes(shown) ? shown : '', 'Overview shows an update of an inactive sponsorship (O54)').toBe('');
  });
});

test.describe('DP-07 Donations and receipts', () => {
  test(...tc('TC-DP-07-001'), async ({ page }) => {
    await open(page, '/portal/donations');
    expect(await page.locator('main thead th').allInnerTexts()).toEqual(['Date', 'Amount', 'Fund', 'Payment method', 'Status', 'Receipt']);
    const rows = await page.locator('main tbody tr').count();
    expect(rows).toBeGreaterThan(0);
    expect(rows).toBeLessThanOrEqual(10);
    await expect(page.locator('main').getByRole('link', { name: 'Give again' })).toHaveAttribute('href', '/donate');
    for (const r of await page.locator('main tbody tr').allInnerTexts()) expect(r.replace(/\s+/g, ' ')).toMatch(/^\w{3} \d{1,2}, \d{4} \$[\d,]+\.\d{2} .+ (Visa|Mastercard|Amex|Card|—)[^\n]* (Paid|Pending|Failed|Refunded|Partially refunded)/);
  });

  test(...tc('TC-DP-07-013'), async ({ page }) => {
    await open(page, '/portal/donations');
    await page.locator('select[name=fund]').selectOption({ label: 'Zakat' });
    await page.getByRole('button', { name: 'Apply' }).click();
    await page.waitForURL(/fund=[0-9a-f-]{36}/);
    const zakat = await page.locator('main tbody tr').allInnerTexts();
    expect(zakat.length, 'Zakat gifts listed').toBeGreaterThan(0);
    for (const r of zakat) expect(r).toContain('Zakat');
    await open(page, '/portal/donations?sort=amount_desc');
    const amounts = (await page.locator('main tbody tr td:nth-child(2)').allInnerTexts()).map(money);
    expect(amounts, 'amount high to low').toEqual([...amounts].sort((a, b) => b - a));
    await open(page, '/portal/donations?page=99');
    const pager = (await mainText(page)).match(/Page (\d+) of (\d+)/);
    expect(pager?.[1], 'a page past the end shows the last page').toBe(pager?.[2]);
    await open(page, '/portal/donations?q=qa-nomatch-zz');
    await expect(page.getByText('No gifts match these filters')).toBeVisible();
    await expect(page.locator('main').getByRole('link', { name: 'Clear' }).or(page.locator('main').getByRole('button', { name: 'Clear' })).first()).toBeVisible();
  });

  test(...tc('TC-DP-07-005', 'a paid gift: HTML view and PDF', ['TC-DP-10-002']), async ({ page }) => {
    const href = await (await paidRow(page)).getByRole('link', { name: 'Download' }).getAttribute('href');
    expect(href).toMatch(/^\/portal\/receipts\/[0-9a-f-]{36}\/download$/);
    const pdf = await page.request.get(href!);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()['content-type']).toContain('application/pdf');
    expect(pdf.headers()['content-disposition']).toMatch(/receipt-DN-\w+\.pdf/);
    expect(pdf.headers()['cache-control']).toMatch(/private/);
    expect(pdf.headers()['cache-control']).toMatch(/no-store/);
    await open(page, href!.replace(/\/download$/, ''));
    const text = await mainText(page);
    for (const label of ['CONTRIBUTION ACKNOWLEDGMENT', 'RECEIPT / TRANSACTION', 'CONTRIBUTION DATE', 'AMOUNT', 'DESIGNATION / FUND', 'PAYMENT METHOD', 'FREQUENCY', '501(c)(3)']) expect(text, label).toContain(label);
    expect(text).toMatch(/RC-DN-\w+/);
    await expect(page.locator('main').getByRole('link', { name: 'Download PDF' })).toHaveAttribute('href', href!);
  });

  test(...tc('TC-DP-07-014', 'O53: pending rows must not offer a receipt'), async ({ page }) => {
    await open(page, '/portal/donations');
    const pending = page.locator('main tbody tr', { hasText: 'Pending' });
    failIf(!(await pending.count()), 'No pending gift on the QA donor');
    const offered = await pending.getByRole('link', { name: 'Download' }).count();
    const href = await pending.first().getByRole('link', { name: 'Download' }).getAttribute('href').catch(() => null);
    let doc = '';
    if (href) { await open(page, href.replace(/\/download$/, '')); doc = (await mainText(page)).match(/Not issued|CONTRIBUTION ACKNOWLEDGMENT/g)?.join(', ') ?? ''; }
    evidence(`pending rows offering a receipt: ${offered}; pending receipt page shows: ${doc || '-'}`);
    expect(offered, 'receipt offered for unpaid gifts (O53)').toBe(0);
  });

  test(...tc('TC-DP-07-015', 'other donor = a QA alias gift found through the admin ledger', ['TC-DP-07-007', 'TC-DP-10-005', 'TC-DP-10-006']), async ({ page, browser }) => {
    const own = await (await paidRow(page)).getByRole('link', { name: 'Download' }).getAttribute('href');
    expect((await page.request.get(own!, { maxRedirects: 0 })).status(), 'own receipt').toBe(200);
    // Another donor's donation id: a QA automation gift (never a real donor's record).
    const a = await adminCtx(browser);
    let otherId = '';
    try {
      await a.page.goto('/admin/donations?q=QA%20Weekly'); await a.page.waitForLoadState('load');
      const link = a.page.locator('main tbody tr').filter({ hasText: /QA Weekly/ }).filter({ hasNotText: /QA Donor Test/ }).first().getByRole('link', { name: 'View' });
      otherId = ((await link.getAttribute('href').catch(() => '')) || '').split('/').pop() || '';
    } finally { await a.ctx.close(); }
    failIf(!/^[0-9a-f-]{36}$/.test(otherId), 'No QA automation gift of another donor found in the admin ledger');
    for (const p of [`/portal/receipts/${otherId}`, `/portal/receipts/${otherId}/download`]) {
      const r = await page.request.get(p, { maxRedirects: 0 });
      expect(r.status(), `${p}: another donor's receipt`).toBe(404);
      expect(await r.text(), 'no receipt data of the other donor').not.toMatch(/RC-DN-|QA Weekly/);
    }
    const anon = await browser.newContext({ storageState: { cookies: [], origins: [] }, baseURL: env.BASE_URL });
    const r = await anon.request.get(own!, { maxRedirects: 0 });
    expect(r.status(), 'signed out').toBe(307);
    expect(r.headers()['location']).toContain('/portal/login?next=');
    await anon.close();
  });

  test(...tc('TC-DP-07-012', 'real volume: the QA donor\'s ~43 gifts over 5 pages (not 200+); every page < 3 s, count, totals and statuses = the admin ledger for D-35390; a 200+ gift donor stays manual'), async ({ page, browser }) => {
    test.setTimeout(240_000);
    const rows: string[][] = []; const times: number[] = [];
    let pages = 0;
    for (let p = 1; p <= 40; p++) {
      const t0 = Date.now();
      await open(page, `/portal/donations?page=${p}`);
      await page.locator('main tbody tr').first().waitFor({ timeout: 30_000 });
      times.push(Date.now() - t0);
      rows.push(...await page.locator('main tbody tr').evaluateAll(trs => trs.map(tr => [...tr.querySelectorAll('td')].map(td => (td as HTMLElement).innerText.replace(/\s+/g, ' ').trim()))));
      const pager = (await mainText(page)).match(/Page (\d+) of (\d+)/);
      pages = Number(pager?.[2] ?? 1);
      if (!pager || pager[1] === pager[2]) break;
    }
    // Columns: Date | Amount | Fund | Payment method | Status | Receipt
    const portal = rows.filter(r => /^\$/.test(r[1] ?? ''));
    const a = await adminCtx(browser);
    const admin: string[][] = [];
    try {
      for (let p = 1; p <= 20; p++) {
        await a.page.goto(`/admin/donations?q=D-35390&page=${p}`);
        await a.page.getByText(/Showing \d|No (matching )?donations/).first().waitFor({ timeout: 30_000 });
        admin.push(...await a.page.locator('main table').first().locator('tbody tr').evaluateAll(rs => rs.map(r => [...(r as HTMLTableRowElement).cells].map(c => (c.textContent ?? '').replace(/\s+/g, ' ').trim()))
          .filter(c => /^DN-/.test(c[0] ?? ''))));
        const m = (await a.page.locator('main').innerText()).match(/Page (\d+) of (\d+)/);
        if (!m || m[1] === m[2]) break;
      }
    } finally { await a.ctx.close(); }
    const sum = (xs: string[]) => Math.round(xs.reduce((s, x) => s + money(x), 0) * 100) / 100;
    const tally = (xs: string[]) => xs.reduce<Record<string, number>>((o, x) => ({ ...o, [x]: (o[x] ?? 0) + 1 }), {});
    // Admin statuses: Pending / Refunded / Failed as such; any other (paid: "Sent", NOTES O41) is the donor's "Paid".
    const adminStatus = admin.map(c => /Pending|Refunded|Failed/i.exec(c[8] ?? '')?.[0] ?? 'Paid');
    const portalStatus = portal.map(r => r[4] ?? '');
    const slow = times.map((t, i) => [i + 1, t] as const).filter(([, t]) => t > 3000).map(([n, t]) => `page ${n}: ${t} ms`);
    evidence(`portal ${portal.length} rows on ${pages} pages (${times.join(', ')} ms), total $${sum(portal.map(r => r[1]))}, statuses ${JSON.stringify(tally(portalStatus))}; admin ledger D-35390 ${admin.length} rows, total $${sum(admin.map(c => c[2]))}, statuses ${JSON.stringify(tally(adminStatus))}`);
    expect(pages, 'paginated').toBeGreaterThan(1);
    expect(portal.length, 'gift count = admin ledger').toBe(admin.length);
    expect(sum(portal.map(r => r[1])), 'total = admin ledger').toBeCloseTo(sum(admin.map(c => c[2])), 2);
    expect(tally(portalStatus), 'status counts = admin ledger').toEqual(tally(adminStatus));
    expect.soft(slow, 'each page < 3 s').toEqual([]);
  });
});

test.describe('DP-08 / DP-09 / DP-10 Sponsorships, recurring, documents', () => {
  test(...tc('TC-DP-08-001'), async ({ page }) => {
    await open(page, '/portal/sponsorships');
    const text = await mainText(page);
    expect(text).toContain('Full legal name, exact address, school address, guardian information, and other confidential details are not shown here');
    expect(text).toMatch(/Sponsorship number SPS-[0-9A-F]{8} Monthly amount \$[\d,.]+ Frequency \w+ Sponsorship since/);
    expect(text, 'no private beneficiary data').not.toMatch(/date of birth|guardian name|legal name:/i);
  });

  test(...tc('TC-DP-08-007', 'QA donor holds inactive sponsorship records: each card is labelled inactive and shows no story, update, SP-ID or location (O54/O55)'), async ({ page }) => {
    await open(page, '/portal/sponsorships');
    // Card = the largest element inside main whose text holds exactly one sponsorship number (the markup is not
    // always article/li: the 2026-12-14 CI run found 0 cards with that selector while 20 cards were on the page).
    const cards = await page.locator('main').evaluate(main => {
      const re = /SPS-[0-9A-F]{8}/g;
      const ids = (e: Element) => new Set((e as HTMLElement).innerText.match(re) || []);
      const out: string[] = [];
      const walk = (e: Element) => {
        const n = ids(e).size;
        if (n === 1) { out.push((e as HTMLElement).innerText.replace(/\s+/g, ' ')); return; }
        if (n > 1) Array.from(e.children).forEach(walk);
      };
      walk(main);
      return out;
    });
    failIf(cards.length === 0, 'No sponsorship cards on the QA donor right now');
    const inactive = cards.filter(c => /\binactive\b/i.test(c));
    evidence(`${cards.length} sponsorship cards, ${inactive.length} inactive`);
    expect(inactive.length, 'QA donor has inactive sponsorship records (unpaid checkouts)').toBeGreaterThan(0);
    for (const c of cards) {
      expect(c, 'a card is either inactive or active, never both/neither').toMatch(/\b(inactive|active)\b/i);
    }
    const leaks = inactive.filter(c => /SP-[0-9A-F]{8}|Approved update|\bstory\b/i.test(c) && !/will appear once approved/i.test(c));
    expect.soft(leaks.map(c => c.slice(0, 140)), 'inactive sponsorship still shows the child content (O54)').toEqual([]);
  });

  test(...tc('TC-DP-09-001', 'DN-71642 monthly gift: cancel scheduled until 2027-01-08, then the empty state'), async ({ page }) => {
    await open(page, '/portal/recurring');
    const text = await mainText(page);
    expect(text).toContain("Changes here update the gift's Stripe subscription.");
    if (/No recurring gifts/.test(text)) { evidence('no recurring gifts (the QA subscription has ended)'); return; }
    expect(text).toMatch(/\$[\d,.]+ \/ (monthly|quarterly|annual)/i);
    expect(text).toMatch(/Status: \S+/);
    evidence(text.match(/[^.]*Status: [^·]+(· [A-Z][a-z]+ [^$]*?\d{4})?/)?.[0] ?? '');
  });

  test(...tc('TC-DP-09-011', 'O56: placeholder controls and raw status'), async ({ page }) => {
    await open(page, '/portal/recurring');
    failIf(/No recurring gifts/.test(await mainText(page)), 'No recurring gift on the QA donor');
    const placeholders = await page.locator('main button[disabled][title]').evaluateAll(bs => bs.map(b => `${(b as HTMLElement).innerText.trim()}: ${b.getAttribute('title')}`).filter(t => /not defined|when payment processor/i.test(t)));
    const text = await mainText(page);
    evidence(`placeholder buttons: ${placeholders.join(' / ') || '-'}; raw status: ${text.match(/Status: [a-z_]+/)?.[0]}`);
    expect.soft(placeholders, 'always-disabled controls with developer tooltips').toEqual([]);
    expect.soft(text, 'raw status value').not.toMatch(/Status: \w+_\w+/);
    expect.soft(text, 'fund named twice').not.toMatch(/(\b[\w &]+) — \1 — \$/);
  });

  test(...tc('TC-DP-10-003', 'summary = listed receipts = Overview tile for the current year', ['TC-DP-10-001']), async ({ page }) => {
    await open(page, '/portal/documents');
    const text = await mainText(page);
    const year = String(new Date().getFullYear());
    const m = text.match(new RegExp(`${year} Annual Contribution Summary (\\d+) gifts? · (\\$[\\d,.]+)`));
    expect(m, 'annual summary line').toBeTruthy();
    const receipts = [...text.matchAll(/Receipt — RC-DN-\w+ \((\$[\d,.]+), [A-Z][a-z]{2} \d{1,2}, (\d{4}),/g)].filter(r => r[2] === year);
    expect(receipts.length, 'receipts listed = gifts in the summary').toBe(Number(m![1]));
    const sum = Math.round(receipts.reduce((t, r) => t + money(r[1]), 0) * 100) / 100;
    expect(sum, 'summary total = listed receipts').toBe(money(m![2]));
    expect(text, 'documents say they cover completed gifts').toContain('receipts for your completed gifts');
    await open(page, '/portal');
    expect(money((await mainText(page)).match(/Total giving this year (\$[\d,.]+)/)?.[1]), 'Overview tile').toBe(money(m![2]));
    evidence(`${m![0]}; ${receipts.length} receipts`);
  });
});

test.describe('DP-12 Account and session', () => {
  test(...tc('TC-DP-12-001', 'read-only check', ['TC-DP-12-003', 'TC-DP-12-005']), async ({ page }) => {
    await open(page, '/portal/account');
    await expect(page.locator('input[name=fullName]')).toHaveAttribute('required', '');
    expect((await page.locator('input[name=fullName]').inputValue()).length).toBeGreaterThan(0);
    const email = page.locator('main input[disabled]').first();
    expect(await email.inputValue(), 'sign-in email shown').toBe(env.DONOR_EMAIL);
    await expect(page.getByText('Sign-in email cannot be changed here.')).toBeVisible();
    for (const n of ['phone', 'mailingAddress']) await expect(page.locator(`[name=${n}]`)).toBeVisible();
    expect(await page.locator('main [name*="anonymous" i]').count(), 'no account-level anonymous preference (chosen per gift)').toBe(0);
  });

  test(...tc('TC-DP-12-008'), async ({ page }) => {
    await open(page, '/portal');
    const banner = (await mainText(page)).match(/Enhanced Impact Access — ([A-Za-z ]+?)(?= Impact reports)/)?.[1]?.trim();
    await open(page, '/portal/account');
    const text = await mainText(page);
    expect(text).toMatch(/Donor ID D-\d+/);
    const access = text.match(/Impact access (Standard|Enhanced(?: [A-Za-z ]+?)?)(?= View sponsorships| Unlock with giving| Donations)/)?.[1];
    expect(access, 'impact access on the profile card').toBeTruthy();
    if (banner) expect(access).toContain(banner); else expect(access).toBe('Standard');
    for (const l of ['Donations', 'Documents']) await expect(page.locator('main').getByRole('link', { name: l, exact: true })).toBeVisible();
    evidence(`banner: ${banner || 'standard'}; card: ${access}`);
  });

  test(...tc('TC-DP-03-016', 'plus the 7-day lifetime'), async ({ page, context }) => {
    await open(page, '/portal');
    const c = (await context.cookies()).find(x => x.name.includes('better-auth.session_token'));
    expect(c, 'session cookie').toBeTruthy();
    expect(c!.name.startsWith('__Secure-')).toBe(true);
    expect(c!.httpOnly).toBe(true);
    expect(c!.secure).toBe(true);
    expect(c!.sameSite).toBe('Lax');
    const days = (c!.expires * 1000 - Date.now()) / 86_400_000;
    expect(days, 'expires within 7 days').toBeLessThanOrEqual(7.05);
    expect(days).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.cookie), 'not readable from script').not.toContain('session_token');
  });
});

test.describe('Donor portal accessibility & responsive', () => {
  test(...tc('TC-DP-15-009', 'signed-in portal pages: every serious/critical axe rule'), async ({ page }) => {
    const problems: string[] = [];
    for (const p of PAGES) {
      await open(page, p);
      // Let entrance animations finish first: mid-fade text gave false colour-contrast hits.
      await page.evaluate(() => Promise.all(document.getAnimations().filter(x => x.effect?.getTiming().iterations !== Infinity).map(x => x.finished.catch(() => undefined))));
      await page.waitForTimeout(500);
      const issues = await seriousViolations(page);
      if (issues.length) problems.push(formatAxe(p, issues));
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });

  test(...tc('TC-DP-16-002', 'portal pages at 320 / 375 / 768 px'), async ({ page }) => {
    const problems = await overflowSweep(page, PAGES, [320, 375, 768]);
    expect(problems, problems.join('\n')).toEqual([]);
  });
});


/* ------------------------------------------------------------------------------------------------------------------
 * 2026-12-09 (95% goal): more read-only signed-in cases. Nothing is submitted and there are no fresh sign-ins (the
 * saved DONOR_STATE session is reused; a logged-out context is used where a case looks at the auth pages).
 * ---------------------------------------------------------------------------------------------------------------- */
const NAV = [['OVERVIEW', '/portal'], ['DONATIONS', '/portal/donations'], ['SPONSORSHIPS', '/portal/sponsorships'], ['RECURRING', '/portal/recurring'],
  ['DOCUMENTS', '/portal/documents'], ['SUPPORT', '/portal/support'], ['ACCOUNT', '/portal/account']] as const;
const navName = (s: string) => s.replace(/\s*\d+\+?$/, '').trim().toUpperCase();
const current = async (page: Page) => (await page.locator('header a[aria-current="page"]').allInnerTexts()).map(navName);
const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations()
  .filter(x => x.effect?.getTiming().iterations !== Infinity).map(x => x.finished.catch(() => undefined))));
const AUTH_PAGES = ['/portal/login', '/portal/register', '/portal/forgot-password'];
const anonContext = (browser: Browser) => browser.newContext({ storageState: { cookies: [], origins: [] }, baseURL: env.BASE_URL });
async function paidReceiptHref(page: Page): Promise<string | null> {
  // The paid gift is not always on page 1 (11+ pending rows come first): walk the pages like paidRow does.
  for (let n = 1; n <= 10; n++) {
    await open(page, `/portal/donations?page=${n}`);
    const href = await page.locator('main tbody tr', { hasText: /Paid/ }).first().locator('a[href*="/portal/receipts/"]').first().getAttribute('href', { timeout: 3000 }).catch(() => null);
    if (href) return href;
    if (!(await page.locator('main').getByRole('link', { name: 'Next' }).count())) break;
  }
  return null;
}

test.describe('DP-03 / DP-05 shell and session (signed in)', () => {
  test(...tc('TC-DP-05-002', 'aria-current="page" marks the active nav item; a ?ticket sub-route keeps SUPPORT active'), async ({ page }) => {
    // aria-current is set by the client-side nav after hydration: poll (CI read it too early on 2026-12-10).
    // Failed 2 of 10 repeats on CI with the 10 s poll (2026-12-13): hydration of a cold page can take longer, so poll up to
    // 15 s and, if nothing is marked yet, reload once and poll again.
    const marked = async (path: string, want: string[]) => {
      await open(page, path);
      const first = await expect.poll(() => current(page), { message: path, timeout: 15_000 }).toEqual(want).then(() => true, () => false);
      if (first) return;
      await open(page, path);
      await expect.poll(() => current(page), { message: `${path} (after one reload)`, timeout: 15_000 }).toEqual(want);
    };
    for (const [label, path] of NAV) await marked(path, [label]);
    await marked('/portal/support?ticket=00000000-0000-0000-0000-000000000000', ['SUPPORT']);
    await open(page, '/portal/impact');
    expect(await current(page), 'Overview is active only on exactly /portal').not.toContain('OVERVIEW');
  });

  test(...tc('TC-DP-05-004'), async ({ page }) => {
    await open(page, '/portal');
    await page.locator('header').getByRole('link', { name: 'Home', exact: true }).click();
    await page.waitForURL(u => u.pathname === '/');
    await expect(page.locator('main')).toBeVisible();
    // Signed in, the public header shows a "Dashboard" link to /portal instead of the sign-in entry.
    const cta = page.locator('header a[href="/portal"]:visible').first();
    await expect(cta, 'public header links back to the portal').toBeVisible();
    evidence(`public header portal link: "${(await cta.innerText()).trim()}"`);
    await cta.click();
    await page.waitForURL(u => u.pathname.startsWith('/portal'), { timeout: 15_000 });
    await page.waitForLoadState('load');
    expect(new URL(page.url()).pathname, 'no second sign-in').toMatch(/^\/portal\/?$/);
    await expect(page.locator('header').getByRole('button', { name: 'Sign out' })).toBeVisible();
  });

  test(...tc('TC-DP-05-008', 'Tab from the top of the page through the header'), async ({ page }) => {
    await open(page, '/portal');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const stops = await tabWalk(page, 18);
    const names = stops.map(s => navName(s.name));
    const want = ['HOME', 'OVERVIEW', 'DONATIONS', 'SPONSORSHIPS', 'RECURRING', 'DOCUMENTS', 'SUPPORT', 'ACCOUNT'];
    const order = want.map(n => names.indexOf(n));
    evidence(`stops: ${stops.map(s => s.name).join(' › ')}`);
    expect(order.every(i => i >= 0), `every nav item reachable: ${names.join(', ')}`).toBe(true);
    expect([...order].sort((a, b) => a - b), 'logical order').toEqual(order);
    const header = stops.filter(s => want.includes(navName(s.name)));
    expect(header.filter(s => !s.visibleIndicator).map(s => s.name), 'visible focus ring (2.4.7)').toEqual([]);
    expect(stops.filter(s => /sign out|notification/i.test(s.name)).length, 'bell and Sign out reachable').toBeGreaterThanOrEqual(2);
  });

  test(...tc('TC-DP-03-015', 'reload and a second tab of the same session'), async ({ page, context }) => {
    await open(page, '/portal/donations');
    await page.reload(); await page.waitForLoadState('load');
    expect(new URL(page.url()).pathname).toBe('/portal/donations');
    const tab = await context.newPage();
    await tab.goto('/portal/documents'); await tab.waitForLoadState('load');
    expect(new URL(tab.url()).pathname).toBe('/portal/documents');
    const s = await (await tab.request.get('/api/auth/get-session')).json();
    expect(s?.user?.email === env.DONOR_EMAIL, 'get-session returns the same session in the second tab').toBe(true);
    await tab.close();
  });

  test(...tc('TC-DP-03-018', 'signed in: /portal/login (also with a next) and /portal/register go to /portal', ['TC-DP-01-021']), async ({ page }) => {
    for (const p of ['/portal/login', '/portal/login?next=%2Fportal%2Fdocuments', '/portal/register']) {
      await page.goto(p); await page.waitForLoadState('load');
      await page.waitForURL(u => u.pathname === '/portal', { timeout: 15_000 });
      evidence(`${p} → ${new URL(page.url()).pathname}`);
    }
  });

  test(...tc('TC-DP-03-019'), async ({ page }) => {
    for (const p of ['/admin', '/admin/donors']) {
      const r = await page.request.get(p, { maxRedirects: 0 });
      expect(r.status(), p).toBe(307);
      expect(r.headers()['location'], p).toContain('/admin/login');
      expect(await r.text(), `${p}: no admin data`).not.toMatch(/D-\d{5}|DN-\d{5}|Recipient Organizations/);
    }
    await page.goto('/admin/donors'); await page.waitForLoadState('load');
    expect(new URL(page.url()).pathname).toBe('/admin/login');
  });

  test(...tc('TC-DP-14-006', 'signed in and logged out'), async ({ page, browser }) => {
    const anon = await anonContext(browser);
    expect((await (await anon.request.get('/api/auth/get-session')).text()).trim(), 'logged out').toMatch(/^(null)?$/);
    await anon.close();
    await open(page, '/portal');
    const body = await (await page.request.get('/api/auth/get-session')).text();
    const j = JSON.parse(body);
    evidence(`keys: session{${Object.keys(j.session || {}).join(',')}} user{${Object.keys(j.user || {}).join(',')}}`);
    expect(Object.keys(j).sort()).toEqual(['session', 'user']);
    expect(j.user.email === env.DONOR_EMAIL, 'own user').toBe(true);
    expect(body, 'no password hash / OAuth / reset or verification tokens').not.toMatch(/password|hash|accessToken|refreshToken|idToken|verification|resetToken|"accounts"/i);
    expect(body.match(/"email":"/g)?.length, 'only the donor\'s own user').toBe(1);
    // Finding (Low): the session token (the HttpOnly cookie's value) is returned to page script.
    expect.soft(Object.keys(j.session), 'session token readable by page script (undoes HttpOnly)').not.toContain('token');
  });
});

test.describe('DP-06 / DP-07 / DP-08 / DP-09 / DP-11 / DP-12 more read-only checks', () => {
  test(...tc('TC-DP-06-006', 'Overview disclosure vs Admin → Settings tax status (admin read only)'), async ({ page, browser }) => {
    const a = await adminCtx(browser);
    await a.page.goto('/admin/settings'); await a.page.waitForLoadState('load');
    const status = await a.page.locator('select[name=taxExemptStatus]').evaluate(s => (s as HTMLSelectElement).selectedOptions[0]?.text || '');
    await a.ctx.close();
    evidence(`admin tax status: ${status}`);
    await open(page, '/portal');
    const t = await mainText(page);
    if (/pending|applied/i.test(status)) {
      expect(t).toMatch(/applied for recognition of federal tax-exempt status under Section 501\(c\)\(3\)/);
      expect(t).toMatch(/do not have advance assurance of tax deductibility/);
    } else {
      expect(t, 'approved status: no "pending" wording').not.toMatch(/application is pending|has applied for recognition/);
    }
  });

  test(...tc('TC-DP-07-010'), async ({ page }) => {
    await open(page, '/portal/donations');
    const heads = (await page.locator('main thead th').allInnerTexts()).map(h => h.trim());
    const si = heads.findIndex(h => /^status$/i.test(h));
    expect(si, `status column in ${heads.join('|')}`).toBeGreaterThanOrEqual(0);
    const rows = await page.locator('main tbody tr').evaluateAll(trs => trs.map(tr => ({ cells: [...tr.querySelectorAll('td')].map(td => (td as HTMLElement).innerText.trim()), href: tr.querySelector('a[href*="/portal/receipts/"]')?.getAttribute('href') || '' })));
    const pending = rows.find(r => /^Pending$/i.test(r.cells[si] || '') && r.href);
    const paidHref = await paidReceiptHref(page); // the paid gift can be on a later page
    failIf(!paidHref, 'No paid gift on the QA donor');
    await open(page, paidHref!.replace(/\/download$/, ''));
    expect(await mainText(page), 'paid: a receipt number, separate from the payment status').toMatch(/RC-DN-\d+/);
    if (pending) {
      await open(page, pending.href.replace(/\/download$/, ''));
      expect(await mainText(page), 'pending: no receipt number issued').toMatch(/Not issued/i);
    }
  });

  test(...tc('TC-DP-08-002', 'private fields of the donor\'s sponsored children (read from admin) never reach the donor pages or their payloads'), async ({ page, browser }) => {
    test.setTimeout(240_000);
    await open(page, '/portal/sponsorships');
    const sps = [...new Set((await mainText(page)).match(/SP-[0-9A-F]{8}/g) || [])];
    failIf(!sps.length, 'No sponsored child with a public ID on the QA donor');
    const a = await adminCtx(browser);
    const secrets: string[] = [];
    for (const sp of sps.slice(0, 4)) {
      await a.page.goto('/admin/beneficiaries'); await a.page.waitForLoadState('load');
      const href = await a.page.locator('main tr', { hasText: sp }).first().locator('a[href^="/admin/beneficiaries/"]').first().getAttribute('href', { timeout: 5000 }).catch(() => null);
      if (!href) continue;
      await a.page.goto(`${href}?edit=1`); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      await a.page.locator('main [name="privateFullLegalName"]').waitFor({ timeout: 15_000 }).catch(() => undefined);
      // Private fields plus the assistance history (staff-only); split long values so a partial echo is caught too.
      const vals = await a.page.locator('main [name^="private"], main [name="assistanceHistory"]').evaluateAll(es => es.map(e => (e as HTMLInputElement).value.trim()).filter(v => v.length >= 4));
      secrets.push(...vals.flatMap(v => [v, ...v.split(/\n+/).map(x => x.trim()).filter(x => x.length >= 8 && x !== v)]));
    }
    await a.ctx.close();
    failIf(!secrets.length, 'Admin shows no private values for these children');
    const payloads: Promise<string>[] = [];
    page.on('response', r => { if (r.url().startsWith(env.BASE_URL) && /text|json|x-component/.test(r.headers()['content-type'] || '')) payloads.push(r.text().catch(() => '')); });
    const docs: string[] = [];
    for (const p of ['/portal', '/portal/sponsorships', '/portal/impact']) { await open(page, p); docs.push(await page.content()); }
    const all = [...docs, ...await Promise.all(payloads)];
    const leaked = secrets.filter(v => all.some(t => t.includes(v)));
    evidence(`${sps.length} children, ${secrets.length} private values checked against ${all.length} documents/payloads`);
    expect(leaked.map(v => `${v.slice(0, 3)}…`), 'private beneficiary values in donor pages or payloads').toEqual([]);
  });

  test(...tc('TC-DP-08-007', 'every card carries a status, the same on Sponsorships and Impact'), async ({ page }) => {
    await open(page, '/portal/sponsorships');
    const t = await mainText(page);
    const n = (t.match(/SPS-[0-9A-F]{8}/g) || []).length;
    failIf(!n, 'No sponsorship on the QA donor');
    const cards = [...t.matchAll(/\b(active|inactive|paused|ended|cancell?ed)\b[^]{0,120}?(SPS-[0-9A-F]{8})/gi)].map(x => [x[2], x[1].toLowerCase()] as const);
    evidence(`${n} cards; statuses: ${cards.map(c => c.join('=')).join(', ')}`);
    expect(new Set(cards.map(c => c[0])).size, 'every card shows a status').toBe(new Set(t.match(/SPS-[0-9A-F]{8}/g)).size);
    await open(page, '/portal/impact');
    const it = await mainText(page);
    for (const [sps, st] of cards) {
      const m = it.match(new RegExp(`\\b(active|inactive|paused|ended|cancell?ed)\\b[^]{0,120}?${sps}`, 'i'));
      if (m) expect(m[1].toLowerCase(), `${sps} status on Impact`).toBe(st);
    }
  });

  test(...tc('TC-DP-08-008', 'O55: abandoned sponsorship checkouts must not create cards'), async ({ page }) => {
    await open(page, '/portal/sponsorships');
    const t = await mainText(page);
    const placeholders = (t.match(/details will appear once approved/gi) || []).length;
    evidence(`placeholder cards from unpaid checkouts: ${placeholders}`);
    expect(placeholders, 'cards from never-paid sponsorship checkouts (O55)').toBe(0);
  });

  test(...tc('TC-DP-09-009', 'one-time gifts (the paid $1 Zakat DN-42362) never appear under Recurring'), async ({ page }) => {
    await open(page, '/portal/recurring');
    const t = await mainText(page);
    const entries = [...t.matchAll(/([\w &]+) — ([\w &]+) — \$[\d,.]+ \/ (\w[\w-]*)/g)].map(m => ({ fund: m[1].trim(), freq: m[3] }));
    evidence(`recurring entries: ${entries.map(e => `${e.fund}/${e.freq}`).join(', ') || 'none'}`);
    for (const e of entries) expect(e.freq, `${e.fund}: a recurring frequency`).toMatch(/^(weekly|monthly|quarterly|annual|annually|yearly)$/i);
    expect(entries.filter(e => /zakat/i.test(e.fund)), 'one-time Zakat gift not listed').toEqual([]);
  });

  test(...tc('TC-DP-11-007'), async ({ page }) => {
    for (const id of ['abc', '00000000-0000-0000-0000-000000000000', '<script>x</script>']) {
      const r = await page.goto(`/portal/support?ticket=${encodeURIComponent(id)}`); await page.waitForLoadState('load');
      expect(r?.status() ?? 0, id).toBeLessThan(500);
      await expect(page.locator('main').getByText('Could not load ticket.'), id).toBeVisible({ timeout: 15_000 });
      expect(await page.locator('body').innerText(), `${id}: no stack trace`).not.toMatch(/at \w+ \(|TypeError|digest:|webpack|node_modules/);
    }
  });

  test(...tc('TC-DP-12-006', 'no self-service records request; the Account Access ticket category is the route'), async ({ page }) => {
    await open(page, '/portal/account');
    expect(await page.locator('main').getByRole('button', { name: /request|export|download (my )?data|copy of/i }).count(), 'no self-service option').toBe(0);
    await open(page, '/portal/support');
    expect(await page.locator('select[name=category] option').allInnerTexts()).toContain('Account Access');
  });
});

test.describe('Donor portal accessibility (signed in, plus auth pages logged out)', () => {
  test(...tc('TC-DP-15-006', 'one h1, labelled nav, one main, unique titles'), async ({ page }) => {
    const titles: string[] = [];
    for (const p of PAGES) {
      await open(page, p);
      expect(await page.locator('h1').count(), `${p}: one h1`).toBe(1);
      expect(await page.locator('nav[aria-label], nav[aria-labelledby]').count(), `${p}: labelled nav`).toBeGreaterThan(0);
      expect(await page.locator('main').count(), `${p}: main landmark`).toBe(1);
      titles.push(await page.title());
    }
    evidence(`titles: ${titles.join(' | ')}`);
    expect.soft(new Set(titles).size, 'a unique <title> per page (2.4.2)').toBe(titles.length);
  });

  test(...tc('TC-DP-15-007', 'Donations table semantics; Documents lines name amount, date and fund'), async ({ page }) => {
    await open(page, '/portal/donations');
    const t = await page.locator('main table').first().evaluate(tb => ({
      ths: tb.querySelectorAll('thead th').length,
      scoped: [...tb.querySelectorAll('thead th')].filter(th => th.getAttribute('scope') === 'col').length,
      name: (tb.querySelector('caption')?.textContent || tb.getAttribute('aria-label') || '').trim() || (tb.getAttribute('aria-labelledby') ? 'labelledby' : ''),
    }));
    evidence(`donations table: ${t.ths} th, ${t.scoped} with scope=col, name "${t.name}"`);
    expect(t.ths, 'header cells').toBeGreaterThanOrEqual(5);
    expect.soft(t.name, 'table caption / accessible name').not.toBe('');
    await open(page, '/portal/documents');
    const dt = await mainText(page);
    if (/RC-DN-/.test(dt)) expect(dt, 'each receipt line names amount and date').toMatch(/RC-DN-\d+[^]{0,80}\$[\d.]+/);
  });

  test(...tc('TC-DP-15-010', 'nav, bell, Sign out, receipt links, buttons and auth controls ≥ 24 px or spaced (2.5.8)'), async ({ page, browser }) => {
    const report: string[] = [];
    for (const p of ['/portal', '/portal/donations', '/portal/account']) {
      await open(page, p);
      for (const f of await smallTargets(page.locator('header a, header button, main a[href*="/portal/receipts/"], main button'))) report.push(`${p}: ${f}`);
    }
    const anon = await anonContext(browser);
    const ap = await anon.newPage();
    for (const p of AUTH_PAGES) {
      await ap.goto(p); await ap.waitForLoadState('load');
      for (const f of await smallTargets(ap.locator('main button, main input[type=checkbox], main a'))) report.push(`${p}: ${f}`);
    }
    await anon.close();
    expect(report, 'targets under 24×24 without spacing').toEqual([]);
  });

  test(...tc('TC-DP-15-011', '320 px wide (= 1280 px at 400 % zoom): portal and auth pages'), async ({ page, browser }) => {
    const problems = await overflowSweep(page, PAGES, [320]);
    const anon = await anonContext(browser);
    problems.push(...await overflowSweep(await anon.newPage(), AUTH_PAGES, [320]));
    await anon.close();
    expect(problems, problems.join('\n')).toEqual([]);
  });

  test(...tc('TC-DP-15-012', 'WCAG text-spacing values on portal and auth pages; only boxes that clip after the override'), async ({ page, browser }) => {
    test.setTimeout(180_000);
    const anon = await anonContext(browser);
    const ap = await anon.newPage();
    const report: string[] = [];
    const scroll: string[] = [];
    for (const [pg, p] of [...PAGES.map(x => [page, x] as const), ...AUTH_PAGES.map(x => [ap, x] as const)]) {
      await pg.goto(p); await pg.waitForLoadState('load'); await settle(pg); await pg.waitForTimeout(300);
      const scope = pg.locator(':is(header, main) :not(svg):not(svg *)');
      const before = new Set(await clippedText(scope));
      const px0 = await horizontalOverflow(pg);
      await pg.addStyleTag({ content: TEXT_SPACING_CSS }); await pg.waitForTimeout(300);
      for (const c of (await clippedText(scope)).filter(x => !before.has(x))) report.push(`${p}: ${c}`);
      const px = await horizontalOverflow(pg);
      if (px > px0 + 1) scroll.push(`${p}: ${px}px`);
    }
    await anon.close();
    evidence(`sideways scroll caused by the override (desktop width): ${scroll.join(', ') || 'none'}`);
    expect([...new Set(report)], 'clipped by the text-spacing override (1.4.12)').toEqual([]);
    // The header nav no longer fits and the page scrolls sideways at 1280 px (content stays reachable, so soft).
    expect.soft(scroll, 'page scrolls sideways once text spacing is applied').toEqual([]);
  });

  test(...tc('TC-DP-15-013', 'proxy: accessibility-tree walk of Overview, Donations, a receipt, Support, Account; a real NVDA/VoiceOver pass stays manual'), async ({ page }) => {
    const problems: string[] = [];
    const snaps: string[] = [];
    for (const p of ['/portal', '/portal/donations', '/portal/support', '/portal/account']) {
      await open(page, p);
      const snap = await page.locator('body').ariaSnapshot();
      snaps.push(snap);
      if (!/- banner/.test(snap)) problems.push(`${p}: no banner landmark`);
      if (!/- main/.test(snap)) problems.push(`${p}: no main landmark`);
      if (!/- navigation "[^"]+"/.test(snap)) problems.push(`${p}: portal nav not named`);
      if (!/- heading "[^"]+" \[level=1\]/.test(snap)) problems.push(`${p}: no level-1 heading`);
      for (const line of snap.split('\n').filter(l => /^\s*- (button|link|textbox|combobox|checkbox)( \[[^\]]*\])?:?\s*$/.test(l))) problems.push(`${p}: unnamed control "${line.trim()}"`);
    }
    const href = await paidReceiptHref(page);
    if (href) {
      await open(page, href.replace(/\/download$/, ''));
      if (!/\$\d+\.\d{2}/.test(await page.locator('main').ariaSnapshot())) problems.push('receipt view: amount not exposed as text');
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });

  test(...tc('TC-DP-15-014', 'adapted: the portal has no confirmation dialogs (pause/cancel act at once, O56); the notifications popup is checked instead'), async ({ page }) => {
    await open(page, '/portal');
    expect(await page.locator('[role=dialog], [role=alertdialog], dialog[open]').count(), 'no dialog open at rest').toBe(0);
    const bell = page.locator('header').getByRole('button', { name: /notification/i });
    await bell.focus(); await page.keyboard.press('Enter');
    const panel = page.getByText('Notifications', { exact: true }).last();
    await expect(panel).toBeVisible();
    const expanded = await bell.getAttribute('aria-expanded');
    await page.keyboard.press('Escape');
    const closed = await panel.isHidden({ timeout: 3000 }).catch(() => false) || await panel.waitFor({ state: 'hidden', timeout: 3000 }).then(() => true, () => false);
    const focusOnBell = await page.evaluate(() => /notification/i.test(document.activeElement?.getAttribute('aria-label') || ''));
    evidence(`aria-expanded while open: ${expanded}; Escape closes: ${closed}; focus back on the bell: ${focusOnBell}`);
    expect.soft(expanded, 'trigger exposes its state (aria-expanded)').toBe('true');
    expect(closed, 'Escape closes the popup').toBe(true);
    expect(focusOnBell, 'focus back on the bell').toBe(true);
  });

  test(...tc('TC-DP-15-017', 'route changes through the nav: focus is not lost on a removed element and the new page opens at the top'), async ({ page }) => {
    await open(page, '/portal');
    const report: string[] = [];
    for (const [label, path] of NAV.slice(1)) {
      await page.locator('header').getByRole('link', { name: new RegExp(`^${label}`, 'i') }).first().click();
      await page.waitForURL(u => u.pathname === path); await page.waitForTimeout(800);
      const f = await page.evaluate(() => {
        const e = document.activeElement as HTMLElement | null;
        return { connected: !!e && e.isConnected, tag: e?.tagName || '', text: (e?.getAttribute('aria-label') || e?.innerText || '').trim().slice(0, 30), y: Math.round(window.scrollY) };
      });
      evidence(`${path}: focus on ${f.tag} "${f.text}", scrollY ${f.y}`);
      if (!f.connected) report.push(`${path}: focus on a removed element`);
      if (f.y > 50) report.push(`${path}: page opened scrolled to ${f.y}px`);
    }
    expect(report, report.join('\n')).toEqual([]);
  });

  test(...tc('TC-DP-15-018', 'receipt PDF: tagged (StructTreeRoot, Marked), document language and title, text layer'), async ({ page }) => {
    const href = await paidReceiptHref(page);
    failIf(!href, 'No paid gift with a receipt on the QA donor');
    const raw = (await (await page.request.get(href!.endsWith('/download') ? href! : `${href}/download`)).body()).toString('latin1');
    expect(raw.startsWith('%PDF-'), 'a PDF').toBe(true);
    // Objects sit in Flate-compressed object streams: inflate every small stream and search the result too.
    let pdf = raw;
    for (const m of raw.matchAll(/stream\r?\n/g)) {
      const start = m.index! + m[0].length;
      try { const out = inflateSync(Buffer.from(raw.slice(start, raw.indexOf('endstream', start)), 'latin1')); if (out.length < 500_000) pdf += out.toString('latin1'); } catch { /* image or another filter */ }
    }
    const facts = {
      tagged: /\/StructTreeRoot/.test(pdf), marked: /\/Marked\s*true/.test(pdf), lang: pdf.match(/\/Lang\s*\(([^)]*)\)/)?.[1] || '',
      title: /\/Title\s*[(<]|<dc:title>/.test(pdf), text: /\/Font\b/.test(pdf) && /\bT[jJ]\b/.test(pdf),
    };
    evidence(`PDF: ${JSON.stringify(facts)}`);
    expect(facts.text, 'text layer (fonts), not only an image').toBe(true);
    expect.soft(facts.tagged && facts.marked, 'tagged PDF (StructTreeRoot + MarkInfo Marked)').toBe(true);
    expect.soft(facts.lang, 'document language').not.toBe('');
    expect.soft(facts.title, 'document title').toBe(true);
  });

  test(...tc('TC-DP-15-019', 'the bell names its count in words; a count on SUPPORT must not be a bare number'), async ({ page }) => {
    await open(page, '/portal');
    const label = (await page.locator('header').getByRole('button', { name: /notification/i }).getAttribute('aria-label')) || '';
    const name = await page.locator('header a[href="/portal/support"]').first().evaluate(e => (e.getAttribute('aria-label') || (e as HTMLElement).innerText).replace(/\s+/g, ' ').trim());
    evidence(`bell "${label}", SUPPORT link "${name}"`);
    expect(label, 'bell accessible name').toMatch(/notification/i);
    if (/\d/.test(label)) expect(label, 'count in words').toMatch(/unread|new/i);
    if (/\d/.test(name)) expect.soft(name, 'SUPPORT count announced with words (e.g. "Support, 1 unread")').toMatch(/unread|new/i);
    else test.info().annotations.push({ type: 'scope', description: 'no unread reply right now: the SUPPORT count wording is also checked by the weekly donor-writes ticket test' });
  });
});

test.describe('Donor portal responsive (signed in)', () => {
  test(...tc('TC-DP-16-003', 'Donations, Recurring, Documents at 360 px: no page scroll sideways; amounts and status not truncated'), async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    const report: string[] = [];
    for (const p of ['/portal/donations', '/portal/recurring', '/portal/documents']) {
      await open(page, p); await page.waitForTimeout(500);
      const px = await horizontalOverflow(page);
      if (px > 1) report.push(`${p}: page scrolls ${px}px`);
      for (const c of await clippedText(page.locator('main td, main li, main p, main span'))) if (/\$\d|Paid|Pending|active|paused/i.test(c)) report.push(`${p}: truncated ${c}`);
      if (p === '/portal/donations' && await page.locator('main table').count()) {
        const contained = await page.locator('main table').first().evaluate(tb => {
          for (let el = tb.parentElement; el && el.tagName !== 'MAIN'; el = el.parentElement) if (/auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
          return tb.getBoundingClientRect().right <= window.innerWidth + 1;
        });
        if (!contained) report.push('donations table is neither stacked nor in its own scroll container');
      }
    }
    expect(report, report.join('\n')).toEqual([]);
  });

  test(...tc('TC-DP-16-004', 'proxy: viewport rotated 390×844 → 844×390 → back with the menu open; real-device rotation stays manual'), async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, '/portal');
    const toggle = page.locator('header button[aria-expanded]').filter({ hasNot: page.getByText(/notification/i) }).last();
    // The first click can land before hydration and do nothing (failed once on CI, 2026-12-12): click again until the menu is open.
    await expect(async () => {
      if (!(await page.locator('header').getByRole('link', { name: /^DONATIONS/i }).first().isVisible())) await toggle.click();
      await expect(page.locator('header').getByRole('link', { name: /^DONATIONS/i }).first()).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await page.setViewportSize({ width: 844, height: 390 }); await page.waitForTimeout(500);
    const landscape = await page.locator('header').getByRole('link', { name: /^DONATIONS/i }).first().isVisible();
    const pxL = await horizontalOverflow(page);
    await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(500);
    const portrait = await page.locator('header').getByRole('link', { name: /^DONATIONS/i }).first().isVisible();
    evidence(`menu link visible landscape ${landscape} / back in portrait ${portrait}; landscape overflow ${pxL}px`);
    expect(landscape, 'nav usable after rotating to landscape').toBe(true);
    expect(pxL, 'no sideways scroll in landscape').toBeLessThanOrEqual(1);
    await page.locator('header').getByRole('link', { name: /^DONATIONS/i }).first().click();
    await page.waitForURL(u => u.pathname === '/portal/donations');
  });

  test(...tc('TC-DP-16-006', 'proxy: WebKit with iPhone 13 emulation downloads a receipt PDF and the session survives; real iOS/Android share sheets stay manual'), async () => {
    test.setTimeout(120_000);
    const b = await webkit.launch();
    try {
      const ctx = await b.newContext({ ...devices['iPhone 13'], storageState: DONOR_STATE, baseURL: env.BASE_URL, acceptDownloads: true });
      const p = await ctx.newPage();
      await p.goto('/portal/donations'); await p.waitForLoadState('load');
      expect(new URL(p.url()).pathname).toBe('/portal/donations');
      const link = p.locator('main a[href$="/download"]').first();
      failIf(!(await link.count()), 'No receipt download link on the QA donor');
      const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 30_000 }), link.click()]);
      evidence(`download: ${dl.suggestedFilename()}`);
      expect(dl.suggestedFilename(), 'meaningful filename').toMatch(/^receipt-DN-\d+\.pdf$/);
      const file = await dl.path();
      expect(readFileSync(file).subarray(0, 5).toString()).toBe('%PDF-');
      await p.goto('/portal'); await p.waitForLoadState('load');
      expect(new URL(p.url()).pathname, 'still signed in after the download').toBe('/portal');
      await ctx.close();
    } finally { await b.close(); }
  });

  test(...tc('TC-DP-16-008', 'proxy: WebKit iPhone 13 and Chromium Pixel 7 emulation over every portal page; real devices stay manual'), async ({ browser }) => {
    test.setTimeout(240_000);
    const wk = await webkit.launch();
    const report: string[] = [];
    try {
      for (const [name, br, dev] of [['iPhone 13 (WebKit)', wk, devices['iPhone 13']], ['Pixel 7 (Chromium)', browser, devices['Pixel 7']]] as const) {
        const { defaultBrowserType: _d, ...use } = dev;
        const ctx = await br.newContext({ ...use, storageState: DONOR_STATE, baseURL: env.BASE_URL });
        const p = await ctx.newPage();
        for (const path of PAGES) {
          const r = await p.goto(path); await p.waitForLoadState('load');
          if (new URL(p.url()).pathname !== path) { report.push(`${name} ${path}: left the page (${new URL(p.url()).pathname})`); continue; }
          if ((r?.status() ?? 0) >= 400) report.push(`${name} ${path}: HTTP ${r?.status()}`);
          if (!(await p.locator('h1').first().isVisible())) report.push(`${name} ${path}: no visible heading`);
          const px = await horizontalOverflow(p);
          if (px > 1) report.push(`${name} ${path}: scrolls ${px}px sideways`);
        }
        await ctx.close();
      }
    } finally { await wk.close(); }
    expect(report, report.join('\n')).toEqual([]);
  });

  test(...tc('TC-DP-16-009', 'proxy: a typed support message survives two viewport rotations (never submitted)'), async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, '/portal/support');
    const draft = `QA draft ${Date.now()} rotation check, not sent`;
    const box = page.locator('main textarea').first();
    await box.fill(draft);
    for (const [w, h] of [[844, 390], [390, 844]]) { await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(500); }
    expect(await box.inputValue(), 'draft kept').toBe(draft);
    expect(await horizontalOverflow(page), 'layout reflows').toBeLessThanOrEqual(1);
    await box.fill('');
  });
});

import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_AREAS, AdminPage, RecipientDetailPage, SettingsPage } from '../../src/pages/admin/AdminPages';
import { formatAxe, seriousViolations } from '../../src/utils/a11y';
import { overflowSweep } from '../../src/utils/layout';
import { failIf } from '../../src/utils/blocked';

/** Signed-in admin (Super Admin session from setup). View-only: no saves, status changes or deletes. */

const FUNDS = ['Education', 'Elderly Assistance', 'Emergency Relief', 'Food & Essential Needs', 'General Fund', 'Healthcare', 'Housing & Shelter', 'Orphan & Vulnerable Child Support', 'Zakat'];

test.describe('AP-01 / AP-02 Shell & overview', () => {
  test(...tc('TC-AP-01-012'), async ({ security, page }) => {
    await security.open();
    const text = await security.bodyText();
    expect(text).toMatch(/RECOMMENDED FOR SUPER ADMIN/i);
    expect(text).toMatch(/\b8\b[^.]*15\s*min/i);
    await expect(page.getByRole('button', { name: /generate setup key/i })).toBeVisible();
  });

  test(...tc('TC-AP-02-008'), async ({ admin }) => {
    await admin.open();
    // The tax-status pill was removed on purpose (owner, 2026-12-07; NOTES O24): tax status lives in Settings only.
    await expect(admin.taxPill).toHaveCount(0);
    await expect(admin.page.getByText(/PROTECT THIS SUPER ADMIN ACCOUNT/i)).toBeVisible();
  });

  test(...tc('TC-AP-18-008'), async ({ admin, page }) => {
    test.setTimeout(180_000);
    await admin.open();
    const links = (await admin.sidebarLinks()).map(([label, href]) => `${label} -> ${href}`);
    for (const [label, href] of ADMIN_AREAS) expect.soft(links, `sidebar has ${label}`).toContain(`${label} -> ${href}`);
    const broken: string[] = [];
    for (const [label, href] of ADMIN_AREAS) {
      const res = await page.goto(href, { waitUntil: 'domcontentloaded' });
      if (res?.status() !== 200 || /\/login/.test(page.url())) broken.push(`${label} ${href} → ${res?.status()} ${page.url()}`);
    }
    expect(broken).toEqual([]);
  });
});

test.describe('AP-04 / AP-05 Money (view only)', () => {
  test(...tc('TC-AP-05-001'), async ({ page }) => {
    const a = new AdminPage(page, '/admin/funds'); await a.open();
    const text = await a.bodyText();
    for (const f of FUNDS) expect.soft(text, f).toContain(f);
  });

  test(...tc('TC-AP-05-013'), async ({ distributions: d, page }) => {
    await d.open();
    const text = await d.bodyText();
    expect(text).toMatch(/takes the amount out of the fund balance right away/i);
    for (const label of ['Recipient organization', 'Fund', 'Amount (USD)', 'Purpose', 'Issue date', 'Payment method', 'Local-currency amount', 'Exchange rate', 'Rate date']) {
      expect.soft(text, label).toContain(label);
    }
    expect(await d.optionTexts(d.paymentMethod)).toEqual(expect.arrayContaining(['Bank transfer', 'Mobile money', 'Cheque', 'Cash']));
    const orgs = (await d.optionTexts(d.org)).filter(o => !/^Choose/.test(o));
    for (const o of orgs) expect.soft(o, 'organizations shown with their RO-ID').toMatch(/\(RO-[0-9A-F]{8}\)$/);
    await expect(page.getByRole('button', { name: /record distribution/i })).toBeVisible();
  });

  test(...tc('TC-AP-05-014', 'format and names; amounts compared with the Fund Accounting page'), async ({ distributions: d, page }) => {
    await d.open();
    const opts = (await d.optionTexts(d.fund)).filter(o => !/^Choose/.test(o));
    expect(opts.map(o => o.split(' · ')[0])).toEqual(FUNDS);
    for (const o of opts) expect.soft(o).toMatch(/ · \$[\d,]+\.\d{2} available$/);
    const funds = new AdminPage(page, '/admin/funds'); await funds.open();
    const fundsText = await funds.bodyText();
    for (const o of opts) {
      const amount = o.match(/\$[\d,]+\.\d{2}/)?.[0];
      expect.soft(fundsText, `Fund Accounting shows ${o}`).toContain(amount!);
    }
  });
});

test.describe('AP-06 / AP-08 Beneficiaries & recipient organizations (view only)', () => {
  test(...tc('TC-AP-06-016', 'first submission in the list, view only'), async ({ page }) => {
    const list = new AdminPage(page, '/admin/beneficiaries/submissions'); await list.open();
    const href = await page.locator('main a[href^="/admin/beneficiaries/submissions/"]').first().getAttribute('href').catch(() => null);
    failIf(!href, 'No submissions yet');
    await page.goto(href!);
    // Auto-wait for the detail to render: reading the text straight after goto returned "" on CI and locally (2026-12-14).
    await expect(list.main, 'submission id shown').toContainText(/SUB-[0-9A-F]{8}/, { timeout: 15_000 });
    const text = await list.bodyText();
    expect(text).toMatch(/SUB-[0-9A-F]{8}/);
    expect(text).toMatch(/From .+ \(RO-[0-9A-F]{8}\)/);
    for (const s of ['Proposed public profile', 'Approved identifier', 'Age', 'City, country', 'Program', 'Brief story', 'Private identity', 'Consent documentation']) {
      expect.soft(text, s).toContain(s);
    }
    // Photo block: "Child photo" when one was sent, "No photo sent." otherwise (the seeded QA child has none).
    expect.soft(text, 'photo block').toMatch(/Child photo|No photo sent\./);
  });

  test(...tc('TC-AP-08-005'), async ({ page }) => {
    await page.goto('/admin/recipients/new');
    const opts = (await page.locator('select').filter({ has: page.locator('option', { hasText: 'Bangladesh' }) }).first().locator('option').allInnerTexts()).map(s => s.trim());
    expect(opts.filter(o => !/^Choose/.test(o)).slice(0, 3)).toEqual(['Bangladesh', 'Pakistan', 'United States']);
    expect(opts.length).toBeGreaterThan(200);
  });

  test(...tc('TC-AP-08-011', 'QA organization record, view only'), async ({ recipients, page }) => {
    await recipients.open();
    const href = await recipients.detailHrefFor(env.ORG_LEGAL_NAME);
    expect(href, 'QA organization listed').toBeTruthy();
    const detail = new RecipientDetailPage(page, href!); await detail.open();
    const text = await detail.bodyText();
    for (const s of ['Organization ID', 'Due-diligence status', 'Last review', 'Organization Portal account', 'Zakat eligibility', 'Documents']) {
      expect.soft(text, s).toContain(s);
    }
    await expect(detail.statusForm.getByRole('button', { name: 'Change status' })).toBeVisible();
    await expect(page.getByRole('button', { name: /sign out everywhere/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /switch off account/i })).toBeVisible();
  });

  test(...tc('TC-AP-08-024', 'QA organization record'), async ({ recipients, page }) => {
    await recipients.open();
    const href = await recipients.detailHrefFor(env.ORG_LEGAL_NAME);
    const res = await page.goto(href!);
    const html = (await res?.text()) || '';
    expect(html.includes(env.ORG_PASSWORD), 'org password present in the page').toBe(false);
    expect(html).not.toMatch(/\$argon2|\$2[aby]\$\d{2}\$|scrypt:|"password"\s*:\s*"/);
  });
});

test.describe('AP-12 … AP-17 Audit, roles, content, settings (view only)', () => {
  test(...tc('TC-AP-12-001'), async ({ audit }) => {
    await audit.open();
    expect(await audit.columnHeaders()).toEqual(['Timestamp (ET)', 'User', 'Action', 'Record']);
    const stamps = await audit.rows().evaluateAll(rs => rs.slice(0, 15).map(r => (r.querySelector('td') as HTMLElement)?.innerText.trim()));
    const times = stamps.map(s => Date.parse(s.replace(/\s*ET$/, '').replace(/,(?=[^,]*$)/, ''))).filter(n => !isNaN(n));
    expect(times.length).toBeGreaterThan(1);
    for (let i = 1; i < times.length; i++) expect.soft(times[i - 1], `row ${i} newest first`).toBeGreaterThanOrEqual(times[i]);
  });

  test(...tc('TC-AP-12-002'), async ({ audit, page }) => {
    await audit.open();
    const controls = await page.locator('main').getByRole('button', { name: /edit|delete|remove/i }).count();
    const links = await page.locator('main a').filter({ hasText: /edit|delete/i }).count();
    expect(controls + links, 'edit/delete controls on the audit trail').toBe(0);
  });

  test(...tc('TC-AP-13-001'), async ({ page }) => {
    const a = new AdminPage(page, '/admin/users'); await a.open();
    const text = await a.bodyText();
    for (const r of ['Board / Auditor', 'Compliance', 'Content Manager', 'Donor Support', 'Finance', 'Recipient / Program Manager', 'Sponsorship Coordinator', 'Super Administrator']) {
      expect.soft(text, r).toContain(r);
    }
  });

  test(...tc('TC-AP-14-001'), async ({ page }) => {
    const a = new AdminPage(page, '/admin/content'); await a.open();
    const text = await a.bodyText();
    for (const p of ['Home', 'About', 'Zakat', 'Sponsor a Child', 'Transparency', 'Financial Reports', 'Contact', 'Child Safeguarding', 'Donation', 'Privacy', 'Recurring & Refund', 'Terms']) {
      expect.soft(text, p).toContain(p);
    }
  });

  test(...tc('TC-AP-14-012'), async ({ page }) => {
    const a = new AdminPage(page, '/admin/content'); await a.open();
    const text = await a.bodyText();
    const unmanaged = ['Conflict of Interest', 'International', 'Donor Privacy', 'Accessibility'].filter(p => !text.includes(p));
    expect(unmanaged, 'public policy pages that Site Content cannot manage').toEqual([]);
  });

  test(...tc('TC-AP-16-001', 'banner must match the enabled-mailbox count'), async ({ page }) => {
    const a = new AdminPage(page, '/admin/email-accounts'); await a.open();
    const text = await a.bodyText();
    const enabled = Number(text.match(/ENABLED\s*(\d+)/i)?.[1] ?? NaN);
    expect(enabled).not.toBeNaN();
    expect(/EMAIL DELIVERY OFFLINE/i.test(text), `offline banner shown while ENABLED = ${enabled}`).toBe(enabled === 0);
  });

  test(...tc('TC-AP-17-001'), async ({ page }) => {
    const a = new AdminPage(page, '/admin/settings'); await a.open();
    const text = await a.bodyText();
    for (const s of ['Organization', 'Email accounts', 'Email templates', 'Security', 'Payments']) expect.soft(text, s).toContain(s);
  });

  test(...tc('TC-AP-17-009'), async ({ page }) => {
    const s = new SettingsPage(page); await s.open();
    await s.section('Payments');
    const text = await s.bodyText();
    expect(text).toMatch(/Stripe test mode is connected|Live charges stay off/i);
    expect(text, 'secret key values displayed').not.toMatch(/sk_(test|live)_[0-9a-zA-Z]{8,}|whsec_[0-9a-zA-Z]{8,}/);
  });
});

test.describe('AP-19 … AP-21 Platform, accessibility & responsive (signed in)', () => {
  test(...tc('TC-AP-19-004'), async ({ page, context }) => {
    await page.goto('/admin');
    const cookies = (await context.cookies()).filter(c => /session|auth|token|admin/i.test(c.name));
    expect(cookies.length).toBeGreaterThan(0);
    for (const c of cookies) {
      expect.soft(c.httpOnly, `${c.name} HttpOnly`).toBe(true);
      expect.soft(c.secure, `${c.name} Secure`).toBe(true);
      expect.soft(['Lax', 'Strict'], `${c.name} SameSite=${c.sameSite}`).toContain(c.sameSite);
    }
    const ls = await page.evaluate(() => Object.keys(localStorage).filter(k => /token|session|auth/i.test(k)));
    expect(ls, 'tokens in localStorage').toEqual([]);
  });

  test(...tc('TC-AP-19-006'), async ({ page }) => {
    const bad: string[] = [];
    for (const p of ['/admin', '/admin/donors', '/admin/recipients', '/admin/audit']) {
      const res = await page.goto(p);
      const h = res!.headers();
      if (!/no-store/.test(h['cache-control'] || '')) bad.push(`${p}: Cache-Control ${h['cache-control']}`);
      if (!/noindex/.test(h['x-robots-tag'] || '')) bad.push(`${p}: X-Robots-Tag ${h['x-robots-tag']}`);
      if ((h['cf-cache-status'] || '').toUpperCase() === 'HIT') bad.push(`${p}: CDN HIT`);
    }
    expect(bad).toEqual([]);
  });

  test(...tc('TC-AP-19-008'), async ({ page }) => {
    for (const p of ['/admin/recipients/not-a-uuid', '/admin/beneficiaries/submissions/00000000-0000-0000-0000-000000000000']) {
      await page.goto(p);
      const html = await page.content();
      expect.soft(html, p).not.toMatch(/\n\s+at\s+\S+\s+\(|node_modules|webpack-internal|SELECT\s.+FROM/i);
    }
  });

  test(...tc('TC-AP-19-009', 'desktop, median of 3 runs, TTFB only'), async ({ page }) => {
    const slow: string[] = [];
    for (const p of ['/admin', '/admin/donations', '/admin/audit']) {
      // Median of 3 loads: a single sample on a shared CI runner failed 2 of 10 repeats (967 ms once) with no app change.
      const samples: number[] = [];
      for (let i = 0; i < 3; i++) {
        await page.goto(p, { waitUntil: 'load' });
        samples.push(await page.evaluate(() => { const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming; return n.responseStart - n.requestStart; }));
      }
      const ttfb = samples.sort((a, b) => a - b)[1];
      if (ttfb > 800) slow.push(`${p}: median TTFB ${Math.round(ttfb)} ms (${samples.map(x => Math.round(x)).join('/')})`);
    }
    expect(slow).toEqual([]);
  });

  test(...tc('TC-AP-20-003'), async ({ page }) => {
    for (const p of ['/admin', '/admin/recipients']) {
      await page.goto(p);
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name: /skip to content/i }), `${p}: skip link is the first stop`).toBeFocused();
    }
  });

  test(...tc('TC-AP-20-004'), async ({ page }) => {
    const unlabeled: string[] = [];
    for (const p of ['/admin/funds/distributions', '/admin/users', '/admin/donations']) {
      await page.goto(p);
      const found = await page.locator('main input:not([type=hidden]), main select, main textarea').evaluateAll(els =>
        els.filter(e => (e as HTMLElement).offsetParent !== null && !(e as HTMLInputElement).labels?.length && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby'))
          .map(e => `${e.tagName.toLowerCase()}[name=${(e as HTMLInputElement).name || ''}][placeholder=${e.getAttribute('placeholder') || ''}]`));
      for (const f of found) unlabeled.push(`${p}: ${f}`);
    }
    expect(unlabeled, 'form controls without a programmatic label').toEqual([]);
  });

  test(...tc('TC-AP-20-007'), async ({ page }) => {
    const problems: string[] = [];
    for (const [, p] of ADMIN_AREAS.slice(0, 10)) {
      await page.goto(p);
      const h1 = await page.locator('h1').count();
      if (h1 !== 1) problems.push(`${p}: ${h1} h1`);
      if (!(await page.locator('main').count())) problems.push(`${p}: no main`);
      const navs = await page.locator('nav').count();
      if (!navs) problems.push(`${p}: no nav`);
      if (navs > 1 && await page.locator('nav:not([aria-label]):not([aria-labelledby])').count()) problems.push(`${p}: unlabeled nav among ${navs}`);
    }
    expect(problems).toEqual([]);
  });

  test(...tc('TC-AP-20-008'), async ({ page }) => {
    const titles = new Map<string, string>();
    for (const [label, p] of ADMIN_AREAS) { await page.goto(p); titles.set(label, await page.title()); }
    const values = [...titles.values()];
    const dupes = values.filter((t, i) => values.indexOf(t) !== i);
    expect(dupes, JSON.stringify(Object.fromEntries(titles))).toEqual([]);
  });

  test(...tc('TC-AP-20-009'), async ({ page }) => {
    const bad: string[] = [];
    for (const p of ['/admin/recipients', '/admin/audit', '/admin/beneficiaries']) {
      await page.goto(p);
      const tables = page.locator('main table');
      const n = await tables.count();
      for (let i = 0; i < n; i++) if (!(await tables.nth(i).locator('th').count())) bad.push(`${p}: table ${i + 1} has no header cells`);
    }
    expect(bad).toEqual([]);
  });

  test(...tc('TC-AP-20-010', 'axe color-contrast rule'), async ({ page }) => {
    const report: string[] = [];
    for (const p of ['/admin', '/admin/recipients', '/admin/funds/distributions', '/admin/audit']) {
      await new AdminPage(page, p).open();
      const v = await seriousViolations(page, { rules: ['color-contrast'] });
      if (v.length) report.push(formatAxe(p, v));
    }
    expect(report.join('\n'), 'colour-contrast violations').toBe('');
  });

  test(...tc('TC-AP-20-021'), async ({ page }) => {
    await page.goto('/admin');
    expect(await page.locator('html').getAttribute('lang')).toBe('en-US');
  });

  test(...tc('TC-AP-21-001'), async ({ page }) => {
    test.setTimeout(150_000);
    const problems = await overflowSweep(page, ['/admin', '/admin/donations', '/admin/recipients', '/admin/funds/distributions', '/admin/audit'], [360, 768, 1280]);
    expect(problems, 'page-level horizontal scroll').toEqual([]);
  });
});

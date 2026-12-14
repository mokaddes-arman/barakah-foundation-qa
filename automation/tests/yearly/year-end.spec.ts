import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { adHocAccount } from '../../src/config/accounts';
import { recordNewAccount } from '../../src/support/new-accounts';
import { ADMIN_STATE } from '../../src/config/paths';
import { DonorLoginPage, DonorRegisterPage } from '../../src/pages/donor/DonorPages';
import { openCheckout } from '../../src/pages/public/StripeCheckout';
import { AdminPage, RefundForm, clickAndSave, donationDetail, money, type DonationDetail } from '../../src/pages/admin/AdminPages';
import { extractLink, hasMailbox, maskAddress, waitForMail } from '../../src/utils/mail';
import { hasStripeSandbox, stripe } from '../../src/utils/stripe';
import { failIf } from '../../src/utils/blocked';

/**
 * YEARLY year-end run for TC-DP-13-013 ($1,000 Enhanced-access threshold, ET vs UTC), owner decision 2026-12-11 (4):
 * "one run each year". It also proves the boundary half of TC-AP-02-003 (Overview chart = UTC months, while
 * "Gross gifts this month" counts US Eastern months).
 *
 * One per-year donor, a NEW account (+alias "+ye<year>" of the QA Gmail, QA_ACCOUNT_BASE), registered and verified over IMAP
 * (GMAIL_APP_PASSWORD) in the seed phase. Its address and password are derived (adHocAccount), so a fresh CI runner can sign in again; never printed.
 * Phases (picked from the date, QA_YEAR_END_PHASE=seed|check|cleanup overrides; .github/workflows/qa-year-end.yml):
 *  - seed    (Dec 1, any December day before the check window): $500 General Fund, signed in. Idempotent.
 *  - check   (Dec 31 evening ET = Jan 1 UTC; skipped outside that window): the second $500, then the portal, Admin →
 *            Donors and the Overview are read, and both gifts are refunded through the admin ledger.
 *  - cleanup (Jan 2, safety net): refunds any unrefunded gift of the year's alias, expires its open Checkout sessions.
 * QA_YEAR_END_DRY=1 skips every payment and refund (reads only), to check the logic outside the window.
 * The teardown never refunds the seed early: isAutomationAlias() only matches the ORG_EMAIL tags checkout/formula/
 * stripe/pay/guest, and the "QA donor run gifts" step only DNs listed by donor-payments.spec.ts.
 * The docs say "calendar year" without a timezone: the test asserts that portal and Admin agree and records which rule
 * (ET or UTC) the site applies.
 */
test.describe.configure({ timeout: 40 * 60_000 });

const DRY = process.env.QA_YEAR_END_DRY === '1';
const TZ = 'America/New_York';
const parts = (d: Date, timeZone: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(d).map(x => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day) };
};
/** ET date Dec 31 and UTC date Jan 1 (19:00–23:59 ET): a gift now is in December for ET and January for UTC. */
function inWindow(now = new Date()): boolean {
  const et = parts(now, TZ); const utc = parts(now, 'UTC');
  return et.m === 12 && et.d === 31 && utc.m === 1 && utc.d === 1;
}
function phaseOf(now = new Date()): 'seed' | 'check' | 'cleanup' | 'none' {
  const o = process.env.QA_YEAR_END_PHASE;
  if (o === 'seed' || o === 'check' || o === 'cleanup') return o;
  const et = parts(now, TZ);
  if (inWindow(now)) return 'check';
  if (et.m === 12) return 'seed';
  if (et.m === 1 && et.d <= 15) return 'cleanup';
  return 'none';
}
const NOW = new Date();
const PHASE = phaseOf(NOW);
/** The December the run is about (January runs clean up the previous year). */
const YEAR = (() => { const et = parts(NOW, TZ); return et.m === 1 ? et.y - 1 : et.y; })();
/** A brand-new account for this year's run, a +alias of the QA Gmail (QA_ACCOUNT_BASE); address and password are derived (src/config/accounts.ts), so the seed (Dec) and check (Dec 31) runs on different CI runners find the same donor and it never shares a session or credentials with another job. */
const YEAR_DONOR = adHocAccount(`ye${YEAR}`, 'donor', `QA Year End ${YEAR}`);
const ALIAS = YEAR_DONOR.email;
const NAME = YEAR_DONOR.name;
const PASSWORD = YEAR_DONOR.password;
const PAID = (status: string) => !/Pending|Failed|Refunded|Expired|Cancel/i.test(status);

const mask = (t: string) => t.split(ALIAS).join(maskAddress(ALIAS)).split(ALIAS.toLowerCase()).join(maskAddress(ALIAS))
  .split(env.DONOR_EMAIL).join('<DONOR_EMAIL>');
const evidence = (description: string) => { test.info().annotations.push({ type: 'evidence', description: mask(description) }); console.log(`[year-end] ${mask(description)}`); };
const need = <T>(v: T | undefined | null | false | '', why: string): T => { if (!v) failIf(true, `Blocked: ${why}`); return v as T; };

async function fresh(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, baseURL: env.BASE_URL });
  return { ctx, page: await ctx.newPage() };
}
async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  return { ctx, page: await ctx.newPage() };
}
const text = async (p: Page) => (await p.locator('main').innerText()).replace(/\s+/g, ' ');

async function signIn(browser: Browser): Promise<{ ctx: BrowserContext; page: Page; ok: boolean; message: string }> {
  const { ctx, page } = await fresh(browser);
  const l = new DonorLoginPage(page); await l.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await l.signIn(ALIAS, PASSWORD);
  const ok = await page.waitForURL(u => !u.pathname.startsWith('/portal/login'), { timeout: 20_000 }).then(() => true, () => false);
  return { ctx, page, ok, message: ok ? '' : await l.messages() };
}
const VERIFY = /\/api\/auth\/verify-email\?token=/;
async function openVerification(browser: Browser, since: Date): Promise<void> {
  const m = await waitForMail({ to: ALIAS, since, subject: /verify/i, timeoutMs: 240_000 });
  const { ctx, page } = await fresh(browser);
  try { await page.goto(extractLink(m, VERIFY)); await page.waitForLoadState('load'); } finally { await ctx.close(); }
}
/** Signed-in context for the year's donor: registers and verifies it over IMAP the first time (seed phase only). */
async function yearDonor(browser: Browser, mayCreate: boolean): Promise<{ ctx: BrowserContext; page: Page; how: string }> {
  let s = await signIn(browser);
  if (s.ok) return { ...s, how: 'signed in' };
  await s.ctx.close();
  need(mayCreate, `the ${YEAR} year-end donor cannot sign in ("${s.message}"); the seed phase creates it`);
  need(hasMailbox(), 'no QA mailbox (GMAIL_APP_PASSWORD) to verify the year donor');
  let how: string;
  if (/verify your email/i.test(s.message)) {
    // Registered earlier but never verified: resend from the login page.
    const t0 = new Date();
    const r = await signIn(browser);
    await r.page.getByRole('button', { name: /Resend verification email/i }).click();
    await r.page.waitForTimeout(3000); await r.ctx.close();
    await openVerification(browser, t0);
    how = 'verification resent and opened';
  } else {
    let t0 = new Date(); let landed = false; let msg = '';
    for (let attempt = 0; attempt < 2 && !landed; attempt++) {
      // The site's sign-up limit is per IP (~6–8 attempts / 15 min, NOTES 2026-12-09): wait it out once.
      if (attempt) { evidence(`sign-up limited ("${msg}"): waiting 16 minutes once`); await new Promise(r => setTimeout(r, 16 * 60_000)); }
      t0 = new Date();
      const { ctx, page } = await fresh(browser);
      const reg = new DonorRegisterPage(page); await reg.open();
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      await reg.fill({ name: NAME, email: ALIAS, password: PASSWORD, confirm: PASSWORD, consent: true });
      await reg.submit.click();
      landed = await page.waitForURL(/\/portal\/check-email/, { timeout: 60_000 }).then(() => true, () => false);
      msg = landed ? '' : await reg.messages();
      await ctx.close();
      if (!landed && !/Too many sign-up attempts/i.test(msg)) break;
    }
    need(landed, `registration of the ${YEAR} year-end donor did not reach check-email ("${msg}")`);
    recordNewAccount(YEAR_DONOR, `year-end donor for ${YEAR} (TC-DP-13-013; the seed and check runs both use it)`);
    await openVerification(browser, t0);
    how = 'registered and verified over IMAP';
  }
  s = await signIn(browser);
  if (!s.ok) { await s.ctx.close(); throw new Error(`year donor sign-in refused after verification: "${s.message}"`); }
  return { ...s, how };
}

interface Row { id: string; gross: number; date: string; status: string }
/** The year donor's ledger rows (admin search by email). */
async function ledger(a: Page): Promise<Row[]> {
  await a.goto(`/admin/donations?q=${encodeURIComponent(ALIAS)}`);
  await a.getByText(/Showing \d|No matching donations|No donations/).first().waitFor({ timeout: 30_000 });
  const cells = await a.locator('main table').first().locator('tbody tr')
    .evaluateAll(rs => rs.map(r => [...(r as HTMLTableRowElement).cells].map(c => (c.textContent ?? '').replace(/\s+/g, ' ').trim())));
  // Donation ID | Donor | Gross | Fund | Zakat | Restricted | Sponsorship | Date | Payment status | Receipt
  return cells.filter(c => /^DN-/.test(c[0] ?? '')).map(c => ({ id: c[0], gross: money(c[2]), date: c[7], status: c[8] }));
}
const seedRows = (rows: Row[]) => rows.filter(r => r.gross === 500 && PAID(r.status) && r.date.startsWith('Dec ') && r.date.endsWith(String(YEAR)));

/** Pays $500 General Fund as the signed-in year donor; returns the DN. */
async function pay500(page: Page): Promise<string> {
  let dn = '';
  page.on('request', r => { dn ||= r.url().match(/[?&]donation=(DN-\w+)/)?.[1] ?? ''; });
  const c = await openCheckout(page, { cause: 'General', amount: '500', frequency: 'One-Time', name: NAME, email: ALIAS });
  dn ||= (await c.cancelUrl())?.match(/[?&]donation=(DN-\w+)/)?.[1] ?? '';
  expect(dn, 'DN-… reference in the Checkout back link').toMatch(/^DN-/);
  evidence(`Checkout opened for ${dn} (session ${c.sessionId().slice(0, 14)}…)`);
  await c.payWithCard('4242424242424242', NAME);
  await page.waitForURL(u => !/checkout\.stripe\.com/.test(u.href), { timeout: 120_000 });
  await page.waitForLoadState('load');
  return dn;
}
async function settled(a: Page, dn: string, ms = 240_000): Promise<DonationDetail | null> {
  const end = Date.now() + ms; let d: DonationDetail | null = null;
  while (Date.now() < end) { d = await donationDetail(a, dn); if (d && d.credited > 0) return d; await a.waitForTimeout(5000); }
  return d;
}
async function refund(a: Page, dn: string, why: string): Promise<string> {
  if (DRY) return `${dn}: would refund (dry run)`;
  const f = new RefundForm(a); await f.open();
  if (!(await f.options()).some(o => o.label.startsWith(dn + ' '))) return `${dn}: not listed as refundable`;
  await f.fill(dn, `QA ${YEAR} year-end ${why}`);
  await clickAndSave(a, f.submit);
  let d: DonationDetail | null = null;
  for (let i = 0; i < 12; i++) { await a.waitForTimeout(5000); d = await donationDetail(a, dn); if (d && !/No refund rows/.test(d.refunds)) break; }
  return `${dn}: ${d && !/No refund rows/.test(d.refunds) ? 'refunded' : 'refund row not seen yet'}`;
}

interface Access { adminRow: string; adminEnhanced: boolean; adminYtd: number; portalAccess: string; portalEnhanced: boolean; portalYtd: number }
async function access(a: Page, p: Page): Promise<Access> {
  await a.goto(`/admin/donors?q=${encodeURIComponent(ALIAS)}`); await a.waitForLoadState('networkidle').catch(() => undefined);
  const row = a.locator('main table tbody tr').filter({ hasText: ALIAS }).first();
  const adminRow = (await row.count()) ? (await row.innerText()).replace(/\s+/g, ' ').trim() : '';
  await p.goto('/portal/account'); await p.waitForLoadState('load');
  const portalAccess = (await text(p)).match(/Impact access \S+(?: [A-Z][a-z]+ donor| sponsor)?/)?.[0] ?? '';
  await p.goto('/portal'); await p.waitForLoadState('load');
  const portalYtd = money((await text(p)).match(/Total giving this year (\$[\d,.]+)/)?.[1]);
  return {
    adminRow, adminEnhanced: /Yes —/.test(adminRow), adminYtd: money(adminRow.match(/\$[\d,]+\.\d{2}/)?.[0]),
    portalAccess, portalEnhanced: /Impact access Enhanced/.test(portalAccess), portalYtd,
  };
}
const fmt = (x: Access) => `admin YTD $${x.adminYtd} enhanced ${x.adminEnhanced} ("${x.adminRow.replace(/^.*?\$/, '$').slice(0, 80)}"); portal "${x.portalAccess}", this year $${x.portalYtd}`;

interface Overview { thisMonth: number; labels: string[]; bars: number[] }
const dollars = (s: string) => (/k$/i.test(s) ? money(s) * 1000 : money(s));
async function overview(a: Page): Promise<Overview> {
  const o = new AdminPage(a, '/admin'); await o.open();
  const t = await o.bodyText();
  const seg = t.split('Gross gifts, last 6 months')[1] ?? '';
  const m = seg.match(/((?:\$[\d,.]+k?\s+){6})((?:[A-Z][a-z]{2}\s+){5}[A-Z][a-z]{2})\b/);
  return {
    thisMonth: money(t.match(/Gross gifts this month (\$[\d,.]+)/)?.[1]),
    bars: (m?.[1].trim().split(/\s+/) ?? []).map(dollars), labels: m?.[2].trim().split(/\s+/) ?? [],
  };
}
const utcMonth = (d = new Date()) => d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });

test.describe('Year-end seed (December)', () => {
  test(...tc('TC-DP-13-013', `seed: ${YEAR} year donor (+ye${YEAR}) gives $500 General Fund in December`), async ({ browser }) => {
    test.skip(PHASE !== 'seed', `Not the seed phase (phase ${PHASE})`);
    const d = await yearDonor(browser, true);
    const a = await admin(browser);
    try {
      evidence(`year donor: ${d.how}`);
      let seeds = seedRows(await ledger(a.page));
      if (seeds.length) evidence(`already seeded: ${seeds.map(r => `${r.id} ${r.date} ${r.status}`).join(', ')}`);
      else if (DRY) evidence('dry run: would pay $500 General Fund now');
      else {
        const dn = await pay500(d.page);
        const det = await settled(a.page, dn);
        evidence(`${dn}: ${det?.status ?? 'missing'}, credited $${det?.credited ?? 0}`);
        expect(det?.credited ?? 0, `${dn} credited to the General Fund`).toBeGreaterThan(0);
        seeds = seedRows(await ledger(a.page));
      }
      const x = await access(a.page, d.page);
      evidence(`after the seed: ${fmt(x)}`);
      if (!DRY) {
        expect(seeds.length, 'one paid $500 December gift').toBeGreaterThanOrEqual(1);
        expect.soft(seeds.length, 'not seeded twice').toBe(1);
        expect(x.adminEnhanced, 'not enhanced at $500').toBe(false);
        expect(x.portalEnhanced, 'portal agrees: not enhanced').toBe(false);
        expect(x.adminYtd, 'admin YTD includes the seed').toBeCloseTo(500 * seeds.length, 2);
      }
    } finally { await a.ctx.close(); await d.ctx.close(); }
  });
});

test.describe('Year-end check (Dec 31 evening ET = Jan 1 UTC)', () => {
  test(...tc('TC-DP-13-013', 'check: second $500 at Dec 31 evening ET (= Jan 1 UTC); portal and Admin → Donors agree; rule recorded; both refunded',
    ['TC-AP-02-003']), async ({ browser }) => {
    test.skip(PHASE !== 'check', `Not the check phase (phase ${PHASE})`);
    const live = inWindow();
    test.skip(!live && !DRY, 'Outside the window "ET Dec 31 and UTC Jan 1" (19:00–23:59 ET on Dec 31): the gift would not straddle the years');
    const d = await yearDonor(browser, false);
    const a = await admin(browser);
    const done: string[] = [];
    let dn2 = '';
    try {
      const seeds = seedRows(await ledger(a.page));
      need(seeds.length, `no paid $500 December ${YEAR} seed gift for the year donor (seed phase)`);
      const o0 = await overview(a.page);
      const x0 = await access(a.page, d.page);
      evidence(`window ${live ? 'open' : 'CLOSED (dry run)'}; now ${NOW.toISOString()}; seed ${seeds.map(r => r.id).join(', ')}; before: ${fmt(x0)}; Overview this month $${o0.thisMonth}, chart ${o0.labels.map((l, i) => `${l} $${o0.bars[i]}`).join(' · ')}`);
      // TC-AP-02-003: six bars, the last one is the current UTC month.
      expect(o0.labels, 'six month labels').toHaveLength(6);
      expect(o0.bars, 'six bars').toHaveLength(6);
      expect(o0.labels[5], 'last bar = current UTC month').toBe(utcMonth());
      if (DRY) { evidence('dry run: second $500 not paid; rule not decided'); return; }

      dn2 = await pay500(d.page);
      const det = await settled(a.page, dn2);
      evidence(`${dn2}: ${det?.status ?? 'missing'}, credited $${det?.credited ?? 0}, ledger date ${(await ledger(a.page)).find(r => r.id === dn2)?.date}`);
      expect(det?.credited ?? 0, `${dn2} credited`).toBeGreaterThan(0);
      let x = x0;
      for (let i = 0; i < 12; i++) { x = await access(a.page, d.page); if (x.adminYtd !== x0.adminYtd || x.adminEnhanced !== x0.adminEnhanced) break; await a.page.waitForTimeout(5000); }
      const o1 = await overview(a.page);
      const rule = x.adminYtd >= 999.99 ? 'ET (US Eastern calendar year)' : 'UTC calendar year';
      evidence(`after ${dn2}: ${fmt(x)}; Overview this month $${o0.thisMonth} → $${o1.thisMonth}; chart ${o1.labels.map((l, i) => `${l} $${o1.bars[i]}`).join(' · ')}; site rule: ${rule}`);

      // TC-DP-13-013: the portal and Admin → Donors apply the same rule (the docs don't name a timezone).
      expect(x.portalEnhanced, 'portal and Admin → Donors agree on Enhanced access').toBe(x.adminEnhanced);
      expect(x.portalYtd, 'portal "this year" total = Admin YTD').toBeCloseTo(x.adminYtd, 2);
      expect.soft(x.adminEnhanced, `Enhanced access follows the YTD total under the site's own rule (${rule})`).toBe(x.adminYtd >= 999.99);
      // TC-AP-02-003 boundary: the gift is in the UTC-January bar, while "Gross gifts this month" (ET) is December's.
      expect(o1.labels[5], 'last bar is January (UTC)').toBe('Jan');
      const tol = o1.bars.some(b => b >= 1000) ? 100 : 0.01; // the chart may abbreviate large values ("$1.2k")
      expect(Math.abs(o1.bars[5] - o0.bars[5] - 500), 'the gift adds $500 to the January (UTC) bar').toBeLessThanOrEqual(tol);
      expect.soft(Math.abs(o1.bars[4] - o0.bars[4]), 'December (UTC) bar unchanged').toBeLessThanOrEqual(tol);
      expect(o1.thisMonth - o0.thisMonth, '"Gross gifts this month" (ET December) includes the gift').toBeCloseTo(500, 2);
    } finally {
      if (!DRY) {
        if (dn2) done.push(await refund(a.page, dn2, 'refund (check gift)'));
        for (const r of seedRows(await ledger(a.page))) done.push(await refund(a.page, r.id, 'refund (seed gift)'));
        evidence(`refunds: ${done.join('; ') || '-'}`);
      }
      await a.ctx.close(); await d.ctx.close();
    }
  });
});

test.describe('Year-end cleanup (January safety net)', () => {
  test(...tc('TC-DP-13-013', `cleanup: refund any unrefunded ${YEAR} year-end gift, expire open sessions`), async ({ browser }) => {
    test.skip(PHASE !== 'cleanup', `Not the cleanup phase (phase ${PHASE})`);
    const a = await admin(browser);
    try {
      const rows = await ledger(a.page);
      const open = rows.filter(r => PAID(r.status));
      const out: string[] = [];
      for (const r of open) out.push(await refund(a.page, r.id, 'cleanup refund (safety net)'));
      let expired: string[] = [];
      if (hasStripeSandbox()) {
        const sessions = (await stripe.sessionsSince(Date.now() / 1000 - 45 * 86400))
          .filter(s => !s.livemode && s.status === 'open' && (s.customer_details?.email ?? s.customer_email ?? '').toLowerCase() === ALIAS.toLowerCase());
        if (!DRY) for (const s of sessions) await stripe.expire(s.id).catch(() => undefined);
        expired = sessions.map(s => `${s.id.slice(0, 14)}…`);
      }
      evidence(`${rows.length} ledger row(s) of the ${YEAR} year donor; unrefunded paid: ${open.map(r => `${r.id} ${r.date} ${r.status}`).join(', ') || '-'}; ${out.join('; ') || 'nothing to refund'}; open sessions ${DRY ? 'found' : 'expired'}: ${expired.join(', ') || '-'}`);
      if (!DRY) expect((await ledger(a.page)).filter(r => PAID(r.status)).map(r => r.id), 'no unrefunded year-end gift left').toEqual([]);
    } finally { await a.ctx.close(); }
  });
});

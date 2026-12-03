import type { APIResponse, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { DonatePage } from '../../src/pages/public/PublicPages';
import { StripeCheckout, openCheckout, type CheckoutOptions } from '../../src/pages/public/StripeCheckout';
import { AdminPage, DonationsPage, money } from '../../src/pages/admin/AdminPages';
import { captureAction, replay, setField, dropField, type CapturedAction } from '../../src/utils/multipart';

/**
 * WEEKLY: donate flows that open a Stripe test-mode Checkout session. Each opened session leaves one unpaid
 * "Pending" ledger row (~18 per run). Payments are never completed: Stripe isn't set up for real payments yet and its
 * bot protection blocks automated payment (NOTES 2026-12-02). Gifts use a dedicated QA alias (+checkout@), $1–$5 amounts.
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 180_000 });

const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });
// A dedicated QA alias, NOT the QA donor: an unpaid donate submission overwrites the name on the donor record
// that owns the email (finding O31), so these tests must not touch the QA donor's profile.
const donorEmail = () => env.ORG_EMAIL.replace(/\+[^@]*@/, '+checkout@');

/** Fills the form and clicks Pay; returns the Checkout page once Stripe has loaded. */
const toCheckout = (page: Page, o: Omit<CheckoutOptions, 'email'> & { email?: string } = {}): Promise<StripeCheckout> =>
  openCheckout(page, { ...o, email: o.email ?? donorEmail() });
/** Captures (and aborts) a valid donate server action. */
async function captureDonate(page: Page): Promise<CapturedAction> {
  const d = new DonatePage(page); await d.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await d.selectCause('Education');
  await d.otherAmount.fill('5');
  await d.fillDonor('QA Weekly Replay', donorEmail());
  return captureAction(page, '/donate', () => d.pay.click());
}
/** True when the server answered with a redirect to Stripe Checkout (a session was created). */
async function createdSession(res: APIResponse): Promise<boolean> {
  const where = `${res.headers()['x-action-redirect'] ?? ''} ${res.headers()['location'] ?? ''}`;
  return /checkout\.stripe\.com/.test(where) || /checkout\.stripe\.com/.test(await res.text().catch(() => ''));
}
/** Ledger date label for today, e.g. "Dec 3, 2026". */
const todayLabel = () => new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

test.describe('BS-05 To Stripe Checkout (test mode, never paid)', () => {
  test(...tc('TC-BS-05-020', 'amount, USD, fund line, test mode and prefilled email on Checkout'), async ({ page }) => {
    const s = await toCheckout(page, { cause: 'Education', amount: '5' });
    expect(s.isTestMode(), `session ${s.sessionId().slice(0, 12)}…`).toBe(true);
    const t = await s.summaryText();
    expect(t).toContain('Education');
    expect(await s.amount()).toBe('$5.00');
    expect.soft(await s.prefilledEmail(), 'prefilled email').toBe(donorEmail());
    evidence(`Checkout: ${t.slice(0, 120)}`);
  });

  test(...tc('TC-BS-05-018', 'only name + email filled'), async ({ page }) => {
    const s = await toCheckout(page, { amount: '1' });
    expect(s.isTestMode()).toBe(true);
    expect(await s.amount()).toBe('$1.00');
  });

  test(...tc('TC-BS-05-043', 'Stripe side: "Sandbox" badge (the /donate notice is checked daily)'), async ({ page }) => {
    const s = await toCheckout(page, { amount: '1' });
    expect(await s.summaryText()).toMatch(/\bSandbox\b/);
  });

  test(...tc('TC-BS-05-029', 'Back from Checkout; the session stays unpaid'), async ({ page, browser }) => {
    const s = await toCheckout(page, { amount: '2' });
    const cancel = await s.cancelUrl();
    evidence(`cancel URL: ${cancel}`);
    await page.goBack();
    await expect(page).toHaveURL(/\/donate/);
    const ctx = await browser.newContext({ storageState: ADMIN_STATE });
    const a = await ctx.newPage();
    const l = new DonationsPage(a); await l.open();
    const newest = (await l.bodyRows().first().innerText()).replace(/\s+/g, ' ');
    evidence(`newest ledger row: ${newest.slice(0, 120)}`);
    expect(newest, 'abandoned gift is not marked paid').not.toMatch(/\b(Completed|Confirmed|Paid|Succeeded)\b/i);
    const o = new AdminPage(a, '/admin'); await o.open();
    expect((await o.bodyText()).match(/Gross gifts this month \$([\d,.]+)/)?.[1], 'Overview gross unchanged').toBe('0.00');
    await ctx.close();
  });

  test(...tc('TC-BS-05-046'), async ({ page }) => {
    const d = new DonatePage(page); await d.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await d.otherAmount.fill('1');
    await d.fillDonor('QA Weekly Double', donorEmail());
    let posts = 0;
    page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/donate')) posts++; });
    await d.pay.dblclick();
    await new StripeCheckout(page).waitUntilLoaded();
    evidence(`donate POSTs from the double-click: ${posts}`);
    expect(posts, 'one checkout request').toBe(1);
  });

  test(...tc('TC-BS-05-052', 'back from Checkout, change the amount, continue again'), async ({ page }) => {
    const first = await toCheckout(page, { amount: '3' });
    const id1 = first.sessionId();
    await page.goBack();
    const d = new DonatePage(page);
    await expect(d.pay).toBeVisible();
    await d.otherAmount.fill('4');
    await d.fillDonor('QA Weekly Back', donorEmail());
    await d.pay.click();
    const second = new StripeCheckout(page); await second.waitUntilLoaded();
    expect(second.sessionId(), 'a new session').not.toBe(id1);
    expect(await second.amount(), 'new amount').toBe('$4.00');
  });

  test(...tc('TC-BS-05-054', 'emoji and RTL names reach Checkout; 256-char name handled'), async ({ page }) => {
    for (const name of ['Zaid 😊', 'محمد عبد الله']) {
      const s = await toCheckout(page, { amount: '1', name });
      expect(s.isTestMode(), name).toBe(true);
    }
    const d = new DonatePage(page); await d.open();
    await d.otherAmount.fill('1');
    await d.fillDonor('Q'.repeat(256), donorEmail());
    const max = await d.fullName.getAttribute('maxlength');
    evidence(`name field maxlength: ${max ?? 'none'}; kept ${(await d.fullName.inputValue()).length} chars`);
    await d.pay.click();
    const reached = await page.waitForURL(/checkout\.stripe\.com/, { timeout: 30_000 }).then(() => true, () => false);
    const msg = reached ? '' : (await d.main.innerText()).match(/[^.]*(name|characters|long)[^.]*\./i)?.[0] ?? '';
    evidence(`256-char name: ${reached ? 'accepted (Checkout opened)' : `rejected: "${msg}"`}`);
    expect(reached || !!msg, 'over-length name either accepted or rejected with a message').toBe(true);
  });

  test(...tc('TC-BS-05-055', 'plus tag and case kept in the prefilled email (history linking needs a paid gift)'), async ({ page }) => {
    const email = donorEmail().replace(/^([^+@]+)/, m => m.toUpperCase()).replace('@', `+bs${Date.now() % 1000}@`).replace(/\+[^+]*(\+bs)/, '$1');
    const s = await toCheckout(page, { amount: '1', email });
    const pre = await s.prefilledEmail();
    evidence(`typed ${email.replace(/^[^@]+/, '…')} → Checkout shows ${pre.replace(/^[^@]+/, '…')}`);
    expect(pre.toLowerCase()).toBe(email.toLowerCase());
    expect(pre).toContain('+bs');
  });

  test(...tc('TC-BS-05-064', 'analytics requests during the donate submit'), async ({ page }) => {
    const leaks: string[] = [];
    const name = 'QA Analytics Probe';
    page.on('request', r => {
      if (!/google-analytics|googletagmanager|doubleclick|facebook|clarity|hotjar|segment/.test(r.url())) return;
      const blob = `${r.url()} ${r.postData() ?? ''}`;
      for (const v of [donorEmail(), encodeURIComponent(donorEmail()), name, encodeURIComponent(name)]) if (blob.includes(v)) leaks.push(`${new URL(r.url()).host} carries "${v.slice(0, 12)}…"`);
    });
    await toCheckout(page, { amount: '1', name });
    expect(leaks).toEqual([]);
  });
});

test.describe('BS-05 Server-side validation of the donate action (nothing should reach Stripe)', () => {
  test(...tc('TC-BS-05-057'), async ({ page }) => {
    const cap = await captureDonate(page);
    const variants: Array<[string, CapturedAction]> = [
      ['amount 0', setField(cap, 'amount', '0')],
      ['amount -5', setField(cap, 'amount', '-5')],
      ['amount NaN', setField(cap, 'amount', 'NaN')],
      ['fund unknown', setField(cap, 'cause', 'qa-unknown-fund')],
      ['frequency weekly', setField(cap, 'frequency', 'weekly')],
      ['email missing', dropField(cap, 'email')],
    ];
    for (const [name, a] of variants) {
      const res = await replay(page.request, a);
      const made = await createdSession(res);
      evidence(`${name} → HTTP ${res.status()}${made ? ' → STRIPE SESSION CREATED' : ''}`);
      expect.soft(made, `${name} reached Stripe`).toBe(false);
      expect.soft(res.status(), `${name}: no 500`).toBeLessThan(500);
    }
  });

  test(...tc('TC-BS-05-058', 'forged Origin on the real donate action'), async ({ page }) => {
    const cap = await captureDonate(page);
    const res = await replay(page.request, cap, { origin: 'https://evil.example' });
    evidence(`forged Origin → HTTP ${res.status()}`);
    expect(await createdSession(res), 'cross-origin donate created a Stripe session').toBe(false);
  });

  test(...tc('TC-BS-05-050', 'server half: $0.49 and $0.50 replayed'), async ({ page }) => {
    const cap = await captureDonate(page);
    const r49 = await replay(page.request, setField(cap, 'amount', '0.49'));
    const r50 = await replay(page.request, setField(cap, 'amount', '0.50'));
    const [s49, s50] = [await createdSession(r49), await createdSession(r50)];
    evidence(`$0.49 → ${s49 ? 'Stripe session' : `refused (HTTP ${r49.status()})`}; $0.50 → ${s50 ? 'Stripe session' : `refused (HTTP ${r50.status()})`}`);
    expect(s49, '$0.49 reached Stripe').toBe(false);
  });

  test(...tc('TC-BS-05-051', 'server half: formats replayed (summary and Stripe amount must agree)'), async ({ page }) => {
    const cap = await captureDonate(page);
    const out: string[] = [];
    for (const v of ['1,000', ' 100 ', '0100', '1e2', '100.', '１００']) {
      const res = await replay(page.request, setField(cap, 'amount', v));
      out.push(`"${v}" → ${await createdSession(res) ? 'Stripe session' : `refused (${res.status()})`}`);
      expect.soft(res.status(), `"${v}": no 500`).toBeLessThan(500);
    }
    evidence(out.join(' | '));
  });

  test(...tc('TC-BS-05-045', 'extra currency/price fields injected into the real request'), async ({ page }) => {
    const d = new DonatePage(page); await d.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await d.amount(100).click();
    await d.fillDonor('QA Weekly Tamper', donorEmail());
    await page.route(u => u.pathname === '/donate', async (route, req) => {
      if (req.method() !== 'POST') return route.continue();
      const { parseMultipart, buildMultipart } = await import('../../src/utils/multipart');
      const parts = parseMultipart(req.postDataBuffer()!, (await req.allHeaders())['content-type']);
      const prefix = parts.map(p => /^(_?\d+_)/.exec(p.name)?.[1]).find(Boolean) || '';
      for (const [k, v] of [['currency', 'eur'], ['unit_amount', '1'], ['price', '1'], ['mode', 'setup']]) parts.splice(parts.findIndex(p => p.name === '0'), 0, { name: `${prefix}${k}`, data: Buffer.from(v) });
      const { body, contentType } = buildMultipart(parts);
      await route.continue({ postData: body, headers: { ...(await req.allHeaders()), 'content-type': contentType } });
    });
    await d.pay.click();
    const s = new StripeCheckout(page); await s.waitUntilLoaded();
    expect(await s.amount(), 'Stripe amount follows the chosen $100, not the injected price').toBe('$100.00');
    expect(await s.summaryText()).not.toMatch(/€|EUR/);
  });

  test(...tc('TC-BS-05-013', 'Other = 1,000,000,000 → graceful error, no session'), async ({ page }) => {
    const d = new DonatePage(page); await d.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await d.otherAmount.fill('1000000000');
    await d.fillDonor('QA Weekly Huge', donorEmail());
    const statuses: number[] = [];
    page.on('response', r => { if (r.request().method() === 'POST' && r.url().endsWith('/donate')) statuses.push(r.status()); });
    await d.pay.click();
    const reached = await page.waitForURL(/checkout\.stripe\.com/, { timeout: 20_000 }).then(() => true, () => false);
    const msg = (await page.locator('main').innerText().catch(() => '')).match(/[^.]*(maximum|too large|limit|exceed|amount)[^.]*\./i)?.[0] ?? '';
    evidence(`reached Stripe: ${reached}; POST statuses: ${statuses.join(',')}; message: "${msg}"`);
    expect(statuses.every(s => s < 500), 'no 500').toBe(true);
    expect(reached ? true : !!msg, 'clear message when refused').toBe(true);
  });
});

test.describe('AP-03 Donor export with a formula-like name', () => {
  test(...tc('TC-AP-03-010', 'one unpaid Checkout as "=HYPERLINK(…)" on a dedicated QA alias (+formula@), then the export'), async ({ page, browser }) => {
    // O31: an unpaid donate submission sets the name on the donor record of that email, which is what this case needs.
    const email = env.ORG_EMAIL.replace(/\+[^@]*@/, '+formula@');
    const name = '=HYPERLINK("https://qa.invalid","QA formula")';
    await toCheckout(page, { cause: 'Education', amount: '1', name, email });
    const ctx = await browser.newContext({ storageState: ADMIN_STATE });
    const admin = await ctx.newPage();
    await new AdminPage(admin, '/admin/donors').open();
    const csv = await (await admin.request.get('/admin/donors/export')).text();
    const line = csv.split(/\r?\n/).find(l => l.toLowerCase().includes(email.toLowerCase())) ?? '';
    evidence(`export line for the alias: ${line.replace(email, '<alias>').slice(0, 160) || '(donor not in the export)'}`);
    expect(line, 'formula donor in the export').not.toBe('');
    // A cell is risky when it (quotes stripped) starts with = + - @ ; neutralised cells start with a quote or space.
    const cells = line.match(/("([^"]|"")*"|[^,]*)/g)!.filter(c => c !== '').map(c => c.replace(/^"|"$/g, '').replace(/""/g, '"'));
    expect(cells.filter(c => /^[=+\-@\t\r]/.test(c)), 'formula cell left as-is (spreadsheet would run it)').toEqual([]);
    await ctx.close();
  });
});

test.describe('AP-04 Unpaid sessions after this run', () => {
  test(...tc('TC-AP-04-003', 'after this run\'s abandoned sessions (declined-card half needs a completed checkout)'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE });
    const page = await ctx.newPage();
    const l = new DonationsPage(page);
    const rows = await l.allRows();
    evidence(`ledger rows now: ${rows.length}`);
    // Every QA Checkout this weekly run opened is unpaid, so none of its rows may be marked paid.
    const runRows = rows.filter(r => /QA Weekly|QA formula/i.test(r.donor) && !/QA Weekly Pay/i.test(r.donor) && r.date === todayLabel());
    expect(runRows.filter(r => /\b(Completed|Confirmed|Paid|Succeeded)\b/i.test(r.status)), 'abandoned sessions marked paid').toEqual([]);
    // Overview counts completed gifts only: it must equal the confirmed rows of this month (guided payment runs add some).
    const month = new Date().toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
    const year = String(new Date().getUTCFullYear());
    const confirmed = rows.filter(r => /\b(Completed|Confirmed|Paid|Succeeded)\b/i.test(r.status) && r.date.startsWith(month) && r.date.endsWith(year));
    const expected = confirmed.reduce((t, r) => t + money(r.gross), 0);
    const o = new AdminPage(page, '/admin'); await o.open();
    const shown = money((await o.bodyText()).match(/Gross gifts this month (\$[\d,.]+)/)?.[1]);
    evidence(`Overview gross $${shown.toFixed(2)}; confirmed rows this month ${confirmed.length} = $${expected.toFixed(2)}`);
    expect(shown, 'Overview gross = confirmed gifts this month (pending rows excluded)').toBeCloseTo(expected, 2);
    await ctx.close();
  });
});

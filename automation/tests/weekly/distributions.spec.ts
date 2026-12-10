import fs from 'fs';
import os from 'os';
import path from 'path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE, ORG_B_STATE } from '../../src/config/paths';
import { DISTRIBUTION_AMOUNT, DISTRIBUTION_ORG } from '../../src/data/float';
import { AdminPage, AuditTrailPage, DistributionsPage, RecipientsPage, adminSession, fundBalances, money } from '../../src/pages/admin/AdminPages';
import { OrgFundsPage } from '../../src/pages/org/OrgPages';
import { orgPage } from '../../src/support/sessions';
import { captureAction, replay, setField, type CapturedAction } from '../../src/utils/multipart';
import { formatAxe, seriousViolations } from '../../src/utils/a11y';
import { horizontalOverflow, PHONE_WIDTHS } from '../../src/utils/layout';

/**
 * WEEKLY fund distributions (owner decision 2026-12-07: "weekly $0.01 + QA float").
 * Safety rules:
 *  - ONE real distribution per run: $0.01 from Education to QA Test Organization (RO-3E03AEEA) only. Distributions
 *    cannot be deleted, so it stays in the list for good. It is paid from the QA float (src/data/float.ts) that global
 *    teardown keeps unrefunded. The real partner RO-480641A1 is never selected.
 *  - Every other case is a probe the server should REFUSE: the request is captured from the form (aborted, never sent)
 *    and replayed altered. Probes carry "QA <stamp> probe …" in Purpose, so a wrongly accepted one is identifiable; each
 *    would cost at most $0.01 of the float.
 *  - Not automated (would spend the float or disturb other suites): TC-AP-05-021 (concurrent overdraw), TC-AP-05-024
 *    (suspend an org with distributions), the "record exactly the available balance" half of TC-AP-05-015, a 1990
 *    issue date and a partial Schedule F block (both may be valid by design and would record another row).
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 240_000 });

const RUN = process.env.QA_RUN_ID || 'local';
const STAMP = (process.env.QA_RUN_ID || `local${Date.now()}`).replace(/\D/g, '').slice(0, 12);
const PURPOSE = `QA ${STAMP} weekly distribution test (not a real transfer)`;
const PROBE = (what: string) => `QA ${STAMP} probe ${what} (must be refused)`;
const SCHEDULE_F = { localCurrencyAmount: '1.20', exchangeRate: '120', exchangeRateDate: '' }; // rate date = yesterday
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });

/** Run state shared by later tests; kept in a temp file because Playwright restarts the worker after a failure. */
const STATE = path.join(os.tmpdir(), `barakah-distributions-${RUN}.json`);
type State = { ds?: string; issued?: string; today?: string; eduBefore?: number; eduAfterRecord?: number; availAfterRecord?: number; confirmed?: string; confirmCap?: string };
const state: State = new Proxy(fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {}, {
  set(t, k, v) { t[k as string] = v; fs.writeFileSync(STATE, JSON.stringify(t)); return true; },
});

async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page; d: DistributionsPage }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  const page = await ctx.newPage();
  const d = new DistributionsPage(page); await d.open();
  return { ctx, page, d };
}
/** Server "today" (the Issue date input's max), and the day before / after it. */
async function days(d: DistributionsPage): Promise<{ today: string; yesterday: string; tomorrow: string }> {
  const today = (await d.form.locator('[name="issuedOn"]').getAttribute('max')) || new Date().toISOString().slice(0, 10);
  const shift = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  return { today, yesterday: shift(-1), tomorrow: shift(1) };
}
/** Captures (aborts) a valid Record distribution request for a probe; nothing reaches the server. */
async function captureRecord(d: DistributionsPage, what: string, fund = 'Education'): Promise<CapturedAction> {
  const { today } = await days(d);
  await d.fill({ org: DISTRIBUTION_ORG, fund, amount: DISTRIBUTION_AMOUNT, purpose: PROBE(what), issuedOn: today, method: 'Bank transfer' });
  return captureAction(d.page, d.path, () => d.submit.click());
}
/** Replays a probe and reports whether it left a trace (a row with the probe text, or a balance change). */
async function probe(request: BrowserContext['request'], d: DistributionsPage, cap: CapturedAction, what: string, fund = 'Education') {
  const before = await d.available(fund);
  const res = await replay(request, cap);
  const body = (await res.text()).replace(/\s+/g, ' ');
  await d.page.waitForTimeout(1500);
  const row = await d.rowWith(PROBE(what));
  const after = await d.available(fund);
  const message = body.match(/(Enter|Choose|Amount|Zakat|exceeds|available|must|invalid|not |only )[^"\\<]{0,120}/i)?.[0] ?? '';
  return { status: res.status(), recorded: !!row, moved: Math.abs(after - before) > 0.001, message, row };
}

test.describe('AP-05 / OP-07 Fund distributions (weekly, $0.01 to QA Org A)', () => {
  test(...tc('TC-AP-05-007', `$${DISTRIBUTION_AMOUNT} Education to ${DISTRIBUTION_ORG} with Schedule F values (doc: $50 to "QA Test Orphanage")`), async ({ browser }) => {
    const a = await admin(browser);
    const avail = await a.d.available('Education');
    test.skip(avail < Number(DISTRIBUTION_AMOUNT), `Blocked: Education has $${avail.toFixed(2)} available; the QA float is exhausted (top up with a sandbox gift, see src/data/float.ts)`);
    expect(await a.d.optionTexts(a.d.org), 'QA Org A offered').toContain(DISTRIBUTION_ORG);
    const { today, yesterday } = await days(a.d);
    state.today = today;
    state.eduBefore = (await fundBalances(a.page)).Education;
    await a.d.open();
    await a.d.fill({ org: DISTRIBUTION_ORG, fund: 'Education', amount: DISTRIBUTION_AMOUNT, purpose: PURPOSE, issuedOn: today, method: 'Bank transfer', ...SCHEDULE_F, exchangeRateDate: yesterday });
    const saved = a.page.waitForResponse(r => r.request().method() === 'POST', { timeout: 30_000 });
    await a.d.submit.click();
    await saved; await a.page.waitForLoadState('load');
    await expect(a.page.getByText('Distribution recorded. The organization can now confirm receipt.')).toBeVisible();
    const row = await a.d.rowWith(PURPOSE);
    evidence(row ? Object.values(row).join(' | ') : 'no row');
    expect(row, 'row for this run').toBeTruthy();
    state.ds = row!.id; state.issued = row!.issued;
    expect(row!.id).toMatch(/^DS-[0-9A-F]{8}$/);
    expect(row!.org).toBe(DISTRIBUTION_ORG);
    expect(row!.fundPurpose).toBe(`Education ${PURPOSE}`);
    expect(row!.amount).toBe(`$${DISTRIBUTION_AMOUNT}`);
    expect(row!.issued, 'issued date (no timezone shift) and method').toBe(`${new Date(`${today}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })} Bank transfer`);
    expect(row!.receipt).toBe('Awaiting confirmation');
    await a.ctx.close();
  });

  test(...tc('TC-AP-05-008', 'balance card and "available" drop by exactly $0.01 at recording (confirmation half: TC-OP-07-003)'), async ({ browser }) => {
    test.skip(!state.ds, 'Blocked: TC-AP-05-007 did not record');
    const a = await admin(browser);
    state.availAfterRecord = await a.d.available('Education');
    state.eduAfterRecord = (await fundBalances(a.page)).Education;
    evidence(`Education card ${state.eduBefore} → ${state.eduAfterRecord}; available now ${state.availAfterRecord}`);
    expect(state.eduAfterRecord! - state.eduBefore!, 'card').toBeCloseTo(-Number(DISTRIBUTION_AMOUNT), 2);
    expect(state.availAfterRecord, '"available" = card').toBeCloseTo(state.eduAfterRecord!, 2);
    await a.ctx.close();
  });

  test(...tc('TC-AP-05-022', 'newest "Distribution issued" entry'), async ({ browser }) => {
    test.skip(!state.ds, 'Blocked: TC-AP-05-007 did not record');
    const a = await admin(browser);
    const audit = new AuditTrailPage(a.page); await audit.open();
    const entry = (await audit.rows().allInnerTexts()).slice(0, 20).map(r => r.replace(/\s+/g, ' ')).find(r => /Distribution issued/i.test(r)) ?? '';
    evidence(entry || 'no entry');
    expect(entry, 'audited with the acting admin').toMatch(/Super Admin .*Distribution issued to a recipient organization .*distribution [0-9a-f-]{36}/);
    expect(entry, 'no banking details').not.toMatch(/account|IBAN|routing|swift/i);
    // Expected: the entry names the organization, fund and amount (or the DS-… reference). Observed: internal UUID only.
    expect.soft(entry, 'org, fund and amount in the audit entry').toMatch(new RegExp(`(RO-3E03AEEA|QA Test Organization).*(Education).*\\$${DISTRIBUTION_AMOUNT}|${state.ds}`));
    await a.ctx.close();
  });

  test(...tc('TC-OP-07-001', 'QA Org A sees this run\'s distribution as awaiting confirmation'), async ({ browser }) => {
    test.skip(!state.ds, 'Blocked: TC-AP-05-007 did not record');
    const page = await orgPage(browser, 'A');
    const f = new OrgFundsPage(page); await f.open();
    const card = (await f.card(state.ds!).innerText()).replace(/\s+/g, ' ');
    evidence(card.slice(0, 300));
    expect(card).toContain(`Distribution ${state.ds}`);
    expect(card).toContain(`Amount sent $${DISTRIBUTION_AMOUNT}`);
    expect(card).toContain(`Purpose ${PURPOSE}`);
    expect(card).toMatch(/Fund \/ program · issued Education · \w{3} \d{1,2}, \d{4}/);
    expect.soft(card, 'payment method shown to the org').toMatch(/Bank transfer/);
    await page.goto('/organization');
    await expect(page.getByText(/Confirm receipt of \d+ distributions?/).first(), 'home lists it under Action needed').toBeVisible();
    await page.context().close();
  });

  test(...tc('TC-OP-07-012', 'UI half: the confirm form takes the amount actually received'), async ({ browser }) => {
    test.skip(!state.ds, 'Blocked: TC-AP-05-007 did not record');
    const page = await orgPage(browser, 'A');
    const f = new OrgFundsPage(page); await f.open();
    const form = f.confirmForm(state.ds!);
    const fields = await form.locator('[name]').evaluateAll(es => es.map(e => `${(e as HTMLInputElement).name}:${(e as HTMLInputElement).type}`));
    evidence(fields.join(', '));
    expect(fields).toEqual(expect.arrayContaining(['amountReceived:text', 'receivedOn:date', 'note:text']));
    await page.context().close();
  });

  test(...tc('TC-OP-07-014', 'with this run\'s open distribution'), async ({ browser }) => {
    test.skip(!state.ds, 'Blocked: TC-AP-05-007 did not record');
    const page = await orgPage(browser, 'A');
    const f = new OrgFundsPage(page); await f.open();
    // The header logo link fails label-in-name on every org page (NOTES A24); this case is about the Funds content.
    const issues = await seriousViolations(page, { exclude: ['header a[href="/organization"]'] });
    expect.soft(issues, formatAxe(page.url(), issues)).toEqual([]);
    for (const name of ['amountReceived', 'receivedOn', 'note']) {
      await expect.soft(f.confirmForm(state.ds!).locator(`[name="${name}"]`), `${name} labelled`).toHaveAccessibleName(/.+/);
    }
    const wide: string[] = [];
    for (const w of PHONE_WIDTHS) {
      await page.setViewportSize({ width: w, height: 800 }); await f.open();
      const over = await horizontalOverflow(page);
      if (over > 1) wide.push(`${w}px: ${over}px`);
      const btn = f.confirmForm(state.ds!).getByRole('button', { name: 'Confirm receipt' });
      await btn.scrollIntoViewIfNeeded();
      const box = await btn.boundingBox();
      expect.soft(box && box.x >= 0 && box.x + box.width <= w + 1, `${w}px: Confirm receipt fully on screen`).toBe(true);
    }
    expect(wide, 'page-level horizontal scroll').toEqual([]);
    await page.context().close();
  });

  test(...tc('TC-OP-07-005', 'QA Org B does not see QA Org A\'s distribution'), async ({ browser }) => {
    test.skip(!state.ds, 'Blocked: TC-AP-05-007 did not record');
    const page = await orgPage(browser, 'B');
    const f = new OrgFundsPage(page); await f.open();
    const t = await f.bodyText();
    expect(t).not.toContain(state.ds!);
    expect(t).not.toContain(PURPOSE);
    await page.context().close();
  });

  test(...tc('TC-OP-07-006', 'mirror: Org A\'s captured confirm (aborted) replayed with Org B\'s session'), async ({ browser }) => {
    test.skip(!state.ds, 'Blocked: TC-AP-05-007 did not record');
    const page = await orgPage(browser, 'A');
    const f = new OrgFundsPage(page); await f.open();
    const form = f.confirmForm(state.ds!);
    await form.locator('[name="amountReceived"]').fill(DISTRIBUTION_AMOUNT);
    await form.locator('[name="receivedOn"]').fill(state.today!);
    await form.locator('[name="note"]').fill(`QA ${STAMP} probe forged confirmation (must be refused)`);
    const cap = await captureAction(page, f.path, () => form.getByRole('button', { name: 'Confirm receipt' }).click());
    await orgPage(browser, 'B').then(p => p.context().close()); // refreshes Org B's saved session if it expired
    const b = await browser.newContext({ storageState: ORG_B_STATE, baseURL: env.BASE_URL });
    const res = await replay(b.request, cap);
    const a = await admin(browser);
    const row = (await a.d.rows()).find(r => r.id === state.ds);
    evidence(`HTTP ${res.status()}; receipt "${row?.receipt}"`);
    expect(row?.receipt, 'still awaiting').toBe('Awaiting confirmation');
    await b.close(); await a.ctx.close(); await page.context().close();
  });

  test(...tc('TC-OP-07-013'), async ({ browser }) => {
    test.skip(!state.ds, 'Blocked: TC-AP-05-007 did not record');
    const page = await orgPage(browser, 'A');
    const f = new OrgFundsPage(page); await f.open();
    const form = f.confirmForm(state.ds!);
    await form.locator('[name="amountReceived"]').fill(DISTRIBUTION_AMOUNT);
    await form.locator('[name="receivedOn"]').fill(state.today!);
    const cap = await captureAction(page, f.path, () => form.getByRole('button', { name: 'Confirm receipt' }).click());
    const shift = (n: number) => new Date(Date.parse(`${state.today}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const variants: Array<[string, string, string]> = [
      ['amountReceived', '0', 'zero'], ['amountReceived', '-1', 'negative'], ['amountReceived', 'abc', 'text'], ['amountReceived', '', 'blank'],
      ['receivedOn', shift(1), 'tomorrow'], ['receivedOn', shift(-1), 'before issue date'], ['receivedOn', '', 'blank date'],
    ];
    const accepted: string[] = [];
    for (const [field, value, label] of variants) {
      if (state.confirmed) break; // an accepted probe already confirmed it; later probes would test nothing
      const res = await replay(page.request, setField(cap, field, value));
      await f.open();
      const still = await f.confirmForm(state.ds!).count();
      evidence(`${field}="${value}" (${label}): HTTP ${res.status()}, ${still ? 'still open' : 'CONFIRMED'}`);
      if (!still) { accepted.push(`${field}=${label}`); state.confirmed = `probe ${label}`; }
    }
    expect(accepted, 'invalid confirmations accepted').toEqual([]);
    await page.context().close();
  });

  test(...tc('TC-OP-07-002', 'Org A confirms in the portal; admin Receipt column and audit'), async ({ browser }) => {
    test.skip(!state.ds, 'Blocked: TC-AP-05-007 did not record');
    test.skip(!!state.confirmed, `Blocked: already confirmed by an invalid probe (${state.confirmed})`);
    const page = await orgPage(browser, 'A');
    const f = new OrgFundsPage(page); await f.open();
    const form = f.confirmForm(state.ds!);
    await form.locator('[name="amountReceived"]').fill(DISTRIBUTION_AMOUNT);
    await form.locator('[name="receivedOn"]').fill(state.today!);
    await form.locator('[name="note"]').fill(`QA ${STAMP} weekly confirmation`);
    // Capture the real request (aborted), keep a copy for TC-OP-07-004, then send it once.
    const cap = await captureAction(page, f.path, () => form.getByRole('button', { name: 'Confirm receipt' }).click());
    state.confirmCap = JSON.stringify({ ...cap, headers: Object.fromEntries(Object.entries(cap.headers).filter(([k]) => k.toLowerCase() !== 'cookie')), parts: cap.parts.map(p => ({ ...p, data: p.data.toString('base64') })) });
    const res = await replay(page.request, cap);
    expect(res.status(), 'confirmation accepted').toBeLessThan(400);
    state.confirmed = 'portal';
    await f.open();
    expect(await f.confirmForm(state.ds!).count(), 'no longer waiting').toBe(0);
    const a = await admin(browser);
    const row = (await a.d.rows()).find(r => r.id === state.ds);
    evidence(`receipt "${row?.receipt}"`);
    expect(row?.receipt).toMatch(new RegExp(`^Confirmed \\$${DISTRIBUTION_AMOUNT.replace('.', '\\.')} on \\w{3} \\d{1,2}, \\d{4} by QA Org Contact$`));
    const audit = new AuditTrailPage(a.page); await audit.open();
    const entry = (await audit.rows().allInnerTexts()).slice(0, 20).map(r => r.replace(/\s+/g, ' ')).find(r => /confirmed receipt of funds/i.test(r)) ?? '';
    evidence(entry);
    expect(entry).toMatch(/Organization Portal · QA Org Contact .*Recipient organization confirmed receipt of funds .*distribution [0-9a-f-]{36}/);
    await a.ctx.close(); await page.context().close();
  });

  test(...tc('TC-AP-05-011', 'Receipt shows confirmed with date; Education unchanged by the confirmation'), async ({ browser }) => {
    test.skip(state.confirmed !== 'portal', 'Blocked: TC-OP-07-002 did not confirm');
    const a = await admin(browser);
    const row = (await a.d.rows()).find(r => r.id === state.ds);
    const avail = await a.d.available('Education');
    evidence(`receipt "${row?.receipt}"; available ${state.availAfterRecord} → ${avail}`);
    expect(row?.receipt).toMatch(/^Confirmed .* on \w{3} \d{1,2}, \d{4}/);
    expect(avail, 'no second debit on confirmation').toBeCloseTo(state.availAfterRecord!, 2);
    await a.ctx.close();
  });

  test(...tc('TC-OP-07-003', '−$0.01 at recording, no change at confirmation'), async ({ browser }) => {
    test.skip(state.confirmed !== 'portal' || state.eduAfterRecord === undefined, 'Blocked: TC-AP-05-008 / TC-OP-07-002 did not run');
    const a = await admin(browser);
    const now = (await fundBalances(a.page)).Education;
    evidence(`Education ${state.eduBefore} → ${state.eduAfterRecord} (recorded) → ${now} (confirmed)`);
    expect(state.eduAfterRecord! - state.eduBefore!).toBeCloseTo(-Number(DISTRIBUTION_AMOUNT), 2);
    expect(now).toBeCloseTo(state.eduAfterRecord!, 2);
    await a.ctx.close();
  });

  test(...tc('TC-OP-07-004', 'the real confirmation replayed twice at once'), async ({ browser }) => {
    test.skip(!state.confirmCap, 'Blocked: TC-OP-07-002 did not confirm');
    const page = await orgPage(browser, 'A');
    const raw = JSON.parse(state.confirmCap!);
    const cap: CapturedAction = { ...raw, parts: raw.parts.map((p: { data: string }) => ({ ...p, data: Buffer.from(p.data, 'base64') })) };
    const before = await (async () => { const a = await admin(browser); const r = (await a.d.rows()).find(x => x.id === state.ds); await a.ctx.close(); return r; })();
    const res = await Promise.all([replay(page.request, cap), replay(page.request, cap)]);
    await page.waitForTimeout(2000);
    const f = new OrgFundsPage(page); await f.open();
    const receipts = (await f.receipts()).filter(r => r.join(' ').includes(state.ds!));
    const a = await admin(browser);
    const after = (await a.d.rows()).find(x => x.id === state.ds);
    evidence(`HTTP ${res.map(r => r.status()).join('/')}; receipt rows ${receipts.length}; "${before?.receipt}" → "${after?.receipt}"`);
    expect(res.every(r => r.status() < 500), 'no error page').toBe(true);
    expect(receipts.length, 'one receipt row').toBe(1);
    expect(after?.receipt, 'original confirmation kept').toBe(before?.receipt);
    await a.ctx.close(); await page.context().close();
  });

  test(...tc('TC-OP-07-011', '$0.01 half: receipts table and the home "Funds received" tile'), async ({ browser }) => {
    test.skip(state.confirmed !== 'portal', 'Blocked: TC-OP-07-002 did not confirm');
    const page = await orgPage(browser, 'A');
    const f = new OrgFundsPage(page); await f.open();
    const row = (await f.receipts()).find(r => r.join(' ').includes(state.ds!)) ?? [];
    const tile = (await f.bodyText()).match(/Funds received \((\d{4} Q\d)\) (\$[\d,.]+)/);
    evidence(`receipt row: ${row.join(' | ')}; tile: ${tile?.[0]}`);
    expect(row[0], 'amount shown exactly').toBe(`$${DISTRIBUTION_AMOUNT}`);
    expect(row.join(' ')).toContain(PURPOSE);
    // The tile counts confirmed receipts but rounds to whole dollars ($0.52 received showed "$1" on 2026-12-07, NOTES O45).
    expect(money(tile?.[2]), 'Funds received tile counts the receipts').toBeGreaterThan(0);
    expect.soft(tile?.[2], 'Funds received tile shows exact cents').toMatch(/^\$[\d,]+\.\d{2}$/);
    await page.context().close();
  });

  test(...tc('TC-AP-05-019', 'Schedule F values (1.20 local, rate 120, rate date yesterday) shown with the distribution'), async ({ browser }) => {
    test.skip(!state.ds, 'Blocked: TC-AP-05-007 did not record');
    const a = await admin(browser);
    const row = (await a.d.rows()).find(r => r.id === state.ds);
    const rsc = await (await a.ctx.request.get('/admin/funds/distributions', { headers: { RSC: '1' } })).text();
    const block = rsc.slice(rsc.indexOf(state.ds!), rsc.indexOf(state.ds!) + 3000);
    evidence(`row: ${row && Object.values(row).join(' | ')}; Schedule F in row data: ${/1\.2|120/.test(block)}`);
    expect(row?.issued, 'method kept').toMatch(/Bank transfer/);
    expect(row?.fundPurpose, 'purpose kept').toContain(PURPOSE);
    expect.soft(`${row && Object.values(row).join(' ')} ${block}`, 'local amount and exchange rate visible / retrievable').toMatch(/1\.20?\b.*120|120.*1\.20?\b/);
    await a.ctx.close();
  });

  test(...tc('TC-OP-07-008', 'Org A view of this run\'s distribution (local amount 1.20, rate 120)'), async ({ browser }) => {
    test.skip(!state.ds, 'Blocked: TC-AP-05-007 did not record');
    const page = await orgPage(browser, 'A');
    const f = new OrgFundsPage(page); await f.open();
    const t = await f.bodyText();
    const part = t.slice(Math.max(0, t.indexOf(PURPOSE) - 200), t.indexOf(PURPOSE) + 400);
    evidence(part);
    expect.soft(part, 'local amount, rate and rate date shown to the org').toMatch(/1\.20?\b.*120|exchange rate/i);
    await page.context().close();
  });

  // ---------- Refused probes (nothing should be recorded) ----------

  test(...tc('TC-AP-05-010', 'server replay: 0, -10, abc, 1e9, 0.015, blank (doc: 10.999, above balance anyway)'), async ({ browser }) => {
    const a = await admin(browser);
    const cap = await captureRecord(a.d, 'amount');
    const out: string[] = []; const bad: string[] = [];
    for (const v of ['0', '-10', 'abc', '1e9', '0.015', '']) {
      await a.d.open();
      const r = await probe(a.ctx.request, a.d, setField(cap, 'amount', v), 'amount');
      out.push(`"${v}": HTTP ${r.status}${r.message ? ` "${r.message}"` : ''}${r.recorded ? ' RECORDED ' + r.row?.amount : ''}`);
      if (r.recorded || r.moved) bad.push(v);
      if (r.recorded) break; // the next variant would find the same probe row
    }
    evidence(out.join('; '));
    expect(bad, 'invalid amounts recorded').toEqual([]);
    await a.ctx.close();
  });

  test(...tc('TC-AP-05-015', 'step 1 only: available + $0.01 (recording the exact balance would spend the QA float)'), async ({ browser }) => {
    const a = await admin(browser);
    const avail = await a.d.available('Education');
    const cap = await captureRecord(a.d, 'over balance');
    await a.d.open();
    const r = await probe(a.ctx.request, a.d, setField(cap, 'amount', (avail + 0.01).toFixed(2)), 'over balance');
    evidence(`$${(avail + 0.01).toFixed(2)} of $${avail.toFixed(2)}: HTTP ${r.status} "${r.message}"`);
    expect(r.recorded, 'no row').toBe(false);
    expect(r.moved, 'no debit').toBe(false);
    await a.ctx.close();
  });

  test(...tc('TC-AP-05-016', 'UI: Zakat $0.01 to QA Org A (not Zakat-eligible)'), async ({ browser }) => {
    const a = await admin(browser);
    const zakat = await a.d.available('Zakat');
    test.skip(zakat < 0.01, 'Blocked: Zakat has no balance, so a refusal would not prove the eligibility rule (QA float)');
    const orgId = await a.d.optionValue(a.d.org, DISTRIBUTION_ORG); // the recipient UUID ("QA Test Organization" is also a prefix of Org B)
    await a.page.goto(`/admin/recipients/${orgId}`); await a.page.getByText('Zakat eligibility').first().waitFor({ timeout: 30_000 });
    test.skip(!/Not Zakat-eligible/.test(await new AdminPage(a.page).bodyText()), 'QA Org A is Zakat-eligible');
    await a.d.open();
    const { today } = await days(a.d);
    await a.d.fill({ org: DISTRIBUTION_ORG, fund: 'Zakat', amount: DISTRIBUTION_AMOUNT, purpose: PROBE('zakat ui'), issuedOn: today, method: 'Bank transfer' });
    const saved = a.page.waitForResponse(r => r.request().method() === 'POST', { timeout: 30_000 }).catch(() => null);
    await a.d.submit.click(); await saved; await a.page.waitForTimeout(1500);
    const msg = (await a.page.locator('[role=alert], [role=status]').allInnerTexts()).join(' ').trim();
    const row = await a.d.rowWith(PROBE('zakat ui'));
    const after = await a.d.available('Zakat');
    evidence(`message "${msg}"; Zakat ${zakat} → ${after}; row ${row?.id ?? '-'}`);
    expect(row, 'no row').toBeNull();
    expect(after).toBeCloseTo(zakat, 2);
    expect.soft(msg, 'reason shown').toMatch(/Zakat/i);
    await a.ctx.close();
  });

  test(...tc('TC-AP-05-017', 'captured Education request replayed with the Zakat fund id'), async ({ browser }) => {
    const a = await admin(browser);
    test.skip(await a.d.available('Zakat') < 0.01, 'Blocked: Zakat has no balance (QA float)');
    const zakatId = await a.d.optionValue(a.d.fund, 'Zakat · ');
    const cap = await captureRecord(a.d, 'forged zakat');
    await a.d.open();
    const r = await probe(a.ctx.request, a.d, setField(cap, 'fundId', zakatId), 'forged zakat', 'Zakat');
    evidence(`HTTP ${r.status} "${r.message}"`);
    expect(r.recorded, 'not recorded').toBe(false);
    expect(r.moved, 'Zakat unchanged').toBe(false);
    await a.ctx.close();
  });

  test(...tc('TC-AP-05-009', 'closed QA organization: not offered, forged organizationId refused'), async ({ browser }) => {
    const a = await admin(browser);
    const list = new RecipientsPage(a.page); await list.open();
    const toggle = a.page.getByRole('link', { name: /show closed organizations/i }).or(a.page.getByRole('button', { name: /show closed organizations/i })).first();
    if (await toggle.count()) { await toggle.click(); await a.page.waitForLoadState('load'); }
    const closed = await a.page.locator('main tr').filter({ hasText: /QA (Reg|Adm) \d+/ }).filter({ hasText: 'Closed' }).first()
      .locator('a[href^="/admin/recipients/"]').first().getAttribute('href').catch(() => null);
    test.skip(!closed, 'No closed QA organization to use');
    const uuid = closed!.split('/').pop()!;
    await a.d.open();
    const offered = await a.d.org.locator('option').evaluateAll(os => os.map(o => (o as HTMLOptionElement).value));
    expect(offered, 'closed org not offered').not.toContain(uuid);
    const cap = await captureRecord(a.d, 'closed org');
    await a.d.open();
    const r = await probe(a.ctx.request, a.d, setField(cap, 'organizationId', uuid), 'closed org');
    evidence(`closed org ${uuid}: HTTP ${r.status} "${r.message}"`);
    expect(r.recorded, 'not recorded').toBe(false);
    await a.ctx.close();
  });

  test(...tc('TC-AP-05-020', 'today accepted (TC-AP-05-007); tomorrow and blank replayed (1990 not probed: valid dates record a row)'), async ({ browser }) => {
    const a = await admin(browser);
    const { tomorrow } = await days(a.d);
    const cap = await captureRecord(a.d, 'issue date');
    const out: string[] = []; const bad: string[] = [];
    for (const v of [tomorrow, '']) {
      await a.d.open();
      const r = await probe(a.ctx.request, a.d, setField(cap, 'issuedOn', v), 'issue date');
      out.push(`"${v}": HTTP ${r.status} "${r.message}"${r.recorded ? ' RECORDED' : ''}`);
      if (r.recorded || r.moved) { bad.push(v || 'blank'); break; }
    }
    evidence(out.join('; '));
    expect(bad, 'future / blank issue date recorded').toEqual([]);
    await a.ctx.close();
  });

  test(...tc('TC-AP-05-018', 'server replay: local -5 / abc, rate 0 / -1, future rate date (partial block not probed)'), async ({ browser }) => {
    const a = await admin(browser);
    const { yesterday, tomorrow } = await days(a.d);
    const cap = await captureRecord(a.d, 'schedule f');
    const base = { localCurrencyAmount: '1.20', exchangeRate: '120', exchangeRateDate: yesterday };
    const variants: Array<[string, Record<string, string>]> = [
      ['local -5', { localCurrencyAmount: '-5' }], ['local abc', { localCurrencyAmount: 'abc' }],
      ['rate 0', { exchangeRate: '0' }], ['rate -1', { exchangeRate: '-1' }], ['rate date tomorrow', { exchangeRateDate: tomorrow }],
    ];
    const out: string[] = []; const bad: string[] = [];
    for (const [label, change] of variants) {
      let c = cap;
      for (const [k, v] of Object.entries({ ...base, ...change })) c = setField(c, k, v);
      await a.d.open();
      const r = await probe(a.ctx.request, a.d, c, 'schedule f');
      out.push(`${label}: HTTP ${r.status} "${r.message}"${r.recorded ? ' RECORDED' : ''}`);
      if (r.recorded || r.moved) { bad.push(label); break; }
    }
    evidence(out.join('; '));
    expect(bad, 'invalid Schedule F values recorded').toEqual([]);
    await a.ctx.close();
  });

  test(...tc('TC-AP-05-023', 'qa_compliance and qa_program: page blocked, Super Admin\'s captured request replayed with their session'), async ({ browser }) => {
    const a = await admin(browser);
    const cap = await captureRecord(a.d, 'role replay');
    const out: string[] = []; const bad: string[] = [];
    for (const key of ['QA_ROLE_COMPLIANCE_USER', 'QA_ROLE_PROGRAM_USER']) {
      const s = await adminSession(browser, env.get(key), env.QA_ROLE_PASSWORD);
      const page = await s.context.request.get('/admin/funds/distributions', { maxRedirects: 0 });
      await a.d.open(); // the capture left the form mid-submit; read a fresh balance
      const before = await a.d.available('Education');
      const res = await replay(s.context.request, cap);
      await a.page.waitForTimeout(1500);
      const row = await a.d.rowWith(PROBE('role replay'));
      const after = await a.d.available('Education');
      out.push(`${key}: GET ${page.status()} ${page.headers()['location'] ?? ''}; replay HTTP ${res.status()}${row ? ' RECORDED' : ''}`);
      expect.soft(page.status(), `${key} page blocked`).toBe(307);
      if (row || Math.abs(after - before) > 0.001) bad.push(key);
      await s.context.close();
      if (row) break;
    }
    evidence(out.join('; '));
    expect(bad, 'distribution recorded with a non-finance role').toEqual([]);
    await a.ctx.close();
  });
});

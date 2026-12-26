import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { AdminPage, adminSession, AuditTrailPage, RecipientDetailPage, RecipientsPage, restoreQaChild } from '../../src/pages/admin/AdminPages';
import { captureAction, replay, setField, type CapturedAction } from '../../src/utils/multipart';
import { failIf } from '../../src/utils/blocked';

/**
 * WEEKLY admin record writes (beneficiaries, sponsorships, recipient organizations).
 * Safety rules:
 *  - Beneficiaries cannot be deleted, so a run creates ONE beneficiary "QA-Weekly <stamp>" and it is never made public
 *    (approval pending, consent missing). Validation probes edit that record (replay) instead of creating new ones.
 *    global-teardown marks every "QA-(Weekly|Probe) <stamp>" beneficiary rejected/ineligible.
 *  - Sponsorships only use the run's beneficiary; TC-AP-07-008 ends them inactive (teardown too).
 *  - The public QA child (SP-36F302C6) is only edited for the exposure/XSS checks and restored in `finally`.
 *    The real child SP-62D428DF and partner org RO-480641A1 are never selected.
 *  - One "QA Adm <stamp>" organization per run, Closed by global-teardown.
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 300_000 });

const STAMP = (process.env.QA_RUN_ID || `local${Date.now()}`).replace(/\D/g, '').slice(0, 12);
const SHORT = STAMP.slice(-8);
const PROGRAM = `QA-Weekly ${STAMP}`;
const ORG = `QA Adm ${STAMP}`;
/** Unique per execution: a rerun with the same stamp must still change the field (and be audited). */
const EXEC = String(Date.now()).slice(-6);
const REG2 = `QA-REG2-${SHORT}-${EXEC}`;
const QA_CHILD = env.opt('QA_CHILD_SP_ID') || 'SP-57D17533'; // SP-36F302C6 until the 2026-12-26 database reset
const FORBIDDEN = /SP-62D428DF|RO-480641A1/;
const XSS = `<script>window.__qaxss=1</script><img src=x onerror="window.__qaxss=2">`;
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });
const text = async (l: Locator) => (await l.innerText()).replace(/\s+/g, ' ');

async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE }); return { ctx, page: await ctx.newPage() };
}
const form = (page: Page, button: RegExp | string) => page.locator('main form', { has: page.getByRole('button', { name: button, exact: typeof button === 'string' }) });
/** Fills inputs/textareas and selects (select values by option value, or by label when `label:` prefixed). */
async function fill(f: Locator, values: Record<string, string>) {
  for (const [name, v] of Object.entries(values)) {
    const el = f.locator(`[name="${name}"]`);
    if (await el.evaluate(e => e.tagName) === 'SELECT') await el.selectOption(v.startsWith('label:') ? { label: v.slice(6) } : v);
    else await el.fill(v);
  }
}
async function hrefs(page: Page, path: string, re: RegExp): Promise<string[]> {
  await new AdminPage(page, path).open();
  return page.locator('main a').evaluateAll((as, src) => as.map(a => a.getAttribute('href') || '').filter(h => new RegExp(src).test(h)), re.source);
}
/** Newest audit row about this org (matched by its UUID in the record column). */
async function orgAuditRow(page: Page, orgPath: string): Promise<string> {
  const uuid = orgPath.split('/').pop()!;
  const audit = new AuditTrailPage(page); await audit.open();
  return (await audit.rows().allInnerTexts()).slice(0, 15).map(r => r.replace(/\s+/g, ' ')).find(r => r.includes(uuid)) ?? '';
}
const BEN_HREF = /^\/admin\/beneficiaries\/[0-9a-f-]{36}$/;
const SPON_HREF = /^\/admin\/sponsorships\/[0-9a-f-]{36}$/;
const ORG_HREF = /^\/admin\/recipients\/[0-9a-f-]{36}$/;

/** Href of the list row containing `marker`. */
async function rowHref(page: Page, path: string, marker: string, re: RegExp): Promise<string | null> {
  await new AdminPage(page, path).open();
  const row = page.locator('main tr', { hasText: marker }).first();
  if (!(await row.count())) return null;
  return row.locator('a').evaluateAll((as, src) => as.map(a => a.getAttribute('href') || '').find(h => new RegExp(src).test(h)) ?? null, re.source);
}
/** Detail value under a <dt> label. */
async function detail(page: Page, label: string): Promise<string> {
  const dt = page.locator('main dt', { hasText: new RegExp(`^${label}$`) }).first();
  return (await dt.locator('xpath=following-sibling::dd[1]').innerText().catch(() => '')).trim();
}
/** Opens a beneficiary's edit form and captures its save (aborted). */
async function captureBeneficiarySave(page: Page, href: string): Promise<CapturedAction> {
  await page.goto(`${href}?edit=1`); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  return captureAction(page, href, () => form(page, 'Save changes').getByRole('button', { name: 'Save changes' }).click());
}
async function runBeneficiary(page: Page): Promise<string> {
  const h = await rowHref(page, '/admin/beneficiaries', PROGRAM, BEN_HREF);
  expect(h, `run's beneficiary "${PROGRAM}" (TC-AP-06-002)`).toBeTruthy();
  return h!;
}
async function runOrg(page: Page): Promise<string> {
  const h = await new RecipientsPage(page).open().then(() => new RecipientsPage(page).detailHrefFor(ORG));
  expect(h, `run's org "${ORG}" (TC-AP-08-002)`).toBeTruthy();
  return h!;
}

test.describe('AP-08 Recipient organizations (one "QA Adm <stamp>" org, closed at the end)', () => {
  test(...tc('TC-AP-08-003', 'browser validation, then a replayed create with empty name / country'), async ({ browser }) => {
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/recipients/new').open();
    const f = form(a.page, 'Create organization');
    for (const n of ['legalNameEnglish', 'country']) expect(await f.locator(`[name="${n}"]`).evaluate(e => (e as HTMLInputElement).required), `${n} required`).toBe(true);
    await fill(f, { legalNameEnglish: `QA Adm Probe ${STAMP}`, country: 'Bangladesh' });
    const cap = await captureAction(a.page, '/admin/recipients/new', () => f.getByRole('button', { name: 'Create organization' }).click());
    const before = await hrefs(a.page, '/admin/recipients', ORG_HREF);
    for (const [field, v] of [['legalNameEnglish', ''], ['country', '']]) {
      const res = await replay(a.ctx.request, setField(cap, field, v));
      evidence(`${field} empty → HTTP ${res.status()}`);
    }
    const created = (await hrefs(a.page, '/admin/recipients', ORG_HREF)).filter(h => !before.includes(h));
    for (const h of created) { const d = new RecipientDetailPage(a.page, h); await d.open(); if ((await d.statusOptions()).includes('Closed')) await d.changeStatus('Closed', `QA probe close ${STAMP}`); }
    expect(created, 'organizations created without a name or country (closed again)').toEqual([]);
    await a.ctx.close();
  });

  test(...tc('TC-AP-08-004', 'browser email check, then a replayed create with email "abc" / phone "xyz"'), async ({ browser }) => {
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/recipients/new').open();
    const f = form(a.page, 'Create organization');
    await f.locator('[name="authorizedContactEmail"]').fill('abc');
    expect(await f.locator('[name="authorizedContactEmail"]').evaluate(e => (e as HTMLInputElement).validity.typeMismatch), 'browser blocks "abc"').toBe(true);
    await fill(f, { legalNameEnglish: `QA Adm Fmt ${STAMP}`, country: 'Bangladesh', authorizedContactEmail: 'qa@example.com', authorizedContactPhone: '+880 1700 000000' });
    const cap = await captureAction(a.page, '/admin/recipients/new', () => f.getByRole('button', { name: 'Create organization' }).click());
    const res = await replay(a.ctx.request, setField(setField(cap, 'authorizedContactEmail', 'abc'), 'authorizedContactPhone', 'xyz'));
    const h = await new RecipientsPage(a.page).open().then(() => new RecipientsPage(a.page).detailHrefFor(`QA Adm Fmt ${STAMP}`));
    evidence(`replayed email "abc" + phone "xyz" → HTTP ${res.status()}; organization created: ${!!h}`);
    if (h) { const d = new RecipientDetailPage(a.page, h); await d.open(); await d.changeStatus('Closed', `QA probe close ${STAMP}`); }
    expect(h, 'server accepted an invalid contact email (org closed again)').toBeNull();
    await a.ctx.close();
  });

  test(...tc('TC-AP-08-002', `creates "${ORG}" (Bangla local name, internal address, XSS in text fields); Overview counter (TC-AP-02-004)`), async ({ browser }) => {
    const a = await admin(browser);
    const overview = async () => { await new AdminPage(a.page, '/admin').open(); return text(a.page.locator('main')); };
    const before = await overview();
    await new AdminPage(a.page, '/admin/recipients/new').open();
    const f = form(a.page, 'Create organization');
    await fill(f, {
      legalNameEnglish: ORG, legalNameLocal: 'বারাকাহ এতিমখানা', country: 'Bangladesh',
      physicalAddress: `QA internal address ${STAMP}`, registrationNumber: `QA-REG-${SHORT}`,
      authorizedContactName: 'QA Adm Contact', authorizedContactPhone: '+880 1700 000000',
      authorizedContactEmail: env.ORG_EMAIL.replace(/\+[^@]*@/, `+adm${SHORT}@`),
      directorsOfficers: `QA directors ${XSS}`, programPurpose: `QA purpose ${XSS}`, referencesNotes: `QA refs ${XSS}`,
    });
    await f.getByRole('button', { name: 'Create organization' }).click();
    await a.page.waitForLoadState('load'); await a.page.waitForTimeout(2000);
    const href = await runOrg(a.page);
    const d = new RecipientDetailPage(a.page, href); await d.open();
    const body = await d.recordText();
    evidence(`${body.match(/RO-[0-9A-F]{8}/)?.[0]} status "${await d.status()}"`);
    expect(body).toMatch(/RO-[0-9A-F]{8}/);
    expect(await d.status()).toBe('Pending due diligence');
    expect(body, 'Bangla local name kept').toContain('বারাকাহ এতিমখানা');
    const after = await overview();
    const n = (t: string) => Number(t.match(/(\d+)\s+in due diligence/i)?.[1] ?? NaN);
    evidence(`Overview "in due diligence": ${n(before)} → ${n(after)}`);
    expect.soft(n(after), 'TC-AP-02-004: Overview counter +1').toBe(n(before) + 1);
    await a.ctx.close();
  });

  test(...tc('TC-AP-08-009', 'XSS probe in Directors, Program purpose and References'), async ({ browser }) => {
    const a = await admin(browser);
    const d = new RecipientDetailPage(a.page, await runOrg(a.page)); await d.open();
    await a.page.waitForTimeout(1500);
    expect(await a.page.evaluate(() => (window as unknown as { __qaxss?: number }).__qaxss), 'script ran on the org detail page').toBeUndefined();
    expect(await d.recordText(), 'probe kept as text').toContain('<script>window.__qaxss=1</script>');
    await a.ctx.close();
  });

  test(...tc('TC-AP-08-010', 'Bangla name kept (TC-AP-08-002); 4,000 vs 5,000 characters in Program purpose (replayed save)'), async ({ browser }) => {
    const a = await admin(browser);
    const href = await runOrg(a.page);
    const d = new RecipientDetailPage(a.page, href); await d.open();
    const f = form(a.page, 'Save changes');
    const cap = await captureAction(a.page, href, () => f.getByRole('button', { name: 'Save changes' }).click());
    const results: string[] = [];
    for (const len of [4000, 5000]) {
      const marker = `QA len ${len} `;
      const res = await replay(a.ctx.request, setField(cap, 'programPurpose', marker + 'x'.repeat(len - marker.length)));
      await d.open();
      const stored = (await a.page.locator('main [name="programPurpose"]').inputValue()).length;
      results.push(`${len} → HTTP ${res.status()}, stored ${stored}`);
      if (len === 4000) expect.soft(stored, '4,000 characters saved').toBe(4000);
      else expect.soft(stored, '5,000 characters not saved').not.toBe(5000);
    }
    evidence(results.join('; '));
    await a.ctx.close();
  });

  test(...tc('TC-AP-08-006', 'internal address marker searched on public pages'), async ({ request }) => {
    const leaks: string[] = [];
    for (const p of ['/', '/about', '/transparency', '/financial-reports', '/sponsor-a-child', '/zakat', '/organization/register']) {
      const res = await request.get(p);
      if ((await res.text()).includes(`QA internal address ${STAMP}`)) leaks.push(p);
    }
    expect(leaks, 'address on public pages').toEqual([]);
  });

  test(...tc('TC-AP-08-014', 'reason is required (browser and replayed request)'), async ({ browser }) => {
    const a = await admin(browser);
    const d = new RecipientDetailPage(a.page, await runOrg(a.page)); await d.open();
    const reason = d.statusForm.locator('textarea[name="reason"]');
    expect(await reason.evaluate(e => (e as HTMLTextAreaElement).required), 'reason required in the browser').toBe(true);
    await d.statusForm.locator('select[name="toStatus"]').selectOption({ label: 'Approved' });
    await reason.fill(`QA reason probe ${STAMP}`);
    const cap = await captureAction(a.page, d.path, () => d.statusForm.getByRole('button', { name: 'Change status' }).click());
    const res = await replay(a.ctx.request, setField(cap, 'reason', ''));
    await d.open();
    evidence(`empty reason replayed → HTTP ${res.status()}; status now "${await d.status()}"`);
    expect(await d.status(), 'changed without a reason').toBe('Pending due diligence');
    await a.ctx.close();
  });

  test(...tc('TC-AP-08-013', 'pending org: captured Approve replayed as suspended / enhanced_monitoring / rejected'), async ({ browser }) => {
    const a = await admin(browser);
    const d = new RecipientDetailPage(a.page, await runOrg(a.page)); await d.open();
    await d.statusForm.locator('select[name="toStatus"]').selectOption({ label: 'Approved' });
    await d.statusForm.locator('textarea[name="reason"]').fill(`QA forged transition ${STAMP}`);
    const cap = await captureAction(a.page, d.path, () => d.statusForm.getByRole('button', { name: 'Change status' }).click());
    for (const s of ['suspended', 'enhanced_monitoring', 'rejected']) {
      const res = await replay(a.ctx.request, setField(cap, 'toStatus', s));
      await d.open();
      const now = await d.status();
      evidence(`→ ${s}: HTTP ${res.status()}, status "${now}"`);
      expect.soft(now, `forged "${s}" applied`).toBe('Pending due diligence');
    }
    await a.ctx.close();
  });

  test(...tc('TC-AP-08-020', 'qa_finance replays the captured Change status'), async ({ browser }) => {
    const a = await admin(browser);
    const d = new RecipientDetailPage(a.page, await runOrg(a.page)); await d.open();
    await d.statusForm.locator('select[name="toStatus"]').selectOption({ label: 'Approved' });
    await d.statusForm.locator('textarea[name="reason"]').fill(`QA finance replay ${STAMP}`);
    const cap = await captureAction(a.page, d.path, () => d.statusForm.getByRole('button', { name: 'Change status' }).click());
    const fin = await adminSession(browser, env.get('QA_ROLE_FINANCE_USER'), env.QA_ROLE_PASSWORD);
    const page = await fin.context.request.get(d.path, { maxRedirects: 0 });
    expect(page.status(), 'detail page for Finance').toBe(307);
    const res = await replay(fin.context.request, cap);
    await fin.context.close();
    await d.open();
    evidence(`Finance replay → HTTP ${res.status()}; status "${await d.status()}"`);
    expect(await d.status(), 'Finance changed the status').toBe('Pending due diligence');
    await a.ctx.close();
  });

  test(...tc('TC-AP-08-007', 'qa_compliance approves the run\'s org; Overview "approved" +1'), async ({ browser }) => {
    const a = await admin(browser);
    const href = await runOrg(a.page);
    await a.ctx.close();
    const c = await adminSession(browser, env.get('QA_ROLE_COMPLIANCE_USER'), env.QA_ROLE_PASSWORD);
    const page = c.admin.page;
    const count = async () => { await new AdminPage(page, '/admin').open(); return Number((await text(page.locator('main'))).match(/(\d+)\s+approved/i)?.[1] ?? NaN); };
    const before = await count();
    const d = new RecipientDetailPage(page, href); await d.open();
    await d.changeStatus('Approved', `QA compliance approval ${STAMP}`);
    expect(await d.status()).toBe('Approved');
    const after = await count();
    evidence(`Overview approved: ${before} → ${after}`);
    expect.soft(after, 'approved count +1').toBe(before + 1);
    await c.context.close();
  });

  test(...tc('TC-AP-08-025', 'run\'s org: reason required, mark eligible, mark not eligible (distribution half not run)'), async ({ browser }) => {
    const a = await admin(browser);
    const d = new RecipientDetailPage(a.page, await runOrg(a.page)); await d.open();
    const reason = d.zakatForm.locator('input[name="reason"]');
    expect(await reason.evaluate(e => (e as HTMLInputElement).required), 'reason required').toBe(true);
    await reason.fill(`QA zakat on ${STAMP}`);
    await d.zakatForm.getByRole('button', { name: 'Mark Zakat-eligible' }).click();
    await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1500); await d.open();
    await expect(a.page.getByRole('button', { name: /Mark not Zakat-eligible/i })).toBeVisible();
    await d.zakatForm.locator('input[name="reason"]').fill(`QA zakat off ${STAMP}`);
    await a.page.getByRole('button', { name: /Mark not Zakat-eligible/i }).click();
    await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1500); await d.open();
    await expect(a.page.getByRole('button', { name: 'Mark Zakat-eligible' })).toBeVisible();
    const audit = new AuditTrailPage(a.page); await audit.open();
    const rows = (await audit.rows().allInnerTexts()).slice(0, 20).join('\n');
    expect.soft(rows, 'both changes audited').toMatch(/zakat/i);
    await a.ctx.close();
  });

  test(...tc('TC-AP-08-030', 'admin changes Registration / ID number (org-side half covered by TC-OP profile cases)'), async ({ browser }) => {
    const a = await admin(browser);
    const d = new RecipientDetailPage(a.page, await runOrg(a.page)); await d.open();
    await form(a.page, 'Save changes').locator('[name="registrationNumber"]').fill(REG2);
    await form(a.page, 'Save changes').getByRole('button', { name: 'Save changes' }).click();
    await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1500); await d.open();
    expect(await a.page.locator('main [name="registrationNumber"]').inputValue()).toBe(REG2);
    const row = await orgAuditRow(a.page, d.path);
    evidence(`audit: ${row.slice(0, 200) || '(no entry)'}`);
    expect(row, 'change audited for this org').toMatch(/Recipient organization updated/);
    expect.soft(row, 'value not in the audit text').not.toContain(REG2);
    expect.soft(row, 'changed field named in the audit (only a count is shown, O36)').toMatch(/registration/i);
    await a.ctx.close();
  });

  test(...tc('TC-AP-08-031', 'run\'s org: contact phone and email changed'), async ({ browser }) => {
    const a = await admin(browser);
    const d = new RecipientDetailPage(a.page, await runOrg(a.page)); await d.open();
    const email = env.ORG_EMAIL.replace(/\+[^@]*@/, `+adm2${EXEC}@`);
    await fill(form(a.page, 'Save changes'), { authorizedContactPhone: `+880 1800 ${EXEC}`, authorizedContactEmail: email });
    await form(a.page, 'Save changes').getByRole('button', { name: 'Save changes' }).click();
    await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1500);
    const row = await orgAuditRow(a.page, d.path);
    evidence(`audit: ${row.slice(0, 200) || '(no entry)'}`);
    expect(row, 'contact change audited for this org').toMatch(/Recipient organization updated/);
    expect(row, 'old/new values in the audit text').not.toMatch(new RegExp(`1800 ${EXEC}|adm2${EXEC}`));
    expect.soft(row, 'changed field names listed (only a count is shown, O36)').toMatch(/phone|email|contact/i);
    await a.ctx.close();
  });

  test(...tc('TC-AP-08-012', 'run\'s org walked Approved → Enhanced → Suspended → Closed, options read at each step'), async ({ browser }) => {
    const a = await admin(browser);
    const d = new RecipientDetailPage(a.page, await runOrg(a.page)); await d.open();
    const want: Record<string, string[]> = {
      'Approved': ['Enhanced monitoring', 'Suspended'],
      'Enhanced monitoring': ['Approved', 'Suspended'],
      'Suspended': ['Approved', 'Closed'],
      'Closed': ['Approved', 'Pending due diligence'],
    };
    const seen: string[] = [];
    for (const next of ['Enhanced monitoring', 'Suspended', 'Closed', null]) {
      const now = await d.status();
      const opts = await d.statusOptions();
      seen.push(`${now}: ${opts.join(', ')}`);
      expect.soft([...opts].sort(), `options for ${now}`).toEqual([...(want[now] ?? [])].sort());
      expect.soft(opts.join('|'), 'Rejected offered').not.toMatch(/Rejected/);
      if (next) await d.changeStatus(next, `QA transition walk ${STAMP}`);
    }
    evidence(seen.join(' · '));
    await a.ctx.close();
  });

  test(...tc('TC-AP-08-017', 'run\'s org reopened to Approved; profile kept'), async ({ browser }) => {
    const a = await admin(browser);
    const d = new RecipientDetailPage(a.page, await runOrg(a.page)); await d.open();
    if ((await d.status()) !== 'Closed') failIf(true, 'org is not Closed (TC-AP-08-012 did not finish)');
    await d.changeStatus('Approved', `QA reopen ${STAMP}`);
    expect(await d.status()).toBe('Approved');
    expect(await d.recordText(), 'profile kept after close/reopen').toContain(`QA internal address ${STAMP}`);
    await a.ctx.close();
  });

  test(...tc('TC-AP-08-019', 'admin and QA admin submit Suspended / Enhanced monitoring at the same time'), async ({ browser }) => {
    const a = await admin(browser);
    const href = await runOrg(a.page);
    const q = await adminSession(browser, env.QA_ADMIN_USER, env.get('QA_ADMIN_PASSWORD'));
    const A = new RecipientDetailPage(a.page, href); const Q = new RecipientDetailPage(q.admin.page, href);
    await A.open(); await Q.open();
    if ((await A.status()) !== 'Approved') failIf(true, 'needs the run\'s org Approved (TC-AP-08-017)');
    for (const [p, label] of [[A, 'Suspended'], [Q, 'Enhanced monitoring']] as const) {
      await p.statusForm.locator('select[name="toStatus"]').selectOption({ label });
      await p.statusForm.locator('textarea[name="reason"]').fill(`QA race ${label} ${STAMP}`);
    }
    await Promise.all([A.statusForm.getByRole('button', { name: 'Change status' }).click(), Q.statusForm.getByRole('button', { name: 'Change status' }).click()]);
    await a.page.waitForTimeout(3000);
    const qMsg = await text(q.admin.page.locator('main'));
    await A.open();
    const final = await A.status();
    const audit = new AuditTrailPage(a.page); await audit.open();
    const rows = (await audit.rows().allInnerTexts()).slice(0, 15).map(r => r.replace(/\s+/g, ' ')).filter(r => r.includes(`QA race`) || /→/.test(r)).slice(0, 4);
    evidence(`final "${final}"; audit: ${rows.join(' || ').slice(0, 300)}; second page says: "${qMsg.match(/[^.]*(changed|already|refresh|conflict)[^.]*/i)?.[0] ?? '-'}"`);
    expect(['Suspended', 'Enhanced monitoring']).toContain(final);
    expect(rows.join('\n'), 'illegal Suspended → Enhanced monitoring transition').not.toMatch(/Suspended → Enhanced monitoring/);
    await q.context.close(); await a.ctx.close();
  });
});

test.describe('AP-06 Beneficiaries (one non-public record per run; QA child edits restored)', () => {
  test(...tc('TC-AP-06-003', 'browser validation, then a replayed create with empty Program / Country'), async ({ browser }) => {
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/beneficiaries/new').open();
    const f = form(a.page, 'Create beneficiary');
    for (const n of ['program', 'country']) expect(await f.locator(`[name="${n}"]`).evaluate(e => (e as HTMLInputElement).required), `${n} required`).toBe(true);
    await fill(f, { program: `QA-Probe ${STAMP} required`, country: 'Bangladesh' });
    const cap = await captureAction(a.page, '/admin/beneficiaries/new', () => f.getByRole('button', { name: 'Create beneficiary' }).click());
    const before = await hrefs(a.page, '/admin/beneficiaries', BEN_HREF);
    for (const field of ['program', 'country']) {
      const res = await replay(a.ctx.request, setField(cap, field, ''));
      evidence(`${field} empty → HTTP ${res.status()}`);
    }
    const created = (await hrefs(a.page, '/admin/beneficiaries', BEN_HREF)).filter(h => !before.includes(h));
    for (const h of created) {
      // cannot be deleted: label it so global-teardown retires it
      const c = await captureBeneficiarySave(a.page, h);
      await replay(a.ctx.request, setField(setField(setField(c, 'program', `QA-Probe ${STAMP} required`), 'country', 'Bangladesh'), 'approvalStatus', 'rejected'));
    }
    expect(created, 'beneficiaries created without Program or Country (retired)').toEqual([]);
    await a.ctx.close();
  });

  test(...tc('TC-AP-06-002', `creates "${PROGRAM}" (never public); linked to "${ORG}" (TC-AP-06-010)`), async ({ browser }) => {
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/beneficiaries/new').open();
    const f = form(a.page, 'Create beneficiary');
    const orgs = await f.locator('[name="institutionId"] option').allInnerTexts();
    const org = orgs.find(o => o.includes(ORG)) ?? orgs.find(o => o.includes(env.ORG_LEGAL_NAME));
    expect(org, 'a QA organization in Recipient organization').toBeTruthy();
    await fill(f, { program: PROGRAM, country: 'Bangladesh', city: 'QA City', age: '9', institutionId: `label:${org!.trim()}` });
    expect(await f.locator('[name="approvalStatus"]').inputValue(), 'default approval').toBe('pending');
    expect(await f.locator('[name="consentStatus"]').inputValue(), 'default consent').toBe('missing');
    expect(await f.locator('[name="eligibilityStatus"]').inputValue(), 'default eligibility').toBe('pending');
    await f.getByRole('button', { name: 'Create beneficiary' }).click();
    await a.page.waitForLoadState('load'); await a.page.waitForTimeout(2000);
    const href = await runBeneficiary(a.page);
    await a.page.goto(href); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const internal = await detail(a.page, 'Internal ID'); const pub = await detail(a.page, 'Public sponsorship ID');
    evidence(`internal ${internal}; public "${pub}"; institution "${await detail(a.page, 'Institution')}"`);
    expect(internal).toMatch(/^BN-[0-9A-F]{8}$/);
    expect(pub, 'public ID differs from the internal ID').not.toBe(internal);
    expect(await detail(a.page, 'Approval')).toMatch(/pending/i);
    expect(await detail(a.page, 'Consent')).toMatch(/missing/i);
    expect.soft(await detail(a.page, 'Institution'), 'TC-AP-06-010 link').toContain(org!.trim());
    await a.ctx.close();
  });

  test(...tc('TC-AP-06-010', 'run\'s beneficiary linked at create (TC-AP-06-002); org detail checked'), async ({ browser }) => {
    const a = await admin(browser);
    const href = await runBeneficiary(a.page);
    await a.page.goto(href); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const inst = await detail(a.page, 'Institution');
    const bn = await detail(a.page, 'Internal ID');
    expect(inst).toMatch(/QA/);
    const o = await new RecipientsPage(a.page).open().then(() => new RecipientsPage(a.page).detailHrefFor(inst));
    if (o) { await new RecipientDetailPage(a.page, o).open(); evidence(`org detail mentions ${bn}: ${(await text(a.page.locator('main'))).includes(bn)}`); }
    await a.ctx.close();
  });

  test(...tc('TC-AP-06-005', 'replayed saves of the run\'s beneficiary with each age'), async ({ browser }) => {
    const a = await admin(browser);
    const href = await runBeneficiary(a.page);
    const cap = await captureBeneficiarySave(a.page, href);
    const stored: string[] = []; const bad: string[] = [];
    try {
      for (const v of ['-1', '0', '150', 'ten', '17']) {
        const res = await replay(a.ctx.request, setField(cap, 'age', v));
        await a.page.goto(href); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
        const age = await detail(a.page, 'Age');
        stored.push(`${v} → HTTP ${res.status()}, shown "${age}"`);
        if (['-1', '150', 'ten'].includes(v) && age.includes(v)) bad.push(v);
      }
    } finally {
      await replay(a.ctx.request, setField(cap, 'age', '9'));
    }
    evidence(stored.join('; '));
    expect(bad, 'unrealistic ages stored').toEqual([]);
    await a.ctx.close();
  });

  test(...tc('TC-AP-06-009', `run's beneficiary saved with the QA child's public ID ${QA_CHILD} (restored)`), async ({ browser, request }) => {
    const a = await admin(browser);
    const href = await runBeneficiary(a.page);
    await a.page.goto(href); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const original = await detail(a.page, 'Public sponsorship ID');
    const cap = await captureBeneficiarySave(a.page, href);
    let shown = '';
    try {
      const res = await replay(a.ctx.request, setField(cap, 'publicSponsorshipId', QA_CHILD));
      await a.page.goto(href); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      shown = await detail(a.page, 'Public sponsorship ID');
      evidence(`duplicate ${QA_CHILD} → HTTP ${res.status()}; run's beneficiary now shows "${shown}"`);
    } finally {
      await replay(a.ctx.request, setField(cap, 'publicSponsorshipId', original.replace(/^[—-]$/, '')));
    }
    expect(shown, 'duplicate public sponsorship ID saved').not.toBe(QA_CHILD);
    const pub = await request.get('/sponsor-a-child');
    expect(await pub.text(), 'QA child still listed publicly').toContain(QA_CHILD);
    await a.ctx.close();
  });

  test(...tc('TC-AP-06-006', `private fields set on the public QA child ${QA_CHILD}, searched in public HTML + RSC (restored)`), async ({ browser, request }) => {
    const a = await admin(browser);
    const href = await rowHref(a.page, '/admin/beneficiaries', QA_CHILD, BEN_HREF);
    expect(href).toBeTruthy();
    await a.page.goto(`${href}?edit=1`); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const f = form(a.page, 'Save changes');
    const fields = ['privateFullLegalName', 'privateDateOfBirth', 'privateGuardianInfo'];
    const original: Record<string, string> = {};
    for (const n of fields) original[n] = await f.locator(`[name="${n}"]`).inputValue();
    const marks = { privateFullLegalName: `QA Private Legal ${STAMP}`, privateDateOfBirth: '2015-01-02', privateGuardianInfo: `QA Guardian ${STAMP}` };
    try {
      await fill(f, marks);
      await f.getByRole('button', { name: 'Save changes' }).click();
      await a.page.waitForLoadState('load'); await a.page.waitForTimeout(2000);
      const pages = ['/sponsor-a-child', `/sponsor-a-child/${QA_CHILD}`];
      const leaks: string[] = [];
      for (const p of pages) {
        for (const headers of [{}, { RSC: '1' }] as Array<Record<string, string>>) {
          const body = await (await request.get(p, { headers })).text();
          for (const [k, v] of Object.entries(marks)) if (body.includes(v)) leaks.push(`${p}${'RSC' in headers ? ' (RSC)' : ''}: ${k}`);
        }
      }
      evidence(`searched ${pages.join(', ')} (HTML + RSC); donor portal half needs a verified donor`);
      expect(leaks, 'private fields in public responses').toEqual([]);
      // TC-AP-06-007 reads the audit right after this save
      const audit = new AuditTrailPage(a.page); await audit.open();
      const rows = (await audit.rows().allInnerTexts()).slice(0, 10).join('\n');
      test.info().annotations.push({ type: 'evidence', description: `TC-AP-06-007 audit check: private text in audit = ${Object.values(marks).some(v => rows.includes(v))}` });
      expect.soft(Object.values(marks).filter(v => rows.includes(v)), 'private text in the audit (TC-AP-06-007)').toEqual([]);
    } finally {
      try {
        await a.page.goto(`${href}?edit=1`); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
        await fill(form(a.page, 'Save changes'), original);
        await form(a.page, 'Save changes').getByRole('button', { name: 'Save changes' }).click();
        await a.page.waitForLoadState('load'); await a.page.waitForTimeout(2000);
      } catch {
        // retried with the seeded values; global-teardown does the same again
        await restoreQaChild(a.page, QA_CHILD).catch(() => undefined);
      }
    }
    await a.ctx.close();
  });

  test(...tc('TC-AP-06-007', 'audit after the TC-AP-06-006 save'), async ({ browser }) => {
    const a = await admin(browser);
    const audit = new AuditTrailPage(a.page); await audit.open();
    const rows = (await audit.rows().allInnerTexts()).slice(0, 25).join('\n');
    const found = [`QA Private Legal ${STAMP}`, `QA Guardian ${STAMP}`, '2015-01-02'].filter(v => rows.includes(v));
    evidence(`beneficiary entries: ${rows.split('\n').filter(r => /beneficiar/i.test(r)).length}`);
    expect(found, 'private values in audit text').toEqual([]);
    await a.ctx.close();
  });

  test(...tc('TC-AP-06-008', `XSS probe in the public story of the QA child ${QA_CHILD} (restored)`), async ({ browser, page }) => {
    test.setTimeout(420_000);
    const a = await admin(browser);
    const href = await rowHref(a.page, '/admin/beneficiaries', QA_CHILD, BEN_HREF);
    await a.page.goto(`${href}?edit=1`); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const original = await form(a.page, 'Save changes').locator('[name="storyPublic"]').inputValue();
    const probe = `QA story ${STAMP} ${XSS}`;
    const save = async (story: string) => {
      await a.page.goto(`${href}?edit=1`); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      await form(a.page, 'Save changes').locator('[name="storyPublic"]').fill(story);
      await form(a.page, 'Save changes').getByRole('button', { name: 'Save changes' }).click();
      await a.page.waitForLoadState('load'); await a.page.waitForTimeout(2000);
    };
    try {
      await save(probe);
      const pub = `/sponsor-a-child/${QA_CHILD}`;
      await expect.poll(async () => { await page.goto(`${pub}?qa=${Date.now()}`); return (await page.locator('body').innerText()).includes(`QA story ${STAMP}`); },
        { message: 'probe story visible on the public profile (polled for caching)', timeout: 120_000, intervals: [5000] }).toBe(true);
      await page.waitForTimeout(1500);
      expect(await page.evaluate(() => (window as unknown as { __qaxss?: number }).__qaxss), 'script ran on the public profile').toBeUndefined();
      expect(await page.locator('body').innerText(), 'probe shown as text').toContain('<script>window.__qaxss=1</script>');
    } finally {
      await save(original).catch(() => restoreQaChild(a.page, QA_CHILD)).catch(() => undefined); // teardown retries too
    }
    await a.ctx.close();
  });
});

test.describe('AP-07 Sponsorships (run\'s beneficiary only; ended inactive)', () => {
  const NOTE = `QA note ${STAMP}`;
  /** Internal ID (BN-…) of the run's beneficiary. The sponsorship list shows IDs only, not the stage note. */
  async function runBn(page: Page): Promise<string> {
    await page.goto(await runBeneficiary(page)); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const bn = await detail(page, 'Internal ID');
    expect(bn).toMatch(/^BN-[0-9A-F]{8}$/);
    return bn;
  }
  /** Detail links of the sponsorships of `bn`. */
  async function sponsorshipsOf(page: Page, bn: string): Promise<string[]> {
    await new AdminPage(page, '/admin/sponsorships').open();
    return page.locator('main tr', { hasText: bn }).evaluateAll(trs => trs.map(tr => tr.querySelector('a[href^="/admin/sponsorships/"]')?.getAttribute('href') || '').filter(Boolean));
  }
  async function beneficiaryOption(page: Page, bn: string): Promise<string> {
    await new AdminPage(page, '/admin/sponsorships/new').open();
    const label = (await page.locator('main [name="beneficiaryId"] option').allInnerTexts()).find(o => o.includes(bn));
    expect(label, `${bn} in the Beneficiary list`).toBeTruthy();
    expect(label!).not.toMatch(FORBIDDEN);
    return label!.trim();
  }
  /** The run's sponsorship: the one whose detail shows the stage note. Leaves the page on its detail. */
  async function runSponsorship(page: Page): Promise<string> {
    const bn = await runBn(page);
    for (const h of await sponsorshipsOf(page, bn)) {
      await page.goto(h); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      if ((await text(page.locator('main'))).includes(NOTE)) return h;
    }
    throw new Error(`no sponsorship of ${bn} with stage note "${NOTE}" (TC-AP-07-002)`);
  }
  const editForm = (page: Page) => page.locator('main form', { has: page.locator('[name="status"]') });

  test(...tc('TC-AP-07-003', 'browser validation, then a replayed create without Beneficiary / amount'), async ({ browser }) => {
    const a = await admin(browser);
    const bn = await runBn(a.page);
    const before = await sponsorshipsOf(a.page, bn);
    const allBefore = await hrefs(a.page, '/admin/sponsorships', SPON_HREF);
    const label = await beneficiaryOption(a.page, bn);
    const f = form(a.page, 'Create sponsorship');
    for (const n of ['beneficiaryId', 'monthlyAmount']) expect(await f.locator(`[name="${n}"]`).evaluate(e => (e as HTMLInputElement).required), `${n} required`).toBe(true);
    await fill(f, { beneficiaryId: `label:${label}`, monthlyAmount: '30', approvalStage: `QA probe required ${STAMP}` });
    const cap = await captureAction(a.page, '/admin/sponsorships/new', () => f.getByRole('button', { name: 'Create sponsorship' }).click());
    for (const field of ['monthlyAmount', 'beneficiaryId']) {
      const res = await replay(a.ctx.request, setField(cap, field, ''));
      evidence(`${field} empty → HTTP ${res.status()}`);
    }
    expect((await sponsorshipsOf(a.page, bn)).length, 'sponsorship created without an amount').toBe(before.length);
    const allAfter = await hrefs(a.page, '/admin/sponsorships', SPON_HREF);
    expect(allAfter.filter(h => !allBefore.includes(h)), 'sponsorship created without a beneficiary').toEqual([]);
    await a.ctx.close();
  });

  test(...tc('TC-AP-07-006', 'unknown sponsor email refused (donor portal half needs a verified donor)'), async ({ browser }) => {
    const a = await admin(browser);
    const bn = await runBn(a.page);
    const before = await sponsorshipsOf(a.page, bn);
    const label = await beneficiaryOption(a.page, bn);
    const f = form(a.page, 'Create sponsorship');
    await fill(f, { beneficiaryId: `label:${label}`, donorLookup: `qa-unknown-${SHORT}@example.invalid`, monthlyAmount: '30', approvalStage: `QA probe unknown ${STAMP}` });
    await f.getByRole('button', { name: 'Create sponsorship' }).click();
    await a.page.waitForLoadState('load'); await a.page.waitForTimeout(2000);
    const msg = (await text(a.page.locator('main'))).match(/[^.]*(not found|no donor|unknown|could not find|match)[^.]*/i)?.[0]?.trim() ?? '';
    const after = await sponsorshipsOf(a.page, bn);
    evidence(`unknown email: ${after.length > before.length ? 'sponsorship CREATED' : `refused: "${msg}"`}`);
    expect(after.length, 'sponsorship created for an unknown sponsor email').toBe(before.length);
    expect.soft(msg, 'clear error').not.toBe('');
    await a.ctx.close();
  });

  test(...tc('TC-AP-07-002', 'run\'s beneficiary, QA donor, $30 monthly, consent verified, stage note (TC-AP-07-009)'), async ({ browser }) => {
    const a = await admin(browser);
    const bn = await runBn(a.page);
    const before = await sponsorshipsOf(a.page, bn);
    const label = await beneficiaryOption(a.page, bn);
    const f = form(a.page, 'Create sponsorship');
    await fill(f, { beneficiaryId: `label:${label}`, donorLookup: env.DONOR_EMAIL, monthlyAmount: '30', frequency: 'monthly', status: 'awaiting', consentStatus: 'verified', startDate: new Date().toISOString().slice(0, 10), approvalStage: NOTE });
    await f.getByRole('button', { name: 'Create sponsorship' }).click();
    await a.page.waitForLoadState('load'); await a.page.waitForTimeout(2000);
    const after = await sponsorshipsOf(a.page, bn);
    expect(after.length, 'one sponsorship created').toBe(before.length + 1);
    const t = await text(a.page.locator('main'));
    const row = (await a.page.locator('main tr', { hasText: bn }).first().innerText()).replace(/\s+/g, ' ');
    const section = t.indexOf(row.split(' ')[0]) > t.indexOf('Active & awaiting sponsorship') ? 'Active & awaiting' : 'Needs review / incomplete';
    evidence(`row "${row}" under "${section}" (the beneficiary is not approved, by design: nothing made public)`);
    const href = await runSponsorship(a.page);
    const d = await text(a.page.locator('main'));
    evidence(`detail: ${d.slice(0, 260)}`);
    expect(href).toMatch(SPON_HREF);
    expect(d).toMatch(/SPS-[0-9A-F]{8}/);
    expect(d).toMatch(/Monthly amount \$30\.00/);
    expect(d).toMatch(/Consent Verified/);
    expect(d, 'sponsor linked').toMatch(/Donor D-\d+/);
    expect.soft(d, 'funds received $0').toMatch(/Funds received \$0\.00/);
    await a.ctx.close();
  });

  test(...tc('TC-AP-07-009', 'stage note shown; nothing queued for approval'), async ({ browser }) => {
    const a = await admin(browser);
    await runSponsorship(a.page);
    expect(await text(a.page.locator('main'))).toContain(`Approval stage ${NOTE}`);
    await new AdminPage(a.page, '/admin').open();
    expect.soft(await text(a.page.locator('main')), 'stage note on Overview as an approval item').not.toContain(NOTE);
    await a.ctx.close();
  });

  test(...tc('TC-AP-07-007', 'run\'s sponsorship (beneficiary not approved) is in "Needs review"; not public'), async ({ browser, request }) => {
    const a = await admin(browser);
    const bn = await runBn(a.page);
    await new AdminPage(a.page, '/admin/sponsorships').open();
    const t = await text(a.page.locator('main'));
    const needs = t.slice(t.indexOf('Needs review'), t.indexOf('Active & awaiting sponsorship'));
    expect(needs, 'in Needs review / incomplete').toContain(bn);
    expect(await (await request.get('/sponsor-a-child')).text(), 'run\'s beneficiary public').not.toContain(bn);
    await a.ctx.close();
  });

  test(...tc('TC-AP-07-005', 'replayed saves of the run\'s sponsorship with each amount'), async ({ browser }) => {
    const a = await admin(browser);
    const href = await runSponsorship(a.page);
    await a.page.goto(`${href}?edit=1`); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const f = editForm(a.page);
    expect(await f.count(), 'sponsorship edit form').toBeGreaterThan(0);
    const cap = await captureAction(a.page, href, () => f.locator('button[type="submit"]').last().click());
    const amount = async () => { await a.page.goto(href); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined); return (await text(a.page.locator('main'))).match(/Monthly amount (\S+)/)?.[1] ?? ''; };
    const out: string[] = []; const bad: string[] = [];
    try {
      for (const v of ['0', '-30', 'abc', '30.555', '100000']) {
        const res = await replay(a.ctx.request, setField(cap, 'monthlyAmount', v));
        const shown = await amount();
        out.push(`${v} → HTTP ${res.status()}, shown ${shown}`);
        if ((v === '0' && shown === '$0.00') || (v === '-30' && shown.includes('-')) || (v === 'abc' && !/\d/.test(shown))) bad.push(v);
        await replay(a.ctx.request, setField(cap, 'monthlyAmount', '30'));
      }
    } finally {
      await replay(a.ctx.request, setField(cap, 'monthlyAmount', '30'));
    }
    evidence(out.join('; '));
    expect(bad, 'invalid amounts stored').toEqual([]);
    await a.ctx.close();
  });

  test(...tc('TC-AP-07-008', 'awaiting → partially sponsored → sponsored → inactive (ends inactive)'), async ({ browser }) => {
    const a = await admin(browser);
    const href = await runSponsorship(a.page);
    const seen: string[] = [];
    for (const [value, label] of [['partially_sponsored', 'Partially sponsored'], ['sponsored', 'Sponsored'], ['inactive', 'Inactive']]) {
      await a.page.goto(`${href}?edit=1`); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      const f = editForm(a.page);
      await f.locator('[name="status"]').selectOption(value);
      await f.locator('button[type="submit"]').last().click();
      await a.page.waitForLoadState('load'); await a.page.waitForTimeout(2000);
      await a.page.goto(href); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      const status = (await text(a.page.locator('main'))).match(/Status (Awaiting|Partially sponsored|Sponsored|Inactive)/i)?.[1] ?? '';
      seen.push(`${value}: shown "${status}"`);
      expect.soft(status.toLowerCase(), `status ${value}`).toBe(label.toLowerCase());
    }
    evidence(seen.join(' · '));
    await a.ctx.close();
  });
});

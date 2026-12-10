import { request as pwRequest, type Browser, type Page } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE, ORG_B_STATE } from '../../src/config/paths';
import { OrgChildrenPage, OrgDocumentsPage, OrgMessagesPage, OrgPortalPage, OrgProfilePage, OrgRegisterPage } from '../../src/pages/org/OrgPages';
import { AdminPage, NewUserPage, RecipientsPage, resolveProbeTickets, returnProbeSubmissions, reviewProbeDocuments } from '../../src/pages/admin/AdminPages';
import { empty, fakeJpg, gif, html, pdf, pdfOfSize, png, TEN_MB, xssSvg, type UploadFile } from '../../src/data/files';
import { captureAction, dropField, replay, setField, setFile, type CapturedAction } from '../../src/utils/multipart';

/**
 * OP validation / server-enforcement cases, run as QA Org B (ORG_B_*), which is kept free of child profiles,
 * documents and messages so "nothing was created" is easy to see. Each case should create NOTHING when the site
 * behaves; if the server wrongly accepts an input, the test fails and the stray QA-labelled record is named in the
 * report (clean-up note in the failure message).
 * Server-side halves use capture-and-replay: the UI builds a real request, it is aborted before it leaves the browser,
 * then a modified copy is re-sent.
 */

// Before/after oracles (Pending review count, empty lists) need these tests to run one at a time, in order.
test.describe.configure({ mode: 'default' });

const PROBE = 'automated validation probe';
/** Run-unique suffix: markers must never match records left by earlier runs. */
const RUN = (process.env.QA_RUN_ID || `local${Date.now()}`).replace(/\D/g, '').slice(0, 14);

/**
 * Un-queues anything a run leaked (only possible if the site wrongly accepted a probe): probe submissions are
 * returned, probe tickets resolved and probe documents marked reviewed, so staff queues stay clean.
 */
test.afterAll(async ({ browser }) => {
  test.setTimeout(300_000);
  const ctx = await browser.newContext({ storageState: ADMIN_STATE });
  const page = await ctx.newPage();
  const returned = await returnProbeSubmissions(page, env.get('ORG_B_LEGAL_NAME'), PROBE);
  const tickets = await resolveProbeTickets(page);
  const r = new RecipientsPage(page); await r.open();
  const hrefB = await r.detailHrefFor(env.get('ORG_B_LEGAL_NAME'));
  const docs = hrefB ? await reviewProbeDocuments(page, hrefB, /(evil\.jpg|xss\.svg|big\.pdf|empty\.pdf|qa-test\.pdf)/) : 0;
  if (returned.length || tickets.length || docs) console.log(`[cleanup] submissions returned: ${returned.join(', ') || '-'}; tickets resolved: ${tickets.join(', ') || '-'}; documents reviewed: ${docs}`);
  await ctx.close();
});

async function orgB(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ storageState: ORG_B_STATE });
  return ctx.newPage();
}
async function pendingReview(page: Page): Promise<number> {
  await page.goto('/organization');
  const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  return Number(t.match(/Pending review (\d+)/)?.[1] ?? NaN);
}
async function listText(page: Page, path: string): Promise<string> {
  await page.goto(path);
  return (await page.locator('main').innerText()).replace(/\s+/g, ' ');
}
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });

/** Captures a valid child-profile submit for Org B (aborted, so nothing is saved). */
async function captureChildSubmit(page: Page): Promise<CapturedAction> {
  const c = new OrgChildrenPage(page);
  await c.open();
  await c.fillValid({ consent: pdf('QA consent probe - not a real child'), photo: png() });
  return captureAction(page, '/organization/children', () => c.submitForReview.click());
}

test.describe('OP-05 Child profile validation (Org B, nothing should be created)', () => {
  test.describe.configure({ timeout: 120_000 });

  test(...tc('TC-OP-05-003'), async ({ browser }) => {
    const page = await orgB(browser);
    const before = await pendingReview(page);
    const c = new OrgChildrenPage(page); await c.open(); await c.showForm();
    await c.submitForReview.click();
    for (const f of ['fullLegalName', 'age', 'country', 'program', 'story', 'consent']) {
      await expect.soft(c.field(f), `${f} required`).toHaveJSProperty('validity.valueMissing', true);
    }
    expect(await pendingReview(page), 'nothing submitted').toBe(before);
    await page.context().close();
  });

  test(...tc('TC-OP-05-005', 'accept list checked in the UI; .gif and .heic replayed to the server (a .jfif is JPEG content and is accepted by content, see doc)'), async ({ browser }) => {
    const page = await orgB(browser);
    const c = new OrgChildrenPage(page); await c.open(); await c.showForm();
    await expect(c.field('photo')).toHaveAttribute('accept', '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp');
    const before = await pendingReview(page);
    const base = await captureChildSubmit(page);
    const heic: UploadFile = { name: 'qa.heic', mimeType: 'image/heic', buffer: Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypheic', 'latin1'), Buffer.alloc(64)]) };
    for (const f of [gif(), heic]) {
      const res = await replay(page.request, setFile(base, 'photo', f));
      evidence(`${f.name} → HTTP ${res.status()}`);
      if (await pendingReview(page) !== before) { evidence(`${f.name} was ACCEPTED (stopped; submission returned by clean-up)`); break; }
    }
    expect(await pendingReview(page), 'server accepted a photo type the UI does not advertise (clean up the new QA Probe Child submission)').toBe(before);
    await page.context().close();
  });

  test(...tc('TC-OP-05-006', 'renamed exe, SVG with script, HTML, PDF as the photo'), async ({ browser }) => {
    const page = await orgB(browser);
    const before = await pendingReview(page);
    const base = await captureChildSubmit(page);
    for (const f of [fakeJpg(), xssSvg(), html(), pdf('not a photo', 'photo.pdf')]) {
      const res = await replay(page.request, setFile(base, 'photo', f));
      evidence(`${f.name} → HTTP ${res.status()}`);
      expect.soft(res.status(), `${f.name}: no server error`).toBeLessThan(500);
      if (await pendingReview(page) !== before) { evidence(`${f.name} was ACCEPTED (stopped; submission returned by clean-up)`); break; }
    }
    expect(await pendingReview(page), 'a malicious/wrong photo file was accepted (clean up the QA Probe Child submission)').toBe(before);
    await page.context().close();
  });

  test(...tc('TC-OP-05-007', 'photo of 10 MB + 1 byte, and an empty consent file, replayed (an empty optional photo is treated as no photo)'), async ({ browser }) => {
    const page = await orgB(browser);
    const before = await pendingReview(page);
    const base = await captureChildSubmit(page);
    const big = { ...pdfOfSize(TEN_MB + 1), name: 'big.png', mimeType: 'image/png' };
    big.buffer = Buffer.concat([png().buffer, Buffer.alloc(TEN_MB + 1 - png().buffer.length)]);
    for (const [field, f] of [['photo', big], ['consent', empty('empty-consent.pdf')]] as const) {
      const res = await replay(page.request, setFile(base, field, f), { timeout: 180_000 });
      evidence(`${f.name} (${f.buffer.length} bytes) → HTTP ${res.status()}`);
      expect.soft(res.status(), `${f.name}: no server error`).toBeLessThan(500);
      if (await pendingReview(page) !== before) { evidence(`${f.name} was ACCEPTED (stopped; submission returned by clean-up)`); break; }
    }
    expect(await pendingReview(page), 'oversize/empty photo accepted').toBe(before);
    await page.context().close();
  });

  test(...tc('TC-OP-05-009'), async ({ browser }) => {
    const page = await orgB(browser);
    const c = new OrgChildrenPage(page); await c.open(); await c.showForm();
    await expect(c.field('consent')).toHaveJSProperty('required', true);
    const before = await pendingReview(page);
    const base = await captureChildSubmit(page);
    const res = await replay(page.request, dropField(base, 'consent'));
    evidence(`no consent → HTTP ${res.status()}`);
    expect(await pendingReview(page), 'submission without consent accepted').toBe(before);
    await page.context().close();
  });

  test(...tc('TC-OP-05-026', 'UI: future date blocked by max=today; DOB/age consistency is a reviewer check'), async ({ browser }) => {
    const page = await orgB(browser);
    const c = new OrgChildrenPage(page); await c.open(); await c.showForm();
    const today = new Date().toISOString().slice(0, 10);
    const max = await c.field('dateOfBirth').getAttribute('max');
    expect(max! >= new Date(Date.now() - 86_400_000).toISOString().slice(0, 10) && max! <= today, `max=${max}`).toBe(true);
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    await c.field('dateOfBirth').fill(tomorrow);
    expect(await c.field('dateOfBirth').evaluate(e => (e as HTMLInputElement).validity.rangeOverflow)).toBe(true);
    await page.context().close();
  });

  test(...tc('TC-OP-05-027', 'UI maxLength 1500; 1501 and 10,000 replayed (the 1500-accepted half needs a real submission)'), async ({ browser }) => {
    const page = await orgB(browser);
    const c = new OrgChildrenPage(page); await c.open(); await c.showForm();
    await expect(c.field('story')).toHaveAttribute('maxlength', '1500');
    const before = await pendingReview(page);
    const base = await captureChildSubmit(page);
    for (const n of [1501, 10_000]) {
      const res = await replay(page.request, setField(base, 'story', 'Q'.repeat(n)));
      evidence(`story ${n} chars → HTTP ${res.status()}`);
      expect.soft(res.status(), `${n}: no server error`).toBeLessThan(500);
    }
    expect(await pendingReview(page), 'over-long story accepted by the server').toBe(before);
    await page.context().close();
  });

  test(...tc('TC-OP-05-016', '10,000-char Unicode/emoji story replayed: limit must hold server-side; display half needs an approved profile'), async ({ browser }) => {
    const page = await orgB(browser);
    const before = await pendingReview(page);
    const base = await captureChildSubmit(page);
    const story = ('বারাকাহ শিক্ষা 📚 برکت\n').repeat(500).slice(0, 10_000);
    const res = await replay(page.request, setField(base, 'story', story));
    evidence(`10,000-char Unicode story → HTTP ${res.status()}`);
    expect(res.status()).toBeLessThan(500);
    expect(await pendingReview(page), 'limit not enforced server-side').toBe(before);
    await page.context().close();
  });

  test(...tc('TC-OP-05-031', 'records whether values are kept; asserts nothing is submitted'), async ({ browser }) => {
    const page = await orgB(browser);
    const before = await pendingReview(page);
    const c = new OrgChildrenPage(page); await c.open(); await c.showForm();
    await c.field('fullLegalName').fill('QA Hide-form probe');
    await c.field('city').fill('QA City');
    await c.hideForm.click();
    await expect(c.field('fullLegalName')).toBeHidden();
    await c.showForm();
    evidence(`after Hide/Show: legal name "${await c.field('fullLegalName').inputValue()}", city "${await c.field('city').inputValue()}"`);
    expect(await pendingReview(page)).toBe(before);
    await page.context().close();
  });
});

test.describe('OP-08 / OP-09 / OP-10 Documents, messages, profile validation (Org B)', () => {
  test.describe.configure({ timeout: 120_000 });

  test(...tc('TC-OP-08-003'), async ({ browser }) => {
    const page = await orgB(browser);
    const d = new OrgDocumentsPage(page);
    const listBefore = await listText(page, d.path);
    for (const f of [fakeJpg(), xssSvg(), pdfOfSize(TEN_MB + 1), empty()]) {
      await d.open();
      await d.category.selectOption({ label: 'Receipt' });
      await d.file.setInputFiles(f);
      await d.upload.click();
      await page.waitForLoadState('load');
      await page.waitForTimeout(1500);
      const t = (await d.main.innerText()).replace(/\s+/g, ' ');
      evidence(`${f.name}: ${t.match(/[^.]*(?:not allowed|too large|empty|type|invalid|must be|only)[^.]*\./i)?.[0] || '(no message found)'}`);
    }
    expect(await listText(page, d.path), 'an invalid document was stored for Org B (clean it up)').toContain('No documents uploaded yet.');
    expect(listBefore).toContain('No documents uploaded yet.');
    await page.context().close();
  });

  test(...tc('TC-OP-08-010', 'type required (UI) and 10 MB + 1 rejected; exactly 10 MB accepted needs a stored file'), async ({ browser }) => {
    const page = await orgB(browser);
    const d = new OrgDocumentsPage(page); await d.open();
    await expect(d.category).toHaveJSProperty('required', true);
    await d.file.setInputFiles(pdf());
    await d.upload.click();
    await expect(d.category).toHaveJSProperty('validity.valueMissing', true);
    const cap = await captureAction(page, d.path, async () => { await d.category.selectOption({ label: 'Periodic report' }); await d.upload.click(); });
    const res = await replay(page.request, setFile(cap, 'file', pdfOfSize(TEN_MB + 1)), { timeout: 180_000 });
    evidence(`10 MB + 1 → HTTP ${res.status()}`);
    expect(await listText(page, d.path), '10 MB + 1 file stored').toContain('No documents uploaded yet.');
    await page.context().close();
  });

  test(...tc('TC-OP-09-008', 'category/body required and maxLength in the UI; 5001 chars replayed (5000-accepted half creates a message)'), async ({ browser }) => {
    const page = await orgB(browser);
    const m = new OrgMessagesPage(page); await m.open();
    await m.send.click();
    await expect(m.category).toHaveJSProperty('validity.valueMissing', true);
    await m.category.selectOption({ label: 'Document request' });
    await m.send.click();
    await expect(m.body).toHaveJSProperty('validity.valueMissing', true);
    await expect(m.body).toHaveAttribute('maxlength', '5000');
    await m.body.fill('QA message probe (aborted, never sent)');
    const cap = await captureAction(page, m.path, () => m.send.click());
    const marker = `[len-5001-${RUN}]`;
    const res = await replay(page.request, setField(cap, 'body', `${marker} ${'Q'.repeat(5001 - marker.length - 1)}`));
    evidence(`5001 chars → HTTP ${res.status()}`);
    expect(await listText(page, m.path), '5001-char message stored').not.toContain(marker);
    await page.context().close();
  });

  test(...tc('TC-OP-10-004', 'email/maxLength in the UI; phone 65 and address 2001 replayed; XSS-name half creates a proposal'), async ({ browser }) => {
    const page = await orgB(browser);
    const p = new OrgProfilePage(page); await p.open();
    await expect(p.field('authorizedContactEmail')).toHaveAttribute('type', 'email');
    await p.field('authorizedContactEmail').fill('bad@');
    expect(await p.field('authorizedContactEmail').evaluate(e => !(e as HTMLInputElement).checkValidity())).toBe(true);
    for (const [f, n] of [['authorizedContactPhone', '64'], ['physicalAddress', '2000'], ['authorizedContactName', '255'], ['authorizedContactEmail', '255']] as const) {
      await expect.soft(p.field(f), `${f} maxlength`).toHaveAttribute('maxlength', n);
    }
    await p.open();
    const waitingBefore = await orgBWaiting(browser);
    const cap = await captureAction(page, p.path, () => p.propose.click());
    for (const [f, v] of [['authorizedContactPhone', '1'.repeat(65)], ['physicalAddress', 'Q'.repeat(2001)]] as const) {
      const res = await replay(page.request, setField(cap, f, v));
      evidence(`${f} ${v.length} chars → HTTP ${res.status()}`);
    }
    expect(await orgBWaiting(browser), 'an over-length proposal was accepted (staff will see it waiting on QA Org B)').toBe(waitingBefore);
    await page.context().close();
  });
});

/** "N waiting" on QA Org B's row in Admin → Recipient Organizations (0 when none). */
async function orgBWaiting(browser: Browser): Promise<number> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE });
  const r = new RecipientsPage(await ctx.newPage()); await r.open();
  const row = await r.row(env.get('ORG_B_LEGAL_NAME')).innerText();
  await ctx.close();
  return Number(row.match(/(\d+)\s*waiting/)?.[1] || 0);
}

test.describe('OP-12 Server-action abuse (Org B)', () => {
  test.describe.configure({ timeout: 120_000 });

  /** Captures a send-message action whose body carries a unique marker, so a leaked message names its variant. */
  async function messageAction(page: Page, marker: string): Promise<CapturedAction> {
    const m = new OrgMessagesPage(page); await m.open();
    await m.category.selectOption({ label: 'Document request' });
    await m.body.fill(`QA server-action probe [${marker}-${RUN}] (must never be stored)`);
    return captureAction(page, m.path, () => m.send.click());
  }
  /** Searches the ADMIN inbox (every org's tickets), so a probe stored under any org is caught. */
  const leaked = async (page: Page, marker: string) => {
    const ctx = await page.context().browser()!.newContext({ storageState: ADMIN_STATE });
    const inbox = new AdminPage(await ctx.newPage(), '/admin/inbox'); await inbox.open();
    const hit = (await inbox.bodyText()).includes(`[${marker}-${RUN}]`);
    await ctx.close();
    return hit;
  };

  test(...tc('TC-OP-12-004', 'messages and documents actions replayed with no cookie'), async ({ browser }) => {
    const page = await orgB(browser);
    const msg = await messageAction(page, 'no-session');
    const d = new OrgDocumentsPage(page); await d.open();
    await d.category.selectOption({ label: 'Receipt' }); await d.file.setInputFiles(pdf());
    const doc = await captureAction(page, d.path, () => d.upload.click());
    // Explicit empty jar: inside the runner, request.newContext() otherwise inherits the project's (Org A) session.
    const anon = await pwRequest.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } });
    expect((await anon.storageState()).cookies, 'replay context has no cookies').toEqual([]);
    for (const [name, a] of [['message', msg], ['document', doc]] as const) {
      const res = await replay(anon, a);
      const body = await res.text();
      evidence(`${name} without session → HTTP ${res.status()} ${res.headers()['location'] || ''}`);
      expect.soft(body, `${name}: no portal data in the response`).not.toMatch(new RegExp(env.get('ORG_B_LEGAL_NAME')));
    }
    await anon.dispose();
    expect(await leaked(page, 'no-session'), 'message stored without a session').toBe(false);
    expect(await listText(page, '/organization/documents')).toContain('No documents uploaded yet.');
    await page.context().close();
  });

  test(...tc('TC-OP-12-005', 'forged Origin on a real session'), async ({ browser }) => {
    const page = await orgB(browser);
    const msg = await messageAction(page, 'forged-origin');
    const res = await replay(page.request, msg, { origin: 'https://evil.example' });
    evidence(`forged Origin → HTTP ${res.status()}`);
    expect(await leaked(page, 'forged-origin'), 'cross-origin action was executed').toBe(false);
    await page.context().close();
  });

  test(...tc('TC-OP-12-012', 'broken action header, oversized field, duplicated fields'), async ({ browser }) => {
    const page = await orgB(browser);
    const msg = await messageAction(page, 'malformed');
    const withBody = (marker: string, a: CapturedAction = msg) => setField(a, 'body', `QA server-action probe [${marker}-${RUN}]`);
    const variants: Array<[string, CapturedAction, Record<string, string>?]> = [
      ['unknown-action-id', withBody('unknown-action-id'), { 'next-action': 'deadbeef'.repeat(5) }],
      ['5mb-body', setField(msg, 'body', `[5mb-body-${RUN}] ${'Q'.repeat(5 * 1024 * 1024)}`)],
      ['bad-category', setField(withBody('bad-category'), 'category', 'not_a_category')],
      ['empty-multipart', { ...msg, parts: [] }],
    ];
    for (const [name, a, headers] of variants) {
      const res = await replay(page.request, a, { extraHeaders: headers, timeout: 60_000 });
      const body = await res.text();
      evidence(`${name} → HTTP ${res.status()}`);
      expect.soft(res.status(), `${name}: no 500`).toBeLessThan(500);
      expect.soft(body, `${name}: no stack trace`).not.toMatch(/at \w+ \(|node_modules|\.js:\d+:\d+/);
    }
    for (const m of ['unknown-action-id', '5mb-body', 'bad-category']) expect.soft(await leaked(page, m), `${m} stored`).toBe(false);
    await page.context().close();
  });

  test(...tc('TC-OP-12-013', 'admin "Create user" action posted with the Org B cookie'), async ({ browser }) => {
    const admin = await browser.newContext({ storageState: ADMIN_STATE });
    const ap = await admin.newPage();
    const form = new NewUserPage(ap); await form.open();
    const probe = 'qa_org_action_probe';
    const payload = await form.capturePayload({ fullName: 'QA org-session probe (must never exist)', username: probe, email: env.ORG_EMAIL.replace(/\+[^@]*@/, '+org-action-probe@'), role: 'Content Manager', password: `Qa-Probe-${Date.now()}#Zz` });
    const page = await orgB(browser);
    for (const path of ['/admin/users/new', '/organization/messages']) {
      const res = await page.request.post(path, { multipart: payload, headers: { Origin: env.BASE_URL }, maxRedirects: 0, failOnStatusCode: false });
      evidence(`${path} → HTTP ${res.status()} ${res.headers()['location'] || ''}`);
    }
    await new AdminPage(ap, '/admin/users').open();
    expect(await ap.locator('main').innerText(), 'org session created an admin user').not.toContain(probe);
    await admin.close(); await page.context().close();
  });
});

test.describe('OP-04 Status changes enforced (admin side, QA Org B)', () => {
  test.describe.configure({ timeout: 120_000 });

  async function orgBDetail(page: Page): Promise<string> {
    const r = new RecipientsPage(page); await r.open();
    return (await r.detailHrefFor(env.get('ORG_B_LEGAL_NAME')))!;
  }
  const statusOf = async (page: Page, href: string) => ((await new AdminPage(page, href).open(), await page.locator('main').innerText()).match(/Due-diligence status\s+([A-Za-z ]+?)\s+Last review/)?.[1] || '').trim();

  test(...tc('TC-OP-04-009', 'Approved org only (one org per status is not available on staging)'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE }); const page = await ctx.newPage();
    const href = await orgBDetail(page);
    await page.goto(href);
    const select = page.locator('main form', { has: page.getByRole('button', { name: 'Change status' }) }).locator('select');
    await expect(select.locator('option').nth(1)).toBeAttached({ timeout: 30_000 }); // admin pages stream in
    const opts = (await select.locator('option').allInnerTexts()).map(s => s.trim()).filter(s => !/^Choose/.test(s));
    expect(opts).toEqual(['Enhanced monitoring', 'Suspended']);
    await ctx.close();
  });

  test(...tc('TC-OP-04-011', 'empty reason on Approved → Enhanced monitoring; reverted automatically if it went through'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE }); const page = await ctx.newPage();
    const href = await orgBDetail(page);
    expect(await statusOf(page, href)).toBe('Approved');
    const form = page.locator('main form', { has: page.getByRole('button', { name: 'Change status' }) });
    await form.locator('select').selectOption({ label: 'Enhanced monitoring' });
    await form.locator('textarea, input[type=text]').first().fill('');
    await form.getByRole('button', { name: 'Change status' }).click();
    await page.waitForTimeout(2500);
    const msg = (await form.innerText()).replace(/\s+/g, ' ');
    const after = await statusOf(page, href);
    evidence(`after empty-reason submit: status "${after}"; form says "${msg.slice(0, 160)}"`);
    if (after !== 'Approved') { // put QA Org B back
      const f = page.locator('main form', { has: page.getByRole('button', { name: 'Change status' }) });
      await f.locator('select').selectOption({ label: 'Approved' });
      await f.locator('textarea, input[type=text]').first().fill('QA: revert after TC-OP-04-011 (empty reason was accepted)');
      await f.getByRole('button', { name: 'Change status' }).click();
    }
    expect(after, 'status changed with an empty reason').toBe('Approved');
    await ctx.close();
  });

  test(...tc('TC-OP-04-010', 'Approved → Closed (not an allowed transition) forged on the real admin action'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE }); const page = await ctx.newPage();
    const href = await orgBDetail(page);
    await page.goto(href);
    const form = page.locator('main form', { has: page.getByRole('button', { name: 'Change status' }) });
    await form.locator('select').selectOption({ label: 'Enhanced monitoring' });
    await form.locator('textarea, input[type=text]').first().fill('QA: forged transition probe (must be refused)');
    const cap = await captureAction(page, href, () => form.getByRole('button', { name: 'Change status' }).click());
    const key = cap.parts.find(p => p.data.toString() === 'enhanced_monitoring' || /enhanced/i.test(p.data.toString()) && p.data.length < 40);
    expect(key, 'status field found in the captured action').toBeTruthy();
    const forged = { ...cap, parts: cap.parts.map(p => p === key ? { ...p, data: Buffer.from(p.data.toString().replace(/enhanced[_ ]?monitoring/i, 'closed')) } : p) };
    const res = await replay(page.request, forged);
    evidence(`forged closed → HTTP ${res.status()}; field ${key!.name}`);
    const after = await statusOf(page, href);
    if (after !== 'Approved') {
      const f = page.locator('main form', { has: page.getByRole('button', { name: 'Change status' }) });
      await f.locator('select').selectOption({ label: 'Approved' });
      await f.locator('textarea, input[type=text]').first().fill('QA: revert after TC-OP-04-010 (forged transition was accepted)');
      await f.getByRole('button', { name: 'Change status' }).click();
    }
    expect(after, 'forged transition accepted').toBe('Approved');
    await ctx.close();
  });

  test(...tc('TC-OP-04-017', 'admin status action replayed with the Org B session'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE }); const page = await ctx.newPage();
    const href = await orgBDetail(page);
    await page.goto(href);
    const form = page.locator('main form', { has: page.getByRole('button', { name: 'Change status' }) });
    await form.locator('select').selectOption({ label: 'Enhanced monitoring' });
    await form.locator('textarea, input[type=text]').first().fill('QA: org-session probe (must be refused)');
    const cap = await captureAction(page, href, () => form.getByRole('button', { name: 'Change status' }).click());
    const org = await orgB(browser);
    const res = await replay(org.request, cap);
    evidence(`org session → HTTP ${res.status()} ${res.headers()['location'] || ''}`);
    const after = await statusOf(page, href);
    if (after !== 'Approved') {
      const f = page.locator('main form', { has: page.getByRole('button', { name: 'Change status' }) });
      await f.locator('select').selectOption({ label: 'Approved' });
      await f.locator('textarea, input[type=text]').first().fill('QA: revert after TC-OP-04-017 (org session changed its own status)');
      await f.getByRole('button', { name: 'Change status' }).click();
    }
    expect(after, 'org changed its own status').toBe('Approved');
    await ctx.close(); await org.context().close();
  });

  test(...tc('TC-OP-04-015', 'approved orgs exist: only Approved/Enhanced orgs offered'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE }); const page = await ctx.newPage();
    const r = new RecipientsPage(page); await r.open();
    const eligible = (await r.bodyRows().allInnerTexts()).filter(t => /Approved|Enhanced monitoring/.test(t)).map(t => t.split(/[\t\n]/)[0].replace(/\d+ waiting/, '').trim()); // cells are tab-separated
    await page.goto('/admin/funds/distributions');
    await expect(page.locator('main select[name="organizationId"] option').nth(1)).toBeAttached({ timeout: 30_000 });
    const offered = (await page.locator('main select[name="organizationId"] option').allInnerTexts()).map(s => s.replace(/\s*\(RO-[0-9A-F]{8}\)$/, '').trim()).filter(s => !/^Choose/.test(s));
    expect(offered.sort()).toEqual(eligible.sort());
    await ctx.close();
  });
});

test.describe('OP-01 Registration rules enforced server-side', () => {
  test.describe.configure({ timeout: 120_000 });

  async function orgCount(browser: Browser): Promise<number> {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE });
    const r = new RecipientsPage(await ctx.newPage()); await r.open();
    const n = await r.bodyRows().count();
    await ctx.close();
    return n;
  }
  async function captureRegister(page: Page, email: string): Promise<CapturedAction> {
    const r = new OrgRegisterPage(page); await r.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await r.fill({ legalName: 'QA Registration Probe (must not be created)', contact: 'QA Probe Contact', email, password: 'QaProbePass#2026' });
    return captureAction(page, '/organization/register', () => r.submit.click());
  }

  test(...tc('TC-OP-01-011', 'replayed with Org A\'s email'), async ({ browser }) => {
    const before = await orgCount(browser);
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } }); const page = await ctx.newPage();
    const cap = await captureRegister(page, env.ORG_EMAIL);
    const res = await replay(page.request, cap);
    evidence(`duplicate email → HTTP ${res.status()}`);
    expect(await orgCount(browser), 'second org created with an existing email').toBe(before);
    await ctx.close();
  });

  test(...tc('TC-OP-01-012'), async ({ browser }) => {
    const before = await orgCount(browser);
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } }); const page = await ctx.newPage();
    const cap = await captureRegister(page, `qa-probe-${Date.now()}@example.com`);
    const res = await replay(page.request, setField(cap, 'email', `  ${env.ORG_EMAIL.toUpperCase()}  `));
    evidence(`upper-case + spaces → HTTP ${res.status()}`);
    expect(await orgCount(browser), 'same email in another case/with spaces created a second org').toBe(before);
    await ctx.close();
  });

  test(...tc('TC-OP-01-020'), async ({ browser }) => {
    const before = await orgCount(browser);
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } }); const page = await ctx.newPage();
    const cap = await captureRegister(page, `qa-probe-${Date.now()}@example.com`);
    const variants: Array<[string, CapturedAction]> = [
      ['8-char password', setField(setField(cap, 'password', 'Qa#45678'), 'confirmPassword', 'Qa#45678')],
      ['consent missing', dropField(cap, 'consent')],
      ['country ZZ', setField(cap, 'country', 'ZZ')],
      ['malformed email', setField(cap, 'email', 'not-an-email')],
      ['confirm ≠ password', setField(cap, 'confirmPassword', 'Different#Pass2026')],
    ];
    for (const [name, a] of variants) {
      const res = await replay(page.request, a);
      evidence(`${name} → HTTP ${res.status()}`);
      expect.soft(res.status(), `${name}: no 500`).toBeLessThan(500);
    }
    expect(await orgCount(browser), 'an invalid registration created an org (look for "QA Registration Probe")').toBe(before);
    await ctx.close();
  });
});

test.describe('OP-01 / OP-02 Signed-in redirects (Org B)', () => {
  test(...tc('TC-OP-01-025'), async ({ browser }) => {
    const page = await orgB(browser);
    await page.goto('/organization/register');
    await expect(page).toHaveURL(/\/organization\/?$/);
    await page.context().close();
  });
  test(...tc('TC-OP-02-018'), async ({ browser }) => {
    const page = await orgB(browser);
    await page.goto('/organization/login');
    await expect(page).toHaveURL(/\/organization\/?$/);
    await expect(new OrgPortalPage(page).status).toContainText('Approved');
    await page.context().close();
  });
});

test.describe('Read-only checks on existing QA data', () => {
  test(...tc('TC-OP-05-011', 'public QA child: list, profile, page source, JSON-LD, photo, audit (donor-portal half needs a sponsor)'), async ({ browser }) => {
    const sp = env.get('QA_CHILD_SP_ID');
    // Private values the seed script entered for the QA child (scripts/seed-test-data.cjs).
    const secrets = ['QA Test Child (not a real person)', 'QA test data, not a real guardian', 'qa-test-consent.pdf'];
    const anon = await pwRequest.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } });
    for (const path of ['/sponsor-a-child', `/sponsor-a-child/${sp}`, `/sponsor-a-child/${sp}/photo`]) {
      const res = await anon.get(path);
      const body = (await res.body()).toString('latin1');
      for (const s of secrets) expect.soft(body.includes(s), `${path} exposes "${s}"`).toBe(false);
    }
    const html = await (await anon.get(`/sponsor-a-child/${sp}`)).text();
    const jsonLd = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
    evidence(`JSON-LD blocks: ${jsonLd ? jsonLd.length + ' chars' : 'none'}`);
    for (const s of secrets) expect.soft(jsonLd.includes(s), `JSON-LD exposes "${s}"`).toBe(false);
    await anon.dispose();
    const ctx = await browser.newContext({ storageState: ADMIN_STATE });
    const audit = new AdminPage(await ctx.newPage(), '/admin/audit'); await audit.open();
    const rows = await audit.bodyText();
    for (const s of secrets.slice(0, 2)) expect.soft(rows.includes(s), `audit text exposes "${s}"`).toBe(false);
    await ctx.close();
  });

  test(...tc('TC-OP-01-022', 'client side only: records which formats the phone field accepts (letters need a product decision)'), async ({ browser }) => {
    // Logged out: the org project's signed-in session is sent from /organization/register to /organization.
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const r = new OrgRegisterPage(await ctx.newPage());
    await r.open();
    await expect(r.phone).toHaveAttribute('type', 'tel');
    const accepted: string[] = [];
    for (const v of ['+880 1711-000000', 'abc', '+1 (855) 555-1212 ext 4']) {
      await r.phone.fill(v);
      if (await r.phone.evaluate(e => (e as HTMLInputElement).checkValidity())) accepted.push(v);
    }
    evidence(`accepted by the field: ${accepted.join(' | ') || 'none'}; pattern attribute: ${await r.phone.getAttribute('pattern') ?? 'none'}`);
    for (const v of ['+880 1711-000000', '+1 (855) 555-1212 ext 4']) expect.soft(accepted, `international format ${v}`).toContain(v);
    await ctx.close();
  });

  test(...tc('TC-OP-04-013', 'audit "emailed" entries vs the current mailbox state (delivery itself needs mailbox access)'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE }); const page = await ctx.newPage();
    const audit = new AdminPage(page, '/admin/audit'); await audit.open();
    const emailed = (await page.locator('main tbody tr').allInnerTexts()).filter(r => /Organization emailed about a staff decision/i.test(r));
    const mail = new AdminPage(page, '/admin/email-accounts'); await mail.open();
    const enabled = Number((await mail.bodyText()).match(/ENABLED (\d+)/)?.[1] || 0);
    evidence(`${emailed.length} "emailed" audit row(s) on page 1; mailboxes enabled now: ${enabled}`);
    if (emailed.length) expect(enabled, 'audit claims "emailed" while no mailbox is enabled').toBeGreaterThan(0);
    await ctx.close();
  });
});

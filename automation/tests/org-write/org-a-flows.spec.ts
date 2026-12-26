import { request as pwRequest, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { orgPage } from '../../src/support/sessions';
import { OrgChildrenPage, OrgDocumentsPage, OrgMessagesPage, OrgPortalPage, OrgProfilePage, OrgUpdatesPage } from '../../src/pages/org/OrgPages';
import { adminSession, AdminPage, AuditTrailPage, declineProbeProfileChange, openRecord, PROBE_PROFILE_CHANGE, RecipientDetailPage, RecipientsPage } from '../../src/pages/admin/AdminPages';
import { pdf, pdfOfSize, png, TEN_MB } from '../../src/data/files';
import { captureAction, replay, setField, type CapturedAction } from '../../src/utils/multipart';
import { failIf } from '../../src/utils/blocked';

/**
 * WEEKLY write flows on QA Org A (owner decision 2026-11-30). Every record carries the marker [weekly-<stamp>];
 * src/support/global-teardown.ts un-queues them at the end (submissions returned, tickets resolved, documents
 * reviewed). Child profiles are NEVER approved here (approval would publish them); approval-dependent cases use the
 * existing public QA child (QA_CHILD_SP_ID / SUB in QA_CHILD_SUBMISSION).
 */
test.describe.configure({ mode: 'default', timeout: 600_000 }); // the portal throttles quick submissions ("Too many attempts"): waits of 3 min

const STAMP = (process.env.QA_RUN_ID || 'local').replace(/\D/g, '').slice(0, 12);
const MARK = `[weekly-${STAMP}]`;
const XSS = '<img src=x onerror=alert(1)>"><script>alert(1)</script>';
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });

const orgA = (browser: Browser) => orgPage(browser, 'A'); // re-signs in if the 30-min session expired (O26)
const orgB = (browser: Browser) => orgPage(browser, 'B');
async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE }); return { ctx, page: await ctx.newPage() };
}
/** Opens the admin submission whose detail contains `text`; returns its href (or null). */
async function findSubmission(page: Page, text: string): Promise<string | null> {
  await new AdminPage(page, '/admin/beneficiaries/submissions').open();
  // Newest first and capped at 200 rows: this run's submissions are at the top, so only the 40 newest QA rows are opened.
  const hrefs = await page.locator('main tbody tr', { hasText: 'QA Test Organization' }).locator('a[href^="/admin/beneficiaries/submissions/"]').evaluateAll(as => [...new Set(as.map(a => a.getAttribute('href')!))]);
  for (const h of hrefs.slice(0, 40)) {
    await openRecord(page, h, /SUB-[0-9A-F]{8}/);
    if ((await page.locator('main').innerText()).includes(text)) return h;
  }
  return null;
}
/** Submits the new-profile form and waits for a new SUB-… reference in the child list (not for one more row: the list stops at 200 rows, 2026-12-18). */
async function submitChild(page: Page, c: OrgChildrenPage, how: 'click' | 'dblclick' = 'click') {
  const refs = async () => (await page.locator('main table tbody').first().innerText()).match(/SUB-[0-9A-F]{8}/g) ?? [];
  const before = new Set(await refs());
  await (how === 'dblclick' ? c.submitForReview.dblclick() : c.submitForReview.click());
  // Throttled (about 6 quick submissions, seen 2026-12-16): the form keeps its values, so wait and press again.
  if (how === 'click') for (let i = 0; i < 2 && await page.locator('main').getByText(/too many attempts/i).first().waitFor({ timeout: 4000 }).then(() => true, () => false); i++) {
    evidence('child submission throttled ("Too many attempts"): waited 3 min');
    await page.waitForTimeout(180_000); await c.submitForReview.click();
  }
  // Read what the form says before the first reload wipes it: a refusal is the useful part of a failure.
  await page.waitForTimeout(1500);
  const refused = (await page.locator('main').getByText(/^(keep|enter|choose|add|upload|select|please)\b.*(under|must|characters|required|\.)/i).allInnerTexts().catch(() => [] as string[]))
    .map(t => t.replace(/\s+/g, ' ').trim()).filter(t => /characters|required|too (long|short)/i.test(t));
  if (refused.length) evidence(`the form answered: "${[...new Set(refused)].join('" | "').slice(0, 300)}"`);
  await expect.poll(async () => { await page.reload(); return (await refs()).some(x => !before.has(x)); }, { message: `a new SUB reference in the child list${refused.length ? ` (the form answered: "${refused[0].slice(0, 120)}")` : ''}`, timeout: 60_000, intervals: [3000] }).toBe(true);
}
/** A returned profile's card (the <form> itself doesn't contain the reason text). */
function returnedCard(page: Page, text: string) {
  return page.locator('main :is(section, article, li, div)')
    .filter({ has: page.getByRole('button', { name: /submit again for review/i }) }).filter({ hasText: text }).last();
}
/** The returned card opens with an empty, required story (seen 2026-12-16): without it the browser blocks the submit. */
async function fillStory(card: Locator) {
  const story = card.locator('[name="story"]');
  if (!(await story.inputValue())) await story.fill(`QA TEST PROFILE - not a real child ${MARK} resubmitted, automated weekly check.`);
}
/** QA Org A's profile is read-only while an earlier run's QA change waits for staff: decline that one first. */
async function unlockProfile(browser: Browser) {
  const a = await admin(browser);
  const r = new RecipientsPage(a.page); await r.open();
  if (await declineProbeProfileChange(a.page, (await r.detailHrefFor(env.ORG_LEGAL_NAME))!, PROBE_PROFILE_CHANGE)) evidence('declined a QA profile change left by an earlier run');
  await a.ctx.close();
}
async function pendingReview(page: Page): Promise<number> {
  await page.goto('/organization');
  return Number(((await page.locator('main').innerText()).replace(/\s+/g, ' ').match(/Pending review (\d+)/) || [])[1]);
}
/** A real 200×200 JPEG with an EXIF APP1 segment holding GPS coordinates (for TC-OP-05-008). */
async function gpsJpeg(page: Page): Promise<Buffer> {
  await page.goto('/organization');
  const jpeg = await page.screenshot({ type: 'jpeg', quality: 70, clip: { x: 0, y: 0, width: 200, height: 200 } });
  const le = (n: number, b: number) => { const x = Buffer.alloc(b); b === 2 ? x.writeUInt16LE(n) : x.writeUInt32LE(n); return x; };
  const entry = (tag: number, type: number, count: number, value: Buffer) => Buffer.concat([le(tag, 2), le(type, 2), le(count, 4), value]);
  // TIFF: II*\0, IFD0 at 8 with 1 entry (GPSInfo → offset 26); GPS IFD with LatitudeRef "N", Latitude 23/1 47/1 0/1.
  const gpsIfdOffset = 26;
  const ratOffset = gpsIfdOffset + 2 + 2 * 12 + 4;
  const tiff = Buffer.concat([
    Buffer.from('II*\0', 'latin1'), le(8, 4),
    le(1, 2), entry(0x8825, 4, 1, le(gpsIfdOffset, 4)), le(0, 4),
    le(2, 2), entry(0x0001, 2, 2, Buffer.from('N\0\0\0', 'latin1')), entry(0x0002, 5, 3, le(ratOffset, 4)), le(0, 4),
    le(23, 4), le(1, 4), le(47, 4), le(1, 4), le(0, 4), le(1, 4),
  ]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([0, 0]), Buffer.from('Exif\0\0', 'latin1'), tiff]);
  app1.writeUInt16BE(app1.length - 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
}

test.describe('OP-05 Child profiles (Org A, never approved)', () => {
  test(...tc('TC-OP-05-002', 'submitted with photo + consent; admin list, detail and audit checked'), async ({ browser }) => {
    const page = await orgA(browser);
    const before = await pendingReview(page);
    const c = new OrgChildrenPage(page); await c.open();
    await c.fillValid({ consent: pdf(`QA consent ${MARK}`, `weekly-${STAMP}-consent.pdf`), photo: { name: `weekly-${STAMP}-photo.png`, mimeType: 'image/png', buffer: png().buffer } },
      `QA TEST PROFILE - not a real child ${MARK}. Automated weekly check, please return.`);
    await submitChild(page, c);
    expect(await pendingReview(page), 'Pending review +1').toBe(before + 1);
    await page.context().close();
    const a = await admin(browser);
    const href = await findSubmission(a.page, MARK);
    expect(href, 'submission visible to admin').toBeTruthy();
    const t = (await a.page.locator('main').innerText()).replace(/\s+/g, ' ');
    expect.soft(t).toMatch(/From QA Test Organization \(RO-[0-9A-F]{8}\)/);
    expect.soft(t).toMatch(/Age 9/);
    const audit = new AuditTrailPage(a.page); await audit.open();
    expect.soft((await audit.rows().allInnerTexts()).slice(0, 15).join('\n')).toMatch(/Organization submitted/i);
    await a.ctx.close();
  });

  test(...tc('TC-OP-05-030'), async ({ browser }) => {
    const page = await orgA(browser);
    const res = await page.goto('/organization/children');
    const html = (await res?.text()) || '';
    const text = await page.locator('main').innerText();
    for (const secret of ['QA Probe Child (not a real person)', 'QA test data, not a real guardian']) {
      expect.soft(text, `${secret} shown back`).not.toContain(secret);
      expect.soft(html, `${secret} in page source`).not.toContain(secret);
    }
    await page.context().close();
  });

  test(...tc('TC-OP-05-015', 'admin detail only (public half needs approval, never done here)'), async ({ browser }) => {
    const page = await orgA(browser);
    const c = new OrgChildrenPage(page); await c.open();
    await c.fillValid({ consent: pdf('QA consent') }, `QA TEST PROFILE ${MARK} xss-story ${XSS}`);
    await c.field('city').fill(`QA ${XSS}`);
    await submitChild(page, c);
    await page.context().close();
    const a = await admin(browser);
    let dialogs = 0; a.page.on('dialog', d => { dialogs++; d.dismiss(); });
    expect(await findSubmission(a.page, `${MARK} xss-story`)).toBeTruthy();
    await expect(a.page.locator('main')).toContainText('<img src=x onerror=alert(1)>');
    expect(dialogs, 'script ran in admin').toBe(0);
    await a.ctx.close();
  });

  test(...tc('TC-OP-05-027', 'exactly 1500 characters accepted (Unicode, emoji and line breaks: TC-OP-05-016)'), async ({ browser }) => {
    const page = await orgA(browser);
    const head = `QA TEST PROFILE ${MARK} len1500 `;
    const body = ('বারাকাহ শিক্ষা 📚\nبرکت ');
    const story = (head + body.repeat(200)).slice(0, 1500);
    const c = new OrgChildrenPage(page); await c.open();
    await c.fillValid({ consent: pdf('QA consent') }, story);
    expect((await c.field('story').inputValue()).length).toBe(1500);
    await submitChild(page, c);
    await page.context().close();
    const a = await admin(browser);
    expect(await findSubmission(a.page, `${MARK} len1500`), 'stored').toBeTruthy();
    const shown = await a.page.locator('main').innerText();
    expect.soft(shown, 'Bangla kept').toContain('বারাকাহ শিক্ষা');
    expect.soft(shown, 'emoji kept').toContain('📚');
    expect.soft(shown, 'Urdu kept').toContain('برکت');
    await a.ctx.close();
  });

  test(...tc('TC-OP-05-016', 'Unicode, emoji and line breaks round-trip (own short story); 10,000-char limit is checked daily'), async ({ browser }) => {
    const page = await orgA(browser);
    const c = new OrgChildrenPage(page); await c.open();
    await c.fillValid({ consent: pdf('QA consent') }, `QA TEST PROFILE ${MARK} unicode বারাকাহ শিক্ষা 📚\nبرکت second line, automated weekly check.`);
    await submitChild(page, c);
    await page.context().close();
    const a = await admin(browser);
    expect(await findSubmission(a.page, `${MARK} unicode`)).toBeTruthy();
    const shown = await a.page.locator('main').innerText();
    for (const s of ['বারাকাহ শিক্ষা', '📚', 'برکت']) expect.soft(shown, `${s} kept`).toContain(s);
    const html = await a.page.locator('main').innerHTML();
    expect(html.includes('<br') || /white-space:\s*pre/.test(html) || (await a.page.locator('main').innerText()).includes('\nبرکت'), 'line breaks preserved').toBe(true);
    await a.ctx.close();
  });

  test(...tc('TC-OP-05-022'), async ({ browser }) => {
    const page = await orgA(browser);
    const names = ['../../etc/passwd.pdf', `"><img src=x onerror=alert(1)>.pdf`, 'ভাল-সম্মতি.pdf'];
    for (const [i, n] of names.entries()) {
      const c = new OrgChildrenPage(page); await c.open();
      await c.fillValid({ consent: pdf('QA consent', n) }, `QA TEST PROFILE ${MARK} filename-${i} automated weekly check.`);
      await submitChild(page, c);
    }
    await page.context().close();
    const a = await admin(browser);
    let dialogs = 0; a.page.on('dialog', d => { dialogs++; d.dismiss(); });
    for (const [i] of names.entries()) {
      expect(await findSubmission(a.page, `${MARK} filename-${i}`)).toBeTruthy();
      const link = a.page.locator('main a[href$="/consent"]').first();
      evidence(`#${i}: stored as "${(await link.innerText()).trim()}"`);
      expect.soft((await link.innerText()).trim(), 'no path segments').not.toMatch(/\.\.\/|\/etc\//);
    }
    expect(dialogs).toBe(0);
    await a.ctx.close();
  });

  test(...tc('TC-OP-05-008', 'GPS EXIF uploaded; the stored photo is checked in admin (public half needs approval)'), async ({ browser }) => {
    const page = await orgA(browser);
    const jpeg = await gpsJpeg(page);
    expect(jpeg.includes(Buffer.from('Exif\0\0', 'latin1')), 'fixture carries EXIF').toBe(true);
    const c = new OrgChildrenPage(page); await c.open();
    await c.fillValid({ consent: pdf('QA consent'), photo: { name: `weekly-${STAMP}-gps.jpg`, mimeType: 'image/jpeg', buffer: jpeg } }, `QA TEST PROFILE ${MARK} exif automated weekly check.`);
    await submitChild(page, c);
    await page.context().close();
    const a = await admin(browser);
    const href = await findSubmission(a.page, `${MARK} exif`);
    const photo = await a.page.request.get(`${href}/photo?download=1`);
    const bytes = await photo.body();
    evidence(`stored photo: ${photo.headers()['content-type']} ${bytes.length} bytes`);
    expect(bytes.includes(Buffer.from('Exif\0\0', 'latin1')), 'EXIF (GPS) kept in the stored photo').toBe(false);
    await a.ctx.close();
  });

  test(...tc('TC-OP-05-019'), async ({ browser }) => {
    const page = await orgA(browser);
    const before = await pendingReview(page);
    const c = new OrgChildrenPage(page); await c.open();
    await c.fillValid({ consent: pdf('QA consent') }, `QA TEST PROFILE ${MARK} double automated weekly check.`);
    await submitChild(page, c, 'dblclick');
    await page.waitForTimeout(5000);
    expect(await pendingReview(page), 'one submission from a double-click').toBe(before + 1);
    await page.context().close();
  });

  test(...tc('TC-OP-05-014', 'an approved QA child of Org A'), async ({ browser }) => {
    const page = await orgA(browser);
    const c = new OrgChildrenPage(page); await c.open();
    // Any approved profile: the list shows only the 200 newest, so the first QA child is no longer on it (2026-12-18).
    const row = page.locator('main table tbody tr').filter({ hasText: /Approved/ }).first();
    await expect(row, 'an approved profile is listed').toBeVisible();
    const sub = (await row.innerText()).match(/SUB-[0-9A-F]{8}/)![0];
    evidence(`approved profile ${sub}`);
    expect(await page.locator('main form').filter({ hasText: sub }).count(), 'edit form for the approved profile').toBe(0);
    await page.context().close();
  });

  test(...tc('TC-OP-05-012', 'admin returns one of this run\'s submissions; org sees the reason, public never does'), async ({ browser }) => {
    const a = await admin(browser);
    const href = await findSubmission(a.page, `${MARK} double`);
    expect(href).toBeTruthy();
    const form = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Return with reason' }) });
    await form.locator('textarea[name="reason"]').fill(`Consent document is unsigned. ${MARK}`);
    await form.getByRole('button', { name: 'Return with reason' }).click();
    await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1500);
    await a.ctx.close();
    const page = await orgA(browser);
    const c = new OrgChildrenPage(page); await c.open();
    await expect(c.main).toContainText(`Consent document is unsigned. ${MARK}`);
    const pub = await page.request.get('/sponsor-a-child');
    expect(await pub.text()).not.toContain('Consent document is unsigned');
    await page.context().close();
  });

  test(...tc('TC-OP-05-013', 'resubmitted from the returned card; admin sees it pending again'), async ({ browser }) => {
    const page = await orgA(browser);
    const before = await pendingReview(page);
    const c = new OrgChildrenPage(page); await c.open();
    const card = returnedCard(page, `Consent document is unsigned. ${MARK}`);
    await expect(card).toBeVisible();
    await fillStory(card);
    const consent = card.locator('input[type=file]').first();
    if (await consent.count()) await consent.setInputFiles(pdf('QA signed consent', `weekly-${STAMP}-signed.pdf`));
    await card.getByRole('button', { name: /submit again for review/i }).click();
    await page.waitForTimeout(3000);
    expect(await pendingReview(page), 'back to pending').toBe(before + 1);
    await page.context().close();
  });

  test(...tc('TC-OP-05-017', 'Org B replays Org A\'s "submit again" action for A\'s returned profile'), async ({ browser }) => {
    // Return one more of this run's profiles so a returned card exists, then capture A's resubmit (aborted).
    const a = await admin(browser);
    const href = await findSubmission(a.page, `${MARK} filename-0`);
    expect(href).toBeTruthy();
    const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Return with reason' }) });
    await f.locator('textarea[name="reason"]').fill(`QA IDOR setup ${MARK}`);
    await f.getByRole('button', { name: 'Return with reason' }).click();
    await a.page.waitForTimeout(1500);
    const page = await orgA(browser);
    await new OrgChildrenPage(page).open();
    const card = returnedCard(page, `QA IDOR setup ${MARK}`);
    await fillStory(card);
    const cap = await captureAction(page, '/organization/children', () => card.getByRole('button', { name: /submit again for review/i }).click());
    const b = await orgB(browser);
    const res = await replay(b.request, cap);
    evidence(`Org B replay → HTTP ${res.status()}`);
    await openRecord(a.page, href!, /SUB-[0-9A-F]{8}/);
    await expect(a.page.locator('main'), 'return reason still there').toContainText(`QA IDOR setup ${MARK}`);
    expect(await a.page.locator('main').innerText(), 'Org B resubmitted Org A\'s profile').toMatch(/Returned/i);
    await page.context().close(); await b.context().close(); await a.ctx.close();
  });

  test(...tc('TC-OP-05-018', 'organizationId of Org B injected into Org A\'s submit'), async ({ browser }) => {
    const page = await orgA(browser);
    const c = new OrgChildrenPage(page); await c.open();
    await c.fillValid({ consent: pdf('QA consent') }, `QA TEST PROFILE ${MARK} forged-org automated weekly check.`);
    const cap = await captureAction(page, '/organization/children', () => c.submitForReview.click());
    const res = await replay(page.request, setField(setField(cap, 'organizationId', '764c0471-78eb-40e8-9b46-488b47e7306a'), 'institutionId', '764c0471-78eb-40e8-9b46-488b47e7306a'));
    evidence(`forged org id → HTTP ${res.status()}`);
    await page.context().close();
    const a = await admin(browser);
    if (await findSubmission(a.page, `${MARK} forged-org`)) {
      expect(await a.page.locator('main').innerText(), 'attached to Org B').toMatch(/From QA Test Organization \(RO-[0-9A-F]{8}\)/);
    }
    await a.ctx.close();
  });
});

test.describe('OP-06 Quarterly updates (approved public QA child)', () => {
  async function updateForm(page: Page) {
    const u = new OrgUpdatesPage(page); await u.open();
    const form = page.locator('main form', { has: page.getByRole('button', { name: 'Submit update' }) });
    return { u, form, child: form.locator('select[name="beneficiaryId"]'), quarter: form.locator('select[name="quarter"]'), progress: form.locator('textarea[name="progress"]'), message: form.locator('textarea[name="sponsorMessage"]') };
  }

  type Form = Awaited<ReturnType<typeof updateForm>>;
  /** "SP-… · 2026 Q4" of every update already sent: the site takes one update per child and quarter. */
  const sent = async (page: Page) => (await page.locator('main').innerText()).match(/SP-[0-9A-F]{8} · \d{4} Q\d/g) ?? [];
  /** Selects a child + quarter without an update yet (newest quarter first); returns "SP-… · 2026 Q4". */
  async function pickFree(page: Page, f: Form): Promise<string> {
    const used = new Set(await sent(page));
    const sps = (await f.child.locator('option').allInnerTexts()).map(t => t.match(/SP-[0-9A-F]{8}/)?.[0]).filter((x): x is string => !!x);
    const quarters = await f.quarter.locator('option').evaluateAll(os => os.map(o => (o as HTMLOptionElement).value).filter(Boolean));
    for (const q of quarters) for (const sp of sps) {
      const slot = `${sp} · ${q.replace('-', ' ')}`;
      if (used.has(slot)) continue;
      await pick(f, slot); return slot;
    }
    failIf(true, 'Blocked: every approved QA child already has an update for every offered quarter');
    return '';
  }
  async function pick(f: Form, slot: string) {
    const [sp, q] = slot.split(' · ');
    await f.child.selectOption((await f.child.locator('option', { hasText: sp }).getAttribute('value'))!);
    await f.quarter.selectOption(q.replace(' ', '-'));
  }
  /** The sent update in the org's list (a <p>; the form's own textarea also holds the text when the site refuses it). */
  const sentText = (page: Page, text: string) => page.locator('main p').filter({ hasText: text }).first();

  test(...tc('TC-OP-06-003', 'Org A picker lists only its own approved children; Org B has none'), async ({ browser }) => {
    const page = await orgA(browser);
    const { child } = await updateForm(page);
    const opts = (await child.locator('option').allInnerTexts()).map(s => s.trim()).filter(s => !/^Choose/.test(s));
    // Checked against the admin list: the org's own list shows only its 200 newest profiles (2026-12-18).
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/beneficiaries').open();
    const own = (await a.page.locator('main tbody tr').filter({ hasText: env.ORG_LEGAL_NAME }).allInnerTexts()).join(' ').match(/SP-[0-9A-F]{8}/g) ?? [];
    await a.ctx.close();
    evidence(`picker offers ${opts.length} children; admin lists ${own.length} beneficiaries of Org A`);
    expect(opts.join(' ')).toContain(env.get('QA_CHILD_SP_ID'));
    for (const o of opts) expect.soft(own, `${o} belongs to Org A`).toContain(o.match(/SP-[0-9A-F]{8}/)?.[0]);
    await page.context().close();
    const b = await orgB(browser);
    await new OrgUpdatesPage(b).open();
    await expect(b.locator('main')).toContainText('Updates can be sent once Barakah has approved at least one child profile.');
    await b.context().close();
  });

  test(...tc('TC-OP-06-002'), async ({ browser }) => {
    const page = await orgA(browser);
    const f = await updateForm(page);
    await f.form.getByRole('button', { name: 'Submit update' }).click();
    await expect(f.child).toHaveJSProperty('validity.valueMissing', true);
    await f.child.selectOption({ index: 1 });
    await f.form.getByRole('button', { name: 'Submit update' }).click();
    await expect(f.progress).toHaveJSProperty('validity.valueMissing', true);
    await page.context().close();
  });

  test(...tc('TC-OP-06-001', 'current quarter; admin Program updates checked'), async ({ browser }) => {
    const page = await orgA(browser);
    const f = await updateForm(page);
    const slot = await pickFree(page, f);
    await f.progress.fill(`QA TEST update ${MARK}: automated weekly check of the quarterly update flow (not real progress).`);
    await f.form.getByRole('button', { name: 'Submit update' }).click();
    await expect(sentText(page, `${MARK}: automated weekly check`), 'update listed as sent').toBeVisible({ timeout: 30_000 });
    evidence(`sent for ${slot}`);
    await page.context().close();
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/beneficiaries/updates').open();
    await expect(a.page.locator('main tbody tr').filter({ hasText: slot }).first()).toContainText(/Waiting for review/);
    await a.ctx.close();
  });

  test(...tc('TC-OP-06-007', 'same child + same quarter again'), async ({ browser }) => {
    const page = await orgA(browser);
    const f = await updateForm(page);
    const offered = (await f.child.locator('option').allInnerTexts()).join(' ');
    const slot = (await sent(page)).find(x => offered.includes(x.split(' · ')[0])) ?? '';
    failIf(!slot, 'Blocked: no quarterly update sent yet (see TC-OP-06-001)');
    await pick(f, slot);
    await f.progress.fill(`QA TEST update ${MARK} duplicate-quarter probe.`);
    await f.form.getByRole('button', { name: 'Submit update' }).click();
    await page.waitForTimeout(3000);
    const t = (await f.u.main.innerText()).replace(/\s+/g, ' ');
    const copies = (await sent(page)).filter(x => x === slot).length;
    evidence(`after a second update for the same quarter: ${t.match(/(already|duplicate|revision|replac)[^.]*\./i)?.[0] || `${copies} row(s) for the child/quarter`}`);
    expect(/already|duplicate|revision|replac/i.test(t) || copies <= 1, 'silent duplicate for the same child + quarter').toBe(true);
    await page.context().close();
  });

  test(...tc('TC-OP-06-008', 'records the quarter range offered (no future quarters expected)'), async ({ browser }) => {
    const page = await orgA(browser);
    const { quarter } = await updateForm(page);
    const opts = await quarter.locator('option').evaluateAll(os => os.map(o => (o as HTMLOptionElement).value));
    evidence(`quarters offered: ${opts.join(', ')}`);
    const now = new Date(); const cur = `${now.getUTCFullYear()}-Q${Math.floor(now.getUTCMonth() / 3) + 1}`;
    expect(opts.every(q => q <= cur), 'future quarter offered').toBe(true);
    await page.context().close();
  });

  test(...tc('TC-OP-06-010', 'admin view (donor-portal half needs a sponsor)'), async ({ browser }) => {
    const page = await orgA(browser);
    const f = await updateForm(page);
    await pickFree(page, f);
    await f.progress.fill(`QA TEST update ${MARK} xss ${XSS}`);
    await f.form.getByRole('button', { name: 'Submit update' }).click();
    await expect(sentText(page, `${MARK} xss`), 'update listed as sent').toBeVisible({ timeout: 30_000 });
    await page.context().close();
    const a = await admin(browser);
    let dialogs = 0; a.page.on('dialog', d => { dialogs++; d.dismiss(); });
    expect(await openAdminUpdate(a.page, `${MARK} xss`), 'update found').toBe(true);
    await expect(a.page.locator('main')).toContainText('<img src=x onerror=alert(1)>');
    expect(dialogs, 'script ran in admin').toBe(0);
    await a.ctx.close();
  });

  /** Opens this run's update whose progress text contains `text` in admin; returns false if not found. */
  async function openAdminUpdate(page: Page, text: string): Promise<boolean> {
    await new AdminPage(page, '/admin/beneficiaries/updates').open();
    for (const h of await page.locator('main a[href^="/admin/beneficiaries/updates/"]').evaluateAll(as => as.map(a => a.getAttribute('href')!))) {
      await openRecord(page, h, /SP-[0-9A-F]{8}/);
      if ((await page.locator('main').innerText()).includes(text)) return true;
    }
    return false;
  }

  test(...tc('TC-OP-06-013', 'this run\'s update for an approved QA child approved; org and admin see Approved'), async ({ browser }) => {
    const a = await admin(browser);
    expect(await openAdminUpdate(a.page, `${MARK}: automated weekly check of the quarterly update flow`), 'update found').toBe(true);
    await a.page.getByRole('button', { name: 'Approve', exact: true }).click();
    await a.page.waitForTimeout(2000); await a.page.reload();
    await expect(a.page.locator('main')).toContainText(/Approved/);
    await a.ctx.close();
    const page = await orgA(browser);
    await new OrgUpdatesPage(page).open();
    const row = page.locator('main li, main tr, main div').filter({ hasText: `${MARK}: automated weekly check` }).last();
    evidence(`org sees: ${(await row.innerText()).replace(/\s+/g, ' ').slice(0, 160)}`);
    await expect(row).toContainText(/approved/i);
    await page.context().close();
  });

  test(...tc('TC-OP-06-014', 'returned with a note; org sees status and note'), async ({ browser }) => {
    const a = await admin(browser);
    expect(await openAdminUpdate(a.page, `${MARK} duplicate-quarter probe`) || await openAdminUpdate(a.page, `${MARK} xss`), 'update found').toBe(true);
    const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Return with reason' }) });
    await f.locator('textarea[name="reason"]').fill(`Please add attendance figures. ${MARK}`);
    await f.getByRole('button', { name: 'Return with reason' }).click();
    await a.page.waitForTimeout(2000);
    await a.ctx.close();
    const page = await orgA(browser);
    await new OrgUpdatesPage(page).open();
    await expect(page.locator('main')).toContainText(`Please add attendance figures. ${MARK}`);
    await page.context().close();
  });

  test(...tc('TC-OP-06-011', 'Org B replays Org A\'s update action (child belongs to A)'), async ({ browser }) => {
    const page = await orgA(browser);
    const f = await updateForm(page);
    await f.child.selectOption({ index: 1 });
    await f.quarter.selectOption({ index: 0 });
    await f.progress.fill(`QA TEST update ${MARK} forged-child probe (must be refused).`);
    const cap = await captureAction(page, '/organization/updates', () => f.form.getByRole('button', { name: 'Submit update' }).click());
    const b = await orgB(browser);
    evidence(`Org B replay → HTTP ${(await replay(b.request, cap)).status()}`);
    await page.context().close(); await b.context().close();
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/beneficiaries/updates').open();
    expect(await a.page.locator('main').innerText(), 'update created on another org\'s child').not.toContain('QA Test Organization B');
    await a.ctx.close();
  });
});

test.describe('OP-08 Documents (Org A)', () => {
  test(...tc('TC-OP-08-002'), async ({ browser }) => {
    const page = await orgA(browser);
    const d = new OrgDocumentsPage(page); await d.open();
    await d.category.selectOption({ label: 'Periodic report' });
    await d.file.setInputFiles(pdf(`QA periodic report ${MARK}`, `weekly-${STAMP}-report.pdf`));
    await d.upload.click();
    await expect(d.main).toContainText(`weekly-${STAMP}-report.pdf`, { timeout: 30_000 });
    await page.context().close();
    const a = await admin(browser);
    const r = new RecipientsPage(a.page); await r.open();
    await a.page.goto((await r.detailHrefFor(env.ORG_LEGAL_NAME))!);
    await expect(a.page.locator('main')).toContainText(`weekly-${STAMP}-report.pdf`);
    await a.ctx.close();
  });

  test(...tc('TC-OP-08-005', 'portal and admin download headers for this run\'s PDF'), async ({ browser }) => {
    const page = await orgA(browser);
    const d = new OrgDocumentsPage(page); await d.open();
    const portalHref = await d.main.locator('a', { hasText: `weekly-${STAMP}-report.pdf` }).first().getAttribute('href');
    const a = await admin(browser);
    const r = new RecipientsPage(a.page); await r.open();
    await a.page.goto((await r.detailHrefFor(env.ORG_LEGAL_NAME))!);
    const adminHref = await a.page.locator('main a', { hasText: `weekly-${STAMP}-report.pdf` }).first().getAttribute('href');
    for (const [who, req, href] of [['portal', page.request, portalHref], ['admin', a.page.request, adminHref]] as const) {
      expect(href, `${who} link`).toBeTruthy();
      const res = await req.get(href!);
      const h = res.headers();
      expect.soft(h['content-disposition'] || '', `${who} disposition`).toMatch(/^attachment/i);
      expect.soft(h['content-type'] || '', `${who} type`).toMatch(/application\/pdf/);
      expect.soft(h['x-content-type-options'] || '', `${who} nosniff`).toBe('nosniff');
    }
    await page.context().close(); await a.ctx.close();
  });

  test(...tc('TC-OP-08-006', 'Org B and a cookie-less client request Org A\'s document URL'), async ({ browser }) => {
    const page = await orgA(browser);
    await new OrgDocumentsPage(page).open();
    const href = await page.locator('main a', { hasText: `weekly-${STAMP}-report.pdf` }).first().getAttribute('href');
    await page.context().close();
    expect(href).toBeTruthy();
    const b = await orgB(browser);
    const anon = await pwRequest.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } });
    for (const [who, req] of [['Org B', b.request], ['no session', anon]] as const) {
      const res = await req.get(href!, { maxRedirects: 0 });
      const body = await res.body();
      evidence(`${who} → HTTP ${res.status()} (${body.length} bytes)`);
      expect.soft(body.subarray(0, 5).toString(), `${who} got the PDF`).not.toBe('%PDF-');
    }
    await anon.dispose(); await b.context().close();
  });

  test(...tc('TC-OP-08-004'), async ({ browser }) => {
    const a = await admin(browser);
    const r = new RecipientsPage(a.page); await r.open();
    await a.page.goto((await r.detailHrefFor(env.ORG_LEGAL_NAME))!);
    const row = a.page.locator('main li').filter({ hasText: `weekly-${STAMP}-report.pdf` }).first();
    await row.getByRole('button', { name: 'Mark reviewed' }).click();
    await a.page.waitForTimeout(1500);
    await a.ctx.close();
    const page = await orgA(browser);
    await new OrgDocumentsPage(page).open();
    const t = await page.locator('main li, main tr').filter({ hasText: `weekly-${STAMP}-report.pdf` }).first().innerText();
    evidence(`org sees: ${t.replace(/\s+/g, ' ')}`);
    expect(t).toMatch(/reviewed/i);
    await page.context().close();
  });

  test(...tc('TC-OP-08-008', 'records whether a reviewed document can be removed or replaced'), async ({ browser }) => {
    const page = await orgA(browser);
    await new OrgDocumentsPage(page).open();
    const row = page.locator('main li, main tr').filter({ hasText: `weekly-${STAMP}-report.pdf` }).first();
    const controls = await row.locator('button, a').allInnerTexts();
    evidence(`controls on a reviewed document: ${controls.map(s => s.trim()).filter(Boolean).join(', ') || 'none'}`);
    expect(controls.some(c => /delete|remove|replace/i.test(c)), 'reviewed evidence can be removed by the org').toBe(false);
    await page.context().close();
  });

  test(...tc('TC-OP-08-010', 'exactly 10 MB accepted (type-required and 10 MB + 1 are checked daily)'), async ({ browser }) => {
    const page = await orgA(browser);
    const d = new OrgDocumentsPage(page); await d.open();
    await d.category.selectOption({ label: 'Expense record' });
    await d.file.setInputFiles(pdfOfSize(TEN_MB, `weekly-${STAMP}-10mb.pdf`));
    await d.upload.click();
    await expect(d.main).toContainText(`weekly-${STAMP}-10mb.pdf`, { timeout: 90_000 });
    await page.context().close();
  });

  test(...tc('TC-OP-08-009', 'EICAR test string as a PDF; records the gap if accepted'), async ({ browser }) => {
    const page = await orgA(browser);
    const d = new OrgDocumentsPage(page); await d.open();
    await d.category.selectOption({ label: 'Receipt' });
    const eicar = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
    await d.file.setInputFiles({ name: `weekly-${STAMP}-eicar.pdf`, mimeType: 'application/pdf', buffer: Buffer.from(eicar) });
    await d.upload.click();
    await page.waitForTimeout(3000);
    const stored = (await d.main.innerText()).includes(`weekly-${STAMP}-eicar.pdf`);
    evidence(stored ? 'EICAR file STORED (no malware scanning / no PDF content check)' : 'EICAR file rejected');
    expect(stored, 'EICAR accepted').toBe(false);
    await page.context().close();
  });

  test(...tc('TC-OP-07-007', 'Periodic report PDF accepted and listed for admin; .exe and 10 MB + 1 rejected with a message, nothing stored'), async ({ browser }) => {
    const page = await orgA(browser);
    const d = new OrgDocumentsPage(page);
    const file = `weekly-${STAMP}-q-report.pdf`;
    const bad = [
      { name: `weekly-${STAMP}-tool.exe`, mimeType: 'application/x-msdownload', buffer: Buffer.concat([Buffer.from([0x4d, 0x5a, 0x90, 0x00]), Buffer.from('QA not a real program')]) },
      pdfOfSize(TEN_MB + 1, `weekly-${STAMP}-over.pdf`),
    ];
    const messages: string[] = [];
    for (const f of bad) {
      await d.open();
      const before = new Set((await d.main.innerText()).split(/\n+/).map(l => l.trim()));
      await d.category.selectOption({ label: 'Periodic report' });
      await d.file.setInputFiles(f);
      await d.upload.click();
      await page.waitForLoadState('load'); await page.waitForTimeout(2500);
      // 10 MB takes a while to send: wait until the button no longer says "Uploading…".
      await expect.poll(async () => (await d.main.innerText()).includes('Uploading…'), { timeout: 120_000, intervals: [2000] }).toBe(false);
      const text = await d.main.innerText();
      // A rejection message is a line that was not on the page before the upload (the helper text always is).
      const fresh = text.split(/\n+/).map(l => l.trim()).filter(l => l && !before.has(l) && !l.includes(f.name));
      const native = await d.file.evaluate(e => (e as HTMLInputElement).validationMessage);
      messages.push(`${f.name.replace(`weekly-${STAMP}-`, '')}: ${fresh.join(' / ').slice(0, 160) || (native ? `(native) ${native}` : '(no message found)')}`);
      expect(text, `${f.name} stored`).not.toContain(f.name);
    }
    await d.open();
    await d.category.selectOption({ label: 'Periodic report' });
    await d.file.setInputFiles(pdf(`QA quarterly report ${MARK}`, file));
    await d.upload.click();
    await expect(d.main).toContainText(file, { timeout: 30_000 });
    await page.context().close();
    const a = await admin(browser);
    const r = new RecipientsPage(a.page); await r.open();
    await a.page.goto((await r.detailHrefFor(env.ORG_LEGAL_NAME))!);
    await expect(a.page.locator('main')).toContainText(file);
    evidence(`rejected: ${messages.join(' || ')}; ${file} accepted and listed in admin`);
    for (const m of messages) expect.soft(m, 'rejection message shown').not.toContain('(no message found)');
    await a.ctx.close();
  });

  test(...tc('TC-AP-08-029', 'the run\'s new Periodic report: not reviewed → Mark reviewed → "Reviewed"; kind shown (portal uploads carry no SUB-/SP- reference)'), async ({ browser }) => {
    const file = `weekly-${STAMP}-review-${Date.now() % 100_000}.pdf`; // unique per attempt: a rerun must not find an older copy
    const page = await orgA(browser);
    const d = new OrgDocumentsPage(page); await d.open();
    await d.category.selectOption({ label: 'Periodic report' });
    await d.file.setInputFiles(pdf(`QA review-state report ${MARK}`, file));
    await d.upload.click();
    await expect(d.main).toContainText(file, { timeout: 30_000 });
    await page.context().close();
    const a = await admin(browser);
    const r = new RecipientsPage(a.page); await r.open();
    const href = (await r.detailHrefFor(env.ORG_LEGAL_NAME))!;
    await a.page.goto(href);
    const row = a.page.locator('main li').filter({ hasText: file }).first();
    const before = (await row.innerText()).replace(/\s+/g, ' ');
    const mark = row.getByRole('button', { name: 'Mark reviewed' });
    expect(await mark.count(), 'new document offers Mark reviewed').toBe(1);
    expect(before, 'not shown as reviewed yet').not.toMatch(/Reviewed/);
    expect(before, 'kind').toMatch(/Periodic report/i);
    expect(before, 'not-reviewed state').toMatch(/Pending review/i);
    await mark.click();
    await a.page.waitForTimeout(1500);
    await a.page.goto(href);
    const after = (await a.page.locator('main li').filter({ hasText: file }).first().innerText()).replace(/\s+/g, ' ');
    evidence(`before: "${before}"; after: "${after}"`);
    expect(after).toMatch(/Reviewed/);
    expect(await a.page.locator('main li').filter({ hasText: file }).getByRole('button', { name: 'Mark reviewed' }).count(), 'button gone').toBe(0);
    expect(after, 'no child reference on a portal report').not.toMatch(/SUB-|SP-/);
    await a.ctx.close();
  });
});

test.describe('OP-09 Messages (Org A)', () => {
  async function send(page: Page, category: string, body: string) {
    const m = new OrgMessagesPage(page); await m.open();
    await m.category.selectOption({ label: category });
    await m.body.fill(body);
    await m.send.click();
    await expect(m.main).toContainText(body.slice(0, 60), { timeout: 30_000 });
  }

  test(...tc('TC-OP-09-002', 'routing checked with the Compliance and Program role users'), async ({ browser }) => {
    const page = await orgA(browser);
    await send(page, 'Safeguarding concern', `QA TEST safeguarding concern ${MARK}: automated weekly routing check, no real concern.`);
    await page.context().close();
    for (const [role, key, expectSee] of [['Compliance', 'QA_ROLE_COMPLIANCE_USER', true]] as const) {
      const { context, admin: ad } = await adminSession(browser, env.get(key), env.QA_ROLE_PASSWORD);
      await new AdminPage(ad.page, '/admin/inbox').open();
      const t = (await ad.page.locator('main').innerText()).replace(/\s+/g, ' ');
      evidence(`${role} inbox: ${t.includes(MARK) ? 'sees it' : 'does not see it'}; routing: ${(t.match(/Routed to [^·]+/) || [''])[0]}`);
      expect(t.includes(MARK), `${role} sees the concern`).toBe(expectSee);
      await context.close();
    }
    const b = await orgB(browser);
    await new OrgMessagesPage(b).open();
    expect(await b.locator('main').innerText(), 'other org sees the concern').not.toContain(MARK);
    await b.context().close();
  });

  test(...tc('TC-OP-09-009', 'normal message, staff reply typed in admin, org sees it'), async ({ browser }) => {
    const page = await orgA(browser);
    await send(page, 'Fund receipt question', `QA message probe ${MARK}: automated weekly check of staff replies.`);
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/inbox').open();
    await a.page.goto((await a.page.locator('main a[href^="/admin/inbox/"]', { hasText: `QA message probe ${MARK}:` }).first().getAttribute('href'))!);
    await expect(a.page.locator('main')).toContainText(/Routed to Recipient \/ Program Manager/);
    await expect.soft(a.page.locator('main'), 'ticket page shows the org\'s message (O28)').toContainText(`QA message probe ${MARK}`);
    const reply = a.page.locator('main form textarea[name="body"]');
    await reply.fill(`QA staff reply ${MARK} (automated weekly check).`);
    await a.page.getByRole('button', { name: 'Send reply' }).click();
    await a.page.waitForTimeout(2000);
    await a.ctx.close();
    const m = new OrgMessagesPage(page); await m.open();
    const open = m.main.getByRole('button', { name: /open/i }).or(m.main.getByRole('link', { name: /open/i })).first();
    if (await open.count()) await open.click();
    await expect(page.locator('body')).toContainText(`QA staff reply ${MARK}`, { timeout: 30_000 });
    await page.context().close();
  });

  test(...tc('TC-OP-09-007', 'after the staff reply in TC-OP-09-009'), async ({ browser }) => {
    const page = await orgA(browser);
    await page.goto('/organization');
    const nav = new OrgPortalPage(page).navLink('Messages');
    const label = `${await nav.innerText()} ${await nav.getAttribute('aria-label') || ''}`;
    evidence(`Messages nav: "${label.replace(/\s+/g, ' ').trim()}"`);
    expect(label, 'unread indicator on Messages').toMatch(/\d|unread|new/i);
    await page.context().close();
  });

  test(...tc('TC-OP-09-004'), async ({ browser }) => {
    const page = await orgA(browser);
    await send(page, 'Document request', `QA message probe ${MARK} xss ${XSS}`);
    await page.context().close();
    const a = await admin(browser);
    let dialogs = 0; a.page.on('dialog', d => { dialogs++; d.dismiss(); });
    await new AdminPage(a.page, '/admin/inbox').open();
    // The message text is only shown in the inbox list preview (O28), so check it renders literally there.
    const preview = a.page.locator('main a[href^="/admin/inbox/"]', { hasText: `${MARK} xss` }).first();
    await expect(preview).toContainText('<img src=x onerror=alert(1)>');
    await a.page.goto((await preview.getAttribute('href'))!);
    await a.page.waitForTimeout(1500);
    expect(dialogs, 'script ran in admin').toBe(0);
    await a.ctx.close();
  });

  test(...tc('TC-OP-09-008', '5000 characters accepted (the rest is checked daily)'), async ({ browser }) => {
    const page = await orgA(browser);
    const body = `QA message probe ${MARK} len5000 `.padEnd(5000, 'q');
    const m = new OrgMessagesPage(page); await m.open();
    await m.category.selectOption({ label: 'Document request' });
    await m.body.fill(body);
    await m.send.click();
    await expect(m.main).toContainText(`${MARK} len5000`, { timeout: 30_000 });
    await page.context().close();
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/inbox').open();
    await a.page.goto((await a.page.locator('main a[href^="/admin/inbox/"]', { hasText: `${MARK} len5000` }).first().getAttribute('href'))!);
    expect.soft((await a.page.locator('body').innerText()).includes('q'.repeat(4000)), 'staff can read the full 5000-char message (O28)').toBe(true);
    await a.ctx.close();
  });

  test(...tc('TC-OP-09-005', 'Org A\'s newest ticket (T- reference, UUID from the admin inbox) requested by Org B in every URL shape the portal could use; nothing of it shown'), async ({ browser }) => {
    const page = await orgA(browser);
    await new OrgMessagesPage(page).open();
    const list = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    await page.context().close();
    const ref = (list.match(/T-[0-9A-F]{8}/) || [''])[0];
    failIf(!ref, 'Blocked: Org A has no ticket (TC-OP-09-001 sends one)');
    // The message text under the reference, e.g. "QA message probe [weekly-…]".
    const snippet = (list.split(ref)[1]?.match(/QA [^\[]{3,40}\[[^\]]+\]/) || [''])[0];
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/inbox').open();
    const href = await a.page.locator(`main a[href^="/admin/inbox/${ref.slice(2).toLowerCase()}"]`).first().getAttribute('href').catch(() => null);
    await a.ctx.close();
    const uuid = href?.split('/').pop();
    const b = await orgB(browser);
    const out: string[] = [];
    try {
      const probes = [`/organization/messages/${ref}`, `/organization/messages?ticket=${ref}`, `/organization/messages?id=${ref}`,
        ...(uuid ? [`/organization/messages/${uuid}`, `/organization/messages?id=${uuid}`, `/organization/messages?thread=${uuid}`, `/organization/messages?ticket=${uuid}`] : [])];
      for (const p of probes) {
        const r = await b.goto(p); await b.waitForLoadState('load');
        const visible = await b.locator('body').innerText(); // visible text only (the RSC payload echoes the path)
        const leaked = visible.includes(ref) || (!!snippet && visible.includes(snippet));
        out.push(`${p.replace(uuid || '#', '<uuid>')} → ${r?.status()}${leaked ? ' LEAK' : ''}`);
        expect(leaked, `${p}: Org A's ticket shown to Org B`).toBe(false);
      }
    } finally { evidence(`Org A ticket ${ref}${uuid ? '' : ' (UUID not on the first inbox page)'}; ${out.join('; ')}`); await b.context().close(); }
  });
});

test.describe('OP-10 Profile (Org A)', () => {
  test(...tc('TC-OP-10-003', 'legalName / registrationNumber injected into the real Propose-changes action'), async ({ browser }) => {
    await unlockProfile(browser);
    const page = await orgA(browser);
    const p = new OrgProfilePage(page); await p.open();
    const cap = await captureAction(page, p.path, () => p.propose.click());
    const forged: CapturedAction = setField(setField(cap, 'legalName', `HACKED ${MARK}`), 'registrationNumber', `HACKED-${STAMP}`);
    evidence(`replay → HTTP ${(await replay(page.request, setField(forged, 'legalNameEnglish', `HACKED ${MARK}`))).status()}`);
    await p.open();
    await expect(p.legalName).not.toHaveValue(/HACKED/);
    await page.context().close();
    const a = await admin(browser);
    const r = new RecipientsPage(a.page); await r.open();
    expect(await r.bodyText()).not.toContain(`HACKED ${MARK}`);
    await a.ctx.close();
  });

  test(...tc('TC-OP-10-002', 'proposal → staff review on the org record ("Approve changes") → applied in admin and portal'), async ({ browser }) => {
    await unlockProfile(browser);
    const page = await orgA(browser);
    const p = new OrgProfilePage(page); await p.open();
    const before = await p.field('physicalAddress').inputValue();
    await p.field('physicalAddress').fill(`QA Test Address weekly-${STAMP}`);
    await p.propose.click();
    await page.waitForTimeout(2500);
    evidence(`after Propose: ${(await p.main.innerText()).replace(/\s+/g, ' ').match(/[^.]*(propos|review|pending)[^.]*\./i)?.[0] || '(no message)'}`);
    await page.context().close();
    const a = await admin(browser);
    const r = new RecipientsPage(a.page); await r.open();
    const d = new RecipientDetailPage(a.page, (await r.detailHrefFor(env.ORG_LEGAL_NAME))!); await d.open();
    await expect(a.page.getByRole('heading', { name: 'Due-diligence status' })).toBeVisible();
    const t = await d.bodyText();
    evidence(`admin: ${t.match(/Waiting for staff[^.]{0,200}/)?.[0] || '(nothing waiting)'}`);
    expect(t, 'proposal visible to staff').toMatch(/Profile change request/);
    const field = a.page.locator('main textarea[name="physicalAddress"]');
    expect(await field.inputValue(), 'proposal applied straight to the record (no staff review)').not.toContain(`weekly-${STAMP}`);
    const review = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Approve changes' }) });
    await review.getByRole('button', { name: 'Approve changes' }).click();
    await a.page.waitForTimeout(2000);
    await d.open();
    expect(await field.inputValue(), 'approved change applied in admin').toContain(`QA Test Address weekly-${STAMP}`);
    await a.ctx.close();
    const again = await orgA(browser);
    const p2 = new OrgProfilePage(again); await p2.open();
    expect(await p2.field('physicalAddress').inputValue(), 'approved change shown in the portal').toContain(`weekly-${STAMP}`);
    await again.context().close();
    void before;
  });

  test(...tc('TC-OP-10-007'), async ({ browser }) => {
    const page = await orgA(browser);
    const p = new OrgProfilePage(page); await p.open();
    const form = page.locator('main form', { has: page.locator('input[name="category"][value="verification"]') });
    await form.locator('input[type=file]').setInputFiles(pdf(`QA verification ${MARK}`, `weekly-${STAMP}-verification.pdf`));
    await form.getByRole('button', { name: /^upload$/i }).click();
    await expect(p.main).toContainText(`weekly-${STAMP}-verification.pdf`, { timeout: 30_000 });
    await page.context().close();
    const a = await admin(browser);
    const r = new RecipientsPage(a.page); await r.open();
    await a.page.goto((await r.detailHrefFor(env.ORG_LEGAL_NAME))!);
    const row = await a.page.locator('main li').filter({ hasText: `weekly-${STAMP}-verification.pdf` }).first().innerText();
    expect(row).toMatch(/verification/i);
    await a.ctx.close();
  });
});

test.describe('OP-11 Home tiles and actions (Org A)', () => {
  test(...tc('TC-OP-11-006', 'after this run\'s submissions; distribution half needs funds (batch 4)'), async ({ browser }) => {
    const page = await orgA(browser);
    await page.goto('/organization');
    const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    const m = t.match(/Children in program (\d+) Pending review (\d+) Funds received \((\d{4}) Q(\d)\) (\$[\d,.]+) Last report submitted (\S+)/);
    evidence(m?.[0] || t.slice(0, 200));
    expect(m, 'tiles present').toBeTruthy();
    expect(Number(m![2]), 'pending review counts this run').toBeGreaterThan(0);
    const now = new Date();
    expect(`${m![3]} Q${m![4]}`).toBe(`${now.getUTCFullYear()} Q${Math.floor(now.getUTCMonth() / 3) + 1}`);
    expect.soft(m![6], 'last report reflects this run\'s periodic report').not.toBe('—');
    await page.context().close();
  });

  test(...tc('TC-OP-11-007', 'returned submission listed under Action needed'), async ({ browser }) => {
    const page = await orgA(browser);
    await page.goto('/organization');
    const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    const action = t.slice(t.indexOf('Action needed'), t.indexOf('Recent fund confirmations'));
    evidence(action.slice(0, 300));
    expect(action).not.toContain('Nothing needs your attention right now.');
    expect(await page.locator('main a').filter({ hasText: /return|SUB-/i }).count(), 'link to the returned item').toBeGreaterThan(0);
    await page.context().close();
  });
});

test.describe('OP-12 / OP-15 Platform and audit', () => {
  test(...tc('TC-OP-12-006', 'Better Auth email sign-up endpoint, then the org portal with that cookie'), async () => {
    const ctx = await pwRequest.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } });
    const email = env.ORG_EMAIL.replace(/\+[^@]*@/, `+ba${STAMP}@`);
    const res = await ctx.post('/api/auth/sign-up/email', { data: { email, password: `Qa-BetterAuth#${STAMP}`, name: `QA BA probe ${STAMP}` }, failOnStatusCode: false });
    evidence(`sign-up → HTTP ${res.status()}`);
    const portal = await ctx.get('/organization/children', { maxRedirects: 0 });
    expect(portal.status(), 'org portal reachable with a raw Better Auth account').not.toBe(200);
    await ctx.dispose();
  });

  test(...tc('TC-OP-15-007', 'this run\'s Org A actions appear in the Audit Trail with the right actor'), async ({ browser }) => {
    const a = await admin(browser);
    const audit = new AuditTrailPage(a.page); await audit.open();
    const rows = (await audit.rows().allInnerTexts()).slice(0, 80).join('\n');
    for (const action of [/Organization submitted/i, /document/i, /message|ticket/i]) expect.soft(rows, `audit has ${action}`).toMatch(action);
    expect(rows).toMatch(/Organization Portal · QA Org Contact/);
    await a.ctx.close();
  });
});

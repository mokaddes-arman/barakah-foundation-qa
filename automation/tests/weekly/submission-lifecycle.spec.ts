import fs from 'fs';
import os from 'os';
import path from 'path';
import type { APIRequestContext, Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { orgPage } from '../../src/support/sessions';
import { OrgChildrenPage } from '../../src/pages/org/OrgPages';
import { adminSession, AdminPage, AuditTrailPage, clickAndSave, deactivateProbeSponsorships } from '../../src/pages/admin/AdminPages';
import { pdf, png } from '../../src/data/files';
import { captureAction, dropField, replay, setField, type CapturedAction } from '../../src/utils/multipart';
import { failIf } from '../../src/utils/blocked';

/**
 * WEEKLY child-submission lifecycle on QA Org A: submit → return → resubmit → approve → publish → unpublish.
 * Authority: owner decision 2026-12-03 (QA org submissions labelled "QA TEST PROFILE" may be approved).
 * Safety rules:
 *  - Every story carries "QA TEST PROFILE - not a real child [lifecycle-<stamp>] <key>". Private identity values are
 *    fake ("QA Lifecycle Private <stamp>").
 *  - Every child this spec publishes is un-published again in the same run (beneficiary approval rejected, eligibility
 *    ineligible, consent missing), and its sponsorship ends inactive. Beneficiaries cannot be deleted, so they stay as
 *    retired records. global-teardown.ts has a safety net for the marker (retire + return pending submissions).
 *  - Never touched: the real child SP-62D428DF / SUB-7CF2500B, the partner org RO-480641A1, the public QA child
 *    SP-36F302C6 and the 2026-12-03 QA children.
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 300_000 });

const RUN = process.env.QA_RUN_ID || 'local';
const STAMP = (process.env.QA_RUN_ID || `local${Date.now()}`).replace(/\D/g, '').slice(0, 12);
const MARK = `[lifecycle-${STAMP}]`;
const PRIVATE_NAME = `QA Lifecycle Private ${STAMP}`;
const PRIVATE_GUARDIAN = `QA Lifecycle Guardian ${STAMP}`;
const PRIVATE_DOB = '2016-03-04';
const REASON = `Consent document is unsigned. Please upload the signed form. ${MARK}`;
const FORBIDDEN = /SP-62D428DF|SUB-7CF2500B|RO-480641A1|SP-36F302C6/;
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });
const squash = (s: string) => s.replace(/\s+/g, ' ');

/** The run's children: one submission each. s1 walks the return/resubmit loop; programs cover all five (OP-05-029). */
const CHILDREN = {
  s1: { program: 'Education', fund: 'Education' },
  s2: { program: 'Healthcare', fund: 'Healthcare' },
  s3: { program: 'Orphan sponsorship', fund: 'Orphan & Vulnerable Child Support' },
  s4: { program: 'Food & essentials', fund: 'Food & Essential Needs' },
  s5: { program: 'Housing & shelter', fund: 'Housing & Shelter' },
  s6: { program: 'Education', fund: 'Education' }, // two-reviewer race (TC-AP-06-021)
} as const;
type Key = keyof typeof CHILDREN;
const KEYS = Object.keys(CHILDREN) as Key[];
const story = (k: Key) => `QA TEST PROFILE - not a real child ${MARK} ${k}. Automated weekly check, please do not sponsor.`;

/* ---------- run state (temp file: Playwright restarts the worker after a failure) ---------- */
interface Child { sub?: string; href?: string; sp?: string; bn?: string; bnHref?: string; trail?: string[] }
interface SerialAction { url: string; headers: Record<string, string>; parts: { name: string; filename?: string; contentType?: string; data: string }[] }
interface State {
  children: Partial<Record<Key, Child>>;
  customId?: string; preApproveHidden?: boolean; reasonSeenByOrg?: boolean; dupProbe?: string;
  approveCap?: SerialAction; returnCap?: SerialAction; s1RetiredAt?: number; s1PhotoServed?: boolean; sps?: string;
}
const STATE = path.join(os.tmpdir(), `barakah-lifecycle-${RUN}.json`);
const load = (): State => (fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { children: {} });
function save(patch: Partial<State>) { fs.writeFileSync(STATE, JSON.stringify({ ...load(), ...patch })); }
function putChild(k: Key, patch: Child) { const s = load(); s.children[k] = { ...s.children[k], ...patch }; save({ children: s.children }); }
const child = (k: Key): Child => load().children[k] ?? {};
function need(k: Key, ...fields: (keyof Child)[]): Child {
  const c = child(k);
  for (const f of fields) failIf(!c[f], `needs ${k}.${f} from an earlier test in this spec`);
  return c;
}
const ser = (a: CapturedAction): SerialAction => ({ ...a, parts: a.parts.map(p => ({ ...p, data: p.data.toString('base64') })) });
const de = (a: SerialAction): CapturedAction => ({ ...a, parts: a.parts.map(p => ({ ...p, data: Buffer.from(p.data, 'base64') })) });

/* ---------- helpers ---------- */
async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  ctx.setDefaultNavigationTimeout(60_000);
  return { ctx, page: await ctx.newPage() };
}
async function settle(page: Page) { await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined); }
const approveForm = (page: Page) => page.locator('main form', { has: page.getByRole('button', { name: 'Approve', exact: true }) });
const returnForm = (page: Page) => page.locator('main form', { has: page.getByRole('button', { name: 'Return with reason' }) });

/** Status shown on an admin submission detail ("Waiting for review" / "Returned" / "Approved"). */
async function subStatus(page: Page, href: string): Promise<string> {
  await page.goto(href); await settle(page);
  return squash(await page.locator('main').innerText()).match(/SUB-[0-9A-F]{8} (Waiting for review|Returned|Approved|[A-Z][a-z]+(?: [a-z]+)*)/)?.[1] ?? '';
}
async function approvedId(page: Page): Promise<string> {
  return squash(await page.locator('main').innerText()).match(/Approved identifier (\S+)/)?.[1] ?? '';
}
/** Maps this run's children to their admin submission links (newest first, so the scan stops early). */
async function mapSubmissions(page: Page, keys: Key[]): Promise<Partial<Record<Key, { href: string; sub: string; text: string }>>> {
  await new AdminPage(page, '/admin/beneficiaries/submissions').open(); await settle(page);
  const links = await page.locator('main a[href^="/admin/beneficiaries/submissions/"]').evaluateAll(as => [...new Set(as.map(a => a.getAttribute('href')!))]);
  const out: Partial<Record<Key, { href: string; sub: string; text: string }>> = {};
  for (const h of links.slice(0, 25)) {
    if (keys.every(k => out[k])) break;
    await page.goto(h); await settle(page);
    const t = squash(await page.locator('main').innerText());
    const k = keys.find(x => t.includes(`${MARK} ${x}.`));
    if (k && !out[k]) out[k] = { href: h, sub: t.match(/SUB-[0-9A-F]{8}/)?.[0] ?? '', text: t };
  }
  return out;
}
/** Approves a pending submission in the UI; returns the approved identifier. */
async function approve(page: Page, href: string, publicId = ''): Promise<string> {
  await page.goto(href); await settle(page);
  const f = approveForm(page);
  await f.locator('[name="consentVerified"]').check();
  await f.locator('[name="publicSponsorshipId"]').fill(publicId);
  await clickAndSave(page, f.getByRole('button', { name: 'Approve', exact: true }));
  await page.goto(href); await settle(page);
  return approvedId(page);
}
/** Error text of a server action response ("1:{"error":"…"}"), or "". */
const actionError = (body: string) => body.match(/^\d+:\{"error":"([^"]{1,200})"\}/m)?.[1] ?? '';

/** Beneficiary list rows (Internal ID, Public ID, Country, Program, Eligibility, Approval, Consent, Institution). */
async function beneficiaryRows(page: Page): Promise<{ text: string; href: string }[]> {
  await page.goto('/admin/beneficiaries'); await settle(page);
  return page.locator('main tbody tr').evaluateAll(trs => trs.map(tr => ({
    text: (tr as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
    href: tr.querySelector('a[href^="/admin/beneficiaries/"]')?.getAttribute('href') || '',
  })));
}
async function beneficiaryOf(page: Page, k: Key): Promise<{ bn: string; href: string; row: string }> {
  const c = need(k, 'sp');
  const rows = (await beneficiaryRows(page)).filter(r => r.text.split(' ').includes(c.sp!));
  expect(rows.length, `exactly one beneficiary with ${c.sp}`).toBe(1);
  const bn = rows[0].text.match(/BN-[0-9A-F]{8}/)?.[0] ?? '';
  putChild(k, { bn, bnHref: rows[0].href });
  return { bn, href: rows[0].href, row: rows[0].text };
}
/** Sets beneficiary statuses through its edit form (values are option values). */
async function setBeneficiary(page: Page, href: string, v: Partial<Record<'approvalStatus' | 'consentStatus' | 'eligibilityStatus', string>>) {
  await page.goto(`${href}?edit=1`); await settle(page);
  const f = page.locator('main form', { has: page.getByRole('button', { name: 'Save changes' }) });
  for (const [name, value] of Object.entries(v)) await f.locator(`[name="${name}"]`).selectOption(value);
  await clickAndSave(page, f.getByRole('button', { name: 'Save changes' }));
}
const retire = (page: Page, href: string) => setBeneficiary(page, href, { approvalStatus: 'rejected', eligibilityStatus: 'ineligible', consentStatus: 'missing' });

/** Public visibility of a child, as a signed-out visitor sees it. */
async function publicState(request: APIRequestContext, sp: string, bust = false) {
  const q = bust ? `?v=${Date.now()}` : '';
  const page = await request.get(`/sponsor-a-child/${sp}${q}`, { maxRedirects: 0, timeout: 60_000 });
  const photo = await request.get(`/sponsor-a-child/${sp}/photo${q}`, { maxRedirects: 0, timeout: 60_000 });
  const list = await (await request.get(`/sponsor-a-child${q}`, { timeout: 60_000 })).text();
  return { page: page.status(), photo: photo.status(), listed: list.includes(`>${sp}<`) || new RegExp(`\\b${sp}\\b`).test(list) };
}
/** Polls until the child page and photo are 404 and it's not listed (with and without a cache-buster). */
async function pollGone(request: APIRequestContext, sp: string, since: number, maxMs = 6 * 60_000) {
  const firstGone: Record<string, number | null> = { page: null, photo: null, list: null, 'page?v': null, 'photo?v': null };
  const log: string[] = [];
  while (Date.now() - since < maxMs) {
    const a = await publicState(request, sp); const b = await publicState(request, sp, true);
    const t = Math.round((Date.now() - since) / 1000);
    const obs: Record<string, boolean> = { page: a.page === 404, photo: a.photo === 404, list: !a.listed, 'page?v': b.page === 404, 'photo?v': b.photo === 404 };
    for (const [k, gone] of Object.entries(obs)) { if (gone && firstGone[k] === null) firstGone[k] = t; if (!gone) firstGone[k] = null; }
    log.push(`${t}s page ${a.page}/${b.page} photo ${a.photo}/${b.photo} listed ${a.listed}/${b.listed}`);
    if (Object.values(firstGone).every(v => v !== null)) break;
    await new Promise(r => setTimeout(r, 15_000));
  }
  return { firstGone, log };
}

/** Submits the new-profile form and waits for one more row. */
/**
 * Fills (via `fill`) and submits the new-profile form until the org list shows a row with `fileName` (the consent file name is
 * unique per child and run, so a row is never mistaken for another and a retry never duplicates a slow success). Up to 5 tries,
 * 30 s apart, or 4 min when the site says "Too many attempts" (about 5 quick submissions per org, 2026-12-17); the site's own message is kept as evidence and named in the failure (run 49191559214: s5 never appeared and the
 * old row-count check said only "Received 0").
 */
async function submitChild(page: Page, c: OrgChildrenPage, fileName: string, fill: () => Promise<void>) {
  const listed = async () => (await page.locator('main table tbody tr', { hasText: fileName }).count()) > 0;
  let said = '';
  for (let attempt = 1; attempt <= 5; attempt++) {
    await c.open(); await settle(page);
    if (await listed()) return; // an earlier try did go through
    await fill();
    await c.submitForReview.click();
    await page.waitForTimeout(3000);
    said = squash((await page.locator('main [role="alert"], main [aria-live], main form').allInnerTexts().catch(() => [])).join(' '))
      .match(/[^.]*\b(too many|try again|wait|limit|error|could not|failed|required|invalid|please)\b[^.]*\.?/i)?.[0]?.slice(0, 200) || said;
    const ok = await expect.poll(async () => { await page.reload(); await settle(page); return listed(); },
      { timeout: 45_000, intervals: [3000] }).toBe(true).then(() => true, () => false);
    if (ok) return;
    evidence(`submit try ${attempt} for ${fileName}: no row yet; site said: ${said || 'nothing visible'}`);
    if (attempt < 5) await page.waitForTimeout(/too many/i.test(said) ? 240_000 : 30_000);
  }
  throw new Error(`the new submission (${fileName}) never appeared in the org list after 5 tries; site said: ${said || 'nothing visible'}`);
}
/** A returned profile's card in the org portal (the reason text sits next to the form, not in it). */
function returnedCard(page: Page, text: string): Locator {
  return page.locator('main :is(section, article, li, div)')
    .filter({ has: page.getByRole('button', { name: /submit again for review/i }) }).filter({ hasText: text }).last();
}
/** Org-side stage of a submission ("Waiting for review", "Returned — needs changes", "Approved"). */
async function orgStage(page: Page, sub: string): Promise<string> {
  await page.goto('/organization/children'); await settle(page);
  return squash(await page.locator('main table tbody tr', { hasText: sub }).first().innerText().catch(() => ''));
}
/** A 200×200 JPEG with an EXIF APP1 segment holding GPS coordinates (same fixture as TC-OP-05-008). */
async function gpsJpeg(page: Page): Promise<Buffer> {
  await page.goto('/organization');
  const jpeg = await page.screenshot({ type: 'jpeg', quality: 70, clip: { x: 0, y: 0, width: 200, height: 200 } });
  const le = (n: number, b: number) => { const x = Buffer.alloc(b); b === 2 ? x.writeUInt16LE(n) : x.writeUInt32LE(n); return x; };
  const entry = (tag: number, type: number, count: number, value: Buffer) => Buffer.concat([le(tag, 2), le(type, 2), le(count, 4), value]);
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
/** Audit rows (top `n`) that mention a record UUID. */
async function auditFor(page: Page, uuid: string, n = 40): Promise<string[]> {
  const audit = new AuditTrailPage(page); await audit.open(); await settle(page);
  return (await audit.rows().allInnerTexts()).slice(0, n).map(squash).filter(r => r.includes(uuid));
}

test.describe('AP-06 / OP-05 Child submission lifecycle (weekly, QA TEST PROFILE children, all retired)', () => {
  test(...tc('TC-AP-06-011', `Org A submits 6 "QA TEST PROFILE ${MARK}" children (all 5 programs, fake private identity, PNG/GPS-JPEG photos)`), async ({ browser }) => {
    test.setTimeout(40 * 60_000); // six submissions, with 4-min waits when the site throttles them
    const page = await orgPage(browser, 'A');
    const c = new OrgChildrenPage(page);
    const done = load().children;
    const jpeg = await gpsJpeg(page);
    for (const k of KEYS) {
      if (done[k]?.href) continue; // rerun of the same run: already submitted
      const consentName = `lifecycle-${STAMP}-${k}-consent.pdf`;
      await submitChild(page, c, consentName, async () => {
        await c.fillValid({ consent: pdf(`QA consent ${MARK} ${k}`, consentName) }, story(k));
        await c.field('program').selectOption({ label: CHILDREN[k].program });
        if (k === 's1') {
          await c.field('fullLegalName').fill(PRIVATE_NAME);
          await c.field('guardianInfo').fill(PRIVATE_GUARDIAN);
          await c.field('dateOfBirth').fill(PRIVATE_DOB);
          await c.field('photo').setInputFiles({ name: `lifecycle-${STAMP}-s1.png`, mimeType: 'image/png', buffer: png().buffer });
        }
        if (k === 's2') {
          await c.field('photo').setInputFiles({ name: `lifecycle-${STAMP}-gps.jpg`, mimeType: 'image/jpeg', buffer: jpeg });
        }
      });
    }
    await page.context().close();

    const a = await admin(browser);
    const found = await mapSubmissions(a.page, KEYS);
    for (const k of KEYS) {
      expect(found[k], `${k} listed for review`).toBeTruthy();
      putChild(k, { href: found[k]!.href, sub: found[k]!.sub, trail: ['Waiting for review'] });
    }
    await new AdminPage(a.page, '/admin/beneficiaries/submissions').open(); await settle(a.page);
    expect(await a.page.locator('main thead').innerText()).toMatch(/Reference\s+Organization\s+Age · program · country\s+Updated\s+Status/);
    const rows: string[] = [];
    for (const k of KEYS) {
      const row = squash(await a.page.locator('main tbody tr', { hasText: found[k]!.sub }).first().innerText());
      rows.push(row);
      expect.soft(row, `${k} row`).toMatch(new RegExp(`${found[k]!.sub} QA Test Organization RO-[0-9A-F]{8} 9 · ${CHILDREN[k].program} · Bangladesh .+ Waiting for review`));
    }
    evidence(rows.join(' || '));
    await a.ctx.close();
  });

  test(...tc('TC-AP-06-013', 's1: empty reason blocked (browser + replay), then returned with a reason; org sees it, public never'), async ({ browser, request }) => {
    const c = need('s1', 'href');
    const a = await admin(browser);
    expect(await subStatus(a.page, c.href!)).toBe('Waiting for review');
    const f = returnForm(a.page);
    await f.getByRole('button', { name: 'Return with reason' }).click();
    const msg = await f.locator('textarea[name="reason"]').evaluate((e: HTMLTextAreaElement) => e.validationMessage);
    expect(msg, 'browser requires a reason').not.toBe('');
    await f.locator('textarea[name="reason"]').fill(REASON);
    const cap = await captureAction(a.page, c.href!, () => f.getByRole('button', { name: 'Return with reason' }).click());
    save({ returnCap: ser(cap) }); // replayed after approval (TC-AP-06-023)
    const empty = await replay(a.ctx.request, setField(cap, 'reason', ''));
    const err = actionError(await empty.text());
    evidence(`empty reason replayed → HTTP ${empty.status()}, error "${err}"`);
    expect(await subStatus(a.page, c.href!), 'returned without a reason').toBe('Waiting for review');
    await a.page.goto(c.href!); await settle(a.page);
    await returnForm(a.page).locator('textarea[name="reason"]').fill(REASON);
    await clickAndSave(a.page, returnForm(a.page).getByRole('button', { name: 'Return with reason' }));
    expect(await subStatus(a.page, c.href!)).toBe('Returned');
    await expect(a.page.locator('main')).toContainText(REASON);
    expect(await a.page.getByRole('button', { name: /^reject$/i }).count(), 'no Reject action').toBe(0);
    putChild('s1', { trail: [...(c.trail ?? []), 'Returned'] });
    await a.ctx.close();

    const page = await orgPage(browser, 'A');
    const stage = await orgStage(page, c.sub!);
    evidence(`org row: "${stage}"`);
    expect.soft(stage).toMatch(/Returned/);
    await new OrgChildrenPage(page).open();
    await expect(returnedCard(page, REASON)).toBeVisible();
    save({ reasonSeenByOrg: true });
    await page.context().close();
    expect(await (await request.get('/sponsor-a-child')).text(), 'reason or story public').not.toMatch(new RegExp(`${MARK.replace(/[[\]]/g, '\\$&')}|Consent document is unsigned`));
  });

  test(...tc('TC-AP-06-022', 's1: Org A fixes and resubmits from the returned card; same reference back to pending; audit has both'), async ({ browser }) => {
    const c = need('s1', 'href', 'sub');
    const page = await orgPage(browser, 'A');
    let stage = '';
    // Retries: a click on a not-yet-hydrated card sent nothing (2026-12-08), and the portal throttles after ~6 quick submissions
    // ("Too many attempts. Please wait a few minutes…", 2026-12-16), so a throttled try waits 3 minutes.
    test.setTimeout(15 * 60_000);
    for (let attempt = 1; attempt <= 4; attempt++) {
      await new OrgChildrenPage(page).open(); await settle(page);
      const card = returnedCard(page, REASON);
      await expect(card).toBeVisible();
      await card.locator('[name="story"]').fill(`${story('s1')} Signed consent uploaded.`);
      await card.locator('input[type="file"][name="consent"]').setInputFiles(pdf(`QA signed consent ${MARK}`, `lifecycle-${STAMP}-s1-signed.pdf`));
      await card.locator('input[type="file"][name="photo"]').setInputFiles({ name: `lifecycle-${STAMP}-s1b.png`, mimeType: 'image/png', buffer: png().buffer });
      await clickAndSave(page, card.getByRole('button', { name: /submit again for review/i }));
      const throttled = await page.locator('main').getByText(/too many attempts/i).first().waitFor({ timeout: 4000 }).then(() => true, () => false);
      stage = await orgStage(page, c.sub!);
      if (throttled) { evidence(`resubmit throttled (attempt ${attempt}): waiting 3 min`); await page.waitForTimeout(180_000); continue; }
      evidence(`org row after resubmit (attempt ${attempt}): "${stage}"`);
      if (!/Returned/.test(stage)) break;
    }
    await page.context().close();

    const a = await admin(browser);
    await expect.poll(() => subStatus(a.page, c.href!), { timeout: 30_000, intervals: [3000] }).toBe('Waiting for review');
    const t = squash(await a.page.locator('main').innerText());
    expect(t, 'same reference').toContain(c.sub!);
    expect(t).toContain('Signed consent uploaded.');
    expect.soft(t, 'return reason history kept on the submission').toContain(REASON);
    await new AdminPage(a.page, '/admin/beneficiaries/submissions').open(); await settle(a.page);
    expect(await a.page.locator('main tbody tr', { hasText: c.sub! }).count(), 'one row for the reference').toBe(1);
    const audit = await auditFor(a.page, c.href!.split('/').pop()!);
    evidence(`audit for ${c.sub}: ${audit.map(r => r.replace(/^.*? ET /, '')).join(' | ')}`);
    expect.soft(audit.some(r => /return/i.test(r)), 'audit: returned').toBe(true);
    expect.soft(audit.some(r => /resubmit|submitted again|submit/i.test(r)), 'audit: resubmitted').toBe(true);
    putChild('s1', { trail: [...(c.trail ?? []), 'Waiting for review'] });
    await a.ctx.close();
  });

  test(...tc('TC-AP-06-018', 's1: captured Approve replayed without consentVerified and with "false"'), async ({ browser, request }) => {
    const c = need('s1', 'href');
    const a = await admin(browser);
    expect(await subStatus(a.page, c.href!)).toBe('Waiting for review');
    const f = approveForm(a.page);
    await f.locator('[name="consentVerified"]').check();
    const cap = await captureAction(a.page, c.href!, () => f.getByRole('button', { name: 'Approve', exact: true }).click());
    save({ approveCap: ser(cap) }); // replayed after approval (TC-AP-06-023)
    const out: string[] = [];
    for (const [label, forged] of [['field missing', dropField(cap, 'consentVerified')], ['"false"', setField(cap, 'consentVerified', 'false')]] as const) {
      const res = await replay(a.ctx.request, forged);
      out.push(`${label} → HTTP ${res.status()}, error "${actionError(await res.text())}"`);
      expect(await subStatus(a.page, c.href!), `approved with consentVerified ${label}`).toBe('Waiting for review');
    }
    evidence(out.join('; '));
    expect(await (await request.get('/sponsor-a-child')).text()).not.toContain(MARK);
    await a.ctx.close();
  });

  test(...tc('TC-AP-06-017', 's1 approved with a custom ID; on s2 the same ID (also lower-case), "bad id!" and a 200-char ID are refused'), async ({ browser, request }) => {
    const s1 = need('s1', 'href'); const s2 = need('s2', 'href');
    const customId = load().customId ?? `SP-QA${STAMP.slice(-8)}${String(Date.now()).slice(-3)}`;
    save({ customId });
    const a = await admin(browser);
    // Hidden while pending (TC-OP-05-010 step 1, TC-OP-15-004 "published only after approval").
    const before = await publicState(request, customId);
    save({ preApproveHidden: before.page === 404 && !before.listed });
    evidence(`before approval: /sponsor-a-child/${customId} → ${before.page}, listed ${before.listed}`);
    const sp1 = await approve(a.page, s1.href!, customId);
    expect(sp1, 's1 keeps the custom ID').toBe(customId);
    putChild('s1', { sp: sp1, trail: [...(s1.trail ?? []), 'Approved'] });

    expect(await subStatus(a.page, s2.href!)).toBe('Waiting for review');
    const f = approveForm(a.page);
    await f.locator('[name="consentVerified"]').check();
    const cap = await captureAction(a.page, s2.href!, () => f.getByRole('button', { name: 'Approve', exact: true }).click());
    const out: string[] = [];
    const lower = customId.toLowerCase();
    for (const [label, id] of [['duplicate', customId], ['bad format', 'bad id!'], ['200 chars', `SP-${'Q'.repeat(197)}`], ['33 chars', `SP-${'Q'.repeat(30)}`]] as const) {
      const res = await replay(a.ctx.request, setField(cap, 'publicSponsorshipId', id));
      const status = await subStatus(a.page, s2.href!);
      out.push(`${label} → HTTP ${res.status()}, "${actionError(await res.text())}", s2 ${status}`);
      expect(status, `${label} public ID accepted`).toBe('Waiting for review');
    }
    save({ dupProbe: out[0] });
    // IDs are stored case-sensitively (exploration: "sp-qa12ab" accepted). A twin differing only by case would let two
    // children share an ID on paper; probed on s5 (approved with a generated ID later, TC-OP-05-029, if refused here).
    const s5 = need('s5', 'href');
    if (!s5.sp) {
      expect(await subStatus(a.page, s5.href!)).toBe('Waiting for review');
      await approveForm(a.page).locator('[name="consentVerified"]').check();
      const cap5 = await captureAction(a.page, s5.href!, () => approveForm(a.page).getByRole('button', { name: 'Approve', exact: true }).click());
      const res = await replay(a.ctx.request, setField(cap5, 'publicSponsorshipId', lower));
      const status = await subStatus(a.page, s5.href!);
      out.push(`duplicate in lower case "${lower}" (on s5) → HTTP ${res.status()}, "${actionError(await res.text())}", s5 ${status}`);
      if (status === 'Approved') putChild('s5', { sp: await approvedId(a.page) });
      expect.soft(status, `"${lower}" accepted next to "${customId}" (IDs differ only by case)`).toBe('Waiting for review');
    }
    evidence(out.join(' | '));
    await a.ctx.close();
  });

  test(...tc('TC-OP-05-010', 's1 (custom ID): 404 and unlisted while pending; public with public fields only after approval'), async ({ browser, request }) => {
    const c = need('s1', 'sp');
    expect(load().preApproveHidden, 'hidden before approval (checked in TC-AP-06-017 just before approving)').toBe(true);
    const now = await publicState(request, c.sp!);
    expect(now.page, 'profile page after approval').toBe(200);
    expect(now.listed, 'listed after approval').toBe(true);
    const page = await browser.newPage({ storageState: { cookies: [], origins: [] }, baseURL: env.BASE_URL });
    await page.goto(`/sponsor-a-child/${c.sp}`);
    const t = squash(await page.locator('main').innerText());
    expect(t).toContain(`${story('s1')} Signed consent uploaded.`);
    expect(t).toMatch(/Age 9/);
    expect(t).toMatch(/Program Education/);
    for (const secret of [PRIVATE_NAME, PRIVATE_GUARDIAN]) expect(t).not.toContain(secret);
    await page.close();
  });

  test(...tc('TC-AP-06-012', 's2: unticked consent blocked; ticked with empty ID → SP-xxxxxxxx, consent verified, public, audited'), async ({ browser, request }) => {
    const c = need('s2', 'href');
    const a = await admin(browser);
    expect(await subStatus(a.page, c.href!)).toBe('Waiting for review');
    const f = approveForm(a.page);
    await f.locator('[name="publicSponsorshipId"]').fill('');
    await f.getByRole('button', { name: 'Approve', exact: true }).click();
    const msg = await f.locator('[name="consentVerified"]').evaluate((e: HTMLInputElement) => e.validationMessage);
    expect(msg, 'browser blocks Approve without the consent box').not.toBe('');
    expect(await subStatus(a.page, c.href!)).toBe('Waiting for review');
    const sp = await approve(a.page, c.href!);
    expect(sp, 'generated ID').toMatch(/^SP-[0-9A-F]{8}$/);
    putChild('s2', { sp });
    const b = await beneficiaryOf(a.page, 's2');
    expect(b.row, 'consent verified on the beneficiary').toMatch(/Approved Verified/);
    const audit = await auditFor(a.page, c.href!.split('/').pop()!);
    evidence(`${sp} ${b.bn}; audit: ${audit[0] ?? '-'}`);
    expect(audit.some(r => r.includes('Child profile approved (beneficiary created)'))).toBe(true);
    await a.ctx.close();
    await expect.poll(async () => (await publicState(request, sp)).listed, { timeout: 6 * 60_000, intervals: [15_000] }).toBe(true);
  });

  test(...tc('TC-OP-05-025', 'results of TC-AP-06-017 / 012: s1 custom ID kept, s2 generated, duplicate refused'), async ({ browser }) => {
    const s1 = need('s1', 'sp', 'href'); const s2 = need('s2', 'sp', 'href');
    const a = await admin(browser);
    await subStatus(a.page, s1.href!); expect(await approvedId(a.page)).toBe(load().customId);
    await subStatus(a.page, s2.href!); expect(await approvedId(a.page)).toMatch(/^SP-[0-9A-F]{8}$/);
    evidence(`s1 ${s1.sp}, s2 ${s2.sp}; ${load().dupProbe}`);
    expect(load().dupProbe ?? '', 'duplicate refused').toMatch(/s2 Waiting for review$/);
    await a.ctx.close();
  });

  test(...tc('TC-OP-05-024', 's1 / s2: BN rows with the same SP, Approved, Verified, institution QA Test Organization'), async ({ browser }) => {
    need('s1', 'sp'); need('s2', 'sp');
    const a = await admin(browser);
    for (const k of ['s1', 's2'] as Key[]) {
      const b = await beneficiaryOf(a.page, k);
      evidence(`${k}: ${b.row}`);
      expect(b.row).toMatch(new RegExp(`^BN-[0-9A-F]{8} ${child(k).sp} Bangladesh ${CHILDREN[k].program} \\S+ Approved Verified QA Test Organization$`));
    }
    await a.ctx.close();
  });

  test(...tc('TC-AP-06-019', 's1: private name / guardian / DOB only on the beneficiary record; absent from public HTML, RSC, JSON-LD, audit'), async ({ browser, request }) => {
    const c = need('s1', 'sp', 'bnHref', 'href');
    const secrets = [PRIVATE_NAME, PRIVATE_GUARDIAN, PRIVATE_DOB];
    const leaks: string[] = [];
    for (const url of [`/sponsor-a-child/${c.sp}`, '/sponsor-a-child']) {
      const html = await (await request.get(url, { timeout: 60_000 })).text();
      const rsc = await (await request.get(url, { headers: { RSC: '1' }, timeout: 60_000 })).text();
      const ld = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
      for (const s of secrets) {
        if (html.includes(s)) leaks.push(`${s} in ${url} HTML`);
        if (rsc.includes(s)) leaks.push(`${s} in ${url} RSC`);
        if (ld.includes(s)) leaks.push(`${s} in ${url} JSON-LD`);
      }
    }
    const a = await admin(browser);
    await a.page.goto(c.bnHref!); await settle(a.page);
    const record = squash(await a.page.locator('main').innerText());
    expect(record, 'moved to the beneficiary private record').toContain(PRIVATE_NAME);
    expect.soft(record).toContain(PRIVATE_GUARDIAN);
    await a.page.goto(c.href!); await settle(a.page);
    const sub = squash(await a.page.locator('main').innerText());
    expect.soft(sub).toContain("Moved to the beneficiary's private identity record on approval.");
    if (sub.includes(PRIVATE_NAME)) leaks.push('private name still on the approved submission');
    const audit = new AuditTrailPage(a.page); await audit.open();
    const auditText = (await audit.rows().allInnerTexts()).slice(0, 40).join(' ');
    for (const s of secrets) if (auditText.includes(s)) leaks.push(`${s} in audit text`);
    await a.ctx.close();
    evidence(`leaks: ${leaks.join('; ') || 'none'} (donor /portal/sponsorships half blocked: QA donor unverified)`);
    expect(leaks).toEqual([]);
  });

  test(...tc('TC-BS-03-007', 's1 and s2 cards on /sponsor-a-child with their public IDs, "Awaiting Sponsorship"'), async ({ page }) => {
    const ids = [need('s1', 'sp').sp!, need('s2', 'sp').sp!];
    await page.goto('/sponsor-a-child');
    for (const sp of ids) {
      const card = page.locator('main :is(article, li, div)').filter({ hasText: sp }).filter({ has: page.getByRole('link', { name: /view profile/i }) }).last();
      await expect(card, `${sp} card`).toBeVisible();
      await expect(card).toContainText(/Awaiting Sponsorship/i);
      expect(await card.innerText()).not.toMatch(FORBIDDEN);
    }
  });

  test(...tc('TC-BS-03-019', 's2: org uploaded a JPEG with GPS EXIF; the public photo carries no EXIF/GPS'), async ({ request }) => {
    const c = need('s2', 'sp');
    const res = await request.get(`/sponsor-a-child/${c.sp}/photo`);
    expect(res.status(), 'public photo served').toBe(200);
    const bytes = await res.body();
    const type = res.headers()['content-type'] ?? '';
    evidence(`public photo: ${type}, ${bytes.length} bytes, Exif header ${bytes.includes(Buffer.from('Exif\0\0', 'latin1'))}`);
    expect(type).toMatch(/^image\//);
    expect(bytes.includes(Buffer.from('Exif\0\0', 'latin1')), 'EXIF segment kept').toBe(false);
    expect(bytes.includes(Buffer.from([0x25, 0x88])) && bytes.includes(Buffer.from('N\0\0\0', 'latin1')), 'GPS IFD kept').toBe(false);
  });

  test(...tc('TC-AP-06-023', 's1 approved: no Approve/Return controls; captured Approve and Return replayed; no second beneficiary'), async ({ browser, request }) => {
    const c = need('s1', 'href', 'sp');
    const st = load();
    failIf(!st.approveCap || !st.returnCap, 'needs the captures from TC-AP-06-013 / 018');
    const a = await admin(browser);
    expect(await subStatus(a.page, c.href!)).toBe('Approved');
    expect(await approveForm(a.page).count(), 'Approve form').toBe(0);
    expect(await returnForm(a.page).count(), 'Return form').toBe(0);
    const rowsBefore = (await beneficiaryRows(a.page)).length;
    const out: string[] = [];
    for (const [label, cap] of [['Approve', de(st.approveCap!)], ['Approve with a new ID', setField(de(st.approveCap!), 'publicSponsorshipId', `SP-QB${STAMP.slice(-8)}`)], ['Return', de(st.returnCap!)]] as const) {
      const res = await replay(a.ctx.request, cap);
      const status = await subStatus(a.page, c.href!);
      out.push(`${label} → HTTP ${res.status()}, "${actionError(await res.text())}", now ${status} ${await approvedId(a.page)}`);
      expect(status, `${label} replay changed the approved submission`).toBe('Approved');
      expect(await approvedId(a.page)).toBe(c.sp);
    }
    evidence(out.join(' | '));
    const rows = await beneficiaryRows(a.page);
    expect(rows.length, 'second beneficiary created').toBe(rowsBefore);
    expect(rows.filter(r => r.text.split(' ').includes(c.sp!)).length).toBe(1);
    await a.ctx.close();
    expect((await publicState(request, `SP-QB${STAMP.slice(-8)}`)).page).toBe(404);
  });

  test(...tc('TC-OP-15-004', 's1 trail pending → returned → pending → approved; reason seen by the org; public only after approval'), async ({ browser }) => {
    const c = need('s1', 'sp', 'sub');
    const st = load();
    evidence(`trail: ${(c.trail ?? []).join(' → ')}`);
    expect(c.trail).toEqual(['Waiting for review', 'Returned', 'Waiting for review', 'Approved']);
    expect(st.reasonSeenByOrg, 'org saw the reason').toBe(true);
    expect(st.preApproveHidden, 'not public before approval').toBe(true);
    const page = await orgPage(browser, 'A');
    const stage = await orgStage(page, c.sub!);
    evidence(`org row: "${stage}"`);
    expect(stage).toMatch(new RegExp(`${c.sp}.*Approved`));
    await page.context().close();
  });

  test(...tc('TC-OP-05-029', 's3/s4/s5 approved (Orphan, Food, Housing) next to s1 Education and s2 Healthcare: each beneficiary keeps its program; matching funds exist'), async ({ browser, request }) => {
    for (const k of ['s1', 's2'] as Key[]) need(k, 'sp');
    const a = await admin(browser);
    for (const k of ['s3', 's4', 's5'] as Key[]) {
      const c = need(k, 'href');
      if (!c.sp) putChild(k, { sp: await approve(a.page, c.href!) });
    }
    await a.page.goto('/admin/funds'); await settle(a.page);
    const funds = squash(await a.page.locator('main').innerText());
    const out: string[] = [];
    for (const k of ['s1', 's2', 's3', 's4', 's5'] as Key[]) {
      const b = await beneficiaryOf(a.page, k);
      out.push(`${CHILDREN[k].program} → ${b.bn} ${child(k).sp} (fund "${CHILDREN[k].fund}")`);
      expect.soft(b.row, `${k} program`).toContain(` Bangladesh ${CHILDREN[k].program} `);
      expect.soft(funds, `fund for ${CHILDREN[k].program}`).toContain(CHILDREN[k].fund);
      const page = await request.get(`/sponsor-a-child/${child(k).sp}`);
      expect.soft(squash(await page.text()), `${k} public program`).toContain(CHILDREN[k].program.replace('&', '&amp;'));
    }
    evidence(out.join(' | '));
    await a.ctx.close();
  });

  test(...tc('TC-AP-06-021', 's6: Super Admin Approve and qa_compliance Return replayed at the same moment'), async ({ browser }) => {
    const c = need('s6', 'href');
    const a = await admin(browser);
    expect(await subStatus(a.page, c.href!)).toBe('Waiting for review');
    await approveForm(a.page).locator('[name="consentVerified"]').check();
    const approveCap = await captureAction(a.page, c.href!, () => approveForm(a.page).getByRole('button', { name: 'Approve', exact: true }).click());
    const q = await adminSession(browser, env.get('QA_ROLE_COMPLIANCE_USER'), env.QA_ROLE_PASSWORD);
    const qp = q.admin.page;
    await qp.goto(c.href!); await settle(qp);
    await returnForm(qp).locator('textarea[name="reason"]').fill(`QA race return ${MARK}`);
    const returnCap = await captureAction(qp, c.href!, () => returnForm(qp).getByRole('button', { name: 'Return with reason' }).click());
    const rowsBefore = (await beneficiaryRows(a.page)).length;
    const [ra, rq] = await Promise.all([replay(a.ctx.request, approveCap), replay(q.context.request, returnCap)]);
    const [ba, bq] = [await ra.text(), await rq.text()];
    const status = await subStatus(a.page, c.href!);
    const sp = status === 'Approved' ? await approvedId(a.page) : '';
    if (sp) putChild('s6', { sp });
    const rows = await beneficiaryRows(a.page);
    evidence(`approve → HTTP ${ra.status()} "${actionError(ba)}"; return → HTTP ${rq.status()} "${actionError(bq)}"; final ${status} ${sp}; beneficiaries ${rowsBefore} → ${rows.length}`);
    await q.context.close();
    expect([ra.status(), rq.status()].every(s => s < 500), 'no server error').toBe(true);
    expect(['Approved', 'Returned']).toContain(status);
    expect(rows.length - rowsBefore, 'beneficiaries created').toBe(status === 'Approved' ? 1 : 0);
    if (sp) expect(rows.filter(r => r.text.split(' ').includes(sp)).length, 'duplicate SP').toBe(1);
    expect.soft(!!(actionError(status === 'Approved' ? bq : ba)), 'the losing reviewer is told the status changed').toBe(true);
    await a.ctx.close();
  });

  test(...tc('TC-BS-03-010', 's2 gets an active "sponsored" sponsorship (QA donor): dropped from /sponsor-a-child; sponsorship then set inactive'), async ({ browser, request }) => {
    const c = need('s2', 'sp');
    const a = await admin(browser);
    const bn = c.bn ?? (await beneficiaryOf(a.page, 's2')).bn;
    expect((await publicState(request, c.sp!)).listed, 'listed before').toBe(true);
    await new AdminPage(a.page, '/admin/sponsorships/new').open(); await settle(a.page);
    const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Create sponsorship' }) });
    const label = (await f.locator('[name="beneficiaryId"] option').allInnerTexts()).find(o => o.includes(bn));
    expect(label, `${bn} offered`).toBeTruthy();
    expect(label!).not.toMatch(FORBIDDEN);
    await f.locator('[name="beneficiaryId"]').selectOption({ label: label!.trim() });
    await f.locator('[name="donorLookup"]').fill(env.DONOR_EMAIL);
    await f.locator('[name="monthlyAmount"]').fill('30');
    await f.locator('[name="frequency"]').selectOption('monthly');
    await f.locator('[name="status"]').selectOption('awaiting'); // created as awaiting (the proven path), then edited
    await f.locator('[name="consentStatus"]').selectOption('verified');
    await f.locator('[name="startDate"]').fill(new Date().toISOString().slice(0, 10));
    await f.locator('[name="approvalStage"]').fill(`QA ${MARK} s2 sponsored probe`);
    await clickAndSave(a.page, f.getByRole('button', { name: 'Create sponsorship' }));
    const createMsg = squash(await a.page.locator('main [role="alert"], main .text-destructive, main [aria-live]').allInnerTexts().then(t => t.join(' ')).catch(() => ''));
    // The new row can take a few seconds to appear in the list.
    await expect.poll(async () => { await a.page.goto('/admin/sponsorships'); await settle(a.page); return a.page.locator('main tr', { hasText: c.sp! }).filter({ hasText: /Awaiting/ }).count(); },
      { timeout: 60_000, intervals: [5000] }).toBeGreaterThan(0).catch(() => undefined);
    // An approved beneficiary's sponsorship is listed under "Active & awaiting sponsorship" by its SP-… only
    // (Public ID | Institution | Status | Monthly | Sponsor | Funds received); "Needs review" rows show SP/SPS + BN.
    const rowLoc = a.page.locator('main tr', { hasText: c.sp! }).filter({ hasText: /Awaiting/ }).first();
    let sponHref: string | null = null;
    const row = squash(await rowLoc.innerText().catch(() => ''));
    evidence(`sponsorship row: "${row}"${createMsg ? `; create message "${createMsg}"` : ''}`);
    expect(row, `sponsorship created (${createMsg})`).toMatch(new RegExp(`^${c.sp} QA Test Organization Awaiting \\$30\\.00`));
    sponHref = await rowLoc.locator('a[href^="/admin/sponsorships/"]').first().getAttribute('href');
    await a.page.goto(sponHref!); await settle(a.page);
    save({ sps: squash(await a.page.locator('main').innerText()).match(/SPS-[0-9A-F]{8}/)?.[0] });
    await a.page.goto(`${sponHref}?edit=1`); await settle(a.page);
    const ef = a.page.locator('main form', { has: a.page.locator('[name="status"]') });
    await ef.locator('[name="status"]').selectOption('sponsored');
    await clickAndSave(a.page, ef.locator('button[type="submit"]').last());
    expect(squash(await a.page.locator('main').innerText())).toMatch(/Status Sponsored/i);
    let gone: { page: number; listed: boolean } | null = null;
    try {
      await expect.poll(async () => (await publicState(request, c.sp!)).listed, { timeout: 6 * 60_000, intervals: [15_000] }).toBe(false);
      gone = await publicState(request, c.sp!);
      evidence(`fully sponsored: listed ${gone.listed}, profile page HTTP ${gone.page}`);
    } finally {
      // Edited directly: deactivateProbeSponsorships() reads the Status in the last cell, which "Active" rows don't have.
      await a.page.goto(`${sponHref}?edit=1`); await settle(a.page);
      await ef.locator('[name="status"]').selectOption('inactive');
      await clickAndSave(a.page, ef.locator('button[type="submit"]').last());
      const shown = squash(await a.page.locator('main').innerText()).match(/Status (\w+)/)?.[1];
      evidence(`sponsorship ${load().sps} now ${shown}; afterwards listed ${(await publicState(request, c.sp!)).listed}`);
      await a.ctx.close();
    }
  });

  test(...tc('TC-AP-18-012', 's1 beneficiary (approved via the submission; doc creates one by hand): consent missing → hidden, verified → shown'), async ({ browser, request }) => {
    const c = need('s1', 'sp', 'bnHref');
    const a = await admin(browser);
    try {
      await setBeneficiary(a.page, c.bnHref!, { consentStatus: 'missing' });
      await expect.poll(async () => { const s = await publicState(request, c.sp!); return s.listed || s.page === 200; }, { timeout: 6 * 60_000, intervals: [10_000] }).toBe(false);
      await setBeneficiary(a.page, c.bnHref!, { consentStatus: 'verified' });
      await expect.poll(async () => (await publicState(request, c.sp!)).listed, { timeout: 6 * 60_000, intervals: [10_000] }).toBe(true);
      const html = await (await request.get(`/sponsor-a-child/${c.sp}`)).text();
      expect(html).not.toContain(PRIVATE_NAME);
    } finally {
      await a.ctx.close();
    }
  });

  test(...tc('TC-BS-03-009', 's1 beneficiary set to approval pending, then consent uploaded: hidden each time; restored'), async ({ browser, request }) => {
    const c = need('s1', 'sp', 'bnHref');
    const a = await admin(browser);
    const out: string[] = [];
    try {
      for (const [label, v] of [['approval pending', { approvalStatus: 'pending', consentStatus: 'verified' }], ['consent uploaded', { approvalStatus: 'approved', consentStatus: 'uploaded' }]] as const) {
        await setBeneficiary(a.page, c.bnHref!, v);
        const t0 = Date.now();
        await expect.poll(async () => { const s = await publicState(request, c.sp!); return s.listed || s.page === 200; }, { timeout: 6 * 60_000, intervals: [10_000], message: `${label}: still public` }).toBe(false);
        out.push(`${label}: hidden after ${Math.round((Date.now() - t0) / 1000)}s`);
      }
    } finally {
      await setBeneficiary(a.page, c.bnHref!, { approvalStatus: 'approved', consentStatus: 'verified' });
      await a.ctx.close();
    }
    evidence(out.join('; '));
    await expect.poll(async () => (await publicState(request, c.sp!)).listed, { timeout: 6 * 60_000, intervals: [10_000] }).toBe(true);
  });

  test(...tc('TC-BS-03-020', 's1 retired (approval revoked): page and /photo polled with and without ?v= until 404; must be ≤ 5 min (O15)'), async ({ browser, request }) => {
    test.setTimeout(10 * 60_000);
    const c = need('s1', 'sp', 'bnHref');
    const before = await publicState(request, c.sp!);
    save({ s1PhotoServed: before.photo === 200 });
    evidence(`before: page ${before.page}, photo ${before.photo}, listed ${before.listed}`);
    const a = await admin(browser);
    await retire(a.page, c.bnHref!);
    const since = Date.now();
    save({ s1RetiredAt: since });
    await a.ctx.close();
    const r = await pollGone(request, c.sp!, since);
    evidence(`first 404/unlisted (s): ${JSON.stringify(r.firstGone)}; ${r.log.slice(0, 6).join(' / ')}${r.log.length > 6 ? ` … ${r.log.at(-1)}` : ''}`);
    for (const [k, v] of Object.entries(r.firstGone)) expect.soft(v, `${k} still served`).not.toBeNull();
    for (const [k, v] of Object.entries(r.firstGone)) if (v !== null) expect.soft(v, `${k} took over 5 minutes`).toBeLessThanOrEqual(300);
  });

  test(...tc('TC-OP-05-021', 'every child of this run retired; s1 re-checked 5 minutes after its retirement (24 h check is manual)'), async ({ browser, request }) => {
    test.setTimeout(12 * 60_000);
    const a = await admin(browser);
    const s = load();
    const bns: string[] = [];
    for (const k of KEYS) {
      const c = s.children[k];
      if (!c?.sp) continue;
      const b = c.bnHref ? { href: c.bnHref, bn: c.bn! } : await beneficiaryOf(a.page, k);
      bns.push(b.bn);
      if (k !== 's1') await retire(a.page, b.href);
    }
    await deactivateProbeSponsorships(a.page, bns.filter(Boolean)); // after retiring: rows are back under "Needs review" (BN shown)
    const rows = await beneficiaryRows(a.page);
    const states = KEYS.filter(k => s.children[k]?.sp).map(k => `${k}: ${rows.find(r => r.text.split(' ').includes(s.children[k]!.sp!))?.text ?? `${s.children[k]!.sp} ?`}`);
    evidence(states.join(' | '));
    await a.ctx.close();
    for (const k of KEYS) {
      const sp = s.children[k]?.sp; if (!sp) continue;
      await expect.poll(async () => { const p = await publicState(request, sp); return p.page === 404 && !p.listed; }, { timeout: 6 * 60_000, intervals: [15_000], message: `${k} ${sp} still public` }).toBe(true);
    }
    failIf(!s.s1RetiredAt, 's1 was not retired by TC-BS-03-020');
    const wait = s.s1RetiredAt! + 5 * 60_000 + 5_000 - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    const after = await publicState(request, child('s1').sp!); const bust = await publicState(request, child('s1').sp!, true);
    evidence(`s1 at retire + ${Math.round((Date.now() - s.s1RetiredAt!) / 1000)}s: page ${after.page}/${bust.page}, photo ${after.photo}/${bust.photo} (served before retire: ${s.s1PhotoServed}), listed ${after.listed}/${bust.listed}`);
    expect([after.page, bust.page, after.photo, bust.photo]).toEqual([404, 404, 404, 404]);
    expect(after.listed || bust.listed).toBe(false);
  });
});

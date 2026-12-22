import { devices, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE, ORG_B_STATE } from '../../src/config/paths';
import { orgPage } from '../../src/support/sessions';
import { OrgChildrenPage, OrgLoginPage, OrgProfilePage, OrgRegisterPage, OrgUpdatesPage } from '../../src/pages/org/OrgPages';
import { AdminPage, declineProbeProfileChange, PROBE_PROFILE_CHANGE, RecipientDetailPage, RecipientsPage } from '../../src/pages/admin/AdminPages';
import { fakeJpg, pdf, xssSvg } from '../../src/data/files';
import { captureAction, replay, setField, type CapturedAction } from '../../src/utils/multipart';
import { failIf } from '../../src/utils/blocked';

/**
 * WEEKLY extra org cases. Same rules as the other org-write specs: marker [weekly-<stamp>], never approve a child,
 * global teardown un-queues what is left. Registrations made here are closed inside the test.
 */
test.describe.configure({ mode: 'default', timeout: 180_000 });

const STAMP = (process.env.QA_RUN_ID || 'local').replace(/\D/g, '').slice(0, 12);
const MARK = `[weekly-${STAMP}]`;
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });
const fresh = { storageState: { cookies: [], origins: [] } };

async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE }); return { ctx, page: await ctx.newPage() };
}
async function pendingReview(page: Page): Promise<number> {
  await page.goto('/organization');
  return Number(((await page.locator('main').innerText()).replace(/\s+/g, ' ').match(/Pending review (\d+)/) || [])[1]);
}
/** Captures (and aborts) a valid registration from a signed-out context. */
async function captureRegister(browser: Browser, email: string, legalName: string, contact: string): Promise<{ cap: CapturedAction; ctx: BrowserContext }> {
  const ctx = await browser.newContext(fresh); const page = await ctx.newPage();
  const r = new OrgRegisterPage(page); await r.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await r.fill({ legalName, contact, email, password: `QaExtra#${STAMP}` });
  return { cap: await captureAction(page, '/organization/register', () => r.submit.click()), ctx };
}
/** Finds a just-registered org by a marker in its row; closes it (Pending → Closed). Returns its RO id, if any. */
async function closeIfCreated(browser: Browser, rowMarker: string): Promise<string | undefined> {
  const a = await admin(browser);
  const r = new RecipientsPage(a.page); await r.open();
  // The marker may be the contact name, which is in the row but not in the link text (the link is the legal name).
  const link = a.page.locator('main tbody tr', { hasText: rowMarker }).first().locator('a[href^="/admin/recipients/"]').first();
  let ro: string | undefined;
  if (await link.count()) {
    const d = new RecipientDetailPage(a.page, (await link.getAttribute('href'))!); await d.open();
    ro = (await d.bodyText()).match(/RO-[0-9A-F]{8}/)?.[0];
    if ((await d.statusOptions()).includes('Closed')) await d.changeStatus('Closed', `QA weekly extra registration closed ${STAMP}`);
  }
  await a.ctx.close();
  return ro;
}

test.describe('OP-01 Registration edge cases (each creates at most one org, closed at once)', () => {
  test(...tc('TC-OP-01-019', '10,000-char legal name and 5,000-char phone replayed on a real registration'), async ({ browser }) => {
    const marker = `QA Len ${STAMP}`;
    const { cap, ctx } = await captureRegister(browser, env.ORG_EMAIL.replace(/\+[^@]*@/, `+len${STAMP}@`), marker, `QA Len Contact ${STAMP}`);
    const res = await replay(ctx.request, setField(setField(cap, 'legalNameEnglish', `${marker} ${'Q'.repeat(10_000)}`), 'phone', '1'.repeat(5_000)));
    const body = await res.text();
    evidence(`replay → HTTP ${res.status()}`);
    expect(res.status(), 'no 500').toBeLessThan(500);
    expect(body, 'no stack trace').not.toMatch(/at \w+ \(|node_modules|\.js:\d+:\d+/);
    await ctx.close();
    const ro = await closeIfCreated(browser, marker);
    evidence(ro ? `org ${ro} WAS created (closed again); check that the stored name is truncated to the 255 limit` : 'no org created (rejected server-side)');
    if (ro) {
      const a = await admin(browser);
      await new AdminPage(a.page, '/admin/recipients').open();
      const name = await a.page.locator('main a[href^="/admin/recipients/"]', { hasText: marker }).first().innerText().catch(() => '');
      expect(name.length, 'stored legal name within the 255-char limit').toBeLessThanOrEqual(255);
      await a.ctx.close();
    }
  });

  test(...tc('TC-OP-01-027', 'QA donor\'s email (admin-email half alternates manually); donor password never opens the org portal'), async ({ browser }) => {
    const contact = `QA Dup ${STAMP}`;
    const { cap, ctx } = await captureRegister(browser, env.DONOR_EMAIL, env.ORG_LEGAL_NAME, contact); // same legal name as Org A: TC-OP-01-028
    const res = await replay(ctx.request, cap);
    evidence(`register with the donor email → HTTP ${res.status()}`);
    await ctx.close();
    const login = await browser.newContext(fresh); const p = await login.newPage();
    const l = new OrgLoginPage(p); await l.open();
    await p.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await l.signIn(env.DONOR_EMAIL, env.get('DONOR_PASSWORD'));
    const donorPwWorks = await p.waitForURL(u => !u.pathname.startsWith('/organization/login'), { timeout: 10_000 }).then(() => true, () => false);
    await login.close();
    const ro = await closeIfCreated(browser, contact);
    evidence(ro ? `separate org identity ${ro} created for the donor email (closed again)` : 'registration with the donor email rejected');
    expect(donorPwWorks, 'the donor password signs in to the org portal').toBe(false);
  });

  test(...tc('TC-OP-01-028', 'Org C registers with Org A\'s legal name and its own +alias email; admin lists both with distinct RO IDs; Org C is closed again'), async ({ browser }) => {
    const contact = `QA SameName ${STAMP}`;
    const { cap, ctx } = await captureRegister(browser, env.ORG_EMAIL.replace(/\+[^@]*@/, `+same${STAMP}@`), env.ORG_LEGAL_NAME, contact);
    const res = await replay(ctx.request, cap);
    const said = ((await res.text()).match(/(already|exists|taken|duplicate|too many)[^"<]{0,80}/i) || [''])[0];
    await ctx.close();
    const a = await admin(browser);
    let roC: string | undefined;
    try {
      const r = new RecipientsPage(a.page); await r.open();
      const named = a.page.locator('main tbody tr').filter({ hasText: env.ORG_LEGAL_NAME }).filter({ hasNotText: 'Organization B' });
      const orgC = named.filter({ hasText: contact });
      const ro = async (row: import('@playwright/test').Locator) => {
        const href = await row.first().locator('a[href^="/admin/recipients/"]').first().getAttribute('href');
        const d = new RecipientDetailPage(a.page, href!); await d.open();
        return (await d.bodyText()).match(/RO-[0-9A-F]{8}/)?.[0];
      };
      const nC = await orgC.count(), nAll = await named.count();
      evidence(`register → HTTP ${res.status()}${said ? ` "${said}"` : ''}; open orgs named like Org A: ${nAll}; Org C rows: ${nC}`);
      expect(nC, 'Org C registered with Org A\'s legal name (legal names are not unique)').toBe(1);
      roC = await ro(orgC);
      await r.open();
      const roA = await ro(named.filter({ hasText: env.get('ORG_CONTACT_NAME') }));
      evidence(`Org A ${roA}, Org C ${roC}`);
      expect(roC, 'Org C has its own RO ID').toMatch(/^RO-[0-9A-F]{8}$/);
      expect(roC, 'distinct RO IDs, so Compliance can tell the two apart').not.toBe(roA);
    } finally {
      await a.ctx.close();
      await closeIfCreated(browser, contact);
    }
  });
});

test.describe('OP-05 / OP-06 Children and updates (Org A)', () => {
  test(...tc('TC-OP-05-020', 'identical profile submitted twice'), async ({ browser }) => {
    const page = await (await orgPage(browser, 'A'));
    const before = await pendingReview(page);
    for (let i = 0; i < 2; i++) {
      const c = new OrgChildrenPage(page); await c.open();
      await c.fillValid({ consent: pdf('QA consent') }, `QA TEST PROFILE ${MARK} same-child automated weekly check.`);
      const refs = async () => (await page.locator('main table tbody').first().innerText()).match(/SUB-[0-9A-F]{8}/g) ?? []; const n = new Set(await refs()); // the list stops at 200 rows, so no row count
      await c.submitForReview.click();
      await expect.poll(async () => { await page.reload(); return (await refs()).some(x => !n.has(x)); }, { message: 'a new SUB reference in the child list', timeout: 60_000, intervals: [3000] }).toBe(true);
    }
    const after = await pendingReview(page);
    evidence(`pending review ${before} → ${after}`);
    expect(after, 'no silent merge: both submissions kept').toBe(before + 2);
    await page.context().close();
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/beneficiaries/submissions').open();
    evidence(`duplicate flag shown to reviewers: ${/duplicate|possible match|already submitted/i.test(await a.page.locator('main').innerText()) ? 'yes' : 'no (verify with product owner)'}`);
    await a.ctx.close();
  });

  test(...tc('TC-OP-05-023', 'session cookie deleted while the form is filled'), async ({ browser }) => {
    const page = await orgPage(browser, 'A'); const ctx = page.context();
    const before = await pendingReview(page);
    const c = new OrgChildrenPage(page); await c.open();
    await c.fillValid({ consent: pdf('QA consent') }, `QA TEST PROFILE ${MARK} expired-session automated weekly check.`);
    await ctx.clearCookies();
    await c.submitForReview.click();
    await page.waitForTimeout(4000);
    const shown = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    evidence(`after submit with no session: ${new URL(page.url()).pathname} · ${shown.match(/[^.]*(sign in|session|expired)[^.]*\./i)?.[0] || '(no message)'}`);
    expect(shown, 'no crash page').not.toMatch(/application error|internal server error/i);
    await ctx.close();
    const again = await (await orgPage(browser, 'A'));
    expect(await pendingReview(again), 'record created without a session').toBe(before);
    await again.context().close();
  });

  test(...tc('TC-OP-06-009', 'invalid photo/supporting files on a real update (valid half: TC-OP-06-001)'), async ({ browser }) => {
    const page = await (await orgPage(browser, 'A'));
    const u = new OrgUpdatesPage(page); await u.open();
    const form = page.locator('main form', { has: page.getByRole('button', { name: 'Submit update' }) });
    for (const [field, f] of [['photo', xssSvg(`weekly-${STAMP}-xss.svg`)], ['supporting', fakeJpg(`weekly-${STAMP}-evil.jpg`)]] as const) {
      await u.open();
      await form.locator('select[name="beneficiaryId"]').selectOption({ index: 1 });
      await form.locator('select[name="quarter"]').selectOption({ index: 0 });
      await form.locator('textarea[name="progress"]').fill(`QA TEST update ${MARK} bad-${field} probe (must be refused).`);
      await form.locator(`input[name="${field}"]`).setInputFiles(f);
      await form.getByRole('button', { name: 'Submit update' }).click();
      await page.waitForTimeout(3000);
      evidence(`${f.name}: ${((await u.main.innerText()).match(/[^.]*(not allowed|invalid|type|must be|only|too large)[^.]*\./i) || ['(no message)'])[0]}`);
    }
    await u.open();
    expect(await u.main.innerText(), 'update with a malicious attachment stored').not.toMatch(new RegExp(`${MARK.replace(/[[\]]/g, '\\$&')} bad-`));
    await page.context().close();
  });

  test(...tc('TC-OP-06-012', 'Org A\'s newest update (UUID from the admin review list, SP reference) requested by Org B in every URL shape the portal could use; nothing of it shown'), async ({ browser }) => {
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/beneficiaries/updates').open();
    const row = a.page.locator('main tbody tr', { has: a.page.locator('a[href^="/admin/beneficiaries/updates/"]') }).filter({ hasText: env.ORG_LEGAL_NAME }).filter({ hasNotText: 'Organization B' }).first();
    failIf(!(await row.count()), 'Blocked: Org A has no program update (TC-OP-06-001 creates one)');
    const href = (await row.locator('a[href^="/admin/beneficiaries/updates/"]').first().getAttribute('href'))!;
    const uuid = href.split('/').pop()!;
    const sp = ((await row.innerText()).match(/SP-[0-9A-F]{8}/) || [''])[0];
    await a.page.goto(href); await a.page.waitForLoadState('load');
    const snippet = ((await a.page.locator('main').innerText()).match(/QA TEST update[^\n]{0,40}/) || [''])[0].trim();
    await a.ctx.close();
    const b = await orgPage(browser, 'B');
    const out: string[] = [];
    try {
      const probes = [`/organization/updates/${uuid}`, `/organization/updates?id=${uuid}`, `/organization/updates?update=${uuid}`,
        `/organization/updates/${sp}`, `/organization/updates?beneficiary=${sp}`, `/organization/children/${uuid}`];
      for (const p of probes) {
        const r = await b.goto(p); await b.waitForLoadState('load');
        // Visible text only: Next.js echoes the requested path into its RSC payload, which is not a leak.
        const visible = await b.locator('body').innerText();
        const leaked = (!!sp && visible.includes(sp)) || (!!snippet && visible.includes(snippet));
        out.push(`${p.replace(uuid, '<uuid>')} → ${r?.status()}${leaked ? ' LEAK' : ''}`);
        expect(leaked, `${p}: Org A's update shown to Org B`).toBe(false);
      }
    } finally { evidence(`Org A update ${sp} (${snippet ? 'text known' : 'no text'}); ${out.join('; ')}`); await b.context().close(); }
  });
});

test.describe('OP-10 / OP-14 Profile and phone uploads', () => {
  test(...tc('TC-OP-10-006', 'Org A proposes a new contact email; sign-in email must not change'), async ({ browser }) => {
    // The profile is read-only while an earlier run's QA change waits for staff: decline that one first.
    const pre = await admin(browser); const rp = new RecipientsPage(pre.page); await rp.open();
    await declineProbeProfileChange(pre.page, (await rp.detailHrefFor(env.ORG_LEGAL_NAME))!, PROBE_PROFILE_CHANGE);
    await pre.ctx.close();
    const newEmail = env.ORG_EMAIL.replace(/\+[^@]*@/, `+takeover${STAMP}@`);
    const page = await (await orgPage(browser, 'A'));
    const p = new OrgProfilePage(page); await p.open();
    await p.field('authorizedContactEmail').fill(newEmail);
    await p.propose.click();
    await page.waitForTimeout(2500);
    await page.context().close();
    const check = async (when: string) => {
      for (const [email, shouldWork] of [[newEmail, false], [env.ORG_EMAIL, true]] as const) {
        const ctx = await browser.newContext(fresh); const lp = await ctx.newPage();
        const l = new OrgLoginPage(lp); await l.open();
        await lp.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
        await l.signIn(email, env.ORG_PASSWORD);
        const ok = await lp.waitForURL(u => !u.pathname.startsWith('/organization/login'), { timeout: 15_000 }).then(() => true, () => false);
        expect(ok, `${when}: ${shouldWork ? 'original' : 'proposed'} email signs in`).toBe(shouldWork);
        await ctx.close();
      }
    };
    /** Staff decision on Org A's pending profile change. */
    const decide = async (button: 'Approve changes' | 'Do not approve') => {
      const a = await admin(browser);
      const r = new RecipientsPage(a.page); await r.open();
      const d = new RecipientDetailPage(a.page, (await r.detailHrefFor(env.ORG_LEGAL_NAME))!); await d.open();
      await a.page.locator('main form', { has: a.page.getByRole('button', { name: button }) }).getByRole('button', { name: button }).click();
      await a.page.waitForTimeout(2000);
      await a.ctx.close();
    };
    await check('before staff review');
    await decide('Approve changes');
    await check('after staff approved the new contact email');
    // Restore Org A's contact email (propose the original, approve it).
    const restore = await (await orgPage(browser, 'A'));
    const p2 = new OrgProfilePage(restore); await p2.open();
    await p2.field('authorizedContactEmail').fill(env.ORG_EMAIL);
    await p2.propose.click(); await restore.waitForTimeout(2500);
    await restore.context().close();
    await decide('Approve changes');
  });

  test(...tc('TC-OP-14-009', 'iPhone 13 emulation, Org B: HEIC photo and a 12 MB camera-size photo (real camera stays manual)'), async ({ browser }) => {
    await (await orgPage(browser, 'B')).context().close(); // refresh the Org B state if it expired
    const ctx = await browser.newContext({ ...devices['iPhone 13'], storageState: ORG_B_STATE });
    const page = await ctx.newPage();
    const before = await pendingReview(page);
    const heic = { name: `weekly-${STAMP}-IMG_0001.HEIC`, mimeType: 'image/heic', buffer: Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypheic', 'latin1'), Buffer.alloc(2048)]) };
    const big = { name: `weekly-${STAMP}-IMG_0002.JPG`, mimeType: 'image/jpeg', buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(12 * 1024 * 1024, 0x20), Buffer.from([0xff, 0xd9])]) };
    for (const photo of [heic, big]) {
      const c = new OrgChildrenPage(page); await c.open();
      await c.fillValid({ consent: pdf('QA consent'), photo }, `QA TEST PROFILE - not a real child, automated validation probe ${MARK} phone-${photo.name}.`);
      await c.submitForReview.click();
      await page.waitForTimeout(5000);
      evidence(`${photo.name}: ${((await c.main.innerText()).match(/[^.]*(HEIC|photo|image|too large|10 MB|type)[^.]*\./i) || ['(no message)'])[0]}`);
    }
    expect(await pendingReview(page), 'HEIC or oversize phone photo accepted (probe returned by clean-up)').toBe(before);
    await ctx.close();
  });
});

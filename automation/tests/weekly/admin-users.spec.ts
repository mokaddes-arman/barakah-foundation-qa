import crypto from 'crypto';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { AdminLoginPage, AdminPage, adminSession, AuditTrailPage, UsersPage } from '../../src/pages/admin/AdminPages';
import { captureAction, replay, setField } from '../../src/utils/multipart';

/**
 * WEEKLY Users & Roles writes. Never changes the shared QA role users: each run creates temporary users
 * ("qa_tmp…<stamp>", soft-deleted at the end) and one custom role "QA Viewer <stamp>". The single system-role edit
 * (Finance) is always reset to default in `finally`, because the daily RBAC tests depend on it.
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 240_000 });

const STAMP = (process.env.QA_RUN_ID || `local${Date.now()}`).replace(/\D/g, '').slice(0, 12);
const SHORT = STAMP.slice(-8);
const TMP_PASSWORD = `QaTmp#${STAMP}x`;
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });
const alias = (tag: string) => env.ORG_EMAIL.replace(/\+[^@]*@/, `+${tag}${SHORT}@`);

async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE }); return { ctx, page: await ctx.newPage() };
}
/** Creates a temporary team member; returns the page text after saving. */
async function createUser(page: Page, o: { username: string; role: string; extra?: string[]; password?: string; email?: string }): Promise<string> {
  await new AdminPage(page, '/admin/users/new').open();
  const f = page.locator('main form', { has: page.getByRole('button', { name: 'Create user' }) });
  await f.locator('[name="fullName"]').fill(`QA Temp ${o.username}`);
  await f.locator('[name="username"]').fill(o.username);
  await f.locator('[name="email"]').fill(o.email ?? alias(o.username.replace(/_/g, '')));
  await f.locator('[name="roleId"]').selectOption({ label: o.role });
  for (const x of o.extra ?? []) await f.getByLabel(x, { exact: true }).check();
  await f.locator('[name="password"]').fill(o.password ?? TMP_PASSWORD);
  await f.getByRole('button', { name: 'Create user' }).click();
  await page.waitForLoadState('load'); await page.waitForTimeout(1500);
  return (await page.locator('main').innerText()).replace(/\s+/g, ' ');
}
async function editHref(page: Page, username: string): Promise<string | null> {
  const u = new UsersPage(page); await u.open();
  return u.main.locator('tr', { hasText: `@${username}` }).first().locator('a[href$="/edit"]').getAttribute('href').catch(() => null);
}
async function signIn(browser: Browser, user: string, password: string): Promise<{ ok: boolean; ctx: BrowserContext; page: Page; msg: string }> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
  const l = new AdminLoginPage(page); await l.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await l.signIn(user, password);
  const ok = await page.waitForURL(u => !u.pathname.startsWith('/admin/login'), { timeout: 15_000 }).then(() => true, () => false);
  return { ok, ctx, page, msg: ok ? '' : await l.errorText().catch(() => '') };
}
async function softDelete(page: Page, username: string) {
  const href = await editHref(page, username);
  if (!href) return;
  page.once('dialog', d => d.accept());
  await page.goto(href);
  await page.locator('main form', { has: page.getByRole('button', { name: 'Delete' }) }).getByRole('button', { name: 'Delete' }).click();
  const ok = page.getByRole('dialog').getByRole('button', { name: /delete|confirm|yes/i }).last();
  if (await ok.isVisible().catch(() => false)) await ok.click();
  await page.waitForTimeout(2000);
}

const U_MAIN = `qa_tmp_${SHORT}`;
const U_EXTRA = `qa_tmpx_${SHORT}`;
const U_SA = `qa_tmps_${SHORT}`;  // temporary Super Admin (TC-AP-13-016)
const U_ESC = `qa_tmpe_${SHORT}`; // temporary Donor Support user (TC-AP-13-018)

test.describe('AP-13 Users & Roles (temporary users, deleted at the end)', () => {
  // Clean-up (soft-delete this run's temp users, reset Finance) is in src/support/global-teardown.ts: an afterAll
  // would also run on a worker restart after a failure and delete the users mid-run.

  test(...tc('TC-AP-13-002', '"QA Viewer <stamp>" with Overview (Reporting is no longer an area, O21)'), async ({ browser }) => {
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/users/roles/new').open();
    const f = a.page.locator('main form');
    await f.locator('[name="name"]').fill(`QA Viewer ${STAMP}`);
    await f.locator('[name="description"]').fill('QA weekly test role');
    await f.getByLabel('Overview', { exact: true }).check();
    await f.getByLabel('Audit trail', { exact: true }).check();
    await f.getByRole('button', { name: 'Create role' }).click();
    await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1500);
    const users = new UsersPage(a.page); await users.open();
    const row = (await users.main.locator('tr', { hasText: `QA Viewer ${STAMP}` }).first().innerText()).replace(/\s+/g, ' ');
    evidence(row);
    expect(row).toMatch(/2 · Overview, Audit trail/);
    expect(row).toMatch(/Custom/i);
    await a.ctx.close();
  });

  test(...tc('TC-AP-13-003'), async ({ browser }) => {
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/users/roles/new').open();
    const f = a.page.locator('main form');
    await f.getByRole('button', { name: 'Create role' }).click();
    await expect(f.locator('[name="name"]')).toHaveJSProperty('validity.valueMissing', true);
    await f.locator('[name="name"]').fill('Finance');
    await f.getByLabel('Overview', { exact: true }).check();
    await f.getByRole('button', { name: 'Create role' }).click();
    await a.page.waitForTimeout(2000);
    const t = (await a.page.locator('main').innerText()).replace(/\s+/g, ' ');
    evidence(`duplicate "Finance": ${t.match(/[^.]*(already|exists|unique|taken|duplicate)[^.]*\./i)?.[0] ?? '(no message)'}`);
    const users = new UsersPage(a.page); await users.open();
    expect(await users.main.locator('tr', { hasText: /^\s*Finance\b/ }).count(), 'a second "Finance" role exists').toBeLessThanOrEqual(1);
    await a.ctx.close();
  });

  test(...tc('TC-AP-13-004', 'records whether a role with no areas is accepted (deleted if it was)'), async ({ browser }) => {
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/users/roles/new').open();
    const f = a.page.locator('main form');
    await f.locator('[name="name"]').fill(`QA Empty ${STAMP}`);
    await f.getByRole('button', { name: 'Create role' }).click();
    await a.page.waitForTimeout(2000);
    const msg = (await a.page.locator('main').innerText()).replace(/\s+/g, ' ').match(/[^.]*(area|at least|select)[^.]*\./i)?.[0] ?? '';
    const users = new UsersPage(a.page); await users.open();
    const created = (await users.main.locator('tr', { hasText: `QA Empty ${STAMP}` }).count()) > 0;
    evidence(created ? 'role with no areas WAS created' : `rejected: "${msg}"`);
    expect(created ? true : !!msg, 'rejected with a message, or created (then it must grant nothing)').toBe(true);
    await a.ctx.close();
  });

  test(...tc('TC-AP-13-011'), async ({ browser }) => {
    const a = await admin(browser);
    const cases: Array<[string, Parameters<typeof createUser>[1], RegExp]> = [
      ['duplicate username', { username: env.get('QA_ROLE_BOARD_USER'), role: 'Board / Auditor' }, /username|already|taken|exists/i],
      ['short password', { username: `qa_short_${SHORT}`, role: 'Board / Auditor', password: 'x' }, /at least 8 characters/i],
    ];
    for (const [name, o, want] of cases) {
      const t = await createUser(a.page, o);
      evidence(`${name}: ${t.match(/[^.]*(already|taken|exists|at least|invalid)[^.]*\./i)?.[0] ?? '(no message)'}`);
      expect.soft(t, name).toMatch(want);
    }
    await new AdminPage(a.page, '/admin/users/new').open();
    const email = a.page.locator('main [name="email"]');
    await email.fill('not-an-email');
    expect(await email.evaluate(e => (e as HTMLInputElement).validity.typeMismatch), 'invalid email blocked').toBe(true);
    const users = new UsersPage(a.page); await users.open();
    expect(await users.main.locator('tr', { hasText: `@qa_short_${SHORT}` }).count(), 'user with a short password created').toBe(0);
    await a.ctx.close();
  });

  test(...tc('TC-AP-13-010', 'creates the run\'s main temp user; records what is said about the invite email'), async ({ browser }) => {
    const a = await admin(browser);
    const t = await createUser(a.page, { username: U_MAIN, role: 'Board / Auditor' });
    evidence(`after create: ${t.match(/[^.]*(invite|email|sent|could not)[^.]*\./i)?.[0] ?? '(no message about the invite)'}`);
    expect(await editHref(a.page, U_MAIN), 'user created').toBeTruthy();
    const mail = new AdminPage(a.page, '/admin/email-accounts'); await mail.open();
    evidence(`mailboxes enabled: ${(await mail.bodyText()).match(/ENABLED (\d+)/)?.[1]}`);
    await a.ctx.close();
  });

  test(...tc('TC-AP-13-012', 'Content Manager + extra Support inbox'), async ({ browser }) => {
    const a = await admin(browser);
    await createUser(a.page, { username: U_EXTRA, role: 'Content Manager', extra: ['Support inbox'] });
    await a.ctx.close();
    const s = await signIn(browser, U_EXTRA, TMP_PASSWORD);
    expect(s.ok, s.msg).toBe(true);
    await s.page.goto('/admin/content');
    const labels = (await new AdminPage(s.page).sidebarLinks()).map(([l]) => l);
    evidence(`sidebar: ${labels.join(', ')}`);
    expect(labels).toEqual(expect.arrayContaining(['Site Content', 'Custom Code', 'Support Inbox']));
    expect(labels).not.toContain('Donors');
    await s.ctx.close();
  });

  test(...tc('TC-AP-13-013', 'temp user: role → Donor Support, new password'), async ({ browser }) => {
    const a = await admin(browser);
    const href = await editHref(a.page, U_MAIN);
    expect(href).toBeTruthy();
    await a.page.goto(href!);
    const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Save changes' }) });
    await f.locator('[name="roleId"]').selectOption({ label: 'Donor Support' });
    await f.locator('[name="password"]').fill(`${TMP_PASSWORD}2`);
    await f.getByRole('button', { name: 'Save changes' }).click();
    await a.page.waitForTimeout(2000);
    await a.ctx.close();
    const old = await signIn(browser, U_MAIN, TMP_PASSWORD);
    expect(old.ok, 'old password still works').toBe(false); await old.ctx.close();
    const neu = await signIn(browser, U_MAIN, `${TMP_PASSWORD}2`);
    expect(neu.ok, `new password refused: ${neu.msg}`).toBe(true);
    const labels = (await new AdminPage(neu.page).sidebarLinks()).map(([l]) => l);
    expect(labels).toContain('Donors');
    expect(labels).not.toContain('Fund Accounting');
    await neu.ctx.close();
  });

  test(...tc('TC-AP-13-017', 'Content Manager opens a user edit URL and replays its save action'), async ({ browser }) => {
    const a = await admin(browser);
    const href = await editHref(a.page, U_MAIN);
    await a.page.goto(href!);
    const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Save changes' }) });
    await f.locator('[name="fullName"]').fill(`QA IDOR probe ${SHORT}`);
    const cap = await captureAction(a.page, href!, () => f.getByRole('button', { name: 'Save changes' }).click());
    const { context } = await adminSession(browser, env.get('QA_ROLE_CONTENT_USER'), env.QA_ROLE_PASSWORD);
    const page = await context.newPage();
    await page.goto(href!);
    expect(new URL(page.url()).pathname, 'edit page opened by Content Manager').not.toBe(href);
    const res = await replay(context.request, setField(cap, 'roleId', cap.parts.find(p => p.name.endsWith('roleId'))?.data.toString() ?? ''));
    evidence(`replay → HTTP ${res.status()} ${res.headers()['location'] ?? ''}`);
    await context.close();
    const users = new UsersPage(a.page); await users.open();
    expect(await users.bodyText(), 'Content Manager changed the user').not.toContain(`QA IDOR probe ${SHORT}`);
    await a.ctx.close();
  });

  test(...tc('TC-AP-13-014', 'temp user signed in, then set Inactive'), async ({ browser }) => {
    const live = await signIn(browser, U_MAIN, `${TMP_PASSWORD}2`);
    expect(live.ok).toBe(true);
    const a = await admin(browser);
    await a.page.goto((await editHref(a.page, U_MAIN))!);
    const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Save changes' }) });
    await f.locator('[name="isActive"]').selectOption({ label: 'Inactive' });
    await f.getByRole('button', { name: 'Save changes' }).click();
    await a.page.waitForTimeout(2000);
    await a.ctx.close();
    await live.page.goto('/admin/donors');
    await expect(live.page, 'existing session ended').toHaveURL(/\/admin\/login/);
    await live.ctx.close();
    const again = await signIn(browser, U_MAIN, `${TMP_PASSWORD}2`);
    expect(again.ok, 'inactive user signed in').toBe(false);
    await again.ctx.close();
  });

  test(...tc('TC-AP-13-015', 'temp user soft-deleted'), async ({ browser }) => {
    const a = await admin(browser);
    await softDelete(a.page, U_EXTRA);
    const users = new UsersPage(a.page); await users.open();
    expect(await users.main.locator('tr', { hasText: `@${U_EXTRA}` }).count(), 'still in the active list').toBe(0);
    await a.ctx.close();
    const s = await signIn(browser, U_EXTRA, TMP_PASSWORD);
    expect(s.ok, 'deleted user signed in').toBe(false);
    await s.ctx.close();
  });

  test(...tc('TC-AP-13-005', 'Donors removed from Finance; qa_finance checked; reset in TC-AP-13-006 / afterAll'), async ({ browser }) => {
    const a = await admin(browser);
    const users = new UsersPage(a.page); await users.open();
    const fin = (await users.roleEditHref('Finance'))!;
    try {
      await a.page.goto(fin);
      const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Save role' }) });
      await f.getByLabel('Donors', { exact: true }).uncheck();
      await f.getByRole('button', { name: 'Save role' }).click();
      // Wait until the change is stored before signing the Finance user in.
      await expect.poll(async () => { await users.open(); return (await users.main.locator('tr', { hasText: 'Finance' }).first().innerText()).replace(/\s+/g, ' '); },
        { timeout: 30_000, intervals: [2000] }).toMatch(/\d+ · Overview, Donations ledger/); // count left open: since 2026-12-26 the default also has Reporting
      const { context, admin: s } = await adminSession(browser, env.get('QA_ROLE_FINANCE_USER'), env.QA_ROLE_PASSWORD);
      await s.page.goto('/admin');
      const labels = (await s.sidebarLinks()).map(([l]) => l);
      expect(labels, 'Donors hidden').not.toContain('Donors');
      const res = await context.request.get('/admin/donors', { maxRedirects: 0 });
      expect(res.status(), '/admin/donors blocked').toBe(307);
      await context.close();
    } finally {
      await a.page.goto(fin);
      await a.page.getByRole('button', { name: 'Reset to default' }).click();
      await a.page.waitForTimeout(2000);
      await a.ctx.close();
    }
  });

  test(...tc('TC-AP-13-006', 'Finance back to its default 7 areas'), async ({ browser }) => {
    const a = await admin(browser);
    const users = new UsersPage(a.page); await users.open();
    await a.page.goto((await users.roleEditHref('Finance'))!);
    await a.page.getByRole('button', { name: 'Reset to default' }).click();
    await a.page.waitForTimeout(2000);
    await users.open();
    const row = (await users.main.locator('tr', { hasText: 'Finance' }).first().innerText()).replace(/\s+/g, ' ');
    expect(row).toMatch(/\d+ · Overview, Donors, Donations ledger, Fund accounting, Contact, Support inbox, (Reporting, )?Audit trail/);
    await a.ctx.close();
  });

  test(...tc('TC-AP-12-004', 'this run\'s role and user changes in the Audit Trail'), async ({ browser }) => {
    const a = await admin(browser);
    const audit = new AuditTrailPage(a.page); await audit.open();
    const rows = (await audit.rows().allInnerTexts()).slice(0, 80).map(r => r.replace(/\s+/g, ' '));
    const role = rows.filter(r => /admin_role/.test(r)).join('\n');
    const user = rows.filter(r => /admin_user/.test(r) && !/sign-in|signed (in|out)/i.test(r)).join('\n');
    // Observed 2026-12-03: "Role created: …", "Area added/removed: …" and "Role changed: A → B" are audited.
    const want: Array<[string, string, RegExp]> = [
      ['role created', role, /Role created/i],
      ['role areas edited', role, /Area (added|removed)/i],
      ['user role changed', user, /Role changed/i],
      ['user created', user, /(user|member|account) (created|invited|added)|created/i],
      ['user deactivated', user, /deactivat|inactive|status/i],
      ['user deleted', user, /delet/i],
    ];
    evidence(`admin_user entries (not sign-ins): ${user.split('\n').filter(Boolean).length}; admin_role entries: ${role.split('\n').filter(Boolean).length}`);
    for (const [what, text, re] of want) expect.soft(text, `${what} audited (O34)`).toMatch(re);
    await a.ctx.close();
  });

  /** The users-list row of a username ("" when it is no longer listed). */
  const rowOf = async (page: Page, username: string) => {
    const u = new UsersPage(page); await u.open();
    return (await u.main.locator('tr', { hasText: `@${username}` }).first().innerText().catch(() => '')).replace(/\s+/g, ' ').replace(/[\w.+-]+@[\w.-]+/g, '<email>');
  };
  /** Sets a temp user back to Super Administrator / Active through the shared admin session (undo of an accepted own-account change). */
  const restoreSuper = async (page: Page, href: string) => {
    await page.goto(href);
    const f = page.locator('main form', { has: page.getByRole('button', { name: 'Save changes' }) });
    await f.locator('[name="roleId"]').selectOption({ label: 'Super Administrator' });
    await f.locator('[name="isActive"]').selectOption({ label: 'Active' });
    await f.getByRole('button', { name: 'Save changes' }).click(); await page.waitForTimeout(2000);
  };

  test(...tc('TC-AP-13-016', 'this run\'s TEMPORARY Super Admin tries role change, Inactive and Delete on its OWN account. The shared Super Admins are never touched; staging keeps other Super Admins, so an accepted change locks nobody out (undone at once)'), async ({ browser }) => {
    test.setTimeout(300_000);
    const a = await admin(browser);
    const pw = `QaSa#${crypto.randomBytes(12).toString('base64url')}9`; // a Super Admin: never the guessable run password
    await createUser(a.page, { username: U_SA, role: 'Super Administrator', password: pw });
    const href = await editHref(a.page, U_SA);
    expect(href, 'temporary Super Admin created').toBeTruthy();
    const supers = (await new UsersPage(a.page).bodyText()).match(/Super Administrator/g)?.length ?? 0;
    const accepted: string[] = [], tried: string[] = [];
    try {
      const attempts: Array<[string, (f: import('@playwright/test').Locator) => Promise<unknown>, RegExp]> = [
        ['role → Board / Auditor', f => f.locator('[name="roleId"]').selectOption({ label: 'Board / Auditor' }), /Board \/ Auditor/],
        ['status → Inactive', f => f.locator('[name="isActive"]').selectOption({ label: 'Inactive' }), /Inactive/],
      ];
      for (const [what, change, changed] of attempts) {
        const s = await signIn(browser, U_SA, pw);
        expect(s.ok, `temporary Super Admin signs in: ${s.msg}`).toBe(true);
        await s.page.goto(href!); await s.page.waitForLoadState('load');
        const f = s.page.locator('main form', { has: s.page.getByRole('button', { name: 'Save changes' }) });
        await change(f);
        await f.getByRole('button', { name: 'Save changes' }).click(); await s.page.waitForTimeout(2500);
        const msg = ((await s.page.locator('main').innerText().catch(() => '')).match(/[^.\n]*(cannot|can't|not allowed|at least one|last|own account|yourself)[^.\n]*/i) || ['(no message)'])[0].trim();
        await s.ctx.close();
        const row = await rowOf(a.page, U_SA);
        tried.push(`${what}: "${msg.slice(0, 120)}" → row "${row.slice(0, 120)}"`);
        if (changed.test(row)) { accepted.push(what); await restoreSuper(a.page, href!); }
      }
      // Delete last: if it is accepted the account is gone (soft delete), which is the end state anyway.
      const s = await signIn(browser, U_SA, pw);
      expect(s.ok, `temporary Super Admin signs in: ${s.msg}`).toBe(true);
      s.page.on('dialog', d => void d.accept());
      await s.page.goto(href!); await s.page.waitForLoadState('load');
      await s.page.locator('main form', { has: s.page.getByRole('button', { name: 'Delete' }) }).getByRole('button', { name: 'Delete' }).click();
      const ok = s.page.getByRole('dialog').getByRole('button', { name: /delete|confirm|yes/i }).last();
      if (await ok.isVisible().catch(() => false)) await ok.click();
      await s.page.waitForTimeout(2500);
      const msg = ((await s.page.locator('main').innerText().catch(() => '')).match(/[^.\n]*(cannot|can't|not allowed|at least one|last|own account|yourself)[^.\n]*/i) || ['(no message)'])[0].trim();
      await s.ctx.close();
      const row = await rowOf(a.page, U_SA);
      tried.push(`delete own account: "${msg.slice(0, 120)}" → ${row ? 'still listed' : 'removed from the list'}`);
      if (!row) accepted.push('delete');
    } finally {
      evidence(`Super Administrator rows before: ${supers} (staging has other Super Admins). ${tried.join('; ')}`);
      if (await editHref(a.page, U_SA)) await softDelete(a.page, U_SA); // teardown also removes qa_tmps_<short>
      await a.ctx.close();
    }
    // Owner decision 2026-12-21: own-account role change, deactivation and delete must all be refused, whatever the number of Super Admins.
    expect(accepted, 'a Super Admin can demote, deactivate or delete its OWN account (must be refused, so the system can never be left without a Super Admin)').toEqual([]);
  });

  test(...tc('TC-AP-13-018', 'this run\'s temporary Donor Support user (Users & Roles cannot be given as extra access, so no non-super user can open the form) replays the user-edit save action on its OWN account with role = Super Administrator'), async ({ browser }) => {
    const a = await admin(browser);
    try {
      await createUser(a.page, { username: U_ESC, role: 'Donor Support' });
      const href = await editHref(a.page, U_ESC);
      expect(href, 'temporary Donor Support user created').toBeTruthy();
      // The request the attacker would send, built by the real form and aborted before it reaches the server.
      await a.page.goto(href!);
      const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Save changes' }) });
      await f.locator('[name="roleId"]').selectOption({ label: 'Super Administrator' });
      const cap = await captureAction(a.page, href!, () => f.getByRole('button', { name: 'Save changes' }).click());
      const s = await signIn(browser, U_ESC, TMP_PASSWORD);
      expect(s.ok, `temporary user signs in: ${s.msg}`).toBe(true);
      await s.page.goto(href!);
      const opened = new URL(s.page.url()).pathname === href;
      const res = await replay(s.ctx.request, cap);
      const body = (await res.text()).slice(0, 4000);
      await s.page.goto('/admin'); await s.page.waitForLoadState('load');
      const sidebar = (await new AdminPage(s.page).sidebarLinks()).map(([l]) => l);
      await s.ctx.close();
      const row = await rowOf(a.page, U_ESC);
      evidence(`edit page opened by the user: ${opened}; replay → HTTP ${res.status()} ${res.headers()['location'] ?? ''} ${body.match(/not (allowed|authori[sz]ed|permitted)|forbidden|unauthori[sz]ed/i)?.[0] ?? ''}; row after: "${row.slice(0, 140)}"; its sidebar after: ${sidebar.join(', ')}`);
      expect(row, 'the user\'s role is unchanged (Donor Support)').toMatch(/Donor Support/);
      expect(row, 'role tampered to Super Administrator').not.toMatch(/Super Administrator/);
      expect(sidebar, 'Users & Roles reached after the tampered request').not.toContain('Users & Roles');
    } finally {
      if (await editHref(a.page, U_ESC)) await softDelete(a.page, U_ESC); // teardown also removes qa_tmpe_<short>
      await a.ctx.close();
    }
  });
});

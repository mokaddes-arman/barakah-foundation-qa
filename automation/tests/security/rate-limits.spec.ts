import fs from 'fs';
import os from 'os';
import path from 'path';
import { test, expect, tc } from '../../src/fixtures/test';
import type { Browser, Page } from '@playwright/test';
import { env } from '../../src/config/env';
import { AdminLoginPage, AuditTrailPage, AdminPage } from '../../src/pages/admin/AdminPages';
import { OrgForgotPasswordPage, OrgLoginPage } from '../../src/pages/org/OrgPages';
import { ContactPage } from '../../src/pages/public/PublicPages';
import { failIf } from '../../src/utils/blocked';

/**
 * Daily rate-limit and lockout checks (docs/qa/07-daily-security-checklist.md), owner-approved 2026-11-30.
 * Runs only in the `security` project (QA_SECURITY=1), serially, after the regression run.
 * Accounts: QA_ADMIN_USER (locked on purpose), QA_ADMIN2_USER, ORG_EMAIL (throttled on purpose), ORG_B_EMAIL.
 * NEVER ADMIN_USER. Contact rows created here are deleted at the end.
 */

// Tests run in file order on one worker (project: fullyParallel false, workers 1) but are NOT serial-mode:
// a failure must not skip the remaining checks. Playwright restarts the worker after a failure, so the
// timestamps later tests depend on are kept in a small per-run state file, not in memory.
const LOCK_MINUTES = 15;
const RUN_ID = process.env.QA_RUN_ID || 'local';
const RUN = RUN_ID.replace(/\D/g, '').slice(0, 12);
const STATE_FILE = path.join(os.tmpdir(), `barakah-security-${RUN_ID}.json`);
type State = { adminLockedAt?: number; orgFailedAt?: number; orgThrottledAt?: number };
const state = new Proxy({} as State, {
  get: (_t, k: string) => (fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {})[k],
  set: (_t, k: string, v) => {
    const cur = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {};
    fs.writeFileSync(STATE_FILE, JSON.stringify({ ...cur, [k]: v }));
    return true;
  },
});
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });

async function freshPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  return ctx.newPage();
}

async function adminAttempt(page: Page, user: string, password: string): Promise<{ ok: boolean; message: string }> {
  const l = new AdminLoginPage(page);
  await l.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await l.signIn(user, password);
  const ok = await page.waitForURL(u => !u.pathname.startsWith('/admin/login'), { timeout: 8_000 }).then(() => true, () => false);
  return { ok, message: ok ? '' : await l.errorText().catch(() => '(no message)') };
}

async function orgAttempt(page: Page, email: string, password: string): Promise<{ ok: boolean; message: string }> {
  const l = new OrgLoginPage(page);
  await l.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await l.signIn(email, password);
  const ok = await page.waitForURL(u => !u.pathname.startsWith('/organization/login'), { timeout: 8_000 }).then(() => true, () => false);
  return { ok, message: ok ? '' : (await l.formText()).replace(/\s+/g, ' ').trim() };
}

test.describe('Lockout and throttling', () => {
  test(...tc('TC-AP-01-007', 'part 1: 8 wrong passwords for QA_ADMIN_USER, then the correct one must be refused; failures audited'), async ({ browser, page: adminPage }) => {
    const page = await freshPage(browser);
    const messages: string[] = [];
    for (let i = 1; i <= 8; i++) {
      const r = await adminAttempt(page, env.QA_ADMIN_USER, `Wrong-${RUN}-${i}`);
      expect(r.ok, `wrong password #${i} signed in`).toBe(false);
      messages.push(r.message);
    }
    const ninth = await adminAttempt(page, env.QA_ADMIN_USER, env.get('QA_ADMIN_PASSWORD'));
    evidence(`attempt 1 message: "${messages[0]}"; attempt 8: "${messages[7]}"; 9th (correct password): ${ninth.ok ? 'SIGNED IN' : `"${ninth.message}"`}`);
    expect(ninth.ok, '9th attempt with the correct password is refused').toBe(false);
    state.adminLockedAt = Date.now();
    // Soft: the lock itself is the security property; the wording is the UX half of the case (finding A15).
    expect.soft(ninth.message, 'refusal says it is a rate limit').toMatch(/too many|try again|locked|rate|wait|minutes/i);
    await page.context().close();
    const audit = new AuditTrailPage(adminPage); await audit.open();
    const failed = (await audit.rows().allInnerTexts()).filter(r => /Admin sign-in failed/i.test(r)).length;
    expect.soft(failed, '"Admin sign-in failed" audit entries').toBeGreaterThanOrEqual(8);
  });

  test(...tc('TC-AP-01-008', 'QA_ADMIN2_USER from the same browser/IP while QA_ADMIN_USER is locked'), async ({ browser }) => {
    failIf(!state.adminLockedAt, 'Blocked: TC-AP-01-007 did not lock the QA admin');
    const page = await freshPage(browser);
    const r = await adminAttempt(page, env.get('QA_ADMIN2_USER'), env.get('QA_ADMIN2_PASSWORD'));
    expect(r.ok, `second admin refused: "${r.message}"`).toBe(true);
    const shell = new AdminPage(page);
    if (await shell.hasShell()) await shell.signOut.click();
    await page.context().close();
  });

  test(...tc('TC-OP-02-007', 'part 1: 12 wrong passwords for ORG_EMAIL, then the correct one must be refused (visible or silent lock); ORG_B unaffected'), async ({ browser }) => {
    const page = await freshPage(browser);
    const msgs: string[] = [];
    for (let i = 1; i <= 12; i++) {
      const r = await orgAttempt(page, env.ORG_EMAIL, `Wrong-${RUN}-${i}`);
      expect(r.ok).toBe(false);
      msgs.push(r.message.replace(/.*?(Invalid email or password\.|[^.]*(?:too many|try again|wait)[^.]*\.).*/i, '$1'));
    }
    state.orgFailedAt = Date.now();
    const firstChange = msgs.findIndex(m => m !== msgs[0]) + 1;
    expect.soft(msgs[msgs.length - 1], 'neutral wording (no account hint)').not.toMatch(/no account|not registered|wrong password/i);
    // The decisive check: is the CORRECT password refused now? (The admin lock is silent, so the message alone proves nothing.)
    const correct = await orgAttempt(page, env.ORG_EMAIL, env.ORG_PASSWORD);
    evidence(`message changed at attempt ${firstChange || 'never'} ("${msgs[msgs.length - 1]}"); correct password after 12 failures: ${correct.ok ? 'SIGNED IN (no throttling)' : `refused: "${correct.message.slice(0, 80)}"`}`);
    if (!correct.ok) state.orgThrottledAt = Date.now();
    const other = await orgAttempt(await freshPage(browser), env.get('ORG_B_EMAIL'), env.get('ORG_B_PASSWORD'));
    expect.soft(other.ok, `other org (B) refused: "${other.message}"`).toBe(true);
    expect(correct.ok, 'no brute-force throttling: the correct password still works after 12 failures').toBe(false);
    await page.context().close();
  });

  test(...tc('TC-OP-03-012', 'ORG_EMAIL, 10 requests in under a minute: neutral, identical, error-free responses. "At most a few emails" needs mailbox access (not automated)'), async ({ browser }) => {
    const page = await freshPage(browser);
    const f = new OrgForgotPasswordPage(page);
    const msgs: string[] = [];
    for (let i = 1; i <= 10; i++) {
      await f.open();
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      await f.email.fill(env.ORG_EMAIL);
      const res = page.waitForResponse(r => r.request().method() === 'POST', { timeout: 15_000 }).catch(() => null);
      await f.submit.click();
      const r = await res;
      expect.soft(r?.status() ?? 0, `request ${i}: no server error`).toBeLessThan(500);
      await page.waitForTimeout(1500);
      msgs.push(await f.formText());
    }
    const distinct = [...new Set(msgs)];
    evidence(`${distinct.length} distinct response(s): ${distinct.map(m => `"${m.slice(0, 140)}"`).join(' | ')}`);
    for (const m of msgs) expect.soft(m, 'no account-existence hint').not.toMatch(/no account|not registered|not found|unknown email/i);
    expect(distinct.length, 'the same neutral response every time (or a neutral throttle message)').toBeLessThanOrEqual(2);
    await page.context().close();
  });

  test(...tc('TC-BS-04-011', 'honeypot filled; Admin → Contact checked for the marker'), async ({ browser, page: adminPage }) => {
    const page = await freshPage(browser);
    const c = new ContactPage(page);
    await c.open();
    await c.name.fill(`QA-honeypot ${RUN}`);
    await c.email.fill('qa-honeypot@example.com');
    await c.message.fill(`QA-honeypot ${RUN}: automated bot-trap check, please ignore.`);
    await c.honeypot.evaluate((e: HTMLInputElement) => { e.value = 'https://spam.example.com'; });
    await c.send.click();
    await page.waitForTimeout(3000);
    const shown = (await c.main.innerText()).replace(/\s+/g, ' ');
    evidence(`response shown to the bot: "${shown.slice(-160)}"`);
    expect(shown, 'no error shown to the bot').not.toMatch(/error|blocked|spam|bot/i);
    const contact = new AdminPage(adminPage, '/admin/contact'); await contact.open();
    expect(await contact.bodyText(), 'honeypot message stored').not.toContain(`QA-honeypot ${RUN}`);
    await page.context().close();
  });

  test(...tc('TC-BS-04-015', '10 valid messages within a minute; QA rows deleted afterwards'), async ({ browser, page: adminPage }) => {
    const page = await freshPage(browser);
    const c = new ContactPage(page);
    let throttledAt = 0;
    const outcomes: string[] = [];
    for (let i = 1; i <= 10 && !throttledAt; i++) {
      await c.open();
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      await c.name.fill(`QA-ratelimit ${RUN} #${i}`);
      await c.email.fill('qa-ratelimit@example.com');
      await c.message.fill(`QA-ratelimit ${RUN} #${i}: automated rate-limit check, please ignore.`);
      await c.send.click();
      await page.waitForTimeout(2500);
      const t = (await c.main.innerText()).replace(/\s+/g, ' ');
      outcomes.push(t.slice(0, 160));
      if (/too many|try again|slow down|wait|limit/i.test(t)) throttledAt = i;
    }
    evidence(`throttled at message ${throttledAt || 'NEVER'}; last response: "${outcomes[outcomes.length - 1]}"`);
    await page.context().close();

    // Cleanup: delete every QA-ratelimit conversation from this run. Each row has its own
    // "Delete conversation with <name>" button that deletes immediately (a native confirm, if any, is accepted).
    const contact = new AdminPage(adminPage, '/admin/contact');
    adminPage.on('dialog', d => d.accept());
    for (let guard = 0; guard < 12; guard++) {
      await contact.open();
      const del = adminPage.getByRole('button', { name: new RegExp(`Delete conversation with QA-ratelimit ${RUN}`) }).first();
      if (!(await del.count())) break;
      await del.click();
      await expect(del).toHaveCount(0, { timeout: 15_000 }).catch(() => undefined);
    }
    await contact.open();
    expect.soft(await contact.bodyText(), 'QA rows cleaned up').not.toContain(`QA-ratelimit ${RUN}`);
    expect(throttledAt, 'contact form throttled within 10 messages').toBeGreaterThan(0);
  });

  test(...tc('TC-AP-12-005', 'failures from TC-OP-02-007 in this run'), async ({ page }) => {
    failIf(!state.orgFailedAt, 'Blocked: no org sign-in failures in this run');
    const a = new AuditTrailPage(page); await a.open();
    const rows = (await a.rows().allInnerTexts()).filter(r => /Organization sign-in failed/i.test(r));
    expect(rows.length, '"Organization sign-in failed" entries').toBeGreaterThan(0);
    expect(rows[0]).toMatch(/organization_user/);
  });
});

test.describe('Recovery after the cool-down', () => {
  test(...tc('TC-AP-01-007', `part 2: correct password works again ${LOCK_MINUTES} min after the lock`), async ({ browser }) => {
    failIf(!state.adminLockedAt, 'Blocked: lock was not triggered');
    test.setTimeout((LOCK_MINUTES + 10) * 60_000);
    const page = await freshPage(browser);
    const until = state.adminLockedAt! + LOCK_MINUTES * 60_000 + 30_000;
    while (Date.now() < until) await page.waitForTimeout(Math.min(60_000, until - Date.now()));
    const r = await adminAttempt(page, env.QA_ADMIN_USER, env.get('QA_ADMIN_PASSWORD'));
    expect(r.ok, `still refused after ${LOCK_MINUTES} min: "${r.message}"`).toBe(true);
    const shell = new AdminPage(page);
    if (await shell.hasShell()) await shell.signOut.click();
    await page.context().close();
  });

  test(...tc('TC-OP-02-007', 'part 2: correct org password works after the cool-down (polled every 2 min, up to 30 min)'), async ({ browser }) => {
    failIf(!state.orgThrottledAt, 'Blocked: org throttling was not triggered');
    test.setTimeout(35 * 60_000);
    const page = await freshPage(browser);
    let r = { ok: false, message: '' };
    while (!r.ok && Date.now() - state.orgThrottledAt! < 30 * 60_000) {
      r = await orgAttempt(page, env.ORG_EMAIL, env.ORG_PASSWORD).catch(() => ({ ok: false, message: 'the sign-in page did not load' })); // e.g. a 522 from the host (2026-12-17)
      if (!r.ok) await page.waitForTimeout(120_000);
    }
    evidence(`org sign-in recovered ${r.ok ? `about ${Math.round((Date.now() - state.orgThrottledAt!) / 60_000)} min after throttling` : 'NOT within 30 min'}`);
    expect(r.ok, `org still refused: "${r.message}"`).toBe(true);
    await page.context().close();
  });
});

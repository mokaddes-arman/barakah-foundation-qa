import type { Browser, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { ADMIN_STATE } from '../../src/config/paths';
import { ContactPage } from '../../src/pages/public/PublicPages';
import { AdminPage, AuditTrailPage } from '../../src/pages/admin/AdminPages';
import { captureAction, replay, setField, type CapturedAction } from '../../src/utils/multipart';
import { failIf } from '../../src/utils/blocked';

/**
 * WEEKLY public contact-form flows. A successful submission also opens the AI assistant (model usage), hence weekly.
 * Every row is named "QA-contact <stamp> …" and deleted at the end (Admin → Contact → Delete conversation).
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 720_000 }); // throttle waits

const STAMP = (process.env.QA_RUN_ID || `local${Date.now()}`).replace(/\D/g, '').slice(0, 12);
const NAME = (tag: string) => `QA-contact ${STAMP} ${tag}`;
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });
const QA_EMAIL = 'qa-contact@example.com';
// The form allows ~6 messages, then blocks for well over 9 minutes, so one submission serves several checks.
const UNICODE = 'বারাকাহ শিক্ষা برکت عربي 😊🌙';
const OK_MESSAGE = `QA weekly contact check ${STAMP}: please ignore. ${UNICODE}`;
let okConfirmation = '';
const THROTTLED = /please wait a few minutes|too many|slow down/i;
interface Notifications { unread: number; notifications: Array<{ kind: string; title: string; href: string }> }

/** Submits the form. The form throttles after ~6 messages ("Please wait a few minutes…"), so a throttled send waits 3 min and retries (twice). */
async function submit(page: Page, o: { name: string; email?: string; category?: string; message: string }) {
  const c = new ContactPage(page);
  for (let attempt = 0; attempt < 3; attempt++) {
    await c.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await c.name.fill(o.name); await c.email.fill(o.email ?? QA_EMAIL);
    if (o.category) await c.category.selectOption({ label: o.category });
    await c.message.fill(o.message);
    await c.send.click();
    await page.waitForTimeout(3000);
    if (!/please wait a few minutes|too many|try again|slow down/i.test(await c.main.innerText())) break;
    evidence(`"${o.name}" throttled (attempt ${attempt + 1}); retrying after 3 min`);
    await page.waitForTimeout(180_000);
  }
  return c;
}
async function adminContact(browser: Browser): Promise<{ page: Page; close: () => Promise<void> }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE });
  const page = await ctx.newPage();
  await new AdminPage(page, '/admin/contact').open();
  return { page, close: () => ctx.close() };
}
const rowsNamed = (page: Page, text: string) => page.locator('main').getByRole('link', { name: new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) });

test.describe('BS-04 Contact form (weekly, rows deleted afterwards)', () => {
  test.afterAll(async ({ browser }) => {
    // Delete every conversation from this run (runs again after a worker restart; deletes are idempotent).
    const a = await adminContact(browser);
    a.page.on('dialog', d => d.accept());
    for (let i = 0; i < 25; i++) {
      await new AdminPage(a.page, '/admin/contact').open();
      const del = a.page.getByRole('button', { name: new RegExp(`Delete conversation with QA-contact ${STAMP}`) }).first();
      if (!(await del.count())) break;
      await del.click();
      await expect(del).toHaveCount(0, { timeout: 15_000 }).catch(() => undefined);
    }
    await a.close();
  });

  test(...tc('TC-BS-04-008'), async ({ page }) => {
    const c = await submit(page, { name: NAME('ok'), category: 'Zakat Question', message: OK_MESSAGE });
    const t = (await c.main.innerText()).replace(/\s+/g, ' ');
    okConfirmation = t;
    evidence(t.match(/Thank you[^.]*\./)?.[0] ?? '(no confirmation text)');
    expect(t).toMatch(/thank you/i);
    expect(t).not.toMatch(/error|failed|try again/i);
  });

  test(...tc('TC-BS-04-009', 'the TC-BS-04-008 submission (Zakat Question)', ['TC-AP-09-002']), async ({ browser }) => {
    const a = await adminContact(browser);
    const row = rowsNamed(a.page, NAME('ok')).first();
    await expect(row).toBeVisible();
    await row.click(); await a.page.waitForLoadState('load');
    // The detail panel streams in after the click (a blank skeleton first).
    await expect(a.page.locator('main')).toContainText(OK_MESSAGE.slice(0, 40), { timeout: 30_000 });
    // Retrying checks: the panel can re-render to an empty skeleton between two reads (2026-12-17).
    for (const want of [NAME('ok'), QA_EMAIL, 'Zakat Question', OK_MESSAGE]) await expect.soft(a.page.locator('main'), want).toContainText(want);
    expect.soft((await a.page.locator('main').innerText()).replace(/\s+/g, ' '), 'timestamp').toMatch(/\d{4}|\bago\b|AM|PM/);
    await a.close();
  });

  // 016 and 017 stay right after the submission: a failure further down restarts the worker, and afterAll then deletes this row.
  test(...tc('TC-BS-04-016', 'uses the TC-BS-04-008 submission; current mailbox state; support-mailbox delivery needs mailbox access'), async ({ browser }) => {
    failIf(!okConfirmation, 'Blocked: the TC-BS-04-008 submission did not run');
    expect(okConfirmation, 'misleading error to the visitor').not.toMatch(/could not send|failed|error/i);
    const a = await adminContact(browser);
    await expect(rowsNamed(a.page, NAME('ok')).first(), 'record saved').toBeVisible();
    const mail = new AdminPage(a.page, '/admin/email-accounts'); await mail.open();
    evidence(`mailboxes enabled: ${(await mail.bodyText()).match(/ENABLED (\d+)/)?.[1]}`);
    await a.close();
  });

  test(...tc('TC-BS-04-017', 'Bangla + Arabic + emoji carried by the TC-BS-04-008 submission'), async ({ browser }) => {
    const a = await adminContact(browser);
    await rowsNamed(a.page, NAME('ok')).first().click(); await a.page.waitForLoadState('load');
    await expect(a.page.locator('main')).toContainText(UNICODE);
    await a.close();
  });

  test(...tc('TC-BS-04-010'), async ({ browser }) => {
    const a = await adminContact(browser);
    const bell = new AdminPage(a.page).notifications;
    await bell.click();
    const panel = await new AdminPage(a.page).notificationsPanel();
    await expect(panel).toContainText(/contact|message/i);
    await expect(panel.locator('a[href="/admin/contact"]')).toBeVisible();
    await a.close();
  });

  test(...tc('TC-BS-04-007'), async ({ page, browser }) => {
    const c = new ContactPage(page); await c.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await c.name.fill('   '); await c.email.fill(QA_EMAIL); await c.message.fill('   ');
    await c.send.click();
    await page.waitForTimeout(3000);
    const t = (await c.main.innerText()).replace(/\s+/g, ' ');
    evidence(`after whitespace-only submit: ${t.match(/[^.]*(required|enter|empty|name|message)[^.]*\./i)?.[0] ?? '(no message)'}`);
    expect(t, 'accepted as a real submission').not.toMatch(/thank you/i);
    const a = await adminContact(browser);
    expect(await a.page.locator('main').innerText()).not.toMatch(new RegExp(QA_EMAIL.replace('.', '\\.') + '[^\\n]*\\n?\\s*$'));
    await a.close();
  });

  test(...tc('TC-BS-04-012', 'probe in the name and the message; admin list and detail', ['TC-AP-09-004']), async ({ page, browser }) => {
    const xss = '<img src=x onerror=alert(1)>';
    const message = `QA weekly ${STAMP} xss ${xss}"><script>alert(1)</script>`;
    await submit(page, { name: NAME(xss), message });
    const a = await adminContact(browser);
    let dialogs = 0; a.page.on('dialog', d => { dialogs++; d.dismiss(); });
    const row = rowsNamed(a.page, NAME(xss)).first();
    await expect(row, 'name shown literally in the list').toBeVisible();
    await row.click(); await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1500);
    await expect(a.page.locator('main')).toContainText(xss);
    await expect(a.page.locator('main'), 'message shown literally (escaped)').toContainText(`"><script>alert(1)</script>`);
    expect(await a.page.locator('main img[src="x"]').count(), 'probe became an <img> element').toBe(0);
    expect(dialogs, 'script ran in admin').toBe(0);
    await a.close();
  });

  test(...tc('TC-BS-04-013'), async ({ page, browser }) => {
    const long = `QA weekly ${STAMP} long `.padEnd(10_000, 'q');
    const c = new ContactPage(page); await c.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const max = await c.message.getAttribute('maxlength');
    const statuses: number[] = [];
    page.on('response', r => { if (r.request().method() === 'POST' && r.url().endsWith('/contact')) statuses.push(r.status()); });
    await submit(page, { name: NAME('long'), message: long });
    evidence(`maxlength ${max ?? 'none'}; POST statuses ${statuses.join(',')}`);
    expect(statuses.every(s => s < 500), 'no 500').toBe(true);
    const a = await adminContact(browser);
    if (await rowsNamed(a.page, NAME('long')).count()) {
      await rowsNamed(a.page, NAME('long')).first().click(); await a.page.waitForLoadState('load');
      const stored = ((await a.page.locator('main').innerText()).match(/q{100,}/)?.[0] ?? '').length;
      evidence(`stored ${stored} "q" characters of ${long.length - long.indexOf('qqq')}`);
    }
    await a.close();
  });

  test(...tc('TC-BS-04-014'), async ({ page, browser }) => {
    const c = new ContactPage(page); await c.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await c.name.fill(NAME('double')); await c.email.fill(QA_EMAIL); await c.message.fill(`QA weekly ${STAMP} double submit`);
    await c.send.dblclick();
    await page.waitForTimeout(4000);
    const a = await adminContact(browser);
    expect(await rowsNamed(a.page, NAME('double')).count(), 'records from one double-click').toBe(1);
    await a.close();
  });

  test(...tc('TC-AP-02-007', 'contact half (the portal-ticket half needs a signed-in donor, blocked until the QA donor is verified)'), async ({ page, browser }) => {
    const a = await adminContact(browser);
    const unread = async () => ((await (await a.page.request.get('/api/admin/notifications')).json()) as Notifications);
    const before = await unread();
    await submit(page, { name: NAME('bell'), message: `QA weekly ${STAMP} notification check` });
    let after = before;
    for (let i = 0; i < 6 && after.unread <= before.unread; i++) { await a.page.waitForTimeout(5000); after = await unread(); }
    const item = after.notifications.find(n => n.title.includes(NAME('bell')));
    evidence(`unread ${before.unread} → ${after.unread}; item: ${item ? `${item.kind} "${item.title}" → ${item.href}` : '(none for this submission)'}`);
    expect(after.unread, 'unread count +1').toBeGreaterThanOrEqual(before.unread + 1);
    expect(item?.href, 'notification links to /admin/contact').toMatch(/^\/admin\/contact/);
    await new AdminPage(a.page, '/admin/contact').open();
    const label = (await new AdminPage(a.page).notifications.getAttribute('aria-label')) ?? (await new AdminPage(a.page).notifications.innerText());
    expect(Number(label.match(/(\d+) unread/)?.[1] ?? 0), `bell after reload ("${label}")`).toBeGreaterThanOrEqual(before.unread + 1);
    await a.close();
  });

  test(...tc('TC-AP-09-005', 'deletes this run\'s notification-check row; the Audit Trail keeps the deletion', ['TC-AP-12-007']), async ({ browser }) => {
    const a = await adminContact(browser);
    const name = (await rowsNamed(a.page, NAME('bell')).count()) ? NAME('bell') : NAME('double');
    const row = rowsNamed(a.page, name).first();
    failIf(!(await row.count()), 'Blocked: no row of this run to delete (TC-AP-02-007 / TC-BS-04-014 did not store one)');
    const href = (await row.getAttribute('href'))!;
    const id = href.split('/').pop()!;
    let prompt = '';
    a.page.once('dialog', d => { prompt = d.message(); d.accept(); });
    const del = a.page.getByRole('button', { name: new RegExp(`Delete conversation with ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).first();
    await del.click();
    await expect(del).toHaveCount(0, { timeout: 15_000 });
    evidence(`confirmation prompt: "${prompt}"`);
    expect(prompt, 'confirmation prompt before deleting').toMatch(/delete|remove|permanent/i);
    await new AdminPage(a.page, '/admin/contact').open();
    expect(await rowsNamed(a.page, name).count(), 'row gone after reload').toBe(0);
    const res = await a.page.request.get(href, { maxRedirects: 0 });
    const body = await res.text();
    evidence(`old detail URL → HTTP ${res.status()}`);
    expect(body, 'deleted message still served').not.toContain(`QA weekly ${STAMP}`);
    const audit = new AuditTrailPage(a.page); await audit.open();
    const rows = (await audit.rows().allInnerTexts()).slice(0, 40).map(r => r.replace(/\s+/g, ' '));
    const entry = rows.find(r => r.includes(id)) ?? rows.find(r => /conversation|contact (message|submission)/i.test(r) && /delet|remov/i.test(r)) ?? '';
    evidence(`audit: ${entry || '(no entry for the deletion)'}`);
    expect(entry, `deletion of conversation ${id} recorded in the Audit Trail`).toMatch(/delet|remov/i);
    await a.close();
  });

  async function captureContact(page: Page): Promise<CapturedAction> {
    const c = new ContactPage(page); await c.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await c.name.fill(NAME('replay-base')); await c.email.fill(QA_EMAIL); await c.message.fill(`QA weekly ${STAMP} replay base (aborted)`);
    return captureAction(page, '/contact', () => c.send.click());
  }

  test(...tc('TC-BS-04-019'), async ({ page, browser }) => {
    const cap = await captureContact(page);
    const variants: Array<[string, CapturedAction]> = [
      ['empty name', setField(setField(cap, 'name', ''), 'message', `QA weekly ${STAMP} v-empty-name`)],
      ['empty email', setField(setField(cap, 'email', ''), 'message', `QA weekly ${STAMP} v-empty-email`)],
      ['invalid email', setField(setField(cap, 'email', 'not-an-email'), 'message', `QA weekly ${STAMP} v-bad-email`)],
      ['100,000-char message', setField(cap, 'message', `QA weekly ${STAMP} v-huge `.padEnd(100_000, 'q'))],
      ['unknown category', setField(setField(cap, 'category', 'qa-not-a-category'), 'message', `QA weekly ${STAMP} v-bad-category`)],
    ];
    for (const [name, a] of variants) {
      const res = await replay(page.request, a, { timeout: 60_000 });
      evidence(`${name} → HTTP ${res.status()}`);
      expect.soft(res.status(), `${name}: no 500`).toBeLessThan(500);
    }
    const a = await adminContact(browser);
    const t = await a.page.locator('main').innerText();
    for (const tag of ['v-empty-name', 'v-empty-email', 'v-bad-email', 'v-bad-category']) expect.soft(t, `${tag} stored`).not.toContain(tag);
    await a.close();
  });

  test(...tc('TC-AP-09-006', 'real contact action replayed with the hidden "company_website" field filled'), async ({ page, browser }) => {
    const cap = await captureContact(page);
    const bot = setField(setField(setField(cap, 'name', NAME('honeypot')), 'message', `QA weekly ${STAMP} honeypot probe`), 'company_website', 'https://qa-spam.example');
    let res = await replay(page.request, bot, { timeout: 60_000 });
    let body = await res.text();
    for (let i = 0; i < 2 && THROTTLED.test(body); i++) {
      evidence(`honeypot replay throttled (attempt ${i + 1}); retrying after 3 min`);
      await page.waitForTimeout(180_000);
      res = await replay(page.request, bot, { timeout: 60_000 });
      body = await res.text();
    }
    evidence(`honeypot replay → HTTP ${res.status()}; ${THROTTLED.test(body) ? 'still throttled' : /thank you/i.test(body) ? 'answered like a success' : 'no success text'}`);
    failIf(THROTTLED.test(body), 'Inconclusive: the contact form was still throttling');
    expect(res.status(), 'no 500').toBeLessThan(500);
    const a = await adminContact(browser);
    expect(await rowsNamed(a.page, NAME('honeypot')).count(), 'honeypot submission listed in admin').toBe(0);
    await a.close();
  });

  test(...tc('TC-BS-04-020', 'forged Origin on the real contact action'), async ({ page, browser }) => {
    const cap = await captureContact(page);
    const res = await replay(page.request, setField(cap, 'name', NAME('csrf')), { origin: 'https://evil.example' });
    evidence(`forged Origin → HTTP ${res.status()}`);
    const a = await adminContact(browser);
    expect(await rowsNamed(a.page, NAME('csrf')).count(), 'cross-origin submission stored').toBe(0);
    await a.close();
  });
});

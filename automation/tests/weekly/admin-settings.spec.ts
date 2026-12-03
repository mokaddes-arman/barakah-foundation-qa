import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { ADMIN_STATE } from '../../src/config/paths';
import { AdminPage, EmailAccountsPage, SettingsPage } from '../../src/pages/admin/AdminPages';

/**
 * WEEKLY Settings + Email Accounts. Every changed value is restored in `finally`. The custom mailbox uses a fake
 * host (smtp.qa.invalid) and is deleted at the end; Noreply/Support mailboxes are never edited.
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 240_000 });

const STAMP = (process.env.QA_RUN_ID || `local${Date.now()}`).replace(/\D/g, '').slice(0, 12);
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });

async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE }); return { ctx, page: await ctx.newPage() };
}
async function orgForm(page: Page) {
  const s = new SettingsPage(page); await s.open();
  const f = page.locator('main form', { has: page.getByRole('button', { name: 'Save organization' }) });
  return { s, f, legal: f.locator('[name="legalName"]'), address: f.locator('[name="mailingAddress"]'), tax: f.locator('[name="taxExemptStatus"]') };
}
async function saveOrg(page: Page, v: { legal?: string; address?: string; tax?: string }): Promise<string> {
  const o = await orgForm(page);
  if (v.legal !== undefined) await o.legal.fill(v.legal);
  if (v.address !== undefined) await o.address.fill(v.address);
  if (v.tax !== undefined) await o.tax.selectOption(v.tax);
  await o.f.getByRole('button', { name: 'Save organization' }).click();
  await page.waitForLoadState('load'); await page.waitForTimeout(1500);
  return (await page.locator('main').innerText()).replace(/\s+/g, ' ');
}
const publicText = async (page: Page, path: string) => {
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}qa=${Date.now()}`);
  return (await page.locator('body').innerText()).replace(/\s+/g, ' ');
};

test.describe('AP-17 Settings (restored after each test)', () => {
  test(...tc('TC-AP-17-002'), async ({ browser }) => {
    const a = await admin(browser);
    const o = await orgForm(a.page);
    const before = { legal: await o.legal.inputValue(), address: await o.address.inputValue() };
    let stored = before.legal;
    try {
      await o.legal.fill('');
      await o.f.getByRole('button', { name: 'Save organization' }).click();
      const blocked = await o.legal.evaluate(e => (e as HTMLInputElement).validity.valueMissing).catch(() => false);
      await a.page.waitForTimeout(1500);
      stored = await (await orgForm(a.page)).legal.inputValue();
      evidence(`blocked by the browser: ${blocked}; stored value afterwards: "${stored}"`);
    } finally {
      if (stored !== before.legal) await saveOrg(a.page, before); // never leave the site without its legal name
    }
    expect(stored, 'empty legal name saved').toBe(before.legal);
    await a.ctx.close();
  });

  test(...tc('TC-AP-17-003', 'legal name + address shown publicly (receipts/emails need a payment / mailbox)'), async ({ browser, page }) => {
    const a = await admin(browser);
    const o = await orgForm(a.page);
    const before = { legal: await o.legal.inputValue(), address: await o.address.inputValue() };
    const qa = { legal: `${before.legal} QA${STAMP.slice(-4)}`, address: `QA Test Address ${STAMP}\nTest City` };
    try {
      await saveOrg(a.page, qa);
      const footer = await publicText(page, '/');
      const contact = await publicText(page, '/contact');
      evidence(`legal name on home: ${footer.includes(qa.legal)}; address on contact: ${contact.includes(`QA Test Address ${STAMP}`)}`);
      expect.soft(contact, 'address published on /contact').toContain(`QA Test Address ${STAMP}`);
      expect.soft(footer + contact, 'legal name used publicly').toContain(qa.legal);
    } finally {
      await saveOrg(a.page, before);
      await a.ctx.close();
    }
    expect(await publicText(page, '/contact'), 'address removed again').not.toContain(`QA Test Address ${STAMP}`);
  });

  test(...tc('TC-AP-18-013', 'approved ↔ application pending: /donate, home, footer and audit (Stripe description, receipts and donor portal need payments)'), async ({ browser, page }) => {
    const a = await admin(browser);
    const o = await orgForm(a.page);
    const before = await o.tax.inputValue();
    const pendingBefore = await publicText(page, '/donate');
    try {
      await saveOrg(a.page, { tax: (await o.tax.locator('option', { hasText: 'approved' }).getAttribute('value'))! });
      const donate = await publicText(page, '/donate');
      const home = await publicText(page, '/');
      evidence(`pending wording before: ${/application pending|pending/i.test(pendingBefore)}; after → /donate pending: ${/application pending/i.test(donate)}, home pending: ${/application pending/i.test(home)}`);
      expect.soft(donate, '/donate still says pending').not.toMatch(/application pending/i);
      expect.soft(home, 'home still says pending').not.toMatch(/application pending/i);
      expect.soft(donate, '/donate shows approved wording').toMatch(/501\(c\)\(3\)/);
    } finally {
      await saveOrg(a.page, { tax: before });
      await a.ctx.close();
    }
    expect(await publicText(page, '/donate'), 'pending wording restored').toMatch(/pending/i);
  });

  test(...tc('TC-BS-01-010', 'same propagation as TC-AP-18-013, checked from the public side incl. footer'), async ({ browser, page }) => {
    const a = await admin(browser);
    const o = await orgForm(a.page);
    const before = await o.tax.inputValue();
    expect(await publicText(page, '/donate'), 'step 1: pending disclosure').toMatch(/pending|no advance assurance/i);
    try {
      await saveOrg(a.page, { tax: (await o.tax.locator('option', { hasText: 'approved' }).getAttribute('value'))! });
      for (const p of ['/donate', '/']) expect.soft(await publicText(page, p), `${p} pending wording gone`).not.toMatch(/application pending/i);
      await page.goto('/'); expect.soft((await page.locator('footer').innerText()).replace(/\s+/g, ' '), 'footer').not.toMatch(/application pending/i);
    } finally {
      await saveOrg(a.page, { tax: before });
      await a.ctx.close();
    }
    expect(await publicText(page, '/donate'), 'step 4: restored').toMatch(/pending/i);
  });

  test(...tc('TC-AP-17-006', 'template copy saved and shown again (the SMTP test email needs mailbox access)'), async ({ browser }) => {
    const a = await admin(browser);
    const s = new SettingsPage(a.page); await s.open(); await s.section('Email templates');
    const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Save template' }) });
    const fields = f.locator('input[type="text"], textarea');
    const before = await fields.evaluateAll(es => es.map(e => (e as HTMLInputElement).value));
    try {
      await fields.nth(0).fill(`QA brand line ${STAMP}`);
      await f.getByRole('button', { name: 'Save template' }).click(); await a.page.waitForTimeout(1500);
      await s.open(); await s.section('Email templates');
      expect(await fields.nth(0).inputValue()).toBe(`QA brand line ${STAMP}`);
    } finally {
      await s.open(); await s.section('Email templates');
      for (const [i, v] of before.entries()) await fields.nth(i).fill(v);
      await f.getByRole('button', { name: 'Save template' }).click(); await a.page.waitForTimeout(1500);
      await a.ctx.close();
    }
  });

  test(...tc('TC-AP-17-011', 'admin preview only (the email half needs mailbox access)'), async ({ browser }) => {
    const a = await admin(browser);
    let dialogs = 0; a.page.on('dialog', d => { dialogs++; d.dismiss(); });
    const s = new SettingsPage(a.page); await s.open(); await s.section('Email templates');
    const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Save template' }) });
    const fields = f.locator('input[type="text"], textarea');
    const before = await fields.evaluateAll(es => es.map(e => (e as HTMLInputElement).value));
    try {
      await fields.nth(1).fill(`QA ${STAMP} <img src=x onerror=alert(1)>`);
      await f.getByRole('button', { name: 'Save template' }).click(); await a.page.waitForTimeout(1500);
      await s.open(); await s.section('Email templates'); await a.page.waitForTimeout(1500);
      expect(dialogs, 'script ran in the admin preview').toBe(0);
    } finally {
      await s.open(); await s.section('Email templates');
      for (const [i, v] of before.entries()) await fields.nth(i).fill(v);
      await f.getByRole('button', { name: 'Save template' }).click(); await a.page.waitForTimeout(1500);
      await s.open(); await s.section('Email templates');
      expect(await fields.evaluateAll(es => es.map(e => (e as HTMLInputElement).value)), 'templates restored').toEqual(before);
      await a.ctx.close();
    }
  });
});

test.describe('AP-16 Email Accounts (custom QA mailbox, deleted at the end)', () => {
  const NAME = `QA Mailbox ${STAMP}`;

  async function form(page: Page) {
    await new AdminPage(page, '/admin/email-accounts/new').open();
    return page.locator('main form', { has: page.getByRole('button', { name: 'Create account' }) });
  }

  test(...tc('TC-AP-16-004'), async ({ browser }) => {
    const a = await admin(browser);
    const f = await form(a.page);
    await f.getByRole('button', { name: 'Create account' }).click();
    await expect(f.locator('[name="name"]')).toHaveJSProperty('validity.valueMissing', true);
    const port = f.locator('[name="port"]');
    await port.fill('70000');
    const tooBig = await port.evaluate(e => !(e as HTMLInputElement).checkValidity());
    await port.fill('');
    await port.pressSequentially('abc');
    evidence(`port 70000 invalid in the field: ${tooBig}; "abc" typed → "${await port.inputValue()}"`);
    expect(await port.inputValue(), 'letters in a numeric port').toBe('');
    await a.ctx.close();
  });

  test(...tc('TC-AP-16-003', 'Custom purpose, fake host, left disabled'), async ({ browser }) => {
    const a = await admin(browser);
    const f = await form(a.page);
    await f.locator('[name="name"]').fill(NAME);
    await f.locator('[name="purpose"]').selectOption({ index: 2 });
    const enabled = f.locator('[name="enabled"]'); if (await enabled.isChecked()) await enabled.uncheck();
    await f.locator('[name="host"]').fill('smtp.qa.invalid');
    await f.locator('[name="port"]').fill('587');
    await f.locator('[name="username"]').fill('qa-mailbox@qa.invalid');
    await f.locator('[name="password"]').fill(`QaMailboxSecret${STAMP}`);
    await f.locator('[name="fromName"]').fill('QA Mailbox');
    await f.locator('[name="fromEmail"]').fill('qa-mailbox@barakahfoundationusa.com'); // server rule: sender must be @barakahfoundationusa.com (disabled + fake host: never sends)
    await f.getByRole('button', { name: 'Create account' }).click();
    await a.page.waitForTimeout(2000);
    const m = new EmailAccountsPage(a.page); await m.open();
    await m.tab('Custom').click();
    const t = await m.bodyText();
    expect(t).toContain(NAME);
    expect(t, 'password shown back').not.toContain(`QaMailboxSecret${STAMP}`);
    await a.ctx.close();
  });

  test(...tc('TC-AP-16-009', 'the QA mailbox: edit page HTML and RSC payload'), async ({ browser }) => {
    const a = await admin(browser);
    const m = new EmailAccountsPage(a.page); await m.open();
    const card = a.page.locator('main :is(li, article, section, div)').filter({ hasText: NAME }).filter({ has: a.page.locator('a[href$="/edit"]') }).last();
    const href = (await card.locator('a[href$="/edit"]').first().getAttribute('href'))!;
    const payloads: string[] = [];
    a.page.on('response', async r => { if (r.url().includes(href.split('/edit')[0])) payloads.push(await r.text().catch(() => '')); });
    const res = await a.page.goto(href);
    payloads.push((await res?.text()) ?? '');
    await expect(a.page.locator('main [name="password"]')).toHaveValue('');
    expect(payloads.join('\n'), 'stored SMTP password in the page/RSC payload').not.toContain(`QaMailboxSecret${STAMP}`);
    await a.ctx.close();
  });

  test(...tc('TC-AP-16-007', 'fake host + wrong password, test send to a QA address'), async ({ browser }) => {
    const a = await admin(browser);
    const m = new EmailAccountsPage(a.page); await m.open();
    const card = a.page.locator('main :is(li, article, section, div)').filter({ hasText: NAME }).filter({ has: a.page.locator('input[name="testTo"]') }).last();
    await card.locator('input[name="testTo"]').fill('qa-smtp-test@example.com');
    const errors: string[] = []; a.page.on('pageerror', e => errors.push(e.message));
    await card.getByRole('button', { name: 'Send test' }).click();
    await a.page.waitForTimeout(8000);
    const t = (await a.page.locator('main').innerText()).replace(/\s+/g, ' ');
    const msg = t.match(/[^.]*(fail|error|could not|authentication|ENOTFOUND|connect|disabled)[^.]*\./i)?.[0] ?? '';
    evidence(`test send result: "${msg}"`);
    expect(msg, 'clear error shown').not.toBe('');
    expect(errors, 'page crashed').toEqual([]);
    await a.ctx.close();
  });

  test(...tc('TC-AP-16-010'), async ({ browser }) => {
    const a = await admin(browser);
    a.page.on('dialog', d => d.accept());
    const m = new EmailAccountsPage(a.page); await m.open();
    const card = a.page.locator('main :is(li, article, section, div)').filter({ hasText: NAME }).filter({ has: a.page.getByRole('button', { name: 'Delete' }) }).last();
    await card.getByRole('button', { name: 'Delete' }).click();
    await a.page.waitForTimeout(2500);
    await m.open();
    expect(await m.bodyText()).not.toContain(NAME);
    expect((await m.bodyText()).match(/ENABLED (\d+)/)?.[1], 'enabled count unchanged by the custom mailbox').toBe('2');
    await a.ctx.close();
  });
});

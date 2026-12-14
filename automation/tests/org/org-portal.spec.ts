import type { BrowserContext } from '@playwright/test';
import { account, accountProblem } from '../../src/config/accounts';
import { failIf } from '../../src/utils/blocked';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ORG_B_STATE } from '../../src/config/paths';
import { OrgLoginPage, ORG_NAV, ORG_ROUTES } from '../../src/pages/org/OrgPages';
import { overflowSweep } from '../../src/utils/layout';

/**
 * Signed-in organization portal (QA org, approved). View-only: nothing is submitted or uploaded.
 * Tests that sign in/out use their own fresh session so the shared session stays valid.
 */
test.describe('OP-02 Session', () => {
  test(...tc('TC-OP-02-001'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const login = new OrgLoginPage(await ctx.newPage());
    await login.open();
    await login.signIn(env.ORG_EMAIL, env.ORG_PASSWORD);
    await expect(login.page).toHaveURL(/\/organization\/?$/);
    await expect(login.page.getByText(/Status:\s*Approved/)).toBeVisible();
    for (const n of ORG_NAV) await expect(login.page.locator(`a[href="${ORG_ROUTES[n]}"]`).first(), n).toBeVisible();
    await ctx.close();
  });

  test(...tc('TC-OP-02-008'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const page = await ctx.newPage();
    const login = new OrgLoginPage(page);
    await login.open();
    await login.signIn(env.ORG_EMAIL, env.ORG_PASSWORD);
    await expect(page).toHaveURL(/\/organization\/?$/);
    await page.goto('/organization/funds');
    await page.getByRole('button', { name: /sign out/i }).first().click();
    await expect(page).toHaveURL(/\/organization\/login|\/$/);
    await page.goBack();
    await page.reload();
    await expect(page, 'back + reload after sign-out shows no portal page').toHaveURL(/\/organization\/login/);
    await expect(page.getByText('Fund Receipts')).toHaveCount(0);
    await ctx.close();
  });

  test(...tc('TC-OP-02-013'), async ({ page }) => {
    for (const [p, login] of [['/admin', '/admin/login'], ['/portal', '/portal/login']]) {
      await page.goto(p);
      await expect(page, `${p} with an org session`).toHaveURL(new RegExp(login.replace(/\//g, '\\/')));
    }
  });

  test(...tc('TC-OP-02-016'), async ({ page, context }) => {
    await page.goto('/organization');
    const cookies = (await context.cookies()).filter(c => /session|auth|token/i.test(c.name));
    expect(cookies.length, 'a session cookie exists').toBeGreaterThan(0);
    for (const c of cookies) {
      expect.soft(c.httpOnly, `${c.name} HttpOnly`).toBe(true);
      expect.soft(c.secure, `${c.name} Secure`).toBe(true);
      expect.soft(['Lax', 'Strict'], `${c.name} SameSite=${c.sameSite}`).toContain(c.sameSite);
    }
    const readable = await page.evaluate(() => document.cookie);
    for (const c of cookies) expect.soft(readable, `${c.name} readable from JS`).not.toContain(c.name + '=');
  });
});

test.describe('OP-04 / OP-11 Portal shell', () => {
  test(...tc('TC-OP-04-019'), async ({ page }) => {
    await page.goto('/organization/pending');
    await expect(page).toHaveURL(/\/organization\/?$/);
  });

  test(...tc('TC-OP-11-001'), async ({ orgHome }) => {
    await orgHome.open();
    const hrefs = await orgHome.navHrefs();
    expect(hrefs).toEqual(expect.arrayContaining(Object.values(ORG_ROUTES)));
    await expect(orgHome.signOut).toBeVisible();
  });

  test(...tc('TC-OP-11-002'), async ({ orgHome, page }) => {
    const headings: Record<string, RegExp> = {
      Home: /Overview/, Profile: /Institution Profile/, Children: /Child Profiles/, Updates: /Program Updates/,
      Funds: /Fund Receipts/, Documents: /Documents/, Messages: /Messages/,
    };
    const errors: string[] = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    for (const n of ORG_NAV) {
      await orgHome.open();
      await orgHome.navLink(n).click();
      await expect(page, n).toHaveURL(new RegExp(ORG_ROUTES[n] + '$'));
      await expect(page.getByText(headings[n]).first(), `${n} heading`).toBeVisible();
    }
    expect(errors, 'console errors in the portal').toEqual([]);
  });
});

test.describe('OP-05 … OP-10 Portal pages (view only)', () => {
  test(...tc('TC-OP-05-001'), async ({ orgChildren: c, page }) => {
    await c.open();
    for (const h of ['Public ID', 'Age', 'Program', 'Consent doc', 'Stage']) await expect.soft(c.table.getByText(h, { exact: true }), h).toBeVisible();
    await c.openForm.click();
    // Section titles are uppercased by CSS; match the DOM text exactly, case-insensitively.
    for (const s of [/^Private identity information$/i, /^Proposed public profile$/i, /^Consent$/i, /^Photo \(optional\)$/i]) await expect.soft(page.getByText(s).first(), String(s)).toBeVisible();
    for (const n of ['fullLegalName', 'dateOfBirth', 'guardianInfo', 'age', 'city', 'country', 'program', 'story', 'consent', 'photo']) await expect.soft(c.field(n), n).toBeAttached();
    await expect(page.getByRole('button', { name: /submit for review/i })).toBeVisible();
    await expect(c.hideForm).toBeVisible();
  });

  test(...tc('TC-OP-05-004', 'UI half: input constraints only, nothing submitted'), async ({ orgChildren: c }) => {
    await c.open();
    await c.openForm.click();
    const age = c.field('age');
    await expect(age).toHaveAttribute('min', '0');
    await expect(age).toHaveAttribute('max', '25');
    for (const [v, valid] of [['-1', false], ['0', true], ['25', true], ['26', false], ['2.5', false]] as const) {
      await age.fill(v);
      expect.soft(await age.evaluate(e => (e as HTMLInputElement).validity.valid), `age ${v}`).toBe(valid);
    }
  });

  test(...tc('TC-OP-05-028'), async ({ orgChildren: c }) => {
    await c.open();
    await c.openForm.click();
    const first = (await c.field('country').locator('option').allInnerTexts()).map(s => s.trim()).filter(s => !/^Choose/.test(s)).slice(0, 3);
    expect(first, 'first countries in the child form').toEqual(['Bangladesh', 'Pakistan', 'United States']);
  });

  test(...tc('TC-OP-08-001'), async ({ orgDocuments: d, page }) => {
    await d.open();
    expect((await d.category.locator('option').allInnerTexts()).map(s => s.trim()))
      .toEqual(['Choose a type', 'Receipt', 'Acknowledgment', 'Expense record', 'Periodic report']);
    await expect(d.file).toHaveAttribute('accept', /\.pdf.*\.jpg.*\.png.*\.webp/);
    await expect(page.getByText('PDF, JPG, PNG or WebP, up to 10 MB.').first()).toBeVisible();
    await expect(d.upload).toBeVisible();
  });

  test(...tc('TC-OP-09-001'), async ({ orgMessages: m, page }) => {
    await m.open();
    expect((await m.category.locator('option').allInnerTexts()).map(s => s.trim()))
      .toEqual(['Choose a category', 'Document request', 'Fund receipt question', 'Child profile status', 'Safeguarding concern']);
    await expect(m.body).toHaveAttribute('maxlength', '5000');
    await expect(page.getByText(/A safeguarding concern routes straight to Compliance/)).toBeVisible();
    await expect(m.send).toBeVisible();
  });

  test(...tc('TC-OP-10-001'), async ({ orgProfile: p, page }) => {
    await p.open();
    await expect(p.legalName).toBeDisabled();
    await expect(p.registrationNumber).toBeDisabled();
    await expect(page.getByText(/changed by Barakah staff/)).toBeVisible();
    for (const n of ['physicalAddress', 'authorizedContactName', 'authorizedContactPhone', 'authorizedContactEmail']) await expect.soft(p.field(n), n).toBeEditable();
    await expect(p.propose).toBeVisible();
    await expect(page.getByText(/cannot be edited here/)).toBeVisible();
  });

  test(...tc('TC-OP-10-005'), async ({ page }) => {
    const found: string[] = [];
    for (const r of Object.values(ORG_ROUTES)) {
      await page.goto(r);
      if (await page.getByText(/change (your )?password/i).count()) found.push(r);
    }
    expect(found.length, 'an in-portal "change password" option exists somewhere in the org portal').toBeGreaterThan(0);
  });
});

test.describe('OP-13 / OP-14 Accessibility & responsive (signed in)', () => {
  test(...tc('TC-OP-13-016', 'children list markup (no data rows yet)'), async ({ orgChildren: c }) => {
    await c.open();
    await expect(c.table).toBeVisible();
    expect(await c.table.locator('th').count(), 'table header cells').toBeGreaterThanOrEqual(5);
  });

  test(...tc('TC-OP-14-007'), async ({ orgHome, page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await orgHome.open();
    for (const n of ORG_NAV) {
      await expect(orgHome.navLink(n), `${n} reachable at 360 px`).toBeVisible();
    }
    await orgHome.navLink('Funds').click();
    await expect(page).toHaveURL(/\/organization\/funds$/);
    expect(await orgHome.horizontalOverflow()).toBe(0);
  });

  test(...tc('TC-OP-14-008'), async ({ page }) => {
    const problems = await overflowSweep(page, ['/organization/children', '/organization/funds', '/organization/documents', '/organization/messages', '/organization/profile'], [360]);
    expect(problems).toEqual([]);
  });
});

/**
 * Empty-state cases run as a FRESH organization (account qa-fresh-org-1: approved, no children, receipts, documents or
 * messages; created by tests/setup/provision.setup.ts). QA Org A and B accumulate data from the weekly flows, so they cannot show
 * these states; a fresh org always can, and nothing here ever skips.
 */
test.describe('Empty states (fresh QA organization)', () => {
  test.use({ storageState: account('qa-fresh-org-1').state });
  test.beforeEach(() => { const why = accountProblem(account('qa-fresh-org-1')); failIf(why, why || ''); });

  test(...tc('TC-OP-06-015', 'UI half: locked message, on a fresh QA organization (no approved child)'), async ({ orgUpdates, page }) => {
    await orgUpdates.open();
    await expect(page.getByText('Updates can be sent once Barakah has approved at least one child profile.')).toBeVisible();
    await expect(page.locator('main form textarea')).toHaveCount(0);
  });

  test(...tc('TC-OP-07-009', 'empty states on a fresh QA organization (no distributions, no receipts)'), async ({ orgFunds, page }) => {
    await orgFunds.open();
    await expect(page.getByText('Confirm receipt').first()).toBeVisible();
    await expect(page.getByText('No distributions are waiting for confirmation.')).toBeVisible();
    await expect(page.getByText('No confirmed receipts yet.')).toBeVisible();
  });

  test(...tc('TC-OP-09-006', 'empty state on a fresh QA organization (no messages)'), async ({ orgMessages: m, page }) => {
    await m.open();
    await expect(page.getByText('No messages yet.')).toBeVisible();
  });
});

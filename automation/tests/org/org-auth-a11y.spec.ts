import { devices, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { OrgForgotPasswordPage, OrgLoginPage, OrgMessagesPage, OrgPortalPage, OrgRegisterPage, ORG_NAV, ORG_ROUTES } from '../../src/pages/org/OrgPages';
import { AuditTrailPage } from '../../src/pages/admin/AdminPages';
import { formatAxe, seriousViolations } from '../../src/utils/a11y';
import { horizontalOverflow } from '../../src/utils/layout';
import { clippedText, smallTargets, tabWalk, TEXT_SPACING_CSS } from '../../src/utils/keyboard';

/**
 * Org portal sign-in edge cases, reset neutrality, error handling, accessibility and responsive checks.
 * Signed-in cases sign in fresh as QA Org B (org sessions are short-lived, and Org A may be throttled by the
 * security project). Nothing is submitted except sign-in / reset requests.
 */
test.use(LOGGED_OUT);

const AUTH_PAGES = ['/organization/login', '/organization/register', '/organization/forgot-password'];
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });

async function signInB(browser: Browser, opts: Parameters<Browser['newContext']>[0] = {}, email = env.get('ORG_B_EMAIL')): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, ...opts });
  const page = await ctx.newPage();
  const l = new OrgLoginPage(page);
  await l.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await l.signIn(email, env.get('ORG_B_PASSWORD'));
  await page.waitForURL(u => !u.pathname.startsWith('/organization/login'), { timeout: 30_000 });
  return { ctx, page };
}

test.describe('OP-02 Sign-in edge cases (Org B)', () => {
  test(...tc('TC-OP-02-011'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } }); const page = await ctx.newPage();
    await page.goto('/organization/funds');
    await expect(page).toHaveURL(/\/organization\/login/);
    const l = new OrgLoginPage(page);
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await l.signIn(env.get('ORG_B_EMAIL'), env.get('ORG_B_PASSWORD'));
    await page.waitForURL(u => !u.pathname.startsWith('/organization/login'));
    expect(new URL(page.url()).pathname, 'returned to the requested page').toBe('/organization/funds');
    await ctx.close();
  });

  test(...tc('TC-OP-02-012'), async ({ browser }) => {
    for (const q of ['?next=https://evil.example', '?callbackURL=//evil.example', '?redirect=https%3A%2F%2Fevil.example']) {
      const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } }); const page = await ctx.newPage();
      await page.goto(`/organization/login${q}`);
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      await new OrgLoginPage(page).signIn(env.get('ORG_B_EMAIL'), env.get('ORG_B_PASSWORD'));
      await page.waitForURL(u => !u.pathname.startsWith('/organization/login'), { timeout: 30_000 }).catch(() => undefined);
      expect.soft(new URL(page.url()).host, `after ${q}`).toBe(new URL(env.BASE_URL).host);
      await ctx.close();
    }
  });

  test(...tc('TC-OP-02-014', 'admin half (donor half needs a verified donor account)'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE }); const page = await ctx.newPage();
    const res = await page.goto('/organization/children');
    await expect(page).toHaveURL(/\/organization\/login/);
    expect(await res?.text() || '', 'no org data in the response').not.toMatch(/Child Profiles|Pending review \d/);
    await ctx.close();
  });

  test(...tc('TC-OP-02-015', 'donor email + password at the org login'), async ({ orgLogin: l, page }) => {
    await l.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await l.signIn(env.DONOR_EMAIL, env.get('DONOR_PASSWORD'));
    await expect(page.getByText('Invalid email or password.')).toBeVisible();
    await expect(page).toHaveURL(/\/organization\/login/);
  });

  test(...tc('TC-OP-02-006', 'audit rows for org sign-in failures carry no typed email or password'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE });
    const a = new AuditTrailPage(await ctx.newPage()); await a.open();
    const rows = (await a.rows().allInnerTexts()).filter(r => /Organization sign-in failed/i.test(r));
    evidence(`${rows.length} "Organization sign-in failed" row(s) on page 1`);
    expect(rows.length, 'failed org sign-ins are audited').toBeGreaterThan(0);
    for (const r of rows) {
      expect.soft(r, 'no typed email').not.toMatch(/@/);
      expect.soft(r, 'no typed password').not.toMatch(/Wrong-|password:/i);
    }
    await ctx.close();
  });

  test(...tc('TC-OP-02-017', 'session end simulated by deleting the cookie (measured lifetime is recorded in NOTES)'), async ({ browser }) => {
    const { ctx, page } = await signInB(browser);
    await ctx.clearCookies();
    await new OrgPortalPage(page).navLink('Children').click();
    await expect(page).toHaveURL(/\/organization\/login/, { timeout: 30_000 });
    expect(await page.locator('body').innerText()).not.toMatch(/application error|something went wrong/i);
    await ctx.close();
  });

  test(...tc('TC-OP-02-019', 'Chromium network throttling (slow 3G-like)'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } }); const page = await ctx.newPage();
    const l = new OrgLoginPage(page); await l.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 1500, downloadThroughput: 50_000, uploadThroughput: 25_000 });
    let posts = 0;
    page.on('request', r => { if (r.method() === 'POST' && r.url().includes('/organization/login')) posts++; });
    await l.email.fill(env.get('ORG_B_EMAIL')); await l.password.input.fill(env.get('ORG_B_PASSWORD'));
    await l.submit.click();
    await l.submit.click({ timeout: 500, force: true }).catch(() => undefined); // second click while busy
    await expect(l.submit).toHaveText(/signing in/i, { timeout: 5_000 });
    await expect(l.submit).toBeDisabled();
    await page.waitForURL(u => !u.pathname.startsWith('/organization/login'), { timeout: 60_000 });
    expect(posts, 'sign-in requests sent').toBe(1);
    await ctx.close();
  });

  test(...tc('TC-OP-02-024'), async ({ browser }) => {
    const { ctx, page } = await signInB(browser, {}, `  ${env.get('ORG_B_EMAIL').toUpperCase()}  `);
    await expect(page).toHaveURL(/\/organization\/?$/);
    await ctx.close();
  });

  test(...tc('TC-OP-02-025', 'two Chromium contexts stand in for two browsers'), async ({ browser }) => {
    const one = await signInB(browser);
    const two = await signInB(browser);
    const oneAfterTwo = (await one.ctx.request.get('/organization', { maxRedirects: 0 })).status();
    await new OrgPortalPage(one.page).signOut.click();
    await expect(one.page).toHaveURL(/\/organization\/login|\/$/);
    const twoAfterSignOut = (await two.ctx.request.get('/organization', { maxRedirects: 0 })).status();
    evidence(`session 1 after session 2 signed in: HTTP ${oneAfterTwo}; session 2 after session 1 signed out: HTTP ${twoAfterSignOut}`);
    expect(twoAfterSignOut, 'signing out in one browser ended the other session').toBe(200);
    await one.ctx.close(); await two.ctx.close();
  });
});

test.describe('OP-03 Reset neutrality', () => {
  async function requestReset(page: Page, email: string): Promise<{ text: string; ms: number }> {
    const f = new OrgForgotPasswordPage(page); await f.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await f.email.fill(email);
    const t0 = Date.now();
    const done = page.waitForResponse(r => r.request().method() === 'POST', { timeout: 30_000 });
    await f.submit.click();
    await done;
    const ms = Date.now() - t0;
    await page.waitForTimeout(1000);
    const main = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    return { text: main.replace(email, '<email>'), ms };
  }

  test(...tc('TC-OP-03-004', 'response text and timing compared with a registered QA email (Org B)'), async ({ page }) => {
    const known = await requestReset(page, env.get('ORG_B_EMAIL'));
    const unknown = await requestReset(page, `qa-nobody-${Date.now()}@example.com`);
    evidence(`registered: ${known.ms} ms; unregistered: ${unknown.ms} ms; message: "${unknown.text.slice(0, 140)}"`);
    expect(unknown.text).toBe(known.text);
    expect(Math.abs(known.ms - unknown.ms), 'timing difference (ms)').toBeLessThan(1500);
  });

  test(...tc('TC-OP-03-016', 'mailbox state unknown to the test: checks a neutral, error-free confirmation'), async ({ page }) => {
    const r = await requestReset(page, env.get('ORG_B_EMAIL'));
    expect(r.text).not.toMatch(/error|failed|could not|went wrong/i);
    expect(r.text, 'nothing claims the email definitely arrived').not.toMatch(/has been sent to your inbox|check your inbox now/i);
  });

  test(...tc('TC-OP-03-017', 'forgot form only (the reset form needs a valid emailed token)'), async ({ page, context }) => {
    const f = new OrgForgotPasswordPage(page); await f.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 1500, downloadThroughput: 50_000, uploadThroughput: 25_000 });
    await f.email.fill(`qa-nobody-${Date.now()}@example.com`);
    await f.submit.click();
    await expect(f.submit).toHaveText(/sending/i, { timeout: 5_000 });
    await expect(f.submit).toBeDisabled();
  });
});


/** Makes the next client-side navigation to `path` fail to render (corrupt RSC payload) → the route error boundary. */
async function breakNextNavigation(page: Page, path: string) {
  await page.route(u => u.pathname === path, async (route, req) => {
    const h = await req.allHeaders();
    if (h['rsc'] === '1' || h['next-router-state-tree']) return route.fulfill({ status: 200, contentType: 'text/x-component', body: '0:I["broken-module-qa",[],"default"]\n1:{"qa":"$Z"}\n' });
    return route.continue();
  });
}

test.describe('OP-11 / OP-13 Error boundary (Org B)', () => {
  // A corrupt RSC payload is the strongest error we can force from outside. Observed 2026-11-30: the app recovers by
  // doing a full page load instead of showing the boundary. Both outcomes are acceptable; the boundary UI itself then
  // needs a real server-side error (dev/manual).
  async function forceError(page: Page, label: 'Funds' | 'Documents'): Promise<boolean> {
    await breakNextNavigation(page, ORG_ROUTES[label]);
    await new OrgPortalPage(page).navLink(label).click().catch(() => undefined);
    const boundary = page.getByRole('heading', { name: /something went wrong/i });
    const shown = await boundary.waitFor({ timeout: 10_000 }).then(() => true, () => false);
    evidence(shown ? 'error boundary shown' : `no boundary: the app recovered with a full load of ${new URL(page.url()).pathname}`);
    return shown;
  }

  test(...tc('TC-OP-11-003', 'corrupt RSC payload on a client-side navigation; boundary checked when it appears, graceful recovery otherwise'), async ({ browser }) => {
    const { ctx, page } = await signInB(browser);
    const shown = await forceError(page, 'Funds');
    expect(await page.locator('body').innerText(), 'no stack trace').not.toMatch(/at \w+ \(|node_modules|\.tsx?:\d+/);
    if (shown) {
      for (const b of [/try again/i, /portal home/i, /sign out/i]) await expect.soft(page.getByRole('button', { name: b }).or(page.getByRole('link', { name: b })).first()).toBeVisible();
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.getByRole('button', { name: /try again/i }).click();
      await expect(page.getByRole('heading', { name: /something went wrong/i })).toBeHidden({ timeout: 30_000 });
    } else {
      await expect(page).toHaveURL(/\/organization\/funds$/);
      await expect(page.getByRole('heading', { name: 'Fund Receipts' })).toBeVisible();
    }
    await ctx.close();
  });

  test(...tc('TC-OP-13-017', 'focus checked when the boundary appears; otherwise the recovered page keeps a usable focus order'), async ({ browser }) => {
    const { ctx, page } = await signInB(browser);
    const shown = await forceError(page, 'Documents');
    if (shown) {
      const focused = await page.evaluate(() => { const e = document.activeElement as HTMLElement; return `${e.tagName} ${e.getAttribute('role') || ''} ${e.innerText?.slice(0, 40) || ''}`; });
      expect.soft(focused, 'focus moved to the error heading/announcement').toMatch(/something went wrong|alert/i);
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => (document.activeElement as HTMLElement).innerText), 'buttons reachable by keyboard').toMatch(/try again|portal home|sign out/i);
    } else {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.tagName), 'keyboard focus works after recovery').not.toBe('BODY');
    }
    await ctx.close();
  });
});

test.describe('OP-13 Accessibility (auth pages)', () => {
  test(...tc('TC-OP-13-002'), async ({ page }) => {
    const problems: string[] = [];
    for (const p of AUTH_PAGES) {
      await page.goto(p); await page.waitForLoadState('load');
      for (const s of await tabWalk(page, 30)) {
        if (!s.visibleIndicator) problems.push(`${p}: no focus indicator on ${s.tag} "${s.name}"`);
        if (s.obscured) problems.push(`${p}: ${s.tag} "${s.name}" covered when focused`);
      }
    }
    expect(problems).toEqual([]);
  });

  test(...tc('TC-OP-13-005', 'non-existent email (never a real account) for the error; busy state under throttling'), async ({ orgLogin: l, page, context }) => {
    await l.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await l.signIn(`qa-a11y-${Date.now()}@example.com`, 'Wrong-Password-123');
    const err = page.getByText('Invalid email or password.');
    await expect(err).toBeVisible();
    const live = await err.evaluate(e => !!e.closest('[role="alert"],[role="status"],[aria-live]'));
    expect.soft(live, 'error is in a live region (role=alert/status or aria-live)').toBe(true);
    expect.soft(await page.evaluate(() => document.activeElement?.tagName), 'focus not yanked away from the form').not.toBe('BODY');
    await l.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 1500, downloadThroughput: 50_000, uploadThroughput: 25_000 });
    await l.email.fill(`qa-a11y-${Date.now()}@example.com`); await l.password.input.fill('Wrong-Password-123');
    await l.submit.click();
    await expect.soft.poll(() => l.submit.evaluate(b => b.getAttribute('aria-busy') === 'true' || !!b.closest('[aria-live]') || /signing in/i.test((b as HTMLElement).innerText)),
      { message: '"Signing in…" exposed (text change / aria-busy / live region)', timeout: 5_000 }).toBe(true);
  });

  test(...tc('TC-OP-13-007'), async ({ orgRegister: r, page }) => {
    await r.open();
    expect(await r.optgroupLabels()).toEqual(['Where Barakah works', 'All countries']);
    await r.country.focus();
    await page.keyboard.type('Pak');
    await expect(r.country).toHaveValue(/Pakistan|PK/);
  });

  test(...tc('TC-OP-13-008'), async ({ orgRegister: r, page }) => {
    await r.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await expect(r.consent).toHaveAccessibleName(/I agree to the Terms of Use and Privacy Policy/i);
    const label = page.locator(`label:has(input[name="consent"]), label[for="${await r.consent.getAttribute('id')}"]`).first();
    await label.locator('xpath=.//text()[normalize-space()][1]/..').first().click({ position: { x: 2, y: 2 } }).catch(async () => label.click({ position: { x: 30, y: 5 } }));
    await expect(r.consent, 'clicking the label text toggles the box').toBeChecked();
    const links = label.locator('a');
    expect(await links.count(), 'Terms / Privacy links inside the label').toBeGreaterThanOrEqual(2);
    for (const a of await links.all()) expect.soft(await a.evaluate(e => (e as HTMLElement).tabIndex), 'link focusable').toBeGreaterThanOrEqual(0);
  });

  test(...tc('TC-OP-13-010', 'axe color-contrast on login, register, forgot'), async ({ page }) => {
    const report: string[] = [];
    for (const p of AUTH_PAGES) {
      await page.goto(p); await page.waitForLoadState('load');
      report.push(formatAxe(p, await seriousViolations(page, { rules: ['color-contrast'] })));
    }
    expect(report.filter(Boolean).join('\n')).toBe('');
  });

  test(...tc('TC-OP-13-012'), async ({ page }) => {
    const clipped: string[] = [];
    for (const p of AUTH_PAGES) {
      await page.goto(p); await page.waitForLoadState('load');
      await page.addStyleTag({ content: TEXT_SPACING_CSS });
      clipped.push(...(await clippedText(page.locator('main button, main a, main label, main p, main span'))).map(c => `${p}: ${c}`));
    }
    expect(clipped).toEqual([]);
  });

  test(...tc('TC-OP-13-013', 'buttons and block links; the 16 px consent box passes through its label'), async ({ orgRegister: r, page }) => {
    const small: string[] = [];
    for (const p of AUTH_PAGES) {
      await page.goto(p); await page.waitForLoadState('load');
      small.push(...(await smallTargets(page.locator('main button, main a, main input[type="checkbox"]:not([name="consent"])'))).map(s => `${p}: ${s}`));
    }
    expect(small).toEqual([]);
    await r.open();
    const labelled = await r.consent.evaluate(e => !!(e as HTMLInputElement).labels?.length);
    expect(labelled, 'consent checkbox has a <label> hit area').toBe(true);
  });

  test(...tc('TC-OP-13-015', 'Org B: labelled file inputs; chosen file name shown (nothing uploaded)'), async ({ browser }) => {
    const { ctx, page } = await signInB(browser);
    const problems: string[] = [];
    for (const [path, open] of [['/organization/children', true], ['/organization/documents', false], ['/organization/profile', false]] as const) {
      await page.goto(path); await page.waitForLoadState('load');
      if (open) await page.getByRole('button', { name: /submit new child profile/i }).click().catch(() => undefined);
      // Returned profiles render their own forms; check the new-submission form and the page-level upload forms.
      const scope = open ? page.locator('main form', { has: page.getByRole('button', { name: 'Submit for review', exact: true }) }) : page.locator('main');
      for (const input of await scope.locator('input[type="file"]').all()) {
        const info = await input.evaluate(e => ({
          name: (e as HTMLInputElement).labels?.[0]?.innerText.trim() || e.getAttribute('aria-label') || '',
          native: getComputedStyle(e).opacity !== '0' && (e as HTMLElement).offsetWidth > 20,
          field: e.getAttribute('name'),
        }));
        if (!info.name) problems.push(`${path}: file input "${info.field}" has no label`);
        if (!info.native) {
          // Custom-styled picker: the chosen file name must be shown in the page (native inputs announce it themselves).
          await input.setInputFiles({ name: 'qa-a11y-check.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') });
          if (!(await page.locator('main').innerText()).includes('qa-a11y-check.pdf')) problems.push(`${path}: chosen file name not shown for custom picker "${info.field}"`);
        }
      }
    }
    expect(problems).toEqual([]);
    await ctx.close();
  });

  test(...tc('TC-OP-13-018', 'proxy: Org B message draft, cookie deleted mid-form, sign in again'), async ({ browser }) => {
    const { ctx, page } = await signInB(browser);
    const m = new OrgMessagesPage(page); await m.open();
    await m.category.selectOption({ label: 'Document request' });
    await m.body.fill('QA session-timeout draft (never sent)');
    const warned = await page.getByText(/session (will )?expire|still there|stay signed in/i).count();
    await ctx.clearCookies();
    await m.send.click();
    await expect(page).toHaveURL(/\/organization\/login/, { timeout: 30_000 }).catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    if (/\/organization\/login/.test(page.url())) await new OrgLoginPage(page).signIn(env.get('ORG_B_EMAIL'), env.get('ORG_B_PASSWORD'));
    await page.waitForURL(u => !u.pathname.startsWith('/organization/login'), { timeout: 30_000 });
    await m.open();
    const kept = (await m.body.inputValue()).includes('QA session-timeout draft');
    evidence(`expiry warning shown: ${warned > 0}; draft kept after re-login: ${kept}`);
    expect(warned > 0 || kept, 'no warning before expiry and the draft is lost').toBe(true);
    expect(await m.main.innerText(), 'draft was not sent').not.toContain('QA session-timeout draft');
    await ctx.close();
  });

  test(...tc('TC-OP-13-019', 'automated proxy: axe name/role/state rules on login and register; real NVDA/VoiceOver pass stays manual'), async ({ page }) => {
    const rules = ['label', 'button-name', 'link-name', 'select-name', 'aria-valid-attr-value', 'aria-required-attr', 'form-field-multiple-labels', 'autocomplete-valid'];
    const report: string[] = [];
    for (const p of ['/organization/login', '/organization/register']) {
      await page.goto(p); await page.waitForLoadState('load');
      report.push(formatAxe(p, await seriousViolations(page, { rules })));
    }
    expect(report.filter(Boolean).join('\n')).toBe('');
    await page.goto('/organization/register');
    await expect(page.getByText('As shown on your registration documents.')).toBeVisible();
  });
});

test.describe('OP-14 Responsive (emulated phones)', () => {
  test(...tc('TC-OP-14-004', 'input types at 390 px with ~500 px usable height (keyboard up); real-phone keyboards stay manual'), async ({ orgRegister: r, page }) => {
    await page.setViewportSize({ width: 390, height: 500 });
    await r.open();
    await expect(r.email).toHaveAttribute('type', 'email');
    await expect(r.phone).toHaveAttribute('type', 'tel');
    await expect(r.password).toHaveAttribute('type', 'password');
    // Tap like a user (headless Chromium does not scroll on a scripted focus()), then check the field is in the
    // reduced viewport and not covered by a sticky header.
    for (const f of [r.email, r.phone, r.password]) {
      await f.tap().catch(() => f.click());
      const problem = await f.evaluate(e => {
        const r = e.getBoundingClientRect();
        if (r.top < -1 || r.bottom > innerHeight + 1) return `outside the viewport (top ${Math.round(r.top)}, bottom ${Math.round(r.bottom)}, height ${innerHeight})`;
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (hit && hit !== e && !e.contains(hit) && !hit.contains(e)) return `covered by ${hit.tagName.toLowerCase()} "${(hit.getAttribute('aria-label') || hit.textContent || '').trim().slice(0, 40)}"`;
        return '';
      });
      expect.soft(problem, `${await f.getAttribute('name')} when focused`).toBe('');
    }
  });

  test(...tc('TC-OP-14-005', 'viewport rotation in Chromium'), async ({ orgRegister: r, page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await r.open();
    await r.legalName.fill('QA Rotation Org (not submitted)');
    await r.contactName.fill('QA Rotation Contact');
    await r.contactName.scrollIntoViewIfNeeded();
    const yBefore = await page.evaluate(() => window.scrollY);
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(400);
    await expect(r.legalName).toHaveValue('QA Rotation Org (not submitted)');
    await expect(r.contactName).toHaveValue('QA Rotation Contact');
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    if (yBefore > 0) expect.soft(await page.evaluate(() => window.scrollY), 'no jump to the top').toBeGreaterThan(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(r.legalName).toHaveValue('QA Rotation Org (not submitted)');
  });

  test(...tc('TC-OP-14-006', 'iPhone 13 emulation; the native picker itself stays manual'), async ({ browser }) => {
    const ctx = await browser.newContext({ ...devices['iPhone 13'] });
    const r = new OrgRegisterPage(await ctx.newPage()); await r.open();
    expect(await r.optgroupLabels()).toEqual(['Where Barakah works', 'All countries']);
    await r.country.selectOption({ label: 'Pakistan' });
    await r.legalName.click();
    expect(await r.country.locator('option:checked').innerText()).toBe('Pakistan');
    await ctx.close();
  });
});

for (const device of ['iPhone 13', 'Pixel 7'] as const) {
  test.describe(`OP-14 Real-device smoke (emulated ${device})`, () => {
    test(...tc('TC-OP-14-010', `${device} emulation in Chromium with Org B; real hardware stays manual`), async ({ browser }) => {
      test.setTimeout(120_000);
      const { ctx, page } = await signInB(browser, devices[device]);
      const problems: string[] = [];
      for (const n of ORG_NAV) {
        const res = await page.goto(ORG_ROUTES[n]); await page.waitForLoadState('load');
        if (res?.status() !== 200) problems.push(`${n}: HTTP ${res?.status()}`);
        const px = await horizontalOverflow(page);
        if (px > 1) problems.push(`${n}: scrolls ${px}px sideways`);
        const tiny = await page.locator('main input:visible, main select:visible, main textarea:visible').evaluateAll(es => es
          .filter(e => parseFloat(getComputedStyle(e).fontSize) < 16).map(e => `${e.getAttribute('name')} ${getComputedStyle(e).fontSize}`));
        if (tiny.length) problems.push(`${n}: inputs under 16 px (iOS zooms on focus): ${tiny.join(', ')}`);
      }
      expect.soft(problems).toEqual([]);
      await page.goto('/organization');
      await new OrgPortalPage(page).signOut.click();
      await expect(page).toHaveURL(/\/organization\/login|\/$/);
      await ctx.close();
    });
  });
}

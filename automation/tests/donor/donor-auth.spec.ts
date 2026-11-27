import { test, expect, tc } from '../../src/fixtures/test';
import { formatAxe, seriousViolations } from '../../src/utils/a11y';
import { overflowSweep, PHONE_WIDTHS } from '../../src/utils/layout';

/**
 * Donor portal, logged out. Signed-in donor cases need a verified donor (SMTP is off), so they stay manual for now.
 * Validation tests use qa-validation@example.com, a non-deliverable address, in case a rule is not enforced.
 */
test.describe('DP-01 Registration (validation only)', () => {
  test.beforeEach(async ({ donorRegister }) => { await donorRegister.open(); });

  test(...tc('TC-DP-01-001'), async ({ donorRegister: r }) => {
    await expect(r.h1).toHaveText('Create your account');
    for (const l of [r.fullName, r.email, r.password, r.confirm, r.consent, r.google, r.submit]) await expect(l).toBeVisible();
  });

  const rules: Array<[string, Record<string, unknown>, RegExp]> = [
    ['TC-DP-01-003', { name: '' }, /Enter your full name\./],
    ['TC-DP-01-004', { email: '' }, /Enter your email address\./],
    ['TC-DP-01-006', { password: '', confirm: '' }, /Choose a password\./],
    ['TC-DP-01-007', { password: 'QaShort#123', confirm: 'QaShort#123' }, /at least 12 characters/i],
    ['TC-DP-01-009', { confirm: '' }, /Confirm your password\./],
    ['TC-DP-01-010', { password: 'Abcdefgh123!x', confirm: 'Abcdefgh124!x' }, /Passwords do not match\./],
    ['TC-DP-01-011', { consent: false }, /Please accept the Terms/],
  ];
  for (const [id, override, message] of rules) {
    test(...tc(id), async ({ donorRegister: r, page }) => {
      await r.fill(override as never);
      await r.submit.click();
      await expect(page.getByText(message).first()).toBeVisible();
      expect(page.url(), 'stays on the register page (no account created)').toMatch(/\/portal\/register/);
    });
  }

  test(...tc('TC-DP-01-005'), async ({ donorRegister: r, page }) => {
    for (const bad of ['abc@', 'abc.com', 'a b@x.com']) {
      await r.fill({ email: bad });
      await r.submit.click();
      await expect(page.getByText(/Enter a valid email address\./).first(), bad).toBeVisible();
    }
  });

  test(...tc('TC-DP-01-012'), async ({ donorRegister: r }) => {
    const hrefs = await r.page.locator('main form a').evaluateAll(as => as.map(a => a.getAttribute('href')));
    expect(hrefs).toEqual(expect.arrayContaining(['/policies/terms', '/policies/privacy']));
  });

  test(...tc('TC-DP-01-016'), async ({ donorRegister: r }) => {
    await r.password.fill('QaToggle#2026');
    const toggle = r.toggles.first();
    await expect(r.password).toHaveAttribute('type', 'password');
    await toggle.click();
    await expect(r.password).toHaveAttribute('type', 'text');
    await expect(toggle).toHaveAccessibleName(/hide password/i);
    await toggle.click();
    await expect(r.password).toHaveAttribute('type', 'password');
  });

  test(...tc('TC-DP-01-020'), async ({ donorRegister: r, page }) => {
    await r.signInLink.click();
    await expect(page).toHaveURL(/\/portal\/login/);
  });
});

test.describe('DP-03 Sign in (logged out)', () => {
  test.beforeEach(async ({ donorLogin }) => { await donorLogin.open(); });

  test(...tc('TC-DP-03-001'), async ({ donorLogin: l }) => {
    await expect(l.h1).toHaveText('Sign in');
    for (const x of [l.google, l.email, l.password.input, l.password.toggle, l.forgotLink, l.submit]) await expect(x).toBeVisible();
  });

  test(...tc('TC-DP-03-004'), async ({ donorLogin: l, page }) => {
    await l.signIn(`qa-unknown-${Date.now()}@example.com`, 'Wrong-Password-123');
    // Generic message (copy as of 2026-11-27); must not reveal whether the account exists.
    await expect(page.getByText('Wrong email or password.')).toBeVisible();
    expect(await l.messages()).not.toMatch(/not found|no account|does not exist|not registered/i);
    expect(page.url()).toMatch(/\/portal\/login/);
  });

  test(...tc('TC-DP-03-005'), async ({ donorLogin: l, page }) => {
    let posted = false;
    page.on('request', r => { if (r.method() === 'POST' && /sign-in|portal\/login/.test(r.url())) posted = true; });
    await l.submit.click();
    await page.waitForTimeout(1000);
    const msgs = await l.messages();
    expect(msgs || (await l.email.evaluate(e => (e as HTMLInputElement).validationMessage)), 'a required-field message is shown').toBeTruthy();
    expect(posted, 'empty sign-in sent a request').toBe(false);
  });

  test(...tc('TC-DP-03-007'), async ({ donorLogin: l }) => {
    await l.password.input.fill('QaToggle#2026');
    await l.password.toggle.click();
    await expect(l.password.input).toHaveAttribute('type', 'text');
    await l.password.toggle.click();
    await expect(l.password.input).toHaveAttribute('type', 'password');
  });
});

test.describe('DP-04 Forgot password (logged out)', () => {
  test.beforeEach(async ({ donorForgot }) => { await donorForgot.open(); });

  test(...tc('TC-DP-04-001'), async ({ donorForgot: f, page }) => {
    await expect(f.h1).toHaveText('Forgot password');
    await expect(f.email).toBeVisible();
    await expect(f.submit).toHaveText(/send reset link/i);
    await expect(page.getByRole('link', { name: /sign in/i }).first()).toBeVisible();
  });

  test(...tc('TC-DP-04-004'), async ({ donorForgot: f, page }) => {
    await f.submit.click();
    await expect(page.getByText(/Enter your email address\./).first()).toBeVisible();
    await f.email.fill('abc@');
    await f.submit.click();
    await expect(page.getByText(/Enter a valid email address\./).first()).toBeVisible();
  });
});

test.describe('Donor accessibility & responsive', () => {
  test(...tc('TC-DP-15-001'), async ({ page }) => {
    for (const p of ['/portal/login', '/portal/register']) {
      await page.goto(p);
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name: /skip to content/i }), p).toBeFocused();
    }
  });

  test(...tc('TC-DP-15-003'), async ({ donorLogin, donorRegister }) => {
    await donorLogin.open();
    await expect(donorLogin.email).toHaveAttribute('autocomplete', /email|username/);
    await expect(donorLogin.password.input).toHaveAttribute('autocomplete', 'current-password');
    await donorRegister.open();
    await expect(donorRegister.fullName).toHaveAttribute('autocomplete', 'name');
    await expect(donorRegister.password).toHaveAttribute('autocomplete', 'new-password');
    await expect(donorRegister.confirm).toHaveAttribute('autocomplete', 'new-password');
    for (const f of [donorRegister.fullName, donorRegister.email, donorRegister.password, donorRegister.confirm]) {
      await expect(f).toHaveAccessibleName(/.+/);
    }
  });

  test(...tc('TC-DP-15-009', 'axe color-contrast rule'), async ({ page }) => {
    const report: string[] = [];
    for (const p of ['/portal/login', '/portal/register', '/portal/forgot-password']) {
      await page.goto(p);
      const v = await seriousViolations(page, { rules: ['color-contrast'] });
      if (v.length) report.push(formatAxe(p, v));
    }
    expect(report.join('\n'), 'colour-contrast violations').toBe('');
  });

  test(...tc('TC-DP-15-015'), async ({ donorLogin: l }) => {
    await l.open();
    await expect(l.password.toggle).toHaveAccessibleName(/show password/i);
    await l.password.toggle.click();
    await expect(l.password.toggle).toHaveAccessibleName(/hide password/i);
  });

  test(...tc('TC-DP-16-001'), async ({ page }) => {
    const problems = await overflowSweep(page, ['/portal/login', '/portal/register', '/portal/forgot-password'], PHONE_WIDTHS);
    expect(problems).toEqual([]);
  });
});

import { devices, webkit } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { formatAxe, seriousViolations } from '../../src/utils/a11y';
import { overflowSweep, PHONE_WIDTHS } from '../../src/utils/layout';
import { env } from '../../src/config/env';
import { runAccount } from '../../src/config/accounts';
import { registerUnverifiedDonor } from '../../src/support/donor-accounts';

const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });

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

/**
 * Verification, check-email and reset states (re-explored 2026-12-08). Logged out, GET only, except TC-DP-02-001
 * (QA donor, correct password) and TC-DP-02-008 / TC-DP-04-003 (neutral answers for an unregistered example.com address).
 * Nothing here emails the QA donor.
 */
test.describe('DP-02 / DP-04 verification and reset states (logged out)', () => {
  const unknown = 'qa-validation@example.com';

  // Needs an account that is registered but NEVER verified. Every run registers its own new donor (a +alias of the QA Gmail,
  // never opened), so the case no longer depends on a stored secret and cannot be spent by an earlier run.
  test(...tc('TC-DP-02-001', 'unverified QA donor with the correct password (a new +alias donor registered by this run)'), async ({ donorLogin: l, page }) => {
    const a = runAccount('qa-unverified');
    await registerUnverifiedDonor(a);
    await l.open();
    await l.signIn(a.email, a.password);
    // The app throttles sign-ins per IP ("Too many requests"). That is not what this case tests, so wait the window out and
    // try again (up to 3 times) instead of failing on the throttle.
    const throttle = page.getByText(/Too many requests/i);
    const verifyMsg = page.getByText('Please verify your email before signing in.');
    await throttle.or(verifyMsg).first().waitFor({ timeout: 10_000 }).catch(() => undefined);
    for (let i = 0; i < 3 && await throttle.isVisible().catch(() => false); i++) {
      await page.waitForTimeout(30_000);
      await l.signIn(a.email, a.password);
      await throttle.or(verifyMsg).first().waitFor({ timeout: 10_000 }).catch(() => undefined);
    }
    const left = await page.waitForURL(u => !u.pathname.startsWith('/portal/login'), { timeout: 10_000 }).then(() => true, () => false);
    expect(left, 'an unverified donor must not get past the login page').toBe(false);
    await expect(page.getByText('Please verify your email before signing in.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Resend verification email/i })).toBeVisible();
    const session = await page.request.get('/api/auth/get-session');
    expect((await session.text()).trim(), 'no session created').toMatch(/^(null|)$/);
  });

  test(...tc('TC-DP-02-007', 'invalid token sent straight to the verification endpoint'), async ({ request }) => {
    const r = await request.get('/api/auth/verify-email?token=qa.invalid.token&callbackURL=%2Fportal', { maxRedirects: 0 });
    test.info().annotations.push({ type: 'evidence', description: `${r.status()} ${(await r.text()).slice(0, 120)}` });
    expect(r.status(), 'invalid token refused').toBeGreaterThanOrEqual(400);
    expect(r.status()).toBeLessThan(500);
    expect(await r.text()).toMatch(/INVALID_TOKEN|invalid/i);
  });

  test(...tc('TC-DP-02-010'), async ({ page }) => {
    await page.goto(`/portal/check-email?email=${encodeURIComponent(unknown)}`);
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    const main = page.locator('main');
    await expect(main).toContainText('The link expires in one hour');
    await expect(main).toContainText(`If ${unknown} is new or still needs verification`);
    await expect(main).toContainText('Registering again does not create a second account');
    await expect(page.getByRole('button', { name: /Resend verification email/i })).toBeVisible();
    await expect(main.getByRole('link', { name: 'Sign in' }).last()).toHaveAttribute('href', /\/portal\/login/);
    expect(await page.locator('meta[name="robots"]').getAttribute('content')).toMatch(/noindex/);
  });

  test(...tc('TC-DP-02-011', 'markup and free text in ?email='), async ({ page }) => {
    let dialog = false; page.on('dialog', d => { dialog = true; void d.dismiss(); });
    await page.goto(`/portal/check-email?email=${encodeURIComponent('<img src=x onerror=alert(1)><b>qa-bold</b>')}`);
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    await page.waitForTimeout(1000);
    expect(dialog, 'no script ran').toBe(false);
    expect(await page.locator('main img[src="x"]').count(), 'no injected element').toBe(0);
    expect(await page.locator('main b', { hasText: 'qa-bold' }).count(), 'no injected markup').toBe(0);
    const spoof = 'Your account is suspended, call +1-555-0100';
    await page.goto(`/portal/check-email?email=${encodeURIComponent(spoof)}`);
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    // O51: a value that isn't an email address must not be echoed into the trusted message.
    expect.soft(await page.locator('main').innerText(), 'free text echoed into the page (O51)').not.toContain(spoof);
  });

  test(...tc('TC-DP-02-008', 'Resend from the check-email page for an unregistered example.com address'), async ({ page }) => {
    await page.goto(`/portal/check-email?email=${encodeURIComponent(unknown)}`);
    await page.getByRole('button', { name: /Resend verification email/i }).click();
    await expect(page.locator('main')).toContainText(/If this address still needs verification, a new link is on its way|confirmation link has been requested/);
    expect(await page.locator('main').innerText()).not.toMatch(/not found|no account|does not exist|not registered/i);
  });

  test(...tc('TC-DP-03-025'), async ({ request }) => {
    for (const p of ['/portal/impact', '/portal/receipts']) {
      const r = await request.get(p, { maxRedirects: 0 });
      expect(r.status(), p).toBe(307);
      expect(r.headers()['location'], p).toContain(`/portal/login?next=${encodeURIComponent(p)}`);
    }
    const unknownRoute = await request.get('/portal/qa-unknown-route', { maxRedirects: 0 });
    expect(unknownRoute.status(), 'made-up portal route').toBe(404);
  });

  test(...tc('TC-DP-04-003', 'unregistered example.com address; the comparison with a registered email stays manual (it would email the QA donor daily)'), async ({ donorForgot: f, page }) => {
    await f.open();
    await f.email.fill(unknown);
    await f.submit.click();
    await expect(page.locator('main')).toContainText('If an account exists for that email, we sent a password reset link');
    expect(await page.locator('main').innerText()).not.toMatch(/not found|no account|does not exist|not registered/i);
  });

  test(...tc('TC-DP-04-011', 'no token and an invalid token'), async ({ page }) => {
    for (const path of ['/portal/reset-password', '/portal/reset-password?token=qa-invalid']) {
      const r = await page.goto(path);
      expect(r?.status(), path).toBeLessThan(400);
      await expect(page.getByRole('heading', { name: 'Reset link unavailable' }), path).toBeVisible();
      await expect(page.locator('main')).toContainText('This link has already been used or has expired');
      await expect(page.getByRole('link', { name: 'Request a new link' })).toHaveAttribute('href', /\/portal\/forgot-password/);
      expect(await page.locator('main input[type="password"]').count(), `${path}: no password form`).toBe(0);
    }
  });
});

/* ------------------------------------------------------------------------------------------------------------------
 * 2026-12-09 (95% goal): keyboard, error and live-region checks on the auth forms, plus mobile input checks.
 * Logged out. Nothing creates an account or signs anyone in: register is only submitted while invalid, and the one
 * sign-in submit is intercepted and aborted before it reaches the server.
 * ---------------------------------------------------------------------------------------------------------------- */
const focusInfo = (page: import('@playwright/test').Page) => page.evaluate(() => {
  const e = document.activeElement as HTMLElement | null;
  if (!e || e === document.body) return null;
  const cs = getComputedStyle(e);
  const r = e.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return {
    name: (e.getAttribute('aria-label') || e.getAttribute('name') || e.innerText || e.tagName).trim().slice(0, 30),
    ring: (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || (!!cs.boxShadow && cs.boxShadow !== 'none'),
    obscured: r.width > 0 && !!hit && hit !== e && !e.contains(hit) && !hit.contains(e),
  };
});
/** Presses Tab until `match` has focus (max 30 stops); records every stop without a visible ring or hidden by the header. */
async function tabTo(page: import('@playwright/test').Page, match: (n: string) => boolean, problems: string[], where: string) {
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Tab');
    const f = await focusInfo(page);
    if (!f) continue;
    if (!f.ring) problems.push(`${where}: no visible focus on "${f.name}"`);
    if (f.obscured) problems.push(`${where}: "${f.name}" hidden under another element`);
    if (match(f.name)) return true;
  }
  problems.push(`${where}: never reached the wanted control (trap or missing)`);
  return false;
}
/** Is the node inside a live region (aria-live, role=status/alert/log, <output>)? */
const inLiveRegion = (loc: import('@playwright/test').Locator) => loc.evaluate(e => {
  for (let n: Element | null = e; n; n = n.parentElement) {
    const live = n.getAttribute('aria-live');
    if ((live && live !== 'off') || /^(status|alert|log)$/.test(n.getAttribute('role') || '') || n.tagName === 'OUTPUT') return true;
  }
  return false;
});

test.describe('Donor auth forms: keyboard, errors, announcements (logged out)', () => {
  test(...tc('TC-DP-15-002', 'register (invalid submit only), login (submit intercepted), forgot (unregistered example.com address)'), async ({ page }) => {
    const problems: string[] = [];
    // Register: fill every field and toggle with the keyboard; leave Terms unchecked so the submit is refused client-side.
    await page.goto('/portal/register'); await page.waitForLoadState('load');
    await tabTo(page, n => n === 'name', problems, 'register'); await page.keyboard.type('QA Keyboard');
    await tabTo(page, n => n === 'email', problems, 'register'); await page.keyboard.type('qa-validation@example.com');
    await tabTo(page, n => n === 'password', problems, 'register'); await page.keyboard.type('QaKeyboard#2026x');
    await tabTo(page, n => /show password/i.test(n), problems, 'register');
    await page.keyboard.press('Enter');
    await expect(page.locator('main input[name="password"]')).toHaveAttribute('type', 'text');
    await tabTo(page, n => n === 'confirmPassword', problems, 'register'); await page.keyboard.type('QaKeyboard#2026x');
    await tabTo(page, n => n === 'consent', problems, 'register');
    await page.keyboard.press('Space');
    await expect(page.locator('main input[name="consent"]'), 'Space toggles the Terms checkbox').toBeChecked();
    await page.keyboard.press('Space');
    await tabTo(page, n => /create account|sign up$|register/i.test(n), problems, 'register');
    await page.keyboard.press('Enter');
    await expect(page.getByText(/Please accept the Terms/).first(), 'keyboard submit reaches validation').toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/portal/register');
    await page.goto('/portal/register'); await page.waitForLoadState('load');
    await tabTo(page, n => /google/i.test(n), problems, 'register (Google button reachable)');

    // Login: keyboard only; the sign-in request is aborted so nothing reaches the server.
    let posted = 0;
    await page.route('**/api/auth/sign-in/**', r => { posted++; return r.abort(); });
    await page.goto('/portal/login'); await page.waitForLoadState('load');
    await tabTo(page, n => n === 'email', problems, 'login'); await page.keyboard.type('qa-validation@example.com');
    await tabTo(page, n => n === 'password', problems, 'login'); await page.keyboard.type('NotARealPassword#1');
    await tabTo(page, n => /^sign in$/i.test(n), problems, 'login');
    await page.keyboard.press('Enter');
    await expect.poll(() => posted, { message: 'keyboard submit sends the sign-in request' }).toBeGreaterThan(0);
    await page.unrouteAll({ behavior: 'ignoreErrors' });

    // Forgot password: keyboard only, unregistered example.com address (neutral answer).
    await page.goto('/portal/forgot-password'); await page.waitForLoadState('load');
    await tabTo(page, n => n === 'email', problems, 'forgot'); await page.keyboard.type('qa-validation@example.com');
    await page.keyboard.press('Enter');
    await expect(page.locator('main')).toContainText('If an account exists for that email, we sent a password reset link');
    expect([...new Set(problems)], problems.join('\n')).toEqual([]);
  });

  test(...tc('TC-DP-15-004', 'empty register submit and mismatched passwords; NVDA listening stays manual'), async ({ donorRegister: r, page }) => {
    await r.open();
    await r.submit.click();
    await expect(page.getByText('Enter your full name.').first()).toBeVisible();
    const fieldState = (l: import('@playwright/test').Locator) => l.evaluate(e => {
      const ids = (e.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
      return { invalid: e.getAttribute('aria-invalid'), described: ids.map(id => document.getElementById(id)?.textContent?.trim() || '').join(' '), focused: e === document.activeElement };
    });
    const name = await fieldState(r.fullName);
    evidence(`empty submit, name field: ${JSON.stringify(name)}`);
    expect.soft(name.invalid, 'aria-invalid on the first invalid field').toBe('true');
    expect.soft(name.described, 'aria-describedby points at the message').toContain('Enter your full name.');
    expect.soft(name.focused, 'focus moves to the first error (3.3.1)').toBe(true);
    await r.fill({ password: 'Abcdefgh123!x', confirm: 'Abcdefgh124!x' });
    await r.submit.click();
    await expect(page.getByText('Passwords do not match.').first()).toBeVisible();
    const confirm = await fieldState(r.confirm);
    evidence(`mismatch, confirm field: ${JSON.stringify(confirm)}`);
    expect.soft(confirm.invalid, 'confirm field aria-invalid').toBe('true');
    expect.soft(confirm.described, 'confirm field described by its message').toContain('Passwords do not match.');
    const live = await inLiveRegion(page.getByText('Passwords do not match.').first());
    expect.soft(live, 'error announced (in a live region or role=alert)').toBe(true);
    expect(new URL(page.url()).pathname).toBe('/portal/register');
  });

  test(...tc('TC-DP-15-005', '"Signing in…" (request held then aborted), the resend message (unregistered example.com address) and the reset banner (?reset=1)'), async ({ donorLogin: l, page }) => {
    const found: Record<string, boolean> = {};
    let release!: () => void;
    const held = new Promise<void>(res => { release = res; });
    await page.route('**/api/auth/sign-in/**', async r => { await held; await r.abort().catch(() => undefined); });
    await l.open();
    await l.signIn('qa-validation@example.com', 'NotARealPassword#1');
    const busy = page.locator('main').getByText(/Signing in/i).first();
    await expect(busy).toBeVisible();
    found['Signing in…'] = await inLiveRegion(busy) || (await page.locator('main form button[type=submit][aria-busy="true"]').count()) > 0;
    release();
    await page.unrouteAll({ behavior: 'ignoreErrors' });

    await page.goto(`/portal/check-email?email=${encodeURIComponent('qa-validation@example.com')}`);
    await page.getByRole('button', { name: /Resend verification email/i }).click();
    const resend = page.locator('main').getByText(/If this address still needs verification, a new link is on its way|confirmation link has been requested/).first();
    await expect(resend).toBeVisible();
    found['resend message'] = await inLiveRegion(resend);

    await page.goto('/portal/login?reset=1'); await page.waitForLoadState('load');
    const banner = page.locator('main').getByText(/Password updated/i).first();
    if (await banner.count()) found['Password updated'] = await inLiveRegion(banner);
    else test.info().annotations.push({ type: 'scope', description: '?reset=1 shows no banner; the post-reset message needs a real reset email (manual)' });
    evidence(`in a live region: ${JSON.stringify(found)}`);
    for (const [k, v] of Object.entries(found)) expect.soft(v, `"${k}" announced via a live region (4.1.3)`).toBe(true);
  });

  test(...tc('TC-DP-16-005', 'proxy: input types, autocomplete and ≥16 px fonts, then WebKit with iPhone 13 emulation (no zoom on focus); the real on-screen keyboard and password managers stay manual'), async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const problems: string[] = [];
    const want: Record<string, Record<string, string>> = {
      '/portal/login': { email: 'email', password: 'current-password' },
      '/portal/register': { name: 'name', email: 'email', password: 'new-password', confirmPassword: 'new-password' },
    };
    for (const [p, fields] of Object.entries(want)) {
      await page.goto(p); await page.waitForLoadState('load');
      for (const [field, ac] of Object.entries(fields)) {
        const f = await page.locator(`main input[name="${field}"]`).evaluate(e => ({ type: (e as HTMLInputElement).type, ac: e.getAttribute('autocomplete') || '', font: parseFloat(getComputedStyle(e).fontSize) }));
        if (field === 'email' && f.type !== 'email') problems.push(`${p} email: type="${f.type}" (no email keyboard)`);
        if (!f.ac.split(/\s+/).includes(ac) && !(field === 'email' && /username/.test(f.ac))) problems.push(`${p} ${field}: autocomplete="${f.ac}", want ${ac}`);
        if (f.font < 16) problems.push(`${p} ${field}: font ${f.font}px (< 16 px zooms on iOS)`);
      }
    }
    const b = await webkit.launch();
    try {
      const ctx = await b.newContext({ ...devices['iPhone 13'], baseURL: env.BASE_URL });
      const wp = await ctx.newPage();
      for (const p of Object.keys(want)) {
        await wp.goto(p); await wp.waitForLoadState('load');
        await wp.locator('main input[name="email"]').tap();
        await wp.waitForTimeout(400);
        const v = await wp.evaluate(() => ({ scale: window.visualViewport?.scale ?? 1, inView: (() => { const r = document.activeElement!.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; })() }));
        if (v.scale !== 1) problems.push(`${p} (WebKit): page zoomed to ${v.scale} on focus`);
        if (!v.inView) problems.push(`${p} (WebKit): focused field out of view`);
      }
      await ctx.close();
    } finally { await b.close(); }
    expect(problems, problems.join('\n')).toEqual([]);
  });
});

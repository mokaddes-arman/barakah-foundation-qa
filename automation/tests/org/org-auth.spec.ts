import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { formatAxe, seriousViolations } from '../../src/utils/a11y';
import { overflowSweep } from '../../src/utils/layout';

/** Organization portal, logged out. Validation submits use qa-validation@example.com (non-deliverable). */
test.use(LOGGED_OUT);

const AUTH_PAGES = ['/organization/login', '/organization/register', '/organization/forgot-password', '/organization/reset-password'];

test.describe('OP-01 Register institution (validation only)', () => {
  test.beforeEach(async ({ orgRegister }) => { await orgRegister.open(); });

  test(...tc('TC-OP-01-001'), async ({ orgRegister: r, page }) => {
    for (const s of ['Register', 'Due diligence', 'Portal opens']) await expect(page.getByText(s, { exact: true }).first()).toBeVisible();
    for (const l of [r.legalName, r.registrationNumber, r.country, r.phone, r.contactName, r.email, r.password, r.confirm, r.consent]) await expect(l).toBeAttached();
    await expect(r.submit).toHaveText(/register organization/i);
    await expect(page.getByText(/At least 12 characters\./).first()).toBeVisible();
  });

  test(...tc('TC-OP-01-002'), async ({ orgRegister: r }) => {
    await r.submit.click();
    const text = await r.formText();
    for (const m of ["Enter the organization's legal name.", 'Choose your country.', "Enter the contact person's name.",
      'Enter the email address.', 'Choose a password.', 'Confirm your password.', 'Please accept the Terms of Use and Privacy Policy.']) {
      expect.soft(text, `message "${m}"`).toContain(m);
    }
    await expect(r.page).toHaveURL(/\/organization\/register/);
  });

  test(...tc('TC-OP-01-003'), async ({ orgRegister: r }) => {
    await r.fill({ password: 'QaOrgPass#2', confirm: 'QaOrgPass#2' });
    await r.submit.click();
    expect(await r.formText()).toMatch(/12 characters/i);
    await expect(r.page).toHaveURL(/\/organization\/register/);
  });

  test(...tc('TC-OP-01-005'), async ({ orgRegister: r }) => {
    await r.fill({ password: 'QaOrgPass#2026', confirm: 'QaOrgPass#2027' });
    await r.submit.click();
    expect(await r.formText()).toContain('The two passwords do not match.');
    await expect(r.page).toHaveURL(/\/organization\/register/);
  });

  test(...tc('TC-OP-01-006'), async ({ orgRegister: r }) => {
    for (const bad of ['org@', 'org@x', '@x.com', 'org x@y.com', 'org@@y.com']) {
      await r.fill({ email: bad });
      await r.submit.click();
      expect.soft(await r.formText(), bad).toContain('Enter a valid email address.');
    }
    await expect(r.page).toHaveURL(/\/organization\/register/);
  });

  test(...tc('TC-OP-01-007'), async ({ orgRegister: r }) => {
    await r.fill({ country: '' });
    await r.submit.click();
    expect(await r.formText()).toContain('Choose your country.');
    expect(await r.optgroupLabels()).toEqual(['Where Barakah works', 'All countries']);
    expect(await r.optgroupOptions('Where Barakah works')).toEqual(['Bangladesh', 'Pakistan', 'United States']);
    const all = await r.optgroupOptions('All countries');
    expect(all.length).toBeGreaterThan(200);
    expect(all, 'All countries in alphabetical order').toEqual([...all].sort((a, b) => a.localeCompare(b, 'en')));
  });

  test(...tc('TC-OP-01-014'), async ({ orgRegister: r }) => {
    await r.password.fill('QaToggle#2026');
    const t = r.toggles.first();
    await expect(t).toHaveAccessibleName(/show password/i);
    await t.click();
    await expect(r.password).toHaveAttribute('type', 'text');
    await expect(t).toHaveAccessibleName(/hide password/i);
    await t.click();
    await expect(r.password).toHaveAttribute('type', 'password');
  });

  test(...tc('TC-OP-01-016'), async ({ orgRegister: r }) => {
    await r.fill({ consent: false });
    await r.submit.click();
    expect(await r.formText()).toContain('Please accept the Terms of Use and Privacy Policy.');
    await expect(r.page).toHaveURL(/\/organization\/register/);
  });

  test(...tc('TC-OP-01-017'), async ({ orgRegister: r }) => {
    for (const name of ['Terms of Use', 'Privacy Policy']) {
      const a = r.form.getByRole('link', { name });
      await expect(a).toHaveAttribute('target', '_blank');
      await expect(a).toHaveAttribute('rel', /noopener/);
    }
    await expect(r.form.getByRole('link', { name: 'Terms of Use' })).toHaveAttribute('href', '/policies/terms');
    await expect(r.form.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/policies/privacy');
  });

  test(...tc('TC-OP-01-018'), async ({ orgRegister: r }) => {
    const cases: Array<[typeof r.legalName, number]> = [[r.legalName, 255], [r.registrationNumber, 128], [r.phone, 64], [r.contactName, 255], [r.email, 255]];
    for (const [field, max] of cases) {
      await field.fill('');
      await field.pressSequentially('x'.repeat(max + 20), { delay: 0 });
      expect.soft((await field.inputValue()).length, `${await field.getAttribute('name')} max length`).toBe(max);
    }
  });
});

test.describe('OP-02 / OP-03 Sign in & password recovery (logged out)', () => {
  test(...tc('TC-OP-02-003', 'one wrong-password attempt per run against the QA org'), async ({ orgLogin: l }) => {
    await l.open();
    await l.signIn(env.ORG_EMAIL, `Wrong-${Date.now()}`);
    await expect(l.page.getByText('Invalid email or password.')).toBeVisible();
    await expect(l.page).toHaveURL(/\/organization\/login/);
  });

  test(...tc('TC-OP-02-004'), async ({ orgLogin: l }) => {
    await l.open();
    await l.signIn(`qa-unknown-${Date.now()}@example.com`, 'Wrong-Password-123');
    await expect(l.page.getByText('Invalid email or password.')).toBeVisible();
  });

  test(...tc('TC-OP-02-005'), async ({ orgLogin: l }) => {
    await l.open();
    await l.submit.click();
    expect(await l.formText()).toContain('Enter your email address.');
    await l.email.fill('qa@example.com');
    await l.submit.click();
    expect(await l.formText()).toContain('Enter your password.');
  });

  test(...tc('TC-OP-03-001'), async ({ orgForgot: f, page }) => {
    await f.open();
    await expect(page.getByText('The email your organization signs in with.')).toBeVisible();
    await expect(f.submit).toHaveText(/email me a reset link/i);
    await expect(page.getByText(/Remembered it\?/)).toBeVisible();
    await expect(page.getByText('Barakah staff will never ask for your password.')).toBeVisible();
  });

  test(...tc('TC-OP-03-002'), async ({ orgForgot: f }) => {
    await f.open();
    await f.submit.click();
    expect(await f.formText()).toContain('Enter your email address.');
    await f.email.fill('org@');
    await f.submit.click();
    expect(await f.formText()).toContain('Enter a valid email address.');
  });

  test(...tc('TC-OP-03-008'), async ({ orgReset: r, page }) => {
    for (const q of ['?token=abc123', '']) {
      await r.open(q);
      await expect(page.getByText('Reset link unavailable'), `token ${q || '(missing)'}`).toBeVisible();
      await expect(page.getByText(/already been used or has expired/)).toBeVisible();
      await expect(page.locator('input[type=password]')).toHaveCount(0);
    }
  });

  test(...tc('TC-OP-03-015'), async ({ orgReset: r, page }) => {
    await r.open('?token=abc123');
    await r.requestNewLink.click();
    await expect(page).toHaveURL(/\/organization\/forgot-password$/);
  });
});

test.describe('OP-11 Shell copy (logged out)', () => {
  test(...tc('TC-OP-11-004'), async ({ page }) => {
    for (const p of ['/organization/login', '/organization/register', '/organization/forgot-password']) {
      await page.goto(p);
      await expect.soft(page.getByText(/Serve with care\./).first(), p).toBeVisible();
      await expect.soft(page.getByText('Nothing you submit is published without review.').first(), p).toBeVisible();
    }
  });

  test(...tc('TC-OP-11-005'), async ({ page }) => {
    await page.goto('/organization/login');
    await expect(page.locator('nav[aria-label="Primary"]')).toBeVisible();
    await expect(page.locator('footer a[href="/organization"]').first()).toBeVisible();
  });
});

test.describe('OP-13 Accessibility (logged out)', () => {
  test(...tc('TC-OP-13-001'), async ({ orgLogin: l, page }) => {
    await l.open();
    const reached = new Set<string>();
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      const id = await page.evaluate(() => {
        const e = document.activeElement as HTMLElement | null;
        if (!e || !e.closest('main form')) return '';
        return (e.getAttribute('name') || e.getAttribute('aria-label') || e.innerText || '').trim();
      });
      if (id) reached.add(id);
    }
    for (const want of ['email', 'password', 'Show password', 'Sign in']) expect.soft([...reached], `keyboard reaches ${want}`).toContain(want);
  });

  test(...tc('TC-OP-13-003'), async ({ orgRegister: r, orgLogin: l }) => {
    await r.open();
    const want: Array<[typeof r.legalName, string]> = [[r.legalName, 'organization'], [r.country, 'country-name'], [r.phone, 'tel'], [r.contactName, 'name'], [r.email, 'email'], [r.password, 'new-password'], [r.confirm, 'new-password']];
    for (const [f, ac] of want) {
      await expect.soft(f).toHaveAttribute('autocomplete', ac);
      await expect.soft(f).toHaveAccessibleName(/.+/);
    }
    await l.open();
    await expect(l.password.input).toHaveAttribute('autocomplete', 'current-password');
  });

  test(...tc('TC-OP-13-004'), async ({ orgRegister: r, page }) => {
    await r.open();
    await r.submit.click();
    await expect(r.legalName).toHaveAttribute('aria-invalid', 'true');
    expect(await r.fieldError(r.legalName), 'error linked through aria-describedby').toContain("Enter the organization's legal name.");
    await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.name || document.activeElement?.tagName || ''),
      { message: 'focus moves to the first invalid field', timeout: 3000 }).toBe('legalNameEnglish');
  });

  test(...tc('TC-OP-13-006'), async ({ orgLogin: l }) => {
    await l.open();
    await expect(l.password.toggle).toHaveAccessibleName(/show password/i);
    await l.password.toggle.click();
    await expect(l.password.toggle).toHaveAccessibleName(/hide password/i);
    await expect(l.password.input).toHaveAttribute('type', 'text');
  });

  test(...tc('TC-OP-13-009'), async ({ page }) => {
    const titles = new Set<string>();
    for (const p of AUTH_PAGES) {
      await page.goto(p);
      expect.soft(await page.locator('h1').count(), `${p}: exactly one h1`).toBe(1);
      await expect.soft(page.locator('main'), `${p}: main landmark`).toHaveCount(1);
      titles.add(await page.title());
      await page.keyboard.press('Tab');
      await expect.soft(page.getByRole('link', { name: /skip to content/i }), `${p}: skip link first`).toBeFocused();
    }
    expect(titles.size, 'unique page titles').toBe(AUTH_PAGES.length);
  });

  test(...tc('TC-OP-13-014'), async ({ page }) => {
    await page.goto('/organization/login');
    expect(await page.locator('html').getAttribute('lang')).toBe('en-US');
    const unmarked = await page.evaluate(() => {
      const out: string[] = [];
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (w.nextNode()) {
        const n = w.currentNode as Text;
        if (n.parentElement?.closest('script, style, noscript, template')) continue;
        if (/[؀-ۿ]/.test(n.data) && !(n.parentElement?.closest('[lang]')?.getAttribute('lang') || '').startsWith('ar')) out.push(n.data.trim());
      }
      return out;
    });
    expect(unmarked, 'Arabic text without lang="ar"').toEqual([]);
  });

  test(...tc('TC-OP-13-011'), async ({ page }) => {
    expect(await overflowSweep(page, AUTH_PAGES, [320])).toEqual([]);
  });

  test(...tc('TC-OP-13-020'), async ({ page }) => {
    const report: string[] = [];
    for (const p of AUTH_PAGES) {
      await page.goto(p);
      const v = await seriousViolations(page);
      if (v.length) report.push(formatAxe(p, v));
    }
    expect(report.join('\n'), 'axe serious/critical violations').toBe('');
  });
});

test.describe('OP-14 Responsive (logged out)', () => {
  test(...tc('TC-OP-14-001'), async ({ page }) => {
    expect(await overflowSweep(page, AUTH_PAGES, [320, 360])).toEqual([]);
  });

  test(...tc('TC-OP-14-002'), async ({ orgRegister: r, page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await r.open();
    const narrow = [await r.password.boundingBox(), await r.confirm.boundingBox()];
    expect(Math.abs((narrow[0]?.x || 0) - (narrow[1]?.x || 0)), 'stacked in one column on mobile').toBeLessThan(2);
    await page.setViewportSize({ width: 1280, height: 900 });
    await r.open();
    const wide = [await r.password.boundingBox(), await r.confirm.boundingBox()];
    expect(Math.abs((wide[0]?.y || 0) - (wide[1]?.y || 0)), 'side by side from the sm breakpoint').toBeLessThan(2);
  });

  test(...tc('TC-OP-14-003'), async ({ page }) => {
    expect(await overflowSweep(page, AUTH_PAGES, [768, 1024, 1280, 1440, 1920])).toEqual([]);
  });
});

import { devices } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { AdminLoginPage, AdminPage, DonationsPage, RecipientsPage } from '../../src/pages/admin/AdminPages';
import { ADMIN_STATE } from '../../src/config/paths';
import { seriousViolations, formatAxe } from '../../src/utils/a11y';
import { horizontalOverflow, overflowSweep } from '../../src/utils/layout';
import { clippedText, smallTargets, tabWalk, TEXT_SPACING_CSS } from '../../src/utils/keyboard';

/**
 * Admin accessibility (WCAG 2.2 AA) and responsive checks, view only.
 * Manual-only parts (a real screen reader, real devices) are covered by their closest automated proxy;
 * the "Scope" note on each test says what is automated.
 */

async function qaOrgHref(page: import('@playwright/test').Page): Promise<string> {
  const r = new RecipientsPage(page); await r.open();
  return (await r.detailHrefFor(env.ORG_LEGAL_NAME))!;
}
async function qaSubmissionHref(page: import('@playwright/test').Page): Promise<string> {
  await page.goto('/admin/beneficiaries/submissions');
  await page.locator('main tbody tr').first().waitFor();
  const links = page.locator(`main a[href^="/admin/beneficiaries/submissions/"]`);
  const child = links.filter({ hasText: env.get('QA_CHILD_SUBMISSION') });
  if (await child.count()) return (await child.first().getAttribute('href'))!;
  // The list shows only the newest 200 (NOTES A33), so the QA child may be gone: any QA Test Organization submission has the same page.
  return (await page.locator('main tbody tr', { hasText: 'QA Test Organization' }).first().locator('a[href^="/admin/beneficiaries/submissions/"]').first().getAttribute('href'))!;
}

test.describe('AP-20 Accessibility (signed in)', () => {
  test(...tc('TC-AP-20-001', 'Tab walk over Overview and Donations Ledger: every stop shows a focus indicator and is not covered'), async ({ page }) => {
    const problems: string[] = [];
    for (const path of ['/admin', '/admin/donations']) {
      await new AdminPage(page, path).open();
      const stops = await tabWalk(page, 35);
      expect(stops.length, `${path}: Tab reaches controls`).toBeGreaterThan(10);
      for (const s of stops) {
        if (!s.visibleIndicator) problems.push(`${path}: no focus indicator on ${s.tag} "${s.name}"`);
        if (s.obscured) problems.push(`${path}: focused ${s.tag} "${s.name}" is covered by another element`);
      }
      const names = stops.map(s => s.name);
      for (const want of ['Donors', 'Sign out']) expect.soft(names.some(n => n.includes(want)), `${path}: keyboard reaches ${want}`).toBe(true);
    }
    expect(problems).toEqual([]);
  });

  test(...tc('TC-AP-20-002', 'sidebar then main content order; Tab keeps moving (no trap) on Overview, Distributions, Users'), async ({ page }) => {
    for (const path of ['/admin', '/admin/funds/distributions', '/admin/users']) {
      await new AdminPage(page, path).open();
      const stops = await tabWalk(page, 60);
      const distinct = new Set(stops.map(s => `${s.tag}|${s.name}|${s.top}|${s.left}`));
      expect.soft(distinct.size, `${path}: focus keeps moving`).toBeGreaterThan(Math.min(20, stops.length / 2));
      const firstMain = stops.findIndex(s => s.left > 300);
      const sidebarAfterMain = stops.slice(firstMain + 1).filter(s => s.left < 280 && s.top < 1200 && s.tag === 'A' && /Donors|Overview|Settings/.test(s.name));
      expect.soft(sidebarAfterMain.map(s => s.name), `${path}: sidebar links after main content`).toEqual([]);
    }
  });

  test(...tc('TC-AP-20-011', 'status cells and badges in Recipients, Beneficiaries, Users carry text'), async ({ page }) => {
    const missing: string[] = [];
    for (const [path, col] of [['/admin/recipients', 'Status'], ['/admin/beneficiaries', 'Approval'], ['/admin/users', 'Status']] as const) {
      const a = new AdminPage(page, path); await a.open();
      const heads = await a.columnHeaders();
      const i = heads.indexOf(col);
      expect(i, `${path} has a ${col} column`).toBeGreaterThanOrEqual(0);
      const cells = await a.bodyRows().evaluateAll((rows, idx) => rows.map(r => (r.children[idx] as HTMLElement)?.innerText.trim() || ''), i);
      cells.forEach((c, n) => { if (!/[a-z]/i.test(c)) missing.push(`${path} row ${n + 1}: "${c}"`); });
    }
    expect(missing).toEqual([]);
  });

  test(...tc('TC-AP-20-012', 'bell, menu, sign out, Site Content row controls, recipient status form'), async ({ page }) => {
    const small: string[] = [];
    await new AdminPage(page, '/admin/content').open();
    small.push(...(await smallTargets(page.locator('header button, aside button, main button, main a[href^="/admin/content/"], main a:text-is("View")'))).map(s => `content: ${s}`));
    await page.goto(await qaOrgHref(page));
    small.push(...(await smallTargets(page.locator('main button, main select'))).map(s => `recipient: ${s}`));
    expect(small).toEqual([]);
  });

  test(...tc('TC-AP-20-013', '320 px width (= 1280 px at 400 %)'), async ({ page }) => {
    test.setTimeout(120_000);
    const paths = ['/admin', await qaOrgHref(page), '/admin/funds/distributions'];
    expect(await overflowSweep(page, paths, [320])).toEqual([]);
  });

  test(...tc('TC-AP-20-014', 'text-spacing CSS injected on Overview, Donations, Recipients, Users'), async ({ page }) => {
    const clipped: string[] = [];
    for (const path of ['/admin', '/admin/donations', '/admin/recipients', '/admin/users']) {
      await new AdminPage(page, path).open();
      await page.addStyleTag({ content: TEXT_SPACING_CSS });
      clipped.push(...(await clippedText(page.locator('button, a, th, td, span, label'))).map(c => `${path}: ${c}`));
    }
    expect(clipped).toEqual([]);
  });

  test(...tc('TC-AP-20-015', 'prefers-reduced-motion emulated; chart has a text alternative or text empty state'), async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const o = new AdminPage(page, '/admin'); await o.open();
    const moving = await page.evaluate(() => document.getAnimations()
      .filter(a => a.playState === 'running')
      .map(a => { const t = a.effect?.getTiming(); return { d: Number(t?.duration) || 0, it: t?.iterations }; })
      .filter(t => t.d > 200 || t.it === Infinity).length);
    expect.soft(moving, 'running animations with reduced motion').toBe(0);
    const chartSection = o.main.locator('section, div').filter({ hasText: /^Gross gifts, last 6 months/ }).first();
    const svg = chartSection.locator('svg').first();
    if (await svg.count()) {
      const alt = await svg.evaluate(s => s.getAttribute('aria-label') || s.querySelector('title')?.textContent || '');
      const table = await chartSection.locator('table').count();
      expect(alt || table, 'chart text/table alternative').toBeTruthy();
    } else {
      await expect(o.main).toContainText(/No completed donations in the last 6 months yet\.|\$[\d,]+/);
    }
  });

  test(...tc('TC-AP-20-016', 'automated proxy: axe name/role/state rules on Overview, QA recipient, QA submission, open Notifications; real NVDA/VoiceOver pass stays manual'), async ({ page }) => {
    const rules = ['button-name', 'link-name', 'label', 'select-name', 'aria-dialog-name', 'aria-valid-attr-value', 'aria-required-attr', 'image-alt', 'input-button-name'];
    const report: string[] = [];
    const o = new AdminPage(page, '/admin'); await o.open();
    report.push(formatAxe('/admin', await seriousViolations(page, { rules })));
    await o.notifications.click();
    report.push(formatAxe('/admin + notifications', await seriousViolations(page, { rules })));
    for (const href of [await qaOrgHref(page), await qaSubmissionHref(page)]) {
      await page.goto(href); await page.waitForLoadState('load');
      report.push(formatAxe(href, await seriousViolations(page, { rules })));
    }
    expect(report.filter(Boolean).join('\n')).toBe('');
  });

  test(...tc('TC-AP-20-017', 'Notifications panel (delete and refund confirms are not opened in a view-only run)'), async ({ admin, page }) => {
    await admin.open();
    await admin.notifications.click();
    const panel = await admin.notificationsPanel();
    await expect(panel).toBeVisible();
    await expect.soft(panel, 'role=dialog').toHaveAttribute('role', 'dialog');
    await expect.soft(panel, 'aria-modal').toHaveAttribute('aria-modal', 'true');
    await expect.soft(panel, 'dialog has a name').toHaveAccessibleName(/notification/i);
    expect.soft(await panel.evaluate(p => p.contains(document.activeElement)), 'focus moved into the panel').toBe(true);
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    expect(await admin.notifications.evaluate(b => b === document.activeElement), 'focus returns to the bell').toBe(true);
  });
});

test.describe('AP-20 Accessibility (login page)', () => {
  test.use(LOGGED_OUT);
  test(...tc('TC-AP-20-005', 'client-side validation on empty submit'), async ({ adminLogin: l, page }) => {
    await l.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await l.submit.click();
    expect(await page.evaluate(() => (document.activeElement as HTMLInputElement)?.name), 'focus on first invalid field').toBe('username');
    await expect.soft(l.username, 'aria-invalid').toHaveAttribute('aria-invalid', 'true');
    const describedBy = await l.username.getAttribute('aria-describedby');
    expect.soft(describedBy, 'error linked via aria-describedby').toBeTruthy();
    if (describedBy) await expect.soft(page.locator(`[id="${describedBy}"]`)).toHaveText(/.+/);
    expect.soft(await page.locator('[role="alert"], [aria-live="assertive"], [aria-live="polite"]').filter({ hasText: /required|enter|username/i }).count(), 'error announced').toBeGreaterThan(0);
  });
});

/** Holds every same-origin POST (server actions) and aborts it at the end: nothing reaches the server. */
async function holdPosts(page: import('@playwright/test').Page) {
  const held: Array<() => Promise<void>> = [];
  await page.route('**/*', route => {
    const r = route.request();
    if (r.method() === 'POST' && new URL(r.url()).origin === new URL(env.BASE_URL).origin) { held.push(() => route.abort().catch(() => undefined)); return; }
    return route.continue();
  });
  return { count: () => held.length, release: async () => { for (const h of held.splice(0)) await h(); await page.unrouteAll({ behavior: 'ignoreErrors' }); } };
}
/** Pending text of the clicked button, live regions and focus while the request is held. */
async function pendingState(page: import('@playwright/test').Page, button: import('@playwright/test').Locator) {
  const hold = await holdPosts(page);
  const el = (await button.elementHandle())!; // the label changes while pending, so keep the element itself
  const focusBefore = await el.evaluate(b => { (b as HTMLElement).focus(); return (document.activeElement as HTMLElement).outerHTML.slice(0, 60); });
  await el.click();
  await expect.poll(() => hold.count(), { timeout: 10_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  const s = await el.evaluate(b => ({
    label: (b as HTMLElement).innerText.trim(), busy: b.getAttribute('aria-busy') || b.closest('form')?.getAttribute('aria-busy') || '',
    disabled: (b as HTMLButtonElement).disabled,
    live: Array.from(document.querySelectorAll('[role=status], [role=alert], [aria-live]:not([aria-live=off])')).map(e => (e.textContent || '').trim()).filter(Boolean),
    focus: !document.activeElement || document.activeElement === document.body ? '<body>' : (document.activeElement as HTMLElement).outerHTML.slice(0, 60),
  }));
  await hold.release();
  return { ...s, focusKept: s.focus === focusBefore || s.focus.startsWith('<button') };
}

test.describe('AP-20 Status messages (automated proxy, requests held and never sent)', () => {
  test(...tc('TC-AP-20-006', 'sign-in (QA admin, correct password, request held) and recipient Save (QA Org A, held): pending text, live region / aria-busy, focus kept; Approve/Return need a pending submission and NVDA listening stays manual'), async ({ browser, page }) => {
    const report: string[] = [];
    const ctx = await browser.newContext(LOGGED_OUT); const lp = await ctx.newPage();
    const l = new AdminLoginPage(lp); await l.open();
    await lp.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await l.username.fill(env.QA_ADMIN_USER);
    await lp.locator('input[name="password"]').fill(env.get('QA_ADMIN_PASSWORD'));
    const signIn = await pendingState(lp, l.submit);
    await ctx.close();
    await page.goto(await qaOrgHref(page));
    const save = page.locator('main form', { has: page.getByRole('button', { name: 'Save changes' }) }).getByRole('button', { name: 'Save changes' });
    const saving = await pendingState(page, save);
    for (const [what, s] of [['sign in', signIn], ['recipient save', saving]] as const) {
      test.info().annotations.push({ type: 'evidence', description: `${what}: "${s.label}" (disabled ${s.disabled}, aria-busy "${s.busy}"); live [${s.live.join(' | ').slice(0, 120)}]; focus kept ${s.focusKept}` });
      if (!/…|\.\.\.|ing\b/i.test(s.label)) report.push(`${what}: no pending text on the button ("${s.label}")`);
      if (!s.busy && !s.live.some(t => /…|ing\b/i.test(t))) report.push(`${what}: pending state only in the button label (no live region / aria-busy)`);
      if (!s.focusKept) report.push(`${what}: focus moved to ${s.focus}`);
    }
    expect.soft(report, 'status messages programmatically determinable (4.1.3)').toEqual([]);
    expect(signIn.label, 'sign-in shows a pending state').toMatch(/…|\.\.\.|signing/i);
  });
});

test.describe('AP-21 Responsive (signed in)', () => {
  test(...tc('TC-AP-21-002', '390 px'), async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const a = new AdminPage(page, '/admin'); await a.open();
    const onScreen = async () => ((await a.aside.boundingBox())?.x ?? -1) >= 0;
    expect(await onScreen(), 'sidebar collapsed').toBe(false);
    await expect(a.menuButton).toBeVisible();
    await a.menuButton.click();
    await expect.poll(onScreen, { message: 'menu opens the sidebar' }).toBe(true);
    expect.soft(await page.evaluate(() => getComputedStyle(document.body).overflow + getComputedStyle(document.documentElement).overflow), 'background scroll locked').toMatch(/hidden/);
    await page.locator('aside a[href="/admin/donors"]').click();
    await expect(page).toHaveURL(/\/admin\/donors$/);
    await expect.poll(onScreen, { message: 'sidebar closes after navigating' }).toBe(false);
    await a.menuButton.click();
    await expect.poll(onScreen).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(onScreen, { message: 'Escape closes the sidebar' }).toBe(false);
    expect(await a.menuButton.evaluate(b => b === document.activeElement), 'focus back on the menu button').toBe(true);
  });

  test(...tc('TC-AP-21-003', 'Ledger (reconciliation open), Distributions, Audit, Recipients at 360 and 768 px'), async ({ page }) => {
    test.setTimeout(120_000);
    const problems: string[] = [];
    for (const w of [360, 768]) {
      await page.setViewportSize({ width: w, height: 800 });
      const l = new DonationsPage(page); await l.open();
      await l.expand('Fund reconciliation');
      const px = await horizontalOverflow(page);
      if (px > 1) problems.push(`/admin/donations (reconciliation open) @ ${w}px: ${px}px`);
    }
    problems.push(...await overflowSweep(page, ['/admin/funds/distributions', '/admin/audit', '/admin/recipients'], [360, 768]));
    expect(problems).toEqual([]);
  });

  test(...tc('TC-AP-21-004', 'input types/modes; focused field stays in view below the header at phone height'), async ({ page }) => {
    const want: Array<[string, string, Record<string, string>]> = [
      ['/admin/funds/distributions', 'amount', { inputmode: 'decimal' }],
      ['/admin/funds/distributions', 'localCurrencyAmount', { inputmode: 'decimal' }],
      ['/admin/funds/distributions', 'exchangeRate', { inputmode: 'decimal' }],
      ['/admin/recipients/new', 'authorizedContactEmail', { type: 'email' }],
      ['/admin/recipients/new', 'authorizedContactPhone', { type: 'tel' }],
      ['/admin/users/new', 'email', { type: 'email' }],
    ];
    await page.setViewportSize({ width: 390, height: 500 }); // ≈ phone with the on-screen keyboard up
    for (const [path, name, attrs] of want) {
      if (new URL(page.url()).pathname !== path) await new AdminPage(page, path).open();
      const f = page.locator(`main [name="${name}"]`);
      for (const [k, v] of Object.entries(attrs)) await expect.soft(f, `${path} ${name} ${k}`).toHaveAttribute(k, v);
      await f.focus();
      const box = await f.boundingBox();
      const headerBottom = await page.locator('header').first().evaluate(h => getComputedStyle(h).position.match(/sticky|fixed/) ? h.getBoundingClientRect().bottom : 0);
      expect.soft(box && box.y >= headerBottom - 1 && box.y + box.height <= 500, `${path} ${name} visible when focused`).toBe(true);
    }
  });

  test(...tc('TC-AP-21-005', 'Distributions form typed in portrait (never submitted), rotated to landscape and back'), async ({ distributions: d, page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await d.open();
    await d.fund.selectOption({ index: 1 });
    await page.locator('main input[name="amount"]').fill('12.34');
    await page.locator('main input[name="purpose"]').fill('QA orientation check (not submitted)');
    for (const [w, h] of [[1024, 768], [768, 1024]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(300);
      expect.soft(await horizontalOverflow(page), `overflow at ${w}×${h}`).toBeLessThanOrEqual(1);
    }
    await expect(page.locator('main input[name="amount"]')).toHaveValue('12.34');
    await expect(page.locator('main input[name="purpose"]')).toHaveValue('QA orientation check (not submitted)');
    expect(await d.fund.inputValue()).not.toBe('');
  });

  test(...tc('TC-AP-21-006', 'iPad emulation with touch: header, sidebar, Site Content rows, recipient status form'), async ({ browser }) => {
    const context = await browser.newContext({ ...devices['iPad (gen 7)'], storageState: ADMIN_STATE });
    try {
      const page = await context.newPage();
      const small: string[] = [];
      await new AdminPage(page, '/admin/content').open();
      small.push(...await smallTargets(page.locator('header button, main button, main a:text-is("View"), main a:text-is("Edit")')));
      await page.goto(await qaOrgHref(page));
      small.push(...await smallTargets(page.locator('main button, main select')));
      expect(small).toEqual([]);
    } finally { await context.close(); }
  });
});

for (const device of ['iPad (gen 7)', 'iPhone 13', 'Galaxy Tab S4'] as const) {
  test.describe(`AP-21 Real-device smoke (emulated ${device})`, () => {
    test(...tc('TC-AP-21-008', `${device} emulation in Chromium with QA admin (QA_ADMIN_USER); real hardware stays manual`), async ({ browser }) => {
      test.setTimeout(150_000);
      const context = await browser.newContext({ ...devices[device], storageState: { cookies: [], origins: [] } });
      try {
        const page = await context.newPage();
        const login = new AdminLoginPage(page);
        await login.open();
        await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
        await login.signIn(env.QA_ADMIN_USER, env.get('QA_ADMIN_PASSWORD'));
        await page.waitForURL(u => !u.pathname.startsWith('/admin/login'), { timeout: 30_000 });
        const problems: string[] = [];
        for (const path of ['/admin', await qaOrgHref(page), await qaSubmissionHref(page), '/admin/funds/distributions']) {
          const res = await page.goto(path); await page.waitForLoadState('load');
          if (res?.status() !== 200) problems.push(`${path}: HTTP ${res?.status()}`);
          // Content rendered (not stuck on the loading skeleton).
          const rendered = await expect.poll(async () => (await page.locator('main').innerText().catch(() => '')).trim().length, { timeout: 20_000 }).toBeGreaterThan(40).then(() => true, () => false);
          if (!rendered) problems.push(`${path}: main content did not render`);
          // Page heading: the header h1 is `hidden lg:block`, so below 1024 px there is none (finding A11).
          expect.soft(await page.locator('h1:visible').count(), `${path}: a page h1 exists at this width`).toBeGreaterThan(0);
          const px = await horizontalOverflow(page);
          if (px > 1) problems.push(`${path}: scrolls ${px}px sideways`);
        }
        expect.soft(problems).toEqual([]);
        await page.goto('/admin');
        const a = new AdminPage(page);
        if (!(await a.signOut.isVisible())) await a.menuButton.click().catch(() => undefined);
        await a.signOut.click();
        await expect(page).toHaveURL(/\/admin\/login/);
      } finally { await context.close(); }
    });
  });
}

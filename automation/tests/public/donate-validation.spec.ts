import { request as pwRequest } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { DonationsPage, countedThisMonth, money, overviewGross } from '../../src/pages/admin/AdminPages';
import { horizontalOverflow } from '../../src/utils/layout';

/**
 * Donate page without opening Stripe Checkout (daily, creates nothing). Stripe isn't set up for real payments yet
 * (owner, 2026-12-02); cases that open a Checkout session run weekly (tests/weekly/donate-checkout.spec.ts).
 */
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });

test.describe('BS-05 Amount and field validation (UI)', () => {
  test(...tc('TC-BS-05-012', 'UI half: summary and input validity (Stripe amount is checked weekly)'), async ({ donate }) => {
    await donate.open();
    await donate.otherAmount.fill('10.50');
    await expect(donate.summary).toContainText(/\$10\.50?(?!\d)/); // textContent runs straight into "Test mode…"
    await donate.otherAmount.fill('10.555');
    const s = await donate.summaryText();
    const valid = await donate.otherAmount.evaluate(e => (e as HTMLInputElement).checkValidity());
    evidence(`10.555 → summary "${s.match(/Total \S+/)?.[0]}", input valid: ${valid}, step ${await donate.otherAmount.getAttribute('step') ?? '(none: 1)'}`);
    expect(s).not.toMatch(/NaN/);
    expect(s.match(/Total \$([\d,.]+)/)?.[1] ?? '', 'shown with at most 2 decimals').toMatch(/^[\d,]+(\.\d{1,2})?$/);
  });

  test(...tc('TC-BS-05-014'), async ({ donate, page }) => {
    await donate.open();
    for (const typed of ['abc', 'e5', '+', '--1']) {
      await donate.otherAmount.fill('');
      await donate.otherAmount.focus();
      await page.keyboard.type(typed);
      const s = await donate.summaryText();
      evidence(`typed "${typed}" → field "${await donate.otherAmount.inputValue()}", ${s.match(/Total \S+/)?.[0]}`);
      expect.soft(s, typed).not.toMatch(/NaN|undefined|\$-/);
    }
  });

  test(...tc('TC-BS-05-019', 'records whether letters are accepted (no format rule = "per spec" decision)'), async ({ donate }) => {
    await donate.open();
    await expect(donate.phone).toHaveAttribute('type', 'tel');
    await donate.phone.fill('abcd');
    const valid = await donate.phone.evaluate(e => (e as HTMLInputElement).checkValidity());
    evidence(`phone "abcd": ${valid ? 'accepted by the field' : 'rejected by the field'}; pattern ${await donate.phone.getAttribute('pattern') ?? 'none'}`);
    expect(typeof valid).toBe('boolean');
  });

  test(...tc('TC-BS-05-043', 'test-mode notice on /donate (the Stripe "Sandbox" badge is checked weekly)'), async ({ donate }) => {
    await donate.open();
    expect(await donate.summaryText()).toMatch(/Test mode — online giving is not live yet/);
    expect(await donate.summaryText()).toMatch(/no real card is charged/i);
  });

  test(...tc('TC-BS-05-050', 'UI half: the field\'s own minimum (server half weekly)'), async ({ donate }) => {
    await donate.open();
    const min = await donate.otherAmount.getAttribute('min');
    const result: string[] = [];
    for (const v of ['0.49', '0.50', '1']) {
      await donate.otherAmount.fill(v);
      result.push(`${v}: ${await donate.otherAmount.evaluate(e => (e as HTMLInputElement).checkValidity()) ? 'valid' : 'blocked'}`);
    }
    evidence(`min attribute ${min}; ${result.join(', ')}`);
    expect(result[0], '$0.49 blocked').toMatch(/blocked/);
  });

  test(...tc('TC-BS-05-051', 'UI half: what the number field keeps for each format (server half weekly)'), async ({ donate, page }) => {
    await donate.open();
    const out: string[] = [];
    for (const typed of ['1,000', ' 100 ', '0100', '1e2', '100.', '１００']) {
      await donate.otherAmount.fill('');
      await donate.otherAmount.focus();
      await page.keyboard.type(typed);
      const s = await donate.summaryText();
      out.push(`"${typed}" → field "${await donate.otherAmount.inputValue()}", ${s.match(/Total \S+/)?.[0]}`);
      expect.soft(s, typed).not.toMatch(/NaN/);
    }
    evidence(out.join(' | '));
  });
});

test.describe('BS-05 Page behaviour (no checkout)', () => {
  test(...tc('TC-BS-05-047', 'forged return parameters; ledger checked before/after'), async ({ browser, page }) => {
    const admin = await browser.newContext({ storageState: ADMIN_STATE });
    const ledger = new DonationsPage(await admin.newPage());
    await ledger.open();
    const before = (await ledger.bodyText()).match(/Showing \d+–\d+ of (\d+)/)?.[1] ?? '0';
    // Real return page (from Stripe's cancel link): /donate/return?donation=DN-…&status=…  Use an existing unpaid gift.
    const dn = (await ledger.bodyRows().filter({ hasText: 'Pending' }).first().innerText().catch(() => '')).match(/DN-\d+/)?.[0] ?? 'DN-00000';
    const forged = [`/donate/return?donation=${dn}&status=success`, `/donate/return?donation=${dn}&status=success&session_id=cs_test_forged_qa`,
      '/donate/return?donation=DN-00000&status=success', '/donate?checkout=success&session_id=cs_test_forged_qa', '/donate?status=paid'];
    for (const q of forged) {
      await page.goto(q); await page.waitForLoadState('load');
      evidence(`${q.replace(dn, 'DN-<pending>')} → ${new URL(page.url()).pathname}`);
      const t = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
      expect.soft(t, `${q}: no confirmation`).not.toMatch(/thank you for your (gift|donation)|payment (received|confirmed)|receipt (number|#)/i);
      expect.soft(t, `${q}: no other donor's data`).not.toMatch(/@[\w-]+\.\w+/);
    }
    await ledger.open();
    expect((await ledger.bodyText()).match(/Showing \d+–\d+ of (\d+)/)?.[1] ?? '0', 'ledger rows').toBe(before);
    await admin.close();
  });

  test(...tc('TC-BS-05-048', '390 px, form filled up to Pay (not clicked)'), async ({ donate, page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await donate.open();
    await donate.selectCause('Education');
    await donate.amount(50).click();
    await donate.fillDonor('QA Mobile Check', 'qa-validation@example.com');
    await donate.pay.scrollIntoViewIfNeeded();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1);
    const summary = await donate.summary.boundingBox();
    const pay = await donate.pay.boundingBox();
    expect(summary && pay && summary.y < pay.y, 'summary shown before the Pay button').toBe(true);
    await expect(donate.summary).toContainText('Education');
    await expect(donate.pay).toBeEnabled();
  });

  test(...tc('TC-BS-05-049'), async ({ donate, page }) => {
    await donate.open();
    const grouping = await donate.causeRadios().first().evaluate(r => {
      const fs = r.closest('fieldset'); const rg = r.closest('[role="radiogroup"]');
      return fs ? `fieldset/legend "${fs.querySelector('legend')?.textContent?.trim() || ''}"` : rg ? `radiogroup "${rg.getAttribute('aria-label') || rg.getAttribute('aria-labelledby') || ''}"` : '';
    });
    expect(grouping, 'cause radios grouped with a name').toMatch(/"(?!")/);
    await donate.causeRadios().first().focus();
    const focused = () => page.evaluate(() => ((document.activeElement as HTMLInputElement).labels?.[0]?.innerText || '').split(/\n/)[0]);
    const first = await focused();
    await page.keyboard.press('ArrowDown');
    const second = await focused();
    evidence(`arrow key: "${first}" → "${second}"`);
    expect(second, 'arrow keys move within the radio group').not.toBe(first);
    for (const f of [donate.fullName, donate.email, donate.phone]) await expect.soft(f).toHaveAccessibleName(/.+/);
    const pressed = await donate.frequency('Monthly').getAttribute('aria-pressed');
    expect.soft(pressed, 'frequency toggle exposes its state (A5)').not.toBeNull();
  });

  test(...tc('TC-BS-05-056', 'server-rendered form or noscript message (no submit)'), async ({ browser }) => {
    const ctx = await browser.newContext({ javaScriptEnabled: false });
    const page = await ctx.newPage();
    await page.goto('/donate');
    const form = page.locator('main form').filter({ has: page.locator('input[name="email"]') }).first();
    const hasActionFields = await form.locator('input[type=hidden][name^="$ACTION"]').count();
    const noscript = await page.locator('noscript').count();
    evidence(`without JS: form ${await form.count() ? 'rendered' : 'missing'}, server-action fields ${hasActionFields}, noscript tags ${noscript}`);
    expect(hasActionFields > 0 || noscript > 0, 'working server-rendered form or a noscript message').toBe(true);
    await expect(page.getByRole('button', { name: /pay with stripe/i })).toBeVisible();
    await ctx.close();
  });
});

test.describe('BS-05 / AP-04 Webhook and unpaid sessions', () => {
  test(...tc('TC-BS-05-059'), async () => {
    const api = await pwRequest.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } });
    const get = await api.get('/api/stripe/webhook', { failOnStatusCode: false });
    expect.soft(get.status(), 'GET').toBe(405);
    const event = { id: 'evt_qa_forged', type: 'checkout.session.completed', data: { object: { id: 'cs_test_qa_forged', payment_status: 'paid', amount_total: 500, currency: 'usd', metadata: { fund: 'education' } } } };
    for (const [name, headers] of [['no signature', {}], ['bogus signature', { 'stripe-signature': 't=1,v1=deadbeef' }]] as const) {
      const res = await api.post('/api/stripe/webhook', { data: event, headers, failOnStatusCode: false });
      evidence(`${name} → HTTP ${res.status()}`);
      expect.soft(res.status(), name).toBe(400);
    }
    await api.dispose();
  });

  test(...tc('TC-AP-04-003', 'abandoned (unpaid) sessions only: declined-card half needs a completed checkout'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE });
    const page = await ctx.newPage();
    const l = new DonationsPage(page);
    // Paid gifts show "Sent" as their status (O41), so "paid" = neither Pending, Failed nor Refunded.
    const all = await l.allRows();
    const paid = all.filter(r => !/Pending|Failed|Refunded/i.test(r.status));
    const pending = all.filter(r => /Pending/i.test(r.status)).length;
    evidence(`ledger rows: ${all.length} (${pending} pending, ${paid.length} paid and not refunded)`);
    const gross = await overviewGross(page);
    // Compare Overview with every counted row of the month, not with "0.00": paid QA gifts exist since 2026-12-03.
    const counted = countedThisMonth(all);
    const sum = counted.reduce((t, r) => t + money(r.gross), 0);
    evidence(`Overview gross $${gross.toFixed(2)}; paid, unrefunded rows this month: ${counted.length} ($${sum.toFixed(2)})`);
    expect(gross, 'Overview gross = paid gifts this month (pending sessions not counted)').toBeCloseTo(sum, 2);
    await l.open();
    const eligible = Number((await l.bodyText()).match(/(\d+) eligible/)?.[1] ?? -1);
    expect(eligible, 'pending gifts offered for refund (TC-AP-04-009)').toBeLessThanOrEqual(paid.length);
    await ctx.close();
  });

  test(...tc('TC-AP-04-009', 'pending gifts are not in the Full refunds list (direct refund attempt needs a confirmed gift elsewhere)'), async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE });
    const l = new DonationsPage(await ctx.newPage()); await l.open();
    const t = await l.bodyText();
    const section = t.slice(t.indexOf('Full refunds'), t.indexOf('Full refunds') + 300);
    const pendingIds = (await l.bodyRows().allInnerTexts()).filter(r => /\bPending\b/.test(r)).map(r => r.match(/DN-\d+/)?.[0]).filter(Boolean) as string[];
    for (const id of pendingIds) expect.soft(section, `${id} offered for refund`).not.toContain(id);
    expect(section).toMatch(/Only a gift with a confirmed payment can be refunded/);
    await ctx.close();
  });
});

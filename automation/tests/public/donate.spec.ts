import { test, expect, tc } from '../../src/fixtures/test';
import { CAUSES } from '../../src/pages/public/PublicPages';

/** Donate page (BS-05). No test completes a payment; invalid inputs must never reach Stripe. */
test.describe('BS-05 Donate & checkout (no payment)', () => {
  test.beforeEach(async ({ donate }) => { await donate.open(); });

  test(...tc('TC-BS-05-001'), async ({ donate }) => {
    await expect(donate.cause('General Fund')).toBeChecked();
    expect(await donate.summaryText()).toMatch(/General Fund[\s\S]*One-Time[\s\S]*\$100/);
  });

  test(...tc('TC-BS-05-002'), async ({ donate }) => {
    expect(await donate.causeLabels()).toEqual([...CAUSES]);
  });

  test(...tc('TC-BS-05-003'), async ({ donate }) => {
    for (const c of CAUSES) {
      await donate.selectCause(c);
      await expect(donate.cause(c)).toBeChecked();
      expect.soft(await donate.summaryText(), `summary after choosing ${c}`).toContain(c);
    }
    expect(await donate.causeRadios().evaluateAll(rs => rs.filter(r => (r as HTMLInputElement).checked).length)).toBe(1);
  });

  test(...tc('TC-BS-05-004'), async ({ donate }) => {
    await donate.open('?cause=zakat');
    await expect(donate.cause('Zakat')).toBeChecked();
    expect(await donate.summaryText()).toContain('Zakat');
  });

  test(...tc('TC-BS-05-005'), async ({ donate }) => {
    await donate.open('?cause=orphan');
    await expect(donate.cause('Orphan & Vulnerable Child Support')).toBeChecked();
    expect(await donate.summaryText()).toContain('Orphan & Vulnerable Child Support');
  });

  test(...tc('TC-BS-05-006'), async ({ donate, page }) => {
    await donate.open('?cause=xyz');
    await expect(donate.cause('General Fund')).toBeChecked();
    let dialog = false;
    page.on('dialog', d => { dialog = true; d.dismiss(); });
    await donate.open('?cause=%3Cscript%3Ealert(1)%3C%2Fscript%3E');
    await expect(donate.cause('General Fund')).toBeChecked();
    expect(dialog, 'script from the cause parameter executed').toBe(false);
    expect(await page.content()).not.toContain('<script>alert(1)</script>');
  });

  test(...tc('TC-BS-05-007'), async ({ donate }) => {
    for (const f of ['Monthly', 'Quarterly', 'Annual', 'One-Time'] as const) {
      await donate.frequency(f).click();
      expect.soft(await donate.summaryText(), `summary after ${f}`).toContain(f);
    }
  });

  test(...tc('TC-BS-05-008'), async ({ donate }) => {
    for (const [n, shown] of [[25, '$25'], [50, '$50'], [100, '$100'], [500, '$500'], [1000, '$1,000']] as const) {
      await donate.amount(n).click();
      expect.soft(await donate.summaryText(), `total after $${n}`).toContain(shown);
    }
  });

  test(...tc('TC-BS-05-009'), async ({ donate }) => {
    await donate.otherAmount.fill('75');
    expect(await donate.summaryText()).toContain('$75');
  });

  for (const [id, value] of [['TC-BS-05-010', '0'], ['TC-BS-05-011', '-50'], ['TC-BS-05-015', '0.25']] as const) {
    test(...tc(id), async ({ donate, page }) => {
      await donate.otherAmount.fill(value);
      await donate.fillDonor();
      expect.soft(await donate.summaryText(), 'summary never shows a negative total').not.toMatch(/-\s*\$|\$\s*-/);
      // A disabled Pay button is a valid way of blocking the amount.
      if (await donate.pay.isEnabled()) {
        await donate.pay.click();
        await page.waitForTimeout(4000);
      }
      expect(page.url(), `amount ${value} must not reach Stripe`).not.toMatch(/stripe\.com/);
      expect(page.url()).toMatch(/\/donate/);
    });
  }

  test(...tc('TC-BS-05-016'), async ({ donate, page }) => {
    await donate.email.fill('qa-automation@example.com');
    await donate.pay.click();
    await expect(donate.fullName).toHaveJSProperty('validity.valueMissing', true);
    expect(page.url()).toMatch(/\/donate/);
  });

  test(...tc('TC-BS-05-017'), async ({ donate, page }) => {
    await donate.fullName.fill('QA Automation');
    await donate.pay.click();
    await expect(donate.email).toHaveJSProperty('validity.valueMissing', true);
    await donate.email.fill('john@');
    await donate.pay.click();
    expect(await donate.email.evaluate(e => (e as HTMLInputElement).validity.valid)).toBe(false);
    expect(page.url()).toMatch(/\/donate/);
  });

  test(...tc('TC-BS-05-042'), async ({ donate }) => {
    const text = await donate.bodyText();
    expect(text).toMatch(/501\(c\)\(3\)/);
    expect(text).toMatch(/pending/i);
    expect(text).toMatch(/tax (adviser|advisor)/i);
  });

  test(...tc('TC-BS-05-044'), async ({ page }) => {
    const cardInputs = await page.locator('input[autocomplete^="cc-"], input[name*="card" i], input[name*="cvc" i], input[name*="cvv" i]').count();
    expect(cardInputs, 'card fields on the site’s own domain').toBe(0);
  });
});

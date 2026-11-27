import { test, expect, tc } from '../../src/fixtures/test';
import { DRAFT_POLICY_SLUGS, POLICY_SLUGS, PolicyPage } from '../../src/pages/public/PublicPages';

test.describe('BS-04 Contact (no submission)', () => {
  test.beforeEach(async ({ contact }) => { await contact.open(); });

  test(...tc('TC-BS-04-001'), async ({ contact }) => {
    const text = await contact.bodyText();
    // General Information (2026-11-27): Website + Email. No telephone or mailing address is published yet.
    expect(text).toMatch(/Website\s+barakahfoundationusa\.com/i);
    expect(text).toMatch(/Email\s+info@barakahfoundationusa\.com/i);
    expect(text, 'no placeholder mailing address').not.toMatch(/123 Main|Street Address|Your address/i);
  });

  test(...tc('TC-BS-04-002'), async ({ contact }) => {
    const text = await contact.bodyText();
    expect(text, 'telephone number uses the fictitious 555 range').not.toMatch(/\b\d{3}[-. ]555[-. ]\d{4}\b/);
  });

  test(...tc('TC-BS-04-004'), async ({ contact }) => {
    expect(await contact.categoryOptions()).toEqual([
      'General Inquiry', 'Donation Question', 'Zakat Question', 'Sponsorship Question',
      'Assistance Application', 'Volunteer Inquiry', 'Corporate Giving', 'Media Inquiry',
    ]);
    await expect(contact.category).toHaveValue('General Inquiry');
  });

  test(...tc('TC-BS-04-005'), async ({ contact, page }) => {
    await contact.send.click();
    for (const f of [contact.name, contact.email, contact.message]) {
      await expect(f).toHaveJSProperty('validity.valueMissing', true);
    }
    expect(page.url()).toMatch(/\/contact$/);
  });

  test(...tc('TC-BS-04-006'), async ({ contact }) => {
    await contact.name.fill('QA Automation');
    await contact.message.fill('Validation check only');
    await contact.email.fill('abc@');
    await contact.send.click();
    expect(await contact.email.evaluate(e => (e as HTMLInputElement).validity.valid)).toBe(false);
  });

  test(...tc('TC-BS-04-018'), async ({ contact }) => {
    await expect(contact.main.getByText(/do not send confidential financial information/i)).toBeVisible();
  });
});

test.describe('BS-06 Policies', () => {
  test(...tc('TC-BS-06-001'), async ({ page }) => {
    const problems: string[] = [];
    for (const slug of POLICY_SLUGS) {
      const res = await page.goto(`/policies/${slug}`);
      if (res?.status() !== 200) problems.push(`${slug}: HTTP ${res?.status()}`);
      else if (!(await page.locator('h1').first().isVisible())) problems.push(`${slug}: no h1`);
    }
    expect(problems).toEqual([]);
  });

  const sections: Array<[string, string, string[]]> = [
    ['TC-BS-06-003', 'privacy', ['Information We Collect', 'How We Use Information', 'Beneficiary Privacy', 'Sharing', 'Your Choices']],
    ['TC-BS-06-004', 'terms', ['Acceptance', 'Charitable Purpose', 'Accounts', 'Intellectual Property', 'Limitation of Liability']],
    ['TC-BS-06-006', 'recurring', ['monthly', 'quarterly', 'annual', 'Donor Portal']],
    ['TC-BS-06-007', 'child-safeguarding', ['legal name', 'consent']],
  ];
  for (const [id, slug, expected] of sections) {
    test(...tc(id), async ({ page }) => {
      const p = new PolicyPage(page, slug); await p.open();
      const text = (await p.bodyText()).toLowerCase();
      for (const s of expected) expect.soft(text, `/policies/${slug} mentions "${s}"`).toContain(s.toLowerCase());
    });
  }

  test(...tc('TC-BS-06-008'), async ({ page }) => {
    const missing: string[] = [];
    for (const slug of DRAFT_POLICY_SLUGS) {
      const p = new PolicyPage(page, slug); await p.open();
      // Label changed from "Draft for foundation review" to a "Foundation review note" (2026-11-27).
      if (!/Foundation review note|Draft for foundation review/i.test(await p.bodyText())) missing.push(slug);
    }
    expect(missing, 'draft policies without the draft label').toEqual([]);
  });

  test(...tc('TC-BS-06-010'), async ({ page }) => {
    for (const path of ['/portal/register', '/organization/register']) {
      await page.goto(path);
      const hrefs = await page.locator('main form a').evaluateAll(as => as.map(a => a.getAttribute('href')));
      expect.soft(hrefs, `${path} links Terms`).toContain('/policies/terms');
      expect.soft(hrefs, `${path} links Privacy`).toContain('/policies/privacy');
    }
  });
});

test.describe('BS-07 Barakah Assistant chat (no messages sent)', () => {
  test(...tc('TC-BS-07-001'), async ({ home }) => {
    await home.open();
    await home.chat.launcher.click();
    await expect(home.chat.panel).toBeVisible();
    await expect(home.chat.input).toBeVisible();
  });

  test(...tc('TC-BS-07-005'), async ({ home, page }) => {
    await home.open();
    // Escape should close the panel and return focus to the launcher.
    await home.chat.launcher.click();
    await expect(home.chat.panel).toBeVisible();
    await home.chat.input.focus();
    await page.keyboard.press('Escape');
    await expect.soft(home.chat.panel, 'Escape closes the chat panel').toBeHidden({ timeout: 3000 });
    // The close button must also close it and return focus.
    if (await home.chat.panel.isVisible()) await home.chat.closeButton.click();
    await expect(home.chat.panel).toBeHidden();
    await expect(home.chat.launcher, 'focus returns to the launcher').toBeFocused();
  });

  test(...tc('TC-BS-07-006'), async ({ home, page }) => {
    await home.open();
    await home.chat.launcher.click();
    let posted = false;
    page.on('request', r => { if (r.url().includes('/api/chat') && r.method() === 'POST') posted = true; });
    await home.chat.input.fill('   ');
    await home.chat.input.press('Enter');
    if (await home.chat.sendButton.isEnabled().catch(() => false)) await home.chat.sendButton.click().catch(() => undefined);
    await page.waitForTimeout(1500);
    expect(posted, 'an empty message was sent to /api/chat').toBe(false);
  });
});

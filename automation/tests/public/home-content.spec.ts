import { test, expect, tc } from '../../src/fixtures/test';
import { PublicPage } from '../../src/pages/public/PublicPages';

test.describe('BS-02 Home', () => {
  test(...tc('TC-BS-02-001'), async ({ home, page }) => {
    const errors: string[] = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    const res = await home.open();
    expect(res?.status()).toBe(200);
    // The heading is split across lines with <br>, so compare ignoring whitespace.
    expect((await home.h1.textContent() || '').replace(/\s+/g, '')).toBe('GivewithPurpose.BringHope.ChangeaLife.');
    await page.waitForLoadState('networkidle');
    expect(errors, 'console errors on home').toEqual([]);
  });

  test(...tc('TC-BS-02-002'), async ({ home, donate, page }) => {
    await home.open();
    await home.cta(/donate now/i).click();
    await expect(page).toHaveURL(/\/donate/);
    await expect(donate.cause('General Fund')).toBeChecked();
  });

  test(...tc('TC-BS-02-003'), async ({ home, page }) => {
    await home.open();
    await home.cta(/give zakat/i).click();
    await expect(page).toHaveURL(/\/zakat$|\/donate\?cause=zakat$/);
  });

  test(...tc('TC-BS-02-004'), async ({ home, page }) => {
    await home.open();
    await home.cta(/sponsor a child/i).click();
    await expect(page).toHaveURL(/\/sponsor-a-child$/);
  });

  test(...tc('TC-BS-02-007'), async ({ home }) => {
    await home.open();
    expect(await home.cardsUnder(/Support that reaches/)).toEqual([
      'Orphaned & Vulnerable Children', 'Families in Need', 'Elderly People', 'Healthcare',
      'Food & Shelter', 'Education', 'Elderly Care', 'Food & Relief',
    ]);
  });

  test(...tc('TC-BS-02-008'), async ({ home }) => {
    await home.open();
    expect(await home.cardsUnder(/Every donation is a trust/)).toHaveLength(5);
  });

  test(...tc('TC-BS-02-010'), async ({ home }) => {
    await home.open();
    const text = await home.bodyText();
    expect(text).toContain('بركة');
    expect(text).not.toMatch(/lorem ipsum|TODO|placeholder text/i);
  });
});

test.describe('BS-03 Content pages', () => {
  test(...tc('TC-BS-03-001'), async ({ page }) => {
    const p = new PublicPage(page, '/about'); await p.open();
    const text = await p.bodyText();
    for (const s of ['Our Mission', 'Our Vision', 'Our Values', 'Compassion', 'Amanah', 'Transparency', 'Accountability', 'Opportunity', 'Faith-Inspired Service']) {
      expect.soft(text, `About page mentions "${s}"`).toContain(s);
    }
  });

  test(...tc('TC-BS-03-002'), async ({ page }) => {
    const p = new PublicPage(page, '/zakat'); await p.open();
    await expect(p.h1).toHaveText(/Give Your Zakat With Confidence/i);
    const text = await p.bodyText();
    for (const s of ['Zakat Fund Separation', 'How $100 of Zakat Is Recorded', 'Zakat Eligibility']) expect.soft(text).toContain(s);
  });

  test(...tc('TC-BS-03-003'), async ({ page }) => {
    const p = new PublicPage(page, '/zakat'); await p.open();
    const text = await p.bodyText();
    expect(text).toMatch(/\$100\.00/);
    expect(text).toMatch(/\$3\.20/);
    expect(text).toMatch(/Credited to (the )?Zakat Fund[^$]*\$100\.00/i);
  });

  test(...tc('TC-BS-03-004'), async ({ page, donate }) => {
    const p = new PublicPage(page, '/zakat'); await p.open();
    await p.main.getByRole('link', { name: /give zakat now/i }).first().click();
    await expect(page).toHaveURL(/\/donate\?cause=zakat/);
    await expect(donate.cause('Zakat')).toBeChecked();
    expect(await donate.summaryText()).toContain('Zakat');
  });

  test(...tc('TC-BS-03-005'), async ({ sponsor }) => {
    await sponsor.open();
    const profiles = await sponsor.profileHeadings().count();
    // The page shows exactly one of two states; assert the one that applies (never a "not applicable" failure).
    const empty = sponsor.main.getByText(/No sponsorship profiles are available right now/i);
    if (profiles > 0) {
      await expect(empty, `empty-state text must be absent while ${profiles} profile(s) are published`).toHaveCount(0);
      return;
    }
    await expect(empty).toBeVisible();
  });

  test(...tc('TC-BS-03-012'), async ({ page }) => {
    const p = new PublicPage(page, '/transparency'); await p.open();
    const text = await p.bodyText();
    for (const s of ['Unrestricted', 'Zakat', 'Program Restricted', 'Child Sponsorship', 'Campaign Restricted', 'Institutional Contribution']) expect.soft(text).toContain(s);
  });

  test(...tc('TC-BS-03-013'), async ({ page }) => {
    const p = new PublicPage(page, '/financial-reports'); await p.open();
    const text = await p.bodyText();
    // Page copy (2026-11-27): one "Reports will be published here" block naming all four document types.
    for (const s of [/annual reports/i, /Form 990/, /audited statements/i, /impact reports/i]) expect.soft(text).toMatch(s);
    expect(text).toMatch(/No financial filings are available at this time|Not yet available/i);
    const hrefs = await p.main.locator('a[href$=".pdf"]').evaluateAll(as => as.map(a => a.getAttribute('href')));
    for (const h of hrefs) expect.soft((await page.request.get(h!)).status(), `download ${h}`).toBeLessThan(400);
  });

  test(...tc('TC-BS-03-014'), async ({ page }) => {
    const p = new PublicPage(page, '/financial-reports'); await p.open();
    const years = ((await p.bodyText()).match(/\b20\d{2}\b/g) || []).map(Number);
    const future = years.filter(y => y > new Date().getFullYear());
    expect(future, 'report labels dated in a future year').toEqual([]);
  });
});

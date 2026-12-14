import type { Locator, Page } from '@playwright/test';
import { BasePage } from '../BasePage';
import { ChatWidget, SiteFooter, SiteHeader } from '../components/SiteChrome';

/** Shared base for public pages: header, footer and chat are on every page. */
export class PublicPage extends BasePage {
  readonly header: SiteHeader;
  readonly footer: SiteFooter;
  readonly chat: ChatWidget;
  constructor(page: Page, readonly path: string = '/') {
    super(page);
    this.header = new SiteHeader(page);
    this.footer = new SiteFooter(page);
    this.chat = new ChatWidget(page);
  }
  /** Visible h2/h3 headings inside <main>. */
  async sectionHeadings(): Promise<string[]> {
    return (await this.main.locator('h2, h3').allInnerTexts()).map(t => t.trim());
  }
}

export class HomePage extends PublicPage {
  constructor(page: Page) { super(page, '/'); }
  cta(name: RegExp): Locator { return this.main.getByRole('link', { name }).first(); }
  /** h3 titles between the given h2 and the next h2, in document order. */
  async cardsUnder(h2: RegExp): Promise<string[]> {
    const src = h2.source;
    return this.main.evaluate((main, src) => {
      const re = new RegExp(src);
      const heads = [...main.querySelectorAll('h2, h3')] as HTMLElement[];
      const start = heads.findIndex(h => h.tagName === 'H2' && re.test(h.textContent || ''));
      const out: string[] = [];
      for (let i = start + 1; start >= 0 && i < heads.length && heads[i].tagName === 'H3'; i++) out.push((heads[i].textContent || '').trim());
      return out;
    }, src);
  }
}

export const CAUSES = [
  'General Fund', 'Zakat', 'Orphan & Vulnerable Child Support', 'Elderly Assistance', 'Education',
  'Healthcare', 'Food & Essential Needs', 'Housing & Shelter', 'Emergency Relief',
] as const;

export class DonatePage extends PublicPage {
  readonly summary: Locator;
  readonly otherAmount: Locator;
  readonly fullName: Locator;
  readonly email: Locator;
  readonly phone: Locator;
  readonly pay: Locator;
  constructor(page: Page) {
    super(page, '/donate');
    this.summary = page.locator('aside').first();
    this.otherAmount = page.locator('main input[type="number"]').first();
    this.fullName = page.locator('input[name="fullName"]');
    this.email = page.locator('input[name="email"]');
    this.phone = page.locator('input[name="phone"]');
    this.pay = page.getByRole('button', { name: /pay with stripe/i });
  }
  cause(name: string): Locator { return this.page.getByRole('radio', { name: new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\&]/g, '\\$&')) }); }
  causeRadios(): Locator { return this.page.locator('input[type="radio"][name="cause"]'); }
  /** Radios are visually hidden (sr-only); users click the card label. */
  async selectCause(name: string) { await this.page.locator('label', { has: this.cause(name) }).click(); }
  frequency(name: 'One-Time' | 'Monthly' | 'Quarterly' | 'Annual'): Locator { return this.page.getByRole('button', { name, exact: true }); }
  /** Preset amount button. The site labels thousands with a comma ("$1,000" since 2026-12-14; "$1000" before), so both match. */
  amount(n: number): Locator {
    const label = String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',?');
    return this.page.getByRole('button', { name: new RegExp(`^\\$${label}$`) });
  }
  async summaryText(): Promise<string> { return (await this.summary.innerText()).replace(/\s+/g, ' '); }
  async causeLabels(): Promise<string[]> {
    return this.causeRadios().evaluateAll(rs => rs.map(r => {
      const l = (r as HTMLInputElement).labels?.[0]?.innerText || '';
      return l.split('\n')[0].trim();
    }));
  }
  async fillDonor(name = 'QA Automation', email = 'qa-automation@example.com') {
    await this.fullName.fill(name);
    await this.email.fill(email);
  }
}

export class ContactPage extends PublicPage {
  readonly name: Locator; readonly email: Locator; readonly category: Locator; readonly message: Locator;
  readonly honeypot: Locator; readonly send: Locator;
  constructor(page: Page) {
    super(page, '/contact');
    this.name = page.locator('input[name="name"]');
    this.email = page.locator('input[name="email"]');
    this.category = page.locator('select[name="category"]');
    this.message = page.locator('textarea[name="message"]');
    this.honeypot = page.locator('input[name="company_website"]');
    this.send = page.getByRole('button', { name: /send message/i });
  }
  async categoryOptions(): Promise<string[]> { return (await this.category.locator('option').allInnerTexts()).map(s => s.trim()); }
}

export class SponsorPage extends PublicPage {
  constructor(page: Page) { super(page, '/sponsor-a-child'); }
  profileHeadings(): Locator { return this.main.locator('h3').filter({ hasText: /^SP-[0-9A-Z]{8}$/ }); }
}

export class ChildProfilePage extends PublicPage {
  constructor(page: Page, readonly spId: string) { super(page, `/sponsor-a-child/${spId}`); }
  photoUrl(): string { return `/sponsor-a-child/${this.spId}/photo`; }
}

export class PolicyPage extends PublicPage {
  constructor(page: Page, slug: string) { super(page, `/policies/${slug}`); }
}

export const PUBLIC_PATHS = ['/', '/about', '/zakat', '/sponsor-a-child', '/transparency', '/financial-reports', '/contact', '/donate'];
export const POLICY_SLUGS = ['privacy', 'terms', 'donation', 'recurring', 'child-safeguarding', 'conflict-of-interest', 'international-activities', 'donor-privacy', 'accessibility'];
export const DRAFT_POLICY_SLUGS = ['conflict-of-interest', 'international-activities', 'donor-privacy', 'accessibility'];

import type { Locator, Page } from '@playwright/test';

/** Public site header (primary nav + CTAs). */
export class SiteHeader {
  readonly root: Locator;
  readonly primaryNav: Locator;
  readonly donate: Locator;
  readonly donorPortal: Locator;
  readonly menuToggle: Locator;
  constructor(readonly page: Page) {
    this.root = page.locator('header').first();
    this.primaryNav = page.locator('nav[aria-label="Primary"]');
    this.donate = this.root.getByRole('link', { name: /^donate$/i });
    this.donorPortal = this.root.getByRole('link', { name: /donor portal/i });
    this.menuToggle = this.root.getByRole('button', { name: /menu|navigation/i });
  }
  async navLabels(): Promise<string[]> {
    return (await this.primaryNav.getByRole('link').allInnerTexts()).map(t => t.trim().toUpperCase()).filter(Boolean);
  }
  async navHrefs(): Promise<string[]> {
    return this.primaryNav.getByRole('link').evaluateAll(as => as.map(a => a.getAttribute('href') || ''));
  }
}

/** Public site footer with its three link columns. */
export class SiteFooter {
  readonly root: Locator;
  constructor(readonly page: Page) { this.root = page.locator('footer').last(); }
  link(name: string | RegExp): Locator { return this.root.getByRole('link', { name }); }
  async hrefs(): Promise<string[]> {
    return this.root.getByRole('link').evaluateAll(as => [...new Set(as.map(a => a.getAttribute('href') || ''))]);
  }
  async columnTitles(): Promise<string[]> { return (await this.root.locator('h3').allInnerTexts()).map(t => t.trim().toUpperCase()); }
}

/** "Barakah Assistant" chat widget. */
export class ChatWidget {
  readonly launcher: Locator;
  constructor(readonly page: Page) { this.launcher = page.getByRole('button', { name: /open barakah assistant chat/i }); }
  /** The panel is a non-dialog container around the chat form (no role="dialog" on the live site). */
  get input(): Locator { return this.page.locator('textarea[placeholder^="Ask about"]').first(); }
  get panel(): Locator { return this.page.locator('form', { has: this.input }).first(); }
  get sendButton(): Locator { return this.page.getByRole('button', { name: /^send$/i }).first(); }
  get closeButton(): Locator { return this.page.getByRole('button', { name: /close chat/i }).first(); }
}

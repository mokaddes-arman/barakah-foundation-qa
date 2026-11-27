import type { Locator, Page, Response } from '@playwright/test';
import { horizontalOverflow } from '../utils/layout';

/** Common behaviour for every page object. Subclasses set `path`. */
export abstract class BasePage {
  abstract readonly path: string;
  constructor(readonly page: Page) {}

  async open(query = ''): Promise<Response | null> {
    const resp = await this.page.goto(this.path + query, { waitUntil: 'domcontentloaded' });
    await this.page.waitForLoadState('load');
    return resp;
  }

  get h1(): Locator { return this.page.locator('h1').first(); }
  get main(): Locator { return this.page.locator('main'); }
  get skipLink(): Locator { return this.page.getByRole('link', { name: /skip to content/i }); }

  async title(): Promise<string> { return this.page.title(); }
  async metaContent(name: string): Promise<string | null> {
    return this.page.locator(`meta[name="${name}"], meta[property="${name}"]`).first().getAttribute('content');
  }
  async canonical(): Promise<string | null> { return this.page.locator('link[rel="canonical"]').getAttribute('href'); }
  async horizontalOverflow(): Promise<number> { return horizontalOverflow(this.page); }
  async bodyText(): Promise<string> { return (await this.page.locator('body').innerText()).replace(/\s+/g, ' '); }
}

/** A reusable password input with its Show/Hide toggle button. */
export class PasswordField {
  constructor(readonly input: Locator, readonly toggle: Locator) {}
  async type(): Promise<string | null> { return this.input.getAttribute('type'); }
  async toggleName(): Promise<string> {
    return (await this.toggle.getAttribute('aria-label')) || (await this.toggle.innerText()).trim();
  }
}

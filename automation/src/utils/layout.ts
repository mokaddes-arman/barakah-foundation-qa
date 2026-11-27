import type { Page } from '@playwright/test';

/** Pixels the page scrolls sideways (0 = no page-level horizontal scroll). */
export async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const el = document.scrollingElement || document.documentElement;
    return Math.max(0, el.scrollWidth - el.clientWidth);
  });
}

/** Checks a list of paths at a list of widths; returns "path @ width: Npx" for every overflow. */
export async function overflowSweep(page: Page, paths: string[], widths: number[], height = 800): Promise<string[]> {
  const problems: string[] = [];
  for (const w of widths) {
    await page.setViewportSize({ width: w, height });
    for (const p of paths) {
      await page.goto(p, { waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('load');
      const px = await horizontalOverflow(page);
      if (px > 1) problems.push(`${p} @ ${w}px: scrolls ${px}px sideways`);
    }
  }
  return problems;
}

export const PHONE_WIDTHS = [320, 360, 390];
export const ALL_WIDTHS = [320, 390, 768, 1024, 1280, 1440, 1920];

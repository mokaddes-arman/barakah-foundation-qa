import type { Browser, Page } from '@playwright/test';
import { env } from '../config/env';
import { ORG_B_STATE, ORG_STATE } from '../config/paths';
import { OrgLoginPage } from '../pages/org/OrgPages';

/**
 * A signed-in QA org page. Org-portal sessions end ~30 min after sign-in (NOTES O26), so long runs re-sign in when the
 * saved state has expired and refresh the state file for later tests. Correct passwords only (QA accounts).
 */
export async function orgPage(browser: Browser, which: 'A' | 'B' = 'A'): Promise<Page> {
  const state = which === 'A' ? ORG_STATE : ORG_B_STATE;
  const ctx = await browser.newContext({ storageState: state });
  const page = await ctx.newPage();
  const res = await ctx.request.get('/organization', { maxRedirects: 0 });
  if (res.status() === 200) return page;
  await ctx.clearCookies();
  const l = new OrgLoginPage(page); await l.open();
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await l.signIn(which === 'A' ? env.ORG_EMAIL : env.get('ORG_B_EMAIL'), which === 'A' ? env.ORG_PASSWORD : env.get('ORG_B_PASSWORD'));
  await page.waitForURL(u => !u.pathname.startsWith('/organization/login'), { timeout: 30_000 });
  await ctx.storageState({ path: state });
  return page;
}

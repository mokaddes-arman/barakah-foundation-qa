import { request as pwRequest, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE } from '../../src/config/paths';
import { orgPage } from '../../src/support/sessions';
import { OrgRegisterPage, OrgUpdatesPage } from '../../src/pages/org/OrgPages';
import { AdminPage, RecipientDetailPage, RecipientsPage } from '../../src/pages/admin/AdminPages';
import { captureAction, replay, setField } from '../../src/utils/multipart';
import { failIf } from '../../src/utils/blocked';

/**
 * WEEKLY capped rate-limit probes (owner decision 2026-12-09: "Yes, capped"). Each probe stays far below the documented
 * threshold, so it can only show WHERE throttling starts within the cap, or that it never does; it cannot prove the
 * documented limit itself. Caps: 10 registrations, 30 org actions, 20 chat model calls.
 *  - Registrations are named "QA Len <stamp> rate <n>" and closed in the test; global teardown closes any it missed.
 *  - The org action is an update submission with an empty progress text, which the server refuses (nothing is stored).
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 420_000 });

const STAMP = (process.env.QA_RUN_ID || `local${Date.now()}`).replace(/\D/g, '').slice(0, 12);
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });
const RATE_LIMITED = /too many|rate limit|slow down|try again (later|in)/i;

async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  ctx.setDefaultNavigationTimeout(60_000);
  return { ctx, page: await ctx.newPage() };
}
/** "n: status[ limited]" for each call, plus the index of the first throttled one. */
function summarise(results: { status: number; limited: boolean }[]) {
  const first = results.findIndex(r => r.status === 429 || r.limited);
  return { first, log: results.map((r, i) => `${i + 1}:${r.status}${r.limited ? 'L' : ''}`).join(' '), errors: results.filter(r => r.status >= 500).length };
}

test.describe('Capped rate-limit probes (weekly)', () => {
  test(...tc('TC-OP-01-026', '10 registrations within a minute (doc: 20/min); records where throttling starts; every org created is closed'), async ({ browser }) => {
    const ctx = await browser.newContext(LOGGED_OUT); const page = await ctx.newPage();
    const r = new OrgRegisterPage(page); await r.open();
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
    await r.fill({ legalName: `QA Len ${STAMP} rate 0`, contact: `QA Len Contact ${STAMP}`, email: env.ORG_EMAIL.replace(/\+[^@]*@/, `+rate${STAMP}x0@`), password: `QaRate#${STAMP}` });
    const cap = await captureAction(page, '/organization/register', () => r.submit.click());
    const results: { status: number; limited: boolean }[] = [];
    const t0 = Date.now();
    for (let n = 1; n <= 10; n++) {
      const v = setField(setField(cap, 'legalNameEnglish', `QA Len ${STAMP} rate ${n}`), 'email', env.ORG_EMAIL.replace(/\+[^@]*@/, `+rate${STAMP}x${n}@`));
      const res = await replay(ctx.request, v);
      results.push({ status: res.status(), limited: RATE_LIMITED.test(await res.text()) });
    }
    const secs = Math.round((Date.now() - t0) / 1000);
    await ctx.close();
    const s = summarise(results);
    // Close whatever was created (Pending due diligence → Closed).
    const a = await admin(browser);
    const list = new RecipientsPage(a.page); await list.open();
    const hrefs = await a.page.locator('main a[href^="/admin/recipients/"]').filter({ hasText: new RegExp(`QA Len ${STAMP} rate \\d+`) })
      .evaluateAll(as => [...new Set(as.map(x => x.getAttribute('href')!))]);
    const closed: string[] = [];
    for (const h of hrefs) {
      const d = new RecipientDetailPage(a.page, h); await d.open();
      if ((await d.status()) !== 'Closed' && (await d.statusOptions()).includes('Closed')) await d.changeStatus('Closed', `QA rate probe closed ${STAMP}`);
      closed.push(`${(await d.bodyText()).match(/RO-[0-9A-F]{8}/)?.[0] ?? h}:${await d.status()}`);
    }
    await a.ctx.close();
    evidence(`10 registrations in ${secs}s: ${s.log}; first throttled: ${s.first < 0 ? 'none within 10' : `#${s.first + 1}`}; orgs created ${hrefs.length} (${closed.join(', ') || '-'})`);
    expect(s.errors, 'no 5xx').toBe(0);
    expect(closed.every(c => c.endsWith(':Closed')), 'every created org closed').toBe(true);
    if (s.first >= 0) expect(hrefs.length, 'throttled calls created nothing').toBeLessThanOrEqual(s.first);
  });

  test(...tc('TC-OP-12-011', '30 refused org actions (update with empty progress) from QA Org A in bursts of 10 (doc: 200); records where throttling starts'), async ({ browser }) => {
    const page = await orgPage(browser, 'A');
    await new OrgUpdatesPage(page).open();
    const form = page.locator('main form', { has: page.getByRole('button', { name: 'Submit update' }) });
    failIf(!(await form.count()), 'Blocked: QA Org A has no approved child, so the update form is not shown');
    await form.locator('select[name="beneficiaryId"]').selectOption({ index: 1 });
    await form.locator('select[name="quarter"]').selectOption({ index: 0 });
    await form.locator('textarea[name="progress"]').fill(`QA rate probe ${STAMP} (never stored)`);
    const cap = setField(await captureAction(page, '/organization/updates', () => form.getByRole('button', { name: 'Submit update' }).click()), 'progress', '');
    const results: { status: number; limited: boolean }[] = [];
    const t0 = Date.now();
    for (let burst = 0; burst < 3; burst++) {
      const res = await Promise.all(Array.from({ length: 10 }, () => replay(page.context().request, cap)));
      for (const x of res) results.push({ status: x.status(), limited: RATE_LIMITED.test(await x.text()) });
    }
    const secs = Math.round((Date.now() - t0) / 1000);
    const s = summarise(results);
    const stillIn = (await page.context().request.get('/organization', { maxRedirects: 0 })).status();
    await page.context().close();
    const a = await admin(browser);
    await new AdminPage(a.page, '/admin/beneficiaries/updates').open();
    const stored = (await a.page.locator('main').innerText()).includes(`QA rate probe ${STAMP}`);
    await a.ctx.close();
    evidence(`30 actions in ${secs}s: ${s.log}; first throttled: ${s.first < 0 ? 'none within 30' : `#${s.first + 1}`}; session afterwards HTTP ${stillIn}`);
    expect(s.errors, 'no 5xx').toBe(0);
    expect(stored, 'nothing stored').toBe(false);
  });

  test(...tc('TC-BS-07-017', '20 chat requests from one client in bursts of 5 (doc: 100 → 429); records where throttling starts'), async () => {
    const api = await pwRequest.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } });
    const body = (n: number) => ({ data: { contactHandoff: false, messages: [{ role: 'user', content: `QA rate probe ${STAMP} #${n}: reply with the single word ok.` }] }, failOnStatusCode: false, timeout: 90_000 });
    const results: { status: number; limited: boolean; retryAfter?: string }[] = [];
    const t0 = Date.now();
    for (let burst = 0; burst < 4; burst++) {
      const res = await Promise.all(Array.from({ length: 5 }, (_, i) => api.post('/api/chat', body(burst * 5 + i + 1))));
      for (const x of res) results.push({ status: x.status(), limited: RATE_LIMITED.test(await x.text()), retryAfter: x.headers()['retry-after'] });
      if (results.some(r => r.status === 429)) break; // throttling found: stop spending model calls
    }
    const secs = Math.round((Date.now() - t0) / 1000);
    await api.dispose();
    const s = summarise(results);
    const ra = results.find(r => r.retryAfter)?.retryAfter;
    evidence(`${results.length} chat calls in ${secs}s: ${s.log}; first throttled: ${s.first < 0 ? `none within ${results.length}` : `#${s.first + 1}`}${ra ? `; Retry-After ${ra}` : ''}`);
    expect(s.errors, 'no 5xx').toBe(0);
    if (s.first >= 0) expect(results[s.first].status, 'throttled with HTTP 429').toBe(429);
  });
});

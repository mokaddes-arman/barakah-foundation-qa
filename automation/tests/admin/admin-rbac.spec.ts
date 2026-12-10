import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_AREAS, adminSession, NewUserPage, UsersPage } from '../../src/pages/admin/AdminPages';
import { ROLES } from '../../src/data/roles';
import { captureAction, replay, type CapturedAction } from '../../src/utils/multipart';

/**
 * AP-18 role visibility, one seeded QA user per system role (never ADMIN_USER, correct password only).
 * View-only: each test signs in once, reads the sidebar, opens allowed areas and probes blocked ones.
 * Blocked = server-side redirect to the role's home with no page data in the body (HTML or RSC).
 */

/** Every admin area URL, plus sub-routes and retired routes worth probing. */
const PROBE_URLS = [...ADMIN_AREAS.map(([, href]) => href), '/admin/funds/distributions', '/admin/reports', '/admin/users/new'];

const allowedBy = (hrefs: string[]) => (url: string) =>
  hrefs.some(h => url === h || (h !== '/admin' && url.startsWith(h + '/')));

test.describe('AP-18 Role-based access (one QA user per role)', () => {
  test.describe.configure({ timeout: 180_000 });
  for (const r of ROLES) {
    test(...tc(r.tc, `${r.role}: exact sidebar, allowed areas open, every other area URL (not only the listed ones) redirects server-side with no data`), async ({ browser }) => {
      const { context, admin } = await adminSession(browser, env.get(r.envKey), env.QA_ROLE_PASSWORD);
      const page = admin.page;
      try {
        await test.step('lands signed in on an allowed area', async () => {
          const shell = await admin.hasShell();
          const at = new URL(page.url()).pathname;
          // Soft: a wrong landing is a defect, but the access checks below still need to run.
          expect.soft(shell && at === r.home, `after sign-in: at ${at}, signed-in shell ${shell ? 'shown' : 'NOT shown (login form still visible)'}; expected ${r.home}`).toBe(true);
          if (!shell) { await page.goto(r.home); await admin.hasShell(); }
        });

        const links = await test.step('sidebar shows only the role areas', async () => {
          const l = await admin.sidebarLinks();
          expect(l.map(([label]) => label)).toEqual(r.sidebar);
          return l;
        });
        const hrefs = links.map(([, href]) => href);
        const isAllowed = allowedBy(hrefs);

        await test.step('every sidebar area opens', async () => {
          for (const href of hrefs) {
            const res = await page.goto(href, { waitUntil: 'domcontentloaded' });
            expect.soft(res?.status(), `${href} status`).toBe(200);
            expect.soft(new URL(page.url()).pathname, `${href} not redirected`).toBe(href);
          }
        });

        await test.step('listed URLs are outside the role', async () => {
          for (const u of r.docBlocked) expect(isAllowed(u), `${u} is in the sidebar`).toBe(false);
        });

        await test.step('blocked URLs redirect server-side without data', async () => {
          const variants: Array<[string, Record<string, string>]> = [['HTML', {}], ['RSC', { RSC: '1' }]];
          const probes = PROBE_URLS.filter(u => !isAllowed(u)).flatMap(u => variants.map(([kind, headers]) => ({ u, kind, headers })));
          const leaks = (await Promise.all(probes.map(async ({ u, kind, headers }) => {
            const res = await context.request.get(u, { maxRedirects: 0, headers });
            const body = await res.text();
            const loc = res.headers()['location'] || '';
            const out: string[] = [];
            if (res.status() < 300 || res.status() >= 400) out.push(`${kind} ${u} → ${res.status()} (not a redirect)`);
            else if (new URL(loc, env.BASE_URL).pathname !== r.home) out.push(`${kind} ${u} → ${loc} (expected ${r.home})`);
            if (body.length > 2000 || /<h1|<main/i.test(body)) out.push(`${kind} ${u} body has page content (${body.length} bytes)`);
            return out;
          }))).flat();
          expect(leaks).toEqual([]);
        });
      } finally {
        await context.close();
      }
    });
  }
});

/**
 * TC-AP-18-009 (owner-approved 2026-11-30). Replays the real "Create user" server action with a Content Manager session.
 * Positive control first: the Super Admin posts the same payload with a too-short password and must get the validation
 * message, which proves the replay reaches the action. If RBAC were broken, the replay would create `qa_rbac_probe`:
 * the test then fails (Critical in the bug report) and keeps failing until that user is removed, without creating more.
 */
const PROBE = 'qa_rbac_probe';

test.describe('AP-18 Server actions enforce RBAC', () => {
  test(...tc('TC-AP-18-009', '"Create user" action replayed by Content Manager, to the page it is blocked on and to one it may open'), async ({ page, browser }) => {
    test.setTimeout(120_000);
    const users = new UsersPage(page);
    await users.open();
    expect(await users.bodyText(), `probe user "${PROBE}" from an earlier failed run still exists: disable it in Users & Roles`).not.toContain(PROBE);

    const form = new NewUserPage(page);
    await form.open();
    const payload = await form.capturePayload({
      fullName: 'QA RBAC probe (must never exist)', username: PROBE,
      email: env.ORG_EMAIL.replace(/\+[^@]*@/, '+rbac-probe@'), role: 'Content Manager', password: 'x',
    });
    const post = (ctx: import('@playwright/test').APIRequestContext, path: string, body: Record<string, string>) =>
      ctx.post(path, { multipart: body, headers: { Origin: env.BASE_URL }, maxRedirects: 0 });

    await test.step('positive control: Super Admin replay reaches the action', async () => {
      const res = await post(page.request, '/admin/users/new', payload);
      expect(res.status()).toBe(200);
      expect(await res.text()).toContain('Password must be at least 8 characters.');
    });

    const { context } = await adminSession(browser, env.get('QA_ROLE_CONTENT_USER'), env.QA_ROLE_PASSWORD);
    try {
      const valid = { ...payload, password: `Qa-Rbac-Probe-${Date.now()}#Zz` };
      for (const path of ['/admin/users/new', '/admin/content']) {
        await test.step(`Content Manager replay to ${path}`, async () => {
          const res = await post(context.request, path, valid);
          const body = await res.text();
          test.info().annotations.push({ type: 'evidence', description: `${path} → HTTP ${res.status()} ${res.headers()['location'] || ''}`.trim() });
          expect.soft(res.status() === 200 && /created|team member/i.test(body), `${path}: success response`).toBe(false);
        });
      }
    } finally { await context.close(); }

    await users.open();
    expect(await users.bodyText(), 'Content Manager created an admin user').not.toContain(PROBE);
  });
});

/**
 * TC-AP-19-001/002/003: request-level checks on the same non-mutating "Create user" probe as TC-AP-18-009 (too-short
 * password, so even a request that reaches the action creates nothing). Two request shapes: the no-JS form post
 * ($ACTION_ID field) and the browser's fetch (Next-Action header), captured from the form and aborted.
 * Positive control: the Super Admin's same-origin request reaches the action (validation message in the response).
 */
const VALIDATION = 'Password must be at least 8 characters.';
const LEAK = /node_modules|webpack-internal|\.next[\\/]server|\/var\/task|[A-Z]:\\[A-Za-z]|\bat \S+ \(\S+:\d+:\d+\)|"stack"/i;

async function probeRequests(page: import('@playwright/test').Page) {
  const users = new UsersPage(page);
  await users.open();
  expect(await users.bodyText(), `probe user "${PROBE}" from an earlier failed run still exists: disable it in Users & Roles`).not.toContain(PROBE);
  const form = new NewUserPage(page);
  await form.open();
  const payload = await form.capturePayload({
    fullName: 'QA RBAC probe (must never exist)', username: PROBE,
    email: env.ORG_EMAIL.replace(/\+[^@]*@/, '+rbac-probe@'), role: 'Content Manager', password: 'x',
  });
  let cap: CapturedAction | undefined;
  try { cap = await captureAction(page, '/admin/users/new', () => form.form.getByRole('button', { name: 'Create user' }).click()); } catch { /* blocked in the browser */ }
  const post = (ctx: import('@playwright/test').APIRequestContext, headers: Record<string, string> = { Origin: env.BASE_URL }) =>
    ctx.post('/admin/users/new', { multipart: payload, headers, maxRedirects: 0, failOnStatusCode: false });
  return { users, payload, cap, post };
}
const reached = async (res: import('@playwright/test').APIResponse) => (await res.text()).includes(VALIDATION);
const show = (res: import('@playwright/test').APIResponse) => `HTTP ${res.status()}${res.headers()['location'] ? ' → ' + res.headers()['location'] : ''}`;

test.describe('AP-19 Server-action request checks (non-mutating probe)', () => {
  test(...tc('TC-AP-19-001', 'forged Origin on the "Create user" action (form post and fetch); the Super Admin session cookie is sent'), async ({ page }) => {
    const p = await probeRequests(page);
    const out: string[] = [];
    const control = await p.post(page.request);
    out.push(`form post same-origin: ${show(control)}, reached ${await reached(control)}`);
    expect(await reached(control), 'positive control: same-origin form post reaches the action').toBe(true);
    for (const origin of ['https://evil.example', 'https://barakahfoundationusa.com.evil.example', 'null']) {
      const res = await p.post(page.request, { Origin: origin });
      const hit = await reached(res);
      out.push(`form post Origin ${origin}: ${show(res)}, reached ${hit}`);
      expect.soft(hit, `form post with Origin ${origin} reached the action`).toBe(false);
    }
    if (p.cap) {
      const ok = await replay(page.request, p.cap);
      const okHit = await reached(ok);
      out.push(`fetch same-origin: ${show(ok)}, reached ${okHit}`);
      const res = await replay(page.request, p.cap, { origin: 'https://evil.example' });
      const hit = await reached(res);
      out.push(`fetch Origin https://evil.example: ${show(res)}, reached ${hit}`);
      if (okHit) expect.soft(hit, 'fetch with a forged Origin reached the action').toBe(false);
    } else out.push('fetch request not captured (the browser blocked the short password)');
    test.info().annotations.push({ type: 'evidence', description: out.join('; ') });
    await p.users.open();
    expect(await p.users.bodyText(), 'probe user created').not.toContain(PROBE);
  });

  test(...tc('TC-AP-19-002', 'same requests with no cookie'), async ({ page, playwright }) => {
    const p = await probeRequests(page);
    const anon = await playwright.request.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } });
    const out: string[] = [];
    try {
      const control = await p.post(page.request);
      expect(await reached(control), 'positive control: signed-in form post reaches the action').toBe(true);
      const shapes: Array<[string, () => Promise<import('@playwright/test').APIResponse>]> = [['form post', () => p.post(anon)]];
      if (p.cap) { const cap = p.cap; shapes.push(['fetch', () => replay(anon, cap)]); }
      for (const [name, run] of shapes) {
        const res = await run();
        const body = await res.text();
        out.push(`${name} without cookie: ${show(res)}, ${body.length} bytes, reached ${body.includes(VALIDATION)}`);
        expect.soft(body.includes(VALIDATION), `${name} without a session reached the action`).toBe(false);
        expect.soft(/team member|Invite team member|Content Manager/.test(body), `${name} without a session returned admin data`).toBe(false);
      }
    } finally { await anon.dispose(); }
    test.info().annotations.push({ type: 'evidence', description: out.join('; ') });
    await p.users.open();
    expect(await p.users.bodyText(), 'probe user created').not.toContain(PROBE);
  });

  test(...tc('TC-AP-19-003', 'unknown Next-Action id, and the real id with a malformed body'), async ({ page }) => {
    const p = await probeRequests(page);
    const realId = p.cap?.headers['next-action'];
    const variants: Array<[string, Record<string, string>, string]> = [
      ['Next-Action deadbeef, JSON garbage', { 'Next-Action': 'deadbeef' }, '[garbage'],
      ['Next-Action deadbeef, empty body', { 'Next-Action': 'deadbeef' }, ''],
    ];
    if (realId) variants.push(['real action id, malformed body', { 'Next-Action': realId }, '{"0":[[[']);
    const out: string[] = [];
    for (const [name, headers, data] of variants) {
      const res = await page.request.post('/admin/recipients', {
        headers: { ...headers, Origin: env.BASE_URL, 'Content-Type': 'text/plain;charset=UTF-8', Accept: 'text/x-component' },
        data, maxRedirects: 0, failOnStatusCode: false,
      });
      const body = await res.text();
      const leak = body.match(LEAK)?.[0];
      out.push(`${name}: HTTP ${res.status()}, ${body.length} bytes${leak ? `, leak "${leak}"` : ''}${res.status() < 400 ? `, body "${body.slice(0, 160).replace(/\s+/g, ' ')}"` : ''}`);
      // An error status, or Next's generic RSC error row (only a digest id) on a 200 stream.
      const refused = res.status() >= 400 || /^1:E\{"digest":"\d+"\}/m.test(body);
      expect.soft(refused, `${name}: refused with an error (HTTP ${res.status()})`).toBe(true);
      expect.soft(body, `${name}: no admin data`).not.toMatch(/Barakah Foundation USA|team member|RO-[0-9A-F]{8}/);
      expect.soft(leak, `${name}: stack trace / path in the response`).toBeUndefined();
    }
    if (!realId) out.push('real action id not captured');
    test.info().annotations.push({ type: 'evidence', description: out.join('; ') });
  });
});

import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_AREAS, adminSession, NewUserPage, UsersPage } from '../../src/pages/admin/AdminPages';
import { ROLES } from '../../src/data/roles';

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

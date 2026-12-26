import { test, expect, tc } from '../../src/fixtures/test';

/**
 * Direct HTTP checks (no browser). Read-only: every call is a GET/HEAD/OPTIONS or a request
 * the server must reject (wrong method, no session, no webhook signature).
 */
const noRedirect = { maxRedirects: 0 } as const;
const STACK = /\n\s+at\s+\S+\s+\(|node_modules|webpack-internal|\.tsx?:\d+:\d+/;

test.describe('Public & chat API', () => {
  test(...tc('TC-BS-07-013'), async ({ request }) => {
    const res = await request.get('/api/chat');
    expect(res.status()).toBe(405);
    expect(await res.text()).not.toMatch(STACK);
  });

  test(...tc('TC-BS-07-015'), async ({ request }) => {
    for (const q of ['?messageId=bogus', '']) {
      const res = await request.get('/api/chat/thread' + q);
      expect.soft(res.status(), `thread${q || ' (no id)'}`).toBe(400);
      const body = await res.text();
      expect.soft(body).toContain('Invalid thread');
      expect.soft(body).not.toMatch(STACK);
    }
  });
});

test.describe('BS-09 Platform security', () => {
  test(...tc('TC-BS-09-001'), async ({ request }) => {
    const problems: string[] = [];
    for (const p of ['/', '/donate', '/portal/login']) {
      const h = (await request.get(p)).headers();
      const csp = h['content-security-policy'];
      if (!csp) problems.push(`${p}: no enforced Content-Security-Policy (only ${h['content-security-policy-report-only'] ? 'Report-Only' : 'none'})`);
      else if (/'unsafe-eval'/.test(csp)) problems.push(`${p}: enforced CSP allows 'unsafe-eval'`);
    }
    expect(problems, 'pages without an enforced CSP').toEqual([]);
  });

  test(...tc('TC-BS-09-002'), async ({ request }) => {
    for (const p of ['/donate', '/portal/login']) {
      const h = (await request.get(p)).headers();
      const ok = /^(SAMEORIGIN|DENY)$/i.test(h['x-frame-options'] || '') || /frame-ancestors\s+('self'|'none')/.test(h['content-security-policy'] || '');
      expect.soft(ok, `${p} can be framed by another origin`).toBe(true);
    }
  });

  test(...tc('TC-BS-09-003'), async ({ request }) => {
    const exposed: string[] = [];
    for (const p of ['/.env', '/.env.local', '/.git/config', '/.git/HEAD', '/package.json', '/next.config.js']) {
      const res = await request.get(p, noRedirect);
      if (res.status() === 200) exposed.push(`${p} → 200`);
    }
    expect(exposed).toEqual([]);
  });

  test(...tc('TC-BS-09-004'), async ({ request }) => {
    const html = await (await request.get('/donate')).text() + await (await request.get('/')).text();
    const chunks = [...new Set(html.match(/\/_next\/static\/[^"'\s]+\.js/g) || [])];
    const found: string[] = [];
    for (const c of chunks) {
      const js = await (await request.get(c)).text();
      for (const [re, label] of [[/sk_live_[0-9a-zA-Z]{10,}/, 'Stripe live secret'], [/sk_test_[0-9a-zA-Z]{10,}/, 'Stripe test secret'],
        [/whsec_[0-9a-zA-Z]{10,}/, 'Stripe webhook secret'], [/sk-(proj-)?[A-Za-z0-9_-]{20,}/, 'OpenAI key'], [/AIza[0-9A-Za-z_-]{35}/, 'Google API key']] as const) {
        if (re.test(js)) found.push(`${label} in ${c}`);
      }
    }
    expect(chunks.length).toBeGreaterThan(0);
    expect(found).toEqual([]);
  });

  test(...tc('TC-BS-09-005'), async ({ request }) => {
    const leaks: string[] = [];
    for (const p of ['/donate?cause=%00', '/_next/data/x/y.json', '/admin/recipients/not-a-uuid', '/sponsor-a-child/%E0%A4%A']) {
      const body = await (await request.get(p)).text();
      if (STACK.test(body)) leaks.push(p);
    }
    expect(leaks, 'responses containing stack traces or source paths').toEqual([]);
  });

  test(...tc('TC-BS-09-006'), async ({ request }) => {
    const bad: string[] = [];
    for (const [method, p] of [['PUT', '/api/chat'], ['DELETE', '/api/chat'], ['PATCH', '/api/chat/thread'], ['DELETE', '/']] as const) {
      const res = await request.fetch(p, { method, ...noRedirect });
      if (res.status() < 400) bad.push(`${method} ${p} → ${res.status()}`);
    }
    const trace = await request.fetch('/', { method: 'TRACE', ...noRedirect }).catch(() => null);
    if (trace && trace.status() === 200) bad.push('TRACE / → 200');
    expect(bad, 'unexpected HTTP methods accepted').toEqual([]);
  });

  test(...tc('TC-BS-09-007'), async ({ request }) => {
    const bad: string[] = [];
    for (const p of ['/api/chat/thread?messageId=x', '/api/auth/get-session']) {
      const h = (await request.get(p, { headers: { Origin: 'https://evil.test' } })).headers();
      const acao = h['access-control-allow-origin'];
      if (acao === 'https://evil.test') bad.push(`${p}: reflects the foreign origin`);
      if (acao === '*' && h['access-control-allow-credentials'] === 'true') bad.push(`${p}: * with credentials`);
    }
    expect(bad).toEqual([]);
  });

  test(...tc('TC-BS-09-008'), async ({ request }) => {
    const bad: string[] = [];
    for (const p of ['/portal/login', '/organization/login', '/api/auth/get-session']) {
      for (let i = 0; i < 2; i++) {
        const h = (await request.get(p)).headers();
        if ((h['cf-cache-status'] || '').toUpperCase() === 'HIT') bad.push(`${p}: served from CDN cache`);
        if (i === 0 && p !== '/api/auth/get-session' && !/no-store/.test(h['cache-control'] || '')) bad.push(`${p}: Cache-Control "${h['cache-control']}"`);
      }
    }
    expect(bad).toEqual([]);
  });

  test(...tc('TC-BS-09-009'), async ({ request }) => {
    for (const q of ['', '?callbackURL=https://evil.test', '?redirectTo=//evil.test']) {
      const res = await request.get('/api/auth/error' + q, noRedirect);
      const loc = res.headers()['location'] || '';
      if (loc) expect.soft(new URL(loc, 'https://barakahfoundationusa.com').hostname, `redirect for ${q || '(none)'}`).toBe('barakahfoundationusa.com');
    }
  });
});

test.describe('Auth & portal API (DP-14)', () => {
  test(...tc('TC-DP-14-007'), async ({ request }) => {
    const ok = await request.get('/api/auth/ok');
    expect(ok.status()).toBe(200);
    expect(await ok.json()).toEqual({ ok: true });
    const ls = await request.get('/api/auth/list-sessions');
    expect(ls.status()).toBe(401);
    expect(ls.headers()['content-type']).toMatch(/json/);
    expect(await ls.json()).toMatchObject({ code: 'UNAUTHORIZED' });
  });

  test(...tc('TC-DP-14-008'), async ({ request }) => {
    const res = await request.get('/api/portal/support/unread');
    expect(res.status()).toBe(401);
    expect(await res.json()).toEqual({ unread: 0, ticketIds: [], notifications: [] });
  });

  test(...tc('TC-DP-14-016'), async ({ request }) => {
    for (const p of ['/portal/login', '/portal/register', '/portal/forgot-password']) {
      const h = (await request.get(p)).headers();
      expect.soft(h['cache-control'] || '', `${p} Cache-Control`).toMatch(/no-store/);
      expect.soft(h['x-robots-tag'] || '', `${p} X-Robots-Tag`).toMatch(/noindex/);
      expect.soft((h['cf-cache-status'] || '').toUpperCase(), `${p} cf-cache-status`).not.toBe('HIT');
    }
  });

  test(...tc('TC-DP-03-008'), async ({ request }) => {
    const bad: string[] = [];
    for (const p of ['/portal', '/portal/donations', '/portal/sponsorships', '/portal/recurring', '/portal/documents', '/portal/support', '/portal/account']) {
      const res = await request.get(p, noRedirect);
      const loc = new URL(res.headers()['location'] || '/', 'https://barakahfoundationusa.com');
      if (res.status() !== 307 || loc.pathname !== '/portal/login' || loc.searchParams.get('next') !== p) bad.push(`${p} → ${res.status()} ${loc.href}`);
    }
    expect(bad).toEqual([]);
  });
});

test.describe('Admin API & guards', () => {
  test(...tc('TC-AP-02-009'), async ({ request }) => {
    const res = await request.get('/api/admin/notifications');
    expect(res.status()).toBe(401);
    expect(await res.json()).toEqual({ unread: 0, notifications: [], organizationsWaiting: 0 });
  });

  test(...tc('TC-AP-01-009'), async ({ request }) => {
    const bad: string[] = [];
    for (const p of ['/admin', '/admin/donations', '/admin/users', '/admin/settings', '/admin/recipients', '/admin/audit']) {
      const res = await request.get(p, noRedirect);
      const loc = res.headers()['location'] || '';
      const body = await res.text();
      if (![302, 303, 307, 308].includes(res.status()) || !loc.includes('/admin/login')) bad.push(`${p} → ${res.status()} ${loc}`);
      if (/Gross gifts|Recipient organizations|Audit Trail/.test(body)) bad.push(`${p}: admin data in redirect body`);
    }
    expect(bad).toEqual([]);
  });

  test(...tc('TC-AP-08-027'), async ({ request }) => {
    const res = await request.get('/admin/recipients/00000000-0000-0000-0000-000000000000/documents/00000000-0000-0000-0000-000000000000', noRedirect);
    expect([302, 303, 307, 308]).toContain(res.status());
    expect(res.headers()['location'] || '').toContain('/admin/login');
  });

  test(...tc('TC-AP-06-020'), async ({ request }) => {
    for (const suffix of ['photo', 'photo?download=1', 'consent']) {
      const res = await request.get(`/admin/beneficiaries/submissions/00000000-0000-0000-0000-000000000000/${suffix}`, noRedirect);
      expect.soft([302, 303, 307, 308], suffix).toContain(res.status());
      expect.soft(res.headers()['content-type'] || '', `${suffix} returns no file`).not.toMatch(/image|pdf|octet-stream/);
    }
  });
});

test.describe('Organization portal API & guards', () => {
  test(...tc('TC-OP-02-009'), async ({ request }) => {
    const bad: string[] = [];
    for (const p of ['/organization', '/organization/pending', '/organization/children', '/organization/updates', '/organization/funds', '/organization/documents', '/organization/messages', '/organization/profile']) {
      const res = await request.get(p, noRedirect);
      // Since 2026-12-26 the redirect is absolute and carries ?next=<page>; the guard is the same.
      if (res.status() !== 307 || !/^(https?:\/\/[^/]+)?\/organization\/login(\?next=[^&]*)?$/.test(res.headers()['location'] || '')) bad.push(`${p} → ${res.status()} ${res.headers()['location']}`);
    }
    expect(bad).toEqual([]);
  });

  test(...tc('TC-OP-02-010'), async ({ request }) => {
    for (const p of ['/organization/dashboard', '/organization/settings']) {
      const res = await request.get(p, noRedirect);
      expect.soft(res.status(), p).toBe(404);
      expect.soft(await res.text()).not.toMatch(STACK);
    }
    const trav = await request.get('/organization/../admin', noRedirect);
    expect([302, 303, 307, 308, 404]).toContain(trav.status());
  });

  test(...tc('TC-OP-02-023'), async ({ request }) => {
    const bad: string[] = [];
    for (const p of ['/organization/login', '/organization/register', '/organization/forgot-password', '/organization/reset-password', '/organization/children']) {
      const r = await request.get(p, noRedirect); const h = r.headers();
      // A signed-out protected page is an empty 307 to the login page: nothing to cache, so no-store is not required there.
      if (!(r.status() >= 300 && r.status() < 400) && !/no-store/.test(h['cache-control'] || '')) bad.push(`${p}: Cache-Control ${h['cache-control']}`);
      if (!/noindex/.test(h['x-robots-tag'] || '')) bad.push(`${p}: X-Robots-Tag ${h['x-robots-tag']}`);
      if (p !== '/organization/children') {
        if (!/max-age/.test(h['strict-transport-security'] || '')) bad.push(`${p}: no HSTS`);
        if (!/SAMEORIGIN|DENY/i.test(h['x-frame-options'] || '')) bad.push(`${p}: no X-Frame-Options`);
        if (h['x-content-type-options'] !== 'nosniff') bad.push(`${p}: no nosniff`);
      }
    }
    expect(bad).toEqual([]);
  });

  test(...tc('TC-OP-12-001'), async ({ request }) => {
    const robots = await (await request.get('/robots.txt')).text();
    expect(robots).toMatch(/Disallow:\s*\/organization/);
    const sm = await (await request.get('/sitemap.xml')).text();
    expect(sm).not.toMatch(/\/organization/);
    const html = await (await request.get('/organization/login')).text();
    expect(html).toMatch(/<meta name="robots" content="noindex, nofollow"/);
  });

  test(...tc('TC-OP-12-002'), async ({ request }) => {
    const h = (await request.get('/organization/login')).headers();
    expect(h['content-security-policy'], 'enforced CSP header on the org portal').toBeTruthy();
  });

  test(...tc('TC-OP-12-003'), async ({ request }) => {
    for (const p of ['/api/organization', '/api/organization/me', '/api/org']) expect.soft((await request.get(p)).status(), p).toBe(404);
  });

  test(...tc('TC-OP-12-007', 'logged-out half: session endpoint returns null'), async ({ request }) => {
    const res = await request.get('/api/auth/get-session');
    expect(res.status()).toBe(200);
    expect(await res.text()).toBe('null');
  });

  test(...tc('TC-OP-12-008'), async ({ request }) => {
    const bad: string[] = [];
    for (const method of ['PUT', 'DELETE']) {
      const res = await request.fetch('/organization/login', { method, ...noRedirect });
      if (res.status() === 200) bad.push(`${method} → 200`);
    }
    const trace = await request.fetch('/organization/login', { method: 'TRACE', ...noRedirect }).catch(() => null);
    if (trace?.status() === 200) bad.push('TRACE → 200');
    expect(bad, 'unexpected HTTP methods accepted on /organization/login').toEqual([]);
  });

  test(...tc('TC-OP-12-009'), async ({ request }) => {
    const h = (await request.get('/organization/login')).headers();
    expect(h['x-frame-options'] || '').toMatch(/SAMEORIGIN|DENY/i);
  });

  test(...tc('TC-OP-12-010'), async ({ request }) => {
    for (let i = 0; i < 2; i++) {
      const h = (await request.get('/organization/login')).headers();
      expect((h['cf-cache-status'] || 'DYNAMIC').toUpperCase()).not.toBe('HIT');
    }
  });

  test(...tc('TC-OP-08-007'), async ({ request }) => {
    const res = await request.get('/admin/recipients/00000000-0000-0000-0000-000000000000/documents/00000000-0000-0000-0000-000000000000', noRedirect);
    expect([302, 303, 307, 308]).toContain(res.status());
    expect(res.headers()['content-type'] || '').not.toMatch(/pdf|image|octet-stream/);
  });
});

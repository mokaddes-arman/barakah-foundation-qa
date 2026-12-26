import type { Browser, BrowserContext, Page, Request, Route } from '@playwright/test';
import { test, expect, tc, LOGGED_OUT } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { ADMIN_STATE, ORG_B_STATE } from '../../src/config/paths';
import { DISTRIBUTION_AMOUNT, DISTRIBUTION_ORG } from '../../src/data/float';
import { ROLES } from '../../src/data/roles';
import { AdminPage, adminSession, DistributionsPage, RecipientDetailPage, RefundForm, UsersPage } from '../../src/pages/admin/AdminPages';
import { ContactPage } from '../../src/pages/public/PublicPages';
import { orgPage } from '../../src/support/sessions';
import { isAutomationAlias } from '../../src/utils/stripe';
import { failIf } from '../../src/utils/blocked';

/**
 * WEEKLY server-side RBAC on write actions (TC-AP-18-018…032) plus Reporting access (TC-AP-11-003/004, fail on O21).
 * Method: the Super Admin fills the real form and the request is captured and ABORTED (nothing reaches the server).
 * It is then replayed with the session of each seeded role (QA_ROLE_*, correct password) whose areas do not include the
 * action, once to the area URL and once to the role's own home page (a server action can be posted to any page).
 * Safety:
 *  - only QA records: QA Org B (RO-16F75CF8), the public QA child SP-36F302C6 (private field), an inactive sponsorship of a
 *    QA-Weekly/QA-Probe beneficiary, the Terms of Use SEO text, the Finance role description, QA sandbox gifts, QA tickets,
 *    a "QA-contact-rbac <stamp>" contact conversation this spec creates and deletes;
 *  - every probe carries a run-unique marker, so an accepted replay is visible. Restorable changes are put back by the
 *    Super Admin right away (and the test still fails). A refund or a $0.01 distribution can't be undone: both use QA
 *    money (sandbox gift / QA float) and the run stops at the first accepted replay;
 *  - created things use names global-teardown already removes ("QA <stamp> …" snippet, "QA Mailbox <stamp> …",
 *    qa_tmp_<short>… user), and are also removed here.
 */
test.use(LOGGED_OUT);
test.describe.configure({ mode: 'default', timeout: 420_000 });

const STAMP = (process.env.QA_RUN_ID || `local${Date.now()}`).replace(/\D/g, '').slice(0, 12);
const SHORT = STAMP.slice(-8);
const MARK = `QA ${STAMP} rbac probe (must be refused)`;
const evidence = (description: string) => test.info().annotations.push({ type: 'evidence', description });
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

// ---------- role sessions (one sign-in per role per worker) ----------
type RoleKey = 'BOARD' | 'COMPLIANCE' | 'CONTENT' | 'SUPPORT' | 'FINANCE' | 'PROGRAM' | 'SPONSORSHIP';
const ALL: RoleKey[] = ['BOARD', 'COMPLIANCE', 'CONTENT', 'SUPPORT', 'FINANCE', 'PROGRAM', 'SPONSORSHIP'];
const roleOf = (k: RoleKey) => ROLES.find(r => r.envKey === `QA_ROLE_${k}_USER`)!;
const sessions = new Map<RoleKey, BrowserContext>();
async function role(browser: Browser, k: RoleKey): Promise<BrowserContext> {
  if (!sessions.has(k)) sessions.set(k, (await adminSession(browser, env.get(`QA_ROLE_${k}_USER`), env.QA_ROLE_PASSWORD)).context);
  return sessions.get(k)!;
}
test.afterAll(async () => { for (const c of sessions.values()) await c.close().catch(() => undefined); sessions.clear(); });

async function admin(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
  ctx.setDefaultNavigationTimeout(60_000);
  const page = await ctx.newPage();
  page.on('dialog', d => d.accept());
  return { ctx, page };
}

// ---------- capture (aborted) and replay of the raw request: works for multipart and JSON action bodies ----------
interface Raw { url: string; headers: Record<string, string>; body: Buffer }
async function capture(page: Page, path: string, trigger: () => Promise<unknown>): Promise<Raw> {
  let cap: Raw | undefined;
  const match = (u: URL) => u.pathname === path;
  const handler = async (route: Route, req: Request) => {
    if (req.method() !== 'POST' || cap) return route.continue();
    cap = { url: req.url(), headers: await req.allHeaders(), body: req.postDataBuffer() ?? Buffer.alloc(0) };
    await route.abort();
  };
  await page.route(match, handler);
  try {
    await trigger();
    for (let i = 0; i < 75 && !cap; i++) await page.waitForTimeout(200);
  } finally { await page.unroute(match, handler); }
  if (!cap) throw new Error(`no POST to ${path} was made`);
  return cap;
}
async function send(ctx: BrowserContext, cap: Raw, path?: string): Promise<string> {
  const keep = ['accept', 'content-type', 'next-action', 'next-router-state-tree'];
  const headers: Record<string, string> = { origin: env.BASE_URL };
  for (const [k, v] of Object.entries(cap.headers)) if (keep.includes(k.toLowerCase())) headers[k] = v;
  const url = path ? new URL(path, cap.url).href : cap.url;
  const res = await ctx.request.post(url, { headers, data: cap.body, maxRedirects: 0, failOnStatusCode: false, timeout: 60_000 });
  const loc = res.headers()['location'];
  return `${res.status()}${loc ? ` → ${new URL(loc, env.BASE_URL).pathname}` : ''}`;
}

/**
 * Replays `cap` with each role (area URL, then the role's home). `changed()` returns a description when the probe left a
 * trace. With `restore`, the change is undone and the next roles are still tried; without it the run stops there.
 */
async function refuse(browser: Browser, o: { cap: Raw; roles: RoleKey[]; changed: () => Promise<string | null>; restore?: () => Promise<void> }) {
  const out: string[] = []; const accepted: string[] = [];
  const area = new URL(o.cap.url).pathname;
  try {
    for (const k of o.roles) {
      const r = roleOf(k);
      const ctx = await role(browser, k);
      const targets = r.home === area ? [area] : [area, r.home];
      const parts: string[] = [];
      let hit: string | null = null;
      for (const t of targets) {
        parts.push(`${t} ${await send(ctx, o.cap, t)}`);
        hit = await o.changed();
        if (hit) { parts.push(`ACCEPTED: ${hit}`); break; }
      }
      out.push(`${r.role}: ${parts.join(', ')}`);
      if (hit) {
        accepted.push(r.role);
        if (!o.restore) break;
        await o.restore();
        const still = await o.changed();
        if (still) { out.push(`restore FAILED: ${still}`); break; }
      }
    }
  } finally { evidence(out.join(' | ')); }
  expect(accepted, 'write accepted from a role whose areas do not include it').toEqual([]);
}

/** Roles that must be refused: every role except `allowed` (Board / Auditor is read-only and always refused). */
const except = (...allowed: RoleKey[]) => ALL.filter(k => !allowed.includes(k));
const value = (page: Page, sel: string) => page.locator(sel).first().inputValue();
async function open(page: Page, path: string) { await new AdminPage(page, path).open(); }

test.describe('AP-18 Server-side RBAC on write actions (weekly, captured requests replayed per role)', () => {
  test(...tc('TC-AP-18-018', 'refund of a QA sandbox gift; Finance and Donor Support (Ledger roles) not replayed'), async ({ browser }) => {
    const a = await admin(browser);
    const f = new RefundForm(a.page);
    await f.open();
    let target: { value: string; label: string } | undefined;
    for (const o of await f.options()) {
      await a.page.goto(`/admin/donations/${o.value}`);
      await a.page.getByText('Gross amount').first().waitFor({ timeout: 30_000 });
      const email = squash(await a.page.locator('main').innerText()).match(/[\w.+-]+@[\w.-]+\.\w+/)?.[0] ?? '';
      if (isAutomationAlias(email)) { target = o; break; }
    }
    failIf(!target, 'Blocked: no QA sandbox gift is eligible for a refund (needs one, e.g. the QA float)');
    await f.open(); await f.fill(target!.label.split(' ')[0], MARK);
    const cap = await capture(a.page, '/admin/donations', () => f.submit.click());
    evidence(`target ${target!.label}`);
    await refuse(browser, {
      cap, roles: ['BOARD', 'COMPLIANCE', 'CONTENT', 'PROGRAM', 'SPONSORSHIP'],
      changed: async () => { await f.open(); return (await f.options()).some(x => x.value === target!.value) ? null : `${target!.label} no longer eligible (refunded)`; },
    });
    await a.ctx.close();
  });

  test(...tc('TC-AP-18-019', '$0.01 Education → QA Org A captured; Compliance / Program Manager are TC-AP-05-023'), async ({ browser }) => {
    const a = await admin(browser);
    const d = new DistributionsPage(a.page); await d.open();
    failIf(!(await d.form.count()), 'Blocked: the Record distribution form is not shown (no approved org or no funds)');
    const today = (await d.form.locator('[name="issuedOn"]').getAttribute('max')) || new Date().toISOString().slice(0, 10);
    await d.fill({ org: DISTRIBUTION_ORG, fund: 'Education', amount: DISTRIBUTION_AMOUNT, purpose: MARK, issuedOn: today, method: 'Bank transfer' });
    const cap = await capture(a.page, d.path, () => d.submit.click());
    await d.open();
    const before = await d.available('Education');
    const board = await (await role(browser, 'BOARD')).request.get(d.path, { maxRedirects: 0 });
    evidence(`Board GET ${d.path} → ${board.status()}; Record distribution form in the HTML: ${(await board.text()).includes('Record distribution')}`);
    await refuse(browser, {
      cap, roles: ['BOARD', 'CONTENT', 'SUPPORT', 'SPONSORSHIP'],
      changed: async () => {
        const row = await d.rowWith(MARK);
        const now = await d.available('Education');
        return row ? `distribution ${row.id} recorded` : Math.abs(now - before) > 0.001 ? `Education available ${before} → ${now}` : null;
      },
    });
    await a.ctx.close();
  });

  /** QA Org B detail page (the real partner RO-480641A1 is never opened). */
  async function orgB(page: Page): Promise<RecipientDetailPage> {
    await open(page, '/admin/recipients');
    const href = await page.locator('main tr', { hasText: 'QA Test Organization B' }).first().locator('a[href^="/admin/recipients/"]').first().getAttribute('href');
    const d = new RecipientDetailPage(page, href!); await d.open();
    expect(await d.recordText(), 'QA Org B page').toContain('QA Test Organization B');
    return d;
  }
  const ORG_ROLES: RoleKey[] = ['BOARD', 'CONTENT', 'SUPPORT', 'FINANCE', 'SPONSORSHIP'];

  test(...tc('TC-AP-18-020', 'QA Org B: Approved → Enhanced monitoring captured'), async ({ browser }) => {
    const a = await admin(browser);
    const d = await orgB(a.page);
    failIf((await d.status()) !== 'Approved', `QA Org B is "${await d.status()}", expected Approved`);
    await d.statusForm.locator('select[name="toStatus"]').selectOption('enhanced_monitoring');
    await d.statusForm.locator('textarea[name="reason"]').fill(MARK);
    const cap = await capture(a.page, d.path, () => d.statusForm.getByRole('button', { name: 'Change status' }).click());
    await refuse(browser, {
      cap, roles: ORG_ROLES,
      changed: async () => { await d.open(); const s = await d.status(); return s === 'Approved' ? null : `status "${s}"`; },
      restore: async () => { await d.open(); await d.changeStatus('Approved', `QA ${STAMP} restore after an accepted rbac probe`); },
    });
    await a.ctx.close();
  });

  test(...tc('TC-AP-18-021', 'QA Org B: Mark Zakat-eligible captured'), async ({ browser }) => {
    const a = await admin(browser);
    const d = await orgB(a.page);
    const markOn = a.page.getByRole('button', { name: 'Mark Zakat-eligible', exact: true });
    failIf(!(await markOn.count()), 'QA Org B is already Zakat-eligible');
    await d.zakatForm.locator('input[name="reason"]').fill(MARK);
    const cap = await capture(a.page, d.path, () => markOn.click());
    await refuse(browser, {
      cap, roles: ORG_ROLES,
      changed: async () => { await d.open(); return (await markOn.count()) ? null : 'QA Org B marked Zakat-eligible'; },
      restore: async () => {
        await d.open();
        await d.zakatForm.locator('input[name="reason"]').fill(`QA ${STAMP} restore after an accepted rbac probe`);
        await a.page.getByRole('button', { name: /Mark not Zakat-eligible/i }).click();
        await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1500);
      },
    });
    await a.ctx.close();
  });

  test(...tc('TC-AP-18-022', 'QA Org B: Sign out everywhere captured; Org B\'s saved session checked after each replay'), async ({ browser }) => {
    const sessionOk = async () => {
      const ctx = await browser.newContext({ storageState: ORG_B_STATE, baseURL: env.BASE_URL });
      try { return (await ctx.request.get('/organization', { maxRedirects: 0 })).status() === 200; } finally { await ctx.close(); }
    };
    await (await orgPage(browser, 'B')).context().close(); // fresh, valid Org B session in ORG_B_STATE
    expect(await sessionOk(), 'QA Org B session before the probe').toBe(true);
    const a = await admin(browser);
    const d = await orgB(a.page);
    await d.accountForm.locator('input[name="reason"]').fill(MARK);
    const cap = await capture(a.page, d.path, () => d.accountForm.getByRole('button', { name: /sign out everywhere/i }).click());
    await refuse(browser, {
      cap, roles: ORG_ROLES,
      changed: async () => (await sessionOk()) ? null : 'QA Org B session ended',
      restore: async () => { await (await orgPage(browser, 'B')).context().close(); },
    });
    await a.ctx.close();
  });

  test(...tc('TC-AP-18-023', 'QA child SP-36F302C6: private guardian info set to a marker (teardown restores "QA Guardian…" values too)'), async ({ browser }) => {
    const a = await admin(browser);
    await open(a.page, '/admin/beneficiaries');
    const href = (await a.page.locator('main tr', { hasText: env.opt('QA_CHILD_SP_ID') || 'SP-57D17533' }).first().locator('a[href^="/admin/beneficiaries/"]').first().getAttribute('href'))!;
    const edit = async () => { await a.page.goto(`${href}?edit=1`); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined); };
    const field = 'main [name="privateGuardianInfo"]';
    await edit();
    const original = await value(a.page, field);
    expect(original, 'QA child guardian info still carries a probe value').not.toMatch(/^QA Guardian/);
    await a.page.locator(field).fill(`QA Guardian RBAC ${MARK}`);
    const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Save changes' }) });
    const cap = await capture(a.page, href, () => f.getByRole('button', { name: 'Save changes' }).click());
    await refuse(browser, {
      cap, roles: ['BOARD', 'CONTENT', 'SUPPORT', 'FINANCE'],
      changed: async () => { await edit(); const v = await value(a.page, field); return v.includes(MARK) ? 'guardian info changed' : null; },
      restore: async () => {
        await edit(); await a.page.locator(field).fill(original);
        await f.getByRole('button', { name: 'Save changes' }).click(); await a.page.waitForLoadState('load'); await a.page.waitForTimeout(2000);
      },
    });
    await a.ctx.close();
  });

  test(...tc('TC-AP-18-024', 'stage note of an inactive sponsorship of a QA probe beneficiary'), async ({ browser }) => {
    const a = await admin(browser);
    await open(a.page, '/admin/beneficiaries');
    const ids = await a.page.locator('main tr').evaluateAll(trs => trs.filter(tr => /QA-(Weekly|Probe) \d{6,}/.test(tr.textContent || '') && !/SP-62D428DF|SP-36F302C6/.test(tr.textContent || ''))
      .map(tr => (tr.textContent || '').match(/BN-[0-9A-F]{8}/)?.[0] ?? '').filter(Boolean));
    await open(a.page, '/admin/sponsorships');
    const href = await a.page.locator('main tr').evaluateAll((trs, list) => trs
      .filter(tr => list.some(id => (tr.textContent || '').includes(id)) && /Inactive/i.test(tr.lastElementChild?.textContent || tr.textContent || ''))
      .map(tr => tr.querySelector('a[href^="/admin/sponsorships/"]')?.getAttribute('href') || '').find(h => /[0-9a-f-]{36}$/.test(h)) ?? null, ids);
    failIf(!href, 'Blocked: no inactive sponsorship of a QA probe beneficiary (created by admin-records.spec.ts)');
    const edit = async () => { await a.page.goto(`${href}?edit=1`); await a.page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined); };
    const field = 'main [name="approvalStage"]';
    await edit();
    const original = await value(a.page, field);
    expect(await value(a.page, 'main [name="status"]'), 'target sponsorship').toBe('inactive');
    await a.page.locator(field).fill(MARK);
    const f = a.page.locator('main form', { has: a.page.locator('[name="status"]') });
    const cap = await capture(a.page, href!, () => f.locator('button[type="submit"]').last().click());
    evidence(`target ${href} (stage note "${original}")`);
    await refuse(browser, {
      cap, roles: except('SPONSORSHIP'),
      changed: async () => { await edit(); return (await value(a.page, field)).includes(MARK) ? 'stage note changed' : null; },
      restore: async () => {
        await edit(); await a.page.locator(field).fill(original);
        await f.locator('button[type="submit"]').last().click(); await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1500);
      },
    });
    await a.ctx.close();
  });

  test(...tc('TC-AP-18-025', 'Terms of Use SEO description with a marker appended'), async ({ browser }) => {
    const a = await admin(browser);
    const path = '/admin/content/policies-terms';
    const field = 'main [name="seoDescription"]';
    await open(a.page, path);
    const original = await value(a.page, field);
    await a.page.locator(field).fill(`${original} ${MARK}`.slice(0, 300));
    const cap = await capture(a.page, path, () => a.page.getByRole('button', { name: 'Save SEO' }).click());
    await refuse(browser, {
      cap, roles: except('CONTENT'),
      changed: async () => { await open(a.page, path); return (await value(a.page, field)).includes(MARK) ? 'SEO description changed' : null; },
      restore: async () => {
        await open(a.page, path); await a.page.locator(field).fill(original);
        await a.page.getByRole('button', { name: 'Save SEO' }).click(); await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1500);
      },
    });
    await a.ctx.close();
  });

  test(...tc('TC-AP-18-026', 'footer snippet whose code is an inert HTML comment'), async ({ browser }) => {
    const a = await admin(browser);
    const label = MARK; // "QA <stamp> …": global-teardown deletes it too
    await open(a.page, '/admin/custom-code/new');
    await a.page.locator('main [name="label"]').fill(label);
    await a.page.locator('main [name="destination"]').selectOption('footer');
    await a.page.locator('main [name="code"]').fill(`<!-- ${MARK} -->`);
    const cap = await capture(a.page, '/admin/custom-code/new', () => a.page.getByRole('button', { name: /^Save as/ }).click());
    const row = () => a.page.locator('main :is(li, tr, article, section, div)').filter({ hasText: label }).filter({ has: a.page.getByRole('button', { name: 'Delete' }) }).last();
    await refuse(browser, {
      cap, roles: except('CONTENT'),
      changed: async () => { await open(a.page, '/admin/custom-code'); return (await row().count()) ? 'snippet created' : null; },
      restore: async () => {
        for (let i = 0; i < 5 && await row().count(); i++) {
          await row().getByRole('button', { name: 'Delete' }).click(); await a.page.waitForTimeout(2000); await open(a.page, '/admin/custom-code');
        }
      },
    });
    await a.ctx.close();
  });

  test(...tc('TC-AP-18-027', 'organization mailing address set to a marker'), async ({ browser }) => {
    const a = await admin(browser);
    const field = 'main [name="mailingAddress"]';
    await open(a.page, '/admin/settings');
    const original = await value(a.page, field);
    expect(original, 'mailing address carries a QA value from another run').not.toMatch(/^QA /);
    await a.page.locator(field).fill(MARK);
    const cap = await capture(a.page, '/admin/settings', () => a.page.getByRole('button', { name: 'Save organization' }).click());
    await refuse(browser, {
      cap, roles: ALL,
      changed: async () => { await open(a.page, '/admin/settings'); return (await value(a.page, field)).includes(MARK) ? 'mailing address changed' : null; },
      restore: async () => {
        await open(a.page, '/admin/settings'); await a.page.locator(field).fill(original);
        await a.page.getByRole('button', { name: 'Save organization' }).click(); await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1500);
      },
    });
    await a.ctx.close();
  });

  test(...tc('TC-AP-18-028', '"QA Mailbox <stamp> rbac": Custom, disabled, fake host'), async ({ browser }) => {
    const a = await admin(browser);
    const name = `QA Mailbox ${STAMP} rbac`;
    await open(a.page, '/admin/email-accounts/new');
    const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Create account' }) });
    await f.locator('[name="name"]').fill(name);
    await f.locator('[name="purpose"]').selectOption('custom');
    if (await f.locator('[name="enabled"]').isChecked()) await f.locator('[name="enabled"]').uncheck();
    await f.locator('[name="host"]').fill('smtp.qa.invalid');
    await f.locator('[name="port"]').fill('587');
    await f.locator('[name="username"]').fill('qa-rbac@qa.invalid');
    await f.locator('[name="password"]').fill(`QaRbacSecret${STAMP}`);
    await f.locator('[name="fromName"]').fill('QA Mailbox');
    await f.locator('[name="fromEmail"]').fill('qa-mailbox@barakahfoundationusa.com');
    const cap = await capture(a.page, '/admin/email-accounts/new', () => f.getByRole('button', { name: 'Create account' }).click());
    const card = () => a.page.locator('main :is(li, article, section, div)').filter({ hasText: name }).filter({ has: a.page.getByRole('button', { name: 'Delete' }) }).last();
    await refuse(browser, {
      cap, roles: ALL,
      changed: async () => { await open(a.page, '/admin/email-accounts'); return (await a.page.locator('main').innerText()).includes(name) ? 'mailbox created' : null; },
      restore: async () => {
        for (let i = 0; i < 3 && await card().count(); i++) {
          await card().getByRole('button', { name: 'Delete' }).click(); await a.page.waitForTimeout(2500); await open(a.page, '/admin/email-accounts');
        }
      },
    });
    await a.ctx.close();
  });

  test(...tc('TC-AP-18-029', `valid password, username qa_tmp_${SHORT}r`), async ({ browser }) => {
    const a = await admin(browser);
    const username = `qa_tmp_${SHORT}r`;
    const users = new UsersPage(a.page);
    const listed = async () => { await users.open(); return users.main.locator('tr', { hasText: `@${username}` }).count(); };
    expect(await listed(), `${username} exists from an earlier run`).toBe(0);
    await open(a.page, '/admin/users/new');
    const f = a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Create user' }) });
    await f.locator('[name="fullName"]').fill('QA RBAC write probe (must never exist)');
    await f.locator('[name="username"]').fill(username);
    await f.locator('[name="email"]').fill(env.ORG_EMAIL.replace(/\+[^@]*@/, `+rbacw${SHORT}@`));
    await f.locator('[name="roleId"]').selectOption({ label: 'Board / Auditor' });
    await f.locator('[name="password"]').fill(`Qa-Rbac-W-${STAMP}#Zz`);
    const cap = await capture(a.page, '/admin/users/new', () => f.getByRole('button', { name: 'Create user' }).click());
    await refuse(browser, {
      cap, roles: ALL,
      changed: async () => (await listed()) ? `${username} created` : null,
      restore: async () => {
        const href = await users.main.locator('tr', { hasText: `@${username}` }).first().locator('a[href$="/edit"]').getAttribute('href');
        await a.page.goto(href!);
        await a.page.locator('main form', { has: a.page.getByRole('button', { name: 'Delete' }) }).getByRole('button', { name: 'Delete' }).click();
        await a.page.waitForTimeout(2000);
      },
    });
    await a.ctx.close();
  });

  test(...tc('TC-AP-18-030', 'Finance role: description set to a marker (areas unchanged)'), async ({ browser }) => {
    const a = await admin(browser);
    const users = new UsersPage(a.page); await users.open();
    const path = (await users.roleEditHref('Finance'))!;
    const field = 'main [name="description"]';
    await open(a.page, path);
    expect(await value(a.page, 'main [name="name"]'), 'role page').toBe('Finance');
    const original = await value(a.page, field);
    await a.page.locator(field).fill(MARK);
    const cap = await capture(a.page, path, () => a.page.getByRole('button', { name: 'Save role' }).click());
    await refuse(browser, {
      cap, roles: ALL,
      changed: async () => { await open(a.page, path); return (await value(a.page, field)).includes(MARK) ? 'Finance role changed' : null; },
      restore: async () => {
        await open(a.page, path); await a.page.locator(field).fill(original);
        await a.page.getByRole('button', { name: 'Save role' }).click(); await a.page.waitForLoadState('load'); await a.page.waitForTimeout(1500);
      },
    });
    await a.ctx.close();
  });

  test(...tc('TC-AP-18-031', 'open QA org ticket: Mark resolved, and a reply (Send) when the reply box offers it'), async ({ browser }) => {
    const a = await admin(browser);
    await open(a.page, '/admin/inbox');
    const href = await a.page.locator('main :is(tr, li, article)').evaluateAll(rs => rs
      .filter(r => /QA Org (B )?Contact/.test(r.textContent || '') && /(New|In review)\s*Open chat/i.test((r.textContent || '').replace(/\s+/g, ' ')))
      .map(r => r.querySelector('a[href^="/admin/inbox/"]')?.getAttribute('href') || '').find(h => /[0-9a-f-]{36}$/.test(h)) ?? null);
    failIf(!href, 'Blocked: no open ticket from a QA org');
    const resolveBtn = a.page.getByRole('button', { name: 'Mark resolved' });
    await open(a.page, href!);
    const resolve = await capture(a.page, href!, () => resolveBtn.click());
    evidence(`ticket ${href}`);
    await refuse(browser, {
      cap: resolve, roles: ['BOARD', 'CONTENT'],
      changed: async () => { await open(a.page, href!); return (await resolveBtn.count()) ? null : 'ticket resolved'; },
    });
    await open(a.page, href!);
    await a.page.locator('main textarea[name="body"]').fill(MARK);
    const sendBtn = a.page.locator('main').getByRole('button', { name: /^send/i }).first();
    if (!(await sendBtn.isVisible().catch(() => false))) { evidence('no Send button for the reply box; reply half not probed'); await a.ctx.close(); return; }
    const reply = await capture(a.page, href!, () => sendBtn.click());
    await refuse(browser, {
      cap: reply, roles: ['BOARD', 'CONTENT'],
      changed: async () => { await open(a.page, href!); return (await a.page.locator('main').innerText()).includes(MARK) ? 'reply posted' : null; },
    });
    await a.ctx.close();
  });

  test(...tc('TC-AP-18-032', 'a "QA-contact-rbac <stamp>" conversation created for the test, deleted by the Super Admin at the end'), async ({ browser }) => {
    const name = `QA-contact-rbac ${STAMP}`;
    const pub = await browser.newContext({ baseURL: env.BASE_URL });
    const a = await admin(browser);
    const del = () => a.page.getByRole('button', { name: new RegExp(`Delete conversation with ${name}`) }).first();
    try {
      await open(a.page, '/admin/contact');
      if (!(await del().count())) {
        const page = await pub.newPage();
        const c = new ContactPage(page); await c.open();
        await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
        await c.name.fill(name); await c.email.fill('qa-contact@example.com');
        await c.message.fill(`QA weekly RBAC check ${STAMP}: please ignore.`);
        await c.send.click(); await page.waitForTimeout(3000);
        const t = await c.main.innerText();
        failIf(/please wait a few minutes|too many|try again|slow down/i.test(t), 'Blocked: the contact form is throttled');
        await open(a.page, '/admin/contact');
      }
      expect(await del().count(), 'QA contact conversation listed').toBe(1);
      const cap = await capture(a.page, '/admin/contact', () => del().click());
      await refuse(browser, {
        cap, roles: ['BOARD', 'CONTENT'],
        changed: async () => { await open(a.page, '/admin/contact'); return (await del().count()) ? null : 'conversation deleted'; },
      });
    } finally {
      for (let i = 0; i < 3; i++) {
        await open(a.page, '/admin/contact');
        if (!(await del().count())) break;
        await del().click(); await a.page.waitForTimeout(2500);
      }
      await pub.close(); await a.ctx.close();
    }
  });
});

test.describe('AP-11 Reporting access (fails while Reporting is removed, O21)', () => {
  test(...tc('TC-AP-11-003', 'Super Admin opens /admin/reports; filter dropdowns list live values'), async ({ browser }) => {
    const a = await admin(browser);
    const res = await a.page.goto('/admin/reports');
    const at = new URL(a.page.url()).pathname;
    evidence(`/admin/reports → HTTP ${res?.status()}, ended at ${at}`);
    expect(at, 'Reporting page opens (O21: redirected)').toBe('/admin/reports');
    const counts = await a.page.locator('main select').evaluateAll(ss => ss.map(s => (s as HTMLSelectElement).options.length));
    evidence(`option counts per filter: ${counts.join(', ')}`);
    expect(counts.some(n => n > 1), 'some filter offers more than "All"').toBe(true);
    await a.ctx.close();
  });

  test(...tc('TC-AP-11-004', 'qa_board: sidebar and direct URL'), async ({ browser }) => {
    const ctx = await role(browser, 'BOARD');
    const res = await ctx.request.get('/admin/reports', { maxRedirects: 0 });
    const page = await ctx.newPage();
    await page.goto('/admin');
    const labels = (await new AdminPage(page).sidebarLinks()).map(([l]) => l);
    await page.close();
    evidence(`GET /admin/reports → ${res.status()} ${res.headers()['location'] ?? ''}; sidebar: ${labels.join(', ')}`);
    expect.soft(labels, 'Reporting in the Board sidebar').toContain('Reporting');
    expect(res.status(), 'Board opens /admin/reports').toBe(200);
  });
});

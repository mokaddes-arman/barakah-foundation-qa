import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium } from '@playwright/test';
import { env } from '../config/env';
import { hasStripeSandbox, isAutomationAlias, stripe } from '../utils/stripe';
import { ADMIN_STATE, CARRY_DIR } from '../config/paths';
import { QA_FLOAT } from '../data/float';
import { PROBE_PROFILE_CHANGE, clickAndSave, donationDetail, RefundForm, refundQaGifts, deactivateProbeSponsorships, declineProbeProfileChange, RecipientDetailPage, restoreQaChild, retireProbeBeneficiaries, RecipientsPage, resolveProbeTickets, returnProbeSubmissions, returnProbeUpdates, reviewProbeDocuments } from '../pages/admin/AdminPages';

/**
 * Runs once after the whole run. Safety net for the weekly org-write project:
 *  - this run's "QA Reg <stamp>" organization ends Closed;
 *  - everything the Org A weekly flows created (marker [weekly-<stamp>]) is un-queued: submissions returned,
 *    tickets resolved, documents marked reviewed.
 * (A file-level afterAll is NOT safe for this: Playwright runs it whenever a worker restarts after a failure.)
 */
export default async function globalTeardown() {
  if (process.env.QA_ORG_WRITE !== '1' || !fs.existsSync(ADMIN_STATE)) return;
  const runId = process.env.QA_RUN_ID || 'local';
  const stamp = runId.replace(/\D/g, '').slice(0, 12);
  // An empty stamp would make every name pattern below match ALL QA records.
  if (stamp.length < 6) { console.log(`[teardown] QA_RUN_ID "${runId}" has no usable stamp; skipped`); return; }
  const stateFile = path.join(os.tmpdir(), `barakah-org-write-${runId}.json`);
  const s = (fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {}) as { href?: string; ro?: string };
  const browser = await chromium.launch();
  const failed: string[] = [];
  /** Each clean-up runs on its own: one failure (e.g. a slow page) must not skip the others. */
  const step = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); } catch (e) { failed.push(name); console.log(`[teardown] ${name} FAILED: ${String((e as Error).message).split(/\r?\n/)[0]}`); }
  };
  try {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
    ctx.setDefaultNavigationTimeout(60_000);
    const page = await ctx.newPage();
    page.on('dialog', d => d.accept());
    // Safety-critical first: Custom Code snippets ("QA <stamp> …") inject script into the public site.
    await step('custom-code snippets', async () => {
      for (let i = 0; i < 20; i++) {
        await page.goto('/admin/custom-code'); await page.waitForLoadState('load');
        const row = page.locator('main :is(li, tr, article, section, div)').filter({ hasText: `QA ${stamp} ` })
          .filter({ has: page.getByRole('button', { name: 'Delete' }) }).last();
        if (!(await row.count())) break;
        await row.getByRole('button', { name: 'Delete' }).click();
        await page.waitForTimeout(2000);
        console.log('[teardown] deleted a leftover custom-code snippet');
      }
    });
    // Also safety-critical: children published by tests/weekly/submission-lifecycle.spec.ts (story marker
    // "[lifecycle-<stamp>]"). Their beneficiaries are found by opening each QA Test Organization record that is not yet
    // rejected (the list doesn't show the story); the beneficiaries are retired, then their sponsorships → inactive
    // (never public). Still-pending lifecycle submissions are returned.
    await step('lifecycle children', async () => {
      const mark = `[lifecycle-${stamp}]`;
      await page.goto('/admin/beneficiaries'); await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      const rows = await page.locator('main tbody tr').evaluateAll(trs => trs.map(tr => ({
        text: (tr as HTMLElement).innerText.replace(/\s+/g, ' '), href: tr.querySelector('a[href^="/admin/beneficiaries/"]')?.getAttribute('href') || '' })));
      // Also this run's "QA Reg <stamp>" org: TC-OP-15-001 (registration-lifecycle.spec.ts) publishes one e2e child there.
      const candidates = rows.filter(r => r.href && (r.text.includes('QA Test Organization') || r.text.includes(`QA Reg ${stamp}`)) && !/ Rejected /.test(r.text) && !/SP-62D428DF|SP-36F302C6/.test(r.text));
      const bns: string[] = [];
      for (const r of candidates) {
        // Up to 3 reads: one slow page or 522 must not stop the retiring of the run's published children (2026-12-18).
        let text: string | null = null;
        for (let i = 0; i < 3 && text === null; i++) {
          if (i) await page.waitForTimeout(20_000);
          text = await page.goto(r.href).then(async () => {
            await page.getByText('Public story').first().waitFor({ timeout: 20_000 }).catch(() => undefined); // detail streams in
            return page.locator('main').innerText();
          }).catch(() => null);
        }
        if (text === null) throw new Error(`${r.href} could not be read in 3 tries`);
        if (text.includes(mark)) bns.push(r.text.match(/BN-[0-9A-F]{8}/)?.[0] ?? '');
      }
      const ids = bns.filter(Boolean);
      // Retire first: a retired beneficiary's sponsorship is listed under "Needs review" with its BN (under "Active &
      // awaiting" only the SP-… and no Status cell), which is what deactivateProbeSponsorships() reads.
      // Exact BN IDs only: an empty pattern would match every beneficiary.
      const retired = ids.length ? await retireProbeBeneficiaries(page, new RegExp(ids.join('|'))) : { changed: 0 };
      const sps = ids.length ? await deactivateProbeSponsorships(page, ids) : 0;
      const subs = await returnProbeSubmissions(page, env.ORG_LEGAL_NAME, mark);
      if (s.href) subs.push(...await returnProbeSubmissions(page, `QA Reg ${stamp}`, mark));
      console.log(`[teardown] lifecycle: beneficiaries ${ids.join(', ') || '-'} (${retired.changed} retired), sponsorships set inactive: ${sps}, submissions returned: ${subs.join(', ') || '-'}`);
    });
    // Temporary admin users from this run (qa_tmp_, qa_tmpx_, qa_tmpm_ (MFA), qa_tmps_ (Super Admin), qa_tmpe_, qa_short_ + <short>) → soft delete; Finance → default.
    await step('temporary admin users', async () => {
      const short = stamp.slice(-8);
      for (let i = 0; i < 6; i++) {
        await page.goto('/admin/users'); await page.waitForLoadState('load');
        const edit = page.locator('main tr').filter({ hasText: new RegExp(`@qa_(tmp|tmpx|tmpm|tmps|tmpe|short)_${short}`) }).first().locator('a[href$="/edit"]');
        if (!(await edit.count())) break;
        await page.goto((await edit.getAttribute('href'))!);
        await page.locator('main form', { has: page.getByRole('button', { name: 'Delete' }) }).getByRole('button', { name: 'Delete' }).click();
        await page.waitForTimeout(2000);
        console.log('[teardown] soft-deleted a temporary admin user');
      }
    });
    // Custom QA mailbox ("QA Mailbox <stamp>", fake host) from admin-settings.spec.ts.
    await step('QA mailbox', async () => {
      for (let i = 0; i < 3; i++) {
        await page.goto('/admin/email-accounts'); await page.waitForLoadState('load');
        const card = page.locator('main :is(li, article, section, div)').filter({ hasText: `QA Mailbox ${stamp}` })
          .filter({ has: page.getByRole('button', { name: 'Delete' }) }).last();
        if (!(await card.count())) break;
        await card.getByRole('button', { name: 'Delete' }).click();
        await page.waitForTimeout(2500);
        console.log('[teardown] deleted a leftover QA mailbox');
      }
    });
    await step('public QA child restored', async () => {
      const spId = env.opt('QA_CHILD_SP_ID') || 'SP-57D17533'; // SP-36F302C6 until the 2026-12-26 reset
      const fixed = await restoreQaChild(page, spId);
      if (fixed.length) console.log(`[teardown] QA child ${spId}: restored ${fixed.join(', ')}`);
    });
    await step('Finance role reset', async () => {
      await page.goto('/admin/users'); await page.waitForLoadState('load');
      const fin = await page.locator('main tr', { hasText: 'Finance' }).first().locator('a[href^="/admin/users/roles/"]').getAttribute('href').catch(() => null);
      if (fin) { await page.goto(fin); await page.getByRole('button', { name: 'Reset to default' }).click().catch(() => undefined); await page.waitForTimeout(1500); }
    });
    await step('registration org', async () => {
      if (!s.href) return;
      const d = new RecipientDetailPage(page, s.href);
      await d.open();
      if (['Approved', 'Enhanced monitoring'].includes(await d.status())) await d.changeStatus('Suspended', `QA safety net ${stamp}`);
      if ((await d.status()) !== 'Closed' && (await d.statusOptions()).includes('Closed')) await d.changeStatus('Closed', `QA safety net close ${stamp}`);
      console.log(`[teardown] QA org ${s.ro}: ${await d.status()}`);
    });
    // Any other org this run created (name marker) that is still open → Closed.
    await step('extra QA orgs', async () => {
      const list = new RecipientsPage(page); await list.open();
      const extra = await page.locator('main a[href^="/admin/recipients/"]').filter({ hasText: new RegExp(`QA (Len|Dup|Reg|Adm|Adm Probe|Adm Fmt) ${stamp}`) })
        .evaluateAll(as => as.map(a => a.getAttribute('href')!));
      for (const href of [...new Set(extra)].filter(h => h !== s.href)) {
        const d = new RecipientDetailPage(page, href); await d.open();
        if (['Approved', 'Enhanced monitoring'].includes(await d.status())) await d.changeStatus('Suspended', `QA safety net ${stamp}`);
        if ((await d.status()) !== 'Closed' && (await d.statusOptions()).includes('Closed')) await d.changeStatus('Closed', `QA safety net close ${stamp}`);
        console.log(`[teardown] extra QA org ${href}: ${await d.status()}`);
      }
    });
    // Beneficiaries cannot be deleted: this run's "QA-Weekly/QA-Probe <stamp>" records → rejected / ineligible
    // (never public). Sponsorships of this run (stage note "QA … <stamp>") → inactive.
    // Sponsorships first (found by the run's beneficiary IDs: the list shows IDs, not the stage note), then retire.
    let probeIds: string[] = [];
    await step('probe beneficiaries', async () => {
      const r = await retireProbeBeneficiaries(page, new RegExp(`QA-(Weekly|Probe) ${stamp}`));
      probeIds = r.ids;
      console.log(`[teardown] beneficiaries ${r.ids.join(', ') || '-'}: ${r.changed} retired`);
    });
    await step('probe sponsorships', async () => {
      console.log(`[teardown] sponsorships set inactive: ${await deactivateProbeSponsorships(page, probeIds)}`);
    });
    await step('org-portal probes', async () => {
      const subs = [
        ...await returnProbeSubmissions(page, env.ORG_LEGAL_NAME, `[weekly-${stamp}]`),
        ...await returnProbeSubmissions(page, env.get('ORG_B_LEGAL_NAME'), `[weekly-${stamp}]`),
      ];
      const tickets = await resolveProbeTickets(page, new RegExp(`\\+reg${stamp}@|QA Org (B )?Contact`));
      const r = new RecipientsPage(page); await r.open();
      const hrefA = await r.detailHrefFor(env.ORG_LEGAL_NAME);
      const docs = hrefA ? await reviewProbeDocuments(page, hrefA, new RegExp(`weekly-${stamp}`)) : 0;
      const updates = await returnProbeUpdates(page, `[weekly-${stamp}]`);
      const change = hrefA ? await declineProbeProfileChange(page, hrefA, PROBE_PROFILE_CHANGE) : false;
      console.log(`[teardown] submissions returned: ${subs.join(', ') || '-'}; tickets resolved: ${tickets.join(', ') || '-'}; documents reviewed: ${docs}; updates returned: ${updates}; profile change declined: ${change}`);
    });
    // Sandbox payments (tests/weekly/payments.spec.ts): full-refund every confirmed gift of the automation aliases
    // through the admin ledger, so QA money doesn't pile up in fund balances. Other donors are never touched.
    // QA_FLOAT is kept unrefunded: it pays the weekly $0.01 QA distributions and backs the Zakat refusal probes.
    // QA_SKIP_REFUNDS=1: dev runs of other specs must not refund a gift that a parallel payments run is still checking.
    // QA donor gifts of tests/weekly/donor-payments.spec.ts (owner decision 2026-12-09): only the DNs and subscriptions
    // that spec listed in its per-run state file. Runs even with QA_SKIP_REFUNDS=1 (it touches nothing else).
    // Never DN-42362 (keeps the QA donor's Enhanced access); never gifts of kind 'refundfail' (their refund always fails).
    // Gifts the site has not credited yet (e.g. the Stripe webhook was not acknowledged, NOTES 2026-12-09) cannot be
    // refunded yet: they are carried over in barakah-donor-payments-carry.json and retried by every later teardown.
    await step('QA donor run gifts', async () => {
      type G = { dn: string; kind: string; session?: string; sub?: string; sps?: string; since?: number; pis?: string[] };
      const file = path.join(os.tmpdir(), `barakah-donor-payments-${runId}.json`);
      const carryFile = path.join(CARRY_DIR, 'barakah-donor-payments-carry.json'); // kept between CI runs (QA_CARRY_DIR + actions/cache)
      const carried = (fs.existsSync(carryFile) ? JSON.parse(fs.readFileSync(carryFile, 'utf8')) : []) as G[];
      const run = (fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as { gifts?: G[] }).gifts ?? [] : []);
      const gifts = [...carried, ...run.filter(g => !carried.some(c => c.dn === g.dn))]
        .filter(g => /^DN-\w+$/.test(g.dn) && g.dn !== 'DN-42362');
      if (!gifts.length) return;
      const sps = run.map(g => g.sps).filter((x): x is string => !!x);
      if (sps.length) console.log(`[teardown] QA donor run sponsorships set inactive: ${await deactivateProbeSponsorships(page, sps)}`);
      const done: string[] = []; const keep: G[] = []; const expired: string[] = [];
      const fresh = (g: G) => Date.now() - (g.since ?? Date.now()) < 7 * 86400_000;
      const carry = (g: G) => { if (fresh(g)) keep.push({ ...g, since: g.since ?? Date.now() }); };
      for (const g of gifts.filter(x => x.kind !== 'refundfail')) {
        const d = await donationDetail(page, g.dn);
        if (!d) { carry(g); continue; }
        if (!/No refund rows/.test(d.refunds)) continue; // refunded (by a test or an earlier teardown)
        if (d.credited <= 0) {
          // Not credited: an unpaid session never settles (expire it if open); a paid one is carried over for 7 days.
          const ss = g.session && hasStripeSandbox() ? await stripe.session(g.session).catch(() => null) : null;
          if (ss?.status === 'open') { await stripe.expire(ss.id).catch(() => undefined); expired.push(g.dn); }
          if (!ss || ss.payment_status === 'paid') carry(g);
          continue;
        }
        const f = new RefundForm(page); await f.open();
        if (!(await f.options()).some(o => o.label.startsWith(g.dn + ' '))) { carry(g); continue; }
        await f.fill(g.dn, `QA ${stamp} teardown refund (donor-payments safety net)`);
        await clickAndSave(page, f.submit);
        done.push(g.dn);
      }
      // Parallel runs share the carry file: keep entries another teardown added meanwhile.
      const now = (fs.existsSync(carryFile) ? JSON.parse(fs.readFileSync(carryFile, 'utf8')) : []) as G[];
      const seen = new Set(gifts.map(g => g.dn));
      fs.writeFileSync(carryFile, JSON.stringify([...now.filter(g => !seen.has(g.dn)), ...keep]));
      const subs: string[] = [];
      if (hasStripeSandbox()) for (const g of run) if (g.sub) subs.push(`${g.sub.slice(0, 12)}…:${await stripe.cancelSubscription(g.sub).catch(e => String(e.message).slice(0, 60))}`);
      // Renewal charges billed by TC-AP-04-016 / TC-DP-09-007 (owner decision 2026-12-11) that the site never recorded
      // (no 'renewal' ledger row this run): refunded in Stripe, since the ledger can't refund them.
      const pis: string[] = [];
      if (hasStripeSandbox() && !run.some(g => g.kind === 'renewal')) for (const g of run) for (const pi of g.pis ?? []) pis.push(`${pi.slice(0, 10)}…:${await stripe.refundPaymentIntent(pi).catch(e => String(e.message).slice(0, 60))}`);
      if (pis.length) console.log(`[teardown] QA donor renewal charges not in the ledger: ${pis.join(', ')}`);
      console.log(`[teardown] QA donor run gifts refunded: ${done.join(', ') || '-'}; not credited yet, carried over: ${keep.map(g => g.dn).join(', ') || '-'}; sessions expired: ${expired.join(', ') || '-'}; subscriptions: ${subs.join(', ') || '-'}`);
    });
    await step('QA sandbox gifts refunded', async () => {
      if (process.env.QA_SKIP_REFUNDS === '1') { console.log('[teardown] QA gift refunds skipped (QA_SKIP_REFUNDS=1)'); return; }
      const r = await refundQaGifts(page, isAutomationAlias, `QA ${stamp} teardown refund (sandbox test gift)`, QA_FLOAT);
      console.log(`[teardown] QA gifts refunded: ${r.refunded.join(', ') || '-'}; kept as QA float: ${r.kept.join(', ') || '-'}`);
    });
    // The Stripe key is used only for what the site can't do: cancel the run's test subscriptions (no admin cancel,
    // the QA donor can't sign in yet) and expire open Checkout sessions of the automation aliases.
    await step('QA Stripe subscriptions and sessions', async () => {
      if (!hasStripeSandbox() || process.env.QA_SKIP_REFUNDS === '1') return;
      const subs = await stripe.cancelSubscriptions(isAutomationAlias);
      const open = (await stripe.sessionsSince(Date.now() / 1000 - 2 * 86400))
        .filter(x => x.status === 'open' && !x.livemode && isAutomationAlias(x.customer_details?.email ?? x.customer_email ?? ''));
      for (const x of open) await stripe.expire(x.id);
      console.log(`[teardown] QA subscriptions cancelled: ${subs.length}; Checkout sessions expired: ${open.length}`);
    });
    if (failed.length) throw new Error(`global teardown: ${failed.length} clean-up step(s) failed: ${failed.join(', ')} (rerun with the same QA_RUN_ID)`);
  } finally {
    await browser.close();
    fs.rmSync(stateFile, { force: true });
    fs.rmSync(path.join(os.tmpdir(), `barakah-payments-${runId}.json`), { force: true });
    fs.rmSync(path.join(os.tmpdir(), `barakah-distributions-${runId}.json`), { force: true });
    fs.rmSync(path.join(os.tmpdir(), `barakah-donate-guest-${runId}.json`), { force: true });
    if (!failed.includes('QA donor run gifts')) fs.rmSync(path.join(os.tmpdir(), `barakah-donor-payments-${runId}.json`), { force: true });
    fs.rmSync(path.join(os.tmpdir(), `barakah-lifecycle-${runId}.json`), { force: true });
  }
}

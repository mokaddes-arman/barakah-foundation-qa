import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium } from '@playwright/test';
import { env } from '../config/env';
import { hasStripeSandbox, isAutomationAlias, stripe } from '../utils/stripe';
import { ADMIN_STATE } from '../config/paths';
import { refundQaGifts, deactivateProbeSponsorships, declineProbeProfileChange, RecipientDetailPage, restoreQaChild, retireProbeBeneficiaries, RecipientsPage, resolveProbeTickets, returnProbeSubmissions, returnProbeUpdates, reviewProbeDocuments } from '../pages/admin/AdminPages';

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
    // Temporary admin users from this run (qa_tmp_, qa_tmpx_, qa_tmpm_ (MFA), qa_short_ + <short>) → soft delete; Finance → default.
    await step('temporary admin users', async () => {
      const short = stamp.slice(-8);
      for (let i = 0; i < 6; i++) {
        await page.goto('/admin/users'); await page.waitForLoadState('load');
        const edit = page.locator('main tr').filter({ hasText: new RegExp(`@qa_(tmp|tmpx|tmpm|short)_${short}`) }).first().locator('a[href$="/edit"]');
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
      const spId = process.env.QA_CHILD_SP_ID || 'SP-36F302C6';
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
      const change = hrefA ? await declineProbeProfileChange(page, hrefA, `weekly-${stamp}`) : false;
      console.log(`[teardown] submissions returned: ${subs.join(', ') || '-'}; tickets resolved: ${tickets.join(', ') || '-'}; documents reviewed: ${docs}; updates returned: ${updates}; profile change declined: ${change}`);
    });
    // Sandbox payments (tests/weekly/payments.spec.ts): full-refund every confirmed gift of the automation aliases
    // through the admin ledger, so QA money doesn't pile up in fund balances. Other donors are never touched.
    await step('QA sandbox gifts refunded', async () => {
      const done = await refundQaGifts(page, isAutomationAlias, `QA ${stamp} teardown refund (sandbox test gift)`);
      console.log(`[teardown] QA gifts refunded: ${done.join(', ') || '-'}`);
    });
    // The Stripe key is used only for what the site can't do: cancel the run's test subscriptions (no admin cancel,
    // the QA donor can't sign in yet) and expire open Checkout sessions of the automation aliases.
    await step('QA Stripe subscriptions and sessions', async () => {
      if (!hasStripeSandbox()) return;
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
  }
}

import fs from 'fs';
import os from 'os';
import path from 'path';
import { chromium } from '@playwright/test';
import { env } from '../config/env';
import { ADMIN_STATE } from '../config/paths';
import { declineProbeProfileChange, RecipientDetailPage, RecipientsPage, resolveProbeTickets, returnProbeSubmissions, returnProbeUpdates, reviewProbeDocuments } from '../pages/admin/AdminPages';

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
  const stateFile = path.join(os.tmpdir(), `barakah-org-write-${runId}.json`);
  const s = (fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {}) as { href?: string; ro?: string };
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ storageState: ADMIN_STATE, baseURL: env.BASE_URL });
    const page = await ctx.newPage();
    if (s.href) {
      const d = new RecipientDetailPage(page, s.href);
      await d.open();
      if (['Approved', 'Enhanced monitoring'].includes(await d.status())) await d.changeStatus('Suspended', `QA safety net ${stamp}`);
      if ((await d.status()) !== 'Closed' && (await d.statusOptions()).includes('Closed')) await d.changeStatus('Closed', `QA safety net close ${stamp}`);
      console.log(`[teardown] QA org ${s.ro}: ${await d.status()}`);
    }
    // Any other org this run registered (marker in name/contact) that is still open → Closed.
    const list = new RecipientsPage(page); await list.open();
    const extra = await page.locator('main a[href^="/admin/recipients/"]').filter({ hasText: new RegExp(`(QA (Len|Dup|Reg) )${stamp}`) })
      .evaluateAll(as => as.map(a => a.getAttribute('href')!));
    for (const href of [...new Set(extra)].filter(h => h !== s.href)) {
      const d = new RecipientDetailPage(page, href); await d.open();
      if ((await d.statusOptions()).includes('Closed')) await d.changeStatus('Closed', `QA safety net close ${stamp}`);
      console.log(`[teardown] extra QA org ${href}: ${await d.status()}`);
    }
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
  } finally {
    await browser.close();
    fs.rmSync(stateFile, { force: true });
  }
}

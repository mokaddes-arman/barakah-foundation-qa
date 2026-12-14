import { test as setup } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { account, accountsOf, type QaAccount } from '../../src/config/accounts';
import { ensureVerifiedDonor } from '../../src/support/donor-accounts';
import { ensureApprovedOrg } from '../../src/support/org-accounts';

/**
 * Creates the extra QA accounts (src/config/accounts.ts) the first time they are needed and saves their sign-in state, so cases
 * that need a particular data state never skip. Idempotent: an account that already signs in is left alone. Runs inside the
 * `provision` project, after `setup`. Each portal workflow provisions only its own accounts (QA_PORTAL=org|donor; unset = all),
 * so the four parallel CI workers never create the same account at once.
 *   - org  : register at /organization/register, approve as Super Admin (reason "QA: ..."), sign in, save state
 *   - donor: sign up through the API, read the verification mail from the QA inbox (IMAP), open the link, sign in, save state
 * Never prints addresses or passwords.
 */
setup.describe.configure({ mode: 'serial', timeout: 12 * 60_000 }); // a late verification mail: 4 min wait + resend + 5 min
const portal = process.env.QA_PORTAL;
const mine = (kind: 'org' | 'donor') => !portal || portal === kind;

/**
 * One account's failure must not block the projects that depend on `provision` (Playwright skips every dependant when a setup test
 * fails: run 49191559214 lost the whole donor-portal project to one late verification mail for an account no case used). The error
 * is kept next to the account's state file; cases that need the account fail with it (`accountProblem()` in src/config/accounts.ts).
 */
async function isolated(a: QaAccount, work: () => Promise<void>) {
  const errFile = `${a.state}.error`;
  fs.rmSync(errFile, { force: true });
  try {
    await work();
  } catch (e) {
    const why = String((e as Error)?.message || e).split('\n')[0].replace(/[\w.+-]+@[\w.-]+/g, '<address>').slice(0, 400);
    fs.mkdirSync(path.dirname(a.state), { recursive: true });
    fs.writeFileSync(errFile, why);
    if (!fs.existsSync(a.state)) fs.writeFileSync(a.state, JSON.stringify({ cookies: [], origins: [] }));
    setup.info().annotations.push({ type: 'evidence', description: `provision of ${a.tag} failed (cases that need it fail with this reason): ${why}` });
    console.warn(`[provision] ${a.tag} failed: ${why}`);
  }
}

// ---------- organizations ----------



for (const a of accountsOf('org')) {
  setup(`provision org account ${a.tag}`, async ({ browser }) => {
    if (!mine('org')) return; // another portal's worker owns it
    await isolated(a, () => ensureApprovedOrg(browser, a));
  });
}

// ---------- donors ----------
for (const a of accountsOf('donor')) {
  setup(`provision donor account ${a.tag}`, async ({ browser }) => {
    if (!mine('donor')) return;
    await isolated(a, () => ensureVerifiedDonor(browser, a));
  });
}

export { account };

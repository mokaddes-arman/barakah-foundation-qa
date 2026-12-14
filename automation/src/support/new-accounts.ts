import fs from 'fs';
import path from 'path';
import { ROOT } from '../config/paths';
import { secretNames, type QaAccount } from '../config/accounts';

/**
 * When a run CREATES a QA account (fresh org, extra verified donor, unverified donor, year-end donor, boundary org), its
 * credentials are written to automation/new-qa-accounts/ (git-ignored, mode 600):
 *   <tag>.json  read by scripts/store-account-secrets.cjs, which saves them as repository secrets QA_<TAG>_EMAIL / QA_<TAG>_PASSWORD
 *               (owner request 2026-12-14; needs the QA_SECRETS_TOKEN secret, see automation/README.md)
 *   <tag>.md    human-readable copy, uploaded as a short-lived private artifact only when the secrets could not be written
 * The values are never put in the job summary, the report or the log. The suite derives the same address/password on every run,
 * and a stored secret wins over the derived value (src/config/accounts.ts), so the next run works either way.
 */
export const NEW_ACCOUNTS_DIR = path.join(ROOT, 'new-qa-accounts');

export function recordNewAccount(a: QaAccount, purpose: string): void {
  fs.mkdirSync(NEW_ACCOUNTS_DIR, { recursive: true });
  const names = secretNames(a.tag);
  const created = new Date().toISOString();
  const body = [
    `# New QA account: ${a.tag}`,
    '',
    `- Created: ${created} (run ${process.env.GITHUB_RUN_ID || 'local'})`,
    `- Kind: ${a.kind}`,
    `- Purpose: ${purpose}`,
    `- Email: ${a.email}`,
    `- Password: ${a.password}`,
    ...(a.legalName ? [`- Organization legal name: ${a.legalName}`] : []),
    '',
    `Repository secrets: \`${names.email}\`, \`${names.password}\` (written automatically when QA_SECRETS_TOKEN is set).`,
    'The suite derives this address and password on every run, so storing them is not required for the next run to work.',
    '**Delete this file after the secrets are updated.**',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(NEW_ACCOUNTS_DIR, `${a.tag}.md`), body, { mode: 0o600 });
  const json = { tag: a.tag, kind: a.kind, purpose, created, secrets: { [names.email]: a.email, [names.password]: a.password } };
  fs.writeFileSync(path.join(NEW_ACCOUNTS_DIR, `${a.tag}.json`), JSON.stringify(json, null, 1), { mode: 0o600 });
}

import fs from 'fs';
import path from 'path';
import { ROOT } from '../config/paths';
import type { QaAccount } from '../config/accounts';

/**
 * Owner decision 2026-12-14: credentials of QA accounts a run creates for itself are written to one small .md file per
 * account in automation/new-qa-accounts/ (git-ignored), which CI uploads as a short-lived private artifact
 * ("qa-new-accounts-…"). The owner copies them into repository secrets if wanted, then deletes the artifact. The file is
 * never committed, never put in the job summary or the test report, and the values are never printed to the log.
 */
export const NEW_ACCOUNTS_DIR = path.join(ROOT, 'new-qa-accounts');

export function recordNewAccount(a: QaAccount, purpose: string): void {
  fs.mkdirSync(NEW_ACCOUNTS_DIR, { recursive: true });
  const secretName = (suffix: string) => `QA_${a.tag.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_${suffix}`;
  const body = [
    `# New QA account: ${a.tag}`,
    '',
    `- Created: ${new Date().toISOString()} (run ${process.env.GITHUB_RUN_ID || 'local'})`,
    `- Kind: ${a.kind}`,
    `- Purpose: ${purpose}`,
    `- Email: ${a.email}`,
    `- Password: ${a.password}`,
    ...(a.legalName ? [`- Organization legal name: ${a.legalName}`] : []),
    '',
    `Suggested secrets (optional): \`${secretName('EMAIL')}\`, \`${secretName('PASSWORD')}\`.`,
    'The suite derives this address and password on every run, so storing them is not required for the next run to work.',
    '**Delete this file after the secrets are updated.**',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(NEW_ACCOUNTS_DIR, `${a.tag}.md`), body, { mode: 0o600 });
}

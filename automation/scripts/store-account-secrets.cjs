#!/usr/bin/env node
/**
 * Saves the credentials of QA accounts a run CREATED (automation/new-qa-accounts/*.json, written by recordNewAccount()) as
 * repository secrets QA_<TAG>_EMAIL / QA_<TAG>_PASSWORD (owner request 2026-12-14). The suite reads a stored secret before
 * deriving the value (src/config/accounts.ts), so the stored copy is the one every later run uses.
 *
 *   node scripts/store-account-secrets.cjs [dir]
 *
 * Needs GH_TOKEN = a token that may write this repository's Actions secrets (repository secret QA_SECRETS_TOKEN: a fine-grained
 * personal access token for this one repository with "Secrets: Read and write"). GITHUB_TOKEN cannot write secrets. Without a
 * token nothing is stored and the files stay, so the workflow uploads them as a short-lived private artifact instead.
 * On success the files are deleted. Values are masked in the log (::add-mask::) and never printed.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const dir = process.argv[2] || path.resolve(__dirname, '..', 'new-qa-accounts');
const repo = process.env.GITHUB_REPOSITORY;
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json')) : [];
if (!files.length) { console.log('No new QA accounts in this run.'); process.exit(0); }

const accounts = files.map(f => ({ file: f, ...JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }));
for (const a of accounts) for (const v of Object.values(a.secrets || {})) if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${v}`);
if (!process.env.GH_TOKEN) {
  console.log(`::warning::${accounts.length} new QA account(s) created (${accounts.map(a => a.tag).join(', ')}), but QA_SECRETS_TOKEN is not set, so they were NOT saved as repository secrets. Their credentials are kept in the private qa-new-accounts artifact (7 days). Add the token to save them automatically (automation/README.md).`);
  process.exit(0);
}
if (!repo) { console.error('GITHUB_REPOSITORY is not set'); process.exit(1); }

let failed = 0;
for (const a of accounts) {
  let ok = true;
  for (const [name, value] of Object.entries(a.secrets || {})) {
    // The value goes in on stdin, never on the command line.
    const r = spawnSync('gh', ['secret', 'set', name, '--repo', repo], { input: String(value), encoding: 'utf8', env: process.env });
    if (r.status !== 0) { ok = false; console.log(`::error::Could not save repository secret ${name}: ${(r.stderr || '').split('\n')[0]}`); }
  }
  if (ok) {
    for (const ext of ['.json', '.md']) fs.rmSync(path.join(dir, a.file.replace(/\.json$/, ext)), { force: true });
    console.log(`Saved ${a.tag} (${a.kind}, ${a.purpose}) as repository secrets ${Object.keys(a.secrets).join(', ')}`);
  } else failed++;
}
process.exit(failed ? 1 : 0);

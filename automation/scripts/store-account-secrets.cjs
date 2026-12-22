#!/usr/bin/env node
/**
 * Saves the credentials of QA accounts a run CREATED (automation/new-qa-accounts/*.json, written by recordNewAccount()) into the
 * local .env as QA_<TAG>_EMAIL / QA_<TAG>_PASSWORD lines (owner decision 2026-12-15: new accounts are kept in .env ONLY, no
 * longer as GitHub repository secrets). The suite reads a stored value before deriving one (src/config/accounts.ts).
 *
 *   node scripts/store-account-secrets.cjs [dir]
 *
 * .env is QA_ENV_FILE or <repo>/.env and uses `KEY:value` lines. A key that already exists is replaced, the rest is untouched.
 * On success the account files are deleted. Values are never printed. In GitHub Actions the .env is a temporary file that is
 * removed at the end of the job, so there the files stay and the workflow uploads them as a short-lived private artifact.
 */
const fs = require('fs');
const path = require('path');

const dir = process.argv[2] || path.resolve(__dirname, '..', 'new-qa-accounts');
const envFile = process.env.QA_ENV_FILE || path.resolve(__dirname, '..', '..', '.env');
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json')) : [];
if (!files.length) { console.log('No new QA accounts in this run.'); process.exit(0); }

const accounts = files.map(f => ({ file: f, ...JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }));
if (process.env.GITHUB_ACTIONS) {
  console.log(`::notice::${accounts.length} new QA account(s) created (${accounts.map(a => a.tag).join(', ')}); the credentials are in the uploaded artifact. Copy them into your local .env.`);
  process.exit(0);
}
if (!fs.existsSync(envFile)) { console.error(`.env not found at ${envFile}; accounts left in ${dir}`); process.exit(1); }

const raw = fs.readFileSync(envFile, 'utf8');
const eol = raw.includes('\r\n') ? '\r\n' : '\n';
const lines = raw.split(/\r?\n/);
if (lines[lines.length - 1] === '') lines.pop();
let saved = 0;
for (const a of accounts) {
  for (const [name, value] of Object.entries(a.secrets || {})) {
    const i = lines.findIndex(l => l.startsWith(`${name}:`) || l.startsWith(`${name}=`));
    const line = `${name}:${value}`;
    if (i >= 0) lines[i] = line; else lines.push(line);
  }
  saved++;
}
fs.writeFileSync(envFile, lines.join(eol) + eol);
for (const a of accounts) for (const ext of ['.json', '.md']) fs.rmSync(path.join(dir, a.file.replace(/\.json$/, ext)), { force: true });
console.log(`Saved ${saved} new QA account(s) in ${path.basename(envFile)}: ${accounts.map(a => `${a.tag} (${a.kind}, ${a.purpose})`).join('; ')}`);

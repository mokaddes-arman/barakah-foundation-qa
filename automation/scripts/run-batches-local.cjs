#!/usr/bin/env node
/**
 * Runs batches of ci/batches.json on this computer exactly as CI does (one after another, same projects, grep and flags), then merges
 * them into one report with the same skip rules as the CI report job:
 *   node scripts/run-batches-local.cjs                 the regular batches (R..), like main-push.yml
 *   node scripts/run-batches-local.cjs slow            the slow batches (S..)
 *   node scripts/run-batches-local.cjs R05 R18         only these batches
 * Payment batches are never run from here (Stripe is live). Output: local-batches/<stamp>/<batch>/results.json and the merged
 * report in local-batches/<stamp>/report (dashboard, bug-report.html/.md, test-report.xlsx). Nothing is mailed.
 */
const fs = require('fs'), path = require('path'), { execSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const all = JSON.parse(fs.readFileSync(path.join(ROOT, 'ci', 'batches.json'), 'utf8')).batches;
const argv = process.argv.slice(2);
const pick = argv.length === 0 ? all.filter(b => b.group === 'regular')
  : argv[0] === 'slow' ? all.filter(b => b.group === 'slow') : all.filter(b => argv.includes(b.id));
if (pick.some(b => b.group === 'payment')) { console.error('Payment batches are not run locally (Stripe is live).'); process.exit(2); }
const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13);
const out = path.join(ROOT, 'local-batches', stamp);
fs.mkdirSync(out, { recursive: true });
for (const b of pick) {
  const vars = Object.fromEntries(execSync(`node scripts/batch-args.cjs ${b.id}`, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    .trim().split('\n').map(l => { const m = l.match(/^export (\w+)='(.*)'$|^export (\w+)=(.*)$/); return m[1] ? [m[1], m[2].replace(/'\\''/g, "'")] : [m[3], m[4]]; }));
  const t0 = Date.now();
  console.log(`\n=== ${b.id} ${b.label} (${b.cases} cases) ===`);
  const runId = `run-${stamp}-${b.id}`;
  const r = spawnSync('npx', ['playwright', 'test', ...vars.QA_BATCH_ARGS.split(' '), '--grep', vars.QA_BATCH_GREP], {
    cwd: ROOT, stdio: 'inherit',
    env: { ...process.env, QA_RUN_ID: runId, QA_NO_SHOTS: '1', OPEN_DASHBOARD: '0', QA_ACCOUNT_RUN: stamp.replace(/\D/g, '').slice(2), ...(vars.QA_ORG_WRITE ? { QA_ORG_WRITE: '1' } : {}) },
  });
  const res = path.join(ROOT, 'reports', runId, 'results.json');
  if (fs.existsSync(res)) { fs.mkdirSync(path.join(out, b.id, runId), { recursive: true }); fs.copyFileSync(res, path.join(out, b.id, runId, 'results.json')); }
  console.log(`=== ${b.id} done in ${Math.round((Date.now() - t0) / 60000)} min (exit ${r.status}) ===`);
}
const kind = pick.every(b => b.group === 'slow') ? 'slow' : 'regression';
const env = { ...process.env, QA_DOCS_DIR: path.resolve(ROOT, '..', 'docs', 'qa', '04-test-cases'), QA_RUN_ID: `local-${kind}-${stamp}`, QA_SKIP_RULES: kind === 'slow' ? '' : 'lockout,slow,payment,audit', ...(kind === 'slow' ? { QA_SCOPE_FILE: 'ci/scope-slow.json' } : {}) };
const parts = path.join(out, 'parts'); fs.mkdirSync(parts, { recursive: true });
for (const b of pick) if (fs.existsSync(path.join(out, b.id))) fs.cpSync(path.join(out, b.id), path.join(parts, b.id), { recursive: true });
spawnSync('npm', ['run', 'report:merge', '--', parts, path.join(out, 'report'), '-'], { cwd: ROOT, stdio: 'inherit', env });
console.log(`\nMerged report: ${path.join(out, 'report')}`);

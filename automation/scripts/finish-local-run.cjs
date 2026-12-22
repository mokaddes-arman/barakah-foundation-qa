/**
 * Finishes a local run unattended (owner request 2026-12-16): waits for scripts/run-local-groups.cjs to end, RE-RUNS every failed case of
 * every stage except the lockout stages (same projects/env as its stage, new run id), lets the re-run result replace the original
 * result/bug/coverage row of that case (rules: scripts/lib-rerun.cjs), merges everything into ONE report (bug-report-out) and mails it bugs-only to BUG_REPORT_TO
 * (default: the two owner addresses). A case that fails again stays failed. No retries inside a run; this is the one re-run.
 * Write flows re-run the WHOLE spec file of a failed case: its cases build on each other, and a case re-run alone only reports
 * "not run" (2026-12-16: that replaced 23 real findings in the mailed report).
 * usage: node scripts/finish-local-run.cjs [--no-wait] [--no-mail]     Log: local-finish.log. Needs local-parts/ of the run.
 */
const { spawnSync } = require('child_process');
const fs = require('fs'), path = require('path');
const { applyRerun } = require('./lib-rerun.cjs');
const ROOT = path.join(__dirname, '..'), PARTS = path.join(ROOT, 'local-parts');
const log = m => console.log(`[${new Date().toLocaleTimeString()}] ${m}`);
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// stage name -> how to run it (mirrors scripts/run-local-groups.cjs)
const PORTALS = { base: '--project=public --project=api', donor: '--project=donor --project=donor-portal', admin: '--project=admin', org: '--project=org' };
const WRITES = {
  'w-base-email-contact': 'weekly/email-flows weekly/contact weekly/chat weekly/load-smoke',
  'w-donor-signup': 'weekly/donor-signup',
  'w-donor-payments': 'weekly/donor-payments weekly/donor-writes weekly/donor-sessions weekly/donate-checkout weekly/payments weekly/stripe-sandbox',
  'w-admin-records': 'weekly/admin-records weekly/admin-rbac-writes',
  'w-admin-config': 'weekly/admin-custom-code weekly/admin-mfa weekly/admin-sessions weekly/admin-settings weekly/admin-site-content weekly/admin-users',
  'w-org-portal': 'org-write/',
  'w-org-lifecycle': 'weekly/submission-lifecycle weekly/distributions weekly/sponsor-updates weekly/org-edge-flows weekly/rate-probes',
};
function stageRun(name) {
  const m = /^(base|donor|admin|org)-(quick|slow)$/.exec(name);
  if (m) return { args: PORTALS[m[1]], env: { QA_SPEED: m[2] === 'quick' ? 'fast' : 'slow' } };
  if (WRITES[name]) return { args: `--project=org-write --workers=1 ${WRITES[name]}`, env: { QA_ORG_WRITE: '1' } };
  return null; // lockout stages are not re-run
}

if (!process.argv.includes('--no-wait')) {
  log('waiting for the main run to finish (local-run.log shows "mail exit")');
  const lf = path.join(ROOT, 'local-run.log');
  const until = Date.now() + 10 * 3600_000;
  while (Date.now() < until && !(fs.existsSync(lf) && /mail exit/.test(fs.readFileSync(lf, 'utf8')))) sleep(30_000);
}
log('main run finished; starting the re-run of failed cases');

const stamp = new Date().toISOString().replace(/\D/g, '').slice(2, 12);
const summary = [];
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
for (const part of fs.readdirSync(PARTS).filter(d => /^qa-.*-screenshots-1$/.test(d)).sort()) {
  const name = part.replace(/^qa-/, '').replace(/-screenshots-1$/, '');
  const how = stageRun(name); if (!how) continue;
  const runDir = path.join(PARTS, part, fs.readdirSync(path.join(PARTS, part)).find(d => d.startsWith('run-')));
  const file = path.join(runDir, 'results.json'); const data = readJson(file);
  const failed = [...new Set(data.results.filter(r => r.status === 'Failed').map(r => r.tcId))];
  if (!failed.length) { summary.push(`${name}: no failures, nothing to re-run`); continue; }
  const runId = `run-${stamp}-rr-${name}`;
  log(`${name}: re-running ${failed.length} failed case(s)`);
  // Read-only stages: only the failed cases. Write stages: the whole spec files that contain them.
  const files = [...new Set(data.results.filter(r => failed.includes(r.tcId)).map(r => String(r.location).replace(/:\d+$/, '')))].filter(Boolean);
  const args = WRITES[name] ? `--project=org-write --workers=1 ${files.join(' ')}` : `${how.args} --grep "${failed.join('|')}"`;
  spawnSync(`npx playwright test ${args} --pass-with-no-tests`, { cwd: ROOT, shell: true, stdio: ['ignore', fs.openSync(path.join(PARTS, 'logs', `rr-${name}.log`), 'w'), 'inherit'],
    env: { ...process.env, CI: 'true', QA_RUN_ID: runId, QA_ACCOUNT_RUN: stamp + 'r', QA_CARRY_DIR: '.carry', QA_SCREENSHOTS: '1', ...how.env } });
  const rrDir = path.join(ROOT, 'reports', runId), rrFile = path.join(rrDir, 'results.json');
  if (!fs.existsSync(rrFile)) { summary.push(`${name}: re-run produced no results, original ${failed.length} failure(s) kept`); continue; }
  const rr = readJson(rrFile);
  const replaced = applyRerun(data, rr, failed);
  fs.copyFileSync(file, file.replace(/results\.json$/, 'results.before-rerun.json'));
  fs.writeFileSync(file, JSON.stringify(data, null, 1));
  const ev = path.join(rrDir, 'evidence');
  if (fs.existsSync(ev)) for (const f of fs.readdirSync(ev)) if (f.endsWith('.png') && replaced.some(id => f.startsWith(id))) fs.copyFileSync(path.join(ev, f), path.join(runDir, 'evidence', f));
  const still = new Set(data.results.filter(r => failed.includes(r.tcId) && r.status === 'Failed').map(r => r.tcId)).size;
  summary.push(`${name}: re-ran ${failed.length} failed -> ${failed.length - still} now pass, ${still} still fail (${replaced.length} results replaced)`);
  log(summary[summary.length - 1]);
}
fs.writeFileSync(path.join(PARTS, 'rerun-summary.txt'), summary.join('\n') + '\n');

log('merging into one report');
const m = spawnSync('npm run report:merge -- local-parts bug-report-out -', { cwd: ROOT, shell: true, stdio: 'inherit', env: { ...process.env, QA_DOCS_DIR: path.join(ROOT, '..', 'docs', 'qa', '04-test-cases') } });
summary.push(`merge exit ${m.status}`);
if (!process.argv.includes('--no-mail')) {
  const dotenv = {}; try { for (const l of fs.readFileSync(path.join(ROOT, '..', '.env'), 'utf8').split(/\r?\n/)) { const i = l.indexOf(':'); if (i > 0) dotenv[l.slice(0, i).trim()] = l.slice(i + 1).trim(); } } catch {}
  const r = spawnSync('node scripts/send-bug-report.cjs bug-report-out', { cwd: ROOT, shell: true, stdio: 'inherit',
    env: { ...dotenv, ...process.env, QA_FORCE_MAIL: '1', BUG_REPORT_TO: process.env.BUG_REPORT_TO || 'liton@globalsoftel.com,mokaddes.arman.2111@gmail.com' } });
  summary.push(`mail exit ${r.status}`);
  if (r.status === 0) try { fs.unlinkSync(path.join(PARTS, '.hold-mail')); } catch {}
}
log('DONE\n' + summary.join('\n'));

/**
 * Local run of the same stages as CI (.github/workflows/main-push.yml), one after another on this machine:
 *   1. quick groups per portal (QA_SPEED=fast)   2. slow groups per portal (QA_SPEED=slow)
 *   3. record-creating (write) flows              4. lockout checks per portal   5. merge into ONE report (local-parts > bug-report-out)
 * A red stage never stops the next one. Mailing is a separate step: node scripts/send-bug-report.cjs bug-report-out
 * (header updated 2026-12-16: stages are now portal by portal, then merge + mail)\n * usage: node scripts/run-local-groups.cjs [stage-name-filter]   (filter = substring, e.g. "slow")
 */
const { spawnSync } = require('child_process');
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), PARTS = path.join(ROOT, 'local-parts');
const filter = process.argv[2] || '';
const stamp = new Date().toISOString().replace(/\D/g, '').slice(2, 12);
const PORTALS = { base: '--project=public --project=api', donor: '--project=donor --project=donor-portal', admin: '--project=admin', org: '--project=org' };
const WRITES = [
  ['w-base-email-contact', 'weekly/email-flows weekly/contact weekly/chat weekly/load-smoke'],
  ['w-donor-signup', 'weekly/donor-signup'],
  ['w-donor-payments', 'weekly/donor-payments weekly/donor-writes weekly/donor-sessions weekly/donate-checkout weekly/payments weekly/stripe-sandbox'],
  ['w-admin-records', 'weekly/admin-records weekly/admin-rbac-writes'],
  ['w-admin-config', 'weekly/admin-custom-code weekly/admin-mfa weekly/admin-sessions weekly/admin-settings weekly/admin-site-content weekly/admin-users'],
  ['w-org-portal', 'org-write/'],
  ['w-org-lifecycle', 'weekly/submission-lifecycle weekly/distributions weekly/sponsor-updates weekly/org-edge-flows weekly/rate-probes'],
];
const LOCKOUTS = { base: 'TC-BS-', donor: 'TC-DP-', admin: 'TC-AP-(?!12-005)', org: 'TC-OP-|TC-AP-12-005' }; // TC-AP-12-005 reads the sign-in failures made by TC-OP-02-007
// Owner plan 2026-12-16: the four portals run ONE AFTER ANOTHER (base > donor > admin > org); inside a portal: quick > slow > write flows > lockouts.
const WRITES_OF = { base: ["w-base-email-contact"], donor: ["w-donor-signup", "w-donor-payments"], admin: ["w-admin-records", "w-admin-config"], org: ["w-org-portal", "w-org-lifecycle"] };
const stages = [];
for (const [p, proj] of Object.entries(PORTALS)) {
  stages.push({ name: `${p}-quick`, args: proj, env: { QA_SPEED: "fast" } });
  stages.push({ name: `${p}-slow`, args: proj, env: { QA_SPEED: "slow" } });
  for (const n of WRITES_OF[p]) stages.push({ name: n, args: `--project=org-write --workers=1 ${WRITES.find(w => w[0] === n)[1]}`, env: { QA_ORG_WRITE: "1" } });
  stages.push({ name: `lockout-${p}`, args: `--project=security --workers=1 --grep "${LOCKOUTS[p]}"`, env: { QA_SECURITY: "1" } });
}

fs.mkdirSync(path.join(PARTS, 'logs'), { recursive: true });
const summary = [];
for (const s of stages.filter(s => s.name.includes(filter))) {
  const runId = `run-${stamp}-${s.name}`;
  const log = path.join(PARTS, 'logs', `${s.name}.log`);
  console.log(`\n=== ${new Date().toLocaleTimeString()} ${s.name}`);
  const fd = fs.openSync(log, 'w');
  const r = spawnSync(`npx playwright test ${s.args} --pass-with-no-tests`, { cwd: ROOT, shell: true, stdio: ['ignore', fd, fd],
    env: { ...process.env, CI: 'true', QA_RUN_ID: runId, QA_ACCOUNT_RUN: stamp, QA_CARRY_DIR: '.carry', QA_SCREENSHOTS: '1', ...s.env } });
  const src = path.join(ROOT, 'reports', runId);
  if (fs.existsSync(path.join(src, 'results.json'))) {
    const dst = path.join(PARTS, `qa-${s.name}-screenshots-1`, runId); fs.mkdirSync(path.join(dst, 'evidence'), { recursive: true });
    fs.copyFileSync(path.join(src, 'results.json'), path.join(dst, 'results.json'));
    const ev = path.join(src, 'evidence'); if (fs.existsSync(ev)) for (const f of fs.readdirSync(ev)) if (f.endsWith('.png')) fs.copyFileSync(path.join(ev, f), path.join(dst, 'evidence', f));
    const t = JSON.parse(fs.readFileSync(path.join(src, 'results.json'), 'utf8')).totals;
    summary.push(`${s.name}: ${t.total} cases, ${t.passed} passed, ${t.failed} failed`);
  } else summary.push(`${s.name}: NO results (exit ${r.status}) see ${log}`);
  console.log(summary[summary.length - 1]);
}
if (!filter) {
  const m = spawnSync(`npm run report:merge -- local-parts bug-report-out -`, { cwd: ROOT, shell: true, stdio: 'inherit', env: { ...process.env, QA_DOCS_DIR: path.join(ROOT, '..', 'docs', 'qa', '04-test-cases') } });
  summary.push(`merge exit ${m.status}`);
}
// Deliver: bugs-only mail (screenshots stay local in local-parts). Recipients: BUG_REPORT_TO (default = the two owner addresses).
if (!filter) {
  const dotenv = {}; try { for (const l of fs.readFileSync(path.join(ROOT, "..", ".env"), "utf8").split(/\r?\n/)) { const i = l.indexOf(":"); if (i > 0) dotenv[l.slice(0, i).trim()] = l.slice(i + 1).trim(); } } catch {}
  const mail = spawnSync("node scripts/send-bug-report.cjs bug-report-out", { cwd: ROOT, shell: true, stdio: "inherit",
    env: { ...dotenv, ...process.env, BUG_REPORT_TO: process.env.BUG_REPORT_TO || "liton@globalsoftel.com,mokaddes.arman.2111@gmail.com" } });
  summary.push(`mail exit ${mail.status}`);
}
console.log("\n" + summary.join("\n"));

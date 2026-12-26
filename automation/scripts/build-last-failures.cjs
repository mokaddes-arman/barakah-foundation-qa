#!/usr/bin/env node
/**
 * Builds the input of the one-time "last failures" workflow (owner request 2026-12-22) from a MERGED report (results.json of
 * `npm run report:merge`):
 *   ci/last-failures.json  every failed case: the test that runs it (grepId: its own id, or the case whose test proves it),
 *                          which portal job runs it (read-only project or record-creating spec file), priority, bug severity,
 *                          and `skip` when it is left out on purpose (slow cases, lockout checks).
 *   ci/low-severity.json   failed cases whose bug was rated Low: the regression skips them (QA_SKIP=regression), the
 *                          last-failures workflow runs them so their fix can be confirmed.
 * usage: node scripts/build-last-failures.cjs <merged results.json> [source label]
 */
const fs = require('fs'), path = require('path');
const [file, label] = process.argv.slice(2);
if (!file) { console.error('usage: build-last-failures.cjs <merged results.json> [source label]'); process.exit(2); }
const ROOT = path.join(__dirname, '..');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const slow = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, 'slow-cases.json'), 'utf8')).cases));
const sev = new Map(data.bugs.map(b => [b.tcId, b.severity]));
// Stripe is live since 2026-12-26: failed cases of these specs are never re-run by automation (manual: docs/qa/09-stripe-manual-tests.md).
const stripe = JSON.parse(fs.readFileSync(path.join(ROOT, 'ci', 'stripe-live.json'), 'utf8'));

// Record-creating spec files -> the portal job that runs them (same groups as scripts/finish-local-run.cjs).
const WRITE_PORTAL = {
  'weekly/email-flows': 'base', 'weekly/contact': 'base', 'weekly/chat': 'base', 'weekly/load-smoke': 'base',
  'weekly/donor-signup': 'donor', 'weekly/donor-payments': 'donor', 'weekly/donor-writes': 'donor', 'weekly/donor-sessions': 'donor',
  'weekly/donate-checkout': 'donor', 'weekly/payments': 'donor', 'weekly/stripe-sandbox': 'donor',
  'weekly/admin-records': 'admin', 'weekly/admin-rbac-writes': 'admin', 'weekly/admin-custom-code': 'admin', 'weekly/admin-mfa': 'admin',
  'weekly/admin-sessions': 'admin', 'weekly/admin-settings': 'admin', 'weekly/admin-site-content': 'admin', 'weekly/admin-users': 'admin',
  'weekly/submission-lifecycle': 'org', 'weekly/distributions': 'org', 'weekly/sponsor-updates': 'org', 'weekly/org-edge-flows': 'org', 'weekly/rate-probes': 'org',
};
const READ_PORTAL = { public: 'base', api: 'base', donor: 'donor', 'donor-portal': 'donor', admin: 'admin', org: 'org' };

const cases = [];
for (const r of data.results.filter(x => x.status === 'Failed').sort((a, b) => a.tcId.localeCompare(b.tcId))) {
  const spec = String(r.location || '').replace(/\\/g, '/').replace(/:\d+.*$/, '').replace(/^.*?tests\//, '').replace(/\.spec\.ts$/, '');
  const grepId = (String(r.scope || '').match(/Proven by the test of (TC-[A-Z]{2}-\d{2}-\d{3})/) || [])[1] || r.tcId;
  let kind, portal;
  if (r.project === 'security') { kind = 'lockout'; portal = { AP: 'admin', OP: 'org', DP: 'donor', BS: 'base' }[r.tcId.split('-')[1]]; }
  else if (r.project === 'org-write') { kind = 'write'; portal = spec.startsWith('org-write/') ? 'org' : WRITE_PORTAL[spec]; }
  else { kind = 'read'; portal = READ_PORTAL[r.project]; }
  if (!portal) { console.error(`No portal job for ${r.tcId} (project ${r.project}, ${spec})`); process.exit(1); }
  const skip = kind === 'lockout' ? 'lockout check (locks QA accounts ~15 min)' : stripe.specs.includes(spec) ? stripe.skip : slow.has(grepId) ? 'slow case (over 30 s)' : null;
  cases.push({ id: r.tcId, grepId, portal, kind, project: r.project, file: spec, priority: r.priority, severity: sev.get(r.tcId) || '', skip });
}
const out = path.join(ROOT, 'ci'); fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'last-failures.json'), JSON.stringify({
  note: 'Failed cases of the last report, re-checked once by .github/workflows/qa-last-failures.yml. Built by scripts/build-last-failures.cjs.',
  source: label || path.basename(path.dirname(file)), builtAt: new Date().toISOString(), total: cases.length, cases }, null, 1) + '\n');
const low = cases.filter(c => c.severity === 'Low').map(c => c.id);
fs.writeFileSync(path.join(out, 'low-severity.json'), JSON.stringify({
  note: 'Cases whose bug was rated Low in the last report: skipped by the regression (QA_SKIP=regression), re-checked by the last-failures workflow.',
  source: label || path.basename(path.dirname(file)), ids: low }, null, 1) + '\n');
const by = {}; for (const c of cases) { const k = `${c.portal}-${c.kind}${c.skip ? ' (skipped)' : ''}`; by[k] = (by[k] || 0) + 1; }
console.log(`${cases.length} failed cases, ${low.length} Low-severity:`, by);

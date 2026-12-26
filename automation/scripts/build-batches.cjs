#!/usr/bin/env node
/**
 * Builds the CI batches (owner design 2026-12-26) and GENERATES the three workflows that run them:
 *   .github/workflows/main-push.yml   "QA regression": on every push to main, the REGULAR batches one after another, then one report
 *   .github/workflows/qa-slow.yml     "QA slow cases": by hand only; the long-running cases (slow-cases.json)
 *   .github/workflows/qa-payment.yml  "Payment":       by hand only; every Stripe case (ci/stripe-live.json). Stripe is live, so it
 *                                     asks for an explicit confirmation before it runs.
 * A case is in exactly one group: payment first, then slow, else regular. Not in any batch: lockout checks (qa-lockout.yml),
 * the audit-report cases (qa-audit-gaps.yml) and the year-end case (qa-year-end.yml).
 * Batch size: at most ~30 cases, but related cases stay together even when that makes a batch bigger (owner rule): a read-only
 * batch never splits a module (same project + spec file + TC-XX-NN), a record-creating batch never splits a spec file (its tests
 * run in order and hand data to each other).
 *
 *   node scripts/build-batches.cjs            rebuild ci/batches.json, ci/scope-*.json and the three workflows
 *   node scripts/build-batches.cjs --check    exit 1 if the committed files are out of date (CI preflight)
 * Run it after adding, moving or renaming tests.
 */
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const ROOT = path.join(__dirname, '..'), REPO = path.join(ROOT, '..');
const MAX = 30;
const check = process.argv.includes('--check');

// ---- every test of every project, with its case id and the cases it proves (tc(id, note, [covered])) ----
const listJson = execFileSync('npx', ['playwright', 'test', '--list', '--reporter=json'], {
  cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  env: { ...process.env, QA_ORG_WRITE: '1', QA_SECURITY: '1', QA_AUDIT: '1', QA_STRIPE: '1', QA_YEARLY: '1', QA_SKIP: '', QA_SPEED: '' },
});
const rows = [];
(function walk(suites, file) { for (const s of suites || []) {
  for (const sp of s.specs || []) for (const t of sp.tests) rows.push({ file: (sp.file || s.file || file).replace(/\\/g, '/'), title: sp.title, project: t.projectName });
  walk(s.suites, s.file || file);
} })(JSON.parse(listJson).suites);

const COVERS_RE = /tc\(\s*'(TC-[A-Z]{2}-\d{2}-\d{3})'(?:(?!tc\()[\s\S]){0,600}?,(?:\s|\/\/[^\n]*)*\[((?:\s*'TC-[A-Z]{2}-\d{2}-\d{3}'\s*,?)+)\s*\]\s*\)/g;
const covers = new Map();
const srcOf = new Map();
for (const f of new Set(rows.map(r => r.file))) {
  const src = fs.readFileSync(path.join(ROOT, 'tests', f), 'utf8'); srcOf.set(f, src);
  for (const m of src.matchAll(COVERS_RE)) covers.set(m[1], (m[2].match(/TC-[A-Z]{2}-\d{2}-\d{3}/g) || []));
}

const stripe = JSON.parse(fs.readFileSync(path.join(ROOT, 'ci', 'stripe-live.json'), 'utf8'));
const slow = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, 'slow-cases.json'), 'utf8')).cases));
const READ_ORDER = ['public', 'api', 'donor', 'donor-portal', 'admin', 'org'];
// Record-creating spec files in run order (same order as the old qa-write-flows.yml: public site, donor, admin, org).
const WRITE_ORDER = ['weekly/email-flows', 'weekly/contact', 'weekly/chat', 'weekly/load-smoke', 'weekly/donor-signup', 'weekly/donor-writes',
  'weekly/donor-sessions', 'weekly/donor-payments', 'weekly/donate-checkout', 'weekly/payments', 'weekly/stripe-sandbox',
  'weekly/admin-records', 'weekly/admin-rbac-writes', 'weekly/admin-custom-code', 'weekly/admin-mfa', 'weekly/admin-sessions',
  'weekly/admin-settings', 'weekly/admin-site-content', 'weekly/admin-users', 'org-write/registration-lifecycle', 'org-write/org-a-flows',
  'org-write/org-extra', 'weekly/submission-lifecycle', 'weekly/distributions', 'weekly/sponsor-updates', 'weekly/org-edge-flows', 'weekly/rate-probes'];
const spec = f => f.replace(/\.spec\.ts$/, '');

const tests = [];
for (const r of rows) {
  const id = (r.title.match(/^TC-[A-Z]{2}-\d{2}-\d{3}/) || [])[0];
  if (['setup', 'provision', 'security', 'audit', 'yearly'].includes(r.project)) continue;
  if (!id) throw new Error(`test without a case id: ${r.project} ${r.file} "${r.title}"`);
  const payment = stripe.specs.includes(spec(r.file)) || (stripe.cases || []).includes(id);
  const group = payment ? 'payment' : slow.has(id) ? 'slow' : 'regular';
  tests.push({ id, project: r.project, file: r.file, group, write: r.project === 'org-write', cases: [id, ...(covers.get(id) || [])] });
}
const unknownWrite = [...new Set(tests.filter(t => t.write && !WRITE_ORDER.includes(spec(t.file))).map(t => t.file))];
if (unknownWrite.length) throw new Error(`add these record-creating specs to WRITE_ORDER: ${unknownWrite.join(', ')}`);

// ---- units: the pieces that are never split ----
function unitsOf(group) {
  const mine = tests.filter(t => t.group === group);
  const units = new Map();
  for (const t of mine) {
    const key = t.write ? `w|${spec(t.file)}` : `r|${t.project}|${t.file}|${t.id.slice(0, 8)}`;
    if (!units.has(key)) units.set(key, { key, write: t.write, project: t.project, file: t.file, tests: [] });
    units.get(key).tests.push(t);
  }
  const order = u => u.write ? 1000 + WRITE_ORDER.indexOf(spec(u.file)) : READ_ORDER.indexOf(u.project) * 10;
  return [...units.values()].sort((a, b) => order(a) - order(b) || a.file.localeCompare(b.file) || a.key.localeCompare(b.key));
}
const casesOf = ts => new Set(ts.flatMap(t => t.cases)).size;

function batchesOf(group, prefix) {
  const out = [];
  let cur = null;
  const flush = () => { if (cur) out.push(cur); cur = null; };
  for (const u of unitsOf(group)) {
    const n = casesOf(u.tests);
    if (cur && (cur.write !== u.write || casesOf([...cur.tests, ...u.tests]) > MAX)) flush();
    if (!cur) cur = { write: u.write, tests: [], units: [] };
    cur.tests.push(...u.tests); cur.units.push(u);
    if (n >= MAX) flush(); // a unit of 30+ related cases is a batch of its own
  }
  flush();
  return out.map((b, i) => {
    const id = `${prefix}${String(i + 1).padStart(2, '0')}`;
    const ids = [...new Set(b.tests.map(t => t.id))];
    const files = [...new Set(b.tests.map(t => t.file))];
    const projects = [...new Set(b.tests.map(t => t.project))];
    const mods = [...new Set(ids.map(x => x.slice(3, 8)))];
    const ms = [...mods].sort();
    const label = b.write ? files.map(spec).join(', ') : `${projects.join('+')}: ${ms.slice(0, 5).join(' ')}${ms.length > 5 ? ` +${ms.length - 5}` : ''}`;
    return {
      id, group, mode: b.write ? 'write' : 'read', label, cases: casesOf(b.tests), tests: ids.length, projects,
      files: b.write ? files.map(f => `${spec(f)}.spec`) : [], ids,
      browsers: files.some(f => /\b(firefox|webkit)\b/.test(srcOf.get(f))) ? 'chromium firefox webkit' : 'chromium',
    };
  });
}

const batches = [...batchesOf('regular', 'R'), ...batchesOf('slow', 'S'), ...batchesOf('payment', 'P')];
const files = new Map();
files.set(path.join(ROOT, 'ci', 'batches.json'), JSON.stringify({
  note: 'GENERATED by scripts/build-batches.cjs (do not edit). R = regular (main-push.yml), S = slow (qa-slow.yml), P = payment (qa-payment.yml).',
  max: MAX, batches }, null, 1) + '\n');
for (const g of ['slow', 'payment']) files.set(path.join(ROOT, 'ci', `scope-${g}.json`), JSON.stringify({
  note: `GENERATED by scripts/build-batches.cjs: the cases of the ${g} workflow (its report is scoped to them).`,
  cases: [...new Set(tests.filter(t => t.group === g).flatMap(t => t.cases))].sort().map(id => ({ id })) }, null, 1) + '\n');

// ---- workflows ----
const yamlHead = (name, about, on) => `name: ${name}

# GENERATED by automation/scripts/build-batches.cjs from automation/ci/batches.json: do not edit by hand, re-run the script.
${about.map(l => `# ${l}`).join('\n')}
${on}
`;
// One job per batch, each waiting for the previous one. `gate` = the job the first batch waits for (it must have succeeded).
const chain = (list, gate, extraWith = '') => list.map((b, i) => `  ${b.id.toLowerCase()}:
    name: "${b.id} ${b.label.replace(/"/g, "'")} (${b.cases} cases)"
${i ? `    needs: ${list[i - 1].id.toLowerCase()}\n    if: \${{ !cancelled() }}` : gate ? `    needs: ${gate}\n    if: \${{ !cancelled() && needs.${gate}.result == 'success' }}` : ''}
    uses: ./.github/workflows/qa-batch.yml
    with:
      batch: ${b.id}${extraWith}
    secrets: inherit
`.replace(/\n\n    uses/, '\n    uses')).join('\n');
const report = (list, kind, pattern, rules, scope, needsFirst) => `  report:
    name: report
    needs: [${[needsFirst, list[list.length - 1].id.toLowerCase()].filter(Boolean).join(', ')}]
    if: \${{ !cancelled() }}
    uses: ./.github/workflows/qa-report.yml
    with:
      kind: ${kind}
      pattern: '${pattern}'
      skip_rules: '${rules}'${scope ? `\n      scope_file: '${scope}'` : ''}
    secrets: inherit
`;
const R = batches.filter(b => b.group === 'regular'), S = batches.filter(b => b.group === 'slow'), P = batches.filter(b => b.group === 'payment');
const sum = l => l.reduce((n, b) => n + b.cases, 0);

files.set(path.join(REPO, '.github', 'workflows', 'main-push.yml'), yamlHead('QA regression', [
  `Every push to main (not docs/notes-only pushes): ${R.length} batches of about ${MAX} related cases (${sum(R)} cases), ONE AFTER ANOTHER, then`,
  'one merged report mailed bugs-only. Each batch is one job of the reusable qa-batch.yml (one reusable workflow called once per batch,',
  'so the run stays inside GitHub\'s limits on reusable workflows). A red batch never stops the next one; a cancelled run does.',
  'Left out on purpose and listed as "Skipped on purpose" in the report: slow cases (QA slow cases workflow), Stripe cases (Payment',
  'workflow), lockout checks (qa-lockout.yml), audit-report cases (qa-audit-gaps.yml) and the year-end case (qa-year-end.yml).',
], `on:
  push:
    branches: [main]
    paths-ignore:
      - '**.md'
      - 'docs/**'
  workflow_dispatch:

# A newer push waits for the running one (shared QA accounts); it does not cancel it.
concurrency:
  group: qa-main-push
  cancel-in-progress: false

permissions:
  actions: read
  contents: write # only to save job reports to the qa-report-parts branch when the artifact quota blocks the upload

jobs:
  # Cheap preflight: stops the run early if the catalog or the batch list is broken, the site is down or a secret is missing.
  session:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
      - name: Check the test-case catalog
        run: node automation/scripts/check-catalog.cjs
      - name: Check the site and the required secrets
        env:
          SECRETS_JSON: \${{ toJSON(secrets) }}
          BASE_URL: https://barakahfoundationusa.com
        run: |
          missing=$(node -e '
            const s = JSON.parse(process.env.SECRETS_JSON);
            const need = ["ADMIN_USER","ADMIN_PASSWORD","QA_ADMIN_USER","QA_ADMIN_PASSWORD","ORG_EMAIL","ORG_PASSWORD","ORG_B_EMAIL","ORG_B_PASSWORD","DONOR_EMAIL","DONOR_PASSWORD","QA_ROLE_PASSWORD","GMAIL_APP_PASSWORD"];
            console.log(need.filter(k => !s[k]).join(" "));
          ')
          if [ -n "$missing" ]; then echo "::error::Missing repository secrets: $missing"; exit 1; fi
          code=$(curl -s -o /dev/null -m 30 -w '%{http_code}' "$BASE_URL/") || code=000
          echo "site answered HTTP $code"
          [ "$code" -ge 200 ] && [ "$code" -lt 400 ] || { echo "::error::$BASE_URL is not reachable (HTTP $code)"; exit 1; }
`) + '\n' + chain(R, 'session') + '\n' + report(R, 'regression', 'qa-regular-*-report-*', 'lockout,slow,payment,audit', '', 'session'));

files.set(path.join(REPO, '.github', 'workflows', 'qa-slow.yml'), yamlHead('QA slow cases', [
  `By hand only (owner design 2026-12-26): the long-running cases (automation/slow-cases.json), ${S.length} batches, ${sum(S)} cases,`,
  'one after another, then a report scoped to them. Stripe cases are never here (they are in the Payment workflow).',
], `on:
  workflow_dispatch:

concurrency:
  group: qa-main-push # shares the QA accounts with the regression: waits for it
  cancel-in-progress: false

permissions:
  actions: read
  contents: write

jobs:
`) + chain(S, '') + '\n' + report(S, 'slow', 'qa-slow-*-report-*', '', 'ci/scope-slow.json', ''));

files.set(path.join(REPO, '.github', 'workflows', 'qa-payment.yml'), yamlHead('Payment', [
  `By hand only (owner design 2026-12-26): every Stripe case, ${P.length} batches, ${sum(P)} cases (automation/ci/stripe-live.json), then a`,
  'report scoped to them. Stripe is LIVE since 2026-12-26: these tests open real Checkout sessions, and payWithCard() refuses live',
  'sessions. Run only against a Stripe sandbox, or with the owner\'s explicit approval. The manual checklist is docs/qa/09-stripe-manual-tests.md.',
], `on:
  workflow_dispatch:
    inputs:
      confirm:
        description: 'Type STRIPE to confirm: Stripe is live, these tests create real Checkout sessions'
        type: string
        required: true

concurrency:
  group: qa-main-push
  cancel-in-progress: false

permissions:
  actions: read
  contents: write

jobs:
  confirm:
    runs-on: ubuntu-latest
    steps:
      - name: Confirmation
        run: |
          [ "\${{ inputs.confirm }}" = "STRIPE" ] || { echo "::error::Not confirmed (type STRIPE). Nothing was run."; exit 1; }
`) + '\n' + chain(P, 'confirm', '\n      stripe: true') + '\n' + report(P, 'payment', 'qa-payment-*-report-*', '', 'ci/scope-payment.json', 'confirm'));

let stale = [];
for (const [f, body] of files) {
  if (check) { if (!fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== body) stale.push(path.relative(REPO, f)); }
  else fs.writeFileSync(f, body);
}
if (check && stale.length) { console.log(`::error::Out of date (run node automation/scripts/build-batches.cjs): ${stale.join(', ')}`); process.exit(1); }
const line = (g, l) => `${g}: ${l.length} batches, ${sum(l)} cases (largest ${Math.max(0, ...l.map(b => b.cases))})`;
console.log([line('regular', R), line('slow', S), line('payment', P)].join('\n'));

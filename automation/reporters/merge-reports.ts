/**
 * Merges the report folders of several Playwright runs (daily regression, security, weekly write flows) into ONE
 * dashboard.html / test-report.xlsx / bug-report.{html,md} / results.json.
 *
 * usage (via `npm run report:merge -- <inputDir> <outDir>`):  node .merge-build/merge-reports.js <inputDir> <outDir>
 * <inputDir> holds the downloaded artifacts, one folder per job: <inputDir>/<artifact>/run-XXXX/results.json (+ evidence/).
 * A job whose artifact is missing (e.g. its upload failed) is listed as a notice on the dashboard and in the Excel file.
 */
import fs from 'fs';
import path from 'path';
import { writeExcel } from './lib/excel';
import { writeBugReports } from './lib/bugs';
import { writeDashboard } from './lib/dashboard';
import { CoverageRow, ReportData, ResultRow, BugRow, Completeness, CLASSIFICATIONS, classify, rootCauseOf, severityFor, totalsOf } from './lib/model';
import { loadCatalog } from '../src/utils/catalog';

const [inputDir, outDir] = process.argv.slice(2);
if (!inputDir || !outDir) { console.error('usage: merge-reports <inputDir> <outDir> [expectedParts=regression,security,org-write]'); process.exit(2); }
const expected = process.argv[4] === '-' ? [] : (process.argv[4] || 'qa-reports,qa-security-reports,qa-weekly-reports').split(',');

const parts: Array<{ artifact: string; dir: string; data: ReportData }> = [];
for (const artifact of fs.existsSync(inputDir) ? fs.readdirSync(inputDir) : []) {
  const base = path.join(inputDir, artifact);
  if (!fs.statSync(base).isDirectory()) continue;
  for (const run of fs.readdirSync(base).filter(d => d.startsWith('run-'))) {
    const file = path.join(base, run, 'results.json');
    if (fs.existsSync(file)) parts.push({ artifact, dir: path.join(base, run), data: JSON.parse(fs.readFileSync(file, 'utf8')) });
  }
}
if (!parts.length) { console.error('No results.json found under ' + inputDir); process.exit(1); }

fs.mkdirSync(path.join(outDir, 'evidence'), { recursive: true });
const results: ResultRow[] = [];
const bugs: ReportData['bugs'] = [];
const notices: string[] = [];
for (const p of parts) {
  const label = p.artifact.replace(/-\d+$/, '');
  for (const r of p.data.results) results.push({ ...r, evidence: r.evidence });
  bugs.push(...p.data.bugs);
  for (const e of p.data.run.setupErrors || []) notices.push(`[${label}] ${e}`);
  const ev = path.join(p.dir, 'evidence');
  if (fs.existsSync(ev)) for (const f of fs.readdirSync(ev)) fs.copyFileSync(path.join(ev, f), path.join(outDir, 'evidence', f));
}
for (const want of expected) {
  if (!parts.some(p => p.artifact.replace(/-\d+$/, '') === want)) notices.push(`No report from "${want}": that job produced none (it did not run, or its upload failed). Its tests are NOT in these totals.`);
}
results.sort((a, b) => a.tcId.localeCompare(b.tcId));

// Coverage: a case is automated if any part automated it; a failure anywhere wins.
const rank = (s: string) => ({ Failed: 5, Flaky: 4, Passed: 3, Skipped: 2, 'Not run': 1, 'Not automated': 0 } as Record<string, number>)[s] ?? 0;
const cov = new Map<string, CoverageRow>();
for (const p of parts) for (const c of p.data.coverage) {
  const prev = cov.get(c.tcId);
  if (!prev || rank(c.status) > rank(prev.status)) cov.set(c.tcId, { ...c, automated: c.automated || !!prev?.automated });
  else if (c.automated) prev.automated = true;
}

// ---- Completeness guard (owner rule 2026-12-14: not a single documented case may be missed) ----
// Every case of docs/qa/04-test-cases must be accounted for. A case that has automation but no result in ANY job report (its
// job crashed, its report is missing, a spec was dropped from the workflows) becomes a failed result + a bug. Cases with no
// automation at all (manual only) are listed as a gap; cases only the yearly workflow automates are listed separately.
const TC = /TC-[A-Z]{2}-\d{2}-\d{3}/g;
// Source without comment lines (starting with //, slash-star, or a JSDoc " * ") and without trailing " // ..." comments.
// Glob strings in page.route() and URLs such as 'https://...' are kept (a trailing comment needs whitespace before the //).
const stripComments = (src: string) => src.split('\n').filter(l => !/^\s*(\/\/|\/\*|\*)/.test(l)).map(l => l.replace(/\s\/\/\s.*$/, '')).join('\n');
function idsIn(dir: string): Set<string> {
  const out = new Set<string>();
  const walk = (d: string) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
    const p = path.join(d, e.name);
    // Comments do not count: a case only NAMED in a comment ("not automated: TC-AP-05-021") is not automated.
    if (e.isDirectory()) walk(p); else if (/\.ts$/.test(e.name)) for (const m of stripComments(fs.readFileSync(p, 'utf8')).matchAll(TC)) out.add(m[0]);
  } };
  walk(dir); return out;
}
const testsDir = process.env.QA_TESTS_DIR || path.resolve(process.cwd(), 'tests');
const yearlyIds = idsIn(path.join(testsDir, 'yearly'));
const automatedIds = new Set<string>();
for (const d of fs.existsSync(testsDir) ? fs.readdirSync(testsDir) : []) if (d !== 'yearly' && d !== 'setup') for (const id of idsIn(path.join(testsDir, d))) automatedIds.add(id);
const catalog = loadCatalog();
const covById = new Map([...cov.values()].map(c => [c.tcId, c]));
const hasResult = (id: string) => results.some(r => r.tcId === id) || !['Not automated', 'Not run'].includes(covById.get(id)?.status || 'Not automated');
const missing: string[] = [], notAutomated: string[] = [], yearlyOnly: string[] = [];
const missingBugs: BugRow[] = [];
for (const c of catalog.values()) {
  if (hasResult(c.id)) continue;
  if (automatedIds.has(c.id)) {
    missing.push(c.id);
    const why = 'The case is automated, but no job reported a result for it (its job did not finish, its report is missing, or the spec is not run by any workflow).';
    results.push({ tcId: c.id, title: c.title, portal: c.portal, moduleId: c.moduleId, moduleName: c.moduleName, feature: c.feature, priority: c.priority, type: c.type,
      docEnv: c.env, project: '(none)', status: 'Failed', durationMs: 0, retries: 0, failureKind: 'Error', summary: 'no result from any job', error: why,
      location: '', preconditions: c.preconditions, steps: c.steps, expected: c.expected });
    missingBugs.push({ bugId: `BUG-${c.id.replace(/^TC-/, '')}-NORESULT`, tcId: c.id, title: `${c.title}: no result from any job`.slice(0, 200), severity: severityFor(c.priority, c.type),
      priority: c.priority, portal: c.portal, module: `${c.moduleId} ${c.moduleName}`.trim(), classification: 'Test automation issue',
      triage: 'automated, but no CI job reported it (job crashed, report lost, or the spec/tag is not run by any workflow)', preconditions: c.preconditions, steps: c.steps,
      expected: c.expected, actual: why, location: '', environment: parts[0].data.run.baseUrl, status: 'New' });
  } else if (yearlyIds.has(c.id)) yearlyOnly.push(c.id);
  else notAutomated.push(c.id);
}
results.sort((a, b) => a.tcId.localeCompare(b.tcId));
// One definite class per bug, decided on the merged results (a part made by an older reporter may still say "Needs triage").
for (const b of bugs) {
  const r = results.find(x => x.tcId === b.tcId && x.status === 'Failed' && (!b.location || x.location === b.location)) || results.find(x => x.tcId === b.tcId && x.status === 'Failed');
  if (!r) { // setup rows (BUG-SETUP) have no result row of their own
    if (!CLASSIFICATIONS.includes(b.classification)) b.classification = /net::ERR|ECONN|ENOTFOUND/.test(b.actual) ? 'Environment issue' : 'Test automation issue';
    continue;
  }
  const c = classify(r);
  b.classification = c.classification; b.triage = c.triage;
  b.rootCause = c.classification === 'Blocked by another failure' ? rootCauseOf(r, results) : undefined;
}
bugs.push(...missingBugs);
const completeness: Completeness = { catalog: catalog.size, executed: catalog.size - missing.length - notAutomated.length - yearlyOnly.length, missing, notAutomated, yearlyOnly,
  manual: notAutomated.map(id => { const c = catalog.get(id)!; return { tcId: id, title: c.title, portal: c.portal, priority: c.priority, type: c.type }; }) };
console.log(`Completeness: ${completeness.catalog} documented cases · ${completeness.executed} with a result · ${missing.length} automated but missing · ${notAutomated.length} not automated · ${yearlyOnly.length} yearly-only`);

const starts = parts.map(p => Date.parse(p.data.run.startedAt)), ends = parts.map(p => Date.parse(p.data.run.finishedAt));
const first = parts[0].data.run;
const run: ReportData['run'] = {
  ...first,
  runId: process.env.QA_RUN_ID || path.basename(outDir),
  startedAt: new Date(Math.min(...starts)).toISOString(),
  finishedAt: new Date(Math.max(...ends)).toISOString(),
  durationMs: parts.reduce((s, p) => s + p.data.run.durationMs, 0),
  browser: `${first.browser}; merged from ${parts.length} run(s): ${parts.map(p => p.artifact.replace(/-\d+$/, '')).join(', ')}`,
  overall: parts.some(p => p.data.run.overall !== 'passed') ? 'failed' : 'passed',
  setupErrors: notices,
};
const data: ReportData = { run, totals: totalsOf(results), results, bugs, coverage: [...cov.values()], history: [], completeness };
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(data, null, 1));
void (async () => {
  await writeExcel(data, path.join(outDir, 'test-report.xlsx'));
  writeBugReports(data, outDir);
  writeDashboard(data, path.join(outDir, 'dashboard.html'));
  const t = data.totals;
  if (missing.length) { console.error(`::error::${missing.length} automated case(s) have no result in any job: ${missing.slice(0, 30).join(', ')}${missing.length > 30 ? ' …' : ''}`); process.exitCode = 1; }
  console.log(`Merged ${parts.length} report(s): ${t.total} tests · ${t.passed} passed · ${t.failed} failed · ${t.flaky} flaky · ${t.skipped} skipped · pass rate ${t.passRate}%`);
})();

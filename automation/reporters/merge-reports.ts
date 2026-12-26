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
// Rows of the one-time last-failures workflow (artifacts qa-lf-*, owner request 2026-12-22). It re-ran only the failed cases, so a
// case that needs data an earlier case creates answers "Not run": such a row means "not re-checked", never failed or fixed.
const lfRows = new Set<ResultRow>();
for (const p of parts) {
  const label = p.artifact.replace(/-\d+$/, '');
  for (const r of p.data.results) { const row = { ...r, evidence: r.evidence }; results.push(row); if (/^qa-lf-/.test(p.artifact)) lfRows.add(row); }
  bugs.push(...p.data.bugs);
  for (const e of p.data.run.setupErrors || []) notices.push(`[${label}] ${e}`);
  const ev = path.join(p.dir, 'evidence');
  if (fs.existsSync(ev)) for (const f of fs.readdirSync(ev)) fs.copyFileSync(path.join(ev, f), path.join(outDir, 'evidence', f));
}
for (const want of expected) {
  if (!parts.some(p => p.artifact.replace(/-\d+$/, '') === want)) notices.push(`No report from "${want}": that job produced none (it did not run, or its upload failed). Its tests are NOT in these totals.`);
}
results.sort((a, b) => a.tcId.localeCompare(b.tcId));

// Coverage reported by the parts: only a fallback now (the per-case rows below decide); a failure anywhere wins.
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
const dirsOf = new Map<string, Set<string>>(); // case -> top-level test folders that name it (public, admin, org-write, weekly, security ...)
for (const d of fs.existsSync(testsDir) ? fs.readdirSync(testsDir) : []) if (d !== 'yearly' && d !== 'setup') for (const id of idsIn(path.join(testsDir, d))) {
  automatedIds.add(id); if (!dirsOf.has(id)) dirsOf.set(id, new Set()); dirsOf.get(id)!.add(d);
}
// QA_SCOPE_FILE (the last-failures re-check report): only the cases listed in that file (ci/last-failures.json) are reported.
const scopeFile = process.env.QA_SCOPE_FILE;
const scopeCases: Array<{ id: string; skip?: string | null }> = scopeFile ? JSON.parse(fs.readFileSync(scopeFile, 'utf8')).cases : [];
const scope = scopeFile ? new Set(scopeCases.map(c => c.id)) : null;
const catalog = scope ? new Map([...loadCatalog()].filter(([id]) => scope.has(id))) : loadCatalog();

// ---- One row per documented case (owner question 2026-12-21: the report said "933 tests", which counted test ROWS: 21 cases ran in
// two or three projects, and 49 cases are proven by another case's test and had no row of their own). Now: every automated case
// has exactly one row (a failure in any of its runs wins) and each case proven by another case's test gets its own row with that
// test's result, so the totals count documented cases and add up to the catalog.
const coversOf = new Map<string, Set<string>>(); // covered case -> the cases whose tests prove it
const addCover = (covered: string, by: string) => { if (covered === by) return; if (!coversOf.has(covered)) coversOf.set(covered, new Set()); coversOf.get(covered)!.add(by); };
for (const r of results) for (const id of r.covers || []) addCover(id, r.tcId);
// Parts written before rows carried `covers`: read tc('<id>', note, ['<covered>', ...]) from the specs.
const COVERS_RE = /tc\(\s*'(TC-[A-Z]{2}-\d{2}-\d{3})'(?:(?!tc\()[\s\S]){0,600}?,(?:\s|\/\/[^\n]*)*\[((?:\s*'TC-[A-Z]{2}-\d{2}-\d{3}'\s*,?)+)\s*\]\s*\)/g; // the list may span lines and follow comments
const walkTs = (d: string): string[] => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walkTs(path.join(d, e.name)) : /\.ts$/.test(e.name) ? [path.join(d, e.name)] : []) : [];
for (const f of walkTs(testsDir).filter(f => !/[\\/](yearly|setup)[\\/]/.test(f))) for (const m of fs.readFileSync(f, 'utf8').matchAll(COVERS_RE)) for (const id of m[2].match(TC) || []) addCover(id, m[1]);

const isNotRunMsg = (r: ResultRow) => /^(Error: )?Not run/i.test((r.error || '').trim());
const worstOf = (rows: ResultRow[]) => rows.find(r => r.status === 'Failed' && !isNotRunMsg(r)) || rows.find(r => r.status === 'Failed')
  || rows.find(r => r.status === 'Flaky') || rows.find(r => r.status === 'Passed') || rows[0];
const rowsById = new Map<string, ResultRow[]>();
for (const r of results) { if (!rowsById.has(r.tcId)) rowsById.set(r.tcId, []); rowsById.get(r.tcId)!.push(r); }
const perCase: ResultRow[] = [];
const notRechecked: string[] = [];
for (const [id, all] of rowsById) {
  // A last-failures "Not run" row counts only when the case has no other result; then the case is "Not run" (not re-checked), no bug.
  const real = all.filter(r => !(lfRows.has(r) && r.status === 'Failed' && isNotRunMsg(r)));
  const rows = real.length ? real : all;
  const keep = { ...worstOf(rows) };
  if (!real.length) {
    keep.status = 'Not run';
    keep.summary = 'Not re-checked: needs data from an earlier case';
    keep.error = `Not re-checked: the last-failures run re-ran only the failed cases, and this one needs data that an earlier case of its flow creates. ${String(keep.error || '').replace(/^(Error: )?Not run \(counts as failed\): /, 'Reason given by the test: ')}`;
    notRechecked.push(id);
  }
  if (rows.length > 1 && keep.status === 'Failed') {
    keep.error = `${keep.error}\n\n(This case ran ${rows.length} times in this run: ${rows.map(r => `${r.project || '?'} ${r.status}`).join(', ')}. A failure in any run counts.)`;
  }
  perCase.push(keep);
}
const caseRow = new Map(perCase.map(r => [r.tcId, r]));
const coveredIds: string[] = [];
for (const [covered, by] of coversOf) {
  const c = catalog.get(covered);
  if (!c || caseRow.has(covered)) continue;
  const src = [...by].map(id => caseRow.get(id)).filter((r): r is ResultRow => !!r);
  if (!src.length) continue;
  const s0 = worstOf(src);
  const proof = `Proven by the test of ${s0.tcId} (${s0.location}), which ${s0.status === 'Failed' ? 'failed' : s0.status.toLowerCase()}.`;
  const row: ResultRow = { ...s0, tcId: covered, title: c.title, portal: c.portal, moduleId: c.moduleId, moduleName: c.moduleName, feature: c.feature,
    priority: c.priority, type: c.type, docEnv: c.env, preconditions: c.preconditions, steps: c.steps, expected: c.expected, covers: undefined,
    scope: [proof, s0.scope].filter(Boolean).join(' '), error: s0.status === 'Failed' ? `${s0.error}\n\n(${proof})` : '' };
  perCase.push(row); caseRow.set(covered, row); coveredIds.push(covered);
  if (row.status === 'Not run') notRechecked.push(covered);
}
// Bugs: one per failed case. A covered case gets a copy of its proving test's bug under its own id.
const bugsById = new Map<string, BugRow[]>();
for (const b of bugs) { if (!bugsById.has(b.tcId)) bugsById.set(b.tcId, []); bugsById.get(b.tcId)!.push(b); }
const perCaseBugs: BugRow[] = bugs.filter(b => !caseRow.has(b.tcId)); // setup rows (BUG-SETUP) and the like
for (const r of perCase) {
  if (r.status !== 'Failed') continue;
  const own = bugsById.get(r.tcId) || [];
  const srcId = coveredIds.includes(r.tcId) ? (r.scope || '').match(/Proven by the test of (TC-[A-Z]{2}-\d{2}-\d{3})/)?.[1] : undefined;
  const from = own.find(b => !b.location || b.location === r.location) || own[0] || (srcId ? (bugsById.get(srcId) || [])[0] : undefined);
  const c = catalog.get(r.tcId);
  if (from && own.length) { perCaseBugs.push({ ...from, actual: r.evidence ? `${r.error}\n\nEvidence: ${r.evidence}` : r.error }); continue; }
  perCaseBugs.push({ ...(from || {} as BugRow), bugId: `BUG-${r.tcId.replace(/^TC-/, '')}`, tcId: r.tcId, title: `${r.title}: ${r.summary || 'failed'}`.slice(0, 200),
    severity: severityFor(r.priority, r.type), priority: r.priority, portal: r.portal, module: `${r.moduleId} ${r.moduleName}`.trim(),
    classification: 'Product defect', preconditions: c?.preconditions || r.preconditions, steps: c?.steps || r.steps, expected: c?.expected || r.expected,
    actual: r.evidence ? `${r.error}\n\nEvidence: ${r.evidence}` : r.error, location: r.location, screenshot: r.screenshot, trace: r.trace,
    environment: from?.environment || parts[0].data.run.baseUrl, status: 'New' });
}
results.length = 0; results.push(...perCase.filter(r => !scope || scope.has(r.tcId)));
bugs.length = 0; bugs.push(...perCaseBugs.filter(b => !scope || !caseRow.has(b.tcId) || scope.has(b.tcId)));
// A case the parts' coverage shows as proven, but whose proving test could not be found above, keeps the parts' status as a row.
for (const c of cov.values()) {
  if (caseRow.has(c.tcId) || ['Not automated', 'Not run'].includes(c.status) || !catalog.has(c.tcId)) continue;
  const d = catalog.get(c.tcId)!;
  results.push({ tcId: c.tcId, title: d.title, portal: d.portal, moduleId: d.moduleId, moduleName: d.moduleName, feature: d.feature, priority: d.priority, type: d.type,
    docEnv: d.env, project: '(covered)', status: c.status as ResultRow['status'], durationMs: 0, retries: 0, failureKind: c.status === 'Failed' ? 'Error' : '',
    summary: c.status === 'Failed' ? 'the test that proves this case failed' : '', error: c.status === 'Failed' ? 'Proven by another case\'s test, which failed (see the report of its job).' : '',
    location: '', preconditions: d.preconditions, steps: d.steps, expected: d.expected });
  caseRow.set(c.tcId, results[results.length - 1]);
}
const hasResult = (id: string) => caseRow.has(id);
const missing: string[] = [], notAutomated: string[] = [], yearlyOnly: string[] = [], skippedOnPurpose: string[] = [];
const missingBugs: BugRow[] = [];
// Cases left out ON PURPOSE (owner decision 2026-12-22, to deliver the report fast): QA_SKIP_RULES lists the rules of this run
// (lockout, write, slow, p3, low). Such a case with no result is reported as "Skipped" with its reason, not as a miss.
const skipRules = new Set((process.env.QA_SKIP_RULES || '').split(',').map(x => x.trim()).filter(Boolean));
const readIds = (f: string, pick: (j: any) => string[]) => { try { return new Set(pick(JSON.parse(fs.readFileSync(path.resolve(process.cwd(), f), 'utf8')))); } catch { return new Set<string>(); } };
const slowIds = readIds('slow-cases.json', j => Object.keys(j.cases));
const lowIds = readIds('ci/low-severity.json', j => j.ids);
const scopeSkip = new Map(scopeCases.filter(c => c.skip).map(c => [c.id, c.skip as string]));
// Stripe cases (ci/stripe-live.json: the listed spec files + single cases), run only by the Payment workflow (qa-payment.yml).
const paymentIds = (() => {
  const out = new Set<string>();
  try {
    const st = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'ci/stripe-live.json'), 'utf8'));
    for (const sp of st.specs || []) { const f = path.join(testsDir, `${sp}.spec.ts`); if (fs.existsSync(f)) for (const m of stripComments(fs.readFileSync(f, 'utf8')).matchAll(TC)) out.add(m[0]); }
    for (const id of st.cases || []) out.add(id);
  } catch { /* no list: no payment rule */ }
  return out;
})();
function skipReason(id: string, depth = 0): string | null {
  if (scopeSkip.has(id)) return scopeSkip.get(id)!;
  const dirs = [...(dirsOf.get(id) || [])];
  const only = (set: string[]) => dirs.length > 0 && dirs.every(d => set.includes(d));
  if (skipRules.has('lockout') && only(['security'])) return 'lockout check (locks QA accounts ~15 min)';
  if (skipRules.has('write') && only(['org-write', 'weekly', 'security'])) return 'record-creating flow (not in this regression)';
  if (skipRules.has('audit') && only(['audit'])) return 'audit-report case (runs in its own workflow, qa-audit-gaps.yml)';
  if (skipRules.has('payment') && paymentIds.has(id)) return 'payment case (Stripe is live): Payment workflow, run by hand';
  if (skipRules.has('slow') && slowIds.has(id)) return 'slow case (over 30 s): QA slow cases workflow, run by hand';
  if (skipRules.has('p3') && loadCatalog().get(id)?.priority === 'P3') return 'P3 priority';
  if (skipRules.has('low') && lowIds.has(id)) return 'bug rated Low in the last report';
  if (depth < 3) for (const by of coversOf.get(id) || []) { const w = skipReason(by, depth + 1); if (w) return `proven by ${by}, which was skipped (${w})`; }
  return null;
}
for (const c of catalog.values()) {
  if (hasResult(c.id)) continue;
  // Slow-list ids were measured in a run, so they are automated even when their id is built at run time (AP-18 roles loop over src data).
  const why = automatedIds.has(c.id) || slowIds.has(c.id) || scopeSkip.has(c.id) ? skipReason(c.id) : null;
  if (why) {
    skippedOnPurpose.push(c.id);
    results.push({ tcId: c.id, title: c.title, portal: c.portal, moduleId: c.moduleId, moduleName: c.moduleName, feature: c.feature, priority: c.priority, type: c.type,
      docEnv: c.env, project: '(skipped)', status: 'Skipped', durationMs: 0, retries: 0, failureKind: '', summary: `Skipped on purpose: ${why}`, error: '',
      location: '', preconditions: c.preconditions, steps: c.steps, expected: c.expected, scope: `Skipped on purpose in this run: ${why}.` });
    continue;
  }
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
const completeness: Completeness = { catalog: catalog.size, executed: catalog.size - missing.length - notAutomated.length - yearlyOnly.length - skippedOnPurpose.length - notRechecked.filter(id => scope ? scope.has(id) : true).length,
  missing, notAutomated, yearlyOnly, skippedOnPurpose, notRechecked: notRechecked.filter(id => !scope || scope.has(id)),
  manual: notAutomated.map(id => { const c = catalog.get(id)!; return { tcId: id, title: c.title, portal: c.portal, priority: c.priority, type: c.type }; }) };
console.log(`Completeness: ${completeness.catalog} documented cases · ${completeness.executed} with a result · ${skippedOnPurpose.length} skipped on purpose · ${completeness.notRechecked!.length} not re-checked · ${missing.length} automated but missing · ${notAutomated.length} not automated · ${yearlyOnly.length} yearly-only`);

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
// Coverage and totals from the per-case rows: total = documented cases (run here + manual-only + yearly-only).
const finalRow = new Map(results.map(r => [r.tcId, r]));
const coverage: CoverageRow[] = [...catalog.values()].map(c => ({ tcId: c.id, portal: c.portal, module: `${c.moduleId} ${c.moduleName}`.trim(), title: c.title,
  priority: c.priority, type: c.type, docEnv: c.env, automated: finalRow.has(c.id), status: finalRow.get(c.id)?.status || 'Not automated' }));
const totals = totalsOf(results);
totals.manual = notAutomated.length;
totals.yearly = yearlyOnly.length;
totals.total += totals.manual + totals.yearly;
const data: ReportData = { run, totals, results, bugs, coverage, history: [], completeness };
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(data, null, 1));
void (async () => {
  await writeExcel(data, path.join(outDir, 'test-report.xlsx'));
  writeBugReports(data, outDir);
  writeDashboard(data, path.join(outDir, 'dashboard.html'));
  const t = data.totals;
  if (missing.length) { console.error(`::error::${missing.length} automated case(s) have no result in any job: ${missing.slice(0, 30).join(', ')}${missing.length > 30 ? ' …' : ''}`); process.exitCode = 1; }
  console.log(`Merged ${parts.length} report(s): ${t.total} documented cases · ${t.total - (t.manual || 0)} automated · ${t.passed} passed · ${t.failed} failed · ${t.flaky} flaky · ${t.skipped} skipped on purpose · ${t.notRun} not re-checked · ${t.yearly || 0} yearly (Dec 31) · ${t.manual || 0} manual-only · pass rate ${t.passRate}% · ${coveredIds.length} proven by another case's test`);
})();

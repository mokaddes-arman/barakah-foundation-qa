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
import { CoverageRow, ReportData, ResultRow, totalsOf } from './lib/model';

const [inputDir, outDir] = process.argv.slice(2);
if (!inputDir || !outDir) { console.error('usage: merge-reports <inputDir> <outDir> [expectedParts=regression,security,org-write]'); process.exit(2); }
const expected = (process.argv[4] || 'qa-reports,qa-security-reports,qa-weekly-reports').split(',');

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
const data: ReportData = { run, totals: totalsOf(results), results, bugs, coverage: [...cov.values()], history: [] };
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(data, null, 1));
void (async () => {
  await writeExcel(data, path.join(outDir, 'test-report.xlsx'));
  writeBugReports(data, outDir);
  writeDashboard(data, path.join(outDir, 'dashboard.html'));
  const t = data.totals;
  console.log(`Merged ${parts.length} report(s): ${t.total} tests · ${t.passed} passed · ${t.failed} failed · ${t.flaky} flaky · ${t.skipped} skipped · pass rate ${t.passRate}%`);
})();

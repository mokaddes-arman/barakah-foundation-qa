// Reads a Playwright JSON report and writes a markdown table (one row per test) to $GITHUB_STEP_SUMMARY and stdout:
// passes / failures over all repeats, the first failure message, or the skip reason. Usage: node flaky-summary.cjs <report.json> <title>
const fs = require('fs');
const [file, title = 'Flaky / skipped check'] = process.argv.slice(2);
const rep = JSON.parse(fs.readFileSync(file, 'utf8'));
const rows = new Map();
const walk = (suite, trail) => {
  const t = suite.title && !/\.spec\.ts$/.test(suite.title) ? [...trail, suite.title] : trail;
  for (const sp of suite.specs || []) for (const test of sp.tests || []) {
    if (test.projectName === 'setup') continue;
    const key = `${test.projectName} | ${sp.title}`;
    const r = rows.get(key) || { key, passed: 0, failed: 0, skipped: 0, runs: 0, firstError: '', skipReason: '', durations: [] };
    for (const res of test.results || []) {
      r.runs++; r.durations.push(res.duration);
      if (res.status === 'passed') r.passed++;
      else if (res.status === 'skipped') { r.skipped++; const a = (test.annotations || []).find(x => x.type === 'skip'); if (a && a.description) r.skipReason = a.description; }
      else { r.failed++; if (!r.firstError) r.firstError = ((res.error && res.error.message) || res.status).replace(/\u001b\[[0-9;]*m/g, '').split('\n').filter(Boolean).slice(0, 2).join(' / '); }
    }
    rows.set(key, r);
  }
  for (const s of suite.suites || []) walk(s, t);
};
for (const s of rep.suites || []) walk(s, []);
const verdict = r => r.skipped === r.runs ? 'SKIPPED' : r.failed === 0 ? 'stable' : r.passed === 0 ? 'ALWAYS FAILS' : 'FLAKY';
const esc = s => String(s).replace(/\|/g, '/').slice(0, 200);
const out = [`## ${title}`, '', '| Verdict | Test | Passed | Failed | Skipped | Why |', '|---|---|---|---|---|---|'];
for (const r of [...rows.values()].sort((a, b) => verdict(a).localeCompare(verdict(b)) || a.key.localeCompare(b.key)))
  out.push(`| ${verdict(r)} | ${esc(r.key)} | ${r.passed} | ${r.failed} | ${r.skipped} | ${esc(r.firstError || r.skipReason || '')} |`);
const text = out.join('\n') + '\n';
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n');

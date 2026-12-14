import fs from 'fs';
import path from 'path';
import { BugRow, CLASSIFICATIONS, CLASS_HELP, ReportData, severityFor } from './model';

const SEV_ORDER = { Critical: 0, High: 1, Medium: 2, Low: 3 } as const;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function sorted(bugs: BugRow[]): BugRow[] {
  return [...bugs].sort((a, b) =>
    (CLASSIFICATIONS.indexOf(a.classification) - CLASSIFICATIONS.indexOf(b.classification)) ||
    SEV_ORDER[a.severity] - SEV_ORDER[b.severity] || a.tcId.localeCompare(b.tcId));
}

function stepsList(steps: string): string[] {
  return steps.split('\n').map(s => s.replace(/^\d+\.\s*/, '').trim()).filter(Boolean);
}

/** Writes bug-report.md (ticket-ready text) and bug-report.html (self-contained, screenshots embedded). */
export function writeBugReports(data: ReportData, runDir: string) {
  const bugs = sorted(data.bugs);
  const count = (k: BugRow['severity']) => bugs.filter(b => b.severity === k).length;
  const byClass = CLASSIFICATIONS.map(c => [c, bugs.filter(b => b.classification === c).length] as const);
  const classLine = byClass.filter(([, n]) => n).map(([c, n]) => `${n} ${c.toLowerCase()}`).join(', ') || 'none';
  const flaky = data.results.filter(r => r.status === 'Flaky');

  /* ---------- Markdown ---------- */
  const md: string[] = [];
  md.push(`# Bug report: ${data.run.runId}`, '');
  md.push(`- **Environment:** ${data.run.baseUrl}`);
  md.push(`- **Run finished:** ${data.run.finishedAt.replace('T', ' ').slice(0, 19)} UTC · ${data.run.browser} · Playwright ${data.run.playwrightVersion}`);
  md.push(`- **Result:** ${data.totals.total} tests · ${data.totals.passed} passed · ${data.totals.failed} failed · ${data.totals.flaky} flaky · ${data.totals.skipped} skipped`);
  md.push(`- **Bugs:** ${bugs.length} (${classLine}) · Critical ${count('Critical')} · High ${count('High')} · Medium ${count('Medium')} · Low ${count('Low')}`, '');
  md.push('**Classification** (every bug has exactly one):', '', ...CLASSIFICATIONS.map(c => `- *${c}*: ${CLASS_HELP[c]}`), '');
  if (!bugs.length) md.push('_No failures in this run._', '');
  // Cases nobody automated are tested by hand: listed in the same table, Source = Manual (owner decision 2026-12-14).
  const manual = data.completeness?.manual || [];
  md.push('| Source | Bug ID | Severity | Classification | Portal | Title |', '|---|---|---|---|---|---|');
  for (const b of bugs) md.push(`| CI | ${b.bugId} | ${b.severity} | ${b.classification} | ${b.portal} | ${b.title.replace(/\|/g, '/')} |`);
  for (const c of manual) md.push(`| Manual | MANUAL-${c.tcId.replace(/^TC-/, '')} | ${severityFor(c.priority, c.type)} | Manual test required | ${c.portal} | ${c.tcId} ${c.title.replace(/\|/g, '/')} (no automation: test by hand) |`);
  md.push('');
  for (const b of bugs) {
    md.push(`## ${b.bugId}: ${b.title}`, '');
    md.push(`| Field | Value |`, `|---|---|`);
    md.push(`| Test case | ${b.tcId} |`, `| Severity / priority | ${b.severity} / ${b.priority} |`, `| Classification | ${b.classification}${b.triage ? ` (${b.triage})` : ''} |`);
    if (b.rootCause) md.push(`| Blocked by | ${b.rootCause} (fix that one first) |`);
    md.push(`| Portal / module | ${b.portal} / ${b.module} |`, `| Environment | ${b.environment} |`, `| Automated spec | \`${b.location}\` |`, `| Status | ${b.status} |`, '');
    if (b.preconditions) md.push(`**Preconditions:** ${b.preconditions}`, '');
    md.push('**Steps to reproduce**', '');
    stepsList(b.steps).forEach((s, i) => md.push(`${i + 1}. ${s}`));
    md.push('', `**Expected:** ${b.expected}`, '', '**Actual:**', '', '```text', b.actual.trim().slice(0, 4000), '```', '');
    if (b.screenshot) md.push(`**Evidence:** [screenshot](${b.screenshot})${b.trace ? ` · [trace](${b.trace}) (open with \`npx playwright show-trace\`)` : ''}`, '');
  }
  const cm = data.completeness;
  if (cm) {
    md.push('## Coverage: every documented case accounted for', '');
    md.push(`- **Documented cases:** ${cm.catalog} · **with a result:** ${cm.executed} · **automated but missing (filed as bugs):** ${cm.missing.length} · **not automated (manual only):** ${cm.notAutomated.length} · **yearly workflow only:** ${cm.yearlyOnly.length}`);
    if (cm.missing.length) md.push(`- **Missing results:** ${cm.missing.join(', ')}`);
    if (cm.notAutomated.length) md.push(`- **No automation yet (coverage gap):** ${cm.notAutomated.join(', ')}`);
    if (cm.yearlyOnly.length) md.push(`- **Run only by the yearly workflow (Dec 31 window):** ${cm.yearlyOnly.join(', ')}`);
    md.push('');
  }
  if (flaky.length) {
    md.push('## Flaky tests (passed on retry, not filed as bugs)', '');
    for (const f of flaky) md.push(`- ${f.tcId} ${f.title} (${f.location})`);
    md.push('');
  }
  fs.writeFileSync(path.join(runDir, 'bug-report.md'), md.join('\n'));

  /* ---------- HTML ---------- */
  const img = (rel?: string) => {
    if (!rel) return '';
    const p = path.join(runDir, rel);
    if (!fs.existsSync(p)) return '';
    return `<img alt="Screenshot for the failed test" src="data:image/png;base64,${fs.readFileSync(p).toString('base64')}">`;
  };
  const cards = bugs.map(b => `
  <article class="bug" id="${esc(b.bugId)}">
    <header><span class="sev ${b.severity.toLowerCase()}">${b.severity}</span><span class="cls" title="${esc(b.triage || '')}">${b.classification}</span><h2>${esc(b.bugId)}: ${esc(b.title)}</h2></header>
    <dl>
      <dt>Test case</dt><dd>${esc(b.tcId)} (${esc(b.priority)})</dd>
      ${b.rootCause ? `<dt>Blocked by</dt><dd><a href="#${esc(b.rootCause)}">${esc(b.rootCause)}</a> (fix that one first)</dd>` : ''}
      <dt>Portal / module</dt><dd>${esc(b.portal)} / ${esc(b.module)}</dd>
      <dt>Environment</dt><dd>${esc(b.environment)}</dd>
      <dt>Automated spec</dt><dd><code>${esc(b.location)}</code></dd>
      ${b.preconditions ? `<dt>Preconditions</dt><dd>${esc(b.preconditions)}</dd>` : ''}
    </dl>
    <h3>Steps to reproduce</h3><ol>${stepsList(b.steps).map(s => `<li>${esc(s)}</li>`).join('')}</ol>
    <h3>Expected</h3><p>${esc(b.expected)}</p>
    <h3>Actual</h3><pre>${esc(b.actual.trim().slice(0, 4000))}</pre>
    ${img(b.screenshot)}
  </article>`).join('\n');

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bug report · ${esc(data.run.runId)}</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#1d2433;--muted:#5b6475;--line:#e2e5ea;--crit:#8f1d14;--high:#b42318;--med:#b54708;--low:#475467;--accent:#1f3a4d}
@media (prefers-color-scheme:dark){:root{--bg:#12161c;--card:#1b2129;--ink:#e6e9ee;--muted:#a3acb9;--line:#2c343f;--crit:#ff8a80;--high:#f97066;--med:#fdb022;--low:#98a2b3;--accent:#9cc3dd}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.wrap{max-width:1040px;margin:0 auto;padding:28px 16px 64px}h1{font-size:26px;margin:0 0 4px}.sub{color:var(--muted);margin:0 0 20px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin:0 0 20px}.kpi{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px}
.kpi b{display:block;font-size:24px}.kpi span{color:var(--muted);font-size:13px}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden;margin-bottom:24px}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top;font-size:14px}td:first-child{white-space:nowrap}th{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
a{color:var(--accent)}.bug{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px 20px;margin:0 0 18px}
.bug h2{font-size:17px;margin:8px 0 6px}.bug h3{font-size:13px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin:16px 0 4px}
dl{display:grid;grid-template-columns:170px 1fr;gap:4px 12px;margin:8px 0}dt{color:var(--muted)}dd{margin:0}
pre{white-space:pre-wrap;word-break:break-word;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:10px;font-size:13px}
img{max-width:100%;border:1px solid var(--line);border-radius:8px;margin-top:12px}
.sev,.cls{display:inline-block;font-size:12px;font-weight:600;border-radius:999px;padding:2px 10px;margin-right:6px;border:1px solid currentColor}
.critical{color:var(--crit)}.high{color:var(--high)}.medium{color:var(--med)}.low{color:var(--low)}.cls{color:var(--muted)}
@media (max-width:640px){dl{grid-template-columns:1fr}}
@media print{body{background:#fff}.bug{break-inside:avoid}}
</style></head><body><div class="wrap">
<h1>Bug report</h1>
<p class="sub">${esc(data.run.runId)} · ${esc(data.run.baseUrl)} · finished ${esc(data.run.finishedAt.replace('T', ' ').slice(0, 19))} UTC</p>
<div class="kpis">
<div class="kpi"><b>${bugs.length}</b><span>Bugs in this run</span></div>
${byClass.map(([c, n]) => `<div class="kpi" title="${esc(CLASS_HELP[c])}"><b>${n}</b><span>${c}</span></div>`).join('\n')}
<div class="kpi"><b class="critical">${count('Critical')}</b><span>Critical</span></div>
<div class="kpi"><b class="high">${count('High')}</b><span>High</span></div>
<div class="kpi"><b class="medium">${count('Medium')}</b><span>Medium</span></div>
<div class="kpi"><b class="low">${count('Low')}</b><span>Low</span></div>
</div>
<ul class="sub">${CLASSIFICATIONS.map(c => `<li><b>${c}</b>: ${esc(CLASS_HELP[c])}</li>`).join('')}</ul>
<table><thead><tr><th>Source</th><th>Bug ID</th><th>Severity</th><th>Class</th><th>Portal</th><th>Title</th></tr></thead><tbody>
${bugs.map(b => `<tr><td>CI</td><td><a href="#${esc(b.bugId)}">${esc(b.bugId)}</a></td><td class="${b.severity.toLowerCase()}">${b.severity}</td><td>${b.classification}</td><td>${esc(b.portal)}</td><td>${esc(b.title)}</td></tr>`).join('') || '<tr><td colspan="5">No failures in this run.</td></tr>'}
${manual.map(c => `<tr><td>Manual</td><td>MANUAL-${esc(c.tcId.replace(/^TC-/, ''))}</td><td class="${severityFor(c.priority, c.type).toLowerCase()}">${severityFor(c.priority, c.type)}</td><td>Manual test required</td><td>${esc(c.portal)}</td><td>${esc(c.tcId)} ${esc(c.title)} (no automation: test by hand)</td></tr>`).join('')}
</tbody></table>
${cards}
${cm ? `<h2>Coverage: every documented case accounted for</h2><ul><li>Documented cases: ${cm.catalog} · with a result: ${cm.executed} · automated but missing (filed as bugs): ${cm.missing.length} · not automated (manual only): ${cm.notAutomated.length} · yearly workflow only: ${cm.yearlyOnly.length}</li>${cm.missing.length ? `<li>Missing results: ${esc(cm.missing.join(', '))}</li>` : ''}${cm.notAutomated.length ? `<li>No automation yet (coverage gap): ${esc(cm.notAutomated.join(', '))}</li>` : ''}${cm.yearlyOnly.length ? `<li>Run only by the yearly workflow: ${esc(cm.yearlyOnly.join(', '))}</li>` : ''}</ul>` : ''}
${flaky.length ? `<h2>Flaky tests (passed on retry, not filed)</h2><ul>${flaky.map(f => `<li>${esc(f.tcId)} ${esc(f.title)}</li>`).join('')}</ul>` : ''}
</div></body></html>`;
  fs.writeFileSync(path.join(runDir, 'bug-report.html'), html);
}

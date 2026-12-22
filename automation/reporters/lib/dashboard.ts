import fs from 'fs';
import { ReportData } from './model';

/** Self-contained dashboard (no CDN): KPIs, charts, failures, filterable results, bugs, coverage, trend. */
export function writeDashboard(data: ReportData, file: string): string {
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>QA Dashboard · ${data.run.runId}</title>
<style>
:root{--bg:#f4f6f8;--card:#ffffff;--ink:#17202b;--muted:#5a6573;--line:#e1e5ea;--soft:#eef1f4;--accent:#1f5f8b;
--pass:#1a7f4b;--fail:#c4320a;--flaky:#b7791f;--skip:#8a94a3;--crit:#8f1d14;--high:#c4320a;--med:#b7791f;--low:#5a6573}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#0f1419;--card:#171d24;--ink:#e7ebf0;--muted:#9aa5b3;--line:#27303a;--soft:#1e252e;--accent:#7fb6de;
--pass:#4cc38a;--fail:#ff7a59;--flaky:#f2b84b;--skip:#7d8794;--crit:#ff8a80;--high:#ff7a59;--med:#f2b84b;--low:#9aa5b3}}
:root[data-theme="dark"]{--bg:#0f1419;--card:#171d24;--ink:#e7ebf0;--muted:#9aa5b3;--line:#27303a;--soft:#1e252e;--accent:#7fb6de;
--pass:#4cc38a;--fail:#ff7a59;--flaky:#f2b84b;--skip:#7d8794;--crit:#ff8a80;--high:#ff7a59;--med:#f2b84b;--low:#9aa5b3}
*{box-sizing:border-box}html,body{margin:0}body{background:var(--bg);color:var(--ink);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.wrap{max-width:1280px;margin:0 auto;padding:20px 16px 60px}
.top{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end;justify-content:space-between;margin-bottom:16px}
h1{font-size:22px;margin:0}.meta{color:var(--muted);font-size:13px}
.verdict{font-weight:700;border-radius:999px;padding:4px 12px;font-size:13px;border:1px solid currentColor}
.links{display:flex;flex-wrap:wrap;gap:8px}.links a{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:6px 10px;color:var(--accent);text-decoration:none;font-weight:600;font-size:13px}
.links a:hover{border-color:var(--accent)}
.tabs{display:flex;gap:4px;border-bottom:1px solid var(--line);margin:8px 0 16px;overflow-x:auto}
.tabs button{background:none;border:0;border-bottom:2px solid transparent;padding:8px 12px;font:inherit;font-weight:600;color:var(--muted);cursor:pointer;white-space:nowrap}
.tabs button[aria-selected="true"]{color:var(--ink);border-bottom-color:var(--accent)}
.grid{display:grid;gap:12px}.kpis{grid-template-columns:repeat(auto-fit,minmax(140px,1fr))}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;min-width:0}
.kpi .v{font-size:28px;font-weight:700;line-height:1.1}.kpi .l{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.05em}
.two{grid-template-columns:minmax(260px,1fr) 2fr}.three{grid-template-columns:repeat(auto-fit,minmax(300px,1fr))}
@media (max-width:820px){.two{grid-template-columns:1fr}}
h2{font-size:14px;margin:0 0 10px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
.legend{display:flex;flex-wrap:wrap;gap:10px;font-size:12px;color:var(--muted);margin-top:8px}.legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}
.bars .row{display:grid;grid-template-columns:150px 1fr 70px;gap:8px;align-items:center;margin:6px 0;font-size:13px}
.bar{display:flex;height:14px;border-radius:4px;overflow:hidden;background:var(--soft)}.bar span{display:block;height:100%}
.num{text-align:right;color:var(--muted);font-variant-numeric:tabular-nums}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);position:sticky;top:0;background:var(--card)}
.tablewrap{overflow:auto;max-height:70vh;border:1px solid var(--line);border-radius:10px;background:var(--card)}
.pill{display:inline-block;border-radius:999px;padding:1px 9px;font-size:12px;font-weight:600;border:1px solid currentColor;white-space:nowrap}
.Passed{color:var(--pass)}.Failed{color:var(--fail)}.Flaky{color:var(--flaky)}.Skipped,.Not\\ run,.Not\\ automated{color:var(--skip)}
.Critical{color:var(--crit)}.High{color:var(--high)}.Medium{color:var(--med)}.Low{color:var(--low)}
.filters{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px}.filters select,.filters input{font:inherit;background:var(--card);color:var(--ink);border:1px solid var(--line);border-radius:8px;padding:6px 8px}
.filters input{flex:1;min-width:180px}
details summary{cursor:pointer;color:var(--accent)}pre{white-space:pre-wrap;word-break:break-word;font-size:12px;background:var(--soft);border-radius:8px;padding:8px;margin:6px 0 0}
.muted{color:var(--muted)}.empty{padding:24px;text-align:center;color:var(--muted)}
.notice{border-left:4px solid var(--fail);background:var(--card);padding:10px 14px;border-radius:8px;margin-bottom:12px}
.themebtn{background:var(--card);border:1px solid var(--line);color:var(--ink);border-radius:8px;padding:6px 10px;font:inherit;cursor:pointer}
@media (max-width:640px){.bars .row{grid-template-columns:100px 1fr 56px}}
</style></head>
<body><div class="wrap">
<div class="top">
  <div>
    <h1>Barakah QA dashboard</h1>
    <div class="meta" id="meta"></div>
  </div>
  <div class="links">
    <a href="test-report.xlsx">Excel report (.xlsx)</a>
    <a href="bug-report.html">Bug report</a>
    <a href="bug-report.md">Bug report (.md)</a>
    <a href="playwright-html/index.html">Playwright report &amp; traces</a>
    <button class="themebtn" id="theme" type="button" aria-label="Toggle dark mode">Theme</button>
  </div>
</div>
<div id="setup"></div>
<div class="tabs" role="tablist">
  <button role="tab" aria-selected="true" data-tab="overview">Overview</button>
  <button role="tab" aria-selected="false" data-tab="results">Results</button>
  <button role="tab" aria-selected="false" data-tab="bugs">Bugs</button>
  <button role="tab" aria-selected="false" data-tab="coverage">Coverage</button>
</div>

<section data-panel="overview">
  <div class="grid kpis" id="kpis"></div>
  <div class="grid two" style="margin-top:12px">
    <div class="card"><h2>Status split</h2><div id="donut"></div><div class="legend" id="legend"></div></div>
    <div class="card"><h2>By portal</h2><div class="bars" id="byPortal"></div></div>
  </div>
  <div class="grid three" style="margin-top:12px">
    <div class="card"><h2>By priority</h2><div class="bars" id="byPriority"></div></div>
    <div class="card"><h2>By test type</h2><div class="bars" id="byType"></div></div>
    <div class="card"><h2>Pass rate trend (last runs)</h2><div id="trend"></div></div>
  </div>
  <div class="card" style="margin-top:12px"><h2>Failures in this run</h2><div id="failures"></div></div>
</section>

<section data-panel="results" hidden>
  <div class="filters">
    <input id="q" type="search" placeholder="Search TC ID, title, error…" aria-label="Search results">
    <select id="fStatus" aria-label="Filter by status"><option value="">All statuses</option></select>
    <select id="fPortal" aria-label="Filter by portal"><option value="">All portals</option></select>
    <select id="fPriority" aria-label="Filter by priority"><option value="">All priorities</option></select>
    <select id="fType" aria-label="Filter by type"><option value="">All types</option></select>
  </div>
  <div class="muted" id="count" style="margin-bottom:6px"></div>
  <div class="tablewrap"><table><thead><tr><th>TC ID</th><th>Title</th><th>Portal</th><th>Priority</th><th>Type</th><th>Status</th><th>Time</th></tr></thead><tbody id="rows"></tbody></table></div>
</section>

<section data-panel="bugs" hidden><div id="bugs"></div></section>
<section data-panel="coverage" hidden>
  <div class="card"><h2>Automation coverage of documented test cases</h2><div class="bars" id="cov"></div><div class="legend"><span><i style="background:var(--pass)"></i>Automated, passing</span><span><i style="background:var(--fail)"></i>Automated, failing</span><span><i style="background:var(--skip)"></i>Automated, skipped</span><span><i style="background:var(--soft);border:1px solid var(--line)"></i>Not automated (manual)</span></div></div>
</section>
</div>

<script id="data" type="application/json">${json}</script>
<script>
(function(){
const D = JSON.parse(document.getElementById('data').textContent);
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const COLORS = {Passed:'var(--pass)', Failed:'var(--fail)', Flaky:'var(--flaky)', Skipped:'var(--skip)', 'Not run':'var(--skip)'};
const T = D.totals, R = D.run;
const fmtDur = ms => ms >= 60000 ? Math.floor(ms/60000)+'m '+Math.round(ms%60000/1000)+'s' : (ms/1000).toFixed(1)+'s';
const verdict = T.failed ? '<span class="verdict Failed">FAILED</span>' : '<span class="verdict Passed">PASSED</span>';
$('meta').innerHTML = verdict + ' &nbsp;' + esc(R.runId) + ' · ' + esc(R.baseUrl) + ' · ' + new Date(R.finishedAt).toLocaleString() + ' · ' + fmtDur(R.durationMs) + ' · ' + esc(R.browser) + ' · Playwright ' + esc(R.playwrightVersion);
if (R.setupErrors && R.setupErrors.length) $('setup').innerHTML = '<div class="notice"><b>Setup problem:</b> ' + R.setupErrors.map(esc).join('<br>') + '<br><span class="muted">Signed-in tests that depend on it are shown as skipped.</span></div>';

const kpi = (v, l, cls) => '<div class="card kpi"><div class="v ' + (cls||'') + '">' + v + '</div><div class="l">' + l + '</div></div>';
const cov = D.coverage, autoN = cov.filter(c => c.automated).length;
$('kpis').innerHTML = (T.manual === undefined ? kpi(T.total,'Tests run') : kpi(T.total,'Documented cases') + kpi(T.total - T.manual,'Automated') + kpi(T.total - T.manual - (T.yearly||0),'Run (with a result)') + (T.yearly ? kpi(T.yearly,'Yearly (Dec 31)') : '') + kpi(T.manual,'Manual-only')) + kpi(T.passed,'Passed','Passed') + kpi(T.failed,'Failed','Failed') + kpi(T.flaky,'Flaky','Flaky')
  + kpi(T.skipped + T.notRun,'Skipped','Skipped') + kpi(T.passRate + '%','Pass rate') + kpi(D.bugs.length,'Bugs raised','Failed')
  + kpi(Math.round(autoN/Math.max(1,cov.length)*100) + '%','Automated of ' + cov.length + ' documented');

// Donut
(function(){
  const parts = [['Passed',T.passed],['Failed',T.failed],['Flaky',T.flaky],['Skipped',T.skipped+T.notRun]].filter(p => p[1] > 0);
  const total = parts.reduce((s,p) => s+p[1], 0) || 1; let a = -Math.PI/2; const r = 70, cx = 90, cy = 90; let svg = '';
  if (parts.length === 1) svg = '<circle cx="90" cy="90" r="70" fill="none" stroke="'+COLORS[parts[0][0]]+'" stroke-width="26"/>';
  else parts.forEach(p => { const b = a + p[1]/total*2*Math.PI; const l = (b-a) > Math.PI ? 1 : 0;
    svg += '<path d="M'+(cx+r*Math.cos(a))+' '+(cy+r*Math.sin(a))+' A'+r+' '+r+' 0 '+l+' 1 '+(cx+r*Math.cos(b))+' '+(cy+r*Math.sin(b))+'" fill="none" stroke="'+COLORS[p[0]]+'" stroke-width="26"><title>'+p[0]+': '+p[1]+'</title></path>'; a = b; });
  $('donut').innerHTML = '<svg viewBox="0 0 180 180" width="180" height="180" role="img" aria-label="Passed '+T.passed+', failed '+T.failed+', flaky '+T.flaky+', skipped '+(T.skipped+T.notRun)+'">'+svg
    + '<text x="90" y="88" text-anchor="middle" font-size="26" font-weight="700" fill="currentColor">'+T.passRate+'%</text><text x="90" y="108" text-anchor="middle" font-size="11" fill="currentColor" opacity=".7">pass rate</text></svg>';
  $('legend').innerHTML = [['Passed',T.passed],['Failed',T.failed],['Flaky',T.flaky],['Skipped',T.skipped+T.notRun]].map(p => '<span><i style="background:'+COLORS[p[0]]+'"></i>'+p[0]+' '+p[1]+'</span>').join('');
})();

function group(key){ const m = {}; D.results.forEach(r => { const k = r[key] || '—'; (m[k] = m[k] || {Passed:0,Failed:0,Flaky:0,Skipped:0,'Not run':0,n:0}); m[k][r.status]++; m[k].n++; }); return m; }
function bars(el, key){
  const g = group(key); const keys = Object.keys(g).sort();
  $(el).innerHTML = keys.map(k => { const x = g[k];
    const seg = ['Passed','Flaky','Failed','Skipped','Not run'].map(s => x[s] ? '<span style="width:'+(x[s]/x.n*100)+'%;background:'+COLORS[s]+'" title="'+s+': '+x[s]+'"></span>' : '').join('');
    return '<div class="row"><div>'+esc(k)+'</div><div class="bar" role="img" aria-label="'+esc(k)+': '+x.Passed+' passed, '+x.Failed+' failed">'+seg+'</div><div class="num">'+(x.Passed+x.Flaky)+'/'+x.n+'</div></div>'; }).join('') || '<div class="empty">No data</div>';
}
bars('byPortal','portal'); bars('byPriority','priority'); bars('byType','type');

// Trend
(function(){
  const h = D.history; if (h.length < 2) { $('trend').innerHTML = '<div class="empty">Trend appears after the second run.</div>'; return; }
  const W = 320, H = 120, P = 18; const xs = i => P + i*(W-2*P)/(h.length-1); const ys = v => H-P - v/100*(H-2*P);
  const pts = h.map((x,i) => xs(i)+','+ys(x.totals.passRate)).join(' ');
  $('trend').innerHTML = '<svg viewBox="0 0 '+W+' '+H+'" width="100%" role="img" aria-label="Pass rate over the last '+h.length+' runs"><polyline points="'+pts+'" fill="none" stroke="var(--accent)" stroke-width="2"/>'
    + h.map((x,i) => '<circle cx="'+xs(i)+'" cy="'+ys(x.totals.passRate)+'" r="3.5" fill="var(--accent)"><title>'+x.runId+': '+x.totals.passRate+'% ('+x.totals.failed+' failed)</title></circle>').join('')
    + '<text x="'+P+'" y="12" font-size="10" fill="currentColor" opacity=".6">100%</text><text x="'+P+'" y="'+(H-4)+'" font-size="10" fill="currentColor" opacity=".6">0%</text></svg>';
})();

// Failures
const fails = D.results.filter(r => r.status === 'Failed');
$('failures').innerHTML = fails.length ? '<div class="tablewrap" style="max-height:none"><table><thead><tr><th>TC ID</th><th>Title</th><th>Priority</th><th>Kind</th><th>Error</th></tr></thead><tbody>'
  + fails.map(r => '<tr><td>'+esc(r.tcId)+'</td><td>'+esc(r.title)+'<div class="muted">'+esc(r.portal)+'</div></td><td>'+esc(r.priority)+'</td><td>'+esc(r.failureKind)+'</td><td><details><summary>'+esc(r.summary || 'failed')+'</summary><pre>'+esc(r.error.slice(0,3000))+'</pre>'+(r.screenshot ? '<a href="'+esc(r.screenshot)+'">Screenshot</a>' : '')+'</details></td></tr>').join('')
  + '</tbody></table></div>' : '<div class="empty">No failures. 🎉</div>';

// Results table + filters
const uniq = k => [...new Set(D.results.map(r => r[k]).filter(Boolean))].sort();
[['fStatus','status'],['fPortal','portal'],['fPriority','priority'],['fType','type']].forEach(([id,k]) => uniq(k).forEach(v => { const o = document.createElement('option'); o.value = v; o.textContent = v; $(id).appendChild(o); }));
function renderRows(){
  const q = $('q').value.toLowerCase(), fs = $('fStatus').value, fp = $('fPortal').value, fr = $('fPriority').value, ft = $('fType').value;
  const rows = D.results.filter(r => (!fs || r.status === fs) && (!fp || r.portal === fp) && (!fr || r.priority === fr) && (!ft || r.type === ft)
    && (!q || (r.tcId + ' ' + r.title + ' ' + r.error + ' ' + r.moduleName).toLowerCase().includes(q)));
  $('count').textContent = rows.length + ' of ' + D.results.length + ' tests';
  $('rows').innerHTML = rows.map(r => '<tr><td>'+esc(r.tcId)+'</td><td>'+esc(r.title)
    + (r.scope ? '<div class="muted">Scope: '+esc(r.scope)+'</div>' : '') + (r.evidence ? '<div class="muted">Evidence: '+esc(r.evidence)+'</div>' : '') + (r.skipReason ? '<div class="muted">'+esc(r.skipReason)+'</div>' : '')
    + (r.error ? '<details><summary>'+esc(r.summary || 'Error')+'</summary><pre>'+esc(r.error.slice(0,3000))+'</pre>'+(r.screenshot ? '<a href="'+esc(r.screenshot)+'">Screenshot</a>' : '')+'</details>' : '')
    + '</td><td>'+esc(r.portal)+'</td><td>'+esc(r.priority)+'</td><td>'+esc(r.type)+'</td><td><span class="pill '+esc(r.status)+'">'+esc(r.status)+'</span>'+(r.retries ? '<div class="muted">'+r.retries+' retry</div>' : '')+'</td><td class="num">'+(r.durationMs/1000).toFixed(1)+'s</td></tr>').join('')
    || '<tr><td colspan="7" class="empty">No tests match.</td></tr>';
}
['q','fStatus','fPortal','fPriority','fType'].forEach(id => $(id).addEventListener('input', renderRows)); renderRows();

// Bugs
$('bugs').innerHTML = D.bugs.length ? '<div class="tablewrap" style="max-height:none"><table><thead><tr><th>Bug ID</th><th>Severity</th><th>Class</th><th>Portal</th><th>Title</th></tr></thead><tbody>'
  + D.bugs.map(b => '<tr><td><a href="bug-report.html#'+esc(b.bugId)+'">'+esc(b.bugId)+'</a></td><td><span class="pill '+b.severity+'">'+b.severity+'</span></td><td>'+esc(b.classification)+'</td><td>'+esc(b.portal)+'</td><td>'+esc(b.title)+'</td></tr>').join('')
  + '</tbody></table></div><p class="muted">Full details with steps, expected/actual and screenshots: <a href="bug-report.html">bug-report.html</a>. Also in the <b>Bugs</b> sheet of test-report.xlsx.</p>'
  : '<div class="card empty">No bugs raised in this run.</div>';

// Coverage
(function(){
  const m = {}; cov.forEach(c => { const x = (m[c.portal] = m[c.portal] || {n:0, pass:0, fail:0, skip:0, manual:0}); x.n++;
    if (!c.automated) x.manual++; else if (c.status === 'Failed') x.fail++; else if (c.status === 'Passed' || c.status === 'Flaky') x.pass++; else x.skip++; });
  $('cov').innerHTML = Object.keys(m).sort().map(k => { const x = m[k]; const w = v => (v/x.n*100)+'%';
    return '<div class="row"><div>'+esc(k)+'</div><div class="bar" role="img" aria-label="'+esc(k)+': '+(x.n-x.manual)+' of '+x.n+' automated"><span style="width:'+w(x.pass)+';background:var(--pass)"></span><span style="width:'+w(x.fail)+';background:var(--fail)"></span><span style="width:'+w(x.skip)+';background:var(--skip)"></span></div><div class="num">'+(x.n-x.manual)+'/'+x.n+'</div></div>'; }).join('');
})();

// Tabs
document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('.tabs button').forEach(x => x.setAttribute('aria-selected', String(x === b)));
  document.querySelectorAll('[data-panel]').forEach(p => p.hidden = p.getAttribute('data-panel') !== b.dataset.tab);
}));
// Theme toggle
$('theme').addEventListener('click', () => { const r = document.documentElement; const dark = r.dataset.theme ? r.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; r.dataset.theme = dark ? 'light' : 'dark'; });
})();
</script>
</body></html>`;
  fs.writeFileSync(file, html);
  return file;
}

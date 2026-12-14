#!/usr/bin/env node
/**
 * Emails the merged bug report (main-push.yml "bug report" job; owner request 2026-12-14). Recipients come from BUG_REPORT_TO
 * (comma-separated). SMTP settings come from the repository secrets SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS,
 * SMTP_FROM (mirrors of the same keys in the local .env). Nothing secret is printed.
 *
 *   node scripts/send-bug-report.cjs <reportDir> [--dry]      <reportDir> = output of `npm run report:merge` (results.json, bug-report.*)
 *
 * Owner decision 2026-12-14: the mail carries a BUGS-ONLY report (bug-report.html with the screenshots removed). The full report
 * embeds every screenshot (about 26 MB for 140), too big for mail; screenshots stay in each job's report and the CI run's merged report.
 * Exit code: 0 sent (or --dry), 1 SMTP/config error. The caller runs this with continue-on-error so a mail problem never hides results.
 */
const fs = require('fs');
const path = require('path');

const dir = process.argv[2];
const dry = process.argv.includes('--dry');
if (!dir || !fs.existsSync(path.join(dir, 'results.json'))) { console.error(`usage: send-bug-report <reportDir> [--dry]  (no results.json in ${dir})`); process.exit(1); }

const env = (k, d = '') => (process.env[k] ?? d).toString().trim().replace(/^(['"])(.*)\1$/, '$2');
const to = env('BUG_REPORT_TO').split(/[,;\s]+/).filter(Boolean);
const smtp = { host: env('SMTP_HOST'), port: Number(env('SMTP_PORT', '587')), secure: /^(1|true|yes|ssl)$/i.test(env('SMTP_SECURE')), user: env('SMTP_USER'), pass: env('SMTP_PASS') };
const from = env('SMTP_FROM') || smtp.user;
const missing = [!to.length && 'BUG_REPORT_TO', !smtp.host && 'SMTP_HOST', !smtp.user && 'SMTP_USER', !smtp.pass && 'SMTP_PASS'].filter(Boolean);
if (missing.length && !dry) { console.error(`::error::Bug report not emailed: missing ${missing.join(', ')}`); process.exit(1); }

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const data = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'));
const t = data.totals;
const classes = ['Product defect', 'Blocked by another failure', 'Precondition not met', 'Test automation issue', 'Environment issue'];
const byClass = classes.map(c => [c, data.bugs.filter(b => b.classification === c).length]).filter(([, n]) => n);
const sev = ['Critical', 'High', 'Medium', 'Low'].map(s => [s, data.bugs.filter(b => b.severity === s).length]);
const runUrl = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL || 'https://github.com'}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : '';
const cm = data.completeness;
const subject = `Barakah QA bug report ${new Date(data.run.finishedAt).toISOString().slice(0, 10)}: ${data.bugs.length} bugs (${byClass.find(([c]) => c === 'Product defect')?.[1] || 0} product defects), ${t.passed}/${t.total} passed`;

/**
 * Bugs-only copy of bug-report.html for the mail (owner decision 2026-12-14): every screenshot is removed, so the mail stays small
 * whatever the number of bugs. The screenshots stay in each job's report and in the merged report of the CI run.
 */
function bugsOnlyHtml() {
  const src = path.join(dir, 'bug-report.html');
  if (!fs.existsSync(src)) return null;
  return fs.readFileSync(src, 'utf8')
    .replace(/<img alt="Screenshot[^>]*>/g, '<p class="sub"><em>Screenshot: see the full report of the CI run.</em></p>');
}

(async () => {
  const html = bugsOnlyHtml();
  const top = [...data.bugs].filter(b => b.classification === 'Product defect')
    .sort((a, b) => ['Critical', 'High', 'Medium', 'Low'].indexOf(a.severity) - ['Critical', 'High', 'Medium', 'Low'].indexOf(b.severity)).slice(0, 25);
  const body = `<!doctype html><html><body style="font:14px/1.5 system-ui,Segoe UI,Arial,sans-serif;color:#1d2433;max-width:820px">
<h2 style="margin:0 0 6px">Barakah Foundation QA: bug report</h2>
<p style="margin:0 0 14px;color:#5b6475">${esc(data.run.baseUrl)} · run finished ${esc(data.run.finishedAt.replace('T', ' ').slice(0, 16))} UTC${runUrl ? ` · <a href="${esc(runUrl)}">CI run</a>` : ''}</p>
<table cellpadding="6" style="border-collapse:collapse;border:1px solid #e2e5ea;margin-bottom:14px">
<tr style="background:#f6f7f9"><th align="left">Tests</th><th align="left">Passed</th><th align="left">Failed</th><th align="left">Pass rate</th><th align="left">Bugs</th></tr>
<tr><td>${t.total}</td><td>${t.passed}</td><td>${t.failed}</td><td>${t.passRate}%</td><td>${data.bugs.length}</td></tr></table>
<p><b>Bugs by class:</b> ${byClass.map(([c, n]) => `${esc(c)} ${n}`).join(' · ')}<br><b>By severity:</b> ${sev.map(([s, n]) => `${s} ${n}`).join(' · ')}</p>
${cm ? `<p><b>Coverage:</b> ${cm.catalog} documented cases · ${cm.executed} with a result · ${cm.notAutomated.length} manual-only · ${cm.missing.length} automated but missing</p>` : ''}
<h3 style="margin:18px 0 6px">Highest-severity product defects</h3>
<table cellpadding="5" style="border-collapse:collapse;border:1px solid #e2e5ea;font-size:13px">
<tr style="background:#f6f7f9"><th align="left">Bug</th><th align="left">Severity</th><th align="left">Portal</th><th align="left">Title</th></tr>
${top.map(b => `<tr><td style="white-space:nowrap">${esc(b.bugId)}</td><td>${esc(b.severity)}</td><td>${esc(b.portal)}</td><td>${esc(b.title)}</td></tr>`).join('') || '<tr><td colspan="4">None in this run.</td></tr>'}
</table>
<p>The attached <b>bug-report.html</b> lists every bug with steps, expected and actual results (bugs only; screenshots are in the full report of the CI run${runUrl ? `: <a href="${esc(runUrl)}">open the run</a>` : ''}).
Classes: <i>Product defect</i> = the site broke a documented expectation; <i>Blocked by another failure</i> = needs the root bug named in it fixed first;
<i>Precondition not met</i> = staging lacks the data or feature the case needs; <i>Test automation issue</i> = the test must be updated; <i>Environment issue</i> = network or third party, re-run.</p>
<p style="color:#5b6475;font-size:12px">Sent automatically by the QA workflow after every push to main.</p></body></html>`;
  const text = `Barakah Foundation QA bug report\n${data.run.baseUrl}, finished ${data.run.finishedAt}\nTests ${t.total}, passed ${t.passed}, failed ${t.failed}, pass rate ${t.passRate}%\nBugs ${data.bugs.length}: ${byClass.map(([c, n]) => `${c} ${n}`).join(', ')}\n${runUrl ? `CI run: ${runUrl}\n` : ''}Details: attached bug-report.html (bugs only; screenshots are in the CI run's full report).`;

  const attachments = [];
  if (html) attachments.push({ filename: 'bug-report.html', content: html, contentType: 'text/html; charset=utf-8' });
  const size = attachments.reduce((s, a) => s + (a.content ? Buffer.byteLength(a.content) : fs.statSync(a.path).size), 0) / 1048576;
  console.log(`Bug report mail: ${data.bugs.length} bugs, ${attachments.length} attachment(s), ${size.toFixed(1)} MB, ${to.length} recipient(s)`);
  if (dry) {
    const out = path.join(dir, 'mail-preview'); fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'body.html'), body); if (html) fs.writeFileSync(path.join(out, 'bug-report.html'), html);
    console.log(`Dry run: nothing sent; preview in ${out} (subject: ${subject})`);
    return;
  }
  const nodemailer = require('nodemailer');
  const tx = nodemailer.createTransport({ host: smtp.host, port: smtp.port, secure: smtp.secure, auth: { user: smtp.user, pass: smtp.pass }, requireTLS: !smtp.secure });
  const info = await tx.sendMail({ from, to, subject, text, html: body, attachments });
  console.log(`Sent: ${info.accepted?.length || 0} accepted, ${info.rejected?.length || 0} rejected (message ${info.messageId})`);
  if (!info.accepted?.length) process.exit(1);
})().catch(e => { console.error(`::error::Bug report not emailed: ${String(e.message || e).split('\n')[0]}`); process.exit(1); });

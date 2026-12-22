import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import type { FullConfig, FullResult, Reporter, Suite, TestCase } from '@playwright/test/reporter';
import { loadCatalog, TC_ID_RE } from '../src/utils/catalog';
import { secretValues } from '../src/config/env';
import { REPORTS_DIR } from '../src/config/paths';
import { BugRow, CoverageRow, ReportData, ResultRow, RunInfo, Status, classify, rootCauseOf, severityFor, summarizeError, totalsOf } from './lib/model';
import { writeExcel } from './lib/excel';
import { writeBugReports } from './lib/bugs';
import { writeDashboard } from './lib/dashboard';

const ANSI = /\u001b\[[0-9;]*m/g;

/**
 * Builds the QA deliverables at the end of every run:
 *   dashboard.html (opened automatically), test-report.xlsx, bug-report.md / bug-report.html, results.json
 * Result per test = its final outcome (retries considered): passed, failed, flaky (passed on retry) or skipped.
 */
export default class QaReporter implements Reporter {
  private config!: FullConfig;
  private suite!: Suite;
  private started = new Date();
  private runDir: string;

  constructor(opts: { runDir?: string } = {}) {
    this.runDir = opts.runDir || path.join(REPORTS_DIR, process.env.QA_RUN_ID || `run-${Date.now()}`);
  }

  printsToStdio() { return false; }

  onBegin(config: FullConfig, suite: Suite) {
    this.config = config;
    this.suite = suite;
    this.started = new Date();
  }

  async onEnd(result: FullResult) {
    // `playwright test --list` (or a run interrupted before any test started) has no results: write nothing.
    if (!this.suite.allTests().some(t => t.results.length)) return;
    fs.mkdirSync(path.join(this.runDir, 'evidence'), { recursive: true });
    const catalog = loadCatalog();
    const secrets = secretValues();
    const scrub = (s: string) => secrets.reduce((acc, v) => acc.split(v).join('***'), s.replace(ANSI, ''));
    const rel = (p?: string) => (p ? path.relative(this.runDir, p).split(path.sep).join('/') : undefined);

    const results: ResultRow[] = [];
    const coveredBy = new Map<string, Status>();
    const setupErrors: string[] = [];
    let skippedAsFailed = 0;

    // Setup / provision first, so a test that never ran can name the setup step that blocked it.
    for (const test of this.suite.allTests()) {
      const project = test.parent.project()?.name || '';
      const last = test.results[test.results.length - 1];
      if ((project === 'setup' || project === 'provision') && last && last.status !== 'passed' && last.status !== 'skipped') {
        setupErrors.push(`${test.title}: ${scrub((last.error?.message || last.status).split('\n')[0])}`);
      }
    }
    for (const test of this.suite.allTests()) {
      const project = test.parent.project()?.name || '';
      const last = test.results[test.results.length - 1];
      if (project === 'setup' || project === 'provision') continue;
      const tcId = (test.annotations.find(a => a.type === 'tc')?.description) || test.title.match(TC_ID_RE)?.[0] || '';
      const covers = test.annotations.filter(a => a.type === 'covers').map(a => a.description || '');
      const doc = catalog.get(tcId);
      const outcome = test.outcome();
      let status: Status;
      // Owner rule 2026-12-14: nothing may silently not run. A test with no result at all (its setup/provision dependency
      // failed, or the run stopped before it) is a failure with the reason.
      if (!last) { status = 'Failed'; skippedAsFailed++; }
      else if (outcome === 'skipped') { status = 'Failed'; skippedAsFailed++; } // owner rule 2026-12-14: no skips; an unconfirmed case is a failure
      else if (outcome === 'flaky') status = 'Flaky';
      else if (outcome === 'unexpected') status = 'Failed';
      else status = 'Passed';

      const skipNote0 = test.annotations.find(a => a.type === 'skip' || a.type === 'fixme')?.description || (last?.annotations || []).find(a => a.type === 'skip')?.description;
      const failed = test.results.find(r => r.status === 'failed' || r.status === 'timedOut') && status === 'Failed' && outcome !== 'skipped' ? last : undefined;
      const message = !last ? scrub(`Not run (counts as failed): ${setupErrors.length ? `Blocked: setup failed (${setupErrors[0].slice(0, 300)})` : 'Blocked: its setup/provision dependency failed or the run stopped before it'}`)
        : outcome === 'skipped' && status === 'Failed' ? scrub(`Case not confirmed (it was skipped, which counts as a failure): ${skipNote0 || 'no reason given'}`)
        : failed ? scrub([failed.error?.message, ...(failed.errors || []).slice(1).map(e => e.message)].filter(Boolean).join('\n')) : '';
      let screenshot: string | undefined;
      let trace: string | undefined;
      if (failed) {
        const shot = failed.attachments.find(a => a.name === 'screenshot' && a.path);
        if (shot?.path && fs.existsSync(shot.path)) {
          const dest = path.join(this.runDir, 'evidence', `${tcId || 'test'}-${test.id.slice(0, 6)}.png`);
          fs.copyFileSync(shot.path, dest);
          screenshot = rel(dest);
        }
        const tr = failed.attachments.find(a => a.name === 'trace' && a.path);
        trace = rel(tr?.path);
      } else if (process.env.QA_SCREENSHOTS === '1' && last) {
        // Screenshot-only reports (CI portal workflows): keep the end-of-test screenshot of passed / flaky / skipped tests too.
        const shot = last.attachments.find(a => a.name === 'screenshot' && a.path);
        if (shot?.path && fs.existsSync(shot.path)) {
          fs.copyFileSync(shot.path, path.join(this.runDir, 'evidence', `${tcId || 'test'}-${test.id.slice(0, 6)}-${status.toLowerCase()}.png`));
        }
      }
      const skipNote = test.annotations.find(a => a.type === 'skip' || a.type === 'fixme')?.description;
      for (const id of covers) if (!coveredBy.has(id) || status === 'Failed') coveredBy.set(id, status);
      results.push({
        tcId: tcId || '(no TC id)',
        title: doc?.title || test.title.replace(TC_ID_RE, '').trim(),
        portal: doc?.portal || project,
        moduleId: doc?.moduleId || '',
        moduleName: doc?.moduleName || '',
        feature: doc?.feature || '',
        priority: doc?.priority || '',
        type: doc?.type || '',
        docEnv: doc?.env || '',
        project,
        status,
        durationMs: test.results.reduce((s, r) => s + r.duration, 0),
        retries: Math.max(0, test.results.length - 1),
        failureKind: failed ? kindOf(message, failed.status) : (outcome === 'skipped' || !last) ? kindOf('', 'skipped') : '',
        summary: summarizeError(message),
        error: message,
        location: `${path.relative(this.config.rootDir, test.location.file).split(path.sep).join('/')}:${test.location.line}`,
        screenshot, trace,
        preconditions: doc?.preconditions || '', steps: doc?.steps || '', expected: doc?.expected || '',
        scope: test.annotations.find(a => a.type === 'scope')?.description,
        evidence: [...test.annotations, ...(last?.annotations || [])]
          .filter(a => a.type === 'evidence' && a.description).map(a => scrub(a.description!))
          .filter((v, i, all) => all.indexOf(v) === i).join(' · ') || undefined,
        covers: covers.length ? covers : undefined,
        skipReason: (outcome as string) === 'skipped' ? skipNote || (last?.status === 'skipped' && setupErrors.length ? 'Blocked: authentication setup failed' : undefined) : undefined,
      });
    }
    results.sort((a, b) => a.tcId.localeCompare(b.tcId));

    const finished = new Date();
    const firstProject = this.config.projects.find(p => p.name !== 'setup');
    const run: RunInfo = {
      runId: process.env.QA_RUN_ID || path.basename(this.runDir),
      startedAt: this.started.toISOString(),
      finishedAt: finished.toISOString(),
      durationMs: finished.getTime() - this.started.getTime(),
      baseUrl: String(firstProject?.use?.baseURL || ''),
      browser: `Chromium (${firstProject?.use?.viewport?.width || 1280}×${firstProject?.use?.viewport?.height || 720} desktop)`,
      playwrightVersion: this.config.version,
      workers: this.config.workers,
      host: `${os.type()} ${os.release()}`,
      overall: result.status,
      setupErrors,
    };

    const bugs: BugRow[] = results.filter(r => r.status === 'Failed').map(r => ({
      bugId: `BUG-${r.tcId.replace(/^TC-/, '')}`,
      tcId: r.tcId,
      title: `${r.title}: ${r.summary || 'failed'}`.slice(0, 200),
      severity: severityFor(r.priority, r.type),
      priority: r.priority,
      portal: r.portal,
      module: `${r.moduleId} ${r.moduleName}`.trim(),
      ...(() => { const c = classify(r); return { classification: c.classification, triage: c.triage, rootCause: c.classification === 'Blocked by another failure' ? rootCauseOf(r, results) : undefined }; })(),
      preconditions: r.preconditions,
      steps: r.steps,
      expected: r.expected,
      actual: r.evidence ? `${r.error}\n\nEvidence: ${r.evidence}` : r.error,
      screenshot: r.screenshot,
      trace: r.trace,
      location: r.location,
      environment: `${run.baseUrl} · ${run.browser} · Playwright ${run.playwrightVersion} · ${run.finishedAt.slice(0, 16).replace('T', ' ')} UTC`,
      status: 'New',
    }));
    for (const e of setupErrors) {
      bugs.unshift({
        bugId: 'BUG-SETUP', tcId: '(setup)', title: `Authentication setup failed: ${e}`.slice(0, 180), severity: 'Critical',
        priority: 'P1', portal: 'All signed-in portals', module: 'Test setup', classification: /net::ERR|ECONN|ENOTFOUND/.test(e) ? 'Environment issue' : 'Test automation issue', preconditions: '',
        steps: 'Run the suite; the setup project signs in to admin and the QA organization.', expected: 'Sign-in succeeds',
        actual: e, location: 'tests/setup/auth.setup.ts', environment: run.baseUrl, status: 'New',
      });
    }

    const byId = new Map(results.map(r => [r.tcId, r]));
    // Cases proven by another case's test (tc(id, note, covers)) count as automated with that test's status.
    for (const [id, status] of coveredBy) if (!byId.has(id)) byId.set(id, { status } as ResultRow);
    const coverage: CoverageRow[] = [...catalog.values()].map(c => ({
      tcId: c.id, portal: c.portal, module: `${c.moduleId} ${c.moduleName}`.trim(), title: c.title, priority: c.priority,
      type: c.type, docEnv: c.env, automated: byId.has(c.id), status: byId.get(c.id)?.status || 'Not automated',
    }));

    const totals = totalsOf(results);
    const history = readHistory(run.runId).concat([{ runId: run.runId, finishedAt: run.finishedAt, totals }]).slice(-12);
    const data: ReportData = { run, totals, results, bugs, coverage, history };

    fs.writeFileSync(path.join(this.runDir, 'results.json'), JSON.stringify(data, null, 1));
    await writeExcel(data, path.join(this.runDir, 'test-report.xlsx'));
    writeBugReports(data, this.runDir);
    const dashboard = writeDashboard(data, path.join(this.runDir, 'dashboard.html'));

    fs.writeFileSync(path.join(REPORTS_DIR, 'latest.json'), JSON.stringify({ runId: run.runId, dashboard }, null, 1));
    fs.writeFileSync(path.join(REPORTS_DIR, 'index.html'),
      `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=${run.runId}/dashboard.html"><title>Latest QA run</title><a href="${run.runId}/dashboard.html">Open latest dashboard</a>`);

    const line = `QA reports → ${this.runDir}\n  Dashboard: dashboard.html · Excel: test-report.xlsx · Bugs: bug-report.html / bug-report.md\n  ${totals.total} tests · ${totals.passed} passed · ${totals.failed} failed · ${totals.flaky} flaky · ${totals.skipped} skipped · pass rate ${totals.passRate}%`;
    console.log('\n' + line);
    if (!process.env.CI && process.env.OPEN_DASHBOARD !== '0') openFile(dashboard);
    // A skipped case is unconfirmed, so it fails the run even though Playwright's own exit code ignores skips.
    if (skippedAsFailed && result.status === 'passed') return { status: 'failed' as const };
  }
}

function kindOf(message: string, status: string): ResultRow['failureKind'] {
  if (/expect\(/.test(message) || /^Error: (Accessibility|Layout|Expected|Found)/m.test(message)) return 'Assertion';
  if (/net::ERR|ECONNRESET|ENOTFOUND|page\.goto/i.test(message)) return 'Navigation / network';
  if (status === 'timedOut' || /Timeout|waiting for/i.test(message)) return 'Timeout / element';
  return 'Error';
}

function readHistory(currentRunId: string): ReportData['history'] {
  if (!fs.existsSync(REPORTS_DIR)) return [];
  return fs.readdirSync(REPORTS_DIR)
    .filter(d => d.startsWith('run-') && d !== currentRunId && fs.existsSync(path.join(REPORTS_DIR, d, 'results.json')))
    .sort()
    .map(d => {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(REPORTS_DIR, d, 'results.json'), 'utf8')) as ReportData;
        return { runId: j.run.runId, finishedAt: j.run.finishedAt, totals: j.totals };
      } catch { return null; }
    })
    .filter((x): x is ReportData['history'][number] => !!x);
}

function openFile(file: string) {
  try {
    const p = process.platform === 'win32'
      ? spawn('cmd', ['/c', 'start', '""', `"${file}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true })
      : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [file], { detached: true, stdio: 'ignore' });
    p.unref();
  } catch { /* opening is best-effort */ }
}

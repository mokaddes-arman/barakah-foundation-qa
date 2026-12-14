export type Status = 'Passed' | 'Failed' | 'Flaky' | 'Skipped' | 'Not run';

export interface RunInfo {
  runId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  baseUrl: string;
  browser: string;
  playwrightVersion: string;
  workers: number;
  host: string;
  overall: string;
  setupErrors: string[];
}

export interface ResultRow {
  tcId: string;
  title: string;
  portal: string;
  moduleId: string;
  moduleName: string;
  feature: string;
  priority: string;
  type: string;
  docEnv: string;
  project: string;
  status: Status;
  durationMs: number;
  retries: number;
  failureKind: '' | 'Assertion' | 'Timeout / element' | 'Navigation / network' | 'Error';
  /** One-line, human-readable description of what went wrong. */
  summary: string;
  error: string;
  location: string;
  screenshot?: string;
  trace?: string;
  preconditions: string;
  steps: string;
  expected: string;
  scope?: string;
  /** Values a test recorded at runtime (thresholds, messages, timings) via annotations of type "evidence". */
  evidence?: string;
  skipReason?: string;
}

export interface BugRow {
  bugId: string;
  tcId: string;
  title: string;
  severity: 'Critical' | 'High' | 'Medium' | 'Low';
  priority: string;
  portal: string;
  module: string;
  classification: 'Product defect' | 'Needs triage';
  preconditions: string;
  steps: string;
  expected: string;
  actual: string;
  screenshot?: string;
  trace?: string;
  location: string;
  environment: string;
  status: 'New';
}

export interface CoverageRow {
  tcId: string; portal: string; module: string; title: string; priority: string; type: string; docEnv: string;
  automated: boolean; status: Status | 'Not automated';
}

export interface Totals { total: number; passed: number; failed: number; flaky: number; skipped: number; notRun: number; passRate: number }

export interface ReportData {
  run: RunInfo;
  totals: Totals;
  results: ResultRow[];
  bugs: BugRow[];
  coverage: CoverageRow[];
  history: Array<{ runId: string; finishedAt: string; totals: Totals }>;
  /** Merged runs only: proof that every documented case is accounted for. */
  completeness?: Completeness;
}

export interface Completeness {
  /** Cases in docs/qa/04-test-cases. */
  catalog: number;
  /** Cases with a result (or proven by another case) in some job. */
  executed: number;
  /** Automated cases that NO job reported: filed as failed bugs (BUG-<id>-NORESULT). */
  missing: string[];
  /** Cases with no automated test at all (manual only): a coverage gap, listed so none is forgotten. */
  notAutomated: string[];
  /** Details of the manual-only cases (shown beside the CI bugs). */
  manual?: Array<{ tcId: string; title: string; portal: string; priority: string; type: string }>;
  /** Automated only by the yearly workflow (Dec 31 window): not expected in a push run. */
  yearlyOnly: string[];
}

export function totalsOf(rows: Array<{ status: Status }>): Totals {
  const t = { total: rows.length, passed: 0, failed: 0, flaky: 0, skipped: 0, notRun: 0, passRate: 0 };
  for (const r of rows) {
    if (r.status === 'Passed') t.passed++;
    else if (r.status === 'Failed') t.failed++;
    else if (r.status === 'Flaky') t.flaky++;
    else if (r.status === 'Skipped') t.skipped++;
    else t.notRun++;
  }
  // Pass rate counts executed tests only; flaky tests passed on retry and count as passed.
  const executed = t.passed + t.failed + t.flaky;
  t.passRate = executed ? Math.round(((t.passed + t.flaky) / executed) * 1000) / 10 : 0;
  return t;
}

export function groupTotals<T extends { status: Status }>(rows: T[], key: (r: T) => string): Array<[string, Totals]> {
  const m = new Map<string, T[]>();
  for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k)!.push(r); }
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => [k, totalsOf(v)]);
}

/**
 * Turns a Playwright error into one readable line: the assertion's own message (if any)
 * plus the first concrete finding (first unexpected array item, or the received value).
 */
export function summarizeError(message: string): string {
  if (!message.trim()) return '';
  const lines = message.split('\n').map(l => l.trim()).filter(Boolean).map(l => l.replace(/^Error:\s*/, ''));
  const first = lines[0] || 'failed';
  const generic = /^(expect\(|Timed out|locator\.|TimeoutError|page\.)/.test(first);
  const item = lines.find(l => /^\+\s+"/.test(l))?.replace(/^\+\s+"/, '').replace(/",?$/, '').replace(/\\"/g, '"');
  const received = lines.find(l => /^Received( string)?:/.test(l))?.replace(/^Received( string)?:\s*/, '').slice(0, 140);
  const finding = item || received;
  const head = generic ? '' : first;
  const out = [head, finding].filter(Boolean).join(': ');
  return (out || first).replace(/\s+/g, ' ').slice(0, 220);
}

export function severityFor(priority: string, type: string): BugRow['severity'] {
  if (priority === 'P1' && /security|api/i.test(type)) return 'Critical';
  if (priority === 'P1') return 'High';
  if (priority === 'P2') return 'Medium';
  return 'Low';
}

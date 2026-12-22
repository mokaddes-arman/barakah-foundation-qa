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
  /** Other documented cases this test also proves (tc(id, note, covers)); the merge gives each its own row. */
  covers?: string[];
}

export interface BugRow {
  bugId: string;
  tcId: string;
  title: string;
  severity: 'Critical' | 'High' | 'Medium' | 'Low';
  priority: string;
  portal: string;
  module: string;
  classification: Classification;
  /** Blocked bugs: the bug whose failure blocked this case (e.g. BUG-DP-13-009), when it can be identified. */
  rootCause?: string;
  /** One line: why this classification (what the classifier matched). */
  triage?: string;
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

/**
 * Every failed case gets ONE definite class and owner (owner rule 2026-12-14: no "Needs triage" bucket).
 *   Product defect            the site broke a documented expectation (assertion, budget, or a check the test made itself) -> developers
 *   Blocked by another failure the case needed data/state from an earlier case that failed (rootCause names that bug) -> fix the root bug
 *   Precondition not met      staging lacks the data/state the case needs, or the feature it checks does not exist (yet) -> QA data / owner
 *   Test automation issue     the test itself could not drive the page (timeout, missing element, script error) -> QA automation
 *   Environment issue         network / DNS / site unreachable / third-party outage -> re-run; infra
 */
export type Classification = 'Product defect' | 'Blocked by another failure' | 'Precondition not met' | 'Test automation issue' | 'Environment issue';
export const CLASSIFICATIONS: Classification[] = ['Product defect', 'Blocked by another failure', 'Precondition not met', 'Test automation issue', 'Environment issue'];
export const CLASS_HELP: Record<Classification, string> = {
  'Product defect': 'the site did not meet the documented expected result (assertion, budget or a check the test made itself). File for the developers.',
  'Blocked by another failure': 'the case needs data or state from an earlier case that failed; it fixes itself when the root bug (named in the bug) is fixed.',
  'Precondition not met': 'staging does not have the data or state the case needs, or the feature it checks does not exist; fix the QA data or confirm the case with the owner.',
  'Test automation issue': 'the test could not drive the page (timeout, missing element, script error); the automation must be updated.',
  'Environment issue': 'network, DNS or a third-party service failed; re-run.',
};

const BLOCKED = /did not (run|pay|refund|record|click|create)|was not (recorded|refunded|paid|retired|created)|created no |no subscription|needs \S+ from an earlier test|from an earlier (test|case)|earlier case failed|Blocked:|setup failed|provision|not signed in|no stored (admin|org|donor) session|session not available|storage state|did not finish|no result from any job|the run stopped/i;
const AUTOMATION = /TypeError|ReferenceError|SyntaxError|Cannot read prop|is not a function|ENOENT|EACCES|strict mode violation|Target (page|context|browser)[^\n]* (has been )?closed|Stripe did not react|locator\.|waiting for (locator|getBy|selector)|Timeout \d+ms exceeded|page\.waitForURL|Test timeout/i;
const ENVIRONMENT = /net::ERR|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|503 Service|502 Bad Gateway/i;

/** The one class of a failed result, and the reason in a few words. */
export function classify(r: Pick<ResultRow, 'error' | 'failureKind' | 'type' | 'status' | 'tcId'>): { classification: Classification; triage: string } {
  const msg = (r.error || '').replace(/\u001b\[[0-9;]*m/g, '');
  const notRun = /^(Error: )?Not run \(counts as failed\)|^Case not confirmed|^Not run:|no result from any job/i.test(msg) || r.status === 'Not run' || r.status === 'Skipped';
  if (notRun) {
    if (BLOCKED.test(msg) || !msg.trim()) return { classification: 'Blocked by another failure', triage: 'it needs state from a case or setup step that failed earlier' };
    return { classification: 'Precondition not met', triage: 'staging lacks the data/feature the case needs' };
  }
  if (r.failureKind === 'Assertion') return { classification: 'Product defect', triage: r.type === 'Performance' ? 'performance budget missed' : 'assertion on the documented expected result failed' };
  if (ENVIRONMENT.test(msg) || r.failureKind === 'Navigation / network') return { classification: 'Environment issue', triage: 'network or third-party failure' };
  if (AUTOMATION.test(msg) || r.failureKind === 'Timeout / element') return { classification: 'Test automation issue', triage: 'the test could not drive the page (timeout / element / script error)' };
  // A plain Error thrown by the test itself ("no POST ... was made", "TTFB over 800 ms") is a check the test made on the site.
  return { classification: 'Product defect', triage: r.type === 'Performance' ? 'performance budget missed' : 'a check made by the test failed' };
}

/** Bug id of the case that blocked this one: a TC id named in the message, else the first non-blocked failure in the same spec file. */
export function rootCauseOf(r: Pick<ResultRow, 'error' | 'location' | 'tcId'>, all: ResultRow[]): string | undefined {
  const named = (r.error || '').match(/TC-(BS|DP|AP|OP)-\d{2}-\d{3}/g)?.find(id => id !== r.tcId);
  if (named) return `BUG-${named.replace(/^TC-/, '')}`;
  const file = (r.location || '').replace(/:\d+$/, '');
  if (!file) return undefined;
  const first = all.filter(x => x.status === 'Failed' && x.location.replace(/:\d+$/, '') === file && x.tcId !== r.tcId)
    .find(x => classify(x).classification !== 'Blocked by another failure' && classify(x).classification !== 'Precondition not met');
  return first ? `BUG-${first.tcId.replace(/^TC-/, '')}` : undefined;
}

export interface CoverageRow {
  tcId: string; portal: string; module: string; title: string; priority: string; type: string; docEnv: string;
  automated: boolean; status: Status | 'Not automated';
}

export interface Totals {
  total: number; passed: number; failed: number; flaky: number; skipped: number; notRun: number; passRate: number;
  /** Merged report only: documented cases with no automation (manual-only). total then counts CASES (= the catalog). */
  manual?: number;
  /** Merged report only: automated cases that only the yearly workflow runs (their result exists only in the year-end window). Counted as automated. */
  yearly?: number;
}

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
  /** Automated cases left out of this run on purpose (QA_SKIP_RULES: slow, P3, Low-severity, lockout, record-creating flows): status Skipped. */
  skippedOnPurpose?: string[];
  /** Last-failures re-check: cases that could not run alone (need data from an earlier case): status Not run, no bug. */
  notRechecked?: string[];
}

/** One line for reports: per-run totals count tests; merged totals count documented cases (see Totals.manual). */
export function resultLine(t: Totals): string {
  if (t.manual === undefined) return `${t.total} tests · ${t.passed} passed · ${t.failed} failed · ${t.flaky} flaky · ${t.skipped} skipped`;
  const y = t.yearly || 0;
  return `${t.total} documented cases · ${t.total - t.manual} automated: ${t.total - t.manual - y - t.skipped - t.notRun} run (${t.passed} passed · ${t.failed} failed · ${t.flaky} flaky) · ${t.skipped} skipped on purpose${t.notRun ? ` · ${t.notRun} not re-checked` : ''}${y ? ` + ${y} yearly case (result only on Dec 31 evening ET)` : ''} · ${t.manual} manual-only`;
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

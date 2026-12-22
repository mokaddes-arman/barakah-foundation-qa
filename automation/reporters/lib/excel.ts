import ExcelJS from 'exceljs';
import { ReportData, Status, groupTotals, Totals } from './model';

const STATUS_FILL: Record<string, string> = {
  Passed: 'FFD7F0DD', Failed: 'FFF8D3D0', Flaky: 'FFFCEBC4', Skipped: 'FFE6E8EB', 'Not run': 'FFE6E8EB', 'Not automated': 'FFF3F4F6',
};
const SEV_FILL: Record<string, string> = { Critical: 'FFF4B6B0', High: 'FFF8D3D0', Medium: 'FFFCEBC4', Low: 'FFE6E8EB' };
const HEADER_FILL = 'FF1F3A4D';

function styleHeader(ws: ExcelJS.Worksheet, rowNo = 1) {
  const row = ws.getRow(rowNo);
  row.eachCell(c => {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } };
    c.alignment = { vertical: 'middle', wrapText: true };
    c.border = { bottom: { style: 'thin', color: { argb: 'FF999999' } } };
  });
  row.height = 22;
}

function fill(cell: ExcelJS.Cell, argb?: string) {
  if (argb) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb } };
}

function totalsRow(label: string, t: Totals) {
  return [label, t.total, t.passed, t.failed, t.flaky, t.skipped + t.notRun, t.passRate / 100];
}

export async function writeExcel(data: ReportData, file: string) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Barakah QA automation';
  wb.created = new Date(data.run.finishedAt);

  /* ---------- Summary ---------- */
  const s = wb.addWorksheet('Summary', { views: [{ showGridLines: false }] });
  s.columns = [{ width: 34 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 14 }, { width: 12 }];
  s.addRow(['Barakah Foundation USA: automated test report']).font = { bold: true, size: 16 };
  s.addRow([]);
  const info: Array<[string, string | number]> = [
    ['Run ID', data.run.runId],
    ['Environment', data.run.baseUrl],
    ['Started (UTC)', data.run.startedAt.replace('T', ' ').slice(0, 19)],
    ['Finished (UTC)', data.run.finishedAt.replace('T', ' ').slice(0, 19)],
    ['Duration (min)', Math.round(data.run.durationMs / 600) / 100],
    ['Browser', data.run.browser],
    ['Playwright', data.run.playwrightVersion],
    ['Workers', data.run.workers],
    ['Overall result', data.run.overall.toUpperCase()],
    ['Bugs raised', data.bugs.length],
  ];
  for (const [k, v] of info) { const r = s.addRow([k, v]); r.getCell(1).font = { bold: true }; s.mergeCells(r.number, 2, r.number, 7); }
  if (data.run.setupErrors.length) {
    const r = s.addRow(['Setup errors', data.run.setupErrors.join('\n')]);
    r.getCell(1).font = { bold: true, color: { argb: 'FFB42318' } };
    s.mergeCells(r.number, 2, r.number, 7);
  }

  const section = (title: string, rows: Array<Array<string | number>>) => {
    s.addRow([]);
    s.addRow([title]).font = { bold: true, size: 12 };
    const h = s.addRow(['', 'Total', 'Passed', 'Failed', 'Flaky', 'Skipped', 'Pass rate']);
    styleHeader(s, h.number);
    for (const row of rows) {
      const r = s.addRow(row);
      r.getCell(7).numFmt = '0.0%';
      if (Number(row[3]) > 0) fill(r.getCell(4), STATUS_FILL.Failed);
      if (Number(row[2]) > 0) fill(r.getCell(3), STATUS_FILL.Passed);
    }
  };
  const t0 = data.totals;
  section('Overall', t0.manual === undefined ? [totalsRow('All automated tests', t0)]
    : [totalsRow('Automated cases run', { ...t0, total: t0.total - t0.manual - (t0.yearly || 0) }),
       ...(t0.yearly ? [['Automated yearly case (result only on Dec 31 evening ET)', t0.yearly, '', '', '', '', '']] : []),
       ['Manual-only (no automation)', t0.manual, '', '', '', '', ''],
       ['All documented cases', t0.total, t0.passed, t0.failed, t0.flaky, t0.skipped + t0.notRun, t0.passRate / 100]]);
  section('By portal', groupTotals(data.results, r => r.portal).map(([k, t]) => totalsRow(k, t)));
  section('By priority', groupTotals(data.results, r => r.priority || '—').map(([k, t]) => totalsRow(k, t)));
  section('By test type', groupTotals(data.results, r => r.type || '—').map(([k, t]) => totalsRow(k, t)));
  const autoCount = data.coverage.filter(c => c.automated).length;
  s.addRow([]);
  s.addRow(['Coverage']).font = { bold: true, size: 12 };
  s.addRow(['Documented test cases', data.coverage.length]);
  s.addRow(['Automated in this suite', autoCount]);
  const pr = s.addRow(['Automation coverage', data.coverage.length ? autoCount / data.coverage.length : 0]);
  pr.getCell(2).numFmt = '0.0%';

  /* ---------- Results ---------- */
  const r = wb.addWorksheet('Results', { views: [{ state: 'frozen', ySplit: 1 }] });
  r.columns = [
    { header: 'TC ID', key: 'tcId', width: 15 }, { header: 'Portal', key: 'portal', width: 18 },
    { header: 'Module', key: 'module', width: 28 }, { header: 'Feature', key: 'feature', width: 12 },
    { header: 'Title', key: 'title', width: 44 }, { header: 'Priority', key: 'priority', width: 9 },
    { header: 'Type', key: 'type', width: 14 }, { header: 'Status', key: 'status', width: 10 },
    { header: 'Duration (s)', key: 'dur', width: 11 }, { header: 'Retries', key: 'retries', width: 8 },
    { header: 'Failure kind', key: 'kind', width: 18 }, { header: 'Failure summary', key: 'summary', width: 50 },
    { header: 'Actual result / error', key: 'error', width: 70 },
    { header: 'Expected (from test case)', key: 'expected', width: 60 }, { header: 'Evidence', key: 'evidence', width: 30 },
    { header: 'Spec', key: 'location', width: 34 }, { header: 'Notes', key: 'notes', width: 40 },
  ];
  styleHeader(r);
  for (const x of data.results) {
    const row = r.addRow({
      tcId: x.tcId, portal: x.portal, module: `${x.moduleId} ${x.moduleName}`.trim(), feature: x.feature, title: x.title,
      priority: x.priority, type: x.type, status: x.status, dur: Math.round(x.durationMs / 100) / 10, retries: x.retries,
      kind: x.failureKind, summary: x.summary, error: x.error.slice(0, 3000), expected: x.expected, evidence: x.screenshot || '',
      location: x.location, notes: [x.scope, x.evidence && `Evidence: ${x.evidence}`, x.skipReason].filter(Boolean).join(' · '),
    });
    row.alignment = { vertical: 'top', wrapText: true };
    fill(row.getCell('status'), STATUS_FILL[x.status]);
    if (x.screenshot) row.getCell('evidence').value = { text: x.screenshot, hyperlink: x.screenshot };
  }
  r.autoFilter = { from: 'A1', to: 'Q1' };

  /* ---------- Bugs ---------- */
  const b = wb.addWorksheet('Bugs', { views: [{ state: 'frozen', ySplit: 1 }] });
  b.columns = [
    { header: 'Bug ID', key: 'bugId', width: 16 }, { header: 'TC ID', key: 'tcId', width: 15 },
    { header: 'Title', key: 'title', width: 50 }, { header: 'Severity', key: 'severity', width: 10 },
    { header: 'Priority', key: 'priority', width: 9 }, { header: 'Classification', key: 'classification', width: 16 },
    { header: 'Portal', key: 'portal', width: 18 }, { header: 'Module', key: 'module', width: 26 },
    { header: 'Preconditions', key: 'pre', width: 30 }, { header: 'Steps to reproduce', key: 'steps', width: 50 },
    { header: 'Expected result', key: 'expected', width: 50 }, { header: 'Actual result', key: 'actual', width: 60 },
    { header: 'Evidence', key: 'evidence', width: 30 }, { header: 'Environment', key: 'env', width: 40 },
    { header: 'Spec', key: 'location', width: 30 }, { header: 'Status', key: 'status', width: 9 },
  ];
  styleHeader(b);
  for (const x of data.bugs) {
    const row = b.addRow({
      bugId: x.bugId, tcId: x.tcId, title: x.title, severity: x.severity, priority: x.priority, classification: x.classification,
      portal: x.portal, module: x.module, pre: x.preconditions, steps: x.steps, expected: x.expected, actual: x.actual.slice(0, 3000),
      evidence: x.screenshot || '', env: x.environment, location: x.location, status: x.status,
    });
    row.alignment = { vertical: 'top', wrapText: true };
    fill(row.getCell('severity'), SEV_FILL[x.severity]);
    if (x.screenshot) row.getCell('evidence').value = { text: x.screenshot, hyperlink: x.screenshot };
  }
  b.autoFilter = { from: 'A1', to: 'P1' };

  /* ---------- Coverage ---------- */
  const c = wb.addWorksheet('Coverage', { views: [{ state: 'frozen', ySplit: 1 }] });
  c.columns = [
    { header: 'TC ID', key: 'tcId', width: 15 }, { header: 'Portal', key: 'portal', width: 18 },
    { header: 'Module', key: 'module', width: 32 }, { header: 'Title', key: 'title', width: 50 },
    { header: 'Priority', key: 'priority', width: 9 }, { header: 'Type', key: 'type', width: 14 },
    { header: 'Doc Env', key: 'docEnv', width: 9 }, { header: 'Automated', key: 'automated', width: 10 },
    { header: 'Last status', key: 'status', width: 14 },
  ];
  styleHeader(c);
  for (const x of data.coverage) {
    const row = c.addRow({ ...x, automated: x.automated ? 'Yes' : 'No' });
    fill(row.getCell('status'), STATUS_FILL[x.status as Status | 'Not automated']);
  }
  c.autoFilter = { from: 'A1', to: 'I1' };

  await wb.xlsx.writeFile(file);
}

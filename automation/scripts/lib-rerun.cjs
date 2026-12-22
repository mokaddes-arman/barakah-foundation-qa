/**
 * Puts re-run results into a stage's results.json data. Per case (all its variants together):
 *  - the re-run reached the case (passed, or failed for a real reason): the re-run result replaces the original;
 *  - the re-run only says "Not run" (its data was missing): the original stays, unless the original was "Not run" too.
 * opts.onlyPasses: a failed re-run replaces the original only when the original was "Not run" (for re-runs of single cases
 * without the cases that create their data, whose failures can be side effects). Returns the replaced TC ids.
 */
const notRun = r => r.status !== 'Passed' && r.status !== 'Flaky' && (r.status !== 'Failed' || /^(Error: )?Not run/i.test(String(r.error || '').replace(/\u001b\[[0-9;]*m/g, '').trim()));
function applyRerun(data, rr, ids, opts = {}) {
  const done = [];
  for (const id of new Set(ids)) {
    const was = data.results.filter(r => r.tcId === id), now = rr.results.filter(r => r.tcId === id);
    if (!now.length) continue;
    const wasBlank = was.every(r => r.status === 'Passed' || notRun(r)) && was.some(notRun);
    if (now.some(notRun) && was.length && !wasBlank) continue;
    if (opts.onlyPasses && now.some(r => r.status === 'Failed') && !(wasBlank && !now.some(notRun))) continue;
    for (const k of ['results', 'bugs', 'coverage']) data[k] = data[k].filter(x => x.tcId !== id).concat(rr[k].filter(x => x.tcId === id));
    done.push(id);
  }
  const t = { total: data.results.length, passed: 0, failed: 0, flaky: 0, skipped: 0, notRun: 0, passRate: 0 };
  const key = { Passed: 'passed', Failed: 'failed', Flaky: 'flaky', Skipped: 'skipped' };
  for (const r of data.results) t[key[r.status] || 'notRun']++;
  const ex = t.passed + t.failed + t.flaky; t.passRate = ex ? Math.round(((t.passed + t.flaky) / ex) * 1000) / 10 : 0;
  data.totals = t;
  return done;
}
module.exports = { applyRerun, notRun };

// Builds slow-cases.json: the read-only cases that take >= THRESHOLD ms (email waits, long polls, heavy pages).
// CI runs them in a LATER group per portal (QA_SPEED=slow) so the quick groups finish first; the quick groups skip them (QA_SPEED=fast).
// Usage: node scripts/build-slow-cases.cjs <dir with results.json files, searched recursively> [threshold-ms=30000]
// Merges with the existing file (keeps the slowest time seen per case); delete an id from the file to move a case back to the quick groups.
const fs = require('fs'), path = require('path');
const dir = process.argv[2]; const threshold = Number(process.argv[3] || 30000);
if (!dir) { console.error('usage: build-slow-cases.cjs <dir> [ms]'); process.exit(1); }
const READ_ONLY = new Set(['public', 'api', 'donor', 'donor-portal', 'org', 'admin']); // write/security/yearly projects have their own jobs
const out = path.join(__dirname, '..', 'slow-cases.json');
const known = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')).cases : {};
const walk = (d, o = []) => { for (const f of fs.readdirSync(d)) { const q = path.join(d, f); fs.statSync(q).isDirectory() ? walk(q, o) : f === 'results.json' && o.push(q); } return o; };
for (const f of walk(dir)) {
  let j = JSON.parse(fs.readFileSync(f, 'utf8')); if (!Array.isArray(j)) j = j.results || j.tests || [];
  for (const r of j) if (READ_ONLY.has(r.project) && r.durationMs >= threshold) known[r.tcId] = Math.max(known[r.tcId] || 0, Math.round(r.durationMs / 1000));
}
const cases = Object.fromEntries(Object.entries(known).sort());
fs.writeFileSync(out, JSON.stringify({ note: 'TC id -> slowest seen seconds. Cases here run in the "slow" group of their portal, after the quick groups.', thresholdSeconds: threshold / 1000, cases }, null, 2) + '\n');
console.log(Object.keys(cases).length, 'slow cases ->', out);

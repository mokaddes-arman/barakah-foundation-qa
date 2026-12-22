#!/usr/bin/env node
/**
 * Prints the Playwright arguments that re-run ONE portal job of ci/last-failures.json (the one-time last-failures workflow):
 *   node scripts/last-failures-args.cjs <base|donor|admin|org> <read|write>
 * Output (one line): the arguments, or nothing when this portal has no such failed case (the job then runs nothing and passes).
 * read  = the read-only projects of the failed cases + --grep of the tests that run them.
 * write = the record-creating spec files of the failed cases, only those cases (owner decision 2026-12-22: failed cases only,
 *         not whole files; a case that needs data from an earlier case reports "Not run" and is listed as not re-checked).
 * Cases with `skip` (slow cases, lockout checks) are left out.
 */
const fs = require('fs'), path = require('path');
const [portal, kind] = process.argv.slice(2);
if (!['base', 'donor', 'admin', 'org'].includes(portal) || !['read', 'write'].includes(kind)) { console.error('usage: last-failures-args.cjs <base|donor|admin|org> <read|write>'); process.exit(2); }
const { cases } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'ci', 'last-failures.json'), 'utf8'));
const mine = cases.filter(c => c.portal === portal && c.kind === kind && !c.skip);
if (!mine.length) process.exit(0);
const grep = `\\b(${[...new Set(mine.map(c => c.grepId))].join('|')})(?!\\d)`;
const args = kind === 'read'
  ? [...new Set(mine.map(c => `--project=${c.project}`))]
  : ['--project=org-write', '--workers=1', ...new Set(mine.map(c => `${c.file}.spec`))];
console.log(`${args.join(' ')} --grep "${grep}"`);
console.error(`${mine.length} failed case(s) of ${portal}/${kind} (${new Set(mine.map(c => c.grepId)).size} test(s) to run)`);

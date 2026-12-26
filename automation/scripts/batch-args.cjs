#!/usr/bin/env node
/**
 * Shell lines that run ONE batch of ci/batches.json (used by .github/workflows/qa-batch.yml and scripts/run-batches-local.cjs):
 *   eval "$(node scripts/batch-args.cjs R07)" && npx playwright test $QA_BATCH_ARGS --grep "$QA_BATCH_GREP"
 * Sets QA_BATCH_ARGS (projects, spec files, workers), QA_BATCH_GREP (exactly the batch's case ids), QA_BATCH_BROWSERS and, for
 * record-creating batches, QA_ORG_WRITE=1 (the org-write project and the end-of-run clean-up). Payment batches also need QA_STRIPE=1,
 * which only the Payment workflow sets.
 */
const fs = require('fs'), path = require('path');
const id = process.argv[2];
const b = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'ci', 'batches.json'), 'utf8')).batches.find(x => x.id === id);
if (!b) { console.error(`unknown batch "${id}" (see ci/batches.json)`); process.exit(2); }
const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
const args = b.mode === 'write'
  ? ['--project=org-write', '--workers=1', ...b.files]
  : [...b.projects.map(p => `--project=${p}`)];
const lines = [
  `export QA_BATCH_ARGS=${q(args.join(' '))}`,
  `export QA_BATCH_GREP=${q(`\\b(${b.ids.join('|')})(?!\\d)`)}`,
  `export QA_BATCH_BROWSERS=${q(b.browsers)}`,
  ...(b.mode === 'write' ? ['export QA_ORG_WRITE=1'] : []),
];
console.log(lines.join('\n'));
console.error(`${b.id} (${b.group}, ${b.mode}): ${b.label}, ${b.cases} cases in ${b.tests} tests`);

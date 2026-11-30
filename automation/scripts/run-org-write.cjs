/**
 * Runs the weekly record-creating org flows (tests/org-write) on their own: `npm run test:org-write [-- playwright args]`.
 * Creates labelled QA records on QA Org A/B and one new "QA Reg <date>" org (closed at the end of the run).
 */
const { spawnSync } = require('child_process');
const args = ['playwright', 'test', '--project=org-write', '--workers=1', ...process.argv.slice(2)];
// shell: true is needed for npx on Windows, so quote arguments (a --grep like "a|b" would otherwise become a pipe).
const quoted = args.map(a => (/[\s|&<>^"()]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a));
const r = spawnSync('npx', quoted, { stdio: 'inherit', shell: true, env: { ...process.env, QA_ORG_WRITE: '1' } });
process.exit(r.status ?? 1);

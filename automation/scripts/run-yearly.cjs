/**
 * Runs the year-end case (tests/yearly, TC-DP-13-013) on its own: `npm run test:yearly [-- playwright args]`.
 * The phase comes from the date (seed in December, check on Dec 31 19:00–23:59 ET, cleanup in early January);
 * QA_YEAR_END_PHASE=seed|check|cleanup overrides it and QA_YEAR_END_DRY=1 skips every payment and refund.
 * QA_SKIP_REFUNDS=1: the global teardown must not refund automation-alias gifts of a weekly run still in progress.
 */
const { spawnSync } = require('child_process');
const args = ['playwright', 'test', '--project=yearly', '--workers=1', ...process.argv.slice(2)];
const quoted = args.map(a => (/[\s|&<>^"()]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a));
const r = spawnSync('npx', quoted, { stdio: 'inherit', shell: true, env: { QA_SKIP_REFUNDS: '1', ...process.env, QA_YEARLY: '1' } });
process.exit(r.status ?? 1);

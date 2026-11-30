/**
 * Runs the lockout / rate-limit project (tests/security) on its own: `npm run test:security [-- extra playwright args]`.
 * It locks QA_ADMIN_USER and throttles ORG_EMAIL for ~15 min, so don't run it while the regression suite is running.
 */
const { spawnSync } = require('child_process');
const args = ['playwright', 'test', '--project=security', '--workers=1', ...process.argv.slice(2)];
// shell: true is needed for npx on Windows, so quote arguments (a --grep like "a|b" would otherwise become a pipe).
const quoted = args.map(a => (/[\s|&<>^"()]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a));
const r = spawnSync('npx', quoted, { stdio: 'inherit', shell: true, env: { ...process.env, QA_SECURITY: '1' } });
process.exit(r.status ?? 1);

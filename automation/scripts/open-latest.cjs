// Opens the dashboard of the most recent run: npm run report:open
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const latest = path.join(__dirname, '..', 'reports', 'latest.json');
if (!fs.existsSync(latest)) { console.error('No run yet. Run: npm test'); process.exit(1); }
const { dashboard } = JSON.parse(fs.readFileSync(latest, 'utf8'));
console.log('Opening', dashboard);
const p = process.platform === 'win32'
  ? spawn('cmd', ['/c', 'start', '""', `"${dashboard}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true })
  : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [dashboard], { detached: true, stdio: 'ignore' });
p.unref();

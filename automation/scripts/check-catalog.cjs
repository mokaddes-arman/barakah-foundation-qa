#!/usr/bin/env node
/**
 * Preflight for CI (main-push.yml "session" job) and local use: every test-case row in docs/qa/04-test-cases must parse into
 * exactly the 9 documented columns with a known Priority and Type. A broken row (e.g. an unescaped "|" inside backticks, which
 * shifts the columns) gives the case a wrong type tag, so no CI job (they select tests by @<Type>) would ever run it.
 * That happened to TC-BS-05-047 on 2026-12-14. Same parsing as src/utils/catalog.ts (escaped "\|" is kept as text).
 *
 *   node automation/scripts/check-catalog.cjs [docsDir]     exit 1 and a list of bad rows when anything is wrong
 */
const fs = require('fs');
const path = require('path');

const dir = process.argv[2] || path.resolve(__dirname, '../../docs/qa/04-test-cases');
const TYPES = new Set(['Functional', 'Security', 'Integration', 'Accessibility', 'UI', 'Validation', 'Edge', 'API', 'Responsive', 'Negative', 'SEO', 'Performance', 'Audit']);
const PRIOS = new Set(['P1', 'P2', 'P3', 'P4']);
const ENVS = new Set(['Any', 'Staging']);

const bad = [];
const seen = new Map();
let rows = 0;
for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.md'))) {
  fs.readFileSync(path.join(dir, file), 'utf8').split(/\r?\n/).forEach((line, i) => {
    const m = line.match(/^\| (TC-(BS|DP|AP|OP)-\d{2}-\d{3}) \|/);
    if (!m) return;
    rows++;
    const cells = line.replace(/\\\|/g, '\u0000').trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
    const where = `${file}:${i + 1} ${m[1]}`;
    if (seen.has(m[1])) bad.push(`${where}: duplicate ID (first at ${seen.get(m[1])})`);
    seen.set(m[1], `${file}:${i + 1}`);
    if (cells.length !== 9) { bad.push(`${where}: ${cells.length} columns, expected 9 (an unescaped "|" in a cell? write it as \\|)`); return; }
    if (!PRIOS.has(cells[6])) bad.push(`${where}: Priority "${cells[6].slice(0, 40)}" is not P1-P4`);
    if (!TYPES.has(cells[7].replace(/\s+/g, ''))) bad.push(`${where}: Type "${cells[7].slice(0, 40)}" is not one of ${[...TYPES].join(', ')}`);
    if (!ENVS.has(cells[8])) bad.push(`${where}: Env "${cells[8].slice(0, 40)}" is not Any or Staging`);
  });
}
if (bad.length) {
  for (const b of bad) console.log(`::error::${b}`);
  console.log(`${bad.length} problem(s) in ${rows} test-case rows`);
  process.exit(1);
}
console.log(`Catalog OK: ${rows} test-case rows, every one with 9 columns and a known Priority, Type and Env`);

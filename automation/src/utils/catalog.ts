import fs from 'fs';
import path from 'path';
import type { TestDetails } from '@playwright/test';

/**
 * Test-case catalog parsed from docs/qa/04-test-cases/*.md.
 * The docs are the single source of truth for titles, priority, type, steps and expected results.
 */
export interface CatalogCase {
  id: string;
  portal: string;
  moduleId: string;
  moduleName: string;
  feature: string;
  title: string;
  preconditions: string;
  steps: string;
  expected: string;
  priority: 'P1' | 'P2' | 'P3';
  type: string;
  env: string;
  file: string;
}

export const DOCS_DIR = process.env.QA_DOCS_DIR || path.resolve(__dirname, '../../../docs/qa/04-test-cases');

const FILES: Record<string, { file: string; portal: string }> = {
  BS: { file: 'base-site.md', portal: 'Public site' },
  DP: { file: 'donor-portal.md', portal: 'Donor portal' },
  AP: { file: 'admin-portal.md', portal: 'Admin portal' },
  OP: { file: 'organization-portal.md', portal: 'Organization portal' },
};

const clean = (s: string) => s.replace(/<br\s*\/?>/g, '\n').replace(/\*\*/g, '').replace(/`/g, '').trim();

let cache: Map<string, CatalogCase> | null = null;

export function loadCatalog(): Map<string, CatalogCase> {
  if (cache) return cache;
  const map = new Map<string, CatalogCase>();
  for (const [prefix, { file, portal }] of Object.entries(FILES)) {
    const full = path.join(DOCS_DIR, file);
    if (!fs.existsSync(full)) continue;
    const moduleNames = new Map<string, string>();
    let lastHeading = '';
    for (const line of fs.readFileSync(full, 'utf8').split(/\r?\n/)) {
      const h = line.match(new RegExp(`^#{2,3} (${prefix}-\\d+)\\s+(.*)$`));
      if (h) { moduleNames.set(h[1], h[2].replace(/\s*\(`.*$/, '').trim()); }
      const hh = line.match(/^#{2,3} (.+)$/);
      if (hh) lastHeading = hh[1].trim();
      const row = line.match(new RegExp(`^\\| (TC-${prefix}-(\\d+)-\\d+) \\|`));
      if (!row) continue;
      const cells = line.replace(/\\\|/g, '\u0000').trim().replace(/^\||\|$/g, '').split('|')
        .map(c => c.replace(/\u0000/g, '|').trim());
      if (cells.length < 9) continue;
      const moduleId = `${prefix}-${row[2]}`;
      map.set(cells[0], {
        id: cells[0], portal, moduleId,
        moduleName: moduleNames.get(moduleId) || lastHeading.replace(/^.*?\d+\s+/, ''),
        feature: clean(cells[1]), title: clean(cells[2]), preconditions: clean(cells[3]),
        steps: clean(cells[4]), expected: clean(cells[5]),
        priority: cells[6] as CatalogCase['priority'], type: cells[7], env: cells[8], file,
      });
    }
  }
  cache = map;
  return map;
}

export function getCase(id: string): CatalogCase {
  const c = loadCatalog().get(id);
  if (!c) throw new Error(`${id} is not in docs/qa/04-test-cases. Add it to the docs before automating it.`);
  return c;
}

/**
 * Title + tags for a documented case, so every automated test stays traceable:
 *   test(...tc('TC-BS-01-001'), async ({ page }) => { ... })
 */
export function tc(id: string, note?: string, covers: string[] = []): [string, TestDetails] {
  const c = getCase(id);
  const tags = [`@${c.priority}`, `@${c.type.replace(/\s+/g, '')}`, `@${c.id.split('-')[1]}`];
  const annotation = [{ type: 'tc', description: id }];
  if (note) annotation.push({ type: 'scope', description: note });
  // Equivalent documented cases this test also proves (e.g. an AP case that an OP test already exercises end to end).
  for (const other of covers) { getCase(other); annotation.push({ type: 'covers', description: other }); }
  return [`${id} ${c.title}`, { tag: tags, annotation }];
}

export const TC_ID_RE = /\bTC-(BS|DP|AP|OP)-\d{2}-\d{3}\b/;

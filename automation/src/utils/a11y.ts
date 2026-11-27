import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

export interface AxeIssue { id: string; impact: string; help: string; nodes: number; sample: string }

/** Runs axe and returns serious/critical violations in a compact, report-friendly form. */
export async function seriousViolations(page: Page, opts: { rules?: string[]; exclude?: string[] } = {}): Promise<AxeIssue[]> {
  let builder = new AxeBuilder({ page }).withTags(WCAG_TAGS);
  if (opts.rules) builder = new AxeBuilder({ page }).withRules(opts.rules);
  for (const sel of opts.exclude || []) builder = builder.exclude(sel);
  const res = await builder.analyze();
  return res.violations
    .filter(v => v.impact === 'serious' || v.impact === 'critical')
    .map(v => ({ id: v.id, impact: v.impact || '', help: v.help, nodes: v.nodes.length, sample: v.nodes[0]?.target.join(' ') || '' }));
}

export function formatAxe(url: string, issues: AxeIssue[]): string {
  return issues.map(i => `${url}: [${i.impact}] ${i.id} – ${i.help} (${i.nodes} node(s), e.g. ${i.sample})`).join('\n');
}

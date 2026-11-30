import type { Locator, Page } from '@playwright/test';

/** One stop in a Tab walk: what got focus, where it is, and whether the focus is visible and unobscured. */
export interface FocusStop {
  name: string;
  tag: string;
  top: number;
  left: number;
  visibleIndicator: boolean;  // outline or box-shadow drawn while focused (WCAG 2.4.7)
  obscured: boolean;          // centre of the element covered by another element, e.g. a sticky header (2.4.11)
}

/** Presses Tab `count` times and describes every focused element. */
export async function tabWalk(page: Page, count: number): Promise<FocusStop[]> {
  const stops: FocusStop[] = [];
  for (let i = 0; i < count; i++) {
    await page.keyboard.press('Tab');
    const s = await page.evaluate(() => {
      const e = document.activeElement as HTMLElement | null;
      if (!e || e === document.body) return null;
      e.scrollIntoView({ block: 'nearest' });
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow && cs.boxShadow !== 'none');
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      const obscured = r.width > 0 && r.height > 0 && !!hit && hit !== e && !e.contains(hit) && !hit.contains(e);
      const name = (e.getAttribute('aria-label') || e.innerText || e.getAttribute('name') || e.getAttribute('placeholder') || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
      return { name, tag: e.tagName, top: Math.round(r.top + window.scrollY), left: Math.round(r.left), visibleIndicator: !!ring, obscured };
    });
    if (s) {
      // Stop when focus wraps around to the first stop again (end of the page's tab sequence).
      if (stops.length > 2 && s.name === stops[0].name && s.top === stops[0].top && s.left === stops[0].left) break;
      stops.push(s);
    }
  }
  return stops;
}

/**
 * Targets that fail WCAG 2.5.8 (target size, minimum): smaller than `min` CSS px in a dimension AND without the
 * spacing exception (a `min`-diameter circle centred on the target must not overlap another target or its circle).
 * Inline text links are ignored (they are exempt).
 */
export async function smallTargets(scope: Locator, min = 24): Promise<string[]> {
  return scope.evaluateAll((els, m) => {
    const all = els
      .filter(e => (e as HTMLElement).offsetParent !== null && getComputedStyle(e).display !== 'inline')
      .map(e => {
        const r = e.getBoundingClientRect();
        const label = (e.getAttribute('aria-label') || (e as HTMLElement).innerText || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 30);
        return { label, r, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
      })
      .filter(t => t.r.width > 0);
    const rectDist = (x: number, y: number, r: DOMRect) => Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
    return all
      .filter(t => t.r.width < m || t.r.height < m)
      .filter(t => all.some(o => o !== t && (Math.hypot(o.cx - t.cx, o.cy - t.cy) < m || rectDist(t.cx, t.cy, o.r) < m / 2)))
      .map(t => `${t.label} ${Math.round(t.r.width)}×${Math.round(t.r.height)}`);
  }, min);
}

/** WCAG 1.4.12 text-spacing override (the standard bookmarklet values). */
export const TEXT_SPACING_CSS = `* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }
p { margin-bottom: 2em !important; }`;

/** Elements whose text is cut off (content wider/taller than the box while overflow hides it). */
export async function clippedText(scope: Locator): Promise<string[]> {
  return scope.evaluateAll(els => els
    .filter(e => (e as HTMLElement).offsetParent !== null && (e as HTMLElement).innerText.trim())
    // Skip visually-hidden helpers (sr-only skip links: 1px box or clip/clip-path).
    .filter(e => { const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && cs.clip === 'auto' && cs.clipPath === 'none'; })
    .filter(e => {
      const cs = getComputedStyle(e);
      const hides = /hidden|clip/.test(cs.overflowX + cs.overflowY) || cs.textOverflow === 'ellipsis';
      return hides && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1);
    })
    .map(e => `${e.tagName.toLowerCase()} "${(e as HTMLElement).innerText.trim().replace(/\s+/g, ' ').slice(0, 30)}"`));
}

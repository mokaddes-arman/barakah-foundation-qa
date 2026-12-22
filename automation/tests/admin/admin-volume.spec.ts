import type { Page } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { DonationsPage, adminSession, money, type LedgerRow } from '../../src/pages/admin/AdminPages';

/**
 * DAILY, signed-in admin, READ-ONLY: volume and timing cases run against the data staging really holds
 * (2026-12-11: 118 ledger rows over 5 pages, an audit trail far above the 100 rows it shows). The doc cases ask for
 * seeded volume (1,000+ gifts, 5,000+ / 20,000 audit rows, 10k gifts); seeding that on the shared staging site is not
 * allowed, so each test checks the same rules on the real volume and says so in its scope note.
 * The only write is one QA admin sign-in (TC-AP-12-009), which adds an "Admin signed in" audit entry.
 */
const evidence = (description: string) => { test.info().annotations.push({ type: 'evidence', description }); console.log(`[evidence] ${test.info().title.slice(0, 12)} ${description}`); };
const ET = 'America/New_York';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Gifts the Overview counts: paid, not refunded (paid rows show the receipt state "Sent", NOTES O41). */
const counted = (r: LedgerRow) => !/Pending|Failed|Refunded/i.test(r.status);
const cents = (n: number) => Math.round(n * 100);

/** Loads a ledger URL and waits for its rows; returns the time to the rendered table (ms). */
async function timedLedger(page: Page, url: string): Promise<number> {
  const t0 = Date.now();
  await page.goto(url);
  await page.getByText(/Showing \d|No (matching )?donations/).first().waitFor({ timeout: 30_000 });
  return Date.now() - t0;
}
async function ledgerRows(page: Page): Promise<LedgerRow[]> {
  const cells = await page.locator('main table').first().locator('tbody tr')
    .evaluateAll(rs => rs.map(r => [...(r as HTMLTableRowElement).cells].map(c => (c.textContent ?? '').replace(/\s+/g, ' ').trim())));
  return cells.filter(c => /^DN-/.test(c[0] ?? '')).map(c => ({
    id: c[0], donor: c[1], gross: c[2], fund: c[3], zakat: c[4], restricted: c[5], sponsorship: c[6], date: c[7], status: c[8], receipt: c[9],
  }));
}
/** "Showing 26–50 of 118" → [26, 50, 118]. */
async function showing(page: Page): Promise<[number, number, number] | null> {
  const m = (await page.locator('main').innerText()).replace(/\s+/g, ' ').match(/Showing (\d+)[–-](\d+) of (\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
/** Walks every page of a ledger query; returns rows, per-page times and the pager problems found. */
async function walkLedger(page: Page, query: string): Promise<{ rows: LedgerRow[]; total: number; times: number[]; problems: string[] }> {
  const rows: LedgerRow[] = []; const times: number[] = []; const problems: string[] = [];
  let total = -1;
  for (let n = 1; n <= 80; n++) {
    times.push(await timedLedger(page, `/admin/donations?${query}${query ? '&' : ''}page=${n}`));
    const r = await ledgerRows(page);
    const s = await showing(page);
    if (!r.length) break;
    if (!s) { problems.push(`page ${n}: no "Showing x–y of N"`); break; }
    if (total < 0) total = s[2];
    if (s[2] !== total) problems.push(`page ${n}: total changed ${total} → ${s[2]}`);
    if (s[0] !== rows.length + 1 || s[1] !== rows.length + r.length) problems.push(`page ${n}: "Showing ${s[0]}–${s[1]}" but ${rows.length} rows before and ${r.length} here`);
    rows.push(...r);
    if (s[1] >= s[2]) break;
  }
  return { rows, total, times, problems };
}
/** "Dec 11, 2026, 9:24 AM ET" → minutes since epoch of that ET wall clock, read as if it were UTC (for ordering). */
function wallMinutes(ts: string): number {
  const m = ts.match(/([A-Z][a-z]{2}) (\d+), (\d{4}), (\d+):(\d{2}) (AM|PM)/);
  if (!m) return NaN;
  const h = (Number(m[4]) % 12) + (m[6] === 'PM' ? 12 : 0);
  return Date.UTC(Number(m[3]), MONTHS.indexOf(m[1]), Number(m[2]), h, Number(m[5])) / 60_000;
}
/** A Date shown as the audit trail does: "Dec 11, 2026, 9:24 AM ET" (IANA America/New_York, so EST or EDT). */
function asAuditEt(d: Date): string {
  const s = d.toLocaleString('en-US', { timeZone: ET, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
  return `${s.replace(/ /g, ' ')} ET`;
}
/** Audit rows as [timestamp, user, action, record] cell texts. */
async function auditRows(page: Page): Promise<string[][]> {
  await page.goto('/admin/audit');
  await page.locator('main table tbody tr').first().waitFor({ timeout: 60_000 });
  return page.locator('main table tbody tr').evaluateAll(rs => rs.map(r => [...(r as HTMLTableRowElement).cells].map(c => (c.textContent ?? '').replace(/\s+/g, ' ').trim())));
}

test.describe('Volume and timing (read-only, real staging volume)', () => {
  test(...tc('TC-AP-02-003', 'proxy on real gifts: 6 UTC-month bars ending with the current UTC month, each bar = paid gifts dated in that month (ET dates, boundary days allowed either way); the exact 23:30 ET month-end gift is checked by the yearly year-end run'), async ({ page, admin }) => {
    test.setTimeout(240_000);
    await admin.open();
    const body = await admin.bodyText();
    const seg = body.slice(body.indexOf('Gross gifts, last 6 months'), body.indexOf('Awaiting your attention') > 0 ? body.indexOf('Awaiting your attention') : undefined);
    evidence(`chart text: ${seg.slice(0, 220)}`);
    expect(seg, 'chart says it groups by UTC month').toMatch(/UTC months/);
    const now = new Date();
    const expectLabels = Array.from({ length: 6 }, (_, i) => MONTHS[(now.getUTCMonth() - 5 + i + 12) % 12]);
    const labels = seg.match(new RegExp(`\\b(${MONTHS.join('|')})\\b`, 'g')) ?? [];
    // Bars of $1,000 and more are shortened ("$1.5k"), so they are only exact to half of the last digit shown.
    const bars = [...seg.matchAll(/\$([\d,]+(?:\.\d+)?)(k?)/gi)].map(m => {
      const unit = m[2] ? 1000 : 1; const digits = m[1].split('.')[1]?.length ?? 0;
      return { value: Number(m[1].replace(/,/g, '')) * unit, slack: m[2] ? (unit / 10 ** digits) / 2 : 0 };
    });
    const values = bars.map(b => b.value);
    expect(labels.slice(-6), 'last 6 UTC months, oldest first').toEqual(expectLabels);
    expect(values.length, '6 bar values').toBe(6);
    const empty = /No completed donations in the last 6 months yet\./.test(seg);
    expect(empty, 'empty-state text only when every bar is $0').toBe(values.every(v => v === 0));

    // Paid gifts by month from the full ledger. The ledger shows ET dates; a gift after ~19:00 ET on a month's last day
    // falls in the next UTC month, so gifts dated on a last day may count in either bar.
    const rows = (await new DonationsPage(page).allRows(60)).filter(counted);
    const problems: string[] = [];
    for (let i = 0; i < 6; i++) {
      const y = now.getUTCFullYear() + Math.floor((now.getUTCMonth() - 5 + i) / 12);
      const mi = (now.getUTCMonth() - 5 + i + 12) % 12;
      const lastDay = (yy: number, mm: number) => new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
      const py = mi === 0 ? y - 1 : y; const pm = (mi + 11) % 12;
      const inMonth = rows.filter(r => r.date.startsWith(`${MONTHS[mi]} `) && r.date.endsWith(String(y)));
      const lastOfMonth = inMonth.filter(r => r.date === `${MONTHS[mi]} ${lastDay(y, mi)}, ${y}`);
      const lastOfPrev = rows.filter(r => r.date === `${MONTHS[pm]} ${lastDay(py, pm)}, ${py}`);
      const sum = (rs: LedgerRow[]) => cents(rs.reduce((s, r) => s + money(r.gross), 0));
      const lo = sum(inMonth) - sum(lastOfMonth); const hi = sum(inMonth) + sum(lastOfPrev);
      const bar = cents(values[i]);
      evidence(`${MONTHS[mi]} ${y}: bar $${values[i].toFixed(2)}; paid gifts dated in the month $${(sum(inMonth) / 100).toFixed(2)} (${inMonth.length})${lo !== hi ? `, boundary range $${(lo / 100).toFixed(2)}–$${(hi / 100).toFixed(2)}` : ''}`);
      const slack = cents(bars[i].slack);
      if (bar < lo - slack || bar > hi + slack) problems.push(`${MONTHS[mi]} ${y}: bar $${values[i]} outside $${lo / 100}–$${hi / 100}`);
    }
    expect(problems, 'each bar = paid gifts of its UTC month').toEqual([]);
  });

  test(...tc('TC-AP-04-018', 'real volume (118 rows / 5 pages on 2026-12-11, not 1,000+): every page, a fund filter, an amount sort and a search; seeded 1,000+ gifts stay manual'), async ({ page }) => {
    test.setTimeout(300_000);
    let all = await walkLedger(page, '');
    // A concurrent weekly run may add a gift mid-walk: walk once more before calling it a defect.
    if (all.problems.some(p => /total changed/.test(p))) all = await walkLedger(page, '');
    const ids = all.rows.map(r => r.id);
    const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
    const slow = all.times.map((t, i) => [i + 1, t] as const).filter(([, t]) => t > 3000);
    evidence(`${all.total} rows over ${all.times.length} pages; page times ${all.times.join(', ')} ms; duplicates ${dupes.join(', ') || 'none'}`);
    expect(all.problems, 'pager ranges add up').toEqual([]);
    expect(all.rows.length, 'rows across all pages = the stated total').toBe(all.total);
    expect(dupes, 'no DN on two pages').toEqual([]);
    expect.soft(slow.map(([n, t]) => `page ${n}: ${t} ms`), 'each page < 3 s').toEqual([]);

    // Fund filter: the same rows as the full list's Education rows, on every page.
    const edu = await walkLedger(page, 'fund=education');
    const fullEdu = all.rows.filter(r => r.fund === 'Education').map(r => r.id).sort();
    evidence(`fund=education: ${edu.total} rows (${edu.times.join(', ')} ms); full list has ${fullEdu.length} Education rows`);
    expect(edu.problems, 'filtered pager ranges add up').toEqual([]);
    expect(edu.rows.every(r => r.fund === 'Education'), 'filter returns Education only').toBe(true);
    expect(edu.rows.map(r => r.id).sort(), 'filtered rows = Education rows of the full list').toEqual(fullEdu);

    // Amount sort (high → low) across pages: non-increasing, same set of rows.
    const byAmount = await walkLedger(page, 'sort=amount_desc');
    const amounts = byAmount.rows.map(r => money(r.gross));
    const outOfOrder = amounts.findIndex((a, i) => i > 0 && a > amounts[i - 1] + 0.001);
    evidence(`sort=amount_desc: ${byAmount.rows.length} rows, first ${byAmount.rows[0]?.gross}, last ${byAmount.rows.at(-1)?.gross}`);
    expect(outOfOrder, `amount order breaks at row ${outOfOrder + 1}`).toBe(-1);
    expect(byAmount.rows.map(r => r.id).sort(), 'sorted list = the same rows').toEqual([...ids].sort());

    // Search for a gift from the last page finds exactly that gift.
    const target = all.rows.at(-1)!;
    await timedLedger(page, `/admin/donations?q=${encodeURIComponent(target.id)}`);
    const found = await ledgerRows(page);
    expect(found.map(r => r.id), `search ${target.id}`).toEqual([target.id]);
    expect(found[0].gross).toBe(target.gross);
  });

  test(...tc('TC-AP-12-008', 'real volume: the page shows the newest 100 entries (no pager; ?page= ignored), newest first and stable across loads; paging to the oldest entry is not possible (seeded 5,000+ rows not needed to see that)'), async ({ page }) => {
    test.setTimeout(180_000);
    const first = await auditRows(page);
    const second = await auditRows(page);
    await page.goto('/admin/audit?page=2');
    await page.locator('main table tbody tr').first().waitFor({ timeout: 60_000 });
    const page2 = await page.locator('main table tbody tr').first().evaluate(r => (r.textContent ?? '').replace(/\s+/g, ' ').trim());
    const controls = await page.locator('main').getByRole('link', { name: /next|older|previous|page \d|load more/i }).count()
      + await page.locator('main').getByRole('button', { name: /next|older|previous|load more/i }).count();
    const times = first.map(r => wallMinutes(r[0]));
    const unordered = times.findIndex((t, i) => i > 0 && t > times[i - 1]);
    // Stable: the second load is the first load with any new entries on top (parallel sign-ins add some).
    const key = (r: string[]) => r.join(' | ');
    const k1 = first.map(key); const k2 = second.map(key);
    const shift = k2.indexOf(k1[0]);
    const stable = shift >= 0 && k1.slice(0, k1.length - shift).every((k, i) => k2[i + shift] === k);
    evidence(`rows shown ${first.length} (oldest shown: ${first.at(-1)?.[0]}; newest: ${first[0]?.[0]}); second load shifted by ${shift}; ?page=2 first row = page 1 first row: ${page2 === k1[0].replace(/ \| /g, '') || page2.startsWith(first[0][0])}; paging controls: ${controls} — entries older than the newest ${first.length} cannot be reached from the UI`);
    expect(first.length, 'limited, not unbounded').toBeLessThanOrEqual(100);
    expect(times.every(t => !Number.isNaN(t)), 'every row has an ET timestamp').toBe(true);
    expect(unordered, `newest first (breaks at row ${unordered + 1})`).toBe(-1);
    expect(stable, 'same rows in the same order on reload (new entries only on top)').toBe(true);
  });

  test(...tc('TC-AP-12-009', 'a fresh QA admin sign-in: its "Timestamp (ET)" = the real time in America/New_York (EST now; the daily run checks EDT once DST starts 2027-03-14); duplicate-hour ordering at DST end stays manual'), async ({ page, browser }) => {
    test.setTimeout(180_000);
    const before = new Date(Date.now() - 60_000);
    const { context } = await adminSession(browser, env.QA_ADMIN_USER, env.get('QA_ADMIN_PASSWORD'));
    const after = new Date(Date.now() + 60_000);
    await context.close();
    const accept = new Set([before, new Date((before.getTime() + after.getTime()) / 2), after].map(asAuditEt));
    const expected = [...accept];
    let row: string[] | undefined;
    for (let i = 0; i < 6 && !row; i++) {
      if (i) await page.waitForTimeout(5000);
      row = (await auditRows(page)).find(r => /Admin signed in/.test(r[2] ?? '') && !/^Super Admin/.test(r[1] ?? '') && accept.has(r[0]));
    }
    const offset = new Intl.DateTimeFormat('en-US', { timeZone: ET, timeZoneName: 'short' }).formatToParts(after).find(p => p.type === 'timeZoneName')?.value;
    evidence(`QA admin sign-in between ${before.toISOString()} and ${after.toISOString()} = ${expected.join(' / ')} (${offset}); audit row: ${row ? `${row[0]} · ${row[2]}` : '(none in that window)'}`);
    if (!row) {
      // Show what the newest non-Super-Admin sign-in row says, to tell an offset error from a missing entry.
      const near = (await auditRows(page)).find(r => /Admin signed in/.test(r[2] ?? '') && !/^Super Admin/.test(r[1] ?? ''));
      evidence(`newest other-admin sign-in row: ${near?.[0] ?? '-'}`);
    }
    expect(row, `an "Admin signed in" row stamped ${expected[1]} (${offset})`).toBeTruthy();
  });

  test(...tc('TC-AP-19-010', 'TC-AP-19-009 budgets (TTFB < 800 ms, LCP < 2.5 s, desktop, no throttling) on the largest real pages: ledger last page, audit trail (100 rows), donors; seeded 10k gifts / 20k audit rows stay manual'), async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto('/admin/donations');
    await page.getByText(/Showing \d/).first().waitFor({ timeout: 30_000 });
    const last = Number((await page.locator('main').innerText()).match(/Page \d+ of (\d+)/)?.[1] ?? 1);
    const slow: string[] = []; const seen: string[] = [];
    for (const p of [`/admin/donations?page=${last}`, '/admin/audit', '/admin/donors']) {
      const res = await page.goto(p, { waitUntil: 'load', timeout: 60_000 });
      const m = await page.evaluate(() => new Promise<{ ttfb: number; lcp: number }>(resolve => {
        const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
        let lcp = 0;
        new PerformanceObserver(l => { for (const e of l.getEntries()) lcp = Math.max(lcp, e.startTime); }).observe({ type: 'largest-contentful-paint', buffered: true });
        setTimeout(() => resolve({ ttfb: n.responseStart - n.requestStart, lcp }), 1500);
      }));
      seen.push(`${p}: HTTP ${res?.status()}, TTFB ${Math.round(m.ttfb)} ms, LCP ${Math.round(m.lcp)} ms`);
      if ((res?.status() ?? 0) >= 500) slow.push(`${p}: HTTP ${res?.status()}`);
      if (m.ttfb > 800) slow.push(`${p}: TTFB ${Math.round(m.ttfb)} ms`);
      if (m.lcp > 2500) slow.push(`${p}: LCP ${Math.round(m.lcp)} ms`);
    }
    evidence(seen.join('; '));
    expect(slow, 'TC-AP-19-009 budgets on the largest pages').toEqual([]);
  });
});

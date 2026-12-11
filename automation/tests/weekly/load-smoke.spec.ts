import { request as pwRequest } from '@playwright/test';
import { test, expect, tc } from '../../src/fixtures/test';
import { env } from '../../src/config/env';
import { PUBLIC_PATHS } from '../../src/pages/public/PublicPages';

/**
 * WEEKLY capped load smoke (owner decision 2026-12-11, NOTES Section 10): 60 s at 5 requests/s in total, signed out,
 * public GET pages only. No donate action (it would create Stripe sessions and Pending ledger rows), no /api/chat
 * (model calls), no POSTs. The doc's full campaign-peak test (50 req/s on /donate + the donate action, 5 req/s chat,
 * 10 min, webhook/ledger checks) stays manual until a separate environment exists.
 */
const RATE = 5;             // requests per second, all pages together
const SECONDS = 60;
const TIMEOUT = 10_000;     // a request slower than this counts as an error
const evidence = (description: string) => { test.info().annotations.push({ type: 'evidence', description }); console.log(`[evidence] ${test.info().title.slice(0, 12)} ${description}`); };

test.describe('Load smoke (public GET pages, capped)', () => {
  test(...tc('TC-BS-12-007', `capped smoke: ${SECONDS} s at ${RATE} req/s on public GET pages (${PUBLIC_PATHS.length} pages), signed out; no donate action, no chat; the full 50 req/s / 10 min campaign test stays manual (needs a separate environment)`), async () => {
    test.setTimeout((SECONDS + 60) * 1000);
    const api = await pwRequest.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } });
    const results: { path: string; ms: number; status: number }[] = [];
    const inflight: Promise<void>[] = [];
    const start = Date.now();
    const total = RATE * SECONDS;
    try {
      for (let i = 0; i < total; i++) {
        // Fixed schedule (open model): request i leaves at start + i/RATE s, whether or not earlier ones returned.
        const due = start + (i * 1000) / RATE;
        const wait = due - Date.now();
        if (wait > 0) await new Promise(r => setTimeout(r, wait));
        const path = PUBLIC_PATHS[i % PUBLIC_PATHS.length];
        const t0 = Date.now();
        inflight.push(api.get(path, { timeout: TIMEOUT, maxRedirects: 5 })
          .then(async r => { await r.body(); results.push({ path, ms: Date.now() - t0, status: r.status() }); })
          .catch(() => { results.push({ path, ms: Date.now() - t0, status: 0 }); }));
      }
      await Promise.all(inflight);
    } finally { await api.dispose(); }
    const elapsed = (Date.now() - start) / 1000;
    const ms = results.map(r => r.ms).sort((a, b) => a - b);
    const pct = (p: number) => ms[Math.min(ms.length - 1, Math.ceil((p / 100) * ms.length) - 1)];
    const errors = results.filter(r => r.status === 0 || r.status >= 400);
    const byPath = PUBLIC_PATHS.map(p => {
      const xs = results.filter(r => r.path === p).map(r => r.ms).sort((a, b) => a - b);
      return `${p} p95 ${xs[Math.ceil(0.95 * xs.length) - 1]} ms`;
    });
    const errorRate = errors.length / results.length;
    evidence(`${results.length} requests in ${elapsed.toFixed(1)} s (${(results.length / elapsed).toFixed(2)} req/s); p50 ${pct(50)} ms, p95 ${pct(95)} ms, max ${ms.at(-1)} ms; errors ${errors.length} (${(errorRate * 100).toFixed(2)} %)${errors.length ? `: ${[...new Set(errors.map(e => `${e.path} ${e.status || 'timeout/network'}`))].slice(0, 6).join(', ')}` : ''}`);
    evidence(`per page: ${byPath.join('; ')}`);
    expect(results.length, 'every scheduled request completed').toBe(total);
    expect(errorRate, 'error rate < 1 %').toBeLessThan(0.01);
    expect(pct(95), 'p95 < 1.5 s').toBeLessThan(1500);
  });
});

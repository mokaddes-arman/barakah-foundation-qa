# Barakah QA automation

Playwright + TypeScript regression suite for https://barakahfoundationusa.com, built with the Page Object Model.
Every test is one documented test case (`TC-*` in [`docs/qa/04-test-cases`](../docs/qa/04-test-cases/)). Titles, priority, type, steps and expected results come from those docs, so the code and the docs can't drift apart.

After each run you get:

| File (in `reports/run-<date>-<time>/`) | What it is |
|---|---|
| `dashboard.html` | Opens automatically. KPIs, status split, results by portal, priority and type, pass-rate trend, failures, a filterable results table, bugs and doc coverage. Works offline and in light/dark mode. |
| `test-report.xlsx` | Sheets: **Summary**, **Results** (one row per test, with actual vs expected), **Bugs**, **Coverage** (every documented case: automated or not, last status). |
| `bug-report.html` / `bug-report.md` | One entry per failed test: severity, steps to reproduce, expected (from the docs), actual, environment, screenshot (embedded in the HTML). |
| `playwright-html/` | Playwright's own report with traces for failed tests. |
| `results.json` | Raw data behind all of the above (also feeds the trend chart). |

`reports/index.html` always redirects to the latest dashboard. `npm run report:open` reopens it.

## Setup

```bash
cd automation
npm install
npx playwright install chromium
```

Credentials are read from the workspace `.env` (one level up, `KEY:value` format). Real environment variables override the file, which is useful in CI. The suite needs `BASE_URL`, `ADMIN_USER`, `ADMIN_PASSWORD`, `QA_ADMIN_USER`, `ORG_EMAIL`, `ORG_PASSWORD` and `ORG_LEGAL_NAME`. Values are never printed, and the reporter scrubs them from error text.

## Running

```bash
npm test                 # everything (≈7 min, 3 workers)
npm run test:public      # one project: public | api | donor | org | admin
npm run test:smoke       # P1 cases only
npm run test:security    # lockout / rate-limit checks only (≈35 min, locks QA accounts; never alongside other runs)
npm run test:org-write   # WEEKLY record-creating org flows: registers one "QA Reg <date>" org, walks its lifecycle, closes it
npx playwright test --grep TC-OP-02-001        # one case
OPEN_DASHBOARD=0 npm test                      # don't open the browser at the end
```

## How results are counted

- **Passed / Failed / Skipped** are the final outcome after retries (`retries: 1`). **Flaky** means it failed once, then passed on retry. Flaky tests count as passed in the pass rate but are listed separately and are **not** filed as bugs.
- **Pass rate** = (passed + flaky) ÷ executed. Skipped tests aren't counted.
- **Skipped** always carries a reason, e.g. "Not applicable: 1 published profile exists" or "Blocked: authentication setup failed".
- **Bugs:** every failed test becomes `BUG-<area>-<module>-<nnn>`. The ID is stable across runs, so the same bug keeps the same ID.
  - **Product defect:** an assertion about the documented expected result failed.
  - **Needs triage:** the test couldn't finish (timeout, missing element, network), or a **Performance** budget was missed. Live-site timings vary between runs, so file a performance bug only when it repeats. Check whether the site or the test is at fault before filing.
  - **Severity:** P1 + Security/API → Critical · P1 → High · P2 → Medium · P3 → Low.

## Layout

```
playwright.config.ts        projects: setup → public, api, donor, org, admin
src/config/                 env loader (.env), paths
src/pages/                  Page Object Model
  BasePage.ts               open(), h1, main, skip link, meta helpers, PasswordField
  components/SiteChrome.ts  SiteHeader, SiteFooter, ChatWidget
  public/ donor/ org/ admin/   one class per page (DonatePage, OrgChildrenPage, RecipientsPage, …)
src/fixtures/test.ts        page-object fixtures, LOGGED_OUT helper
src/utils/                  catalog (docs parser + tc()), axe helper, layout/overflow helpers
tests/setup/auth.setup.ts   one admin + one QA-org sign-in per run → .auth/*.json
tests/<project>/*.spec.ts   specs
reporters/qa-reporter.ts    builds dashboard, xlsx, bug reports
```

## Adding a test

1. Make sure the case exists in `docs/qa/04-test-cases/*.md`. `tc()` throws if the ID is unknown.
2. Add or extend a page object. Selectors live in `src/pages`, never in specs.
3. Write the spec:

```ts
import { test, expect, tc } from '../../src/fixtures/test';

test(...tc('TC-OP-09-001'), async ({ orgMessages }) => {
  await orgMessages.open();
  await expect(orgMessages.send).toBeVisible();
});
```

`tc(id, note?)` sets the title `"<id> <doc title>"`, tags (`@P1 @Security @OP`) and the annotation the reporter uses. The optional note appears as "Scope" in the reports, which is useful when only part of a case is automated.

## Write probes and clean-up

- **Validation probes** (`tests/org/org-validation.spec.ts`, daily) send inputs the site must refuse, using capture-and-replay (`src/utils/multipart.ts`): the UI builds a real request, it is aborted before it leaves the browser, then a modified copy is re-sent. Replaced parts keep their position (Next.js ignores parts after the root `0` part). A no-cookie replay must use a context with an explicitly empty `storageState`, because inside the runner `request.newContext()` otherwise inherits the project's session.
- Each probe carries a unique marker. If the site wrongly accepts one, the test fails and the `afterAll` un-queues the stray record: probe submissions are **returned**, probe tickets **resolved** and probe documents **marked reviewed** (`returnProbeSubmissions`, `resolveProbeTickets`, `reviewProbeDocuments` in `AdminPages.ts`; QA orgs and probe texts only).
- **Weekly write flows** (`tests/org-write`, project `org-write`, `QA_ORG_WRITE=1`): one new org per run; `src/support/global-teardown.ts` makes sure it ends **Closed**. Use global teardown, not a file-level `afterAll`, for end-of-run clean-up: Playwright runs `afterAll` whenever a worker restarts after a failure.
- Never approve child submissions in automation (approval publishes them on the live site). Approval-dependent cases reuse the public QA child `QA_CHILD_SP_ID` (owner decision 2026-11-30).
- Org-portal sessions end ~30 min after sign-in (NOTES O26): keep org work within 30 min of setup, or sign in fresh.

## Safety rules (the site holds real records)

- Use only the QA accounts (`ORG_*`, `QA_ADMIN_*`). Never touch the real partner org `RO-480641A1`, child `SP-62D428DF` or real donors.
- **Never send a wrong password for `ADMIN_USER`.** 8 failures in 15 minutes lock the shared Super Admin. Negative admin-login tests use `QA_ADMIN_USER` (one attempt per run) or non-existent usernames.
- No lockout or rate-limit loops in the regression projects. They live in the opt-in `security` project (`npm run test:security`, or `QA_SECURITY=1`), which CI runs as a separate job after the regression job. It locks `QA_ADMIN_USER` and throttles `ORG_EMAIL` for about 15 minutes, so never run it while another run is in progress.
- Validation tests that submit forms use `qa-validation@example.com`, a non-deliverable address, in case a rule isn't enforced.
- Nothing is paid, uploaded, approved or deleted. Signed-in tests only view pages. Sign-out tests use their own fresh session so the shared one stays valid.

## Not automated yet (manual or needs data)

Payments through Stripe, email-dependent flows (until SMTP is verified), signed-in donor pages (needs a verified donor), org write flows (child submission, updates, documents, messages), admin write flows (create/edit/refund/delete), and the weekly security cases (chat/registration/server-action rate limits, MFA throttling). Role visibility and the RBAC server-action replay (TC-AP-18-001…009) are automated with the seeded `QA_ROLE_*` users. The **Coverage** sheet lists every case and whether it's automated.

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

**MFA on the shared Super Admin (NOTES O2).** Setup, TC-AP-01-001 and the seed script sign in as `ADMIN_USER` through `signInAdmin()`, which answers the "Check your authenticator" step when it appears. Before (or right after) turning on MFA for `ADMIN_USER` in Admin → Security, save the **setup key** shown there (base32, shown once) as `ADMIN_TOTP_SECRET` in `.env` and as a GitHub repository secret. Without it, setup stops with "asks for an MFA code: add ADMIN_TOTP_SECRET". `QA_ADMIN_USER` can't stand in for it: the security job locks that account on purpose.

## Running

```bash
npm test                 # everything (≈7 min, 3 workers)
npm run test:public      # one project: public | api | donor (+ donor-portal) | org | admin
npm run test:smoke       # P1 cases only
npm run test:security    # lockout / rate-limit checks only (≈35 min, locks QA accounts; never alongside other runs)
npm run test:org-write   # WEEKLY record-creating org flows: registers one "QA Reg <date>" org, walks its lifecycle, closes it
npx playwright test --grep TC-OP-02-001        # one case
OPEN_DASHBOARD=0 npm test                      # don't open the browser at the end
```

## How results are counted

- Owner rules (2026-12-14): **no retries, no skips, nothing silently not run.** A test that cannot run (an earlier case failed, its data or session is missing, its setup/provision dependency failed) **fails with the reason** (`failIf()` in `src/utils/blocked.ts`; the reporter also turns a test with no result into a failure). So every result is Passed or Failed.
- **Pass rate** = passed ÷ executed.
- **Merged report counts documented cases, not test rows** (2026-12-21). Each case has exactly one row: a case run in several projects keeps its worst result (a failure in any run counts), and a case proven inside another case's test (`tc(id, note, [covered…])`) gets its own row with that test's result and its own bug. Totals: documented cases (= the catalog, 972) = run by automation + manual-only + yearly-only.
- **A gift paid but not recorded (NOTES O40) is a failure of the case, not "blocked"** (owner decision 2026-12-17, applied 2026-12-21): a case that needs an earlier case's paid gift waits once more for it (`recorded()` in `weekly/payments.spec.ts`, `recordedGift()` in `weekly/donor-payments.spec.ts`) and then fails with an assertion (Product defect). It is "Blocked" only when the earlier case never paid.
- **Bugs:** every failed test becomes `BUG-<area>-<module>-<nnn>`. The ID is stable across runs, so the same bug keeps the same ID. Each bug gets exactly **one class** (`classify()` in `reporters/lib/model.ts`; the merge step re-applies it to every job's bugs). There is no "Needs triage" bucket any more:
  - **Product defect:** the site did not meet the documented expected result (an assertion, a performance budget, or a check the test made itself). File it for the developers.
  - **Blocked by another failure:** the case needed state from an earlier case or setup step that failed. The bug names the root bug (`Blocked by BUG-…`); fixing that one fixes this one.
  - **Precondition not met:** staging lacks the data or state the case needs, or the feature it checks does not exist ("Not applicable", "Not supported", "No paid gift on the QA donor"). Fix the QA data or confirm the case with the owner.
  - **Test automation issue:** the test could not drive the page (timeout, missing element, script error) or no CI job reported the case. The automation must be updated.
  - **Environment issue:** network, DNS or a third-party outage. Re-run.
  - **Severity:** P1 + Security/API → Critical · P1 → High · P2 → Medium · P3 → Low.

## CI (GitHub Actions)

Owner design 2026-12-26: the cases run in **batches of about 30 related cases, one after another**. `scripts/build-batches.cjs` builds `ci/batches.json` from the real test list and **generates** the three workflows below; re-run it (`node scripts/build-batches.cjs`) after adding, moving or renaming tests, and never edit the generated files by hand.

| Workflow | When | What |
|---|---|---|
| `main-push.yml` "QA regression" | every push to main (not docs-only) | session preflight > the **regular** batches R01…R32 > one merged report, mailed bugs-only |
| `qa-slow.yml` "QA slow cases" | by hand | the long-running cases (`slow-cases.json`), batches S.., own report `[Slow cases]` |
| `qa-payment.yml` "Payment" | by hand, type `STRIPE` to confirm | every Stripe case (`ci/stripe-live.json`), batches P.. with `QA_STRIPE=1`, own report `[Payment]`. Stripe is live: sandbox or owner approval only |
| `qa-audit-gaps.yml` | every push to main | the audit-report cases (project `audit`) |
| `qa-lockout.yml` | by hand | lockout / rate-limit checks (lock QA accounts ~15 min) |
| `qa-year-end.yml` | by hand (schedule off, Stripe live) | TC-DP-13-013 |

- **Batches.** A case is in exactly one group: payment first, then slow, else regular (no duplicates). Related cases are never split, even past 30: a read-only batch keeps each module (project + spec file + TC-XX-NN) whole, a record-creating batch keeps each spec file whole (its tests run in order). Each batch is one job of the reusable `qa-batch.yml` (one reusable workflow called once per batch keeps the run inside GitHub's reusable-workflow limits). Every batch signs in once (setup project), so expect about 2–3 minutes of start-up per batch.
- **Run batches locally like CI:** `node scripts/run-batches-local.cjs` (all regular), `... slow`, or `... R05 R18`. Output and the merged report: `local-batches/<stamp>/report`. Payment batches never run locally. One batch by hand: `eval "$(node scripts/batch-args.cjs R07)" && npx playwright test $QA_BATCH_ARGS --grep "$QA_BATCH_GREP"`.
- **Report.** The regression report lists slow, payment, lockout and audit cases as **Skipped on purpose** with their reason (`QA_SKIP_RULES` of `reporters/merge-reports.ts`); the slow and payment reports are scoped to their own cases (`ci/scope-slow.json`, `ci/scope-payment.json`).
- **Audit gaps** (`tests/audit/`, `QA_AUDIT=1`, `npm run test:audit`) have no setup dependency (public pages logged out; the receipt case signs the QA donor in itself) and mail with the prefix "[Audit gaps]".
- **Stripe is live (production) since 2026-12-26.** The specs in `ci/stripe-live.json` are ignored unless `QA_STRIPE=1`, `openCheckout()` refuses without it, and `payWithCard()` refuses live sessions. Manual checklist: [`docs/qa/09-stripe-manual-tests.md`](../docs/qa/09-stripe-manual-tests.md).
- **QA accounts (17, all in `.env` and in the repository secrets of both repos):** Super Admin `ADMIN_USER`, QA admin `QA_ADMIN_USER` (Board / Auditor), 7 role users `QA_ROLE_*` (`QA_ADMIN2_*` = qa_board), orgs `ORG_*` (A), `ORG_B_*`, `QA_FRESH_ORG_1_*`, `QA_FRESH_ORG_2_*`, `QA_PW72_ORG_*`, donors `DONOR_*`, `QA_DONOR_B_*`, `QA_DONOR_C_*`. Re-create after a database reset: `node scripts/seed-test-data.cjs` (role users, Org B, QA child) and `npx playwright test --project=provision` (fresh / 72-byte orgs, donors B and C); the main org/donor/QA admin are registered with the `.env` values. Per-run accounts (unverified, sessions, one-time donors, weekly "QA Reg" org, temporary admins) are created by the tests.
- **Secrets.** The workflows rebuild `.env` from ALL repository secrets, so every `.env` key needs a matching secret (set them with `gh secret set NAME --repo <owner>/<repo>`, value on stdin). Mail: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`. Recipients: repository variable `BUG_REPORT_TO` (comma-separated; default in `qa-report.yml`). Try a mail locally with `node scripts/send-bug-report.cjs <mergedReportDir> --dry` (writes a preview, sends nothing).
- **New QA accounts → secrets.** When a run creates a QA account (fresh org, extra verified donor via the QA Gmail over IMAP, boundary org …), `recordNewAccount()` writes `new-qa-accounts/<tag>.json`, and the job step "Save new QA accounts as repository secrets" (`scripts/store-account-secrets.cjs`) stores `QA_<TAG>_EMAIL` / `QA_<TAG>_PASSWORD`. A stored secret wins over the derived value (`src/config/accounts.ts`). GITHUB_TOKEN cannot write secrets, so this needs the repository secret **`QA_SECRETS_TOKEN`**: a fine-grained personal access token for this repository only, permission "Secrets: Read and write". Without it the credentials go to the private `qa-new-accounts-*` artifact (7 days) instead.
- **Carry-over files** (1-hour-old email links, donor-payments refunds still owed) live in `QA_CARRY_DIR` (default: the temp folder). The write-flow jobs keep `automation/.carry` between runs with `actions/cache`.
- **Report fallback.** When the artifact quota blocks an upload, the part goes to branch `qa-report-parts` under `run-<run id>/` (the run id, not the run number, which restarts per workflow and once mixed a Dec-13 report into a Dec-14 merge).

## Layout

```
playwright.config.ts        projects: setup → public, api, donor, donor-portal, org, admin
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
- The weekly project also runs `tests/weekly/` (public site): Stripe Checkout sessions (each leaves one unpaid "Pending" ledger row), contact submissions (throttle-aware, rows deleted afterwards) and chat conversations (paid model calls, ~9 per run).
- Stripe payments (owner decision 2026-12-03): `tests/weekly/payments.spec.ts` pays $1 sandbox sessions with Stripe **test cards through the hosted form** (`StripeCheckout.payWithCard`, `answer3ds`), on the alias `+pay@`, and checks results **on the site** (ledger, gift detail, funds, overview, audit). It refuses live sessions and stops if Stripe shows a CAPTCHA or hides the form (never bypassed). Teardown full-refunds every confirmed gift of the automation aliases (`refundQaGifts`) and cancels their test subscriptions. Shared state between its tests lives in a per-run temp file (Playwright restarts the worker after a failure).
- Fund distributions (owner decision 2026-12-07, "weekly $0.01 + QA float"): `tests/weekly/distributions.spec.ts` records **one** $0.01 Education distribution per run to **QA Test Organization (RO-3E03AEEA) only**, lets QA Org A confirm receipt, and checks balances, audit, isolation and the org view. Distributions **cannot be deleted**, so the money comes from a **QA float** (`src/data/float.ts`: Education $2, Zakat $1) that teardown's `refundQaGifts(…, QA_FLOAT)` never refunds (it skips a gift when refunding it would take its fund below the float). Every other case is a refused probe (captured request, aborted, replayed altered, purpose "QA <stamp> probe …"). If the float runs out, TC-AP-05-007 skips with "QA float exhausted": top it up with one $1 sandbox Education gift on a QA alias. Never select the real partner RO-480641A1.
- Approving publishes a child on the public site. Since 2026-12-03 (owner decision, reversing 2026-11-30) automation **may approve QA org submissions** labelled "QA TEST PROFILE" so approval-dependent cases can pass. Never the real child `SP-62D428DF` or anything from the partner org `RO-480641A1`.
- Stripe: `STRIPE_SECRET_KEY` is a **sandbox** key (`sk_test_`) of the site's own Stripe account; never print it. `src/utils/stripe.ts` refuses any other key and only reads (sessions, line items, webhook endpoints, events) or **expires** open test sessions. `tests/weekly/stripe-sandbox.spec.ts` (skipped without the key) opens $1 sessions on the `+stripe@` alias, checks what the site sent Stripe and expires them; teardown expires any open session of the `+checkout@`/`+formula@`/`+stripe@` aliases. In CI add `STRIPE_SECRET_KEY` as a repository secret.
- Org-portal sessions end ~30 min after sign-in (NOTES O26): keep org work within 30 min of setup, or sign in fresh.
- **Weekly admin writes** (`tests/weekly/admin-*.spec.ts`), all marked with the run stamp and undone by the spec's `finally` or by global teardown:
  - Site Content / Custom Code / Settings: every change is restored in `finally`; snippets labelled `QA <stamp>` are deleted. Menu moves go one slot per keyboard lift (several arrows in one lift scrambled the public menu once).
  - Users & Roles: temporary users `qa_tmp_`, `qa_tmpx_`, `qa_short_` plus `<short>` are soft-deleted; Finance is reset to default.
  - MFA (`admin-mfa.spec.ts`): only on a temporary user `qa_tmpm_<short>` (MFA enabled, then soft-deleted). The login limit is per username, so its brute-force case can't lock anyone else.
  - Records (`admin-records.spec.ts`): beneficiaries **cannot be deleted**, so a run creates one `QA-Weekly <stamp>` beneficiary that is never public; validation probes replay saves of that record instead of creating new ones; teardown sets every `QA-(Weekly|Probe) <stamp>` beneficiary rejected/ineligible and the run's sponsorships inactive. One `QA Adm <stamp>` org per run ends Closed. The public QA child is edited only for exposure/XSS checks and restored in `finally`.

## Safety rules (the site holds real records)

- Use only the QA accounts (`ORG_*`, `QA_ADMIN_*`, `DONOR_*`). Never touch the real partner org `RO-480641A1`, child `SP-62D428DF` or real donors.
- **Never send a wrong password for `ADMIN_USER`.** 8 failures in 15 minutes lock the shared Super Admin. Negative admin-login tests use `QA_ADMIN_USER` (one attempt per run) or non-existent usernames.
- No lockout or rate-limit loops in the regression projects. They live in the opt-in `security` project (`npm run test:security`, or `QA_SECURITY=1`), which CI runs as a separate job after the regression job. It locks `QA_ADMIN_USER` and throttles `ORG_EMAIL` for about 15 minutes, so never run it while another run is in progress.
- Validation tests that submit forms use `qa-validation@example.com`, a non-deliverable address, in case a rule isn't enforced.
- Daily projects pay, upload, approve or delete nothing (weekly sandbox payments are the exception above). Signed-in tests only view pages. Sign-out tests use their own fresh session so the shared one stays valid.

## Not automated yet (manual or needs data)

Webhook idempotency/resend (Stripe Dashboard only), test-clock renewals, receipt email content, email-dependent flows (until SMTP is verified), and ledger writes (refunds, distributions, fund transfers). Role visibility and the RBAC server-action replay (TC-AP-18-001…009) are automated with the seeded `QA_ROLE_*` users. The **Coverage** sheet lists every case and whether it's automated.

### Donor portal (signed in)

The QA donor (`DONOR_EMAIL`, D-35390) was verified by the owner on 2026-12-08. The setup project signs it in and saves `.auth/donor.json` (`DONOR_STATE`). If that sign-in fails, it saves an empty state, so admin/org runs are never blocked, and the donor specs skip with "Blocked: QA donor not signed in".
- `donor-portal` (daily, read-only): `tests/donor/donor-portal.spec.ts`. The logged-out auth pages stay in the `donor` project.
- `tests/weekly/donor-writes.spec.ts` (org-write project): ticket round trip, profile, preferences and a password change. Each change is restored. The password test runs last; it writes a recovery file (`<tmp>/barakah-donor-password-recovery.json`) before changing anything, puts the password back through `POST /api/auth/change-password`, and re-saves `DONOR_STATE`. If a run dies mid-way, the next run restores the password first.
- Payments, recurring pause/cancel and refunds are not automated on this donor, because teardown never refunds its address.

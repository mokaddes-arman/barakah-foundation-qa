# Daily manual checklist: rate limiting & lockout

**Automated since 2026-11-30 (owner decision):** the daily cases below run in the Playwright `security` project ([automation/tests/security/rate-limits.spec.ts](../../automation/tests/security/rate-limits.spec.ts)). CI runs it as a separate job **after** the regression job; locally use `npm run test:security`. It never runs inside `npm test`, because it locks `QA_ADMIN_USER` and throttles `ORG_EMAIL` on purpose. Thresholds, messages and recovery times are written to the reports as evidence. The weekly cases are still manual. Use the steps below as the manual fallback, or to investigate a failure.

**Who:** one QA engineer, once a day, on https://barakahfoundationusa.com (designated staging, 2026-11-27).
**Time:** about 30 minutes, most of it waiting out the cool-downs. Do the admin block first, then work through the rest while its 15-minute lock runs.
**Why it was manual:** these cases deliberately trigger lockouts and throttling, so they're kept out of the regression suite.

## Ground rules
- Use **only** QA accounts from `.env`: `QA_ADMIN_USER` / `QA_ADMIN_PASSWORD`, `ORG_EMAIL` / `ORG_PASSWORD`.
- **Never** use `ADMIN_USER` (the shared Super Admin). Locking it locks out the team for 15 minutes.
- Never use the real partner org (`RO-480641A1`) or real donors.
- Use a normal browser at normal speed. The point is to confirm the limit exists and recovers, not to load-test.
- If anything behaves unexpectedly (no limit, a 500 error, or the limit never lifts), stop and log it. Don't keep retrying.

## Cases to run each day

| # | Case | Account | Steps | Pass if |
|---|---|---|---|---|
| 1 | **TC-AP-01-007** Admin lockout after 8 failures | `QA_ADMIN_USER` | 1. `/admin/login`: enter a wrong password 8 times.<br>2. 9th attempt with the **correct** password.<br>3. Note the time. | Step 2 is refused with a rate-limit message even though the password is right. Audit Trail shows "Admin sign-in failed" entries. |
| 2 | **TC-AP-01-008** Limit is per username | A second QA admin (`QA_ADMIN2_USER`, see *Setup*) | While #1 is locked, sign in as the second QA admin from the same browser. | Signs in normally. Sign out afterwards. |
| 3 | **TC-AP-01-007** (recovery) | `QA_ADMIN_USER` | 15+ minutes after step 3 of #1, sign in with the correct password. | Signs in. Sign out. |
| 4 | **TC-OP-02-007** Org sign-in throttling | `ORG_EMAIL` (+ `ORG_B_EMAIL` as the "other org") | 1. `/organization/login`: wrong password 10 times.<br>2. Correct password straight away.<br>3. Sign in as Org B.<br>4. Correct password after the cool-down. | A neutral message appears after a threshold (record the count). Step 2 is refused while throttled, step 3 works, step 4 works. Audit shows "Organization sign-in failed" (TC-AP-12-005). |
| 5 | **TC-OP-03-012** Reset-request throttling | `ORG_EMAIL` | `/organization/forgot-password`: request a reset 10 times within a minute. | Throttled after a few. The same neutral message every time. Mailbox receives only a few emails (once SMTP is live). |
| 6 | **TC-BS-04-011** Contact honeypot | none | In DevTools, show "Company website", fill it plus a valid form (`QA-honeypot <date>`), submit. | Neutral response. **No** new row in Admin → Contact. |
| 7 | **TC-BS-04-015** Contact form limit | none | Submit 10 valid messages (`QA-ratelimit <date> #n`) within a minute. | Throttled after a sane threshold with a friendly message. Delete the QA rows in Admin → Contact afterwards. |

## Run weekly, not daily
These create cost or records at volume, so run them once a week (or before a release) with the team's approved tool, still using QA accounts only:

| Case | Why not daily |
|---|---|
| **TC-BS-07-017** Chat rate limiting | Every request costs AI-model usage |
| **TC-OP-01-026** Registration spam throttling | Each success creates a pending org that Compliance sees |
| **TC-OP-12-011** Server-action rate limiting | Can flood admin queues with QA updates |
| **TC-AP-01-018** MFA code throttling | Needs MFA enrolled on the QA admin first (see *Setup*) |

## Deferred
Donor cases (**TC-DP-03-017**, **TC-DP-14-005**, **TC-DP-02-009**) wait for SMTP and a verified QA donor.

## Setup (once)
1. ~~Create a second QA admin~~ Done 2026-11-27: `QA_ADMIN2_USER` / `QA_ADMIN2_PASSWORD` in `.env` (= `qa_board`, Board / Auditor).
2. For TC-AP-01-018: sign in as `QA_ADMIN_USER`, enrol MFA in `/admin/security`, and keep the setup key with the team's secrets, not in docs.

## Daily log
Copy this block for each day (or keep it in a sheet) and send it in. Results get recorded against the TC IDs and any failures go into NOTES.md.

| Date | Tester | Case | Threshold seen | Message shown | Recovered after | Result | Notes |
|---|---|---|---|---|---|---|---|
| | | TC-AP-01-007 | | | | Pass / Fail | |
| | | TC-AP-01-008 | — | — | — | Pass / Fail | |
| | | TC-OP-02-007 | | | | Pass / Fail | |
| | | TC-OP-03-012 | | | — | Pass / Fail | |
| | | TC-BS-04-011 | — | | — | Pass / Fail | |
| | | TC-BS-04-015 | | | | Pass / Fail | |

# CLAUDE.md

This workspace is the **QA / test documentation** repo for the Barakah Foundation USA web platform (https://barakahfoundationusa.com). It contains no application source code.

- **Read [NOTES.md](NOTES.md) first.** It holds facts about the system, domain rules, environment state, findings and TODOs.
- **Update NOTES.md** whenever you learn something new about the app, find a bug, or change the docs: add a dated row to *Findings* or *Changelog*, and update *Current state* if it changed.
- Automated suite: [automation/](automation/README.md) (Playwright + TS + POM). Tests are named by TC ID via `tc()`, which reads `docs/qa/04-test-cases`, so add a case to the docs before automating it. Follow the safety rules in automation/README.md (never send a wrong password for `ADMIN_USER`).
- QA docs live in [docs/qa/](docs/qa/README.md). Keep IDs consistent (`BS/DP/AP/OP` features → `US-*` stories → `TC-*` cases).
- `.env` uses `KEY:value` lines and contains real admin credentials. Never print, commit or copy secret values into docs. Refer to them as `${ADMIN_PASSWORD}` etc.
- **2026-11-27:** the owner designated https://barakahfoundationusa.com as **staging**. Testing writes is allowed, but **only with the QA accounts in `.env`** (`ORG_*`, `QA_ADMIN_*`, `DONOR_*`). It still holds real records that must never be used or changed: partner org `RO-480641A1`, child `SP-62D428DF`/`SUB-7CF2500B`, and the donor who signed up 2026-11-25. Never run failed-login or lockout tests against `ADMIN_USER` (the shared Super Admin).
- QA test accounts: org "QA Test Organization" `RO-3E03AEEA` (approved). QA admin `QA_ADMIN_USER` (created by the owner). Donor `DONOR_EMAIL` (registration submitted, unverified until SMTP is on).

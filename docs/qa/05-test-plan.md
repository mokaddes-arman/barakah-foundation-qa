# Test Plan — Barakah Foundation USA Web Platform

| Item | Value |
|------|-------|
| Document version | 1.1 |
| Date | 2026-11-27 (v1.0 2026-11-25) |
| Application | barakahfoundationusa.com: Public site, Donor Portal, Admin Portal, Recipient Organization Portal |
| Build observed | Next.js App Router build live on 2026-11-25 |
| Payments | Stripe **test mode** (sandbox); live charges disabled |

## 1. Purpose
Define the scope, approach, resources, schedule and criteria for verifying that the Barakah Foundation platform correctly takes donations, keeps restricted and Zakat funds separate, protects donor and beneficiary data, and gives staff role-appropriate administrative control.

## 2. References
| Doc | Path |
|-----|------|
| Feature lists | [01-features/base-site.md](01-features/base-site.md) · [donor-portal.md](01-features/donor-portal.md) · [admin-portal.md](01-features/admin-portal.md) · [organization-portal.md](01-features/organization-portal.md) |
| Coverage gap review | [06-coverage-gap-analysis.md](06-coverage-gap-analysis.md) |
| User flows | [02-user-flows.md](02-user-flows.md) |
| User stories | [03-user-stories.md](03-user-stories.md) |
| Test cases | [04-test-cases/](04-test-cases/): 972 cases (Base 222 · Donor 212 · Admin 305 · Org 233; 371 P1) |
| Project notes / findings log | [../../NOTES.md](../../NOTES.md) |

## 3. Scope

### 3.1 In scope
| Surface | Modules |
|---------|---------|
| Public site | Navigation, Home, About, Zakat, Sponsor-a-Child, Transparency, Financial Reports, Contact, **Donate/Checkout**, 9 Policies, AI Assistant, SEO/OG, custom-code rendering |
| Donor Portal | Register (email/Google), email verification, login/route guard, forgot/reset password, Overview, Donations, Sponsorships, Recurring, Documents, Support, Account, logout |
| Admin Portal | Auth/MFA/rate limit, Overview, Donors, Donations Ledger & refunds, Fund Accounting & Distributions, Beneficiaries (+submissions/updates), Sponsorships, Recipient Orgs, Contact, Support Inbox, Reporting (preview), Audit Trail, Users & Roles (RBAC), Site Content/SEO, Custom Code, Email Accounts, Settings |
| Org Portal | Register (+ consent), login/session, forgot/reset password, due-diligence lifecycle (pending / approved / enhanced monitoring / suspended / closed), account switch-off, child profile submissions (photo + consent uploads), quarterly updates, funds received, documents, messages / safeguarding concerns, profile |
| Integrations | Stripe Checkout + webhooks + subscriptions + refunds · SMTP (Hostinger) emails · Google OAuth · AI chat API |

### 3.2 Out of scope
- Stripe's and Google's own internal behaviour (we only test our integration points).
- Live-mode payments with real cards.
- Load/stress testing beyond a basic smoke check and the page-speed budgets in §4 (separate engagement if needed).
- Full WCAG audit by a certified auditor. We test against WCAG **2.2 AA** with the Accessibility cases in every module, plus axe and screen-reader smoke checks.
- Report generation (AP-11), which is marked "coming soon". Only the preview UI is tested.

## 4. Test approach

| Level / Type | What | How |
|---|---|---|
| **Smoke** | Every route loads (200/307), login works on all 3 portals, donate page reaches Stripe | Manual + Playwright smoke suite on every deploy |
| **Functional** | All P1/P2 cases in 04-test-cases | Manual first pass. Automate stable P1s with Playwright. |
| **Integration / E2E** | Donation → webhook → ledger → fund → portal → receipt; refund chain; org → distribution → receipt; child profile → public → sponsorship → update | Manual E2E with Stripe test dashboard + admin verification |
| **Role-based access (RBAC)** | 8 roles × 14 areas: sidebar visibility + direct-URL denial | Data-driven Playwright test per role |
| **API** | Direct calls that bypass the UI: Next.js server actions replayed with tampered payloads (mass assignment, forged ids, disallowed status transitions, missing consent), Better Auth `/api/auth/*` (sign-up password rule, session endpoint), `/api/chat`, `/api/portal/support/*`, `/api/admin/notifications`, `/api/stripe/webhook` (signature). Check status codes, error bodies (no stack traces), method handling (405), auth (401/403). | Burp Suite / browser DevTools "copy as fetch" + curl, staging only for writes |
| **Edge / boundary** | Min/max lengths, money boundaries (Stripe minimum, cents, large values), time boundaries (calendar year, DST, token expiry), Unicode/RTL/emoji, double submit, concurrency (two admins / two tabs), session expiry mid-action, status changed while a user is mid-flow | Manual, with data from the *Test-data conventions* in each case file |
| **Security** | AuthN/AuthZ, IDOR on UUID routes, open-redirect on `next=`, XSS in all free-text fields (contact, comments, beneficiary story, SEO fields), CSRF on server actions, rate limiting, session expiry/logout, soft-deleted user access, secrets not exposed (Payments page, page source), security headers | Manual + OWASP ZAP baseline (staging only) |
| **Financial accuracy** | Amounts, currency rounding, fund designation, Zakat 100% credit, refund debits, reconciliation discrepancy | Compare portal ↔ admin ↔ Stripe dashboard per transaction |
| **Data privacy & safeguarding** | Private beneficiary fields never on public site/portal/audit/JSON-LD; child photos have no EXIF/GPS and stop being served promptly after withdrawal; donor sees only own data; org sees only own records; anonymous flag | Manual inspection incl. page source, network responses, `exiftool`, cache headers |
| **File uploads** | Org photo/consent/document uploads: type by content, size, SVG/HTML refused, filename sanitising, download-only delivery (`Content-Disposition: attachment`), EICAR | Manual + proxy, staging |
| **UI / Responsive** | 320, 360, 390, 768, 1024, 1280, 1440, 1920 px; orientation change; on-screen keyboards; tables inside containers; uploads from phone camera | Chrome DevTools device modes + real Android (Chrome) / iOS (Safari) phones |
| **Cross-browser** | Chrome, Edge, Firefox, Safari (latest) | Manual on P1 flows |
| **Accessibility** | WCAG 2.2 AA: keyboard-only flows, focus visible/not obscured, labels + autocomplete, error identification and announcement, status messages, contrast, reflow at 320 px / 400% zoom, text spacing, target size, drag alternatives, timeouts, landmarks/headings, data tables | axe DevTools / Lighthouse + keyboard + NVDA (Windows) and VoiceOver (iOS) |
| **Performance** | Core Web Vitals budgets (LCP ≤ 2.5 s, CLS ≤ 0.1, INP ≤ 200 ms on mobile) for Home, Donate, Sponsor-a-Child, portal logins; TTFB; admin lists with large data | Lighthouse / PageSpeed, WebPageTest; seeded data on staging |
| **Integration without DB access** | Every cross-system check uses an observable oracle instead of SQL: admin screens, Audit Trail entries, donor/org portal views, public pages, Stripe Dashboard (test) events and webhook delivery log, email inbox + headers, HTTP headers (`cf-cache-status`) | Manual E2E chains (TC-*-E2E/OP-15/AP-18) |
| **SEO** | Title/meta/OG per page vs admin values; draft = noindex; meta descriptions ≤160 | View-source + SEO extension |
| **Email** | Verification, reset, receipt, invite, contact notification, SMTP test | Once SMTP is enabled: real mailbox or Mailtrap on staging |
| **Regression** | P1 + changed-area P2 before each release | `automation/` Playwright suite (`npm test`, `npm run test:smoke`) + manual checklist for non-automated cases (see the Coverage sheet) |

### 4.1 Payment test data (Stripe test mode)
| Card | Purpose |
|------|---------|
| `${CARD_NUMBER}` (4242 4242 4242 4242), `${CARD_EXPIRY}`, `${CARD_CVV}`, `${CARD_NAME}` from `.env` | Successful payment |
| 4000 0000 0000 0002 | Generic decline |
| 4000 0000 0000 9995 | Insufficient funds |
| 4000 0025 0000 3155 | 3-D Secure authentication required |
| 4000 0000 0000 0069 | Expired card |
| 4000 0000 0000 0341 | Attaches, but the charge fails (recurring renewal failure) |

### 4.2 Accounts & credentials
- Admin: `${ADMIN_USER}` / `${ADMIN_PASSWORD}` from `.env` (Super Administrator). **Never paste credentials into tickets or reports.**
- Create one staff user per role (8) on **staging** for RBAC tests.
- Donor: disposable test inboxes, e.g. `qa+donor01@<test-domain>`, or a seeded verified donor. A Google test account for OAuth.
- Organization: on **staging**, two approved test orgs (A and B, for isolation/IDOR tests), one pending, one suspended (`QA Org A – <date>` …). **Production already has one real partner org (`RO-480641A1`, approved) with a real child profile (SP-62D428DF): never sign in as it or change it.**

## 5. Test environments

| Env | URL | Allowed tests |
|-----|-----|---------------|
| **Staging (designated 2026-11-27)** | https://barakahfoundationusa.com: the owner designated this domain as staging. Write, lockout and rate-limit tests are allowed **using QA accounts only** (`ORG_*`, `QA_ADMIN_*`, `DONOR_*` in `.env`). It still holds real records (partner org RO-480641A1, child SP-62D428DF, one donor) that must not be touched. |
| ~~Production~~ (earlier assumption) | https://barakahfoundationusa.com | Read-only (`Env = Any` cases) only: page loads, navigation, validation messages that don't submit, admin viewing. **No** creating, deleting, refunding, emailing or lock-out tests without written sign-off. |
| **Staging** (needed) | *TBD, to be provisioned* | All cases, including `Env = Staging` ones (data creation, refunds, emails, lockouts, custom code). |

> Production currently runs Stripe in test mode, so payments there are not real. But any donation, registration or contact submission still writes to the production database and appears in Admin and the Audit Trail. Get the product owner's approval before running write tests on production. Tag all QA data (`QA-` prefix) and clean it up afterwards.

**Browsers/devices:** Windows 10/11 Chrome, Edge, Firefox · macOS Safari · Android Chrome · iOS Safari.
**Tools:** Playwright (automation), Chrome DevTools, axe DevTools, OWASP ZAP, Stripe Dashboard (test), Google Authenticator or another TOTP app, Mailtrap/real test inbox.

## 6. Entry & exit criteria

**Entry**
1. A build is deployed to the test environment, and its smoke tests pass.
2. SMTP is enabled (at minimum on staging). Without it, DP-02/DP-04, receipts and invites are blocked.
3. Test accounts for every role, a donor and an org exist. Stripe test keys and the webhook are configured.
4. Test cases have been reviewed.

**Exit**
1. 100% of P1 and ≥ 95% of P2 cases executed.
2. 0 open Critical/High defects. Medium defects have an agreed fix plan.
3. Every financial E2E chain reconciles exactly: Stripe = ledger = fund = portal.
4. No private beneficiary data leakage and no cross-donor data access.
5. Test summary report signed off.

**Suspension:** login is broken on any portal, the donate → Stripe path is broken, the webhook isn't recording gifts, or a data-leak defect is found. **Resume** once the fix is deployed and smoke tests pass again.

## 7. Defect management

| Severity | Definition | Example |
|----------|-----------|---------|
| Critical | Money, data privacy or security failure. Blocks a core flow. | Gift charged but not recorded; Zakat credited less than donated; donor sees another donor's receipts |
| High | Core feature broken, but a workaround exists | Refund doesn't update the fund balance; RBAC lets a role open a hidden area |
| Medium | Non-core feature broken, or wrong data in a non-financial field | SEO title not applied; filter sort wrong |
| Low | Cosmetic / copy | Typo, alignment |

Each defect report includes: ID, title, environment, build/date, steps, expected vs actual, screenshot/video, test case ID, severity, priority. Track defects in the team's tracker (Jira/GitHub Issues) and log notable ones in `NOTES.md` → *Findings*.

## 8. Risks & mitigations

| # | Risk | Impact | Mitigation |
|---|------|--------|-----------|
| R1 | **SMTP offline** (both mailboxes disabled, no password) | Donors can't verify email, so they can't sign in with email; no receipts, resets or invites | Enable SMTP before the donor-portal cycle; meanwhile use Google OAuth or a seeded verified donor |
| R2 | No staging environment; prod writes are visible to staff and in the audit log | Test data pollutes the live DB | Provision staging; prefix QA data; get written approval for prod writes |
| R3 | No donor/org credentials yet. Signed-in portal screens are *inferred*. | Cases may need rework | Re-baseline cases marked "(verify)" after first access |
| R4 | Super Admin MFA not enabled | Account takeover risk | Recommend enabling MFA. Keep test admin separate from the real owner account. |
| R5 | Rate-limit and lockout tests can lock the shared admin | Blocks the team | Run only on staging with a dedicated test user |
| R6 | Custom Code module can inject arbitrary script into the public site | XSS / site defacement if misused | Test only on staging; verify only Content Manager & Super Admin have access |
| R7 | Stripe webhook timing | Flaky E2E assertions | Poll the admin ledger with a timeout; confirm via the Stripe dashboard events |
| R8 | Production now holds **real partner and child data** (org RO-480641A1, child SP-62D428DF, donor account) | Testing on prod could expose or alter safeguarding data | Read-only on prod. All org/child cases on staging. Never use real records as test fixtures. |
| R9 | CSP is report-only with `unsafe-inline`/`unsafe-eval` | XSS defects become exploitable | Treat XSS findings as High. Recommend an enforced CSP before go-live. |
| R10 | Org portal signed-in screens not seen yet (no test account) | OP-05…OP-11 steps may need rework | Re-baseline "(verify)" cases on the first staging run with a test org |

## 9. Schedule (indicative, working days)

| Phase | Duration | Output |
|-------|----------|--------|
| Environment & data setup (staging, SMTP, role users) | 2 d | Ready env + accounts |
| Test-case review & re-baseline of "(verify)" cases | 1 d | Approved cases |
| Cycle 1: Functional (Public, Admin, Donor, Org) | 5 d | Execution log, defects |
| Cycle 1: Integration/E2E + Financial + Security + RBAC | 3 d | E2E report |
| Non-functional (responsive, cross-browser, a11y, SEO) | 2 d | Checklist results |
| Fix verification + Cycle 2 regression | 3 d | Regression report |
| Sign-off | 0.5 d | Test summary report |

## 10. Roles & responsibilities
| Role | Responsibility |
|------|----------------|
| QA Lead | Plan, prioritisation, reporting, sign-off recommendation |
| QA Engineer(s) | Execute cases, log defects, automate P1 smoke/regression |
| Developer(s) | Fix defects, provide staging, seed data |
| Product Owner (Foundation) | Approve scope, prod-write tests and release |
| Compliance / Finance SME | Validate Zakat, fund and refund accounting rules |

## 11. Deliverables
Test plan (this doc) · Test cases (04-test-cases) · Execution log per cycle (add a Status/Actual/Date/Tester column to the case tables or export to a sheet) · Defect reports · RBAC matrix results · Test summary report · Updated `NOTES.md`.

## 12. Traceability
Each item traces as **Feature ID → User Story → Test Case**. For example: `BS-05.11` (Zakat fee rule) → `US-BS-05` → `TC-BS-05-*` + `TC-AP-05-*`. Every test-case table has a *Feature* column for forward/backward tracing.

## 13. Observations from exploration (2026-11-25, updated 2026-11-27), to triage
| # | Observation | Area | Suggested severity |
|---|-------------|------|--------------------|
| O1 | "EMAIL DELIVERY OFFLINE": no SMTP mailbox enabled, so verification/reset/receipts/contact/invite emails won't send | AP-16 | High (blocks donor sign-up) |
| O2 | Super Admin account has no MFA | AP-01.5 | High (security) |
| O3 | 9 of 12 meta descriptions exceed 160 chars (e.g. Donation 176, Privacy 176, About 175, Zakat 175) | AP-14 / SEO | Low |
| O4 | Contact phone `855-555-1212` looks like a placeholder | BS-04.1 | Medium |
| O5 | 4 policy pages (Conflict of Interest, International Activities, Donor Privacy, Accessibility) are public drafts and not managed in Site Content (no SEO control) | BS-06 / AP-14 | Low |
| O6 | Reporting "Generate report (soon)" isn't implemented | AP-11 | Info |
| O7 | Home impact counters captured as 0. Probably a count-up animation; verify the final values. | BS-02.2 | Verify |
| O8 | Financial Reports lists "Annual Report 2027" | BS-03.5 | Verify with owner |
| O9 | Every core page in Site Content has a **Delete** action (including Home) | AP-14.4 | Medium (needs a confirm/guard) |
| O10 | Donor Privacy draft says "no live payment processor is connected". True today (test mode), but this must be updated before going live. | BS-06.8 | Info |
| O11 | Content-Security-Policy is **report-only** (not enforced) and allows `'unsafe-inline'` and `'unsafe-eval'` | All | Medium |
| O12 | Org portal redirects drop the return path (no `?next=`), unlike donor/admin | OP-02 | Low |
| O13 | Distribution copy changed: recording now **reduces the fund balance immediately**. Earlier docs said it doesn't. | AP-05.4 | Info (docs updated) |
| O14 | Audit shows "Organization emailed about a staff decision" while SMTP is offline, so delivery is unverified | OP-04 / AP-12 | Medium (verify) |
| O15 | Public child photo is cached `public, s-maxage=300, stale-while-revalidate=86400`, and child pages are `index, follow` + JSON-LD | BS-03 / OP-05 | Medium (safeguarding review) |

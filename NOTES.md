# Barakah Foundation USA: Project Notes

> A living knowledge base for this repo. **Add to it whenever you learn something** about the system, environment, decisions, bugs or test results. Add new entries at the **top** of the relevant section, with a date (YYYY-MM-DD).
> Never write passwords, API keys or card numbers here. Refer to the `.env` variable names instead.

---

## 1. Quick facts
| Item | Value |
|------|-------|
| Environment | **Designated staging by the owner on 2026-11-27** (previously treated as production). Use QA accounts only. Real partner/child/donor records exist and must not be touched. |
| Product | Barakah Foundation USA: charity donation platform (USA, Bangladesh, Pakistan programs) |
| Public site | `BASE_URL` → https://barakahfoundationusa.com |
| Donor portal | `DONOR_URL` → https://barakahfoundationusa.com/portal/login |
| Admin portal | `ADMIN_URL` → https://barakahfoundationusa.com/admin/login |
| Organization portal | https://barakahfoundationusa.com/organization/login (not in `.env`; found from the footer). Signed-in routes: `/organization` (home), `/pending`, `/children`, `/updates`, `/funds`, `/documents`, `/messages`, `/profile` (all 307 → login, **no `next`**). No `/api/organization/*`; everything goes through server actions. |
| Tech stack | Next.js App Router, server actions (POST to page URLs), session at `/api/auth/get-session`, Cloudflare in front |
| Payments | Stripe Checkout, **test mode** (keys from server env; live charges off) |
| Email | SMTP via Hostinger (`smtp.hostinger.com:587`). Mailboxes: noreply@ (Users & Roles), support@ (public). **Both disabled as of 2026-11-25.** |
| AI | "Barakah Assistant" chat widget: `POST /api/chat`, `GET /api/chat/thread?messageId=`, localStorage `barakah-site-chat-v1` |
| Admin notifications API | `GET /api/admin/notifications` (401 logged out; body includes `organizationsWaiting`) |
| Auth | Better Auth: `/api/auth/ok`, `/api/auth/get-session` (`null` logged out), `/api/auth/list-sessions` (401). `/api/stripe/webhook` and `/api/chat` are POST-only (405 on GET). |
| Security headers | HSTS preload, XFO SAMEORIGIN, nosniff, Referrer-Policy strict-origin-when-cross-origin. **CSP is report-only** with unsafe-inline/eval. Portal/admin pages are `no-store` + `noindex`. |
| Tax status | 501(c)(3) **application pending** (set in Admin → Settings → Organization) |

## 2. Repo / workspace layout
```
.env                     # URLs, admin creds, Stripe test card. KEEP OUT OF GIT (see .gitignore)
NOTES.md                 # ← this file
CLAUDE.md                # instructions for Claude Code sessions in this repo
docs/qa/
  README.md              # index of QA docs
  01-features/           # feature lists: base-site, donor-portal, admin-portal, organization-portal
  02-user-flows.md       # UF-01 … UF-24 (Mermaid)
  03-user-stories.md     # US-BS / US-DP / US-AP / US-OP with acceptance criteria
  04-test-cases/         # module-wise cases: base-site, donor-portal, admin-portal, organization-portal
  05-test-plan.md        # scope, approach, env, criteria, risks, schedule
  06-coverage-gap-analysis.md  # gap review by test type (positive/negative/API/edge/security/a11y/responsive/integration)
automation/              # Playwright + TS + POM suite (see automation/README.md). `npm test` → reports/run-*/ dashboard.html, test-report.xlsx, bug-report.{html,md}
```
There is no application source code in this workspace. Everything was learned from the live site.

## 3. `.env` keys (names only)
`ADMIN_URL`, `BASE_URL`, `DONOR_URL`, `ADMIN_USER`, `ADMIN_PASSWORD`, `CARD_NUMBER`, `CARD_EXPIRY`, `CARD_CVV`, `CARD_NAME`
Format is `KEY:value` (colon, not `=`). Parse it accordingly in scripts.
QA accounts (added 2026-11-27): `DONOR_EMAIL`, `DONOR_NAME`, `DONOR_PASSWORD` · `ORG_URL`, `ORG_EMAIL`, `ORG_LEGAL_NAME`, `ORG_CONTACT_NAME`, `ORG_PASSWORD` · `QA_ADMIN_USER`, `QA_ADMIN_EMAIL`, `QA_ADMIN_NAME`, `QA_ADMIN_PASSWORD`.
**Missing:** a verified donor (needs SMTP) and a second QA org (Org B) for isolation tests.

## 4. ID conventions
- Features: `BS-xx` (base), `DP-xx` (donor), `AP-xx` (admin), `OP-xx` (organization)
- Flows: `UF-xx` · Stories: `US-<area>-xx` · Test cases: `TC-<area>-<module>-<nnn>` (e.g. `TC-AP-04-003`)
- Test case `Type` values: Functional · Negative · Validation · Edge · Security · API · Integration · Audit · UI · Accessibility · Responsive · SEO · Performance
- Test case `Env` column: `Any` = read-only and prod-safe · `Staging` = writes data, sends email or locks accounts

## 5. Domain rules worth remembering
- **Zakat:** 100% of the stated Zakat is credited to the Zakat fund. Processor fees are booked to an unrestricted expense, never deducted.
- **9 funds:** General, Zakat, Orphan & Vulnerable Child Support, Elderly Assistance, Education, Healthcare, Food & Essential Needs, Housing & Shelter, Emergency Relief.
- **Refunds:** full refunds only, and only for gifts with a confirmed payment. The fund is debited only when the refund is confirmed.
- **Fund reconciliation:** Discrepancy = stored balance − confirmed credits. It is **not** auto-corrected.
- **Distributions:** only to *Approved* or *Enhanced monitoring* orgs. **Recording a distribution takes the amount out of the fund balance right away; the org's receipt confirmation doesn't change it again** (page copy as of 2026-11-27, replacing the earlier "no balance change" rule). Zakat-fund distributions only to orgs marked **Zakat-eligible**. Payment method: Bank transfer / Mobile money / Cheque / Cash. Optional international block (Form 990 Schedule F): local amount, exchange rate, rate date.
- **Org lifecycle:** pending→approved/closed · approved→enhanced monitoring/suspended · enhanced→approved/suspended · suspended→approved/closed · closed→approved/pending. No "Rejected". Suspended = can only report safeguarding concerns. Reason required, audited. Admin can **Sign out everywhere** or **Switch off account** (blocks sign-in and reset).
- **Child submissions:** reviewer either **Approves** (consent checkbox, optional SP-ID, generated if empty → creates `BN-…`) or **Returns** with a specific reason. No Reject. Org files (consent, photos, reports) download only, never inline.
- **Child profiles:** published only when approved **and** consent is verified. Private fields (legal name, DOB, guardian, history, docs) never appear publicly or in audit text.
- **Enhanced impact access (donor):** child sponsor, Zakat donor, $1,000+ completed in a calendar year, or admin override.
- **Admin login rate limit:** 8 tries per 15 min per username. MFA is TOTP, self-enrolled per admin.
- **Users:** Delete = soft delete. The Super Administrator role is locked to full access. Editing a role affects all of its users.
- **Passwords:** donor & org minimum 12 characters.
- **Donor sign-in requires a verified email** (or Google).

## 6. Admin roles → areas (system defaults)
Board/Auditor: Overview, Fund accounting, Reporting, Audit · Compliance: Overview, Beneficiaries, Recipient orgs, Contact, Inbox, Reporting, Audit · Content Manager: Site content, Custom code · Donor Support: Overview, Donors, Ledger, Contact, Inbox · Finance: Overview, Donors, Ledger, Funds, Contact, Inbox, Reporting, Audit · Recipient/Program Mgr: Overview, Beneficiaries, Recipient orgs, Contact, Inbox · Sponsorship Coordinator: Overview, Beneficiaries, Sponsorships, Contact, Inbox · Super Administrator: all (incl. Settings).

## 7. Current state snapshot (2026-11-27)
- **Seeded QA data** (`automation/scripts/seed-test-data.cjs`, idempotent; credentials in `.env`): 7 role admins `qa_board`, `qa_compliance`, `qa_content`, `qa_support`, `qa_finance`, `qa_program`, `qa_sponsorship` (shared `QA_ROLE_PASSWORD`; `QA_ADMIN2_*` = qa_board); **QA Org B** RO-16F75CF8 (approved); **labelled QA child** SUB-27D9C994 → public **SP-36F302C6** ("QA TEST PROFILE… not a real child", kept public by owner decision); a second QA submission **SUB-E6A62A6F** left pending for return/resubmit tests (created by a seed-script retry).
- Git repo initialised (`main`); daily CI in `.github/workflows/qa-daily.yml` needs a GitHub remote + repository secrets.
- **QA org** "QA Test Organization" `RO-3E03AEEA` registered (TC-OP-01-009 passed) and approved by Super Admin with reason "QA: TC-OP-04-003…" (TC-OP-04-003 passed). The portal opens at `/organization`, and `/pending` redirects home. No submissions, documents or messages yet.
- **QA donor** registration submitted. Not verified (SMTP off), so donor pages are untested. Skipped for now at the owner's request.
- **QA admin** created by the owner (`QA_ADMIN_*`).
- **Production now holds real records:** 1 approved recipient org (`RO-480641A1`, Bangladesh, registered 2026-11-25 via the portal), 1 approved child submission `SUB-7CF2500B` → beneficiary `BN-D7F7B28B` / public `SP-62D428DF` (live on `/sponsor-a-child`), 1 donor account (signed up 2026-11-25). Never use these as test fixtures.
- 0 updates, 0 distributions, 0 sponsorships, $0 in all funds. Super Admin still has no MFA.

### Earlier snapshot (2026-11-25)
- All data is empty: 0 donors, 0 donations, $0 in all 9 funds, 0 beneficiaries/sponsorships/orgs, 0 contact/inbox, 0 custom-code snippets.
- 1 admin user (Super Admin). MFA **not** enabled.
- Email delivery **offline**.
- Reporting "Generate report (soon)" isn't implemented.
- 12 pages in Site Content (7 in menu). 4 draft policy pages live outside Site Content.

## 8. Findings / open issues log
| Date | ID | Finding | Status |
|------|----|---------|--------|
| 2026-11-30 | O28 | Admin **ticket page does not show the organization's message**: it opens on "No chat yet — send the first staff reply below". Staff see the text only in the Support Inbox list preview (~300 chars), so a 5,000-char message can't be read in full. (TC-OP-09-009, 09-008) | Open (High) |
| 2026-11-30 | O20 | **Resolved:** org profile proposals show on the org record under Waiting for staff → "Profile change request" with Approve changes / Do not approve (+ note). | Resolved |
| 2026-11-30 | O27 | Staff must enter a **reason** for org status changes and portal-account actions ("Saved in the audit trail with your name"), but no screen shows it: the Audit Trail lists Timestamp / User / Action / Record only (no reason, rows not clickable) and the org record has no history. Actions themselves are audited correctly (full lifecycle chain, right actor). (TC-OP-15-003, 02-020/022) | Open |
| 2026-11-30 | A16 | Automated: after a failed org sign-in, keyboard focus drops to `<body>` (screen-reader and keyboard users lose their place). The error text itself is shown. (TC-OP-13-005) | Open |
| 2026-11-30 | A17 | Automated: org-portal form inputs are **14 px** on phones (iPhone 13 / Pixel 7 emulation), so iOS Safari zooms the page on every field tap. All signed-in pages. (TC-OP-14-010) | Open |
| 2026-11-30 | A18 | Automated: no session-expiry warning in the org portal, and a half-written message is lost when the (30-min, O26) session ends. (TC-OP-13-018) | Open |
| 2026-11-30 | O19 | **Resolved:** the server validates photo **content** and stores the detected type (a `.jfif` JPEG is accepted as JPEG); GIF/HEIC, renamed exe, SVG with script, HTML and PDF-as-photo are refused; an empty optional photo counts as "no photo". Docs TC-OP-05-005/007 updated. | Resolved |
| 2026-11-30 | O23+ | More refused-but-500 responses (no data changed): empty multipart server-action body, forged `Origin` (CSRF) replay, admin action posted with an org cookie. Same pattern as O23. (TC-OP-12-005/012/013) | Open (Low) |
| 2026-11-30 | Info | Org-portal server enforcement verified by capture-and-replay (batch 3a): missing consent, over-long story (1501/10,000) and message (5001) and profile fields, 10 MB + 1 uploads, malicious/unsupported files, forged status transitions, org changing its own status, duplicate-email and 5 invalid registration variants, org actions without a session / with a forged Origin, admin actions with an org cookie: all refused, nothing stored. | Info |
| 2026-11-30 | O26 | Org-portal sessions end **~30 min after sign-in even while in use** (measured: valid at 25 min, gone by 31 min, polled every minute), although the `bf_org_session` cookie is set for 8 h. Admin sessions are unaffected. No expiry warning, so a partner filling in a long form is signed out mid-task (see TC-OP-13-018). Product decision: intended absolute timeout? Suites must finish org work within 30 min of setup. (TC-OP-02-017) | Open |
| 2026-11-30 | A15 | Automated (security project): the admin lockout works (after 8 wrong passwords the correct one is refused), but the refusal says "Invalid username or password." instead of a rate-limit message, so a locked-out admin is told their password is wrong. (TC-AP-01-007) | Open (Medium) |
| 2026-11-30 | A11 | Automated: below 1024 px admin pages have **no h1** (the header h1 is `hidden lg:block`, so it is also gone from the accessibility tree). (TC-AP-21-008) | Open (Low) |
| 2026-11-30 | A12 | Automated: admin login empty-submit errors are not exposed to assistive tech: no `aria-invalid`, no `aria-describedby`, no live region (only native browser bubbles). (TC-AP-20-005) | Open |
| 2026-11-30 | A13 | Automated: Notifications panel is `role=dialog` without `aria-modal`, and Escape drops focus to `<body>` instead of returning it to the bell. (TC-AP-20-017) | Open |
| 2026-11-30 | A14 | Automated: mobile admin sidebar (< 1024 px) doesn't close on Escape and doesn't lock background scroll; the menu button has no `aria-expanded`. (TC-AP-21-002) | Open |
| 2026-11-30 | O23 | TC-AP-18-009 passed: a Content Manager replaying "Create user" is refused (307 on the blocked page; from an allowed page the action returns **HTTP 500** instead of a clean 403). No user created. | Open (Low) |
| 2026-11-30 | O24 | The 501(c)(3) tax-status pill is no longer in the admin header (nothing on `/admin` mentions 501). TC-AP-02-008 now fails. Intentional? | To verify |
| 2026-11-30 | O25 | Email Accounts shows **both mailboxes Enabled** (ALL 2 / ENABLED 2), unlike O1 (2026-11-25). If SMTP really sends now, donor verification and every email-dependent case are unblocked. | To verify |
| 2026-11-30 | A10 | Automated: after a successful sign-in, the **Content Manager** (`qa_content`) is left on `/admin` showing the login form again (username cleared). The session is valid; a reload opens Site Content. Other roles land correctly. (TC-AP-18-003) | Open (High) |
| 2026-11-30 | O21 | **Reporting** is in no sidebar (not even Super Admin), and `/admin/reports` redirects to the role's home for every role. The module looks removed or hidden. AP-11 cases and the Reporting rows in the role table need an owner decision. | To verify |
| 2026-11-30 | O22 | Every admin role has **Security** in its sidebar (MFA for its own account). Blocked admin URLs return a server-side 307 to the role's home with an empty body (HTML and RSC). Sidebar labels can carry a notification badge (e.g. Recipient Organizations 1). | Info |
| 2026-11-27 | A1 | Automated: donate summary shows a negative total ("Total $-50") for Other = -50 (TC-BS-05-011) | Open |
| 2026-11-27 | A2 | Automated: totals not thousands-formatted ("$1000" not "$1,000") (TC-BS-05-008) | Open |
| 2026-11-27 | A3 | Automated: Escape doesn't close the chat panel (TC-BS-07-005) | Open |
| 2026-11-27 | A4 | Automated: donate inputs lack `autocomplete`; the "Other amount" input has no label (TC-BS-10-004) | Open |
| 2026-11-27 | A5 | Automated: frequency/amount toggle buttons don't expose their selected state (no aria-pressed) (TC-BS-10-006) | Open |
| 2026-11-27 | A6 | Automated: Arabic text (بركة, أمانة) not marked `lang="ar"` on public and org pages (TC-BS-10-014, TC-OP-13-014) | Open |
| 2026-11-27 | A7 | Automated: colour contrast fails (axe serious) on donor register/forgot and admin sidebar section labels (TC-DP-15-009, TC-AP-20-010) | Open |
| 2026-11-27 | A8 | Automated: org register doesn't move focus to the first invalid field (TC-OP-13-004) | Open |
| 2026-11-27 | A9 | Automated: PUT/DELETE on pages (`/`, `/organization/login`) return 200 instead of 405 (TC-BS-09-006, TC-OP-12-008) | Open (low) |
| 2026-11-27 | O4/O8 | Contact page no longer shows the 555 phone or mailing-address line, and Financial Reports no longer shows "Annual Report 2027". Docs updated. | Resolved |
| 2026-11-27 | O17 | Org portal has no change-password option for signed-in users (only Forgot password, which needs SMTP) | Open |
| 2026-11-27 | O18 | The child-profile Country list has no pinned "Where Barakah works" group (register has one) | Open (UX) |
| 2026-11-27 | O19 | The child photo input accepts only JPG/PNG/WebP, but an earlier real submission stored `images.jfif`. Check the server enforces the same list. | To verify |
| 2026-11-27 | O20 | Org profile edits are "Propose changes" (staff review), not direct edits. The admin-side review UI for proposals hasn't been seen yet. | To verify |
| 2026-11-27 | O11 | CSP is `Content-Security-Policy-Report-Only` (not enforced) and allows `'unsafe-inline' 'unsafe-eval'` | Open |
| 2026-11-27 | O12 | Org portal redirects to `/organization/login` without `?next=` (donor/admin keep it) | Open |
| 2026-11-27 | O13 | Distributions copy now says recording reduces the fund balance immediately. Docs and TC-AP-05-008 updated. | Docs fixed |
| 2026-11-27 | O14 | Audit logs "System · Organization emailed about a staff decision" while SMTP is offline. Was it really delivered? | To verify |
| 2026-11-27 | O15 | Child photo `/sponsor-a-child/SP-…/photo` is `public, s-maxage=300, stale-while-revalidate=86400`, and child pages are `index, follow` + JSON-LD ItemList. Needs a safeguarding review of caching/indexing after withdrawal. (EXIF is stripped, which is good.) | Open |
| 2026-11-27 | O16 | Org portal pages use the generic home meta description and a home canonical (harmless, since they're noindex) | Info |
| 2026-11-25 | O1 | SMTP offline: verification/reset/receipt/invite/contact emails won't send. Donor email sign-up is effectively blocked. | Open |
| 2026-11-25 | O2 | Super Admin has no MFA | Open |
| 2026-11-25 | O3 | 9/12 meta descriptions > 160 chars | Open |
| 2026-11-25 | O4 | Contact phone 855-555-1212 looks like a placeholder | Open |
| 2026-11-25 | O5 | 4 draft policy pages not manageable in Site Content | Open |
| 2026-11-25 | O7 | Home counters captured as 0 (likely animation). Verify. | To verify |
| 2026-11-25 | O8 | "Annual Report 2027" listed on Financial Reports | To verify |
| 2026-11-25 | O9 | Delete action on every core page in Site Content, including Home | Open |
| 2026-11-25 | O10 | Donor Privacy draft says no live processor is connected. Update before go-live. | Open |

## 9. Exploration method (to repeat later)
- A read-only Playwright crawl used the locally installed Chromium (`%LOCALAPPDATA%\ms-playwright\chromium-1254\chrome-win64\chrome.exe`), because `npx playwright install` isn't needed. It only follows links. It logs into admin, then follows links. It skips logout/delete/export/download links and never clicks action buttons.
- Signed-in portal routes return **307** server redirects, so they need real donor/org credentials to explore.
- Route discovery: grep the `/_next/static/chunks/*.js` bundles for `href:"/portal…"` and `/api/`.
- Every admin login creates an "Admin signed in" Audit Trail entry. Expect entries from QA sessions.
- Org portal (2026-11-27): probe candidate routes with curl (307 = exists, 404 = not). Field names, max lengths and messages come from chunk `2141-*.js`. The status machine (`changeRecipientStatusAction`) is in the admin recipient page chunk. Admin crawl script: Playwright from the npx cache (`playwright-core`) + local Chromium 1254, GET-only after login. In Git Bash set `MSYS_NO_PATHCONV=1` when passing `/admin/...` paths via env vars.

## 10. Decisions & TODO
- [x] 2026-11-30 owner decision: record-creating org flows (child submissions, approvals/returns, uploads, messages, proposals, status lifecycle, registrations) run in a separate **weekly** `org-write` CI project (plus on demand), not daily. Daily CI = read-only + validation probes (which create nothing when the site behaves; stray probe submissions are returned automatically).
- [x] 2026-11-30 owner decision: approval-dependent cases **reuse the existing public QA child** (SP-36F302C6) only; automated runs never approve new child submissions (approval publishes them on the live public site).
- [x] 2026-11-30 owner decision: registration cases use **one new org per weekly run** ("QA Reg <date>"), which the run then moves to **Closed** with a QA reason.
- [ ] Get a donor test account (or enable SMTP / Google test user) → explore `/portal/*` and re-baseline "(verify)" cases.
- [x] Org test account created and approved (RO-3E03AEEA). Signed-in pages observed and cases re-baselined (2026-11-27).
- [x] Create QA Org B for the isolation/IDOR cases (seeded: RO-16F75CF8).
- [ ] Run the lockout and rate-limit cases daily by hand: docs/qa/07-daily-security-checklist.md (QA accounts only, never `ADMIN_USER`). Needs a second QA admin (`QA_ADMIN2_*`).
- [ ] Next automation phase (owner decisions 2026-11-27): QA Org B + role users + daily small Stripe test gifts/refund/distribution; keep one labelled QA child public; schedule daily in GitHub Actions.
- [ ] Product decision: should child profile pages be indexable, and what's the maximum time a withdrawn child's photo may stay cached? (O15)
- [ ] Enforce CSP (O11).
- [ ] Ask for a staging environment. Until then, run only `Env = Any` cases on production.
- [ ] Enable MFA on Super Admin (owner decision).
- [x] Automate with Playwright: `automation/` (219 tests, `npm run test:smoke` for P1).
- [ ] Extend automation to write flows (org submissions, distributions) and signed-in donor pages once SMTP is verified.

## 11. Changelog
- 2026-11-30 (coverage batch 3, organization portal): **3a daily** `tests/org/org-validation.spec.ts` (Org B; server-side enforcement by capture-and-replay, `src/utils/multipart.ts`; probe clean-up returns/resolves/reviews anything leaked) and `org-auth-a11y.spec.ts` (sign-in edges, reset neutrality, error handling, WCAG and phone emulation). **3b weekly** project `org-write` (`QA_ORG_WRITE=1`, `.github/workflows/qa-weekly.yml`, Mondays): `registration-lifecycle.spec.ts` (one new "QA Reg <stamp>" org: registration with injected mass-assignment fields and a double-click, pending restrictions, full status lifecycle, switch-off/on, sign out everywhere; closed by `src/support/global-teardown.ts`), `org-a-flows.spec.ts` (child profiles never approved, updates approve/return, documents, messages, profile proposals), `org-extra.spec.ts`. Org sessions refresh automatically (`src/support/sessions.ts`, O26). Lessons recorded in automation/README (replay part order, inherited cookies in `request.newContext()`, `afterAll` runs on worker restart, run-unique markers). Findings A16–A18, O26–O28; O19 and O20 resolved. Dev runs created 4 closed "QA Reg" orgs and some returned/resolved QA probe records on QA Org A/B.
- 2026-11-30 (coverage batch 2, admin read-only + security project): Automated 57 read-only admin cases (`tests/admin/admin-modules.spec.ts`, `admin-a11y-responsive.spec.ts`; new POMs Donors/Donations/Funds/Users/NewUser/Inbox/CustomCode/EmailAccounts/ContentEdit, helpers `src/utils/keyboard.ts`) and TC-AP-18-009 (owner-approved server-action replay). Lockout/rate-limit checklist automated as the opt-in `security` project (`tests/security/rate-limits.spec.ts`, `npm run test:security`, separate CI job after regression). Fixed the bell locator ("1 unread notification"), sidebar badges, `networkidle` waits. Docs updated: TC-AP-01-007 (QA admin), TC-AP-04-012 (Ledger balance wording), TC-AP-17-004 (no address line). Findings A11–A14, O23–O25. Screen-reader and real-device cases are covered by automated proxies (axe name/role rules, device emulation) and stay partly manual.
- 2026-11-30 (coverage batch 1, RBAC): Automated TC-AP-18-001…007 (`tests/admin/admin-rbac.spec.ts`, role data in `src/data/roles.ts`) with the seeded role users: exact sidebar, every allowed area opens, every other admin URL redirects server-side with no data (HTML + RSC). Docs updated to observed sidebars (Security added, Reporting removed, `qa_sponsorship`). Fixed sidebar-badge parsing that broke TC-AP-18-008. Result: 7/8 pass; TC-AP-18-003 fails on A10. TC-AP-18-009 (server-action replay) pending owner OK, since a failed check would create an admin user.
- 2026-11-27 (automation): Built `automation/` with Playwright 1.65.1 + TypeScript + POM. 219 automated tests mapped 1:1 to TC IDs; titles and metadata come from the docs. A custom reporter writes the dashboard (auto-opens), test-report.xlsx (Summary/Results/Bugs/Coverage) and bug-report.html/.md. Baseline (3 full runs): 198 passed, 19 failed = 18 product defects (A1–A9 plus known O3/O5/O11/O17/O18, stable across runs) + 1 performance budget miss (needs triage, timing varies), 1 flaky, 1 skipped (not applicable). Updated docs where site copy changed (contact block, financial reports, draft-policy note, donor sign-in error).
- 2026-11-27 (later): Owner designated the site as staging. Registered the QA org and QA donor and saved the credentials to `.env`. Approved the QA org (TC-OP-04-003). Observed all signed-in org pages (view only). Rewrote OP-05…OP-11 features as Observed. Org cases 216 → 231 (17 rows rewritten, 15 added). Total 932. Findings O17–O20.
- 2026-11-27: Explored the Organization portal (public pages, bundle, routes, admin-side records). Added 01-features/organization-portal.md, UF-22…24, US-OP-01…11, and rewrote org test cases (45 → 216). Ran a coverage gap review across all case files (API, Edge, Security, Accessibility, Responsive, Performance, integration-without-DB) and added the missing cases. Corrected the distribution-balance rule, org statuses (no Rejected) and submission review (Approve/Return). Test plan v1.1.
- 2026-11-25: Initial exploration of base/admin/donor URLs. Created feature lists, user flows, user stories, module-wise test cases, test plan and this note.

# Test Cases — Admin Portal

**Scope:** All admin modules at `/admin/*` (AP-01 … AP-17 in [../01-features/admin-portal.md](../01-features/admin-portal.md)), role-based access for the 8 system roles, and the cross-module chains between Admin, the public site, the Donor Portal and the Organization Portal.
**Environment:** https://barakahfoundationusa.com/admin/login (production URL, with Stripe in **test mode**). A separate staging copy is strongly preferred for every `Staging` case.
**Source of truth:** live crawl on 2026-11-25 (Super Admin, read-only).

## Test-data conventions
- Credentials come from `.env`: `${ADMIN_USER}` / `${ADMIN_PASSWORD}`. **Never write the literal password** in test evidence, tickets or screenshots.
- Role test accounts follow `qa_<role>` (e.g. `qa_finance`) and are created in TC-AP-13 cases on **Staging** only. Store their passwords in the team vault, not in this file.
- Test records are prefixed with `QA-` (e.g. beneficiary program `QA-Education`, org legal name `QA Test Orphanage`) so they are easy to find and clean up.
- Payments use Stripe test cards (`4242 4242 4242 4242`, any future expiry and CVC). Decline cards (e.g. `4000 0000 0000 0002`) are used for negative paths.
- XSS probe string: `<img src=x onerror=alert('xss')>` and `"><script>alert(1)</script>`.

## Legend
| Column | Values |
|---|---|
| **Priority** | **P1** critical: money, security, data privacy, or a blocked core flow · **P2** major: important function, workaround exists · **P3** minor: cosmetic, copy, convenience |
| **Type** | Functional · Negative · Validation · Security · UI · Integration · Audit · **API** (direct HTTP / server-action calls that bypass the UI) · **Edge** (boundary, unusual state, concurrency) · **Performance** · Accessibility · Responsive |
| **Env** | `Any` = read-only, safe on production · `Staging` = creates, changes or deletes data, sends email, refunds, or locks accounts. **Do not run on production without written sign-off.** |

---

## AP-01 Authentication & security
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-01-001 | AP-01.1 | Login with valid credentials | Active Super Admin account | 1. Open `/admin/login`<br>2. Enter `${ADMIN_USER}` in Username and `${ADMIN_PASSWORD}` in Password<br>3. Click **Sign in** | Button shows "Signing in…"; redirect to `/admin` (Overview); header shows "Signed in as Super Admin" | P1 | Functional | Any |
| TC-AP-01-002 | AP-01.1 | Login page renders correctly | — | 1. Open `/admin/login` | H1 "Super Admin"; fields Username and Password; **Show password** toggle; **Sign in** button; page title "Admin Login / Admin" | P3 | UI | Any |
| TC-AP-01-003 | AP-01.1 | Wrong password rejected | — | 1. Enter `${ADMIN_USER}` + wrong password<br>2. Sign in | Generic error that doesn't say which field was wrong; stays on login; no session cookie | P1 | Negative | Any |
| TC-AP-01-004 | AP-01.1 | Unknown username rejected with same message | — | 1. Enter `qa_nonexistent_user` + any password<br>2. Sign in | Same generic error as TC-AP-01-003 (no user enumeration) | P1 | Security | Any |
| TC-AP-01-005 | AP-01.1 | Empty fields validation | — | 1. Leave Username and/or Password empty<br>2. Click Sign in | Required-field validation; no request sent / no sign-in | P2 | Validation | Any |
| TC-AP-01-006 | AP-01.1 | Show / hide password toggle | — | 1. Type a password<br>2. Click **Show password**<br>3. Click **Hide password** | Field switches `password` → `text` → `password`; label toggles accordingly | P3 | UI | Any |
| TC-AP-01-007 | AP-01.2 | Rate limit after 8 failed attempts per username | QA admin `QA_ADMIN_USER` (never `ADMIN_USER`) | 1. Submit 8 wrong passwords for `QA_ADMIN_USER` within 15 min<br>2. Submit a 9th attempt with the **correct** password | 9th attempt blocked with a rate-limit message even with the correct password; "Admin sign-in failed" audit entries; block lifts after 15 min (automated in the `security` project) | P1 | Security | Staging |
| TC-AP-01-008 | AP-01.2 | Rate limit is per username | TC-AP-01-007 lock active | 1. From the same browser/IP, log in as a different valid admin | Other username signs in normally | P2 | Security | Staging |
| TC-AP-01-009 | AP-01.3 | Admin routes require a session | Logged out | 1. Open `/admin`, `/admin/donations`, `/admin/users`, `/admin/settings` directly | Each redirects to `/admin/login`; no admin data in the response (check the HTML/RSC payload) | P1 | Security | Any |
| TC-AP-01-010 | AP-01.4 | Sign out ends session | Logged in | 1. Click **Sign out**<br>2. Press browser Back<br>3. Open `/admin/donors` | Redirected to login; Back does not show cached admin data; audit entry "Admin signed out" | P1 | Security | Any |
| TC-AP-01-011 | AP-01.3 | Session expiry (verify) | Logged in | 1. Leave session idle beyond configured timeout (or delete session cookie)<br>2. Click any sidebar item | Redirected to login; no partial page or server-action error | P2 | Security | Any |
| TC-AP-01-012 | AP-01.5 | MFA security page shows recommendation | Super Admin without MFA | 1. Open `/admin/security` | "RECOMMENDED FOR SUPER ADMIN" notice; text mentions 8 tries/15 min limit; **Generate setup key** button; no other admin's key shown | P2 | UI | Any |
| TC-AP-01-013 | AP-01.5 | Enroll MFA with valid TOTP code | Staging admin without MFA | 1. Click **Generate setup key**<br>2. Add key to an authenticator app<br>3. Enter current 6-digit code and confirm | MFA enabled; nag banner disappears; next login asks for TOTP code after password (observed 2026-12-02 (temporary user): /admin/security shows the setup key and an otpauth URI once; "Confirm and enable" with a valid code shows "MFA is enabled"; next sign-in shows "Check your authenticator" (6-digit or one-time recovery code)) | P1 | Functional | Staging |
| TC-AP-01-014 | AP-01.5 | MFA confirmation rejects wrong code | Setup key generated | 1. Enter `000000` or an expired code<br>2. Confirm | Error shown; MFA stays **off** ("MFA stays off until you confirm a valid authenticator code") (observed 2026-12-02: wrong code → "That code was not valid."; MFA stays off and sign-in needs no code) | P1 | Negative | Staging |
| TC-AP-01-015 | AP-01.5 | Login with MFA: wrong / missing code | MFA enabled on account | 1. Enter correct username and password<br>2. Enter wrong TOTP code<br>3. Try to open `/admin` directly before completing MFA | Access denied; no admin session until valid code; failed attempt counts toward rate limit (verify) (observed 2026-12-02: /admin, /admin/donors, /admin/security → 307 to login before the code; wrong code refused) | P1 | Security | Staging |
| TC-AP-01-016 | AP-01.6 | Sign-in events written to audit | — | 1. Fail one login, then log in successfully, then sign out<br>2. Open `/admin/audit` | Entries "Admin sign-in failed", "Admin signed in", "Admin signed out" with correct timestamp, user and `admin_user <uuid>` record | P2 | Audit | Staging |
| TC-AP-01-017 | AP-01.1 | SQL / script input in login fields | — | 1. Username `' OR 1=1 --`, password `x`<br>2. Username `<script>alert(1)</script>` | Normal "invalid credentials" response; no 500 error; no script execution | P1 | Security | Any |

## AP-02 Overview dashboard
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-02-001 | AP-02.1 | KPI tiles render with empty data | No completed gifts | 1. Open `/admin` | Tiles: Gross gifts this month `$0.00` ("No completed gifts this month yet."), Donors 0 / 0 with enhanced impact access, Recipient organizations 0 approved / 0 in due diligence, Awaiting attention 0 "Queue is clear" | P2 | UI | Any |
| TC-AP-02-002 | AP-02.1 | Gross gifts tile reflects completed gifts only | Staging: 1 completed $100 gift + 1 abandoned/failed checkout this month | 1. Open `/admin` | Tile shows `$100.00` (gross, failed/pending excluded); note "not the amount credited to funds" | P1 | Integration | Staging |
| TC-AP-02-003 | AP-02.2 | 6-month chart groups by UTC month | Gifts on last day of month 23:30 UTC-5 | 1. Open `/admin`<br>2. Inspect "Gross gifts, last 6 months" | Gift falls in the **UTC** month; 6 bars/months shown; empty state "No completed donations in the last 6 months yet." when none | P2 | Functional | Staging |
| TC-AP-02-004 | AP-02.1 | Donor & org counters update | Staging: register 1 donor, add 1 org | 1. Refresh Overview | Donors +1; Recipient organizations shows +1 "in due diligence" | P2 | Integration | Staging |
| TC-AP-02-005 | AP-02.3 | Awaiting attention scoped to role | Pending submission exists; log in as `qa_content` (Content Manager, no Overview) and `qa_compliance` | 1. Open `/admin` as each role | Compliance sees the pending item; Content Manager can't open Overview / sees nothing outside its areas ("records you can review") | P2 | Security | Staging |
| TC-AP-02-006 | AP-02.4 | Notifications panel empty state | No new messages | 1. Click **Notifications** bell | Panel "No new notifications. Contact messages and support tickets appear here." with links to Contact and Support Inbox | P3 | UI | Any |
| TC-AP-02-007 | AP-02.4 | New contact/ticket raises a notification | Staging | 1. Submit public contact form and a portal support ticket<br>2. Reload admin | Bell shows unread count; items link to `/admin/contact` and `/admin/inbox` respectively | P2 | Integration | Staging |
| TC-AP-02-008 | AP-02 | Header tax-status pill and MFA banner | Tax status pending; MFA off | 1. Open any admin page | Pill "501(c)(3) application pending"; "PROTECT THIS SUPER ADMIN ACCOUNT" banner with link to MFA | P3 | UI | Any |

## AP-03 Donors
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-03-001 | AP-03.1 | Empty state | No donors | 1. Open `/admin/donors` | "No donors yet. When someone registers on the Donor Portal (email or Google), they will show up here." | P3 | UI | Any |
| TC-AP-03-002 | AP-03.1 | Portal sign-up appears automatically | Staging; SMTP enabled or Google account | 1. Register `qa.donor1@…` on `/portal/register`<br>2. Open `/admin/donors` | New donor listed with name, email, ID; no manual sync | P1 | Integration | Staging |
| TC-AP-03-003 | AP-03.2 | Search by name, email, ID | ≥3 donors | 1. Search a partial name<br>2. Search full email<br>3. Search donor ID<br>4. Search `zzz-none` | Each returns the matching donor only; no-match shows empty result message | P2 | Functional | Any |
| TC-AP-03-004 | AP-03.2 | Search input is safe | — | 1. Search `<img src=x onerror=alert(1)>` and `%' OR '1'='1` | Treated as text; no script execution; no error / no full-table leak | P1 | Security | Any |
| TC-AP-03-005 | AP-03.3 | Export CSV | ≥1 donor | 1. Click **Export CSV**<br>2. Open the file | CSV downloads; columns match list; values with commas/quotes escaped; no password hashes or tokens; cells starting `=,+,-,@` are neutralised (CSV injection) | P1 | Security | Staging |
| TC-AP-03-006 | AP-03.4 | Enhanced access: $1,000+ in a calendar year | Donor with completed gifts $600 + $400 in same year | 1. Open donor list | Donor flagged "enhanced impact access"; Overview count increments | P2 | Functional | Staging |
| TC-AP-03-007 | AP-03.4 | Enhanced access boundary: $999.99 / split years (verify) | Donor with $999.99 in one year; second donor $600 Dec + $400 Jan | 1. Open donor list | Neither donor is auto-flagged | P2 | Functional | Staging |
| TC-AP-03-008 | AP-03.4 | Enhanced access via Zakat gift / child sponsor | Donor with 1 completed Zakat gift; another linked as sponsor | 1. Open donor list | Both flagged automatically | P2 | Functional | Staging |
| TC-AP-03-009 | AP-03.4 | Admin override grants and revokes access (verify) | Donor without criteria | 1. Turn on admin override<br>2. Check donor's portal<br>3. Turn off override | Flag on → portal shows enhanced impact content; off → removed; both changes logged in Audit Trail | P2 | Audit | Staging |

## AP-04 Donations Ledger
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-04-001 | AP-04.1 | Empty ledger state | No donations | 1. Open `/admin/donations` | "No donations yet"; Full refunds "0 eligible"; Fund reconciliation "9 funds"; Ignored terminal events "None recorded" | P3 | UI | Any |
| TC-AP-04-002 | AP-04.1 | Completed Stripe test gift recorded | Staging | 1. Donate $25 One-Time to Education with card 4242…<br>2. Open ledger | Row with donor, Education, $25.00, status completed/confirmed, receipt number; payment status shown separately from receipt (observed 2026-12-03: recorded gift shows receipt RC-DN-…, a "payment.succeeded credited $1.00" event, but Payment status "Sent" (NOTES O41)) | P1 | Integration | Staging |
| TC-AP-04-003 | AP-04.1 | Declined / abandoned checkout not marked paid | Staging | 1. Start checkout, pay with `4000 0000 0000 0002` (decline)<br>2. Start another and close Stripe page | No completed row; any pending row is not credited to a fund; not counted in Overview (automation 2026-12-03: weekly check = no QA run row marked paid, and Overview gross equals the confirmed rows of this month) | P1 | Negative | Staging |
| TC-AP-04-004 | AP-04.2 | Fund filter | Gifts in Zakat, General, Education | 1. Fund = Zakat fund → **Apply**<br>2. Fund = Zakat (flag) → Apply<br>3. Fund = All funds | Only matching rows each time; "Zakat (flag)" shows gifts flagged Zakat; All restores | P2 | Functional | Any |
| TC-AP-04-005 | AP-04.2 | Restricted / Unrestricted filter | Mixed gifts | 1. Choose Restricted → Apply<br>2. Unrestricted → Apply | General Fund gifts only under Unrestricted; program/Zakat gifts under Restricted (per donation policy) | P2 | Functional | Any |
| TC-AP-04-006 | AP-04.2 | Sort options | ≥3 gifts | 1. Try each sort: Newest first, Oldest first, Amount (high → low), Amount (low → high), Status (A → Z), Donation ID | Rows reorder correctly; filters persist alongside sort | P3 | Functional | Any |
| TC-AP-04-007 | AP-04.2 | Search and filters only apply on Apply | — | 1. Change filters without clicking Apply<br>2. Click Apply | List changes only after Apply; URL/query reflects filters (verify) | P3 | UI | Any |
| TC-AP-04-008 | AP-04.3 | Full refund of a confirmed gift | Staging: completed $50 Healthcare gift | 1. In "Full refunds" pick the gift<br>2. Confirm refund | Stripe test refund created; gift status → refunded after webhook; Healthcare balance −$50; appears as debit in Verified fund activity; audit entry (observed 2026-12-03: "Issue full refund" refunded $0.67 of a $1.00 gift (net of fee; Stripe amount_refunded 67, refunded=false); status Refunded, fund debited $0.67 (NOTES A23)) | P1 | Functional | Staging |
| TC-AP-04-009 | AP-04.3 | Non-confirmed gift cannot be refunded | Pending/failed gift | 1. Look for the gift in Full refunds list | Not listed as eligible; any direct refund attempt is rejected ("Only a gift with a confirmed payment can be refunded") (observed 2026-12-03: pending gifts are not listed; a replayed refund with a pending gift id creates no refund row) | P1 | Negative | Staging |
| TC-AP-04-010 | AP-04.3 | Double refund prevented | Gift already refunded | 1. Try refund again (double click / second tab) | Second refund rejected; balance debited only once (observed 2026-12-03: the real refund request replayed twice at once after refunding: no second refund row or debit) | P1 | Negative | Staging |
| TC-AP-04-011 | AP-04.3 | Pending/failed refund not debited | Stripe refund pending/failed (test) | 1. Trigger refund that does not succeed<br>2. Check Fund Accounting | Fund balance unchanged; Verified fund activity omits it | P1 | Integration | Staging |
| TC-AP-04-012 | AP-04.4 | Reconciliation table columns | — | 1. Expand Fund reconciliation (**Show**) | 9 rows; columns Fund, Ledger balance, Confirmed credits, Unconfirmed historical, Pending snapshots, Reversed, Discrepancy; note "Ledger balance minus confirmed credits and distributions: credits without a confirming payment event." (wording observed 2026-11-30) | P2 | UI | Any |
| TC-AP-04-013 | AP-04.4 | Discrepancy shown, not auto-corrected | Staging: manually alter a stored balance in DB | 1. Open reconciliation | Discrepancy = stored − confirmed shown for that fund; stored balance **not** silently changed | P1 | Functional | Staging |
| TC-AP-04-014 | AP-04.5 | Ignored terminal events listed | Staging: replay a webhook for an already-terminal payment | 1. Expand Ignored terminal events | Event listed; no duplicate credit to the fund | P1 | Integration | Staging |
| TC-AP-04-015 | AP-04.1 | Duplicate webhook does not double-credit | Staging | 1. Resend the same `checkout.session.completed` event from Stripe dashboard | Only one ledger row and one fund credit | P1 | Integration | Staging |
| TC-AP-04-016 | AP-04.1 | Recurring gift renewal creates new ledger row (verify) | Staging: monthly test subscription | 1. Advance Stripe test clock one month | New completed row for the renewal; fund credited again (observed 2026-12-03: a sandbox renewal (invoice.paid for DN-30434, absent from the ledger) was not acknowledged by the webhook (NOTES O38)) | P2 | Integration | Staging |

## AP-05 Fund Accounting & Distributions
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-05-001 | AP-05.1 | Nine fund cards displayed | — | 1. Open `/admin/funds` | Education, Elderly Assistance, Emergency Relief, Food & Essential Needs, General Fund, Healthcare, Housing & Shelter, Orphan & Vulnerable Child Support, Zakat. Each with balance and code | P2 | UI | Any |
| TC-AP-05-002 | AP-05.1 | Gift credits the right fund | Staging | 1. Donate $100 to Food & Essential Needs<br>2. Open Fund Accounting | Food & Essential Needs +$100.00 gross; other funds unchanged (observed 2026-12-03: the site credits non-Zakat gifts NET of the processor fee ($1.00 gift → $0.67), not the gross this case expects; product to confirm the rule) | P1 | Integration | Staging |
| TC-AP-05-003 | AP-05.2 | Zakat credited at 100%, fee booked separately | Staging | 1. Donate $100 Zakat (test card)<br>2. Open Zakat accounting detail | Zakat fund +$100.00 exactly; processor fee recorded against unrestricted expense account; matches the "How $100 of Zakat is recorded" public example | P1 | Functional | Staging |
| TC-AP-05-004 | AP-05.3 | Verified activity shows credits only from payment events | Staging: 1 completed, 1 pending gift | 1. Open Verified fund activity | Only the completed gift listed as credit; pending omitted | P1 | Functional | Staging |
| TC-AP-05-005 | AP-05.3 | Filter and sort verified activity | Multiple movements | 1. Fund = Zakat → Apply<br>2. Sort Amount (high → low) → Apply | Only Zakat rows; correct order; empty state "No verified fund movements are recorded." when none | P3 | Functional | Any |
| TC-AP-05-006 | AP-05.4 | Distribution blocked with no approved org | No approved orgs | 1. Open `/admin/funds/distributions` | "No recipient organization is approved yet. Distributions can be recorded once Compliance approves an organization."; no form submit possible | P1 | Negative | Any |
| TC-AP-05-007 | AP-05.4 | Record distribution to approved org | Staging: approved `QA Test Orphanage` | 1. Record distribution: org, fund/purpose Education, amount $50<br>2. Save | Row with ID, Organization, Fund/purpose, Amount, Issued date, Receipt = pending; audit entry | P1 | Functional | Staging |
| TC-AP-05-008 | AP-05.4 | Recording a distribution debits the fund once | After TC-AP-05-007 | 1. Note Education balance and the "Education · $X available" figure before recording<br>2. Record $50<br>3. Org confirms receipt (TC-AP-05-011)<br>4. Re-check balance after each step | Balance and "available" drop by exactly $50.00 at step 2 ("Recording a distribution takes the amount out of the fund balance right away"). No further change at step 3. *(Corrected 2026-11-27: the earlier rule "recording does not change balances" no longer applies.)* | P1 | Functional | Staging |
| TC-AP-05-009 | AP-05.4 | Pending-DD / foreign unapproved org not selectable | Org in due diligence (foreign country) | 1. Open distribution org dropdown<br>2. Try forging the org id in the request | Org not offered; forged request rejected server-side | P1 | Security | Staging |
| TC-AP-05-010 | AP-05.4 | Distribution amount validation | Approved org | 1. Amount 0, -10, `abc`, 1e9, 10.999<br>2. Save | Invalid values rejected with messages; decimals limited to 2 places | P2 | Validation | Staging |
| TC-AP-05-011 | AP-05.4 | Receipt confirmed by org completes trace | Distribution recorded | 1. As org user, confirm funds received in Organization Portal (`/organization/funds`)<br>2. Reload distributions<br>3. Compare fund balance before/after step 1 | Receipt column shows confirmed with date. Fund balance does **not** change again on confirmation (it was debited when recorded). | P2 | Integration | Staging |
| TC-AP-05-012 | AP-05.1 | Restricted vs unrestricted fund separation | Gifts to Zakat and General | 1. Verify Zakat balance never includes General gifts and vice versa | Funds tracked separately; totals per fund = sum of confirmed credits − confirmed refunds | P1 | Functional | Staging |

## AP-06 Beneficiaries
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-06-001 | AP-06.1 | Empty state and sub-links | No beneficiaries | 1. Open `/admin/beneficiaries` | "No beneficiaries yet"; **New beneficiary** button; links "Child profiles submitted by organizations →" and "Quarterly program updates →" | P3 | UI | Any |
| TC-AP-06-002 | AP-06.2 | Create beneficiary with required fields | Staging | 1. **New beneficiary**<br>2. Program `QA-Education`, Country `Bangladesh`<br>3. **Create beneficiary** | Saved; internal ID auto-assigned and different from the public sponsorship ID; defaults Eligibility pending, Approval pending, Consent missing (automation: one "QA-Weekly <stamp>" beneficiary per weekly run, never made public; beneficiaries have no Delete, so teardown sets it rejected/ineligible) | P1 | Functional | Staging |
| TC-AP-06-003 | AP-06.2 | Required field validation | — | 1. Leave Program and/or Country empty<br>2. Create | Blocked with required-field errors (observed 2026-12-03: replayed creates with an empty Program or Country are refused (nothing created)) | P2 | Validation | Staging |
| TC-AP-06-004 | AP-06.2 | Status dropdown values | — | 1. Inspect Eligibility, Approval status, Consent | Eligibility: pending / under review / verified / ineligible; Approval: pending / approved / rejected / returned; Consent: missing / uploaded / verified | P3 | UI | Any |
| TC-AP-06-005 | AP-06.2 | Age field validation | — | 1. Age = -1, 0, 150, `ten`, 17<br>2. Create | Non-numeric/negative/unrealistic ages rejected (verify the accepted range) (observed 2026-12-03: -1, 150 and "ten" are not stored; 0 and 17 are) | P2 | Validation | Staging |
| TC-AP-06-006 | AP-06.2 | Private fields never exposed publicly | Beneficiary with Private legal name, DOB, Guardian info, approved + consent verified | 1. View `/sponsor-a-child` and donor's `/portal/sponsorships`<br>2. View page source / network JSON | Only public ID, age, city/country, program, public story are shown; private fields absent from HTML and API payloads (automation: private fields are set on the public QA child SP-36F302C6 and restored; donor-portal half needs a verified donor) | P1 | Security | Staging |
| TC-AP-06-007 | AP-06.2 | Private fields not in audit text | After TC-AP-06-006 | 1. Open `/admin/audit` | Creation entry present; no legal name, DOB or guardian text in the audit record | P1 | Audit | Staging |
| TC-AP-06-008 | AP-06.2 | Public story XSS | — | 1. Public story = XSS probe<br>2. Approve + consent verified<br>3. Open public Sponsor-a-Child | Text rendered escaped; no script execution (automation: the probe story is set on the QA child SP-36F302C6 and restored in the same test) | P1 | Security | Staging |
| TC-AP-06-009 | AP-06.2 | Public sponsorship ID uniqueness (verify) | Beneficiary with public ID `QA-001` | 1. Create another with `QA-001` | Duplicate rejected or clearly flagged (observed 2026-12-03: a replayed save with another beneficiary's public ID is not stored. A new beneficiary has no public ID ("—") until approval) | P2 | Validation | Staging |
| TC-AP-06-010 | AP-06.2 | Recipient organization link | Approved org exists | 1. Select org in "Recipient organization"<br>2. Save | Beneficiary linked; org shows the beneficiary (verify) | P3 | Functional | Staging |
| TC-AP-06-011 | AP-06.3 | Org submission listed for review | Org submits child profile via Organization Portal | 1. Open `/admin/beneficiaries/submissions` | Row: Reference, Organization, Age · program · country, Updated, Status pending | P1 | Integration | Staging |
| TC-AP-06-012 | AP-06.3 | Approve requires the consent checkbox | Pending submission | 1. Open `/admin/beneficiaries/submissions/<uuid>`<br>2. Click **Approve** with "I have checked the consent documentation and it is valid for the photo and story." unticked<br>3. Tick it, leave "Public sponsorship ID (optional)" empty, Approve | Step 2 blocked with an error, nothing published. Step 3: status Approved, beneficiary created with consent verified, SP-ID generated (`SP-` + 8 hex), profile visible on `/sponsor-a-child`. Audit "Child profile approved (beneficiary created)". | P1 | Functional | Staging |
| TC-AP-06-013 | AP-06.3 | Return submission to the organization | Pending submission | 1. Click **Return to the organization** with "Specific reason" empty<br>2. Enter reason "Consent document is unsigned. Please upload the signed form." → **Return with reason** | Step 1 blocked (reason required). Step 2: status returned, nothing published, org sees the reason in `/organization/children` and can resubmit. There is **no Reject** action (corrected 2026-11-27). | P2 | Functional | Staging |
| TC-AP-06-014 | AP-06.4 | Quarterly update visible only after approval | Org posts Q update for sponsored child | 1. Check donor portal before approval<br>2. Approve in `/admin/beneficiaries/updates`<br>3. Check donor portal | Not visible before approval; visible to that child's sponsor after; not visible to other donors | P1 | Integration | Staging |
| TC-AP-06-015 | AP-06.1 | IDOR on beneficiary UUID | Role without Beneficiaries (e.g. Finance) | 1. Paste a beneficiary detail/edit URL | Access denied; no private data returned | P1 | Security | Staging |

## AP-07 Sponsorships
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-07-001 | AP-07.1 | Section empty states | No sponsorships | 1. Open `/admin/sponsorships` | "Needs review / incomplete: Nothing pending review."; "Active & awaiting sponsorship: No active sponsorship rows yet."; **New sponsorship** button | P3 | UI | Any |
| TC-AP-07-002 | AP-07.2 | Create sponsorship | Staging: beneficiary exists | 1. **New sponsorship**<br>2. Beneficiary, Monthly amount `30`, Frequency monthly, Status awaiting, Consent verified, Start date today<br>3. **Create sponsorship** | Created; funds received = $0 until a gift is recorded; appears under "Active & awaiting sponsorship" (automation: uses the run's non-public beneficiary, so the row is listed under "Needs review / incomplete", not "Active & awaiting") (observed 2026-12-03: detail shows SPS-… ID, Monthly amount $30.00, Consent Verified, Donor D-…, Funds received $0.00. The list shows IDs only (no stage note) and its Consent column is the beneficiary's) | P1 | Functional | Staging |
| TC-AP-07-003 | AP-07.2 | Required fields | — | 1. Submit without Beneficiary or Monthly amount | Blocked with validation errors | P2 | Validation | Staging |
| TC-AP-07-004 | AP-07.2 | Beneficiary dropdown only lists existing records | No beneficiaries | 1. Open form | Only "Choose a beneficiary"; cannot create | P2 | Negative | Any |
| TC-AP-07-005 | AP-07.2 | Monthly amount validation | — | 1. Amount 0, -30, `abc`, 30.555, 100000 | Invalid values rejected; valid amounts saved with 2 decimals (observed 2026-12-03: 0, -30, abc and 30.555 are refused (amount unchanged); 100000 is accepted) | P2 | Validation | Staging |
| TC-AP-07-006 | AP-07.2 | Sponsor linking by email / public ID | Registered donor `qa.donor1` | 1. Enter donor email in "Sponsor public ID or email"<br>2. Save<br>3. Donor opens `/portal/sponsorships` | Sponsorship visible to that donor only; unknown email shows a clear error (verify) (observed 2026-12-03: unknown email → "No donor matches that public ID or email", nothing created) | P1 | Integration | Staging |
| TC-AP-07-007 | AP-07.1 | Missing consent → Needs review | Sponsorship with Consent missing | 1. Open list | Row in "Needs review / incomplete"; not shown publicly | P1 | Functional | Staging |
| TC-AP-07-008 | AP-07.2 | Status transitions | Existing sponsorship | 1. awaiting → partially sponsored → sponsored → inactive | Each saves; sponsored/inactive child no longer shown as "awaiting" on public Sponsor-a-Child | P2 | Functional | Staging |
| TC-AP-07-009 | AP-07.2 | Stage note is label only | — | 1. Enter Stage note "QA note"<br>2. Save | Stored and displayed; no approval workflow triggered ("not an approval queue") | P3 | Functional | Staging |

## AP-08 Recipient Organizations
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-08-001 | AP-08.1 | Empty state | No orgs | 1. Open `/admin/recipients` | "No recipient organizations yet"; **Add organization** button; foreign-institution notice | P3 | UI | Any |
| TC-AP-08-002 | AP-08.2 | Create organization | Staging | 1. **Add organization**<br>2. Legal name (English) `QA Test Orphanage`, Country Bangladesh, contact name/phone/email<br>3. **Create organization** | Saved; public organization ID assigned; status **pending due diligence** | P1 | Functional | Staging |
| TC-AP-08-003 | AP-08.2 | Required fields | — | 1. Leave Legal name (English) or Country empty | Blocked with errors (observed 2026-12-03: replayed creates with an empty name or country are refused) | P2 | Validation | Staging |
| TC-AP-08-004 | AP-08.2 | Contact email / phone format | — | 1. Email `abc`, phone `xyz` | Invalid email rejected; phone format validated (verify) | P3 | Validation | Staging |
| TC-AP-08-005 | AP-08.2 | Country list | — | 1. Open Country dropdown | Bangladesh, Pakistan, United States pinned at top; full ISO list follows | P3 | UI | Any |
| TC-AP-08-006 | AP-08.2 | Physical address internal only | Org with address | 1. Check public pages, Organization Portal views for other orgs, donor portal | Address never shown publicly | P1 | Security | Staging |
| TC-AP-08-007 | AP-08.3 | Compliance approval workflow | Pending org | 1. As `qa_compliance` complete due diligence and approve | Status approved; Overview "approved" count +1; org's portal opens fully | P1 | Functional | Staging |
| TC-AP-08-008 | AP-08.3 | Self-registered org appears for review | Org registers at `/organization/register` | 1. Open `/admin/recipients` | Org listed as pending due diligence with registration data | P1 | Integration | Staging |
| TC-AP-08-009 | AP-08.2 | Text fields XSS | — | 1. Put XSS probe in Directors and officers, Program purpose, References<br>2. View org detail | Rendered escaped | P1 | Security | Staging |
| TC-AP-08-010 | AP-08.2 | Long text and Unicode | — | 1. Legal name (local language) in Bangla `বারাকাহ এতিমখানা`, 5,000-char Program purpose | Saved and displayed correctly; length limits enforced gracefully (observed 2026-12-03: 5,000 characters in Program purpose are cut to 4,000 without a message) | P3 | Validation | Staging |

## AP-09 Contact
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-09-001 | AP-09.1 | Empty state | None | 1. Open `/admin/contact` | "No contact conversations yet" | P3 | UI | Any |
| TC-AP-09-002 | AP-09.1 | Public contact submission appears | Staging | 1. Submit `/contact` form (Category: Zakat Question)<br>2. Open `/admin/contact` | Name listed; opening shows email, category, message | P1 | Integration | Staging |
| TC-AP-09-003 | AP-09.1 | AI chat history attached | Visitor chatted with Barakah Assistant, then submitted contact | 1. Open the contact entry | Message + website AI chat history shown | P2 | Integration | Staging |
| TC-AP-09-004 | AP-09.1 | Message XSS | Message with XSS probe | 1. Open entry | Escaped; no execution in admin (stored XSS) | P1 | Security | Staging |
| TC-AP-09-005 | AP-09.2 | Delete conversation permanently | Entry exists | 1. Click **Delete**, confirm | Confirmation prompt; entry removed; audit entry recorded | P2 | Functional | Staging |
| TC-AP-09-006 | AP-09.1 | Honeypot submissions not stored (verify) | Staging | 1. Submit contact form with hidden "Company website" filled (via devtools) | Not listed in admin | P2 | Security | Staging |

## AP-10 Support Inbox
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-10-001 | AP-10.1 | Empty state per priority | No tickets | 1. Open `/admin/inbox`, then tabs Urgent, High, Normal, Low | "Inbox empty"; per-tab "No URGENT tickets." etc.; URL `?priority=` updates | P3 | UI | Any |
| TC-AP-10-002 | AP-10.1 | Donor ticket appears with priority | Staging | 1. Donor creates ticket priority High<br>2. Open inbox | Ticket in All and High tabs only | P1 | Integration | Staging |
| TC-AP-10-003 | AP-10.2 | Admin replies, donor sees reply | Ticket exists | 1. Open ticket, send reply<br>2. Donor opens `/portal/support?ticket=<id>` | Reply visible to donor in thread; ordering by time | P1 | Integration | Staging |
| TC-AP-10-004 | AP-10.2 | Donor reply reaches admin | Thread open | 1. Donor replies<br>2. Admin reloads | New message shown; notification bell increments | P2 | Integration | Staging |
| TC-AP-10-005 | AP-10.1 | Invalid priority parameter | — | 1. Open `/admin/inbox?priority=foo` | Graceful fallback to All or empty; no error page | P3 | Negative | Any |
| TC-AP-10-006 | AP-10.2 | Ticket message XSS | Donor message with XSS probe | 1. Admin opens ticket | Escaped | P1 | Security | Staging |
| TC-AP-10-007 | AP-10.2 | Ticket isolation (IDOR) | Two donors with tickets | 1. Donor A opens `/portal/support?ticket=<Donor B id>` | Access denied; B's messages never shown | P1 | Security | Staging |

## AP-11 Reporting
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-11-001 | AP-11.1 | Filter preview renders | — | 1. Open `/admin/reports` | Filters: By date range, By country, By program, By donation type, Zakat only, By restricted fund, By donor, By beneficiary, By campaign (each "All") | P3 | UI | Any |
| TC-AP-11-002 | AP-11.2 | Generate is disabled ("soon") | — | 1. Click **Generate report (soon)** | Nothing generated; no file downloaded; preview-only notice "Report generation and download are coming soon" | P2 | Functional | Any |
| TC-AP-11-003 | AP-11.1 | Filter options populate from data (verify) | Gifts in several funds/countries | 1. Open each dropdown | Options reflect live data, not only "All" | P3 | Functional | Staging |
| TC-AP-11-004 | AP-11 | Board / Auditor can access Reporting | `qa_board` | 1. Log in, open Reporting | Accessible (read-only) | P2 | Security | Staging |

## AP-12 Audit Trail
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-12-001 | AP-12.1 | Columns and ordering | — | 1. Open `/admin/audit` | Columns Timestamp, User, Action, Record; newest first | P2 | UI | Any |
| TC-AP-12-002 | AP-12.1 | No edit/delete controls | — | 1. Inspect the page and row actions | No edit or delete actions; log is immutable | P1 | Security | Any |
| TC-AP-12-003 | AP-12.1 | Financial actions are audited | Staging | 1. Perform refund, record distribution, change tax status<br>2. Open audit | Each action logged with user and record ID (observed 2026-12-03 (refund half): "Super Admin · Full refund issued (67 cents) · donation <uuid>" (record is the internal id, not DN-…)) | P1 | Audit | Staging |
| TC-AP-12-004 | AP-12.1 | RBAC changes audited | Staging | 1. Create role, edit role areas, invite user, deactivate user, soft-delete user | Each logged (observed 2026-12-03: role created, area added/removed and user role change are audited; user create, password change, deactivate and delete are not (NOTES O34)) | P1 | Audit | Staging |
| TC-AP-12-005 | AP-12.1 | Org portal failures audited | Staging | 1. Fail sign-in at `/organization/login` | "Organization sign-in failed" entry with `organization_user` | P2 | Audit | Staging |
| TC-AP-12-006 | AP-12.1 | Timestamp timezone consistency | — | 1. Perform an action at a known time<br>2. Compare displayed timestamp | Timestamp matches the documented timezone | P3 | Functional | Staging |
| TC-AP-12-007 | AP-12.1 | Deleted records keep history | Staging: delete contact conversation / soft-delete user | 1. Open audit | Prior history still present ("retain history here rather than disappearing") | P1 | Audit | Staging |

## AP-13 Users & Roles
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-13-001 | AP-13.1 | Roles table lists 8 system roles | — | 1. Open `/admin/users` | Board / Auditor, Compliance, Content Manager, Donor Support, Finance, Recipient / Program Manager, Sponsorship Coordinator, Super Administrator; Type System; areas match the matrix in the feature list | P2 | UI | Any |
| TC-AP-13-002 | AP-13.2 | Create custom role | Staging | 1. **+ Create role**<br>2. NAME `QA Viewer`, tick Overview + Reporting<br>3. **Create role** | Role listed with 2 areas, Type custom; audit entry | P2 | Functional | Staging |
| TC-AP-13-003 | AP-13.2 | Role name required / unique | — | 1. Create with empty NAME<br>2. Create with `Finance` | Both rejected with clear messages | P2 | Validation | Staging |
| TC-AP-13-004 | AP-13.2 | Role with no areas (verify) | — | 1. Create role with no area ticked | Rejected or warning; user with it can't open any area | P3 | Validation | Staging |
| TC-AP-13-005 | AP-13.3 | Edit role updates all assigned users | `qa_finance` assigned Finance | 1. Remove Donors from Finance<br>2. **Save role**<br>3. `qa_finance` reloads | Donors hidden from sidebar and `/admin/donors` blocked for all Finance users | P1 | Security | Staging |
| TC-AP-13-006 | AP-13.3 | Reset to default | After TC-AP-13-005 | 1. **Reset to default** on Finance | Areas back to default 8 | P2 | Functional | Staging |
| TC-AP-13-007 | AP-13.3 | Super Administrator role locked | — | 1. Open Super Administrator role | No area checkboxes and no Save/Reset; text "Super Administrator always has full access." | P1 | Security | Any |
| TC-AP-13-008 | AP-13.4 | Team search & status filter | ≥2 users | 1. Search by name, username, email<br>2. Filter Active / Inactive<br>3. **View users** on a role | Correct subsets; counter "N of M team members" | P3 | Functional | Any |
| TC-AP-13-009 | AP-13.5 | Invite team member | Staging, SMTP enabled | 1. **+ Invite team member**<br>2. FULL NAME, USERNAME `qa_finance`, EMAIL, ROLE Finance, PASSWORD<br>3. **Create user** | User created Active; invite email delivered from noreply mailbox; user can log in with given password | P1 | Functional | Staging |
| TC-AP-13-010 | AP-13.5 | Invite with SMTP offline | SMTP disabled | 1. Create user | User created and clear warning that invite email was not sent (no silent failure) (verify) | P2 | Negative | Staging |
| TC-AP-13-011 | AP-13.5 | Invite validation | — | 1. Duplicate USERNAME / EMAIL<br>2. Invalid email<br>3. Weak/short password | Each rejected with a message | P2 | Validation | Staging |
| TC-AP-13-012 | AP-13.5 | Extra access on top of role | Staging | 1. ROLE Content Manager + tick extra "Support inbox"<br>2. Log in as that user | Sidebar shows Site content, Custom code, Support inbox; role areas show "Included in role" and are not removable | P2 | Functional | Staging |
| TC-AP-13-013 | AP-13.6 | Edit member: change role & password | `qa_finance` | 1. Change role to Donor Support, set NEW PASSWORD<br>2. **Save changes**<br>3. Log in with old and new passwords | Old password fails, new works; new areas apply; audit logged | P1 | Functional | Staging |
| TC-AP-13-014 | AP-13.6 | Deactivate member blocks login & active session | `qa_finance` logged in elsewhere | 1. Set STATUS Inactive, save<br>2. Inactive user clicks any page<br>3. Try fresh login | Existing session is ended on the next request; login refused | P1 | Security | Staging |
| TC-AP-13-015 | AP-13.6 | Soft delete member | `qa_temp` | 1. **Delete** under "Remove team member"<br>2. Try to log in as `qa_temp` | Cannot sign in; user hidden from active list; record retained (soft delete); audit entry | P1 | Security | Staging |
| TC-AP-13-016 | AP-13.6 | Cannot delete / demote the last Super Admin (verify) | Single Super Admin | 1. On own account try Delete, Inactive, or role change | Blocked with message, so the system can't be left without a Super Admin (Not applicable on staging (2026-12-02): two Super Admins exist; demoting one to test the guard would lock people out) | P1 | Negative | Staging |
| TC-AP-13-017 | AP-13.6 | IDOR on user edit UUID | `qa_content` (no Users & Roles area) | 1. Open `/admin/users/<superadmin-uuid>/edit` directly<br>2. Replay a save server action | Access denied; no change | P1 | Security | Staging |
| TC-AP-13-018 | AP-13.6 | Privilege escalation via form tampering | Non-super admin with Users area via extra access (verify) | 1. Edit own account, tamper ROLE to Super Administrator in request | Rejected server-side (Not applicable (2026-12-02): Users & Roles cannot be granted as extra access, so no non-super user can edit accounts) | P1 | Security | Staging |

## AP-14 Site Content
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-14-001 | AP-14.1 | Page list | — | 1. Open `/admin/content` | 12 pages (Home, About, Zakat, Sponsor a Child, Transparency, Financial Reports, Contact, Child Safeguarding, Donation, Privacy, Recurring & Refund, Terms) with Path, Status, Menu, Edited, View/Edit/Delete | P2 | UI | Any |
| TC-AP-14-002 | AP-14.3 | SEO editor loads values & previews | — | 1. Click Edit on Home | Index status, SEO title with counter `x/60`, Meta description `x/160`, Google preview, OG preview "auto from SEO"; "Page content is not edited here" | P3 | UI | Any |
| TC-AP-14-003 | AP-14.3 | Counters update live | — | 1. Type in SEO title and Meta description | Counters update per character | P3 | UI | Any |
| TC-AP-14-004 | AP-14.3 | Over-limit behaviour (60 / 160) | — | 1. Enter 61-char title and 161-char description<br>2. **Save SEO** | Over-limit is clearly warned or blocked. **Note:** live data already has descriptions at 162–176/160 on 9 pages, so confirm the intended rule (observed 2026-12-02: 61/161 characters are warned by the counter but saved) | P2 | Validation | Staging |
| TC-AP-14-005 | AP-14.3 | Save SEO reflected on public page | Staging | 1. Change About SEO title to `QA About Title`<br>2. Save, open `/about` | `<title>`, `meta[name=description]`, `og:title`, `og:description` updated | P1 | Integration | Staging |
| TC-AP-14-006 | AP-14.3 | Draft index status | Staging | 1. Set Transparency to Draft, save<br>2. Open `/transparency` and header | Behaviour per spec (noindex or hidden; removed from menu since only Published + Menu-ON appear) | P1 | Functional | Staging |
| TC-AP-14-007 | AP-14.2 | Menu toggle | Staging | 1. Toggle Contact menu OFF<br>2. Reload public site | Contact removed from header; page still reachable by URL | P2 | Integration | Staging |
| TC-AP-14-008 | AP-14.2 | Drag-to-reorder menu | Staging | 1. Drag Contact above About<br>2. Reload public header | Order matches; persists after admin reload | P2 | Integration | Staging |
| TC-AP-14-009 | AP-14.4 | Delete page confirmation | Staging | 1. Click Delete on a policy page<br>2. Cancel, then confirm | Cancel keeps page; confirm removes per spec; public URL behaviour (404 or restore) documented; audit logged. Check whether Home can be deleted (risk) | P1 | Functional | Staging |
| TC-AP-14-010 | AP-14.3 | SEO field XSS / meta injection | — | 1. SEO title `"><script>alert(1)</script>`<br>2. Save, view public page source | Escaped inside `<title>`/meta; no script execution | P1 | Security | Staging |
| TC-AP-14-011 | AP-14.3 | View public page link | — | 1. Click **View public page** | Opens matching public URL | P3 | Functional | Any |
| TC-AP-14-012 | AP-14.1 | Draft policy pages not managed (gap) | — | 1. Compare list to footer policies | Conflict of Interest, International Activities, Donor Privacy, Accessibility are not listed, so their SEO can't be managed. Log as a gap. | P3 | Functional | Any |

## AP-15 Custom Code
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-15-001 | AP-15.1 | Empty list & counters | No snippets | 1. Open `/admin/custom-code` | ALL 0, HEADER 0, BODY 0, FOOTER 0, ACTIVE 0; "No snippets yet"; tabs All / Header / Body / Footer | P3 | UI | Any |
| TC-AP-15-002 | AP-15.2 | Add header snippet | Staging | 1. **Add new snippet**<br>2. LABEL `QA meta`, DESTINATION Header, CODE `<meta name="qa-test" content="1">`<br>3. **Save as #1** | Saved as serial #1; counters HEADER 1 / ACTIVE 1; public page `<head>` contains the tag on next load (observed 2026-12-02: snippets are injected client-side (present in the RSC payload and the rendered DOM, not in view-source)) | P1 | Integration | Staging |
| TC-AP-15-003 | AP-15.2 | Body and Footer destinations | Staging | 1. Add Body snippet `<div id="qa-body"></div>`, Footer snippet `<div id="qa-foot"></div>` | Body snippet right after `<body>` opens; Footer before `</body>` | P1 | Integration | Staging |
| TC-AP-15-004 | AP-15.2 | Serial order = load order | Two header snippets | 1. Add #1 and #2 in header | #1 appears before #2 in `<head>` | P2 | Functional | Staging |
| TC-AP-15-005 | AP-15.2 | CODE required | — | 1. Save with empty CODE | Blocked | P3 | Validation | Staging |
| TC-AP-15-006 | AP-15.2 | Scope: public site only | Header snippet with `<script>console.log('qa')</script>` | 1. Open public page, `/portal/login`, `/admin` | Runs on public pages; does **not** load inside `/admin` (verify for `/portal` and `/organization`) | P1 | Security | Staging |
| TC-AP-15-007 | AP-15.1 | Only Content Manager / Super Admin can manage | `qa_finance` | 1. Open `/admin/custom-code` and `/admin/custom-code/new` | Access denied; this area can inject script into the site | P1 | Security | Staging |
| TC-AP-15-008 | AP-15.1 | Disable / delete snippet | Snippet exists | 1. Toggle inactive<br>2. Delete | Removed from public output; counters update; audit logged | P2 | Functional | Staging |
| TC-AP-15-009 | AP-15.2 | Broken HTML does not break site | — | 1. Save `<div><span>` (unclosed) in Body | Public pages still render and stay usable | P2 | Negative | Staging |

## AP-16 Email Accounts
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-16-001 | AP-16.1 | Offline banner when none enabled | Both mailboxes disabled | 1. Open `/admin/email-accounts` | "EMAIL DELIVERY OFFLINE" banner; ALL 2 / ENABLED 0 / NOREPLY 1 / SUPPORT 1 | P2 | UI | Any |
| TC-AP-16-002 | AP-16.1 | Filter tabs | — | 1. Click All, Noreply, Support, Custom | Lists filter correctly | P3 | UI | Any |
| TC-AP-16-003 | AP-16.2 | Add custom mailbox | Staging | 1. **Add email**<br>2. DISPLAY NAME, PURPOSE Custom, host/port/SSL/username/password/from<br>3. **Create account** | Saved; listed under Custom; password not shown back in plain text (observed 2026-12-03: the sender address must use @barakahfoundationusa.com (server rule)) | P2 | Functional | Staging |
| TC-AP-16-004 | AP-16.2 | Display name required; port numeric | — | 1. Empty DISPLAY NAME<br>2. PORT `abc` / 70000 | Rejected | P3 | Validation | Staging |
| TC-AP-16-005 | AP-16.2 | From email locked per purpose | — | 1. Edit Noreply and Support accounts | FROM EMAIL read-only "Locked for this purpose." | P2 | Functional | Any |
| TC-AP-16-006 | AP-16.3 | Enable with valid credentials + Send test | Staging with real Hostinger password | 1. Edit Support, enter password, tick Enabled, save<br>2. TEST SEND TO a QA inbox → **Send test** | Banner disappears; test email arrives using the "SMTP test email" template | P1 | Integration | Staging |
| TC-AP-16-007 | AP-16.3 | Wrong SMTP password | Staging | 1. Enter wrong password, Enabled, Send test | Clear error (e.g. "SMTP 535 authentication failed"); no crash | P2 | Negative | Staging |
| TC-AP-16-008 | AP-16.3 | Send test validation | — | 1. TEST SEND TO empty / `abc` | Required/email-format validation | P3 | Validation | Any |
| TC-AP-16-009 | AP-16.2 | Stored SMTP password not exposed | Mailbox with password | 1. Open edit page, view source/network | Password field empty/masked; secret not in HTML/JSON | P1 | Security | Staging |
| TC-AP-16-010 | AP-16.3 | Delete mailbox | Custom mailbox | 1. **Delete**, confirm | Removed; if it was the only enabled mailbox, offline banner returns | P2 | Functional | Staging |
| TC-AP-16-011 | AP-16 | End-to-end email features with SMTP on | Support + Noreply enabled | 1. Register donor (verification), forgot password, donate, contact form, invite admin | Each email delivered from the correct mailbox | P1 | Integration | Staging |

## AP-17 Settings
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-17-001 | AP-17 | Settings menu sections | — | 1. Open `/admin/settings` | Menu: Organization, Email accounts (Offline badge), Email templates, Security, Payments | P3 | UI | Any |
| TC-AP-17-002 | AP-17.1 | Legal name required | — | 1. Clear LEGAL NAME<br>2. **Save organization** | Validation error; not saved | P2 | Validation | Staging |
| TC-AP-17-003 | AP-17.1 | Save legal name & address | Staging | 1. Update LEGAL NAME and ORGANIZATION ADDRESS<br>2. Save<br>3. Check footer/contact/receipt | New values used across site, receipts and emails | P2 | Integration | Staging |
| TC-AP-17-004 | AP-17.1 | Blank address hides it publicly | Address blank | 1. Open `/contact` | No mailing-address line and no placeholder address (observed 2026-11-30: the earlier "will be published when available" notice was removed) | P3 | Functional | Any |
| TC-AP-17-005 | AP-17.1 | Tax status options | — | 1. Inspect TAX-EXEMPT STATUS | "501(c)(3) — application pending", "501(c)(3) — approved" | P3 | UI | Any |
| TC-AP-17-006 | AP-17.2 | Edit email template copy | Staging | 1. Email templates → change BRAND LINE (HEADER), FOOTER TAGLINE, NO-REPLY NOTICE<br>2. **Save template**<br>3. Send SMTP test | Test email shows new copy; layout and colours unchanged | P2 | Functional | Staging |
| TC-AP-17-007 | AP-17.2 | Template list | — | 1. Open Email templates | Shared brand & footer, Admin invite, Admin role updated, SMTP test email | P3 | UI | Any |
| TC-AP-17-008 | AP-17.3 | Security section links to MFA | — | 1. Settings → Security → **Open MFA settings** | Opens `/admin/security`; explains there is no org-wide MFA requirement switch | P3 | Functional | Any |
| TC-AP-17-009 | AP-17.4 | Payments shows Stripe test mode | — | 1. Settings → Payments | "Stripe test mode is connected"; "Live charges stay off"; STRIPE_SECRET_KEY is `sk_test_` Ready; STRIPE_WEBHOOK_SECRET Ready; no key values displayed | P1 | Security | Any |
| TC-AP-17-010 | AP-17 | Settings restricted to Super Admin | `qa_finance` | 1. Open `/admin/settings` | Access denied (Settings area only in Super Administrator role by default) | P1 | Security | Staging |
| TC-AP-17-011 | AP-17.2 | Template XSS | — | 1. FOOTER TAGLINE = XSS probe, save, send test | Escaped in email HTML and in admin preview | P2 | Security | Staging |

---

## Cross-module / RBAC

### Role visibility (one test per system role)
For each role: create the user on **Staging** (TC-AP-13-009), log in, then check (a) the sidebar shows **only** the listed areas and (b) direct URLs for areas outside the role are blocked (redirect or 403, with no data in the HTML/RSC payload). Seeded users: `QA_ROLE_*_USER` / `QA_ROLE_PASSWORD` (`scripts/seed-test-data.cjs`). Observed 2026-11-30: every role also has **Security** (MFA for its own account); blocked URLs return a server-side 307 to the role's home with an empty body; **Reporting** is in no sidebar and `/admin/reports` redirects home for every role, including Super Admin (finding O21).

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-18-001 | AP-13 | Board / Auditor access | `qa_board` | 1. Log in, review sidebar<br>2. Open `/admin/donors`, `/admin/donations`, `/admin/beneficiaries`, `/admin/users`, `/admin/settings` | Sidebar: Overview, Fund Accounting, Audit Trail, Security only. Listed URLs blocked | P1 | Security | Staging |
| TC-AP-18-002 | AP-13 | Compliance access | `qa_compliance` | 1. Review sidebar<br>2. Open `/admin/donations`, `/admin/funds`, `/admin/content`, `/admin/users` | Sidebar: Overview, Beneficiaries, Recipient Organizations, Contact, Support Inbox, Audit Trail, Security. Listed URLs blocked | P1 | Security | Staging |
| TC-AP-18-003 | AP-13 | Content Manager access | `qa_content` | 1. Review sidebar<br>2. Open `/admin`, `/admin/donors`, `/admin/funds`, `/admin/settings` | Sidebar: Site Content, Custom Code, Security only. Listed URLs blocked (redirect to `/admin/content`); landing page after login is `/admin/content` | P1 | Security | Staging |
| TC-AP-18-004 | AP-13 | Donor Support access | `qa_support` | 1. Review sidebar<br>2. Open `/admin/funds`, `/admin/beneficiaries`, `/admin/audit`, `/admin/custom-code` | Sidebar: Overview, Donors, Donations Ledger, Contact, Support Inbox, Security. Listed URLs blocked | P1 | Security | Staging |
| TC-AP-18-005 | AP-13 | Finance access | `qa_finance` | 1. Review sidebar<br>2. Open `/admin/beneficiaries`, `/admin/sponsorships`, `/admin/users`, `/admin/custom-code` | Sidebar: Overview, Donors, Donations Ledger, Fund Accounting, Contact, Support Inbox, Audit Trail, Security. Listed URLs blocked | P1 | Security | Staging |
| TC-AP-18-006 | AP-13 | Recipient / Program Manager access | `qa_program` | 1. Review sidebar<br>2. Open `/admin/donations`, `/admin/sponsorships`, `/admin/funds/distributions`, `/admin/audit` | Sidebar: Overview, Beneficiaries, Recipient Organizations, Contact, Support Inbox, Security. Listed URLs blocked | P1 | Security | Staging |
| TC-AP-18-007 | AP-13 | Sponsorship Coordinator access | `qa_sponsorship` | 1. Review sidebar<br>2. Open `/admin/recipients`, `/admin/donations`, `/admin/reports`, `/admin/users` | Sidebar: Overview, Beneficiaries, Sponsorships, Contact, Support Inbox, Security. Listed URLs blocked | P1 | Security | Staging |
| TC-AP-18-008 | AP-13 | Super Administrator access | `${ADMIN_USER}` | 1. Review sidebar<br>2. Open every area URL | All 16 sidebar entries (incl. Email Accounts, Security, Settings) accessible | P1 | Security | Any |
| TC-AP-18-009 | AP-13 | Server actions enforce RBAC | `qa_content` | 1. Replay a captured "refund" or "save role" POST request with the Content Manager session | Rejected server-side (not only hidden in UI) | P1 | Security | Staging |

### End-to-end chains
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-18-010 | AP-04/05/12 | Refund chain | Staging: completed $50 Education gift | 1. Full refund in Donations Ledger<br>2. Check ledger status<br>3. Check Education balance<br>4. Check Verified fund activity<br>5. Check Audit Trail<br>6. Check donor's `/portal/donations` | Status refunded; Education −$50; debit row in verified activity; audit entry; donor sees refunded status (observed 2026-12-03: ledger Refunded, fund debited, audit entry; portal half needs a verified donor) | P1 | Integration | Staging |
| TC-AP-18-011 | AP-08/05 | Org approval enables distribution | Staging: org pending DD | 1. Distributions page shows "No recipient organization is approved yet"<br>2. Compliance approves org<br>3. Reload Distributions | Org now selectable; distribution can be recorded; org confirms receipt in Organization Portal | P1 | Integration | Staging |
| TC-AP-18-012 | AP-06/07 | Beneficiary approved + consent verified → public profile | Staging | 1. Create beneficiary with public ID, story, Approval approved, Consent **missing**<br>2. Check `/sponsor-a-child`<br>3. Set Consent verified<br>4. Check again | Not shown while consent missing; shown after (public fields only) and empty state replaced. Disappears when fully sponsored / inactive | P1 | Integration | Staging |
| TC-AP-18-013 | AP-17.1 | Tax status change propagates | Staging | 1. Change TAX-EXEMPT STATUS to "approved", save<br>2. Check admin header pill, `/donate` disclosure, Stripe checkout description, receipt email, donor portal<br>3. Revert to "application pending" | All places switch from "application pending" wording to approved wording and back; audit logged (observed 2026-12-03: "approved" removes the pending disclosure but shows no approved wording at all (NOTES O37)) | P1 | Integration | Staging |
| TC-AP-18-014 | AP-14 | SEO edit → public metadata | Staging | 1. Edit Zakat SEO title/description<br>2. View `/zakat` source | `<title>` and meta description / OG tags updated; Google preview in admin matched | P2 | Integration | Staging |
| TC-AP-18-015 | AP-14 | Menu toggle / reorder → public header | Staging | 1. Toggle Transparency OFF, move Contact to 2nd<br>2. Check public header on desktop and mobile menu | Header reflects both changes; footer links unaffected | P2 | Integration | Staging |
| TC-AP-18-016 | AP-15 | Custom code injected in right location | Staging | 1. Add one Header, one Body, one Footer snippet<br>2. View source of `/`, `/about`, `/donate` | Each snippet in `<head>`, just after `<body>`, just before `</body>` respectively, in serial order | P1 | Integration | Staging |
| TC-AP-18-017 | AP-03/04/05 | Donation end-to-end into admin | Staging | 1. Donate $100 Zakat one-time as new donor email<br>2. Check Overview, Donors, Ledger, Funds, donor portal after sign-up with same email | Gift visible everywhere with consistent amount, fund Zakat credited $100.00; donor gets enhanced impact access (Zakat donor); history linked by email | P1 | Integration | Staging |

---

## Gap-review additions (2026-11-27)
Added after a coverage review of all four portals plus a read-only re-check of the admin org screens. The changes the review found are already reflected in TC-AP-05-008, TC-AP-05-011, TC-AP-06-012 and TC-AP-06-013. IDs continue each module's numbering. New groups: TC-AP-19 (API & platform), TC-AP-20 (Accessibility), TC-AP-21 (Responsive).

### AP-01 / AP-02 / AP-03 / AP-04 / AP-12 additions
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-01-018 | AP-01.5 | TOTP brute force throttled | Staging admin with MFA on | 1. Enter correct password<br>2. Submit 10+ wrong 6-digit codes quickly | Attempts throttled/locked after a threshold (like the 8/15 min password limit); neutral message; audit "Admin sign-in failed" entries; correct code works only after cool-down (observed 2026-12-02: 10 wrong codes each get "That code was not valid." with no throttling (NOTES A22). Run on a temporary user: the limit is per username) | P1 | Security | Staging |
| TC-AP-01-019 | AP-01.5 | TOTP code replay rejected | MFA on; two browsers | 1. Sign in with code C in browser A<br>2. Within the same 30 s window reuse C in browser B | Second use of the same code rejected (or documented as accepted within the window: raise as risk) (observed 2026-12-02: a code already used is refused in a second browser in the same window) | P2 | Security | Staging |
| TC-AP-02-009 | AP-02.4 | Notifications API without session | Logged out | 1. `curl -i https://barakahfoundationusa.com/api/admin/notifications` | **401** JSON `{"unread":0,"notifications":[],"organizationsWaiting":0}`; no real data, no stack trace (observed 2026-11-27) | P2 | API | Any |
| TC-AP-02-010 | AP-02.4 | Notifications API with donor / org session | Donor and org sessions (cookies) | 1. Call `GET /api/admin/notifications` with each session cookie | 401/403; zero counts; no contact/ticket/org data leaked | P1 | Security | Staging |
| TC-AP-02-011 | AP-02.1 | Org counters follow status changes | Staging: 1 approved, 1 pending org | 1. Note Overview "Recipient organizations: N approved, N in due diligence" and bell `organizationsWaiting`<br>2. Approve the pending org<br>3. Reload | approved +1, in due diligence −1, `organizationsWaiting` −1 | P3 | Integration | Staging |
| TC-AP-03-010 | AP-03.3 | CSV formula injection in export | Staging donor named `=HYPERLINK("http://evil.test","x")`, another `+cmd\|' /C calc'!A0`, `@SUM(1)`, `-1+1` | 1. **Export CSV**<br>2. Open in Excel / Sheets | Cells starting with `= + - @` (and tab/CR) are neutralised (prefixed `'` or quoted) so no formula runs (observed 2026-12-03: a donor named =HYPERLINK(…) is exported as '=HYPERLINK(…) (leading quote, neutralised); the weekly run keeps such a donor on a QA alias) | P1 | Security | Staging |
| TC-AP-04-017 | AP-04.3 | Concurrent refund of the same gift | Staging confirmed $50 gift; two admins | 1. Both open the gift<br>2. Both click **Refund** within 1 s | Exactly one Stripe refund and one ledger/fund debit; second request gets a clear "already refunded/in progress" message | P1 | Edge | Staging |
| TC-AP-04-018 | AP-04.1 | Ledger with large data volume | Staging seeded 1,000+ gifts | 1. Open ledger, page/scroll through<br>2. Filter + sort + search | Pagination or virtualised list works; counts and totals consistent across pages; no timeout (< 3 s per page) | P2 | Edge | Staging |
| TC-AP-12-008 | AP-12 | Audit trail with large volume | Staging 5,000+ audit rows | 1. Open `/admin/audit`, page to the oldest entry | Paginated/limited; ordering stable (newest first); no duplicates or gaps between pages | P3 | Edge | Staging |
| TC-AP-12-009 | AP-12 | Timestamps across DST change | Audit entries on 2026-11-01 (DST end) and 2027-03-14 (DST start) | 1. Compare "Timestamp (ET)" with the action's real UTC time | Correct EST/EDT offset; 01:00–02:00 ET duplicate hour ordered correctly | P3 | Edge | Staging |

### AP-05 Distributions additions
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-05-013 | AP-05.4 | Distribution form fields | Approved org exists (e.g. the existing approved test org RO-480641A1) | 1. Open `/admin/funds/distributions` (do not submit) | Fields: Recipient organization (only approved orgs, shown with RO-ID), Fund, Amount (USD), Purpose, Issue date, Payment method (Bank transfer / Mobile money / Cheque / Cash), International transfer (Form 990 Schedule F) block with Local-currency amount, Exchange rate, Rate date; **Record distribution** | P3 | UI | Any |
| TC-AP-05-014 | AP-05.4 | Fund options show available balance | — | 1. Open the Fund dropdown | Each of the 9 funds listed as "<Fund> · $X available", and X matches the Fund Accounting balance card | P2 | Functional | Any |
| TC-AP-05-015 | AP-05.4 | Amount above available balance | Education available $100 | 1. Record $100.01 from Education<br>2. Record $100.00 | Step 1 rejected ("exceeds available balance" or similar), no row and no debit. Step 2 accepted, available becomes $0.00 | P1 | Negative | Staging |
| TC-AP-05-016 | AP-05.5 | Zakat to non-Zakat-eligible org blocked | Approved org marked "Not Zakat-eligible"; Zakat balance > 0 | 1. Choose that org + Fund Zakat<br>2. Record | Rejected with "Zakat funds go only to Zakat-eligible organizations" (or Zakat not offered); no debit | P1 | Negative | Staging |
| TC-AP-05-017 | AP-05.5 | Forged Zakat distribution | As TC-AP-05-016 | 1. Capture a valid non-Zakat **Record distribution** request<br>2. Replay it with the fund id changed to Zakat | Server rejects; Zakat balance unchanged; attempt not recorded as a distribution | P1 | API | Staging |
| TC-AP-05-018 | AP-05.4 | International transfer validation | Approved foreign org | 1. Fill Local-currency amount `-5`, `abc`; Exchange rate `0`, `-1`; Rate date in the future<br>2. Fill only one of the three fields | Invalid values rejected with messages; partial block either rejected or saved per design (document); USD amount stays authoritative | P2 | Validation | Staging |
| TC-AP-05-019 | AP-05.4 | Schedule F data kept with the distribution | Approved foreign org | 1. Record $100 with Local-currency amount 12,000, rate 120, rate date yesterday, method Bank transfer<br>2. Reopen / export | Values stored exactly; USD = local ÷ rate is consistent (or the difference is shown); method and purpose kept; audit entry written | P2 | Functional | Staging |
| TC-AP-05-020 | AP-05.4 | Issue date boundaries | Approved org | 1. Issue date today, a future date, 1990-01-01, blank | Today accepted; future and blank handled per rule (blocked or warned, document); stored date shown without timezone shift | P3 | Edge | Staging |
| TC-AP-05-021 | AP-05.4 | Concurrent distributions overdraw | Education available $100; two admins | 1. Both record $80 from Education at the same time | Only one succeeds; balance never negative; the other gets an insufficient-balance error | P1 | Edge | Staging |
| TC-AP-05-022 | AP-05.4 | Distribution audited | After TC-AP-05-007 | 1. Open `/admin/audit` | Entry with user, org, fund, amount; no banking details in the text | P2 | Audit | Staging |
| TC-AP-05-023 | AP-05.4 | Only Finance / Super Admin can record | `qa_compliance`, `qa_program` sessions | 1. Open `/admin/funds/distributions`<br>2. Replay a captured **Record distribution** POST with that session | Page blocked; replayed server action rejected; no debit | P1 | Security | Staging |
| TC-AP-05-024 | AP-05.4/AP-08.4 | Suspended org and existing distributions | Distribution recorded to org; org then **Suspended** | 1. Open distribution org dropdown<br>2. View the existing distribution row | Suspended org not selectable for new distributions; existing row and its receipt state are kept unchanged | P2 | Edge | Staging |

### AP-06.3 Child profile submission additions
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-06-016 | AP-06.3 | Submission detail layout | Existing submission (e.g. SUB-7CF2500B) | 1. Open `/admin/beneficiaries/submissions/<uuid>` (view only) | Reference, status, "From <org> (RO-…) · updated <date>"; Proposed public profile: Child photo (Open full size / Download), Approved identifier, Age, City/country, Program, Brief story; Private identity "Never shown publicly or in the Donor Portal"; Consent documentation (file · Reviewed) | P3 | UI | Any |
| TC-AP-06-017 | AP-06.3a | Custom public sponsorship ID | Two pending submissions | 1. Approve #1 with SP-ID `SP-QA000001`<br>2. Approve #2 with the same ID<br>3. Try `bad id!` and a 200-char ID | #1 saved with that ID; duplicate rejected; invalid format/length rejected with a message | P2 | Validation | Staging |
| TC-AP-06-018 | AP-06.3a | Forged approve without consent | Pending submission | 1. Capture the Approve request<br>2. Replay it without the `consentVerified` field (or with `false`) | Server rejects; nothing published; status stays pending | P1 | API | Staging |
| TC-AP-06-019 | AP-06.3 | Private identity moved, not exposed | Submission with private identity filled | 1. Approve<br>2. Check `/sponsor-a-child/<SP-ID>`, page source/JSON-LD, donor `/portal/sponsorships`, audit text | Private identity appears only in the beneficiary's private record; absent from public HTML, RSC payload, JSON-LD, donor portal and audit text | P1 | Security | Staging |
| TC-AP-06-020 | AP-06.3 | Photo / consent files need an admin session | Logged out | 1. `curl -I` `/admin/beneficiaries/submissions/<uuid>/photo`, `/photo?download=1`, `/consent` | **307** to `/admin/login?next=…` with no file bytes (observed 2026-11-27) | P1 | Security | Any |
| TC-AP-06-021 | AP-06.3 | Two reviewers act at once | Pending submission; two admins | 1. Admin A clicks Approve while admin B clicks Return | One action wins; the other gets a "status changed" message; exactly one beneficiary (or none) created; no duplicate SP-ID | P2 | Edge | Staging |
| TC-AP-06-022 | AP-06.3 | Resubmission after return | TC-AP-06-013 returned | 1. Org edits and resubmits<br>2. Reload submissions list/detail | Same reference back to pending (or new linked reference); return reason history kept; audit has both events | P2 | Integration | Staging |
| TC-AP-06-023 | AP-06.3 | Approved submission is final | Approved submission | 1. Open detail<br>2. Replay the Approve / Return request | No Approve/Return controls; replay rejected; no second beneficiary | P2 | Edge | Staging |

### AP-08 Recipient organization detail additions
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-08-011 | AP-08.4–8.8 | Detail page sections | Existing approved test org RO-480641A1 | 1. Open `/admin/recipients/<uuid>` (view only) | Organization ID (read-only), Due-diligence status, Last review; status form; Organization Portal account card; Zakat eligibility; Documents; Edit institution profile with the banking/sanctions note | P3 | UI | Any |
| TC-AP-08-012 | AP-08.4 | Only allowed transitions offered | Staging orgs in each status | 1. Open "New status" for an org in each state | pending → Approved, Closed · approved → Enhanced monitoring, Suspended · enhanced → Approved, Suspended · suspended → Approved, Closed · closed → Approved, Pending due diligence. Current status never offered. No "Rejected" | P1 | Functional | Staging |
| TC-AP-08-013 | AP-08.4 | Forged disallowed transition | Pending org | 1. Capture a valid **Change status** request (`changeRecipientStatusAction`)<br>2. Replay with status `suspended`, then `enhanced_monitoring`, then `rejected` | All rejected server-side; status unchanged; no audit "→" entry (observed 2026-12-03: suspended / enhanced_monitoring / rejected replayed on a pending org are all refused) | P1 | API | Staging |
| TC-AP-08-014 | AP-08.4 | Reason required and audited | Pending org | 1. Choose Approved, leave Reason empty, **Change status**<br>2. Enter reason, submit | Step 1 blocked. Step 2: audit "Due-diligence status: Pending due diligence → Approved" with admin name and reason; Last review = today | P2 | Validation | Staging |
| TC-AP-08-015 | AP-08.4 | Enhanced monitoring keeps portal access | Approved org | 1. Change to Enhanced monitoring<br>2. Org signs in and opens `/organization/children`, `/funds` | Portal still usable; still selectable for distributions; status shown in admin list (automated as TC-OP-04-004 (weekly registration lifecycle; needs an org with a portal account)) | P2 | Integration | Staging |
| TC-AP-08-016 | AP-08.4 | Suspended org limited to safeguarding reports | Approved org with portal user | 1. Change to Suspended<br>2. Org opens children/updates/funds/documents and replays a submit request<br>3. Org reports a safeguarding concern | Only the safeguarding-concern path works; other pages/actions refused server-side; org not selectable for distributions (automated as TC-OP-04-005/006/014 (weekly registration lifecycle)) | P1 | Integration | Staging |
| TC-AP-08-017 | AP-08.4 | Close and reopen keeps records | Suspended org with submissions/docs | 1. Change to Closed<br>2. Reopen to Approved (and on another org to Pending due diligence) | Closed: portal closed; records, documents, beneficiaries, distributions retained. Reopen restores access per new status; all history intact (note: Closed orgs are hidden on /admin/recipients behind "Show closed organizations (N)") | P2 | Functional | Staging |
| TC-AP-08-018 | AP-08.4 | Pending org closed | Self-registered pending org | 1. Change to Closed<br>2. Org signs in | Sign-in refused or closed-state message; no access to portal features (automated as TC-OP-04-007/008 (weekly registration lifecycle)) | P2 | Integration | Staging |
| TC-AP-08-019 | AP-08.4 | Two admins change status at once | Approved org; two admins | 1. Admin A → Suspended and admin B → Enhanced monitoring simultaneously | One wins, the other is told the status changed; final status and audit are consistent (no illegal intermediate transition) | P2 | Edge | Staging |
| TC-AP-08-020 | AP-08.4 | Finance cannot change org status | `qa_finance` session | 1. Open `/admin/recipients/<uuid>`<br>2. Replay a captured Change status request | Page blocked; action rejected server-side | P1 | Security | Staging |
| TC-AP-08-021 | AP-08.5 | Switch off portal account | Org user signed in in another browser | 1. Enter reason → **Switch off account**<br>2. Org reloads a portal page<br>3. Org tries sign-in and forgot-password | Session ends immediately; sign-in refused; reset email not sent (neutral message); audit with reason (automated as TC-OP-02-021 (weekly registration lifecycle)) | P1 | Security | Staging |
| TC-AP-08-022 | AP-08.5 | Sign out everywhere | Org signed in on two browsers | 1. **Sign out everywhere** with reason<br>2. Reload both | Both sessions end; org can sign in again normally; audit entry (automated as TC-OP-02-020 (weekly registration lifecycle)) | P1 | Security | Staging |
| TC-AP-08-023 | AP-08.5 | Switch account back on | After TC-AP-08-021 | 1. Switch the account on<br>2. Org signs in / resets password | Sign-in and reset work again; audit entry (automated as TC-OP-02-022 (weekly registration lifecycle)) | P2 | Functional | Staging |
| TC-AP-08-024 | AP-08.5 | Password never exposed | — | 1. View the account card, page source and RSC payload | No password, hash or reset token anywhere; only name, email, registered and last sign-in dates | P1 | Security | Any |
| TC-AP-08-025 | AP-08.6 | Zakat eligibility toggle | Approved org, Not Zakat-eligible | 1. **Mark Zakat-eligible** without reason, then with reason<br>2. Open distributions with Fund Zakat<br>3. **Mark not Zakat-eligible** | Reason required (verify); eligible org can receive Zakat; after revert Zakat blocked again (TC-AP-05-016); each change audited | P2 | Functional | Staging |
| TC-AP-08-026 | AP-08.7 | Documents download, never inline | Org with uploaded docs | 1. Click a document (or `curl -I` with admin cookie) | `Content-Disposition: attachment`, correct `Content-Type`, `X-Content-Type-Options: nosniff`; an uploaded `.html`/`.svg` is downloaded, never rendered | P1 | Security | Any |
| TC-AP-08-027 | AP-08.7 | Document URLs need an admin session | Logged out | 1. `curl -I /admin/recipients/<uuid>/documents/<uuid>` | **307** to `/admin/login?next=…`, no bytes (observed) | P1 | Security | Any |
| TC-AP-08-028 | AP-08.7 | Role without Recipient orgs can't fetch docs | `qa_finance`, `qa_content` | 1. Open a document URL directly | Blocked (403/redirect); no bytes | P1 | Security | Staging |
| TC-AP-08-029 | AP-08.7 | Document review state | New doc uploaded by org | 1. Open Documents list<br>2. Mark reviewed (if available) | New doc shows not-reviewed state; becomes "Reviewed"; kind and SUB-/SP- reference correct | P3 | Functional | Staging |
| TC-AP-08-030 | AP-08.8 | Registration number owned by admin | Approved org | 1. Admin edits Registration / ID number<br>2. Org opens `/organization/profile` and tries to change it (UI + replayed request) | Admin change saved and audited (field name only); org cannot change it (observed 2026-12-03: audited only as "Recipient organization updated (1 field)", field not named (NOTES O36)) | P2 | Integration | Staging |
| TC-AP-08-031 | AP-08.8 | Contact edits audited by field name only | Approved org | 1. Change contact phone and email<br>2. Open audit | Entry lists changed field names; no old/new values in the audit text (observed 2026-12-03: "Recipient organization updated (2 fields)", no values but no field names either (NOTES O36)) | P2 | Audit | Staging |
| TC-AP-08-032 | AP-08.9 | "Organization emailed" while SMTP offline | Email delivery offline (NOTES O1) | 1. Read audit entries "System · Organization emailed about a staff decision" (2026-11-25)<br>2. Ask the org contact whether the email arrived / check mailbox sent items | Audit wording must match reality: if nothing was sent, the entry should say queued/failed. Log a finding if it claims "emailed" without delivery | P2 | Integration | Any |

### TC-AP-19 API & platform
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-19-001 | AP-01 | Server actions reject cross-origin POST (CSRF) | Admin session | 1. From a page on another origin, auto-submit a form/fetch to an admin server action (e.g. Change status) with the admin cookie | Rejected (Origin/Host mismatch); no change; cookie `SameSite` prevents sending | P1 | API | Staging |
| TC-AP-19-002 | AP-01 | Server actions without session | Logged out | 1. Replay a captured admin server-action POST with no cookie | 401/redirect; no data in the response; no change | P1 | API | Staging |
| TC-AP-19-003 | AP-01 | Garbage action id / body | Admin session | 1. POST to `/admin/recipients` with `Next-Action: deadbeef` and malformed body | 400/404 with generic error; no stack trace or file paths | P3 | API | Staging |
| TC-AP-19-004 | AP-01 | Admin session cookie flags | Logged in | 1. DevTools → Application → Cookies | Session cookie `HttpOnly`, `Secure`, `SameSite=Lax/Strict`, `__Secure-`/`__Host-` prefix if used; no token in localStorage | P1 | Security | Any |
| TC-AP-19-005 | AP-01 | Session id rotates on sign-in | — | 1. Note cookies before login<br>2. Log in | New session id issued (no fixation); pre-login cookie not accepted as a session | P2 | Security | Any |
| TC-AP-19-006 | AP-01 | Admin responses not cached / indexed | Logged in | 1. `curl -I` admin pages with cookie | `Cache-Control: private, no-store`; `X-Robots-Tag: noindex`; `cf-cache-status` not HIT | P2 | Security | Any |
| TC-AP-19-007 | AP-13 | Password change by another admin ends sessions | `qa_support` signed in | 1. Super Admin changes qa_support's password (TC-AP-13-013)<br>2. qa_support reloads | Existing session ends (or documented); old password fails | P2 | Security | Staging |
| TC-AP-19-008 | AP-01 | Error pages leak nothing | Logged in | 1. Open `/admin/recipients/not-a-uuid`, `/admin/beneficiaries/submissions/00000000-0000-0000-0000-000000000000` | Friendly 404/error; only a digest id; no stack, SQL or paths | P2 | Security | Any |
| TC-AP-19-009 | AP-02 | Admin page speed (current data) | Logged in, desktop + throttled 4G | 1. Measure TTFB and LCP for `/admin`, `/admin/donations`, `/admin/audit` | TTFB < 800 ms, LCP < 2.5 s desktop / < 4 s throttled | P3 | Performance | Any |
| TC-AP-19-010 | AP-04/12 | Admin page speed with volume | Staging seeded 10k gifts / 20k audit rows | 1. Repeat TC-AP-19-009 | Same budgets; no server timeouts; memory stable | P3 | Performance | Staging |

### TC-AP-20 Accessibility (WCAG 2.2 AA)
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-20-001 | All | Keyboard-only operation + visible focus | Logged in | 1. Unplug mouse; Tab through login, sidebar, filters, tables, forms, Notifications, Sign out | Every control reachable and operable (Enter/Space/arrows); focus indicator always visible (2.4.7) and not hidden by sticky header (2.4.11) | P2 | Accessibility | Any |
| TC-AP-20-002 | All | Focus order, no keyboard trap | Logged in | 1. Tab/Shift+Tab across each page and through selects/date inputs | Order follows the visual layout (2.4.3); focus never trapped outside dialogs (2.1.2) | P2 | Accessibility | Any |
| TC-AP-20-003 | All | Skip link on admin pages | Logged in | 1. Press Tab once on any admin page<br>2. Activate the skip link | "Skip to content" appears, moves focus to `#main-content` past the sidebar | P3 | Accessibility | Any |
| TC-AP-20-004 | AP-01/08/17 | Labels and autocomplete purpose | — | 1. Inspect login, recipient edit, settings, distribution form | Every input has a programmatic label; required fields marked in text, not only by `*` colour; login uses `autocomplete="username"` / `current-password`; contact fields use `name`/`email`/`tel` (1.3.5) | P2 | Accessibility | Any |
| TC-AP-20-005 | AP-01 | Errors identified and announced | — | 1. Submit login with empty fields (client-side)<br>2. Inspect with a screen reader | Error text next to the field, `aria-invalid="true"`, linked via `aria-describedby`, announced via `role="alert"`/live region; focus moves to the first invalid field (3.3.1) | P2 | Accessibility | Any |
| TC-AP-20-006 | All | Status messages announced | Staging | 1. With NVDA, sign in, save a recipient, approve a submission | "Signing in…", "Saving…", "Approving…", "Returning…" and success/failure notices announced without a focus change (4.1.3) | P2 | Accessibility | Staging |
| TC-AP-20-007 | All | Headings and landmarks | Logged in | 1. Inspect headings/landmarks list (NVDA Insert+F7 or axe) | One `h1` per page, no skipped levels; `header`, labelled `nav` (sidebar), `main` present (1.3.1) | P3 | Accessibility | Any |
| TC-AP-20-008 | All | Unique page titles | Logged in | 1. Visit each sidebar area and detail page | `<title>` unique and descriptive (e.g. "Recipient organizations · Admin") (2.4.2) | P3 | Accessibility | Any |
| TC-AP-20-009 | AP-03/04/08/12 | Data tables marked up correctly | Logged in | 1. Inspect Donors, Ledger, Reconciliation, Recipients, Submissions, Distributions, Audit tables | Real `<table>` with `<th scope>` (or ARIA grid); caption/accessible name; sort state exposed with `aria-sort` | P2 | Accessibility | Any |
| TC-AP-20-010 | All | Colour contrast | Logged in | 1. Run axe / contrast checker on text, placeholders, input borders, focus ring, badges, disabled buttons | Text ≥ 4.5:1 (large ≥ 3:1); UI components and focus indicator ≥ 3:1 (1.4.3, 1.4.11) | P2 | Accessibility | Any |
| TC-AP-20-011 | AP-04/06/08 | Status not by colour alone | Logged in | 1. View status badges (Approved, Pending, Suspended, Reviewed, Refunded, Receipt) in greyscale | Each status readable as text/icon, not only colour (1.4.1) | P2 | Accessibility | Any |
| TC-AP-20-012 | All | Target size | Logged in | 1. Measure icon buttons (show password, bell, row actions, close X, drag handles) | Each ≥ 24×24 CSS px or has enough spacing (2.5.8) | P3 | Accessibility | Any |
| TC-AP-20-013 | All | Reflow at 320 px / 400 % zoom | Logged in | 1. Set viewport 1280 px and zoom 400 % (or width 320 px)<br>2. Visit Overview, Recipient detail, Distributions | No page-level horizontal scroll; content and actions remain available; only data tables may scroll inside their own container (1.4.10) | P2 | Accessibility | Any |
| TC-AP-20-014 | All | Text spacing override | Logged in | 1. Apply the WCAG text-spacing bookmarklet | No clipped/overlapping text in buttons, badges, tables (1.4.12) | P3 | Accessibility | Any |
| TC-AP-20-015 | AP-02 | Reduced motion and chart alternative | OS "reduce motion" on | 1. Open Overview | Animations disabled/reduced; 6-month chart has a text/table alternative (1.1.1) | P3 | Accessibility | Any |
| TC-AP-20-016 | All | Screen-reader smoke | NVDA + Chrome (Windows), VoiceOver + Safari (iPadOS) | 1. Sign in; read Overview; open a recipient; read a submission; open Notifications | All content and controls announced with correct name/role/state; no unlabeled buttons/links | P2 | Accessibility | Any |
| TC-AP-20-017 | AP-02/04/14 | Dialog focus management | Logged in | 1. Open Notifications panel, page-delete confirm, refund confirm (cancel each) | Focus moves into the dialog, is trapped while open, Escape closes, focus returns to the trigger; `role="dialog"` + `aria-modal` + label | P2 | Accessibility | Any |
| TC-AP-20-018 | AP-01 | Show/hide password accessible state | — | 1. Focus the toggle with a screen reader, activate it | Accessible name "Show password"/"Hide password" (or `aria-pressed`) updates and is announced (extends TC-AP-01-006) | P3 | Accessibility | Any |
| TC-AP-20-019 | AP-14 | Keyboard alternative to drag reorder | Staging | 1. Reorder menu pages in Site Content without a mouse (keyboard and single-pointer) | Reorder possible without dragging (move up/down buttons or keyboard pick-up), result announced (2.5.7, 2.1.1) | P2 | Accessibility | Staging |
| TC-AP-20-020 | AP-01 | Session timeout warning | Staging short timeout | 1. Stay idle near the timeout while editing a form | Warning before expiry with option to extend, or unsaved input preserved after re-login (2.2.1) | P2 | Accessibility | Staging |
| TC-AP-20-021 | All | Language of page and parts | — | 1. Inspect `<html lang>` and Arabic/Bangla strings (e.g. Bangla legal names) | `lang="en-US"`; non-English fragments marked with `lang="ar"`/`lang="bn"` where they are static UI copy (3.1.1, 3.1.2) | P3 | Accessibility | Any |

### TC-AP-21 Responsive
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-AP-21-001 | All | Breakpoint sweep | Logged in | 1. View login, Overview, Ledger, Recipient detail, Distributions, Audit at 320, 360, 390, 768, 1024, 1280, 1440, 1920 px | Layout adapts; no overlapping or cut-off content; no page-level horizontal scroll | P2 | Responsive | Any |
| TC-AP-21-002 | All | Mobile sidebar open/close | ≤ 1024 px | 1. Open the menu, navigate, reopen, press Escape | Sidebar collapses to a menu button; opens/closes; Escape closes and focus returns to the button; background not scrollable while open | P2 | Responsive | Any |
| TC-AP-21-003 | AP-04/05/12 | Wide tables contained | 360 and 768 px | 1. Open Ledger, Reconciliation, Distributions, Audit | Tables scroll inside their own container (or stack as cards); headers stay aligned; page body does not scroll sideways | P2 | Responsive | Any |
| TC-AP-21-004 | AP-05/08 | Forms with on-screen keyboard | Phone/tablet | 1. Focus Amount, Email, Phone, Exchange rate fields | Correct keyboards (`inputmode="decimal"`, `type="email"`, `type="tel"`); focused field not hidden by keyboard or sticky header | P3 | Responsive | Any |
| TC-AP-21-005 | All | Orientation change | Tablet | 1. Fill a filter/form in portrait, rotate to landscape and back | Layout reflows; entered values and filters kept | P3 | Responsive | Any |
| TC-AP-21-006 | All | Touch targets on tablet | iPad / Android tablet | 1. Tap row actions, toggles, status selects, bell | Targets easy to hit (≥ 24 px, ideally 44 px); no mis-taps on adjacent controls | P3 | Responsive | Any |
| TC-AP-21-007 | AP-14 | Drag reorder on touch | Staging, tablet | 1. Reorder Site Content menu by touch | Works by touch, or the keyboard/button alternative (TC-AP-20-019) is usable on touch | P3 | Responsive | Staging |
| TC-AP-21-008 | All | Real-device smoke | iPad Safari, Android Chrome tablet, iPhone Safari | 1. Sign in, view Overview, Recipient detail, Submission detail, Distributions; sign out | All pages usable; no layout breaks; sign-in/out works | P2 | Responsive | Any |

---

## Summary
| Module | Cases | P1 | P2 | P3 |
|---|---|---|---|---|
| AP-01 Authentication & security | 19 | 11 | 6 | 2 |
| AP-02 Overview dashboard | 11 | 2 | 6 | 3 |
| AP-03 Donors | 10 | 4 | 5 | 1 |
| AP-04 Donations Ledger | 18 | 10 | 5 | 3 |
| AP-05 Fund Accounting & Distributions | 24 | 13 | 8 | 3 |
| AP-06 Beneficiaries | 23 | 11 | 8 | 4 |
| AP-07 Sponsorships | 9 | 3 | 4 | 2 |
| AP-08 Recipient Organizations | 32 | 15 | 11 | 6 |
| AP-09 Contact | 6 | 2 | 3 | 1 |
| AP-10 Support Inbox | 7 | 4 | 1 | 2 |
| AP-11 Reporting | 4 | 0 | 2 | 2 |
| AP-12 Audit Trail | 9 | 4 | 2 | 3 |
| AP-13 Users & Roles | 18 | 9 | 7 | 2 |
| AP-14 Site Content | 12 | 4 | 4 | 4 |
| AP-15 Custom Code | 9 | 4 | 3 | 2 |
| AP-16 Email Accounts | 11 | 3 | 5 | 3 |
| AP-17 Settings | 11 | 2 | 4 | 5 |
| Cross-module / RBAC (TC-AP-18) | 17 | 15 | 2 | 0 |
| TC-AP-19 API & platform | 10 | 3 | 4 | 3 |
| TC-AP-20 Accessibility (WCAG 2.2 AA) | 21 | 0 | 13 | 8 |
| TC-AP-21 Responsive | 8 | 0 | 4 | 4 |
| **Total** | **289** | **119** | **107** | **63** |

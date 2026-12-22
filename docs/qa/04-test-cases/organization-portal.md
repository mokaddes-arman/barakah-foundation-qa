# Test Cases: Recipient Organization Portal

**Scope:** Organization Portal OP-01 … OP-11 (see [../01-features/organization-portal.md](../01-features/organization-portal.md)), plus API/platform security, accessibility, responsive and end-to-end chains with the admin and donor sides.
**Environment URL:** https://barakahfoundationusa.com/organization/login
**Revised:** 2026-11-27, after a read-only exploration (public pages, JS bundle, route probing, admin screens for the same records).
**Signed-in pages:** observed live on 2026-11-27 with the QA org (`ORG_*` in `.env`, RO-3E03AEEA, approved). Remaining **(verify)** cases depend on data not yet created (child submissions, updates, distributions, messages).

## Test-data conventions
| Item | Value |
|------|-------|
| Test orgs | `QA Org A – <yyyymmdd>` and `QA Org B – <yyyymmdd>`, emails `qa+org-a-<yyyymmdd>@<team-domain>` / `qa+org-b-…`. Create on **staging**. |
| Existing org | `RO-480641A1` is a real partner's account on production. **Don't sign in as it or change it.** Read its admin record only. |
| Valid password | 12+ chars, e.g. `QaOrgPass#2026!` |
| Boundary passwords | 11 chars `QaOrgPass#2` (invalid) · 12 chars `QaOrgPass#20` (valid) · 72 / 73 / 200 / 1000 chars (long) |
| Max lengths (from the form) | Legal name 255 · Registration/ID 128 · Phone 64 · Contact person 255 · Email 255 · Password none |
| XSS probes | `<script>alert(1)</script>` · `"><img src=x onerror=alert(1)>` |
| Files | `ok.jpg` (≤1 MB) · `ok.png` · `ok.pdf` · `big.jpg` (> limit) · `empty.jpg` (0 bytes) · `evil.exe` renamed `evil.jpg` · `xss.svg` (inline script) · `gps.jpg` (EXIF with GPS) · EICAR test string as `eicar.pdf` |
| Admin verification | `${ADMIN_USER}` / `${ADMIN_PASSWORD}`, or role users `qa_compliance`, `qa_finance`, `qa_program` on staging |
| Donor for sponsor checks | `qa.donor1` (verified donor account on staging) |

## Legend
- **Priority:** P1 = critical / money / child-data protection · P2 = important · P3 = cosmetic or low risk
- **Type:** Functional · Negative · Validation · Edge · Security · API · Integration · UI · Accessibility · Responsive
  - `API` = calls the server directly (server action POST, `/api/auth/*`, tampered form payload), bypassing the UI
  - `Edge` = boundaries, unusual state, concurrency, timing
- **Env:** `Any` = read-only, logged-out, prod-safe · `Staging` = creates records, sends email, signs in, or changes state

---

## OP-01 Register institution (`/organization/register`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-OP-01-001 | OP-01.1–.3 | Register page layout | None | 1. Open `/organization/register` | 3-step explainer (Register → Due diligence → Portal opens). Section "Your organization": Legal name (English)*, Registration / ID number (optional), Country*, Phone (optional). Section "Your account": Authorized contact person*, Email*, Password* ("At least 12 characters."), Confirm password*. Consent checkbox, **Register organization**, "Already registered? Sign in". | P2 | UI | Any |
| TC-OP-01-002 | OP-01.6 | Required fields messages | None | 1. Submit the empty form | "Enter the organization's legal name.", "Choose your country.", "Enter the contact person's name.", "Enter the email address.", "Choose a password.", "Confirm your password.", "Please accept the Terms of Use and Privacy Policy." No request sent, no account created. | P1 | Validation | Any |
| TC-OP-01-003 | OP-01.3 | Password 11 chars rejected | None | 1. Valid data, password and confirm = `QaOrgPass#2` (11)<br>2. Submit | Blocked with a minimum-length error. No account created. | P1 | Validation | Any |
| TC-OP-01-004 | OP-01.3 | Password exactly 12 chars accepted | None | 1. Valid data, password and confirm = `QaOrgPass#20` (12)<br>2. Submit | Account created (boundary passes) | P1 | Validation | Staging |
| TC-OP-01-005 | OP-01.6 | Confirm password mismatch | None | 1. Password ≠ Confirm<br>2. Submit | "The two passwords do not match." No account created. | P1 | Validation | Any |
| TC-OP-01-006 | OP-01.6 | Invalid email formats | None | 1. Try `org@`, `org@x`, `@x.com`, `org x@y.com`, `org@@y.com` | Each gives "Enter a valid email address." | P1 | Validation | Any |
| TC-OP-01-007 | OP-01.4 | Country list groups and placeholder | None | 1. Leave "Choose a country" and submit<br>2. Open the list | "Choose your country." Group **Where Barakah works** = Bangladesh, Pakistan, United States. Then group **All countries** in alphabetical order. | P2 | Validation | Any |
| TC-OP-01-008 | OP-01.2 | Optional fields blank | None | 1. Leave Registration/ID and Phone blank<br>2. Submit an otherwise valid form | Registration succeeds | P2 | Functional | Staging |
| TC-OP-01-009 | OP-01.8 | Successful registration | None | 1. Submit a valid form | Signed in right away, lands on `/organization/pending` with the pending due-diligence message. Other features locked. | P1 | Functional | Staging |
| TC-OP-01-010 | OP-01.8 | Org appears in admin | TC-OP-01-009 | 1. Admin → Recipient Organizations<br>2. Open the org<br>3. Admin → Overview and Audit Trail | Listed as **Pending due diligence** with the legal name, country, contact and email entered. Public ID `RO-xxxxxxxx`. Overview "in due diligence" +1. Audit "Organization registered (pending due diligence)". | P1 | Integration | Staging |
| TC-OP-01-011 | OP-01 | Duplicate email | Org A exists | 1. Register again with Org A's email | Clear error. No second account or org created. | P1 | Negative | Staging |
| TC-OP-01-012 | OP-01 | Duplicate email, different case and spaces | Org A exists | 1. Register with ` QA+ORG-A-…@DOMAIN ` (upper case, leading/trailing spaces) | Treated as the same email and rejected as a duplicate | P2 | Edge | Staging |
| TC-OP-01-013 | OP-01 | XSS in legal name and contact name | None | 1. Legal name and contact = XSS probes<br>2. Register<br>3. Open the org in Admin list, detail and Audit | Rendered literally everywhere (portal, admin, audit). No script runs. | P1 | Security | Staging |
| TC-OP-01-014 | OP-01.3 | Show/hide password | None | 1. Type a password<br>2. Click "Show password", then "Hide password" | Toggles masked/plain. Accessible name switches between "Show password" and "Hide password". | P3 | UI | Any |
| TC-OP-01-015 | OP-01.2 | Unicode legal name | None | 1. Legal name `বারাকাহ এতিমখানা` / Urdu `برکت یتیم خانہ`<br>2. Register | Stored and shown correctly in the portal and admin, with no mojibake | P3 | Edge | Staging |
| TC-OP-01-016 | OP-01.5 | Consent required | None | 1. Fill a valid form, leave the consent box unticked<br>2. Submit | "Please accept the Terms of Use and Privacy Policy." No account created. | P1 | Validation | Any |
| TC-OP-01-017 | OP-01.5 | Terms / Privacy links | None | 1. Click "Terms of Use" and "Privacy Policy" in the consent label | Each opens the right policy page in a new tab (`rel="noopener noreferrer"`). Form data is kept. | P3 | UI | Any |
| TC-OP-01-018 | OP-01.2 | Field max lengths | None | 1. Paste 300 chars into Legal name, 200 into Registration/ID, 100 into Phone, 300 into Contact person and Email | Input stops at 255 / 128 / 64 / 255 / 255 chars. Exactly 255 chars in Legal name is accepted. | P3 | Edge | Any |
| TC-OP-01-019 | OP-01 | Server enforces lengths | Staging, proxy (Burp/DevTools) | 1. Capture the register server-action POST<br>2. Replay with a 10,000-char `legalNameEnglish` and 5,000-char `phone` | Rejected server-side, or safely truncated per spec. No 500 error and no stack trace. | P2 | API | Staging |
| TC-OP-01-020 | OP-01 | Server re-validates rules | Staging, proxy | 1. Replay the register POST with: password 8 chars · `consent` missing · `country=ZZ` · malformed email · confirm ≠ password | Every variant is rejected with no account. The server doesn't rely on client checks. | P1 | API | Staging |
| TC-OP-01-021 | OP-01 | Mass assignment ignored | Staging, proxy | 1. Add `status=approved`, `zakatEligible=true`, `organizationId=<other>` and `role=admin` to the register POST | Extra fields ignored. New org is **Pending due diligence**, not Zakat-eligible, and has no admin rights. | P1 | API | Staging |
| TC-OP-01-022 | OP-01.2 | Phone has no format rule | None | 1. Phone = `+880 1711-000000`, then `abc`, then `+1 (855) 555-1212 ext 4` | International formats accepted. Decide (verify with the product owner) whether letters should be rejected, then record the result. | P3 | Validation | Staging |
| TC-OP-01-023 | OP-01.3 | Very long and Unicode passwords | None | 1. Register with a password of exactly 72 bytes<br>2. Sign in with it<br>3. Sign in with its first 71 chars + 1 different char<br>4. Try to register with a 200-char password | Step 2 works. Step 3 fails (every byte counts, no silent truncation). Step 4 is refused with a clear message, stays on the form, creates nothing and never returns a 500 error. Emoji/Unicode passwords round-trip. Observed 2026-12-07: passwords over 72 bytes are refused with "Use at most 72 bytes for the password" | P2 | Edge | Staging |
| TC-OP-01-024 | OP-01.7 | Double submit | None | 1. Fill a valid form<br>2. Double-click **Register organization** / press Enter twice | Button disabled with "Registering…". Exactly one org and one user created. | P2 | Edge | Staging |
| TC-OP-01-025 | OP-01 | Register page while signed in | Signed in as an org | 1. Open `/organization/register` | Redirected to the portal home, or a clear "already signed in" state. No second org created from the same session. | P3 | Edge | Staging |
| TC-OP-01-026 | OP-01 | Registration spam throttling | None | 1. Script 20 registrations from one IP in 1 minute | Throttled or challenged (Cloudflare/app) after a threshold. Admin isn't flooded with pending orgs. Observed 2026-12-09 (capped probe, 10 in 5 s): throttled from the 5th registration with a message, but HTTP 200 instead of 429 (O62) | P2 | Security | Staging |
| TC-OP-01-027 | OP-01 | Email already used by a donor or admin | A donor (`qa.donor1`) and an admin user exist | 1. Register an org with the donor's email<br>2. Register an org with an admin's email | Either rejected, or a separate org identity. Donor/admin passwords never sign in to the org portal, and the org session never gets donor or admin access. Record the behaviour. | P1 | Security | Staging |
| TC-OP-01-028 | OP-01 | Same legal name, different email | Org A exists | 1. Register Org C with Org A's legal name and its own email (+alias); closed again afterwards | Allowed (names aren't unique), but both appear in admin with distinct RO IDs so Compliance can spot the duplicate (verify) | P3 | Edge | Staging |

## OP-02 Sign in & session (`/organization/login`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-OP-02-001 | OP-02.1 | Valid sign-in (approved) | Approved Org A | 1. Enter email + password<br>2. **Sign in** | Lands on the portal home with full navigation. Audit "Organization user signed in" with actor "Organization Portal · <org>". | P1 | Functional | Staging |
| TC-OP-02-002 | OP-04.1 | Valid sign-in (pending) | Pending org | 1. Sign in | Lands on `/organization/pending`, not the full portal | P1 | Functional | Staging |
| TC-OP-02-003 | OP-02.2 | Wrong password | Registered org | 1. Correct email, wrong password | "Invalid email or password." Stays on login. | P1 | Negative | Any |
| TC-OP-02-004 | OP-02.2 | Unknown email, no enumeration | None | 1. Unregistered email + any password<br>2. Compare message and response time with TC-OP-02-003 (10 tries each) | Same message. No consistent timing difference (> ~100 ms) that reveals whether the account exists. | P1 | Security | Any |
| TC-OP-02-005 | OP-02.2 | Empty fields | None | 1. Submit empty<br>2. Email only | "Enter your email address." / "Enter your password." No request sent. | P2 | Validation | Any |
| TC-OP-02-006 | OP-02.5 | Failed sign-in audited | TC-OP-02-003 | 1. Admin → Audit Trail | "Organization sign-in failed" with timestamp. No password or typed email value in the record text. | P2 | Integration | Staging |
| TC-OP-02-007 | OP-02 | Brute-force throttling | Org A | 1. Submit a wrong password 10+ times quickly<br>2. Try the correct password during and after the cool-down | Throttled/locked after a threshold with a neutral message. Correct password works after the cool-down. Other orgs aren't affected. | P1 | Security | Staging |
| TC-OP-02-008 | OP-02.6 | Sign out | Signed in | 1. Sign out<br>2. Press Back<br>3. Reload | Session ended. Back shows no cached portal data (`no-store`). Reload redirects to login. | P1 | Security | Staging |
| TC-OP-02-009 | OP-02.4 | All protected routes guarded | Logged out | 1. Open `/organization`, `/pending`, `/children`, `/updates`, `/funds`, `/documents`, `/messages`, `/profile` directly | Each returns **307 → `/organization/login`** with no page data in the body | P1 | Security | Any |
| TC-OP-02-010 | OP-02.4 | Unknown org routes | None | 1. Open `/organization/dashboard`, `/organization/settings`, `/organization/../admin` | 404 page (no stack trace). The traversal is normalised and doesn't bypass the admin guard. | P3 | Negative | Any |
| TC-OP-02-011 | OP-02.4 | Return path after sign-in | Logged out | 1. Open `/organization/funds`<br>2. Sign in | **Observed: no `next` parameter**, so the user lands on home, not `/funds`. Expected UX: return to the requested page (matches donor/admin). Log as an improvement if unchanged. | P3 | Functional | Staging |
| TC-OP-02-012 | OP-02 | Open redirect not possible | None | 1. Open `/organization/login?next=https://evil.example` and `?callbackURL=//evil.example`<br>2. Sign in | Always stays on barakahfoundationusa.com | P1 | Security | Staging |
| TC-OP-02-013 | OP-02 | Org session can't reach admin or donor portal | Signed in as org | 1. Open `/admin` and `/portal` | Redirected to the respective login. No admin or donor data. | P1 | Security | Staging |
| TC-OP-02-014 | OP-02 | Donor/admin sessions can't reach org portal | Signed in as donor, then as admin | 1. Open `/organization/children` in each session | Redirected to `/organization/login`. No org data. | P1 | Security | Staging |
| TC-OP-02-015 | OP-02 | Donor credentials rejected on org login | Donor `qa.donor1` | 1. Sign in at `/organization/login` with donor credentials | "Invalid email or password." (unless the same email also owns an org account, see TC-OP-01-027) | P1 | Security | Staging |
| TC-OP-02-016 | OP-02 | Session cookie flags | Signed in | 1. DevTools → Application → Cookies | Session cookie is `HttpOnly`, `Secure`, `SameSite=Lax` or `Strict`, has no domain wider than needed, and isn't readable via `document.cookie` | P1 | Security | Staging |
| TC-OP-02-017 | OP-02 | Idle/absolute session expiry | Signed in | 1. Leave idle past the configured timeout (verify value)<br>2. Click a nav link | Redirected to login. Unsaved form data warning if applicable. **Measured 2026-11-30:** the session ends ~30 min after sign-in even while active (absolute timeout; the cookie says 8 h), see NOTES O26. | P2 | Edge | Staging |
| TC-OP-02-018 | OP-02 | Login page while signed in | Signed in | 1. Open `/organization/login` | Redirected to the portal home (or a clear signed-in state) | P3 | Edge | Staging |
| TC-OP-02-019 | OP-02.1 | Loading state | None | 1. Throttle the network to Slow 3G<br>2. Sign in | Button shows "Signing in…" and is disabled. No double request. | P3 | UI | Staging |
| TC-OP-02-020 | OP-04.6 | Admin "Sign out everywhere" | Org A signed in on 2 browsers | 1. Admin → org detail → **Sign out everywhere** with a reason<br>2. Org clicks any link in both browsers | Both sessions end. Audit entry with the reason and admin name. | P1 | Integration | Staging |
| TC-OP-02-021 | OP-04.6 | Switched-off account | Org A | 1. Admin → **Switch off account** with a reason<br>2. Org (signed in) navigates<br>3. Org tries to sign in<br>4. Org requests a password reset | Session ends right away. Sign-in refused with a neutral message. Reset sends nothing. Admin card shows the account switched off. | P1 | Integration | Staging |
| TC-OP-02-022 | OP-04.6 | Switched-off account back on | After TC-OP-02-021 | 1. Admin switches the account back on<br>2. Org signs in | Works with the existing password. Audit records both changes. | P2 | Integration | Staging |
| TC-OP-02-023 | OP-02.7 | No-store and noindex headers | None | 1. `curl -I` login, register, forgot-password, reset-password and one protected route | `Cache-Control: private, no-cache, no-store…`, `X-Robots-Tag: noindex, nofollow`, HSTS, `X-Frame-Options: SAMEORIGIN`, `nosniff` on all of them (observed 2026-11-27) | P2 | Security | Any |
| TC-OP-02-024 | OP-02 | Email case and whitespace on sign-in | Org A | 1. Sign in with ` QA+ORG-A-…@DOMAIN ` | Signs in (email normalised) | P3 | Edge | Staging |
| TC-OP-02-025 | OP-02 | Concurrent sessions | Org A | 1. Sign in on Chrome and Firefox<br>2. Sign out on Chrome | Behaviour matches the spec (either both stay valid or single-session). Signing out on Chrome doesn't break Firefox unexpectedly, and admin "last sign-in" updates. | P3 | Edge | Staging |

## OP-03 Password recovery

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-OP-03-001 | OP-03.1 | Forgot page layout | None | 1. Open `/organization/forgot-password` | Email field with hint "The email your organization signs in with.", **Email me a reset link**, "Remembered it? Sign in", "Barakah staff will never ask for your password." | P3 | UI | Any |
| TC-OP-03-002 | OP-03.1 | Email validation | None | 1. Submit empty, then `org@` | "Enter your email address." / "Enter a valid email address." No request sent. | P2 | Validation | Any |
| TC-OP-03-003 | OP-03.1 | Reset email for registered org | SMTP enabled | 1. Submit Org A's email | Generic confirmation. Reset email received from noreply@ with a working `/organization/reset-password?token=…` link. | P1 | Functional | Staging |
| TC-OP-03-004 | OP-03.1 | Unregistered email | None | 1. Submit an unregistered email | Same generic confirmation, same timing. No email sent. | P1 | Security | Staging |
| TC-OP-03-005 | OP-03.2 | Complete reset | TC-OP-03-003 | 1. Open the link, set a new 12+ char password<br>2. Sign in with the old password, then the new one | Old fails, new works | P1 | Functional | Staging |
| TC-OP-03-006 | OP-03.3 | Link is single-use | After TC-OP-03-005 | 1. Open the same link again | "Reset link unavailable … This link has already been used or has expired." + **Request a new link** | P1 | Security | Staging |
| TC-OP-03-007 | OP-03.3 | Expired link | Link older than the expiry (verify value) | 1. Open it | Same "Reset link unavailable" page | P2 | Negative | Staging |
| TC-OP-03-008 | OP-03.3 | Bogus or missing token | None | 1. Open `/organization/reset-password?token=abc123`<br>2. Open `/organization/reset-password` | "Reset link unavailable" page in both cases. No form, no error stack. (Observed for the bogus token on 2026-11-27.) | P2 | Negative | Any |
| TC-OP-03-009 | OP-03.2 | New password rules | Valid link | 1. 11-char password<br>2. Mismatched confirm<br>3. Empty | Min-length error, "The two passwords do not match.", "Choose a new password." The link stays valid until it's used successfully. | P1 | Validation | Staging |
| TC-OP-03-010 | OP-03.4 | Reset blocked for switched-off account | Account switched off | 1. Request a reset<br>2. Open a link issued *before* the switch-off | No email sent (neutral message). The old link shows "Reset link unavailable" or the reset is refused. | P1 | Security | Staging |
| TC-OP-03-011 | OP-03 | Reset ends other sessions | Org A signed in on browser 2 | 1. Reset the password on browser 1<br>2. Use browser 2 | Browser 2's session is revoked | P1 | Security | Staging |
| TC-OP-03-012 | OP-03.1 | Reset request throttling | None | 1. Request 10 resets for the same email in 1 minute | Throttled. At most a few emails sent. Neutral message throughout. | P2 | Security | Staging |
| TC-OP-03-013 | OP-03 | Token not leaked via Referer | Valid link | 1. Open the reset link with DevTools Network open<br>2. Inspect requests to third parties (Google, Cloudflare) | No request to another origin carries the token in the URL or Referer (`Referrer-Policy: strict-origin-when-cross-origin`) | P2 | Security | Staging |
| TC-OP-03-014 | OP-03 | Token is portal-specific | Donor reset link | 1. Paste a donor reset token into `/organization/reset-password?token=` | Refused. It can't change any org password (and vice versa). | P1 | Security | Staging |
| TC-OP-03-015 | OP-03.3 | Request-new-link path | None | 1. On "Reset link unavailable" click **Request a new link** | Opens `/organization/forgot-password` | P3 | Functional | Any |
| TC-OP-03-016 | OP-03 | Behaviour with SMTP offline | Email delivery offline | 1. Request a reset | Neutral confirmation, or a clear "couldn't send" message. No crash. Nothing implies an email arrived if it didn't. | P2 | Negative | Staging |
| TC-OP-03-017 | OP-03 | Loading states | None | 1. Throttle the network, submit forgot and reset forms | "Sending…" / "Saving…" shown, buttons disabled | P3 | UI | Staging |

## OP-04 Due diligence & organization lifecycle

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-OP-04-001 | OP-04.1 | Pending org is restricted (UI) | Pending org signed in | 1. Try nav items and open `/children`, `/updates`, `/funds`, `/documents`, `/messages` directly | Pending page/message shown. Restricted features unavailable (verify whether profile/messages are allowed while pending). | P1 | Security | Staging |
| TC-OP-04-002 | OP-04.1 | Pending org is restricted (server) | Pending org session, an approved org's captured server-action payloads | 1. Replay "submit child profile", "submit update", "confirm receipt" and "upload document" actions with the pending session | All refused server-side. No record created. | P1 | API | Staging |
| TC-OP-04-003 | OP-04.3 | Approval opens the portal | Pending org | 1. `qa_compliance`: New status = Approved, reason "QA approve" → **Change status**<br>2. Org refreshes | Full portal available. Overview "approved" +1, "in due diligence" −1. Audit "Due-diligence status: Pending due diligence → Approved" with the reason and admin name. | P1 | Integration | Staging |
| TC-OP-04-004 | OP-04.4 | Enhanced monitoring keeps access | Approved org | 1. Admin → Enhanced monitoring<br>2. Org uses every feature | Full access continues. Whether the org is told it's under enhanced monitoring is a product decision. Record what's shown. | P2 | Functional | Staging |
| TC-OP-04-005 | OP-04.4 | Suspended org can only report safeguarding concerns | Approved org with data | 1. Admin → Suspended<br>2. Org opens each page/action | Only the safeguarding-concern route works. Submissions, updates, confirmations and uploads are blocked. Existing records are kept. | P1 | Security | Staging |
| TC-OP-04-006 | OP-04.4 | Suspended restrictions hold server-side | Suspended org session | 1. Replay child-profile / update / confirm-receipt server actions | Refused. No records change. | P1 | API | Staging |
| TC-OP-04-007 | OP-04.4 | Closed org | Suspended or pending org | 1. Admin → Closed<br>2. Org signs in | Portal closed/limited per spec. All records kept in admin. | P2 | Functional | Staging |
| TC-OP-04-008 | OP-04.3 | Closed org reopened | Closed org with history | 1. Admin → Approved (or → Pending due diligence)<br>2. Org signs in | Access matches the new status. Earlier submissions, documents and distributions are intact. | P2 | Functional | Staging |
| TC-OP-04-009 | OP-04.3 | Only allowed transitions offered | One org in each status | 1. Open "New status" in admin for each | Pending: Approved/Closed · Approved: Enhanced monitoring/Suspended · Enhanced: Approved/Suspended · Suspended: Approved/Closed · Closed: Approved/Pending due diligence | P2 | Functional | Staging |
| TC-OP-04-010 | OP-04.3 | Forged transition refused | Pending org, proxy | 1. Replay `changeRecipientStatusAction` with pending → `suspended` (not allowed) | Refused. Status unchanged. No audit "change" entry. | P1 | API | Staging |
| TC-OP-04-011 | OP-04.3 | Reason required | Any org | 1. Change status with an empty Reason | Blocked with a message (verify), or the audit shows an explicit blank. Never silent. | P2 | Validation | Staging |
| TC-OP-04-012 | OP-04.5 | Org is told about the decision | SMTP on | 1. Approve, then suspend the org | Org gets an email (and a portal message, verify) for each decision. Audit "Organization emailed about a staff decision". | P2 | Integration | Staging |
| TC-OP-04-013 | OP-04.5 | Decision email audit vs SMTP offline | Email delivery offline | 1. Change an org status<br>2. Check Audit and the inbox | **Observed 2026-11-25:** audit says "emailed" while SMTP was offline. Expected: the audit reflects the real delivery result (queued/failed), or the email arrives. | P2 | Integration | Staging |
| TC-OP-04-014 | OP-04.3 | Status change while the org is signed in | Approved org signed in | 1. Admin suspends the org<br>2. Org, without reloading, submits a form | Submission refused with a clear message. The next navigation shows the suspended view. | P1 | Edge | Staging |
| TC-OP-04-015 | OP-04 | No distribution to an unapproved org | Pending/suspended/closed orgs only | 1. Admin → Fund Accounting → Distributions → Recipient organization | Only Approved and Enhanced-monitoring orgs listed. With none, "No recipient organization is approved yet…" is shown. | P1 | Integration | Staging |
| TC-OP-04-016 | OP-04.7 | Zakat only to Zakat-eligible orgs | Approved org, not Zakat-eligible | 1. Record a distribution from the Zakat fund to it<br>2. Replay with a forged org id | Blocked in both cases. Mark eligible (with a reason) → allowed. Audit for the eligibility change. Automated by making QA Test Organization temporarily not Zakat-eligible: UI and two replays (the captured Zakat request, and an Education request switched to the Zakat fund id) are refused; eligibility restored afterwards | P1 | Integration | Staging |
| TC-OP-04-017 | OP-04 | Org can't change its own status | Pending org, proxy | 1. Call any status/eligibility admin action with the org session | Refused (401/403). No change. | P1 | API | Staging |
| TC-OP-04-018 | OP-04.1 | Pending page content | Newly registered org | 1. Register<br>2. Read `/organization/pending` | "<Org> · Status: Pending due diligence · Reference RO-xxxxxxxx", review message, **Sign out**. (Passed 2026-11-27 with RO-3E03AEEA.) | P2 | Functional | Staging |
| TC-OP-04-019 | OP-04.1 | Approved org skips the pending page | Approved org | 1. Open `/organization/pending` | Redirected to `/organization` home. (Passed 2026-11-27.) | P3 | Functional | Staging |
| TC-OP-04-020 | OP-04.1 | New registration flagged in admin | Newly registered org | 1. Admin → Recipient Organizations | Org listed first with a "1 waiting" badge and the banner "1 organization has sent something waiting for staff". The badge clears once handled. (First part observed 2026-11-27.) | P2 | Integration | Staging |

## OP-05 Child profile submissions (`/organization/children`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-OP-05-001 | OP-05.1–.5 | Child profile form layout | Approved org | 1. `/organization/children` → **+ Submit new child profile** | List columns Public ID, Age, Program, Consent doc, Stage. Form sections: PRIVATE IDENTITY INFORMATION (Full legal name*, Date of birth, Guardian information) · PROPOSED PUBLIC PROFILE (Approved identifier disabled, Age*, City, Country*, Program*, Brief story*) · CONSENT (file*) · PHOTO (OPTIONAL). **Submit for review**, **Hide form**. (Observed 2026-11-27.) | P2 | UI | Staging |
| TC-OP-05-002 | OP-05.4 | Submit a child profile | Approved org | 1. Fill all fields, upload `ok.jpg` and a consent `ok.pdf`<br>2. Submit | Confirmation with reference `SUB-xxxxxxxx`. Admin → Submissions shows Reference, Organization (name + RO ID), "age · program · country", Updated, status pending. Audit "Organization submitted a child profile". | P1 | Integration | Staging |
| TC-OP-05-003 | OP-05 | Required fields | Approved org | 1. Submit an empty form | Required-field errors. Nothing submitted. | P2 | Validation | Staging |
| TC-OP-05-004 | OP-05.3 | Age boundaries | Approved org | 1. Age = `-1`, `0`, `25`, `26`, `2.5`, `e`, empty<br>2. Replay the submit action with `age=26` and `age=-1` | The input allows 0–25 (`min=0 max=25`). Out-of-range, decimal and empty values are blocked in the UI **and** refused by the server. | P2 | Edge | Staging |
| TC-OP-05-005 | OP-05.5 | Photo accepted types | Approved org | 1. Upload a `.jpg`, `.png`, `.webp` photo<br>2. Try a `.jfif`, `.gif`, `.heic` | JPG/PNG/WebP accepted (the `accept` list). GIF and HEIC rejected; no submission is created. Observed 2026-11-30: the server checks file **content**, not the extension, and stores the detected type, so a `.jfif` (JPEG content) is accepted as a JPEG. That explains the earlier `images.jfif` (O19). | P2 | Functional | Staging |
| TC-OP-05-006 | OP-05.1 | Malicious or wrong files rejected | Approved org | 1. Upload `evil.jpg` (renamed exe), `xss.svg`, an `.html`, a `.pdf` as the photo | Rejected by content check (not just extension). SVG/HTML never stored as an image. Clear message. | P1 | Security | Staging |
| TC-OP-05-007 | OP-05.1 | Oversize and empty files | Approved org | 1. Upload a 10 MB + 1 byte photo<br>2. Submit with an empty (0-byte) consent file | Both rejected, no record created. Observed 2026-11-30: an empty **photo** file is treated as "no photo" (the photo is optional; it's what a browser sends when nothing is chosen), so the empty-file check uses the required consent file. | P2 | Edge | Staging |
| TC-OP-05-008 | OP-05.5 | GPS/EXIF stripped from published photo | Profile with `gps.jpg` approved | 1. Download `/sponsor-a-child/SP-…/photo`<br>2. Inspect with `exiftool` | No GPS or camera/owner metadata. (Observed on SP-62D428DF: no EXIF.) | P1 | Security | Staging |
| TC-OP-05-009 | OP-05.4 | Consent file is mandatory | Approved org | 1. Fill the form without a consent file and submit<br>2. Replay the submit action without `consent` | Step 1 is blocked by the required file input. Step 2 is refused by the server. No SUB record is created. | P1 | API | Staging |
| TC-OP-05-010 | OP-05.5 | Hidden until approved | TC-OP-05-002 | 1. Check `/sponsor-a-child` and `/sponsor-a-child/<expected SP>` before approval<br>2. Admin approves with the consent checkbox<br>3. Re-check | Hidden (404 for the profile URL) until step 2, then visible with public fields only | P1 | Security | Staging |
| TC-OP-05-011 | OP-05.2 | Private identity never exposed | Approved profile | 1. View the public list, profile page, page source, JSON-LD and the photo URL<br>2. Sponsor views it in the Donor Portal<br>3. Admin Audit Trail | Legal name, DOB, guardian and documents appear nowhere except the admin private record. Audit text has no private values. | P1 | Security | Staging |
| TC-OP-05-012 | OP-05.4 | Returned with a reason | Pending submission | 1. Admin: **Return to the organization**, reason "Consent document is unsigned."<br>2. Org opens the submission | Status Returned. Reason visible to the org (page and/or Messages). Not public. | P1 | Integration | Staging |
| TC-OP-05-013 | OP-05.6 | Edit and resubmit returned profile | TC-OP-05-012 | 1. Upload the signed consent<br>2. Resubmit | Same SUB reference back to pending (or a new ref, per design). Admin sees the update. Audit entry. | P2 | Functional | Staging |
| TC-OP-05-014 | OP-05.4 | Approved profile is locked for the org | Approved submission | 1. Try to edit it in the portal<br>2. Replay an edit server action | Not editable. Changes go through a new submission or update. Server refuses the edit. | P2 | Security | Staging |
| TC-OP-05-015 | OP-05.1 | XSS in story and city | Approved org | 1. Brief story and city = XSS probes<br>2. Submit, admin approves<br>3. View admin detail, public page and donor portal | Rendered as text everywhere | P1 | Security | Staging |
| TC-OP-05-016 | OP-05.1 | Story length and Unicode | Approved org | 1. Story with 10,000 chars, Bangla text, emoji, line breaks | Limit enforced with a counter or message. Unicode and line breaks preserved. No layout break on the public card. | P3 | Edge | Staging |
| TC-OP-05-017 | OP-05 | Org data isolation (IDOR) | Orgs A and B both submitted | 1. As A, open B's submission URL/ID<br>2. Iterate IDs | A sees only its own submissions. B's record is denied (403/404) with no data. | P1 | Security | Staging |
| TC-OP-05-018 | OP-05 | Forged org id in the submit action | Org A, proxy | 1. Replay the submit action with Org B's organization id | Record attached to Org A (from the session) or refused. Never attached to B. | P1 | API | Staging |
| TC-OP-05-019 | OP-05 | Double submit | Approved org | 1. Double-click Submit | One submission | P2 | Edge | Staging |
| TC-OP-05-020 | OP-05 | Same child submitted twice | Approved org | 1. Submit identical profile data twice | Allowed, but flagged as a possible duplicate for the reviewer (verify). No silent merge. | P3 | Edge | Staging |
| TC-OP-05-021 | OP-05.5 | Withdrawn child disappears from caches | Published child | 1. Admin unpublishes/marks inactive<br>2. Request `/sponsor-a-child/SP-…` and `/photo` right away, after 5 min, and after 24 h | Page and photo stop being served **within 5 minutes** (Owner rule 2026-12-07 (O15)), never stale after that. Observed 2026-12-07: `public, s-maxage=300, stale-while-revalidate=86400` allows ~24 h (O15, TC-BS-03-023). Observed 2026-12-08: still 404 and unlisted 307 s after retiring (the 24 h re-check stays manual) | P1 | Security | Staging |
| TC-OP-05-022 | OP-08.1 | Upload filename attacks | Approved org | 1. Upload `../../etc/passwd.jpg`, `"><img src=x onerror=alert(1)>.jpg`, `ভাল.jpg` | Stored under a safe name. Shown escaped in admin. Unicode names readable. **Observed 2026-11-30:** `../../etc/passwd.pdf` stored as `passwd.pdf`; the XSS name stored as `%22img src=x onerror=alert(1).pdf`; Bangla name kept. | P2 | Security | Staging |
| TC-OP-05-023 | OP-05 | Session expired mid-form | Approved org, short session | 1. Fill the form, let the session expire<br>2. Submit | Redirected to login with a clear message. No partial record. Data loss warned. | P3 | Edge | Staging |
| TC-OP-05-024 | OP-05.7 | Approval links the beneficiary | Approved submission | 1. Admin → Beneficiaries | New `BN-…` row with the same `SP-…`, Approval Approved, Consent Verified, Institution = the org | P1 | Integration | Staging |
| TC-OP-05-025 | OP-05.4 | Admin-chosen vs generated SP ID | Two pending submissions | 1. Approve #1 with Public sponsorship ID empty<br>2. Approve #2 with `SP-QA000001`<br>3. Try a third with the same `SP-QA000001` | #1 gets a generated `SP-xxxxxxxx`. #2 keeps the custom ID. #3 is rejected as a duplicate. | P2 | Integration | Staging |
| TC-OP-05-026 | OP-05.2 | Date of birth rules | Approved org | 1. DOB tomorrow<br>2. DOB making the child 30 while Age = 10 | Future dates blocked (`max` = today). Inconsistent DOB/Age is flagged, or at least visible to the reviewer. | P3 | Edge | Staging |
| TC-OP-05-027 | OP-05.3 | Story length boundary | Approved org | 1. Story of exactly 1500 chars<br>2. Replay with 1501 and 10,000 chars | 1500 accepted. Longer refused by the server (UI `maxLength=1500`). | P2 | Edge | Staging |
| TC-OP-05-028 | OP-05.3 | Child-form country list consistency | Approved org | 1. Open Country in the child form | **Observed:** starts at Afghanistan with no "Where Barakah works" group (register has one). Bangladesh/Pakistan should be pinned for usability. | P3 | UI | Staging |
| TC-OP-05-029 | OP-05.3 | Programs map to funds | Approved org | 1. Note the 5 programs (Orphan sponsorship, Education, Healthcare, Food & essentials, Housing & shelter)<br>2. Approve one of each | Each approved beneficiary shows the matching program and lines up with a fund (Orphan & Vulnerable Child Support, Education, Healthcare, Food & Essential Needs, Housing & Shelter). Observed 2026-12-08: all 5 programs keep their program; matching funds are Orphan & Vulnerable Child Support, Education, Healthcare, Food & Essential Needs, Housing & Shelter | P3 | Functional | Staging |
| TC-OP-05-030 | OP-05.2 | Private identity not shown back to the org | Submitted profile | 1. After submitting, open the list and the submission | Legal name, DOB and guardian info don't appear in the portal ("not shown again here after you submit"), page source or responses | P1 | Security | Staging |
| TC-OP-05-031 | OP-05.1 | Hide form | Approved org | 1. Fill half the form → **Hide form** → open again | Behaviour per spec (kept or cleared). No accidental submit. | P3 | UI | Staging |

## OP-06 Quarterly program updates (`/organization/updates`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-OP-06-001 | OP-06.2 | Submit quarterly update | Approved org with ≥ 1 **approved** child | 1. `/organization/updates` → create an update for the child + current quarter<br>2. Submit | Admin → Program updates shows Child · quarter, Organization, Updated, Status pending **Observed 2026-11-30:** admin status label is "Waiting for review"; the detail page offers Approve / Return with reason. | P1 | Integration | Staging |
| TC-OP-06-002 | OP-06.1 | Required fields | Approved org | 1. Submit without child, quarter or text | Required-field errors | P2 | Validation | Staging |
| TC-OP-06-003 | OP-06.1 | Only own approved children selectable | Org A has 1 approved + 1 pending child. Org B has children. | 1. Open the child picker | Only Org A's **approved** children listed | P1 | Security | Staging |
| TC-OP-06-004 | OP-06.2 | Hidden from sponsor until approved | TC-OP-06-001, child has a sponsor | 1. Sponsor checks Donor Portal → Sponsorships | Update not visible | P1 | Security | Staging |
| TC-OP-06-005 | OP-06.2 | Visible after approval | TC-OP-06-004 | 1. Admin approves<br>2. Sponsor reloads | Visible to that sponsor, with no private child data | P1 | Integration | Staging |
| TC-OP-06-006 | OP-06.2 | Other donors never see it | Approved update | 1. A different donor checks Sponsorships<br>2. Tries the update ID via URL | Not visible. Denied. Observed 2026-12-09: checked signed out, on the retired child's public page, as Org B, and on the admin update URL as the donor, Org B and with no session (all refused); the second-donor half is covered by the email workstream | P1 | Security | Staging |
| TC-OP-06-007 | OP-06.1 | Duplicate quarter | TC-OP-06-001 | 1. Submit another update for the same child + quarter | Blocked, or handled as a revision. No silent duplicates. | P3 | Negative | Staging |
| TC-OP-06-008 | OP-06.1 | Future or very old quarter | Approved org | 1. Pick next year's quarter, then a quarter before the child was approved | Rejected, or allowed per spec with a warning (verify) | P3 | Edge | Staging |
| TC-OP-06-009 | OP-06.1 | Attachments validation | Approved org | 1. Attach a valid photo/PDF<br>2. Attach `evil.jpg` / `xss.svg` / an oversize file | Valid accepted. Invalid rejected (same rules as OP-05). | P2 | Security | Staging |
| TC-OP-06-010 | OP-06.1 | XSS in update text | Approved org | 1. Update text = XSS probe<br>2. Approve<br>3. View in admin and donor portal | Escaped everywhere | P1 | Security | Staging |
| TC-OP-06-011 | OP-06 | Forged child id | Org A, proxy | 1. Replay the update action with a child id belonging to Org B | Refused. No update created on B's child. | P1 | API | Staging |
| TC-OP-06-012 | OP-06 | Update IDOR | Orgs A and B with updates | 1. As B, request A's update by its ID (admin UUID, SP reference) in every URL shape (path, `?id=`, `?update=`); the portal has no per-update links | Denied (403/404) | P1 | Security | Staging |
| TC-OP-06-013 | OP-06 | Child with no sponsor | Approved child, not sponsored | 1. Submit and approve an update | Saved. Appears for a future sponsor (verify). No error. | P3 | Edge | Staging |
| TC-OP-06-014 | OP-06 | Returned/rejected update (verify) | Pending update | 1. Admin returns or rejects it with a note | Org sees the status and note. Sponsor never sees it. | P2 | Integration | Staging |
| TC-OP-06-015 | OP-06.1 | Updates locked until a child is approved | Approved org, no approved child | 1. Open `/organization/updates` | "Updates can be sent once Barakah has approved at least one child profile." No form. (Observed.) Replaying the update action is refused. | P2 | Functional | Staging |

## OP-07 Funds received (`/organization/funds`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-OP-07-001 | OP-07.1 | Distribution visible to the org | Admin recorded a distribution to Org A | 1. Org opens `/organization/funds` | Listed with ID, fund/purpose, amount (USD, 2 decimals), issued date, payment method, awaiting confirmation *(Observed 2026-12-07: card shows Distribution DS-…, Amount sent, Purpose, "Fund / program · issued", the confirm form and "Authorized recipient representative: <contact>"; the **payment method is not shown** (NOTES O46). Home: "Confirm receipt of 1 distribution →" under Action needed.)* | P1 | Integration | Staging |
| TC-OP-07-002 | OP-07.2 | Confirm receipt | TC-OP-07-001 | 1. Org confirms funds received<br>2. Admin → Distributions | Receipt column shows confirmed with date. Audit entry. *(Observed 2026-12-07: "Receipt of DS-… confirmed. Thank you."; row moves to the receipts table.)* | P1 | Integration | Staging |
| TC-OP-07-003 | OP-07.2 | Fund balance moves once | Fund with $100 available | 1. Record a $50 distribution → note the balance<br>2. Org confirms → note the balance | Balance drops to $50 at step 1 and **doesn't change** at step 2 | P1 | Integration | Staging |
| TC-OP-07-004 | OP-07.2 | Confirm twice | Confirmed distribution | 1. Confirm again (second tab / replay) | Idempotent: still one confirmation and the original date. No error page. | P2 | Edge | Staging |
| TC-OP-07-005 | OP-07 | Distribution isolation | Orgs A and B with distributions | 1. As A, open B's distribution ID | Denied. A sees only its own. | P1 | Security | Staging |
| TC-OP-07-006 | OP-07 | Forged confirmation | Org A, proxy | 1. Replay confirm-receipt with B's distribution id | Refused. B's receipt stays unconfirmed. | P1 | API | Staging |
| TC-OP-07-007 | OP-07/OP-08 | Upload report validation | TC-OP-07-001 | 1. Upload a valid PDF report<br>2. Upload `.exe` / oversize | Valid accepted, visible to admin under Documents. Invalid rejected with a message. Observed 2026-12-09: .exe → "Upload a PDF, JPG, PNG or WebP file."; 10 MB + 1 byte → "The file is larger than 10 MB." | P2 | Validation | Staging |
| TC-OP-07-008 | OP-07.3 | International transfer details | Distribution with a local-currency amount, exchange rate and rate date | 1. Org views it | Local amount, rate and rate date shown with correct formatting (thousand separators, currency code) and match admin *(Observed 2026-12-07: not shown: NOTES O43.)* | P2 | Functional | Staging |
| TC-OP-07-009 | OP-07.1 | Empty state | Approved org with no distributions | 1. Open `/organization/funds` | Friendly empty state, no errors | P3 | UI | Staging |
| TC-OP-07-010 | OP-07 | Suspended org can't confirm | Suspended org with an open distribution | 1. Try to confirm via the UI and a replayed action | Refused | P2 | Security | Staging |
| TC-OP-07-011 | OP-07.1 | Large and fractional amounts | Distributions of $0.01 and $1,250,000.50 | 1. View in the portal | `$0.01` and `$1,250,000.50` shown exactly. No rounding or overflow. *(Observed 2026-12-07: $0.01 shown exactly in the receipts table, but the home "Funds received (2026 Q4)" tile stays "$0": NOTES O45.)* | P3 | Edge | Staging |
| TC-OP-07-012 | OP-07.2 | Partial or disputed receipt (verify) | Open distribution | 1. Look for a way to report a different amount received | Behaviour per spec. If not supported, the org has a documented route (Messages). Record the gap. *(Observed 2026-12-07: the confirm form asks for "Amount received (USD)", so a different amount can be reported; date limited to issue date…today.)* | P3 | Edge | Staging |
| TC-OP-07-013 | OP-07.2 | Confirm-receipt validation (server) | Open distribution to Org A | 1. Capture the **Confirm receipt** request (not sent)<br>2. Replay it with Amount received `0`, `-1`, `abc`, blank; Date received tomorrow, before the issue date, blank | Each refused; the distribution stays "Awaiting confirmation" with no receipt row. (Form: amount text, date limited to issue date…today, note ≤ 500.) | P2 | Validation | Staging |
| TC-OP-07-014 | OP-07.1 | Funds page with an open distribution: accessibility and phone layout | Open distribution to Org A | 1. Run axe (WCAG 2.2 AA) on `/organization/funds`<br>2. Check the confirm form's inputs have labels<br>3. View at 320/360/390 px | No serious/critical axe violations; Amount received, Date received and Note are labelled; no page-level horizontal scroll and the Confirm receipt button stays reachable | P2 | Accessibility | Staging |

## OP-08 Documents (`/organization/documents`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-OP-08-001 | OP-08.1 | Documents page layout | Approved org | 1. Open `/organization/documents` | Help text about receipts/acknowledgments/expense records/periodic reports. Document type* (Receipt, Acknowledgment, Expense record, Periodic report). File* ("PDF, JPG, PNG or WebP, up to 10 MB."). **Upload**. Empty "No documents uploaded yet." (Observed.) | P3 | UI | Staging |
| TC-OP-08-002 | OP-08.1 | Upload a periodic report | Approved org | 1. Type = Periodic report, file `ok.pdf` → **Upload** | Listed in the portal with type and date. Appears in admin org detail → Documents. Audit entry. | P1 | Integration | Staging |
| TC-OP-08-003 | OP-08.1 | Invalid type and size | Approved org | 1. Upload `evil.jpg`, `xss.svg`, `big.pdf`, `empty.pdf` | Rejected with clear messages | P1 | Security | Staging |
| TC-OP-08-004 | OP-08.2 | Reviewed state round-trip | TC-OP-08-002 | 1. Admin marks the document Reviewed<br>2. Org reloads | Org sees "Reviewed" (verify the label) | P3 | Integration | Staging |
| TC-OP-08-005 | OP-08.3 | Files download, never render inline | Uploaded `ok.pdf` and `ok.jpg` | 1. Download each from admin and from the portal<br>2. Check response headers | `Content-Disposition: attachment`, correct `Content-Type`, `nosniff`. Nothing renders in the browser tab. | P1 | Security | Staging |
| TC-OP-08-006 | OP-08 | Document IDOR | Orgs A and B with documents | 1. As A, request B's document URL/ID | Denied (403/404), no bytes returned | P1 | Security | Staging |
| TC-OP-08-007 | OP-08.3 | Document URLs need a session | Logged out | 1. Request `/admin/recipients/<id>/documents/<id>` and the portal document URL | 307 to the matching login. No file bytes. (Admin URL observed 307 on 2026-11-27.) | P1 | Security | Any |
| TC-OP-08-008 | OP-08 | Replace or delete after review (verify) | Reviewed document | 1. Try to delete or replace it | Behaviour per spec. Reviewed evidence can't be silently removed (history kept in audit). | P2 | Functional | Staging |
| TC-OP-08-009 | OP-08 | Malware test file | Approved org | 1. Upload the EICAR test string as `eicar.pdf` | Rejected or quarantined (if scanning exists). Otherwise record the gap. | P2 | Security | Staging |
| TC-OP-08-010 | OP-08.1 | Type required and 10 MB boundary | Approved org | 1. Upload without a type<br>2. Exactly 10 MB file<br>3. 10 MB + 1 byte | 1 blocked. 2 accepted. 3 rejected with a size message (server-side too). | P2 | Edge | Staging |

## OP-09 Messages (`/organization/messages`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-OP-09-001 | OP-09.1 | Messages page layout | Approved org | 1. Open `/organization/messages` | "Send a secure message": Category* (Document request, Fund receipt question, Child profile status, Safeguarding concern), Message* (max 5000), **Send message**. Routing note. "Your messages: No messages yet." (Observed.) | P3 | UI | Staging |
| TC-OP-09-002 | OP-09.1 | Safeguarding concern goes straight to Compliance | Approved org, `qa_compliance` and `qa_program` users | 1. Send category **Safeguarding concern**<br>2. Check what Compliance and Program users see | Immediately visible to Compliance (notification/queue) "without delay". Audited. Not visible to other orgs or donors. A normal category routes to Program / Recipient Support instead. | P1 | Integration | Staging |
| TC-OP-09-003 | OP-09.2 | Suspended org can still report a concern | Suspended org | 1. Submit a concern | Allowed (the only feature left) **Observed 2026-11-30:** a suspended org lands on its restricted page, which has a "Report a safeguarding concern" form ("Send to Compliance"); Messages is not available. | P1 | Functional | Staging |
| TC-OP-09-004 | OP-09 | XSS in message text | Approved org | 1. Message = XSS probe<br>2. Admin opens it | Escaped | P1 | Security | Staging |
| TC-OP-09-005 | OP-09 | Message IDOR | Orgs A and B | 1. As B, request A's ticket by its ID (T- reference, admin UUID) in every URL shape (path, `?ticket=`, `?id=`, `?thread=`); threads open in place, with no per-message links | Denied | P1 | Security | Staging |
| TC-OP-09-006 | OP-09 | Empty state | New approved org | 1. Open Messages | Friendly empty state | P3 | UI | Staging |
| TC-OP-09-007 | OP-09 | Unread indicator (verify) | New staff decision | 1. Check the nav | Unread badge/indicator appears and clears once read | P3 | Functional | Staging |
| TC-OP-09-008 | OP-09.1 | Message validation | Approved org | 1. Send with no category<br>2. Empty body<br>3. 5000 chars, then replay with 5001 | 1 and 2 blocked. 5000 accepted. 5001 refused by the server. | P2 | Validation | Staging |
| TC-OP-09-009 | OP-09.1 | Normal message reaches Program / Recipient Support | Approved org | 1. Send a "Fund receipt question"<br>2. Program Manager and Finance open their queues | Delivered to Program / Recipient Support. Staff reply visible to the org in "Your messages". **Observed 2026-11-30 (O28):** the admin ticket page does not show the organization's message; staff see only the ~300-char inbox preview. | P2 | Integration | Staging |

## OP-10 Profile (`/organization/profile`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-OP-10-001 | OP-10 | Profile page layout | Approved org | 1. Open `/organization/profile` | Legal name and Registration / ID number shown **disabled** with the note "changed by Barakah staff". Editable: Physical address, Authorized contact person, Phone, Email → **Propose changes**. Verification documents upload. Due diligence status read-only. (Observed.) | P2 | UI | Staging |
| TC-OP-10-002 | OP-10.2 | Propose contact changes | Approved org | 1. Change phone and address → **Propose changes**<br>2. Admin opens the org | A proposal awaits staff review (it isn't applied straight to the record). After staff accept it, admin and portal show the new values. Audit records field names only. **Observed 2026-11-30 (resolves O20):** the request appears on the org record as "Profile change request" with **Approve changes / Do not approve** (+ optional note). | P2 | Integration | Staging |
| TC-OP-10-003 | OP-10.1 | Legal name and registration number can't be changed | Approved org, proxy | 1. Enable the disabled inputs in DevTools and submit<br>2. Replay the profile action with new `legalName` / `registrationNumber` | Server ignores or refuses both. The record is unchanged. | P1 | API | Staging |
| TC-OP-10-004 | OP-10.2 | Proposal validation | Approved org | 1. Email `bad@`, phone 65 chars, address 2001 chars, contact name = XSS probe | Invalid email rejected. Max lengths 255/64/2000/255 enforced. Name escaped in portal and admin. | P2 | Validation | Staging |
| TC-OP-10-005 | OP-10.4 | No in-portal password change | Approved org | 1. Look for a change-password option on every page | **Observed: none.** The only route is Forgot password (which needs email). Log as an improvement: signed-in users should be able to change their password with the current one. | P3 | Functional | Staging |
| TC-OP-10-006 | OP-10.2 | Changing the contact email isn't a takeover path | Approved org | 1. Propose a new contact email<br>2. Try signing in with it before and after staff accept it | The sign-in email doesn't change by proposal alone. Any sign-in email change needs staff action and/or verification. | P1 | Security | Staging |
| TC-OP-10-007 | OP-08.2 | Verification documents upload | Approved org | 1. Upload `ok.pdf` under Profile → Verification documents<br>2. Admin opens the org | Listed in the portal and in admin Documents as a verification document | P2 | Integration | Staging |

## OP-11 Portal shell & error handling

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-OP-11-001 | OP-11.1 | Navigation items | Approved org | 1. Read the nav | Home, Profile, Children, Updates, Funds, Documents, Messages + Sign out. The active item is highlighted. (Observed.) | P2 | UI | Staging |
| TC-OP-11-002 | OP-11.1 | Every nav link loads | Approved org | 1. Click each item | Each returns 200 with the right page heading and no console errors | P1 | Functional | Staging |
| TC-OP-11-003 | OP-11.2 | Error boundary | Approved org, force an error (offline mid-navigation, or staging fault injection) | 1. Trigger a page error | "Something went wrong" with **Try again**, **Portal home**, **Sign out**. Only an error digest is shown, never a stack trace. Each button works. **Observed 2026-11-30:** a corrupt RSC payload does not show the boundary: the app recovers with a full page load. The boundary UI itself needs a real server error (dev/manual). | P2 | Negative | Staging |
| TC-OP-11-004 | OP-11.3 | Side panel copy | None | 1. Open login/register/forgot | "Serve with care. Report with trust." and "Nothing you submit is published without review." Bullet list on login/forgot. 3-step explainer on register. | P3 | UI | Any |
| TC-OP-11-005 | OP-11 | Site header and footer on portal pages | None | 1. Check the header and footer on the org pages | Public header (Home…Donate) and the full footer render. The footer "Organization Portal" link points to `/organization/login`. | P3 | UI | Any |
| TC-OP-11-006 | OP-11.2 | Header KPI tiles | Approved org | 1. Note the tiles<br>2. Submit a child profile<br>3. Admin records a distribution and the org confirms it | Children in program, Pending review (+1 after step 2), Funds received (<year> Q<n>, current quarter) and Last report submitted update correctly. Empty values are `0` / `$0` / `—`. | P2 | Functional | Staging |
| TC-OP-11-007 | OP-11.3 | Home "Action needed" | Approved org | 1. With nothing open: "Nothing needs your attention right now."<br>2. Return a submission and record a distribution<br>3. Reload home | Both items listed under Action needed with links. "Recent fund confirmations" lists the confirmed receipt. | P2 | Functional | Staging |

## OP-12 API & platform security

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-OP-12-001 | OP-02.8 | robots and noindex | None | 1. Read `/robots.txt`<br>2. Check meta robots on the org pages<br>3. Check `/sitemap.xml` | `Disallow: /organization` and `/organization/`. `noindex, nofollow`. No org URLs in the sitemap. (Observed.) | P2 | Security | Any |
| TC-OP-12-002 | OP-02.7 | CSP is report-only | None | 1. `curl -I /organization/login` | **Finding:** `Content-Security-Policy-Report-Only` with `'unsafe-inline' 'unsafe-eval'`, so it isn't enforced. Expected before go-live: an enforced CSP. | P2 | Security | Any |
| TC-OP-12-003 | OP-12 | No org REST API exposed | None | 1. GET `/api/organization`, `/api/organization/me`, `/api/org` | 404 (observed). Data is only reachable through authenticated server actions/pages. | P3 | API | Any |
| TC-OP-12-004 | OP-12 | Server action without a session | Logged out, captured action IDs | 1. POST the children/updates/funds/profile server actions with no cookie | Refused (redirect/401). No data in the response. | P1 | API | Staging |
| TC-OP-12-005 | OP-12 | Cross-origin server action (CSRF) | Signed in as org | 1. From another origin, auto-submit a form POST to a portal server action<br>2. Replay with a forged `Origin: https://evil.example` | Rejected (Next.js Origin/Host check + SameSite cookie). No state change. | P1 | API | Staging |
| TC-OP-12-006 | OP-12 | Better Auth endpoints don't mint org access | None | 1. POST `/api/auth/sign-up/email` with a new email<br>2. Use the resulting cookie on `/organization/children` | The account has no org-portal access (no org link) | P1 | API | Staging |
| TC-OP-12-007 | OP-12 | Session endpoint leaks nothing | Logged out, then as org | 1. GET `/api/auth/get-session` | Logged out → `null` (observed). Signed in → user/session basics only: no password hash, no tokens, no other org's data. | P2 | API | Staging |
| TC-OP-12-008 | OP-12 | Unexpected HTTP methods | None | 1. `curl -X PUT/DELETE/TRACE` on `/organization/login` | 405/404, never 200 with a side effect. TRACE disabled. | P3 | API | Any |
| TC-OP-12-009 | OP-12 | Clickjacking | None | 1. Embed `/organization/login` in an iframe on another origin | Blocked (`X-Frame-Options: SAMEORIGIN`, CSP `frame-ancestors 'self'`) | P2 | Security | Any |
| TC-OP-12-010 | OP-12 | Not cached by CDN | None | 1. `curl -I` an org page twice | `cf-cache-status: DYNAMIC` (observed). Never `HIT` for portal pages. | P2 | Security | Any |
| TC-OP-12-011 | OP-12 | Server-action rate limiting | Approved org, script | 1. Fire 200 submit-update actions in 1 minute | Throttled. No duplicate flood in admin. Observed 2026-12-09 (capped probe): 30 refused org actions in 3 s, none throttled (O62) | P2 | Security | Staging |
| TC-OP-12-012 | OP-12 | Malformed server-action payloads | Signed in, proxy | 1. Send broken JSON, wrong types (`age: "abc"`, arrays instead of strings), 5 MB body | 4xx/validation error. No 500 with stack trace. No partial record. | P2 | API | Staging |
| TC-OP-12-013 | OP-12 | Admin action IDs unusable by the org | Org session, admin action ID from the admin bundle (`changeRecipientStatusAction`, `updateRecipientAction`) | 1. POST them with the org cookie | Refused. No change. | P1 | API | Staging |

## OP-13 Accessibility (WCAG 2.2 AA)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-OP-13-001 | OP-01/02/03 | Keyboard-only auth flows | None | 1. Using only Tab/Shift+Tab/Enter/Space, complete login, register (up to submit) and forgot-password | Every control reachable in a logical order. No keyboard trap. Show/hide toggle, country select and consent checkbox all usable. | P1 | Accessibility | Any |
| TC-OP-13-002 | OP-01/02 | Visible focus | None | 1. Tab through each auth page | A clear focus indicator on every element (2.4.7), not hidden by the sticky header (2.4.11) | P2 | Accessibility | Any |
| TC-OP-13-003 | OP-01 | Labels and autocomplete | None | 1. Inspect inputs | Each has a programmatic label. Autocomplete: `organization`, `country-name`, `tel`, `name`, `email`/`username`, `new-password`/`current-password` (observed) (1.3.5) | P2 | Accessibility | Any |
| TC-OP-13-004 | OP-01/02/03 | Errors identified and announced | Screen reader on | 1. Submit an empty register form | Errors in text next to fields, `aria-invalid="true"`, linked by `aria-describedby`, announced, and focus moves to the first invalid field (3.3.1, 4.1.3) | P1 | Accessibility | Any |
| TC-OP-13-005 | OP-02 | Status messages announced | Screen reader on | 1. Sign in with a wrong password<br>2. Watch the "Signing in…" state | The busy state and "Invalid email or password." are announced without moving focus (role=alert/status) | P2 | Accessibility | Any |
| TC-OP-13-006 | OP-01.3 | Password toggle name and state | Screen reader on | 1. Focus the eye button and toggle it | Announced as "Show password" / "Hide password" (or `aria-pressed`). The password field type changes. | P2 | Accessibility | Any |
| TC-OP-13-007 | OP-01.4 | Country groups accessible | Screen reader on | 1. Open the country select | Groups "Where Barakah works" and "All countries" exposed as `optgroup`s. Typing a letter jumps to the country. | P3 | Accessibility | Any |
| TC-OP-13-008 | OP-01.5 | Consent checkbox label | None | 1. Click the label text (not the box)<br>2. Screen reader focus | Clicking the text toggles the box. Announced with the full "I agree to the Terms of Use and Privacy Policy" name. The links inside are separately focusable. | P2 | Accessibility | Any |
| TC-OP-13-009 | OP-11 | Landmarks, headings, skip link, titles | None | 1. Check with axe / screen-reader rotor | "Skip to content" works. One `h1` per page. `main`/`nav`/`footer` landmarks. Unique titles ("Sign in \| Recipient Organization Portal", "Register your organization \| …"). | P2 | Accessibility | Any |
| TC-OP-13-010 | OP-11 | Colour contrast | None | 1. Check the hint text (muted), error text, links and buttons with a contrast tool | Text ≥ 4.5:1 and UI components/focus ring ≥ 3:1 (1.4.3, 1.4.11) | P2 | Accessibility | Any |
| TC-OP-13-011 | OP-11 | Reflow and zoom | None | 1. Browser width 1280 at 400% zoom (= 320 CSS px)<br>2. 200% text-only zoom | No horizontal scrolling, no clipped text or overlapping fields (1.4.4, 1.4.10) | P2 | Accessibility | Any |
| TC-OP-13-012 | OP-11 | Text spacing override | None | 1. Apply the WCAG text-spacing bookmarklet | No content lost or overlapping (1.4.12) | P3 | Accessibility | Any |
| TC-OP-13-013 | OP-11 | Target size | None | 1. Measure the eye toggle, consent checkbox and inline links | ≥ 24×24 CSS px, or enough spacing (2.5.8). The consent box (`size-4` = 16 px) needs its label as the hit area. | P3 | Accessibility | Any |
| TC-OP-13-014 | OP-11.3 | Language of parts | None | 1. Inspect `<html lang>` and the Arabic "بركة" text | `lang="en-US"` on html (observed). Arabic wrapped with `lang="ar" dir="rtl"` (3.1.2). | P3 | Accessibility | Any |
| TC-OP-13-015 | OP-05/08 | Accessible file upload | Approved org | 1. Upload the photo, consent and documents with the keyboard and a screen reader | Inputs labelled, the chosen file name announced, upload errors announced, previews have alt text | P2 | Accessibility | Staging |
| TC-OP-13-016 | OP-05/07 | Data tables | Approved org with data | 1. Inspect the children/funds/documents lists | Real `<table>` with `<th scope>` (or an equivalent ARIA grid). Status not by colour alone (1.4.1). Action buttons have specific names ("Confirm receipt for D-…"). | P2 | Accessibility | Staging |
| TC-OP-13-017 | OP-11.2 | Error page focus | Approved org | 1. Trigger the error boundary | Focus moves to the "Something went wrong" heading or the announcement. Buttons keyboard-operable. | P3 | Accessibility | Staging |
| TC-OP-13-018 | OP-02 | Session timeout warning | Approved org | 1. Approach session expiry while filling a form | Warned before expiry with a way to extend, or data preserved after re-login (2.2.1, 2.2.5) | P3 | Accessibility | Staging |
| TC-OP-13-019 | OP-11 | Screen-reader smoke | None | 1. NVDA + Chrome (Windows) and VoiceOver + Safari (iOS): register-form read-through and sign-in | All labels, hints ("As shown on your registration documents."), errors and buttons read correctly | P2 | Accessibility | Any |
| TC-OP-13-020 | OP-11 | Automated scan | None | 1. Run axe DevTools / Lighthouse a11y on login, register, forgot, reset | No critical or serious violations. Lighthouse a11y ≥ 95. | P2 | Accessibility | Any |

## OP-14 Responsive

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-OP-14-001 | OP-11 | Small phone 320/360 px | None | 1. Open login, register, forgot, reset at 320 and 360 px | No horizontal page scroll. The side panel stacks above or below the form. Buttons full-width and tappable. | P1 | Responsive | Any |
| TC-OP-14-002 | OP-01 | Register grid collapses | None | 1. Register at 390 px, then ≥ 640 px | Paired fields (`sm:grid-cols-2`) are one column on mobile and two columns from the `sm` breakpoint. Labels/hints never truncated. | P2 | Responsive | Any |
| TC-OP-14-003 | OP-11 | Tablet and desktop | None | 1. 768, 1024, 1280, 1440, 1920 px | Two-pane layout (brand panel + form) from tablet up. Form width stays readable. Nothing overlaps at 1024. | P2 | Responsive | Any |
| TC-OP-14-004 | OP-01/02 | Mobile keyboards | Real phone | 1. Focus the email, phone and password fields | Email keyboard for `type=email`, phone keypad for `type=tel`. Focused field not hidden behind the keyboard or sticky header. | P2 | Responsive | Any |
| TC-OP-14-005 | OP-01 | Orientation change keeps data | Real phone | 1. Fill half the register form<br>2. Rotate portrait ↔ landscape | Data kept, layout re-flows, no scroll jump to the top | P3 | Responsive | Any |
| TC-OP-14-006 | OP-01.4 | Long country list on mobile | Real phone | 1. Open the country select on iOS and Android | Native picker shows both groups. Selection persists. | P3 | Responsive | Any |
| TC-OP-14-007 | OP-11.1 | Portal nav on mobile | Approved org | 1. At 360 px open and close the nav and switch pages | Collapsible menu, all items reachable, closes after navigation and with Escape | P2 | Responsive | Staging |
| TC-OP-14-008 | OP-05/07/08 | Lists and tables on mobile | Approved org with data | 1. View children, funds and documents at 360 px | Tables scroll inside their container or stack as cards. The page itself doesn't scroll horizontally. Actions stay reachable. | P2 | Responsive | Staging |
| TC-OP-14-009 | OP-05/08 | Upload from a phone | Real phone | 1. Upload a child photo via camera and via gallery (HEIC on iPhone) | Works. HEIC converted or clearly rejected. Large camera photos resized or rejected with a message. | P2 | Responsive | Staging |
| TC-OP-14-010 | OP-11 | Real-device smoke | iPhone (Safari), Android (Chrome) | 1. Sign in → open each page → sign out | No layout breaks, no zoom-on-focus jumps (inputs ≥ 16 px), sticky header OK | P2 | Responsive | Staging |

## OP-15 End-to-end chains (integration without DB access)
Each chain is verified only through the UIs (portal, admin, donor portal, public site), the Audit Trail, HTTP responses and email. No database queries.

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-OP-15-001 | OP-01→OP-06 | Partner onboarding to sponsor update | Staging, SMTP on, `qa.donor1` | 1. Register Org A → 2. Compliance approves → 3. Org submits child → 4. Admin approves with consent → 5. Child public → 6. Admin creates a sponsorship for `qa.donor1` → 7. Org submits a Q update → 8. Admin approves → 9. Donor sees it | Every step visible in the next actor's UI. Audit has one entry per step with the right actor. No private data on public/donor screens. | P1 | Integration | Staging |
| TC-OP-15-002 | OP-04.7/OP-07 | Zakat distribution trace | Approved org, Zakat fund ≥ $100 | 1. Mark Zakat-eligible → 2. Record a $100 Zakat distribution → 3. Org confirms | Zakat balance −$100 once (at step 2). Receipt confirmed. Audit shows eligibility, distribution and confirmation. Automated at $0.01 from the QA Zakat float (DS-62A923F8, 2026-12-09); the doc's $100 needs a funded Zakat balance | P1 | Integration | Staging |
| TC-OP-15-003 | OP-04 | Lifecycle round trip | Approved org with data | 1. Approved → Enhanced monitoring → Suspended → Approved → Suspended → Closed → Pending due diligence → Approved | At each step the org's access matches OP-04.4. Data intact throughout. Audit lists every transition with its reason. | P1 | Integration | Staging |
| TC-OP-15-004 | OP-05 | Return and resubmit loop | Approved org | 1. Submit → 2. Admin returns with a reason → 3. Org fixes and resubmits → 4. Admin approves | Status goes pending → returned → pending → approved. Reason seen by the org. Profile published only after step 4. | P1 | Integration | Staging |
| TC-OP-15-005 | OP-04.6 | Account switch-off chain | Approved org signed in | 1. Switch off → 2. Session ends, sign-in and reset blocked → 3. Switch on → 4. Sign in | Works as described. 2 audit entries with reasons. The reset-email half needs the mailbox (email workstream); the forgot-password form is rate limited | P1 | Integration | Staging |
| TC-OP-15-006 | OP-01/03/04 | Email notifications with SMTP on | SMTP enabled, mailbox access | 1. Register → 2. Approve → 3. Return a submission → 4. Reset password | Each expected email arrives once, from the right mailbox, with correct links (`https://barakahfoundationusa.com/organization/...`), passes SPF/DKIM/DMARC, and leaks no private child data | P2 | Integration | Staging |
| TC-OP-15-007 | OP-02.5 | Audit trail as oracle | After the chains above | 1. Filter Audit Trail by the test org | Every org-side action (sign-in, failed sign-in, submit, upload, confirm) and admin decision appears exactly once with the correct actor ("Organization Portal · <org>", admin name, or "System") | P2 | Integration | Staging |

---

## Summary

| Module | Cases | P1 | P2 | P3 |
|---|---|---|---|---|
| OP-01 Register institution | 28 | 13 | 8 | 7 |
| OP-02 Sign in & session | 25 | 14 | 5 | 6 |
| OP-03 Password recovery | 17 | 8 | 6 | 3 |
| OP-04 Due diligence & organization lifecycle | 20 | 10 | 9 | 1 |
| OP-05 Child profile submissions | 31 | 13 | 11 | 7 |
| OP-06 Quarterly program updates | 15 | 8 | 4 | 3 |
| OP-07 Funds received | 14 | 5 | 6 | 3 |
| OP-08 Documents | 10 | 5 | 3 | 2 |
| OP-09 Messages | 9 | 4 | 2 | 3 |
| OP-10 Profile | 7 | 2 | 4 | 1 |
| OP-11 Portal shell & error handling | 7 | 1 | 4 | 2 |
| OP-12 API & platform security | 13 | 4 | 7 | 2 |
| OP-13 Accessibility (WCAG 2.2 AA) | 20 | 2 | 12 | 6 |
| OP-14 Responsive | 10 | 1 | 7 | 2 |
| OP-15 End-to-end chains (integration without DB access) | 7 | 5 | 2 | 0 |
| **Total** | **233** | **95** | **90** | **48** |

**By type:** Security 53 · Integration 34 · Functional 26 · Edge 26 · API 20 · Accessibility 21 · UI 17 · Validation 18 · Responsive 10 · Negative 8
**By env:** Any 51 · Staging 182

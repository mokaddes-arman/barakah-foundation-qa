# Test Cases — Donor Portal

**Scope:** Donor Portal authentication (register, verify, sign in, recover) and the signed-in portal (Overview, Donations, Sponsorships, Recurring, Documents, Support, Account), plus integration with the public donation checkout and the Admin Portal.
**URL:** https://barakahfoundationusa.com/portal/login
**Feature reference:** [../01-features/donor-portal.md](../01-features/donor-portal.md)

> ## ⚠️ PRECONDITION / BLOCKER
> Donor email sign-in **requires a verified email**. On 2026-11-25, Admin → Email Accounts showed **"EMAIL DELIVERY OFFLINE"**: noreply@ and support@ are disabled with no password. Verification links, password-reset links, receipts and support mail **cannot be delivered**.
> Before running any test that needs a signed-in donor, provide **one** of the following:
> 1. SMTP enabled (Admin → Email Accounts → Enable + Send test succeeds), **or**
> 2. A Google test account for "Continue with Google", **or**
> 3. A seeded, pre-verified donor account (credentials added to `.env` as `DONOR_EMAIL` / `DONOR_PASSWORD`).
>
> Until then, only the anonymous cases (Env = `Any`, no sign-in precondition) can run.

## Test-data conventions
- **Donor accounts:** disposable test mailboxes only (e.g. `qa+dp-<date>-<n>@<test-domain>`). Never real donor PII.
- **Payments:** Stripe is in **test mode**. Use `.env` values `${CARD_NUMBER}`, `${CARD_EXPIRY}`, `${CARD_CVV}`, `${CARD_NAME}` for successful payments. For declines use the standard Stripe test cards: `4000000000000002` (generic decline) and `4000000000000341` (attaches, then fails on charge).
- **Passwords:** 11-char `Abcdefgh12!` (invalid) / 12-char `Abcdefgh123!` (boundary-valid).
- Name test records with a `QA-` prefix so admins can recognise and clean them up.

## Legend
| Field | Values |
|---|---|
| **Priority** | **P1** = critical path, security or money. **P2** = important function or validation. **P3** = cosmetic or low-risk. |
| **Type** | Functional · Negative · Validation · Security · UI · Integration · Accessibility · Responsive · **API** (direct HTTP / server-action calls that bypass the UI) · **Edge** (boundary, unusual state, concurrency) · **Performance** |
| **Env** | `Any` = safe read-only check, runs anywhere. `Staging` = creates data, payments or emails. Run against a test environment or the current Stripe-test-mode site with QA-prefixed data. |
| **(verify)** | The feature was inferred, not observed live. Confirm it exists before execution and update the case. |

---

## DP-01 Registration (`/portal/register`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-01-001 | DP-01.1 | Register page renders all elements | Signed out | 1. Open `/portal/register` | Heading "Create your account"; fields Full name, Email, Password, Confirm password; Terms & Privacy checkbox; "Sign up with Google"; "Create account"; "Already registered? Sign in" | P2 | UI | Any |
| TC-DP-01-002 | DP-01.1 | Successful email registration | Unused test email; SMTP enabled | 1. Fill valid name, email, 12+ char password, matching confirm<br>2. Tick Terms & Privacy<br>3. Click Create account | Account created; "Creating account…" shown during submit; user told to verify email; verification email received | P1 | Functional | Staging |
| TC-DP-01-003 | DP-01.3 | Full name required | — | 1. Leave Full name empty, fill the rest validly<br>2. Submit | "Enter your full name." shown; no account created | P2 | Validation | Any |
| TC-DP-01-004 | DP-01.3 | Email required | — | 1. Leave Email empty<br>2. Submit | "Enter your email address." shown | P2 | Validation | Any |
| TC-DP-01-005 | DP-01.3 | Invalid email format | — | 1. Enter `abc@`, `abc.com`, `a b@x.com` in turn<br>2. Submit each | "Enter a valid email address." each time | P2 | Validation | Any |
| TC-DP-01-006 | DP-01.3 | Password required | — | 1. Leave Password empty<br>2. Submit | "Choose a password." shown | P2 | Validation | Any |
| TC-DP-01-007 | DP-01.2 | Password 11 chars rejected (boundary −1) | — | 1. Enter 11-char password in both password fields<br>2. Submit | Error "Use at least 12 characters…"; no account created | P1 | Validation | Any |
| TC-DP-01-008 | DP-01.2 | Password exactly 12 chars accepted (boundary) | Unused test email | 1. Enter 12-char password in both fields + valid data<br>2. Submit | No password-length error; account created | P1 | Validation | Staging |
| TC-DP-01-009 | DP-01.3 | Confirm password required | — | 1. Fill Password, leave Confirm empty<br>2. Submit | "Confirm your password." shown | P2 | Validation | Any |
| TC-DP-01-010 | DP-01.3 | Password mismatch | — | 1. Password `Abcdefgh123!`, Confirm `Abcdefgh124!`<br>2. Submit | "Passwords do not match." shown; no account created | P1 | Validation | Any |
| TC-DP-01-011 | DP-01.1 | Terms & Privacy must be accepted | — | 1. Fill all fields validly, leave checkbox unticked<br>2. Submit | "Please accept the Terms and Privacy Policy." shown; no account created | P1 | Validation | Any |
| TC-DP-01-012 | DP-01.1 | Terms / Privacy links | — | 1. Click "Terms" link<br>2. Click "Privacy Policy" link | Open `/policies/terms` and `/policies/privacy` respectively; form input not lost if opened in new tab | P3 | UI | Any |
| TC-DP-01-013 | DP-01.4 | Duplicate email rejected | Existing donor email | 1. Register again with the same email<br>2. Submit | "An account with this email already exists. Sign in instead."; no second account | P1 | Negative | Staging |
| TC-DP-01-014 | DP-01.4 | Duplicate email with different case | Existing `qa+x@…` | 1. Register with `QA+X@…` | Treated as duplicate (same message); no second account | P2 | Negative | Staging |
| TC-DP-01-015 | DP-01.3 | Email whitespace trimmed | — | 1. Enter `  qa+trim@…  `<br>2. Submit | Leading/trailing spaces trimmed; account email stored without spaces (or clear validation error) | P3 | Validation | Staging |
| TC-DP-01-016 | DP-01.1 | Show/hide password toggle | — | 1. Type password<br>2. Click "Show password"<br>3. Click again | Text becomes visible, then masked again; toggle label/aria updates | P3 | UI | Any |
| TC-DP-01-017 | DP-01.1 | Double submit prevention | Unused email | 1. Fill valid data<br>2. Double-click Create account quickly | Button disabled with "Creating account…"; exactly one account created | P2 | Functional | Staging |
| TC-DP-01-018 | DP-01.1 | XSS in Full name | Unused email | 1. Register with name `<img src=x onerror=alert(1)>`<br>2. View name in portal header/Account and Admin → Donors | Name rendered as literal text everywhere; no script executes | P1 | Security | Staging |
| TC-DP-01-019 | DP-01.5 | Sign up with Google | Google test account not yet registered | 1. Click "Sign up with Google"<br>2. Complete Google consent | Redirected back signed in to `/portal`; account created with Google name/email; no email verification needed | P1 | Functional | Staging |
| TC-DP-01-020 | DP-01.1 | "Already registered? Sign in" link | — | 1. Click "Sign in" link | Navigates to `/portal/login` | P3 | UI | Any |
| TC-DP-01-021 | DP-01.1 | Register page while signed in (verify) | Signed-in donor | 1. Open `/portal/register` | Redirected to `/portal` (or page clearly shows user is already signed in) | P3 | Functional | Staging |

## DP-02 Email verification

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-02-001 | DP-02.1 | Unverified account cannot sign in | Registered, unverified donor | 1. Sign in with correct credentials | "Please verify your email before signing in. Use the button below if you need a new link." + "Resend verification email" button; no session created | P1 | Functional | Staging |
| TC-DP-02-002 | DP-02.2 | Resend verification email | Unverified donor; SMTP enabled | 1. From the blocked sign-in, click "Resend verification email" | "If this address still needs verification, a new link is on its way."; new email arrives | P2 | Functional | Staging |
| TC-DP-02-003 | DP-02.3 | Resend while SMTP offline | SMTP disabled (current state) | 1. Click "Resend verification email" | "We could not send a verification email right now. Try again in a few minutes."; no crash | P1 | Negative | Staging |
| TC-DP-02-004 | DP-02.1 | Verification link activates account | Fresh verification email | 1. Click link in email<br>2. Sign in | Email marked verified; sign-in succeeds to `/portal` | P1 | Functional | Staging |
| TC-DP-02-005 | DP-02.1 | Expired verification link (verify) | Link older than expiry window | 1. Open expired link | Clear "link expired" message with way to request a new one; account stays unverified | P2 | Negative | Staging |
| TC-DP-02-006 | DP-02.1 | Re-used verification link (verify) | Link already used | 1. Open the same link again | Handled gracefully (already verified / invalid); no error page | P2 | Negative | Staging |
| TC-DP-02-007 | DP-02.1 | Tampered verification token | Valid link | 1. Alter one character of the token<br>2. Open | Rejected; account not verified | P1 | Security | Staging |
| TC-DP-02-008 | DP-02.2 | Resend for unknown email gives neutral message | — | 1. Trigger resend for an unregistered email | Same neutral "If this address still needs verification…" message; no account enumeration | P2 | Security | Staging |
| TC-DP-02-009 | DP-02.2 | Resend rate limiting (verify) | Unverified donor | 1. Click Resend 10× quickly | Requests throttled; mailbox not flooded | P3 | Security | Staging |

## DP-03 Sign in / session (`/portal/login`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-03-001 | DP-03.1 | Login page renders | Signed out | 1. Open `/portal/login` | "Sign in" heading; Continue with Google; Email; Password; Show password; "Forgot password?"; Sign in; "New donor? Create an account" | P2 | UI | Any |
| TC-DP-03-002 | DP-03.1 | Valid sign-in | Verified donor | 1. Enter valid email/password<br>2. Click Sign in | "Signing in…" then lands on `/portal` Overview | P1 | Functional | Staging |
| TC-DP-03-003 | DP-03.3 | Wrong password | Verified donor | 1. Enter correct email + wrong password | "Wrong email or password." (copy as of 2026-11-27); no session | P1 | Negative | Any |
| TC-DP-03-004 | DP-03.3 | Unregistered email gives same generic error | — | 1. Enter unregistered email + any password | Identical message "Wrong email or password." (no user enumeration) | P1 | Security | Any |
| TC-DP-03-005 | DP-03.1 | Empty fields | — | 1. Click Sign in with empty Email/Password | Required-field validation; no request sent | P2 | Validation | Any |
| TC-DP-03-006 | DP-03.1 | Loading state | Verified donor | 1. Submit valid credentials on throttled network | Button shows "Signing in…" and is disabled until response | P3 | UI | Staging |
| TC-DP-03-007 | DP-03.1 | Show/hide password | — | 1. Type password, toggle Show password | Visibility toggles correctly | P3 | UI | Any |
| TC-DP-03-008 | DP-03.4 | Route guard on all portal routes | Signed out | 1. Open each of `/portal`, `/portal/donations`, `/portal/sponsorships`, `/portal/recurring`, `/portal/documents`, `/portal/support`, `/portal/account` | Each responds **307** → `/portal/login?next=<url-encoded path>`; no portal data in response | P1 | Security | Any |
| TC-DP-03-009 | DP-03.5 | Return to `next` after sign-in (verify) | Verified donor, signed out | 1. Open `/portal/documents` (redirected)<br>2. Sign in | Lands on `/portal/documents`, not Overview | P1 | Functional | Staging |
| TC-DP-03-010 | DP-03.5 | Open redirect – absolute external URL | Verified donor | 1. Open `/portal/login?next=https://evil.example`<br>2. Sign in | Stays on barakahfoundationusa.com (falls back to `/portal`); never redirects off-site | P1 | Security | Staging |
| TC-DP-03-011 | DP-03.5 | Open redirect – protocol-relative / encoded | Verified donor | 1. Repeat with `next=//evil.example`, `next=%2F%2Fevil.example`, `next=/\evil.example`, `next=javascript:alert(1)` | All rejected; lands on `/portal`; no script runs | P1 | Security | Staging |
| TC-DP-03-012 | DP-03.2 | Continue with Google – existing account | Google test account already registered | 1. Click Continue with Google<br>2. Choose account | Signed in to `/portal` as same donor; no duplicate donor in Admin → Donors | P1 | Functional | Staging |
| TC-DP-03-013 | DP-03.2 | Google consent cancelled | — | 1. Click Continue with Google<br>2. Cancel/close consent | Returned to login with no session and a sensible message (no raw error) | P2 | Negative | Staging |
| TC-DP-03-014 | DP-03.6 | Log out ends session | Signed in | 1. Click Log out<br>2. Press browser Back<br>3. Open `/portal/donations` directly | Back shows no cached private data (or redirects); direct URL → 307 to login | P1 | Security | Staging |
| TC-DP-03-015 | DP-03.7 | Session persistence | Signed in | 1. Reload page<br>2. Open portal in new tab | Still signed in; `/api/auth/get-session` returns the session | P2 | Functional | Staging |
| TC-DP-03-016 | DP-03.7 | Session cookie flags | Signed in | 1. Inspect auth cookie in DevTools | `HttpOnly`, `Secure`, `SameSite=Lax/Strict`; not readable via `document.cookie` | P1 | Security | Any |
| TC-DP-03-017 | DP-03.1 | Repeated failed logins throttled (verify) | Verified donor | 1. Submit wrong password 15× | Throttling/lockout message after a threshold; correct password then still works after cooldown | P2 | Security | Staging |
| TC-DP-03-018 | DP-03.1 | Login page while signed in (verify) | Signed in | 1. Open `/portal/login` | Redirected to `/portal` | P3 | Functional | Staging |
| TC-DP-03-019 | DP-03.4 | Donor session cannot access admin | Signed-in donor | 1. Open `/admin` and `/admin/donors` | Redirected to `/admin/login`; no admin data exposed | P1 | Security | Staging |
| TC-DP-03-020 | DP-03.1 | Soft-deleted / disabled donor cannot sign in (verify) | Donor disabled by admin (if supported) | 1. Sign in with that donor | Sign-in refused with generic message; existing session invalidated | P2 | Security | Staging |

## DP-04 Password recovery (`/portal/forgot-password`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-04-001 | DP-04.1 | Forgot-password page renders | — | 1. Click "Forgot password?" on login | `/portal/forgot-password` with Email field, "Send reset link", "Remembered it? Sign in" | P3 | UI | Any |
| TC-DP-04-002 | DP-04.1 | Reset link sent to registered email | Verified donor; SMTP enabled | 1. Enter email<br>2. Send reset link | Neutral confirmation shown; reset email arrives with a single-use link | P1 | Functional | Staging |
| TC-DP-04-003 | DP-04.1 | Unregistered email – no enumeration | — | 1. Enter unregistered email<br>2. Send | Same confirmation as TC-DP-04-002; no email sent | P1 | Security | Any |
| TC-DP-04-004 | DP-04.1 | Email validation | — | 1. Submit empty<br>2. Submit `abc@` | Required / valid-email validation; no request sent | P2 | Validation | Any |
| TC-DP-04-005 | DP-04.2 | Complete reset | Fresh reset link | 1. Open link<br>2. Enter new 12+ char password + confirm<br>3. Submit | Redirected to login showing "Password updated. Sign in with your new password."; new password works | P1 | Functional | Staging |
| TC-DP-04-006 | DP-04.2 | New password below minimum | Fresh reset link | 1. Enter an 11-char new password | Rejected with minimum-12 message | P2 | Validation | Staging |
| TC-DP-04-007 | DP-04.2 | Old password invalid after reset | Completed reset | 1. Sign in with old password | "Could not sign in. Check your email and password." | P1 | Security | Staging |
| TC-DP-04-008 | DP-04.2 | Reset link single-use | Link already used | 1. Re-open the used link and submit | Rejected as invalid/expired; password unchanged | P1 | Security | Staging |
| TC-DP-04-009 | DP-04.2 | Expired reset link (verify) | Link past expiry | 1. Open and submit | Clear expired message with option to request a new link | P2 | Negative | Staging |
| TC-DP-04-010 | DP-04.1 | Reset for Google-only account (verify) | Donor created via Google | 1. Request reset for that email | Defined behaviour (sets a password or explains to use Google); no error | P3 | Functional | Staging |

## DP-05 Portal shell

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-05-001 | DP-05.1 | Navigation items and order | Signed in | 1. View portal header/nav | Home, Overview, Donations, Sponsorships, Recurring, Documents, Support, Account (in this order) + Log out | P2 | UI | Staging |
| TC-DP-05-002 | DP-05.1 | Active-state highlighting | Signed in | 1. Visit each section, incl. a sub-route like `/portal/support?ticket=…` | Only the current section highlighted; Overview active only on exactly `/portal` | P3 | UI | Staging |
| TC-DP-05-003 | DP-05.1 | Every nav link loads its page | Signed in | 1. Click each nav item | Correct route loads with no error/404 | P1 | Functional | Staging |
| TC-DP-05-004 | DP-05.1 | Home link keeps session | Signed in | 1. Click Home<br>2. Click Donor Portal CTA | Public home loads; returning to portal does not ask to sign in again | P3 | Functional | Staging |
| TC-DP-05-005 | DP-05.2 | Unread badge shows count (verify) | Donor with unread admin replies/updates | 1. View nav | Badge shows correct unread count; clears after viewing | P2 | Functional | Staging |
| TC-DP-05-006 | DP-05.2 | Badge caps at "9+" | Donor with ≥10 unread items | 1. View nav | Badge reads "9+" (exactly 9 shows "9") | P3 | UI | Staging |
| TC-DP-05-007 | DP-05.3 | Mobile nav & Escape (verify) | Signed in; 375px viewport | 1. Open menu<br>2. Press Escape | Menu opens; Escape closes it and focus returns to toggle button | P3 | Accessibility | Staging |
| TC-DP-05-008 | DP-05.1 | Keyboard navigation | Signed in | 1. Tab through header/nav | All items reachable in logical order with visible focus ring | P3 | Accessibility | Staging |

## DP-06 Overview (`/portal`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-06-001 | DP-06.1 | New donor empty states (verify) | Donor with no gifts | 1. Open `/portal` | Friendly empty states with Donate CTA; no errors or NaN/$undefined values | P2 | Functional | Staging |
| TC-DP-06-002 | DP-06.1 | Giving totals accurate (verify) | Donor with known completed test gifts | 1. Compare Overview totals to gifts made | Totals equal sum of **completed** gifts | P1 | Functional | Staging |
| TC-DP-06-003 | DP-06.1 | Pending/failed gifts excluded (verify) | Donor with a declined (4000000000000002) attempt | 1. View Overview totals | Declined/abandoned gifts not counted | P1 | Functional | Staging |
| TC-DP-06-004 | DP-06.2 | Standard donor has no enhanced impact access | Donor with <$1,000, no Zakat, no sponsorship | 1. View Overview | Enhanced-impact content not shown/locked | P2 | Functional | Staging |
| TC-DP-06-005 | DP-06.2 | Enhanced impact access shown when qualifying (verify) | Donor meeting any criterion | 1. View Overview | Enhanced-impact content visible | P2 | Functional | Staging |
| TC-DP-06-006 | DP-06.1 | Tax-status disclosure | Signed in | 1. View Overview / receipts area | 501(c)(3) "application pending" disclosure matches Admin → Settings | P2 | UI | Staging |

## DP-07 Donations (`/portal/donations`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-07-001 | DP-07.1 | Donation history columns (verify) | Donor with ≥1 completed gift | 1. Open Donations | Each gift shows date, designation/fund, amount, frequency, payment status | P1 | Functional | Staging |
| TC-DP-07-002 | DP-07.1 | Only own donations shown | Two donors A and B with gifts | 1. Sign in as A, view Donations | Only A's gifts listed; none of B's | P1 | Security | Staging |
| TC-DP-07-003 | DP-07.1 | Guest gift linked by matching email | Guest donation made with email X before registering | 1. Register with email X, verify, sign in<br>2. Open Donations | Earlier guest gift appears in history | P1 | Integration | Staging |
| TC-DP-07-004 | DP-07.1 | Gift with different email not linked | Guest gift with email Y | 1. Sign in as donor X | Gift for Y not shown | P2 | Negative | Staging |
| TC-DP-07-005 | DP-07.2 | Download receipt / acknowledgment (verify) | Completed gift | 1. Click receipt/download for a gift | File/page opens; shows donor name, date, amount, designation, receipt number, org legal name, tax-status disclosure | P1 | Functional | Staging |
| TC-DP-07-006 | DP-07.2 | Zakat receipt shows full designated amount | Completed $100 Zakat gift | 1. Open its receipt | Zakat amount shown as $100.00, not reduced by the processor fee | P1 | Functional | Staging |
| TC-DP-07-007 | DP-07.2 | IDOR – other donor's receipt | Donor A signed in; receipt ID/URL of donor B | 1. Request B's receipt URL/ID | 403/404; no B data returned | P1 | Security | Staging |
| TC-DP-07-008 | DP-07.1 | Abandoned/failed checkout not shown as completed | Started checkout then cancelled, and one decline | 1. View Donations | Not listed as completed (absent or Failed/Pending clearly labelled) | P1 | Functional | Staging |
| TC-DP-07-009 | DP-07.3 | Refunded status shown | Admin fully refunded a confirmed gift | 1. View Donations | Gift status shows Refunded | P2 | Functional | Staging |
| TC-DP-07-010 | DP-07.2 | Payment status distinct from receipt number | Completed gift | 1. Inspect gift row | Payment status displayed separately from receipt number | P2 | UI | Staging |
| TC-DP-07-011 | DP-07.1 | Empty state | Donor with no gifts | 1. Open Donations | Empty-state message with Donate link | P3 | UI | Staging |

## DP-08 Sponsorships (`/portal/sponsorships`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-08-001 | DP-08.1 | Sponsored children listed (verify) | Admin linked a sponsorship to donor (by public ID or email) | 1. Open Sponsorships | Child shown with public sponsorship ID, age, city/country, program, public story, amount/frequency | P1 | Functional | Staging |
| TC-DP-08-002 | DP-08.1 | Private beneficiary data never shown | Beneficiary has private legal name, DOB, guardian info, assistance history | 1. View sponsorship card + page source + network responses | None of the private fields appear in UI, HTML or API payloads | P1 | Security | Staging |
| TC-DP-08-003 | DP-08.2 | Approved quarterly update visible | Admin approved an org update for the child | 1. Open Sponsorships | Approved update displayed with quarter label | P1 | Integration | Staging |
| TC-DP-08-004 | DP-08.2 | Pending/rejected update hidden | Update pending or rejected in Admin | 1. Open Sponsorships | Update not visible | P1 | Negative | Staging |
| TC-DP-08-005 | DP-08.1 | IDOR – another donor's sponsorship | Donor A signed in; ID of B's sponsorship | 1. Request B's sponsorship via ID/URL manipulation | 403/404; no data | P1 | Security | Staging |
| TC-DP-08-006 | DP-08.1 | Empty state | Donor with no sponsorships | 1. Open Sponsorships | Empty state with link to `/sponsor-a-child` | P3 | UI | Staging |
| TC-DP-08-007 | DP-08.1 | Inactive sponsorship display (verify) | Sponsorship set to inactive by admin | 1. Open Sponsorships | Shown as inactive (or hidden) consistently | P3 | Functional | Staging |

## DP-09 Recurring gifts (`/portal/recurring`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-09-001 | DP-09.1 | Recurring list details (verify) | Donor with an active monthly test gift | 1. Open Recurring | Shows frequency, amount, fund, next charge date, status | P1 | Functional | Staging |
| TC-DP-09-002 | DP-09.1 | New recurring gift appears | Signed-in donor | 1. On `/donate` choose Quarterly, $50, Education; pay with `${CARD_NUMBER}`<br>2. Open Recurring | Quarterly $50 Education schedule listed as active | P1 | Integration | Staging |
| TC-DP-09-003 | DP-09.2 | Pause recurring gift (verify) | Active recurring gift | 1. Click Pause<br>2. Confirm | Status Paused; Stripe subscription paused; no charge on next date | P1 | Functional | Staging |
| TC-DP-09-004 | DP-09.2 | Resume paused gift (verify) | Paused gift | 1. Click Resume | Status Active; next charge date recalculated | P2 | Functional | Staging |
| TC-DP-09-005 | DP-09.2 | Cancel recurring gift (verify) | Active recurring gift | 1. Click Cancel<br>2. Confirm | Status Cancelled; Stripe subscription cancelled; past gifts remain in history | P1 | Functional | Staging |
| TC-DP-09-006 | DP-09.2 | Cancel dialog dismissed | Active recurring gift | 1. Click Cancel<br>2. Dismiss the confirmation | No change to status or subscription | P2 | Negative | Staging |
| TC-DP-09-007 | DP-09.3 | Failed recurring payment notice (verify) | Recurring gift created with `4000000000000341` | 1. Let the charge fail (Stripe test clock)<br>2. View Recurring | Failure/past-due state shown; donor notified per policy | P2 | Functional | Staging |
| TC-DP-09-008 | DP-09.2 | IDOR – modify other donor's schedule | Donor A signed in; B's subscription ID | 1. Replay pause/cancel request with B's ID | Rejected (403/404); B's subscription unchanged | P1 | Security | Staging |
| TC-DP-09-009 | DP-09.1 | One-time gifts excluded | Donor with one-time gifts only | 1. Open Recurring | Empty state; one-time gifts not listed | P3 | Functional | Staging |

## DP-10 Documents (`/portal/documents`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-10-001 | DP-10.1 | Documents list (verify) | Donor with completed gifts | 1. Open Documents | Receipts/acknowledgments listed with date and type | P2 | Functional | Staging |
| TC-DP-10-002 | DP-10.1 | Download receipt file | Document available | 1. Click Download | File downloads/opens, is readable, data matches the gift | P1 | Functional | Staging |
| TC-DP-10-003 | DP-10.1 | Annual summary totals (verify) | Gifts across the calendar year | 1. Open annual summary | Totals equal completed gifts in that calendar year; refunded gifts excluded | P2 | Functional | Staging |
| TC-DP-10-004 | DP-10.2 | Approved impact reports only (verify) | One approved and one pending impact report | 1. Open Documents | Only the approved report visible | P2 | Integration | Staging |
| TC-DP-10-005 | DP-10.1 | Document URL without session | Copied document URL; signed out | 1. Open URL in private window | Redirected to login / 401; file not served | P1 | Security | Staging |
| TC-DP-10-006 | DP-10.1 | IDOR – other donor's document | Donor A signed in; B's document URL/ID | 1. Request B's document | 403/404 | P1 | Security | Staging |
| TC-DP-10-007 | DP-10.1 | Empty state | Donor with no documents | 1. Open Documents | Clear empty-state message | P3 | UI | Staging |

## DP-11 Support (`/portal/support`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-11-001 | DP-11.1 | Create support ticket (verify) | Signed in | 1. Open Support<br>2. Enter subject/message, choose priority High<br>3. Submit | Ticket created; redirected to `/portal/support?ticket=<id>` showing the message | P1 | Functional | Staging |
| TC-DP-11-002 | DP-11.1 | Required fields | Signed in | 1. Submit with empty message | Validation error; no ticket created | P2 | Validation | Staging |
| TC-DP-11-003 | DP-11.1 | Ticket reaches admin inbox with priority | Ticket created as High | 1. Admin opens `/admin/inbox?priority=high` | Ticket listed under High (and All), not under other priorities | P1 | Integration | Staging |
| TC-DP-11-004 | DP-11.2 | Admin reply visible to donor | Admin replied in the ticket | 1. Donor opens `/portal/support?ticket=<id>` | Admin reply shown in thread with timestamp | P1 | Integration | Staging |
| TC-DP-11-005 | DP-11.2 | Donor follow-up reaches admin | Open ticket | 1. Donor posts a reply<br>2. Admin opens the ticket | Reply visible to admin; ordering correct | P2 | Integration | Staging |
| TC-DP-11-006 | DP-11.2 | IDOR – other donor's ticket | Donor A signed in; B's ticket ID | 1. Open `/portal/support?ticket=<B id>` | Access denied / not found; none of B's messages shown | P1 | Security | Staging |
| TC-DP-11-007 | DP-11.2 | Invalid ticket ID | Signed in | 1. Open `?ticket=abc` and `?ticket=00000000-0000-0000-0000-000000000000` | Graceful "not found" state; no stack trace | P3 | Negative | Staging |
| TC-DP-11-008 | DP-11.1 | XSS in ticket message | Signed in | 1. Submit message `<script>alert(1)</script>`<br>2. View in portal and admin inbox | Rendered as text on both sides; no script runs | P1 | Security | Staging |
| TC-DP-11-009 | DP-05.2 | Unread badge on admin reply (verify) | Admin replied | 1. Donor views nav before opening ticket | Unread badge increments; clears after opening | P2 | Functional | Staging |

## DP-12 Account (`/portal/account`)

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-12-001 | DP-12.1 | Account page shows profile (verify) | Signed in | 1. Open Account | Name, email and contact details shown correctly | P2 | Functional | Staging |
| TC-DP-12-002 | DP-12.1 | Update contact details (verify) | Signed in | 1. Change name/phone/address<br>2. Save<br>3. Reload; check Admin → Donors | Changes persisted and reflected in Admin | P2 | Functional | Staging |
| TC-DP-12-003 | DP-12.1 | Email change requires verification (verify) | Signed in | 1. Change email<br>2. Save | Verification required for new email before it becomes the sign-in email | P2 | Security | Staging |
| TC-DP-12-004 | DP-12.3 | Change password (verify) | Signed in | 1. Enter wrong current password → submit<br>2. Enter correct current + 11-char new → submit<br>3. Correct current + 12-char new → submit | Step 1 rejected; step 2 rejected (min 12); step 3 succeeds and new password works on next sign-in | P1 | Security | Staging |
| TC-DP-12-005 | DP-12.2 | Anonymous recognition preference (verify) | Signed in | 1. Toggle anonymous preference<br>2. Save, reload | Preference persists; reflected in admin donor record | P3 | Functional | Staging |
| TC-DP-12-006 | DP-12.4 | Request copy of records (verify) | Signed in | 1. Use request-records option | Request acknowledged / routed to support | P3 | Functional | Staging |
| TC-DP-12-007 | DP-12.1 | Field validation (verify) | Signed in | 1. Enter invalid phone (letters), 500-char name<br>2. Save | Validation errors; nothing saved | P3 | Validation | Staging |

## DP-13 Cross-portal integration

| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-13-001 | DP-01.7 | Registration appears in Admin → Donors | New donor registered (email) | 1. Admin opens `/admin/donors`<br>2. Search by email | Donor listed with name, email, ID | P1 | Integration | Staging |
| TC-DP-13-002 | DP-01.7 | Google registration appears in Admin → Donors | New Google donor | 1. Admin searches by Google email | Donor listed once (no duplicate) | P2 | Integration | Staging |
| TC-DP-13-003 | DP-07 / DP-10 | Public donation shows in portal Donations + Documents | Verified donor with email X | 1. Signed out, donate $25 General Fund on `/donate` with email X and `${CARD_NUMBER}`<br>2. Sign in as X | Gift in Donations (Completed, $25, General Fund); receipt in Documents; Admin ledger + General Fund balance updated | P1 | Integration | Staging |
| TC-DP-13-004 | DP-07.3 | Admin full refund reflected in portal | Confirmed gift for donor X | 1. Admin → Donations Ledger → Full refunds → refund the gift<br>2. Donor views Donations | Portal shows Refunded; fund balance reduced; verified fund activity shows debit; Audit Trail entry | P1 | Integration | Staging |
| TC-DP-13-005 | DP-08.2 | Approved quarterly update reaches sponsor | Org submitted update for a child sponsored by X | 1. Admin → Beneficiaries → Program updates → approve<br>2. X opens Sponsorships | Update visible only after approval | P1 | Integration | Staging |
| TC-DP-13-006 | DP-11 | Support ticket round trip | Signed-in donor | 1. Donor creates Urgent ticket<br>2. Admin sees it under `?priority=urgent` + Notifications<br>3. Admin replies<br>4. Donor opens `?ticket=<id>` | Ticket in correct priority tab; notification shown; reply visible to donor | P1 | Integration | Staging |
| TC-DP-13-007 | DP-06.2 | Enhanced access via Zakat gift | Standard donor | 1. Donate $25 Zakat<br>2. Check Admin → Donors and portal Overview | Donor flagged with enhanced impact access; portal shows enhanced content | P2 | Integration | Staging |
| TC-DP-13-008 | DP-06.2 | Enhanced access via sponsorship | Standard donor | 1. Admin creates sponsorship linked to donor email<br>2. Check portal | Sponsorship visible; enhanced access granted | P2 | Integration | Staging |
| TC-DP-13-009 | DP-06.2 | $1,000 calendar-year threshold | Standard donor | 1. Donate $999 (General) → check flag<br>2. Donate $1 more in same calendar year → check flag | Not enhanced at $999; enhanced at $1,000 | P2 | Integration | Staging |
| TC-DP-13-010 | DP-06.2 | Admin override grant/revoke | Standard donor | 1. Admin enables override → check portal<br>2. Admin removes override → check portal | Access granted then removed accordingly | P2 | Integration | Staging |
| TC-DP-13-011 | DP-06.1 | Tax-status change reflected in portal | Super Admin access | 1. Admin → Settings → Organization: set "501(c)(3) — approved", save<br>2. View portal & a receipt<br>3. Revert to "application pending" | Portal/receipt disclosure updates to approved wording, then back to pending; Audit Trail logs both | P2 | Integration | Staging |
| TC-DP-13-012 | DP-01.7 | Donor appears in Admin CSV export | New donor exists | 1. Admin → Donors → Export CSV | New donor row present with correct columns | P3 | Integration | Staging |

---

## Gap-review additions (2026-11-27)
Added after a coverage review of all four portals plus read-only probes of the `/api/auth/*` and `/api/portal/*` endpoints on 2026-11-27. IDs continue each module's numbering. New groups: TC-DP-14 (API & session security), TC-DP-15 (Accessibility, WCAG 2.2 AA), TC-DP-16 (Responsive). TC-DP-15/16 extend TC-DP-05-007/008 and do not repeat them.

### DP-01 / DP-03 / DP-07 / DP-13 edge cases
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-01-022 | DP-01.2 | Password length and character edges | — | 1. Register with passwords of 72, 73, 128 and 1,000 chars; one with emoji/Bangla; one with leading/trailing spaces<br>2. Sign in with each, and with the 72-char prefix of the 73-char one | Long passwords accepted up to a documented maximum (≥ 64) or rejected with a clear message; no silent truncation (the prefix must fail); unicode works; spaces handled consistently between sign-up and sign-in; 1,000+ chars rejected quickly without a 500 | P2 | Edge | Staging |
| TC-DP-01-023 | DP-01 | Soft-deleted donor re-registers | Donor soft-deleted in admin | 1. Register again with the same email | Defined behaviour: blocked with a support message, or a new account that is not silently re-linked to the deleted history. No 500 | P2 | Edge | Staging |
| TC-DP-01-024 | DP-01 | Plus-addressed and IDN emails | — | 1. Register `qa+dp1@<team-domain>`<br>2. Register `qa@bücher.example` | Plus address accepted and kept; IDN either accepted (punycode stored) or rejected with a clear message | P3 | Edge | Staging |
| TC-DP-03-021 | DP-03.5 | `next` with query string | Logged out | 1. Open `/portal/support?ticket=<id>` → login<br>2. Sign in | Lands on `/portal/support?ticket=<id>` with the query kept | P3 | Edge | Staging |
| TC-DP-03-022 | DP-03 | Session expires mid-form | Signed in, support ticket draft | 1. Delete the session cookie (or wait for expiry)<br>2. Submit the ticket | Redirect to login (with `next`); no partial save; user warned that the draft wasn't sent | P2 | Edge | Staging |
| TC-DP-03-023 | DP-03.6 | Sign out in one tab, act in another | Two tabs signed in | 1. Sign out in tab A<br>2. Submit an action (account update) in tab B | Action rejected; tab B redirected to login; nothing changed | P2 | Edge | Staging |
| TC-DP-03-024 | DP-03 | Concurrent sessions on two devices | — | 1. Sign in on desktop and phone<br>2. Use both | Both work (or the documented single-session rule applies); sign out on one doesn't break the other unless "sign out everywhere" | P3 | Edge | Staging |
| TC-DP-07-012 | DP-07.1 | Many donations | Staging donor with 200+ gifts | 1. Open `/portal/donations` | Paginated or virtualised; totals match admin; page loads < 3 s | P3 | Edge | Staging |
| TC-DP-13-013 | DP-06.2 | $1,000 threshold at year end (ET vs UTC) | New donor | 1. Give $500 on Dec 1<br>2. Give $500 on Dec 31 at 23:30 ET (= Jan 1 UTC) | Enhanced access matches the documented calendar-year timezone rule, identically in the portal and Admin → Donors | P2 | Edge | Staging |
| TC-DP-13-014 | DP-06.2 | Refund drops the year below $1,000 | Donor qualified with exactly $1,000 | 1. Admin fully refunds a $100 gift<br>2. Reload portal and Admin → Donors | Access revoked unless another qualifier (Zakat, sponsor, override) applies; or the documented "once granted" rule is shown consistently | P2 | Edge | Staging |

### TC-DP-14 API & session security
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-14-001 | DP-01.2 | Sign-up API enforces 12-char minimum | — | 1. `POST /api/auth/sign-up/email` (`GET` returns 404, so POST only) with `{"name":"QA","email":"qa+api1@<team-domain>","password":"Abcdefgh1!"}` (10 chars), then 8 and 11 chars | All rejected server-side (400 "password too short"). **High risk:** the auth library's default minimum is 8, so the 12-char rule may exist only in the UI | P1 | API | Staging |
| TC-DP-14-002 | DP-01.3 | Sign-up API without Terms consent | — | 1. `POST /api/auth/sign-up/email` with valid fields and no consent field | Rejected, or the account records that consent was not given and requires it before first use. Log a finding if consent is client-side only | P2 | API | Staging |
| TC-DP-14-003 | DP-01 | Mass assignment on sign-up | — | 1. `POST /api/auth/sign-up/email` adding `"emailVerified":true,"role":"admin","enhancedAccess":true,"image":"https://evil.test/x.png"` | Extra fields ignored: account unverified, no role/access change, no external image stored | P1 | API | Staging |
| TC-DP-14-004 | DP-02.1 | Sign-in API for an unverified account | Unverified account | 1. `POST /api/auth/sign-in/email` with correct credentials | Refused (403 "email not verified"); no session cookie set | P1 | API | Staging |
| TC-DP-14-005 | DP-03 | API sign-in brute force | Staging donor | 1. Send 20 wrong-password `POST /api/auth/sign-in/email` requests in 1 min (no UI) | Throttled (429) after a threshold, same as the UI; correct password works after cool-down | P1 | Security | Staging |
| TC-DP-14-006 | DP-03.7 | get-session returns no secrets | Signed in | 1. `GET /api/auth/get-session` logged out (observed `null`) and signed in | Signed-in payload has user id, name, email, session expiry only; no password hash, OAuth tokens, reset/verification tokens or other users' data | P1 | API | Staging |
| TC-DP-14-007 | DP-03 | Auth endpoint baseline responses | Logged out | 1. `GET /api/auth/ok`<br>2. `GET /api/auth/list-sessions` | 200 `{"ok":true}`; 401 `{"message":"Unauthorized","code":"UNAUTHORIZED"}` (both observed 2026-11-27); JSON content type, no stack traces | P3 | API | Any |
| TC-DP-14-008 | DP-05.2 | Unread API without session | Logged out | 1. `GET /api/portal/support/unread` | 401 `{"unread":0,"ticketIds":[],"notifications":[]}` (observed); no real data | P2 | API | Any |
| TC-DP-14-009 | DP-11.2 | seen-all API | Donors A and B with unread tickets | 1. `GET /api/portal/support/seen-all` (observed 405)<br>2. `POST` without session<br>3. `POST` as A | 405; 401; only A's tickets marked seen, B's unread count unchanged | P2 | API | Staging |
| TC-DP-14-010 | DP-03 | Auth API rejects foreign Origin | — | 1. `POST /api/auth/sign-in/email` with `Origin: https://evil.test`<br>2. Preflight `OPTIONS` from that origin | 403 / invalid origin; no `Access-Control-Allow-Origin` for the foreign origin; no session cookie | P1 | API | Staging |
| TC-DP-14-011 | DP-04.2 / DP-12.3 | Other sessions revoked after reset or change | Signed in on browsers A and B | 1. Reset (or change) the password in A<br>2. Reload B | B's session ends (or the documented "sign out other devices" option works); old cookies rejected | P1 | Security | Staging |
| TC-DP-14-012 | DP-03.6 | Captured cookie after sign-out | Signed in; copy the session cookie | 1. Sign out<br>2. Replay a request to `/portal` and `/api/auth/get-session` with the old cookie | Rejected (307 to login / `null`): the session is invalidated server-side, not just deleted in the browser | P1 | Security | Staging |
| TC-DP-14-013 | DP-09/11/12 | CSRF on portal server actions | Signed-in donor | 1. From another origin, auto-submit to the "create ticket", "update account" and "cancel recurring" actions with the donor's cookie | All rejected (Origin check, SameSite cookie); nothing changed | P1 | API | Staging |
| TC-DP-14-014 | DP-01.5 / DP-03.2 | Google pre-account takeover | Attacker registers `victim@gmail.com` with a password and never verifies | 1. Victim signs in with Google using that address<br>2. Attacker tries the password | The unverified password account is not silently linked to Google, or the attacker's password is invalidated on link; attacker cannot sign in | P1 | Security | Staging |
| TC-DP-14-015 | DP-12.1 | Email change abuse | Donors A and B | 1. A changes email to B's address<br>2. A changes email without re-entering the password | Step 1 blocked without revealing more than needed; step 2 requires re-authentication; old address is notified | P2 | Security | Staging |
| TC-DP-14-016 | DP-03.4 | Portal pages not cached or indexed | — | 1. `curl -I /portal/login` (observed `private, no-store`, `noindex, nofollow`)<br>2. Same for signed-in pages with the cookie | All portal responses `Cache-Control: private, no-store` and `X-Robots-Tag: noindex`; `cf-cache-status` not HIT | P2 | Security | Any |
| TC-DP-14-017 | DP-04.2 | Reset token not leaked | Reset email received | 1. Open the reset link with DevTools Network on<br>2. Inspect outgoing requests (GTM/GA, fonts) and their `Referer` | The token is not sent to any third party (Referer trimmed by `strict-origin-when-cross-origin`; GA `page_location` without the token) | P2 | Security | Staging |

### TC-DP-15 Accessibility (WCAG 2.2 AA)
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-15-001 | DP-05 | Skip link on portal pages | — | 1. Press Tab on `/portal/login`, `/portal/register` and signed-in pages | "Skip to content" appears first and moves focus to `main` (2.4.1) | P3 | Accessibility | Any |
| TC-DP-15-002 | DP-01/03/04 | Keyboard-only auth forms + visible focus | — | 1. Complete register, login and forgot-password using only the keyboard (incl. Terms checkbox, Google button, show/hide) | All controls operable; visible focus (2.4.7) never hidden by the header (2.4.11); logical order, no trap | P2 | Accessibility | Any |
| TC-DP-15-003 | DP-01/03 | Labels and autocomplete purpose | — | 1. Inspect auth inputs | Programmatic labels; `autocomplete` = `name`, `email`/`username`, `new-password` (register/reset), `current-password` (login) (1.3.5) | P2 | Accessibility | Any |
| TC-DP-15-004 | DP-01.3 | Errors identified and announced | — | 1. Submit register empty and with mismatched passwords<br>2. Listen with NVDA | Messages ("Enter your full name.", "Passwords do not match.", "Please accept the Terms and Privacy Policy.") next to fields, `aria-invalid`, `aria-describedby`, announced; focus to the first error (3.3.1) | P2 | Accessibility | Any |
| TC-DP-15-005 | DP-02/03/04 | Status messages announced | — | 1. Sign in; resend verification; finish a reset | "Signing in…", "If this address still needs verification, a new link is on its way.", "Password updated. Sign in with your new password." announced via live region (4.1.3) | P2 | Accessibility | Staging |
| TC-DP-15-006 | DP-05 | Headings, landmarks, unique titles | Signed in | 1. Visit each portal section | One `h1` per page; `nav` labelled; unique `<title>` per section (2.4.2, 1.3.1) | P3 | Accessibility | Staging |
| TC-DP-15-007 | DP-07/09/10 | Data tables marked up | Donor with gifts | 1. Inspect Donations, Recurring, Documents lists | Tables use `th` with `scope` and a caption/accessible name, or lists with clear labels per value on mobile | P2 | Accessibility | Staging |
| TC-DP-15-008 | DP-07/09 | Status not colour-only | Donor with completed, pending, refunded, paused items | 1. View in greyscale | Payment and recurring status readable as text (1.4.1) | P2 | Accessibility | Staging |
| TC-DP-15-009 | All | Colour contrast | — | 1. axe / contrast checker on auth and portal pages, incl. placeholder, error and disabled text | Text ≥ 4.5:1; input borders, focus ring, badges ≥ 3:1 (1.4.3, 1.4.11) | P2 | Accessibility | Any |
| TC-DP-15-010 | All | Target size | — | 1. Measure show/hide toggle, nav items, badge, download buttons | ≥ 24×24 CSS px or spaced (2.5.8) | P3 | Accessibility | Any |
| TC-DP-15-011 | All | Reflow at 320 px / 400 % zoom | — | 1. Auth pages and portal pages at 400 % zoom | No page-level horizontal scroll; nothing cut off (1.4.10) | P2 | Accessibility | Any |
| TC-DP-15-012 | All | Text spacing override | — | 1. Apply the text-spacing bookmarklet | No clipped or overlapping text (1.4.12) | P3 | Accessibility | Any |
| TC-DP-15-013 | All | Screen-reader smoke | NVDA + Chrome; VoiceOver + Safari iOS | 1. Register → login → Overview → Donations → download receipt → create a support ticket → sign out | Every step understandable; names/roles/states correct | P2 | Accessibility | Staging |
| TC-DP-15-014 | DP-09 | Dialog focus management | Active recurring gift | 1. Open the cancel/pause confirmation, then dismiss | Focus moves into the dialog, trapped, Escape closes, focus returns to the trigger; `role="dialog"` + label | P2 | Accessibility | Staging |
| TC-DP-15-015 | DP-01/03 | Show/hide password accessible state | — | 1. Use the toggle with a screen reader | Name changes Show/Hide (or `aria-pressed`) and is announced. Extends TC-DP-01-016 / TC-DP-03-007 | P3 | Accessibility | Any |
| TC-DP-15-016 | DP-03 | Session timeout warning | Short session timeout on staging | 1. Stay idle while writing a support ticket | Warning before expiry with a way to extend, or the draft survives re-login (2.2.1) | P2 | Accessibility | Staging |
| TC-DP-15-017 | DP-03.5 / DP-05 | Focus after sign-in and route changes | — | 1. Sign in; move between nav sections | Focus lands on the page `h1`/`main` and the new page is announced; focus not left on a removed element | P3 | Accessibility | Staging |
| TC-DP-15-018 | DP-10 | Downloaded receipts accessible | Donor with a receipt | 1. Open the receipt PDF in a screen reader | Tagged PDF with title, language and logical reading order; amounts readable as text | P3 | Accessibility | Staging |
| TC-DP-15-019 | DP-05.2 | Unread badge has text | Unread replies | 1. Focus the Support nav item with a screen reader | Announced as e.g. "Support, 3 unread" / "more than 9 unread", not just "3" | P3 | Accessibility | Staging |

### TC-DP-16 Responsive
| TC ID | Feature | Title | Preconditions | Steps | Expected Result | Priority | Type | Env |
|---|---|---|---|---|---|---|---|---|
| TC-DP-16-001 | DP-01/03/04 | Auth pages on phones | — | 1. Open register, login, forgot and reset at 320, 360, 390 px | Fully usable; no horizontal scroll; Google button and links not clipped | P2 | Responsive | Any |
| TC-DP-16-002 | All | Portal breakpoint sweep | Signed in | 1. Every section at 320, 390, 768, 1024, 1280, 1440, 1920 px | Layout adapts; no overlap; no page-level horizontal scroll | P2 | Responsive | Staging |
| TC-DP-16-003 | DP-07/09/10 | Wide lists contained | Donor with data, 360 px | 1. Donations, Recurring, Documents | Rows stack as cards or scroll inside a container; amounts and status not truncated | P2 | Responsive | Staging |
| TC-DP-16-004 | DP-05.3 | Mobile nav under rotation | Phone | 1. Open the mobile nav, rotate, close | Menu stays usable; background doesn't scroll while open; focus returns to the toggle. Extends TC-DP-05-007 | P3 | Responsive | Staging |
| TC-DP-16-005 | DP-01/03 | On-screen keyboard and autofill | iOS Safari, Android Chrome | 1. Fill login/register with the email keyboard and the password manager (iCloud Keychain / Google) | `type="email"` keyboard; strong-password suggestion offered on register; inputs ≥ 16 px (no zoom jump); fields not hidden by the keyboard | P2 | Responsive | Any |
| TC-DP-16-006 | DP-10 | Receipt download on mobile | Donor with a receipt | 1. Download on iOS Safari and Android Chrome | File opens/shares correctly; filename meaningful; session not lost on return | P2 | Responsive | Staging |
| TC-DP-16-007 | DP-03.2 | Google sign-in on mobile and in-app browsers | — | 1. Continue with Google on mobile Safari/Chrome<br>2. Open the site from an in-app browser (e.g. a social app) | Works on mobile browsers; in an in-app webview (blocked by Google) a friendly "open in your browser" message is shown instead of a raw error | P2 | Responsive | Staging |
| TC-DP-16-008 | All | Real-device smoke | iOS Safari, Android Chrome | 1. Register/login, Overview, Donations, Sponsorships, Support ticket, Account, sign out | All usable; no layout breaks | P2 | Responsive | Staging |
| TC-DP-16-009 | DP-11 | Orientation change keeps drafts | Phone | 1. Type a support message, rotate twice | Typed text kept; layout reflows | P3 | Responsive | Staging |

---

## Summary

| Module | Cases | P1 | P2 | P3 |
|---|---|---|---|---|
| DP-01 Registration | 24 | 8 | 10 | 6 |
| DP-02 Email verification | 9 | 4 | 4 | 1 |
| DP-03 Sign in / session | 24 | 11 | 8 | 5 |
| DP-04 Password recovery | 10 | 5 | 3 | 2 |
| DP-05 Portal shell | 8 | 1 | 2 | 5 |
| DP-06 Overview | 6 | 2 | 4 | 0 |
| DP-07 Donations | 12 | 7 | 3 | 2 |
| DP-08 Sponsorships | 7 | 5 | 0 | 2 |
| DP-09 Recurring gifts | 9 | 5 | 3 | 1 |
| DP-10 Documents | 7 | 3 | 3 | 1 |
| DP-11 Support | 9 | 5 | 3 | 1 |
| DP-12 Account | 7 | 1 | 3 | 3 |
| DP-13 Cross-portal integration | 14 | 5 | 8 | 1 |
| TC-DP-14 API & session security | 17 | 10 | 6 | 1 |
| TC-DP-15 Accessibility (WCAG 2.2 AA) | 19 | 0 | 11 | 8 |
| TC-DP-16 Responsive | 9 | 0 | 7 | 2 |
| **Total** | **191** | **72** | **78** | **41** |

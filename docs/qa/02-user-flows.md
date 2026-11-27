# User Flows — Barakah Foundation USA

Each flow lists its actor, entry point, happy path, alternate and error branches, and the features it touches (IDs from [01-features](01-features/)). Diagrams use Mermaid, which renders in GitHub and VS Code with a Mermaid extension.

**Actors:** Visitor (anonymous) · Donor (portal account) · Admin staff (by role) · Partner Organization · Stripe (system) · Email/SMTP (system)

| # | Flow | Actor | Surface |
|---|------|-------|---------|
| UF-01 | One-time donation | Visitor | Base |
| UF-02 | Recurring donation | Visitor | Base |
| UF-03 | Zakat donation | Visitor | Base |
| UF-04 | Sponsor a child | Visitor | Base |
| UF-05 | Contact form | Visitor | Base → Admin |
| UF-06 | Barakah Assistant chat | Visitor | Base → Admin |
| UF-07 | Donor registration & verification | Donor | Portal |
| UF-08 | Donor sign-in, deep link & password reset | Donor | Portal |
| UF-09 | View donations & receipts | Donor | Portal |
| UF-10 | Manage recurring gift | Donor | Portal |
| UF-11 | Follow sponsored child | Donor | Portal |
| UF-12 | Support ticket round-trip | Donor ↔ Admin | Portal ↔ Admin |
| UF-13 | Admin sign-in, MFA, lockout | Admin | Admin |
| UF-14 | Invite staff & assign role | Super Admin | Admin |
| UF-15 | Full refund | Finance | Admin |
| UF-16 | Partner onboarding → distribution → receipt | Org ↔ Compliance/Finance | Org ↔ Admin |
| UF-17 | Child profile → public profile → sponsorship → updates | Org → Admin → Donor | All |
| UF-18 | Site content, SEO & menu | Content Manager | Admin → Base |
| UF-19 | Custom code snippet | Content Manager | Admin → Base |
| UF-20 | Email account setup & test | Super Admin | Admin |
| UF-21 | Tax-status change | Super Admin | Admin → All |
| UF-22 | Org sign-in, session & password reset | Org | Org |
| UF-23 | Org lifecycle: suspend, monitor, close, reopen, switch off | Compliance → Org | Admin → Org |
| UF-24 | Org documents, messages & safeguarding concern | Org ↔ Admin | Org ↔ Admin |

---

## UF-01 One-time donation (Visitor)
**Entry:** Home "Donate Now", header "Donate", or `/donate`
**Features:** BS-05.1–05.7, BS-05.9, BS-05.10, AP-04, AP-05

```mermaid
flowchart LR
  A[Open /donate] --> B[Select cause<br/>9 funds]
  B --> C[Frequency = One-Time]
  C --> D[Pick preset or Other amount]
  D --> E[Fill Full Name*, Email*<br/>+ optional fields]
  E --> F{Valid?}
  F -- no --> E
  F -- yes --> G[Pay with Stripe]
  G --> H[Stripe Checkout]
  H -- success --> I[Return to site: thank-you]
  H -- cancel/back --> A
  H -- declined --> H
  I --> J[Webhook: gift recorded<br/>in Donations Ledger]
  J --> K[Fund credited<br/>Fund Accounting]
  J --> L[Receipt email<br/>needs SMTP]
```
1. Visitor selects a cause. The "Your Gift → Designation" panel updates.
2. Visitor keeps **One-Time** and picks $25/$50/$100/$500/$1000 or enters **Other**. Total updates.
3. Visitor enters Full Name and Email (required), plus optional Telephone, Mailing Address, In Honor Of / In Memory Of, Anonymous, Comments.
4. **Pay with Stripe** redirects to Stripe Checkout (test mode). The visitor enters card details.
5. On success they return to the site. The webhook marks the gift *confirmed* and credits the fund.

**Alternates:** missing required field → inline error, no redirect · Stripe cancel → back to `/donate` with selections ideally preserved · declined card → Stripe shows the error, no ledger credit · Email matches a portal donor → gift appears in their portal (UF-09).

## UF-02 Recurring donation (Visitor)
Same as UF-01, but at step 2 the visitor picks **Monthly / Quarterly / Annual**. Stripe creates a subscription. Each renewal posts a new gift to the ledger. The donor can manage it in the portal (UF-10). **Features:** BS-05.3, BS-05.8, DP-09.

## UF-03 Zakat donation (Visitor)
**Entry:** Home "Give Zakat" or `/zakat` → **Give Zakat Now** → `/donate?cause=zakat` (Zakat preselected).
Then the UF-01 steps. **Business rule:** the full stated amount is credited to the **Zakat fund**. The processor fee is booked separately against an unrestricted expense. The receipt identifies the Zakat amount. A Zakat gift unlocks *enhanced impact access* for that donor (DP-06.2). **Features:** BS-03.2, BS-05.11, AP-05.2.

## UF-04 Sponsor a child (Visitor)
```mermaid
flowchart LR
  A[/sponsor-a-child/] --> B{Profiles available?}
  B -- yes --> C[Choose profile<br/>public ID only] --> D[Donate with sponsorship<br/>preference + frequency]
  B -- no --> E[Support the Program] --> F[/donate?cause=orphan/]
  D --> G[Admin links sponsorship<br/>to donor] --> H[Donor sees child<br/>in Portal → Sponsorships]
```
**Rule:** only *approved* profiles with *verified consent* that are not fully sponsored appear, and only public identifiers are shown. **Features:** BS-03.3, AP-06, AP-07, DP-08.

## UF-05 Contact form (Visitor → Admin)
1. `/contact`: Full Name*, Email*, Category (8 options), Message*.
2. **Send Message** shows a success confirmation. The hidden honeypot "Company website" must stay empty.
3. The entry appears in **Admin → Contact** and the Notifications bell. A notification email goes out once SMTP is enabled.
4. Admin opens the entry to read the message and any AI chat history. Admin can **Delete** it, which is permanent.

**Errors:** missing required field or invalid email → inline error · honeypot filled → silently dropped. **Features:** BS-04, AP-09, AP-02.4.

## UF-06 Barakah Assistant chat (Visitor → Admin)
Open the chat launcher → welcome message → visitor asks a question (`POST /api/chat`) → reply appears. The thread persists across pages and reloads (localStorage `barakah-site-chat-v1`). The history is attached to the visitor's Contact record in Admin. **Features:** BS-07, AP-09.1.

## UF-07 Donor registration & email verification (Donor)
```mermaid
flowchart TD
  A[/portal/register/] --> B{Method}
  B -- Google --> G[Google OAuth] --> P[Signed in → /portal]
  B -- Email --> C[Full name, Email, Password ≥12,<br/>Confirm, accept Terms]
  C --> D{Valid & unique?}
  D -- no --> C
  D -- yes --> E[Account created<br/>appears in Admin → Donors]
  E --> F[Verification email<br/>⚠ SMTP offline today]
  F --> H[Click link → verified]
  H --> I[/portal/login/] --> P
```
**Errors:** "Passwords do not match." · "Please accept the Terms and Privacy Policy." · "An account with this email already exists. Sign in instead." · sign-in before verifying → "Please verify your email before signing in." + **Resend verification email**. **Features:** DP-01, DP-02, AP-03.

## UF-08 Donor sign-in, deep link & password reset
1. The donor opens a protected URL, e.g. `/portal/donations`, and gets a **307** to `/portal/login?next=%2Fportal%2Fdonations`.
2. Email + password (or Google). On success they land on the `next` page.
3. Wrong credentials → "Could not sign in. Check your email and password."
4. **Forgot password?** → `/portal/forgot-password` → email → **Send reset link** → open the link → set a new password → login page shows "Password updated. Sign in with your new password."
5. **Log out** ends the session. Protected pages redirect to login again.

**Features:** DP-03, DP-04.

## UF-09 View donations & receipts (Donor)
Portal **Overview** → **Donations** → see each gift (date, fund, amount, frequency, payment status) → download an acknowledgment, or go to **Documents** for receipts and annual summaries. A refunded gift shows refunded status. **Features:** DP-06, DP-07, DP-10.

## UF-10 Manage recurring gift (Donor)
Portal → **Recurring** → select a schedule → **Pause** or **Cancel** → confirm → the status updates and Stripe stops future charges. Failed renewals show a notice. **Features:** DP-09, BS-05.8. *(UI to be verified.)*

## UF-11 Follow sponsored child (Donor)
Portal → **Sponsorships** → child card (public ID, age, city/country, program, story) → quarterly updates that admins have **approved**. No private data appears at any point. **Features:** DP-08, AP-06.4.

## UF-12 Support ticket round-trip (Donor ↔ Admin)
```mermaid
sequenceDiagram
  participant D as Donor (Portal → Support)
  participant S as System
  participant A as Admin (Support Inbox)
  D->>S: New ticket (subject, message, priority)
  S-->>D: Redirect /portal/support?ticket=ID
  S-->>A: Notification bell + Inbox (All / priority tab)
  A->>S: Open ticket, reply
  S-->>D: Reply in thread (+ unread badge)
  D->>S: Follow-up reply
```
**Features:** DP-11, AP-10, AP-02.4, DP-05.2.

## UF-13 Admin sign-in, MFA & lockout
```mermaid
flowchart TD
  A[/admin/login/] --> B[Username + Password]
  B --> C{Correct?}
  C -- no --> D[Error + audit 'sign-in failed'] --> E{8 fails in 15 min?}
  E -- yes --> F[Locked for that username]
  E -- no --> B
  C -- yes --> G{MFA enrolled?}
  G -- yes --> H[Enter TOTP code] --> I{Valid?}
  I -- no --> H
  I -- yes --> J[/admin Overview/]
  G -- no --> J
  J --> K[Audit 'Admin signed in'<br/>+ MFA nag banner if not enrolled]
```
**MFA enrolment:** Security → **Generate setup key** → add it to an authenticator → enter the first code → MFA on. **Features:** AP-01, AP-12.

## UF-14 Invite staff & assign role (Super Admin)
Users & Roles → **+ Invite team member** → Full name, Username, Email, Role (8 options), extra areas (role areas are pre-ticked as "Included in role"), Password → **Create user** → invite email (needs SMTP) → new user signs in and sees **only** their areas in the sidebar.
**Edit:** change role, status (Active/Inactive), new password · **Delete** = soft delete, so the user can no longer sign in. **Role edit** changes everyone on that role. **Reset to default** restores the system areas. **Features:** AP-13.

## UF-15 Full refund (Finance)
Donations Ledger → **Full refunds** (eligible = confirmed payment only) → pick a gift → refund → Stripe refund → the gift status becomes refunded → the fund balance is debited **only when the refund is confirmed** → a debit row appears in Fund Accounting → Verified fund activity → an Audit entry is written → the donor portal shows refunded. **Features:** AP-04.3, AP-05.3, AP-12, DP-07.3.

## UF-16 Partner onboarding → distribution → receipt
```mermaid
flowchart LR
  A[Org registers<br/>/organization/register] --> B[Pending due diligence<br/>limited portal]
  B --> C[Compliance reviews in<br/>Admin → Recipient Orgs]
  C -- Approved + reason --> D[Org approved<br/>portal fully opens]
  C -- Closed + reason --> X[Closed<br/>records kept, can reopen]
  D --> Z{Zakat fund?}
  Z -- yes --> ZE[Org must be marked<br/>Zakat-eligible]
  Z -- no --> E
  ZE --> E[Finance records distribution<br/>fund balance −amount now]
  E --> F[Org confirms receipt in /organization/funds<br/>balance unchanged + uploads report]
  F --> G[Barakah reviews docs] --> H[Approved impact<br/>→ Donor Portal]
```
Admins can also create an org directly (Recipient Orgs → **Add organization**). Foreign orgs **cannot** receive a distribution before approval (only Approved / Enhanced-monitoring orgs are selectable). **Recording a distribution takes the amount out of the fund balance right away. The org's receipt confirmation doesn't change it again** (observed 2026-11-27, replacing the earlier "no balance change" wording). Each status decision writes an audit entry and a "System · Organization emailed about a staff decision" entry. **Features:** OP-01–OP-08, AP-08, AP-05.4.

## UF-17 Child profile lifecycle (Org → Admin → Public → Donor)
1. The org submits a child profile in the Organization portal. It appears in Admin → Beneficiaries → **Submissions**. *(Alternatively, an admin creates one via **New beneficiary**.)*
2. Compliance / Program Manager reviews it at `/admin/beneficiaries/submissions/<id>`: either **Approve** (tick "I have checked the consent documentation and it is valid for the photo and story.", optional Public sponsorship ID, generated `SP-…` if empty) → a beneficiary `BN-…` is created and private identity moves to the private record; or **Return to the organization** with a specific reason → the org fixes and resubmits. There is no Reject.
3. The profile appears on public `/sponsor-a-child` (public fields only).
4. Sponsorship Coordinator creates or links a **Sponsorship** (beneficiary, sponsor ID/email, amount, frequency, status).
5. The org posts a quarterly update. Admin → Beneficiaries → **Updates** → approve → the donor sees it in Portal → Sponsorships.

**Features:** OP-05/06, AP-06, AP-07, BS-03.3, DP-08.

## UF-18 Site content, SEO & menu (Content Manager)
Site Content → drag a page to reorder / toggle Menu ON/OFF → public header reflects it (only Published + Menu ON pages show). **Edit** → Index status, SEO title (≤60), Meta description (≤160), with live Google/OG preview → **Save SEO** → the public page `<title>`, `<meta name=description>` and `og:*` update. **Delete** removes the page. **Features:** AP-14, BS-01.1, BS-08.

## UF-19 Custom code snippet (Content Manager)
Custom Code → **Add new snippet** → Label, Destination (Header / Body / Footer), Code → **Save as #N** → on the next public page load, the code is injected in that location in serial order. Edit or delete it later from the list. **Features:** AP-15, BS-08.3.

## UF-20 Email account setup & test (Super Admin)
Email Accounts → Edit *Noreply* / *Support* → host `smtp.hostinger.com`, port 587, SSL/TLS, username, password → **Enabled** → **Save** → enter an address in **TEST SEND TO** → **Send test** → mail received → the "EMAIL DELIVERY OFFLINE" banner disappears. A wrong password returns SMTP 535. **Unblocks:** donor verification, password resets, receipts, contact mail, staff invites. **Features:** AP-16, AP-17.2.

## UF-21 Tax-status change (Super Admin)
Settings → Organization → Tax-exempt status = *501(c)(3) — approved* → **Save organization** → the header pill, donate-page disclosure, receipts and donor portal all switch from "application pending" wording. **Features:** AP-17.1, BS-01.6, BS-05.10.

## UF-22 Org sign-in, session & password reset (Org)
`/organization/login` → email + password → **Sign in** ("Signing in…") → pending orgs land on `/organization/pending`, approved orgs on the portal home. A failure shows "Invalid email or password." and writes the audit entry "Organization sign-in failed". Protected routes (`/children`, `/updates`, `/funds`, `/documents`, `/messages`, `/profile`, `/pending`) → **307 to login with no `next`**, so the user lands on home after signing in.
**Reset:** "Forgot password?" → `/organization/forgot-password` → **Email me a reset link** → email → `/organization/reset-password?token=…` → New + Confirm → **Set new password**. A used, expired or bogus token shows "Reset link unavailable" → **Request a new link**. A switched-off account gets no reset. **Features:** OP-02, OP-03, OP-04.6.

## UF-23 Org lifecycle (Compliance → Org)
```mermaid
stateDiagram-v2
  [*] --> Pending: register / Add organization
  Pending --> Approved
  Pending --> Closed
  Approved --> EnhancedMonitoring
  Approved --> Suspended
  EnhancedMonitoring --> Approved
  EnhancedMonitoring --> Suspended
  Suspended --> Approved
  Suspended --> Closed
  Closed --> Approved
  Closed --> Pending
```
Admin → Recipient Orgs → org → **New status** + **Reason** → **Change status** (audited with the admin's name). Approved and Enhanced monitoring → full portal. Suspended → only safeguarding-concern reporting. Closed → records kept, can reopen.
The **Organization Portal account** card has **Sign out everywhere** and **Switch off account** (ends all sessions and blocks sign-in and password reset), each with a reason. **Zakat eligibility:** Mark Zakat-eligible / not eligible with a reason. Only eligible orgs can get Zakat-fund distributions. **Features:** OP-04, AP-08.

## UF-24 Org documents, messages & safeguarding concern (Org ↔ Admin)
The org uploads verification documents, reports, consent and child photos (`/organization/documents`, or within a submission) → admin org detail → **Documents** lists each file with kind, date and SUB/SP reference → the reviewer marks it **Reviewed**. Files always download and never open in the browser. Staff decisions and returned-submission reasons reach the org in `/organization/messages` and by email (when SMTP is on). A suspended org can still report a safeguarding concern. **Features:** OP-08, OP-09, AP-08. *(Signed-in steps are inferred from routes and admin copy. Verify with a test org.)*

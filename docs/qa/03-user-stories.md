# User Stories — Barakah Foundation USA

Each story is in the format *As a / I want / so that*. Acceptance criteria (AC) are testable, and each story traces to a feature ID in [01-features](01-features/) and to the test cases in [04-test-cases](04-test-cases/).
**Priority:** Must / Should / Could. Stories marked **(verify)** depend on screens not yet seen live (the signed-in donor and organization portals).

---

## A. Base (Public) Site

### US-BS-01 Navigate the site (Must) · BS-01
As a **visitor**, I want a clear header menu and footer so that I can find giving options, accountability information and policies.
- AC1: The header shows only pages that are *Published* and *Menu ON* in Admin, in the admin-defined order.
- AC2: The footer links to every policy page, Donor Portal and Organization portal, and none of them returns 404.
- AC3: "Skip to content" moves focus to `<main>`. The mobile menu opens and closes and closes on Escape.

### US-BS-02 Understand the mission (Should) · BS-02, BS-03.1
As a **prospective donor**, I want to read the mission, values and programs so that I can decide whether to trust the foundation.
- AC1: The Home hero offers Donate Now, Give Zakat and Sponsor a Child, and each opens the correct destination.
- AC2: Impact counters settle on real values, not a permanent 0.

### US-BS-03 Give a one-time donation (Must) · BS-05
As a **visitor**, I want to choose a cause and amount and pay securely so that my gift goes where I intend.
- AC1: I can select exactly one of 9 causes. The summary shows the designation.
- AC2: Presets $25/$50/$100/$500/$1000 and *Other* update the Total. $100 is the default.
- AC3: Full Name and a valid Email are required before **Pay with Stripe** proceeds.
- AC4: Payment happens on Stripe Checkout. The site never collects card numbers.
- AC5: After a successful payment, the gift appears in the Donations Ledger with the chosen fund, amount and frequency, and the fund is credited.
- AC6: Cancelling at Stripe returns me to the site with no gift recorded as confirmed.

### US-BS-04 Give a recurring donation (Must) · BS-05.3, BS-05.8
As a **regular supporter**, I want to give monthly, quarterly or annually so that I support programs consistently.
- AC1: Selecting Monthly/Quarterly/Annual shows the frequency in the summary.
- AC2: Stripe creates a subscription for the selected interval. Each successful charge creates a ledger entry.

### US-BS-05 Pay Zakat with full credit (Must) · BS-03.2, BS-05.11
As a **Muslim donor**, I want 100% of my stated Zakat credited to the Zakat fund so that my obligation is fulfilled correctly.
- AC1: "Give Zakat Now" opens `/donate?cause=zakat` with Zakat preselected.
- AC2: For a $100 Zakat gift, the Zakat fund is credited $100.00 and the processor fee is recorded separately.
- AC3: The receipt identifies the amount as Zakat.

### US-BS-06 Dedicate or anonymise a gift (Should) · BS-05.5
As a **donor**, I want to give in honour or memory of someone, or stay anonymous, so that my gift reflects my intention.
- AC1: In Honor Of / In Memory Of / Comments are saved with the gift and visible to admins.
- AC2: The "Keep my gift anonymous" flag is stored and respected in any public recognition.

### US-BS-07 Sponsor a child (Must) · BS-03.3
As a **sponsor**, I want to browse approved child profiles so that I can support a specific child.
- AC1: Only approved profiles with verified consent that aren't fully sponsored are listed.
- AC2: Cards show only public data (public ID, age, city/country, program, story), never legal name, DOB, guardian or address.
- AC3: With no profiles, an empty state and **Support the Program** (`/donate?cause=orphan`) are shown.

### US-BS-08 Review accountability information (Should) · BS-03.4, BS-03.5, BS-06
As a **donor or regulator**, I want transparency, financial reports and policies so that I can verify good governance.
- AC1: All 9 policy pages load. The 4 draft policies carry a clear "Foundation review note".
- AC2: Each financial document shows a status ("Not yet available") or a downloadable file.

### US-BS-09 Contact the foundation (Must) · BS-04
As a **visitor**, I want to send a categorized message so that the right team can respond.
- AC1: Full Name, Email and Message are required. Category has 8 options.
- AC2: A successful submission shows a confirmation and creates an entry in Admin → Contact.
- AC3: Bot submissions that fill the honeypot are not stored.
- AC4: HTML/script in the message is shown as text in the admin panel.

### US-BS-10 Ask the assistant (Could) · BS-07
As a **visitor**, I want to ask the Barakah Assistant quick questions so that I get answers without waiting.
- AC1: The chat opens from any page, shows a welcome message and returns a reply.
- AC2: The conversation persists across page navigation and reloads.

### US-BS-11 Find the site in search & social (Should) · BS-08
As the **foundation**, I want accurate titles, descriptions and share previews so that people find and trust our pages.
- AC1: Each page's `<title>`, meta description and `og:*` match the values saved in Admin SEO settings.
- AC2: Draft pages are not indexable.

### US-BS-12 See correct tax disclosure (Must) · BS-01.6, BS-05.10
As a **donor**, I want an accurate statement of tax-exempt status so that I understand deductibility.
- AC1: While the status is "application pending", the donate page shows the pending-status disclaimer.
- AC2: When an admin switches it to "approved", every surface updates without a deploy.

---

## B. Donor Portal

### US-DP-01 Create a donor account (Must) · DP-01
As a **donor**, I want to register with email or Google so that I can see my giving history.
- AC1: Required: Full name, Email, Password (≥12 characters), Confirm password, Terms & Privacy acceptance.
- AC2: Mismatch → "Passwords do not match." Missing consent → "Please accept the Terms and Privacy Policy."
- AC3: Existing email → "An account with this email already exists. Sign in instead."
- AC4: The new account appears in Admin → Donors.

### US-DP-02 Verify my email (Must) · DP-02
As a **new donor**, I want to verify my email so that my account is secure.
- AC1: Sign-in before verification shows "Please verify your email before signing in." and a **Resend verification email** button.
- AC2: The verification link verifies the account. Afterwards, sign-in succeeds.
- AC3: If sending fails: "We could not send a verification email right now. Try again in a few minutes."

### US-DP-03 Sign in and land where I intended (Must) · DP-03
As a **donor**, I want to sign in and return to the page I requested so that I don't have to navigate again.
- AC1: Unauthenticated `/portal/*` → 307 to `/portal/login?next=…`.
- AC2: After sign-in I am taken to `next` (same-origin paths only. External URLs are ignored).
- AC3: Wrong credentials → a generic error that doesn't reveal whether the email exists.

### US-DP-04 Reset a forgotten password (Must) · DP-04
As a **donor**, I want to reset my password by email so that I can regain access.
- AC1: Requesting a reset shows a neutral confirmation for any email address.
- AC2: The reset link lets me set a new password (≥12). Login then shows "Password updated…".
- AC3: The old password no longer works and the reset link can't be reused.

### US-DP-05 See my giving at a glance (Should) · DP-06 (verify)
As a **donor**, I want an overview of my giving, active recurring gifts and sponsorships so that I understand my impact.
- AC1: Totals match the sum of my confirmed gifts.
- AC2: Enhanced impact content shows when I qualify (child sponsor, Zakat donor, $1,000+ in a calendar year, or admin override).

### US-DP-06 Review donations and download receipts (Must) · DP-07, DP-10 (verify)
As a **donor**, I want my donation history and acknowledgments so that I can keep records for taxes.
- AC1: Every confirmed gift made with my email is listed with date, fund, amount, frequency and status.
- AC2: I can download an acknowledgment for each gift. Refunded gifts show refunded status.
- AC3: I can never see another donor's gifts or receipts, even by changing IDs in the URL.

### US-DP-07 Manage recurring gifts (Must) · DP-09 (verify)
As a **recurring donor**, I want to pause or cancel a schedule so that I stay in control of my payments.
- AC1: Each schedule shows amount, fund, interval, next charge date and status.
- AC2: Pause/Cancel requires confirmation, updates the status and stops future Stripe charges.

### US-DP-08 Follow my sponsored child (Should) · DP-08 (verify)
As a **sponsor**, I want approved updates on my sponsored child so that I can see the difference I make.
- AC1: Only updates approved in Admin → Beneficiaries → Updates are visible.
- AC2: No private beneficiary data is ever displayed.

### US-DP-09 Get help securely (Should) · DP-11 (verify)
As a **donor**, I want to open a support ticket and chat with staff so that my issue is resolved privately.
- AC1: A new ticket appears in Admin → Support Inbox under its priority.
- AC2: Staff replies appear in my ticket thread, and the nav badge shows the unread count (max "9+").

### US-DP-10 Maintain my account (Should) · DP-12 (verify)
As a **donor**, I want to update my contact details, password and recognition preference so that my records are accurate.
- AC1: Changes save and persist after signing out and back in.
- AC2: A password change requires ≥12 characters.

### US-DP-11 Sign out safely (Must) · DP-03.6
As a **donor on a shared device**, I want to log out so that no one else can see my data.
- AC1: After logout, Back or a direct URL to `/portal/*` redirects to login.

---

## C. Admin Portal

### US-AP-01 Sign in securely (Must) · AP-01
As an **admin**, I want username/password login with MFA so that only authorised staff get in.
- AC1: Valid credentials → `/admin`. Invalid → error + "sign-in failed" audit entry.
- AC2: 8 failed attempts in 15 minutes for a username blocks further attempts.
- AC3: With MFA enrolled, a valid TOTP code is required. Invalid codes are rejected.

### US-AP-02 Enrol in MFA (Must) · AP-01.5
As a **Super Admin**, I want to enrol an authenticator app so that a stolen password alone can't open the admin portal.
- AC1: Generate setup key → scan → confirm the first code → MFA on. The nag banner disappears.
- AC2: An admin can never see another admin's key.

### US-AP-03 See what needs attention (Should) · AP-02
As **staff**, I want a dashboard of gifts, donors, organizations and pending items so that I can prioritise work.
- AC1: Tiles and the 6-month chart reflect confirmed gross gifts (UTC months).
- AC2: "Awaiting your attention" only lists records my role can review.

### US-AP-04 Find and export donors (Must) · AP-03
As **Donor Support / Finance**, I want to search donors and export a CSV so that I can serve and report on donors.
- AC1: Search matches name, email or ID.
- AC2: The CSV contains the listed donors with correct columns.
- AC3: I can override enhanced impact access for a donor.

### US-AP-05 Audit the donations ledger (Must) · AP-04
As **Finance**, I want to filter, sort and reconcile gifts so that the books are accurate.
- AC1: Fund, restriction and search filters plus 6 sort orders apply on **Apply**.
- AC2: Fund reconciliation shows a Discrepancy = stored balance − confirmed credits, which is not auto-corrected.

### US-AP-06 Refund a gift (Must) · AP-04.3
As **Finance**, I want to fully refund a confirmed gift so that errors and duplicates are corrected.
- AC1: Only confirmed-payment gifts are eligible.
- AC2: The refund updates gift status and debits the fund only once Stripe confirms. An audit entry is written.

### US-AP-07 Track fund balances & Zakat (Must) · AP-05
As **Finance / Board**, I want balances and verified movements per fund so that restricted money is accounted for.
- AC1: There are 9 funds. Verified activity lists credits from payment events and debits from confirmed refunds only.
- AC2: Zakat credits equal the donor-designated amount, with fees booked separately.

### US-AP-08 Record distributions (Must) · AP-05.4
As **Finance**, I want to record distributions to approved organizations so that the fund-to-recipient trail is complete.
- AC1: Only approved organizations can be selected.
- AC2: The distribution's Receipt column updates when the organization confirms receipt.

### US-AP-09 Manage beneficiaries safely (Must) · AP-06
As a **Program Manager / Compliance**, I want to create and review beneficiaries with private fields kept separate so that children are protected.
- AC1: Program and Country are required. Eligibility, Approval and Consent statuses are saved.
- AC2: Private fields never appear publicly, in the portal or in audit text.
- AC3: Submissions are published only after approval **and** verified consent.
- AC4: Quarterly updates reach sponsors only after approval.

### US-AP-10 Manage sponsorships (Must) · AP-07
As a **Sponsorship Coordinator**, I want to link beneficiaries to sponsors with an amount and frequency so that sponsorships are tracked.
- AC1: Beneficiary and Monthly amount are required. Status, consent and start date are saved.
- AC2: Incomplete or pending records are listed first under "Needs review".

### US-AP-11 Onboard recipient organizations (Must) · AP-08
As **Compliance**, I want to create organizations and run due diligence so that funds only go to vetted institutions.
- AC1: Legal name (English) and Country are required. A public org ID is assigned. The status starts as *pending due diligence*.
- AC2: A foreign org can't receive a distribution until approved.

### US-AP-12 Respond to contacts and tickets (Must) · AP-09, AP-10
As **Donor Support**, I want to read contact messages and chat on support tickets so that donors get timely help.
- AC1: Contact shows message + AI chat history. Delete is permanent and asks for confirmation.
- AC2: The Inbox filters by priority. Replies reach the donor's ticket thread.

### US-AP-13 Generate reports (Could) · AP-11
As **Finance / Board**, I want filtered reports so that I can meet reporting obligations.
- AC1 (current): the filters display. "Generate report (soon)" is disabled and creates no files.
- AC2 (future): generated report totals match the ledger.

### US-AP-14 Trust the audit trail (Must) · AP-12
As **Board / Auditor**, I want an immutable log of significant actions so that activity can be reviewed.
- AC1: Sign-in/out, failures, refunds, role/user changes and record edits are logged with timestamp, user, action and record.
- AC2: Entries can't be edited or deleted from the UI.

### US-AP-15 Control staff access (Must) · AP-13
As a **Super Admin**, I want roles with area permissions and per-user extras so that staff see only what they need.
- AC1: A user sees only the sidebar areas from their role plus extras. Direct URLs to other areas are blocked.
- AC2: Editing a role updates all of its users. Reset to default restores the system areas. Super Administrator can't be reduced.
- AC3: A deactivated or soft-deleted user can't sign in.

### US-AP-16 Manage SEO and menu (Should) · AP-14
As a **Content Manager**, I want to edit SEO metadata and reorder the menu so that the site is discoverable and easy to navigate.
- AC1: Counters show title /60 and description /160. The previews update live.
- AC2: Saved values appear on the public page. Menu order and visibility match the admin settings.

### US-AP-17 Add site-wide code (Could) · AP-15
As a **Content Manager**, I want to inject scripts in the header, body or footer so that I can add analytics and verification tags without a deploy.
- AC1: A snippet saves with a serial number and loads in the chosen location in serial order on the next page load.

### US-AP-18 Configure outgoing email (Must) · AP-16, AP-17.2
As a **Super Admin**, I want to configure and test SMTP mailboxes and templates so that verification, receipts and invites are delivered.
- AC1: An enabled mailbox with valid credentials → **Send test** succeeds and the offline banner disappears.
- AC2: An invalid password reports an SMTP auth failure. From email is locked per purpose.

### US-AP-19 Set organization identity & tax status (Must) · AP-17.1
As a **Super Admin**, I want to set the legal name, address and tax status so that receipts and disclosures are correct.
- AC1: Legal name is required. A blank address isn't shown publicly.
- AC2: A tax-status change updates the site, checkout, receipts and portal.

### US-AP-20 Confirm payment configuration (Should) · AP-17.4
As a **Super Admin**, I want to see the Stripe connection status so that I know whether live charges are possible.
- AC1: Shows test/live mode and key/webhook readiness, with no secrets displayed.

---

## D. Organization Portal
Explored 2026-11-27 (public pages, JS bundle, routes and admin-side records). Features: [01-features/organization-portal.md](01-features/organization-portal.md). Cases: [04-test-cases/organization-portal.md](04-test-cases/organization-portal.md).

### US-OP-01 Register my institution (Must) · OP-01
As a **partner organization**, I want to register so that Barakah can review us for funding.
- AC1: Legal name (English), Country, Authorized contact person, Email, Password (≥ 12), Confirm password and the Terms/Privacy consent are required. Registration/ID and Phone are optional.
- AC2: Each missing or invalid field shows its own message (e.g. "Enter the organization's legal name.", "The two passwords do not match.").
- AC3: After registering I'm signed in and see the pending due-diligence page. The org appears in admin as *Pending due diligence* with a public ID `RO-…`.
- AC4: A duplicate email is rejected. The server re-checks every rule, even if the browser is bypassed.

### US-OP-02 Sign in securely (Must) · OP-02
As an **organization user**, I want to sign in with my email and password so that only my institution can use our account.
- AC1: Wrong or unknown credentials give the same "Invalid email or password." message. Failures are audited and throttled.
- AC2: Every portal route requires an org session. Donor and admin sessions don't grant access, and vice versa.
- AC3: Sign out ends the session. Portal pages aren't cached (`no-store`) or indexed.

### US-OP-03 Recover my password (Must) · OP-03
As an **organization user**, I want to reset a forgotten password by email so that I can regain access without calling staff.
- AC1: The request gives the same confirmation for known and unknown emails.
- AC2: The link is single-use and expires. A used, expired or bogus link shows "Reset link unavailable" with **Request a new link**.
- AC3: The new password must be ≥ 12 chars. Other sessions end after a reset. A switched-off account can't reset.

### US-OP-04 Know where we stand in due diligence (Must) · OP-04
As a **pending organization**, I want to see that we are under review so that I know why features are locked.
- AC1: Pending orgs see `/organization/pending`. Submissions, updates, funds and documents are refused in the UI and on the server.
- AC2: When Compliance approves us, the full portal opens on the next request and we're told about the decision.

### US-OP-05 Lifecycle controls (Must) · OP-04, AP-08
As **Compliance**, I want to approve, monitor, suspend, close and reopen organizations, and switch off their portal account, so that risk is managed without losing records.
- AC1: Only the allowed transitions are offered and accepted. Each requires a reason saved in the audit trail with my name.
- AC2: Approved and Enhanced monitoring orgs have full access. Suspended orgs can only report safeguarding concerns. Closed orgs keep all records and can be reopened.
- AC3: Switching off an account ends its sessions and blocks sign-in and password reset. **Sign out everywhere** ends sessions only.

### US-OP-06 Submit child profiles (Must) · OP-05
As an **approved organization**, I want to submit child profiles with photo and consent so that children can be sponsored.
- AC1: Submissions get a `SUB-…` reference and appear in Admin → Submissions as pending.
- AC2: Nothing is public until a reviewer approves with the consent checkbox. Private identity is never shown publicly, in the Donor Portal or in audit text.
- AC3: A returned submission shows me the reason, and I can fix and resubmit it.
- AC4: Only safe image types and sizes are accepted. Published photos carry no GPS/EXIF data.

### US-OP-07 Share quarterly updates (Must) · OP-06
As an **approved organization**, I want to post quarterly updates for our approved children so that sponsors see progress.
- AC1: I can only pick my own approved children.
- AC2: Sponsors see an update only after Barakah approves it, and only the child's own sponsor sees it.

### US-OP-08 Confirm funds received (Must) · OP-07
As an **approved organization**, I want to see distributions sent to us and confirm receipt so that the fund-to-recipient trace is complete.
- AC1: I see only my distributions, with amount, fund/purpose, issue date, payment method and any local-currency details.
- AC2: Confirming marks the admin Receipt column as confirmed. The fund balance doesn't change again (it was reduced when the distribution was recorded).
- AC3: Zakat-fund distributions are only possible to Zakat-eligible orgs.

### US-OP-09 Manage documents and messages (Should) · OP-08, OP-09 (verify)
As an **approved organization**, I want to upload verification documents and reports and read staff decisions so that our file stays current.
- AC1: Uploads appear in admin under the org's Documents with kind, date and reference, and are marked Reviewed by staff.
- AC2: Files always download (never render inline), and only my org and admin staff can get them.
- AC3: Staff decisions and return reasons appear in Messages. I can report a safeguarding concern even while suspended.

### US-OP-10 Keep our profile accurate (Should) · OP-10 (verify)
As an **organization user**, I want to update our contact details and password so that Barakah can reach us.
- AC1: Contact changes show in admin and are audited by field name only.
- AC2: The registration number can't be changed by the org. Identity fields (legal name, country) don't change silently after approval.

### US-OP-11 Accessible, mobile-friendly portal (Must) · OP-11
As an **organization user on a phone or with assistive technology**, I want the portal to work by keyboard and screen reader and on small screens so that every partner can report.
- AC1: Meets WCAG 2.2 AA: keyboard operable, visible focus, labelled fields, announced errors and status messages, contrast, reflow at 320 px.
- AC2: No horizontal page scroll from 320 px up. Tables and uploads work on iOS Safari and Android Chrome.

# Stripe manual test cases

**Why this file exists:** the owner switched Stripe to **live (production) on 2026-12-26**. Every payment is now a real charge on a real card, so automation no longer pays, opens Checkout sessions or calls the Stripe API (`automation/ci/stripe-live.json`, enforced in `playwright.config.ts`, `StripeCheckout.openCheckout` and the last-failures list). The cases below are tested **by hand**. Their full steps and expected results stay in [04-test-cases](04-test-cases/); this page is the checklist.

## Rules for testing on live Stripe

1. **Get the owner's OK before each session** and use a card the owner authorizes. Never put card details in the repo, in NOTES, in a ticket or in chat, and never hand a card to developers.
2. **$1 per gift** unless the case needs more. The $1,000 cases need the owner's explicit approval for the amount.
3. **Use a QA address**: an alias of the QA inbox (`DONOR_EMAIL` with a `+manual<date>@` tag) or the QA donor itself. Never a real donor's address, never the real partner org `RO-480641A1` or child `SP-62D428DF`.
4. **Refund the same day** from Admin → Donations Ledger (full refund), then check that Stripe shows the refund. Stripe keeps the processing fee of a refunded charge (about 2.9% + $0.30), so each $1 test costs roughly $0.33. Tell the owner the total.
5. **Cancel every test subscription** right after its check (Portal → Recurring → Cancel, then confirm in the Stripe Dashboard).
6. **Write each gift down** in NOTES.md (Findings or Changelog): date, DN number, amount, fund, refunded yes/no. The fund balances must end where they started.
7. "**Sandbox only**" cases need Stripe **test cards** (decline, insufficient funds, 3-D Secure) or captured test events. Test cards are refused in live mode, so these cases can't be run on production. Run them only if a staging deploy with Stripe sandbox keys exists; otherwise mark them **Blocked (needs sandbox)**.
8. Expected results written before go-live say "test mode" or "sandbox". On live, expect the opposite: a `cs_live_` session, no "Sandbox" badge and no "testing" notice (TC-BS-05-043).

## Suggested first live session (about 3 × $1, all refunded)

| Step | What to do | Cases it proves |
|---|---|---|
| 1 | Open `/donate` and Stripe Checkout without paying. No sandbox or test notice anywhere, the session id starts with `cs_live_`. Then press Back on Checkout. | TC-BS-05-043, TC-BS-05-020, TC-BS-05-029, TC-DP-07-008 |
| 2 | $1 One-Time, General Fund, QA alias address. Pay. | TC-BS-05-021, TC-BS-05-022, TC-BS-05-023, TC-AP-04-002, TC-AP-02-002, TC-BS-05-061 |
| 3 | $1 One-Time, Zakat. Pay. Open its receipt. | TC-BS-05-024, TC-AP-05-003, TC-DP-07-006, TC-DP-07-016 (also automated) |
| 4 | $1 Monthly, Education, as the QA donor. Check Portal → Recurring, then cancel. | TC-BS-05-026, TC-DP-09-002, TC-DP-09-005 |
| 5 | Refund the gifts of steps 2–4 in Admin. Try a second refund on one of them, and a refund on the abandoned gift of step 1. | TC-AP-04-008, TC-DP-13-004, TC-AP-04-010, TC-AP-04-009 |
| 6 | Read Admin → Audit for every action above. | TC-AP-12-003 |

## New cases from the audit report (2026-12-25)

| TC ID | P | Title | What to check | Where it can run |
|---|---|---|---|---|
| TC-BS-05-068 | P1 | Cents amount reaches Stripe and the ledger exactly | After D01 is fixed: $12.34 shows as $12.34 in Checkout, on the receipt and in the ledger (1234 cents); the refund returns $12.34. | Live, refund after |
| TC-DP-07-017 | P1 | Written acknowledgment for gifts of $250 or more | The receipt and receipt email have the amount, date and the goods/services statement; a refund voids the receipt. | Live, $250 (owner approval) |
| TC-DP-13-015 | P1 | Guest gifts link to an account only after email verification | A guest gift appears in a new donor account only after that account's email is verified. | Live, refund after |
| TC-AP-04-019 | P1 | Dispute (chargeback) handling | A dispute shows on the gift, holds or debits the fund per policy, a lost dispute voids the receipt, all audited. Record a gap if nothing happens. | Sandbox (test dispute card); on live only when a real dispute arrives |
| TC-AP-04-020 | P1 | Stripe payout reconciles to ledger and bank | One payout = ledger net of its gifts = bank deposit. | Live (finance, read-only) |

The audit's two other manual cases aren't Stripe cases. They're manual because they create records: **TC-AP-05-025** (a second approver for distributions) and **TC-AP-08-033** (sanctions screening before org approval). Run them with QA orgs and finance users only.

## Existing Stripe cases (were automated, now manual)

### Public site and checkout (40)
| TC ID | P | Title | What to check (from the test-case docs) | Where it can run | Was automated in |
|---|---|---|---|---|---|
| TC-BS-03-011 | P2 | Sponsor a specific child | Checkout carries the child preference. Admin sponsorship / donor portal Sponsorships show the link to that child. | Live, refund after | payments |
| TC-BS-05-013 | P2 | Other very large | Maximum enforced with a clear message, or the Stripe error is handled gracefully. No 500 or blank page. | Live, refund after | donate-checkout |
| TC-BS-05-018 | P2 | Optional fields blank | Proceeds to Stripe Checkout | Live, refund after | donate-checkout |
| TC-BS-05-020 | P1 | Redirect to Stripe Checkout | Redirect to `checkout.stripe.com` in test mode. Amount, USD, fund description and prefilled email match the summary. | Live, refund after | donate-checkout |
| TC-BS-05-021 | P1 | One-time payment success | Returned to the site's success page with a thank-you/confirmation. No error. | Live, refund after | payments |
| TC-BS-05-022 | P1 | Ledger row created | One row: correct amount, fund, One-Time, payment status confirmed/completed, donor name/email | Live, refund after | payments |
| TC-BS-05-023 | P1 | Fund credited | Chosen fund balance increased by the gift amount. Verified fund activity shows one credit row. Reconciliation discrepancy = $0. | Live, refund after | payments |
| TC-BS-05-024 | P1 | Zakat credited 100% | Zakat fund +$100.00 exactly. Processor fee recorded separately against unrestricted expense, not deducted from Zakat. | Live, refund after | payments |
| TC-BS-05-025 | P2 | Non-Zakat gross vs credited | Overview shows gross $50. Fund credit follows the documented fee rule. Both are consistent with the reconciliation table. | Live, refund after | payments |
| TC-BS-05-026 | P1 | Monthly recurring | Stripe subscription created (interval month). Ledger shows a recurring gift. The donor's Portal → Recurring shows it (if the account exists). | Live, refund after | payments |
| TC-BS-05-027 | P1 | Quarterly recurring | Subscription interval = every 3 months. Next charge date correct. | Live, refund after | stripe-sandbox |
| TC-BS-05-028 | P1 | Annual recurring | Subscription interval = yearly. Next charge date correct. | Live, refund after | stripe-sandbox |
| TC-BS-05-029 | P1 | Cancel on Stripe Checkout | Returned to `/donate` (or cancel page) with no confirmed donation, no fund credit and no receipt. Entered details ideally preserved. | Live, refund after | donate-checkout |
| TC-BS-05-030 | P1 | Generic decline | Stripe shows the decline. No confirmed ledger row and no fund credit. User can retry. | Sandbox only | payments |
| TC-BS-05-031 | P2 | Insufficient funds | Decline message shown. No donation recorded as confirmed. | Sandbox only | payments |
| TC-BS-05-032 | P2 | Expired card | Expired-card error. No donation recorded. | Sandbox only | payments |
| TC-BS-05-033 | P1 | 3-D Secure | Complete → success + ledger row. Fail → no confirmed donation. | Sandbox only | payments |
| TC-BS-05-034 | P1 | Webhook idempotency | Exactly one ledger row and one fund credit. Duplicate is ignored (may show under "Ignored terminal events"). | Live, refund after | donor-payments |
| TC-BS-05-035 | P2 | Anonymous flag | Admin record marks the gift anonymous. Donor name never appears in public recognition. | Live, refund after | donate-checkout |
| TC-BS-05-036 | P2 | In Honor Of / In Memory Of | Both values stored and visible on the admin donation record and the receipt. | Live, refund after | donate-checkout |
| TC-BS-05-037 | P3 | Comments stored | Comment visible on admin record. | Live, refund after | donate-checkout |
| TC-BS-05-039 | P1 | Links to existing donor account | Gift appears in the donor's history | Live, refund after | donor-payments |
| TC-BS-05-040 | P2 | Guest donor record | Donor record created or linked per design. Record the behaviour; later portal registration with that email links the history. | Live, refund after | donate-checkout |
| TC-BS-05-041 | P2 | Enhanced impact access trigger | Donor shows enhanced impact access. Below the threshold without Zakat or sponsorship → not enhanced. | Live, refund after | donor-payments |
| TC-BS-05-043 | P2 | Sandbox notice | In test mode "You're testing in a sandbox…" is shown. Before go-live it must be absent and checkout must be in live mode. | Live (no payment) | donate-checkout |
| TC-BS-05-045 | P1 | Amount tampering | Server recalculates or validates. Stripe session reflects valid values only. Tampering rejected. | Live, refund after | donate-checkout |
| TC-BS-05-046 | P2 | Double-click Pay | One checkout session. Button shows a loading/disabled state. | Live, refund after | donate-checkout |
| TC-BS-05-050 | P2 | Stripe minimum boundary | $0.49 rejected with a friendly message; $0.50 reaches Stripe Checkout showing $0.50 | Live, refund after | donate-checkout |
| TC-BS-05-051 | P2 | Amount formats | Either parsed to the obvious value or rejected clearly; summary and Stripe amount always equal; never NaN or a silently different amount | Live, refund after | donate-checkout |
| TC-BS-05-052 | P2 | Back from Stripe, then pay again | One completed gift for the final amount; first session stays abandoned/unpaid; no duplicate ledger row | Live, refund after | donate-checkout |
| TC-BS-05-053 | P2 | Checkout session expires | Stripe shows expired; no completed gift; ledger shows nothing paid ("checkout.session.expired" ignored or recorded as expired) | Live, refund after | stripe-sandbox |
| TC-BS-05-054 | P3 | Name edge values | Emoji/RTL stored and shown correctly in Stripe, admin and receipt; over-length rejected or trimmed with a message | Live, refund after | donate-checkout |
| TC-BS-05-055 | P2 | Email case and plus addressing | Gift linked to the existing donor (case-insensitive); plus tag kept; receipt sent to the address typed | Live, refund after | donate-checkout |
| TC-BS-05-057 | P1 | Donate action bypassing client validation | All rejected server-side; no Stripe session created | Live, refund after | donate-checkout |
| TC-BS-05-058 | P2 | Cross-origin donate POST (CSRF) | Rejected (Origin check); no Stripe session | Live, refund after | donate-checkout |
| TC-BS-05-060 | P2 | Replayed webhook outside tolerance | Rejected by signature timestamp tolerance, or accepted only idempotently (no second credit) | Sandbox only | donor-payments |
| TC-BS-05-061 | P1 | Stripe Dashboard matches ledger | Amount, currency USD, interval and metadata (fund, frequency, donor email, anonymous, tribute) match the ledger row exactly | Live, refund after | stripe-sandbox |
| TC-BS-05-062 | P2 | Webhook delivery healthy | All events delivered with 2xx; no retries pending; endpoint URL is the production/staging one expected | Live, refund after | stripe-sandbox |
| TC-BS-05-064 | P2 | No PII sent to analytics | No email, name, phone or address in query strings or payloads | Live, refund after | donate-checkout |
| TC-BS-11-005 | P1 | Stripe Checkout on mobile | Checkout opens in the same tab and fits the screen; returns to the site's success page; ledger row created; wallet buttons work or are hidden. | Live, refund after | org-edge-flows (mobile Checkout) |

### Donor portal (23)
| TC ID | P | Title | What to check (from the test-case docs) | Where it can run | Was automated in |
|---|---|---|---|---|---|
| TC-DP-06-007 | P2 | Signed-in thank-you after paying | Lands on `/portal?donation=DN-…` with "Thank you! Your $<amount> gift to <fund> was received. Receipt DN-… has been emailed." and the gift at the top of Recent donations. | Live, refund after | donor-payments |
| TC-DP-07-003 | P1 | Guest gift linked by matching email | Earlier guest gift appears in history | Live, refund after | donor-payments |
| TC-DP-07-004 | P2 | Gift with different email not linked | Gift for Y not shown | Live, refund after | donor-payments |
| TC-DP-07-006 | P1 | Zakat receipt shows full designated amount | Zakat amount shown as $100.00, not reduced by the processor fee | Live, refund after | donor-payments |
| TC-DP-07-008 | P1 | Abandoned/failed checkout not shown as completed | Not listed as completed (absent or Failed/Pending clearly labelled). | Live, refund after | donor-payments |
| TC-DP-07-009 | P2 | Refunded status shown | Gift status shows Refunded | Live, refund after | donor-payments |
| TC-DP-09-002 | P1 | New recurring gift appears | Quarterly $50 Education schedule listed as active | Live, refund after | donor-payments |
| TC-DP-09-003 | P1 | Pause recurring gift | Status Paused; Stripe subscription paused; no charge on next date. | Live, refund after | donor-payments |
| TC-DP-09-004 | P2 | Resume paused gift | Status Active; next charge date recalculated. | Live, refund after | donor-payments |
| TC-DP-09-005 | P1 | Cancel recurring gift | "Cancel at period end": status shows the subscription ends at the end of the paid period; Stripe subscription set to cancel; past gifts remain in history. | Live, refund after | donor-payments |
| TC-DP-09-006 | P2 | Cancel dialog dismissed | No change to status or subscription. | Live, refund after | donor-payments |
| TC-DP-09-007 | P2 | Failed recurring payment notice (verify) | Failure/past-due state shown; donor notified per policy | Sandbox only | donor-payments |
| TC-DP-09-009 | P3 | One-time gifts excluded | Empty state; one-time gifts not listed | Live, refund after | donor-payments |
| TC-DP-09-010 | P2 | Update payment method | Opens a Stripe-hosted page to replace the card; the subscription keeps its schedule. | Live, refund after | donor-payments |
| TC-DP-09-012 | P3 | Pause and cancel are confirmed and cancel can be undone | Each asks for confirmation; a scheduled cancel can be undone before the period ends. | Live, refund after | donor-payments |
| TC-DP-13-003 | P1 | Public donation shows in portal Donations + Documents | Gift in Donations (Completed, $25, General Fund); receipt in Documents; Admin ledger + General Fund balance updated | Live, refund after | donor-payments |
| TC-DP-13-004 | P1 | Admin full refund reflected in portal | Portal shows Refunded; fund balance reduced; verified fund activity shows debit; Audit Trail entry | Live, refund after | donor-payments |
| TC-DP-13-007 | P2 | Enhanced access via Zakat gift | Donor flagged with enhanced impact access; portal shows enhanced content. | Live, refund after | donor-payments |
| TC-DP-13-008 | P2 | Enhanced access via sponsorship | Sponsorship visible; enhanced access granted | Live, refund after | donor-payments |
| TC-DP-13-009 | P2 | $1,000 calendar-year threshold | Not enhanced at $999; enhanced at $1,000 | Live, $1,000 (owner approval) | donor-payments |
| TC-DP-13-013 | P2 | $1,000 threshold at year end (ET vs UTC) | Enhanced access matches the documented calendar-year timezone rule, identically in the portal and Admin → Donors | Live, $1,000 on Dec 31 (owner approval) | year-end |
| TC-DP-13-014 | P2 | Refund drops the year below $1,000 | Access revoked unless another qualifier (Zakat, sponsor, override) applies; or the documented "once granted" rule is shown consistently | Live, $1,000 (owner approval) | donor-payments |
| TC-DP-15-008 | P2 | Status not colour-only | Payment and recurring status readable as text (1.4.1) | Live, refund after | donor-payments |

### Admin portal (20)
| TC ID | P | Title | What to check (from the test-case docs) | Where it can run | Was automated in |
|---|---|---|---|---|---|
| TC-AP-02-002 | P1 | Gross gifts tile reflects completed gifts only | Tile shows `$100.00` (gross, failed/pending excluded); note "not the amount credited to funds" | Live, refund after | payments |
| TC-AP-02-003 | P2 | 6-month chart groups by UTC month | Gift falls in the UTC month; 6 bars/months shown; empty state "No completed donations in the last 6 months yet." when none | Live, refund after | year-end |
| TC-AP-03-006 | P2 | Enhanced access: $1,000+ in a calendar year | Donor flagged "enhanced impact access"; Overview count increments | Live, $1,000 (owner approval) | donor-payments |
| TC-AP-03-007 | P2 | Enhanced access boundary: $999.99 / split years (verify) | Neither donor is auto-flagged | Live, refund after | donor-payments |
| TC-AP-03-010 | P1 | CSV formula injection in export | Cells starting with `= + - @` (and tab/CR) are neutralised (prefixed `'` or quoted) so no formula runs | Live, refund after | donate-checkout |
| TC-AP-04-002 | P1 | Completed Stripe test gift recorded | Row with donor, Education, $25.00, status completed/confirmed, receipt number; payment status shown separately from receipt | Live, refund after | payments |
| TC-AP-04-003 | P1 | Declined / abandoned checkout not marked paid | No completed row; any pending row is not credited to a fund; not counted in Overview (automation 2026-12-03: weekly check = no QA run row marked paid, and Overview gross equals the confirmed rows of this month) | Live (abandoned) · Sandbox (declined) | donate-checkout |
| TC-AP-04-008 | P1 | Full refund of a confirmed gift | Stripe test refund created; gift status → refunded after webhook; Healthcare balance −$50; appears as debit in Verified fund activity; audit entry | Live, refund after | payments |
| TC-AP-04-009 | P1 | Non-confirmed gift cannot be refunded | Not listed as eligible; any direct refund attempt is rejected ("Only a gift with a confirmed payment can be refunded") | Live, refund after | payments |
| TC-AP-04-010 | P1 | Double refund prevented | Second refund rejected; balance debited only once | Live, refund after | payments |
| TC-AP-04-011 | P1 | Pending/failed refund not debited | Fund balance unchanged; Verified fund activity omits it | Live, refund after | donor-payments |
| TC-AP-04-014 | P1 | Ignored terminal events listed | Event listed; no duplicate credit to the fund | Live, refund after | donor-payments |
| TC-AP-04-015 | P1 | Duplicate webhook does not double-credit | Only one ledger row and one fund credit | Live, refund after | donor-payments |
| TC-AP-04-016 | P2 | Recurring gift renewal creates new ledger row (verify) | New completed row for the renewal; fund credited again | Live, waits one interval (or sandbox test clock) | donor-payments |
| TC-AP-04-017 | P1 | Concurrent refund of the same gift | Exactly one Stripe refund and one ledger/fund debit; second request gets a clear "already refunded/in progress" message | Live, refund after | payments |
| TC-AP-05-002 | P1 | Gift credits the right fund | Food & Essential Needs +$100.00 gross; other funds unchanged | Live, refund after | payments |
| TC-AP-05-003 | P1 | Zakat credited at 100%, fee booked separately | Zakat fund +$100.00 exactly; processor fee recorded against unrestricted expense account; matches the "How $100 of Zakat is recorded" public example | Live, refund after | payments |
| TC-AP-12-003 | P1 | Financial actions are audited | Each action logged with user and record ID | Live, refund after | payments |
| TC-AP-18-010 | P1 | Refund chain | Status refunded; Education −$50; debit row in verified activity; audit entry; donor sees refunded status | Live, refund after | payments |
| TC-AP-18-017 | P1 | Donation end-to-end into admin | Gift visible everywhere with consistent amount, fund Zakat credited $100.00; donor gets enhanced impact access (Zakat donor); history linked by email | Live, refund after | payments |

## Recording results

- Write each case's result as Passed / Failed / Blocked (needs sandbox), with the date, the DN number and a screenshot, in the run's tracker. Add a dated NOTES.md row for every bug.
- In the automated reports these cases are counted as **manual-only** or **skipped on purpose (Stripe is live)**, never as automation failures.
- To bring automation back for a Stripe sandbox (never production): set `QA_STRIPE=1` and use sandbox keys. The specs are listed in `automation/ci/stripe-live.json`.

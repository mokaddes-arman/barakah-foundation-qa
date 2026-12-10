# Feature List — Donor Portal

**URL:** https://barakahfoundationusa.com/portal/login
**Explored:** 2026-11-25; public screens, route guards, auth API responses and the admin view of the QA donor **re-checked live 2026-12-08**; signed-in pages explored 2026-12-08 with the verified QA donor. The public auth screens were explored directly. **No donor test account was available**, so the signed-in pages (`/portal/*`) were mapped from the portal navigation in the JS bundle, page copy, policies and the admin screens that read the same tables.

> ✅ **2026-12-08:** the QA donor `D-35390` (`${DONOR_EMAIL}`) was verified by the owner, and every signed-in page was explored live with it (read, then QA-marked writes that were restored: a support ticket, profile and preference saves, a password change and back, and two $1 Stripe-sandbox gifts: Zakat DN-42362 and a monthly Education gift DN-71642, cancelled at period end). Rows still marked `Inferred` need a refunded or failed gift to observe.

Legend — **Source:** `Observed` = seen live · `Inferred` = from nav/JS/policy/admin copy; confirm when credentials exist.

## DP-01 Registration (`/portal/register`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-01.1 | Email sign-up | Full name*, Email*, Password*, Confirm password*, Terms & Privacy acceptance checkbox | Observed |
| DP-01.2 | Password rule | Minimum **12** characters ("Use at least 12 characters. A longer passphrase is safer."; `minlength=12` on both fields, no `maxlength`). Upper limit not yet checked for donors (the org portal refuses > 72 bytes since 2026-12-07) | Observed 2026-12-08 |
| DP-01.3 | Validation messages | "Enter your full name.", "Enter your email address.", "Enter a valid email address.", "Choose a password.", "Confirm your password.", "Passwords do not match.", "Please accept the Terms and Privacy Policy." | Observed (JS) |
| DP-01.4 | Duplicate email | **Neutral** (no account enumeration): registering an existing email, in any letter case, returns 200 and goes to `/portal/check-email` ("Registering again does not create a second account"). The old bundle text "An account with this email already exists" is no longer shown | Observed 2026-12-08 |
| DP-01.5 | Google sign-up | "Sign up with Google" | Observed |
| DP-01.6 | History linking | "Use the email you donate with so we can link your giving history" | Observed (copy) |
| DP-01.7 | Admin sync | New registrations appear in Admin → Donors automatically: the QA donor is `D-35390`, Portal "Linked". Guest donors from Checkout get a donor record with Portal "No login" (e.g. D-46680) | Observed 2026-12-08 |

## DP-02 Email verification
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-02.1 | Verify before sign-in | "Please verify your email before signing in. Use the button below if you need a new link." + Resend button; API `POST /api/auth/sign-in/email` → `403 EMAIL_NOT_VERIFIED`, no session | Observed 2026-12-08 |
| DP-02.2 | Resend verification | "Resend verification email" + "If this address still needs verification, a new link is on its way." Shown on the blocked sign-in and on the check-email page | Observed 2026-12-08 |
| DP-02.3 | Send failure | "We could not send a verification email right now. Try again in a few minutes." (not seen since the mailboxes were enabled) | Observed (JS) |
| DP-02.4 | Check-email page (`/portal/check-email`) | After sign-up: "Check your email · Confirm your address to activate the donor portal. The link expires in one hour." Neutral "If <email> is new or still needs verification, a confirmation link has been requested… Registering again does not create a second account." Resend button, "Already verified? Sign in". `noindex, nofollow`. Echoes the `?email=` value as text, unvalidated (O51) | Observed 2026-12-08 |
| DP-02.5 | Verification link | `GET /api/auth/verify-email?token=…&callbackURL=…`; an invalid token returns raw JSON `401 {"message":"Invalid verification link.","code":"INVALID_TOKEN"}` (no friendly page) | Observed 2026-12-08 |

## DP-03 Sign in / session (`/portal/login`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-03.1 | Email + password sign-in | Show/hide password, "Signing in…" state | Observed |
| DP-03.2 | Google sign-in | "Continue with Google" | Observed |
| DP-03.3 | Error message | "Wrong email or password." (generic, no user enumeration; observed 2026-11-27, earlier bundle text was "Could not sign in. Check your email and password.") | Observed |
| DP-03.4 | Route guard | Every portal page without a session → **307** to `/portal/login?next=<path>`. Unknown paths (e.g. `/portal/messages`, `/portal/settings`) → 404, so the guard sits on real routes only. Two **unlisted routes exist**: `/portal/impact` and `/portal/receipts` (guarded, not in the nav) | Observed 2026-12-08 |
| DP-03.5 | Return to `next` | After sign-in, user returns to the originally requested page | Inferred |
| DP-03.6 | Sign out | "Log out" from portal header | Observed (JS) |
| DP-03.7 | Session check | `GET /api/auth/get-session` | Observed |

## DP-04 Password recovery (`/portal/forgot-password`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-04.1 | Request reset link | Email*, **Send reset link** → neutral "If an account exists for that email, we sent a password reset link. Check your inbox (and spam folder). The link expires in one hour." Same text for unknown and existing emails (`POST /api/auth/request-password-reset` → 200) | Observed 2026-12-08 |
| DP-04.2 | Reset & confirm | `/portal/reset-password?token=…`: set new password → login shows "Password updated. Sign in with your new password." (`/portal/login?reset=1`). Without a token or with an invalid one: "Reset link unavailable · This link has already been used or has expired." + "Request a new link" | Observed 2026-12-08 (no-token / invalid states) |

## DP-05 Portal shell
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-05.1 | Navigation | "Skip to content", DONOR PORTAL logo → `/portal`, then HOME `/`, OVERVIEW `/portal`, DONATIONS, SPONSORSHIPS, RECURRING, DOCUMENTS, SUPPORT, ACCOUNT. Active item underlined. Unlisted pages: `/portal/impact` (linked from the banner) and `/portal/receipts/<id>` (from Donations/Documents). Bare `/portal/receipts` → 404 | Observed 2026-12-08 |
| DP-05.2 | Unread badge | Staff replies to the donor's tickets add a count to the bell (accessible name changes from "Notifications" to "1 unread notification") and to SUPPORT in the nav. Opening the ticket thread marks them read. "9+" cap from the bundle, not yet seen | Observed 2026-12-08 |
| DP-05.3 | Mobile nav | At 375 px the nav collapses behind "Open menu" (`aria-expanded`); no horizontal overflow. Escape-to-close not yet checked | Observed 2026-12-08 (partly) |
| DP-05.4 | Welcome banner | "BARAKAH · بركة · WELCOME BACK" + first name and initial ("QA D."), an access chip ("Unlock with giving" → `/donate`, or "Enhanced Impact Access — Zakat donor"), and "Impact reports" → `/portal/impact` | Observed 2026-12-08 |
| DP-05.5 | Test-mode banner | "Test mode — online giving is not live yet. Gifts in this portal were made with Stripe test payments. No real money was charged, and they are not tax-deductible contributions." on every page | Observed 2026-12-08 |
| DP-05.6 | Notifications panel | Bell → "Notifications · N new · Mark all read", items like "Staff · Super Admin replied · T-… · <category> · <message> · <time>", "See all in Support". Empty: "No new notifications · Support replies will appear here." | Observed 2026-12-08 |
| DP-05.7 | Sign out | "Sign out" button in the header | Observed 2026-12-08 (not clicked yet) |
| DP-05.8 | Session | Cookie `__Secure-better-auth.session_token`: HttpOnly, Secure, SameSite=Lax, **7-day** expiry | Observed 2026-12-08 |

## DP-06 Overview (`/portal`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-06.1 | Giving summary | Tiles: "Total giving this year" (completed gifts only), "Active monthly contributions" ($/month), "Active sponsorships". "Recent donations": last 3 with fund, amount, date and status; pending ones say "Pending — not included in this year's total". 501(c)(3)-pending disclaimer at the bottom | Observed 2026-12-08 |
| DP-06.2 | Enhanced impact access | Unlocked for child sponsors, Zakat donors, donors with $1,000+ completed in a calendar year, or by admin override. Seen: a paid $1 Zakat gift switched the QA donor to "Enhanced — Zakat donor" right away (portal chip, Account and admin) | Observed 2026-12-08 |
| DP-06.3 | Thank-you after paying | A **signed-in** donor returning from Checkout lands on `/portal?donation=DN-…&session_id=…` with "Thank you! Your $1.00 gift to Zakat was received. Receipt DN-… has been emailed." (Signed-out donors are sent to the login page instead: O42) | Observed 2026-12-08 |
| DP-06.4 | Latest sponsorship update | Latest approved update of the donor's sponsorships (story + SP-…, "Personal details are withheld…"); empty text: "Approved program updates for your sponsorships will appear here when the Foundation publishes them." Shows updates of an **inactive** sponsorship too (O54) | Observed 2026-12-08 |

## DP-07 Donations (`/portal/donations`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-07.1 | Donation history | Table Date · Amount · Fund · Payment method · Status · Receipt, 10 per page with Previous / "Page n of m" / Next (a page past the end shows the last page). Payment method "Visa •••• 4242" for paid gifts, "—" for pending. Status Paid / Pending. "Give again" → `/donate` | Observed 2026-12-08 |
| DP-07.2 | Receipt / acknowledgment | "Download" on **every** row, pending ones included (O53). View page `/portal/receipts/<donation uuid>` ("Donation receipt", Back to donations, Download PDF, Print / Save PDF) and PDF `/portal/receipts/<uuid>/download` (`receipt-DN-….pdf`, `private, no-store`). Paid gifts get receipt number `RC-DN-…`; pending ones "Receipt: Not issued" on a "Contribution Acknowledgment… Thank you for your generous support!" page. Another donor's ID → 404; signed out → 307 to login | Observed 2026-12-08 |
| DP-07.3 | Refund status | Fully refunded gifts reflect refunded status | Inferred (no refunded gift on the QA donor yet) |
| DP-07.4 | Filters | Search, Fund (all 9 funds; values are fund UUIDs), From / To dates, Sort (newest, oldest, amount_desc, amount_asc), Apply, Clear. No match: "No gifts match these filters · Try a wider date range or clear the search." | Observed 2026-12-08 |

## DP-08 Sponsorships (`/portal/sponsorships`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-08.1 | Sponsored children | One card per sponsorship: photo or "No photo yet", SP-…, city, country, program, status, sponsorship number SPS-…, monthly amount, frequency, "Sponsorship since". Fixed note: "Full legal name, exact address, school address, guardian information, and other confidential details are not shown here…". Unpaid sponsorship checkouts also appear, as inactive cards "Profile details will appear once approved" (O55) | Observed 2026-12-08 |
| DP-08.2 | Approved updates | Approved story/update text under the card ("Approved update · Personal details are withheld…"). Also shown for an inactive sponsorship (O54) | Observed 2026-12-08 |

## DP-09 Recurring gifts (`/portal/recurring`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-09.1 | List schedules | "Changes here update the gift's Stripe subscription… Gifts already recorded are never changed here." Per gift: "<fund> — <fund> — $1.00 / monthly", "Status: active · Next charge <date>". Empty: "No recurring gifts · Start a monthly gift from the donate page when you are ready." | Observed 2026-12-08 |
| DP-09.2 | Pause / resume / cancel | **Pause** applies at once (no confirmation) → "Status: paused", button becomes **Resume** → active again with the next charge date. **Cancel at period end** → "Status: cancel_scheduled · Ends <date>", "Cancels at the end of the current billing period."; afterwards every control is disabled and there's no undo (O56) | Observed 2026-12-08 |
| DP-09.3 | Failed payment notice | Persistent failures notified; processor retries | Inferred (policy) |
| DP-09.4 | Update payment method | Opens a Stripe Checkout (setup) page | Observed 2026-12-08 |
| DP-09.5 | Placeholder controls | "Increase amount" (title "Available when payment processor is connected"), "Change designation" ("The permitted designation choices are not defined"), "Change sponsored profile" ("The profiles a donor may newly select are not defined"): shown but always disabled (O56) | Observed 2026-12-08 |

## DP-10 Documents (`/portal/documents`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-10.1 | Receipts & annual summaries | "Tax documents": Year select + "Show year"; "<year> Annual Contribution Summary · N gifts · $total" counting completed gifts only ("Pending, failed, and refunded gifts are not included."); list "Receipt — RC-DN-… ($1.00, Dec 8, 2026, Education) · View / print". 501(c)(3)-pending and "No goods or services…" notes | Observed 2026-12-08 |
| DP-10.2 | Impact reports (`/portal/impact`) | Standard access: explains the unlock rules ("…as soon as the payment is confirmed. Barakah staff can also turn it on for your account."). Enhanced: "This page lists records already stored for your account. It does not estimate outcomes…" then "Your sponsorships" (program, country, city, status, SPS-…, SP-…) | Observed 2026-12-08 |

## DP-11 Support (`/portal/support`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-11.1 | Create ticket | "Open a new ticket": Category (Donation Question, Receipt / Tax Document, Sponsorship Question, Zakat Question, Account Access), Message (required, min 10) → ticket `T-XXXXXXXX`, opened in the right-hand panel. Admin sees it routed by category ("Routed to Donor Support"), priority NORMAL (donors don't pick a priority) | Observed 2026-12-08 |
| DP-11.2 | Ticket thread | `/portal/support?ticket=<uuid>`: "You" and "Staff · <name>" messages with times; status Open → "In progress" after a staff reply (admin calls it "In review") → Resolved: "Resolved — reopen to keep chatting on this ticket." + **Reopen ticket**. Ticket list shows the last message, "Updated …" and status | Observed 2026-12-08 |

## DP-12 Account (`/portal/account`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-12.1 | Profile & contact details | Full name (required), Email (disabled: "Sign-in email cannot be changed here."), Phone, Mailing address → "Save changes" → "Profile saved." ("Used for receipts, sponsorship letters, and tax documents."). Phone appears on the admin donor page. Markup in the address is stored as plain text | Observed 2026-12-08 |
| DP-12.2 | Anonymous recognition preference | Not on the Account page (anonymous is chosen per gift on `/donate`) | Observed 2026-12-08 (absent) |
| DP-12.3 | Change password | Inline form: Current password, New password, Confirm new password, Update password / Cancel. Min 12 (browser validation), "Passwords do not match.", "Current password is incorrect.", success "Password updated.". The donor's **other sessions are signed out**; the current one stays. Re-using the current password is accepted | Observed 2026-12-08 |
| DP-12.4 | Request copy of records | No self-service option; would go through a support ticket | Observed 2026-12-08 (absent) |
| DP-12.5 | Donor profile card | Name, email, Donor ID `D-…`, "Impact access" Standard / Enhanced + reason, links to Sponsorships, Donations, Documents | Observed 2026-12-08 |
| DP-12.6 | Communication preferences | Checkboxes: Sponsorship updates, Receipts and tax documents, Program newsletter → "Save preferences" → "Preferences saved." Defaults on the QA donor: receipts on, the other two off | Observed 2026-12-08 |

# Feature List — Donor Portal

**URL:** https://barakahfoundationusa.com/portal/login
**Explored:** 2026-11-25. The public auth screens were explored directly. **No donor test account was available**, so the signed-in pages (`/portal/*`) were mapped from the portal navigation in the JS bundle, page copy, policies and the admin screens that read the same tables.

> ⚠️ **Blocker for testing:** email sign-in needs a verified email, and Admin → Email Accounts shows **"EMAIL DELIVERY OFFLINE"** (no SMTP mailbox enabled). New email/password donors therefore can't receive a verification link. Enable SMTP, or use Google sign-in or a pre-verified seeded donor, before running the signed-in donor tests.

Legend — **Source:** `Observed` = seen live · `Inferred` = from nav/JS/policy/admin copy; confirm when credentials exist.

## DP-01 Registration (`/portal/register`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-01.1 | Email sign-up | Full name*, Email*, Password*, Confirm password*, Terms & Privacy acceptance checkbox | Observed |
| DP-01.2 | Password rule | Minimum **12** characters ("A longer passphrase is safer") | Observed (JS) |
| DP-01.3 | Validation messages | "Enter your full name.", "Enter your email address.", "Enter a valid email address.", "Choose a password.", "Confirm your password.", "Passwords do not match.", "Please accept the Terms and Privacy Policy." | Observed (JS) |
| DP-01.4 | Duplicate email | "An account with this email already exists. Sign in instead." | Observed (JS) |
| DP-01.5 | Google sign-up | "Sign up with Google" | Observed |
| DP-01.6 | History linking | "Use the email you donate with so we can link your giving history" | Observed (copy) |
| DP-01.7 | Admin sync | New registrations appear in Admin → Donors automatically | Observed (admin copy) |

## DP-02 Email verification
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-02.1 | Verify before sign-in | "Please verify your email before signing in." | Observed (JS) |
| DP-02.2 | Resend verification | "Resend verification email" + "If this address still needs verification, a new link is on its way." | Observed (JS) |
| DP-02.3 | Send failure | "We could not send a verification email right now. Try again in a few minutes." | Observed (JS) |

## DP-03 Sign in / session (`/portal/login`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-03.1 | Email + password sign-in | Show/hide password, "Signing in…" state | Observed |
| DP-03.2 | Google sign-in | "Continue with Google" | Observed |
| DP-03.3 | Error message | "Wrong email or password." (generic, no user enumeration; observed 2026-11-27, earlier bundle text was "Could not sign in. Check your email and password.") | Observed |
| DP-03.4 | Route guard | Any `/portal/*` route without a session → **307** to `/portal/login?next=<path>` | Observed |
| DP-03.5 | Return to `next` | After sign-in, user returns to the originally requested page | Inferred |
| DP-03.6 | Sign out | "Log out" from portal header | Observed (JS) |
| DP-03.7 | Session check | `GET /api/auth/get-session` | Observed |

## DP-04 Password recovery (`/portal/forgot-password`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-04.1 | Request reset link | Email*, **Send reset link** | Observed |
| DP-04.2 | Reset & confirm | Set new password via emailed link → login shows "Password updated. Sign in with your new password." | Observed (JS) |

## DP-05 Portal shell
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-05.1 | Navigation | Home, Overview, Donations, Sponsorships, Recurring, Documents, Support, Account | Observed (JS) |
| DP-05.2 | Unread badge | Count badge on nav ("9+" cap) | Observed (JS) |
| DP-05.3 | Mobile nav | Collapsible, Escape to close | Inferred |

## DP-06 Overview (`/portal`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-06.1 | Giving summary | Totals, recent gifts, active recurring, sponsorships at a glance | Inferred |
| DP-06.2 | Enhanced impact access | Unlocked for child sponsors, Zakat donors, donors with $1,000+ completed in a calendar year, or by admin override | Observed (admin copy) |

## DP-07 Donations (`/portal/donations`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-07.1 | Donation history | Every gift with date, fund/designation, amount, frequency, payment status | Inferred |
| DP-07.2 | Receipt / acknowledgment | Download acknowledgment. Receipt number ≠ proof of payment (payment status shown separately). | Inferred (admin copy) |
| DP-07.3 | Refund status | Fully refunded gifts reflect refunded status | Inferred |

## DP-08 Sponsorships (`/portal/sponsorships`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-08.1 | Sponsored children | Public ID, age, city/country, program, dignity-centred story. No private data (legal name, DOB, guardian, exact location). | Inferred (policy) |
| DP-08.2 | Approved updates | Quarterly program updates visible **only after admin approval** | Inferred (admin copy) |

## DP-09 Recurring gifts (`/portal/recurring`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-09.1 | List schedules | Monthly / Quarterly / Annual, amount, fund, next charge date, status | Inferred |
| DP-09.2 | Pause / cancel | "You may pause or cancel a recurring gift at any time through the Donor Portal" | Inferred (policy) |
| DP-09.3 | Failed payment notice | Persistent failures notified; processor retries | Inferred (policy) |

## DP-10 Documents (`/portal/documents`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-10.1 | Receipts & annual summaries | Downloadable acknowledgments / year-end statements | Inferred |
| DP-10.2 | Approved impact reports | Step 10 of the traceability chain: "Approved impact appears in the donor portal" | Inferred |

## DP-11 Support (`/portal/support`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-11.1 | Create ticket | Secure message with priority (Urgent/High/Normal/Low) | Inferred (admin inbox) |
| DP-11.2 | Ticket thread | `/portal/support?ticket=<id>` two-way chat with Admin → Support Inbox | Observed (JS route) |

## DP-12 Account (`/portal/account`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| DP-12.1 | Profile & contact details | Update name, phone, address | Inferred (privacy policy) |
| DP-12.2 | Anonymous recognition preference | Inferred (privacy policy) |  |
| DP-12.3 | Change password | Inferred |  |
| DP-12.4 | Request copy of records | Inferred (privacy policy) |  |

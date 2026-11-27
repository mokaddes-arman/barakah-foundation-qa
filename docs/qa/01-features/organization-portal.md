# Feature List: Recipient Organization Portal

**URL:** https://barakahfoundationusa.com/organization/login (linked from the base-site footer, "Organization Portal")
**Explored:** 2026-11-27, read-only. Sources:
- the public auth pages (`/organization/login`, `/register`, `/forgot-password`, `/reset-password`)
- the org auth JS bundle (field names, max lengths, validation messages)
- HTTP probing of signed-in routes (each returns **307 → `/organization/login`**, which proves the route exists)
- the admin screens that read and write the same records: Recipient Organizations detail, Child profile submissions, Program updates, Distributions, Audit Trail, Overview

**Update 2026-11-27 (later the same day):** the owner designated this site as **staging**. A QA org was registered ("QA Test Organization", `RO-3E03AEEA`, credentials `ORG_*` in `.env`) and approved by admin (TC-OP-04-003). Every signed-in page below was then **observed live** (view only, no submissions yet). The real partner org `RO-480641A1` must still not be used or changed.

Legend for **Source:** `Observed` = seen live · `Observed (JS)` = in the shipped bundle · `Observed (route)` = route exists (307 when logged out) · `Observed (admin)` = seen on the admin side of the same record · `Inferred` = from copy/policy; confirm with an org account.

## Route map
| Route | Logged-out response | Purpose |
|---|---|---|
| `/organization` | 307 → `/organization/login` | Portal home (dashboard once signed in) |
| `/organization/login` | 200 | Sign in |
| `/organization/register` | 200 | Register institution |
| `/organization/forgot-password` | 200 | Request reset link |
| `/organization/reset-password?token=` | 200 | Set new password. Bad or missing token → "Reset link unavailable" |
| `/organization/pending` | 307 | Pending-due-diligence holding page. Once approved it redirects to `/organization`. |
| `/organization/children` | 307 | Child profile submissions |
| `/organization/updates` | 307 | Quarterly program updates |
| `/organization/funds` | 307 | Distributions / confirm funds received |
| `/organization/documents` | 307 | Verification documents & reports |
| `/organization/messages` | 307 | Messages / staff decisions |
| `/organization/profile` | 307 | Organization profile / account |
| Anything else (e.g. `/organization/dashboard`, `/settings`, `/distributions`) | 404 | Not a route |

The redirect does **not** carry a `?next=` return path, unlike the donor portal (`/portal/login?next=…`) and admin (`/admin/login?next=…`).
No `/api/organization/*` endpoints exist (all 404). The portal uses Next.js **server actions** (POST to the page URL) and the shared Better Auth endpoints under `/api/auth/*`.

## OP-01 Register institution (`/organization/register`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| OP-01.1 | 3-step explainer | 1 Register "Create your organization's account." → 2 Due diligence "Barakah compliance reviews your organization." → 3 Portal opens "Approved institutions get full access." | Observed |
| OP-01.2 | Section "Your organization" | Legal name (English)* (`legalNameEnglish`, max 255, hint "As shown on your registration documents."), Registration / ID number (optional, `registrationNumber`, max 128), Country* (`country`), Phone (optional, `tel`, max 64, no format pattern) | Observed |
| OP-01.3 | Section "Your account" | Authorized contact person* (`fullName`, max 255), Email* (max 255), Password* ("At least 12 characters.", **no max length**), Confirm password* | Observed |
| OP-01.4 | Country list | "Choose a country" placeholder. Group **"Where Barakah works"** (Bangladesh, Pakistan, United States), then group **"All countries"** (ISO list) | Observed (JS) |
| OP-01.5 | Consent | Required checkbox `consent`: "I agree to the Terms of Use and Privacy Policy" (links open in a new tab, `noopener noreferrer`) | Observed (JS) |
| OP-01.6 | Validation messages | "Enter the organization's legal name." · "Choose your country." · "Enter the contact person's name." · "Enter the email address." · "Enter a valid email address." (regex `^[^\s@]+@[^\s@]+\.[^\s@]+$`) · "Choose a password." · "Confirm your password." · "The two passwords do not match." · "Please accept the Terms of Use and Privacy Policy." | Observed (JS) |
| OP-01.7 | Submit | **Register organization** → "Registering…" (button disabled while pending) | Observed (JS) |
| OP-01.8 | Outcome | Signed in right away. Org created as **Pending due diligence** with a public ID `RO-xxxxxxxx`. Audit: "Organization registered (pending due diligence)". | Observed (admin) |

## OP-02 Sign in & session (`/organization/login`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| OP-02.1 | Form | Email (`autocomplete=username`), Password (`current-password`), Show/Hide password, "Forgot password?", **Sign in** → "Signing in…" | Observed |
| OP-02.2 | Error | "Invalid email or password." (generic). Field errors "Enter your email address." / "Enter your password." | Observed (JS) |
| OP-02.3 | Copy | "Welcome back. Sign in with your organization's email and password." · "New partner organization? … Register" · "Barakah staff will never ask for your password." | Observed |
| OP-02.4 | Route guard | Every signed-in route → 307 to `/organization/login` (no `next`) | Observed |
| OP-02.5 | Audit | "Organization user signed in" (actor "Organization Portal · <org>") · "Organization sign-in failed" (actor "Organization Portal") | Observed (admin) |
| OP-02.6 | Sign out | Server action `logoutOrganization`, also offered on the error page | Observed (JS) |
| OP-02.7 | Response headers | `Cache-Control: private, no-cache, no-store`, `X-Robots-Tag: noindex, nofollow`, HSTS preload, `X-Frame-Options: SAMEORIGIN`, `nosniff`, CSP **report-only** | Observed |
| OP-02.8 | Indexing | `robots.txt` disallows `/organization`. Meta robots `noindex, nofollow`. Pages carry the generic home description and a home canonical. | Observed |

## OP-03 Password recovery
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| OP-03.1 | Request (`/organization/forgot-password`) | Email ("The email your organization signs in with."), **Email me a reset link** → "Sending…", "Remembered it? Sign in" | Observed |
| OP-03.2 | Reset (`/organization/reset-password?token=…`) | New password, Confirm new password, **Set new password** → "Saving…". Messages: "Choose a new password.", "The two passwords do not match." | Observed (JS) |
| OP-03.3 | Invalid/used/expired token | "Reset link unavailable · Request a new reset link to continue. · This link has already been used or has expired. Request a new one." + **Request a new link** | Observed |
| OP-03.4 | Blocked when switched off | An account switched off by admin can't reset its password | Observed (admin copy) |

## OP-04 Due diligence & organization lifecycle
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| OP-04.1 | Pending gate | After registering, the org lands on `/organization/pending`: "<Org name> · Status: Pending due diligence · Reference RO-xxxxxxxx · Thank you for registering. Barakah Foundation compliance staff will review your organization. The portal opens once the review is complete and your organization is approved." + **Sign out**. In admin the org shows a **"1 waiting"** badge, and the banner "1 organization has sent something waiting for staff" lists it first. | Observed |
| OP-04.2 | Statuses | Pending due diligence · Approved · Enhanced monitoring · Suspended · Closed. **There is no "Rejected".** | Observed (JS, admin) |
| OP-04.3 | Allowed transitions | pending→approved/closed · approved→enhanced monitoring/suspended · enhanced monitoring→approved/suspended · suspended→approved/closed · closed→approved/pending. Each change needs a reason, saved in the audit trail with the admin's name. | Observed (JS, admin) |
| OP-04.4 | Access per status | **Approved and Enhanced monitoring** → full portal. **Suspended** → can only report safeguarding concerns. **Closed** → records kept, can be reopened. **Pending** → limited. | Observed (admin copy) |
| OP-04.5 | Staff-decision notice | Audit "System · Organization emailed about a staff decision" after each status change or submission decision. It was logged while SMTP was offline, so whether delivery actually happened needs verifying. | Observed (admin) |
| OP-04.6 | Account control (admin) | Admin can **Sign out everywhere** or **Switch off account** (signs out everywhere and blocks sign-in and password resets), each with a reason | Observed (admin) |
| OP-04.7 | Zakat eligibility (admin) | "Not Zakat-eligible · Only Zakat-eligible organizations can receive Zakat funds." Mark eligible/not eligible with a reason. | Observed (admin) |

## OP-05 Child profile submissions (`/organization/children`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| OP-05.1 | List | Columns: Public ID, Age, Program, Consent doc, Stage. Empty: "No child profiles submitted yet." Help: "Submitted profiles are reviewed by Barakah before any public or donor-facing version is created." **+ Submit new child profile** reveals the form (**Hide form** collapses it). | Observed |
| OP-05.2 | Private identity | "PRIVATE IDENTITY INFORMATION": Full legal name* (`fullLegalName`, max 255), Date of birth (`dateOfBirth`, date, max = today), Guardian information (`guardianInfo`, max 1000). "Never shown publicly, and not shown again here after you submit." | Observed |
| OP-05.3 | Proposed public profile | Approved identifier (disabled, "assigned by Barakah"), Age* (`age`, number, **min 0 max 25**), City (`city`, max 128), Country* (full list, **no pinned "Where Barakah works" group** unlike register), Program* (`program`: Orphan sponsorship / Education / Healthcare / Food & essentials / Housing & shelter), Brief story* (`story`, max **1500**) | Observed |
| OP-05.4 | Consent | Consent file* (`consent`): "Upload approved consent documentation before submitting a photo or story". PDF, JPG, PNG or WebP, up to 10 MB. | Observed |
| OP-05.5 | Photo (optional) | `photo`: JPG, PNG or WebP, up to 10 MB. "It is shown on the child's profile only after Barakah approves the profile with verified consent. **Location data in the photo is removed.**" | Observed |
| OP-05.6 | Submit | **Submit for review** → reference `SUB-xxxxxxxx`, stage pending. The reviewer Approves (creates `BN-…` / `SP-…`) or Returns it with a reason. | Observed (form + admin) |
| OP-05.7 | Publication | Published on `/sponsor-a-child` and `/sponsor-a-child/SP-…` only after approval with consent verified. The photo at `/sponsor-a-child/SP-…/photo` has EXIF stripped and is publicly cached (5 min, stale up to 24 h). | Observed |
| OP-05.8 | Edit & resubmit returned profile | | Inferred |
| OP-05.9 | Audit | "Organization submitted a child profile" · "Child profile approved (beneficiary created)" | Observed (admin) |

## OP-06 Program updates (`/organization/updates`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| OP-06.1 | Gate | "Updates can be sent once Barakah has approved at least one child profile." Until then there's no update form. | Observed |
| OP-06.2 | Submit update | Per child and quarter (the form isn't visible until a child is approved). Admin list: Child · quarter, Organization, Updated, Status. | Observed (admin) / form Inferred |
| OP-06.3 | Sponsor visibility | "Quarterly updates are reviewed and approved before appearing in the Donor Portal." | Observed |

## OP-07 Fund receipts (`/organization/funds`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| OP-07.1 | Confirm receipt | Section "Confirm receipt". Empty: "No distributions are waiting for confirmation." | Observed |
| OP-07.2 | Confirmed receipts | Columns: Amount, Date received, Purpose, Child / program, Confirmed by. Empty: "No confirmed receipts yet." | Observed |
| OP-07.3 | Balance rule | Recording a distribution reduces the fund balance right away. Confirmation **doesn't change the balance again**. | Observed (admin copy) |
| OP-07.4 | Distribution details | Payment method (Bank transfer / Mobile money / Cheque / Cash). For international transfers (Schedule F): local-currency amount, exchange rate, rate date. | Observed (admin form) |
| OP-07.5 | Zakat restriction | Zakat-fund distributions only to Zakat-eligible orgs | Observed (admin) |

## OP-08 Documents (`/organization/documents`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| OP-08.1 | Upload | "Upload receipts, acknowledgments, expense records, or periodic reports showing how sponsorship funds were used." Document type* (`category`: Receipt / Acknowledgment / Expense record / Periodic report). File* (`file`): PDF, JPG, PNG or WebP, up to 10 MB. **Upload**. Empty: "No documents uploaded yet." | Observed |
| OP-08.2 | Verification documents | On Profile: "Registration certificate, governing documents, references", same file rules. Empty: "No verification documents uploaded yet." | Observed |
| OP-08.3 | Review state | Admin marks a document **Reviewed**. Admin sees kind (Consent, Child Photo, …), date, SUB/SP reference. | Observed (admin) |
| OP-08.4 | Safe delivery | "Files download; they never open in the browser." Admin URLs need an admin session. | Observed (admin) |

## OP-09 Messages (`/organization/messages`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| OP-09.1 | Send a secure message | Category* (`category`: Document request / Fund receipt question / Child profile status / **Safeguarding concern**), Message* (`body`, max **5000**), **Send message**. "Routes to Program / Recipient Support. A safeguarding concern routes straight to Compliance without delay." | Observed |
| OP-09.2 | Your messages | Thread list. Empty: "No messages yet." | Observed |
| OP-09.3 | Suspended org | Only safeguarding-concern reporting is available | Observed (admin copy) |

## OP-10 Institution profile (`/organization/profile`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| OP-10.1 | Read-only identity | Legal name and Registration / ID number are disabled: "Legal name and registration details are changed by Barakah staff. Contact Barakah through Messages if they need correcting." | Observed |
| OP-10.2 | Propose contact changes | Physical address (`physicalAddress`, max 2000), Authorized contact person (`authorizedContactName`, 255), Phone (`authorizedContactPhone`, tel, 64), Email (`authorizedContactEmail`, 255) → **Propose changes**. These are proposals for staff to review, not immediate edits. | Observed |
| OP-10.3 | Due diligence status | Read-only: "This status is set by Barakah Foundation compliance staff and cannot be edited here." | Observed |
| OP-10.4 | Change password | Not on the profile page. The only route is Forgot password. | Observed (absent) |

## OP-11 Portal shell & home
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| OP-11.1 | Navigation | Home (`/organization`), Profile, Children, Updates, Funds, Documents, Messages + **Sign out** | Observed |
| OP-11.2 | Header band | "Barakah · بركة · Partner institution", org name, "Status: <status>". KPI tiles: Children in program, Pending review, Funds received (<year> Q<n>), Last report submitted. Shown on every page. | Observed |
| OP-11.3 | Home | Overview: "A submitted child profile is never published directly. Workflow: you submit → Barakah reviews → Compliance/Sponsorship Coordinator approves → the donor-facing version is published." "Action needed" ("Nothing needs your attention right now."). "Recent fund confirmations". | Observed |
| OP-11.4 | Error boundary | "Something went wrong … try again, go back to the portal home, or sign out and return later." **Try again**, **Portal home**, **Sign out**. Digest only. | Observed (JS) |
| OP-11.5 | Side panel copy (auth pages) | "Serve with care. Report with trust." · "Nothing you submit is published without review." | Observed |

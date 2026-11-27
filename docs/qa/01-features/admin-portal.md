# Feature List — Admin Portal

**URL:** https://barakahfoundationusa.com/admin/login
**Explored:** 2026-11-25. Logged in as Super Admin. 56 admin pages were crawled by following links only. Nothing was saved, created, deleted, or sent.
**Re-checked:** 2026-11-27 (read-only). Recipient org detail, submission review, distributions form and audit events were added to AP-02, AP-05, AP-06 and AP-08.

**Sidebar groups:** Overview · FUNDRAISING (Donors, Donations Ledger, Fund Accounting) · PROGRAMS (Beneficiaries, Sponsorships, Recipient Organizations) · OPERATIONS (Contact, Support Inbox, Audit Trail) · ADMINISTRATION (Users & Roles, Site Content, Custom Code, Email Accounts, Security, Settings) · Visit site
**Header (all pages):** tax-status pill ("501(c)(3) application pending"), Notifications bell, Sign out, MFA nag banner for Super Admin.

## AP-01 Authentication & security
| ID | Feature | Details |
|----|---------|---------|
| AP-01.1 | Login | `/admin/login`: Username + Password, Show/Hide password, "Signing in…" state |
| AP-01.2 | Rate limit | 8 attempts per 15 minutes **per username** |
| AP-01.3 | Route guard | `/admin/*` requires an admin session |
| AP-01.4 | Sign out | Header button. Logged in the Audit Trail. |
| AP-01.5 | MFA (TOTP) | `/admin/security`: "Generate setup key" → add to authenticator app → confirm first code. Self-enrolment only. No org-wide "require MFA" switch. Never shows another admin's key. |
| AP-01.6 | Audit of auth | "Admin signed in / signed out / sign-in failed" entries |

## AP-02 Overview dashboard (`/admin`)
| ID | Feature |
|----|---------|
| AP-02.1 | KPI tiles: Gross gifts this month, Donors (with enhanced impact access count), Recipient organizations (approved / in due diligence), Awaiting attention |
| AP-02.2 | "Gross gifts, last 6 months" chart (UTC months; gross, not fund-credited amount) |
| AP-02.3 | "Awaiting your attention" queue, scoped to the records the role can review |
| AP-02.4 | Notifications panel (`GET /api/admin/notifications`): contact messages + support tickets, links to Contact / Support Inbox. Payload also carries `organizationsWaiting`. Signed out → **401** `{"unread":0,"notifications":[],"organizationsWaiting":0}`. |

## AP-03 Donors (`/admin/donors`)
| ID | Feature |
|----|---------|
| AP-03.1 | Live donor list (same DB as Donor Portal; email & Google sign-ups appear automatically) |
| AP-03.2 | Search by name, email or ID |
| AP-03.3 | Export CSV |
| AP-03.4 | Enhanced impact access flag: auto (child sponsor, Zakat donor, ≥ $1,000 completed in a calendar year) or **admin override** |

## AP-04 Donations Ledger (`/admin/donations`)
| ID | Feature |
|----|---------|
| AP-04.1 | Live gifts list. Payment status and receipt acknowledgment are separate ("a receipt number is not proof of payment"). |
| AP-04.2 | Filters: Search, Fund (All, Zakat flag, Zakat fund, General, Orphan/child, Education, Healthcare, Food, Housing, Elderly), Restricted/Unrestricted. Sort: Newest, Oldest, Amount ↑↓, Status A→Z, Donation ID. **Apply** button. |
| AP-04.3 | **Full refunds**: only confirmed-payment gifts are eligible. A refund updates gift status **and** fund balance. |
| AP-04.4 | **Fund reconciliation** (9 funds): Stored balance, Confirmed credits, Unconfirmed historical, Pending snapshots, Reversed, Discrepancy (stored − confirmed, *not auto-corrected*) |
| AP-04.5 | Ignored terminal events (payment webhook events not applied) |

## AP-05 Fund Accounting (`/admin/funds`)
| ID | Feature |
|----|---------|
| AP-05.1 | Balance cards for 9 funds: Education, Elderly Assistance, Emergency Relief, Food & Essential Needs, General Fund, Healthcare, Housing & Shelter, Orphan & Vulnerable Child Support, Zakat |
| AP-05.2 | Zakat accounting detail: full designated amount credited; processor fees booked to an unrestricted expense account |
| AP-05.3 | Verified fund activity: credits only from payment events, debits only from **confirmed** refunds. Filter by fund + sort. |
| AP-05.4 | **Distributions** (`/admin/funds/distributions`): record a distribution only to **approved** recipient orgs. Form: Recipient organization, Fund (each option shows "<Fund> · $X available"), Amount (USD), Purpose, Issue date, Payment method (Bank transfer / Mobile money / Cheque / Cash), optional **International transfer (Form 990 Schedule F)** block: Local-currency amount, Exchange rate, Rate date. List: ID, Organization, Fund/purpose, Amount, Issued, Receipt (confirmed by org in Organization Portal). **Recording takes the amount out of the fund balance right away; the org's confirmation of receipt does not change the balance again** (copy observed 2026-11-27; replaces the earlier "recording does not change balances" rule). |
| AP-05.5 | **Zakat restriction**: "Zakat funds go only to Zakat-eligible organizations" (eligibility is set per org, AP-08.6). |

## AP-06 Beneficiaries (`/admin/beneficiaries`)
| ID | Feature |
|----|---------|
| AP-06.1 | Beneficiary list (same table as portal sponsorship profiles; non-sponsorship cases too) |
| AP-06.2 | **New beneficiary**. Public: Program*, Country*, City, Age, Public sponsorship ID, Recipient organization, Public story (no address/phone/exact location). Statuses: Eligibility (pending / under review / verified / ineligible), Approval (pending / approved / rejected / returned), Consent (missing / uploaded / verified). Private: legal name, DOB, guardian info, assistance history, supporting documents (kept out of audit text). Internal ID auto-assigned. |
| AP-06.3 | **Child profile submissions** from orgs (`/admin/beneficiaries/submissions`): Reference (SUB-xxxxxxxx), Organization (+ RO-ID), Age·program·country, Updated, Status. Detail page shows the proposed public profile (Child photo with Open full size / Download, Approved identifier, Age, City/country, Program, Brief story), Private identity ("Never shown publicly or in the Donor Portal"; moved to the beneficiary's private identity record on approval) and Consent documentation (file · Reviewed). Nothing is published until approved **with verified consent**. |
| AP-06.3a | **Review actions** (only two): **Approve**: requires the checkbox "I have checked the consent documentation and it is valid for the photo and story.", optional "Public sponsorship ID" (generated if empty, format `SP-` + 8 hex); creates the beneficiary. **Return to the organization**: requires a "Specific reason". There is no Reject. |
| AP-06.4 | **Program updates** (quarterly) from orgs: sponsors see them only after approval |

## AP-07 Sponsorships (`/admin/sponsorships`)
| ID | Feature |
|----|---------|
| AP-07.1 | Sections: "Needs review / incomplete" (pending approval or missing consent first), "Active & awaiting sponsorship" |
| AP-07.2 | **New sponsorship**: Beneficiary* (existing), Sponsor public ID or email, Monthly amount (USD)*, Frequency (one time / monthly / quarterly / annual), Status (awaiting / partially sponsored / sponsored / inactive), Consent, Start date, Stage note. Funds received start at 0. |

## AP-08 Recipient Organizations (`/admin/recipients`)
| ID | Feature |
|----|---------|
| AP-08.1 | Institution list (`recipient_organizations`) |
| AP-08.2 | **Add organization**: Legal name (English)*, Legal name (local), Country*, Former names, Physical address (internal only), Registration/ID number, Governing docs notes (no file upload), Contact name/phone/email, Directors & officers, Program purpose, References. Public org ID assigned. Starts as **pending due diligence**. |
| AP-08.3 | Due diligence → compliance approval. Foreign institutions can't receive a distribution until approved. |
| AP-08.4 | **Due-diligence status lifecycle** (detail `/admin/recipients/<uuid>`): Pending due diligence · Approved · Enhanced monitoring · Suspended · Closed (no "Rejected"). Allowed transitions: pending → approved / closed; approved → enhanced monitoring / suspended; enhanced monitoring → approved / suspended; suspended → approved / closed; closed → approved / pending. "New status" + "Reason" ("Saved in the audit trail with your name") + **Change status**. Approved and enhanced-monitoring orgs can use the Organization Portal; a suspended org can only report safeguarding concerns; closing keeps every record and can be undone. |
| AP-08.5 | **Organization Portal account** card: user name, email, registered date, last sign-in, Active state. Reason field (recorded in audit). **Sign out everywhere**; **Switch off account** (signs it out everywhere and blocks sign-in **and** password resets). Passwords are never shown. |
| AP-08.6 | **Zakat eligibility**: "Not Zakat-eligible · Only Zakat-eligible organizations can receive Zakat funds." **Mark Zakat-eligible** / **Mark not Zakat-eligible** with a reason (audited). |
| AP-08.7 | **Documents** uploaded by the org in the Organization Portal (verification documents and reports): filename, kind (e.g. Consent, Child Photo), date, SUB-/SP- reference, review state (Reviewed). "Files download; they never open in the browser." URL `/admin/recipients/<uuid>/documents/<uuid>` (307 to admin login when signed out). |
| AP-08.8 | **Edit institution profile**: same fields as AP-08.2. Registration / ID number: "Organizations cannot change it themselves." Banking instructions, sanctions screening and due-diligence status are not edited here. Contact details and notes are audited by field name only. |
| AP-08.9 | **Audit events** for org activity: "Organization registered (pending due diligence)", "Organization user signed in", "Organization sign-in failed", "Organization submitted a child profile", "Child profile approved (beneficiary created)", "Due-diligence status: <old> → <new>", "System · Organization emailed about a staff decision". |

## AP-09 Contact (`/admin/contact`)
| ID | Feature |
|----|---------|
| AP-09.1 | Public contact form submissions. Open a name to see message + website AI chat history. |
| AP-09.2 | **Delete** conversation (permanent) |

## AP-10 Support Inbox (`/admin/inbox`)
| ID | Feature |
|----|---------|
| AP-10.1 | Donor Portal tickets. Filter tabs: All, Urgent, High, Normal, Low (`?priority=`). |
| AP-10.2 | Open a ticket → chat with the donor |

## AP-11 Reporting (`/admin/reports`)
| ID | Feature |
|----|---------|
| AP-11.1 | Filter preview: date range, country, program, donation type, Zakat only, restricted fund, donor, beneficiary, campaign |
| AP-11.2 | **"Generate report (soon)"**: generation and download are not implemented yet |

## AP-12 Audit Trail (`/admin/audit`)
| ID | Feature |
|----|---------|
| AP-12.1 | Immutable log: Timestamp, User, Action, Record (e.g. admin sign-in/out, org sign-in failed) |

## AP-13 Users & Roles (`/admin/users`)
| ID | Feature |
|----|---------|
| AP-13.1 | Roles table: Role, Users, Areas, Type (System), Status. 8 system roles (see matrix below). |
| AP-13.2 | **Create role**: Name*, Description, 14 area checkboxes |
| AP-13.3 | **Edit role**: Save role, **Reset to default**. Changing a role updates everyone assigned. Super Administrator is locked to full access. |
| AP-13.4 | Team list: search (name/username/email), status filter (Active/Inactive), "View users" per role |
| AP-13.5 | **Invite team member**: Full name*, Username*, Email*, Role*, *extra* areas on top of the role, Password*. An invite email is sent (needs SMTP). |
| AP-13.6 | **Edit team member**: profile, role, optional new password, Status Active/Inactive, **Delete = soft delete** (cannot sign in, row kept) |

### Role → area matrix (system defaults as listed)
| Area | Board/Auditor | Compliance | Content Mgr | Donor Support | Finance | Recipient/Program Mgr | Sponsorship Coord. | Super Admin |
|---|---|---|---|---|---|---|---|---|
| Overview | ✔ | ✔ | | ✔ | ✔ | ✔ | ✔ | ✔ |
| Donors | | | | ✔ | ✔ | | | ✔ |
| Donations ledger | | | | ✔ | ✔ | | | ✔ |
| Fund accounting | ✔ | | | | ✔ | | | ✔ |
| Beneficiaries | | ✔ | | | | ✔ | ✔ | ✔ |
| Sponsorships | | | | | | | ✔ | ✔ |
| Recipient organizations | | ✔ | | | | ✔ | | ✔ |
| Contact | | ✔ | | ✔ | ✔ | ✔ | ✔ | ✔ |
| Support inbox | | ✔ | | ✔ | ✔ | ✔ | ✔ | ✔ |
| Reporting | ✔ | ✔ | | | ✔ | | | ✔ |
| Audit trail | ✔ | ✔ | | | ✔ | | | ✔ |
| Site content | | | ✔ | | | | | ✔ |
| Custom code | | | ✔ | | | | | ✔ |
| Settings | | | | | | | | ✔ |

## AP-14 Site Content (`/admin/content`)
| ID | Feature |
|----|---------|
| AP-14.1 | Page table (12 pages): Page, Path, Status, Menu, Edited, Actions (View / Edit / Delete) |
| AP-14.2 | Drag-to-reorder the header menu. Menu ON/OFF toggle. Only Published + Menu-ON pages appear in the header. |
| AP-14.3 | **SEO editor** per page: Index status (Published/Draft), SEO title (counter /60), Meta description (counter /160), Google preview, Open Graph preview (auto). Page body is *not* editable here. |
| AP-14.4 | Delete page |

## AP-15 Custom Code (`/admin/custom-code`)
| ID | Feature |
|----|---------|
| AP-15.1 | Snippet list with counters (All / Header / Body / Footer / Active) and filter tabs |
| AP-15.2 | **Add snippet**: Label, Destination (Header in `<head>` / Body after `<body>` / Footer before `</body>`), Code*. Saved as serial #N (load order). Applies on next public page load. |

## AP-16 Email Accounts (`/admin/email-accounts`)
| ID | Feature |
|----|---------|
| AP-16.1 | Mailbox list (All / Noreply / Support / Custom) with counts. "EMAIL DELIVERY OFFLINE" banner when none enabled. |
| AP-16.2 | Add/Edit: Display name*, Purpose (Noreply – Users & Roles / Support – public / Custom), Enabled, SMTP host, Port, SSL/TLS, Username, Password, From name, From email (locked per purpose) |
| AP-16.3 | Enable / Delete / **Send test** to an address |
| AP-16.4 | Current state: noreply@ and support@ on smtp.hostinger.com:587, **both Disabled, no password** |

## AP-17 Settings (`/admin/settings`)
| ID | Feature |
|----|---------|
| AP-17.1 | **Organization**: Legal name*, Address (blank → not shown publicly), Tax-exempt status* (application pending / approved), which updates the disclosure on site, checkout, receipts and portal |
| AP-17.2 | **Email templates**: Shared brand & footer (Brand line, Footer tagline, No-reply notice), Admin invite, Admin role updated, SMTP test email |
| AP-17.3 | **Security**: link to MFA page |
| AP-17.4 | **Payments**: Stripe status read from server env. Currently **test mode** (`sk_test_`, webhook secret ready). Live charges off. No card data stored. |

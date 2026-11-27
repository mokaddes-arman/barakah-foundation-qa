# Feature List — Base (Public) Site

**URL:** https://barakahfoundationusa.com
**Explored:** 2026-11-25 (headless Chromium, read-only; no forms submitted)
**Stack:** Next.js (App Router) · better-auth style session (`/api/auth/get-session`) · Stripe Checkout (test/sandbox mode) · Cloudflare

Legend — **Source:** `Observed` = seen on the live site · `Inferred` = implied by copy/JS/admin screens, must be confirmed during testing.

## BS-01 Global layout & navigation
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| BS-01.1 | Header menu | Home, About, Zakat, Sponsor a Child, Transparency, Reports (Financial Reports), Contact. Order and visibility are controlled from Admin → Site Content (menu ON/OFF, drag-reorder). | Observed |
| BS-01.2 | Header CTAs | Donate, Donor Portal | Observed |
| BS-01.3 | Footer | "Join Us in Making a Difference" + columns EXPLORE / ACCOUNTABILITY / POLICIES, links to all 9 policy pages and the Organization portal | Observed |
| BS-01.4 | Skip to content | "Skip to content" link + `<main>` landmark (stated in Accessibility draft) | Observed |
| BS-01.5 | Mobile menu | Hamburger toggle, closes on `Escape` and returns focus (from JS) | Inferred |
| BS-01.6 | Tax-status banner/disclosure | 501(c)(3) "application pending" disclosure text driven by Admin → Settings → Organization tax status | Observed |

## BS-02 Home page (`/`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| BS-02.1 | Hero | Headline + CTAs: **Donate Now**, **Give Zakat**, **Sponsor a Child** | Observed |
| BS-02.2 | Impact counters | "% of Zakat to eligible recipients", "Countries served", "Charitable funds tracked separately". Rendered as **0** in headless capture, which is probably a count-up animation. Verify the final values. | Observed |
| BS-02.3 | Program cards | Orphaned & Vulnerable Children, Families in Need, Elderly People, Healthcare, Food & Shelter, Education, Elderly Care, Food & Relief | Observed |
| BS-02.4 | Values section | Simple & Purposeful Giving, Responsible Stewardship, Transparency & Accountability, Dignity & Compassion, Faithful to the Purpose of Giving | Observed |

## BS-03 Informational pages
| ID | Page | Key content | Source |
|----|------|-------------|--------|
| BS-03.1 | About (`/about`) | Mission, Vision, Values (Compassion, Amanah, Transparency, Accountability, Opportunity, Faith-Inspired Service) | Observed |
| BS-03.2 | Zakat (`/zakat`) | Zakat fund separation, "How $100 of Zakat is recorded" table (gross $100, processor fee $3.20 recorded separately, subsidy $3.20, credited $100), eligibility, **Give Zakat Now** → `/donate?cause=zakat` | Observed |
| BS-03.3 | Sponsor a Child (`/sponsor-a-child`) | Program copy, **Sponsorship Profiles** grid (approved, not-fully-sponsored profiles only, public IDs only), empty state + **Support the Program** → `/donate?cause=orphan` | Observed |
| BS-03.4 | Transparency (`/transparency`) | Donation classification (6 types), distribution controls, governance, restricted gifts, 10-step fund-to-beneficiary traceability | Observed |
| BS-03.5 | Financial Reports (`/financial-reports`) | Annual Report, IRS Form 990, Audited statements, Impact report. All show "Not yet available". Program reporting metrics list. | Observed |

## BS-04 Contact (`/contact`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| BS-04.1 | Contact info | Website and info@ email. (2026-11-27: the placeholder telephone `855-555-1212` and the "mailing address will be published" line were removed.) | Observed |
| BS-04.2 | Contact form | Full Name*, Email*, Category (General Inquiry, Donation Question, Zakat Question, Sponsorship Question, Assistance Application, Volunteer Inquiry, Corporate Giving, Media Inquiry), Message*, **Send Message** | Observed |
| BS-04.3 | Spam honeypot | Hidden "Company website" field | Observed (field present) |
| BS-04.4 | Admin hand-off | Submissions appear in Admin → Contact. Contact mail needs SMTP, which is currently offline. | Observed |

## BS-05 Donation checkout (`/donate`)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| BS-05.1 | Cause selection | 9 radio options: General Fund, Zakat, Orphan & Vulnerable Child Support, Elderly Assistance, Education, Healthcare, Food & Essential Needs, Housing & Shelter, Emergency Relief | Observed |
| BS-05.2 | Deep-link preselect | `?cause=zakat`, `?cause=orphan` preselect the designation | Observed |
| BS-05.3 | Frequency | One-Time, Monthly, Quarterly, Annual | Observed |
| BS-05.4 | Amount | Presets $25/$50/$100 (default)/$500/$1000 + **Other** numeric input | Observed |
| BS-05.5 | Donor details | Full Name*, Email Address*, Telephone, Mailing Address, In Honor Of, In Memory Of, Anonymous checkbox, Comments | Observed |
| BS-05.6 | Gift summary | Live "Your Gift" panel: Designation, Frequency, Total | Observed |
| BS-05.7 | Payment | **Pay with Stripe** → Stripe Checkout (test mode, "You're testing in a sandbox"). Card data never touches site servers. | Observed |
| BS-05.8 | Recurring billing | Monthly/Quarterly/Annual create Stripe subscriptions (test) | Inferred |
| BS-05.9 | Post-payment | Success/cancel return pages, ledger entry via Stripe webhook, receipt email (blocked while SMTP offline), fund credit | Inferred |
| BS-05.10 | Legal disclosure | 501(c)(3)-pending deductibility disclaimer | Observed |
| BS-05.11 | Zakat fee rule | 100% of designated Zakat credited to the Zakat fund; processor fee recorded against an unrestricted expense account | Observed (copy + admin) |

## BS-06 Policies (`/policies/*`)
| ID | Page | Status | Managed in Admin Site Content? |
|----|------|--------|-------------------------------|
| BS-06.1 | Privacy Policy | Published | Yes |
| BS-06.2 | Terms of Use | Published | Yes |
| BS-06.3 | Donation Policy | Published | Yes |
| BS-06.4 | Recurring & Refund Policy | Published | Yes |
| BS-06.5 | Child Safeguarding Policy | Published | Yes |
| BS-06.6 | Conflict of Interest | "Foundation review note" (was "Draft for foundation review") | **No** |
| BS-06.7 | International Charitable Activities | Draft | **No** |
| BS-06.8 | Donor Privacy | Draft | **No** |
| BS-06.9 | Accessibility | Draft | **No** |

## BS-07 Barakah Assistant (AI chat widget)
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| BS-07.1 | Chat launcher | "Open Barakah Assistant chat" button on every public page | Observed |
| BS-07.2 | Conversation | `POST /api/chat`, thread polling `GET /api/chat/thread?messageId=`, welcome message | Observed (JS) |
| BS-07.3 | Persistence | Chat thread kept in browser storage key `barakah-site-chat-v1` | Observed (JS) |
| BS-07.4 | Admin visibility | Chat history shown with Contact entries in Admin → Contact | Observed (admin copy) |

## BS-08 SEO & site-wide injection
| ID | Feature | Details | Source |
|----|---------|---------|--------|
| BS-08.1 | Per-page SEO | `<title>`, meta description, Open Graph auto-derived from Admin SEO settings | Observed |
| BS-08.2 | Index status | Published/Draft per page from admin | Observed |
| BS-08.3 | Custom code | Admin snippets injected into head / body-start / body-end in serial order | Observed (admin) |

## Recipient Organization Portal (`/organization/*`), moved
Linked from the base-site footer (BS-01.3). Its features (OP-01 … OP-11), route map and lifecycle now have their own file: **[organization-portal.md](organization-portal.md)** (explored 2026-11-27).

# Coverage Gap Analysis (2026-11-27)

The QA lead asked for a review of every test case file against these categories: positive, negative, functional, API, edge, integration without DB access, security, accessibility and responsive. This page records what was missing on 2026-11-27, what was added, and what is still open.

## 1. Before → after

| File | Before: cases / P1 | After: cases / P1 | Added | Accessibility | Responsive | API | Edge | Performance |
|---|---|---|---|---|---|---|---|---|
| [base-site.md](04-test-cases/base-site.md) | 151 / 59 | **221 / 72** | +70 | 6 → 22 | 5 → 13 | 0 → 11 | 0 → 9 | 0 → 7 |
| [donor-portal.md](04-test-cases/donor-portal.md) | 136 / 62 | **191 / 72** | +55 | 2 → 21 | 0 → 9 | 0 → 10 | 0 → 10 | 0 |
| [admin-portal.md](04-test-cases/admin-portal.md) | 198 / 94 | **289 / 119** | +91 | 0 → 21 | 0 → 8 | 0 → 7 | 0 → 10 | 0 → 2 |
| [organization-portal.md](04-test-cases/organization-portal.md) | 45 / 31 | **231 / 95** | +186 | 0 → 20 | 0 → 10 | 0 → 20 | 0 → 26 | 0 |
| **Total** | **530 / 246** | **932 / 358** | **+402** | 8 → 84 | 5 → 40 | 0 → 48 | 0 → 55 | 0 → 9 |

Counts were recomputed from the table rows by script, not copied from the summary tables. Security cases went from 97 to 178. API-style abuse is also covered by many cases typed `Security`.

## 2. What was missing, by category

| Category | Gap found (before) | What was added |
|---|---|---|
| **Positive / functional** | The org portal had no signed-in page coverage beyond 3 "inferred" modules. Recipient-org admin features (status lifecycle, account switch-off, Zakat eligibility, documents) weren't documented at all. | OP-04…OP-11 (lifecycle, submissions, updates, funds, documents, messages, profile, shell). New AP-08.4–AP-08.8 admin features and cases. |
| **Negative** | Few negative cases in the org portal (4). No coverage of used, expired or bogus reset tokens for orgs. No error-boundary tests. | Bogus/missing token (observed live), suspended/closed org attempts, error boundary, unknown routes, malformed payloads. |
| **Validation** | The register consent checkbox, exact messages and field max lengths weren't tested. | Exact messages from the bundle. Max lengths 255/128/64. Consent required. Phone format decision. |
| **API** | **No `API` test type existed anywhere.** Nothing exercised server actions or `/api/*` directly, so server-side enforcement of UI rules (password ≥ 12, consent, status transitions, ownership) was untested. | `API` type in every file. Replayed and tampered server actions (mass assignment, forged org/child/distribution ids, disallowed transitions, admin actions with non-admin sessions). Better Auth sign-up/sign-in/session endpoints. `/api/chat`, `/api/stripe/webhook` signature, `/api/portal/support/*`, `/api/admin/notifications`. 405/401 behaviour (observed). |
| **Edge** | **No `Edge` type.** Boundaries were limited to password length and donation amount. No concurrency, timing, Unicode-at-scale or state-change-mid-flow cases. | Long and 72-byte passwords, email normalisation, double submit, two admins / two tabs, status changed while the org is mid-form, session expiry mid-form, DST/calendar-year boundaries, $0.49/$0.50, large and fractional amounts, duplicate SP-IDs. |
| **Integration without DB** | Chains relied on admin screens but never named the oracle. No Stripe Dashboard, webhook-log, email-header or CDN-header checks. Nothing verified that audit entries match actions 1:1. | "Integration without DB access" approach in the test plan. OP-15 chains. Audit-trail-as-oracle cases. Stripe Dashboard and webhook-log cross-checks. SPF/DKIM/DMARC. `cf-cache-status`. The audit "emailed" vs real delivery case (O14). |
| **Security** | Org: no file-upload security, no cookie-flag, CSRF, clickjacking or cross-portal session cases. Platform: the CSP being report-only wasn't noticed. No CSV formula-injection case. No child-photo caching/EXIF safeguarding case. | Upload content-type, SVG/HTML, EICAR, filename attacks, download-only headers. IDOR on every org object. Cross-portal identity collisions. CSRF on server actions. CSP finding (O11). EXIF/GPS strip and cache-after-withdrawal (O15). CSV injection. MFA brute force/replay. |
| **Accessibility** | Only 8 cases, almost all on the public site. **Org 0, Admin 0, Donor 2.** | WCAG 2.2 AA sub-sections in every file: keyboard, focus visible/not obscured, labels + autocomplete, error identification and announcement, status messages, contrast, reflow/zoom, text spacing, target size, drag alternative (Site Content), timeouts, tables, screen-reader smoke, automated scans. |
| **Responsive** | Only 5 cases, all on the public site. **Org 0, Admin 0, Donor 0.** | Responsive sub-sections in every file: 320–1920 px breakpoints, orientation, on-screen keyboards, tables in containers, mobile nav, uploads from a phone camera (HEIC), real-device smoke. |
| **Performance** | None. | Core Web Vitals budgets for key public pages and portal logins. Large-data admin lists. |

## 3. Corrections to existing cases (behaviour changed or was wrong)

| Case / doc | Was | Now |
|---|---|---|
| TC-AP-05-008, AP-05.4, UF-16, NOTES §5 | Recording a distribution doesn't change the fund balance | Recording **reduces** the balance right away. The org's confirmation doesn't change it again. |
| TC-OP-04-003 (old) | "Rejected org" | No Rejected status exists. Replaced by the 5-status lifecycle (pending / approved / enhanced monitoring / suspended / closed) with allowed transitions. |
| TC-AP-06-012/013, UF-17 | Approve/reject submission, status fields set by the reviewer | Two actions only: **Approve** (consent checkbox, optional SP-ID, generated if empty) or **Return to the organization** with a specific reason |
| TC-OP-01-001/002 | No consent checkbox. Generic messages. | Consent checkbox required. Exact messages from the bundle. |
| TC-OP-02-002 | "Generic error" | Exact text "Invalid email or password." |
| TC-AP-05-011 | Confirmation completes the trace | Also asserts that the balance doesn't move on confirmation |
| 01-features/admin-portal.md | AP-08 had 3 sub-features | AP-02.4 (notifications API), AP-05.4/05.5 (distribution fields, Zakat-eligible rule), AP-06.3a (Approve/Return), AP-08.4–AP-08.9 (lifecycle, portal account, Zakat eligibility, documents, profile edit, org audit events) |


## 4. Still not coverable (and why)

| Area | Blocker | Action |
|---|---|---|
| Signed-in org pages (OP-05…OP-11) | **Resolved 2026-11-27:** QA org RO-3E03AEEA registered and approved, and every page observed. What's left needs data (submissions, distributions, messages) and a second org (B) for isolation tests. | Create QA Org B, then run OP-05…OP-09 write cases. |
| Signed-in donor pages | No verified donor test account. SMTP offline. | Enable SMTP or seed a verified donor on staging. |
| Every email-dependent case | SMTP offline (O1) | Enable SMTP on staging (Mailtrap) |
| Lockout, rate limiting, concurrency, file uploads | The domain is now designated staging. A dedicated QA admin (`QA_ADMIN_*`) exists. | Run with QA accounts only, never the shared Super Admin or real partner/donor. |
| Performance at volume | Needs seeded data | Seed 10k gifts / audit rows on staging |

## 5. New findings from this review

See NOTES.md §8: **O11** CSP report-only · **O12** org redirect drops `next` · **O13** distribution balance rule changed · **O14** "emailed" audit entry while SMTP is offline · **O15** child photo caching and indexing · **O16** org pages use the generic meta/canonical.

# QA Documentation: Barakah Foundation USA

| # | Document | Contents |
|---|----------|----------|
| 1 | [01-features/base-site.md](01-features/base-site.md) | Public site features BS-01…BS-08 |
| 1 | [01-features/donor-portal.md](01-features/donor-portal.md) | Donor portal features DP-01…DP-12 |
| 1 | [01-features/admin-portal.md](01-features/admin-portal.md) | Admin features AP-01…AP-17 + role/area matrix |
| 1 | [01-features/organization-portal.md](01-features/organization-portal.md) | Organization portal OP-01…OP-11, route map, lifecycle |
| 2 | [02-user-flows.md](02-user-flows.md) | 24 user flows (UF-01…UF-24) with Mermaid diagrams |
| 3 | [03-user-stories.md](03-user-stories.md) | 54 user stories with acceptance criteria |
| 4 | [04-test-cases/](04-test-cases/) | 991 module-wise test cases (see below; 19 added from the external audit report on 2026-12-26) |
| 5 | [05-test-plan.md](05-test-plan.md) | Scope, approach, environments, entry/exit criteria, risks, schedule |
| 6 | [06-coverage-gap-analysis.md](06-coverage-gap-analysis.md) | Coverage review by test type (2026-11-27): gaps, additions, corrections |
| 7 | [07-daily-security-checklist.md](07-daily-security-checklist.md) | Daily manual rate-limit & lockout checklist (QA accounts only) + daily log |
| 8 | [08-csp-recommendation.md](08-csp-recommendation.md) | CSP evidence and rollout recommendation for developers (O11, 2026-12-07) |
| 9 | [09-stripe-manual-tests.md](09-stripe-manual-tests.md) | **Stripe is live since 2026-12-26**: manual checklist of the 88 payment cases, live-testing rules, first live session plan |
| — | [../../automation/](../../automation/README.md) | Playwright + POM automated suite (915 tests: 484 daily, 422 weekly, 9 security; covers 939 of 972 documented cases, 96.6%): dashboard, xlsx report, bug report per run |
| — | [../../NOTES.md](../../NOTES.md) | Living project notes & findings log |

## Test case summary
| File | Cases | P1 |
|------|------:|---:|
| [base-site.md](04-test-cases/base-site.md) | 234 | 78 |
| [donor-portal.md](04-test-cases/donor-portal.md) | 215 | 79 |
| [admin-portal.md](04-test-cases/admin-portal.md) | 309 | 131 |
| [organization-portal.md](04-test-cases/organization-portal.md) | 233 | 95 |
| **Total** | **991** | **383** |

**Traceability:** Feature ID (`BS/DP/AP/OP-xx`) → Story (`US-*`) → Test case (`TC-*`, *Feature* column).
**Type column:** Functional · Negative · Validation · Edge · Security · API · Integration · Audit · UI · Accessibility · Responsive · SEO · Performance
**Env column:** `Any` = read-only and safe on production · `Staging` = writes data, sends email or locks accounts.

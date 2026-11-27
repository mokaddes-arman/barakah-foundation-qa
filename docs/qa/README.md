# QA Documentation: Barakah Foundation USA

| # | Document | Contents |
|---|----------|----------|
| 1 | [01-features/base-site.md](01-features/base-site.md) | Public site features BS-01…BS-08 |
| 1 | [01-features/donor-portal.md](01-features/donor-portal.md) | Donor portal features DP-01…DP-12 |
| 1 | [01-features/admin-portal.md](01-features/admin-portal.md) | Admin features AP-01…AP-17 + role/area matrix |
| 1 | [01-features/organization-portal.md](01-features/organization-portal.md) | Organization portal OP-01…OP-11, route map, lifecycle |
| 2 | [02-user-flows.md](02-user-flows.md) | 24 user flows (UF-01…UF-24) with Mermaid diagrams |
| 3 | [03-user-stories.md](03-user-stories.md) | 54 user stories with acceptance criteria |
| 4 | [04-test-cases/](04-test-cases/) | 932 module-wise test cases (see below) |
| 5 | [05-test-plan.md](05-test-plan.md) | Scope, approach, environments, entry/exit criteria, risks, schedule |
| 6 | [06-coverage-gap-analysis.md](06-coverage-gap-analysis.md) | Coverage review by test type (2026-11-27): gaps, additions, corrections |
| 7 | [07-daily-security-checklist.md](07-daily-security-checklist.md) | Daily manual rate-limit & lockout checklist (QA accounts only) + daily log |
| — | [../../automation/](../../automation/README.md) | Playwright + POM automated suite (219 tests): dashboard, xlsx report, bug report per run |
| — | [../../NOTES.md](../../NOTES.md) | Living project notes & findings log |

## Test case summary
| File | Cases | P1 |
|------|------:|---:|
| [base-site.md](04-test-cases/base-site.md) | 221 | 72 |
| [donor-portal.md](04-test-cases/donor-portal.md) | 191 | 72 |
| [admin-portal.md](04-test-cases/admin-portal.md) | 289 | 119 |
| [organization-portal.md](04-test-cases/organization-portal.md) | 231 | 95 |
| **Total** | **932** | **358** |

**Traceability:** Feature ID (`BS/DP/AP/OP-xx`) → Story (`US-*`) → Test case (`TC-*`, *Feature* column).
**Type column:** Functional · Negative · Validation · Edge · Security · API · Integration · Audit · UI · Accessibility · Responsive · SEO · Performance
**Env column:** `Any` = read-only and safe on production · `Staging` = writes data, sends email or locks accounts.

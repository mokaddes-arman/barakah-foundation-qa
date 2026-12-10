/**
 * QA float (owner decision 2026-12-07): sandbox QA gifts that global teardown does NOT refund, per fund (USD).
 * - Education pays the weekly $0.01 QA distribution to QA Org A (tests/weekly/distributions.spec.ts), ~200 runs.
 * - Zakat keeps a balance so the "Zakat to a non-eligible org" probes are refused for eligibility, not for balance.
 * Distributions cannot be deleted, so this money is spent for good; refunding it as well would push the fund below 0.
 */
export const QA_FLOAT: Record<string, number> = { Education: 2, Zakat: 1 };

/** The only organization the automation ever distributes to. Never the real partner RO-480641A1. */
export const DISTRIBUTION_ORG = 'QA Test Organization (RO-3E03AEEA)';
export const DISTRIBUTION_AMOUNT = '0.01';

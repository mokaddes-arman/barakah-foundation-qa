import { env } from '../config/env';
/**
 * QA float (owner decision 2026-12-07): sandbox QA gifts that global teardown does NOT refund, per fund (USD).
 * - Education pays the weekly $0.01 QA distribution to QA Org A (tests/weekly/distributions.spec.ts) and, since
 *   2026-12-11, one $0.01 to the weekly "QA Reg" org before it is suspended (TC-AP-05-024, registration-lifecycle):
 *   $0.02 a week, ~100 runs.
 * - Zakat keeps a balance so the "Zakat to a non-eligible org" probes are refused for eligibility, not for balance.
 * Distributions cannot be deleted, so this money is spent for good; refunding it as well would push the fund below 0.
 */
export const QA_FLOAT: Record<string, number> = { Education: 2, Zakat: 1 };

/** The only organization the automation ever distributes to. Never the real partner RO-480641A1. */
/** QA Org A's reference (RO-3E03AEEA until the 2026-12-26 database reset). ORG_REF in .env overrides it. */
export const ORG_A_REF = env.opt('ORG_REF') || 'RO-B7AC73A0';
export const DISTRIBUTION_ORG = `QA Test Organization (${ORG_A_REF})`;
export const DISTRIBUTION_AMOUNT = '0.01';

/**
 * Admin roles seeded by scripts/seed-test-data.cjs and what each one should see (TC-AP-18-001…007).
 * Sidebars are the documented role areas. Every role also gets Security (MFA for its own account).
 * Reporting is in no sidebar since 2026-11-30 (finding O21, confirmed a defect by the owner 2026-12-07: it should be
 * there for Board, Compliance, Finance and Super Admin). It is left out here so the role tests stay about the other
 * areas; TC-AP-11-001/002 fail on it instead.
 */
export interface AdminRole {
  tc: string;
  envKey: string;          // .env key holding the username; password is QA_ROLE_PASSWORD
  role: string;            // role label in Users & Roles
  home: string;            // where the role lands, and where blocked URLs send it
  sidebar: string[];       // exact sidebar labels, in order
  docBlocked: string[];    // URLs the test case names explicitly
}

export const ROLES: AdminRole[] = [
  {
    tc: 'TC-AP-18-001', envKey: 'QA_ROLE_BOARD_USER', role: 'Board / Auditor', home: '/admin',
    sidebar: ['Overview', 'Fund Accounting', 'Audit Trail', 'Security'],
    docBlocked: ['/admin/donors', '/admin/donations', '/admin/beneficiaries', '/admin/users', '/admin/settings'],
  },
  {
    tc: 'TC-AP-18-002', envKey: 'QA_ROLE_COMPLIANCE_USER', role: 'Compliance', home: '/admin',
    sidebar: ['Overview', 'Beneficiaries', 'Recipient Organizations', 'Contact', 'Support Inbox', 'Audit Trail', 'Security'],
    docBlocked: ['/admin/donations', '/admin/funds', '/admin/content', '/admin/users'],
  },
  {
    tc: 'TC-AP-18-003', envKey: 'QA_ROLE_CONTENT_USER', role: 'Content Manager', home: '/admin/content',
    sidebar: ['Site Content', 'Custom Code', 'Security'],
    docBlocked: ['/admin', '/admin/donors', '/admin/funds', '/admin/settings'],
  },
  {
    tc: 'TC-AP-18-004', envKey: 'QA_ROLE_SUPPORT_USER', role: 'Donor Support', home: '/admin',
    sidebar: ['Overview', 'Donors', 'Donations Ledger', 'Contact', 'Support Inbox', 'Security'],
    docBlocked: ['/admin/funds', '/admin/beneficiaries', '/admin/audit', '/admin/custom-code'],
  },
  {
    tc: 'TC-AP-18-005', envKey: 'QA_ROLE_FINANCE_USER', role: 'Finance', home: '/admin',
    sidebar: ['Overview', 'Donors', 'Donations Ledger', 'Fund Accounting', 'Contact', 'Support Inbox', 'Audit Trail', 'Security'],
    docBlocked: ['/admin/beneficiaries', '/admin/sponsorships', '/admin/users', '/admin/custom-code'],
  },
  {
    tc: 'TC-AP-18-006', envKey: 'QA_ROLE_PROGRAM_USER', role: 'Recipient / Program Manager', home: '/admin',
    sidebar: ['Overview', 'Beneficiaries', 'Recipient Organizations', 'Contact', 'Support Inbox', 'Security'],
    docBlocked: ['/admin/donations', '/admin/sponsorships', '/admin/funds/distributions', '/admin/audit'],
  },
  {
    tc: 'TC-AP-18-007', envKey: 'QA_ROLE_SPONSORSHIP_USER', role: 'Sponsorship Coordinator', home: '/admin',
    sidebar: ['Overview', 'Beneficiaries', 'Sponsorships', 'Contact', 'Support Inbox', 'Security'],
    docBlocked: ['/admin/recipients', '/admin/donations', '/admin/reports', '/admin/users'],
  },
];

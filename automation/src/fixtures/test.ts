import { test as base, expect } from '@playwright/test';
import { ContactPage, DonatePage, HomePage, SponsorPage } from '../pages/public/PublicPages';
import { DonorForgotPasswordPage, DonorLoginPage, DonorRegisterPage } from '../pages/donor/DonorPages';
import {
  OrgChildrenPage, OrgDocumentsPage, OrgForgotPasswordPage, OrgFundsPage, OrgLoginPage, OrgMessagesPage,
  OrgPortalPage, OrgProfilePage, OrgRegisterPage, OrgResetPasswordPage, OrgUpdatesPage,
} from '../pages/org/OrgPages';
import { AdminLoginPage, AdminPage, AuditTrailPage, DistributionsPage, RecipientsPage, SecurityPage } from '../pages/admin/AdminPages';

type Pages = {
  home: HomePage; donate: DonatePage; contact: ContactPage; sponsor: SponsorPage;
  donorLogin: DonorLoginPage; donorRegister: DonorRegisterPage; donorForgot: DonorForgotPasswordPage;
  orgLogin: OrgLoginPage; orgRegister: OrgRegisterPage; orgForgot: OrgForgotPasswordPage; orgReset: OrgResetPasswordPage;
  orgHome: OrgPortalPage; orgChildren: OrgChildrenPage; orgUpdates: OrgUpdatesPage; orgFunds: OrgFundsPage;
  orgDocuments: OrgDocumentsPage; orgMessages: OrgMessagesPage; orgProfile: OrgProfilePage;
  adminLogin: AdminLoginPage; admin: AdminPage; recipients: RecipientsPage; distributions: DistributionsPage;
  audit: AuditTrailPage; security: SecurityPage;
};

/** Page-object fixtures: each test asks only for the pages it uses. */
export const test = base.extend<Pages>({
  home: async ({ page }, use) => use(new HomePage(page)),
  donate: async ({ page }, use) => use(new DonatePage(page)),
  contact: async ({ page }, use) => use(new ContactPage(page)),
  sponsor: async ({ page }, use) => use(new SponsorPage(page)),
  donorLogin: async ({ page }, use) => use(new DonorLoginPage(page)),
  donorRegister: async ({ page }, use) => use(new DonorRegisterPage(page)),
  donorForgot: async ({ page }, use) => use(new DonorForgotPasswordPage(page)),
  orgLogin: async ({ page }, use) => use(new OrgLoginPage(page)),
  orgRegister: async ({ page }, use) => use(new OrgRegisterPage(page)),
  orgForgot: async ({ page }, use) => use(new OrgForgotPasswordPage(page)),
  orgReset: async ({ page }, use) => use(new OrgResetPasswordPage(page)),
  orgHome: async ({ page }, use) => use(new OrgPortalPage(page)),
  orgChildren: async ({ page }, use) => use(new OrgChildrenPage(page)),
  orgUpdates: async ({ page }, use) => use(new OrgUpdatesPage(page)),
  orgFunds: async ({ page }, use) => use(new OrgFundsPage(page)),
  orgDocuments: async ({ page }, use) => use(new OrgDocumentsPage(page)),
  orgMessages: async ({ page }, use) => use(new OrgMessagesPage(page)),
  orgProfile: async ({ page }, use) => use(new OrgProfilePage(page)),
  adminLogin: async ({ page }, use) => use(new AdminLoginPage(page)),
  admin: async ({ page }, use) => use(new AdminPage(page)),
  recipients: async ({ page }, use) => use(new RecipientsPage(page)),
  distributions: async ({ page }, use) => use(new DistributionsPage(page)),
  audit: async ({ page }, use) => use(new AuditTrailPage(page)),
  security: async ({ page }, use) => use(new SecurityPage(page)),
});

/** Use inside a describe block to run logged out in an authenticated project. */
export const LOGGED_OUT = { storageState: { cookies: [], origins: [] } };

export { expect };
export { tc } from '../utils/catalog';

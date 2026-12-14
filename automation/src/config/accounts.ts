import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { ROOT } from './paths';
import { env } from './env';

/**
 * Extra QA accounts the suite creates for itself, so cases that need a specific data state (an empty organization, a second
 * verified donor) never have to skip. Nothing here is stored in .env or in a GitHub secret: the address and password of
 * every account are DERIVED, so each CI job and each local run computes the same values and the accounts created by
 * one run are found again by the next.
 *   address  = <QA_ACCOUNT_BASE local part>+<tag>@<domain>      (default base: the owner's QA Gmail, owner decision 2026-12-14)
 *   password = "Qa-" + HMAC-SHA256(seed, tag) (alphanumeric, 18 chars) + "#7"
 * seed = QA_ACCOUNT_SEED if set, else ADMIN_PASSWORD (already a secret). Passwords are never printed: secretValues() in env.ts
 * scrubs every *PASSWORD value, and these are registered through `derivedSecrets()` below.
 */
const BASE = env.opt('QA_ACCOUNT_BASE') || 'mokaddes.arman.2111@gmail.com';
const [LOCAL, DOMAIN] = BASE.split('@');

export type AccountKind = 'donor' | 'org';
export interface QaAccount {
  tag: string; kind: AccountKind; email: string; password: string; name: string;
  /** Organizations only: the legal name used at registration (unique per account). */
  legalName?: string; registrationNumber?: string;
  /** Why the account exists (shown in the new-account record and the approval reason). */
  purpose?: string;
  /** Saved sign-in state (Playwright storageState). */
  state: string;
}

const seed = () => env.opt('QA_ACCOUNT_SEED') || env.get('ADMIN_PASSWORD');
/** Derived password: "Qa-" + HMAC letters/digits + "#7"; 23 characters, or exactly `bytes` ASCII characters when given (boundary accounts). */
const passwordFor = (tag: string, bytes?: number) => {
  let core = '';
  for (let i = 0; core.length < (bytes ? bytes - 5 : 18); i++) {
    core += crypto.createHmac('sha256', seed()).update(i ? `qa-account:${tag}:${i}` : `qa-account:${tag}`).digest('base64').replace(/[^A-Za-z0-9]/g, '');
  }
  return 'Qa-' + core.slice(0, bytes ? bytes - 5 : 18) + '#7';
};
/** Repository-secret names of an account (store-account-secrets.cjs writes them; a stored value wins over the derived one). */
export const secretNames = (tag: string) => { const k = `QA_${tag.replace(/^qa-/i, '').toUpperCase().replace(/[^A-Z0-9]/g, '_')}`; return { email: `${k}_EMAIL`, password: `${k}_PASSWORD` }; };

const DEFS: Array<{ tag: string; kind: AccountKind; name: string; legalName?: string; reg?: string; pwBytes?: number; purpose?: string }> = [
  // Fresh organizations: approved, with NO children, receipts, messages or documents (empty-state cases).
  { tag: 'qa-fresh-org-1', kind: 'org', name: 'QA Fresh Org 1 Contact', legalName: 'QA Fresh Organization 1', reg: 'QA-REG-F001' },
  { tag: 'qa-fresh-org-2', kind: 'org', name: 'QA Fresh Org 2 Contact', legalName: 'QA Fresh Organization 2', reg: 'QA-REG-F002' },
  // Upper password boundary (TC-OP-01-023, every run): registered once with a password of exactly 72 bytes, the documented maximum.
  { tag: 'qa-pw72-org', kind: 'org', name: 'QA Password Boundary Contact', legalName: 'QA Password Boundary Organization', reg: 'QA-REG-P072', pwBytes: 72,
    purpose: 'approved organization whose password is exactly 72 bytes (TC-OP-01-023)' },
  // Verified donors beyond DONOR_EMAIL (second-donor / isolation cases).
  { tag: 'qa-donor-b', kind: 'donor', name: 'QA Donor B' },
  { tag: 'qa-donor-c', kind: 'donor', name: 'QA Donor C' },
];

export const QA_ACCOUNTS: Record<string, QaAccount> = Object.fromEntries(DEFS.map(d => [d.tag, {
  tag: d.tag, kind: d.kind, name: d.name, legalName: d.legalName, registrationNumber: d.reg,
  purpose: d.purpose || (d.kind === 'org' ? 'approved organization with an empty data state (empty-state cases)' : 'second verified donor'),
  get email() { return env.opt(secretNames(d.tag).email) || `${LOCAL}+${d.tag}@${DOMAIN}`; },
  get password() { return (!d.pwBytes && env.opt(secretNames(d.tag).password)) || passwordFor(d.tag, d.pwBytes); },
  state: path.join(ROOT, '.auth', `${d.tag}.json`),
} as QaAccount]));

export const account = (tag: string): QaAccount => {
  const a = QA_ACCOUNTS[tag];
  if (!a) throw new Error(`Unknown QA account "${tag}"`);
  return a;
};
/**
 * A brand-new account for one purpose (a case that must not share a session or credentials with any other job), e.g.
 * adHocAccount('ye2026') or adHocAccount(`sessions-${stamp}`). Same derivation as the fixed accounts: address
 * <base>+<tag>@<domain>, derived password, so every CI job computes the same values and nothing is stored in a secret.
 * It is created on first use by ensureVerifiedDonor() / registerUnverifiedDonor() (src/support/donor-accounts.ts).
 */
export function adHocAccount(tag: string, kind: AccountKind = 'donor', name?: string): QaAccount {
  const t = tag.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (!t) throw new Error('adHocAccount needs a tag');
  return {
    tag: t, kind, name: name || `QA ${t}`,
    get email() { return env.opt(secretNames(t).email) || `${LOCAL}+${t}@${DOMAIN}`; },
    get password() { return env.opt(secretNames(t).password) || passwordFor(t); },
    state: path.join(ROOT, '.auth', `${t}.json`),
  } as QaAccount;
}
/** adHocAccount with the run's stamp in the tag (QA_ACCOUNT_RUN set by CI, else QA_RUN_ID digits, "local" off CI): a new account for every run, so reruns and parallel jobs never share it. */
export const runAccount = (prefix: string, kind: AccountKind = 'donor'): QaAccount =>
  adHocAccount(`${prefix}-${(process.env.QA_ACCOUNT_RUN || process.env.QA_RUN_ID || 'local').replace(/\D/g, '').slice(0, 12) || 'local'}`, kind);
export const accountsOf = (kind: AccountKind) => Object.values(QA_ACCOUNTS).filter(a => a.kind === kind);

/** Passwords of the derived accounts, for the report scrubber. */
export function derivedSecrets(): string[] {
  try { return Object.values(QA_ACCOUNTS).map(a => a.password); } catch { return []; }
}

/**
 * Why an account could not be provisioned in this run (written by tests/setup/provision.setup.ts next to its saved state), or null.
 * Provisioning never fails the `provision` project (that would block every project depending on it, run 49191559214); a case
 * that needs the account calls `failIf(accountProblem(a), ...)` instead, so only that case fails, with the reason.
 */
export function accountProblem(a: QaAccount): string | null {
  const f = `${a.state}.error`;
  return fs.existsSync(f) ? `Blocked: provision of QA account ${a.tag} failed: ${fs.readFileSync(f, 'utf8').slice(0, 300)}` : null;
}

import fs from 'fs';
import path from 'path';

/**
 * Loads ../.env (format `KEY:value`, one per line). Values are never logged.
 * Real environment variables win over the file, so CI can inject secrets.
 */
const ENV_FILE = process.env.QA_ENV_FILE || path.resolve(__dirname, '../../../.env');

function load(): Record<string, string> {
  const out: Record<string, string> = {};
  if (fs.existsSync(ENV_FILE)) {
    for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
      const i = line.indexOf(':');
      if (i > 0 && !line.trim().startsWith('#')) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
  }
  for (const k of Object.keys(out)) if (process.env[k]) out[k] = process.env[k] as string;
  return out;
}

const raw = load();

function req(key: string): string {
  const v = process.env[key] || raw[key];
  if (!v) throw new Error(`Missing ${key} in .env (see automation/README.md)`);
  return v;
}

export const env = {
  get BASE_URL() { return (process.env.BASE_URL || raw.BASE_URL || 'https://barakahfoundationusa.com').replace(/\/$/, ''); },
  get ADMIN_USER() { return req('ADMIN_USER'); },
  get ADMIN_PASSWORD() { return req('ADMIN_PASSWORD'); },
  get QA_ADMIN_USER() { return req('QA_ADMIN_USER'); },
  get ORG_EMAIL() { return req('ORG_EMAIL'); },
  get ORG_PASSWORD() { return req('ORG_PASSWORD'); },
  get ORG_LEGAL_NAME() { return req('ORG_LEGAL_NAME'); },
  get DONOR_EMAIL() { return req('DONOR_EMAIL'); },
  /** Seeded role users (scripts/seed-test-data.cjs) share one password. */
  get QA_ROLE_PASSWORD() { return req('QA_ROLE_PASSWORD'); },
  /** Any required key by name, e.g. env.get('QA_ROLE_BOARD_USER'). */
  get(key: string): string { return req(key); },
  /** Optional key: undefined when absent (e.g. STRIPE_SECRET_KEY). */
  opt(key: string): string | undefined { return process.env[key] || raw[key] || undefined; },
};

/** Values that must never appear in reports (used by the reporter to scrub text). */
export function secretValues(): string[] {
  const keys = new Set([...Object.keys(raw), ...Object.keys(process.env)].filter(k => /PASSWORD$|SECRET|_KEY$|TOKEN$|^CARD_(NUMBER|CVV)$/.test(k)));
  const found = [...keys].map(k => process.env[k] || raw[k]).filter((v): v is string => !!v && v.length >= 4);
  // Derived QA account passwords (src/config/accounts.ts) are not in .env, so add them here (lazy require: accounts.ts imports env).
  try { found.push(...(require('./accounts') as typeof import('./accounts')).derivedSecrets()); } catch { /* no seed available */ }
  return found;
}

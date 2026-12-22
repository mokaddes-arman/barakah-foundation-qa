import { request as pwRequest, expect, type Browser } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { env } from '../config/env';
import type { QaAccount } from '../config/accounts';
import { extractLink, hasMailbox, waitForMail } from '../utils/mail';
import { recordNewAccount } from './new-accounts';

/**
 * Creates donor accounts on demand for cases that need their own account (no shared session, no shared credentials, no
 * waiting for another job): the address is a +alias of the QA Gmail (QA_ACCOUNT_BASE) and the verification mail is read over
 * IMAP with GMAIL_APP_PASSWORD, which CI writes into .env. Idempotent: an account that already signs in is reused.
 * Never prints addresses or passwords.
 */
const H = { 'content-type': 'application/json', origin: env.BASE_URL };

/** 200 = signed in, 403 = registered but unverified, 401 = does not exist (or wrong password). */
export async function donorSignIn(a: QaAccount): Promise<{ status: number; cookies: string[] }> {
  const api = await pwRequest.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } });
  try {
    const r = await api.post('/api/auth/sign-in/email', { headers: H, data: JSON.stringify({ email: a.email, password: a.password }), failOnStatusCode: false, maxRedirects: 0 });
    const cookies = r.headersArray().filter(h => h.name.toLowerCase() === 'set-cookie' && /session_token=[^;]+/.test(h.value)).map(h => h.value.split(';')[0]);
    return { status: r.status(), cookies };
  } finally { await api.dispose(); }
}

/** Sign-up through the API (the same call the form makes). Returns the HTTP status. */
export async function signUpDonor(a: QaAccount): Promise<number> {
  const api = await pwRequest.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } });
  try {
    const up = await api.post('/api/auth/sign-up/email', { headers: H, failOnStatusCode: false, maxRedirects: 0,
      // termsAccepted: the site refuses a sign-up without it since Dec 2026 (400 TERMS_NOT_ACCEPTED); same body as the register form.
      data: JSON.stringify({ name: a.name, email: a.email, password: a.password, confirmPassword: a.password, callbackURL: '/portal?verified=1', termsAccepted: true }) });
    return up.status();
  } finally { await api.dispose(); }
}

/** Registers a donor and leaves it UNVERIFIED (its mail is never opened). For "registered but not verified" cases. */
export async function registerUnverifiedDonor(a: QaAccount): Promise<void> {
  const r = await donorSignIn(a);
  if (r.status === 403) return; // already registered, unverified
  expect(r.status, `${a.tag} does not exist yet (sign-in ${r.status})`).toBe(401);
  const status = await signUpDonor(a);
  expect([200, 201], `sign-up of ${a.tag} (status ${status})`).toContain(status);
  recordNewAccount(a, 'registered and left unverified on purpose (TC-DP-02-001)');
  // No extra API sign-in here to confirm the 403: the case's own UI sign-in proves it, and every extra call counts toward the
  // app's per-IP throttle ("Too many requests", seen on this case 2026-12-14).
}

async function resendVerification(a: QaAccount) {
  const api = await pwRequest.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } });
  try { await api.post('/api/auth/send-verification-email', { headers: H, failOnStatusCode: false, data: JSON.stringify({ email: a.email, callbackURL: '/portal' }) }); }
  finally { await api.dispose(); }
}

async function openLink(browser: Browser, link: string) {
  const ctx = await browser.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } }) /* never inherit the project's saved session */;
  try { const page = await ctx.newPage(); await page.goto(link); await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined); } finally { await ctx.close(); }
}

/** Registers (if needed), verifies over IMAP, signs in and saves the browser state at `a.state`. */
export async function ensureVerifiedDonor(browser: Browser, a: QaAccount): Promise<void> {
  let r = await donorSignIn(a);
  if (r.status !== 200) {
    expect(hasMailbox(), 'the QA mailbox (GMAIL_APP_PASSWORD) is needed to verify new donor accounts').toBe(true);
    const since = new Date();
    if (r.status === 401) {
      const status = await signUpDonor(a);
      expect([200, 201], `sign-up of ${a.tag} (status ${status})`).toContain(status);
      recordNewAccount(a, 'verified donor created for this case');
    } else if (r.status === 403) {
      await resendVerification(a);
    }
    // Site mail can take several minutes (run 49191559214: qa-donor-c's mail came after the 240 s wait, so provisioning failed and
    // blocked the whole donor-portal project). Wait, then resend once and wait again before giving up.
    const mail = await waitForMail({ to: a.email, since, subject: /verif|confirm/i, timeoutMs: 240_000 }).catch(async () => {
      if ((await donorSignIn(a)).status === 200) return null; // verified meanwhile (another job opened an earlier link)
      const again = new Date();
      await resendVerification(a);
      return waitForMail({ to: a.email, since: again, subject: /verif|confirm/i, timeoutMs: 300_000 });
    });
    if (mail) await openLink(browser, extractLink(mail, /verify|token/i));
    r = await donorSignIn(a);
  }
  expect(r.status, `${a.tag} signs in (verified)`).toBe(200);
  const ctx = await browser.newContext({ baseURL: env.BASE_URL, storageState: { cookies: [], origins: [] } }) /* never inherit the project's saved session */;
  await ctx.addCookies(r.cookies.map(c => { const [name, ...v] = c.split('='); return { name, value: v.join('='), url: env.BASE_URL }; }));
  fs.mkdirSync(path.dirname(a.state), { recursive: true });
  await ctx.storageState({ path: a.state });
  await ctx.close();
}

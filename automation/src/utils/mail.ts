import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { env } from '../config/env';

/**
 * Read-only access to the QA Gmail inbox that every QA +alias delivers to (owner decision 2026-12-09).
 * Credentials: GMAIL_APP_PASSWORD (may be quoted / contain spaces) and the base address of DONOR_EMAIL (or QA_IMAP_USER).
 * Barakah mail mostly lands in [Gmail]/Spam (NOTES O59): Spam, All Mail (INBOX + archive) and Trash are searched.
 * Nothing is moved, flagged or deleted. Never log credentials, the base address or raw bodies with tokens.
 */
export interface Mail {
  box: string; uid: number; subject: string; from: string; to: string[]; date: Date;
  html: string; text: string; headers: Record<string, string>;
}

function creds(): { user: string; pass: string } | null {
  const pass = (env.opt('QA_IMAP_PASSWORD') || env.opt('GMAIL_APP_PASSWORD') || '').trim().replace(/^["']|["']$/g, '').replace(/\s+/g, '');
  const base = env.opt('QA_IMAP_USER') || env.opt('QA_ACCOUNT_BASE') || 'mokaddes.arman.2111@gmail.com';
  if (!pass || !base) return null;
  return { user: base.replace(/^["']|["']$/g, '').replace(/\+[^@]*@/, '@'), pass };
}
export const hasMailbox = (): boolean => creds() !== null;

// All Mail holds INBOX and archived mail; Spam and Trash are separate (the owner sometimes trashes QA mail by hand).
const BOXES = ['[Gmail]/Spam', '[Gmail]/All Mail', '[Gmail]/Trash'];

/** All mails to exactly `to` (a full +alias address, case-insensitive) sent at or after `since`. Newest last. */
export async function searchMail(o: { to: string; since: Date; subject?: RegExp }): Promise<Mail[]> {
  const c = creds();
  if (!c) throw new Error('No QA mailbox configured (GMAIL_APP_PASSWORD)');
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: c, logger: false });
  const out: Mail[] = [];
  const want = o.to.toLowerCase();
  await client.connect();
  try {
    for (const box of BOXES) {
      const lock = await client.getMailboxLock(box, { readOnly: true });
      try {
        // IMAP SINCE has day granularity: widen by a day, then filter by the parsed Date header.
        const day = new Date(o.since.getTime() - 86_400_000);
        const uids = (await client.search({ since: day, to: o.to }, { uid: true })) || [];
        for (const uid of uids) {
          const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
          if (!msg || !msg.source) continue;
          const p = await simpleParser(msg.source);
          const toList = ([] as Array<{ value: Array<{ address?: string }> }>).concat((p.to as never) || [])
            .flatMap(a => a.value.map(v => (v.address || '').toLowerCase()));
          if (!toList.includes(want)) continue;
          const date = p.date || new Date(0);
          if (date.getTime() < o.since.getTime() - 60_000) continue; // allow 1 min clock skew
          const subject = p.subject || '';
          if (o.subject && !o.subject.test(subject)) continue;
          const headers: Record<string, string> = {};
          for (const [k, v] of p.headers) headers[k.toLowerCase()] = typeof v === 'string' ? v : JSON.stringify(v);
          for (const line of p.headerLines) if (/^(authentication-results|received-spf|list-unsubscribe|dkim-signature)$/i.test(line.key)) headers[line.key.toLowerCase()] = line.line.replace(/^[^:]+:\s*/, '').replace(/\r?\n\s+/g, ' ');
          out.push({ box, uid, subject, from: p.from?.text || '', to: toList, date, html: typeof p.html === 'string' ? p.html : '', text: p.text || '', headers });
        }
      } finally { lock.release(); }
    }
  } finally { await client.logout().catch(() => undefined); }
  return out.sort((a, b) => a.date.getTime() - b.date.getTime());
}

/** Polls until a matching mail arrives (newest match). `after` skips mails already seen (same box+uid). */
export async function waitForMail(o: { to: string; since: Date; subject?: RegExp; timeoutMs?: number; pollMs?: number; after?: Mail[] }): Promise<Mail> {
  const end = Date.now() + (o.timeoutMs ?? 180_000);
  const seen = new Set((o.after || []).map(m => `${m.box}:${m.uid}`));
  for (;;) {
    const found = (await searchMail(o)).filter(m => !seen.has(`${m.box}:${m.uid}`));
    if (found.length) return found[found.length - 1];
    if (Date.now() > end) throw new Error(`No mail to ${maskAddress(o.to)}${o.subject ? ` matching ${o.subject}` : ''} within ${Math.round((o.timeoutMs ?? 180_000) / 1000)} s`);
    await new Promise(r => setTimeout(r, o.pollMs ?? 6000));
  }
}

/** First link (href or bare URL) in the mail matching `re`, HTML entities decoded. */
export function extractLink(mail: Mail, re: RegExp): string {
  const hrefs = [...mail.html.matchAll(/href="([^"]+)"/g)].map(m => m[1]);
  const bare = [...(mail.text + ' ' + mail.html).matchAll(/https?:\/\/[^\s"'<>)]+/g)].map(m => m[0]);
  const link = [...hrefs, ...bare].map(u => u.replace(/&amp;/g, '&')).find(u => re.test(u));
  if (!link) throw new Error(`No link matching ${re} in "${mail.subject}"`);
  return link;
}

/** SPF / DKIM / DMARC verdicts from Gmail's Authentication-Results header. */
export function authResults(mail: Mail): { spf: string; dkim: string; dmarc: string; raw: string } {
  const raw = mail.headers['authentication-results'] || '';
  const v = (k: string) => raw.match(new RegExp(`\\b${k}=(\\w+)`))?.[1] || 'none';
  return { spf: v('spf'), dkim: v('dkim'), dmarc: v('dmarc'), raw };
}

/** For evidence: hides token-like query values and long path segments. */
export function maskUrl(u: string): string {
  return u.replace(/([?&](?:token|code|t|key|callbackURL)=)[^&#]+/gi, '$1<masked>').replace(/\/([A-Za-z0-9_-]{24,})/g, '/<masked>');
}
/** For evidence: keeps only the +tag of an address. */
export function maskAddress(a: string): string { return a.replace(/^[^+@]*(\+[^@]*)?@.*$/, (_, tag) => `${tag || ''}@<qa-inbox>`); }

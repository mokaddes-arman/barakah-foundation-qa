import crypto from 'crypto';

/** RFC 4648 base32 → bytes (spaces, dashes and padding ignored). */
export function base32Decode(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = input.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0; let value = 0; const out: number[] = [];
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) throw new Error(`not base32: ${ch}`);
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}

/**
 * Codes follow the SITE's clock, not this PC's: on 2026-12-18 the QA PC was 40 s slow, so valid codes were refused.
 * Call syncSiteClock() once before computing codes; without it the local clock is used.
 */
let clockOffset = 0;
export const siteNow = () => Date.now() + clockOffset;
export async function syncSiteClock(baseUrl: string): Promise<number> {
  const before = Date.now();
  const date = (await fetch(baseUrl, { method: 'HEAD' }).catch(() => undefined))?.headers.get('date');
  // The header has whole seconds: add half a second, and take the middle of the round trip.
  if (date) clockOffset = Date.parse(date) + 500 - (before + Date.now()) / 2;
  return Math.round(clockOffset / 1000);
}

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s), as authenticator apps compute it. */
export function totp(secret: string, at = siteNow(), step = 30, digits = 6): string {
  const counter = Math.floor(at / 1000 / step);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buf.writeUInt32BE(counter % 2 ** 32, 4);
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, '0');
}

/** Seconds left in the current 30 s window. */
export const totpSecondsLeft = (step = 30) => step - (Math.floor(siteNow() / 1000) % step);

/** A 6-digit code that is NOT valid for the window before, now or after (servers usually allow ±1 step). */
export function wrongTotp(secret: string): string {
  const valid = new Set([-1, 0, 1].map(d => totp(secret, siteNow() + d * 30_000)));
  for (let i = 0; ; i++) { const c = String((123456 + i * 7919) % 1_000_000).padStart(6, '0'); if (!valid.has(c)) return c; }
}

/**
 * Creates the QA test data the suite needs, on the designated staging site. Idempotent: re-running skips what exists.
 *   node scripts/seed-test-data.cjs
 * Creates: one admin user per non-super role, QA Org B (registered + approved), a labelled QA child profile for QA org A
 * (submitted + approved, kept public by owner decision 2026-11-27). New credentials are written to ../.env, never printed.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { chromium } = require('@playwright/test');

const ENV_FILE = path.resolve(__dirname, '../../.env');
const B = process.env.BASE_URL || 'https://barakahfoundationusa.com';
const read = () => Object.fromEntries(fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/).filter(l => l.includes(':'))
  .map(l => { const i = l.indexOf(':'); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));
function ensure(key, value) {
  const env = read();
  if (env[key]) return env[key];
  fs.appendFileSync(ENV_FILE, (fs.readFileSync(ENV_FILE, 'utf8').endsWith('\n') ? '' : '\n') + `${key}:${value}\n`);
  return value;
}
const strongPassword = () => 'Qa-' + crypto.randomBytes(12).toString('base64').replace(/[^A-Za-z0-9]/g, '') + '#7';
const log = (...a) => console.log('•', ...a);
/** RFC 6238 TOTP (SHA-1, 6 digits, 30 s) from a base32 setup key; same as src/utils/totp.ts. */
function totp(secret, at = Date.now()) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, value = 0; const key = [];
  for (const ch of secret.toUpperCase().replace(/[\s=-]/g, '')) { value = (value << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { key.push((value >>> (bits - 8)) & 0xff); bits -= 8; } }
  const c = Math.floor(at / 30000); const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(c / 2 ** 32), 0); buf.writeUInt32BE(c % 2 ** 32, 4);
  const h = crypto.createHmac('sha1', Buffer.from(key)).update(buf).digest(); const o = h[h.length - 1] & 0xf;
  return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}

const ROLES = [
  ['BOARD', 'qa_board', 'Board / Auditor'],
  ['COMPLIANCE', 'qa_compliance', 'Compliance'],
  ['CONTENT', 'qa_content', 'Content Manager'],
  ['SUPPORT', 'qa_support', 'Donor Support'],
  ['FINANCE', 'qa_finance', 'Finance'],
  ['PROGRAM', 'qa_program', 'Recipient / Program Manager'],
  ['SPONSORSHIP', 'qa_sponsorship', 'Sponsorship Coordinator'],
];

(async () => {
  const env0 = read();
  const mailBase = (env0.ORG_EMAIL || '').replace(/\+[^@]*@/, '+@'); // e.g. name+@gmail.com
  const alias = tag => mailBase.replace('+@', `+${tag}@`);
  if (!mailBase.includes('+@')) throw new Error('ORG_EMAIL must be a plus-address (name+org@domain) so QA aliases can be derived');

  // ---------- credentials first (so nothing is created without being saved) ----------
  const rolePassword = ensure('QA_ROLE_PASSWORD', strongPassword());
  for (const [k, user] of ROLES) { ensure(`QA_ROLE_${k}_USER`, user); }
  ensure('QA_ADMIN2_USER', 'qa_board');
  ensure('QA_ADMIN2_PASSWORD', rolePassword);
  const orgB = {
    email: ensure('ORG_B_EMAIL', alias('orgb')),
    password: ensure('ORG_B_PASSWORD', strongPassword()),
    legal: ensure('ORG_B_LEGAL_NAME', 'QA Test Organization B'),
    contact: ensure('ORG_B_CONTACT_NAME', 'QA Org B Contact'),
  };
  const env = read();

  const browser = await chromium.launch();
  const admin = await (await browser.newContext()).newPage();
  await admin.goto(B + '/admin/login', { waitUntil: 'networkidle' });
  await admin.fill('input[name=username]', env.ADMIN_USER);
  await admin.fill('input[name=password]', env.ADMIN_PASSWORD);
  await admin.click('button[type=submit]');
  // MFA-aware (NOTES O2): answer the "Check your authenticator" step with ADMIN_TOTP_SECRET when it appears.
  const code = admin.locator('main input[autocomplete="one-time-code"], main input[name*="code" i], main input[name*="totp" i], main input[inputmode="numeric"]').first();
  const signedIn = () => admin.waitForURL(u => !/\/admin\/(login|mfa)/.test(new URL(u).pathname), { timeout: 30000 });
  if (await Promise.race([signedIn().then(() => 'admin'), code.waitFor({ timeout: 30000 }).then(() => 'mfa')]) === 'mfa' || await code.isVisible().catch(() => false)) {
    if (!env.ADMIN_TOTP_SECRET) throw new Error('ADMIN_USER asks for an MFA code: add ADMIN_TOTP_SECRET to .env');
    if (30 - (Math.floor(Date.now() / 1000) % 30) < 8) await admin.waitForTimeout(9000);
    await code.fill(totp(env.ADMIN_TOTP_SECRET));
    await code.press('Enter');
    await signedIn();
  }
  log('admin signed in');

  // ---------- 1. role users ----------
  await admin.goto(B + '/admin/users', { waitUntil: 'networkidle' });
  for (const [, user, role] of ROLES) {
    await admin.goto(B + '/admin/users', { waitUntil: 'networkidle' });
    if ((await admin.locator('main').innerText()).includes(user)) { log(`role user ${user} exists`); continue; }
    await admin.goto(B + '/admin/users/new', { waitUntil: 'networkidle' });
    await admin.fill('input[name=fullName]', `QA ${role}`);
    await admin.fill('input[name=username]', user);
    await admin.fill('input[name=email]', alias(`qa-${user.replace('qa_', '')}`));
    await admin.selectOption('select[name=roleId]', { label: role });
    await admin.fill('input[name=password]', rolePassword);
    await admin.getByRole('button', { name: 'Create user' }).click();
    await admin.waitForLoadState('networkidle'); await admin.waitForTimeout(1500);
    const errors = (await admin.locator('main [role=alert], main .text-destructive').allInnerTexts()).join(' ').trim();
    log(`role user ${user} (${role}): ${errors ? 'ERROR ' + errors : 'created'} → ${admin.url().replace(B, '')}`);
  }

  // ---------- 2. QA Org B ----------
  await admin.goto(B + '/admin/recipients', { waitUntil: 'networkidle' });
  if ((await admin.locator('main').innerText()).includes(orgB.legal)) {
    log('QA Org B exists');
  } else {
    const ctx = await browser.newContext(); const p = await ctx.newPage();
    await p.goto(B + '/organization/register', { waitUntil: 'networkidle' });
    await p.fill('input[name=legalNameEnglish]', orgB.legal);
    await p.fill('input[name=registrationNumber]', 'QA-REG-0002');
    await p.selectOption('select[name=country]', { label: 'Bangladesh' });
    await p.fill('input[name=fullName]', orgB.contact);
    await p.fill('input[name=email]', orgB.email);
    await p.fill('input[name=password]', orgB.password);
    await p.fill('input[name=confirmPassword]', orgB.password);
    await p.check('input[name=consent]');
    await p.click('main form button[type=submit]');
    await p.waitForURL(/\/organization\/pending/, { timeout: 30000 });
    log('QA Org B registered:', (await p.locator('main').innerText()).match(/RO-[0-9A-F]{8}/)?.[0]);
    await ctx.close();
  }
  await admin.goto(B + '/admin/recipients', { waitUntil: 'networkidle' });
  const rowB = admin.locator('main tr', { hasText: orgB.legal }).first();
  if ((await rowB.innerText()).includes('Approved')) {
    log('QA Org B already approved');
  } else {
    // Open the detail URL and confirm on the list row: "Approved" is also a dropdown option, so the detail text proved nothing (2026-12-26).
    await admin.goto(B + await rowB.locator('a[href^="/admin/recipients/"]').first().getAttribute('href'), { waitUntil: 'networkidle' });
    const form = admin.locator('main form', { has: admin.getByRole('button', { name: 'Change status' }) });
    await form.locator('select[name=toStatus]').selectOption({ label: 'Approved' });
    await form.locator('textarea[name=reason]').fill('QA: approve QA Org B for automated isolation tests');
    await form.getByRole('button', { name: 'Change status' }).click();
    await admin.waitForLoadState('networkidle'); await admin.waitForTimeout(2500);
    await admin.goto(B + '/admin/recipients', { waitUntil: 'networkidle' });
    const after = await admin.locator('main tr', { hasText: orgB.legal }).first().innerText();
    if (!/\bApproved\b/.test(after)) throw new Error('QA Org B is not Approved after the status change');
    log('QA Org B approved');
  }

  // ---------- 3. Labelled QA child for QA org A (kept public by owner decision) ----------
  const listQaSubs = async () => {
    await admin.goto(B + '/admin/beneficiaries/submissions', { waitUntil: 'networkidle' });
    const rows = admin.locator('main tbody tr', { hasText: env.ORG_LEGAL_NAME }).filter({ hasNotText: orgB.legal });
    const out = [];
    for (let i = 0; i < await rows.count(); i++) {
      const t = (await rows.nth(i).innerText()).replace(/\s+/g, ' ');
      out.push({ sub: t.match(/SUB-[0-9A-F]{8}/)?.[0], approved: /\bApproved\b/.test(t), href: await rows.nth(i).locator('a').first().getAttribute('href') });
    }
    return out;
  };
  let subs = await listQaSubs();
  // Two submissions: the oldest becomes the public labelled QA child, the other stays pending for return/resubmit tests.
  for (let n = subs.length; n < 2; n++) {
    const consentPdf = path.join(__dirname, '..', '.auth', 'qa-test-consent.pdf');
    fs.mkdirSync(path.dirname(consentPdf), { recursive: true });
    fs.writeFileSync(consentPdf, minimalPdf('QA TEST CONSENT DOCUMENT - not a real child - automated testing only'));
    const ctx = await browser.newContext(); const p = await ctx.newPage();
    await p.goto(B + '/organization/login', { waitUntil: 'networkidle' });
    await p.fill('input[name=email]', env.ORG_EMAIL); await p.fill('input[name=password]', env.ORG_PASSWORD);
    await Promise.all([p.waitForURL(u => !u.toString().includes('/login'), { timeout: 30000 }), p.click('main form button[type=submit]')]);
    await p.goto(B + '/organization/children', { waitUntil: 'networkidle' });
    await p.getByRole('button', { name: /submit new child profile/i }).click();
    await p.fill('[name=fullLegalName]', 'QA Test Child (not a real person)');
    await p.fill('[name=guardianInfo]', 'QA test data, not a real guardian');
    await p.fill('[name=age]', '10');
    await p.fill('[name=city]', 'QA Test City');
    await p.selectOption('[name=country]', { label: 'Bangladesh' });
    await p.selectOption('[name=program]', { label: 'Education' });
    await p.fill('[name=story]', 'QA TEST PROFILE. This is not a real child. It exists only so Barakah Foundation can run automated quality checks of the website. Please do not sponsor.');
    await p.setInputFiles('[name=consent]', consentPdf);
    const subsBefore = new Set(((await p.locator('main').innerText()).match(/SUB-[0-9A-F]{8}/g) || []));
    await p.getByRole('button', { name: /submit for review/i }).click();
    // wait until a NEW submission number shows (the upload + submit finished); an earlier one may already be listed
    await p.waitForFunction(before => ((document.querySelector('main')?.innerText || '').match(/SUB-[0-9A-F]{8}/g) || []).some(x => !before.includes(x)), [...subsBefore], { timeout: 60000 });
    await ctx.close();
    subs = await listQaSubs();
  }
  log('QA org A submissions:', subs.map(s => `${s.sub}${s.approved ? ' (approved)' : ''}`).join(', '));
  // The oldest submission becomes the public labelled QA child; any other stays pending for return/resubmit tests.
  const target = subs.find(s => s.sub === read().QA_CHILD_SUBMISSION) || subs[subs.length - 1];
  ensure('QA_CHILD_SUBMISSION', target.sub);
  const pending = subs.find(s => s.sub !== target.sub && !s.approved);
  if (pending) ensure('QA_CHILD_PENDING_SUBMISSION', pending.sub);
  await admin.goto(B + target.href, { waitUntil: 'networkidle' });
  if (!target.approved) {
    await admin.check('input[name=consentVerified]');
    await admin.getByRole('button', { name: /^approve$/i }).click();
    await admin.waitForLoadState('networkidle'); await admin.waitForTimeout(2000);
    await admin.goto(B + target.href, { waitUntil: 'networkidle' });
  }
  const detail = (await admin.locator('main').innerText()).replace(/\s+/g, ' ');
  log(`QA child ${target.sub}:`, /\bApproved\b/.test(detail) ? 'approved' : 'NOT approved');
  const sp = detail.match(/SP-[0-9A-Z]{8}/)?.[0];
  if (sp) { ensure('QA_CHILD_SP_ID', sp); log('QA child public ID:', sp); }

  await browser.close();
  log('done. Keys in .env:', Object.keys(read()).filter(k => /^(QA_|ORG_B_)/.test(k)).join(', '));
})().catch(e => { console.error('SEED FAILED:', e.message); process.exit(1); });

/** The submission link for QA org A (rows are links, not table rows). */
function qaSubmissionLink(page, orgName, excludeName) {
  return page.locator('main a[href^="/admin/beneficiaries/submissions/"]', { hasText: orgName }).filter({ hasNotText: excludeName }).first();
}

/** A tiny valid one-page PDF with a line of text (no external dependency). */
function minimalPdf(text) {
  const t = text.replace(/[()\\]/g, '');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = `BT /F1 14 Tf 72 720 Td (${t}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n'; const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

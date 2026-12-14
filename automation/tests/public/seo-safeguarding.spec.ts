import { test, expect, tc } from '../../src/fixtures/test';
import { ChildProfilePage, PUBLIC_PATHS, POLICY_SLUGS } from '../../src/pages/public/PublicPages';
import { failIf } from '../../src/utils/blocked';

const SEO_PATHS = [...PUBLIC_PATHS, ...POLICY_SLUGS.slice(0, 5).map(s => `/policies/${s}`)];

test.describe('BS-08 SEO', () => {
  test(...tc('TC-BS-08-003'), async ({ page }) => {
    const problems: string[] = [];
    for (const p of SEO_PATHS) {
      await page.goto(p);
      for (const prop of ['og:title', 'og:description', 'og:url', 'og:image']) {
        const v = await page.locator(`meta[property="${prop}"]`).first().getAttribute('content').catch(() => null);
        if (!v) problems.push(`${p}: missing ${prop}`);
      }
    }
    expect(problems).toEqual([]);
  });

  test(...tc('TC-BS-08-004'), async ({ page }) => {
    const tooLong: string[] = [];
    for (const p of SEO_PATHS) {
      await page.goto(p);
      const d = (await page.locator('meta[name="description"]').getAttribute('content')) || '';
      if (d.length > 160) tooLong.push(`${p}: ${d.length} chars`);
    }
    expect(tooLong, 'meta descriptions over 160 characters').toEqual([]);
  });

  test(...tc('TC-BS-08-007'), async ({ request }) => {
    const robots = await (await request.get('/robots.txt')).text();
    for (const d of ['/admin', '/portal', '/organization', '/api/']) expect.soft(robots, `robots.txt disallows ${d}`).toMatch(new RegExp(`Disallow:\\s*${d}`));
    const sm = await request.get('/sitemap.xml');
    expect(sm.status()).toBe(200);
    const xml = await sm.text();
    expect(xml).toContain('<loc>');
    expect(xml, 'private areas listed in the sitemap').not.toMatch(/<loc>[^<]*\/(admin|portal|organization)\b/);
  });

  test(...tc('TC-BS-08-008'), async ({ page }) => {
    const problems: string[] = [];
    for (const p of [...SEO_PATHS, '/donate?cause=zakat']) {
      await page.goto(p);
      const c = await page.locator('link[rel="canonical"]').getAttribute('href').catch(() => null);
      if (!c) { problems.push(`${p}: no canonical`); continue; }
      if (!/^https:\/\//.test(c)) problems.push(`${p}: canonical not absolute https (${c})`);
      if (c.includes('?')) problems.push(`${p}: canonical has a query string (${c})`);
      const expectedPath = p.split('?')[0];
      if (new URL(c).pathname.replace(/\/$/, '') !== expectedPath.replace(/\/$/, '')) problems.push(`${p}: canonical points to ${c}`);
    }
    expect(problems).toEqual([]);
  });
});

test.describe('BS-03 Sponsor a Child: safeguarding of the public profile', () => {
  test(...tc('TC-BS-03-017'), async ({ page, sponsor }) => {
    await sponsor.open();
    const ids = await sponsor.profileHeadings().allInnerTexts();
    failIf(ids.length === 0, 'No published child profile to inspect');
    const child = new ChildProfilePage(page, ids[0].trim());
    const res = await page.request.get(child.path);
    const html = await res.text();
    const leaks = [
      [/\bBN-[0-9A-F]{8}\b/, 'internal beneficiary id (BN-)'], [/\bSUB-[0-9A-F]{8}\b/, 'submission id (SUB-)'],
      [/\bRO-[0-9A-F]{8}\b/, 'organization id (RO-)'], [/birth-?certificate|\.jfif/i, 'consent/upload file name'],
      [/dateOfBirth|fullLegalName|guardianInfo/, 'private identity field'], [/@gmail\.com|@yahoo\.com/i, 'personal email address'],
    ] as const;
    const found = leaks.filter(([re]) => re.test(html)).map(([, label]) => label);
    expect(found, `private data in ${child.path}`).toEqual([]);
  });

  test(...tc('TC-BS-03-018'), async ({ page, sponsor }) => {
    await sponsor.open();
    // Only children with a photo link one (others answer 404 at /photo). Never the real child SP-62D428DF (CLAUDE.md).
    const html = await page.content();
    const ids = [...new Set([...html.matchAll(/\/sponsor-a-child\/(SP-[0-9A-Z]{8})\/photo/g)].map(m => m[1]))].filter(id => id !== 'SP-62D428DF');
    failIf(ids.length === 0, 'No published QA child photo to inspect');
    const res = await page.request.get(new ChildProfilePage(page, ids[0]).photoUrl());
    expect(res.status()).toBe(200);
    const buf = await res.body();
    expect(buf.includes(Buffer.from('Exif')), 'EXIF block present in the public photo').toBe(false);
    expect(buf.includes(Buffer.from('GPS')), 'GPS data present in the public photo').toBe(false);
  });

  test(...tc('TC-BS-03-022'), async ({ request }) => {
    expect((await request.get('/sponsor-a-child/SP-00000000')).status()).toBe(404);
    expect((await request.get('/sponsor-a-child/SP-00000000/photo')).status()).toBe(404);
  });
});

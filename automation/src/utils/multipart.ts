import type { APIRequestContext, APIResponse, Page, Request } from '@playwright/test';

/**
 * Capture-and-replay for Next.js server actions.
 * `captureAction` lets the UI build a real request, aborts it before it reaches the server (nothing is saved),
 * and returns it. `replay` re-sends a modified copy: different fields/files, no cookies, forged Origin, etc.
 */
export interface Part { name: string; filename?: string; contentType?: string; data: Buffer }
export interface CapturedAction { url: string; headers: Record<string, string>; parts: Part[] }

export function parseMultipart(body: Buffer, contentType: string): Part[] {
  const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType)?.slice(1).find(Boolean);
  if (!boundary) throw new Error(`not multipart: ${contentType}`);
  const sep = Buffer.from(`--${boundary}`);
  const parts: Part[] = [];
  let start = body.indexOf(sep) + sep.length;
  while (start > sep.length - 1) {
    const next = body.indexOf(sep, start);
    if (next < 0) break;
    const chunk = body.subarray(start + 2, next - 2); // strip leading CRLF and trailing CRLF
    const headEnd = chunk.indexOf('\r\n\r\n');
    if (headEnd > 0) {
      const head = chunk.subarray(0, headEnd).toString('utf8');
      const name = /name="([^"]*)"/.exec(head)?.[1] ?? '';
      const filename = /filename="([^"]*)"/.exec(head)?.[1];
      const ct = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1];
      parts.push({ name, filename, contentType: ct, data: chunk.subarray(headEnd + 4) });
    }
    start = next + sep.length;
    if (body.subarray(start, start + 2).toString() === '--') break;
  }
  return parts;
}

export function buildMultipart(parts: Part[]): { body: Buffer; contentType: string } {
  const boundary = `----qa${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const chunks: Buffer[] = [];
  for (const p of parts) {
    let head = `--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"`;
    if (p.filename !== undefined) head += `; filename="${p.filename}"\r\nContent-Type: ${p.contentType || 'application/octet-stream'}`;
    chunks.push(Buffer.from(head + '\r\n\r\n'), p.data, Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

/** Runs `trigger`, intercepts the first matching POST, aborts it (never reaches the server) and returns it. */
export async function captureAction(page: Page, urlPart: string, trigger: () => Promise<unknown>): Promise<CapturedAction> {
  let captured: CapturedAction | undefined;
  const pattern = (u: URL) => u.pathname.endsWith(urlPart);
  const handler = async (route: import('@playwright/test').Route, req: Request) => {
    if (req.method() !== 'POST' || captured) return route.continue();
    const headers = await req.allHeaders();
    captured = { url: req.url(), headers, parts: parseMultipart(req.postDataBuffer() || Buffer.alloc(0), headers['content-type'] || '') };
    await route.abort();
  };
  await page.route(pattern, handler);
  try {
    await trigger();
    const deadline = Date.now() + 15_000;
    while (!captured && Date.now() < deadline) await page.waitForTimeout(200);
  } finally {
    await page.unroute(pattern, handler);
  }
  if (!captured) throw new Error(`no POST to ${urlPart} was made`);
  return captured;
}

/** Field helpers on a captured action. Next.js prefixes FormData keys of bound actions (e.g. "1_story"). */
export function fieldKey(a: CapturedAction, field: string): string | undefined {
  return a.parts.find(p => p.name === field || p.name.endsWith(`_${field}`))?.name;
}
export function withParts(a: CapturedAction, edit: (parts: Part[]) => Part[]): CapturedAction {
  return { ...a, parts: edit(a.parts.map(p => ({ ...p }))) };
}
/**
 * Replaces a part IN PLACE, or inserts it before the root part "0". Order matters: Next.js resolves a bound FormData
 * ("$K1") when it decodes "0", so parts placed after it are silently ignored by the server.
 */
function upsert(a: CapturedAction, field: string, part: (key: string) => Part): CapturedAction {
  const key = fieldKey(a, field) || inferKey(a, field);
  return withParts(a, ps => {
    const i = ps.findIndex(p => p.name === key);
    if (i >= 0) { ps[i] = part(key); return ps; }
    const root = ps.findIndex(p => p.name === '0');
    ps.splice(root >= 0 ? root : ps.length, 0, part(key));
    return ps;
  });
}
/** New fields of a bound action share the prefix of the existing ones ("_1_story" → "_1_<field>"). */
function inferKey(a: CapturedAction, field: string): string {
  const prefix = a.parts.map(p => /^(_?\d+_)/.exec(p.name)?.[1]).find(Boolean);
  return prefix ? `${prefix}${field}` : field;
}
export function setField(a: CapturedAction, field: string, value: string): CapturedAction {
  return upsert(a, field, key => ({ name: key, data: Buffer.from(value) }));
}
export function dropField(a: CapturedAction, field: string): CapturedAction {
  const key = fieldKey(a, field);
  return withParts(a, ps => ps.filter(p => p.name !== key));
}
export function setFile(a: CapturedAction, field: string, f: { name: string; mimeType: string; buffer: Buffer }): CapturedAction {
  return upsert(a, field, key => ({ name: key, filename: f.name, contentType: f.mimeType, data: f.buffer }));
}

/** Re-sends a captured action. `cookies: false` sends no session; `origin` forges the Origin header. */
export async function replay(request: APIRequestContext, a: CapturedAction, opts: { origin?: string; extraHeaders?: Record<string, string>; timeout?: number } = {}): Promise<APIResponse> {
  const { body, contentType } = buildMultipart(a.parts);
  const keep = ['accept', 'next-action', 'next-router-state-tree', 'origin', 'referer'];
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(a.headers)) if (keep.includes(k.toLowerCase())) headers[k] = v;
  headers['content-type'] = contentType;
  if (opts.origin) headers['origin'] = opts.origin;
  Object.assign(headers, opts.extraHeaders || {});
  return request.post(a.url, { headers, data: body, maxRedirects: 0, failOnStatusCode: false, timeout: opts.timeout ?? 30_000 });
}

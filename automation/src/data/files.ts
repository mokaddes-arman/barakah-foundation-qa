/**
 * In-memory upload fixtures for upload validation cases (no binaries in the repo).
 * Shapes match Playwright's setInputFiles / multipart file payloads: { name, mimeType, buffer }.
 */
export interface UploadFile { name: string; mimeType: string; buffer: Buffer }

/** A tiny valid one-page PDF with a line of text. */
export function pdf(text = 'QA TEST DOCUMENT - automated testing only', name = 'qa-test.pdf'): UploadFile {
  const t = text.replace(/[()\\]/g, '');
  const objs: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = `BT /F1 14 Tf 72 720 Td (${t}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return { name, mimeType: 'application/pdf', buffer: Buffer.from(out, 'latin1') };
}

/** 1×1 transparent GIF (a real image of a type the portal does not advertise). */
export const gif = (name = 'qa.gif'): UploadFile => ({
  name, mimeType: 'image/gif',
  buffer: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
});

/** 1×1 PNG. */
export const png = (name = 'qa.png'): UploadFile => ({
  name, mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'),
});

/** Windows executable header renamed to .jpg (content does not match the extension). */
export const fakeJpg = (name = 'evil.jpg'): UploadFile => ({
  name, mimeType: 'image/jpeg',
  buffer: Buffer.concat([Buffer.from('MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff', 'latin1'), Buffer.alloc(256, 0)]),
});

/** SVG with an inline script. */
export const xssSvg = (name = 'xss.svg'): UploadFile => ({
  name, mimeType: 'image/svg+xml',
  buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(document.domain)</script></svg>'),
});

export const html = (name = 'page.html'): UploadFile => ({
  name, mimeType: 'text/html', buffer: Buffer.from('<!doctype html><script>alert(1)</script><p>QA</p>'),
});

export const empty = (name = 'empty.pdf', mimeType = 'application/pdf'): UploadFile => ({ name, mimeType, buffer: Buffer.alloc(0) });

/** A PDF padded to exactly `bytes` (valid header and trailer, comment padding in between). */
export function pdfOfSize(bytes: number, name = 'big.pdf'): UploadFile {
  const base = pdf('QA size boundary file').buffer;
  const pad = Math.max(0, bytes - base.length);
  const head = base.subarray(0, 9); // "%PDF-1.4\n"
  const filler = Buffer.alloc(pad, 0x20);
  if (pad > 2) { filler[0] = 0x25; filler[pad - 1] = 0x0a; } // "%   …\n" = a PDF comment line
  return { name, mimeType: 'application/pdf', buffer: Buffer.concat([head, filler, base.subarray(9)]) };
}

export const TEN_MB = 10 * 1024 * 1024;

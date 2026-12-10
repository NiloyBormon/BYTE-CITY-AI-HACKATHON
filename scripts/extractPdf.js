/**
 * Extract the text of a PDF, using pdfjs-dist.
 *
 *   node scripts/extractPdf.js "hackathon guide/Night_Watch_Problem_Statement.pdf"
 *
 * The Read tool needs poppler to render a PDF, which is not installed here,
 * so the guide is read through Node instead.
 */

import { readFile } from 'node:fs/promises';

const path = process.argv[2];
if (!path) {
  console.error('usage: node scripts/extractPdf.js <file.pdf>');
  process.exit(1);
}

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const data = new Uint8Array(await readFile(path));
const doc = await pdfjs.getDocument({ data, useSystemFonts: false }).promise;

let out = '';
for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
  const page = await doc.getPage(pageNo);
  const content = await page.getTextContent();
  out += `\n===== PAGE ${pageNo} =====\n`;

  let line = '';
  let lastY = null;
  for (const item of content.items) {
    if (!('str' in item)) continue;
    const y = item.transform[5];
    if (lastY !== null && Math.abs(y - lastY) > 2) {
      out += line.replace(/\s+$/, '') + '\n';
      line = '';
    }
    line += item.str + (item.hasEOL ? '\n' : ' ');
    lastY = y;
  }
  if (line.trim() !== '') out += line.replace(/\s+$/, '') + '\n';
}

console.log(out);

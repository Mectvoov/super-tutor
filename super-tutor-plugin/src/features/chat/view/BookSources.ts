import { posix } from 'node:path';
import { inflateRawSync } from 'node:zlib';

import { type App, loadPdfJs, type TFile } from 'obsidian';

import { chapters } from '@/core/surfaces/BookRegistry';

export function epubChapters(bytes: Uint8Array) {
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  const end = zip.lastIndexOf(Buffer.from([80, 75, 5, 6]));
  if (end < 0) throw new Error('Missing EPUB directory');
  const count = zip.readUInt16LE(end + 10);
  let cursor = zip.readUInt32LE(end + 16);
  const files = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Invalid entry');
    const length = zip.readUInt16LE(cursor + 28);
    files.set(zip.toString('utf8', cursor + 46, cursor + 46 + length), cursor);
    cursor += 46 + length + zip.readUInt16LE(cursor + 30) + zip.readUInt16LE(cursor + 32);
  }
  let budget = 16 * 1024 * 1024;
  const xml = (name: string) => {
    const entry = files.get(name);
    if (entry === undefined || !budget || zip.readUInt16LE(entry + 8) & 1) throw new Error('Unsupported EPUB');
    const local = zip.readUInt32LE(entry + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const packed = zip.subarray(start, start + zip.readUInt32LE(entry + 20));
    const method = zip.readUInt16LE(entry + 10);
    if (method !== 0 && method !== 8) throw new Error('Unsupported compression');
    const decoded = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: budget });
    budget -= decoded.length;
    if (budget < 0) throw new Error('Oversized EPUB');
    const text = decoded.toString('utf8');
    if (/<!ENTITY/i.test(text)) throw new Error('Unsupported XML');
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('Invalid XML');
    return doc;
  };
  const path = xml('META-INF/container.xml').querySelector('rootfile')?.getAttribute('full-path');
  if (!path) throw new Error('Missing spine');
  const opf = xml(path);
  const manifest = new Map(Array.from(opf.querySelectorAll('manifest item'), el => [el.getAttribute('id'), el.getAttribute('href')]));
  return Array.from(opf.querySelectorAll('spine itemref'), el => {
    const href = manifest.get(el.getAttribute('idref'));
    if (!href) throw new Error('Missing item');
    const chapter = posix.join(posix.dirname(path), decodeURIComponent(href.split('#')[0]));
    const doc = xml(chapter);
    const paragraphs = Array.from(doc.querySelectorAll('h1,h2,h3,h4,p,li,pre'), node => node.textContent ?? '');
    return { title: paragraphs[0]?.slice(0, 80) || chapter, body: paragraphs.join('\n\n'), chapter, start: 0, blocks: [] };
  });
}

export async function readPages(app: App, file: TFile) {
  if (file.extension === 'md') return chapters(await app.vault.read(file)).map(ch => ({ ...ch, blocks: [] }));
  if (file.stat.size > 64 * 1024 * 1024) throw new Error('Oversized file');
  const data = await app.vault.readBinary(file);
  if (file.extension === 'epub') return epubChapters(new Uint8Array(data));
  type PDF = { numPages: number; destroy(): Promise<void>;
    getPage(n: number): Promise<{ getTextContent(): Promise<{ items: { str?: string }[] }> }> };
  const pdf = await loadPdfJs() as { getDocument(options: object): { promise: Promise<PDF> } };
  const doc = await pdf.getDocument({ data, isEvalSupported: false }).promise;
  const pages = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const content = await (await doc.getPage(i)).getTextContent();
      pages.push({ title: '第 ' + i + ' 页', body: content.items.map(item => item.str ?? '').join(' ').trim(),
        start: 0, pdfPage: i, blocks: [] });
    }
  } finally { await doc.destroy(); }
  return pages;
}

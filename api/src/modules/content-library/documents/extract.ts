import { extname, posix } from 'node:path';
import { Readable } from 'node:stream';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import mammoth from 'mammoth';
import type PdfParse from 'pdf-parse';

const mimeTypes = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
export type DocumentFormat = keyof typeof mimeTypes;
export type SignalTier = 'low' | 'medium' | 'high';
export interface DocumentPoint { unit: 'page' | 'paragraph' | 'slide'; index: number; text: string }
export interface DocumentSourceAdapter {
  kind: 'feishu' | 'wechat';
  read(workspaceId: string, sourceId: string): Promise<{ filename: string; mimetype: string; buffer: Buffer }>;
}

export function documentFormat(filename: string, mime: string) {
  return (Object.keys(mimeTypes) as DocumentFormat[]).find(f => mimeTypes[f] === mime || extname(filename).toLowerCase() === '.' + f);
}

async function slideTexts(buffer: Buffer) {
  const zip = await JSZip.loadAsync(buffer);
  let totalBytes = 0;
  const readXml = async (path: string) => {
    const entry = zip.file(path);
    if (!entry) throw new Error('Missing PowerPoint XML part: ' + path);
    const chunks: Buffer[] = [];
    for await (const chunk of new Readable().wrap(entry.nodeStream())) {
      totalBytes += chunk.length;
      if (totalBytes > 32 * 1024 * 1024) throw new Error('PowerPoint text exceeds 32 MiB');
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    if (/<!DOCTYPE/i.test(text)) throw new Error('Unsupported XML doctype');
    const fail = (message: string) => { throw new Error(message); };
    return new DOMParser({ errorHandler: { warning: fail, error: fail, fatalError: fail } }).parseFromString(text, 'application/xml');
  };
  const pres = await readXml('ppt/presentation.xml');
  const rels = await readXml('ppt/_rels/presentation.xml.rels');
  const targets = new Map<string, string>();
  for (const rel of Array.from(rels.getElementsByTagNameNS('*', 'Relationship'))) {
    if (!rel.getAttribute('Type')?.endsWith('/slide') || rel.getAttribute('TargetMode') === 'External') continue;
    const target = rel.getAttribute('Target') || '';
    const path = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join('ppt', target));
    targets.set(rel.getAttribute('Id') || '', path);
  }
  const slides: string[] = [];
  for (const slide of Array.from(pres.getElementsByTagNameNS('*', 'sldId'))) {
    const id = Array.from(slide.attributes).find(a => a.localName === 'id' && a.namespaceURI?.endsWith('/relationships'))?.value;
    const path = targets.get(id || '');
    if (!path || !/^ppt\/slides\/[^/]+\.xml$/.test(path)) throw new Error('Invalid slide relationship');
    const doc = await readXml(path);
    const paras = Array.from(doc.getElementsByTagNameNS('*', 'p'));
    slides.push(paras.map(p => Array.from(p.getElementsByTagNameNS('*','t')).map(t => t.textContent).join('')).join('\n'));
  }
  return slides;
}

async function pageTexts(buffer: Buffer) {
  // PDF.js expects Uint8Array.slice to copy. Node Buffer.slice returns a shared view.
  const parse = (await import('pdf-parse')).default as (
    data: Uint8Array, options: PdfParse.Options,
  ) => Promise<PdfParse.Result>;
  const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const pages: string[] = [];
  await parse(bytes, { pagerender: async page => {
    const { items } = await page.getTextContent();
    let lastY: number | undefined;
    let text = '';
    for (const item of items) {
      const y = item.transform?.[5];
      text += (lastY !== undefined && y !== lastY ? '\n' : '') + item.str;
      lastY = y;
    }
    pages[page.pageNumber - 1] = text;
    return text;
  } });
  return pages;
}

export async function extractDocument(format: DocumentFormat, bytes: Buffer) {
  const sections = format === 'pdf' ? await pageTexts(bytes) : format === 'pptx' ? await slideTexts(bytes)
    : (await mammoth.extractRawText({ buffer: bytes })).value.split(/\n\s*\n/);
  return documentSections(format, sections);
}

export function documentSections(format: DocumentFormat, sections: string[]) {
  const unit = { pdf: 'page', docx: 'paragraph', pptx: 'slide' } as const;
  const text = sections.join('\n\n').trim();
  if (!text) throw new Error('文档没有可提取的文字');
  const points: DocumentPoint[] = [];
  const seen = new Set<string>();
  for (const [index, section] of sections.entries()) {
    for (const line of (section || '').split(/\n+|(?<=[。！？])|(?<=[.!?])\s+/)) {
      const excerpt = line.trim().slice(0, 360);
      if (!excerpt || seen.has(excerpt)) continue;
      seen.add(excerpt);
      points.push({ unit: unit[format], index: index + 1, text: excerpt });
      if (points.length === 5) break;
    }
    if (points.length === 5) break;
  }
  // Grades describe extractable text coverage, not the credibility of the source.
  const signalTier: SignalTier = points.length >= 5 && text.length >= 1000 ? 'high'
    : points.length >= 2 && text.length >= 120 ? 'medium' : 'low';
  return { text, points, signalTier };
}

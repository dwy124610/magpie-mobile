import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import DOMMatrix from '@thednp/dommatrix';
import { Unzip, UnzipInflate, unzipSync } from 'fflate';
import { decode, encode } from 'jpeg-js';
import { PNG } from 'pngjs';
import { SaxesParser } from 'saxes';

const textLimit = 32_000;
const xmlLimit = 4 * 1024 * 1024;
const imageLimit = 1024 * 1024;
const pixelLimit = 50_000_000;
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const documentXml = 'word/document.xml';
const contentTypes = '[Content_Types].xml';
class TooLarge extends Error {}

function append(text: string, part: string) {
  if (text.length + part.length > textLimit) throw new TooLarge();
  return text + part;
}

async function pdf(input: Buffer) {
  const bundled = join(import.meta.dir, 'pdfjs');
  const entry = join(bundled, 'legacy', 'build', 'pdf.mjs');
  const url = existsSync(entry) ? pathToFileURL(entry).href : import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs');
  const assets = resolve(fileURLToPath(url), '../../..');
  // PDF.js requires a literal trailing slash even on Windows.
  const assetPath = (name: string) => join(assets, name).split(sep).join('/') + '/';
  // PDF.js needs a matrix for text extraction. Rendering and native canvas are unnecessary.
  globalThis.DOMMatrix ??= DOMMatrix as unknown as typeof globalThis.DOMMatrix;
  const { getDocument }: typeof import('pdfjs-dist') = await import(url);
  const task = getDocument({ data: new Uint8Array(input), useSystemFonts: false, stopAtErrors: true,
    cMapUrl: assetPath('cmaps'), standardFontDataUrl: assetPath('standard_fonts'),
    wasmUrl: assetPath('wasm'), iccUrl: assetPath('iccs'), useWorkerFetch: false });
  try {
    const doc = await task.promise;
    if (doc.numPages > 100) throw new TooLarge();
    let text = '';
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const reader = page.streamTextContent().getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const item of value.items) if ('str' in item) text = append(text, item.str + (item.hasEOL ? '\n' : ''));
        }
      } finally { reader.releaseLock(); }
      page.cleanup();
      text = append(text, '\n');
    }
    return text;
  } finally { await task.destroy(); }
}

function docx(input: Buffer) {
  if (input.length < 22) throw new Error('Invalid ZIP');
  const required = new Set<string>();
  // Inspect the central directory without allocating buffers from untrusted size fields.
  unzipSync(input, { filter(file) {
    if (file.name !== contentTypes && file.name !== documentXml) return false;
    if (required.has(file.name)) throw new Error('Ambiguous DOCX entry');
    if (file.name === documentXml && file.originalSize > xmlLimit) throw new TooLarge();
    required.add(file.name);
    return false;
  } });
  if (required.size !== 2) throw new Error('Missing DOCX entries');

  let text = '';
  let body = false;
  let inText = false;
  let started = false;
  let finished = false;
  let size = 0;
  const xml = new SaxesParser({ xmlns: true });
  const chunks: Uint8Array[] = [];
  xml.on('doctype', () => { throw new Error('DTD is disabled'); });
  xml.on('opentag', tag => {
    if (tag.uri !== word) return;
    if (tag.local === 'body') body = true;
    if (!body) return;
    if (tag.local === 't') inText = true;
    if (tag.local === 'tab') text = append(text, '\t');
    if (tag.local === 'br') text = append(text, '\n');
  });
  xml.on('closetag', tag => {
    if (tag.uri !== word) return;
    if (tag.local === 't') inText = false;
    if (body && tag.local === 'p') text = append(text, '\n');
    if (tag.local === 'body') body = false;
  });
  const addText = (value: string) => { if (body && inText) text = append(text, value); };
  xml.on('text', addText);
  xml.on('cdata', addText);
  const zip = new Unzip(file => {
    if (file.name !== documentXml) return;
    if (started) throw new Error('Ambiguous DOCX document');
    started = true;
    if (file.originalSize !== undefined && file.originalSize > xmlLimit) throw new TooLarge();
    file.ondata = (error, chunk, final) => {
      if (error) throw error;
      size += chunk.length;
      if (size > xmlLimit) throw new TooLarge();
      chunks.push(chunk);
      if (final) finished = true;
    };
    file.start();
  });
  zip.register(UnzipInflate);
  for (let offset = 0; offset < input.length; offset += 4096) {
    zip.push(input.subarray(offset, offset + 4096), offset + 4096 >= input.length);
  }
  if (!finished) throw new Error('Incomplete DOCX document');
  const contents = Buffer.concat(chunks);
  const encoding = contents[0] === 0xff && contents[1] === 0xfe || contents[0] === 0x3c && contents[1] === 0
    ? 'utf-16le' : contents[0] === 0xfe && contents[1] === 0xff || contents[0] === 0 && contents[1] === 0x3c
      ? 'utf-16be' : 'utf-8';
  xml.write(new TextDecoder(encoding, { fatal: true }).decode(contents)).close();
  return text;
}

function png(input: Buffer) {
  if (input.length < 33 || input.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      input.toString('ascii', 12, 16) !== 'IHDR' || input.readUInt32BE(8) !== 13) throw new Error('Invalid PNG');
  const width = input.readUInt32BE(16);
  const height = input.readUInt32BE(20);
  if (!width || !height || width * height > pixelLimit) throw new TooLarge();
  if (input[28] === 1) {
    // pngjs uses an unbounded inflater for interlaced images. Bound the IDAT stream first.
    const chunks: Buffer[] = [];
    for (let offset = 8; offset + 12 <= input.length;) {
      const end = offset + 12 + input.readUInt32BE(offset);
      if (end > input.length) throw new Error('Truncated PNG');
      if (input.toString('ascii', offset + 4, offset + 8) === 'IDAT') chunks.push(input.subarray(offset + 8, end - 4));
      offset = end;
    }
    try { inflateSync(Buffer.concat(chunks), { maxOutputLength: width * height * 8 + 7 * height }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new TooLarge();
      throw error;
    }
  }
  return PNG.sync.read(input);
}

function jpeg(input: Buffer) {
  if (input[0] !== 0xff || input[1] !== 0xd8) throw new Error('Invalid JPEG');
  try {
    return decode(input, { useTArray: true, tolerantDecoding: false,
      maxResolutionInMP: pixelLimit / 1_000_000, maxMemoryUsageInMB: 512 });
  } catch (error) {
    if (error instanceof Error && /max(?:ResolutionInMP|MemoryUsageInMB)/.test(error.message)) throw new TooLarge();
    throw error;
  }
}

function image(input: Buffer, format: 'png' | 'jpeg') {
  const source = format === 'png' ? png(input) : jpeg(input);
  const scale = Math.min(1, 1600 / Math.max(source.width, source.height));
  const width = Math.max(1, Math.floor(source.width * scale));
  const height = Math.max(1, Math.floor(source.height * scale));
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sy = y * source.height / height;
    const top = Math.floor(sy);
    const bottom = Math.min(top + 1, source.height - 1);
    const fy = sy - top;
    for (let x = 0; x < width; x++) {
      const sx = x * source.width / width;
      const left = Math.floor(sx);
      const right = Math.min(left + 1, source.width - 1);
      const fx = sx - left;
      const tl = (top * source.width + left) * 4;
      const tr = (top * source.width + right) * 4;
      const bl = (bottom * source.width + left) * 4;
      const br = (bottom * source.width + right) * 4;
      const dest = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        data[dest + c] = Math.round(
          (flatten(source.data, tl, c) * (1 - fx) + flatten(source.data, tr, c) * fx) * (1 - fy) +
          (flatten(source.data, bl, c) * (1 - fx) + flatten(source.data, br, c) * fx) * fy,
        );
      }
      data[dest + 3] = 255;
    }
  }
  for (const quality of [86, 69, 50]) {
    const result = encode({ data, width, height }, quality).data;
    if (result.length <= imageLimit) return result;
  }
  throw new TooLarge();
}

function flatten(data: Uint8Array, offset: number, channel: number) {
  const alpha = data[offset + 3]! / 255;
  return data[offset + channel]! * alpha + 255 * (1 - alpha);
}

async function main() {
  const [, , format, source, output] = process.argv;
  if (!source || !output) return 20;
  try {
    const bytes = readFileSync(source);
    if (format === 'jpeg' || format === 'png') writeFileSync(output, image(bytes, format), { mode: 0o600 });
    else if (format === 'pdf' || format === 'docx') {
      const text = (format === 'pdf' ? await pdf(bytes) : docx(bytes)).trim();
      if (!text) return 21;
      writeFileSync(output, text, { mode: 0o600 });
    } else return 20;
    return 0;
  } catch (error) { return error instanceof TooLarge ? 22 : 20; }
}

if (import.meta.main) process.exit(await main());

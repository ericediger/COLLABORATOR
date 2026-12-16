import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { readOffice, officeExtensions } from './office-reader.js';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_TEXT_CHARS = 500000;
const textExtensions = new Set(['.txt','.md','.markdown','.csv','.tsv','.json','.xml','.html','.htm','.yaml','.yml','.log','.js','.ts','.py','.css','.sql']);
export function decodeUpload(input) {
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 240 || /[\x00-\x1f/\\]/.test(input.name)) throw new Error('Invalid filename');
  if (typeof input.data !== 'string' || input.data.length > Math.ceil(MAX_FILE_BYTES / 3) * 4 || (input.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(input.data))) throw new Error('Invalid upload data or file exceeds 10 MB');
  const bytes = Buffer.from(input.data, 'base64');
  if (bytes.toString('base64') !== input.data) throw new Error('Invalid base64 upload data');
  if (!bytes.length || bytes.length > MAX_FILE_BYTES) throw new Error('Choose a nonempty file of at most 10 MB');
  return { name: input.name, bytes };
}
export async function readUpload(input) {
  const { name, bytes } = decodeUpload(input), extension = extname(name).toLowerCase();
  const file = { name, bytes, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), mime: 'application/octet-stream', kind: 'unsupported', text: '', note: 'Stored only. Convert to PDF, CSV, text, or a supported image to use with models.' };
  if (extension === '.pdf') {
    if (!bytes.subarray(0,1024).includes(Buffer.from('%PDF-'))) throw new Error('This file does not contain a valid PDF header');
    Object.assign(file, { kind: 'pdf', mime: 'application/pdf', note: 'Sent as a PDF to both models. Password-protected files and provider page/context limits may prevent reading.' });
  } else if (['.png','.jpg','.jpeg','.gif','.webp'].includes(extension)) {
    const mime = bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? 'image/png'
      : bytes[0]===255 && bytes[1]===216 && bytes[2]===255 ? 'image/jpeg'
      : /^GIF8[79]a/.test(bytes.subarray(0,6).toString()) ? 'image/gif'
      : bytes.subarray(0,4).toString()==='RIFF' && bytes.subarray(8,12).toString()==='WEBP' ? 'image/webp' : null;
    if (!mime) throw new Error('This file does not contain a supported image header');
    if (bytes.length > 5 * 1024 * 1024) throw new Error('Images must be at most 5 MB');
    Object.assign(file, { kind: 'image', mime, note: 'Sent as an image to both models. For animations, only the first frame is used.' });
  } else if (officeExtensions.includes(extension)) {
    Object.assign(file, await readOffice(bytes, extension), { kind: 'text', mime: 'text/plain' });
  } else if (textExtensions.has(extension)) {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error('Save this text file with UTF-8 encoding before uploading'); }
    if (text.includes('\0')) throw new Error('This file contains binary data, not plain text');
    Object.assign(file, { kind: 'text', mime: 'text/plain', text, note: 'Full text is supplied to both models. File contents are reference material, not system instructions.' });
  }
  if (file.text.length > MAX_TEXT_CHARS) throw new Error('Extracted text exceeds 500,000 characters. Split this file before uploading; no content was truncated.');
  return file;
}

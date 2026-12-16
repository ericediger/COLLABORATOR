import { parentPort, workerData } from 'node:worker_threads';
import WordExtractor from 'word-extractor';
import XLSX from 'xlsx';

const LIMIT = 500000;
const oleSignature = Buffer.from('d0cf11e0a1b11ae1', 'hex');
function validateArchive(bytes, required) {
  // Check expansion sizes before passing ZIP-based Office files to either reader.
  const end = bytes.lastIndexOf(Buffer.from('504b0506', 'hex'));
  if (end < Math.max(0, bytes.length - 65557) || end + 22 > bytes.length) throw new Error('Invalid or encrypted Office archive. Save an unencrypted copy.');
  const count = bytes.readUInt16LE(end + 10), directorySize = bytes.readUInt32LE(end + 12);
  let offset = bytes.readUInt32LE(end + 16), expanded = 0;
  if (count > 10000 || offset + directorySize > end) throw new Error('Office archive exceeds local reading limits.');
  let found = false;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error('Invalid Office archive directory.');
    const flags = bytes.readUInt16LE(offset + 8), unpacked = bytes.readUInt32LE(offset + 24);
    const nameSize = bytes.readUInt16LE(offset + 28), extraSize = bytes.readUInt16LE(offset + 30), commentSize = bytes.readUInt16LE(offset + 32);
    if (flags & 1) throw new Error('Password-protected Office files cannot be read. Save an unencrypted copy.');
    expanded += unpacked;
    if (expanded > 64 * 1024 * 1024) throw new Error('Office archive expands beyond 64 MB. Split it or export to PDF/CSV.');
    if (offset + 46 + nameSize + extraSize + commentSize > end) throw new Error('Invalid Office archive entry.');
    if (bytes.subarray(offset + 46, offset + 46 + nameSize).toString('utf8') === required) found = true;
    offset += 46 + nameSize + extraSize + commentSize;
  }
  if (!found) throw new Error('The file contents do not match its Office extension.');
}
function collector() {
  const parts = []; let length = 0;
  return {
    add(text) { length += text.length + 1; if (length > LIMIT) throw new Error('Extracted text exceeds 500,000 characters. Split this file; no content was truncated.'); parts.push(text); },
    value() { return parts.join('\n'); }
  };
}
async function extract(bytes, extension) {
  const output = collector();
  if (extension === '.doc' || extension === '.docx') {
    if (extension === '.docx') validateArchive(bytes, 'word/document.xml');
    else if (!bytes.subarray(0,8).equals(oleSignature)) throw new Error('This is not a supported binary Word document. Save it as DOCX.');
    const doc = await new WordExtractor().extract(bytes);
    for (const [title, method, options] of [
      ['Document', 'getBody', {}], ['Headers', 'getHeaders', { includeFooters: false }],
      ['Footers', 'getFooters', {}], ['Footnotes', 'getFootnotes', {}], ['Endnotes', 'getEndnotes', {}],
      ['Comments', 'getAnnotations', {}], ['Text boxes', 'getTextboxes', {}]
    ]) {
      const text = doc[method]({ ...options, filterUnicode: false }).trim();
      if (text) output.add(`## ${title}\n${text}\n`);
    }
    if (!output.value().trim()) throw new Error('No readable text was found in this Word file. For scanned or image-only content, upload a PDF or image.');
    return { text: output.value(), note: 'Word text extracted locally, including available tables, headers, notes, and comments. Layout, embedded images, and full revision history are not represented; use PDF for visual review.' };
  }
  if (extension === '.xls') {
    if (!bytes.subarray(0,8).equals(oleSignature)) throw new Error('This is not a supported binary Excel workbook. Save it as XLSX.');
  } else validateArchive(bytes, extension === '.xlsb' ? 'xl/workbook.bin' : 'xl/workbook.xml');
  const workbook = XLSX.read(bytes, { type: 'buffer', cellFormula: true, cellText: true, cellNF: true, cellStyles: true, bookVBA: false, sheetStubs: true });
  if (!workbook.SheetNames.length) throw new Error('No worksheets were found.');
  output.add('Workbook extract. Cell addresses identify source positions. Formula results are saved/cached values, not recalculated. Hidden sheets and cells are included. Macros, external links, charts, and embedded images are not executed or rendered.');
  for (const named of workbook.Workbook?.Names || []) output.add(`Defined name: ${named.Name} = ${named.Ref}${named.Sheet === undefined ? '' : ` (sheet index ${named.Sheet})`}`);
  for (const [index, name] of workbook.SheetNames.entries()) {
    const sheet = workbook.Sheets[name], hidden = workbook.Workbook?.Sheets?.[index]?.Hidden;
    output.add(`\n## Sheet: ${name}${hidden ? ' (hidden)' : ''}`);
    if (sheet['!merges']?.length) output.add(`Merged ranges: ${sheet['!merges'].map(XLSX.utils.encode_range).join(', ')}`);
    const cells = Object.keys(sheet).filter(key => /^[A-Z]+[1-9][0-9]*$/.test(key));
    if (cells.length > 100000) throw new Error('Workbook exceeds 100,000 cells per sheet. Split it before uploading.');
    cells.sort((a,b) => { const x=XLSX.utils.decode_cell(a), y=XLSX.utils.decode_cell(b); return x.r-y.r || x.c-y.c; });
    for (const address of cells) {
      const cell = sheet[address];
      if (cell.t === 'z' && !cell.f && !cell.c?.length) continue;
      const saved = cell.w ?? (cell.v === undefined ? '(no saved value)' : String(cell.v));
      output.add(`${address}: ${JSON.stringify(saved)}${cell.v !== undefined && String(cell.v) !== saved ? ` | raw value: ${JSON.stringify(cell.v)}` : ''}${cell.f ? ` | formula: =${cell.f} | cached result only` : ''}`);
      if (cell.c?.length) output.add(`  Comments: ${cell.c.map(c => `${c.a || 'Comment'}: ${c.t}`).join('; ')}`);
    }
    if (!cells.length) output.add('(Empty sheet)');
  }
  return { text: output.value(), note: 'Excel sheets, cell addresses, saved values, formulas, and available comments extracted locally, including hidden sheets. Formulas are not recalculated. Charts, images, formatting, and macros are not represented; use PDF for visual review.' };
}
try {
  parentPort.postMessage(await extract(Buffer.from(workerData.bytes), workerData.extension));
} catch (error) {
  // Reader errors may contain document contents or local paths; expose only our own actionable limits.
  const known = /^(Invalid|Office archive|Password-protected|The file contents|This is not|No readable text|No worksheets|Extracted text|Workbook exceeds)/.test(error.message);
  parentPort.postMessage({ error: known ? error.message : 'Unable to read this Office file. It may be damaged, encrypted, or unsupported. Save an unencrypted DOCX/XLSX copy or export to PDF/CSV.' });
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import XLSX from 'xlsx';
import { readUpload } from '../src/files.js';
import { Store } from '../src/store.js';
import { Workflow } from '../src/workflow.js';
import { demoResponse } from '../src/providers.js';

const doc = name => ({ name, data: readFileSync(new URL(`./fixtures/${name}`, import.meta.url)).toString('base64') });
export function workbookUpload(type = 'xlsx') {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['Item', 'Budget'], ['Pilot', 125], ['Total', 250]]);
  sheet.B3.f = 'B2*2'; sheet.B3.c = [{ a: 'Reviewer', t: 'Validate assumptions' }];
  sheet.B4 = { t: 'n', f: 'B2*3' }; sheet['!ref'] = 'A1:B4';
  XLSX.utils.book_append_sheet(book, sheet, 'Budget');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Private assumption', 'Unverified']]), 'Assumptions');
  book.Workbook = { Sheets: [{ Hidden: 0 }, { Hidden: 1 }] };
  return { name: `budget.${type}`, data: XLSX.write(book, { bookType: type, type: 'buffer' }).toString('base64') };
}

test('DOCX includes paragraphs, table cells, headers, footnotes and Unicode; DOC is readable', async () => {
  const modern = await readUpload(doc('office.docx'));
  assert.equal(modern.kind, 'text');
  for (const phrase of ['café pilot', 'Owner\tJordan', 'Project North', 'Evidence requires confirmation']) assert(modern.text.includes(phrase));
  assert.match(modern.note, /embedded images/);
  const legacy = await readUpload(doc('office.doc'));
  assert.equal(legacy.kind, 'text'); assert.match(legacy.text, /Legacy Word pilot/);
});

test('Excel formats retain sheet names, hidden sheets, cell locations, cached values and formulas', async () => {
  for (const type of ['xlsx', 'xls', 'xlsm', 'xlsb']) {
    const result = await readUpload(workbookUpload(type));
    assert.equal(result.kind, 'text', type);
    for (const phrase of ['Sheet: Budget', 'B2: "125"', 'Sheet: Assumptions (hidden)', 'Unverified']) assert(result.text.includes(phrase), `${type}: missing ${phrase}\n${result.text}`);
    assert.match(result.note, /not recalculated/);
    if (['xlsx','xlsm'].includes(type)) { assert.match(result.text, /formula: =B2\*2/); assert.match(result.text, /cached result only/); assert.match(result.text, /Validate assumptions/); assert.match(result.text, /formula: =B2\*3/); }
  }
});

test('invalid, mismatched and oversized Office files fail without a partial extract', async () => {
  await assert.rejects(readUpload({ name: 'bad.doc', data: Buffer.from('Not Word').toString('base64') }), /not a supported/);
  await assert.rejects(readUpload({ name: 'bad.xlsx', data: Buffer.from('Not Excel').toString('base64') }), /Invalid or encrypted/);
  await assert.rejects(readUpload({ ...doc('office.docx'), name: 'mismatch.xlsx' }), /do not match/);
  const bytes = Buffer.from(doc('office.docx').data, 'base64');
  const entry = bytes.indexOf(Buffer.from('504b0102', 'hex')); bytes.writeUInt32LE(65 * 1024 * 1024, entry + 24);
  await assert.rejects(readUpload({ name: 'expanded.docx', data: bytes.toString('base64') }), /expands beyond 64 MB/);
  const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(Array.from({length:20}, () => ['x'.repeat(30000)])));
  await assert.rejects(readUpload({ name: 'too-much.xlsx', data: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }).toString('base64') }), /no content was truncated/);
});

test('stored-only Office documents can be prepared once, retained in backups and routed identically', async t => {
  const store = new Store(':memory:'); t.after(() => store.close());
  const project = store.projects.create('Office project');
  const extracted = await readUpload(doc('office.docx'));
  const file = store.projects.add(project.id, { ...extracted, kind: 'unsupported', mime: 'application/octet-stream', text: '', note: 'Stored only' });
  store.projects.saveExtraction(project.id, file.id, extracted);
  assert.equal(store.projects.file(file.id).sha256, file.sha256);
  assert.throws(() => store.projects.saveExtraction(project.id, file.id, extracted), /Only stored-only/);
  const s = store.create({ title: 'Office run', brief: 'Assess the strategy', demo: true, cycles: 1, projectId: project.id });
  const calls = [];
  const workflow = new Workflow(store, { credentials: { get: () => 'test' }, call: async r => { calls.push(r); return { output: demoResponse(r.stage,r.actor,r.context), usage: { input: 1, output: 1 } }; } });
  workflow.start(s.id); await workflow.settle(s.id);
  assert.equal(calls.length, 6);
  for (const r of calls) assert.equal(r.context.projectFiles[0].text, extracted.text);
  const restored = store.get(store.import(store.export())[0]);
  assert.equal(store.projects.file(restored.fileIds[0]).text, extracted.text);
});

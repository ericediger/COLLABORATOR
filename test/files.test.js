import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { readUpload } from '../src/files.js';
import { Workflow } from '../src/workflow.js';
import { buildRequest, demoResponse } from '../src/providers.js';

const upload = (name, text) => ({ name, data: Buffer.from(text).toString('base64') });
const input = extra => ({ title: 'Project run', brief: 'Use the supplied references', demo: true, cycles: 1, ...extra });
const fixture = t => { const store = new Store(':memory:'); t.after(() => store.close()); return store; };
const png = { name: 'reference.png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aShkAAAAASUVORK5CYII=' };

test('uploads distinguish text, PDFs, images, unsupported formats and malformed files', async () => {
  assert.equal((await readUpload(upload('brief.md', '# My brief'))).text, '# My brief');
  assert.equal((await readUpload(upload('report.pdf', '%PDF-1.4\n%%EOF'))).kind, 'pdf');
  assert.equal((await readUpload(png)).mime, 'image/png');
  assert.equal((await readUpload(upload('data.unknown', 'payload'))).kind, 'unsupported');
  await assert.rejects(readUpload(upload('../private.txt', 'test')), /filename/);
  await assert.rejects(readUpload(upload('false.pdf', 'not PDF')), /PDF header/);
  await assert.rejects(readUpload(upload('false.png', 'not image')), /image header/);
  await assert.rejects(readUpload({ name: 'bad.txt', data: '!!!!' }), /upload data/);
  await assert.rejects(readUpload(upload('large.txt', 'x'.repeat(500001))), /no content was truncated/);
});

test('projects persist originals, isolate selection and freeze run file membership', async t => {
  const store = fixture(t), p = store.projects.create('Launch'), other = store.projects.create('Other');
  const first = store.projects.add(p.id, await readUpload(upload('brief.txt', 'Original text')));
  const run = store.create(input({ projectId: p.id }));
  const added = store.projects.add(p.id, await readUpload(upload('later.txt', 'Later text')));
  assert.deepEqual(store.get(run.id).fileIds, [first.id]);
  assert.deepEqual(store.create(input({ parentId: run.id })).fileIds, [first.id]);
  assert.deepEqual(store.create(input({ parentId: run.id, fileIds: [] })).fileIds, []);
  assert.throws(() => store.create(input({ projectId: other.id, fileIds: [first.id] })), /does not belong/);
  assert.throws(() => store.projects.remove(p.id, first.id, store.all()), /saved run/);
  assert.equal(store.projects.file(first.id).bytes.toString(), 'Original text');
  const unused = store.projects.add(p.id, await readUpload(upload('unused.txt', 'Unused')));
  store.projects.remove(p.id, unused.id, store.all());
  assert.throws(() => store.projects.file(unused.id), /not found/);
  store.setProjectSettings(run.id, other.id);
  assert.equal(store.get(run.id).projectId, p.id);
  assert.equal(store.create(input({ parentId: run.id })).projectId, other.id);
});

test('both authors and comparison adviser receive selected content and native visual attachments', async t => {
  const store = fixture(t), p = store.projects.create('Research'), calls = [];
  store.projects.add(p.id, await readUpload(upload('facts.csv', 'Name,Count\nPilot,8')));
  store.projects.add(p.id, await readUpload(png));
  store.projects.add(p.id, await readUpload(upload('reference.pdf', '%PDF-1.4\n%%EOF')));
  const s = store.create(input({ projectId: p.id, models: { A: {}, B: {}, C: {} } }));
  const workflow = new Workflow(store, { credentials: { get: () => 'test' }, call: async r => {
    calls.push(r); return { output: demoResponse(r.stage, r.actor, r.context), usage: { input: 1, output: 2 } };
  } });
  workflow.start(s.id); await workflow.settle(s.id);
  workflow.compare(s.id, 'Compare'); await workflow.settle(s.id);
  assert.equal(calls.length, 7);
  for (const r of calls) {
    assert.equal(r.context.projectFiles[0].text, 'Name,Count\nPilot,8');
    assert.equal(r.attachments.length, 2);
    assert.equal(r.attachments[0].data, png.data);
    const a = buildRequest({ provider: 'openai', model: 'test' }, 'key', r.system, r.context, 1024, r.attachments);
    const b = buildRequest({ provider: 'anthropic', model: 'test' }, 'key', r.system, r.context, 1024, r.attachments);
    assert(a.body.input[0].content.some(c => c.type === 'input_file'));
    assert(a.body.input[0].content.some(c => c.type === 'input_image'));
    assert(b.body.messages[0].content.some(c => c.type === 'document'));
    assert(b.body.messages[0].content.some(c => c.type === 'image'));
  }
  assert.deepEqual(calls[0].context.projectFiles, calls[1].context.projectFiles);
  assert(!JSON.stringify(store.get(s.id).tasks).includes(png.data));
});

test('backup remaps projects and files atomically, while older backups remain importable', async t => {
  const store = fixture(t), p = store.projects.create('Source');
  const f = store.projects.add(p.id, await readUpload(upload('brief.txt', 'Portable content')));
  const s = store.create(input({ projectId: p.id }));
  const bundle = store.export(); assert.equal(bundle.version, 2);
  const restored = store.get(store.import(bundle)[0]);
  assert.notEqual(restored.projectId, p.id); assert.notEqual(restored.fileIds[0], f.id);
  assert.equal(store.projects.file(restored.fileIds[0]).bytes.toString(), 'Portable content');
  assert.equal(restored.fileManifest[0].sha256, f.sha256);
  const before = store.projects.list().length;
  const bad = structuredClone(bundle); bad.sessions[0].fileIds = ['missing'];
  assert.throws(() => store.import(bad), /Missing or invalid/);
  assert.equal(store.projects.list().length, before);
  const legacy = structuredClone(bundle); legacy.version = 1; delete legacy.projects;
  for (const run of legacy.sessions) { delete run.projectId; delete run.fileIds; delete run.fileManifest; delete run.defaultProjectId; }
  assert.equal(store.get(store.import(legacy)[0]).fileIds.length, 0);
  assert.equal(store.get(s.id).fileIds[0], f.id);
});

test('text guards count extracted files and visual requests cannot promise an unsupported cost cap', async t => {
  const store = fixture(t), p = store.projects.create('Limits');
  store.projects.add(p.id, await readUpload(upload('long.txt', 'x'.repeat(30000))));
  const s = store.create(input({ projectId: p.id }));
  store.update(s.id, run => { run.config.models.A.contextChars = 10000; });
  let calls = 0;
  const workflow = new Workflow(store, { credentials: { get: () => 'key' }, call: async () => { calls++; } });
  workflow.start(s.id); await workflow.settle(s.id);
  assert.equal(calls, 0); assert.match(store.get(s.id).error, /character limit/);
  const image = store.projects.add(p.id, await readUpload(png));
  const capped = store.create(input({ projectId: p.id, fileIds: [image.id], costLimit: 1 }));
  workflow.start(capped.id); await workflow.settle(capped.id);
  assert.equal(calls, 0); assert.match(store.get(capped.id).error, /cost reservation/);
});

test('a branch never adds omitted evidence, including when the default project changes',async t=>{
  const store=fixture(t),p=store.projects.create('Files'),other=store.projects.create('Second');
  const first=store.projects.add(p.id,await readUpload(upload('first.md','Public text')));
  store.projects.add(p.id,await readUpload(upload('second.md','Other text')));
  const run=store.create(input({mode:'thorough',projectId:p.id,fileIds:[first.id]}));
  const child=store.create(input({mode:'thorough',parentId:run.id}));
  assert.deepEqual(child.fileIds,[first.id]);
  store.projects.add(other.id,await readUpload(upload('another.md','Third text')));
  store.setProjectSettings(run.id,other.id);
  assert.deepEqual(store.create(input({mode:'thorough',parentId:run.id})).fileIds,[]);
});

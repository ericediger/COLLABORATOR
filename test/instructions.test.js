import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Workflow } from '../src/workflow.js';
import { contextFor, instructionFor } from '../src/context.js';
import { buildRequest, demoResponse } from '../src/providers.js';

const input = extra => ({ title: 'Instructions test', brief: 'Write a proposal', demo: true, cycles: 1, ...extra });
const storeFor = t => { const store = new Store(':memory:'); t.after(() => store.close()); return store; };

test('defaults, session edits, and run overrides remain isolated, including explicit blanks', t => {
  const store = storeFor(t);
  store.setDefaultInstructions('Product strategist');
  const first = store.create(input());
  assert.equal(first.config.instructions, 'Product strategist');
  store.setDefaultInstructions('Copy editor');
  store.setSessionInstructions(first.id, 'Operations strategist');
  assert.equal(store.get(first.id).config.instructions, 'Product strategist');
  const second = store.create(input({ parentId: first.id, instructions: 'stale copied config' }));
  assert.equal(second.config.instructions, 'Operations strategist');
  const override = store.create(input({ parentId: second.id, instructionOverride: 'Review concision' }));
  assert.equal(override.config.instructions, 'Review concision');
  assert.equal(store.getInstructionSettings(override.id).instructions, 'Operations strategist');
  assert.equal(store.create(input({ parentId: override.id })).config.instructions, 'Operations strategist');
  assert.equal(store.create(input({ parentId: override.id, instructionOverride: '' })).config.instructions, '');
  assert.equal(store.create(input()).config.instructions, 'Copy editor');
  assert.equal(store.create(input({ instructions: '' })).config.instructions, '');
  assert.throws(() => store.setDefaultInstructions({}), /must be text/);
  store.setSessionInstructions(first.id, 'x'.repeat(30001));
  assert.equal(store.getInstructionSettings(first.id).instructions.length, 30001);
});

test('both authors receive identical fixed system instructions through every stage and both adapters', async t => {
  const store = storeFor(t), calls = [];
  const first = store.create(input({ instructions: 'You are an operations strategist.', cycles: 2, autoCheckpoint: true }));
  const workflow = new Workflow(store, { credentials: { get: () => 'test' }, call: async r => {
    calls.push(r);
    store.setSessionInstructions(first.id, 'Future runs only');
    return { output: demoResponse(r.stage, r.actor, r.context), usage: { input: 0, output: 0 } };
  } });
  workflow.start(first.id); await workflow.settle(first.id);
  assert.equal(store.get(first.id).status, 'complete');
  for (const stage of new Set(calls.map(c => c.stage))) {
    const pair = calls.filter(c => c.stage === stage);
    assert.equal(pair.length, 2); assert.equal(pair[0].system, pair[1].system);
    for (const r of pair) {
      assert(r.system.includes(first.config.instructions));
      assert(!r.system.includes('Future runs only'));
      assert.equal(r.context.sharedInstructions, undefined);
      if (stage === 'review') assert.equal(r.context.ownDraft, undefined);
      const openai = buildRequest({ provider: 'openai', model: 'test' }, 'key', r.system, r.context, 1024);
      const anthropic = buildRequest({ provider: 'anthropic', model: 'test' }, 'key', r.system, r.context, 1024);
      assert.equal(openai.body.instructions, r.system); assert.equal(anthropic.body.system, r.system);
      assert(!openai.body.input.includes(first.config.instructions));
      assert(!anthropic.body.messages[0].content.includes(first.config.instructions));
    }
  }
  assert(store.get(first.id).tasks.every(task => task.system.includes(first.config.instructions)));
});

test('backup restores session relationships without connecting to original sessions', t => {
  const store = storeFor(t);
  const root = store.create(input({ instructions: 'Initial persona' }));
  const child = store.create(input({ parentId: root.id, instructionOverride: 'Run persona' }));
  store.setSessionInstructions(child.id, 'Future persona');
  const ids = store.import(store.export()), restored = ids.map(id => store.get(id));
  const restoredRoot = restored.find(s => s.instructionSessionId === s.id);
  const restoredChild = restored.find(s => s.parentId === restoredRoot.id);
  assert.equal(restoredChild.config.instructions, 'Run persona');
  assert.equal(store.getInstructionSettings(restoredChild.id).instructions, 'Future persona');
  store.setSessionInstructions(restoredChild.id, 'Imported future');
  assert.equal(store.getInstructionSettings(child.id).instructions, 'Future persona');
  assert.equal(store.create(input({ parentId: restoredChild.id })).config.instructions, 'Imported future');
  const standaloneId = store.import({ ...store.export(), sessions: [store.get(child.id)] })[0];
  assert.equal(store.getInstructionSettings(standaloneId).instructions, 'Run persona');
});

test('legacy runs retain original routing and can branch into shared system instructions', t => {
  const store = storeFor(t), legacy = store.create(input({ instructions: 'Legacy persona' }));
  store.update(legacy.id, s => { delete s.systemInstructionsVersion; delete s.instructionSessionId; delete s.sessionInstructions; delete s.instructionOverride; });
  const restoredId = store.import({ ...store.export(), sessions: [store.get(legacy.id)] })[0];
  const restored = store.get(restoredId), context = contextFor(restored, 'draft', 'A');
  assert.equal(context.sharedInstructions, 'Legacy persona');
  assert.equal(restored.systemInstructionsVersion, undefined);
  assert(!instructionFor('draft').includes('SHARED SYSTEM INSTRUCTIONS'));
  const branch = store.create(input({ parentId: restoredId }));
  assert.equal(branch.config.instructions, 'Legacy persona');
  assert.equal(branch.systemInstructionsVersion, 1);
});

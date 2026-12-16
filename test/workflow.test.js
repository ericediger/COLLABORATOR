import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Workflow, usageSummary } from '../src/workflow.js';
import { demoResponse } from '../src/providers.js';
import { contextFor, planStatus } from '../src/context.js';
import { validateOutput, emptyOutput } from '../src/contracts.js';

const config = (extra = {}) => ({ title: 'Test proposal', brief: 'Write a useful proposal.', demo: true, models: { A: {}, B: {}, C: {} }, ...extra });
function fixture(t, transform, extra = {}) {
  const store = new Store(':memory:'); t.after(() => store.close());
  const calls = [];
  const client = { credentials: { get: () => 'test-key' }, call: async request => { calls.push(request); const output = demoResponse(request.stage, request.actor, request.context); const replacement = await transform?.(request, output); return { output: replacement || output, usage: { input: 10, output: 20 }, responseId: 'fixture' }; } };
  const workflow = new Workflow(store, client), session = store.create(config(extra));
  return { store, workflow, calls, id: session.id };
}
async function run(f) { f.workflow.start(f.id); await f.workflow.settle(f.id); return f.store.get(f.id); }

test('one cycle: independent contexts, crossed reviews, six calls, complete drafts', async t => {
  const f = fixture(t, null, { cycles: 1 }); const s = await run(f);
  assert.equal(s.status, 'complete'); assert.equal(s.stage, 'final'); assert.equal(f.calls.length, 6);
  const initial = f.calls.filter(c => c.stage === 'draft');
  assert.equal(initial[0].context.originalBrief, initial[1].context.originalBrief);
  for (const c of initial) assert.equal(c.context.peerDraft, undefined);
  for (const c of f.calls.filter(c => c.stage === 'review')) { assert.equal(c.context.reviewTarget, c.actor === 'A' ? 'B' : 'A'); assert.equal(c.context.peerReview, undefined); }
  for (const a of ['A','B']) { assert.equal(s.drafts[a].length, 2); assert.equal(s.reviews[a].target, a); assert.equal(s.drafts[a][1].dispositions[0].recommendationId, s.reviews[a].recommendations[0].id); }
});
test('full workflow: 12 calls at checkpoint, 14 at final, no third cycle', async t => {
  const f = fixture(t); let s = await run(f);
  assert.equal(s.status, 'checkpoint'); assert.equal(f.calls.length, 12);
  assert(s.plan.every(p => planStatus(p) === 'agreed'));
  for (const call of f.calls.filter(c => c.stage === 'opening')) { assert.equal(call.context.plan, undefined); assert.equal(call.context.discussion, undefined); }
  for (const call of f.calls.filter(c => c.stage === 'response')) assert(call.context.discussion.every(d => d.stage === 'opening'));
  await f.workflow.direct(f.id, { checkpoint: true, direction: 'Keep both approaches.' }); await f.workflow.settle(f.id); s = f.store.get(f.id);
  assert.equal(s.status, 'complete'); assert.equal(f.calls.length, 14);
  assert.equal(s.drafts.A.length, 3); assert.equal(s.drafts.B.length, 3);
  assert.throws(() => f.workflow.start(f.id), /Branch/);
});
test('failed peer is retried without repeating successful peer work', async t => {
  let failed = false;
  const f = fixture(t, request => { if (request.stage === 'draft' && request.actor === 'B' && !failed) { failed = true; throw new Error('Temporary error'); } }, { cycles: 1 });
  let s = await run(f); assert.equal(s.status, 'error'); assert.equal(s.drafts.A.length, 1);
  s = await run(f); assert.equal(s.status, 'complete');
  assert.equal(f.calls.filter(c => c.stage === 'draft' && c.actor === 'A').length, 1);
  assert.equal(f.calls.filter(c => c.stage === 'draft' && c.actor === 'B').length, 2);
});
test('repeated failure stops at three attempts', async t => {
  const f = fixture(t, r => { if (r.actor === 'A') throw new Error('Invalid request'); });
  for (let i=0;i<4;i++) await run(f);
  assert.equal(f.calls.filter(c => c.actor === 'A').length, 3);
  assert.match(f.store.get(f.id).error, /three-attempt/);
});
test('a proposal does not imply agreement and unilateral confirmation is insufficient', () => {
  const p = { votes: {} }; assert.equal(planStatus(p), 'proposed');
  p.votes.A = { decision: 'accept' }; assert.equal(planStatus(p), 'proposed');
  p.votes.B = { decision: 'reject' }; assert.equal(planStatus(p), 'disputed');
  p.votes.B = { decision: 'accept' }; assert.equal(planStatus(p), 'agreed');
});
test('new final-turn proposal stays unresolved and blocks automatic checkpoint', async t => {
  const f = fixture(t, (r,out) => { if(r.stage==='resolution' && r.actor==='A') out.proposals.push({text:'New last-minute change',scope:'both',rationale:'Not confirmed by either author'}); }, { autoCheckpoint: true });
  const s=await run(f); assert.equal(s.status,'checkpoint'); assert.equal(planStatus(s.plan.at(-1)),'proposed');
});
test('stale, unknown, and duplicate plan confirmations are rejected', () => {
  const output = emptyOutput(); const context = { plan: [{id:'p1',version:2}] };
  output.confirmations=[{itemId:'p1',version:1,decision:'accept',reason:'Yes'}];
  assert.throws(()=>validateOutput(output,'resolution',context),/stale/);
  output.confirmations[0].version=2; output.confirmations.push({...output.confirmations[0]});
  assert.throws(()=>validateOutput(output,'resolution',context),/duplicate/);
});
test('missing recommendation disposition fails validation', () => {
  const output=emptyOutput();output.draft='New draft';
  assert.throws(()=>validateOutput(output,'revise1',{peerReview:{recommendations:[{id:'r1'}]}}),/Every peer/);
});
test('captain call consumes discussion turn and delivers identical user direction', async t => {
  const f=fixture(t,(r,out)=>{if(r.stage==='opening'&&r.actor==='A')out.captainCall={question:'Which audience?',reason:'Scope affects the result',blocking:true,position:'Executives',options:['Executives: concise decision brief','Practitioners: detailed instructions']};});
  let s=await run(f);assert.equal(s.status,'waiting');assert.equal(s.stage,'opening');
  assert.throws(()=>f.workflow.start(f.id),/blocking/);
  const decision=s.decisions[0];await f.workflow.direct(f.id,{answers:[{id:decision.id,text:'Keep both audiences and make each candidate’s audience explicit.'}]});await f.workflow.settle(f.id);
  s=f.store.get(f.id);assert.equal(s.status,'checkpoint');assert.equal(f.calls.filter(c=>c.stage==='opening').length,2);
  const responses=f.calls.filter(c=>c.stage==='response');assert.deepEqual(responses[0].context.userClarifications,responses[1].context.userClarifications);
});
test('early blocking captain call causes incomplete stage to be re-evaluated after direction', async t => {
  let escalated=false;
  const f=fixture(t,(r,out)=>{if(r.stage==='draft'&&r.actor==='A'&&!escalated){escalated=true;out.draft='';out.captainCall={question:'Which audience?',reason:'Need a choice',blocking:true,position:'Executives',options:['Executives','Practitioners']};}},{cycles:1});
  let s=await run(f);assert.equal(s.status,'waiting');
  await f.workflow.direct(f.id,{answers:[{id:s.decisions[0].id,text:'Executives'}]});await f.workflow.settle(f.id);s=f.store.get(f.id);
  assert.equal(s.status,'complete');assert(f.calls.filter(c=>c.stage==='review').every(c=>c.context.peerDraft.length));
});
test('pause saves in-flight results without advancing, then resumes', async t => {
  let release;const gate=new Promise(r=>release=r);
  const f=fixture(t,async r=>{if(r.stage==='draft')await gate;},{cycles:1});
  f.workflow.start(f.id);f.workflow.pause(f.id);release();await f.workflow.settle(f.id);
  let s=f.store.get(f.id);assert.equal(s.status,'paused');assert.equal(s.stage,'draft');assert.equal(s.drafts.A.length,1);
  s=await run(f);assert.equal(s.status,'complete');assert.equal(f.calls.length,6);
});
test('stop prevents late successful responses from changing state but retains usage', async t => {
  let release;const gate=new Promise(r=>release=r);
  const f=fixture(t,async r=>{if(r.stage==='draft')await gate;});
  f.workflow.start(f.id);f.workflow.pause(f.id,true);release();await f.workflow.settle(f.id);
  const s=f.store.get(f.id);assert.equal(s.status,'stopped');assert.equal(s.drafts.A.length,0);assert(s.tasks.every(t=>t.status==='stale'));assert.equal(usageSummary(s).input,20);
});
test('request budget reserves both requests before sending a pair', async t => {
  const f=fixture(t,null,{maxCalls:7});const s=await run(f);
  assert.equal(s.status,'error');assert.equal(f.calls.length,6);assert.equal(s.tasks.length,6);assert.match(s.error,/request limit/);
});
test('context guard stops both calls without truncating shared inputs', async t => {
  const f=fixture(t);f.store.update(f.id,s=>{s.config.models.B.contextChars=10;});
  const s=await run(f);assert.equal(f.calls.length,0);assert.equal(s.tasks.length,0);assert.match(s.error,/No input was truncated/);
});
test('cost reservations include concurrent requests', async t => {
  const f=fixture(t);f.store.update(f.id,s=>{for(const m of Object.values(s.config.models)) {m.inputRate=100;m.outputRate=100;}s.config.costLimit=0.01;});
  const s=await run(f);assert.equal(f.calls.length,0);assert.equal(s.tasks.length,0);assert.match(s.error,/spending limit/);
});
test('adviser context excludes model IDs, history, initial preference, and selections', async t => {
  const f=fixture(t,null,{cycles:1});await run(f);
  f.store.update(f.id,s=>{s.preference='Candidate 1';s.config.models.A.model='secret-model-A';s.selected='A';});
  const c=contextFor(f.store.get(f.id),'compare','C');const serialized=JSON.stringify(c);
  assert(!serialized.includes('secret-model-A'));assert.equal(c.discussion,undefined);assert.equal(c.userPreference,undefined);assert.equal(c.selected,undefined);
  f.workflow.compare(f.id,'Compare');await f.workflow.settle(f.id);
  const s=f.store.get(f.id);assert.equal(s.selected,'A');assert.equal(s.drafts.A.length,2);assert.equal(s.comparison.length,2);
});
test('two-turn discussion is bounded and unconfirmed openings reach checkpoint', async t => {
  const f=fixture(t,null,{discussionTurns:2});const s=await run(f);
  assert.equal(s.status,'checkpoint');assert.equal(f.calls.length,10);assert(!f.calls.some(c=>c.stage==='response'));
});
test('restart recovery preserves completed work and marks in-flight outcome unknown', t => {
  const f=fixture(t);f.store.update(f.id,s=>{s.status='running';s.tasks.push({id:'interrupted',actor:'A',stage:'draft',status:'running',attempt:1});});
  f.store.recover();const s=f.store.get(f.id);assert.equal(s.status,'paused');assert.equal(s.tasks[0].status,'unknown');
});
test('workspace export/import keeps history and creates separate resumable copies', async t => {
  const f=fixture(t);const original=await run(f);const bundle=f.store.export();const ids=f.store.import(bundle);
  assert.equal(ids.length,1);assert.notEqual(ids[0],f.id);
  const restored=f.store.get(ids[0]);assert.equal(restored.status,'paused');assert.deepEqual(restored.drafts,original.drafts);assert.equal(restored.config.brief,original.config.brief);
  assert.equal(f.store.all().length,2);
});
test('invalid workspace import is rejected before any session is written', t => {
  const f=fixture(t);const bundle=f.store.export();bundle.sessions.push({...bundle.sessions[0],id:'invalid-stage-copy',stage:'execute-arbitrary-code'});
  assert.throws(()=>f.store.import(bundle),/Invalid session stage/);assert.equal(f.store.all().length,1);
});

test('output-limit diagnostics and original caps survive a successful retry of only the failed peer', async t => {
  let failed=false;
  const f=fixture(t, r=>{if(r.actor==='B'&&r.stage==='draft'&&!failed){failed=true;throw Object.assign(new Error('Output cap reached'),{errorCode:'output_limit',stopReason:'max_tokens',usage:{input:50,output:8192}});}}, {cycles:1});
  let s=await run(f);const failure=s.tasks.find(t=>t.actor==='B');
  assert.equal(failure.maxOutputTokens,8192);assert.equal(failure.stopReason,'max_tokens');assert.equal(failure.errorCode,'output_limit');
  f.store.update(f.id,s=>{s.config.maxOutputTokens=16384;});
  s=await run(f);assert.equal(s.status,'complete');
  assert.equal(s.tasks.find(t=>t.id===failure.id).maxOutputTokens,8192);
  assert.equal(s.tasks.find(t=>t.actor==='B'&&t.attempt===2).maxOutputTokens,16384);
  assert.equal(f.calls.filter(r=>r.actor==='A'&&r.stage==='draft').length,1);
});

test('unrestricted runs exceed old input, request, spending and retry caps without repeating a successful peer', async t => {
  let failures=0;
  const f=fixture(t,r=>{if(r.actor==='B'&&r.stage==='draft'&&failures++<4)throw new Error('Retry manually');}, {
    unrestricted:true,demo:false,cycles:1,maxCalls:6,costLimit:0.01,
    brief:'b'.repeat(150001),instructions:'i'.repeat(30001),
    models:{A:{provider:'openai',model:'gpt-6-astra',contextChars:10000},B:{provider:'anthropic',model:'claude-fable-5-1',contextChars:10000}}
  });
  for(let attempt=0;attempt<4;attempt++){
    const s=await run(f);assert.equal(s.status,'error');assert.equal(s.drafts.A.length,1);
    assert.equal(f.calls.filter(r=>r.actor==='B').length,attempt+1); // No automatic retries.
  }
  const s=await run(f);assert.equal(s.status,'complete');assert(s.tasks.length>6);
  assert.equal(s.config.maxCalls,null);assert.equal(s.config.maxOutputTokens,null);assert.equal(s.config.costLimit,null);
  assert.equal(f.calls.filter(r=>r.actor==='A'&&r.stage==='draft').length,1);
  assert(s.tasks.every(t=>t.reservation===null&&t.unrestricted));
  assert(f.calls.filter(r=>r.actor==='A').every(r=>r.maxOutputTokens===null));
  assert(f.calls.filter(r=>r.actor==='B').every(r=>r.maxOutputTokens===128000));
  const restored=f.store.get(f.store.import(f.store.export())[0]);assert.equal(restored.config.unrestricted,true);assert.equal(restored.config.maxOutputTokens,null);
});

test('complete provider output is accepted beyond old local string and array caps', () => {
  const output={...emptyOutput(),draft:'x'.repeat(250001),strengths:Array(201).fill('Useful')};
  assert.equal(validateOutput(output,'draft',{}),output);
});

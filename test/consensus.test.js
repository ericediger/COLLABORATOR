import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Workflow, usageSummary } from '../src/workflow.js';
import { demoResponse, buildRequest } from '../src/providers.js';
import { candidate, jointlyApproved, reviewSchema, validateConsensus } from '../src/consensus.js';
import { consensusMarkup } from '../public/consensus-view.js';

const objection={issue:'Audience is unclear',requirement:'Useful messaging for the stated audience',change:'Name the audience explicitly'};
const revision=out=>({...out,decision:'revise',reason:'The audience must be explicit to serve the brief.',objections:[objection]});
function fixture(t, mode='quick', transform) {
  const store=new Store(':memory:');t.after(()=>store.close());
  const calls=[];let versions=0;
  const client={credentials:{get:()=> 'fake'},call:async r=>{
    calls.push(r);let out=demoResponse(r.stage,r.actor,r.context);
    if(r.stage==='synthesize')out.draft=`# Shared version ${++versions}\n\nA coherent response for our intended audience.`;
    out=await transform?.(r,out) || out;
    return {output:out,usage:{input:10,output:20}};
  }};
  const s=store.create({title:'Consensus test',brief:'Clarify the audience and message.',instructions:'You are a copy editor.',mode,demo:true,unrestricted:true,models:{A:{},B:{}}});
  const workflow=new Workflow(store,client);
  return {store,workflow,calls,id:s.id};
}
async function run(f){f.workflow.start(f.id);await f.workflow.settle(f.id);return f.store.get(f.id);}

for(const [mode,count] of [['quick',5],['thorough',9]])test(`${mode} automatically produces one output approved by both models with no checkpoint`,async t=>{
  const f=fixture(t,mode),s=await run(f);
  assert.equal(s.status,'complete');assert.equal(s.stage,'final');assert(jointlyApproved(s));
  assert.equal(f.calls.length,count);assert.equal(s.decisions.length,0);
  assert.equal(s.consensus.versions.length,1);assert.equal(s.consensus.reviews.length,2);
  const reviews=f.calls.filter(r=>r.stage==='validate');
  assert.equal(reviews[0].system,reviews[1].system);
  assert.deepEqual(reviews[0].context.sharedDraft,reviews[1].context.sharedDraft);
  assert(reviews.every(r=>r.context.independentReviews===undefined && r.context.previousReviews===undefined));
  assert(reviews.every(r=>r.schema===reviewSchema));
  for(const provider of ['openai','anthropic']){
    const request=buildRequest({provider,model:'test'},'fake',reviews[0].system,reviews[0].context,8192,[],{schema:reviews[0].schema});
    assert.deepEqual(provider==='openai'?request.body.text.format.schema:request.body.output_config.format.schema,reviewSchema);
  }
  if(mode==='quick')assert(!f.calls.some(r=>r.stage==='review'));
  else assert(f.calls.filter(r=>r.stage==='review').every(r=>r.context.peerDraft && !r.context.ownDraft));
  const restored=f.store.get(f.store.import(f.store.export())[0]);assert(jointlyApproved(restored));assert.equal(candidate(restored).text,candidate(s).text);
});

test('ordinary objections are discussed, revised and approved again without user intervention',async t=>{
  const f=fixture(t,'quick',(r,out)=>r.actor==='B'&&r.context.sharedDraft?.text.includes('version 1')&&['validate','negotiate','reconcile'].includes(r.stage)?revision(out):out);
  const s=await run(f);assert.equal(s.status,'complete');assert.equal(s.decisions.length,0);assert.equal(s.consensus.versions.length,2);
  assert.equal(s.consensus.exchanges.length,4);assert.equal(s.consensus.reviews.length,4);
  assert.equal(f.calls.filter(r=>r.stage==='synthesize')[1].actor,'B');
  const rounds=f.calls.filter(r=>r.stage==='validate').map(r=>r.context.candidateId);
  assert.equal(rounds[0],rounds[1]);assert.equal(rounds[2],rounds[3]);assert.notEqual(rounds[0],rounds[2]);
  for(const r of f.calls.filter(r=>r.stage==='reconcile'))assert.equal(r.context.peerExchange.length,2);
  assert(jointlyApproved(s));
});

test('a strong unresolved dispute is escalated only after reciprocal discussion; the ruling is reviewed by both',async t=>{
  const f=fixture(t,'thorough',(r,out)=>{
    if(r.actor!=='B'||!r.context.sharedDraft?.text.includes('version 1'))return out;
    if(['validate','negotiate'].includes(r.stage))return revision(out);
    if(r.stage==='reconcile')return {...revision(out),decision:'arbitrate',question:'Should the message target buyers or operators?',options:['Buyers: emphasize the purchase decision.','Operators: emphasize daily execution.']};
    return out;
  });
  let s=await run(f);assert.equal(s.status,'waiting');assert.equal(s.stage,'reconcile');assert(!jointlyApproved(s));
  assert.equal(s.decisions.length,1);assert.equal(s.decisions[0].positions.length,2);
  assert.equal(f.calls.filter(r=>r.stage==='negotiate').length,2);assert.equal(f.calls.filter(r=>r.stage==='reconcile').length,2);
  await f.workflow.direct(f.id,{answers:[{id:s.decisions[0].id,text:'Target operators.'}]});await f.workflow.settle(f.id);
  s=f.store.get(f.id);assert.equal(s.status,'complete');assert(jointlyApproved(s));
  const last=f.calls.filter(r=>r.stage==='validate').slice(-2);assert(last.every(r=>r.context.userClarifications.some(c=>c.text.includes('Target operators.'))));
  assert.equal(s.decisions.length,1);assert.equal(s.consensus.versions.length,2);
});

test('approval cannot substitute another version, rewrite the candidate, hide objections, or escalate early',()=>{
  const base={draft:'',summary:'',candidateId:'current',decision:'approve',reason:'Satisfies the audience and messaging requirements.',objections:[],question:'',options:[]};
  for(const out of [{...base,candidateId:'older'},{...base,draft:'replacement'},{...base,decision:'approve',objections:[objection]}]){
    assert.throws(()=>validateConsensus(out,'validate',{candidateId:'current'}));
  }
  assert.throws(()=>validateConsensus({...revision(base),decision:'arbitrate',question:'Pick one?',options:['One','Two']},'negotiate',{candidateId:'current'}),/Arbitration requires/);
});

test('essential missing information pauses safely and both reviewers receive the clarification',async t=>{
  let requested=false;
  const f=fixture(t,'quick',(r,out)=>{
    if(r.stage==='synthesize'&&!requested){requested=true;return {...out,draft:'',decision:'clarify',reason:'The assignment names neither audience.',question:'Who is the audience?',options:[]};}
    return out;
  });
  let s=await run(f);assert.equal(s.status,'waiting');assert(!jointlyApproved(s));assert.equal(s.consensus.versions.length,0);
  await f.workflow.direct(f.id,{answers:[{id:s.decisions[0].id,text:'Operations leaders.'}]});await f.workflow.settle(f.id);
  s=f.store.get(f.id);assert(jointlyApproved(s));
  assert(f.calls.filter(r=>r.stage==='validate').every(r=>r.context.userClarifications.some(c=>c.text.includes('Operations leaders.'))));
});

test('thorough review routes selected document content identically through synthesis and validation',async t=>{
  const f=fixture(t,'thorough');
  const project=f.store.projects.create('Reference');
  // Use the same tested ingestion path as uploads before freezing selection.
  const {readUpload}=await import('../src/files.js');
  const file=f.store.projects.add(project.id,await readUpload({name:'reference.txt',data:Buffer.from('Required source evidence').toString('base64')}));
  const s=f.store.create({title:'Evidence review',brief:'Use the source.',mode:'thorough',demo:true,unrestricted:true,projectId:project.id,fileIds:[file.id]});
  f.id=s.id;const result=await run(f);assert(jointlyApproved(result));
  const shared=f.calls.filter(r=>['synthesize','validate'].includes(r.stage));assert.equal(shared.length,3);
  assert(shared.every(r=>r.context.projectFiles[0].text==='Required source evidence'));
});

test('failed final reviewer resumes without charging the successful reviewer again',async t=>{
  let failed=false;
  const f=fixture(t,'quick',(r,out)=>{if(r.stage==='validate'&&r.actor==='B'&&!failed){failed=true;throw new Error('Temporary failure');}return out;});
  let s=await run(f);assert.equal(s.status,'error');assert.equal(s.consensus.reviews.length,1);assert(!jointlyApproved(s));
  s=await run(f);assert.equal(s.status,'complete');assert.equal(f.calls.filter(r=>r.stage==='validate'&&r.actor==='A').length,1);
  assert.equal(s.consensus.versions.length,1);
});

test('stakeholder direction invalidates in-flight reviews and requires approval of a new version',async t=>{
  let release,entered;
  const started=new Promise(resolve=>{entered=resolve;});let delayed=true;
  const f=fixture(t,'quick',async(r,out)=>{
    if(r.stage==='validate'&&r.actor==='B'&&delayed){delayed=false;entered();await new Promise(resolve=>{release=resolve;});}
    return out;
  });
  f.workflow.start(f.id);await started;
  const oldId=candidate(f.store.get(f.id)).id;
  const direction=f.workflow.direct(f.id,{direction:'Use a warmer tone.'});release();await direction;await f.workflow.settle(f.id);
  const s=f.store.get(f.id);assert.equal(s.status,'complete');assert.notEqual(candidate(s).id,oldId);
  assert(s.tasks.some(t=>t.actor==='B'&&t.stage==='validate'&&t.status==='stale'));
  assert.equal(s.consensus.reviews.filter(r=>r.candidateId===candidate(s).id).length,2);assert(jointlyApproved(s));
});

test('quick bounce rejects documents and references, including inherited project selection',t=>{
  const f=fixture(t);
  const config={title:'Quick',brief:'Message',mode:'quick',demo:true};
  assert.throws(()=>f.store.create({...config,fileIds:['document']}),/prompt only/);
  assert.throws(()=>f.store.create({...config,references:'Supporting documents'}),/prompt only/);
  const project=f.store.projects.create('Documents');
  f.store.setProjectSettings(f.id,project.id);
  const child=f.store.create({...config,parentId:f.id});assert.equal(child.projectId,null);assert.deepEqual(child.fileIds,[]);
});

test('legacy continuation preserves drafts and task history and removes routine checkpoints',async t=>{
  const f=fixture(t,'thorough');
  f.store.update(f.id,s=>{delete s.consensus;s.config.mode=null;s.config.autoCheckpoint=false;});
  const old=await run(f);assert.equal(old.stage,'checkpoint');
  const continued=f.workflow.enableConsensus(f.id);assert.deepEqual(continued.drafts,old.drafts);assert.deepEqual(continued.tasks,old.tasks);assert.equal(continued.status,'paused');
  const s=await run(f);assert.equal(s.status,'complete');assert(jointlyApproved(s));
  assert.equal(f.calls.filter(r=>r.stage==='draft').length,2);
  assert(f.calls.filter(r=>r.stage==='validate').every(r=>r.context.userClarifications.some(c=>c.type==='workflow-amendment')));
});

test('backup rejects false final consensus and tampered shared text atomically',async t=>{
  const f=fixture(t);await run(f);
  for(const change of [s=>s.consensus.reviews.pop(),s=>{s.consensus.versions[0].text='Changed after approval';}]){
    const bundle=f.store.export();change(bundle.sessions[0]);assert.throws(()=>f.store.import(bundle));assert.equal(f.store.all().length,1);
  }
});

test('consensus view shows a single output and approval reasons without a candidate chooser',async t=>{
  const f=fixture(t),s=await run(f);s.usage=usageSummary(s);
  const html=consensusMarkup(s,{e:String,names:{demo:'Practice'},date:String,history:'HISTORY',files:'FILES'});
  assert(html.includes('Agreed output'));assert(html.includes('Export agreed output'));assert(!html.includes('data-select'));assert(!html.includes('FILES'));assert(!html.includes('Send to both & continue'));
});

test('a replacement-draft response remains a technical failure with diagnostic JSON, never an accepted approval',async t=>{
  let bad=true;
  const f=fixture(t,'quick',(r,out)=>{
    if(r.stage==='validate'&&r.actor==='B'&&bad){bad=false;return {...out,draft:r.context.sharedDraft.text};}
    if(r.stage==='validate'){delete out.draft;}
    return out;
  });
  let s=await run(f);assert.equal(s.status,'error');assert.equal(s.decisions.length,0);assert(!jointlyApproved(s));
  const failed=s.tasks.find(t=>t.status==='failed');assert.equal(failed.errorCode,'review_format');assert(failed.rejectedOutput.draft);assert.equal(s.consensus.reviews.length,1);
  s=await run(f);assert(jointlyApproved(s));assert.equal(f.calls.filter(r=>r.stage==='validate'&&r.actor==='A').length,1);
});

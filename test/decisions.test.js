import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { cleanConfig } from '../src/contracts.js';
import { Workflow, usageSummary } from '../src/workflow.js';
import { candidate, isDirected, jointlyApproved, roundLimit } from '../src/consensus.js';
import { demoResponse, ProviderClient } from '../src/providers.js';
import { runPresets } from '../public/models.js';
import { consensusMarkup } from '../public/consensus-view.js';
import { attentionFor } from '../src/facilitator.js';

const base={title:'Pilot',brief:'Recommend an audience.',unrestricted:true,...runPresets.deep};
const change=(issue)=>({issue,requirement:'Pick an audience',change:'Focus on operators'});
function fixture(t,{maxRounds,repeat,approve=Infinity,mode='thorough'}={}) {
  const store=new Store(':memory:');
  t.after(()=>store.close());
  const {id}=store.create({...base,maxRounds,mode});
  const calls=[];
  let version=0;
  const client={credentials:{get:()=> 'mock'},call:async r=>{
    calls.push(r);
    if(calls.length>40)throw new Error('Unexpected loop');
    const out=demoResponse(r.stage,r.actor,r.context);
    if(r.stage==='synthesize'){
      version++;
      out.draft=repeat==='draft'?(version===1?'Same draft':'Same    draft'):`Version ${version}`;
      out.summary=`Integrated revision ${version}`;
    }else if(r.stage==='validate'&&r.actor==='B'&&version<approve){
      const issue=repeat==='issue'?(version===1?'Unclear audience?':'UNCLEAR   audience.'):'Audience '+version;
      Object.assign(out,{decision:'revise',reason:'Needs precision',objections:[change(issue)]});
    }
    return {output:out,usage:{input:2,output:3}};
  }};
  const flow=new Workflow(store,client);
  return {store,flow,id,calls,get:()=>store.get(id),run:async()=>{flow.start(id);await flow.settle(id);return store.get(id);}};
}
const action=(s,kind='adopt')=>({
  decisionId:s.decisions.at(-1).id, hash:candidate(s).hash, candidateId:candidate(s).id,
  action:kind, reason:'We need the current scope for the pilot.'
});

test('three rounds by default stop despite changing wording, and a pause cannot bypass a ruling',async t=>{
  const f=fixture(t),s=await f.run();
  assert.equal(s.config.maxRounds,3);
  assert.equal(s.consensus.versions.length,3);
  assert.equal(f.calls.length,23);
  assert.equal(s.status,'waiting');
  assert.equal(s.decisions[0].trigger,'limit');
  assert.equal(s.decisions[0].positions.length,2);
  assert.equal(s.decisions[0].candidateId,candidate(s).id);
  assert.equal(f.calls.find(r=>r.actor==='B').maxOutputTokens,128000);
  assert.deepEqual(f.calls.filter(r=>r.stage==='synthesize').map(r=>r.actor),['A','B','A']);
  f.flow.pause(f.id);
  assert.throws(()=>f.flow.start(f.id),/blocking/);
  assert.equal(f.calls.length,23);
});

test('one to ten whole synthesis rounds, counted independently of research steps',async t=>{
  for(const maxRounds of [0,11,2.5,'NaN'])assert.throws(()=>cleanConfig({...base,maxRounds}));
  const f=fixture(t,{maxRounds:1,mode:'quick'});
  f.store.update(f.id,s=>{s.consensus.round=5;});
  const s=await f.run();
  assert.equal(candidate(s).round,5);
  assert.equal(s.status,'waiting');assert.equal(s.decisions[0].trigger,'limit');
  assert.equal(f.calls.length,5);
});

for(const [repeat,trigger] of [['draft','unchanged'],['issue','repeated']]){
  test('automatic pause on repeated '+repeat+' without an explicit model arbitration request',async t=>{
    const f=fixture(t,{repeat,maxRounds:8});
    const s=await f.run();
    assert.equal(s.status,'waiting');assert.equal(s.decisions.at(-1).trigger,trigger);
    assert.equal(f.calls.length,16);assert(!jointlyApproved(s));assert(!isDirected(s));
    assert(s.decisions.at(-1).options.includes('Focus on operators'));
    assert.equal(attentionFor(s).kind,'decision');
  });
}

test('fresh approvals take priority over repetition and the round limit',async t=>{
  const f=fixture(t,{maxRounds:2,repeat:'draft',approve:2});
  const s=await f.run();
  assert(jointlyApproved(s));assert.equal(s.stage,'final');assert.equal(s.decisions.length,0);
  assert.equal(s.consensus.reviews.length,4);
});

test('an extension unlocks one version only, stale or duplicate confirmations cannot adopt',async t=>{
  const f=fixture(t,{maxRounds:1}),s=await f.run();
  const stale=action(s);
  f.flow.decide(f.id,action(s,'extend'));await f.flow.settle(f.id);
  const updated=f.get();
  assert.equal(roundLimit(updated),2);assert.equal(updated.decisions.at(-1).trigger,'reviewed');
  assert.equal(updated.status,'waiting');assert.equal(f.calls.length,12);
  assert.throws(()=>f.flow.decide(f.id,stale),/no longer current/);
  for (const field of ['candidateId','hash','decisionId','action','reason']) {
    assert.throws(()=>f.flow.decide(f.id,{...action(updated),[field]:''}));
  }
  const chosen=f.flow.decide(f.id,action(updated));
  assert.throws(()=>f.flow.decide(f.id,action(updated)),/no longer current/);
  assert(isDirected(chosen));assert(!jointlyApproved(chosen));assert.equal(chosen.stage,'final');
  assert.equal(f.calls.length,12);assert.equal(candidate(chosen).text,'Version 2');
  assert.equal(chosen.consensus.reviews.at(-1).decision,'revise');
  assert.match(attentionFor(chosen).detail,/reservations/);
  assert.throws(()=>f.flow.start(f.id),/complete/);
});

test('a ruling creates one new version and returns outstanding concerns to the user',async t=>{
  const f=fixture(t,{repeat:'issue'}),s=await f.run();
  await f.flow.direct(f.id,{answers:[{id:s.decisions[0].id,text:'Use operators.'}]});
  await f.flow.settle(f.id);
  const updated=f.get();
  assert.equal(updated.status,'waiting');
  assert.equal(updated.decisions[1].trigger,'reviewed');
  assert(f.calls.slice(-3).every(r=>r.context.userClarifications.some(x=>x.text.includes('Use operators.'))));
  assert.deepEqual(f.calls.slice(-3).map(r=>r.stage),['synthesize','validate','validate']);
  assert(!isDirected(updated));assert(!jointlyApproved(updated));
});

test('backup preserves choices and reservations and rejects forged directed outcomes',async t=>{
  const f=fixture(t,{maxRounds:1}),pending=await f.run();
  const imported=f.store.import(f.store.export())[0];
  const saved=f.flow.decide(imported,action(pending));
  assert(isDirected(saved));
  const bundle=f.store.export();
  const index=bundle.sessions.findIndex(r=>r.id===imported);
  assert(isDirected(f.store.get(f.store.import(bundle)[index])));
  for(const change of [
    c=>c.consensus.directed.hash='bad',c=>c.consensus.reviews.pop(),
    c=>c.decisions[0].answer='',c=>c.decisions[0].answered=false,
    c=>c.consensus.reviews[0].stage='negotiate',c=>c.consensus.versions[0].text='Rewritten',
    c=>c.consensus.directed.decisionId='unknown',c=>c.consensus.extraRounds=1000
  ]){
    const copy=structuredClone(bundle);
    change(copy.sessions[index]);assert.throws(()=>f.store.import(copy));
  }
});

test('all result views distinguish user decisions, reviews, changes and history',async t=>{
  const f=fixture(t,{repeat:'issue'});
  const s=await f.run(),chosen=f.flow.decide(f.id,action(s));
  const html=tab=>consensusMarkup({...chosen,usage:usageSummary(chosen)},{tab,e:String,date:String,names:{},files:'',history:()=> 'FULL HISTORY'});
  assert.match(html('answer'),/User-directed answer/);
  assert.doesNotMatch(html('answer'),/Both models approved|Agreed output|Jointly approved/);
  assert.match(html('changes'),/Integrated revision 2/);
  assert.match(html('disagreements'),/Focus on operators/);
  assert.match(html('disagreements'),/We need the current scope/);
  assert.match(html('history'),/FULL HISTORY/);
});

test('invalid peer authentication blocks both paid calls with no submitted prompt',async t=>{
  const store=new Store(':memory:');t.after(()=>store.close());
  const {id}=store.create(base);
  const calls=[];
  const client=new ProviderClient({get:()=> 'mock'},async(url,options)=>{
    calls.push({url,body:options.body});
    return new Response('mock',{status:url.includes('anthropic')?401:200});
  });
  const flow=new Workflow(store,client);
  flow.start(id);await flow.settle(id);
  assert.equal(store.get(id).status,'error');assert.match(store.get(id).error,/Anthropic.*401/);
  assert.equal(store.get(id).tasks.length,0);
  assert.equal(calls.length,2);assert(calls.every(c=>c.url.includes('/models/')&&!c.body));
});

test('read-restricted provider keys can still generate',async()=>{
  const client=new ProviderClient({get:()=> 'mock'},async()=>new Response('',{status:403}));
  await client.checkAuthentication(base.models.B);
});

test('paired generation time is counted once and excludes idle time',()=>{
  const ts=n=>new Date(n).toISOString();
  const tasks=[[1,12],[2,20],[30,32]].map(([start,end])=>({started:ts(start),finished:ts(end)}));
  assert.equal(usageSummary({tasks,config:base}).activeMs,21);
});

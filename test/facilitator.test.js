import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Workflow } from '../src/workflow.js';
import { Facilitator, stateToken, attentionFor } from '../src/facilitator.js';
import { ProviderClient, demoResponse } from '../src/providers.js';
import { facilitatorMarkup } from '../public/facilitator-view.js';

function fixture(t){
 const store=new Store(':memory:');t.after(()=>store.close());let chats=0;const calls=[];
 const client={credentials:{get:()=> 'fake'},facilitate:async context=>{chats++;return {text:`Snapshot ${context.stage}: ${context.attention.detail}`,usage:{input:10,output:20}};},call:async r=>{calls.push(r);return {output:demoResponse(r.stage,r.actor,r.context),usage:{input:0,output:0}};}};
 const workflow=new Workflow(store,client),facilitator=new Facilitator(store,workflow,client);
 const s=store.create({title:'Chat',brief:'Improve this message.',mode:'quick',demo:false,unrestricted:true,models:{A:{provider:'openai',model:'gpt-6-astra'},B:{provider:'anthropic',model:'claude-fable-5-1'}}});
 return {store,client,workflow,facilitator,id:s.id,calls,chats:()=>chats};
}

test('facilitator questions persist without changing the workflow or sending guidance',async t=>{
 const f=fixture(t),before=f.store.get(f.id);
 await f.facilitator.ask(f.id,'What is going on?');const s=f.store.get(f.id);
 assert.equal(s.stage,before.stage);assert.equal(s.status,before.status);assert.deepEqual(s.clarifications,[]);assert.equal(f.calls.length,0);
 assert.equal(s.facilitator.messages.length,2);assert.equal(s.facilitator.requests[0].status,'completed');assert.equal(f.chats(),1);
 assert.equal(f.facilitator.active.size,0);
 const restored=f.store.get(f.store.import(f.store.export())[0]);assert.equal(restored.facilitator.messages[1].text,s.facilitator.messages[1].text);
});

test('only explicit stakeholder guidance reaches both authors verbatim and invalidates stale requests',async t=>{
 const f=fixture(t),before=f.store.get(f.id),token=stateToken(before);
 await f.facilitator.direct(f.id,'Target operations leaders, not consumers.',token);await f.workflow.settle(f.id);
 const s=f.store.get(f.id);assert.equal(s.status,'complete');assert.equal(f.chats(),0);
 assert(f.calls.filter(r=>r.stage==='draft').every(r=>r.context.userClarifications.some(c=>c.text==='Target operations leaders, not consumers.')));
 assert.equal(s.facilitator.messages[0].intent,'guidance');assert.equal(s.facilitator.messages[0].text,'Target operations leaders, not consumers.');
 await assert.rejects(()=>f.facilitator.direct(f.id,'Unexpected duplicate',token),/state changed/);
 assert.equal(s.clarifications.length,1);
});

test('a facilitator can discuss but cannot resolve pending arbitration through a chat reply',async t=>{
 const f=fixture(t);f.store.update(f.id,s=>{s.status='waiting';s.decisions.push({id:'dispute',question:'Which audience?',blocking:true,answered:false});});
 await f.facilitator.ask(f.id,'What do you recommend?');let s=f.store.get(f.id);assert.equal(s.status,'waiting');assert(!s.decisions[0].answered);
 await f.facilitator.direct(f.id,'Operations leaders.',stateToken(s));await f.workflow.settle(f.id);
 s=f.store.get(f.id);assert.equal(s.decisions[0].answer,'Operations leaders.');assert.equal(s.status,'complete');
});

test('missing keys and failed chat responses leave collaborators untouched and expose no raw provider payload',async t=>{
 const f=fixture(t);f.client.credentials.get=()=>'';
 await assert.rejects(()=>f.facilitator.ask(f.id,'Explain'),/Gemini API key/);assert.equal(f.store.get(f.id).facilitator,undefined);
 f.client.credentials.get=()=> 'fake';f.client.facilitate=async()=>{throw new Error('Facilitator unavailable');};
 await f.facilitator.ask(f.id,'Explain');const s=f.store.get(f.id);assert.equal(s.status,'ready');assert.equal(s.tasks.length,0);assert.equal(s.facilitator.requests[0].status,'failed');
});

test('Gemini adapter uses the exact facilitator model, header auth and final text only',async()=>{
 const requests=[];
 const client=new ProviderClient({get:()=> 'FAKE_SECRET'},async(url,options)=>{
  requests.push({url,options});return new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{thought:true,text:'PRIVATE_THINKING'},{text:'There is a technical error.'}]}}],usageMetadata:{promptTokenCount:15,candidatesTokenCount:10,thoughtsTokenCount:5}}));
 });
 const result=await client.facilitate({status:'error'},new AbortController().signal);
 assert.equal(result.text,'There is a technical error.');assert.equal(result.usage.output,15);assert(!JSON.stringify(result).includes('PRIVATE_THINKING'));
 assert(requests[0].url.endsWith('/gemini-3.8-flash:generateContent'));assert(!requests[0].url.includes('FAKE_SECRET'));assert.equal(requests[0].options.headers['x-goog-api-key'],'FAKE_SECRET');
 assert.equal(JSON.parse(requests[0].options.body).tools,undefined);
 const bad=new ProviderClient({get:()=> 'FAKE_SECRET'},async()=>new Response('FAKE_SECRET',{status:403}));
 await assert.rejects(()=>bad.facilitate({},new AbortController().signal),e=>e.message.includes('403')&&!e.message.includes('FAKE_SECRET'));
});

test('technical errors and stakeholder decisions are labeled separately without asking Gemini to classify them',t=>{
 const f=fixture(t);let s=f.store.get(f.id);s.status='error';s.error='Review format';assert.equal(attentionFor(s).kind,'technical');
 s.status='waiting';s.decisions.push({id:'one',question:'Audience?',answered:false});assert.equal(attentionFor(s).kind,'decision');
 const escape=v=>String(v??'').replaceAll('<','&lt;').replaceAll('"','&quot;');
 s.facilitator={requests:[],messages:[{role:'assistant',text:'<script>attack()</script>'}]};s.attention=attentionFor(s);s.stateToken=stateToken(s);
 const html=facilitatorMarkup(s,escape);assert(!html.includes('<script>'));assert(html.includes('Ask facilitator'));assert(html.includes('Send to both & continue'));
});

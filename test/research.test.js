import test from 'node:test';
import assert from 'node:assert/strict';
import { ProviderClient, demoResponse } from '../src/providers.js';
import { Store } from '../src/store.js';
import { Workflow } from '../src/workflow.js';
import { jointlyApproved, candidate, reviewSchema } from '../src/consensus.js';
import { safeSources } from '../src/research.js';

function stream(content,stop_reason='end_turn'){
 const events=[{type:'message_start',message:{id:'research-response',usage:{input_tokens:10,output_tokens:1}}}];
 content.forEach((block,index)=>events.push({type:'content_block_start',index,content_block:block},{type:'content_block_stop',index}));
 events.push({type:'message_delta',delta:{stop_reason},usage:{output_tokens:20,server_tool_use:{web_search_requests:1}}},{type:'message_stop'});
 return new Response(events.map(e=>`data: ${JSON.stringify(e)}\n\n`).join(''));
}
const source={type:'web_search_result',url:'https://example.com/filing',title:'Official filing'};
const request=provider=>({model:{provider,model:provider==='anthropic'?'claude-fable-5-1':'gpt-6-astra'},system:'Research',context:{originalBrief:'Find the filing'},stage:'research',maxOutputTokens:128000,unrestricted:true,signal:new AbortController().signal});

test('OpenAI hosted search uses free text, records provider sources and rejects uncited simulated research',async()=>{
 let includeSource=true;
 const client=new ProviderClient({get:()=> 'fake'},async(url,options)=>{
  const body=JSON.parse(options.body);assert.equal(body.tools[0].type,'web_search');assert.equal(body.stream,true);assert.equal(body.text,undefined);assert.equal(body.tool_choice,'required');assert.equal(body.store,false);
  return new Response(JSON.stringify({id:'openai-research',status:'completed',output:[{type:'web_search_call',action:{sources:includeSource?[source]:[]}},{type:'message',content:[{type:'output_text',text:'Dated evidence report'}]}],usage:{input_tokens:10,output_tokens:20}}));
 });
 const result=await client.call(request('openai'));assert.equal(result.output.summary,'Dated evidence report');assert.equal(result.sources[0].url,source.url);assert.equal(result.searches,1);
 includeSource=false;await assert.rejects(()=>client.call(request('openai')),/no verifiable web-search sources/);
 assert.deepEqual(safeSources([{url:'javascript:alert(1)'},source,source]),[{url:source.url,title:source.title}]);
});

test('Claude search preserves exact pause-turn blocks transiently and shares only reports, links and usage',async()=>{
 let calls=0;
 const paused=[{type:'thinking',thinking:'PRIVATE_THOUGHT',signature:'PRIVATE_SIGNATURE'},{type:'server_tool_use',id:'search1',name:'web_search',input:{query:'Official filing'}},{type:'web_search_tool_result',tool_use_id:'search1',content:[source]}];
 const client=new ProviderClient({get:()=> 'fake'},async(url,options)=>{
  const body=JSON.parse(options.body);assert.equal(body.tools[0].type,'web_search_20250305');assert.equal(body.output_config.format,undefined);assert.equal(body.stream,true);
  if(!calls++)return stream(paused,'pause_turn');
  assert.deepEqual(body.messages[1],{role:'assistant',content:paused});
  return stream([{type:'text',text:'Research finding with evidence.',citations:[{type:'web_search_result_location',url:source.url,title:source.title,cited_text:'Finding'}]}]);
 });
 const result=await client.call(request('anthropic'));assert.equal(result.providerRequests,2);assert.equal(result.usage.output,40);assert.equal(result.sources.length,1);
 assert(!JSON.stringify(result).includes('PRIVATE_'));
});

test('tool failures and interrupted research cannot be accepted as completed evidence',async()=>{
 const client=new ProviderClient({get:()=> 'fake'},async()=>stream([{type:'web_search_tool_result',content:{type:'web_search_tool_result_error',error_code:'unavailable'}},{type:'text',text:'Unable to search'}]));
 await assert.rejects(()=>client.call(request('anthropic')),e=>e.errorCode==='research_error'&&e.message.includes('search tool failed'));
 const broken=new ProviderClient({get:()=> 'fake'},async()=>{throw new TypeError('private raw network detail');});
 await assert.rejects(()=>broken.call(request('openai')),e=>e.unknown===true&&e.usage===null&&!e.message.includes('private raw'));
});

function fixture(t,transform){
 const store=new Store(':memory:');t.after(()=>store.close());const calls=[];
 const client={credentials:{get:()=> 'fake'},call:async r=>{calls.push(r);await transform?.(r);const output=demoResponse(r.stage,r.actor,r.context);if(r.stage==='validate')delete output.draft;return {output,usage:{input:1,output:2},sources:r.stage==='research'?[{url:source.url,title:source.title}]:undefined,searches:1,providerRequests:1};}};
 const workflow=new Workflow(store,client);
 const s=store.create({title:'Research',brief:'Research current evidence.',mode:'thorough',webResearch:true,demo:true,unrestricted:true});
 return {store,workflow,calls,id:s.id};
}
async function run(f){f.workflow.start(f.id);await f.workflow.settle(f.id);return f.store.get(f.id);}

test('both research results are saved and shared identically; a failed researcher retries without repeating its peer',async t=>{
 let failed=false;const f=fixture(t,r=>{if(r.stage==='research'&&r.actor==='B'&&!failed){failed=true;throw new Error('Search unavailable');}});
 let s=await run(f);assert.equal(s.status,'error');assert.equal(s.research.length,1);assert.equal(f.calls.length,2);
 s=await run(f);assert(jointlyApproved(s));assert.equal(s.research.length,2);assert.equal(f.calls.filter(r=>r.stage==='research'&&r.actor==='A').length,1);
 const drafts=f.calls.filter(r=>r.stage==='draft');assert.deepEqual(drafts[0].context.sharedResearch,drafts[1].context.sharedResearch);assert.equal(drafts[0].context.sharedResearch.length,2);
 assert(drafts.every(r=>!r.system.includes('No external research or tools are available.')));
 const validation=f.calls.filter(r=>r.stage==='validate');assert(validation.every(r=>r.schema===reviewSchema&&!Object.hasOwn(r.schema.properties,'draft')));
 const restored=f.store.get(f.store.import(f.store.export())[0]);assert.equal(restored.research.length,2);
});

test('enabling research on an existing failed review preserves history but obtains fresh approvals',async t=>{
 const f=fixture(t,r=>{if(r.stage==='validate'&&r.actor==='B'&&!r.context.sharedResearch.length)throw new Error('Needs sources');});
 f.store.update(f.id,s=>{s.config.webResearch=false;s.stage='draft';});
 let s=await run(f);assert.equal(s.status,'error');const oldId=candidate(s).id,oldTasks=s.tasks.length;
 f.workflow.enableResearch(f.id);assert.equal(f.store.get(f.id).tasks.length,oldTasks);
 s=await run(f);assert(jointlyApproved(s));assert.notEqual(candidate(s).id,oldId);assert.equal(s.research.length,2);
 assert.equal(f.calls.filter(r=>r.stage==='draft').length,2);
});

test('repeated search continuation pauses have a finite ceiling',async()=>{
  let calls=0;
  const client=new ProviderClient({get:()=> 'mock'},async()=>{
    calls++;
    if(calls>3)throw new Error('Too many requests');
    return stream([{type:'text',text:'Researching'}],'pause_turn');
  });
  await assert.rejects(()=>client.call(request('anthropic')),e=>e.providerRequests===3&&e.message.includes('three times'));
  assert.equal(calls,3);
});

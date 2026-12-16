import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Credentials, buildRequest, parseResponse, ProviderClient, readAnthropicStream } from '../src/providers.js';
import { emptyOutput } from '../src/contracts.js';

test('each adapter calls its provider directly with provider-specific authentication', () => {
  const reqs=['openai','anthropic'].map(provider=>buildRequest({provider,model:'test-model'},'test-secret','Instructions',{brief:'Brief'},2048));
  assert.equal(reqs[0].url,'https://api.openai.com/v1/responses');assert.equal(reqs[0].headers.Authorization,'Bearer test-secret');assert.equal(reqs[0].body.store,false);assert.equal(reqs[0].body.text.format.strict,true);
  assert.equal(reqs[1].url,'https://api.anthropic.com/v1/messages');assert.equal(reqs[1].headers['x-api-key'],'test-secret');assert.equal(reqs[1].body.output_config.format.type,'json_schema');
});
test('provider adapters extract only final text and normalize usage', () => {
  const text=JSON.stringify(emptyOutput());
  const a=parseResponse('openai',{status:'completed',output:[{type:'reasoning',summary:[]},{type:'message',content:[{type:'output_text',text}]}],usage:{input_tokens:4,output_tokens:5}});assert.equal(a.usage.output,5);
  const b=parseResponse('anthropic',{stop_reason:'end_turn',content:[{type:'thinking',thinking:'not retained'},{type:'text',text}],usage:{input_tokens:4,output_tokens:5,cache_read_input_tokens:2}});assert.equal(b.usage.input,6);
});
test('truncated outputs fail while preserving usage', () => {
  assert.throws(()=>parseResponse('openai',{status:'incomplete',output:[],usage:{input_tokens:5,output_tokens:10}}),err=>err.usage.input===5 && /incomplete/.test(err.message));
});
test('credential status and provider errors never expose saved keys', async t => {
  const dir=mkdtempSync(join(tmpdir(),'collaborator-keys-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const credentials=new Credentials(dir,{});credentials.set('openai','private-test-key',true);
  assert(!JSON.stringify(credentials.status()).includes('private-test-key'));
  assert.equal(statSync(join(dir,'credentials.json')).mode&0o777,0o600);
  assert.equal(new Credentials(dir,{}).get('openai'),'private-test-key');
  const client=new ProviderClient(credentials,async()=>new Response(JSON.stringify({error:{message:'private-test-key'}}),{status:401}));
  await assert.rejects(()=>client.call({model:{provider:'openai',model:'model'},system:'',context:{},maxOutputTokens:1024,signal:new AbortController().signal}),err=>!err.message.includes('private-test-key')&&err.message.includes('401'));
  credentials.set('openai','memory-only');assert.equal(new Credentials(dir,{}).get('openai'),'');assert(!readFileSync(join(dir,'credentials.json'),'utf8').includes('memory-only'));
});
test('network interruption is marked as an unknown provider outcome', async () => {
  const client=new ProviderClient({get:()=> 'test'},async()=>{throw new Error('socket closed');});
  await assert.rejects(()=>client.call({model:{provider:'openai',model:'model'},system:'',context:{},maxOutputTokens:1024,signal:new AbortController().signal}),err=>err.unknown===true);
});


test('Gemini cannot act as a working collaborator', async () => {
  let calls=0;
  const client=new ProviderClient({get:()=> 'old-key'},async()=>{calls++;throw new Error('Must not call');});
  await assert.rejects(()=>client.call({model:{provider:'google',model:'old-model'},signal:new AbortController().signal}),/no longer supported/);

  assert.throws(()=>buildRequest({provider:'google',model:'old-model'},'key','',{},1024),/Unsupported provider/);
  assert.equal(calls,0);
});

test('output limits, refusals, context limits and empty responses have distinct sanitized diagnostics', () => {
  for (const [provider, body] of [
    ['anthropic', {stop_reason:'max_tokens',content:[],usage:{input_tokens:50,output_tokens:8192}}],
    ['openai', {status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output:[],usage:{input_tokens:50,output_tokens:8192}}]
  ]) assert.throws(()=>parseResponse(provider,body,{maxOutputTokens:8192}),e=>e.errorCode==='output_limit'&&e.usage.output===8192&&e.message.includes('8,192'));
  assert.throws(()=>parseResponse('anthropic',{stop_reason:'refusal',content:[]}),e=>e.errorCode==='refusal');
  assert.throws(()=>parseResponse('openai',{status:'completed',output:[{type:'message',content:[{type:'refusal',refusal:'Do not expose this text'}]}]}),e=>e.errorCode==='refusal'&&!e.message.includes('Do not expose'));
  assert.throws(()=>parseResponse('anthropic',{stop_reason:'model_context_window_exceeded',content:[]}),e=>e.errorCode==='context_limit');
  assert.throws(()=>parseResponse('anthropic',{stop_reason:'end_turn',content:[]}),e=>e.errorCode==='empty_response');
  assert.throws(()=>parseResponse('openai',{status:'incomplete',incomplete_details:{reason:'secret-untrusted-content'},output:[]}),e=>e.errorCode==='incomplete_response'&&e.stopReason===null&&!JSON.stringify(e).includes('secret-untrusted-content'));
});

function streamResponse(stopReason = 'end_turn') {
  const events = [
    {type:'message_start',message:{id:'stream-test',usage:{input_tokens:25,cache_read_input_tokens:5,output_tokens:1}}},
    {type:'content_block_start',index:0,content_block:{type:'thinking',thinking:''}},
    {type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'Private thinking must not be saved'}},
    {type:'ping'},
    {type:'content_block_start',index:1,content_block:{type:'text',text:''}},
    {type:'content_block_delta',index:1,delta:{type:'text_delta',text:JSON.stringify({...emptyOutput(),draft:'Café proposal'})}},
    {type:'message_delta',delta:{stop_reason:stopReason},usage:{output_tokens:9000}},
    {type:'message_stop'}
  ];
  const bytes=new TextEncoder().encode(events.map(event=>`event: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join(''));
  // One-byte chunks exercise split UTF-8 characters, JSON, and SSE boundaries.
  return new Response(new ReadableStream({start(controller){for(const byte of bytes)controller.enqueue(Uint8Array.of(byte));controller.close();}}));
}

test('Anthropic streaming preserves final text and cumulative usage while excluding thinking', async () => {
  const labels=[];
  const body=await readAnthropicStream(streamResponse().body,{onActivity:value=>labels.push(value)});
  assert.deepEqual(labels,['receiving']);
  const result=parseResponse('anthropic',body);
  assert.equal(result.output.draft,'Café proposal');assert.equal(result.usage.input,30);assert.equal(result.usage.output,9000);
  assert.equal(result.responseId,'stream-test');assert(!JSON.stringify(body).includes('Private thinking'));
  const truncated=await readAnthropicStream(streamResponse('max_tokens').body);
  assert.throws(()=>parseResponse('anthropic',truncated,{maxOutputTokens:128000,unrestricted:true}),e=>e.errorCode==='output_limit'&&e.message.includes('provider output maximum')&&!e.message.includes('Increase'));
});

test('interrupted and error streams never accept partial output or expose raw errors', async () => {
  for(const raw of [
    'data: {"type":"message_start","message":{"id":"partial","usage":{}}}\n\n',
    'data: {"type":"error","error":{"message":"secret-error-payload"}}\n\n',
    'data: not-json\n\n'
  ]) await assert.rejects(()=>readAnthropicStream(new Response(raw).body),e=>e.unknown===true&&!e.message.includes('secret-error-payload'));
});

test('unrestricted generation streams both providers without an app deadline', async () => {
  const signal=new AbortController().signal, requests=[];
  const client=new ProviderClient({get:()=> 'test'},async(url,options)=>{
    requests.push({url,...options});
    return url.endsWith('/responses')?new Response(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(emptyOutput())}]}]})):streamResponse();
  });
  for(const provider of ['openai','anthropic'])await client.call({model:{provider,model:'test'},system:'',context:{},maxOutputTokens:provider==='anthropic'?128000:null,unrestricted:true,signal});
  assert(!Object.hasOwn(JSON.parse(requests[0].body),'max_output_tokens'));
  assert.equal(JSON.parse(requests[0].body).stream,true);
  assert.equal(JSON.parse(requests[1].body).max_tokens,128000);assert.equal(JSON.parse(requests[1].body).stream,true);
  assert(requests.every(request=>request.signal===signal));
});

test('custom Anthropic models use the advertised output maximum and refuse an unknown ceiling', async () => {
  let maximum=64000, generationCalls=0;
  const client=new ProviderClient({get:()=> 'test'},async(url,options)=>{
    if(url.includes('/models/'))return new Response(JSON.stringify({max_tokens:maximum}));
    generationCalls++;assert.equal(JSON.parse(options.body).max_tokens,64000);return streamResponse();
  });
  const request={model:{provider:'anthropic',model:'custom'},system:'',context:{},maxOutputTokens:null,unrestricted:true,signal:new AbortController().signal};
  const result=await client.call(request);assert.equal(result.maxOutputTokens,64000);
  maximum=null;await assert.rejects(()=>client.call(request),/did not report an output maximum/);assert.equal(generationCalls,1);
});

function openaiStream(events) {
  const wire=': keepalive\r\n\r\n'+events.map(event=>`data: ${JSON.stringify(event)}\r\n\r\n`).join('');
  const bytes=new TextEncoder().encode(wire);
  const body=new ReadableStream({start(controller){
    for(let i=0;i<bytes.length;i+=3)controller.enqueue(bytes.slice(i,i+3));
    controller.close();
  }});
  return new Response(body,{headers:{'Content-Type':'text/event-stream; charset=utf-8'}});
}

test('streaming emits only connection labels and accepts the complete Responses result',async()=>{
  const events=[
    {type:'response.created',response:{id:'r1'}},
    {type:'response.reasoning_summary_text.delta',delta:'Private text'},
    {type:'response.output_text.delta',delta:'Partial JSON'},
    {type:'response.completed',response:{id:'r1',status:'completed',usage:{input_tokens:25,output_tokens:5},
      output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({...emptyOutput(),draft:'Café 🎨'})}]}]}}
  ];
  const client=new ProviderClient({get:()=> 'test'},async()=>openaiStream(events));
  const labels=[];
  const result=await client.call({model:{provider:'openai',model:'gpt-6.3-astra',effort:'max'},system:'',context:{},unrestricted:true,onActivity:l=>labels.push(l)});
  assert.deepEqual(labels,['connected','receiving']);
  assert.equal(result.output.draft,'Café 🎨');
  assert.deepEqual(result.usage,{input:25,output:5});
  assert(!JSON.stringify(result).includes('Private text'));
});

test('valid-looking partial OpenAI text, failed and incomplete streams never become drafts',async()=>{
  const request={model:{provider:'openai',model:'gpt-6.3-astra'},system:'',context:{},unrestricted:true};
  for(const last of [null,{type:'error',message:'private'},{type:'response.failed',response:{error:'private'}}]){
    const client=new ProviderClient({get:()=> 'test'},async()=>openaiStream([
      {type:'response.output_text.delta',delta:JSON.stringify(emptyOutput())},...(last?[last]:[])
    ]));
    await assert.rejects(()=>client.call(request),e=>e.unknown===true && !e.message.includes('private'));
  }
  const limited=new ProviderClient({get:()=> 'test'},async()=>openaiStream([
    {type:'response.incomplete',response:{status:'incomplete',incomplete_details:{reason:'max_output_tokens'}}}
  ]));
  await assert.rejects(()=>limited.call(request),e=>e.errorCode==='output_limit');
});

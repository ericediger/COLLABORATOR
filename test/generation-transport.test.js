import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ProviderClient } from '../src/providers.js';
import { generationDispatcher } from '../src/generation-transport.js';
import { runPresets } from '../public/models.js';

const request = {
  model:runPresets.deep.models.A, system:'Example', context:{}, unrestricted:true,
  maxOutputTokens:null, stage:'draft', actor:'A'
};

test('generation and search use the long-response dispatcher, model lookup and bounded requests keep their normal transport',async()=>{
  const calls=[];
  const client=new ProviderClient({get:()=> 'fake'},async(url,options)=>{
    calls.push(options);
    return new Response('blocked',{status:400});
  });
  await client.checkAuthentication(request.model);
  const signal=new AbortController().signal;
  for (const model of [runPresets.deep.models.A, runPresets.deep.models.B]){
    for (const stage of ['draft','research']){
      await assert.rejects(client.call({...request,model,stage,maxOutputTokens:128000,signal}));
    }
  }
  await assert.rejects(client.call({...request,unrestricted:false,signal,maxOutputTokens:4096}));
  assert.equal(calls.length,6);
  assert.equal(calls[0].dispatcher,undefined);
  for(const opts of calls.slice(1,-1)){
    assert.equal(opts.signal,signal);
    assert.equal(opts.dispatcher,generationDispatcher);
    assert.equal(JSON.parse(opts.body).stream,true);
    assert.equal(opts.redirect,'error');
  }
  assert.equal(calls.at(-1).dispatcher,undefined);
  assert.notEqual(calls.at(-1).signal,signal);
});

test('a stopped generation still aborts before response headers and does not automatically retry',async t=>{
  const arrived=Promise.withResolvers();
  let count=0;
  const server=createServer((req,res)=>{count++;req.resume();arrived.resolve();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const controller=new AbortController();
  const client=new ProviderClient({get:()=> 'fake'},(_,options)=>fetch('http://127.0.0.1:'+server.address().port,options));
  const result=client.call({...request,signal:controller.signal});
  await arrived.promise;
  controller.abort();
  await assert.rejects(result,error=>error.unknown===true);
  assert.equal(count,1);
});

test('transport failure categories do not expose private provider data',async()=>{
  for(const [code,expected] of [
    ['UND_ERR_HEADERS_TIMEOUT','headers_timeout'],
    ['UND_ERR_CONNECT_TIMEOUT','connect_timeout'],
    ['UND_ERR_BODY_TIMEOUT','body_timeout'],
    ['ECONNRESET','connection_closed'],
    ['ENOTFOUND','dns_failure'],
    ['private detail','connection_interrupted']
  ]){
    const client=new ProviderClient({get:()=> 'fake'},async()=>{
      throw Object.assign(new TypeError('private detail'),{cause:{code}});
    });
    await assert.rejects(client.call(request),err=>err.unknown && err.errorCode===expected
      && !err.message.includes('private detail') && !err.cause);
  }
});

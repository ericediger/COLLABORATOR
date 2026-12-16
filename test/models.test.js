import test from 'node:test';
import assert from 'node:assert/strict';
import { modelCatalog, runPresets, providerEffort } from '../public/models.js';
import { buildRequest, Credentials } from '../src/providers.js';
import { cleanConfig } from '../src/contracts.js';
import { Store } from '../src/store.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('named picker has both current models plus the original choices and only the two chosen providers',()=>{
  assert.deepEqual(modelCatalog.map(m=>m.id),['gpt-6.3-astra','gpt-6-astra','gpt-5.6-sol','gpt-5.6-terra','gpt-5.6-luna','claude-fable-5-2','claude-fable-5-1','claude-opus-5','claude-sonnet-5']);
  assert.deepEqual([...new Set(modelCatalog.map(m=>m.provider))],['openai','anthropic']);
});
test('quick preset uses one cycle and keeps the preferred collaborators and effort',()=>{
  const preset=runPresets.quick;
  assert.deepEqual(preset.models,runPresets.deep.models);
  assert.equal(preset.cycles,1);
});
test('the original Luna and Sonnet pair is still selectable at quick effort',()=>{
  const preset={...runPresets.quick, models:{
    A:{provider:'openai',model:'gpt-5.6-luna',effort:'quick'},
    B:{provider:'anthropic',model:'claude-sonnet-5',effort:'quick'}
  }};
  const config=cleanConfig({title:'Quick ideas',brief:'Bounce ideas',...preset});
  assert.equal(config.cycles,1);
  assert.equal(buildRequest(config.models.A,'key','instructions',{},config.maxOutputTokens).body.reasoning.effort,'none');
  const sonnet=buildRequest(config.models.B,'key','instructions',{},config.maxOutputTokens).body;
  assert.equal(sonnet.model,'claude-sonnet-5');assert.equal(sonnet.output_config.effort,'low');
});
test('deep preset sends actual provider reasoning controls for Astra and Fable',()=>{
  const preset=runPresets.deep;
  assert.equal(preset.cycles,2);
  const {models}=cleanConfig({title:'Editorial review',brief:'Review',...preset});
  const a=buildRequest(models.A,'key','instructions',{},8192).body;
  const b=buildRequest(models.B,'key','instructions',{},8192).body;
  assert.equal(a.model,'gpt-6.3-astra'); assert.equal(a.reasoning.effort,'max');
  assert.equal(b.model,'claude-fable-5-2'); assert.equal(b.output_config.effort,'xhigh');
  assert.throws(()=>providerEffort({provider:'openai',model:'gpt-5.6-luna',effort:'max'}),/does not support/);
  assert.equal(providerEffort({...preset.models.A,effort:'quick'}),'low');
  assert.equal(providerEffort({provider:'openai',model:'gpt-5.6-sol',effort:'quick'}),'none');
});
test('unsupported effort and wrong model-provider pairs cannot silently map to a reasoning setting',()=>{
  assert.throws(()=>providerEffort({provider:'anthropic',model:'claude-haiku-4-5',effort:'deep'}),/does not support/);
  assert.throws(()=>providerEffort({provider:'openai',model:'claude-fable-5-1',effort:'quick'}),/does not support/);
  assert.equal(providerEffort({provider:'openai',model:'custom-model',effort:'default'}),null);
});
test('new sessions reject Gemini while old workspace history remains importable',t=>{
  const store=new Store(':memory:');t.after(()=>store.close());
  const input={title:'Old run',brief:'Original brief',models:{A:{provider:'google',model:'old-model'},B:{provider:'openai',model:'gpt-5.6-sol'}}};
  assert.throws(()=>cleanConfig(input),/Gemini is reserved for the facilitator/);
  const old=store.create({title:'Old history',brief:'Original brief',demo:true});
  store.update(old.id,s=>{s.config=cleanConfig(input,{allowLegacyProvider:true});});
  const restored=store.import(store.export());assert.equal(store.get(restored[0]).config.models.A.provider,'google');
});
test('one saved provider key is reused across models and sessions and stays outside exports',t=>{
  const dir=mkdtempSync(join(tmpdir(),'collaborator-shared-keys-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const credentials=new Credentials(dir,{});credentials.set('openai','shared-test-key',true);
  const store=new Store(':memory:');t.after(()=>store.close());
  for(const id of ['gpt-6-astra','gpt-5.6-luna']){
    const session=store.create({title:id,brief:'Same account, different session',models:{A:{provider:'openai',model:id},B:{provider:'openai',model:'gpt-5.6-sol'}}});
    assert.equal(credentials.get(session.config.models.A.provider),'shared-test-key');
    assert(!JSON.stringify(session).includes('shared-test-key'));
  }
  assert.equal(new Credentials(dir,{}).get('openai'),'shared-test-key');
  assert(!JSON.stringify(store.export()).includes('shared-test-key'));
  assert.deepEqual(credentials.status().map(p=>p.id),['openai','anthropic','google']);
});


test('Terra, Opus 5 and Sonnet 5 honor every exposed reasoning depth',()=>{
  for(const id of ['gpt-5.6-terra','claude-opus-5','claude-sonnet-5']){
    const item=modelCatalog.find(m=>m.id===id);
    for(const effort of item.efforts){
      const model={provider:item.provider,model:id,effort};
      const config=cleanConfig({title:'Model choice',brief:'Write a brief',models:{A:model,B:model}});
      const body=buildRequest(config.models.A,'test-key','instructions',{},8192).body;
      const expected=effort==='default'?undefined:effort==='quick'?item.quickEffort:effort==='balanced'?'medium':'high';
      assert.equal(item.provider==='openai'?body.reasoning?.effort:body.output_config.effort,expected);
    }
  }
});

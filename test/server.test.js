import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/server.js';
import { request } from 'node:http';
import { demoResponse } from '../src/providers.js';

async function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'collaborator-http-'));
  const credentials={get:()=>'',status:()=>[],set:()=>{}};
  const client={credentials,call:async r=>({output:demoResponse(r.stage,r.actor,r.context),usage:{input:0,output:0}})};
  const app=createApplication({dataDir:dir,client,credentials});
  await new Promise((resolve,reject)=>{app.server.once('error',reject);app.server.listen(0,'127.0.0.1',resolve);});
  t.after(async()=>{await Promise.allSettled([...app.workflow.active.values()]);await new Promise(resolve=>app.server.close(resolve));app.store.close();rmSync(dir,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${app.server.address().port}`;
  const response=await fetch(`${base}/api/bootstrap`);const data=await response.json();
  const headers={'Cookie':response.headers.get('set-cookie').split(';')[0],'Content-Type':'application/json','X-Collaborator-Token':data.token};
  const post=async(path,body)=>{const response=await fetch(base+path,{method:'POST',headers,body:JSON.stringify(body)});return {status:response.status,body:await response.json()};};
  return {...app,base,headers,post};
}

test('legacy HTTP journey: run, checkpoint, compare, select, edit, export and restore',async t=>{
  const f=await fixture(t);
  let response={status:201,body:f.store.create({title:'HTTP pilot',brief:'Plan a useful pilot',demo:true,models:{A:{},B:{},C:{}}})};
  assert.equal(response.status,201);const id=response.body.id,path=`/api/sessions/${id}`;
  response=await f.post(`${path}/start`,{});assert.equal(response.status,200);await f.workflow.settle(id);
  assert.equal(f.store.get(id).status,'checkpoint');
  response=await f.post(`${path}/direction`,{checkpoint:true,direction:'Preserve both approaches'});assert.equal(response.status,200);await f.workflow.settle(id);
  assert.equal(f.store.get(id).stage,'final');
  response=await f.post(`${path}/select`,{preference:'Candidate 1'});assert.equal(response.status,200);
  response=await f.post(`${path}/compare`,{message:'Compare the tradeoffs'});assert.equal(response.status,200);await f.workflow.settle(id);
  assert.equal(f.store.get(id).comparison.length,2);
  response=await f.post(`${path}/select`,{selected:'A',editedDraft:'# Edited final\n\nMy final text.'});assert.equal(response.status,200);
  const exported=await fetch(`${f.base}${path}/export?kind=selected`,{headers:f.headers});assert.equal(await exported.text(),'# Edited final\n\nMy final text.');
  const bundle=await(await fetch(`${f.base}/api/workspace/export`,{headers:f.headers})).json();assert.equal(bundle.sessions.length,1);assert.equal(bundle.credentials,undefined);
  response=await f.post('/api/workspace/import',bundle);assert.equal(response.status,200);assert.equal(response.body.ids.length,1);
  response=await f.post('/api/sessions',{...f.store.get(id).config,parentId:id,title:'Branched pilot'});assert.equal(response.status,201);assert.equal(response.body.parentId,id);assert.equal(response.body.tasks.length,0);
});
test('local API rejects foreign origins, forged hosts, missing session and missing CSRF token',async t=>{
  const f=await fixture(t);
  assert.equal((await fetch(`${f.base}/api/sessions`)).status,401);
  assert.equal((await fetch(`${f.base}/api/bootstrap`,{headers:{Origin:'https://attacker.example'}})).status,403);
  const forgedHostStatus=await new Promise((resolve,reject)=>{const req=request(`${f.base}/api/bootstrap`,{headers:{Host:'attacker.example'}},res=>{res.resume();resolve(res.statusCode);});req.on('error',reject);req.end();});
  assert.equal(forgedHostStatus,403);
  assert.equal((await fetch(`${f.base}/api/sessions`,{method:'POST',headers:{Cookie:f.headers.Cookie,'Content-Type':'application/json'},body:'{}'})).status,403);
  const root=await fetch(f.base);assert.equal(root.status,200);assert.match(root.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  for(const asset of ['/app.js','/style.css','/icon.svg'])assert.equal((await fetch(f.base+asset)).status,200);
});
test('configured network hosts are accepted while every other host stays rejected',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'collaborator-hosts-'));
  const credentials={get:()=>'',status:()=>[],set:()=>{}};
  const client={credentials,call:async r=>({output:demoResponse(r.stage,r.actor,r.context),usage:{input:0,output:0}})};
  const app=createApplication({dataDir:dir,client,credentials,allowedHosts:['192.0.2.10']});
  await new Promise((resolve,reject)=>{app.server.once('error',reject);app.server.listen(0,'127.0.0.1',resolve);});
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));app.store.close();rmSync(dir,{recursive:true,force:true});});
  const port=app.server.address().port;
  const status=host=>new Promise((resolve,reject)=>{const req=request(`http://127.0.0.1:${port}/api/bootstrap`,{headers:{Host:host}},res=>{res.resume();resolve(res.statusCode);});req.on('error',reject);req.end();});
  assert.equal(await status(`192.0.2.10:${port}`),200);
  assert.equal(await status(`127.0.0.1:${port}`),200);
  assert.equal(await status('192.0.2.10:9999'),403);
  assert.equal(await status(`attacker.example:${port}`),403);
});
test('server validates malformed setup, imports, limits and premature selection',async t=>{
  const f=await fixture(t);
  assert.equal((await f.post('/api/sessions',{title:'Incomplete'})).status,400);
  assert.equal((await f.post('/api/workspace/import',{format:'invalid'})).status,400);
  let response=await f.post('/api/sessions',{title:'Validation',brief:'Brief',demo:true});const path=`/api/sessions/${response.body.id}`;
  assert.equal((await f.post(`${path}/select`,{selected:'A'})).status,400);
  assert.equal((await f.post(`${path}/limits`,{maxCalls:-1})).status,400);
  response=await f.post(`${path}/limits`,{maxCalls:30,maxOutputTokens:10000,contextChars:200000});assert.equal(response.status,200);assert.equal(response.body.config.maxCalls,30);
});

test('new runs default to no app caps and an existing run can remove caps without starting generation',async t=>{
  const f=await fixture(t);
  const fresh=await f.post('/api/sessions',{title:'No caps',brief:'Brief',demo:true});
  assert.equal(fresh.body.config.unrestricted,true);assert.equal(fresh.body.config.maxOutputTokens,null);
  const legacy=await f.post('/api/sessions',{title:'Old caps',brief:'Brief',demo:true,unrestricted:false});
  assert.equal(legacy.body.config.maxOutputTokens,8192);
  const changed=await f.post(`/api/sessions/${legacy.body.id}/limits`,{unrestricted:true});
  assert.equal(changed.status,200);assert.equal(changed.body.config.unrestricted,true);
  assert.equal(changed.body.config.maxCalls,null);assert.equal(changed.body.config.costLimit,null);
  assert(Object.values(changed.body.config.models).filter(Boolean).every(m=>m.contextChars===null));
  assert.equal(changed.body.tasks.length,0);assert.equal(changed.body.status,legacy.body.status);
});

test('shared instruction settings API saves explicit defaults and freezes run inputs', async t => {
  const f = await fixture(t);
  assert.equal((await f.post('/api/preferences/instructions', { instructions: 'Saved strategist' })).status, 200);
  const root = (await f.post('/api/sessions', { title: 'Shared persona', brief: 'Brief', demo: true, cycles: 1 })).body;
  assert.equal(root.config.instructions, 'Saved strategist');
  let response = await f.post(`/api/sessions/${root.id}/instructions`, { instructions: 'Session editor' });
  assert.equal(response.status, 200);
  assert.equal(response.body.config.instructions, 'Saved strategist');
  assert.equal(response.body.instructionSettings.instructions, 'Session editor');
  const child = (await f.post('/api/sessions', { ...root.config, parentId: root.id, instructionOverride: '' })).body;
  assert.equal(child.config.instructions, '');
  assert.equal(child.instructionSettings.id, root.id);
  assert.equal(child.instructionSettings.instructions, 'Session editor');
  await f.post(`/api/sessions/${child.id}/instructions`, { instructions: 'Future session persona' });
  const next = (await f.post('/api/sessions', { ...child.config, parentId: child.id })).body;
  assert.equal(next.config.instructions, 'Future session persona');
  const bootstrap = await (await fetch(`${f.base}/api/bootstrap`)).json();
  assert.equal(bootstrap.preferences.instructions, 'Saved strategist');
  response = await f.post(`/api/sessions/${child.id}/start`, {});
  assert.equal(response.body.instructionSettings.instructions, 'Future session persona');
  await f.workflow.settle(child.id);
  assert.equal(f.store.get(child.id).config.instructions, '');
  assert.equal((await f.post('/api/preferences/instructions', { instructions: [] })).status, 400);
  assert.equal((await f.post(`/api/sessions/${root.id}/instructions`, { instructions: 'x'.repeat(30001) })).status, 200);
});

test('project files HTTP journey uploads, previews, downloads, selects and restores originals', async t => {
  const f = await fixture(t);
  let response = await f.post('/api/projects', { name: 'Pilot project' });
  assert.equal(response.status, 201); const projectId = response.body.id;
  const text = 'A shared reference for both authors.';
  response = await f.post(`/api/projects/${projectId}/files`, { name: 'reference.txt', data: Buffer.from(text).toString('base64') });
  assert.equal(response.status, 201); const file = response.body;
  assert.equal(file.text, undefined); assert.equal(file.bytes, undefined);
  const preview = await (await fetch(`${f.base}/api/files/${file.id}/preview`, { headers: f.headers })).json();
  assert.equal(preview.text, text);
  const download = await fetch(`${f.base}/api/files/${file.id}`, { headers: f.headers });
  assert.match(download.headers.get('content-disposition'), /attachment/); assert.equal(await download.text(), text);
  assert.equal((await fetch(`${f.base}/api/files/${file.id}`)).status, 401);
  response = await f.post('/api/sessions', { title: 'Files run', brief: 'Read the reference', demo: true, cycles: 1, projectId });
  assert.deepEqual(response.body.fileIds, [file.id]); const runId = response.body.id;
  await f.post(`/api/sessions/${runId}/start`, {}); await f.workflow.settle(runId);
  assert(f.store.get(runId).tasks.every(task => task.context.projectFiles[0].text === text));
  assert.equal((await f.post(`/api/projects/${projectId}/remove`, { fileId: file.id })).status, 400);
  const bundle = await (await fetch(`${f.base}/api/workspace/export`, { headers: f.headers })).json();
  response = await f.post('/api/workspace/import', bundle); assert.equal(response.status, 200);
  assert.equal(f.store.projects.file(f.store.get(response.body.ids[0]).fileIds[0]).bytes.toString(), text);
  assert.equal((await f.post(`/api/projects/${projectId}/files`, { name: 'bad.pdf', data: Buffer.from('not a PDF').toString('base64') })).status, 400);
  assert.equal((await fetch(`${f.base}/project-files.js`)).status, 200);
});


test('Office uploads become text-ready and existing stored documents can be prepared via HTTP', async t => {
  const f = await fixture(t);
  const project = (await f.post('/api/projects', { name: 'Office inputs' })).body;
  const data = readFileSync(new URL('./fixtures/office.docx', import.meta.url));
  let response = await f.post(`/api/projects/${project.id}/files`, { name: 'strategy.docx', data: data.toString('base64') });
  assert.equal(response.status, 201); assert.equal(response.body.kind, 'text');
  assert.match(f.store.projects.file(response.body.id).text, /café pilot/);
  const ready = f.store.projects.file(response.body.id);
  const old = f.store.projects.add(project.id, { ...ready, kind: 'unsupported', text: '', mime: 'application/octet-stream', note: 'Stored only' });
  response = await f.post(`/api/projects/${project.id}/prepare`, { fileId: old.id });
  assert.equal(response.status, 200); assert.equal(response.body.id, old.id); assert.equal(response.body.kind, 'text');
  assert.equal((await f.post(`/api/projects/${project.id}/prepare`, { fileId: old.id })).status, 400);
});

test('consensus HTTP journey delivers only a jointly approved output and supports both modes',async t=>{
  const f=await fixture(t);
  for(const mode of ['quick','thorough']){
    let response=await f.post('/api/sessions',{title:`${mode} consensus`,brief:'Explain the message.',mode,demo:true,models:{A:{},B:{}}});
    assert.equal(response.status,201);const id=response.body.id,path=`/api/sessions/${id}`;
    assert.equal(response.body.config.mode,mode);assert(response.body.consensus);
    assert.equal((await fetch(`${f.base}${path}/export`,{headers:f.headers})).status,400);
    await f.post(`${path}/start`,{});await f.workflow.settle(id);
    const s=f.store.get(id);assert.equal(s.status,'complete');assert.equal(s.decisions.length,0);
    const exported=await fetch(`${f.base}${path}/export`,{headers:f.headers});assert.equal(exported.status,200);assert.equal(await exported.text(),s.consensus.versions.at(-1).text);
    assert.equal((await f.post(`${path}/select`,{selected:'A',editedDraft:'Changed'})).status,400);
    assert.equal((await f.post(`${path}/compare`,{message:'Compare'})).status,400);
    const restored=await f.post('/api/workspace/import',f.store.export());assert.equal(restored.status,200);
  }
  assert.equal((await f.post('/api/sessions',{title:'Invalid quick',brief:'Brief',mode:'quick',demo:true,references:'Document'})).status,400);
  assert.equal((await fetch(`${f.base}/consensus-view.js`)).status,200);
  const legacy=f.store.create({title:'Earlier run',brief:'Brief',demo:true});
  const migrated=await f.post(`/api/sessions/${legacy.id}/consensus`,{});assert.equal(migrated.status,200);assert(migrated.body.consensus);assert.equal(migrated.body.status,'paused');assert.equal(migrated.body.tasks.length,0);
});

test('facilitator chat and explicit guidance use separate HTTP actions and persist across reads',async t=>{
  const f=await fixture(t);
  const s=(await f.post('/api/sessions',{title:'Facilitator',brief:'Message',mode:'quick',demo:true})).body;
  let response=await f.post(`/api/sessions/${s.id}/facilitator-chat`,{message:'What is going on?'});
  assert.equal(response.status,200);assert.equal(response.body.status,'ready');assert.equal(response.body.tasks.length,0);assert.equal(response.body.facilitator.messages.length,2);
  response=await f.post(`/api/sessions/${s.id}/facilitator-direct`,{message:'Use a warmer tone.',expectedState:response.body.stateToken});
  assert.equal(response.status,200);await f.workflow.settle(s.id);assert.equal(f.store.get(s.id).status,'complete');
  const saved=await(await fetch(`${f.base}/api/sessions/${s.id}`,{headers:f.headers})).json();assert.equal(saved.facilitator.messages.length,4);
  const stale=await f.post(`/api/sessions/${s.id}/facilitator-direct`,{message:'Duplicate',expectedState:s.stateToken});assert.equal(stale.status,400);
  assert.equal((await fetch(`${f.base}/facilitator-view.js`)).status,200);
});

test('existing unfinished thorough run can enable research without starting paid work',async t=>{
  const f=await fixture(t);
  const s=(await f.post('/api/sessions',{title:'Research',brief:'Research the current evidence.',mode:'thorough',demo:true})).body;
  const response=await f.post(`/api/sessions/${s.id}/research`,{});assert.equal(response.status,200);
  assert.equal(response.body.config.webResearch,true);assert.equal(response.body.stage,'research');assert.equal(response.body.tasks.length,0);assert.equal(response.body.status,'paused');
  const quick=await f.post('/api/sessions',{title:'Quick',brief:'Opinion',mode:'quick',webResearch:true,demo:true});assert.equal(quick.status,400);
});

test('an unresolved run exports only after a version-bound choice, with reasons for dissent',async t=>{
  const f=await fixture(t);
  f.workflow.client.call=async({stage,actor,context})=>{
    const output=demoResponse(stage,actor,context);
    if(stage==='validate'&&actor==='A')Object.assign(output,{
      decision:'revise',reason:'Assumption untested',objections:[{issue:'Undefined audience',change:'Choose users',requirement:'One group'}]
    });
    return {output,usage:{input:10,output:20}};
  };
  const id=(await f.post('/api/sessions',{title:'Dispute',demo:true,brief:'Design a pilot',maxRounds:1})).body.id;
  const path='/api/sessions/'+id;
  await f.post(path+'/start',{});await f.workflow.settle(id);
  const current=f.store.get(id), v=current.consensus.versions.at(-1);
  const get=()=>fetch(f.base+path+'/export',{headers:f.headers});
  assert.equal((await get()).status,400);
  const accept={decisionId:current.decisions[0].id,candidateId:v.id,hash:v.hash,action:'adopt',reason:'Both groups are needed'};
  assert.equal((await f.post(path+'/decision',{...accept,hash:'different'})).status,400);
  const result=await f.post(path+'/decision',accept);
  assert.equal(result.status,200);assert.equal(result.body.status,'complete');
  const exported=await(await get()).text();
  assert(exported.startsWith(v.text));assert.match(exported,/User-directed outcome/);
  assert.match(exported,/Both groups are needed/);assert.match(exported,/Assumption untested/);
  assert.equal((await f.post(path+'/decision',accept)).status,400);
});

test('prompt library supports reuse, explicit edits, removal and importing without overwriting local prompts',async t=>{
  const f=await fixture(t), save=p=>f.post('/api/preferences/prompts',p);
  const name='Editorial';
  assert.equal((await save({name:' ',instructions:'A'})).status,400);
  assert.equal((await save({name,instructions:''})).status,400);
  await save({name,instructions:'A'});
  const saved=f.store.export();
  const edited=await save({name,instructions:'B'});
  assert.deepEqual(edited.body.prompts,[{name,instructions:'B'}]);
  f.store.import(saved);assert.equal(f.store.getPreferences().prompts[0].instructions,'B');
  await save({name,remove:true});assert.deepEqual(f.store.getPreferences().prompts,[]);
  f.store.import(saved);assert.equal(f.store.getPreferences().prompts[0].instructions,'A');
  const home=await(await fetch(f.base)).text();
  assert.doesNotMatch(home,/name="webResearch" checked/);
  assert.match(home,/Start collaboration/);
  assert.equal((await fetch(f.base+'/setup.js')).status,200);
});

test('polling skips unchanged histories and returns the full run when it changes',async t=>{
  const f=await fixture(t);
  const s=f.store.create({title:'Poll',brief:'Check for a new draft',demo:true,mode:'thorough',models:{A:{},B:{}}});
  const url=`${f.base}/api/sessions/${s.id}?since=${encodeURIComponent(s.updated)}`;
  const poll=async()=> (await fetch(url,{headers:f.headers})).json();
  assert.deepEqual(await poll(),{unchanged:true});
  f.store.update(s.id,v=>{v.status='paused';});
  const changed=await poll();
  assert.equal(changed.id,s.id);
  assert.equal(changed.status,'paused');
});

test('progress polling returns transient labels without retaining deltas or writing session history',async t=>{
  const f=await fixture(t);
  const s=f.store.create({title:'Streaming',brief:'Review',demo:true,mode:'thorough',models:{A:{},B:{}}});
  const original=f.workflow.client.call;
  const pending=Promise.withResolvers();
  const started=Promise.withResolvers();
  const seen=[];
  f.workflow.client.call=async request=>{
    if(request.stage==='draft'){
      request.onActivity('private content');
      request.onActivity(request.actor==='A'?'receiving':'connected');
      seen.push(request.actor);
      if(seen.length===2)started.resolve();
      await pending.promise;
    }
    return original(request);
  };
  const run=f.workflow.start(s.id);
  try {
    await started.promise;
    const path=`${f.base}/api/sessions/${s.id}`;
    const get=async url=>(await fetch(url,{headers:f.headers})).json();
    const labels={A:'receiving',B:'connected'};
    assert.deepEqual((await get(path)).activity,labels);
    assert.deepEqual(await get(path+'?since='+encodeURIComponent(run.updated)),{unchanged:true,activity:labels});
    assert.equal(f.store.get(s.id).updated,run.updated);
    assert(!JSON.stringify(f.store.export()).includes('receiving'));
  }finally{pending.resolve();}
  await f.workflow.settle(s.id);
  assert.deepEqual(f.workflow.activityFor(s.id),{});
});

import { facilitatorMarkup, researchMarkup } from './facilitator-view.js';
import { consensusMarkup, elapsedTime, activityLabel } from './consensus-view.js';
import { projectFilesPanel, runFilesMarkup } from './project-files.js';
import { setupForm, formConfig, refreshSummary } from './setup.js';
const $ = selector => document.querySelector(selector);
const e = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const names = {openai:'OpenAI',anthropic:'Anthropic',demo:'Practice',google:'Gemini · facilitator'};
const stages = {research:'Web research',draft:'Independent drafts',review:'Cross-review',revise1:'First revisions',opening:'Opening proposals',response:'Discussion',resolution:'Resolution',checkpoint:'Your checkpoint',revise2:'Final revisions',final:'Final comparison',synthesize:'Shared draft',validate:'Independent approval',negotiate:'Resolving objections',reconcile:'Reciprocal resolution'};
const state = {token:'',providers:[],sessions:[],current:null,preferences:{},revealed:false,parentId:null,busy:false};
const setupMarkup = $('#main').innerHTML;
let renderedAt = '', noticeTimer, polling = false;
const date = value => new Date(value).toLocaleString(undefined, {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const planStatus = p => p.votes.A?.decision==='accept' && p.votes.B?.decision==='accept' ? 'agreed' : p.votes.A?.decision==='reject' || p.votes.B?.decision==='reject' ? 'disputed' : 'proposed';
const lastDraft = (s,a) => s.drafts[a].at(-1)?.text || '';
function notify(message) {
  if($('#modal').open){$('.modal-notice').textContent=message;$('.modal-notice').hidden=false;return;} $('#notice').textContent=message; $('#notice').hidden=false; clearTimeout(noticeTimer); noticeTimer=setTimeout(()=>$('#notice').hidden=true,7000); }
async function api(path, body, signal) {
  const response=await fetch(path,{signal,method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json','X-Collaborator-Token':state.token},body:body===undefined?undefined:JSON.stringify(body)});
  const result=await response.json(); if(!response.ok) throw new Error(result.error || 'Request failed');
  if(result.usage) result.usage.measuredAt=Date.now();
  return result;
}
async function perform(fn) {
  if(state.busy)return;
  state.busy=true;
  try{await fn();}catch(error){notify(error.message);}finally{state.busy=false;}
}
function listSessions(){
  $('#session-list').innerHTML=state.sessions.length?state.sessions.map(s=>`<button class="session-link ${state.current?.id===s.id?'active':''}" data-status="${e(s.status)}" data-session="${e(s.id)}"><strong>${e(s.title)}</strong><small>${s.demo?'Practice · ':''}${e(s.directed?'User-directed':s.status==='waiting'?'Your decision':s.inFlight && s.status==='error'?'Waiting for peer':s.status.replaceAll('_',' '))}</small></button>`).join(''):'<p class="muted small">Your work will appear here.</p>';
}
async function refreshList(){state.sessions=await api('/api/sessions');listSessions();}
function rememberView(id){
  try { sessionStorage.setItem('collaborator.current',id||''); } catch { /* Browser storage is optional. */ }
}
function showSetup(parent=null) {
  rememberView('');
  state.current=null;
  state.chatOpen=false;
  state.tab='answer';
  renderFacilitator();
  renderedAt='';
  state.revealed=false;
  $('#main').innerHTML=setupMarkup;
  setupForm(state, {e,api,notify}, parent);
  listSessions();
  window.scrollTo(0,0);
}
function promptLibrary(){
  const prompts=state.preferences.prompts||[];
  modal('Saved system prompts',`<button type="button" class="button" id="load-instruction-defaults">Load workspace default</button>
    ${prompts.map((p,i)=>`<article class="record"><div class="row-head"><h3>${e(p.name)}</h3>
      <div class="toolbar"><button class="text-link" data-prompt-use="${i}">Use prompt</button>
      <button class="text-link" data-prompt-delete="${i}">Remove</button></div></div>
      <pre>${e(p.instructions)}</pre></article>`).join('')||'<p class="muted">Save a system prompt to reuse it here.</p>'}`);
}
function openPromptSave(){
  modal('Save system prompt',`<form id="prompt-form"><label>Prompt name<input name="name" maxlength="80" required placeholder="e.g. Strategy editor"></label>
    <p class="small muted">An existing prompt with the same name will be updated.</p>
    <button type="submit" class="button primary">Save prompt</button>
    <button type="button" class="button" id="save-instruction-defaults">Set as workspace default</button></form>`);
}
async function openSession(id){
  state.current=await api(`/api/sessions/${id}`);state.chatOpen=false;state.tab='answer';state.revealed=false;renderSession();listSessions();window.scrollTo(0,0);
}
function displayPlan(s){
  return s.plan.length?s.plan.map(p=>`<div class="record"><div class="toolbar"><span class="badge ${planStatus(p)}">${planStatus(p)}</span><span class="small muted">${p.scope==='both'?'Both candidates':`Author ${e(p.scope)}`} · version ${p.version}</span></div><p><strong>${e(p.text)}</strong></p><p class="muted">${e(p.rationale)}</p><div class="small">${['A','B'].map(a=>`${a}: ${p.votes[a]?`${e(p.votes[a].decision)} — ${e(p.votes[a].reason)}`:'not confirmed'}`).join('<br>')}</div></div>`).join(''):'<p class="muted small">No material changes were proposed. Each author can preserve its approach.</p>';
}
function decisionsPanel(s){
  const pending=s.decisions.filter(d=>!d.answered);
  if(!pending.length && s.stage!=='checkpoint')return '';
  return `<section class="panel spacer"><div class="section-label"><span class="number">YOUR CALL</span><h2>${s.stage==='checkpoint'?'Before the final revisions':'A decision needs your attention'}</h2></div><p class="muted small">Your direction is recorded and sent identically to both authors. Silence never counts as a decision.</p><form id="decision-form">${pending.map(d=>`<div class="decision"><span class="badge">${d.blocking?'Blocking':'Optional decision'} · Author ${e(d.actor)}</span><h3>${e(d.question)}</h3><p class="small">${e(d.reason)}</p><p class="small"><strong>${e(d.actor)}’s position:</strong> ${e(d.position)}</p><p class="small muted"><strong>Other author:</strong> ${e(s.discussion.filter(t=>t.actor!==d.actor).at(-1)?.summary || 'No separate position has been received. This does not imply agreement.')}</p>${d.options.length?`<ul class="small">${d.options.map(o=>`<li>${e(o)}</li>`).join('')}</ul>`:''}<label>Your direction<textarea name="decision-${e(d.id)}" rows="3" ${d.blocking?'required':''} placeholder="Choose a path, provide evidence, or preserve both approaches"></textarea></label></div>`).join('')}<details ${s.stage==='checkpoint'?'open':''}><summary>Agreed changes & unresolved differences</summary>${displayPlan(s)}</details><label>Shared direction ${pending.length?'(optional)':''}<textarea name="direction" rows="3" placeholder="Implement confirmed improvements. Preserve both approaches where differences remain."></textarea></label><div class="toolbar"><button type="submit" class="button primary">${s.stage==='checkpoint'?'Approve plan & produce final candidates':'Record direction & continue'}</button><button type="button" class="button" data-action="preserve">Keep both approaches</button></div></form></section>`;
}
function historyPanel(s){
  return `<details class="panel history" id="history"><summary>${s.stage==='final'?'Process record':'Reviews, decisions & process record'}</summary><details id="inputs"><summary>Original inputs & provider assignments</summary><p class="small">${Object.entries(s.config.models).filter(([,m])=>m).map(([a,m])=>`${a}: ${e(names[m.provider])} / ${e(m.model)}`).join(' · ')}</p>${['brief','instructions','criteria','references'].map(k=>`<div class="record"><h3>${e(k==='instructions'?'Shared instructions · fixed for this run':k)}</h3><pre>${e(s.config[k]||'Not supplied')}</pre></div>`).join('')}</details><details id="reviews"><summary>Reciprocal critiques</summary>${Object.values(s.reviews).map(r=>`<div class="record"><h3>${e(r.by)} reviews ${e(r.target)}</h3><p><strong>Preserve:</strong> ${e(r.strengths.join('; '))}</p>${r.recommendations.map(rec=>`<p><span class="badge">${e(rec.priority)}</span> <strong>${e(rec.issue)}</strong><br>Passage: ${e(rec.passage)}<br>Change: ${e(rec.change)}<br>Requirement: ${e(rec.requirement)}</p>`).join('')}</div>`).join('')||'<p class="muted small">Reviews will appear after both independent drafts.</p>'}</details><details id="versions"><summary>Draft versions & recommendation dispositions</summary>${['A','B'].map(a=>s.drafts[a].map(d=>`<details><summary>Author ${a} · ${e(stages[d.stage])} · ${date(d.at)}</summary><div class="draft">${e(d.text)}</div>${d.dispositions.map(r=>`<p class="small"><strong>${e(r.decision)}</strong> · ${e(r.reason)}<br>${e(r.action)}<br><span class="muted">Recommendation: ${e(r.recommendationId)}</span></p>`).join('')}${d.limitations.length?`<p class="small"><strong>Implementation limitations:</strong> ${e(d.limitations.join('; '))}</p>`:''}</details>`).join('')).join('')}</details>${s.consensus?'':`<details id="discussion"><summary>Bounded discussion & revision plan</summary>${s.discussion.map(t=>`<div class="record"><h3>${e(t.actor)} · ${e(stages[t.stage])}</h3><p>${e(t.summary)}</p>${t.proposals.map(p=>`<p>Proposal: ${e(p.text)}</p>`).join('')}</div>`).join('')}${displayPlan(s)}</details>`}<details id="directions"><summary>User decisions & clarifications</summary>${s.clarifications.map(c=>`<div class="record"><p class="muted">${date(c.at)}</p><pre>${e(c.text)}</pre></div>`).join('')||'<p class="muted small">No clarifications recorded.</p>'}</details><details id="requests"><summary>Requests, input snapshots & failures</summary>${s.tasks.map(t=>`<details><summary>${e(t.actor)} · ${e(stages[t.stage] || t.stage)} · ${e(t.status)} · attempt ${t.attempt}</summary><p class="small">${e(t.model.provider)} / ${e(t.model.model)} · ${date(t.started)}</p>${t.error?`<p class="small">${e(t.error)}</p>`:''}<p class="small muted">Output maximum: ${t.maxOutputTokens?`${t.maxOutputTokens.toLocaleString()} tokens`:t.unrestricted?'Provider default':'Not recorded'}${t.stopReason?` · Stop reason: ${e(t.stopReason)}`:''}</p><p class="small muted">${t.usage?`${t.usage.input} input / ${t.usage.output} output tokens`:'Usage unavailable or pending'}</p><pre>${e(JSON.stringify({system:t.system,context:t.context,output:t.output,rejectedOutput:t.rejectedOutput},null,2))}</pre></details>`).join('')}</details><details id="timeline"><summary>Timeline</summary>${s.events.slice().reverse().map(v=>`<p class="small"><span class="muted">${date(v.at)}</span> ${e(v.message)}</p>`).join('')}</details></details>`;
}
function finalPanel(s){
  const selectedLabel=s.selected==='both'?'Both candidates':s.selected?`Candidate ${s.order.indexOf(s.selected)+1}`:null;
  return `<section class="panel spacer"><div class="section-label"><span class="number">YOUR CHOICE</span><h2>Compare, choose, or keep both</h2></div><p class="small muted">Candidate order is randomized. You may recognize earlier drafts; hidden labels reduce identity cues but do not guarantee a blind comparison.</p><div class="toolbar"><label>Initial preference<select id="preference"><option value="">Not recorded</option>${['Candidate 1','Candidate 2','No preference'].map(p=>`<option ${s.preference===p?'selected':''}>${p}</option>`).join('')}</select></label><button class="button" data-action="keep-both">Keep both candidates</button><button class="button quiet" data-action="reveal">${state.revealed?'Hide':'Reveal'} identities</button></div>${selectedLabel?`<div class="banner"><strong>Selected: ${selectedLabel}</strong><div class="toolbar spacer"><button class="button primary" data-action="export-selected">Export selection</button>${s.selected!=='both'?'<button class="button" data-action="edit">Edit selected draft</button>':''}</div>${s.editedDraft!==null?'<p class="small">Your manual edits are saved separately from the model’s final version.</p>':''}</div>`:''}</section><section class="panel spacer"><div class="section-label"><span class="number">OPTIONAL</span><h2>A fresh comparison</h2></div>${s.config.models.C?`<p class="small muted">Adviser: ${e(names[s.config.models.C.provider])} / ${e(s.config.models.C.model)}. Receives the brief, clarifications, criteria, references, and anonymous candidates. Author identities, process history, and your initial preference are excluded by default.</p>${s.comparison.map(m=>`<div class="chat-message"><small>${m.role==='assistant'?'Comparison adviser':'You'}${m.preferenceDisclosed?' · preference disclosed':''}</small>${e(m.text)}</div>`).join('')}${s.tasks.some(t=>t.stage==='compare'&&t.status==='running')?'<div class="progress-line"></div><p class="small muted">The adviser is assessing your candidates…</p>':''}<form id="compare-form" class="chat-compose"><label class="wide">Ask the adviser<textarea name="message" rows="2" placeholder="Which candidate better meets the brief? Where are the important tradeoffs?"></textarea></label><button class="button primary" ${s.status==='running'?'disabled':''}>${s.comparison.length?'Send':'Request comparison'}</button></form><button class="text-link small" data-action="challenge" ${!s.preference||s.status==='running'?'disabled':''}>Challenge my preference · shares your recorded preference with C</button>`:'<p class="muted">No adviser was selected for this session. You can select, edit, and export either candidate directly.</p>'}</section>`;
}
function renderFacilitator(){
  const panel=$('#facilitator-panel'),s=state.current;
  panel.hidden=!s || (!!s.consensus && !state.chatOpen);
  document.body.classList.toggle('has-facilitator',!panel.hidden);if(panel.hidden)return;
  const draft=$('#facilitator-message')?.value||'',priorId=panel.dataset.runId;
  const focused=document.activeElement?.id==='facilitator-message', selection=focused?[$('#facilitator-message').selectionStart,$('#facilitator-message').selectionEnd]:null;
  panel.innerHTML=(s.consensus?'<button class="button quiet" data-action="chat">Close facilitator ×</button>':'')+facilitatorMarkup(s,e);panel.dataset.runId=s.id;
  if(priorId===s.id){$('#facilitator-message').value=draft;if(focused){$('#facilitator-message').focus();$('#facilitator-message').setSelectionRange(...selection);}}
  const messages=panel.querySelector('.facilitator-messages');messages.scrollTop=messages.scrollHeight;
}
function renderSession(){
  const s=state.current;if(!s)return;rememberView(s.id);renderFacilitator();
  const openDetails=[...document.querySelectorAll('#main details[open][id]')].map(d=>d.id);
  if(s.consensus){
    const form=$('#decision-form');
    const unsent=form?.dataset.runId===s.id?[...new FormData(form)]:[];
    const draft=$('.candidate .draft');
    const draftScroll=draft?.dataset.version===s.consensus.versions.at(-1)?.id?draft?.scrollTop:0;
    $('#main').innerHTML=consensusMarkup(s,{e,names,date,serverVersion:state.version,tab:state.tab,chatOpen:state.chatOpen,history:()=>researchMarkup(s,e)+historyPanel(s),files:runFilesMarkup(s)});
    for(const id of openDetails){const d=document.getElementById(id);if(d)d.open=true;}
    for(const [key,value] of unsent){const field=$('#decision-form')?.elements.namedItem(key);if(field)field.value=value;}
    const next=$('.candidate .draft');
    if(next){next.dataset.version=s.consensus.versions.at(-1).id;next.scrollTop=draftScroll||0;}
    renderedAt=s.updated;return;
  }
  const final=s.stage==='final', active=s.tasks.some(t=>t.status==='running');
  const order=final?s.order:['A','B'];
  const banner=s.status==='error'?`<div class="banner error"><strong>This step needs attention.</strong><br>${e(s.error)}<br><span class="small">Completed peer work is saved. Retrying makes another provider request and may incur additional charges.</span></div>`:s.status==='paused'||s.status==='stopped'?`<div class="banner warn"><strong>${s.status==='paused'?'Paused':'Stopped'}.</strong> ${active?'Current requests are settling; completed results will be saved.':'Your work is saved. Resume when you are ready.'}</div>`:s.status==='ready'?'<div class="banner">Your session is saved. Start when the brief and selected providers are ready.</div>':'';
  const stageOrder=['draft','review','revise1',...(s.config.cycles===2?['opening',...(s.config.discussionTurns===3?['response']:[]),'resolution','checkpoint','revise2']:[]),'final'];
  $('#main').innerHTML=`<header class="topbar"><span>WORKSPACE <span class="separator">/</span> ${final?'Final comparison':e(stages[s.stage])}</span><span class="local-badge">${e(s.status)} · saved locally</span></header>${active?'<div class="progress-line"></div>':''}<section class="page"><div class="page-heading"><div><div class="eyebrow">${s.config.demo?'PRACTICE · NO API CALLS':final?'TWO CANDIDATES. YOUR DECISION.':'INDEPENDENT THINKING, SHARED PROGRESS'}</div><h1>${e(s.config.title)}</h1><p class="muted">${final?'Your final candidates are ready.':e(stages[s.stage])}</p></div><div class="toolbar">${!final&&s.status!=='running'&&!active&&!['waiting','checkpoint'].includes(s.status)?`<button class="button primary" data-action="start">${s.status==='ready'?'Start independent drafts':'Resume / retry unfinished work'}</button>`:''}${s.status==='running'?'<button class="button" data-action="pause">Pause</button><button class="button danger" data-action="stop">Stop</button>':''}${!final?'<button class="button" data-action="intervene">Give direction</button>':''}<button class="button" id="edit-session-instructions">Shared instructions</button><button class="button" data-action="branch">New run from this brief</button></div></div>${banner}<div class="banner">This run uses the earlier two-candidate workflow. <button class="button" data-action="consensus" ${active?'disabled':''}>Continue toward one agreed output</button></div>${s.config.demo?'<p class="small muted">Practice uses fixed local responses to demonstrate the workflow. It does not generate an answer to your brief.</p>':''}<div class="steps">${stageOrder.map((stage,i)=>`<span class="step ${stage===s.stage?'current':i<stageOrder.indexOf(s.stage)?'done':''}">${e(stages[stage])}</span>`).join('')}</div>${decisionsPanel(s)}<div class="candidate-grid spacer">${order.map((actor,i)=>{
    const model=s.config.models[actor],draft=s.drafts[actor].at(-1),task=s.tasks.filter(t=>t.actor===actor).at(-1),label=final?`Candidate ${i+1}`:`Author ${actor}`;
    return `<article class="panel candidate"><div class="candidate-head"><div class="candidate-title"><span class="avatar ${i?'b':''}">${final?i+1:actor}</span><div><h2>${label}</h2><small>${final&&!state.revealed?'Identity hidden':`${e(names[model.provider])} · ${e(model.model)}`}</small></div></div><span class="badge">${task?.status==='running'?'Working…':draft?e(stages[draft.stage]):'Ready'}</span></div><div class="draft" data-draft="${actor}">${e(draft?.text || '')}</div><div class="candidate-foot">${final?`<button class="button ${s.selected===actor?'primary':''}" data-select="${actor}">${s.selected===actor?'Selected':`Choose ${label.toLowerCase()}`}</button>`:`<span class="small muted">${s.drafts[actor].length} saved version${s.drafts[actor].length===1?'':'s'}</span>`}${draft?.limitations?.length?`<p class="small"><strong>Limitations:</strong> ${e(draft.limitations.join('; '))}</p>`:''}</div></article>`;
  }).join('')}</div><div class="metrics"><span>${s.usage.requests}${s.config.unrestricted?'':` / ${s.config.maxCalls}`} requests</span><span>${s.usage.input.toLocaleString()} input · ${s.usage.output.toLocaleString()} output tokens</span><span>${s.usage.pricingAvailable?`Estimated $${s.usage.estimatedCost.toFixed(4)} · reserved $${s.usage.reservedCost.toFixed(4)}`:'Cost unavailable · model prices not entered'}</span>${s.usage.unknownUsage?`<span>${s.usage.unknownUsage} request(s) with unknown usage</span>`:''}<button class="text-link" data-action="limits">${s.config.unrestricted?'No app run caps':'Run limits'}</button></div>${final?finalPanel(s):''}${runFilesMarkup(s)}${historyPanel(s)}<div class="toolbar spacer"><button class="button" data-action="export-both">Export both drafts</button><button class="button quiet" data-action="export-record">Export drafts + process record</button></div></section>`;
  for(const id of openDetails){const d=document.getElementById(id);if(d)d.open=true;}
  renderedAt=s.updated;
}
function modal(title,content){$('.modal-notice').hidden=true;$('#modal-content').innerHTML=`<div class="dialog-head"><h2 id="modal-title">${e(title)}</h2><button class="button quiet" data-close aria-label="Close dialog">✕</button></div>${content}`;if(!$('#modal').open)$('#modal').showModal();}
async function showConnections(){
  const data=await api('/api/bootstrap');state.token=data.token;state.providers=data.providers;refreshSummary(state,e);
  modal('API keys · app settings',`<p class="small muted">Add one key per provider here. Every session and every model from that provider reuse it automatically. You do not enter keys when creating sessions.</p><p class="small muted">Keys are never included in workspace exports or returned to the browser after saving.</p>${state.providers.map(p=>`<form class="key-row" data-key-form="${p.id}"><h3>${e(p.name)} <span class="badge">${p.configured?'Key configured · '+e(p.source):'No key configured'}</span></h3><label>API key<input type="password" name="key" autocomplete="off" placeholder="Paste a key to add or replace it" required></label><label class="check"><input type="checkbox" name="remember" checked>Save for all sessions on this computer</label><p class="small muted">Remembering stores the key in a permission-restricted, unencrypted local file. Uncheck to keep it only until the app exits; it still works across all sessions.</p><div class="toolbar"><button class="button primary">Save key</button><button type="button" class="button" data-check-provider="${p.id}" ${p.configured?'':'disabled'}>Check connection</button>${p.source==='file'||p.source==='memory'?`<button type="button" class="button quiet" data-remove-provider="${p.id}">Remove saved key</button>`:''}</div></form>`).join('')}`);
}
async function action(name){
  const s=state.current;if(!s)return;
  const path=`/api/sessions/${s.id}`;
  if(name==='chat'){
    state.chatOpen=!state.chatOpen;
    renderSession();
    if(state.chatOpen) $('#facilitator-message').focus();
    else $('#main [data-action=chat]').focus();
    return;
  }
  if(name==='copy'){
    const answer=s.consensus.versions.at(-1).text;
    try {await navigator.clipboard.writeText(answer);notify('Answer copied.');}
    catch {
      modal('Copy answer',`<textarea id="copy-text" class="editor" readonly>${e(answer)}</textarea><p>Copy the selected text using your keyboard.</p>`);
      $('#copy-text').select();
    }
    return;
  }
  if(name==='adopt'||name==='extend'){
    const v=s.consensus.versions.at(-1), d=s.decisions.find(d=>!d.answered);
    const adopt=name==='adopt';
    modal(adopt?`Use version ${s.consensus.versions.length}?`:'Allow one more round?',`<form id="resolve-form" data-run-id="${e(s.id)}">
      <input type="hidden" name="action" value="${name}">
      <input type="hidden" name="decisionId" value="${e(d.id)}">
      <input type="hidden" name="candidateId" value="${e(v.id)}">
      <input type="hidden" name="hash" value="${e(v.hash)}">
      ${adopt?`<p>This saves the exact text below as <strong>User-directed</strong>, with outstanding reservations. Your note goes in the record. The draft will stay unchanged.</p>
        <div class="adoption-preview">${e(v.text)}</div>
        <label>Why are you choosing this version?<textarea name="reason" required rows="2"></textarea></label>`
      :'<p>The other author will prepare a revision and both models will review it. Any remaining objections come back to you. This uses three more generation requests. To include new instructions, cancel and send a ruling instead.</p>'}
      <div class="toolbar"><button class="button primary" type="submit">${adopt?'Save as user-directed':'Start one more round'}</button><button class="button" type="button" data-close>Cancel</button></div>
    </form>`);
    return;
  }
  if(['start','pause','stop','consensus','research'].includes(name)){state.current=await api(`${path}/${name}`,{});renderSession();await refreshList();return;}
  if(name==='branch'){const current=await api(path);showSetup(current);return;}
  if(name==='reveal'){state.revealed=!state.revealed;renderSession();return;}
  if(name==='keep-both'){state.current=await api(`${path}/select`,{selected:'both'});renderSession();return;}
  if(name==='preserve'){for(const t of document.querySelectorAll('#decision-form textarea'))t.value='Preserve both approaches where feasible. Keep uncertainty explicit. Implement only confirmed shared improvements and retain distinct final candidates.';return;}
  if(name==='intervene'){
    if(s.status==='running')state.current=await api(`${path}/pause`,{});
    renderSession();
    modal('Give both authors direction',`<p class="small muted">This clarification is saved and sent to both authors. The models will review the result again against your updated direction. For a substantial change to the brief, start a new run.</p><form id="intervene-form"><label>Your direction<textarea name="direction" rows="5" required></textarea></label><button class="button primary">Record direction & continue</button></form>`);return;
  }
  if(name==='limits'){
    modal('Run limits',`<p>${s.consensus?`Up to ${s.roundLimit} shared versions. A repeated draft or objection pauses revisions sooner. You decide whether to authorize another round.`:'This run uses the earlier workflow.'}</p>
      <p>${s.config.unrestricted?'Provider context and output limits apply. There is no separate spending cap.':`Up to ${s.config.maxCalls} requests and ${s.config.maxOutputTokens} output tokens per request.`}</p>
      <p class="small muted">Restarting unfinished work can incur further charges. Completed peer work stays saved. Token estimates exclude search fees, facilitator chat, discounts and special rates.</p>
      ${s.config.unrestricted?'':`<form id="limits-form"><button class="button primary" ${s.status==='running'?'disabled':''}>Remove legacy request and token caps</button></form>`}`);
    return;
  }
  if(name==='edit'){
    modal('Edit your selected draft',`<p class="small muted">Your edits are saved separately. This does not initiate another model revision.</p><form id="edit-form"><label>Final Markdown<textarea class="editor" name="editedDraft" rows="14">${e(s.editedDraft ?? lastDraft(s,s.selected))}</textarea></label><button class="button primary">Save edited selection</button></form>`);return;
  }
  if(name==='challenge'){state.current=await api(`${path}/compare`,{message:'Challenge my recorded preference. Make the strongest evidence-based case for the alternative, then explain what would justify keeping my choice.',disclosePreference:true});renderSession();return;}
  if(name.startsWith('export-')){
    const response=await fetch(`${path}/export?kind=${name==='export-selected'?'selected':'both'}&record=${name==='export-record'}`);
    if(!response.ok)throw new Error((await response.json()).error);
    download(await response.text(),`${s.config.title.replace(/[^a-z0-9 -]/gi,'').slice(0,80)||'drafts'}.md`,'text/markdown');
  }
}
function download(text,filename,type){const url=URL.createObjectURL(new Blob([text],{type}));const a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}

document.addEventListener('click',ev=>{
  const button=ev.target.closest('button');if(!button)return;
  if(button.hasAttribute('data-close')){$('#modal').close();return;}
  if(button.type==='submit' && button.form)return;
  void perform(async()=>{
    if(button.dataset.tab){
      state.tab=button.dataset.tab;renderSession();
      $('#main [aria-pressed=true][data-tab]')?.focus({preventScroll:true});return;
    }
    if(button.dataset.option){
      const field=$('#decision-form').elements.namedItem('decision-'+button.dataset.option);
      field.value=button.textContent;field.focus();return;
    }
    if(button.id==='facilitator-direct'){
      const form=$('#facilitator-form'),id=form.dataset.runId,message=$('#facilitator-message').value;
      state.current=await api(`/api/sessions/${id}/facilitator-direct`,{message,expectedState:form.dataset.stateToken});$('#facilitator-message').value='';renderSession();await refreshList();return;
    }
    if(button.id==='new-session'){const data=await api('/api/bootstrap');state.preferences=data.preferences;state.providers=data.providers;state.token=data.token;showSetup();return;}
    if(button.id==='saved-prompts'){promptLibrary();return;}
    if(button.id==='save-prompt'){openPromptSave();return;}
    if(button.dataset.promptUse!=null||button.id==='load-instruction-defaults'){
      $('#instructions').value=button.id==='load-instruction-defaults'?state.preferences.instructions||'':state.preferences.prompts[button.dataset.promptUse].instructions;
      $('#modal').close();$('#instructions').focus();return;
    }
    if(button.dataset.promptDelete!=null){
      const prompt=state.preferences.prompts[button.dataset.promptDelete];
      if(confirm(`Remove “${prompt.name}” from saved prompts? Existing runs keep their copies.`)){
        state.preferences=await api('/api/preferences/prompts',{name:prompt.name,remove:true});promptLibrary();
      }
      return;
    }
    if(button.id==='save-instruction-defaults'){
      state.preferences=await api('/api/preferences/instructions',{instructions:$('#instructions').value});
      $('#modal').close();notify('Workspace default saved for new sessions.');return;
    }
    if(button.id==='manage-project-files'){
      modal('Project files','<div id="project-library-panel"></div>');
      projectFilesPanel($('#project-library-panel'),{api,notify,projectId:state.current.projectSettings.projectId,libraryOnly:true,initialTitle:state.current.config.title,onProjectChange:async projectId=>{state.current=await api(`/api/sessions/${state.current.id}/project`,{projectId});}});return;
    }
    if(button.id==='edit-session-instructions'){
      const run=await api(`/api/sessions/${state.current?.id || state.parentId}`);
      modal('Shared system instructions',`<p class="small muted">Session defaults apply to future runs. Existing runs keep their original instructions.</p><form id="session-instructions-form" data-run-id="${e(run.id)}"><label>Session defaults<textarea name="instructions" rows="7">${e(run.instructionSettings.instructions)}</textarea></label><button class="button primary">Save session defaults</button></form><details><summary>Instructions used by this run</summary><pre>${e(run.config.instructions || 'Not supplied')}</pre></details>`);return;
    }
    if(button.id==='connections'||button.hasAttribute('data-open-keys')){await showConnections();return;}
    if(button.id==='import-workspace'){$('#import-file').click();return;}
    if(button.id==='export-workspace'){download(JSON.stringify(await api('/api/workspace/export'),null,2),'collaborator-workspace.json','application/json');return;}
    if(button.id==='practice'){
      state.tab='answer';state.chatOpen=false;
      const s=await api('/api/sessions',{title:'Practice · A better pilot proposal',brief:'Develop a practical pilot proposal with clear success criteria and distinct perspectives.',demo:true,mode:$('[name=mode]').value,models:{A:{},B:{}}});
      state.current=await api(`/api/sessions/${s.id}/start`,{});renderSession();await refreshList();return;
    }
    if(button.dataset.session){await openSession(button.dataset.session);return;}
    if(button.dataset.action){await action(button.dataset.action);return;}
    if(button.dataset.select){state.current=await api(`/api/sessions/${state.current.id}/select`,{selected:button.dataset.select});renderSession();return;}
    if(button.dataset.loadModels){
      const actor=button.dataset.loadModels,provider=$(`[name=provider${actor}]`).value;if(!provider)throw new Error('Choose a provider first');
      const models=await api(`/api/models?provider=${encodeURIComponent(provider)}`);
      const select=$(`[name=model${actor}]`), existing=new Set([...select.options].map(o=>o.value));
      const group=document.createElement('optgroup'); group.label='More models in your account';
      for(const m of models)if(!existing.has(m.id)){const option=document.createElement('option');option.value=m.id;option.textContent=m.name;group.append(option);}
      select.append(group);notify(`${models.length} account models checked. Additional choices are in the dropdown; structured-output support varies.`);return;
    }
    if(button.dataset.checkProvider){const models=await api(`/api/models?provider=${button.dataset.checkProvider}`);notify(`Connection accepted. ${models.length} models returned.`);return;}
    if(button.dataset.removeProvider){await api('/api/credentials',{provider:button.dataset.removeProvider,key:''});await showConnections();}
  });
});
document.addEventListener('submit',ev=>{
  ev.preventDefault();const form=ev.target;
  if(form.id==='facilitator-form'){
    const id=form.dataset.runId,message=$('#facilitator-message').value;if(!message.trim())return;
    form.querySelector('[type=submit]').disabled=true;$('#facilitator-message').value='';
    void api(`/api/sessions/${id}/facilitator-chat`,{message}).then(next=>{if(state.current?.id===id){state.current=next;renderSession();}}).catch(error=>{notify(error.message);if(state.current?.id===id){$('#facilitator-message').value=message;renderFacilitator();}});return;
  }
  void perform(async()=>{
    const data=Object.fromEntries(new FormData(form));
    if(form.id==='prompt-form'){
      state.preferences=await api('/api/preferences/prompts',{name:data.name,instructions:$('#instructions').value});
      $('#modal').close();notify('Saved to your prompt library.');return;
    }
    if(form.id==='setup-form'){
      const saveOnly=ev.submitter?.value==='save';
      await state.filesPanel.ready;
      const config=formConfig(form,state);
      const s=await api('/api/sessions',config);
      state.current=s;state.tab='answer';state.chatOpen=false;
      window.scrollTo(0,0);renderSession();listSessions();
      if(!saveOnly) {state.current=await api(`/api/sessions/${s.id}/start`,{});renderSession();}
      await refreshList();return;
    }
    if(form.id==='session-instructions-form'){
      const run=await api(`/api/sessions/${form.dataset.runId}/instructions`,{instructions:data.instructions});
      $('#modal').close();
      if(state.current){state.current=run;renderSession();}
      else $('[name=instructions]').value=run.instructionSettings.instructions;
      notify('Session defaults saved for future runs.');return;
    }
    if(form.dataset.keyForm){await api('/api/credentials',{provider:form.dataset.keyForm,key:data.key,remember:data.remember==='on'});form.reset();await showConnections();notify('Key saved in the local service.');return;}
    const s=state.current,path=`/api/sessions/${s.id}`;
    if(form.id==='resolve-form'){
      if(s.id!==form.dataset.runId)throw new Error('Open the current decision to continue.');
      state.current=await api(`${path}/decision`,data);state.tab='answer';
    }else if(form.id==='decision-form'){
      state.tab='answer';
      const answers=s.decisions.filter(d=>!d.answered && data[`decision-${d.id}`]?.trim()).map(d=>({id:d.id,text:data[`decision-${d.id}`]}));
      state.current=await api(`${path}/direction`,{answers,direction:data.direction,checkpoint:s.stage==='checkpoint'});
    }else if(form.id==='intervene-form')state.current=await api(`${path}/direction`,{direction:data.direction});
    else if(form.id==='limits-form')state.current=await api(`${path}/limits`,{unrestricted:true});
    else if(form.id==='edit-form')state.current=await api(`${path}/select`,{selected:s.selected,editedDraft:data.editedDraft});
    else if(form.id==='compare-form')state.current=await api(`${path}/compare`,{message:data.message});
    else return;
    $('#modal').close();renderSession();
    if (form.id==='resolve-form'||form.id==='decision-form') window.scrollTo(0,0);
    await refreshList();
  });
});
document.addEventListener('change',ev=>{
  if(ev.target.id==='preference')void perform(async()=>{state.current=await api(`/api/sessions/${state.current.id}/select`,{preference:ev.target.value||null});renderSession();});
  if(ev.target.id==='import-file')void perform(async()=>{
    const file=ev.target.files[0];if(!file)return;if(file.size>200*1024*1024)throw new Error('Workspace import is limited to 200 MB.');
    const result=await api('/api/workspace/import',JSON.parse(await file.text()));ev.target.value='';await refreshList();notify(`Imported ${result.ids.length} sessions as separate copies. API keys are configured separately.`);if(result.ids[0])await openSession(result.ids[0]);
  });
});
// Refresh just the clocks. A long response may leave the saved run unchanged
// for minutes. Avoid rebuilding the page or disturbing a selection each second.
function updateClocks(){
  if(document.hidden || $('.run-progress.disconnected')) return;
  const now=Date.now();
  for(const clock of document.querySelectorAll('#main time[data-running-since]')){
    const value=elapsedTime(now-Number(clock.dataset.runningSince));
    if(clock.textContent!==value) clock.textContent=value;
  }
}

function showConnection(connected){
  const panel=$('.run-progress');
  if(!panel)return;
  panel.classList.toggle('disconnected',!connected);
  panel.querySelector('.connection-warning').hidden=connected;
}

async function poll(){
  if(polling || state.busy || !state.current || document.hidden)return;
  polling=true;
  const prior=state.current;
  try{
    const next=await api(`/api/sessions/${prior.id}?since=${encodeURIComponent(renderedAt)}`,undefined,AbortSignal.timeout(12000));
    if(state.busy||state.current!==prior)return;
    showConnection(true);
    if(next.unchanged){
      if(next.activity) {
        prior.activity=next.activity;
        for(const label of document.querySelectorAll('#main [data-reply-actor]')){
          const value=activityLabel(next.activity[label.dataset.replyActor]);
          if(label.textContent!==value) label.textContent=value;
        }
      }
      return;
    }
    state.current=next;
    if(next.updated!==renderedAt && !$('#modal').open && (!['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName)||document.activeElement?.id==='facilitator-message')){
      renderSession();await refreshList();
    }
  }catch{
    if(state.current===prior)showConnection(false);
  }finally{polling=false;}
}
async function initialize(){
  try{
    const data=await api('/api/bootstrap');
    if (!data.version) throw new Error('Restart Collaborator to load the new workspace.');
    Object.assign(state,data);
    $('.brand small').textContent=data.version;
    const running=data.sessions.filter(s=>s.status==='running'||s.inFlight);
    const reload=performance.getEntriesByType('navigation')[0]?.type==='reload';
    let saved;
    try { saved=sessionStorage.getItem('collaborator.current'); } catch { /* Optional. */ }
    const previous=data.sessions.find(s=>s.id===saved);
    if(reload && previous) await openSession(previous.id);
    else if(reload && !saved && running.length===1) await openSession(running[0].id);
    else showSetup();
    if(document.modelContext?.registerTool){
      const lifecycle=new AbortController();window.addEventListener('pagehide',()=>lifecycle.abort(),{once:true});
      await document.modelContext.registerTool({name:'open_saved_collaboration',title:'Open a saved collaboration',description:'Open an existing saved collaboration session without starting model calls.',inputSchema:{type:'object',properties:{sessionId:{type:'string'}},required:['sessionId'],additionalProperties:false},annotations:{readOnlyHint:true,untrustedContentHint:true},execute:async input=>{if(typeof input?.sessionId!=='string'||!state.sessions.some(s=>s.id===input.sessionId))throw new Error('Choose a known session ID');await openSession(input.sessionId);return {id:state.current.id,title:state.current.config.title,status:state.current.status};}},{signal:lifecycle.signal});
    }
  }catch(error){notify(`Unable to connect to the local service: ${error.message}`);}
}
void initialize();
setInterval(poll,1200);
setInterval(updateClocks,1000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden) void poll();});

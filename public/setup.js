import { modelCatalog, modelInfo, effortLabels, runPresets } from './models.js';
import { projectFilesPanel } from './project-files.js';

const $ = selector => document.querySelector(selector);
const actors = ['A','B'];
const field = name => document.querySelector(`#setup-form [name="${name}"]`);
const actorModel = actor => field('model'+actor).value === '__custom'
  ? field('customModel'+actor).value : field('model'+actor).value;
const choices = (provider, id = '') => modelCatalog.filter(m => m.provider === provider).map(m =>
  `<option value="${m.id}" ${m.id===id?'selected':''}>${m.name}</option>`).join('');
const efforts = (info, selected) => (info?.efforts || ['default']).map(v =>
  `<option value="${v}" ${selected===v?'selected':''}>${effortLabels[v]}</option>`).join('');

function renderModels(models, e) {
  $('#model-fields').innerHTML = actors.map(actor => {
    const m = models[actor];
    const info = modelInfo(m.provider,m.model);
    return `<div class="model-setting">
      <strong>Author ${actor}</strong>
      <div class="model-row">
        <select name="provider${actor}" data-provider="${actor}" aria-label="Provider for ${actor}" required>
          <option value="openai" ${m.provider==='openai'?'selected':''}>OpenAI</option>
          <option value="anthropic" ${m.provider==='anthropic'?'selected':''}>Anthropic</option>
        </select>
        <select name="model${actor}" data-model="${actor}" aria-label="Model for ${actor}" required>
          ${choices(m.provider,m.model)}<option value="__custom" ${!info?'selected':''}>Another model…</option>
        </select>
      </div>
      <label id="custom-label-${actor}" ${info?'hidden':''}>Exact API model ID<input name="customModel${actor}" value="${info?'':e(m.model)}" ${info?'':'required'}></label>
      <label>Reasoning depth<select name="effort${actor}" ${info?'':'disabled'}>${efforts(info,m.effort)}</select></label>
      <button type="button" class="text-link" data-load-models="${actor}">Load more models from my account</button>
      <details><summary>Rates per million tokens</summary>
        <div class="prices"><label>Input USD<input type="number" name="inputRate${actor}" min="0" step="any" value="${e(m.inputRate??info?.inputRate??'')}"></label>
        <label>Output USD<input type="number" name="outputRate${actor}" min="0" step="any" value="${e(m.outputRate??info?.outputRate??'')}"></label></div>
      </details></div>`;
  }).join('');
}

function syncModel(actor) {
  const custom = field('model'+actor).value==='__custom';
  $('#custom-label-'+actor).hidden=!custom;
  field('customModel'+actor).required=custom;
  const info=modelInfo(field('provider'+actor).value,actorModel(actor));
  const effort=field('effort'+actor);
  effort.innerHTML=efforts(info,'default');
  effort.disabled=!info;
  for (const rate of ['inputRate','outputRate']) field(rate+actor).value=info?.[rate]??'';
}

export function refreshSummary(state,e) {
  if (!$('#setup-form')) return;
  const quick=field('mode').value==='quick';
  const missing = new Set();
  $('#show-models').innerHTML=actors.map(actor=>{
    const provider=field('provider'+actor).value, id=actorModel(actor);
    const status=state.providers.find(p=>p.id===provider);
    if (!status?.configured) missing.add(provider==='openai'?'OpenAI':'Anthropic');
    return `<span class="model-tag ${provider}">${e(modelInfo(provider,id)?.name||id||'Select model')} <small>${e(effortLabels[field('effort'+actor).value])}</small></span>`;
  }).join('<span class="pair-plus">+</span>');
  $('#key-note').innerHTML=missing.size?`<button class="text-link" type="button" data-open-keys>Set up ${[...missing].join(' and ')} API keys</button>`:'';
  const rounds=Number(field('maxRounds').value);
  $('#settings-summary').textContent=`${quick?'Quick bounce':'Thorough review'} · ${rounds} round${rounds===1?'':'s'}`;
  $('#materials').hidden=quick;
  field('references').disabled=quick;
  $('#research-option').hidden=quick;
  field('webResearch').disabled=quick;
  const research=!quick && field('webResearch').checked;
  $('#research-help').hidden=!research;
  $('#mode-description').textContent=quick?'Quick bounce uses only your prompts and criteria. It skips file sharing and peer critique.':'Both models draft independently, review each other’s work and refine one answer.';
  $('#run-note').textContent=`${(quick?5:9)+(research?2:0)} requests for first-pass agreement · API charges apply`;
  $('#cost-note').textContent='A further round normally adds seven requests. Price estimates exclude web tools, special rates and facilitator chat. The round limit controls revisions. Total charges depend on usage.';
}

export function setupForm(state, {e, api, notify}, parent) {
  const form=$('#setup-form'), config=parent?.config||{};
  state.parentId=parent?.id||null;
  field('brief').value=config.brief||'';
  field('instructions').value=parent?.instructionSettings.instructions ?? state.preferences.instructions ?? '';
  state.inherited=field('instructions').value;
  field('criteria').value=config.criteria||'';
  field('references').value=config.references||'';
  field('maxRounds').value=config.maxRounds??3;
  field('mode').value=config.mode||'thorough';
  field('webResearch').checked=false;
  if (parent) {
    $('h1').textContent='Start a new run';
    field('title').value=(config.title.slice(0,148)+' · new run');
    $('#instructions-help').hidden=false;
    $('#instructions-help').textContent='Inherited from the session. Changes here apply only to this run.';
  }
  const projectId=parent?.projectSettings.projectId || null;
  state.filesPanel=projectFilesPanel($('#project-files'),{api,notify,projectId,
    selectedIds:parent && projectId===parent.projectId ? parent.fileIds : []});
  function toggle(buttonId,targetId,visible){
    const button=$('#'+buttonId), target=$('#'+targetId);
    function show(open){target.hidden=!open;button.setAttribute('aria-expanded',String(open));}
    show(visible);
    button.onclick=()=>{
      const hasText=targetId==='reference-field' && field('references').value.trim();
      show(Boolean(hasText)||target.hidden);
      if(!target.hidden)target.querySelector('textarea,select')?.focus();
    };
  }
  toggle('toggle-library','project-choice',!!projectId);
  toggle('toggle-references','reference-field',!!config.references);
  const references=field('references'), referenceButton=$('#toggle-references');
  const markReferences=()=>{
    referenceButton.textContent=references.value.trim()?'Text attached · edit':'Paste text';
  };
  references.addEventListener('input',markReferences);
  markReferences();
  const preferred=()=>{renderModels(runPresets.deep.models,e);refreshSummary(state,e);};
  preferred();
  $('#restore-pair').onclick=preferred;
  if (parent && actors.every(a=>['openai','anthropic'].includes(config.models[a].provider))) {
    const previous=document.createElement('button');
    previous.type='button';previous.className='text-link';previous.textContent='Use previous pair';
    previous.onclick=()=>{renderModels(config.models,e);refreshSummary(state,e);};
    $('#restore-pair').before(previous);
  }
  $('#show-models').onclick=()=>{
    $('#advanced').open=true;
    field('modelA').focus();
  };
  form.onchange=({target})=>{
    const actor=target.dataset.provider;
    if(actor) {
      field('model'+actor).innerHTML=choices(target.value)+'<option value="__custom">Another model…</option>';
      field('customModel'+actor).value='';
    }
    const changed=actor||target.dataset.model;
    if(changed) syncModel(changed);
    if(target.name.startsWith('customModel')) syncModel(target.name.slice(-1));
    refreshSummary(state,e);
  };
  form.addEventListener('invalid',ev=>{if(ev.target.closest('#advanced')) $('#advanced').open=true;}, true);
}

export function formConfig(form,state) {
  const data=Object.fromEntries(new FormData(form));
  const models={};
  for (const a of actors) models[a]={provider:data['provider'+a],model:actorModel(a),effort:data['effort'+a]||'default',inputRate:data['inputRate'+a],outputRate:data['outputRate'+a]};
  const brief=data.brief.trim();
  if (!brief) throw new Error('Enter your prompt before starting.');
  const title=data.title.trim() || brief.replace(/\s+/gu,' ').slice(0,70);
  const materials=data.mode==='quick'?{projectId:null,fileIds:[],references:''}:state.filesPanel.selection();
  const instructionOverride=state.parentId&&state.inherited!==data.instructions ? data.instructions : null;
  return {...data, ...materials, title, brief, cycles:data.mode==='quick'?1:2, instructionOverride, models, webResearch:data.mode==='thorough'&&data.webResearch==='on', unrestricted:true, parentId:state.parentId};
}

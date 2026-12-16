import { modelInfo, effortLabels } from './models.js';

const labels = {
  research:'Web research', draft:'Independent drafts', review:'Cross-review', revise1:'Revisions',
  synthesize:'Synthesis', validate:'Independent review', negotiate:'Discussion',
  reconcile:'Reconciliation', final:'Final answer'
};
const actors=['A','B'];
const decisionName = {approve:'Approved', revise:'Revision requested', arbitrate:'Decision requested', clarify:'Clarification needed'};
const suggestionName = {accept:'Accepted',partial:'Partly accepted',reject:'Declined'};
const byVersion = (items, v) => items.filter(r => r.candidateId === v.id && r.hash === v.hash);
const empty = text => `<p class="muted placeholder">${text}</p>`;

const activity = {
  research:'Gathering sources', draft:'Writing independent drafts', review:'Reviewing each other’s drafts',
  revise1:'Revising the drafts', synthesize:'Writing the shared draft', validate:'Reviewing the shared draft',
  negotiate:'Discussing objections', reconcile:'Resolving differences'
};

export function elapsedTime(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const pad = n => String(n).padStart(2,'0');
  return [ ...(total >= 3600 ? [Math.floor(total/3600)] : []), pad(Math.floor(total/60)%60), pad(total%60) ].join(':');
}

function timer(start, end, now) {
  if (!Number.isFinite(start)) return '';
  return Number.isFinite(end)
    ? `<time>${elapsedTime(end-start)}</time>`
    : `<time data-running-since="${start}" aria-live="off">${elapsedTime(now-start)}</time>`;
}

export function activityLabel(value) {
  return value === 'receiving' ? 'Receiving reply' : value === 'connected' ? 'Connected' : 'Awaiting reply';
}

// Use the latest attempt for this step so votes on older versions never count here.
function liveProgress(s, name, now) {
  const running = s.tasks.findLast(t => t.status === 'running');
  const failure = s.status === 'error' && s.tasks.findLast(t =>
    t.stage === s.stage && ['failed','unknown'].includes(t.status));
  const current = running || failure;
  const checking = !current && s.status === 'running';
  if (!current && !checking) return '';
  const stage = current?.stage ?? s.stage;
  const key = current?.stepKey ?? stage;
  const expected = stage === 'synthesize' && current ? [current.actor] : actors;
  const rows = expected.map(actor => ({
    actor, task: current && s.tasks.findLast(t => t.actor === actor && (t.stepKey ?? t.stage) === key)
  }));
  const done = rows.filter(r => r.task?.status === 'completed').length;
  const heading = checking ? 'Checking model access'
    : !running ? 'Review interrupted'
    : s.status === 'paused' ? 'Paused · finishing current requests'
    : s.status === 'stopped' ? 'Stopping requests'
    : s.status !== 'running' ? 'Waiting for outstanding replies'
    : activity[stage] || 'Waiting for replies';
  const tally = checking ? 'Preparing requests' : expected.length === 1 ? `Version ${s.consensus.versions.length+1}`
    : `${done} of ${expected.length} replies received`;
  const lanes = rows.map(({actor, task}) => {
    const state = task?.status ?? (checking?'preparing':'missing');
    const label = {running:activityLabel(s.activity?.[actor]), completed:'Received', failed:'Failed', unknown:'Interrupted',
      stale:'Superseded', preparing:'Connecting', missing:'No reply'}[state] || 'Waiting';
    const status = state === 'running' || state === 'preparing' ? 'pending' : state === 'completed' ? 'received' : 'interrupted';
    const duration = task && (state === 'running' || task.finished)
      ? timer(Date.parse(task.started), Date.parse(task.finished), now) : '';
    return `<div class="reply-lane ${status}">
      <div class="lane-label"><strong>${name(actor)}</strong>
        <span>${status==='received'?'✓ ':''}${state==='running'?`<span data-reply-actor="${actor}">${label}</span>`:label} ${duration}</span></div>
      <div class="lane-track" aria-hidden="true"></div>
    </div>`;
  }).join('');
  return `<section class="run-progress" aria-label="Live progress">
    <div class="live-heading" role="status">
      <strong>${running||checking?'<span class="activity-ring" aria-hidden="true"></span>':''}${heading}</strong><span>${tally}</span>
    </div>
    <div class="reply-lanes">${lanes}</div>
    <div class="connection-warning" role="alert" hidden>Updates interrupted. Reconnecting to the local app…</div>
  </section>`;
}

function progress(s) {
  const stages = [
    ...(s.config.webResearch?['research']:[]),'draft',
    ...(s.config.mode==='thorough'?['review','revise1']:[]),
    'synthesize','validate',...(['negotiate','reconcile'].includes(s.stage)?['negotiate']:[]),'final'
  ];
  const active=stages.indexOf(s.stage==='reconcile'?'negotiate':s.stage);
  return `<ol class="phase-track" aria-label="Review progress">${stages.map((key,i)=>
    `<li class="${i===active?'now':i<active?'done':''}" ${i===active?'aria-current="step"':''}><span>${i<active?'✓':i+1}</span>${labels[key]}</li>`
  ).join('')}</ol>`;
}

function position(r, actor, {e,name}) {
  return `<div class="position"><div class="row-head"><strong>${name(actor)}</strong>
    ${r?`<span class="badge ${r.decision==='approve'?'agreed':'disputed'}">${decisionName[r.decision]}</span>`:''}</div>
    <p>${r?e(r.reason):'Independent review pending'}</p>
    ${(r?.objections||[]).map(o=>`<div class="objection"><strong>${e(o.issue)}</strong>
      <p class="muted">${e(o.requirement)}</p><p>${e(o.change)}</p></div>`).join('')}</div>`;
}

function rulings(s, helpers) {
  const {e}=helpers;
  const pending=s.decisions.filter(d=>!d.answered);
  if(!pending.length) return '';
  const dispute=pending.length===1 && pending[0].candidateId===s.consensus.versions.at(-1)?.id && !!pending[0].candidateId;
  const busy=s.tasks.some(t=>t.status==='running');
  return `<section class="panel ruling"><div class="eyebrow">Your judgment is needed</div>
    <form id="decision-form" data-run-id="${e(s.id)}">
    ${pending.map(d=>`<section class="decision">
      <h2>${e(d.question)}</h2>
      <p class="muted">${e(d.reason)}</p>
      ${d.positions?.length?`<div class="positions">${d.positions.map(r=>position(r,r.actor,helpers)).join('')}</div>`:`<p>${e(d.position)}</p>`}
      ${d.options?.length?`<div class="toolbar suggestions">${d.options.map(o=>`<button type="button" class="button" data-option="${e(d.id)}">${e(o)}</button>`).join('')}</div>`:''}
      <label>${dispute?'Your ruling':'Your clarification'}<textarea name="decision-${e(d.id)}" rows="2" required placeholder="Tell both models how to proceed…"></textarea></label>
    </section>`).join('')}
    <div class="toolbar"><button class="button primary" type="submit" ${busy?'disabled':''}>${dispute?'Apply ruling & review':'Send to both & continue'}</button>
      ${dispute?`<button class="button" type="button" data-action="extend" ${busy?'disabled':''}>Allow one more round</button>
        <button class="button quiet" type="button" data-action="adopt" ${busy?'disabled':''}>Use this version…</button>`:''}
    </div>
    <p class="small muted">${dispute?'A ruling triggers a new draft and two independent reviews. You can also keep the current text with its reservations.':'Both models will receive your clarification.'}</p>
    </form></section>`;
}

function answer(s, helpers) {
  const {e,name}=helpers;
  const {versions,reviews,directed}=s.consensus, v=versions.at(-1);
  const final=s.stage==='final';
  if(!v){
    const initial = actors.map(actor=>{
      const working=s.tasks.findLast(t=>t.actor===actor);
      const draft=s.drafts[actor].at(-1);
      if (!draft && ['running','error'].includes(s.status)) return '';
      return `<article class="position"><div class="row-head"><strong>${name(actor)}</strong>
        <span class="badge">${e(working?.status||'Ready')}</span></div>
        ${draft?`<details id="draft-${actor}"><summary>View ${draft.stage==='draft'?'independent':'revised'} draft</summary><div class="working-text">${e(draft.text)}</div></details>`
        :`<p class="muted">${s.status==='ready'?'Waiting to start':s.stage==='research'?'Gathering evidence':'Waiting for the first draft'}</p>`}</article>`;
    }).join('');
    return `<article class="panel">${initial?`<div class="positions">${initial}</div>`:''}
      <details id="original-brief"><summary>Your prompt</summary><p class="working-text">${e(s.config.brief)}</p></details></article>`;
  }
  const onVersion=byVersion(reviews,v);
  const choice=directed && s.decisions.find(d=>d.id===directed.decisionId);
  return `<article class="panel candidate">
    <div class="candidate-head"><h2>${final?directed?'User-directed answer':'Agreed output':'Shared draft'}</h2>
      <div class="toolbar"><span class="badge">Version ${versions.length}</span>
      ${final?`<button class="button" data-action="copy">Copy answer</button>
        <button class="button primary" data-action="export-both">${directed?'Export with reservations':'Export agreed output'}</button>`:''}</div></div>
    <div class="draft" tabindex="0">${e(v.text)}</div>
    <div class="candidate-foot">
      ${choice?`<p class="notice-text"><strong>Your decision</strong> · ${e(choice.answer)}</p><h2>Reviewers’ positions</h2>`:''}
      <div class="positions">${actors.map(actor=>position(onVersion.findLast(r=>r.actor===actor),actor,helpers)).join('')}</div>
    </div></article>`;
}

function changes(s,{e,name}) {
  const {versions}=s.consensus;
  const summaries=versions.map((v,i)=>`<div class="record">
    <h3>${i===0?'Initial synthesis':`Revision ${i+1}`} · ${name(v.actor)}</h3>
    <p>${e(v.summary||'No summary supplied.')}</p>
    ${i>0 && v.hash===versions[i-1].hash?'<span class="badge disputed">Text unchanged</span>':''}
  </div>`).join('');
  const edits=actors.map(a=>{
    const revision=s.drafts[a].findLast(d=>d.stage==='revise1');
    if(!revision?.dispositions?.length)return '';
    return `<div class="record"><h3>${name(a)} · Peer recommendations</h3>
      ${revision.dispositions.map(d=>{
        const rec=s.reviews[a]?.recommendations.find(r=>r.id===d.recommendationId);
        return `<div class="objection"><strong>${e(rec?.issue||'Recommendation')}</strong> <span class="badge">${e(suggestionName[d.decision])}</span><p>${e(d.action)}</p><p class="muted">${e(d.reason)}</p></div>`;
      }).join('')}</div>`;
  }).join('');
  return `<section class="panel analysis-view"><h2>What changed</h2>${summaries||edits?summaries+edits:empty('Summaries will appear after the first revision or synthesis.')}</section>`;
}

function disagreements(s,helpers) {
  const {e,name}=helpers;
  const c=s.consensus;
  const disputes=c.versions.map((v,i)=>{
    const reviews=byVersion(c.reviews,v), exchanges=byVersion(c.exchanges,v);
    if(![...reviews,...exchanges].some(r=>r.decision!=='approve'))return '';
    const decisions=s.decisions.filter(d=>d.candidateId===v.id);
    const next=c.versions[i+1];
    const status=next?'Revisited in version '+(i+2):c.directed?'Reservations retained':s.status==='waiting'?'Your decision':'Under review';
    return `<article class="record"><div class="row-head"><h3>Version ${i+1}</h3><span class="badge">${status}</span></div>
      <div class="positions">${reviews.map(r=>position(r,r.actor,helpers)).join('')}</div>
      ${exchanges.map(r=>`<p><strong>${name(r.actor)} · ${labels[r.stage]}</strong> ${e(r.summary||r.reason)}</p>`).join('')}
      ${decisions.map(d=>`<div class="notice-text"><strong>${e(d.question)}</strong><p>${d.superseded?'Superseded':d.answered?'Your decision · '+e(d.answer):'Awaiting your decision'}</p></div>`).join('')}
      ${next?`<p><strong>Next draft</strong> · ${e(next.summary||'See the full version in history.')}</p>`:''}
    </article>`;
  }).join('');
  const dissent=actors.map(a=>(s.drafts[a].findLast(d=>d.stage==='revise1')?.dispositions||[]).filter(d=>d.decision!=='accept').map(d=>{
    const rec=s.reviews[a]?.recommendations.find(r=>r.id===d.recommendationId);
    return `<article class="record"><h3>${name(a)} · ${suggestionName[d.decision]}</h3><p>${e(rec?.change)}</p><p>${e(d.reason)}</p><p>${e(d.action)}</p></article>`;
  }).join('')).join('');
  return `<section class="panel analysis-view"><h2>Disagreements</h2>${disputes||dissent?disputes+dissent:empty('No material disagreements recorded.')}</section>`;
}

function fullHistory(s,helpers) {
  const {e,date,name,history}=helpers;
  const {versions,reviews,exchanges}=s.consensus;
  const record=typeof history==='function'?history():history;
  return `<section class="panel analysis-view"><div class="row-head"><h2>Version history</h2>
      ${s.stage==='final'?'<button class="button" data-action="export-record">Export output + process record</button>':''}</div>
    ${versions.map((v,i)=>`<details id="shared-${i}"><summary>Version ${i+1} · ${name(v.actor)} · ${date(v.at)}</summary>
      <p class="working-text">${e(v.text)}</p>
      ${[...byVersion(reviews,v),...byVersion(exchanges,v)].map(r=>`<div class="record"><h3>${labels[r.stage]}</h3>${position(r,r.actor,helpers)}<p>${e(r.summary)}</p></div>`).join('')}
    </details>`).join('')||empty('Shared versions will appear here.')}
    ${s.decisions.map((d,i)=>`<details id="decision-${i}"><summary>${e(d.question)}</summary><p>${e(d.position)}</p><p>${e(d.answer|| (d.superseded?'Superseded':'Awaiting your decision'))}</p></details>`).join('')}
    </section>${record}`;
}

function errorBanner(s, {e, name}, active, serverVersion) {
  if (s.status !== 'error') return '';
  const failed = s.tasks.findLast(t => t.stage === s.stage && t.status === 'unknown' && t.error === s.error);
  const title = failed ? `${name(failed.actor)} · Reply interrupted` : e(s.attention?.title || 'Request failed');
  let detail = e(s.attention?.detail || s.error);
  let next = active
    ? 'A request is still in progress. You can retry after it finishes.'
    : 'Completed replies are saved. Retrying requests only unfinished work and can incur charges.';
  if (failed) {
    const sameStep = s.tasks.filter(t => (t.stepKey ?? t.stage) === (failed.stepKey ?? failed.stage));
    const saved = sameStep.findLast(t => t.actor !== failed.actor && t.status === 'completed');
    const attempts = sameStep.filter(t => t.actor === failed.actor && t.status === 'unknown' && !t.usage).length;
    if (s.error?.startsWith('Connection interrupted or timed out.')) {
      detail = 'The connection ended before a complete reply arrived. The provider may have charged for the attempt.';
    }
    if (attempts > 1) {
      detail = `The provider didn’t return usage for ${attempts} interrupted attempts at this step. Charges are unknown.`;
    }
    if (saved && !active && !s.decisions.some(d=>!d.answered)) {
      const draft = s.stage === 'draft';
      const after = draft && s.config.mode === 'thorough' ? 'cross-review' : 'the workflow';
      next = `${name(saved.actor)}’s ${draft?'draft':'reply'} is saved. <strong>Resume / retry</strong> requests only the missing reply from ${name(failed.actor)}, then continues ${after}. New requests can incur charges.`;
    }
    if (['0.5.0','0.5.1'].includes(serverVersion)) {
      next = `<strong>Server ${e(serverVersion)} is still running.</strong> Relaunch Collaborator when idle to load the long-request fix before retrying. ${next}`;
    }
  }
  return `<div class="banner error" role="alert"><strong>${title}</strong>
    <p>${detail}</p><p class="small">${next}</p>
    ${/401|API key/i.test(s.error)?'<button class="button" data-open-keys>API keys · app settings</button>':''}</div>`;
}

export function consensusMarkup(s, { e, names, date, history, files, serverVersion, tab='answer', chatOpen=false }) {
  const c=s.consensus, final=s.stage==='final', quick=s.config.mode==='quick';
  const name=a=>{
    const m=s.config.models[a];
    if (s.config.demo) return 'Author '+a;
    return e(modelInfo(m.provider,m.model)?.name || m.model || names[m.provider]);
  };
  const helpers={e,date,name,history};
  const now=Date.now();
  const live=liveProgress(s,name,now);
  const active=s.tasks.some(t=>t.status==='running'),pending=s.decisions.some(d=>!d.answered);
  const status=final?c.directed?'User-directed':'Jointly approved':pending?'Your decision':s.status==='error'?'Needs attention':s.status;
  const subtitle=final?c.directed?'You chose this exact version. The reviewers’ reservations are preserved.':'Both models approved this exact version.':labels[s.stage];
  const actions=`${!final&&!active&&!pending&&s.status!=='running'?`<button class="button primary" data-action="start">${s.status==='ready'?'Start collaboration':'Resume / retry'}</button>`:''}
    ${s.status==='running'?'<button class="button" data-action="pause">Pause</button>':''}
    ${s.status==='running'||(active && s.status!=='stopped')?'<button class="button danger" data-action="stop">Stop</button>':''}
    ${!final&&!pending?'<button class="button" data-action="intervene">Give direction</button>':''}
    <button class="button" data-action="branch">New run from this brief</button>`;
  const error=errorBanner(s, helpers, active, serverVersion);
  const nav={answer:final?'Final answer':'Work in progress',changes:'What changed',disagreements:'Disagreements',history:'Full history'};
  const content={answer,changes,disagreements,history:fullHistory}[tab] || answer;
  const tokens=n=>n.toLocaleString();
  const elapsed=Math.round((s.usage.activeMs||0)/1000);
  const max=s.roundLimit??s.config.maxRounds??3;
  const round=c.versions.length+(s.stage==='synthesize'&&c.versions.at(-1)?.round!==c.round?1:0);
  return `<header class="topbar"><span>Workspace <span class="separator">/</span> ${quick?'Quick bounce':'Thorough review'} ${s.config.demo?'· Practice':''}</span>
    <div class="toolbar"><button class="button quiet" id="edit-session-instructions">System prompt</button>
    <button class="button quiet" aria-expanded="${chatOpen}" data-action="chat">Facilitator</button></div></header>
    <section class="page run">
    <div class="page-heading"><div>
      <span class="outcome ${c.directed||pending?'attention':final?'complete':''}">${e(status)}</span>
      <h1>${e(s.config.title)}</h1>
      ${live?'':`<p class="muted">${subtitle}</p>`}</div><div class="toolbar">${actions}</div></div>
    ${live}
    ${!final?progress(s):''}
    ${s.config.demo?'<p class="small muted">Practice uses fixed simulated responses. No API requests or charges.</p>':''}
    ${error}
    ${rulings(s,helpers)}
    <nav class="run-tabs" aria-label="Session views">${Object.entries(nav).map(([key,title])=>`<button class="tab" data-tab="${key}" aria-pressed="${tab===key}">${title}</button>`).join('')}</nav>
    ${content(s,helpers)}
    <div class="metrics">
      <button class="text-link" data-action="limits">${round?`Round ${round} of ${max}`:`Up to ${max} rounds`}</button>
      <span>${s.usage.requests} requests</span>
      <span>${tokens(s.usage.input)} in · ${tokens(s.usage.output)} out</span>
      <span>${active?timer((s.usage.measuredAt??now)-s.usage.activeMs,NaN,now):`${Math.floor(elapsed/60)}m ${elapsed%60}s`} active</span>
      <span>${s.usage.pricingAvailable?`Est. $${s.usage.estimatedCost.toFixed(3)} · tokens only`:'Price unavailable'}</span>
      ${s.usage.unknownUsage?`<span>${s.usage.unknownUsage} with unknown usage</span>`:''}
    </div>
    <div class="metrics pair-info">${actors.map(a=>`<span>${a} · ${name(a)} ${e(effortLabels[s.config.models[a].effort]||'')}</span>`).join('')}</div>
    ${!quick?files:''}
    </section>`;
}

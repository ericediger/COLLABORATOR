import { researchInstructions, safeSources } from './research.js';
import { randomUUID } from 'node:crypto';
import { consensusStages, consensusContext, consensusInstructions, validateConsensus, recordConsensus, advanceConsensus, authorizeRevision, resolveDispute, actorsFor, stepKey, schemaFor, newConsensus } from './consensus.js';
import { now, event } from './store.js';
import { validateOutput } from './contracts.js';
import { contextFor, instructionFor, planStatus, latestDraft } from './context.js';

const discussionStages = ['opening', 'response', 'resolution'];
export function nextStage(s) {
  return { draft: 'review', review: 'revise1', revise1: s.config.cycles === 1 ? 'final' : 'opening', opening: s.config.discussionTurns === 2 ? 'resolution' : 'response', response: 'resolution', resolution: 'checkpoint', checkpoint: 'revise2', revise2: 'final' }[s.stage];
}
export function usageSummary(s) {
  const tasks = s.tasks;
  let activeMs = 0, until = 0;
  for (const task of tasks) {
    const start = Date.parse(task.started);
    const end = task.status === 'running' ? Date.now() : Date.parse(task.finished);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    activeMs += Math.max(0, end - Math.max(start, until));
    until = Math.max(until, end);
  }
  return { activeMs, requests: tasks.reduce((n,t)=>n+(t.providerRequests??1),0), input: tasks.reduce((n,t) => n + (t.usage?.input || 0), 0), output: tasks.reduce((n,t) => n + (t.usage?.output || 0), 0),
    estimatedCost: tasks.reduce((n,t) => n + (t.cost || 0), 0),
    reservedCost: tasks.reduce((n,t) => n + (t.status === 'running' || !t.usage ? t.reservation || 0 : 0), 0),
    unknownUsage: tasks.filter(t => (!t.usage || t.usageIncomplete) && t.status !== 'running').length,
    pricingAvailable: Object.values(s.config.models).filter(Boolean).every(m => m.inputRate != null && m.outputRate != null) };
}
function recordOutput(s, task, out) {
  const actor = task.actor, stage = task.stage;
  if (out.draft && ['draft','revise1','revise2'].includes(stage)) s.drafts[actor].push({ id: randomUUID(), taskId: task.id, stage, at: now(), text: out.draft, dispositions: out.dispositions, limitations: out.limitations, inputRevision: s.clarifications.length });
  if (stage === 'review') {
    const target = actor === 'A' ? 'B' : 'A';
    s.reviews[target] = { by: actor, target, taskId: task.id, strengths: out.strengths, recommendations: out.recommendations.map((r,i) => ({ ...r, id: `${task.id}-r${i + 1}` })) };
  }
  if (discussionStages.includes(stage)) {
    s.discussion.push({ actor, stage, at: now(), taskId: task.id, summary: out.summary, proposals: out.proposals, confirmations: out.confirmations });
    for (const [i,p] of out.proposals.entries()) s.plan.push({ ...p, id: `${task.id}-p${i+1}`, version: 1, proposedBy: actor, votes: {} });
    for (const vote of out.confirmations) {
      const item = s.plan.find(p => p.id === vote.itemId && p.version === vote.version);
      if (item) item.votes[actor] = { decision: vote.decision, reason: vote.reason, taskId: task.id };
    }
  }
  if (stage === 'compare') s.comparison.push({ role: 'assistant', text: out.summary, at: now(), taskId: task.id });
  if (out.captainCall && stage !== 'compare' && (!s.consensus || out.captainCall.blocking)) {
    s.decisions.push({ id: randomUUID(), ...out.captainCall, actor, stage, at: now(), answered: false });
    if (out.captainCall.blocking) s.status = 'waiting';
    event(s, 'decision', `${actor} requested a ${out.captainCall.blocking ? 'blocking ' : ''}captain’s call.`);
  }
}

export class Workflow {
  constructor(store, client) { this.store = store; this.client = client; this.active = new Map(); this.controllers = new Map(); }
  // Progress is transient. Only HTTP activity labels leave the request controller.
  activityFor(id) {
    const activity={};
    for (const task of this.controllers.values()) {
      if(task.id===id && task.activity) activity[task.actor]=task.activity;
    }
    return activity;
  }
  async settle(id) { await this.active.get(id); }
  start(id) {
    if (this.active.has(id)) throw new Error('The current requests are still settling. Please try again in a moment.');
    const s = this.store.get(id);
    if (s.stage === 'final') throw new Error('Final candidates are complete. Branch the session for further revision.');
    if (s.decisions.some(d => d.blocking && !d.answered)) throw new Error('Answer the blocking captain’s call before continuing');
    if (s.stage === 'checkpoint' && !s.checkpointApproved) throw new Error('Review the final plan before continuing');
    this.store.update(id, value => { value.status = 'running'; value.error = null; event(value, 'resumed', 'Workflow started or resumed.'); });
    const promise = this.run(id).catch(error => {
      this.store.update(id, value => { if (value.status === 'running') { value.status = 'error'; value.error = error.message; event(value, 'error', error.message); } });
    }).finally(() => this.active.delete(id));
    this.active.set(id, promise);
    return this.store.get(id);
  }
  async run(id) {
    const initial = this.store.get(id);
    if (initial.consensus && !initial.config.demo && !initial.tasks.length && this.client.checkAuthentication) {
      const models = ['A','B'].map(a => initial.config.models[a]);
      if (models.every(m => ['openai','anthropic'].includes(m.provider))) {
        await Promise.all(models.map(m => this.client.checkAuthentication(m)));
      }
    }
    while (true) {
      let s = this.store.get(id);
      if (s.status !== 'running') return;
      if (s.stage === 'final') { this.store.update(id, v => { v.status = 'complete'; event(v, 'complete', 'Final candidates are ready. Selection remains with you.'); }); return; }
      if (s.stage === 'checkpoint') {
        if (!s.checkpointApproved && !(s.config.autoCheckpoint && s.plan.every(p => planStatus(p) === 'agreed') && !s.decisions.some(d => !d.answered))) {
          this.store.update(id, v => { v.status = 'checkpoint'; event(v, 'checkpoint', 'Review agreed changes and unresolved differences before final revisions.'); }); return;
        }
        this.store.update(id, v => { v.stage = 'revise2'; }); continue;
      }
      // Build both contexts from the same durable snapshot before launching either request.
      const stage = s.stage;
      const actors = s.consensus ? actorsFor(s) : ['A','B'];
      const key = stepKey(s);
      const remaining = actors.filter(actor => !s.tasks.some(t => (t.stepKey ?? t.stage) === key && t.actor === actor && t.status === 'completed'));
      const prepared = [];
      try {
        for (const actor of remaining) prepared.push(this.prepare(id, stage, actor, s.consensus ? consensusContext(s, stage, actor) : contextFor(s, stage, actor)));
      } catch (error) {
        // A barrier must never send only one author because the other exceeds a local limit.
        this.store.update(id, v => { v.tasks = v.tasks.filter(t => !prepared.some(p => p.task.id === t.id)); });
        throw error;
      }
      await Promise.allSettled(prepared.map(p => this.execute(id, p)));
      s = this.store.get(id);
      if (s.status !== 'running') return;
      if (!actors.every(actor => s.tasks.some(t => (t.stepKey ?? t.stage) === key && t.actor === actor && t.status === 'completed'))) throw new Error('This stage is incomplete. Retry the failed request; completed peer work will be retained.');
      this.store.update(id, v => { if (v.consensus) advanceConsensus(v); else v.stage = nextStage(v); event(v, 'stage', `${stage} completed.`); if (v.consensus && v.status === 'waiting') event(v, 'decision', v.decisions.at(-1).reason); if (v.consensus && v.stage === 'final') event(v, 'complete', 'Both models independently approved the exact same output.'); });
    }
  }
  prepare(id, stage, actor, context) {
    const s = this.store.get(id), model = s.config.models[actor];
    const unrestricted = s.config.unrestricted === true;
    const maxOutputTokens = unrestricted ? (model?.provider === 'anthropic' && ['claude-fable-5-2','claude-fable-5-1','claude-opus-5','claude-sonnet-5'].includes(model.model) ? 128000 : null) : s.config.maxOutputTokens;
    if (!model) throw new Error('No comparison adviser was selected for this session');
    if (!['openai','anthropic','demo'].includes(model.provider)) throw new Error('This run uses a removed provider. Start a new run with OpenAI or Anthropic; saved history is retained.');
    if (model.provider !== 'demo' && !this.client.credentials.get(model.provider)) throw new Error(`Add the ${model.provider} API key in Provider connections before starting`);
    if (s.config.mode === 'quick' && s.fileIds?.length) throw new Error('Quick bounce does not send project documents');
    const attachments = (s.fileIds || []).map(fileId => this.store.projects.file(fileId));
    if (attachments.length) context = { ...context, projectFiles: attachments.map(({ id, name, sha256, kind, text, note }) => ({ id, name, sha256, kind, note, ...(kind === 'text' ? { text } : {}) })) };
    if (s.config.costLimit && attachments.some(f => f.kind === 'image' || f.kind === 'pdf')) throw new Error('A reliable preflight cost reservation is unavailable for images and PDFs. Remove the estimated spending limit in Run limits, or use text extracts instead. Request and output limits still apply.');
    const system = stage==='research' ? researchInstructions + new Date().toISOString().slice(0,10) + '\nShared working principles: '+s.config.instructions : s.consensus ? consensusInstructions(s, stage) : instructionFor(stage, s.systemInstructionsVersion === 1 ? s.config.instructions : null);
    const schema = schemaFor(s);
    const chars = JSON.stringify(context).length + system.length + JSON.stringify(schema).length;
    if (!unrestricted && chars > model.contextChars) throw new Error(`${actor} exceeds its configured input character limit (${chars.toLocaleString()} / ${model.contextChars.toLocaleString()}). No input was truncated. Branch with smaller shared inputs or adjust the limit after checking model capacity.`);
    if (!unrestricted && s.tasks.length >= s.config.maxCalls) throw new Error('The request limit has been reached. Increase it explicitly in Run limits or branch the session.');
    const attempt = s.tasks.filter(t => (t.stepKey ?? t.stage) === stepKey(s) && t.actor === actor).length + 1;
    if (!unrestricted && stage !== 'compare' && attempt > 3) throw new Error(`${actor} has reached the three-attempt limit for ${stage}. Branch the session to continue with corrected inputs or another model.`);
    const reservation = unrestricted ? null : model.inputRate == null || model.outputRate == null ? null : ((Buffer.byteLength(system + JSON.stringify(context) + JSON.stringify(schema)) + 2048) * model.inputRate + s.config.maxOutputTokens * model.outputRate) / 1e6;
    const used = usageSummary(s);
    if (s.config.costLimit && (reservation == null || used.estimatedCost + used.reservedCost + reservation > s.config.costLimit)) throw new Error('The estimated spending limit cannot cover another request including outstanding reservations. Adjust Run limits explicitly to continue.');
    const task = { id: randomUUID(), stage, stepKey: stepKey(s), actor, attempt, epoch: s.epoch, status: 'running', started: now(), model: structuredClone(model), maxOutputTokens, unrestricted, system, context, reservation, usage: null, cost: null };
    this.store.update(id, v => { v.tasks.push(task); });
    return { task, model, system, context, schema, attachments: attachments.filter(f => f.kind === 'image' || f.kind === 'pdf').map(({ name, kind, mime, bytes }) => ({ name, kind, mime, data: bytes.toString('base64') })), maxOutputTokens, unrestricted };
  }
  async execute(id, prepared) {
    const { task } = prepared;
    const controller = new AbortController();
    const record = { id, controller, actor:task.actor };
    this.controllers.set(task.id, record);
    const onActivity = label => {
      if (label === 'connected' || label === 'receiving') record.activity = label;
    };
    let receivedOutput;
    try {
      const result = await this.client.call({ ...prepared, stage: task.stage, actor: task.actor, signal: controller.signal, onActivity });
      receivedOutput=result.output;
      // Usage is retained even when schema validation fails or an obsolete request returns late.
      this.store.update(id, s => { const t = s.tasks.find(t => t.id === task.id); t.usage = result.usage; t.responseId = result.responseId; if (result.maxOutputTokens !== undefined) t.maxOutputTokens = result.maxOutputTokens; t.cost = result.usage && t.model.inputRate != null && t.model.outputRate != null ? (result.usage.input * t.model.inputRate + result.usage.output * t.model.outputRate) / 1e6 : null; });
      const consensusTask = this.store.get(id).consensus && consensusStages.includes(task.stage);
      if (consensusTask) result.output=validateConsensus(result.output, task.stage, task.context);
      else validateOutput(result.output, task.stage, task.context);
      if(task.stage==='research'&&(!result.output.summary?.trim()||!safeSources(result.sources||[]).length))throw Object.assign(new Error('Research returned no usable report with source links.'),{errorCode:'research_error'});
      this.store.update(id, s => {
        const t = s.tasks.find(t => t.id === task.id); t.finished = now(); t.output = result.output;
        if (s.epoch !== task.epoch) { t.status = 'stale'; event(s, 'stale', 'A late response was saved for inspection but did not change the workflow.'); return; }
        t.status = 'completed'; if (task.stage==='research'){
          s.research||=[];s.research.push({actor:task.actor,taskId:task.id,report:result.output.summary,sources:safeSources(result.sources),retrievedAt:result.retrievedAt||now(),revision:s.researchRevision||1,simulated:s.config.demo});
          t.sources=safeSources(result.sources);t.searches=result.searches;t.providerRequests=result.providerRequests;
        } else if (consensusTask) recordConsensus(s, task, result.output); else recordOutput(s, task, result.output);
        event(s, 'response', `${task.actor} completed ${task.stage}.`);
      });
    } catch (error) {
      this.store.update(id, s => {
        const t = s.tasks.find(t => t.id === task.id); t.status = s.epoch !== task.epoch ? 'stale' : error.unknown ? 'unknown' : 'failed'; t.error = error.message; t.finished = now(); t.stopReason = error.stopReason ?? null; t.errorCode = error.errorCode ?? (receivedOutput?'output_schema':null); if(receivedOutput)t.rejectedOutput=receivedOutput; if(error.providerRequests)t.providerRequests=error.providerRequests;if(error.usageIncomplete)t.usageIncomplete=true; if (error.responseId) t.responseId = error.responseId; if (error.maxOutputTokens !== undefined) t.maxOutputTokens = error.maxOutputTokens;
        if (error.usage) { t.usage = error.usage; t.responseId = error.responseId; t.cost = t.model.inputRate != null && t.model.outputRate != null ? (t.usage.input * t.model.inputRate + t.usage.output * t.model.outputRate) / 1e6 : null; }
        if (s.epoch === task.epoch && s.status === 'running') { s.status = 'error'; s.error = error.message; }
        event(s, 'error', `${task.actor}: ${error.message}`);
      });
    } finally { this.controllers.delete(task.id); }
  }
  decide(id, request) {
    if (this.active.has(id)) throw new Error('Let the current requests finish before deciding.');
    const saved = this.store.update(id, s => {
      if (!s.consensus) throw new Error('This run does not have a shared version.');
      resolveDispute(s, request);
      if (request.action === 'adopt') event(s, 'user-directed', 'You chose this exact version with reservations recorded.');
      else event(s, 'extend', 'You authorized one additional synthesis and independent review.');
    });
    return request.action === 'extend' ? this.start(id) : saved;
  }
  enableResearch(id) {
    if(this.active.has(id))throw new Error('Pause and let in-flight requests settle before enabling research');
    return this.store.update(id,s=>{
      if(!s.consensus||s.config.mode!=='thorough')throw new Error('Web research is available in Thorough review consensus runs');
      if(s.stage==='final')throw new Error('Start a new run to research an already completed output');
      if (s.consensus.versions.length) authorizeRevision(s);
      s.config.webResearch=true;s.research||=[];s.researchRevision=(s.researchRevision||0)+1;s.consensus.round++;s.epoch++;
      s.researchReturnStage=s.drafts.A.length&&s.drafts.B.length?'synthesize':'draft';
      s.stage='research';s.status='paused';s.error=null;
      for(const d of s.decisions.filter(d=>!d.answered)){d.answered=true;d.superseded=true;}
      s.clarifications.push({id:randomUUID(),at:now(),type:'research-enabled',text:'Web research is now enabled. Reassess factual gaps using the new shared search findings and obtain fresh approval from both collaborators.'});
      event(s,'research-enabled','Web research enabled for both collaborators. Resume to gather evidence and reassess the shared output. Earlier work remains saved.');
    });
  }
  enableConsensus(id) {
    if (this.active.has(id)) throw new Error('Pause and let current requests settle before changing the workflow');
    return this.store.update(id, s => {
      if (s.consensus) return;
      s.config.mode = 'thorough'; s.consensus = newConsensus(); s.epoch++;
      if (!['draft','review','revise1'].includes(s.stage)) s.stage = 'synthesize';
      for (const d of s.decisions.filter(d => !d.answered)) { d.answered = true; d.superseded = true; }
      s.clarifications.push({ id: randomUUID(), at: now(), type: 'workflow-amendment', text: 'Continue this work toward one coherent output independently approved by both models. This replaces the earlier two-candidate delivery format. Resolve ordinary differences automatically; ask the stakeholder only for essential missing information or a material dispute that remains after reciprocal discussion. Other substantive requirements and stakeholder rulings remain in force.' });
      s.status = 'paused'; s.error = null;
      event(s, 'consensus-enabled', 'Continued as Thorough review toward one jointly approved output. Earlier drafts and decisions remain in history; unresolved issues will be independently reassessed.');
    });
  }
  pause(id, stop = false) {
    const s = this.store.update(id, v => {
      if (v.stage === 'final' && !this.active.has(id)) throw new Error('This run is already complete');
      v.status = stop ? 'stopped' : 'paused';
      if (stop) v.epoch++;
      event(v, stop ? 'stopped' : 'paused', stop ? 'Stop requested. In-flight responses cannot advance the workflow; charges may still occur.' : 'Paused. In-flight responses may finish and be saved. No new requests will start.');
    });
    if (stop) this.abort(id);
    return s;
  }
  abort(id) { for (const record of this.controllers.values()) if (record.id === id) record.controller.abort(); }
  async direct(id, { answers = [], direction = '', checkpoint = false }) {
    if (typeof direction !== 'string' || !Array.isArray(answers)) throw new Error('Invalid user direction');
    const before = this.store.get(id);
    if (!before.config.unrestricted && direction.length > 30000) throw new Error('Invalid user direction');
    if (before.stage === 'final') throw new Error('Branch the session to change completed work');
    if (checkpoint && before.stage !== 'checkpoint') throw new Error('The final checkpoint is not ready');
    for (const a of answers) if (typeof a.text !== 'string' || !a.text.trim() || (!before.config.unrestricted && a.text.length > 10000) || !before.decisions.some(d => d.id === a.id && !d.answered)) throw new Error('Provide a direction for each selected decision');
    const blocking = before.decisions.filter(d => d.blocking && !d.answered);
    if (blocking.some(d => !answers.some(a => a.id === d.id))) throw new Error('Resolve every blocking decision before continuing');
    if (!checkpoint && !direction.trim() && !answers.length) throw new Error('Enter your direction');
    // Save the user instruction immediately, invalidate outstanding requests, then wait only for cancellation to settle.
    this.store.update(id, s => {
      s.status = 'paused'; s.epoch++;
      for (const answer of answers) {
        const d = s.decisions.find(d => d.id === answer.id); d.answered = true; d.answer = answer.text.trim(); d.answeredAt = now();
        s.clarifications.push({ id: randomUUID(), at: now(), type: 'decision', decisionId: d.id, text: `${d.question}\nUser direction: ${d.answer}` });
      }
      if (direction.trim()) s.clarifications.push({ id: randomUUID(), at: now(), type: 'clarification', text: direction.trim() });
      if (checkpoint) { s.checkpointApproved = true; s.finalDirection = direction.trim() || 'Implement confirmed changes and preserve defensible differences for all unresolved items.'; }
      else if(s.stage==='research'){s.researchRevision=(s.researchRevision||1)+1;}
      else if (s.consensus && consensusStages.includes(s.stage)) {
        if (blocking.some(d => d.candidateId) || s.consensus.versions.length >= (s.config.maxRounds ?? 3)) authorizeRevision(s);
        s.consensus.round++; s.stage = 'synthesize';
      } else if (discussionStages.includes(s.stage)) {
        // A captain's call consumes the current discussion turn; resumption never resets the debate budget.
        s.stage = nextStage(s);
      } else {
        for (const t of s.tasks) if (t.stage === s.stage && t.status === 'completed') t.status = 'stale';
      }
      event(s, 'direction', 'User direction recorded identically for both authors.');
    });
    this.abort(id); await this.settle(id);
    const updated = this.store.get(id);
    if (updated.stage === 'checkpoint' && !updated.checkpointApproved) return this.store.update(id, s => { s.status = 'checkpoint'; });
    return this.start(id);
  }
  compare(id, message, disclosePreference = false) {
    const s = this.store.get(id);
    if (s.consensus) throw new Error('This run produces one jointly reviewed output. Start a new run for further work.');
    if (s.stage !== 'final' || !latestDraft(s, 'A') || !latestDraft(s, 'B')) throw new Error('Complete both candidates before asking the adviser');
    if (this.active.has(id)) throw new Error('An adviser response is already in progress');
    if (typeof message !== 'string' || (!s.config.unrestricted && message.length > 20000)) throw new Error('Enter a shorter adviser question');
    const extra = { question: message || 'Compare these candidates and help me understand the tradeoffs.' };
    if (disclosePreference && s.preference) extra.userPreference = s.preference;
    const prepared = this.prepare(id, 'compare', 'C', contextFor(s, 'compare', 'C', extra));
    this.store.update(id, v => { v.comparison.push({ role: 'user', text: extra.question, at: now(), preferenceDisclosed: disclosePreference }); v.status = 'running'; v.error = null; });
    const promise = this.execute(id, prepared).finally(() => {
      this.store.update(id, v => { if (v.status === 'running') v.status = 'complete'; });
      this.active.delete(id);
    });
    this.active.set(id, promise);
    return this.store.get(id);
  }
}

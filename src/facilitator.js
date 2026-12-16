import { randomUUID, createHash } from 'node:crypto';
import { event, now } from './store.js';
import { candidate } from './consensus.js';
export const facilitatorModel='gemini-3.8-flash';
export const stateToken=s=>createHash('sha256').update(JSON.stringify({epoch:s.epoch,stage:s.stage,candidate:candidate(s)?.id,decisions:s.decisions.filter(d=>!d.answered).map(d=>d.id)})).digest('hex');
export function attentionFor(s){
  const pending=s.decisions.filter(d=>!d.answered);
  if(s.status==='error')return {kind:pending.length?'technical_and_decision':'technical',title:pending.length?'Technical problem and a stakeholder question':'Technical problem · no ruling requested',detail:(s.error==='Reviewers must assess the exact shared draft without replacing it'?'A reviewer returned draft text in a review-only response. The app rejected it; the shared draft was not changed. The updated review format applies on retry.':s.error||'A provider request failed.')+(pending.length?'\n'+pending.map(d=>d.question).join('\n'):''),next:'Ask the facilitator to explain, or retry unfinished work. Completed peer work is saved.'};
  if(pending.length)return {kind:'decision',title:'Your judgment is needed',detail:pending.map(d=>d.question).join('\n'),next:'Discuss the options here, then send your guidance to both collaborators.'};
  return {kind:'progress',title:s.stage==='final'?'Output complete':s.status==='running'?'Collaboration in progress':'Ready when you are',detail:s.stage==='final'?(s.consensus?.directed?'You selected this version with reservations.':s.consensus?'Both approvals and the agreed output are saved.':'This earlier two-candidate run is complete; consensus continuation is available.'):`Current step: ${s.stage}.`,next:'Questions in this chat do not change the brief or restart work.'};
}
export function facilitatorContext(s){
  const current=candidate(s);
  return {snapshotAt:now(),stateToken:stateToken(s),status:s.status,stage:s.stage,attention:attentionFor(s),brief:s.config.brief,criteria:s.config.criteria,
    researchEnabled:s.config.webResearch===true,research:s.research||[],userDirected:s.consensus?.directed || null,sharedDraft:current?{id:current.id,text:current.text}:null,
    models:s.config.models,clarifications:s.clarifications,pendingDecisions:s.decisions.filter(d=>!d.answered),
    reviews:s.consensus?.reviews.filter(r=>r.candidateId===current?.id)||[],exchanges:s.consensus?.exchanges.filter(r=>r.candidateId===current?.id)||[],
    recentRequests:s.tasks.slice(-8).map(t=>({actor:t.actor,stage:t.stage,status:t.status,error:t.error,errorCode:t.errorCode,usage:t.usage})),
    conversation:(s.facilitator?.messages||[]).filter(m=>m.role==='user'||m.role==='assistant').map(m=>({role:m.role,text:m.text,intent:m.intent}))};
}
export class Facilitator {
  constructor(store,workflow,client){this.store=store;this.workflow=workflow;this.client=client;this.active=new Map();}
  async ask(id,message){
    if(typeof message!=='string'||!message.trim())throw new Error('Enter a question for the facilitator');
    if(this.active.has(id))throw new Error('The facilitator is already responding');
    const initial=this.store.get(id);
    if(!initial.config.demo&&!this.client.credentials.get('google'))throw new Error('Add your Gemini API key once in API keys · app settings to use the facilitator.');
    const requestId=randomUUID();
    this.store.update(id,s=>{s.facilitator||={messages:[],requests:[]};s.facilitator.messages.push({id:randomUUID(),role:'user',text:message.trim(),intent:'question',at:now()});s.facilitator.requests.push({id:requestId,status:'running',model:facilitatorModel,at:now()});});
    const context=facilitatorContext(this.store.get(id)),controller=new AbortController();
    const task=(async()=>{
      await Promise.resolve();
      try{
        const result=initial.config.demo?{text:`Practice facilitator: ${context.attention.title}. ${context.attention.detail} ${context.attention.next}`,usage:{input:0,output:0}}:await this.client.facilitate(context,controller.signal);
        this.store.update(id,s=>{const r=s.facilitator.requests.find(r=>r.id===requestId);Object.assign(r,{status:'completed',usage:result.usage,finished:now()});s.facilitator.messages.push({id:randomUUID(),role:'assistant',text:result.text,at:now(),snapshotAt:context.snapshotAt,stateToken:context.stateToken});});
      }catch(error){this.store.update(id,s=>{Object.assign(s.facilitator.requests.find(r=>r.id===requestId),{status:'failed',error:error.message,finished:now(),unknown:!!error.unknown});s.facilitator.messages.push({id:randomUUID(),role:'system',text:error.message,at:now()});});}
      finally{this.active.delete(id);}
    })();
    this.active.set(id,{promise:task,controller});await task;return this.store.get(id);
  }
  async direct(id,message,expectedState){
    if(typeof message!=='string'||!message.trim())throw new Error('Enter the guidance you want both collaborators to receive');
    const s=this.store.get(id);
    if(!expectedState||expectedState!==stateToken(s))throw new Error('The working state changed. Review the current status before sending your guidance.');
    if(s.stage==='final')throw new Error('Start a new run to change an already agreed output');
    const answers=s.decisions.filter(d=>!d.answered).map(d=>({id:d.id,text:message.trim()}));
    // Only this explicit endpoint can relay user instructions. Model chat output cannot execute it.
    const result=await this.workflow.direct(id,{direction:message.trim(),answers});
    this.store.update(id,v=>{v.facilitator||={messages:[],requests:[]};v.facilitator.messages.push({id:randomUUID(),role:'user',text:message.trim(),intent:'guidance',at:now()},{id:randomUUID(),role:'system',text:'Your exact guidance was sent to both collaborators. They will independently review the revised result.',at:now()});event(v,'facilitator-guidance','Stakeholder guidance explicitly sent from the facilitator chat to both collaborators.');});
    return result;
  }
  async close(){for(const {controller} of this.active.values())controller.abort();await Promise.allSettled([...this.active.values()].map(a=>a.promise));}
}

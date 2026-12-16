import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { usageSummary } from '../src/workflow.js';
import { consensusMarkup, elapsedTime } from '../public/consensus-view.js';
import { runPresets } from '../public/models.js';

function create(t) {
  const store=new Store(':memory:');
  t.after(()=>store.close());
  const s=store.create({...runPresets.deep,title:'Progress',brief:'Review the draft'});
  s.status='running';
  return s;
}
const render=s=>consensusMarkup({...s,usage:usageSummary(s)},{e:String,names:{},date:String,files:'',history:()=>''});
const task=(actor,status,stepKey='draft')=>({
  actor,status,stage:stepKey.split(':')[0], stepKey,started:'2026-12-15T10:00:00.000Z',
  finished:status==='running'?undefined:'2026-12-15T10:01:02.000Z'
});

test('elapsed clocks show minutes and hours without wrapping or negative time',()=>{
  assert.equal(elapsedTime(-2000),'00:00');
  assert.equal(elapsedTime(88741),'01:28');
  assert.equal(elapsedTime(3612000),'1:00:12');
});

test('only the outstanding reply and aggregate active time keep ticking',t=>{
  const s=create(t);
  assert.match(render(s),/Checking model access/);
  s.tasks.push(task('A','completed'),task('B','running'));
  const html=render(s);
  assert.match(html,/1 of 2 replies received/);
  assert.match(html,/✓ Received <time>01:02/);
  assert.match(html,/Awaiting reply<\/span> <time data-running-since="/);
  assert.equal(html.match(/data-running-since/g).length,2);
  s.status='paused';
  assert.match(render(s),/Paused · finishing current requests/);
  s.tasks[1]=task('B','completed');
  assert.doesNotMatch(render(s),/data-running-since|class="run-progress"/);
});

test('a new review starts fresh and synthesis shows just its actual author',t=>{
  const s=create(t);
  s.stage='validate';
  s.tasks.push(task('A','completed','validate:1'),task('B','completed','validate:1'),
    task('A','running','validate:2'),task('B','running','validate:2'));
  assert.match(render(s),/0 of 2 replies received/);
  s.stage='synthesize';
  s.tasks=[task('B','running','synthesize:2')];
  const card=render(s).split('aria-label="Live progress"')[1].split('</section>')[0];
  assert.match(card,/Claude Fable 5.2/);
  assert.doesNotMatch(card,/Astra|of 2 replies/);
});

test('each pending author reflects stream state and failures stay distinct after the peer responds',t=>{
  const s=create(t);
  s.tasks=[task('A','running'),task('B','running')];
  s.activity={A:'connected',B:'receiving'};
  assert.match(render(s),/Connected/);
  assert.match(render(s),/Receiving reply/);
  s.status='error';
  s.tasks[0]=task('A','unknown');
  s.error='Connection interrupted.';
  const partial=render(s);
  assert.match(partial,/Interrupted <time>01:02/);
  assert.match(partial,/Waiting for outstanding replies/);
  assert.doesNotMatch(partial,/Resume \/ retry/);
  s.tasks[1]=task('B','completed');
  const settled=render(s);
  assert.match(settled,/Review interrupted/);
  assert.match(settled,/✓ Received/);
  assert.match(settled,/Resume \/ retry/);
  assert.doesNotMatch(settled,/data-running-since|Awaiting reply|activity-ring/);
});

test('repeated interruptions identify the saved collaborator and warn about old running servers',t=>{
  const s=create(t);
  s.status='error';
  s.error='Connection interrupted or timed out. The provider may have completed and charged for this request.';
  const failed={...task('A','unknown'),error:s.error};
  s.tasks=[failed,task('B','completed'),{...failed,attempt:2}];
  const current=render(s);
  assert.match(current,/GPT-6.3 Astra · Reply interrupted/);
  assert.match(current,/2 interrupted attempts/);
  assert.match(current,/Claude Fable 5.2’s draft is saved/);
  assert.match(current,/only the missing reply from GPT-6.3 Astra/);
  assert.doesNotMatch(current,/Relaunch Collaborator/);
  const previous=consensusMarkup({...s,usage:usageSummary(s)},{serverVersion:'0.5.0',e:String,names:{},date:String,files:'',history:()=>''});
  assert.match(previous,/Relaunch Collaborator/);
  s.tasks[1]=task('B','unknown');
  assert.doesNotMatch(render(s),/draft is saved/);
});

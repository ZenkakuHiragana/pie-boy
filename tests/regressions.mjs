// A deferred capture must not replace newer input or carry private metadata across sessions.
import assert from 'node:assert/strict';
import {harness,system,user,assistant,tool,load} from './support.mjs';
const input=h=>h.context.contextData(h.state).last;
const hidden=h=>input(h)?.tools.some(t=>t.hidden);
const observedText=h=>input(h)?.system.flatMap(e=>e.after).join('\n');
const part=(d,label)=>d.contextParts.find(p=>p.label===label)?.tokens??0;
const t=tool();
const h=await harness({messages:[system('BASE',[t]),user('A')],allTools:[t]});
await h.emit('before_agent_start',{systemPromptOptions:{skills:[],hiddenTools:['call']}});await h.emit('agent_start');await h.capture();
const A=[...h.entries];
h.entries=[{id:'b0',message:system('B',[t])},{id:'b1',message:user('B')}];await h.emit('session_tree');
assert.equal(input(h),undefined,'B must not inherit hidden A');
await h.emit('before_agent_start',{systemPromptOptions:{skills:[],hiddenTools:[]}});await h.emit('agent_start');await h.emit('agent_end');
h.entries=A;await h.emit('session_tree');assert.equal(hidden(h),true,'uncaptured B run must not overwrite A evidence');
const unknown=tool('injected','x'.repeat(100));
const u=await harness({messages:[system('BASE',[t,unknown]),user('hello')],allTools:[t]});
assert.equal(u.inventory.tools(u.state).length,1);
assert.equal(u.context.contextData(u.state).tools.length,2);
assert.ok(part(u.context.contextData(u.state),'TOOLS')>part(u.context.loadoutData(u.state),'TOOLS'));

const requestOnly={role:'custom',customType:'request-only',content:'added',display:false,timestamp:9};
const lifecycle=await harness();lifecycle.fallback='FORCE';await lifecycle.capture([...lifecycle.entries.map(e=>e.message),requestOnly]);
assert.ok(part(input(lifecycle),'OTHER')>0);
await lifecycle.emit('session_shutdown');
const resumed=await harness();resumed.sessionId=lifecycle.sessionId;await resumed.emit('session_start');
assert.equal(resumed.inventory.prompt(resumed.state).text,'BASE');assert.equal(input(resumed),undefined);
assert.equal(part(resumed.context.contextData(resumed.state),'OTHER'),0,'no evidence survives shutdown');

const pending=await harness();pending.fallback='OLD';await pending.emit('context_with_system',{messages:[system(pending.ctx.getSystemPrompt()),user('hello')]});pending.fallback='NEW';await pending.emit('context_with_system',{messages:[system(pending.ctx.getSystemPrompt()),user('hello')]});
assert.equal(observedText(pending),'NEW');
await new Promise(r=>setImmediate(r));assert.equal(observedText(pending),'NEW');
const cancelled=await harness();cancelled.fallback='CANCELLED';await cancelled.emit('context_with_system',{messages:[...cancelled.entries.map(e=>e.message),requestOnly]});cancelled.fallback='BASE';await cancelled.emit('session_compact');await new Promise(r=>setImmediate(r));
assert.equal(cancelled.inventory.prompt(cancelled.state).text,'BASE');assert.equal(input(cancelled),undefined);
// Shutdown before the deferred capture gets a turn must discard the pending input.
const dying = await harness();
// Reading contextData after the event would start measuring immediately.
const pendingInput = dying.context.contextData(dying.state);
await dying.emit('context_with_system', {messages: [...dying.entries.map(e => e.message), requestOnly]});
assert.equal(pendingInput.observing, true, 'capture is pending at shutdown');
let dropped = 0;
dying.context.onInputDiscard(dying.state, () => { dropped++; });
await dying.emit('session_shutdown');
const shutdownInvalidations = dying.invalidations;
await new Promise(resolve => setImmediate(resolve));
assert.equal(dropped, 1, 'drop renderings of the pending input');
assert.equal(pendingInput.observing, false);
assert.equal(pendingInput.last, undefined, 'no capture was published');
assert.equal(dying.invalidations, shutdownInvalidations, 'no deferred redraw after shutdown');

const after = await harness();
after.sessionId = dying.sessionId;
await after.emit('session_start');
assert.equal(input(after), undefined, 'reopening the session does not restore the dropped input');

const image={role:'user',content:[{type:'image',data:'RAW IMAGE',mimeType:'image/png'}],timestamp:9};
const signed=assistant('signed',{content:[{type:'text',text:'txt',textSignature:'RAW TEXT SIGNATURE'},{type:'thinking',thinking:'think',thinkingSignature:'RAW THINKING SIGNATURE'},{type:'toolCall',name:'call',id:'id',arguments:{},thoughtSignature:'RAW TOOL SIGNATURE'}]});
await after.capture([...after.entries.map(e=>e.message),image,signed]);
const snap=input(after);assert.ok(snap);
const raw=JSON.stringify(snap);
for(const forbidden of ['RAW IMAGE','RAW TEXT SIGNATURE','RAW THINKING SIGNATURE','RAW TOOL SIGNATURE'])assert.ok(!raw.includes(forbidden),forbidden);
console.log('capture redaction and signature assertions passed');

// The scheduled path publishes without a consumer read, and deferred failures are contained.
const scheduled=await harness();scheduled.fallback='SCHEDULED';
await scheduled.emit('context_with_system',{messages:[system('SCHEDULED'),user('hello')]});
const beforeBuild=scheduled.invalidations;
await new Promise(r=>setImmediate(r));
assert.ok(scheduled.invalidations>beforeBuild,'deferred build publishes and invalidates');
await scheduled.settled(); assert.equal(observedText(scheduled),'SCHEDULED');
const cyclic={};cyclic.self=cyclic;
await scheduled.emit('context_with_system',{messages:[...scheduled.entries.map(e=>e.message),assistant('',{content:[{type:'toolCall',id:'bad',name:'call',arguments:cyclic}]})]});
scheduled.fallback='BASE';await new Promise(r=>setImmediate(r));
assert.equal(scheduled.inventory.prompt(scheduled.state).text,'BASE');
assert.ok(scheduled.context.contextData(scheduled.state).captureWarning);
const noUI=await harness();noUI.ctx.hasUI=false;noUI.fallback='UNOBSERVED';
await noUI.emit('context_with_system',{messages:[...noUI.entries.map(e=>e.message),requestOnly]});
assert.equal(input(noUI),undefined);
assert.equal(part(noUI.context.contextData(noUI.state),'OTHER'),0);
console.log('deferred capture and no-UI assertions passed');

// A run starting at a shared ancestor must not override capture A on return.
const shared=await harness({messages:[system('BASE',[t]),user('A')],allTools:[t]});
await shared.emit('before_agent_start',{systemPromptOptions:{hiddenTools:['call']}});await shared.emit('agent_start');await shared.capture();
const branchA=[...shared.entries];
shared.entries=branchA.slice(0,1);await shared.emit('session_tree');
await shared.emit('before_agent_start',{systemPromptOptions:{hiddenTools:[]}});await shared.emit('agent_start');
shared.entries=[...shared.entries,{id:'unique-b-user',message:user('B')}];await shared.emit('agent_end');
shared.entries=branchA;await shared.emit('session_tree');
assert.equal(hidden(shared),true);
shared.append(system('NEW SYSTEM',[t]));await shared.emit('turn_end');
assert.equal(shared.inventory.tools(shared.state)[0].active,true,'stale capture hidden must expire with its system');

// Pending capture owns hidden evidence independently of active-run teardown.
const endPending=await harness({messages:[system('BASE',[t]),user('hello')],allTools:[t]});
await endPending.emit('before_agent_start',{systemPromptOptions:{hiddenTools:['call']}});await endPending.emit('agent_start');
await endPending.emit('context_with_system',{messages:endPending.entries.map(e=>e.message)});await endPending.emit('agent_end');
await endPending.settled(); assert.equal(hidden(endPending),true);
console.log('shared ancestor and system freshness assertions passed');

// Pi force is applied after context hooks: text/sections lose to force, tool edits remain.
const {api}=await import('./support.mjs');
const hookSystem=system('context edit',[tool('call','changed definition')]);hookSystem.sections={extra:'section edit'};
const actualProjection={agent:{transformContext:async()=>[hookSystem]},_runSystemPromptOptions:{forceSystemPrompt:'FORCED'}};
api.AgentSession.prototype._installAgentForcedPromptProjection.call(actualProjection);
const providerMessages=await actualProjection.agent.transformContext([]);
assert.equal(providerMessages[0].content,'FORCED');assert.equal(providerMessages[0].sections,undefined);
assert.equal(providerMessages[0].toolsAdded[0].description,'changed definition');
console.log('actual Pi forced projection assertions passed');

// The settled before_agent_start object carries an explicit force flag, even for equal/empty text.
for (const forcedText of ['BASE','']) {
  const known=await harness();const options={hiddenTools:[]};
  await known.emit('before_agent_start',{systemPromptOptions:options});
  options.forceSystemPrompt=forcedText; // A later handler/core return updates the same options object.
  await known.emit('agent_start');known.fallback=forcedText;
  const request=structuredClone(known.entries.map(e=>e.message));request[0].content='HOOK EDIT';
  await known.capture(request);assert.equal(input(known).contextParts.find(p=>p.label==='SYSTEM')?.tokens??0,Math.ceil(forcedText.length/4));
  assert.doesNotMatch(JSON.stringify(input(known)),/HOOK EDIT/);
}
const noForce=await harness({messages:[system('LEGACY'),user('hello')]});
await noForce.emit('before_agent_start',{systemPromptOptions:{hiddenTools:[]}});await noForce.emit('agent_start');noForce.fallback='NEW BUILT';
const noForceRequest=structuredClone(noForce.entries.map(e=>e.message));noForceRequest[0].content='HOOK EDIT';
await noForce.capture(noForceRequest);assert.equal(observedText(noForce),'HOOK EDIT');
const retry=await harness({messages:[system('BASE',[t]),user('hello')],allTools:[t]});
const retryOptions={hiddenTools:['call']};
await retry.emit('before_agent_start',{systemPromptOptions:retryOptions});await retry.emit('agent_start');await retry.capture();
await retry.emit('agent_end');await retry.emit('agent_start');await retry.capture();
assert.equal(hidden(retry),true,'continuation keeps known run options');
// The initial options object can also change after agent_start; sample it again at capture.
retryOptions.hiddenTools=[];await retry.capture();assert.equal(hidden(retry),false);
const settled=await harness();
await settled.emit('before_agent_start',{systemPromptOptions:{forceSystemPrompt:'BASE',hiddenTools:[]}});await settled.emit('agent_start');
await settled.emit('agent_end');await settled.emit('agent_settled');
const afterSettled=structuredClone(settled.entries.map(e=>e.message));afterSettled[0].content='AFTER SETTLED';
await settled.capture(afterSettled);assert.equal(observedText(settled),'AFTER SETTLED');
const rawTool={role:'toolResult',toolCallId:'id',toolName:'call',content:[{type:'image',data:'RAW DETAILS IMAGE',mimeType:'image/png'}],details:{copy:'RAW DETAILS IMAGE'},isError:false,timestamp:1};
await after.capture([...after.entries.map(e=>e.message),rawTool]);const redacted=input(after);
assert.ok(!JSON.stringify(redacted).includes('RAW DETAILS IMAGE'));
assert.equal(part(redacted,'TOOL RESULTS'),api.estimateTokens(rawTool));
console.log('known force, continuation and metadata assertions passed');

import assert from 'node:assert/strict';
import {harness,system,user,assistant,api} from './support.mjs';

export default async function () {
  const h=await harness();
  const secret='MUST_NOT_RETAIN';
  const text='text retained for the latest input';
  const messages=[system(),user(text),assistant('',{content:[
    {type:'text',text,textSignature:secret},
    {type:'thinking',thinking:text,thinkingSignature:secret},
    {type:'toolCall',id:secret,name:'lookup',arguments:{q:text},thoughtSignature:secret}
  ]}),{role:'toolResult',toolCallId:'call',toolName:'lookup',content:[{type:'image',data:secret,mimeType:'image/png'}],details:{copy:secret},timestamp:4,isError:false},
    {role:'custom',customType:'memory',content:'memory only at preparation',details:{copy:secret},display:false,timestamp:5}];
  const data=await h.capture(messages);
  assert.ok(data.last);
  const parts=data.last.conversation.flatMap(g=>g.after);
  assert.deepEqual(parts.map(p=>p.label),['USER','TOOL CALLS','ASSISTANT','THINKING','TOOL RESULTS','OTHER']);
  for(const p of parts) {
    assert.deepEqual(Object.keys(p).sort(),['label','text','tokens']);
    assert.ok(Number.isFinite(p.tokens));
  }
  assert.equal(parts.at(-1).text,'memory only at preparation');
  assert.equal(parts.find(p=>p.label==='TOOL RESULTS').tokens,api.estimateTokens(messages[3]));
  assert.ok(!JSON.stringify(data.last).includes(secret));
  h.append(assistant('later')); await h.emit('turn_end');
  assert.ok(JSON.stringify(h.context.contextData(h.state).last).includes(text));

  await h.capture();
  assert.ok(data.last);assert.equal(data.last.conversation.length,0);
  assert.ok(!JSON.stringify(data.last).includes(text));
  for (const event of ['session_compact','session_start','session_shutdown']) {
    await h.capture(messages);
    assert.ok(data.last.conversation.length);
    if (event==='session_start') h.sessionId='another session';
    await h.emit(event);
    assert.equal(data.last,undefined,event+' must release the actual published object');
    assert.equal(h.context.contextData(h.state).last,undefined);
  }
  // ADR 0004: a measurement queued in the old session must not publish in the new one.
  const pending = await harness();
  // Reading contextData after the event would start the measurement.
  const old = pending.context.contextData(pending.state);
  await pending.emit('context_with_system', {messages:[system(),user('old session only')]});
  assert.ok(old.observing, 'switch before the measurement finishes');
  pending.sessionId = 'new session';
  pending.entries = [];
  await pending.emit('session_start');
  await new Promise(resolve => setImmediate(resolve));
  const current = await pending.settled();
  assert.equal(old.last, undefined, 'the old observation stays discarded');
  assert.equal(current.last, undefined, 'the new session has not observed an input');

  console.log('one-input text lifetime and metadata exclusion assertions passed');
}

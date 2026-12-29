import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {jiti,load,harness,system,user,renderLayoutFrame,plain} from './support.mjs';

async function worker() {
  const lib=await jiti.import('gpt-tokenizer/encoding/o200k_base'),shared=lib.default??lib;
  shared.setMergeCacheSize(7);
  shared.countTokens('OTHEREXTENSIONqwertyPROBEexample');
  const sharedCore=shared.bytePairEncodingCoreProcessor,sharedSize=sharedCore.mergeCache.size,sharedEntries=structuredClone([...sharedCore.mergeCache]);
  const {GptEncoding}=await jiti.import('gpt-tokenizer/GptEncoding');
  const create=GptEncoding.getEncodingApi;const owned=[];let nativeCalls=0;
  GptEncoding.getEncodingApi=function(...args){const instance=create.apply(this,args);owned.push(instance);const count=instance.countTokens;instance.countTokens=(...args)=>{nativeCalls++;return count(...args);};return instance;};
  const counters=await load('state/tokenizers.ts');
  assert.equal(owned.length,1,'pie-boy owns an encoder instead of changing the shared default');
  assert.notEqual(owned[0],shared);const core=owned[0].bytePairEncodingCoreProcessor,dictSize=core.bytePairStringRankEncoder.size;
  assert.equal(core.mergeCacheSize,0);assert.equal(core.mergeCache,undefined);
  const secret='SECRETEXAMPLEqwertyFOOxyzabc';
  counters.countText(secret);const afterFirst=nativeCalls;
  counters.countText(secret);assert.equal(nativeCalls,afterFirst,'same input reuses a numeric result');
  counters.countText(secret.replace('q','z'));assert.equal(nativeCalls,afterFirst+1,'same-length input changes recompute');
  assert.equal(core.mergeCache,undefined);assert.equal(core.bytePairStringRankEncoder.size,dictSize,'no user strings added to the vocabulary/cache map');
  assert.equal(sharedCore.mergeCacheSize,7);assert.equal(sharedCore.mergeCache.size,sharedSize,'another extension encoder remains untouched');assert.deepEqual([...sharedCore.mergeCache],sharedEntries);
  const counter=counters.counterForModel({provider:'p',api:'a',id:'gpt-test'}),first='CACHEBOUND_FIRST_uniquevalue';
  counter.count(first);for(let i=0;i<8193;i++)counter.count('CACHEBOUND_uniquevalue_'+i);
  const beforeEvicted=nativeCalls;counter.count(first);assert.equal(nativeCalls,beforeEvicted+1,'bounded memo evicts old entries');
  // Use this file itself as a readable skill with no prompt block. Only LOAD needs GPT.
  await load('panels/inv.ts');
  const { PANELS } = await load('panels/registry.ts');
  const skill = { name: 'probe', description: 'Timing probe', filePath: fileURLToPath(import.meta.url) };
  const beforeReading = nativeCalls;
  const probe = await harness({skills: [skill]});
  probe.ctx.model.id = 'gpt-test';
  const preview = PANELS.get('skilltext')(probe.panelEnv);
  const list = PANELS.get('skilllist')(probe.panelEnv);
  const draw = panel => renderLayoutFrame(panel.component, 80, 15, () => {}).lines.map(plain).join('\n');
  const deadline = Date.now() + 5000;
  while (!draw(preview).includes('import assert')) {
    assert.ok(Date.now() < deadline, 'the preview never showed the file');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nativeCalls, beforeReading, 'reading or showing text alone needs no GPT count');
  assert.match(draw(list), /probe .*…/);
  assert.equal(nativeCalls, beforeReading, 'the first list frame does not count synchronously');
  probe.ctx.model.id = 'other';
  await probe.emit('model_select');
  await probe.skillCounts();
  assert.equal(nativeCalls, beforeReading, 'a stale GPT request must not run for another model');
  probe.ctx.model.id = 'gpt-test';
  await probe.emit('model_select');
  assert.match(draw(list), /probe .*…/, 'do not show the previous model’s count');
  await probe.skillCounts();
  assert.equal(nativeCalls, beforeReading + 1, 'only the requested GPT body was counted');
  assert.match(draw(list), /probe .*≈/);
  await probe.emit('session_shutdown');
  const body="const result = JSON.stringify({name: 'value', count: 123});\n".repeat(710);
  const h=await harness({messages:[system(),...Array.from({length:80},(_,i)=>user(body+i))]});
  h.ctx.model={provider:'p',api:'a',id:'claude-test',contextWindow:1000000};
  const beforeFallback=nativeCalls;
  for(let i=0;i<3;i++){await h.emit('turn_end');await h.settled();}
  assert.equal(nativeCalls,beforeFallback,'canonical fallback history never calls the GPT tokenizer');
  h.ctx.model.id='gpt-test';await h.emit('model_select');await h.settled();const afterCold=nativeCalls;assert.ok(afterCold>beforeFallback);
  for(let i=0;i<3;i++){await h.emit('turn_end');await h.settled();}
  assert.equal(nativeCalls,afterCold,'invalidating the view does not re-tokenize unchanged GPT input');
  h.entries[1]={...h.entries[1],message:{...h.entries[1].message,content:body+'x'}};await h.emit('turn_end');await h.settled();assert.equal(nativeCalls,afterCold+1,'a changed message (a new object) is counted');
  // A branch past the text memo's bound: a new message is the only one counted.
  const long=await harness({messages:[system(),...Array.from({length:8300},(_,i)=>user('LONGBRANCH_'+i))]});
  long.ctx.model={provider:'p',api:'a',id:'gpt-test',contextWindow:1000000};await long.emit('model_select');await long.settled();
  // (The first count of the branch pushed the prompt out of the text memo: the first update counts it again.)
  for(let i=0;i<3;i++){const before=nativeCalls;long.append(user('LONGBRANCH_new_'+i));await long.emit('message_end');await long.settled();if(i>0)assert.equal(nativeCalls,before+1,'only the new message is counted');}
  await h.emit('session_shutdown');
  assert.equal(core.mergeCache,undefined);assert.equal(core.bytePairStringRankEncoder.size,dictSize);
  console.log('private cache, numeric memo, fallback cost and warm invalidation assertions passed');
}
if(process.argv.includes('--worker')) await worker();
export default async function () {
  const result=execFileSync(process.execPath,[fileURLToPath(import.meta.url),'--worker'],{encoding:'utf8',env:process.env});
  process.stdout.write(result);
}

import assert from 'node:assert/strict';
import { load, loadPi } from './support.mjs';

// The provider's instructions are opaque: prose edits are not behavior changes.
export default async function questContext() {
  const { setupQuests } = await load('features/quests.ts');
  const { createState } = await load('state/core.ts');
  const task = { key:'task', title:'PRIVATE TASK', description:'PRIVATE BODY', objectives:[] };
  function fixture(failure, read) {
    const state = createState(), handlers = new Map();
    let guide = 'opaque provider value';
    const store = {
      source:'PRIVATE SOURCE',
      initialize:async()=>{ if(failure === 'init') throw Error('init'); },
      read:read ?? (async()=>{ if(failure === 'read') throw Error('read'); return [task]; }),
      complete:async()=>assert.fail('prompt assembly must not write'),
      subscribe:()=>()=>{}, instructions:()=>guide,
    };
    setupQuests({on:(name,fn)=>handlers.set(name,fn)}, {
      state, changed:data=>data.version++, requestRender:()=>{},
      shows:()=>false, onShownChange:()=>{},
    },store);
    const ctx = {mode:'rpc',hasUI:false};
    return {
      emit:(name,event={})=>handlers.get(name)(event,ctx),
      set guide(value){guide=value;},
    };
  }
  // Let Pi compose the prompt: a later extension must still be able to add a section.
  const { ExtensionRunner } = await loadPi('pi-coding-agent/dist/core/extensions/runner.js');
  const { buildSystemPrompt } = await loadPi('pi-coding-agent/dist/core/system-prompt.js');
  const active = fixture();
  await active.emit('session_start');
  const extension = handler => ({ handlers: new Map([['before_agent_start', [handler]]]) });
  const quest = extension(event => active.emit('before_agent_start', event));
  const other = extension(event => { event.systemPromptOptions.sections.other = 'OTHER GUIDE'; });
  try {
    for (const extensions of [[quest, other], [other, quest]]) {
      const runner = { extensions, createContext: () => ({}), emitError: error => assert.fail(error.message) };
      const { systemPromptOptions } = await ExtensionRunner.prototype.emitBeforeAgentStart.call(
        runner, {}, { cwd: 'demo', customPrompt: 'BASE', appendSystemPrompt: 'PRIOR GUIDE' });
      const text = buildSystemPrompt(systemPromptOptions);
      assert.match(text, /OTHER GUIDE/, 'keep the other extension in either load order');
      assert.match(text, /PRIOR GUIDE/);
      assert.equal(text.split('opaque provider value').length, 2, 'include QUEST exactly once');
      assert.equal(systemPromptOptions.forceSystemPrompt, undefined);
    }
  } finally { await active.emit('session_shutdown'); }

  for (const failure of [undefined,'init','read']) {
    const f = fixture(failure);
    const event = {systemPrompt:'BASE + prior extension', systemPromptOptions:{forceSystemPrompt:'BASE + prior extension'}};
    assert.equal(await f.emit('before_agent_start',event),undefined);
    await f.emit('session_start');
    try {
      for (const guide of ['first arbitrary text', 'Different words\n## Heading\n```text\nexample\n```']) {
        f.guide = guide;
        const result = await f.emit('before_agent_start',event);
        assert.deepEqual(result,{systemPrompt:`${event.systemPrompt}\n\n${guide}`});
        assert.equal(event.systemPrompt,'BASE + prior extension');
      }
    } finally {await f.emit('session_shutdown');}
    assert.equal(await f.emit('before_agent_start',event),undefined);
  }
  let reads=0, release, entered;
  const waiting = new Promise(resolve=>{entered=resolve;});
  const f=fixture(undefined,async()=>{
    if(++reads===1) throw Error('retry needed');
    entered(); return await new Promise(resolve=>{release=resolve;});
  });
  await f.emit('session_start');
  const pending=f.emit('before_agent_start',{systemPrompt:'BASE'});
  await waiting;
  await f.emit('session_shutdown');
  release([task]);
  assert.equal(await pending,undefined);
}

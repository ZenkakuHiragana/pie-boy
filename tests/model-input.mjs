// Exercise Pi's real prompt assembly and projection. No credentials or network.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ai, api, assistant, load } from './support.mjs';

export default async function modelInput() {
  const { setupContext, contextData, loadoutData } = await load('features/context.ts');
  const inv = await load('features/inv.ts');
  const state = (await load('state/core.ts')).createState();
  const cwd = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'model-input-'));
  const { fetch, WebSocket } = globalThis;
  let session, pi, ctx;
  const errors = [];
  try {
    globalThis.fetch = () => { throw Error('offline test'); };
    globalThis.WebSocket = undefined;
    const modelRuntime = await api.ModelRuntime.create({
      authPath:join(cwd,'auth.json'), modelsPath:null, modelsStorePath:join(cwd,'catalog'), refreshOnCreate:false,
    });
    const model = {
      id:'gpt-5.4', name:'Offline', provider:'openai-codex', api:'openai-codex-responses', baseUrl:'https://example.invalid',
      reasoning:false, input:['text'], cost:{input:0,output:0,cacheRead:0,cacheWrite:0}, contextWindow:200000, maxTokens:8192,
    };
    modelRuntime.hasConfiguredAuth = () => true;
    const env = {state, context:()=>ctx, changed:d=>d.version++, requestRender(){}, shows:()=>true};
    const extension = host => {
      pi = host;
      host.on('session_start', (_, context) => { ctx = context; });
      host.on('before_agent_start', event => ({systemPrompt:event.systemPrompt+'\nCheck source lines.'}));
      host.on('context', event => ({messages:[...event.messages,{
        role:'custom',customType:'memory',content:'Attach memory for this call.',display:false,timestamp:2,
      }]}));
      setupContext(host,env);
      inv.setupInventory(host,env);
    };
    const settingsManager = api.SettingsManager.inMemory({retry:{enabled:false}});
    const resourceLoader = new api.DefaultResourceLoader({
      cwd,agentDir:cwd,settingsManager,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,
      extensionFactories:[extension], systemPromptOverride:()=> 'Check the facts before answering.',
      agentsFilesOverride:()=>({agentsFiles:[]}),
    });
    await resourceLoader.reload();
    const sessionManager = api.SessionManager.inMemory(cwd);
    ({ session } = await api.createAgentSession({
      cwd,agentDir:cwd,settingsManager,modelRuntime,model,resourceLoader,sessionManager,tools:['read'],
    }));
    await session.bindExtensions({uiContext:{},onError:e=>errors.push(e.error)});
    session.agent.streamFunction = async () => {
      const message = assistant('OK',{api:model.api,provider:model.provider,model:model.id});
      const events = ai.createAssistantMessageEventStream();
      events.push({type:'start',partial:message});
      events.push({type:'done',reason:'stop',message});
      events.end(message);
      return events;
    };
    const ask = async text => {
      await session.prompt(text);
      const until=Date.now()+5000;
      while (contextData(state).observing || contextData(state).counting) {
        assert.ok(Date.now()<until,'input measurement timed out');
        await new Promise(resolve=>setImmediate(resolve));
      }
      assert.deepEqual(errors,[]);
      return contextData(state).last;
    };
    const hasRead = () => inv.tools(state).find(tool=>tool.name==='read')?.active;
    const tools = data => data.contextParts.find(p=>p.label==='TOOLS')?.tokens ?? 0;
    assert.equal(hasRead(),true);
    const installed = tools(loadoutData(state));
    assert.ok(installed>0);
    assert.equal(contextData(state).last,undefined);
    assert.equal(contextData(state).hasContext,false);
    const first = await ask('Hello');
    assert.equal(tools(first),installed);
    assert.ok(JSON.stringify(first.conversation).includes('Attach memory for this call.'));
    assert.ok(JSON.stringify(first.system).includes('Check source lines.'));
    assert.equal(first.contextParts.some(p=>p.label==='ASSISTANT'),false);
    assert.ok(contextData(state).contextParts.some(p=>p.label==='ASSISTANT'));
    assert.doesNotMatch(JSON.stringify(sessionManager.getBranch()),/Attach memory for this call/);
    const branch = contextData(state).contextParts;
    pi.setActiveTools([]);
    assert.equal(hasRead(),false);
    assert.equal(tools(loadoutData(state)),0);
    assert.deepEqual(contextData(state).contextParts,branch);
    assert.equal(contextData(state).last,first);
    assert.equal(tools(first),installed);
    const second = await ask('Second');
    assert.notEqual(second,first);
    assert.equal(tools(second),0);
    assert.ok(second.contextParts.some(p=>p.label==='ASSISTANT'));
    assert.ok(second.deltas.has('OTHER'),'the same injection on every input is still an effect');
    console.log('Pi input observation and live loadout assertions passed');
  } finally {
    session?.dispose();
    globalThis.fetch = fetch;
    globalThis.WebSocket = WebSocket;
    rmSync(cwd, {recursive:true,force:true,maxRetries:5});
  }
}

import assert from 'node:assert/strict';
import { stripVTControlCharacters } from 'node:util';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
export const root = fileURLToPath(new URL('../', import.meta.url));
/** The directory of package `name` as Node resolves it from directory `from`. */
const packageDir = (name, from) => {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    assert.notEqual(dirname(dir), dir, `${name} is not installed: run npm install in ${root}`);
  }
};
// Pi and its TypeScript loader (jiti) come from the devDependencies, so the tests run against the Pi that package.json names.
const piPackage = (name) => packageDir('@earendil-works/' + name, root);
const codingAgent = piPackage('pi-coding-agent');
const piDirs = { 'pi-ai': piPackage('pi-ai'), 'pi-tui': piPackage('pi-tui'), 'pi-agent-core': packageDir('@earendil-works/pi-agent-core', codingAgent), 'pi-coding-agent': codingAgent };
export const loadPi = (path) => { const [name, ...rest] = path.split('/'); return import(pathToFileURL(join(piDirs[name], ...rest)).href); };
const tokenizer = packageDir('gpt-tokenizer', root);
assert.equal(JSON.parse(readFileSync(join(tokenizer, 'package.json'), 'utf8')).version, JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).dependencies['gpt-tokenizer'], 'Use the pinned gpt-tokenizer version: run npm install');
const { createJiti } = await import(pathToFileURL(join(packageDir('jiti', codingAgent), 'lib/jiti.mjs')).href);
// As in Pi's extension loader, match provider subpaths before the pi-ai root.
const alias = {
  '@earendil-works/pi-ai/providers/all': join(piDirs['pi-ai'], 'dist/providers/all.js'),
  ...Object.fromEntries(Object.entries(piDirs).map(([name, dir]) => ['@earendil-works/' + name, join(dir, 'dist/index.js')])),
};
for(const subpath of ['encoding/o200k_base','GptEncoding','bpeRanks/o200k_base']) alias['gpt-tokenizer/'+subpath] = join(tokenizer,'esm/'+subpath+'.js');
export const jiti = createJiti(import.meta.url, { alias, interopDefault: true, fsCache: false });
export const load = path => jiti.import(join(root, path));
export const ai = await jiti.import('@earendil-works/pi-ai');
export const api = await jiti.import('@earendil-works/pi-coding-agent');
export const tui = await jiti.import('@earendil-works/pi-tui');
export const { renderLayoutFrame } = await import(pathToFileURL(join(piDirs['pi-tui'], 'dist/layout.js')).href);
export const themeDir = join(codingAgent, 'dist/modes/interactive/theme');
export const themes = await import(pathToFileURL(join(themeDir, 'theme.js')).href);
const { getThemeByName } = themes;
export const theme = getThemeByName('dark');
assert.ok(theme);
export const plain = stripVTControlCharacters;
export const user = (text, timestamp=1) => ({ role:'user',content:text,timestamp });
export const assistant = (text, extra={}) => ({ role:'assistant',content:[{type:'text',text}],timestamp:2,provider:'p',api:'a',model:'m',stopReason:'stop',usage:{input:10,output:2,cacheRead:0,cacheWrite:0,totalTokens:12,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}, ...extra });
export const tool = (name='call',description='description') => ({name,description,parameters:{type:'object',properties:{value:{type:'string'}}},exposure:'direct'});
export const system = (content='BASE', tools=[]) => ({role:'system',content,timestamp:0,...(tools.length?{toolsAdded:tools}:{})});
let sequence=0;
export async function harness({messages=[system(),user('hello')], allTools=[], skills=[]}={}) {
  const {createState}=await load('state/core.ts');
  const context=await load('features/context.ts');
  const inventory=await load('features/inv.ts');
  const state=createState(), handlers=new Map();
  let invalidations=0;
  let entries=messages.map((message,i)=>({id:'e'+i,message})), id='test-'+sequence++, fallback='BASE', reported={tokens:20,contextWindow:1000,percent:2};
  const pi={on:(name,fn)=>{handlers.set(name,[...(handlers.get(name)||[]),fn]);},getAllTools:()=>allTools,getActiveTools:()=>allTools.map(t=>t.name),getCommands:()=>skills.map(s=>({name:'skill:'+s.name,description:s.description,source:'skill',sourceInfo:{path:s.filePath}}))};
  const ctx={hasUI:true,model:{provider:'p',api:'a',id:'m',contextWindow:1000},getSystemPrompt:()=>fallback,getContextUsage:()=>reported,sessionManager:{getSessionId:()=>id,getLeafId:()=>entries.at(-1)?.id??null,getBranch:()=>entries,buildSessionProjection:()=>({messages:entries.map(e=>e.message),entries:entries.map(e=>({sourceEntry:e,messages:[e.message]}))})}};
  const env={state,context:()=>ctx,requestRender:()=>{},changed:d=>{d.version++;invalidations++;},shows:()=>true,onShownChange:()=>{}};
  context.setupContext(pi,env); inventory.setupInventory(pi,env);
  const emit=async(name,event={})=>{for(const f of handlers.get(name)||[])await f(event,ctx);};
  await emit('session_start');
  const panelEnv={state,theme:()=>theme,focused:()=>false,now:()=>0,cwd:()=>'',every:()=>0,redrawAt:()=>{}};
  return {state,pi,ctx,context,inventory,panelEnv,emit,get invalidations(){return invalidations;},get entries(){return entries;},set entries(v){entries=v;},set fallback(v){fallback=v;},set reported(v){reported=v;},get sessionId(){return id;},set sessionId(v){id=v;},append(message){entries.push({id:'e'+entries.length,message});},async capture(request=entries.map(e=>e.message)){await emit('context_with_system',{messages:request});return this.settled();},
    async skillCounts() {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const {items} = inventory.skills(state);
        if (items.every(item => item.tokens !== undefined && (item.bodyTokens !== undefined || item.bodyError))) return items;
        assert.ok(Date.now() < deadline, 'timed out waiting for LIST and LOAD counts');
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    },
    /** The data once the branch's measure, which can go on over several turns of the event loop, has finished. */
    async settled(){const until=Date.now()+30_000;while(context.contextData(state).counting || context.contextData(state).observing){if(Date.now()>until)throw new Error('the context count did not finish in 30 s');await new Promise(r=>setImmediate(r));}return context.contextData(state);}};
}

/**
 * A fullscreen screen built as Pi builds it: its root from Pi's createChatViewport (the
 * transcript ScrollView over a document holding a header, the loaded resources and the
 * chat; the dock with the editor's container), and `ui`, the reference to the screen
 * that Pi hands extensions (a Proxy, createInteractiveTuiReference), to give the editor
 * factory.
 */
export async function piScreen(terminal, screenOptions = undefined) {
  const { createInteractiveTuiReference } = await loadPi('pi-coding-agent/dist/modes/interactive/tui-renderer.js');
  const { createChatViewport } = await loadPi('pi-coding-agent/dist/modes/interactive/chat-viewport.js');
  const screen = new tui.TuiAltScreen(terminal, true, undefined, screenOptions);
  screen.altScreenActive = true;
  const chat = new tui.Container();
  chat.addChild(new tui.Text('Pi transcript'));
  const document = new tui.Container();
  document.addChild(new tui.Container());
  document.addChild(new tui.Container());
  document.addChild(chat);
  const editorContainer = new tui.Container();
  const { root } = createChatViewport({ document, pendingMessages: new tui.Container(), status: new tui.Container(), editor: editorContainer, footer: new tui.Container() });
  screen.setLayoutRoot(root);
  return { screen, ui: createInteractiveTuiReference(() => screen), editorContainer, chat };
}

// The local text-counting methods (state/tokenizers.ts) as CONTEXT and INV use them:
// which method a model gets, model switches in every order, and the original input frozen across switches. tests/fixtures/tokenizers.json holds counts from Python tiktoken 0.14.0
// (o200k_base) and ctok 1.4.0, not from this implementation.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {harness,system,user,assistant,load,api} from './support.mjs';

// Expected BPE values are fixed official-Python fixtures, not this implementation's output.
const oracle=JSON.parse(readFileSync(new URL('./fixtures/tokenizers.json',import.meta.url),'utf8'));
const f=oracle.texts;
const G={provider:'p',api:'a',id:'gpt-6.1-sol',contextWindow:1000};
const C={provider:'p',api:'a',id:'claude-test',contextWindow:1000};
const K={provider:'anthropic',api:'anthropic-messages',id:'claude-opus-5-5',contextWindow:1000};
const methodOf=model=>model.id===G.id?'o200k_base':model.id===K.id?'ctok_v4.8':'chars4';
const select=async(h,model)=>{h.ctx.model={...model};await h.emit('model_select');};
const parts=h=>Object.fromEntries(h.context.contextData(h.state).contextParts.map(p=>[p.label,p.tokens]));

export default async function () {
  const {TEXT_COUNTERS,chars4,counterForModel,countText,counted}=await load('state/tokenizers.ts');
  const {displayParts,ContextMeter,nextRequestModel}=await load('state/context.ts');
  assert.ok(Object.isFrozen(TEXT_COUNTERS));assert.ok(TEXT_COUNTERS.every(Object.isFrozen));
  for(const id of ['gpt-6.1-sol','gpt-5-codex','chatgpt-4o','o3','o4-mini','openai/gpt-6.1-sol','vendor/o3']) assert.equal(counterForModel({...G,id}).id,'o200k_base');
  for(const id of ['claude-test','deepseek-v4.1-flash','glm-4.5','unknown']) assert.equal(counterForModel({...G,id}).id,'chars4');
  assert.equal(counterForModel(undefined).id,'chars4');
  // Claude model IDs route by version as ctok does; an ID without a readable version 3 or later stays on chars4.
  for(const [id,method] of [['claude-opus-5-5','ctok_v4.8'],['anthropic/claude-haiku-5.5','ctok_v4.8'],['claude-fable-5-2','ctok_v4.8'],['au.anthropic.claude-opus-4-8','ctok_v4.8'],['chat:anthropic/claude-opus-5.5-fast','ctok_v4.8'],['us.anthropic.claude-opus-4-7','ctok_v4.7'],['anthropic/claude-opus-4.7:batch','ctok_v4.7'],['anthropic.claude-opus-4-6-v1','ctok_v3'],['claude-sonnet-4-5-20250929','ctok_v3'],['claude-sonnet-4-20250514','ctok_v3'],['claude-3-5-haiku','ctok_v3'],['claude-3-opus-20240229','ctok_v3'],['claude-4.7','ctok_v4.7'],['anthropic/claude-3.5','ctok_v3'],['claude-2.1','chars4'],['claude-instant-1.2','chars4'],['claude-code-20250219','chars4'],['claude','chars4']]) assert.equal(counterForModel({...G,id}).id,method,id);
  for(const [name,x] of Object.entries(f)) for(const counter of TEXT_COUNTERS) assert.equal(counted(countText(x.text),counter),x[counter.id],name+' '+counter.id);
  assert.equal(counterForModel(G).count('ab'),1); // BPE is not additive over arbitrary slices.
  const multi=user('');multi.content=[{type:'text',text:'a'},{type:'text',text:'b'}];
  assert.equal(new ContextMeter().measure([multi],'',[],G).find(p=>p.label==='USER').tokens,1);
  const image={role:'toolResult',toolName:'lookup',toolCallId:'call',isError:false,timestamp:1,content:[{type:'text',text:'hello'},{type:'image',data:'PRIVATE_IMAGE_BYTES',mimeType:'image/png'},{type:'text',text:' world'}]};
  const imageOnly={...image,content:[image.content[1]]},imageTokens=api.estimateTokens(imageOnly);
  const models = [C,G,K,{...K,id:'claude-opus-4-7'},{...K,id:'claude-3-5'}];
  const meter=new ContextMeter();
  for(const selected of models) {
    const k=counterForModel(selected).id;
    const displayed=displayParts(image,selected);
    const expected=imageTokens+f.english[k];
    assert.equal(displayed[0].tokens,expected);
    assert.equal(meter.measure([image],'',[],selected)[0].tokens,expected);
    assert.ok(!JSON.stringify(displayed).includes('PRIVATE_IMAGE_BYTES'));
    for(const m of [{role:'bashExecution',command:'echo hi',output:'日本語',excludeFromContext:false,exitCode:0,cancelled:false,truncated:false,timestamp:1},{role:'compactionSummary',summary:'日本語の要約',tokensBefore:100,timestamp:1}]) {
      const converted=api.convertToLlm([m])[0];
      const text=typeof converted.content==='string'?converted.content:converted.content.filter(b=>b.type==='text').map(b=>b.text).join('');
      const expected=k==='chars4'?api.estimateTokens(converted):countText(text)[k];
      assert.equal(displayParts(m,selected)[0].tokens,expected);
      assert.equal(meter.measure([m],'',[],selected)[0].tokens,expected);
    }
  }

  const temp=join(process.env.PI_SCRATCHPAD ?? tmpdir(),'pi');await mkdir(temp,{recursive:true});const dir=await mkdtemp(join(temp,'pie-boy-tokenizers-'));
  try {
    const path=join(dir,'SKILL.md');await writeFile(path,f.skillRaw.text,'utf8');
    const skill={name:'alpha',description:'日本語の説明',filePath:path};
    const thought=assistant('',{provider:G.provider,api:G.api,model:G.id,content:[{type:'thinking',thinking:f.thinking.text}],usage:{reasoning:9}});
    // Capture under each initial backend. Request removes DELETE and changes the old user.
    for(const initial of [G,C,K]) {
      const h=await harness({messages:[system(f.prompt.text,[oracle.tool]),user(f.initial.text),assistant('DELETE')],allTools:[oracle.tool],skills:[skill]});h.fallback=f.prompt.text;
      await select(h,initial);
      await h.emit('before_agent_start',{systemPromptOptions:{skills:[skill]}});await h.emit('agent_start');
      let item;const deadline=Date.now()+5000;
      while(Date.now()<deadline){item=h.inventory.skills(h.state).items[0];if(item?.bodyTokens!==undefined||item?.bodyError)break;await new Promise(r=>setTimeout(r,5));}
      assert.ok(item&&item.bodyTokens!==undefined&&!item.bodyError,'skill raw body loaded');
      // Deleting the file before switches prevents successful rereads being the source of values.
      await rm(path);
      await h.capture([system(f.prompt.text,[oracle.tool]),user(f.edited.text),thought]);
      h.append(assistant(f.reply.text,{provider:G.provider,api:G.api,model:G.id}));await h.emit('turn_end');
      for(const selected of [initial,...[G,C,K].filter(m=>m!==initial),initial]) {
        await select(h,selected);const data=h.context.contextData(h.state),k=data.counter.id,p=parts(h),prompt=h.inventory.prompt(h.state);
        assert.equal(k,methodOf(selected));
        assert.equal(p.USER,f.initial[k]);assert.equal(p.ASSISTANT,f.reply[k]+data.counter.count('DELETE'));
        const frozen=Object.fromEntries(data.last.contextParts.map(p=>[p.label,p.tokens])), atInput=methodOf(initial);
        assert.equal(data.last.counter.id,atInput);
        assert.equal(frozen.USER,f.edited[atInput]);assert.equal(frozen.ASSISTANT??0,0);
        assert.equal(frozen.THINKING??0,initial.id===G.id?9:0);
        assert.equal(frozen.SYSTEM,f.prompt[atInput]);assert.equal(frozen.TOOLS,f.tool[atInput]);
        assert.equal(p.SYSTEM,f.prompt[k]);assert.equal(prompt.tokens,p.SYSTEM);assert.equal(prompt.counterId,k);
        assert.equal(prompt.parts.reduce((n,p)=>n+p.tokens,0)+prompt.rest,prompt.tokens);assert.ok(prompt.parts.every(p=>p.tokens>=0));
        assert.equal(p.TOOLS,f.tool[k]);assert.equal(h.inventory.tools(h.state).filter(t=>t.active).reduce((n,t)=>n+t.tokens,0),p.TOOLS);
        const [current]=await h.skillCounts();assert.equal(current.tokens,f.skillBlock[k]);assert.equal(current.bodyTokens,f.skillRaw[k]);assert.equal(current.bodyError,undefined);
        if(k==='chars4') assert.equal(chars4.count(h.inventory.skillPreview(h.inventory.skillFiles(h.state)[0])),8); // Header-free preview recount would still be wrong (raw=17).
        const version=data.version;for(let i=0;i<5;i++){assert.equal(h.context.contextData(h.state).version,version);assert.equal(h.inventory.prompt(h.state),prompt);}
      }
      // A matching thought subsequently recorded is recalculated with the live counter.
      h.append(thought);await h.emit('turn_end');
      for(const mismatch of [{...G,provider:'other'},{...G,api:'other'},{...G,id:'gpt-other'}]) {await select(h,mismatch);assert.equal(parts(h).THINKING??0,0);}
      await select(h,G);assert.equal(parts(h).THINKING,9);
      await h.emit('session_shutdown');
      if(initial!==K) await writeFile(path,f.skillRaw.text,'utf8');
    }
  } finally {await rm(dir,{recursive:true,force:true});}

  const virtual={provider:'v',api:'pi-virtual',id:'gpt-automatic',contextWindow:1000};
  assert.equal(counterForModel(nextRequestModel(virtual,[])).id,'chars4');
  const success=assistant('',{provider:G.provider,api:G.api,model:G.id}),failed=assistant('',{model:C.id,stopReason:'error'});
  assert.equal(counterForModel(nextRequestModel(virtual,[success,failed])).id,'o200k_base');
  const routed=await harness();await select(routed,virtual);await routed.capture();assert.equal(routed.context.contextData(routed.state).counter.id,'chars4');
  routed.append(success);routed.append(failed);await routed.emit('turn_end');assert.equal(routed.context.contextData(routed.state).counter.id,'o200k_base');await routed.emit('session_shutdown');
  console.log('tokenizer fixtures, captured model switches, shared inventory and raw skill LOAD assertions passed');
}

import assert from 'node:assert/strict';
import {harness,load,tui,renderLayoutFrame,plain} from './support.mjs';
export default async function () {
  await load('panels/status.ts'); const {PANELS}=await load('panels/registry.ts');
  const h=await harness();h.reported={tokens:null,contextWindow:1000000,percent:null};await h.emit('turn_end');
  const data=h.context.contextData(h.state),panel=PANELS.get('context')(h.panelEnv);
  // CONTEXT, the session's own parts: chosen while no input has been observed.
  const set=(sizes=[120000,118000,30000],window=1000000)=>{Object.assign(data,{hasContext:true,observing:false,last:undefined,window,contextParts:sizes.map((tokens,i)=>({label:['TOOL RESULTS','ASSISTANT','SYSTEM'][i]??'OTHER',tokens}))});data.version++;};
  function frame(width=60,split=false) {
    const component=split?new tui.HStack([{component:panel.component,basis:width,grow:0,shrink:0,minSize:0},{component:{render:w=>['N'.repeat(w)],invalidate(){}},basis:8,grow:0,shrink:0,minSize:0}]):panel.component;
    const lines=renderLayoutFrame(component,width+(split?8:0),30,()=>{}).lines;
    for(const line of lines)assert.ok(tui.visibleWidth(line)<=width+(split?8:0));
    return lines.map(plain);
  }
  function units(line) {const b=line.match(/[█▏▎▍▌▋▊▉]+/)?.[0]??'';return [...b].reduce((n,c)=>n+(c==='█'?8:'▏▎▍▌▋▊▉'.indexOf(c)+1),0);}
  set();
  for(const split of [false,true])for(const width of [16,30,60,100]) {
    const lines=frame(width,split),text=lines.join('\n');
    assert.doesNotMatch(text,/ESTIMATE|CURRENT\/NEXT|TEXT TOKENS|Window %|context hook/);
    const top=lines.find(l=>l.includes('≈268k/1.0M 27%'));assert.ok(top,'the sum of the parts against the window');if(width>=30)assert.ok(units(top)>0,'bar shares the numeric row when it fits');
    assert.doesNotMatch(text,/of 1\.0M/,'no capacity column');
    for(const name of ['TOOL RESULTS','ASSISTANT','SYSTEM']){const row=lines.findIndex(l=>l.includes(name));assert.ok(row>=0);assert.doesNotMatch(lines[row]+(lines[row+1]??''),/%/,'no capacity share per part');}
    const method=lines.findLastIndex(l=>l.includes('chars/4'));assert.equal(method,lines.length-1,'the counting method is on the last row');
    if(width>=60)assert.match(lines.at(-1).trimEnd(),/TOKENIZER: chars\/4$/);
    const head=lines.find(l=>l.includes('≈tok'));
    assert.match(head,/BREAKDOWN/,'BREAKDOWN on the axis row');
    if(width<=30)assert.doesNotMatch(head,/\.\.|…/,'absent axis padding is not elided information');
    if(width>=60) {
      assert.match(head,/BREAKDOWN\s+0\s+200k\s+≈tok/);
      const first=lines.find(l=>l.includes('TOOL RESULTS')),second=lines.find(l=>l.includes('ASSISTANT')),third=lines.find(l=>l.includes('SYSTEM'));
      assert.equal(units(first),96);assert.equal(units(second),94);assert.equal(units(third),24);
      assert.match(first,/120k/);assert.match(second,/118k/);
      assert.equal(first.indexOf('120k'),head.indexOf('≈tok'),'count header aligns with values');
    } else if(width===30) assert.match(head,/BREAKDOWN\s+0\s+200k\s+≈tok/,'without the capacity column the bars fit');
    else assert.doesNotMatch(head,/0\s+200k/,'no axis without room for bars');
    if(width===16) for(const [name,value]of[['TOOL RESULTS','120k'],['ASSISTANT','118k'],['SYSTEM','30k']]) {const row=lines.findIndex(l=>l.includes(name));assert.ok(row>=0,'narrow role remains identifiable');assert.ok(lines[row+1].includes(value),'numeric row immediately follows its role');}
  }
  for(let width=1;width<=100;width++)frame(width);
  for(const [max,scale]of [[120000,'200k'],[121000,'200k'],[200000,'200k'],[200001,'500k'],[1,'1'],[2,'2'],[3,'5'],[5,'5'],[6,'10'],[999,'1.0k'],[1000,'1.0k']]) {
    set([max]);const header=frame().find(l=>l.includes('≈tok'));assert.ok(header.match(/0\s+(\S+)\s+≈tok/)?.[1]===scale,`${max} nice threshold`);
  }
  // STATUS's CTX keeps its own reading: Pi's figure, else the estimate with ≈.
  const status=PANELS.get('vitals')({...h.panelEnv,cwd:()=>'/project'});
  const ctx=(width=100)=>renderLayoutFrame(status.component,width,25,()=>{}).lines.map(plain).find(l=>l.includes('CTX'));
  set();assert.match(ctx(),/CTX\s.*\s≈27%\s/);
  set([990000]);const almost=ctx();
  set([1000000]);assert.match(ctx(),/≈100%/);
  assert.equal(ctx().indexOf('%'),almost.indexOf('%'),'CTX values stay right-aligned');
  assert.equal(ctx().indexOf('≈'),almost.indexOf('≈')-1);
  const barLength=line=>line.match(/[█▏▎▍▌▋▊▉]+/)?.[0].length??0;
  assert.equal(barLength(ctx()),barLength(almost),'the bar keeps its width');
  for(const width of [36,37,100])assert.equal(barLength(ctx(width)),width===100?19:4,'≈100% keeps the original bar width');
  data.contextParts=[];data.counting=true;data.version++;assert.match(ctx(),/CTX\s.*\s--\s/);assert.doesNotMatch(ctx(),/≈/);
  let text=frame().join('\n');assert.match(text,/≈--\/1\.0M --/);assert.match(text,/-- counting --/);data.counting=false;
  // DETAIL's gauge is the sum of its parts even where Pi reports a figure, which CTX shows.
  h.reported={tokens:123,contextWindow:1000,percent:12.3};await h.emit('turn_end');h.context.contextData(h.state);set([100,100],1000);
  text=frame().join('\n');assert.match(text,/≈200\/1\.0k 20%/);assert.doesNotMatch(text,/123/);assert.match(ctx(),/CTX\s.*\s12%\s/);assert.doesNotMatch(ctx(),/≈/);
  data.captureWarning='Request capture unavailable';data.version++;assert.match(frame().join('\n'),/Request capture unavailable/);data.captureWarning=undefined;
  h.reported={tokens:1000,contextWindow:1000,percent:100};await h.emit('turn_end');
  for(const width of [36,37,100]){
    assert.equal(barLength(ctx(width)),width===100?19:4,'100% keeps the original bar width');
    assert.doesNotMatch(ctx(width),/≈/);
  }
  h.reported=undefined;await h.emit('turn_end');h.context.contextData(h.state);set(undefined,0);text=frame().join('\n');assert.match(text,/≈268k\/\? --/);
  set([]);assert.match(frame().join('\n'),/no estimated parts/);
  await h.emit('session_shutdown');console.log('context gauge, headers and autoscale assertions passed');
}

import assert from 'node:assert/strict';
import {harness,system,user,assistant,load,renderLayoutFrame,plain} from './support.mjs';
const turns=async(n=200)=>{for(let i=0;i<n;i++)await new Promise(r=>setImmediate(r));};
const conversation=(prompt,n)=>[system(prompt),...Array.from({length:n},(_,i)=>i%2?assistant(`answer ${prompt} ${i}`):user(`question ${prompt} ${i}`))];
export default async function () {
  await load('panels/status.ts');const {PANELS}=await load('panels/registry.ts');
  const {ContextMeter}=await load('state/context.ts');
  const expected=(h,messages)=>{const data=h.context.contextData(h.state);return new ContextMeter().measure(messages,data.prompt,data.tools,h.ctx.model);};
  // A clock that moves 5 ms each time it is read: a slice measures a message or two on any machine.
  const now=performance.now;let clock=0;performance.now=()=>(clock+=5);
  try {
    const messages=conversation('BASE',40);
    const h=await harness({messages});h.reported={tokens:null,contextWindow:1000,percent:null};
    const panel=PANELS.get('context')(h.panelEnv);
    const frame=()=>renderLayoutFrame(panel.component,60,30,()=>{}).lines.map(plain).join('\n');
    // STATUS's CTX shares the reading: no number while counting, then the same estimate with ≈.
    const status=PANELS.get('vitals')({...h.panelEnv,cwd:()=>'/project'});
    const ctx=()=>renderLayoutFrame(status.component,100,25,()=>{}).lines.map(plain).find(l=>l.includes('CTX'));
    const first=h.context.contextData(h.state);
    assert.equal(first.counting,true,'a long branch is measured over several turns of the event loop');
    assert.deepEqual(first.contextParts,[],'no part is shown before the branch is measured');
    assert.equal(first.prompt,'BASE','the prompt is known while the branch is measured');
    let text=frame();
    assert.match(text,/≈--\/1\.0k --/,'no sum before the measure finishes');assert.match(text,/-- counting --/);assert.doesNotMatch(text,/≈0|no estimated parts/);
    assert.match(ctx(),/CTX\s.*\s--\s/,'STATUS shows no number while counting');assert.doesNotMatch(ctx(),/CTX[^5]*\d%/);
    const before=h.invalidations,done=await h.settled();
    assert.equal(done.counting,false);assert.deepEqual(done.contextParts,expected(h,messages),'the measure in slices gives the parts of one measure');
    assert.equal(h.invalidations,before+1,'the finished measure redraws once');
    text=frame();assert.doesNotMatch(text,/counting|≈--/);assert.match(text,/≈\d+\/1\.0k \d+%/);
    assert.match(ctx(),new RegExp(`CTX\\s.*\\s≈${text.match(/≈\d+\/1\.0k (\d+%)/)[1]}\\s`),'STATUS shows the estimate of DETAIL with ≈');
    // A session switch drops the measure of the session left.
    h.entries=conversation('LEFT',40).map((message,i)=>({id:'left'+i,message}));await h.emit('turn_end');
    assert.equal(h.context.contextData(h.state).counting,true);
    const opened=conversation('OPENED',30);h.sessionId='opened';h.entries=opened.map((message,i)=>({id:'o'+i,message}));
    await h.emit('session_start');const switched=h.invalidations;
    await turns();
    assert.equal(h.invalidations,switched,'the dropped measure does not redraw');
    assert.deepEqual(h.context.contextData(h.state).contextParts,[],'nor does it put its parts in the data');
    assert.deepEqual((await h.settled()).contextParts,expected(h,opened),'the opened session is measured anew');
    // /reload shuts the session down: a measure under way stops with it.
    h.entries=conversation('RELOADED',40).map((message,i)=>({id:'r'+i,message}));await h.emit('turn_end');
    assert.equal(h.context.contextData(h.state).counting,true);
    const data=h.context.contextData(h.state),version=data.version;
    await h.emit('session_shutdown');const shut=h.invalidations;await turns();
    assert.equal(h.invalidations,shut);assert.equal(data.version,version);assert.deepEqual(data.contextParts,[]);
  } finally { performance.now=now; }
  // A short branch is measured within the slice, as the data is read.
  const short=await harness({messages:conversation('SHORT',4)});
  const data=short.context.contextData(short.state);
  assert.equal(data.counting,false);assert.deepEqual(data.contextParts,expected(short,conversation('SHORT',4)));
  await short.emit('session_shutdown');
  console.log('context measure in slices, session switch and reload assertions passed');
}

// EFFECTS shows what changed before a model call, including the number of unchanged messages between edits.
import assert from 'node:assert/strict';
import { api, assistant, harness, load, plain, renderLayoutFrame, system, theme, tui, user } from './support.mjs';

export default async function effects() {
  await load('panels/effects.ts');
  await load('panels/status.ts');
  const { PANELS } = await load('panels/registry.ts');
  const { buildArrangement } = await load('screen/layout.ts');
  const { createTabs } = await load('layout.ts');
  const stat = createTabs().find(tab => tab.label === 'STAT');
  const page = stat.pages.find(p => p.label === 'EFFECTS');
  const render = (p, w = 80, h = 16) => {
    const { lines } = renderLayoutFrame(p.component, w, h, () => {});
    assert.ok(lines.every(l => tui.visibleWidth(l) <= w));
    return lines.map(plain).join('\n');
  };
  const size = {width:80,height:24};
  const make = h => {
    const panel = id => PANELS.get(id)({...h.panelEnv,focused:id=>id==='effectlist'});
    const list = panel('effectlist'), detail = panel('effectdetail');
    const layout = buildArrangement(page.layout, id => ({effectlist:list,effectdetail:detail})[id].component,
      () => assert.fail('missing panel'), () => theme, {size:()=>size,preview(){}});
    return {list,detail,layout};
  };
  const model={provider:'p',api:'a',id:'gpt-5.4',contextWindow:200000};
  const old = system('Reply in English.', [
    {name:'search',description:'Search.',parameters:{type:'object',properties:{},additionalProperties:true}},
    {name:'hidden_one',description:'A hidden command.',parameters:{}},
    {name:'gone',description:'A removed command.',parameters:{}},
  ]);
  const next = structuredClone(old);
  next.content='Reply in French.';
  next.toolsAdded[0].parameters.additionalProperties=false;
  next.toolsAdded[1].description='This intermediate edit is not a declaration.';
  next.toolsAdded[2]={name:'new_tool',description:'A new command.',parameters:{}};
  const messages = [old,user('古いガイドも検索して。'),assistant('確認します。'),user('文書の一覧を見せて。'),
    assistant('運用手順と事例集があります。'),user('運用手順の最新版を探して。')];
  const h=await harness({messages});
  h.ctx.model=model;
  const {list,detail,layout}=make(h);
  assert.match(render(list),/no input observed/);
  await h.capture();
  assert.match(render(list),/no changes/);
  await h.emit('before_agent_start',{systemPromptOptions:{hiddenTools:['hidden_one']}});
  const data=await h.capture([next,...messages.slice(2),user('対象は総務部の資料。')]);
  assert.equal(data.last.deltas.get('SYSTEM'),0);
  assert.equal(data.last.deltas.get('USER'),0);
  const table=render(list,42);
  assert.match(table,/SYSTEM[^]*~ Reply in French\.\s+±0/);
  assert.match(table,/~ search\s+±0/);
  assert.match(table,/− hidden_one\s+hidden −/);
  assert.match(table,/− gone\s+−/);
  assert.match(table,/\+ new_tool\s+\+/);
  assert.match(table,/MESSAGES[^]*~ USER\s+±0/);
  assert.match(render(detail),/4 → 4 tok/);
  assert.match(render(detail),/− Reply in English\.[^]*\+ Reply in French\./);
  for (const width of [80,119,120,170]) {
    assert.deepEqual(layout.panelsAt(width),['effectlist','effectdetail']);
    size.width=width;
    const draw = render(layout,width,24);
    assert.match(draw,/EFFECTS/); assert.match(draw,/Reply in English\./);
  }
  list.list.move(1);
  assert.match(render(detail),/−\s+additionalProperties true[^]*\+\s+additionalProperties false/);
  list.list.move(1);
  assert.match(render(detail),/HIDDEN[^]*A hidden command\./);
  assert.doesNotMatch(render(detail),/intermediate/);
  list.list.move(1);
  assert.match(render(detail),/A removed command\./); assert.doesNotMatch(render(detail),/HIDDEN/);
  list.list.move(1);
  assert.match(render(detail),/A new command\./);
  list.list.toEnd();
  const body=render(detail);
  assert.match(body,/27 → 27 tok/);
  assert.match(body,/− 古いガイドも検索して。[^]*4 unchanged messages[^]*\+ 対象は総務部の資料。/);
  assert.doesNotMatch(body,/文書の一覧/);
  for (const width of [1,10,15,30,45,65]) { render(list,width); render(detail,width); }
  // One replacement in place is a different view even with identical totals.
  await h.emit('agent_settled');
  await h.capture([old,user('古いガイドも検索して！'),...messages.slice(2)]);
  assert.match(render(detail),/検索して。[^]*検索して！/);
  assert.doesNotMatch(render(detail),/unchanged messages/);

  // ADR 0003: two identical messages still occupy two places between edits.
  const repeated = await harness({messages:[system(),user('old'),user('same'),user('same')]});
  await repeated.capture([system(),user('same'),user('same'),user('new')]);
  assert.match(render(make(repeated).detail), /− old[^]*2 unchanged messages[^]*\+ new/);

  // ADR 0004: read the actual edits, including repeated lines and a final blank line.
  const { textHunks } = await load('state/context-diff.ts');
  const { hunkLines } = await load('panels/text-diff.ts');
  const edits = (before, after) => hunkLines(theme, 80, textHunks(before, after))
    .map(line => plain(line).trim()).filter(line => /^[−+]/.test(line));
  assert.deepEqual(edits('', 'A\nA\n'), ['+ A', '+ A', '+']);
  assert.deepEqual(edits('A\nB', ''), ['− A', '− B']);
  assert.deepEqual(edits('old\nsame', 'same\nnew'), ['− old', '+ new']);

  // A long compaction summary recategorized into a custom message: both
  // categories show the same small change, not thousands of unchanged lines.
  const shared = Array.from({length:3888},(_,i)=>'same line '+i).join('\n');
  const summary = {role:'compactionSummary',summary:'old heading\n'+shared+'\nold tail',tokensBefore:9999,timestamp:2};
  const converted = api.convertToLlm([summary])[0];
  const text = typeof converted.content==='string'?converted.content:converted.content.map(b=>b.text).join('');
  const injected = {role:'custom',customType:'compact',display:false,timestamp:3,
    content:text.replace('old heading','new heading').replace('old tail','new tail')};
  const c=await harness({messages:[system(),summary]});
  const pane=make(c);
  await c.capture([system(),injected]);
  assert.doesNotMatch(JSON.stringify(c.context.contextData(c.state).last),/same line/, 'the snapshot itself discards shared lines');
  const context = PANELS.get('context')(c.panelEnv);
  assert.match(render(context),/COMPACTED\s+0\s+−/);
  assert.match(render(pane.list),/− COMPACTED[^]*\+ OTHER/);
  for (const label of ['COMPACTED','OTHER']) {
    const shown=render(pane.detail,70,18);
    assert.ok(shown.includes('MESSAGES  '+label));
    assert.match(shown,/− COMPACTED[^]*\+ OTHER/);
    assert.match(shown,/old heading[^]*new heading[^]*3,888 lines[^]*old tail[^]*new tail/);
    assert.doesNotMatch(shown,/same line/);
    pane.list.list.move(1);
  }
  await c.emit('session_compact');
  assert.doesNotMatch(render(pane.detail),/old heading|new heading/);
  assert.match(render(pane.list),/no input observed/);

  // Consecutive additions each get their own entry. Changing picks must
  // restore the top, including after a large, scrollable diff.
  const d=await harness();
  const pd=make(d);
  d.ctx.model=model;
  const first='## One\n'+shared;
  const last='## Two\nshort';
  const snapshot=(await d.capture([system('BASE\n\n'+first+'\n\n'+last),user('hello')])).last;
  assert.deepEqual(snapshot.system.map(r=>r.name),['One','Two']);
  assert.equal(snapshot.system.reduce((n,r)=>n+r.delta,0),snapshot.deltas.get('SYSTEM'));
  render(pd.list);
  render(pd.detail,70,9);
  pd.detail.scroll.scrollToEnd();assert.ok(pd.detail.scroll.scrollTop>0);
  pd.list.list.move(1);
  assert.match(render(pd.detail,70,9),/\+ short/);
  assert.equal(pd.detail.scroll.scrollTop,0);
  console.log('EFFECTS actual panes, classification, zero deltas and line differences passed');
}

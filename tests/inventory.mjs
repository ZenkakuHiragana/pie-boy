import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { harness, load, renderLayoutFrame, plain, system, user, tool } from './support.mjs';

/** INV shows the current loadout: what Pi would give the model now, before and after any input. */
export default async function inventory() {
  const temp = join(process.env.PI_SCRATCHPAD || tmpdir(), 'pi');
  await mkdir(temp, {recursive:true});
  const dir = await mkdtemp(join(temp, 'pie-boy-inventory-'));
  try {
    const extraPath = join(dir, 'EXTRA.md');
    await writeFile(extraPath, '---\nname: extra & co\ndescription: listed by an extension\n---\n\nExtra body.\n', 'utf8');
    const block = `  <skill>\n    <name>extra &amp; co</name>\n    <description>listed by an extension</description>\n    <location>${extraPath}</location>\n  </skill>`;
    const prompt = `Current instructions.\n\n<rules>\nA\n</rules>\n\n<rules>\nB\n</rules>\n\n<skills>\n${block}\n</skills>`;
    const read = {...tool('read','Read a file.\nSecond line.'), promptGuidelines:['Use read before editing.'], sourceInfo:{path:'builtin:read'}};
    const write = {...tool('write','Write a file.'), sourceInfo:{path:'builtin:write'}};
    // The skill's path must be registered. A prompt alone cannot grant file access.
    const onlyText = await harness({messages:[]});
    onlyText.fallback = prompt;
    assert.deepEqual(onlyText.inventory.skills(onlyText.state).items, []);
    const h = await harness({messages:[], allTools:[read, write], skills:[{name:"extra & co",description:"demo",filePath:extraPath}]});
    h.fallback = prompt;
    let active = ['read','write'];
    h.pi.getActiveTools = () => active;

    await load('panels/inv.ts');
    const { PANELS } = await load('panels/registry.ts');
    const render = (id, width=80, height=40) => renderLayoutFrame(PANELS.get(id)(h.panelEnv).component, width, height, () => {}).lines.map(plain).join('\n');
    const labels = /unmeasured|recorded|observed|not declared yet/;

    // PROMPT: the current prompt, parts keyed apart and adding up to the whole.
    let p = h.inventory.prompt(h.state);
    assert.equal(p.text, prompt);
    assert.deepEqual(p.parts.map(part => part.key), ['PREAMBLE','RULES','RULES #2','SKILL LIST']);
    assert.equal(p.parts.reduce((sum, part) => sum + part.tokens, p.rest), p.tokens);
    h.inventory.pickPart(h.state, 'RULES #2');
    let text = render('prompttext');
    assert.match(text, /TEXT {2}RULES/); assert.match(text, /\bB\b/); assert.doesNotMatch(text, /\bA\n/);
    for (const id of ['promptparts','prompttext','toollist','tooldetail','skilllist','skilltext']) assert.doesNotMatch(render(id), labels, id);

    // TOOLS: the active set now, and the definition through the shared renderer.
    assert.deepEqual(h.inventory.tools(h.state).map(t => [t.name, t.active]), [['read',true],['write',true]]);
    assert.match(render('toollist'), /TOOLS {2}2\/2 active/);
    h.inventory.pickTool(h.state, 'read');
    text = render('tooldetail', 100, 60);
    assert.match(text, /active {2}· {2}direct {2}· {2}≈\d+ tok/);
    assert.doesNotMatch(text, /per request/);
    assert.match(text, /DESCRIPTION/); assert.match(text, /Second line\./);
    assert.match(text, /PARAMETERS/); assert.match(text, /\bvalue\b/);
    assert.match(text, /GUIDELINES[\s\S]*Use read before editing\./);
    assert.match(text, /builtin:read/);
    assert.doesNotMatch(text, /"properties"/, 'simple parameters are not shown as JSON');

    // Disabling a tool after a response shows at once; a later input does not bring it back.
    await h.capture([system(prompt), user('hello')]);
    active = ['write'];
    assert.deepEqual(h.inventory.tools(h.state).map(t => [t.name, t.active]), [['read',false],['write',true]]);
    assert.match(render('toollist'), /TOOLS {2}1\/2 active/);
    assert.match(render('tooldetail', 100, 60), /not active {2}· {2}direct {2}· {2}≈\d+ tok when active/);
    await h.capture([system('AN EARLIER INPUT'), user('hello')]);
    assert.equal(h.inventory.prompt(h.state).text, prompt, 'an input does not stand in for the current prompt');
    assert.equal(h.inventory.tools(h.state).find(t => t.name === 'read').active, false);

    // SKILLS: a registered skill keeps its file when the current prompt stops listing it.
    const deadline = Date.now() + 5000;
    while (h.inventory.skillFiles(h.state).some(item => item.raw === undefined && item.bodyError === undefined)) {
      assert.ok(Date.now() < deadline, 'timed out reading the skill file'); await delay(10);
    }
    const [extra] = await h.skillCounts();
    assert.equal(extra.name, 'extra & co');
    assert.equal(extra.filePath, extraPath);
    assert.equal(extra.listed, true);
    assert.equal(extra.invocable, true);
    assert.ok(extra.tokens > 0);
    assert.equal(h.inventory.skillPreview(h.inventory.skillFiles(h.state)[0]), 'Extra body.');
    h.inventory.pickSkill(h.state, 'extra & co');
    assert.match(render('skilltext'), /Extra body\./);

    // A changed prompt shows without any input; a pick that went is dropped.
    h.fallback = 'Changed instructions.';
    p = h.inventory.prompt(h.state);
    assert.equal(p.text, 'Changed instructions.');
    assert.equal(h.inventory.picks(h.state).part, undefined);
    assert.equal(h.inventory.skills(h.state).items[0].listed, false);
    assert.equal(h.inventory.picks(h.state).skill, 'extra & co');
    console.log('inventory current loadout assertions passed');
  } finally {
    await rm(dir, {recursive:true, force:true});
  }
}

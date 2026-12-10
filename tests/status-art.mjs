import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, load, plain, renderLayoutFrame } from './support.mjs';

export default async function statusArt() {
  await load('panels/status.ts');
  const { PANELS } = await load('panels/registry.ts');
  const { createStatusArt } = await load('panels/status-art.ts');
  const { setupTools, toolData } = await load('features/tools.ts');

  const h = await harness();
  setupTools(h.pi, { state: h.state, requestRender() {}, changed() {} });
  const tools = toolData(h.state);
  let now = 0;
  let timers = [];
  const env = { ...h.panelEnv, now: () => now, every: ms => {
    timers.push((Math.floor(now / ms) + 1) * ms);
    return Math.floor(now / ms);
  }, redrawAt: at => timers.push(at), cwd: () => '/project' };
  const make = () => PANELS.get('vitals')(env);
  const render = panel => renderLayoutFrame(panel.component, 100, 25, () => {}).lines;
  const text = panel => render(panel).map(plain).join('\n');

  // The real STATUS panel with no provider retains numbers, cards and state, but
  // neither reserves an image-sized space nor schedules the pixel animation.
  let panel = make();
  let output = text(panel);
  for (const value of ['CTX', '2%', '5H', 'CACHE', 'WEEK', 'STANDBY', 'TOOLS', 'FAIL', 'COST', '/project']) {
    assert.ok(output.includes(value), `off keeps ${value}`);
  }
  assert.deepEqual(timers, [], 'off has no art redraw in standby');
  const offLines = output.split('\n');
  assert.ok(offLines.findIndex(line => line.includes('STANDBY')) - offLines.findIndex(line => line.includes('CTX')) <= 2, 'off has no blank image area');
  h.state.agentRunning = true; h.state.agentStartedAt = 0; h.state.version++;
  tools.active.add('call'); tools.lastErrorAt = 500; tools.toolsVersion++;
  now = 500; timers = []; output = text(panel);
  assert.match(output, /WORKING\s+00:00/);
  assert.ok(timers.length && timers.every(at => at === 1000), 'off only schedules the working clock');

  // Auto source simulates an image and a reload with the same frame key. Verify
  // actual cached panel output, scene timing, image error footer and timers.
  h.state.agentRunning = false; h.state.version++; now = 0; timers = [];
  tools.active.clear(); tools.lastErrorAt = undefined; tools.toolsVersion++;
  let version = 1;
  let glyph = 'A';
  let error;
  const seen = [];
  const source = {
    logoData: () => ({ version }),
    logoFrameTime: (_state, scene, at) => { seen.push(['frame', scene, at]); return { key: 'same-frame', next: 250 }; },
    logoPicture: () => undefined,
    logoArt: (_state, _width, scene, at) => { seen.push(['art', scene, at]); return [[{ glyph }]]; },
    logoError: (_state, scene) => { seen.push(['error', scene]); return error; },
  };
  let pictureCalls = 0;
  source.logoPicture = () => { pictureCalls++; return undefined; };
  env.statusArt = createStatusArt(source, false);
  panel = make();
  output = text(panel);
  assert.match(output, /\sA\s/);
  assert.ok(timers.includes(250), 'auto schedules image frame');
  timers = []; text(panel);
  assert.ok(timers.includes(250), 'image frame is scheduled on a cache hit');
  glyph = 'B'; version++;
  output = text(panel);
  assert.match(output, /\sB\s/, 'image version invalidates identical frame key');
  error = 'logo: failed';
  assert.match(text(panel), /logo: failed/, 'image error appears in footer');
  error = undefined;
  h.state.agentRunning = true; h.state.agentStartedAt = 0; h.state.version++;
  now = 100; timers = []; seen.length = 0; text(panel);
  assert.ok(seen.some(item => item[0] === 'frame' && item[1] === 'standby'), 'image scene held');
  assert.ok(!seen.some(item => item[0] === 'art' && item[1] === 'thinking'), 'new image not drawn before hold expires');
  assert.ok(timers.includes(600), 'held scene schedules expiry');
  now = 600; text(panel);
  assert.ok(seen.some(item => item[0] === 'art' && item[1] === 'thinking' && item[2] === 0));
  tools.active.add('call'); tools.toolsVersion++;
  now = 1300; text(panel);
  assert.ok(seen.some(item => item[0] === 'art' && item[1] === 'tool'));
  tools.lastErrorAt = 1400; tools.toolsVersion++;
  now = 1400; timers = []; text(panel);
  assert.ok(seen.some(item => item[0] === 'art' && item[1] === 'error' && item[2] === 0));
  assert.ok(timers.includes(2400), 'error scene schedules expiry');
  h.state.agentRunning = false; h.state.termAttention = true; h.state.version++;
  now = 2500; text(panel);
  assert.ok(seen.some(item => item[0] === 'art' && item[1] === 'done'));

  assert.equal(pictureCalls, 0, 'disabled Kitty never calls picture across scene and version changes');

  // Kitty picture takes precedence over character cells, and missing image data
  // falls back to the built-in art in auto mode.
  source.logoPicture = () => { pictureCalls++; return { lines: ['PICTURE'], columns: 7 }; };
  version++;
  assert.match(text(panel), /\sB\s/, 'false uses the same source character art');
  assert.equal(pictureCalls, 0);
  for (const enabled of [true, undefined]) {
    env.statusArt = enabled === undefined ? createStatusArt(source) : createStatusArt(source, enabled);
    panel = make();
    assert.match(text(panel), /PICTURE/, `picture takes precedence for ${enabled}`);
  }
  assert.ok(pictureCalls >= 2, 'mock picture renderer was called');
  env.statusArt = createStatusArt(source, false); panel = make();
  source.logoPicture = () => undefined;
  source.logoArt = () => undefined;
  source.logoFrameTime = () => ({});
  version++;
  assert.match(text(panel), /[⠁-⣿]/, 'auto falls back to the built-in logo without an image');

  // Real decoded image and real STATUS renderer; this does not test terminal Kitty transport.
  assert.ok(process.env.PI_SCRATCHPAD);
  const dir = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'status-art-'));
  const saved = process.env.PI_CODING_AGENT_DIR;
  const logo = await load('features/logo.ts');
  const handlers = new Map();
  try {
    const assets = join(dir, 'pie-boy', 'assets');
    mkdirSync(assets, { recursive: true });
    const { Image } = await import('imagescript');
    writeFileSync(join(assets, 'logo.png'), await new Image(2, 2).fill(0xff0000ff).encode());
    process.env.PI_CODING_AGENT_DIR = dir;
    logo.setupLogo({ on: (name, fn) => handlers.set(name, fn) }, {
      state: h.state, changed: data => data.version++, requestRender() {}, shows: () => false, onShownChange() {},
    });
    if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = saved;
    handlers.get('session_start')({}, { mode: 'tui', hasUI: true });
    for (let i = 0; i < 100 && !logo.logoData(h.state).version; i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(logo.logoData(h.state).image?.length, 'asset decoded');
    assert.equal(logo.logoData(h.state).error, undefined);
    h.state.agentRunning = false; h.state.termAttention = false; h.state.version++;
    tools.active.clear(); tools.lastErrorAt = undefined; tools.toolsVersion++;
    now = 0; env.statusArt = createStatusArt(logo, false); panel = make();
    const actual = render(panel).join('\n');
    const data = logo.logoData(h.state);
    assert.ok(data.art.size, 'decoded image produced cached text art');
    const glyph = [...data.art.values()].flat(2).find(cell => cell.glyph.trim())?.glyph;
    assert.ok(glyph && plain(actual).includes(glyph), 'cached image glyph appears in STATUS');
    assert.equal(data.kitty, undefined);
    assert.ok(!actual.includes('\x1b_G'), 'no Kitty graphics escape in rendered panel');
  } finally {
    handlers.get('session_shutdown')?.({}, {});
    if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = saved;
    rmSync(dir, { recursive: true, force: true });
  }

  // Built-in 3D logo, through the registered panel and the art directly. It stands at
  // the front in standby and turns once in a while; while the agent runs it turns by the
  // time since the agent started, the tool scene moves its blocks and the error scene
  // shakes it; it turns on to the front when the agent stops, and done breathes.
  env.statusArt = createStatusArt();
  h.state.agentRunning = false; h.state.termAttention = false; h.state.version++;
  tools.active.clear(); tools.lastErrorAt = undefined; tools.toolsVersion++;
  now = 3000; timers = []; panel = make();
  const still = render(panel).join('\n');
  assert.match(plain(still), /[\u2801-\u28ff]/, 'the built-in logo is drawn in braille');
  assert.doesNotMatch(plain(still), /[▀▄█]/);
  assert.ok(timers.includes(10000), 'standby waits for the next turn');
  const room = (art, at) => { now = at; return art.lines(env, 40); };
  const front = room(env.statusArt, 3000);
  assert.equal(front.columns, 22);
  assert.equal(front.lines.length, 13);
  now = 10500; timers = [];
  assert.notEqual(render(panel).join('\n'), still, 'standby turns once in a while');
  assert.ok(timers.some(at => at > 10500 && at < 10540), 'the turn advances by frames');
  const turning = room(env.statusArt, 11000);
  assert.deepEqual([turning.lines.length, turning.columns, turning.left], [front.lines.length, front.columns, front.left], 'the logo keeps its room as it turns');

  h.state.agentRunning = true; h.state.agentStartedAt = 20000; h.state.version++;
  const thinking = createStatusArt();
  const tool = createStatusArt();
  tools.active.add('call'); tools.toolsVersion++;
  room(tool, 23000);
  tools.active.clear(); tools.toolsVersion++;
  const turned = room(thinking, 24000).lines.join('\n');
  assert.notEqual(room(thinking, 22000).lines.join('\n'), turned, 'the logo turns while the agent runs');
  tools.active.add('call'); tools.toolsVersion++;
  assert.notEqual(room(tool, 24000).lines.join('\n'), turned, 'the tool scene moves the blocks');
  tools.active.clear(); tools.lastErrorAt = 24000 - 27; tools.toolsVersion++;
  timers = [];
  assert.notEqual(room(thinking, 24000).lines.join('\n'), turned, 'the error scene shakes the logo');
  assert.ok(timers.includes(24973), 'the shake ends with the error scene');

  h.state.agentRunning = false; h.state.version++;
  tools.lastErrorAt = undefined; tools.toolsVersion++;
  room(thinking, 30000);
  timers = [];
  assert.notEqual(room(thinking, 30500).lines.join('\n'), front.lines.join('\n'), 'the logo turns on when the agent stops');
  assert.ok(timers.some(at => at > 30500 && at < 30540));
  assert.equal(room(thinking, 33000).lines.join('\n'), front.lines.join('\n'), 'and stands at the front');

  h.state.termAttention = true; h.state.version++;
  room(thinking, 40000);
  timers = [];
  const bright = room(thinking, 42400).lines.join('\n');
  assert.ok(timers.some(at => at > 42400 && at < 42440), 'done breathes');
  assert.notEqual(room(thinking, 43600).lines.join('\n'), bright, 'done changes its brightness');
}

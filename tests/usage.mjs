// STAT's allowance (state/usage.ts, features/usage.ts): what is read of quota-axi's report,
// which windows the 5H and WEEK gauges take, that quota-axi runs with Pi's sign-in and no
// other, and when the feature asks: only while STAT is shown, and not for a provider the
// session has left. quota-axi is a script standing in for it; nothing reaches the network.
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, jiti, load, loadPi } from './support.mjs';

export default async function () {
  const { parseQuota, gaugeRatios, quotaProvider } = await load('state/usage.ts');

  // The report: each window's share, length, reset and kind; a window without a name is left out.
  const report = (windows, extra = {}) => JSON.stringify({ schemaVersion: 5, providers: [{ state: { status: 'fresh' }, windows, ...extra }] });
  const reading = parseQuota(report([
    { label: 'Five\nhours', kind: 'session', percentUsed: 42, windowSeconds: 18000, resetsAt: '2030-01-01T00:00:00Z' },
    { id: 'week', kind: 'weekly', percentRemaining: 30 },
    { label: 'Over', percentUsed: 150, windowSeconds: 0 },
    { kind: 'credits' },
    { label: 'Opus', kind: 'weekly', percentUsed: 90, shareOf: 'week' },
  ]));
  assert.deepEqual(reading.windows, [
    { label: 'Five hours', kind: 'session', ratio: 0.42, windowSeconds: 18000, resetAt: Date.parse('2030-01-01T00:00:00Z'), shareOf: undefined },
    { label: 'week', kind: 'weekly', ratio: 0.7, windowSeconds: undefined, resetAt: undefined, shareOf: undefined },
    { label: 'Over', kind: 'unknown', ratio: 1, windowSeconds: undefined, resetAt: undefined, shareOf: undefined },
    { label: 'Opus', kind: 'weekly', ratio: 0.9, windowSeconds: undefined, resetAt: undefined, shareOf: 'week' },
  ]);
  assert.equal(parseQuota(JSON.stringify({ schemaVersion: 5, providers: [{ state: { status: 'stale', refreshedAt: '2030-01-01T00:00:00Z' }, windows: [] }] })).refreshedAt, Date.parse('2030-01-01T00:00:00Z'));
  assert.equal(parseQuota(JSON.stringify({ schemaVersion: 5, providers: [{ state: { status: 'fresh', refreshedAt: 'not a time' }, windows: [] }] })).refreshedAt, undefined);
  assert.deepEqual({ ...reading, windows: undefined }, { windows: undefined, status: 'fresh', error: undefined, notSetUp: false, refreshedAt: undefined });
  assert.equal(parseQuota(JSON.stringify({ schemaVersion: 6, providers: [{ notSetUp: true, state: { status: 'auth_required', error: 'sign in' } }] })).notSetUp, true);
  assert.throws(() => parseQuota(JSON.stringify({ schemaVersion: 4, providers: [{}] })), /version/);
  assert.throws(() => parseQuota(JSON.stringify({ schemaVersion: 5, providers: [] })), /no provider/);

  // 5H is the five-hour window by its length, whatever its kind; WEEK the weekly one; a share of another window is neither.
  assert.deepEqual(gaugeRatios(reading.windows), { fiveHour: 0.42, weekly: 0.7 });
  const rolling = [{ label: 'Rolling', kind: 'unknown', ratio: 0.2, windowSeconds: 18000 }, { label: 'Session', kind: 'session', ratio: 0.5 }];
  assert.deepEqual(gaugeRatios(rolling), { fiveHour: 0.2, weekly: undefined });
  assert.deepEqual(gaugeRatios([{ label: 'Session', kind: 'session', ratio: 0.5 }, { label: 'Opus', kind: 'weekly', ratio: 0.9, shareOf: 'x' }]), { fiveHour: 0.5, weekly: undefined });

  assert.deepEqual(quotaProvider('anthropic'), { id: 'claude', keyEnv: 'CLAUDE_CODE_OAUTH_TOKEN' });
  assert.equal(quotaProvider('github-copilot'), undefined);
  assert.equal(quotaProvider('toString'), undefined);

  // quota-axi runs with Pi's agent folder, its own home, the key Pi resolved, and none of the caller's sign-ins.
  const root = mkdtempSync(join(process.env.PI_SCRATCHPAD || tmpdir(), 'usage-'));
  const saved = { TMPDIR: process.env.TMPDIR, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, OPENAI_API_KEY: process.env.OPENAI_API_KEY };
  try {
    if (process.platform !== 'win32') process.env.TMPDIR = root;
    const own = join(root, 'node_modules', 'pie-boy', 'state');
    const quota = join(root, 'node_modules', 'quota-axi');
    mkdirSync(own, { recursive: true });
    for (const name of ['usage.ts', 'core.ts']) copyFileSync(new URL('../state/' + name, import.meta.url), join(own, name));
    mkdirSync(join(quota, 'bin'), { recursive: true });
    writeFileSync(join(quota, 'package.json'), JSON.stringify({ name: 'quota-axi', type: 'module', bin: { 'quota-axi': './bin/quota-axi.js' }, exports: { '.': './index.js' } }));
    writeFileSync(join(quota, 'index.js'), 'export {};\n');
    // It reports what it was given in its state's error.
    writeFileSync(join(quota, 'bin', 'quota-axi.js'), `
      if (process.argv.includes('broken')) { process.stderr.write('could not read\\nmore'); process.exit(1); }
      const seen = { args: process.argv.slice(2), home: process.env.HOME, agent: process.env.PI_CODING_AGENT_DIR,
        token: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null, leaked: [process.env.ANTHROPIC_API_KEY, process.env.OPENAI_API_KEY].filter(Boolean) };
      console.log(JSON.stringify({ schemaVersion: 5, providers: [{ state: { status: 'fresh', error: JSON.stringify(seen) }, windows: [] }] }));
    `);
    Object.assign(process.env, { ANTHROPIC_API_KEY: 'caller key', OPENAI_API_KEY: 'caller key' });
    const { readQuota } = await jiti.import(join(own, 'usage.ts'));
    const signal = new AbortController().signal;
    const seen = async (provider, key) => JSON.parse((await readQuota(provider, key, join(root, 'agent'), signal)).reading.error);
    const claude = await seen({ id: 'claude', keyEnv: 'CLAUDE_CODE_OAUTH_TOKEN' }, 'pi token');
    assert.deepEqual(claude.args, ['--provider', 'claude', '--json', '--full', '--no-credential-refresh']);
    assert.equal(claude.agent, join(root, 'agent'));
    if (process.platform === 'win32') {
      assert.equal(claude.home, join(tmpdir(), 'pie-boy-quota-axi'));
    } else {
      assert.equal(claude.home, join(root, `pie-boy-quota-axi-${process.geteuid()}`));
      const info = lstatSync(claude.home);
      assert.equal(info.uid, process.geteuid());
      assert.equal(info.mode & 0o777, 0o700);
      assert.equal((await seen({ id: 'claude' })).home, claude.home, 'reuse the private cache');
    }
    assert.equal(claude.token, 'pi token');
    assert.deepEqual(claude.leaked, []);
    assert.equal((await seen({ id: 'codex' }, 'pi token')).token, null, 'a provider without keyEnv gets no key');
    assert.deepEqual(await readQuota({ id: 'broken' }, undefined, root, signal), { error: 'quota-axi: could not read' });
    if (process.platform !== 'win32') {
      const refused = async (scenario) => {
        const result = await readQuota({ id: 'claude' }, undefined, root, signal);
        assert.match(result.error, /not a private directory/, scenario);
      };
      chmodSync(claude.home, 0o755);
      await refused('do not reuse a public directory');
      rmSync(claude.home, { recursive: true });
      symlinkSync(root, claude.home);
      await refused('do not follow a link even to a private directory');
    }
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }

  // The feature asks only while STAT is shown, and drops what comes for a provider the session has left.
  const { setupUsage, usageData } = await load('features/usage.ts');
  const handlers = new Map();
  const state = {};
  let shown = false, onShown = () => {}, auth = async () => ({ auth: {} });
  const official = { anthropic: 'https://api.anthropic.com', zai: 'https://api.z.ai/api/coding/paas/v4' };
  let providerUrl;
  const ctx = { mode: 'tui', hasUI: true, model: undefined, modelRegistry: {
    getProvider: () => ({ baseUrl: providerUrl }),
    getProviderAuth: (provider) => auth(provider),
  } };
  const start = () => setupUsage({ on: (name, fn) => handlers.set(name, fn) }, {
    state, context: () => ctx, shows: (id) => shown && (id === 'vitals' || id === 'usage'), onShownChange: (fn) => { onShown = fn; },
    changed: (data) => { data.version++; },
  });
  start();
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  const select = (provider, id, baseUrl = official[provider], configured = official[provider]) => {
    providerUrl = configured;
    ctx.model = provider ? { provider, id, baseUrl } : undefined;
    handlers.get('model_select')({}, ctx);
  };
  try {
    let asked = 0;
    auth = async () => { asked++; return { auth: {} }; };
    select('anthropic', 'claude-a');
    await settled();
    assert.equal(asked, 0, 'nothing is read while STAT is not shown');
    assert.equal(usageData(state).error, undefined);

    shown = true;
    onShown();
    await settled();
    assert.equal(usageData(state).error, 'anthropic: not signed in to Pi');
    assert.equal(usageData(state).at, undefined, 'an error without a fetch time shows no time');
    assert.equal(asked, 1);
    // Another model of the provider keeps its reading; another provider is read again.
    select('anthropic', 'claude-b');
    await settled();
    assert.equal(usageData(state).model, 'anthropic/claude-b');
    assert.equal(asked, 1);
    assert.equal(usageData(state).error, 'anthropic: not signed in to Pi');
    // A model override and a provider override can disagree. Neither may authorize the other.
    const gateway = 'https://gateway.invalid';
    for (const [modelUrl, providerBase] of [
      [gateway, official.anthropic], [official.anthropic, gateway], [gateway, gateway],
      ['https://api.anthropic.com.invalid', official.anthropic], ['', official.anthropic],
      ['http://api.anthropic.com', official.anthropic],
    ]) {
      select('anthropic', 'claude-b', modelUrl, providerBase);
      await settled();
      assert.equal(usageData(state).error, 'anthropic: allowance not supported', modelUrl);
      assert.equal(asked, 1, 'no credential lookup for ' + JSON.stringify([modelUrl, providerBase]));
    }
    select('anthropic', 'claude-b', official.anthropic + '/');
    await settled();
    assert.equal(asked, 2, 'returning to the official endpoint reads the account again');
    assert.equal(usageData(state).error, 'anthropic: not signed in to Pi');
    select('local', 'llama');
    await settled();
    assert.equal(usageData(state).error, 'local: allowance not supported');
    select(undefined);
    await settled();
    assert.equal(usageData(state).error, 'no model selected');

    // A sign-in that fails is told.
    auth = async () => { throw new Error('token expired'); };
    select('zai', 'glm');
    await settled();
    assert.equal(usageData(state).error, 'Pi sign-in: token expired');

    // Switching twice while the first lookup is pending must read the final provider.
    const lookups = [];
    let rejectFirst;
    auth = (provider) => {
      lookups.push(provider);
      if (provider === 'anthropic') return new Promise((_, reject) => { rejectFirst = reject; });
      return { auth: {} };
    };
    select('anthropic', 'claude-a');
    select('local', 'llama');
    select('zai', 'glm');
    rejectFirst(new Error('left provider'));
    await settled();
    assert.deepEqual(lookups, ['anthropic', 'zai']);
    assert.equal(usageData(state).error, 'zai: not signed in to Pi');

    // Same provider and model ID, but the gateway must not receive an old reading or trigger auth.
    let finishAuth;
    let requests = 0;
    auth = () => {
      requests++;
      return new Promise(resolve => { finishAuth = resolve; });
    };
    select('anthropic', 'claude-a');
    select('anthropic', 'claude-a', gateway);
    finishAuth({ auth: { get apiKey() { assert.fail('do not use credentials after switching to a gateway'); } } });
    await settled();
    assert.equal(requests, 1);
    assert.equal(usageData(state).error, 'anthropic: allowance not supported');

    // The session moves to another provider while Pi looks up the sign-in: what comes is dropped.
    let give;
    auth = () => new Promise((resolve) => { give = resolve; });
    select('anthropic', 'claude-a');
    await settled();
    assert.equal(usageData(state).error, undefined);
    ctx.model = { provider: 'local', id: 'llama' };
    give({ auth: {} });
    await settled();
    assert.equal(usageData(state).error, undefined, 'no reading for a provider left');
  } finally {
    handlers.get('session_shutdown')();
  }
  // Use Pi's actual provider and model URLs, but stop before any credential is read.
  const cwd = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'usage-models-'));
  try {
    start();
    const { ModelRegistry } = await loadPi('pi-coding-agent/dist/core/model-registry.js');
    const registry = async modelsPath => new ModelRegistry(await api.ModelRuntime.create({
      modelsPath, authPath: join(cwd, 'auth.json'), modelsStorePath: join(cwd, 'catalog'),
      allowModelNetwork: false,
    }));
    const builtins = await registry(null);
    const lookups = [];
    ctx.modelRegistry = builtins;
    builtins.getProviderAuth = async id => { lookups.push(id); };
    const selectModel = async model => {
      ctx.model = model;
      handlers.get('model_select')({}, ctx);
      await settled();
    };
    for (const id of ['openai-codex', 'kimi-coding', 'zai', 'opencode-go', 'xai', 'minimax', 'deepseek', 'openrouter', 'anthropic']) {
      const model = builtins.getAll().find(item => item.provider === id);
      assert.ok(model, id);
      await selectModel(model);
      assert.equal(lookups.at(-1), id, 'official endpoint: ' + id);
    }
    const modelsPath = join(cwd, 'models.json');
    writeFileSync(modelsPath, JSON.stringify({ providers: { anthropic: { baseUrl: 'https://gateway.invalid' } } }));
    const gateway = await registry(modelsPath);
    ctx.modelRegistry = gateway;
    gateway.getProviderAuth = async id => { lookups.push(id); };
    const overridden = gateway.find('anthropic', ctx.model.id);
    assert.equal(overridden.baseUrl, 'https://gateway.invalid');
    const before = lookups.length;
    await selectModel(overridden);
    assert.equal(lookups.length, before, 'a provider override must not trigger a credential lookup');
    ctx.modelRegistry = builtins;
    await selectModel({ ...overridden, baseUrl: undefined });
    assert.equal(lookups.length, before, 'a missing endpoint is not proof of an official destination');
    assert.equal(usageData(state).error, 'anthropic: allowance not supported');
  } finally {
    handlers.get('session_shutdown')();
    rmSync(cwd, { recursive: true, force: true });
  }
  console.log('usage assertions passed');
}

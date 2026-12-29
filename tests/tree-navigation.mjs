// Let Pi dispatch TREE's command and move a real session, without calling a model.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { api, assistant, harness, load, plain, renderLayoutFrame, theme, themes, tui, user } from './support.mjs';

export default async function treeNavigation() {
  const { setupTree } = await load('features/tree.ts');
  await load('panels/tree.ts');
  const { PANELS } = await load('panels/registry.ts');
  const { state, panelEnv } = await harness();
  const dir = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'tree-'));
  const previous = tui.getKeybindings();
  let session, context;
  try {
    themes.setThemeInstance(theme);
    tui.setKeybindings(new tui.KeybindingsManager({ ...tui.TUI_KEYBINDINGS, 'app.tree.editLabel': { defaultKeys: 'l' } }));
    const history = api.SessionManager.inMemory(dir);
    history.appendMessage(user('Start'));
    const fork = history.appendMessage(assistant('Choose a route'));
    const north = history.appendMessage(user('NORTH'));
    history.branch(fork);
    const south = history.appendMessage(user('SOUTH'));
    history.appendMessage(assistant('Arrived'));

    const settingsManager = api.SettingsManager.inMemory({ treeFilterMode: 'all' });
    const modelRuntime = await api.ModelRuntime.create({
      authPath: join(dir, 'auth.json'), modelsPath: null, modelsStorePath: join(dir, 'catalog'), refreshOnCreate: false,
    });
    const resourceLoader = new api.DefaultResourceLoader({
      cwd: dir, agentDir: dir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
      agentsFilesOverride: () => ({ agentsFiles: [] }),
      extensionFactories: [pi => {
        pi.on('session_start', (_, ctx) => { context = ctx; });
        setupTree(pi, { state, context: () => context, shows: () => true, requestRender() {} });
      }],
    });
    await resourceLoader.reload();
    ({ session } = await api.createAgentSession({
      cwd: dir, agentDir: dir, settingsManager, modelRuntime, resourceLoader, sessionManager: history,
    }));
    const errors = [], notices = [], moves = [];
    let choice, editorText, prompts = 0;
    await session.bindExtensions({
      onError: e => errors.push(e.error),
      uiContext: {
        notify: text => notices.push(text),
        select: async (_title, choices) => {
          prompts++;
          if (choice !== undefined) assert.ok(choices.includes(choice), choice);
          return choice;
        },
      },
      commandContextActions: {
        async navigateTree(id, options) {
          moves.push({ id, ...options });
          const result = await session.navigateTree(id, options);
          editorText = result.editorText;
          return result;
        },
      },
    });

    const view = PANELS.get('tree')({ ...panelEnv, tui: () => undefined, focusPanel() {} });
    const draw = () => renderLayoutFrame(view.component, 100, 20, () => {}).lines.map(plain);
    // The extension API returns void. Wait for the actual command rather than sleeping.
    let pending;
    const send = session.sendUserMessage.bind(session);
    session.sendUserMessage = (...args) => pending = send(...args);
    async function activate() {
      pending = undefined;
      view.list.activate();
      assert.ok(pending, 'GO TO must send the registered command to Pi');
      await pending;
      assert.deepEqual(errors, []);
    }

    draw(); // Pi supplies the viewport height on the first frame.
    const rows = draw();
    const target = rows.findIndex(line => line.includes('NORTH'));
    assert.ok(target >= 0, rows.join('\n'));
    view.list.move(target - rows.findIndex(line => line.includes('▌')));
    assert.match(draw().find(line => line.includes('▌')) ?? '', /NORTH/);
    const original = history.getLeafId();
    Object.defineProperty(session, 'isIdle', { configurable: true, value: false });
    await activate();
    delete session.isIdle;
    assert.equal(prompts, 0, 'a busy agent prevents even the summary prompt');
    assert.match(notices.at(-1) ?? '', /Wait for the agent/);
    assert.equal(history.getLeafId(), original);
    assert.deepEqual(moves, []);

    choice = undefined; // Dismiss the summary prompt.
    await activate();
    assert.equal(prompts, 1, 'Pi asked whether to summarize');
    assert.deepEqual(moves, [], 'cancelling leaves the current branch intact');
    assert.equal(history.getLeafId(), original);

    choice = 'No summary';
    await activate();
    assert.equal(moves.length, 1);
    assert.equal(moves[0].id, north);
    assert.equal(moves[0].summarize, false);
    assert.equal(history.getLeafId(), fork, 'Pi stops before the selected user message');
    assert.equal(editorText, 'NORTH', 'the parent alone cannot distinguish the two branches');
    assert.match(draw().find(line => line.includes('NORTH')) ?? '', /HERE/);

    view.list.key('l');
    view.list.key('x');
    state.agentRunning = true;
    view.list.key('\r');
    assert.equal(history.getLabel(north), undefined, 'the agent started while the label field was open');
    assert.match(notices.at(-1) ?? '', /before changing a label/);
    state.agentRunning = false;

    view.list.key('l');
    for (const key of 'route') view.list.key(key);
    view.list.key('\r');
    assert.equal(history.getLabel(north), 'route');
    assert.equal(history.getLabel(south), undefined);
    assert.match(draw().find(line => line.includes('NORTH')) ?? '', /#route/);
  } finally {
    tui.setKeybindings(previous);
    session?.dispose();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

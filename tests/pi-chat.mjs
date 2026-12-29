// The images of a tool result, in the chat as Pi itself builds it: InteractiveMode makes
// the transcript's document and fills the chat from the session. The tabs' guard
// (shell/tool-images.ts) has to find the tool block there and take its image away.
// Isolated: an empty agent directory, in-memory settings and session, no network, a
// terminal that is never started.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Image } from 'imagescript';
import { api, assistant, load, loadPi, plain, theme, themes, tui, user } from './support.mjs';

const kitty = '\x1b_G';

export default async function piChat() {
  const { toolImageGuard } = await load('shell/tool-images.ts');
  const { createChatViewport } = await loadPi('pi-coding-agent/dist/modes/interactive/chat-viewport.js');
  const dir = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'pi-chat-'));
  const { fetch, WebSocket } = globalThis;
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  const capabilities = tui.getCapabilities();
  const keybindings = tui.getKeybindings();
  let mode, session;
  try {
    globalThis.fetch = () => { throw Error('offline test'); };
    globalThis.WebSocket = undefined;
    process.env.PI_CODING_AGENT_DIR = dir;
    themes.setThemeInstance(theme);
    const png = Buffer.from(await new Image(8, 4).fill(0x336699ff).encodePNG()).toString('base64');
    const sessionManager = api.SessionManager.inMemory(dir);
    sessionManager.appendMessage(user('Show the picture'));
    sessionManager.appendMessage(assistant('Reading it', {
      content: [{ type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'picture.png' } }], stopReason: 'toolUse',
    }));
    sessionManager.appendMessage({ role: 'toolResult', toolCallId: 'call-1', toolName: 'read', isError: false, timestamp: 3,
      content: [{ type: 'text', text: 'Read picture.png' }, { type: 'image', data: png, mimeType: 'image/png' }] });
    // Pi's own setting makes it draw images as Kitty does.
    const settingsManager = api.SettingsManager.inMemory({ terminal: { images: 'kitty' } });
    const modelRuntime = await api.ModelRuntime.create({
      authPath: join(dir, 'auth.json'), modelsPath: null, modelsStorePath: join(dir, 'catalog'), refreshOnCreate: false,
    });
    const resourceLoader = new api.DefaultResourceLoader({
      cwd: dir, agentDir: dir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
      agentsFilesOverride: () => ({ agentsFiles: [] }),
    });
    await resourceLoader.reload();
    ({ session } = await api.createAgentSession({ cwd: dir, agentDir: dir, settingsManager, modelRuntime, resourceLoader, sessionManager }));
    const terminal = { columns: 80, rows: 24, write() {}, start() {}, stop() {}, hideCursor() {}, showCursor() {} };
    mode = new api.InteractiveMode({ session, setBeforeSessionInvalidate() {}, setRebindSession() {} }, { tuiMode: 'fullscreen', terminal });
    // The transcript as InteractiveMode.init makes it, over the document Pi built.
    const { transcript } = createChatViewport({
      document: mode.documentContainer, pendingMessages: mode.pendingMessagesContainer, status: mode.statusContainer,
      widgetsAbove: mode.widgetContainerAbove, editor: mode.editorContainer, widgetsBelow: mode.widgetContainerBelow,
      footer: mode.footerContainer,
    });
    // Pi puts the session's messages in its chat, with the tool result's image.
    mode.renderInitialMessages();
    const drawn = () => mode.documentContainer.render(80).join('\n');
    const before = drawn();
    assert.ok(plain(before).includes('read picture.png'), 'Pi drew the tool call');
    assert.ok(before.includes(kitty), 'Pi drew the image of the tool result');

    // A frame with the tabs shown: the image is gone, the call stays.
    const guard = toolImageGuard(() => true, () => transcript, () => true);
    guard.render(80);
    const after = drawn();
    assert.ok(plain(after).includes('read picture.png'), 'the tool call is still drawn');
    assert.ok(!after.includes(kitty), "the image of the tool result in Pi's chat is hidden");
  } finally {
    mode?.footerDataProvider?.dispose();
    session?.dispose?.();
    globalThis.fetch = fetch;
    globalThis.WebSocket = WebSocket;
    if (agentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = agentDir;
    tui.setKeybindings(keybindings);
    tui.setCapabilityOverrides({});
    tui.setCapabilities(capabilities);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

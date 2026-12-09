// The git panels say where they stop: HISTORY when older commits are left out, the diff
// when an untracked file was not read.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load, plain, renderLayoutFrame, theme } from './support.mjs';

export default async function () {
  const { readGit, LOG_COMMITS, MAX_UNTRACKED } = await load('state/git.ts');
  const { setupGit, gitData } = await load('features/git.ts');
  await load('panels/git.ts');
  const { PANELS } = await load('panels/registry.ts');
  const root = mkdtempSync(join(process.env.PI_SCRATCHPAD || process.env.TEMP || '/tmp', 'git-limits-'));
  // Only this repository: none of the caller's GIT_DIR and the like.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_')));
  const run = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe', env });
  const pi = { exec: (command, args) => new Promise((resolve) => execFile(command, args, { cwd: root, env, maxBuffer: 64 << 20 },
    (error, stdout, stderr) => resolve({ stdout, stderr, code: error ? 1 : 0, killed: false }))) };
  const read = (previous) => readGit(pi, root, new AbortController().signal, previous);
  /** A git panel drawn for `snapshot`, with `pick` picked: its title and text. */
  const panel = (id, snapshot, pick) => {
    const state = {};
    setupGit({ on() {} }, { state, shows: () => false, onShownChange() {}, changed() {}, context: () => undefined });
    Object.assign(gitData(state), { git: snapshot, gitPick: pick });
    const built = PANELS.get(id)({ state, theme: () => theme, focused: () => false });
    return { title: built.title(), text: renderLayoutFrame(built.component, 100, 12, () => {}).lines.map(plain).join('\n') };
  };
  try {
    run('init', '-q');
    for (const [key, value] of [['user.email', 'test@example.com'], ['user.name', 'test'], ['commit.gpgsign', 'false']]) run('config', key, value);
    for (let i = 0; i < LOG_COMMITS; i++) run('commit', '-q', '--allow-empty', '-m', `commit ${i}`);
    let snapshot = await read();
    assert.deepEqual([snapshot.log.length, snapshot.logCut], [LOG_COMMITS, false]);
    assert.equal(panel('gitlog', snapshot).title, 'HISTORY');
    run('commit', '-q', '--allow-empty', '-m', 'newest');
    snapshot = await read();
    assert.deepEqual([snapshot.log.length, snapshot.logCut], [LOG_COMMITS, true]);
    assert.match(snapshot.log[0], /newest/);
    assert.equal(panel('gitlog', snapshot).title, `HISTORY  last ${LOG_COMMITS} commits`);
    assert.equal((await read(snapshot)).logCut, true, 'a history kept from the last read keeps its mark');

    for (let i = 0; i < MAX_UNTRACKED; i++) writeFileSync(join(root, `u${String(i).padStart(3, '0')}.txt`), 'x\n');
    assert.doesNotMatch(panel('gitdiff', await read(), undefined).text, /not read/, 'all read');
    writeFileSync(join(root, 'u100.txt'), 'x\n');
    snapshot = await read();
    assert.match(panel('gitdiff', snapshot, 'u000.txt').text, /untracked file\n.* 1 x/);
    assert.match(panel('gitdiff', snapshot, 'u100.txt').text, new RegExp(`not read: only the first ${MAX_UNTRACKED} untracked paths are`));
    assert.match(panel('gitdiff', snapshot, undefined).text, new RegExp(`1 untracked path not read: only the first ${MAX_UNTRACKED} are`));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log('git limit assertions passed');
}

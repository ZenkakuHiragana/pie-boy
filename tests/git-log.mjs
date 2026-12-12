// git's history is counted by commits, not lines: a merge's graph lines are not commits.
// Reading more history once its end is on screen adds LOG_PAGE commits once, however
// often it is asked for before that read is done.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { load } from './support.mjs';

export default async function () {
  const { readGit, LOG_PAGE } = await load('state/git.ts');
  const { setupGit, gitData, moreLog } = await load('features/git.ts');
  const root = mkdtempSync(join(process.env.PI_SCRATCHPAD || process.env.TEMP || '/tmp', 'git-log-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_')));
  const run = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe', env });
  const pi = { on() {}, exec: (command, args) => new Promise((resolve) => execFile(command, args, { cwd: root, env, maxBuffer: 64 << 20 },
    (error, stdout, stderr) => resolve({ stdout, stderr, code: error ? 1 : 0, killed: false }))) };
  const commits = (log) => log.filter((line) => line.includes('*')).length;
  const events = new Map();
  try {
    run('init', '-q', '-b', 'main');
    for (const [key, value] of [['user.email', 'test@example.com'], ['user.name', 'test'], ['commit.gpgsign', 'false']]) run('config', key, value);
    run('commit', '-q', '--allow-empty', '-m', 'base');
    run('checkout', '-q', '-b', 'side');
    run('commit', '-q', '--allow-empty', '-m', 'on the side');
    run('checkout', '-q', 'main');
    run('commit', '-q', '--allow-empty', '-m', 'on main');
    run('merge', '-q', '--no-ff', '-m', 'merge', 'side');
    // merge, on main, on the side, base: four commits, with graph lines between them.
    const two = await readGit(pi, root, new AbortController().signal, undefined, true, 2);
    assert.equal(commits(two.log), 2, two.log.join(String.fromCharCode(10)));
    assert.equal(two.logMore, true);
    assert.ok(two.log.length > 2, 'a graph line between the commits');
    const all = await readGit(pi, root, new AbortController().signal, undefined, true, 4);
    assert.equal(commits(all.log), 4);
    assert.equal(all.logMore, false);

    // Asked twice for more before the read is done: LOG_PAGE more, once.
    let stream = '';
    for (let i = 0; i < LOG_PAGE + 5; i++) {
      const message = `commit ${i}`;
      stream += `commit refs/heads/main\ncommitter test <test@example.com> ${1_000_000 + i} +0000\ndata ${message.length}\n${message}\n${i === 0 ? 'from refs/heads/main^0\n' : ''}\n`;
    }
    execFileSync('git', ['fast-import', '--quiet'], { cwd: root, env, input: stream });
    const state = {};
    let changed = () => {};
    let onShown = () => {};
    setupGit({ ...pi, on: (name, fn) => events.set(name, fn) }, {
      state, shows: () => true, onShownChange: (fn) => { onShown = fn; },
      changed: (data) => { data.version++; changed(); }, context: () => ({ cwd: root }),
    });
    const next = () => new Promise((resolve) => { changed = resolve; });
    let read = next();
    onShown();
    await read;
    assert.equal(commits(gitData(state).git.log), LOG_PAGE);
    read = next();
    moreLog(state);
    moreLog(state);
    moreLog(state);
    await read;
    for (let i = 0; i < 20 && commits(gitData(state).git.log) === LOG_PAGE; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(gitData(state).logCommits, 2 * LOG_PAGE);
    assert.equal(commits(gitData(state).git.log), LOG_PAGE + 5 + 4);
  } finally {
    events.get('session_shutdown')?.();
    await new Promise((resolve) => setTimeout(resolve, 300));
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
  console.log('git log assertions passed');
}

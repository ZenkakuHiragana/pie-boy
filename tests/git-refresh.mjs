// STATUS reads only the line counts, while shown and after edits.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from './support.mjs';

export default async function () {
  const { setupGit, gitData } = await load('features/git.ts');
  const scratch = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'git-refresh-'));
  // Only these repositories: none of the caller's GIT_DIR and the like.
  const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_')));
  /** A new folder, a repository unless `repository` is false. */
  const folder = (name, repository = true) => {
    const dir = join(scratch, name);
    mkdirSync(dir);
    if (repository) {
      execFileSync('git', ['init', '-q'], { cwd: dir, env: gitEnv });
      for (const [key, value] of [['user.email', 'test@example.com'], ['user.name', 'test'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) execFileSync('git', ['config', key, value], { cwd: dir, env: gitEnv });
    }
    return dir;
  };
  /** setupGit on `cwd`, with `shown` the panels on screen. */
  const feature = (cwd, afterFirstDiff) => {
    const runs = [];
    const handlers = new Map();
    const pi = {
      on: (name, fn) => handlers.set(name, fn),
      // As Pi's exec: an empty stdin, and an aborted run is killed.
      exec: (command, args, { signal }) => {
        runs.push(args.join(' '));
        const result = new Promise((resolve) => execFile(command, args, { cwd, env: gitEnv, signal }, (error, stdout, stderr) => resolve({ stdout, stderr, code: error ? 1 : 0, killed: Boolean(signal?.aborted) })).stdin.end());
        if (!afterFirstDiff || !args.includes('--numstat')) return result;
        const edit = afterFirstDiff;
        afterFirstDiff = undefined;
        return result.then((diff) => { edit(); return diff; });
      },
    };
    const state = {};
    const it = { state, runs, handlers, shown: new Set(), changed: () => {} };
    let onShown = () => {};
    setupGit(pi, {
      state, shows: (id) => it.shown.has(id), onShownChange: (fn) => { onShown = fn; },
      changed: (data) => { data.version++; it.changed(); }, context: () => ({ cwd }),
    });
    /** Resolves at the next change. */
    it.next = () => new Promise((resolve) => { it.changed = resolve; });
    /** Show these panels and wait for the read. */
    it.show = async (...ids) => {
      it.shown = new Set(ids);
      const read = it.next();
      onShown();
      await read;
    };
    return it;
  };
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitEnv, stdio: 'pipe' });
  const idle = () => new Promise((resolve) => setTimeout(resolve, 50));
  try {
    const repo = folder('repo');
    writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n');
    writeFileSync(join(repo, 'old name.txt'), 'kept\n');
    writeFileSync(join(repo, 'image.bin'), Buffer.from([0, 1, 2]));
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base');

    // STATUS alone: the line counts, nothing else; a binary file adds no lines.
    const status = feature(repo);
    writeFileSync(join(repo, 'a.txt'), 'one\n2\nthree\n');
    writeFileSync(join(repo, 'image.bin'), Buffer.from([0, 9, 9, 9]));
    await status.show('vitals');
    assert.deepEqual(gitData(status.state).lines, { added: 2, removed: 1 });
    assert.ok(status.runs.every((args) => !/ status | log /.test(args)), 'STATUS reads no file list and no history');

    // A tool that may edit files reads again; one that does not, does not.
    let before = status.runs.length;
    status.handlers.get('tool_execution_end')({ toolName: 'read' });
    await idle();
    assert.equal(status.runs.length, before);
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    let read = status.next();
    status.handlers.get('tool_execution_end')({ toolName: 'edit' });
    await read;
    assert.deepEqual(gitData(status.state).lines, { added: 0, removed: 1 });

    // Nothing on screen: nothing is read. After shutdown: nothing read is kept.
    status.shown = new Set();
    before = status.runs.length;
    status.handlers.get('agent_end')();
    await idle();
    assert.equal(status.runs.length, before, 'nothing shown, nothing read');
    status.shown = new Set(['vitals']);
    status.handlers.get('session_shutdown')();
    writeFileSync(join(repo, 'a.txt'), 'one\ntwo\nthree\n');
    status.handlers.get('agent_end')();
    await idle();
    assert.deepEqual(gitData(status.state).lines, { added: 0, removed: 1 }, 'nothing kept after shutdown');

    // An edit during a read needs a second diff, not a stale first result.
    const busy = feature(repo, () => {
      writeFileSync(join(repo, 'a.txt'), 'one\ntwo\nthree\nfour\n');
      busy.handlers.get('tool_execution_end')({ toolName: 'write' });
    });
    await busy.show('vitals');
    assert.deepEqual(gitData(busy.state).lines, { added: 2, removed: 0 }, 'include the edit made during the first read');
    busy.handlers.get('session_shutdown')();

    // A rename adds no lines and an untracked file is not counted.
    git(repo, 'checkout', '--', '.');
    git(repo, 'mv', 'old name.txt', 'new name.txt');
    writeFileSync(join(repo, 'untracked.txt'), 'not counted\n');
    const rename = feature(repo);
    await rename.show('vitals');
    assert.deepEqual(gitData(rename.state).lines, { added: 0, removed: 0 });
    rename.handlers.get('session_shutdown')();

    // Before the first commit staged files count against the empty tree.
    const fresh = folder('fresh');
    writeFileSync(join(fresh, 'first.txt'), 'hello\n');
    git(fresh, 'add', '.');
    const first = feature(fresh);
    await first.show('vitals');
    assert.deepEqual(gitData(first.state).lines, { added: 1, removed: 0 });
    first.handlers.get('session_shutdown')();

    const plain = feature(folder('plain', false));
    await plain.show('vitals');
    assert.equal(gitData(plain.state).lines, undefined);
    plain.handlers.get('session_shutdown')();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  console.log('git refresh assertions passed');
}

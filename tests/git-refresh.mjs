// When DATA › GIT and STATUS's DIFF card read git (features/git.ts): STATUS alone reads
// only the line counts, an edit tool or the end of a run reads again, nothing is read
// while neither is shown, and nothing is kept after shutdown; and what is read of renames, paths with
// spaces, a repository without commits and a folder that is not a repository.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from './support.mjs';

export default async function () {
  const { setupGit, gitData, wantDiffs } = await load('features/git.ts');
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
  const feature = (cwd) => {
    const runs = [];
    const handlers = new Map();
    const pi = {
      on: (name, fn) => handlers.set(name, fn),
      // As Pi's exec: an empty stdin, and an aborted run is killed.
      exec: (command, args, { signal }) => {
        runs.push(args.join(' '));
        return new Promise((resolve) => execFile(command, args, { cwd, env: gitEnv, signal }, (error, stdout, stderr) => resolve({ stdout, stderr, code: error ? 1 : 0, killed: Boolean(signal?.aborted) })).stdin.end());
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
    assert.deepEqual(gitData(status.state).git.files, []);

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

    // A rename without changes and a path with spaces: listed with their status, their diffs found by path.
    git(repo, 'mv', 'old name.txt', 'new name.txt');
    const panel = feature(repo);
    await panel.show('gitfiles');
    const files = gitData(panel.state).git.files;
    const renamed = files.find((file) => file.status.startsWith('R'));
    assert.deepEqual([renamed.path, renamed.origGitPath], ['new name.txt', 'old name.txt']);
    assert.deepEqual(files.find((file) => file.path === 'a.txt'), { status: ' M', path: 'a.txt', gitPath: 'a.txt', added: 1, removed: 0 });
    read = panel.next();
    wantDiffs(panel.state, ['new name.txt', 'a.txt']);
    await read;
    const diffs = gitData(panel.state).diffs;
    assert.match(diffs.get('new name.txt').file.lines.join('\n'), /^rename from old name\.txt\nrename to new name\.txt$/m);
    assert.match(diffs.get('a.txt').file.lines.join('\n'), /^\+three$/m);
    panel.handlers.get('session_shutdown')();

    // Before the first commit, a staged file is a diff against the empty tree; there is no history.
    const fresh = folder('fresh');
    writeFileSync(join(fresh, 'first.txt'), 'hello\n');
    git(fresh, 'add', '.');
    const first = feature(fresh);
    await first.show('git');
    assert.deepEqual(gitData(first.state).git.files.map((file) => [file.status, file.added]), [['A ', 1]]);
    assert.equal(gitData(first.state).git.log, undefined);
    read = first.next();
    wantDiffs(first.state, ['first.txt']);
    await read;
    assert.match(gitData(first.state).diffs.get('first.txt').file.lines.join('\n'), /^\+hello$/m);
    first.handlers.get('session_shutdown')();

    // A folder that is not a repository: git's own reason.
    const plain = feature(folder('plain', false));
    await plain.show('git');
    assert.match(gitData(plain.state).git.error, /not a git repository/i);
    plain.handlers.get('session_shutdown')();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  console.log('git refresh assertions passed');
}

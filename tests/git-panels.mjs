// The git panels show every change: the file list from git status, the diffs of the
// files drawn as they are drawn, a long line in pieces, and more history as it is
// scrolled to its end.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load, plain, renderLayoutFrame, theme } from './support.mjs';

export default async function () {
  const { LOG_PAGE } = await load('state/git.ts');
  const { setupGit, gitData, pickGitFile } = await load('features/git.ts');
  await load('panels/git.ts');
  const { PANELS } = await load('panels/registry.ts');
  const root = mkdtempSync(join(process.env.PI_SCRATCHPAD || process.env.TEMP || '/tmp', 'git-panels-'));
  // Only this repository: none of the caller's GIT_DIR and the like.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_')));
  const run = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe', env });
  let execs = [];
  const pi = {
    on() {},
    exec: (command, args) => {
      execs.push(args.join(' '));
      return new Promise((resolve) => execFile(command, args, { cwd: root, env, maxBuffer: 256 << 20 },
        (error, stdout, stderr) => resolve({ stdout, stderr, code: error ? 1 : 0, killed: false })));
    },
  };
  const state = {};
  let shown = false;
  let changed = () => {};
  let onShown = () => {};
  const events = new Map();
  setupGit({ ...pi, on: (name, fn) => events.set(name, fn) }, {
    state, shows: () => shown, onShownChange: (fn) => { onShown = fn; },
    changed: (data) => { data.version++; changed(); }, context: () => ({ cwd: root }),
  });
  const next = () => new Promise((resolve) => { changed = resolve; });
  /** Open a git page: the feature reads git. */
  const open = async () => {
    shown = true;
    const read = next();
    onShown();
    await read;
  };
  const panel = (id, focused = false) => PANELS.get(id)({ state, theme: () => theme, focused: () => focused });
  const frame = (built, width = 100, height = 12) => {
    renderLayoutFrame(built.component, width, height, () => {});
    return renderLayoutFrame(built.component, width, height, () => {}).lines.map(plain);
  };
  try {
    // Before git is read, the file list says it is scanning, without the cursor of a selected file.
    const scanning = frame(panel('gitfiles', true)).join('\n');
    assert.match(scanning, /-- scanning --/);
    assert.doesNotMatch(scanning, /▌/, 'no cursor on the scanning line');

    run('init', '-q');
    for (const [key, value] of [['user.email', 'test@example.com'], ['user.name', 'test'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) run('config', key, value);
    for (let i = 0; i < 300; i++) writeFileSync(join(root, `f${String(i).padStart(3, '0')}.txt`), 'a\n');
    writeFileSync(join(root, 'long.js'), `${'x'.repeat(5000)}\n`);
    writeFileSync(join(root, 'story.txt'), 'one\ntwo\nthree\nfour\n');
    run('add', '.');
    run('commit', '-q', '-m', 'base');
    // Empty commits on top, in one go.
    let stream = '';
    for (let i = 0; i < LOG_PAGE + 5; i++) {
      const message = `commit ${i}`;
      stream += `commit refs/heads/master\ncommitter test <test@example.com> ${1_000_000 + i} +0000\ndata ${message.length}\n${message}\n${i === 0 ? 'from refs/heads/master^0\n' : ''}\n`;
    }
    execFileSync('git', ['fast-import', '--quiet'], { cwd: root, env, input: stream });
    for (let i = 0; i < 300; i++) writeFileSync(join(root, `f${String(i).padStart(3, '0')}.txt`), 'b\n');
    writeFileSync(join(root, 'long.js'), `${'y'.repeat(5000)}\n`);
    for (let i = 0; i < 150; i++) writeFileSync(join(root, `u${String(i).padStart(3, '0')}.txt`), `new ${i}\n`);

    // A re-read takes the list and the counts, no diff.
    execs = [];
    await open();
    const git = gitData(state).git;
    assert.equal(git.files.length, 451, 'every changed file is listed');
    assert.ok(!execs.some((args) => / diff --no-color /.test(args)), 'no diff is read with the list');
    assert.equal(panel('git').title(), 'GIT  master  ±451');

    // The diff panel reads the diffs of the files it draws, and only those.
    const diff = panel('gitdiff');
    const read = next();
    assert.match(frame(diff).join('\n'), /f000\.txt reading…/);
    await read;
    const diffs = gitData(state).diffs;
    assert.ok(diffs.size > 0 && diffs.size < 10, `read ${diffs.size} diffs`);
    assert.match(frame(diff).join('\n'), /f000\.txt \+1 -1/);
    // An untracked file far down the list: its diff is made from its contents once drawn.
    pickGitFile(state, 'u149.txt');
    const untracked = next();
    frame(diff);
    await untracked;
    assert.match(frame(diff).join('\n'), /untracked file[\s\S]* 1 new 149/);

    // A line of 5000 characters is drawn in pieces; the end of it is reached by scrolling.
    pickGitFile(state, 'long.js');
    const long = next();
    frame(diff, 200, 12);
    await long;
    let rows = frame(diff, 200, 12).join('\n');
    assert.match(rows, /long\.js \+1 -1/);
    diff.scroll.scrollToEnd();
    rows = frame(diff, 200, 12);
    // The last row: the line's last characters, then blank to the scrollbar.
    assert.match(rows.at(-1), /y {2,}[│┃]$/, 'the end of the long line');

    /** Draw the diff panel until `test` holds of its rows (the reads are asynchronous). */
    const settle = async (test, what, width = 100) => {
      for (let i = 0; i < 300; i++) {
        if (test(frame(diff, width).join('\n'))) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.fail(`${what}: ${frame(diff, width).join('\n')}`);
    };
    /** Write a file while git may be reading it: Windows refuses for a moment. */
    const edit = async (file, text) => {
      for (let i = 0; ; i++) {
        try {
          return writeFileSync(join(root, file), text);
        } catch (error) {
          if (i >= 40) throw error;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
    };
    /** Read git again, as after an edit. */
    const reread = async () => {
      const before = gitData(state).git;
      events.get('agent_end')();
      for (let i = 0; i < 300 && gitData(state).git === before; i++) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.notEqual(gitData(state).git, before, 'git was read again');
    };

    // An unchanged file's diff is not read again when git is; a changed one is.
    pickGitFile(state, 'f001.txt');
    await settle((rows) => /f001\.txt \+1 -1/.test(rows), 'f001.txt read');
    execs = [];
    await reread();
    for (let i = 0; i < 5; i++) {
      frame(diff);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(!execs.some((args) => / diff --no-color /.test(args)), 'the diff of an unchanged file is kept');
    await edit('f001.txt', 'c\n');
    await reread();
    await settle((rows) => / c\s/.test(rows), 'the changed file read again');

    // HEAD moves without the index or the file changing (git reset --soft): the diff is read again.
    run('add', 'f003.txt');
    run('commit', '-q', '-m', 'f003 b');
    await edit('f003.txt', 'c\n');
    pickGitFile(state, 'f003.txt');
    await reread();
    await settle((rows) => /1 b[\s\S]*1 c/.test(rows), 'f003.txt against the new commit');
    run('reset', '-q', '--soft', 'HEAD~1');
    await reread();
    await settle((rows) => /1 a[\s\S]*1 c/.test(rows), 'f003.txt against HEAD after it moved');

    // A long diff read again: the parts drawn before stay until the new ones are made.
    const many = (first) => [first, ...Array.from({ length: 4999 }, (_, i) => 'line ' + (i + 1))].join('\n') + '\n';
    await edit('many.txt', many('line 0'));
    await reread();
    pickGitFile(state, 'many.txt');
    await settle((rows) => /many\.txt \+5000/.test(rows) && /line 0/.test(rows), 'many.txt shown');
    await edit('many.txt', many('LINE 0'));
    await reread();
    const during = [];
    for (let i = 0; i < 300 && !during.at(-1)?.includes('LINE 0'); i++) {
      during.push(frame(diff).join('\n'));
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.match(during.at(-1), /LINE 0/);
    assert.ok(during.every((rows) => !/reading…/.test(rows)), 'no "reading…" while the new parts are made');

    // An untracked file's lines: a blank line kept, the last line without its newline too.
    await edit('multi.txt', 'one\n\nthree');
    await reread();
    pickGitFile(state, 'multi.txt');
    await settle((rows) => /multi\.txt \+3/.test(rows), 'multi.txt read');
    const multi = gitData(state).diffs.get('multi.txt').file;
    assert.deepEqual(multi.lines.slice(1), ['untracked file', '@@ -0,0 +1,3 @@', '+one', '+', '+three']);
    assert.equal(multi.added, 3);
    // A pipe is not read: reading it would wait for a writer that never comes.
    if (process.platform !== 'win32') {
      execFileSync('mkfifo', [join(root, 'pipe')]);
      await reread();
      pickGitFile(state, 'pipe');
      await settle((rows) => /untracked special file, not read/.test(rows), 'the pipe');
    }

    // A file whose change is undone: its diff is dropped, and the pick of it too.
    pickGitFile(state, 'f002.txt');
    await settle((rows) => /f002\.txt \+1 -1/.test(rows), 'f002.txt read');
    await edit('f002.txt', 'a\n');
    await reread();
    assert.equal(gitData(state).gitPick, undefined, 'the pick goes with the change');
    assert.equal(gitData(state).diffs.has('f002.txt'), false, 'so does its diff');

    // A renamed file's diff is taken against its old path: a change, not a new file.
    await edit('story.txt', 'one\ntwo\nthree\nFOUR\n');
    run('mv', 'story.txt', 'renamed.txt');
    // An untracked binary file is told as one; a symbolic link shows where it points.
    await edit('bin.dat', Buffer.concat([Buffer.from([0]), Buffer.alloc(100_000, 1)]));
    let linked = true;
    try {
      symlinkSync('f000.txt', join(root, 'link'));
    } catch {
      // Windows without the right to make links.
      linked = false;
    }
    await reread();
    pickGitFile(state, 'renamed.txt');
    await settle((rows) => /renamed\.txt \+1 -1/.test(rows), 'the rename');
    pickGitFile(state, 'bin.dat');
    await settle((rows) => /untracked binary file/.test(rows), 'the binary file');
    if (linked) {
      pickGitFile(state, 'link');
      await settle((rows) => /untracked symbolic link[\s\S]*f000\.txt/.test(rows), 'the link');
    }

    // The history: LOG_PAGE commits, and more once its last line is on screen. A scroll
    // near the top measures the end of the list, which reads nothing.
    const log = panel('gitlog');
    const commits = () => gitData(state).git.log.filter((line) => line.includes('*')).length;
    assert.equal(commits(), LOG_PAGE);
    execs = [];
    frame(log);
    for (let i = 0; i < 3; i++) {
      log.scroll.scrollBy(1);
      frame(log);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(execs.filter((args) => / log /.test(args)), [], 'no more history while its end is not on screen');
    assert.equal(commits(), LOG_PAGE);
    log.scroll.scrollToEnd();
    const more = next();
    frame(log);
    await more;
    assert.equal(gitData(state).git.log.filter((line) => line.includes('*')).length, LOG_PAGE + 6, 'every commit, once scrolled to the end');
    assert.equal(gitData(state).git.logMore, false);
  } finally {
    // Stop the re-reads, and let a git still running end, before its repository goes.
    events.get('session_shutdown')?.();
    await new Promise((resolve) => setTimeout(resolve, 300));
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
  console.log('git panel assertions passed');
}

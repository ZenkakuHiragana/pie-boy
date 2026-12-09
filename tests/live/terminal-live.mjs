// Terminal sessions on the real node-pty (an optional native dependency), on Windows
// and Linux: what pie-boy does to node-pty there (features/node-pty.ts) still finds
// node-pty's fields, and programs start, exit, restart, get killed and take keys
// without leaving processes or handles behind. Not part of tests/run.mjs, which runs
// without native dependencies; run it after changing node-pty or its version:
//   PI_SCRATCHPAD=<dir> node --expose-gc tests/live/terminal-live.mjs
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { load, root } from '../support.mjs';

const windows = process.platform === 'win32';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (condition, what, ms = 15000) => {
  const end = Date.now() + ms;
  while (!condition() && Date.now() < end) await wait(20);
  assert.ok(condition(), what);
};
/** Processes named `name` (sleep), anywhere. */
const processes = (name) => windows
  ? Number(execSync(`powershell -NoProfile -Command "(Get-Process ${name} -ErrorAction SilentlyContinue | Measure-Object).Count"`).toString().trim())
  : Number(execSync(`ps -e -o comm= | grep -cx ${name} || true`).toString().trim());
/** Pseudo consoles this process keeps (Windows); 0 elsewhere. */
const consoles = () => windows
  ? Number(execSync(`powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${process.pid} and (Name=''conhost.exe'' or Name=''OpenConsole.exe'')' | Measure-Object).Count"`).toString().trim())
  : 0;
/** Handles that keep this process alive (sockets, pipes, worker threads). */
const handles = () => process.getActiveResourcesInfo().filter((kind) => kind !== 'Timeout' && kind !== 'Immediate').length;

const { TerminalSession } = await load('state/terminal.ts');
const { loadPty } = await load('features/node-pty.ts');
const spawn = await loadPty();
const shell = windows ? { command: 'cmd', quick: ['/d', '/c', 'echo hi'] } : { command: 'bash', quick: ['-c', 'echo hi'] };
const bash = windows ? 'C:/Program Files/Git/usr/bin/bash.exe' : 'bash';
const session = (command, args) => new TerminalSession({ command, args, theme: 'native' }, loadPty, () => root, () => {});

// What pie-boy adds to node-pty on Windows finds node-pty's fields (a version that moved them would leak).
{
  const pty = spawn(shell.command, shell.quick, { name: 'xterm-256color', cols: 80, rows: 10, cwd: root, env: process.env });
  assert.equal(typeof pty.release, windows ? 'function' : 'undefined', 'release on Windows only');
  await new Promise((resolve) => pty.onExit(resolve));
  pty.release?.();
}

// A program that exits on its own, restarted again and again, leaves nothing behind.
{
  const s = session(shell.command, shell.quick);
  s.resize(80, 10);
  await until(() => s.status.kind === 'exited', 'the first run exits');
  await wait(1500);
  const before = { consoles: consoles(), handles: handles() };
  for (let i = 0; i < 20; i++) {
    s.input('\r');
    await until(() => s.status.kind === 'exited', 'run ' + i + ' exits');
  }
  await wait(3000);
  const after = { consoles: consoles(), handles: handles() };
  assert.ok(after.consoles <= before.consoles, 'pseudo consoles ' + JSON.stringify([before, after]));
  assert.ok(after.handles <= before.handles + 2, 'handles ' + JSON.stringify([before, after]));
  s.dispose();
}

// Killed while running, right after starting, and while a command runs: no process stays.
{
  const sleeping = processes('sleep');
  for (let i = 0; i < 3; i++) {
    const s = session(bash, ['--norc', '-c', 'sleep 300']);
    s.resize(80, 10);
    await wait(5);
    s.dispose();
  }
  const s = session(bash, ['--norc']);
  s.resize(80, 10);
  await wait(1500);
  s.input('sleep 300'); s.input('\r');
  await until(() => processes('sleep') > sleeping, 'sleep runs');
  s.dispose();
  await until(() => processes('sleep') === sleeping, 'no sleep stays after the kills', 10000);
  assert.equal(consoles(), 0, 'no pseudo console stays');
}

// Ctrl+C stops the command; keys right after an exit go nowhere, without an error.
{
  const sleeping = processes('sleep');
  const s = session(bash, ['--norc']);
  s.resize(80, 10);
  await wait(1500);
  s.input('sleep 300'); s.input('\r');
  await until(() => processes('sleep') > sleeping, 'sleep runs');
  s.input('\x1b[99;5u');
  await until(() => processes('sleep') === sleeping, 'Ctrl+C stops sleep');
  s.input('exit'); s.input('\r');
  for (let i = 0; i < 100; i++) { await wait(5); s.input('x'); }
  await until(() => s.status.kind === 'exited', 'bash exits');
  s.dispose();
}

// The program writes and exits while node-pty is paused (flow control); keys written meanwhile fail nowhere.
{
  const pty = spawn(bash, ['--norc', '-c', 'head -c 2000000 /dev/zero | tr "\\0" x; exit 3'], { name: 'xterm-256color', cols: 80, rows: 10, cwd: root, env: process.env });
  let exited;
  pty.onExit((event) => { exited = event; });
  pty.onData(() => {});
  pty.pause();
  for (let i = 0; i < 30; i++) { await wait(20); pty.write('k'); }
  pty.resume();
  await until(() => exited !== undefined, 'the program exits');
  pty.release?.();
}

// A restart draws on a fresh screen.
{
  const s = session(bash, ['--norc']);
  s.resize(80, 10);
  await wait(1500);
  s.input('echo first-run'); s.input('\r');
  await wait(500);
  s.input('exit'); s.input('\r');
  await until(() => s.status.kind === 'exited', 'exits');
  s.input('\r');
  await until(() => s.status.kind === 'running', 'restarts');
  await wait(1000);
  const screen = [0, 1, 2, 3].map((y) => s.term.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n');
  assert.ok(!screen.includes('first-run'), screen);
  s.dispose();
}

console.log('terminal live assertions passed (' + process.platform + ')');
process.exit(0);

// Terminal sessions on the real node-pty (an optional native dependency), on Windows
// and Linux: what pie-boy does to node-pty there (features/node-pty.ts) still finds
// node-pty's fields, programs start, exit, restart, get killed and take keys without
// leaving processes or handles behind, and mouse reports, keys, pastes and focus
// reports reach them as a terminal sends them. Not part of
// tests/run.mjs, which runs without native dependencies; run it after changing
// node-pty or its version:
//   PI_SCRATCHPAD=<dir> node tests/live/terminal-live.mjs
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load, root } from '../support.mjs';

const windows = process.platform === 'win32';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Wait for condition; `what` says what failed, a function giving it after the wait. */
const until = async (condition, what, ms = 15000) => {
  const end = Date.now() + ms;
  while (!condition() && Date.now() < end) await wait(20);
  assert.ok(condition(), typeof what === 'function' ? what() : what);
};
/** A number of seconds no other sleep on the machine is likely to use, so that the test counts its own sleeps only. */
const unique = () => 300000 + Math.floor(Math.random() * 600000);
/** Running `sleep <seconds>` processes. */
const sleeping = (seconds) => windows
  ? Number(execSync(`powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter 'Name=''sleep.exe''' | Where-Object { $_.CommandLine -match ' ${seconds}$' } | Measure-Object).Count"`).toString().trim())
  : Number(execSync(`ps -e -o args= | grep -cx 'sleep ${seconds}' || true`).toString().trim());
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
  const early = unique();
  for (let i = 0; i < 3; i++) {
    const s = session(bash, ['--norc', '-c', 'sleep ' + early]);
    s.resize(80, 10);
    await wait(5);
    s.dispose();
  }
  const seconds = unique();
  const s = session(bash, ['--norc']);
  s.resize(80, 10);
  await wait(1500);
  s.input('sleep ' + seconds); s.input('\r');
  await until(() => sleeping(seconds) === 1, 'sleep runs');
  s.dispose();
  await until(() => sleeping(seconds) === 0, 'no sleep stays after a kill while it runs', 10000);
  await wait(1000);
  assert.equal(sleeping(early), 0, 'no sleep stays after a kill right after starting');
  assert.equal(consoles(), 0, 'no pseudo console stays');
}

// Ctrl+C stops the command; keys right after an exit go nowhere, without an error.
{
  const seconds = unique();
  const s = session(bash, ['--norc']);
  s.resize(80, 10);
  await wait(1500);
  s.input('sleep ' + seconds); s.input('\r');
  await until(() => sleeping(seconds) === 1, 'sleep runs');
  s.input('\x1b[99;5u');
  await until(() => sleeping(seconds) === 0, 'Ctrl+C stops sleep');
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

// Mouse reports reach the program as the bytes it asked for: SGR, and the legacy form,
// whose reports past column 95 are bytes that are not UTF-8 text (on Windows, where
// ConPTY passes only UTF-8 text, they are not sent).
{
  assert.ok(process.env.PI_SCRATCHPAD, 'PI_SCRATCHPAD is required');
  const program = join(mkdtempSync(join(process.env.PI_SCRATCHPAD, 'terminal-live-')), 'mouse.js');
  writeFileSync(program, [
    "process.stdout.write((process.argv[2] === 'sgr' ? '\\x1b[?1000h\\x1b[?1006h' : '\\x1b[?1000h') + 'READY\\r\\n');",
    'process.stdin.setRawMode(true);',
    "process.stdin.on('data', (data) => process.stdout.write('IN:' + data.toString('hex') + '\\r\\n'));",
  ].join('\n'));
  const received = (s) => Array.from({ length: 10 }, (_, y) => s.term.buffer.active.getLine(y)?.translateToString(true) ?? '').filter((line) => line.startsWith('IN:')).map((line) => line.slice(3)).join('');
  const hex = (...reports) => reports.map((report) => Buffer.from(report, 'latin1').toString('hex')).join('');
  const click = (s, col) => s.mouse({ action: 'click', col, row: 0, shift: false, alt: false, ctrl: false });
  const sgr = session(process.execPath, [program, 'sgr']);
  sgr.resize(200, 10);
  await until(() => sgr.term.modes.mouseTrackingMode !== 'none', 'the program asks for the mouse');
  click(sgr, 2); click(sgr, 120);
  const sgrReports = hex('\x1b[<0;3;1M', '\x1b[<0;3;1m', '\x1b[<0;121;1M', '\x1b[<0;121;1m');
  await until(() => received(sgr) === sgrReports, () => 'SGR reports reach the program: ' + received(sgr));
  sgr.dispose();
  const legacy = session(process.execPath, [program, 'legacy']);
  legacy.resize(200, 10);
  await until(() => legacy.term.modes.mouseTrackingMode !== 'none', 'the program asks for the mouse');
  click(legacy, 50); click(legacy, 99); click(legacy, 51);
  const at = (col) => ['\x1b[M ', '\x1b[M#'].map((start) => start + String.fromCharCode(col + 1 + 32) + '!');
  const legacyReports = hex(...at(50), ...(windows ? [] : at(99)), ...at(51));
  await until(() => received(legacy) === legacyReports, () => 'legacy reports reach the program: ' + received(legacy));
  await wait(500);
  assert.equal(received(legacy), legacyReports, 'and nothing else');
  legacy.dispose();
}

// Keys, a paste and focus reports reach the program as a terminal sends them: the
// same bytes on Windows, where they go through ConPTY's console host in
// win32-input-mode, as on Linux.
{
  const program = join(mkdtempSync(join(process.env.PI_SCRATCHPAD, 'terminal-live-')), 'keys.js');
  writeFileSync(program, [
    "process.stdout.write('\\x1b[?2004h\\x1b[?1004hREADY\\r\\n');",
    'process.stdin.setRawMode(true);',
    "process.stdin.on('data', (data) => process.stdout.write('IN:' + data.toString('hex') + '\\r\\n'));",
  ].join('\n'));
  const s = session(process.execPath, [program]);
  s.resize(200, 40);
  const lines = () => Array.from({ length: 40 }, (_, y) => s.term.buffer.active.getLine(y)?.translateToString(true) ?? '');
  const received = () => lines().filter((line) => line.startsWith('IN:')).map((line) => line.slice(3)).join('');
  const hex = (bytes) => Buffer.from(bytes, 'latin1').toString('hex');
  await until(() => lines().some((line) => line.includes('READY')) && s.term.modes.bracketedPasteMode && s.term.modes.sendFocusMode, 'the program asks for bracketed paste and focus reports');
  assert.equal(s.keyModes().win32InputMode, windows, 'the console host asks for win32-input-mode; nothing does on Linux');
  // Where the panel stood when the program asked (on Linux the panel tells it; on Windows the console host may not).
  await wait(1000);
  const before = received();
  let expected = before;
  const reaches = async (what, act, bytes) => {
    act();
    expected += hex(bytes);
    await until(() => received() === expected, () => what + ' reaches the program as ' + JSON.stringify(bytes) + ': ' + received().slice(before.length));
  };
  for (const [input, bytes] of [
    ['x', 'x'], ['\r', '\r'], ['\x1b', '\x1b'], ['\x1b[A', '\x1b[A'], ['\x1b[99;5u', '\x03'], ['\x1b[97;7u', '\x1b\x01'],
    ['\x1b[200~a\r\nb\nc\x1b[201~', '\x1b[200~a\rb\rc\x1b[201~'],
  ]) await reaches(JSON.stringify(input), () => s.input(input), bytes);
  await reaches('the panel gaining the keys', () => s.focus(true), '\x1b[I');
  await reaches('the panel losing the keys', () => s.focus(false), '\x1b[O');
  await wait(500);
  assert.equal(received(), expected, 'and nothing else');
  s.dispose();
}

console.log('terminal live assertions passed (' + process.platform + ')');
process.exit(0);

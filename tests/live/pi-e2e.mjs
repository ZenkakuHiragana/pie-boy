// The terminal panels in a real Pi: Pi runs in a pseudo-terminal with this checkout
// loaded (-e), and the test types keys and reads Pi's screen through @xterm/headless.
// Needs node-pty, bash and less (on Windows, Git's), and no model or network. Run:
//   PI_SCRATCHPAD=<dir> [PI_CLI=<Pi's dist/cli.js>] node tests/live/pi-e2e.mjs
// PI_CLI defaults to the Pi of this checkout's devDependencies.
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const windows = process.platform === 'win32';
const require = createRequire(join(root, 'package.json'));
const pty = require('node-pty');
const { Terminal } = require('@xterm/headless');
const cli = process.env.PI_CLI ?? join(root, 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js');
const bash = windows ? 'C:/Program Files/Git/usr/bin/bash.exe' : 'bash';
const less = windows ? 'C:/Program Files/Git/usr/bin/less.exe' : 'less';
assert.ok(process.env.PI_SCRATCHPAD, 'PI_SCRATCHPAD is required');

const agent = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'pi-e2e-'));
mkdirSync(join(agent, 'pie-boy'), { recursive: true });
writeFileSync(join(agent, 'settings.json'), JSON.stringify({ tuiMode: 'fullscreen', theme: 'dark', lastChangelogVersion: '99.0.0' }));
writeFileSync(join(agent, 'pie-boy', 'config.json'), JSON.stringify({
  radio: { enabled: false },
  terminals: {
    pager: { command: less, args: ['README.md'] }, sh: { command: bash, args: ['--norc'], theme: 'native' }, nope: { command: 'nope-xyz' },
    mousepager: { command: less, args: ['--mouse', 'README.md'] },
  },
  pages: [
    { tab: 'DATA', label: 'PAGER', layout: 'term:pager' },
    { tab: 'DATA', label: 'NOPE', layout: 'term:nope' },
    { tab: 'TERM', label: 'BASH', layout: { row: ['transcript', { panel: 'term:sh', size: '50%' }] } },
    { tab: 'MAP', label: 'TREE', focus: 'editor' },
    { tab: 'INV', label: 'MOUSE', layout: 'term:mousepager' },
  ],
}));

const COLS = 170, ROWS = 46;
const term = new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true, vtExtensions: { kittyKeyboard: true } });
// --no-approve: project resources Pi finds around the checkout are not loaded, and Pi
// does not ask whether to trust it (from WSL, the Windows user's ~/.agents/skills is a
// folder above the checkout, and Pi asks).
const pi = pty.spawn(process.execPath, [cli, '--no-extensions', '--no-approve', '-e', join(root, 'index.ts'), '--no-session'],
  { name: 'xterm-256color', cols: COLS, rows: ROWS, cwd: root, env: { ...process.env, PI_CODING_AGENT_DIR: agent, TERM: 'xterm-256color', COLORTERM: 'truecolor' } });
pi.onData((data) => term.write(data));
term.onData((data) => pi.write(data));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const screen = () => { const b = term.buffer.active; const out = []; for (let y = 0; y < ROWS; y++) out.push(b.getLine(b.viewportY + y)?.translateToString(true) ?? ''); return out; };
const has = (text) => screen().some((line) => line.includes(text));
const until = async (condition, ms = 10000) => { const end = Date.now() + ms; while (!condition() && Date.now() < end) await wait(100); return condition(); };
/** Running `sleep <seconds>` processes; the test sleeps for a number of seconds nothing else uses. */
const seconds = 300000 + Math.floor(Math.random() * 600000);
const sleeps = () => windows
  ? Number(execSync(`powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter 'Name=''sleep.exe''' | Where-Object { $_.CommandLine -match ' ${seconds}$' } | Measure-Object).Count"`).toString().trim())
  : Number(execSync(`ps -e -o args= | grep -cx 'sleep ${seconds}' || true`).toString().trim());
const key = async (data, ms = 500) => { pi.write(data); await wait(ms); };
const alt = (c) => '\x1b[' + c.charCodeAt(0) + ';3u';
/** Where `text` is on Pi's screen, zero-based, or undefined. */
const at = (text) => { const lines = screen(); const y = lines.findIndex((line) => line.includes(text)); return y < 0 ? undefined : [lines[y].indexOf(text), y]; };
/** An SGR mouse report to Pi at a zero-based cell. */
const mouse = (button, [x, y], end = 'M') => key(`\x1b[<${button};${x + 1};${y + 1}${end}`, 300);
const failures = [];
const check = (name, ok) => {
  console.log((ok ? 'ok   ' : 'FAIL ') + name);
  if (ok) return;
  failures.push(name);
  console.log(screen().filter((line) => line.trim()).join('\n'));
};

try {
  assert.ok(await until(() => has('STANDBY'), 30000), 'Pi starts: ' + screen().filter((line) => line.trim()).join('\n'));
  // DATA: GIT, MODELS, EXTENSIONS, PAGER, NOPE; Alt+H goes back from GIT to the last one.
  await key(alt('4'), 300); await key(alt('h'), 300);
  check('a missing command says why', await until(() => has('FAILED: command not found: nope-xyz')));
  await key(alt('h'), 300);
  check('DATA > PAGER shows the program', await until(() => has('Pie-Boy') && has('PAGER')));
  check('the program has the keys on a page without the transcript', has('◆ PAGER'));
  await key('q', 300);
  check('q exits the program', await until(() => has('EXITED (code 0)')));
  await key('\r', 300);
  check('Enter starts it again', await until(() => has('Pie-Boy') && !has('EXITED')));
  await key(alt('1'), 500); await key(alt('l'), 500); await key(alt('l'), 2500);
  check('the editor has the keys on a page with the transcript', !has('◆ SH'));
  await key(alt('o'), 800);
  check('Alt+O gives the keys to the terminal', has('◆ SH'));
  await key('echo e2e-$((6*7))', 300); await key('\r', 300);
  check('bash runs', await until(() => has('e2e-42')));
  const idle = 0;
  await key('sleep ' + seconds, 300); await key('\r', 300);
  check('a command runs in bash', await until(() => sleeps() > idle, 5000));
  await key('\x1b[99;5u', 300);
  check('Ctrl+C stops the command', await until(() => sleeps() === idle, 5000));
  await key('sleep ' + seconds, 300); await key('\r', 300);
  check('a command runs again', await until(() => sleeps() > idle, 5000));
  await key(alt('o'), 500);
  check('Alt+O gives the keys back to the editor', !has('◆ SH'));
  await key(alt('5'), 800);
  check('focus: editor keeps the keys in the editor on MAP > TREE', !has('◆ TREE'));
  // The mouse: a click in a terminal panel gives it the keys (bash does not ask for
  // the mouse); a program that asks for the mouse (less --mouse) gets the wheel.
  await key(alt('1'), 800);
  const bashText = at('e2e-42');
  check('bash is on screen to click', bashText !== undefined);
  if (bashText) { await mouse(0, bashText); await mouse(0, bashText, 'm'); }
  check('a click gives the terminal the keys', await until(() => has('◆ SH'), 3000));
  await key(alt('o'), 500);
  await key(alt('3'), 500); await key(alt('h'), 800);
  check('INV > MOUSE shows less', await until(() => has('# Pie-Boy') && has('MOUSE')));
  const top = at('# Pie-Boy');
  if (top) for (let i = 0; i < 5; i++) await mouse(65, top);
  check('the wheel scrolls less, which asked for the mouse', await until(() => !has('# Pie-Boy'), 3000));
  await key('q', 300);
  await key(alt('1'), 500);
  await key('/new', 400); await key('\r', 300);
  check('/new kills the running program', await until(() => sleeps() === idle, 8000));
  check("nothing from node-pty on Pi's screen", !screen().some((line) => /AttachConsole|EAGAIN|EPIPE|Unhandled/.test(line)));
} finally {
  try { pi.kill(); } catch {}
  await wait(500);
}
assert.deepEqual(failures, [], screen().join('\n'));
console.log('Pi end-to-end assertions passed (' + process.platform + ')');
process.exit(0);

/**
 * node-pty as the terminal sessions (state/terminal.ts) use it: loaded the first time
 * a program starts, with a bare command found on PATH (resolveCommand), and on Windows
 * with two gaps of node-pty 1.1.0 filled (quietKill, releaseExited).
 *
 * node-pty is an optional native dependency; when it cannot be loaded, loadPty
 * rejects with why, the panels show it, and pie-boy goes on without it.
 */
import childProcess from "node:child_process";
import { type Pty, type PtySpawn, resolveCommand } from "../state/terminal.ts";

/**
 * Call node-pty's kill with the helper it forks on Windows kept off Pi's terminal.
 * To kill the program's whole console, node-pty forks a helper
 * (conpty_console_list_agent) with child_process.fork and Pi's stdio, then closes the
 * console at once; the helper then fails to attach to it and writes an error and a
 * stack trace over Pi's screen. fork is looked up on the module when kill calls it,
 * so for the length of the call it forks with its own pipes (silent). node-pty's
 * own ConPTY (useConptyDll) has no helper, but a write after the program exits
 * fails there with an error nothing listens to, which ends Pi.
 */
function quietKill(kill: () => void): void {
  const fork = childProcess.fork;
  childProcess.fork = ((modulePath: string, args?: readonly string[], options?: childProcess.ForkOptions) =>
    fork(modulePath, args ?? [], { ...options, silent: true })) as typeof childProcess.fork;
  try {
    kill();
  } finally {
    childProcess.fork = fork;
  }
}

/** The fields of node-pty 1.1.0's WindowsPtyAgent (lib/windowsPtyAgent.js) that releaseExited closes. */
interface WindowsAgent {
  _inSocket: { destroy(): void };
  _outSocket: { destroy(): void };
  _conoutSocketWorker: { dispose(): void };
  _ptyNative: { kill(pty: number, useConptyDll: boolean): void };
  _pty: number;
  _useConptyDll?: boolean;
}

function windowsAgent(pty: Pty): WindowsAgent | undefined {
  const agent = (pty as { _agent?: Partial<WindowsAgent> })._agent;
  return typeof agent?._inSocket?.destroy === "function" && typeof agent._outSocket?.destroy === "function" &&
    typeof agent._conoutSocketWorker?.dispose === "function" && typeof agent._ptyNative?.kill === "function" &&
    typeof agent._pty === "number"
    ? (agent as WindowsAgent)
    : undefined;
}

/**
 * Free what node-pty keeps of a program that exited on its own, on Windows. node-pty
 * 1.1.0 closes the pseudo console, its pipes and the thread that reads its output
 * only in kill; after an exit it keeps them, a conhost.exe and about 10 MB for each
 * run (measured over 12 runs: 12 conhost.exe and +158 MB kept; 0 and +20 MB with this).
 * kill itself is no way to free them: it also kills each process attached to the
 * console of the program's process id, which may name another process by then.
 * This closes the same things kill closes, but kills nothing. It finds them in the
 * fields of the pinned version, and leaves them (as before) in a version that moved them.
 */
function releaseExited(pty: Pty): void {
  const agent = windowsAgent(pty);
  if (!agent) return;
  agent._inSocket.destroy();
  agent._outSocket.destroy();
  agent._conoutSocketWorker.dispose();
  agent._ptyNative.kill(agent._pty, agent._useConptyDll ?? false);
}

/** node-pty's spawn as the sessions use it: a bare command found on PATH as resolveCommand finds it, and on Windows quietKill and releaseExited. */
export function sessionSpawn(spawn: PtySpawn, platform: NodeJS.Platform = process.platform): PtySpawn {
  return (file, args, options) => {
    const pty = spawn(resolveCommand(file, process.env, platform), args, options);
    if (platform !== "win32") return pty;
    const kill = pty.kill.bind(pty);
    return Object.assign(pty, { kill: () => quietKill(kill), release: () => releaseExited(pty) });
  };
}

let spawnPromise: Promise<PtySpawn> | undefined;

/** node-pty's spawn (see sessionSpawn). A failed load is tried again by the next start. */
export function loadPty(): Promise<PtySpawn> {
  spawnPromise ??= import("node-pty").then(
    (module) => {
      const pty = module as { spawn?: PtySpawn; default?: { spawn?: PtySpawn } };
      const spawn = pty.spawn ?? pty.default?.spawn;
      if (!spawn) throw new Error("node-pty has no spawn");
      return sessionSpawn(spawn);
    },
    (error: unknown) => {
      spawnPromise = undefined;
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`node-pty is not available (${reason.split("\n")[0]})`);
    },
  );
  return spawnPromise;
}

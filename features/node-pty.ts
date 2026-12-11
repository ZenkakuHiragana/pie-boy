/**
 * node-pty as the terminal sessions (state/terminal.ts) use it: loaded the first time
 * a program starts, with a bare command found on PATH (resolveCommand), and on Windows
 * set up as VS Code sets it up, with the gaps of node-pty 1.2.0-beta.19 filled
 * (windowsPty), and elsewhere able to write bytes as they are (binaryPty).
 *
 * node-pty is an optional native dependency, loaded from a copy on Windows
 * (native-copy.ts); when it cannot be loaded, loadPty rejects with why, the panels
 * show it, and pie-boy goes on without it.
 */
import { createRequire, findPackageJSON } from "node:module";
import { dirname } from "node:path";
import { nativeCopy } from "./native-copy.ts";
import { type Pty, type PtySpawn, resolveCommand } from "../state/terminal.ts";

/** The fields of node-pty 1.2.0-beta.19's Windows terminal (lib/windowsTerminal.js, lib/windowsPtyAgent.js) that windowsPty uses. */
interface WindowsTerminal {
  _isReady: boolean;
  _agent: {
    _inSocket: { on(event: "error", listener: (error: Error) => void): unknown; destroy(): void };
    _conoutSocketWorker: { dispose(): void };
    kill(): void;
  };
}

function windowsTerminal(pty: Pty): WindowsTerminal | undefined {
  const terminal = pty as Partial<WindowsTerminal>;
  const agent = terminal._agent;
  return typeof terminal._isReady === "boolean" && typeof agent?._inSocket?.on === "function" && typeof agent._inSocket.destroy === "function" &&
    typeof agent._conoutSocketWorker?.dispose === "function" && typeof agent.kill === "function"
    ? (terminal as WindowsTerminal)
    : undefined;
}

/**
 * A Windows program, on node-pty's own ConPTY (useConptyDll), as VS Code runs it.
 * Its kill closes the pseudo console and kills no process by id; with the system's
 * ConPTY, kill forks a helper that kills each process attached to the console of the
 * program's process id, which after an exit may name another process. When the
 * program exits, the pseudo console (its conhost.exe) goes by itself. What node-pty
 * leaves is filled here:
 * - A write in the moment between the program's exit and node-pty learning of it
 *   fails with EAGAIN on the input pipe, which has no error listener, and would end
 *   Pi. The pipe gets one; a key then goes nowhere, as it would a moment later.
 * - After an exit the input pipe stays open, and the thread that reads the program's
 *   output stays, as it does after a kill until output comes, which it does not:
 *   about 10 MB a run. Both are closed then.
 * - node-pty puts off a kill until the program's first output (_isReady), which may
 *   never come, Pi exiting first, for one; the kill goes to the agent at once
 *   (closing the pseudo console, or keeping the program from starting when it is not
 *   connected yet), and the thread is disposed after it.
 * The fields are those of the pinned version; in a version that moved them, the
 * program runs as node-pty runs it.
 */
function windowsPty(pty: Pty): Pty {
  const terminal = windowsTerminal(pty);
  if (!terminal) return pty;
  terminal._agent._inSocket.on("error", () => {});
  let readerDisposed = false;
  const disposeReader = () => {
    if (readerDisposed) return;
    readerDisposed = true;
    terminal._agent._conoutSocketWorker.dispose();
  };
  return Object.assign(pty, {
    kill: () => {
      terminal._agent.kill();
      disposeReader();
    },
    release: () => {
      if (readerDisposed) return;
      terminal._agent._inSocket.destroy();
      disposeReader();
    },
  });
}

/**
 * Pty.writeBinary: node-pty writes a Buffer as it is, and a string as UTF-8. Not on
 * Windows, where ConPTY reads its input as UTF-8 text and passes a byte that is not
 * as U+FFFD.
 */
function binaryPty(pty: Pty): Pty {
  // pty.write as it is when called: node-pty replaces it with one that writes nothing when the pty closes.
  const node = pty as Pty & { write(data: string | Buffer): void };
  return Object.assign(pty, { writeBinary: (data: Uint8Array) => node.write(Buffer.from(data)) });
}

/** node-pty's spawn as the sessions use it: a bare command found on PATH as resolveCommand finds it, and windowsPty on Windows, binaryPty elsewhere. */
export function sessionSpawn(spawn: PtySpawn, platform: NodeJS.Platform = process.platform): PtySpawn {
  return (file, args, options) => {
    const resolved = resolveCommand(file, process.env, platform);
    if (platform !== "win32") return binaryPty(spawn(resolved, args, options));
    return windowsPty(spawn(resolved, args, { ...options, useConptyDll: true }));
  };
}

let spawnPromise: Promise<PtySpawn> | undefined;

/** node-pty's spawn (see sessionSpawn). A failed load is tried again by the next start. */
export function loadPty(): Promise<PtySpawn> {
  spawnPromise ??= importPty().then(
    (pty) => {
      const spawn = pty.spawn;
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

/** node-pty, from the files it runs with: its JavaScript, and the native module and ConPTY it finds in build or prebuilds. */
async function importPty(): Promise<{ spawn?: PtySpawn }> {
  const require = createRequire(import.meta.url);
  const manifest = findPackageJSON("node-pty", import.meta.url);
  if (!manifest) throw new Error("Cannot find package 'node-pty'");
  const folder = await nativeCopy("node-pty", dirname(manifest), ["package.json", "lib", "build", `prebuilds/${process.platform}-${process.arch}`]);
  return require(folder) as { spawn?: PtySpawn };
}

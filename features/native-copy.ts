/**
 * Native packages loaded from a copy outside pie-boy, on Windows. Windows keeps a
 * loaded .node or .dll, and a running .exe, from being deleted, and Node never unloads
 * them, so while Pi runs one from pie-boy's folder, `pi update --extensions` cannot
 * clean that folder. A copy keeps the folder free.
 *
 * A copy's folder is named by its package and a hash of the files copied, so that a
 * changed file makes a new folder and the same files find the folder already there.
 * Each load also removes the package's other copies that no Pi has loaded: those whose
 * .node files can be deleted; and so the copies of a package pie-boy no longer uses (not
 * in NATIVE_PACKAGES). One that a running Pi has loaded stays, and goes at a later load
 * after that Pi quits.
 *
 * Elsewhere a file in use can be deleted, and the package is loaded where it is.
 */
import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/** The packages pie-boy loads through nativeCopy, by the name it gives; a copy of any other is of a package no longer used. */
export const NATIVE_PACKAGES = ["kmamal-sdl", "node-pty"] as const;

/** The folder the copies are in. */
export function nativeFolder(agentDir: string = getAgentDir()): string {
  return join(agentDir, "pie-boy", "native");
}

/**
 * The folder to load a package from: on Windows a copy of `paths` (files or folders,
 * relative to `source`; a missing one is left out) in `root`, elsewhere `source`.
 * `name` names the copy's folder, and must not be another package's name followed
 * by "-".
 */
export async function nativeCopy(name: (typeof NATIVE_PACKAGES)[number], source: string, paths: readonly string[], root: string = nativeFolder(), platform: NodeJS.Platform = process.platform): Promise<string> {
  if (platform !== "win32") return source;
  const files = (await Promise.all(paths.map((path) => filesUnder(source, path)))).flat().sort();
  const hash = createHash("sha256");
  for (const file of files) {
    const data = await readFile(join(source, file));
    hash.update(`${file}\0${data.length}\0`).update(data);
  }
  const folder = `${name}-${hash.digest("hex").slice(0, 16)}`;
  const target = join(root, folder);
  if (!(await exists(target))) await place(source, files, root, folder);
  await sweep(root, name, folder);
  return target;
}

/** The files at `path` under `source`, as paths relative to `source` with "/". */
async function filesUnder(source: string, path: string): Promise<string[]> {
  const info = await stat(join(source, path)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!info) return [];
  if (!info.isDirectory()) return [path];
  const entries = await readdir(join(source, path));
  return (await Promise.all(entries.map((entry) => filesUnder(source, `${path}/${entry}`)))).flat();
}

/**
 * Copy `files` to `root`/`folder` through a folder of this process's, so that the
 * folder is never seen half copied. Another Pi placing the same copy first is fine.
 */
async function place(source: string, files: readonly string[], root: string, folder: string): Promise<void> {
  const partial = join(root, `.${folder}.${process.pid}.${randomUUID().slice(0, 8)}`);
  for (const file of files) {
    await mkdir(dirname(join(partial, file)), { recursive: true });
    await copyFile(join(source, file), join(partial, file));
  }
  await mkdir(partial, { recursive: true });
  try {
    await rename(partial, join(root, folder));
  } catch (error) {
    if (!(await exists(join(root, folder)))) throw error;
    await rm(partial, { recursive: true, force: true });
  }
}

/**
 * Remove `name`'s copies other than `keep` and the copies of packages no longer used,
 * those that no Pi has loaded, and their partial copies of processes that have ended. Nothing here fails: what is not removed now is
 * tried again next time.
 */
async function sweep(root: string, name: string, keep: string): Promise<void> {
  const entries = await readdir(root).catch(() => [] as string[]);
  for (const entry of entries) {
    if (entry === keep) continue;
    const path = join(root, entry);
    const partialOf = /^\.(.+)\.(\d+)\.[0-9a-f]{8}$/.exec(entry);
    // Another package in use sweeps its own copies when it is loaded.
    const swept = (folder: string) => folder.startsWith(`${name}-`) || !NATIVE_PACKAGES.some((other) => folder.startsWith(`${other}-`));
    const remove = partialOf ? swept(partialOf[1]!) && !alive(Number(partialOf[2])) : swept(entry) && (await unloaded(path));
    if (remove) await rm(path, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Whether no process has loaded a .node file in `folder`, told by deleting them:
 * Windows refuses to delete a loaded one. A copy is thrown away when this is true.
 */
async function unloaded(folder: string): Promise<boolean> {
  const files = await filesUnder(folder, ".").catch(() => [] as string[]);
  for (const file of files.filter((file) => file.endsWith(".node"))) {
    try {
      await unlink(join(folder, file));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
    }
  }
  return true;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

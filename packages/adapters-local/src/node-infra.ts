import { type ChildProcessWithoutNullStreams, spawn as nodeSpawn } from "node:child_process";
import { watch as nodeWatch, type Stats } from "node:fs";
import * as fsp from "node:fs/promises";
import type { ChildHandle, Clock, DirectoryWatcher, FileSystem, FsDirent, FsStats, ProcessSpawner, SpawnSpec } from "./infra.ts";

export interface NodeSpawnerDeps {
  spawn?: typeof nodeSpawn;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
}

const emptyOutput: AsyncIterable<Uint8Array> = {
  [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ value: undefined, done: true }) }),
};

function failedHandle(error: unknown): ChildHandle {
  const exit = Promise.reject<{ code: number | null; signal: string | null }>(error);
  exit.catch(() => {});
  return { stdout: emptyOutput, stderr: emptyOutput, exit, killGroup() {} };
}

/**
 * Real process spawner. Never uses a shell, runs every child in its own process group and
 * hands it exactly `spec.env`, so nothing from the server environment leaks through.
 */
export function createNodeSpawner(deps: NodeSpawnerDeps = {}): ProcessSpawner {
  const spawnProcess = deps.spawn ?? nodeSpawn;
  const kill = deps.kill ?? ((pid: number, signal: NodeJS.Signals) => process.kill(pid, signal));

  return {
    spawn(spec: SpawnSpec): ChildHandle {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawnProcess(spec.file, [...spec.args], {
          cwd: spec.cwd,
          env: { ...spec.env },
          shell: false,
          detached: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (error) {
        // Node throws synchronously for invalid arguments (for example a NUL byte); report it like any other start failure.
        return failedHandle(error);
      }

      // The child may exit before reading its input; that is reported through `exit`, not here.
      child.stdin.on("error", () => {});
      if (spec.stdin !== undefined) child.stdin.write(spec.stdin);
      child.stdin.end();

      const exit = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code: number | null, signal: string | null) => resolve({ code, signal }));
      });
      exit.catch(() => {});

      // Once the child has been reaped its pid may be reused, so the group must not be signalled any more.
      let exited = false;
      child.once("exit", () => (exited = true));
      child.once("close", () => (exited = true));

      return {
        stdout: child.stdout,
        stderr: child.stderr,
        exit,
        killGroup(signal) {
          if (child.pid === undefined || exited) return;
          try {
            kill(-child.pid, signal);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
          }
        },
      };
    },
  };
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout(fn, ms) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/** Node reports the file type in `mode`; the interface exposes the permission bits only. */
function withPermissionBits(stats: Stats): FsStats {
  return {
    size: stats.size,
    mtimeMs: stats.mtimeMs,
    mode: stats.mode & 0o7777,
    isFile: () => stats.isFile(),
    isDirectory: () => stats.isDirectory(),
    isSymbolicLink: () => stats.isSymbolicLink(),
  };
}

export const nodeFileSystem: FileSystem = {
  async readFile(path) {
    return new Uint8Array(await fsp.readFile(path));
  },
  async writeFile(path, data, opts) {
    await fsp.writeFile(path, data, {
      ...(opts?.exclusive ? { flag: "wx" } : {}),
      ...(opts?.mode !== undefined ? { mode: opts.mode } : {}),
    });
  },
  async mkdir(path, opts) {
    await fsp.mkdir(path, opts?.recursive ? { recursive: true } : {});
  },
  async readdir(path): Promise<FsDirent[]> {
    return fsp.readdir(path, { withFileTypes: true });
  },
  async stat(path): Promise<FsStats> {
    return withPermissionBits(await fsp.stat(path));
  },
  async lstat(path): Promise<FsStats> {
    return withPermissionBits(await fsp.lstat(path));
  },
  realpath: (path) => fsp.realpath(path),
  rename: (from, to) => fsp.rename(from, to),
  async rm(path, opts) {
    await fsp.rm(path, { recursive: opts?.recursive ?? false, force: opts?.force ?? false });
  },
  copyFile: (from, to) => fsp.copyFile(from, to),
  chmod: (path, mode) => fsp.chmod(path, mode),
};

/**
 * Recursive `fs.watch`. It does not keep the process alive. Recursive watching can be missing or silent on some
 * file systems (for example Windows folders seen from WSL2), which is why the project watcher also rescans.
 */
export const nodeDirectoryWatcher: DirectoryWatcher = {
  watch(dir, listener, onError) {
    const handle = nodeWatch(dir, { recursive: true, persistent: false }, (_event, name) => listener(name === null ? null : String(name)));
    handle.on("error", onError);
    return () => handle.close();
  },
};

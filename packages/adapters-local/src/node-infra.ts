import { spawn as nodeSpawn } from "node:child_process";
import * as fsp from "node:fs/promises";
import type { ChildHandle, Clock, FileSystem, FsDirent, FsStats, ProcessSpawner, SpawnSpec } from "./infra.ts";

export interface NodeSpawnerDeps {
  spawn?: typeof nodeSpawn;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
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
      const child = spawnProcess(spec.file, [...spec.args], {
        cwd: spec.cwd,
        env: { ...spec.env },
        shell: false,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      });

      // The child may exit before reading its input; that is reported through `exit`, not here.
      child.stdin.on("error", () => {});
      if (spec.stdin !== undefined) child.stdin.write(spec.stdin);
      child.stdin.end();

      const exit = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code: number | null, signal: string | null) => resolve({ code, signal }));
      });
      exit.catch(() => {});

      return {
        stdout: child.stdout,
        stderr: child.stderr,
        exit,
        killGroup(signal) {
          if (child.pid === undefined) return;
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

export const nodeFileSystem: FileSystem = {
  async readFile(path) {
    return new Uint8Array(await fsp.readFile(path));
  },
  async writeFile(path, data, opts) {
    await fsp.writeFile(path, data, opts?.exclusive ? { flag: "wx" } : {});
  },
  async mkdir(path, opts) {
    await fsp.mkdir(path, opts?.recursive ? { recursive: true } : {});
  },
  async readdir(path): Promise<FsDirent[]> {
    return fsp.readdir(path, { withFileTypes: true });
  },
  async stat(path): Promise<FsStats> {
    return fsp.stat(path);
  },
  async lstat(path): Promise<FsStats> {
    return fsp.lstat(path);
  },
  realpath: (path) => fsp.realpath(path),
  rename: (from, to) => fsp.rename(from, to),
  async rm(path, opts) {
    await fsp.rm(path, { recursive: opts?.recursive ?? false, force: opts?.force ?? false });
  },
  copyFile: (from, to) => fsp.copyFile(from, to),
};

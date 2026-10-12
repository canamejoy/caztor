import { hashBytes, parseRelPath, RESERVED_ROOTS } from "@caztor/core";
import type { ContentHash, FileChange, FileEntry, RelPath, Result, StoreError } from "@caztor/core";
import type { Clock, DirectoryWatcher, FileSystem } from "./infra.ts";
import { createProjectWatch } from "./project-watch.ts";

/** Largest file the editor opens. Bigger files are listed but refused by `readText`. */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;

/** Largest payload accepted by `write` (uploads are limited to 20 MB). */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** Prefix of the temporary files used for atomic writes; they are never listed. */
const TEMP_PREFIX = ".caztor-tmp-";

/** Permission bits of a temporary file while it holds content, before the original's bits are applied. */
const TEMP_MODE = 0o600;

export interface ProjectStoreOptions {
  fs: FileSystem;
  /** Absolute path of the project folder. */
  root: string;
  /** Whether the top-level `AGENTS.md` was created by Caztor; only then is it hidden from the tree. */
  agentsMdCreatedByCaztor?: boolean | (() => boolean | Promise<boolean>);
  /** Needed by `watch`: reports file system changes below the project folder. */
  watcher?: DirectoryWatcher;
  /** Needed by `watch`: times the merging of events and the periodic rescan. */
  clock?: Clock;
}

/** The file operations of the local project store. */
export interface ProjectStore {
  list(): Promise<FileEntry[]>;
  read(path: RelPath): Promise<Result<{ bytes: Uint8Array; hash: ContentHash }, StoreError>>;
  /** Like `read`, but only for UTF-8 text up to 2 MB: `too_large` and `not_text` otherwise. */
  readText(path: RelPath): Promise<Result<{ bytes: Uint8Array; hash: ContentHash }, StoreError>>;
  /** expect: a hash = must match; null = must not exist; "any" = unconditional. Replaces the file atomically. */
  write(
    path: RelPath,
    bytes: Uint8Array,
    expect: ContentHash | null | "any",
  ): Promise<Result<{ hash: ContentHash }, StoreError>>;
  /** Creates one folder; the parent must exist. */
  mkdir(path: RelPath): Promise<Result<void, StoreError>>;
  /** Files and folders. Never replaces an existing entry. */
  rename(from: RelPath, to: RelPath): Promise<Result<void, StoreError>>;
  /** A folder with content needs `recursive: true`. A link is removed itself, never its target. */
  remove(path: RelPath, opts?: { recursive: boolean }): Promise<Result<void, StoreError>>;
  /**
   * Reports changes made to the project by anyone (the user's editor, an agent, this store). Each change names a
   * file with its new content hash, or a null hash when it is gone. Needs the `watcher` and `clock` options.
   * Events from the operating system are hints that are confirmed against the files, and a periodic rescan backs
   * them up. Hidden and reserved paths and temporary files are never reported. Returns the function that stops it.
   */
  watch(onChange: (change: FileChange) => void): () => void;
  /** Looks at every file now and reports what changed since it was last seen. Does nothing while nobody watches. */
  rescan(): Promise<void>;
}

type Failure = { ok: false; error: StoreError };
type FailureCode = Exclude<StoreError["code"], "conflict">;

function failure(code: FailureCode, path: string): Failure {
  return { ok: false, error: { code, path } };
}

function codeOf(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

/** Maps a Node-style file system failure onto the store's error codes. */
function codeFromFsError(error: unknown): FailureCode {
  switch (codeOf(error)) {
    case "ENOENT":
      return "not_found";
    case "EEXIST":
      return "exists";
    case "ENOTDIR":
    case "EISDIR":
    case "ERR_FS_EISDIR":
    case "ELOOP":
    case "ENXIO":
      return "invalid_path";
    default:
      return "io";
  }
}

function fromFsError(error: unknown, path: string): Failure {
  return failure(codeFromFsError(error), path);
}

function dirname(path: string): string {
  const index = path.lastIndexOf("/");
  return index <= 0 ? "/" : path.slice(0, index);
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function joinPath(base: string, name: string): string {
  return base === "/" ? `/${name}` : `${base}/${name}`;
}

const reservedRoots: readonly string[] = RESERVED_ROOTS;

/**
 * Serializes work per key inside this process. Keys are acquired in sorted order, so two operations that
 * share several keys can never wait on each other.
 */
function createKeyedLock() {
  const tails = new Map<string, Promise<void>>();

  async function acquire(key: string): Promise<() => void> {
    const previous = tails.get(key) ?? Promise.resolve();
    let release = () => {};
    const mine = new Promise<void>((resolve) => (release = resolve));
    const tail = previous.then(() => mine);
    tails.set(key, tail);
    await previous;
    return () => {
      release();
      if (tails.get(key) === tail) tails.delete(key);
    };
  }

  return async function withLocks<T>(keys: readonly string[], work: () => Promise<T>): Promise<T> {
    const releases: Array<() => void> = [];
    try {
      for (const key of [...new Set(keys)].sort()) releases.push(await acquire(key));
      return await work();
    } finally {
      for (const release of releases.reverse()) release();
    }
  };
}

/**
 * Project files on disk, confined to one root. Every path is validated, then resolved with `realpath`
 * (links included); a location whose real path leaves the root or enters a reserved folder is refused.
 */
export function createProjectStore(options: ProjectStoreOptions): ProjectStore {
  const { fs, root } = options;
  const withLocks = createKeyedLock();

  async function hidesAgentsMd(): Promise<boolean> {
    const flag = options.agentsMdCreatedByCaztor;
    return typeof flag === "function" ? flag() : (flag ?? false);
  }

  /** Real path of the deepest existing ancestor of `path`, followed by the names that do not exist yet. */
  async function resolveDeep(path: string): Promise<Result<string, FailureCode>> {
    const missing: string[] = [];
    let candidate = path;
    for (;;) {
      try {
        const real = await fs.realpath(candidate);
        return { ok: true, value: missing.reduce(joinPath, real) };
      } catch (error) {
        const code = codeOf(error);
        if (code === "ENOENT") {
          // A link whose target does not exist cannot be shown to stay inside the root.
          const dangling = await fs.lstat(candidate).then(
            () => true,
            () => false,
          );
          if (dangling) return { ok: false, error: "outside_root" };
          if (candidate === "/") return { ok: false, error: "io" };
          missing.unshift(basename(candidate));
          candidate = dirname(candidate);
        } else {
          return { ok: false, error: codeFromFsError(error) };
        }
      }
    }
  }

  /**
   * Validates `input` and returns its real location inside the project. With `followFinal: false` a final
   * link is not resolved, so rename and remove act on the link itself.
   */
  async function locate(input: string, followFinal = true): Promise<Result<string, StoreError>> {
    const parsed = parseRelPath(input);
    if (!parsed.ok) return parsed;
    // Temporary files are never listed, so a user path with the prefix would be accepted and then invisible.
    if (parsed.value.split("/").some((segment) => segment.startsWith(TEMP_PREFIX))) return failure("hidden", input);
    let rootReal: string;
    try {
      rootReal = await fs.realpath(root);
    } catch {
      return failure("io", input);
    }
    const full = joinPath(rootReal, parsed.value);
    const resolved = await resolveDeep(followFinal ? full : dirname(full));
    if (!resolved.ok) return failure(resolved.error, input);
    const real = followFinal ? resolved.value : joinPath(resolved.value, basename(full));
    if (real !== rootReal && !real.startsWith(`${rootReal}/`)) return failure("outside_root", input);
    const first = real.slice(rootReal.length + 1).split("/")[0] ?? "";
    if (reservedRoots.includes(first.toLowerCase())) return failure("hidden", input);
    return { ok: true, value: real };
  }

  async function readRegular(path: RelPath, textOnly: boolean) {
    const located = await locate(path);
    if (!located.ok) return located;
    try {
      const stats = await fs.stat(located.value);
      if (!stats.isFile()) return failure("invalid_path", path);
      if (stats.size > (textOnly ? MAX_TEXT_BYTES : MAX_FILE_BYTES)) return failure("too_large", path);
      const bytes = await fs.readFile(located.value);
      if (textOnly && !isUtf8Text(bytes)) return failure("not_text", path);
      return { ok: true as const, value: { bytes, hash: await hashBytes(bytes) } };
    } catch (error) {
      return fromFsError(error, path);
    }
  }

  async function exists(path: string): Promise<boolean> {
    try {
      await fs.lstat(path);
      return true;
    } catch (error) {
      if (codeOf(error) === "ENOENT") return false;
      throw error;
    }
  }

  async function walk(dir: string, prefix: string, hideAgents: boolean, out: FileEntry[]): Promise<void> {
    const entries = (await fs.readdir(dir)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const path = prefix + entry.name;
      if (entry.name.startsWith(TEMP_PREFIX)) continue;
      if (prefix === "") {
        if (reservedRoots.includes(entry.name.toLowerCase())) continue;
        if (hideAgents && entry.name === "AGENTS.md") continue;
      }
      if (entry.isSymbolicLink() || !parseRelPath(path).ok) continue;
      const full = joinPath(dir, entry.name);
      if (entry.isDirectory()) {
        out.push({ path: path as RelPath, kind: "dir", size: 0 });
        await walk(full, `${path}/`, hideAgents, out);
      } else if (entry.isFile()) {
        out.push({ path: path as RelPath, kind: "file", size: (await fs.lstat(full)).size });
      }
    }
  }

  /** Check and replace for one file; callers hold the lock of `target`. */
  async function replaceFile(
    path: RelPath,
    target: string,
    bytes: Uint8Array,
    expect: ContentHash | null | "any",
  ): Promise<Result<{ hash: ContentHash }, StoreError>> {
    let current: ContentHash | null = null;
    let mode: number | null = null;
    try {
      const stats = await fs.stat(target).catch((error: unknown) => {
        if (codeOf(error) === "ENOENT") return null;
        throw error;
      });
      if (stats !== null && !stats.isFile()) return failure("invalid_path", path);
      mode = stats?.mode ?? null;
      if (stats !== null && expect !== null && expect !== "any") {
        if (stats.size > MAX_FILE_BYTES) return failure("too_large", path);
        current = await hashBytes(await fs.readFile(target));
      }
      if (expect === null && stats !== null) return failure("exists", path);
    } catch (error) {
      return fromFsError(error, path);
    }
    if (typeof expect === "string" && expect !== "any" && expect !== current) {
      return { ok: false, error: { code: "conflict", path, currentHash: current } };
    }

    const parentDir = dirname(target);
    const temp = joinPath(parentDir, `${TEMP_PREFIX}${crypto.randomUUID()}`);
    try {
      // Created owner-only when a file is replaced: the content is never readable by others while the original was not.
      await fs.writeFile(temp, bytes, mode === null ? { exclusive: true } : { exclusive: true, mode: TEMP_MODE });
      // The parent may have been swapped for a link since `locate`; this narrows that window to the gap before the rename.
      if ((await fs.realpath(parentDir)) !== parentDir) {
        await fs.rm(temp, { force: true });
        return failure("outside_root", path);
      }
      // A file created by another process since the check above must not be replaced when the caller asked for a create.
      if (expect === null && (await exists(target))) {
        await fs.rm(temp, { force: true });
        return failure("exists", path);
      }
      // The replacement must not change who may read, write or run the file.
      if (mode !== null) await fs.chmod(temp, mode);
      await fs.rename(temp, target);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {});
      return fromFsError(error, path);
    }
    return { ok: true, value: { hash: await hashBytes(bytes) } };
  }

  const projectWatch =
    options.watcher === undefined || options.clock === undefined
      ? null
      : createProjectWatch({
          watcher: options.watcher,
          clock: options.clock,
          host: {
            root: () => fs.realpath(root),
            list: () => store.list(),
            async signature(path) {
              const located = await locate(path, false);
              if (!located.ok) return null;
              if (path === "AGENTS.md" && (await hidesAgentsMd())) return null;
              try {
                const stats = await fs.lstat(located.value);
                if (stats.isSymbolicLink()) return null;
                if (stats.isDirectory()) return "dir";
                return stats.isFile() ? `${stats.size}:${stats.mtimeMs}` : null;
              } catch {
                return null;
              }
            },
            async hash(path) {
              const read = await readRegular(path as RelPath, false);
              return read.ok ? read.value.hash : null;
            },
          },
        });

  const store: ProjectStore = {
    async list() {
      const out: FileEntry[] = [];
      await walk(await fs.realpath(root), "", await hidesAgentsMd(), out);
      return out;
    },
    read: (path) => readRegular(path, false),
    readText: (path) => readRegular(path, true),

    async write(path, bytes, expect) {
      if (bytes.length > MAX_FILE_BYTES) return failure("too_large", path);
      const located = await locate(path);
      if (!located.ok) return located;
      const target = located.value;
      return withLocks([target], () => replaceFile(path, target, bytes, expect));
    },

    async mkdir(path) {
      const located = await locate(path);
      if (!located.ok) return located;
      try {
        await fs.mkdir(located.value);
        return { ok: true, value: undefined };
      } catch (error) {
        return fromFsError(error, path);
      }
    },

    async rename(from, to) {
      const source = await locate(from, false);
      if (!source.ok) return source;
      const destination = await locate(to, false);
      if (!destination.ok) return destination;
      if (to.startsWith(`${from}/`)) return failure("invalid_path", to);
      return withLocks([source.value, destination.value], async () => {
        try {
          await fs.lstat(source.value);
          if (await exists(destination.value)) return failure("exists", to);
          await fs.rename(source.value, destination.value);
          return { ok: true as const, value: undefined };
        } catch (error) {
          return fromFsError(error, from);
        }
      });
    },

    async remove(path, opts) {
      const located = await locate(path, false);
      if (!located.ok) return located;
      try {
        const stats = await fs.lstat(located.value);
        const recursive = opts?.recursive ?? false;
        if (stats.isDirectory() && !recursive && (await fs.readdir(located.value)).length > 0) {
          return failure("invalid_path", path);
        }
        await fs.rm(located.value, { recursive: stats.isDirectory() });
        return { ok: true, value: undefined };
      } catch (error) {
        return fromFsError(error, path);
      }
    },

    watch(onChange) {
      if (projectWatch === null) throw new Error("Watching the project needs a watcher and a clock in the store options.");
      return projectWatch.watch(onChange);
    },

    async rescan() {
      await projectWatch?.rescan();
    },
  };
  return store;
}

function isUtf8Text(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

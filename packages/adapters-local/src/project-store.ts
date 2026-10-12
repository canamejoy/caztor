import { hashBytes, parseRelPath, RESERVED_ROOTS } from "@caztor/core";
import type { ContentHash, FileEntry, RelPath, Result, StoreError } from "@caztor/core";
import type { FileSystem } from "./infra.ts";

/** Largest file the editor opens. Bigger files are listed but refused by `readText`. */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;

export interface ProjectStoreOptions {
  fs: FileSystem;
  /** Absolute path of the project folder. */
  root: string;
  /** Whether the top-level `AGENTS.md` was created by Caztor; only then is it hidden from the tree. */
  agentsMdCreatedByCaztor?: boolean | (() => boolean | Promise<boolean>);
}

/** The file operations of the local project store (the watcher is added with the editor conflict slice). */
export interface ProjectStore {
  list(): Promise<FileEntry[]>;
  read(path: RelPath): Promise<Result<{ bytes: Uint8Array; hash: ContentHash }, StoreError>>;
  /** Like `read`, but only for UTF-8 text up to 2 MB: `too_large` and `not_text` otherwise. */
  readText(path: RelPath): Promise<Result<{ bytes: Uint8Array; hash: ContentHash }, StoreError>>;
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
 * Project files on disk, confined to one root. Every path is validated, then resolved with `realpath`
 * (links included); a location whose real path leaves the root or enters a reserved folder is refused.
 */
export function createProjectStore(options: ProjectStoreOptions): ProjectStore {
  const { fs, root } = options;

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

  /** Validates `input` and returns its real location inside the project. */
  async function locate(input: string): Promise<Result<string, StoreError>> {
    const parsed = parseRelPath(input);
    if (!parsed.ok) return parsed;
    let rootReal: string;
    try {
      rootReal = await fs.realpath(root);
    } catch {
      return failure("io", input);
    }
    const resolved = await resolveDeep(joinPath(rootReal, parsed.value));
    if (!resolved.ok) return failure(resolved.error, input);
    const real = resolved.value;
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
      if (textOnly && stats.size > MAX_TEXT_BYTES) return failure("too_large", path);
      const bytes = await fs.readFile(located.value);
      if (textOnly && !isUtf8Text(bytes)) return failure("not_text", path);
      return { ok: true as const, value: { bytes, hash: await hashBytes(bytes) } };
    } catch (error) {
      return fromFsError(error, path);
    }
  }

  async function walk(dir: string, prefix: string, hideAgents: boolean, out: FileEntry[]): Promise<void> {
    const entries = (await fs.readdir(dir)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const path = prefix + entry.name;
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

  return {
    async list() {
      const out: FileEntry[] = [];
      await walk(await fs.realpath(root), "", await hidesAgentsMd(), out);
      return out;
    },
    read: (path) => readRegular(path, false),
    readText: (path) => readRegular(path, true),
  };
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

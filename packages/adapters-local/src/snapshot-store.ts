import { hashBytes, parseRelPath } from "@caztor/core";
import type { ContentHash, RelPath, Result, SnapshotPort } from "@caztor/core";
import { codeOf, joinPath } from "./containment.ts";
import type { Clock, FileSystem, FsStats } from "./infra.ts";
import { createKeyedLock } from "./keyed-lock.ts";
import { TEMP_PREFIX } from "./project-store.ts";
import type { ProjectStore } from "./project-store.ts";
import { blobName, isTurnId, parseManifest, serializeManifest } from "./snapshot-manifest.ts";
import type { Manifest, ManifestFile } from "./snapshot-manifest.ts";

export interface SnapshotLimits {
  /** A larger file is tracked by size and modification time only, with no copy, so it cannot be undone. */
  maxFileBytes: number;
  /** Once this much new content was copied, further new content is not protected. */
  maxNewBytes: number;
  /** Once this many files were copied, further files are not protected. */
  maxFiles: number;
}

export const DEFAULT_SNAPSHOT_LIMITS: SnapshotLimits = {
  maxFileBytes: 5 * 1024 * 1024,
  maxNewBytes: 200 * 1024 * 1024,
  maxFiles: 5000,
};

/** A timestamp this close to the snapshot time may not have moved when the file changed again, so it is not trusted. */
const RACY_WINDOW_MS = 2000;

/** Folders left out wherever they appear. */
const EXCLUDED_ANYWHERE = [".git", "node_modules"];
/** Folders left out at the top of the project: internal state and the provisioned agent folders. */
const EXCLUDED_AT_ROOT = [".caztor", ".claude", ".opencode"];

const STORAGE_PARTS = [".caztor", "snapshots"] as const;

export interface SnapshotStoreOptions {
  fs: FileSystem;
  /** Absolute path of the project folder. */
  root: string;
  /** Every restore goes through the store, so it shares the store's containment rules and per-path locks. */
  store: ProjectStore;
  clock: Clock;
  limits?: Partial<SnapshotLimits>;
}

/** Serializes snapshot operations of one project, also across several store instances in this process. */
const projectLock = createKeyedLock();

class SnapshotError extends Error {}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

interface Walked {
  files: Array<{ path: RelPath; full: string }>;
  dirs: RelPath[];
}

const signatureOf = (stats: FsStats): string => `${stats.size}:${stats.mtimeMs}:${stats.mode}`;

/**
 * Turn snapshots without git: content-addressed copies under `.caztor/snapshots`. A capture before the turn, a diff
 * after it, and (once restore exists) an undo that works as a last-in-first-out stack over the retained turns.
 */
export function createSnapshotStore(options: SnapshotStoreOptions): Pick<SnapshotPort, "capture"> {
  const { fs, clock } = options;
  const limits = { ...DEFAULT_SNAPSHOT_LIMITS, ...options.limits };
  const lockKey = `snapshots:${options.root}`;
  const exclusive = <T>(work: () => Promise<T>): Promise<T> => projectLock([lockKey], work);

  async function rootReal(): Promise<string> {
    return fs.realpath(options.root);
  }

  /** Creates the folder when missing; refuses a link or anything that is not a folder, so nothing lands outside the project. */
  async function ensureFolder(path: string): Promise<void> {
    try {
      const stats = await fs.lstat(path);
      if (stats.isSymbolicLink() || !stats.isDirectory()) throw new SnapshotError(`The snapshot folder ${path} is not a plain folder`);
    } catch (error) {
      if (error instanceof SnapshotError) throw error;
      if (codeOf(error) !== "ENOENT") throw error;
      await fs.mkdir(path);
    }
  }

  async function storage(): Promise<{ blobs: string; turns: string; safety: string }> {
    let current = await rootReal();
    for (const part of STORAGE_PARTS) {
      current = joinPath(current, part);
      await ensureFolder(current);
    }
    const [blobs, turns, safety] = ["blobs", "turns", "safety"].map((name) => joinPath(current, name)) as [string, string, string];
    for (const folder of [blobs, turns, safety]) await ensureFolder(folder);
    return { blobs, turns, safety };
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

  /** Writes through a temporary name so a reader never sees half a file. */
  async function writeAtomic(path: string, bytes: Uint8Array): Promise<void> {
    const temp = `${path}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(temp, bytes, { exclusive: true, mode: 0o600 });
      await fs.rename(temp, path);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function readManifests(folder: string): Promise<Manifest[]> {
    const found: Manifest[] = [];
    for (const entry of await fs.readdir(folder)) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const id = entry.name.slice(0, -".json".length);
      if (!isTurnId(id)) continue;
      const manifest = parseManifest(new TextDecoder().decode(await fs.readFile(joinPath(folder, entry.name))), id);
      if (manifest !== null) found.push(manifest);
    }
    return found;
  }

  async function walk(): Promise<Walked> {
    const base = await rootReal();
    const out: Walked = { files: [], dirs: [] };
    async function visit(dir: string, prefix: string): Promise<void> {
      const entries = (await fs.readdir(dir)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        const lower = entry.name.toLowerCase();
        if (EXCLUDED_ANYWHERE.includes(lower) || (prefix === "" && EXCLUDED_AT_ROOT.includes(lower))) continue;
        if (entry.name.startsWith(TEMP_PREFIX) || entry.isSymbolicLink()) continue;
        const path = prefix + entry.name;
        if (!parseRelPath(path).ok) continue;
        const full = joinPath(dir, entry.name);
        if (entry.isDirectory()) {
          out.dirs.push(path as RelPath);
          await visit(full, `${path}/`);
        } else if (entry.isFile()) {
          out.files.push({ path: path as RelPath, full });
        }
      }
    }
    await visit(base, "");
    return out;
  }

  /** Copies the project into a manifest. Throws a `SnapshotError` or the file system's error when anything fails. */
  async function buildManifest(kind: Manifest["kind"], turnId: string, seq: number, blobs: string, previous: Manifest | null): Promise<{ manifest: Manifest; unprotected: RelPath[] }> {
    const now = clock.now();
    const walked = await walk();
    const files = new Map<RelPath, ManifestFile>();
    const unprotected: RelPath[] = [];
    let protectedFiles = 0;
    let newBytes = 0;

    for (const { path, full } of walked.files) {
      const stats = await fs.lstat(full);
      const base = { size: stats.size, mtimeMs: stats.mtimeMs, mode: stats.mode };
      const skip = () => {
        files.set(path, { ...base, hash: null, undoable: false });
        unprotected.push(path);
      };
      if (protectedFiles >= limits.maxFiles || stats.size > limits.maxFileBytes) {
        skip();
        continue;
      }

      let hash: ContentHash | null = null;
      let bytes: Uint8Array | null = null;
      const before = previous?.files.get(path);
      const trusted =
        before !== undefined &&
        before.hash !== null &&
        before.size === stats.size &&
        before.mtimeMs === stats.mtimeMs &&
        before.mtimeMs < previous!.createdAt - RACY_WINDOW_MS;
      if (trusted && before.hash !== null && (await exists(joinPath(blobs, blobName(before.hash))))) {
        hash = before.hash;
      } else {
        try {
          bytes = await fs.readFile(full);
        } catch (error) {
          throw new SnapshotError(`Could not read ${path}: ${errorText(error)}`);
        }
        hash = await hashBytes(bytes);
      }

      const blobPath = joinPath(blobs, blobName(hash));
      if (!(await exists(blobPath))) {
        const content = bytes ?? (await fs.readFile(full));
        if (newBytes + content.length > limits.maxNewBytes) {
          skip();
          continue;
        }
        try {
          await writeAtomic(blobPath, content);
        } catch (error) {
          throw new SnapshotError(`Could not store a copy of ${path}: ${errorText(error)}`);
        }
        newBytes += content.length;
      }
      protectedFiles += 1;
      files.set(path, { ...base, size: bytes?.length ?? stats.size, hash, undoable: true });
    }

    const manifest: Manifest = {
      kind,
      turnId,
      seq,
      createdAt: now,
      state: "applied",
      files,
      dirs: walked.dirs,
      partial: unprotected.length > 0,
      changes: null,
    };
    return { manifest, unprotected };
  }

  async function latestTurn(turns: string): Promise<{ previous: Manifest | null; nextSeq: number }> {
    const all = await readManifests(turns);
    const previous = all.reduce<Manifest | null>((best, candidate) => (best === null || candidate.seq > best.seq ? candidate : best), null);
    return { previous, nextSeq: (previous?.seq ?? 0) + 1 };
  }

  return {
    capture(turnId) {
      return exclusive(async (): Promise<Result<{ partial: boolean; unprotected: RelPath[] }, { message: string }>> => {
        try {
          if (!isTurnId(turnId)) throw new SnapshotError(`"${turnId}" is not a valid turn id`);
          const { blobs, turns } = await storage();
          const manifestPath = joinPath(turns, `${turnId}.json`);
          if (await exists(manifestPath)) throw new SnapshotError(`A snapshot for turn ${turnId} already exists`);
          const { previous, nextSeq } = await latestTurn(turns);
          const { manifest, unprotected } = await buildManifest("turn", turnId, nextSeq, blobs, previous);
          await writeAtomic(manifestPath, new TextEncoder().encode(serializeManifest(manifest)));
          return { ok: true, value: { partial: manifest.partial, unprotected } };
        } catch (error) {
          return { ok: false, error: { message: `The project snapshot could not be taken: ${errorText(error)}` } };
        }
      });
    },
  };
}

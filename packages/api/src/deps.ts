import type { EventHub, HeartbeatClock } from "./sse.ts";
import type { CompileCoordinator, CompilerPort, ContentHash, FileEntry, RelPath, Result, StatePort, StoreError } from "@caztor/core";

/** A capability probe: whether an optional local tool is usable, its version when known and, when it is not, why. */
export type Probe = () => Promise<{ ok: boolean; version?: string; reason?: string }>;

/** The project files the routes use. The local project store satisfies it; a cloud store could too. */
export interface FileStore {
  list(): Promise<FileEntry[]>;
  /** UTF-8 text up to 2 MB: `too_large` and `not_text` otherwise. */
  readText(path: RelPath): Promise<Result<{ bytes: Uint8Array; hash: ContentHash }, StoreError>>;
  write(
    path: RelPath,
    bytes: Uint8Array,
    expect: ContentHash | null | "any",
  ): Promise<Result<{ hash: ContentHash }, StoreError>>;
  mkdir(path: RelPath): Promise<Result<void, StoreError>>;
  /** Files and folders. Never replaces an existing entry. */
  rename(from: RelPath, to: RelPath): Promise<Result<void, StoreError>>;
  /** A folder with content needs `recursive: true`. */
  remove(path: RelPath, opts?: { recursive: boolean }): Promise<Result<void, StoreError>>;
}

/** Ports and services the routes need. Routes are added slice by slice. */
export interface ApiDeps {
  /** Shown as the project name; the folder name, never a full path. */
  projectName: string;
  store: FileStore;
  state: StatePort;
  /** Where file and compile events are published for the SSE stream. */
  events: EventHub;
  clock: HeartbeatClock;
  /** The LaTeX engine probe. Until a compiler is wired the engine is reported as unavailable. */
  engine?: Probe;
  /** The compile pipeline. Until it is wired, compile requests are refused with a readable error. */
  compile?: {
    coordinator: CompileCoordinator;
    compiler: Pick<CompilerPort, "available" | "readArtifact">;
  };
  /** The sandbox probe. Until a sandbox is wired it is reported as unavailable. */
  sandbox?: Probe;
}

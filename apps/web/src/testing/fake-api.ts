import type { RelPath } from "@caztor/core";
import { ApiError } from "../api/client.ts";
import type { ApiClient, FileEntry, ServerEvent, Session, Settings } from "../api/types.ts";

export interface FakeApiInit {
  projectName?: string;
  settings?: Partial<Settings>;
  files?: FileEntry[];
  /** Text of the files that can be opened. */
  contents?: Record<string, string>;
}

export interface FakeApi {
  api: ApiClient;
  /** One line per request, such as `createEntry a.tex file`. */
  calls: string[];
  state: { files: FileEntry[]; settings: Settings };
  /** Makes the next request fail with this error. */
  failNext(error: ApiError): void;
  /** Makes every request fail until `recover` is called. */
  failAll(error: ApiError): void;
  recover(): void;
  /** Changes a file the way another program would: new text and a new hash, without any event. */
  changeOnDisk(path: string, content: string): string;
  /** Removes a file the way another program would: no event, no tree change in the fake's own listing until `listFiles`. */
  removeFromDisk(path: string): void;
  /** The text and hash currently on the fake disk, or undefined. */
  disk(path: string): { content: string; hash: string } | undefined;
  /** Delivers a server event to every subscriber. */
  emit(event: ServerEvent): void;
  /** How many listeners are subscribed right now. */
  subscribers(): number;
}

export const DEFAULT_SETTINGS: Settings = {
  stopOnFirstError: false,
  autoCompile: true,
  sandboxedCompile: false,
  mainFile: null,
  disclosureAcknowledged: true,
};

export function apiError(code: string, message: string, status = 400, path?: string): ApiError {
  return new ApiError({ status, code, message, path });
}

/** An in-memory API for component tests: it keeps the project files and settings and records every call. */
export function createFakeApi(init: FakeApiInit = {}): FakeApi {
  const state = { files: [...(init.files ?? [])], settings: { ...DEFAULT_SETTINGS, ...init.settings } };
  const contents = { ...init.contents };
  const revisions: Record<string, number> = {};
  // A hash belongs to the content, so it survives a rename.
  const hashes: Record<string, string> = {};
  const hashOf = (path: string) => (hashes[path] ??= `sha256:${path}#0`);
  const touch = (path: string) => {
    revisions[path] = (revisions[path] ?? 0) + 1;
    hashes[path] = `sha256:${path}#${revisions[path]}`;
  };
  const calls: string[] = [];
  let next: ApiError | null = null;
  let always: ApiError | null = null;
  const listeners = new Set<(event: ServerEvent) => void>();

  async function begin(call: string): Promise<void> {
    calls.push(call);
    const failure = next ?? always;
    next = null;
    if (failure !== null) throw failure;
  }

  const find = (path: string) => state.files.find((entry) => entry.path === path);
  const missing = (path: string) => apiError("not_found", `"${path}" was not found.`, 404, path);
  const exists = (path: string) => apiError("exists", `"${path}" already exists. Choose another name.`, 409, path);

  const api: ApiClient = {
    async getSession(): Promise<Session> {
      await begin("getSession");
      return {
        project: { name: init.projectName ?? "thesis" },
        engine: { available: false },
        sandbox: { available: false },
        settings: { ...state.settings },
      };
    },
    async patchSettings(patch) {
      await begin(`patchSettings ${JSON.stringify(patch)}`);
      state.settings = { ...state.settings, ...patch };
      return { ...state.settings };
    },
    async listFiles() {
      await begin("listFiles");
      return state.files.map((entry) => ({ ...entry }));
    },
    async readFile(path) {
      await begin(`readFile ${path}`);
      if (find(path) === undefined) throw missing(path);
      return { path, content: contents[path] ?? "", hash: hashOf(path) };
    },
    async writeFile(path, content, baseHash) {
      await begin(`writeFile ${path} ${baseHash ?? "null"}`);
      const entry = find(path);
      if (entry === undefined && baseHash !== null) throw missing(path);
      if (entry !== undefined && baseHash === null) throw exists(path);
      if (entry !== undefined && baseHash !== hashOf(path)) {
        throw new ApiError({ status: 409, code: "conflict", message: `"${path}" changed on disk since it was opened.`, path, currentHash: hashOf(path) });
      }
      if (entry === undefined) state.files.push({ path: path as RelPath, kind: "file", size: content.length });
      contents[path] = content;
      touch(path);
      return { hash: hashOf(path) };
    },
    async createEntry(path, kind) {
      await begin(`createEntry ${path} ${kind}`);
      if (find(path) !== undefined) throw exists(path);
      state.files.push({ path: path as RelPath, kind, size: 0 });
    },
    async renameEntry(from, to) {
      await begin(`renameEntry ${from} ${to}`);
      const entry = find(from);
      if (entry === undefined) throw missing(from);
      if (find(to) !== undefined) throw exists(to);
      for (const path of Object.keys(contents)) {
        if (path === from || path.startsWith(`${from}/`)) {
          const moved = `${to}${path.slice(from.length)}`;
          contents[moved] = contents[path] ?? "";
          revisions[moved] = revisions[path] ?? 0;
          hashes[moved] = hashOf(path);
          delete contents[path];
          delete revisions[path];
          delete hashes[path];
        }
      }
      state.files = state.files.map((file) =>
        file.path === from
          ? { ...file, path: to as RelPath }
          : file.path.startsWith(`${from}/`)
            ? { ...file, path: `${to}${file.path.slice(from.length)}` as RelPath }
            : file,
      );
    },
    async deleteEntry(path, { recursive }) {
      await begin(`deleteEntry ${path} ${recursive ? "recursive" : "plain"}`);
      const entry = find(path);
      if (entry === undefined) throw missing(path);
      const hasContent = state.files.some((file) => file.path.startsWith(`${path}/`));
      if (entry.kind === "dir" && hasContent && !recursive) {
        throw apiError("not_empty", `"${path}" is a folder with content. Confirm to delete it with everything inside.`, 409, path);
      }
      state.files = state.files.filter((file) => file.path !== path && !file.path.startsWith(`${path}/`));
    },
    async uploadFile(path, bytes) {
      await begin(`uploadFile ${path} ${bytes.length}`);
      if (find(path) !== undefined) throw exists(path);
      state.files.push({ path: path as RelPath, kind: "file", size: bytes.length });
    },
    subscribeEvents(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };

  return {
    api,
    calls,
    state,
    failNext: (error) => void (next = error),
    failAll: (error) => void (always = error),
    recover: () => void (always = null),
    changeOnDisk(path, content) {
      contents[path] = content;
      touch(path);
      return hashOf(path);
    },
    removeFromDisk(path) {
      delete contents[path];
      state.files = state.files.filter((entry) => entry.path !== path);
    },
    disk: (path) => (path in contents ? { content: contents[path] ?? "", hash: hashOf(path) } : undefined),
    emit: (event) => listeners.forEach((listener) => listener(event)),
    subscribers: () => listeners.size,
  };
}

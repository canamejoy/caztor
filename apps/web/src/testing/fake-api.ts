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
      return { path, content: contents[path] ?? "", hash: "sha256:fake" };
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
    emit: (event) => listeners.forEach((listener) => listener(event)),
    subscribers: () => listeners.size,
  };
}

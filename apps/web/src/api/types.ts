import type { FileEntry } from "@caztor/core";

export type { FileEntry };

export interface Settings {
  stopOnFirstError: boolean;
  autoCompile: boolean;
  sandboxedCompile: boolean;
  mainFile: string | null;
  disclosureAcknowledged: boolean;
}

export interface Capability {
  available: boolean;
  version?: string;
}

export interface Session {
  project: { name: string };
  engine: Capability;
  sandbox: Capability;
  settings: Settings;
}

export interface FileContent {
  path: string;
  content: string;
  hash: string;
}

/** A server event as read from the stream. The client also emits `stream_resumed` after it had to reconnect. */
export interface ServerEvent {
  id: number | null;
  event: string;
  data: unknown;
}

/**
 * Everything the UI asks of the server. Components receive this interface, so tests replace it with a fake
 * and no running server is needed.
 */
export interface ApiClient {
  getSession(): Promise<Session>;
  patchSettings(patch: Partial<Settings>): Promise<Settings>;
  listFiles(): Promise<FileEntry[]>;
  readFile(path: string): Promise<FileContent>;
  /**
   * Replaces the text of a file if its hash is still `baseHash` (null: the file must not exist yet). A file that
   * changed on disk meanwhile fails with an `ApiError` whose code is `conflict` and whose `currentHash` is the new hash.
   */
  writeFile(path: string, content: string, baseHash: string | null): Promise<{ hash: string }>;
  createEntry(path: string, kind: "file" | "dir"): Promise<void>;
  renameEntry(from: string, to: string): Promise<void>;
  deleteEntry(path: string, options: { recursive: boolean }): Promise<void>;
  uploadFile(path: string, bytes: Uint8Array): Promise<void>;
  /**
   * Streams server events to `listener` until the returned function is called. The connection is read with `fetch`
   * (the token header cannot be sent by `EventSource`) and reopened after a failure; `stream_resumed` tells the
   * listener that events may have been missed in between.
   */
  subscribeEvents(listener: (event: ServerEvent) => void): () => void;
}

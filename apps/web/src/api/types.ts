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

/** A server event as read from the stream. */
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
  createEntry(path: string, kind: "file" | "dir"): Promise<void>;
  renameEntry(from: string, to: string): Promise<void>;
  deleteEntry(path: string, options: { recursive: boolean }): Promise<void>;
  uploadFile(path: string, bytes: Uint8Array): Promise<void>;
}

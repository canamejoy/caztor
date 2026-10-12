import { ApiError } from "../api/client.ts";
import type { ApiClient, FileContent } from "../api/types.ts";

/** Idle time after the last edit before a buffer is saved. */
export const AUTOSAVE_MS = 800;

export type BufferStatus = "saved" | "saving" | "dirty" | "conflict" | "error";

/** What the UI may read about an open file. It never changes after it was handed out. */
export interface BufferView {
  readonly path: string;
  /** The text the user sees, including edits that are not saved. */
  readonly text: string;
  readonly status: BufferStatus;
  /** The hash of the version on disk that `text` is based on. */
  readonly baseHash: string;
  /** A readable message while the status is `error`. */
  readonly error: string | null;
}

export interface SessionSnapshot {
  readonly buffers: ReadonlyMap<string, BufferView>;
  /** The file currently shown in the editor. */
  readonly active: string | null;
}

export interface EditorSessionOptions {
  api: Pick<ApiClient, "writeFile">;
  /** Idle time before autosave; tests keep the default. */
  autosaveMs?: number;
}

interface Buffer {
  path: string;
  text: string;
  /** The text last written to, or read from, disk. */
  savedText: string;
  baseHash: string;
  status: BufferStatus;
  error: string | null;
  cancelTimer: (() => void) | null;
  inFlight: Promise<void> | null;
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message !== "" ? error.message : "The file could not be saved.";
}

/**
 * The documents the user has open: text, the disk version each one is based on, and the save state. It holds
 * no UI; a view reads `getSnapshot()` and calls `edit`. Every file keeps its own buffer, so switching files
 * never loses an edit, and each dirty buffer saves on its own after the idle period.
 */
export class EditorSession {
  private readonly api: Pick<ApiClient, "writeFile">;
  private readonly autosaveMs: number;
  private readonly buffers = new Map<string, Buffer>();
  private readonly listeners = new Set<() => void>();
  private active: string | null = null;
  private snapshot: SessionSnapshot = { buffers: new Map(), active: null };
  private disposed = false;

  constructor(options: EditorSessionOptions) {
    this.api = options.api;
    this.autosaveMs = options.autosaveMs ?? AUTOSAVE_MS;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  getSnapshot = (): SessionSnapshot => this.snapshot;

  get(path: string): BufferView | undefined {
    return this.snapshot.buffers.get(path);
  }

  /** Opens a file read from the server. A buffer that already exists keeps its text, saved or not. */
  open(file: FileContent): void {
    if (this.buffers.has(file.path)) return;
    this.buffers.set(file.path, {
      path: file.path,
      text: file.content,
      savedText: file.content,
      baseHash: file.hash,
      status: "saved",
      error: null,
      cancelTimer: null,
      inFlight: null,
    });
    this.publish();
  }

  /** Chooses the file shown in the editor. A previous file with nothing unsaved is let go; any other keeps its buffer. */
  setActive(path: string | null): void {
    const previous = this.active === null ? undefined : this.buffers.get(this.active);
    this.active = path;
    if (previous !== undefined && previous.path !== path && previous.status === "saved") this.buffers.delete(previous.path);
    this.publish();
  }

  edit(path: string, text: string): void {
    const buffer = this.buffers.get(path);
    if (buffer === undefined || buffer.text === text) return;
    buffer.text = text;
    // While a save is in flight, or the user must resolve a conflict, the state does not change on typing.
    if (buffer.status !== "saving" && buffer.status !== "conflict") {
      this.cancel(buffer);
      if (text === buffer.savedText) {
        buffer.status = "saved";
        buffer.error = null;
      } else {
        buffer.status = "dirty";
        buffer.error = null;
        this.schedule(buffer);
      }
    }
    this.publish();
  }

  /** Saves now. A buffer that is saved, or in conflict, is left alone; one that is saving is awaited. */
  async saveNow(path: string): Promise<void> {
    const buffer = this.buffers.get(path);
    if (buffer === undefined) return;
    if (buffer.inFlight !== null) return buffer.inFlight;
    this.cancel(buffer);
    if (buffer.status !== "dirty" && buffer.status !== "error") return;
    buffer.inFlight = this.save(buffer).finally(() => {
      buffer.inFlight = null;
    });
    return buffer.inFlight;
  }

  async flushAll(): Promise<void> {
    await Promise.all([...this.buffers.keys()].map((path) => this.saveNow(path)));
  }

  /** Follows a rename of a file, or of a folder that contains open files. */
  rename(from: string, to: string): void {
    const moved = [...this.buffers.values()].filter((buffer) => buffer.path === from || buffer.path.startsWith(`${from}/`));
    for (const buffer of moved) this.buffers.delete(buffer.path);
    for (const buffer of moved) {
      buffer.path = `${to}${buffer.path.slice(from.length)}`;
      this.buffers.set(buffer.path, buffer);
    }
    if (this.active !== null && (this.active === from || this.active.startsWith(`${from}/`))) this.active = `${to}${this.active.slice(from.length)}`;
    this.publish();
  }

  /** Drops the buffers of a file, or of a folder, that no longer exist. */
  forget(path: string): void {
    for (const buffer of [...this.buffers.values()]) {
      if (buffer.path !== path && !buffer.path.startsWith(`${path}/`)) continue;
      this.cancel(buffer);
      this.buffers.delete(buffer.path);
    }
    if (this.active !== null && (this.active === path || this.active.startsWith(`${path}/`))) this.active = null;
    this.publish();
  }

  dispose(): void {
    this.disposed = true;
    for (const buffer of this.buffers.values()) this.cancel(buffer);
    this.listeners.clear();
  }

  private schedule(buffer: Buffer): void {
    const timer = setTimeout(() => void this.saveNow(buffer.path), this.autosaveMs);
    buffer.cancelTimer = () => clearTimeout(timer);
  }

  private cancel(buffer: Buffer): void {
    buffer.cancelTimer?.();
    buffer.cancelTimer = null;
  }

  private async save(buffer: Buffer): Promise<void> {
    const sent = buffer.text;
    buffer.status = "saving";
    this.publish();
    try {
      const saved = await this.api.writeFile(buffer.path, sent, buffer.baseHash);
      buffer.baseHash = saved.hash;
      buffer.savedText = sent;
      buffer.error = null;
      if (buffer.text === sent) {
        buffer.status = "saved";
      } else {
        buffer.status = "dirty";
        this.schedule(buffer);
      }
    } catch (error) {
      if (error instanceof ApiError && error.code === "conflict") {
        buffer.status = "conflict";
      } else {
        buffer.status = "error";
        buffer.error = messageOf(error);
      }
    }
    this.publish();
  }

  private publish(): void {
    if (this.disposed) return;
    const buffers = new Map<string, BufferView>();
    for (const buffer of this.buffers.values()) {
      buffers.set(buffer.path, {
        path: buffer.path,
        text: buffer.text,
        status: buffer.status,
        baseHash: buffer.baseHash,
        error: buffer.error,
      });
    }
    this.snapshot = { buffers, active: this.active };
    for (const listener of this.listeners) listener();
  }
}

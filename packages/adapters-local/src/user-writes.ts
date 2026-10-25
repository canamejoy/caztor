import type { ContentHash, RelPath, UserWrite } from "@caztor/core";

/** What the project store reports to: it only pays for hashing while `recording()` is true. */
export interface UserWriteRecorder {
  recording(): boolean;
  /** One change made through the file API: the file's hash before it and after it (null = absent). */
  record(path: RelPath, before: ContentHash | null, after: ContentHash | null): void;
}

export interface UserWriteLog extends UserWriteRecorder {
  /** Starts recording for a turn, discarding anything left from before. */
  begin(): void;
  /** The writes so far, without stopping. */
  peek(): ReadonlyMap<RelPath, UserWrite>;
  /** Stops recording and returns the writes of the turn. */
  end(): ReadonlyMap<RelPath, UserWrite>;
}

/**
 * Remembers which files the user changed through the file API during a turn. The agent writes straight to disk,
 * so everything that arrives here is a user change; the snapshot diff uses it to attribute each changed file.
 */
export function createUserWriteLog(): UserWriteLog {
  let writes: Map<RelPath, UserWrite> | null = null;
  return {
    recording: () => writes !== null,
    record(path, before, after) {
      if (writes === null) return;
      const known = writes.get(path);
      writes.set(path, { first: known === undefined ? before : known.first, last: after });
    },
    begin() {
      writes = new Map();
    },
    peek: () => new Map(writes ?? []),
    end() {
      const done = writes ?? new Map<RelPath, UserWrite>();
      writes = null;
      return done;
    },
  };
}

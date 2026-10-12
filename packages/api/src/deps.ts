import type { StatePort } from "@caztor/core";

/** A capability probe: whether an optional local tool is usable, and its version when known. */
export type Probe = () => Promise<{ ok: boolean; version?: string }>;

/** Ports and services the routes need. Routes are added slice by slice. */
export interface ApiDeps {
  /** Shown as the project name; the folder name, never a full path. */
  projectName: string;
  state: StatePort;
  /** The LaTeX engine probe. Until a compiler is wired the engine is reported as unavailable. */
  engine?: Probe;
  /** The sandbox probe. Until a sandbox is wired it is reported as unavailable. */
  sandbox?: Probe;
}

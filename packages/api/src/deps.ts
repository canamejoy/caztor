import type { EventHub, HeartbeatClock } from "./sse.ts";
import type {
  AgentRunnerPort,
  ChatHistoryPort,
  CompileCoordinator,
  CompilerPort,
  ContentHash,
  CredentialStorePort,
  FileEntry,
  ProjectEntry,
  ProviderId,
  RelPath,
  Result,
  StatePort,
  StoreError,
  TurnService,
} from "@caztor/core";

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

/** Why a project could not be opened. */
export interface ProjectOpenError {
  code: "invalid_path" | "invalid_name" | "exists" | "not_available" | "folder_refused" | "not_found" | "turn_running";
  message: string;
}

/** Ports and services the routes need. Routes are added slice by slice. */
export interface ApiDeps {
  /** Shown as the project name; the folder name, never a full path. */
  projectName: string;
  /** Changes every time a project is opened, so the browser can name the project it means. */
  projectId?: string;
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
  /** Where API keys are stored. Until it is wired, the credential routes answer 503 and api mode cannot be switched on. */
  credentials?: CredentialStorePort;
  /** The projects this server can move to. Until it is wired, the project routes answer 503. */
  projects?: {
    list(): Promise<Array<ProjectEntry & { active: boolean }>>;
    open(path: string): Promise<Result<void, ProjectOpenError>>;
    /** Makes a new project in the papers folder and opens it. */
    create(name: string): Promise<Result<void, ProjectOpenError>>;
  };
  /** Set in a PaperSmith workspace: where its paper is, and making it the way PaperSmith does. */
  papersmith?: {
    status(): Promise<{ main: RelPath; exists: boolean } | null>;
    scaffold(): Promise<Result<string[], { message: string }>>;
  };
  /** The sandbox probe. Until a sandbox is wired it is reported as unavailable. */
  sandbox?: Probe;
  /** The provider agents and the chat. Until they are wired, providers are listed as unavailable and chat requests are refused. */
  agents?: {
    turns: TurnService;
    history: ChatHistoryPort;
    /** One adapter per provider that has one; a provider without an adapter is listed as unavailable. */
    runners: Partial<Record<ProviderId, AgentRunnerPort>>;
    /** The turn whose undo is available now (the top of the undo stack), or null. */
    undoable(): Promise<Result<string | null, { message: string }>>;
  };
}

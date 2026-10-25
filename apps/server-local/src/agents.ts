import {
  createChatHistory,
  createProvisioner,
  createSnapshotStore,
  defaultAgentsDir,
  type FileSystem,
  type ProjectStore,
  type UserWriteLog,
} from "@caztor/adapters-local";
import type { ApiDeps } from "@caztor/api";
import { createTurnService, type AgentRunnerPort, type ProviderId, type StatePort } from "@caztor/core";

export interface AgentServicesOptions {
  fs: FileSystem;
  /** Real path of the project folder. */
  root: string;
  /** The same store the file routes use, created with `userWrites`, so a save during a turn is attributed to the user. */
  store: ProjectStore;
  state: StatePort;
  clock: { now(): number; setTimeout(fn: () => void, ms: number): () => void };
  userWrites: UserWriteLog;
  runners: Partial<Record<ProviderId, AgentRunnerPort>>;
  /** Where the shipped agent definitions are; defaults to the repository's `agents` folder. */
  agentsDir?: string;
}

/** Wires the turn service to the real snapshot store, provisioner and chat history of one project. */
export function createAgentServices(options: AgentServicesOptions): NonNullable<ApiDeps["agents"]> {
  const { fs, root, store, state, clock, userWrites, runners } = options;
  const snapshots = createSnapshotStore({
    fs,
    root,
    store,
    clock,
    skipAgentsMd: async () => (await state.load()).provisioned["AGENTS.md"]?.createdByCaztor === true,
  });
  const provisioner = createProvisioner({ fs, root, state, store, agentsDir: options.agentsDir ?? defaultAgentsDir() });
  const history = createChatHistory({ fs, root });
  const turns = createTurnService({
    runners,
    provisioner,
    snapshots,
    state,
    userWrites,
    rescan: () => store.rescan(),
    history,
  });
  return { turns, history, runners, undoable: () => snapshots.undoable() };
}

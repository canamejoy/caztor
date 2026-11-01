import { basename } from "node:path";
import {
  createNodeSpawner,
  createProjectStore,
  createUserWriteLog,
  createStateStore,
  createSandbox,
  createTectonicCompiler,
  nodeDirectoryWatcher,
  systemClock,
  type DirectoryWatcher,
  type FileSystem,
  type ProcessSpawner,
  createAgentsMdVisibility,
  createCredentialStore,
  credentialConfigHome,
  createAntigravityRunner,
  createClaudeRunner,
  createOpencodeRunner,
  createCodexRunner,
} from "@caztor/adapters-local";
import { createApp, createEventHub, resolveLaunchToken } from "@caztor/api";
import { createCompileCoordinator, type AgentRunnerPort, type ProviderId } from "@caztor/core";
import { createAgentServices } from "./agents.ts";
import { bindWithFallback, DEFAULT_PORT, LOOPBACK, type ListenFn } from "./listen.ts";
import { registerStatic } from "./static.ts";

export interface ServerOptions {
  /** The project folder, as given on the command line. */
  projectDir: string;
  /** Absolute path of the built web app. */
  webRoot: string;
  env: Readonly<Record<string, string | undefined>>;
  fs: FileSystem;
  listen: ListenFn;
  startPort?: number;
  /** Reports file system changes in the project folder. Tests replace it; the default is recursive `fs.watch`. */
  watcher?: DirectoryWatcher;
  /** Starts the LaTeX engine. Tests replace it; the default spawns real processes without a shell. */
  spawner?: ProcessSpawner;
  /** The provider adapters. Tests pass fakes; no real adapter exists yet, so by default every provider is listed as unavailable. */
  runners?: Partial<Record<ProviderId, AgentRunnerPort>>;
  /** Where the shipped agent definitions are; defaults to the repository's `agents` folder. */
  agentsDir?: string;
}

export interface RunningServer {
  port: number;
  url: string;
  token: string;
  /** Real path of the project folder. */
  root: string;
  close(): Promise<void>;
}

/** The project folder's real path, or a readable error. */
async function resolveProjectRoot(fs: FileSystem, projectDir: string): Promise<string> {
  let root: string;
  try {
    root = await fs.realpath(projectDir);
  } catch {
    throw new Error(`The project folder does not exist: ${projectDir}`);
  }
  if (!(await fs.stat(root)).isDirectory()) throw new Error(`The project path is not a folder: ${projectDir}`);
  return root;
}

/** Starts the local server: loopback only, one project, token kept in memory. */
export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const root = await resolveProjectRoot(options.fs, options.projectDir);
  const token = resolveLaunchToken(options.env);

  // The Host allowlist needs the bound port, so the listener starts first and the app is attached right after.
  let app: { fetch(request: Request): Response | Promise<Response> } | undefined;
  const listener = await bindWithFallback(
    options.listen,
    (request) => app?.fetch(request) ?? new Response("starting", { status: 503 }),
    options.startPort ?? DEFAULT_PORT,
  );
  const authority = [`${LOOPBACK}:${listener.port}`, `localhost:${listener.port}`];
  const events = createEventHub();
  const state = createStateStore({ fs: options.fs, root });
  // AGENTS.md is hidden from the tree, the file API and the watcher only while the project state says Caztor created it.
  const agentsMdCreatedByCaztor = createAgentsMdVisibility({ fs: options.fs, root, state });
  // The store tells this log about every save made through the file API, so a turn can tell the user's edits from the agent's.
  const userWrites = createUserWriteLog();
  const store = createProjectStore({
    fs: options.fs,
    root,
    userWrites,
    watcher: options.watcher ?? nodeDirectoryWatcher,
    clock: systemClock,
    agentsMdCreatedByCaztor,
  });
  // The engine receives only the allowlisted part of this environment; nothing else leaves the server process.
  const spawner = options.spawner ?? createNodeSpawner();
  // The opt-in bubblewrap sandbox: probed on demand, used only for projects that turned it on.
  const sandbox = createSandbox({ spawner, clock: systemClock, fs: options.fs, root, env: options.env });
  const compiler = createTectonicCompiler({
    spawner,
    sandbox,
    clock: systemClock,
    fs: options.fs,
    root,
    store,
    parentEnv: options.env,
  });
  const coordinator = createCompileCoordinator({ compiler });
  // API keys live outside every project, in the user's configuration area; without a usable home folder there is no store.
  const configHome = credentialConfigHome(options.env);
  const credentials = configHome === null ? undefined : createCredentialStore({ fs: options.fs, configHome, uid: process.getuid?.() ?? null });
  const agents = createAgentServices({
    fs: options.fs,
    root,
    store,
    state,
    clock: systemClock,
    userWrites,
    ...(credentials === undefined ? {} : { credentials }),
    runners: options.runners ?? {
      opencode: createOpencodeRunner({
        fs: options.fs,
        spawner,
        clock: systemClock,
        root,
        env: options.env,
        ...(credentials === undefined ? {} : { credentials }),
        projectConfigConfirmed: async (fingerprint) => (await state.load()).projectCliConfigTrusted.opencode === fingerprint,
      }),
      codex: createCodexRunner({ fs: options.fs, spawner, clock: systemClock, root, env: options.env, ...(credentials === undefined ? {} : { credentials }) }),
      claude: createClaudeRunner({
        fs: options.fs,
        spawner,
        clock: systemClock,
        root,
        env: options.env,
        ...(credentials === undefined ? {} : { credentials }),
        projectConfigConfirmed: async (fingerprint) => (await state.load()).projectCliConfigTrusted.claude === fingerprint,
      }),
      antigravity: createAntigravityRunner({
        fs: options.fs,
        spawner,
        clock: systemClock,
        root,
        env: options.env,
        ...(credentials === undefined ? {} : { credentials }),
        projectConfigConfirmed: async (fingerprint) => (await state.load()).projectCliConfigTrusted.antigravity === fingerprint,
      }),
    },
    ...(options.agentsDir === undefined ? {} : { agentsDir: options.agentsDir }),
  });
  const built = createApp(
    {
      projectName: basename(root),
      store,
      state,
      events,
      clock: systemClock,
      engine: () => compiler.available(),
      sandbox: () => sandbox.probe(),
      compile: { coordinator, compiler },
      agents,
      ...(credentials === undefined ? {} : { credentials }),
    },
    { token, allowedHosts: authority, allowedOrigins: authority.map((host) => `http://${host}`) },
  );
  registerStatic(built, { webRoot: options.webRoot, fs: options.fs, token });
  app = built;
  // Changes made outside the editor (an agent, another program) reach the browser as `file_changed` events.
  const stopWatching = store.watch((change) => void events.publish("file_changed", change));

  return {
    port: listener.port,
    url: `http://${LOOPBACK}:${listener.port}`,
    token,
    root,
    close: async () => {
      stopWatching();
      // A running turn is stopped (its process group killed) before the server goes away.
      await agents.turns.shutdown();
      // A running compile is stopped (its process group killed) before the server goes away.
      await coordinator.shutdown();
      await listener.close();
    },
  };
}

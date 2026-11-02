import { randomUUID } from "node:crypto";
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
  createProjectCatalog,
  credentialConfigHome,
  papersDirOf,
  createAntigravityRunner,
  createClaudeRunner,
  createOpencodeRunner,
  createCodexRunner,
} from "@caztor/adapters-local";
import { createApp, createEventHub, resolveLaunchToken, type ApiDeps, type EventHub, type ProjectOpenError } from "@caztor/api";
import { createCompileCoordinator, type AgentRunnerPort, type CredentialStorePort, type ProjectEntry, type ProviderId, type Result } from "@caztor/core";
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
  /** Real path of the open project folder. */
  readonly root: string;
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

interface ProjectRuntime {
  root: string;
  app: { fetch(request: Request): Response | Promise<Response> };
  turnRunning(): boolean;
  /** Stops what runs for this project. The listener and the open event streams belong to the server. */
  close(): Promise<void>;
}

interface Shared {
  options: ServerOptions;
  token: string;
  authority: string[];
  events: EventHub;
  credentials: CredentialStorePort | undefined;
  projects: NonNullable<ApiDeps["projects"]>;
}

/** Everything bound to one project folder. */
function createProjectRuntime(root: string, shared: Shared): ProjectRuntime {
  const { options, token, authority, events, credentials } = shared;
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
  const projectId = randomUUID();
  const built = createApp(
    {
      projectName: basename(root),
      projectId,
      store,
      state,
      events,
      clock: systemClock,
      engine: () => compiler.available(),
      sandbox: () => sandbox.probe(),
      compile: { coordinator, compiler },
      agents,
      projects: shared.projects,
      ...(credentials === undefined ? {} : { credentials }),
    },
    { token, allowedHosts: authority, allowedOrigins: authority.map((host) => `http://${host}`), projectId },
  );
  registerStatic(built, { webRoot: options.webRoot, fs: options.fs, token });
  // Changes made outside the editor (an agent, another program) reach the browser as `file_changed` events.
  const stopWatching = store.watch((change) => void events.publish("file_changed", change));

  return {
    root,
    app: built,
    turnRunning: () => agents.turns.busy(),
    close: async () => {
      stopWatching();
      // A running turn is stopped (its process group killed) before the project goes away.
      await agents.turns.shutdown();
      // A running compile is stopped (its process group killed) before the project goes away.
      await coordinator.shutdown();
    },
  };
}

/** Starts the local server: loopback only, one project at a time, token kept in memory. */
export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const root = await resolveProjectRoot(options.fs, options.projectDir);
  const token = resolveLaunchToken(options.env);

  // The Host allowlist needs the bound port, so the listener starts first and the app is attached right after.
  let runtime: ProjectRuntime | undefined;
  const listener = await bindWithFallback(
    options.listen,
    (request) => runtime?.app.fetch(request) ?? new Response("starting", { status: 503 }),
    options.startPort ?? DEFAULT_PORT,
  );
  const authority = [`${LOOPBACK}:${listener.port}`, `localhost:${listener.port}`];
  const events = createEventHub();
  // API keys live outside every project, in the user's configuration area; without a usable home folder there is no store.
  const configHome = credentialConfigHome(options.env);
  const credentials = configHome === null ? undefined : createCredentialStore({ fs: options.fs, configHome, uid: process.getuid?.() ?? null });
  const catalog = createProjectCatalog({ fs: options.fs, papersDir: papersDirOf(options.env), configHome });
  const home = options.env["HOME"];

  async function openProject(wanted: string): Promise<Result<void, ProjectOpenError>> {
    const path = wanted === "~" || wanted.startsWith("~/") ? `${home ?? ""}${wanted.slice(1)}` : wanted;
    if (!path.startsWith("/")) return { ok: false, error: { code: "invalid_path", message: 'The folder must be a full path, for example "~/papers/my-paper".' } };
    let next: string;
    try {
      next = await resolveProjectRoot(options.fs, path);
    } catch (error) {
      return { ok: false, error: { code: "not_found", message: error instanceof Error ? error.message : "The folder does not exist." } };
    }
    // Caztor writes its own files in a project and shows all of it, so the home folder, what holds it, and its hidden folders are never a project.
    const realHome = home === undefined ? null : await options.fs.realpath(home).catch(() => null);
    const holdsHome = next === "/" || (realHome !== null && (realHome === next || realHome.startsWith(`${next}/`)));
    const hiddenInHome = realHome !== null && next.startsWith(`${realHome}/`) && next.slice(realHome.length + 1).split("/").some((part) => part.startsWith("."));
    if (holdsHome || hiddenInHome) return { ok: false, error: { code: "folder_refused", message: "Open a project folder, not your home, root or a hidden folder." } };
    const current = runtime;
    if (current === undefined || next === current.root) return { ok: true, value: undefined };
    if (current.turnRunning()) return { ok: false, error: { code: "turn_running", message: "Stop the running turn before opening another project." } };
    runtime = createProjectRuntime(next, shared);
    // Pages hear first, so none keeps working on the folder that is closing.
    events.publish("project_changed", { name: basename(next) });
    await catalog.remember(next);
    await current.close().catch(() => {});
    return { ok: true, value: undefined };
  }

  // One switch at a time, so two requests cannot both replace the running project.
  let switching: Promise<unknown> = Promise.resolve();
  const shared: Shared = {
    options,
    token,
    authority,
    events,
    credentials,
    projects: {
      list: async () => {
        const active = runtime?.root ?? root;
        const listed = await catalog.list();
        const self = listed.some((entry) => entry.path === active) ? [] : [await catalog.describe(active)];
        return [...self.filter((entry): entry is ProjectEntry => entry !== null), ...listed]
          .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path))
          .map((entry) => ({ ...entry, active: entry.path === active }));
      },
      open: (path) => {
        const opened = switching.then(() => openProject(path));
        switching = opened.catch(() => {});
        return opened;
      },
    },
  };
  runtime = createProjectRuntime(root, shared);

  return {
    port: listener.port,
    url: `http://${LOOPBACK}:${listener.port}`,
    token,
    get root() {
      return runtime?.root ?? root;
    },
    close: async () => {
      await switching.catch(() => {});
      await runtime?.close();
      await listener.close();
    },
  };
}

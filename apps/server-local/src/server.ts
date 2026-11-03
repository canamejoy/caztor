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
  scaffoldPaper,
  createAntigravityRunner,
  createClaudeRunner,
  createOpencodeRunner,
  createPiRunner,
  createCodexRunner,
} from "@caztor/adapters-local";
import { createApp, createEventHub, resolveLaunchToken, type ApiDeps, type EventHub, type ProjectOpenError } from "@caztor/api";
import { createCompileCoordinator, PAPERSMITH_MAIN, type AgentRunnerPort, type CredentialStorePort, type ProjectEntry, type ProviderId, type RelPath, type Result } from "@caztor/core";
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

/** A plain folder name: nothing that could leave the papers folder, hide it, or read as an option. */
const PROJECT_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,99}$/u;
const STARTER_TEX = "\\documentclass{article}\n\\begin{document}\nStart writing here.\n\\end{document}\n";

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
  isWorkspace(root: string): Promise<boolean>;
  titleOf(root: string): Promise<string | undefined>;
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
      // Pi needs no trust gate: `-na` keeps it from loading the project's `.pi/`, which belongs to PaperSmith.
      pi: createPiRunner({ fs: options.fs, spawner, clock: systemClock, root, env: options.env, ...(credentials === undefined ? {} : { credentials }) }),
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
      papersmith: {
        status: async () =>
          (await shared.isWorkspace(root))
            ? { main: PAPERSMITH_MAIN as RelPath, exists: await options.fs.stat(`${root}/${PAPERSMITH_MAIN}`).then((stats) => !stats.isDirectory(), () => false) }
            : null,
        scaffold: async () => scaffoldPaper(options.fs, root, await shared.titleOf(root)),
      },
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
  const papersDir = papersDirOf(options.env);
  const catalog = createProjectCatalog({ fs: options.fs, papersDir, configHome });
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

  async function createProject(name: string): Promise<Result<void, ProjectOpenError>> {
    if (!PROJECT_NAME.test(name)) return { ok: false, error: { code: "invalid_name", message: "Use a name of up to 100 letters, digits, spaces, dots, dashes or underscores, starting with a letter or digit." } };
    if (papersDir === null) return { ok: false, error: { code: "not_available", message: "Caztor cannot tell where your papers folder is." } };
    if (runtime?.turnRunning() === true) return { ok: false, error: { code: "turn_running", message: "Stop the running turn before creating a project." } };
    const folder = `${papersDir}/${name}`;
    const cannotCreate: Result<void, ProjectOpenError> = { ok: false, error: { code: "not_available", message: `The project could not be created in ${papersDir}.` } };
    try {
      await options.fs.mkdir(papersDir, { recursive: true });
    } catch {
      return cannotCreate;
    }
    try {
      // Not recursive: an existing folder is an error, so nothing of it is touched.
      await options.fs.mkdir(folder);
    } catch (error) {
      return (error as { code?: unknown }).code === "EEXIST" ? { ok: false, error: { code: "exists", message: `A project named "${name}" already exists.` } } : cannotCreate;
    }
    try {
      await options.fs.writeFile(`${folder}/main.tex`, new TextEncoder().encode(STARTER_TEX), { exclusive: true });
    } catch {
      // This call made the folder, so a retry must not find it in the way.
      await options.fs.rm(folder, { recursive: true, force: true }).catch(() => {});
      return cannotCreate;
    }
    return openProject(folder);
  }

  // One switch at a time, so two requests cannot both replace the running project.
  let switching: Promise<unknown> = Promise.resolve();
  const oneAtATime = (step: () => Promise<Result<void, ProjectOpenError>>) => {
    const done = switching.then(step);
    switching = done.catch(() => {});
    return done;
  };
  const shared: Shared = {
    options,
    token,
    authority,
    events,
    credentials,
    isWorkspace: async (folder) => (await catalog.describe(folder))?.kind === "papersmith",
    titleOf: async (folder) => (await catalog.describe(folder))?.title,
    projects: {
      list: async () => {
        const active = runtime?.root ?? root;
        const listed = await catalog.list();
        const self = listed.some((entry) => entry.path === active) ? [] : [await catalog.describe(active)];
        return [...self.filter((entry): entry is ProjectEntry => entry !== null), ...listed]
          .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path))
          .map((entry) => ({ ...entry, active: entry.path === active }));
      },
      open: (path) => oneAtATime(() => openProject(path)),
      create: (name) => oneAtATime(() => createProject(name)),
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

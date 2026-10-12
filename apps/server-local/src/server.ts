import { basename } from "node:path";
import { createProjectStore, createStateStore, systemClock, type FileSystem } from "@caztor/adapters-local";
import { createApp, createEventHub, resolveLaunchToken } from "@caztor/api";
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
  const built = createApp(
    {
      projectName: basename(root),
      store: createProjectStore({ fs: options.fs, root }),
      state: createStateStore({ fs: options.fs, root }),
      events: createEventHub(),
      clock: systemClock,
    },
    { token, allowedHosts: authority, allowedOrigins: authority.map((host) => `http://${host}`) },
  );
  registerStatic(built, { webRoot: options.webRoot, fs: options.fs, token });
  app = built;

  return { port: listener.port, url: `http://${LOOPBACK}:${listener.port}`, token, root, close: () => listener.close() };
}

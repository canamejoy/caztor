import type { LoginMethod, LoginRelayPort, LoginStartError, LoginView, ProviderId, Result, TurnUser } from "@caztor/core";
import { terminalArgs, terminalProgram, type AgentSandbox } from "../agent-sandbox.ts";
import type { Clock, FileSystem, ProcessSpawner, SpawnSpec } from "../infra.ts";
import { resolveBinary } from "../providers/resolve-binary.ts";
import { run } from "../sandbox.ts";
import { collaboratorEnv } from "../user-home.ts";
import { createLoginSession, type LoginSession } from "./session.ts";

/** How a sign-in is told to be done when the CLI does not exit after it. */
type Check = "pi_auth_file" | "agy_models";

interface Method extends LoginMethod {
  binary: string;
  args: readonly string[];
  terminal: boolean;
  autoInput?: string;
  check?: Check;
}

/** Pi's flags that keep it from loading anything of the project or its own extensions while it only signs in. */
const PI_QUIET = ["-na", "-ne", "--no-mcp", "-ns", "-np", "--no-themes", "-nc"];

/**
 * The sign-in of each CLI, as observed with an empty home: claude prints a URL with a public redirect and reads the
 * pasted code from stdin; codex and opencode (headless ChatGPT) print a link and a device code and poll; Pi signs in
 * only from its TUI (`/login`); agy prints its OAuth menu when it starts signed out and reads the code from /dev/tty.
 */
const METHODS: Readonly<Record<ProviderId, readonly Method[]>> = {
  claude: [{ id: "subscription", label: "Claude subscription (Pro or Max)", binary: "claude", args: ["auth", "login", "--claudeai"], terminal: false }],
  codex: [{ id: "device", label: "ChatGPT account (device code)", binary: "codex", args: ["login", "--device-auth"], terminal: false }],
  opencode: [
    { id: "chatgpt", label: "ChatGPT Pro/Plus (device code)", binary: "opencode", args: ["auth", "login", "-p", "openai", "-m", "ChatGPT Pro/Plus (headless)"], terminal: false },
    { id: "menu", label: "Another provider (opencode's own menu)", binary: "opencode", args: ["auth", "login"], terminal: true },
  ],
  pi: [{ id: "login", label: "Pi's /login", binary: "pi", args: PI_QUIET, terminal: true, autoInput: "/login\r", check: "pi_auth_file" }],
  antigravity: [{ id: "google", label: "Google account", binary: "agy", args: [], terminal: true, check: "agy_models" }],
};

/** How long `agy models` may take to say whether the sign-in worked. */
const CHECK_LIMIT_MS = 20_000;
/** How long the program must be quiet before the opening command is typed. */
const AUTO_INPUT_QUIET_MS = 1_500;

export interface LoginRelayOptions {
  fs: FileSystem;
  spawner: ProcessSpawner;
  clock: Clock;
  /** The open project: where the host's sign-in runs, as a terminal opened there would. */
  root: string;
  /** The server's environment: the host's sign-in gets it as it is; a collaborator's only its harmless part. */
  env: Readonly<Record<string, string | undefined>>;
  /** Runs collaborators' sign-ins. Without it they are refused. */
  sandbox?: AgentSandbox;
  /** The collaborator's private folder, made when missing. */
  homeOf(user: TurnUser): Promise<Result<string, { message: string }>>;
  onSignedIn(user: TurnUser, provider: ProviderId): void;
}

interface Entry {
  provider: ProviderId;
  method: Method;
  session: LoginSession;
}

const keyOf = (user: TurnUser) => (user.role === "host" ? "\u0000host" : user.id);
const defined = (env: Readonly<Record<string, string | undefined>>) => Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));

/** The browser sign-in of every person of one project runtime. */
export function createLoginRelay(options: LoginRelayOptions): LoginRelayPort {
  const { fs, spawner, clock } = options;
  const entries = new Map<string, Entry>();

  /** How to run `args` of the CLI for this person: inside their sandbox, or as the host would. */
  async function place(user: TurnUser, provider: ProviderId, binary: string, args: readonly string[], terminal: boolean): Promise<Result<SpawnSpec, LoginStartError>> {
    if (user.role === "host") {
      const env = defined(options.env);
      if (!terminal) return { ok: true, value: { file: binary, args, cwd: options.root, env } };
      const script = await terminalProgram(fs);
      if (script === null) return { ok: false, error: { code: "unavailable", message: "The system's script program (util-linux) was not found, so this sign-in cannot get a terminal." } };
      return { ok: true, value: { file: script, args: terminalArgs(binary, args), cwd: options.root, env: { ...env, SHELL: "/bin/sh" } } };
    }
    const refuse = (message: string): Result<never, LoginStartError> => ({ ok: false, error: { code: "isolation_failed", message: `Your sign-in was not started because it could not run in the sandbox: ${message}` } });
    if (options.sandbox === undefined) return refuse("this server has no sandbox for collaborators.");
    const home = await options.homeOf(user);
    if (!home.ok) return refuse(home.error.message);
    const wrapper = await options.sandbox.wrapper({ binary, home: home.value, terminal });
    if (!wrapper.ok) return refuse(wrapper.reason);
    return { ok: true, value: wrapper.value({ file: binary, args, cwd: home.value, env: collaboratorEnv(options.env, home.value, provider) }) };
  }

  /** The check of a CLI that stays open after signing in. Its starting point is read now, so an older login does not count. */
  async function checkOf(user: TurnUser, provider: ProviderId, binary: string, method: Method): Promise<(() => Promise<boolean>) | undefined> {
    if (method.check === "pi_auth_file") {
      const home = user.role === "host" ? null : await options.homeOf(user);
      const agentDir = home === null ? (options.env["PI_CODING_AGENT_DIR"] ?? `${options.env["HOME"] ?? ""}/.pi/agent`) : home.ok ? `${home.value}/.pi/agent` : null;
      if (agentDir === null) return undefined;
      // Only whether Pi wrote its auth file since the sign-in started; the file itself is never read.
      const changedAt = async () => (await fs.stat(`${agentDir}/auth.json`).catch(() => null))?.ctimeMs ?? null;
      const before = await changedAt();
      return async () => {
        const now = await changedAt();
        return now !== null && now !== before;
      };
    }
    if (method.check === "agy_models") {
      return async () => {
        const placed = await place(user, provider, binary, ["models"], false);
        if (!placed.ok) return false;
        return (await run(spawner, clock, placed.value, CHECK_LIMIT_MS)).code === 0;
      };
    }
    return undefined;
  }

  function viewOf(entry: Entry): LoginView {
    return { provider: entry.provider, method: entry.method.id, terminal: entry.method.terminal, ...entry.session.view() };
  }

  function own(user: TurnUser, provider: ProviderId): Entry | null {
    const entry = entries.get(keyOf(user));
    return entry !== undefined && entry.provider === provider ? entry : null;
  }

  return {
    methods: (provider) => METHODS[provider].map(({ id, label }) => ({ id, label })),

    async start(user, provider, methodId) {
      const method = methodId === undefined ? METHODS[provider][0] : METHODS[provider].find((candidate) => candidate.id === methodId);
      if (method === undefined) return { ok: false, error: { code: "unknown_method", message: `${provider} has no sign-in method "${methodId ?? ""}".` } };
      // One sign-in per person: a new one ends the one before, whichever provider it was for.
      entries.get(keyOf(user))?.session.cancel("Another sign-in was started.");
      entries.delete(keyOf(user));
      const binary = await resolveBinary(fs, method.binary, options.env["PATH"]);
      if (binary === null) return { ok: false, error: { code: "not_installed", message: `${method.binary} was not found on the host. Ask the host to install it.` } };
      const placed = await place(user, provider, binary, method.args, method.terminal);
      if (!placed.ok) return placed;
      const check = await checkOf(user, provider, binary, method);
      const session = createLoginSession({
        spawner,
        clock,
        spec: placed.value,
        terminal: method.terminal,
        ...(method.autoInput === undefined ? {} : { autoInput: { text: method.autoInput, quietMs: AUTO_INPUT_QUIET_MS } }),
        ...(check === undefined ? {} : { check }),
        onSignedIn: () => options.onSignedIn(user, provider),
      });
      const entry: Entry = { provider, method, session };
      entries.set(keyOf(user), entry);
      return { ok: true, value: viewOf(entry) };
    },

    view(user, provider) {
      const entry = own(user, provider);
      return entry === null ? null : viewOf(entry);
    },

    send(user, provider, input) {
      const entry = own(user, provider);
      if (entry === null) return { ok: false, error: { code: "not_found", message: "There is no sign-in of yours to this provider. Start one first." } };
      const sent = entry.session.send(input);
      return sent.ok ? { ok: true, value: viewOf(entry) } : sent;
    },

    cancel(user, provider) {
      const entry = own(user, provider);
      if (entry === null) return false;
      entry.session.cancel();
      return true;
    },

    async close() {
      const all = [...entries.values()];
      entries.clear();
      for (const entry of all) entry.session.cancel("The project was closed.");
      await Promise.all(all.map((entry) => entry.session.ended));
    },
  };
}

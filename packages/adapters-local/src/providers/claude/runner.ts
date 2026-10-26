import { parseModel } from "@caztor/core";
import type { AgentEvent, AgentRunnerPort, ProviderStatus, TurnRequest } from "@caztor/core";
import { AGENT_NAME } from "../../agent-definition.ts";
import type { ChildHandle, Clock, FileSystem, ProcessSpawner, SpawnSpec } from "../../infra.ts";
import { createLineSplitter } from "../lines.ts";
import { resolveBinary } from "../resolve-binary.ts";
import { createClaudeMapper } from "./mapper.ts";
import type { ClaudeInit } from "./mapper.ts";

/** The tools the agent may have: reading and editing files, nothing that runs a command or reaches the network. */
export const ALLOWED_TOOLS: readonly string[] = ["Read", "Edit", "Write", "Glob", "Grep"];

export type ClaudeIsolationTier = "I1" | "I2" | "I3";
/**
 * The tier is a constant chosen after verifying the flags against the installed CLI, not probed at runtime.
 * I1: no on-disk setting source, no MCP server, no slash commands or skills, and the agent passed inline.
 */
export const CLAUDE_ISOLATION_TIER: ClaudeIsolationTier = "I1";

/** The CLI version the flags and the stream were checked against; an older one gets a warning. */
export const CLAUDE_TESTED_VERSION = "2.1.296";

/** After a stop, SIGINT goes first; SIGTERM follows after `term` ms and SIGKILL `kill` ms after that. */
export const STOP_ESCALATION_MS = { term: 3000, kill: 2000 } as const;
const PROBE_LIMIT_MS = 5000;
/** A process that is still running this long after its result is ended. */
const LINGER_MS = 2000;
const STDERR_TAIL_CHARS = 4096;
const MAX_AGENT_JSON_CHARS = 100_000;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/;

/** Variables the CLI inherits: where to find itself and its credentials, the locale, the network and certificates. */
export const CLAUDE_ENV_NAMES: readonly string[] = [
  "PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS",
];
/**
 * Variables that carry the user's credentials or point the CLI at them. The design lists the whole `ANTHROPIC_` and
 * `CLAUDE_` prefixes, but a server started from inside a Claude Code session also inherits that session's own variables
 * (`CLAUDE_CODE_SESSION_ID`, `CLAUDE_PID`, ...), which must not reach a new session. A turn on the subscription login
 * needs none of them (observed: only PATH, HOME and the locale), so only these are passed.
 */
export const CLAUDE_CREDENTIAL_NAMES: readonly string[] = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CONFIG_DIR",
];

export function buildClaudeEnv(parent: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value !== undefined && (CLAUDE_ENV_NAMES.includes(name) || CLAUDE_CREDENTIAL_NAMES.includes(name))) env[name] = value;
  }
  // The user's own memory for this folder from earlier interactive sessions is not part of the isolated agent.
  env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"] = "1";
  env["NO_COLOR"] = "1";
  return env;
}

export interface ClaudeRunnerOptions {
  fs: FileSystem;
  spawner: ProcessSpawner;
  clock: Clock;
  /** Absolute path of the project folder; the CLI runs there. */
  root: string;
  /** The server's environment; only `buildClaudeEnv` of it reaches the CLI. */
  env: Readonly<Record<string, string | undefined>>;
  tier?: ClaudeIsolationTier;
  /** Tier I2 only: true once the user confirmed that the project's own Claude Code configuration may run. */
  projectConfigConfirmed?: () => Promise<boolean>;
  /** Receives every raw line of the CLI's output; for diagnostics and the opt-in real-CLI test. */
  tap?: (line: string) => void;
}

const BASE_ARGS = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-mode", "acceptEdits"];
const PROJECT_CONFIG_FILES = [".mcp.json", ".claude/settings.json", ".claude/settings.local.json"];

function versionOf(text: string): [number, number, number] | null {
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(text.split("\n")[0] ?? "");
  return found === null ? null : [Number(found[1]), Number(found[2]), Number(found[3])];
}

function isOlder(version: [number, number, number], than: string): boolean {
  const target = versionOf(than)!;
  for (let index = 0; index < 3; index += 1) {
    if (version[index]! !== target[index]!) return version[index]! < target[index]!;
  }
  return false;
}

const failed = (code: Extract<AgentEvent, { type: "error" }>["code"], message: string): AgentEvent[] => [
  { type: "error", code, message },
  { type: "done", reason: "failed" },
];

/**
 * The Claude Code adapter: starts `claude -p` without a shell, with the prompt on stdin and only an allowlisted
 * environment, and turns its stream into normalized events. The agent runs without the user's hooks, MCP servers and
 * instruction files; what `system/init` reports is checked, and a violation ends the turn before the agent acts.
 */
export function createClaudeRunner(options: ClaudeRunnerOptions): AgentRunnerPort {
  const { fs, spawner, clock, root } = options;
  const tier = options.tier ?? CLAUDE_ISOLATION_TIER;
  const env = buildClaudeEnv(options.env);
  let binary: string | null = null;
  let current: ChildHandle | null = null;

  async function locate(): Promise<string | null> {
    binary ??= await resolveBinary(fs, "claude", options.env["PATH"]);
    return binary;
  }

  async function projectConfigFiles(): Promise<string[]> {
    const found: string[] = [];
    for (const name of PROJECT_CONFIG_FILES) {
      try {
        await fs.lstat(`${root}/${name}`);
        found.push(name);
      } catch {
        // Not there.
      }
    }
    return found;
  }

  /** The argument list and the notices that go before the turn, or the events that end it at once. */
  async function prepare(req: TurnRequest): Promise<{ args: string[]; notices: AgentEvent[] } | { stop: AgentEvent[] }> {
    const model = parseModel(req.model);
    if (!model.ok) return { stop: failed("model_unavailable", model.message) };

    const notices: AgentEvent[] = [];
    const tools = req.agent.tools.filter((tool) => ALLOWED_TOOLS.includes(tool));
    const left = req.agent.tools.filter((tool) => !ALLOWED_TOOLS.includes(tool));
    if (left.length > 0) {
      notices.push({ type: "notice", level: "warning", message: `The agent definition lists tools other than file reading and editing (${left.join(", ")}). Caztor left them out.` });
    }
    if (tools.length === 0) return { stop: failed("isolation_failed", "The agent definition has no file reading or editing tool, so the turn was not started.") };

    if (tier === "I2") {
      const files = await projectConfigFiles();
      if (files.length > 0 && !(await (options.projectConfigConfirmed?.() ?? Promise.resolve(false)))) {
        return {
          stop: failed(
            "isolation_failed",
            `This project has its own Claude Code configuration (${files.join(", ")}), which can start programs. Confirm it in the Caztor settings before the agent runs.`,
          ),
        };
      }
    }

    const args = [...BASE_ARGS];
    if (tier === "I1") {
      const agents = JSON.stringify({ [AGENT_NAME]: { description: req.agent.description, prompt: req.agent.prompt, tools } });
      if (agents.length > MAX_AGENT_JSON_CHARS) return { stop: failed("provider_error", "The agent definition is too large to pass to Claude Code.") };
      args.push("--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--tools", tools.join(","), "--agents", agents, "--agent", AGENT_NAME);
    } else if (tier === "I2") {
      args.push("--setting-sources", "project", "--strict-mcp-config", "--disable-slash-commands", "--agent", AGENT_NAME);
    } else {
      args.push("--agent", AGENT_NAME);
      notices.push({
        type: "notice",
        level: "warning",
        message: "Isolation from your Claude Code configuration is unavailable here, so your hooks and servers may run and a turn costs more.",
      });
    }
    if (model.value !== null) args.push("--model", model.value);
    if (req.sessionId !== null && SESSION_ID.test(req.sessionId)) args.push("--resume", req.sessionId);
    return { args, notices };
  }

  function isolationProblem(init: ClaudeInit): string | null {
    const extra = init.tools.filter((tool) => !ALLOWED_TOOLS.includes(tool));
    if (extra.length > 0) return `Claude Code started with tools that Caztor does not allow (${extra.join(", ")}), so the turn was stopped before the agent acted.`;
    if (tier !== "I3" && init.mcpServers.length > 0) {
      return `Claude Code connected MCP servers (${init.mcpServers.map((server) => server.name).join(", ")}), so the turn was stopped before the agent acted.`;
    }
    return null;
  }

  async function* run(req: TurnRequest, signal: AbortSignal): AsyncGenerator<AgentEvent> {
    if (signal.aborted) {
      yield { type: "done", reason: "cancelled" };
      return;
    }
    const prepared = await prepare(req);
    if ("stop" in prepared) {
      yield* prepared.stop;
      return;
    }
    const file = await locate();
    if (file === null) {
      yield* failed("not_installed", "Claude Code was not found on the PATH.");
      return;
    }
    yield* prepared.notices;

    let child: ChildHandle;
    const spec: SpawnSpec = { file, args: prepared.args, cwd: root, env, stdin: req.prompt };
    try {
      child = spawner.spawn(spec);
    } catch {
      yield* failed("not_installed", "Claude Code could not be started. Is it installed?");
      return;
    }
    current = child;

    let exited = false;
    const exit = child.exit.then(
      (result) => ({ result }),
      (error: unknown) => ({ error }),
    );
    const timers: Array<() => void> = [];
    const schedule = (fn: () => void, ms: number) => void timers.push(clock.setTimeout(fn, ms));
    void exit.then(() => {
      exited = true;
      for (const cancel of timers.splice(0)) cancel();
    });
    /** SIGTERM now, SIGKILL later: for a process that must go and has no one waiting on it. */
    const terminate = () => {
      if (exited) return;
      child.killGroup("SIGTERM");
      schedule(() => child.killGroup("SIGKILL"), STOP_ESCALATION_MS.kill);
    };
    const onAbort = () => {
      if (exited) return;
      child.killGroup("SIGINT");
      schedule(() => {
        child.killGroup("SIGTERM");
        schedule(() => child.killGroup("SIGKILL"), STOP_ESCALATION_MS.kill);
      }, STOP_ESCALATION_MS.term);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();

    let stderrTail = "";
    const errors = (async () => {
      const decoder = new TextDecoder();
      try {
        for await (const chunk of child.stderr) stderrTail = (stderrTail + decoder.decode(chunk, { stream: true })).slice(-STDERR_TAIL_CHARS);
      } catch {
        // No error output.
      }
    })();

    const mapper = createClaudeMapper({ root });
    const splitter = createLineSplitter();
    let ended = false;
    /** The events to pass on; after a stop the CLI's own error and done are replaced by one cancelled done. */
    const pass = (events: AgentEvent[]): AgentEvent[] => {
      const out: AgentEvent[] = [];
      for (const event of events) {
        if (signal.aborted && (event.type === "error" || event.type === "done")) continue;
        out.push(event);
        if (event.type === "done") ended = true;
      }
      return out;
    };

    try {
      reading: for await (const chunk of child.stdout) {
        const lines = splitter.push(chunk);
        if (splitter.dropped() > 0) yield* pass(mapper.oversize());
        for (const text of lines) {
          options.tap?.(text);
          const outcome = mapper.feed(text);
          yield* pass(outcome.events);
          if (outcome.init !== undefined) {
            const problem = isolationProblem(outcome.init);
            if (problem !== null) {
              terminate();
              yield* failed("isolation_failed", problem);
              ended = true;
              return;
            }
          }
          if (outcome.fatal) {
            terminate();
            ended = true;
            return;
          }
          if (ended) {
            // The CLI normally exits at once; one that lingers is ended.
            schedule(terminate, LINGER_MS);
            break reading;
          }
        }
      }
      const last = splitter.rest();
      if (!ended && last !== "") yield* pass(mapper.feed(last).events);
      if (ended) return;

      const outcome = await exit;
      await errors;
      if ("error" in outcome && !signal.aborted) {
        yield* failed("not_installed", "Claude Code could not be started. Is it installed?");
        ended = true;
        return;
      }
      yield* pass(mapper.finish({ cancelled: signal.aborted, stderrTail }));
      if (!ended) yield { type: "done", reason: "cancelled" };
      ended = true;
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (current === child) current = null;
      if (!ended && !exited) terminate();
    }
  }

  return {
    provider: "claude",
    isolation: tier,
    runTurn: (req, signal) => run(req, signal),
    forceStop() {
      current?.killGroup("SIGKILL");
    },
    async detect(): Promise<ProviderStatus> {
      binary = null;
      const unavailable = (unavailableReason: string): ProviderStatus => ({ provider: "claude", installed: false, unavailableReason, requiresModel: false });
      const file = await locate();
      if (file === null) return unavailable("Claude Code was not found on the PATH.");
      let child: ChildHandle;
      try {
        child = spawner.spawn({ file, args: ["--version"], cwd: root, env });
      } catch (error) {
        return unavailable(`Claude Code could not be started${error instanceof Error ? `: ${error.message}` : "."}`);
      }
      let output = "";
      let errorOutput = "";
      const read = async (stream: AsyncIterable<Uint8Array>, add: (text: string) => void) => {
        const decoder = new TextDecoder();
        try {
          for await (const chunk of stream) add(decoder.decode(chunk, { stream: true }));
        } catch {
          // Treated as no output.
        }
      };
      const collected = Promise.all([read(child.stdout, (text) => void (output += text)), read(child.stderr, (text) => void (errorOutput += text))]);
      let timedOut = false;
      const cancelLimit = clock.setTimeout(() => {
        timedOut = true;
        child.killGroup("SIGTERM");
      }, PROBE_LIMIT_MS);
      try {
        const result = await child.exit;
        await collected;
        if (timedOut) return unavailable("Claude Code did not answer --version within 5 seconds.");
        if (result.code !== 0) {
          const detail = errorOutput.trim().split("\n").at(-1)?.slice(0, 200) ?? "";
          return unavailable(`Claude Code was found but failed to run (exit code ${result.code ?? "none"})${detail === "" ? "" : `: ${detail}`}`);
        }
        const version = versionOf(output);
        if (version === null) return unavailable(`Claude Code answered --version with output that was not recognised: "${output.trim().split("\n")[0]?.slice(0, 100) ?? ""}"`);
        return {
          provider: "claude",
          installed: true,
          version: version.join("."),
          requiresModel: false,
          ...(isOlder(version, CLAUDE_TESTED_VERSION) ? { versionWarning: `Caztor was tested with Claude Code ${CLAUDE_TESTED_VERSION} or newer; this version may behave differently.` } : {}),
        };
      } catch (error) {
        if (timedOut) return unavailable("Claude Code did not answer --version within 5 seconds.");
        return unavailable(`Claude Code could not be started${error instanceof Error ? `: ${error.message}` : "."}`);
      } finally {
        cancelLimit();
      }
    },
  };
}

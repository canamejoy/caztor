import { parseModel } from "@caztor/core";
import type { AgentEvent, AgentRunnerPort, ProviderStatus, TurnRequest } from "@caztor/core";
import { AGENT_NAME } from "../../agent-definition.ts";
import type { ChildHandle, Clock, FileSystem, ProcessSpawner } from "../../infra.ts";
import { drive, failed, probe, STOP_ESCALATION_MS } from "../drive.ts";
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

export { STOP_ESCALATION_MS };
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

    yield* drive({
      spawner,
      clock,
      spec: { file, args: prepared.args, cwd: root, env, stdin: req.prompt },
      signal,
      mapper: createClaudeMapper({ root }),
      notStarted: "Claude Code could not be started. Is it installed?",
      tap: options.tap,
      check: (outcome) => (outcome.init === undefined ? null : isolationProblem(outcome.init)),
      onChild: (child) => void (current = child),
    });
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
      const probed = await probe({ spawner, clock, file, args: ["--version"], cwd: root, env, label: "Claude Code" });
      if (!probed.ok) return unavailable(probed.reason);
      const version = versionOf(probed.output);
      if (version === null) return unavailable(`Claude Code answered --version with output that was not recognised: "${probed.output.trim().split("\n")[0]?.slice(0, 100) ?? ""}"`);
      return {
        provider: "claude",
        installed: true,
        version: version.join("."),
        requiresModel: false,
        ...(isOlder(version, CLAUDE_TESTED_VERSION) ? { versionWarning: `Caztor was tested with Claude Code ${CLAUDE_TESTED_VERSION} or newer; this version may behave differently.` } : {}),
      };
    },
  };
}

import type { ProviderId } from "./ports.ts";

/**
 * Where each provider's agent definition lives in the project. The two native files sit in reserved folders, so
 * they are reachable only through the provisioner; `AGENTS.md` is shared with the user and carries a marked block.
 */
export const AGENT_TARGETS: Readonly<Record<ProviderId, string>> = {
  claude: ".claude/agents/caztor.md",
  opencode: ".opencode/agents/caztor.md",
  codex: "AGENTS.md",
};

/** Body markers of the block Caztor manages inside `AGENTS.md`. */
export const AGENT_BLOCK_BEGIN = "<!-- caztor:agent:begin -->";
export const AGENT_BLOCK_END = "<!-- caztor:agent:end -->";

export const isAgentTarget = (path: string): boolean => (Object.values(AGENT_TARGETS) as string[]).includes(path);

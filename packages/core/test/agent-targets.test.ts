import { describe, expect, it } from "vitest";
import { AGENT_TARGETS, isAgentTarget, PROVIDER_IDS } from "../src/index.ts";

describe("agent targets", () => {
  it("lists four providers, antigravity last", () => {
    expect([...PROVIDER_IDS]).toEqual(["claude", "opencode", "codex", "antigravity"]);
  });

  it("puts the Antigravity definition at .agents/agents/caztor.md and recognises it as a target", () => {
    expect(AGENT_TARGETS.antigravity).toBe(".agents/agents/caztor.md");
    expect(isAgentTarget(".agents/agents/caztor.md")).toBe(true);
    expect(isAgentTarget(".agents/hooks.json")).toBe(false);
  });
});

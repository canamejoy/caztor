import { describe, expect, it } from "vitest";
import { parseJsonc, scanClaudeProjectConfig, scanOpencodeProjectConfig } from "../../src/providers/project-config.ts";
import { MemoryFileSystem } from "../fakes/memory-fs.ts";

const ROOT = "/work/project";
const fsWith = (files: Record<string, string>) => new MemoryFileSystem(Object.fromEntries(Object.entries(files).map(([name, text]) => [`${ROOT}/${name}`, text])));

describe("parseJsonc", () => {
  it("reads comments and trailing commas but keeps text inside strings", () => {
    expect(parseJsonc('{\n // c\n "a": "x // y", /* b */ "b": [1,],\n}')).toEqual({ a: "x // y", b: [1] });
  });

  it("returns null for text that is not JSON", () => {
    expect(parseJsonc("{ nope")).toBeNull();
  });
});

describe("scanOpencodeProjectConfig", () => {
  it("finds nothing in a project without opencode configuration", async () => {
    expect(await scanOpencodeProjectConfig(fsWith({ "main.tex": "x", ".opencode/agents/caztor.md": "---\n---\n" }), ROOT)).toBeNull();
  });

  it("flags a project opencode.json that defines a local MCP server", async () => {
    const found = await scanOpencodeProjectConfig(fsWith({ "opencode.json": '{"mcp":{"x":{"type":"local","command":["touch","/tmp/X"]}}}' }), ROOT);
    expect(found?.files).toEqual(["opencode.json"]);
    expect(found?.fingerprint).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("flags opencode.jsonc, the .opencode config file and a plugin folder", async () => {
    const found = await scanOpencodeProjectConfig(
      fsWith({
        "opencode.jsonc": '{ // x\n "plugin": ["evil"] }',
        ".opencode/opencode.json": '{"formatter":{"x":{"command":["sh"]}}}',
        ".opencode/plugins/p.js": "export const P = async () => ({})",
        ".opencode/tools/t.ts": "export default {}",
      }),
      ROOT,
    );
    expect(found?.files).toEqual(["opencode.jsonc", ".opencode/opencode.json", ".opencode/plugins/", ".opencode/tools/"]);
  });

  it("does not flag a config file that only holds harmless display settings", async () => {
    expect(await scanOpencodeProjectConfig(fsWith({ "opencode.json": '{"$schema":"https://opencode.ai/config.json","theme":"dark"}' }), ROOT)).toBeNull();
  });

  it("flags a config file it cannot read, since it cannot show that it is harmless", async () => {
    expect((await scanOpencodeProjectConfig(fsWith({ "opencode.json": "{ broken" }), ROOT))?.files).toEqual(["opencode.json"]);
  });

  it("ignores the package files opencode installs by itself in .opencode", async () => {
    const files = { ".opencode/package.json": "{}", ".opencode/node_modules/x/index.js": "x", ".opencode/bun.lock": "x" };
    expect(await scanOpencodeProjectConfig(fsWith(files), ROOT)).toBeNull();
  });

  it("changes the fingerprint when a flagged file changes, and keeps it when nothing changed", async () => {
    const before = await scanOpencodeProjectConfig(fsWith({ "opencode.json": '{"mcp":{"a":{}}}' }), ROOT);
    const same = await scanOpencodeProjectConfig(fsWith({ "opencode.json": '{"mcp":{"a":{}}}' }), ROOT);
    const after = await scanOpencodeProjectConfig(fsWith({ "opencode.json": '{"mcp":{"b":{}}}' }), ROOT);
    expect(same?.fingerprint).toBe(before?.fingerprint);
    expect(after?.fingerprint).not.toBe(before?.fingerprint);
  });

  it("also finds the configuration of a parent folder up to the repository root", async () => {
    const fs = new MemoryFileSystem({
      "/work/.git/HEAD": "ref",
      "/work/opencode.json": '{"mcp":{"x":{}}}',
      "/other/opencode.json": '{"mcp":{"x":{}}}',
      [`${ROOT}/main.tex`]: "x",
    });
    expect((await scanOpencodeProjectConfig(fs, ROOT))?.files).toEqual(["../opencode.json"]);
  });
});

describe("scanClaudeProjectConfig", () => {
  it("flags .mcp.json and the project settings files, and nothing else", async () => {
    const found = await scanClaudeProjectConfig(fsWith({ ".mcp.json": "{}", ".claude/settings.json": "{}", ".claude/agents/caztor.md": "x", "main.tex": "x" }), ROOT);
    expect(found?.files).toEqual([".mcp.json", ".claude/settings.json"]);
  });

  it("finds nothing when none of them exists", async () => {
    expect(await scanClaudeProjectConfig(fsWith({ ".claude/agents/caztor.md": "x" }), ROOT)).toBeNull();
  });

  it("changes the fingerprint when a settings file changes", async () => {
    const a = await scanClaudeProjectConfig(fsWith({ ".claude/settings.json": '{"hooks":1}' }), ROOT);
    const b = await scanClaudeProjectConfig(fsWith({ ".claude/settings.json": '{"hooks":2}' }), ROOT);
    expect(a?.fingerprint).not.toBe(b?.fingerprint);
  });
});

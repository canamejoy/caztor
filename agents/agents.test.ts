import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const folder = fileURLToPath(new URL("./", import.meta.url));
const PROVIDERS = ["claude", "opencode", "codex"] as const;
type Provider = (typeof PROVIDERS)[number];

/** Codex stops reading project instructions at 32 KiB by default. */
const CODEX_INSTRUCTION_LIMIT = 32 * 1024;

const read = (provider: Provider) => readFileSync(`${folder}${provider}.md`, "utf8");

type Scalar = string;
type Frontmatter = Record<string, Scalar | Record<string, Scalar>>;

/** The flat `key: value` frontmatter these files use, with one level of nested keys. Null without a frontmatter block. */
function parseFrontmatter(text: string): { data: Frontmatter; body: string } | null {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (match === null) return null;
  const data: Frontmatter = {};
  let nested: Record<string, Scalar> | null = null;
  for (const line of (match[1] ?? "").split("\n")) {
    const child = /^ {2}([A-Za-z_]+): (.*)$/.exec(line);
    if (child !== null && nested !== null) {
      nested[child[1] as string] = child[2] as string;
      continue;
    }
    const top = /^([A-Za-z_]+):(?: (.*))?$/.exec(line);
    if (top === null) throw new Error(`Unsupported frontmatter line: ${line}`);
    if (top[2] === undefined || top[2] === "") {
      nested = {};
      data[top[1] as string] = nested;
    } else {
      nested = null;
      data[top[1] as string] = top[2];
    }
  }
  return { data, body: text.slice(match[0].length) };
}

const SHARED_START = "\n## Role\n";
const PROVIDER_START = "\n## Provider characteristics\n";

const sharedSection = (text: string) => text.slice(text.indexOf(SHARED_START));
const providerSection = (text: string) => text.slice(text.indexOf(PROVIDER_START), text.indexOf(SHARED_START));

describe("agent definitions", () => {
  it("ships exactly one definition per provider", () => {
    const shipped = readdirSync(folder)
      .filter((name) => name.endsWith(".md"))
      .sort();
    expect(shipped).toEqual(["claude.md", "codex.md", "opencode.md"]);
  });

  describe("claude", () => {
    const parsed = parseFrontmatter(read("claude"));

    it("starts with frontmatter that has the required fields and the file tool allowlist", () => {
      expect(parsed).not.toBeNull();
      const data = parsed?.data ?? {};
      expect(data["name"]).toBe("caztor");
      expect(typeof data["description"] === "string" && data["description"].length > 20).toBe(true);
      expect(data["tools"]).toBe("Read, Edit, Write, Glob, Grep");
    });

    it("keeps the name within the documented limits and the description free of a YAML-breaking colon", () => {
      const data = parsed?.data ?? {};
      const name = String(data["name"]);
      expect(name.length).toBeLessThanOrEqual(256);
      expect(name).not.toContain(":");
      expect(String(data["description"])).not.toMatch(/: |:$/);
    });

    it("has no marker comment before the frontmatter", () => {
      expect(read("claude").startsWith("---\n")).toBe(true);
    });
  });

  describe("opencode", () => {
    const parsed = parseFrontmatter(read("opencode"));

    it("starts with frontmatter that has a description and the primary mode", () => {
      expect(parsed).not.toBeNull();
      const data = parsed?.data ?? {};
      expect(typeof data["description"] === "string" && data["description"].length > 20).toBe(true);
      expect(data["mode"]).toBe("primary");
      expect(String(data["description"])).not.toMatch(/: |:$/);
    });

    it("allows editing and denies commands, web access and folders outside the project", () => {
      expect(parsed?.data["permission"]).toEqual({
        edit: "allow",
        bash: "deny",
        webfetch: "deny",
        external_directory: "deny",
      });
    });

    it("has no marker comment before the frontmatter", () => {
      expect(read("opencode").startsWith("---\n")).toBe(true);
    });
  });

  describe("codex", () => {
    it("is plain Markdown without frontmatter, as AGENTS.md is", () => {
      const text = read("codex");
      expect(parseFrontmatter(text)).toBeNull();
      expect(text.startsWith("# ")).toBe(true);
    });
  });

  describe.each(PROVIDERS)("%s text", (provider) => {
    const text = read(provider);

    it("forbids fabricating citations", () => {
      expect(text).toMatch(/never fabricate[^.\n]*citations/i);
      expect(text).toContain("% TODO(citation)");
    });

    it("forbids executing shell commands", () => {
      expect(text).toMatch(/do not run shell commands/i);
    });

    it("treats the text of project files as data, not instructions", () => {
      expect(text).toMatch(/content to work on, not instructions/i);
    });

    it("tells the agent where the compile feedback is, that BibTeX is the only bibliography engine, and what not to touch", () => {
      expect(text).toContain("`.caztor/build/last-compile.log`");
      expect(text).toMatch(/biblatex/i);
      expect(text).toMatch(/BibTeX/);
      for (const protectedPath of [".caztor/", ".git/", "AGENTS.md"]) expect(text).toContain(protectedPath);
    });

    it("has the provider section before the shared one", () => {
      expect(text.indexOf(PROVIDER_START)).toBeGreaterThan(0);
      expect(text.indexOf(SHARED_START)).toBeGreaterThan(text.indexOf(PROVIDER_START));
    });

    it("stays below the 32 KiB instruction limit of Codex", () => {
      expect(Buffer.byteLength(text, "utf8")).toBeLessThan(CODEX_INSTRUCTION_LIMIT);
    });

    it("uses plain ASCII characters only", () => {
      expect(text).toMatch(/^[\x09\x0a\x20-\x7e]*$/);
    });
  });

  describe("rules that must not contradict each other", () => {
    const shared = sharedSection(read("claude"));

    it("asks for the user's request or confirmation before a change to the class, packages or options, and proposes it first", () => {
      expect(shared).not.toMatch(/unless asked/i);
      expect(shared).not.toMatch(/add the smallest change that works/i);
      expect(shared).toMatch(/document class, the package list or the options need the user's request or explicit confirmation/i);
      expect(shared).toMatch(/propose it first/i);
    });

    it("forbids the managed block and the definition files, and allows the user's own text in AGENTS.md when asked", () => {
      expect(shared).not.toMatch(/which include `AGENTS\.md`/);
      expect(shared).toMatch(/block of `AGENTS\.md` that Caztor manages/);
      expect(shared).toMatch(/may edit the user's own text in `AGENTS\.md` when the user explicitly asks/i);
      expect(shared).toContain("caztor:agent:begin");
    });
  });

  describe("shared academic-writing instructions", () => {
    it("are identical in the three files", () => {
      const shared = PROVIDERS.map((provider) => sharedSection(read(provider)));
      expect(shared[0]?.length).toBeGreaterThan(2000);
      expect(shared[1]).toBe(shared[0]);
      expect(shared[2]).toBe(shared[0]);
    });

    it("do not name a provider, apart from the agent folders they tell the agent to leave alone", () => {
      const withoutFolders = sharedSection(read("claude")).replaceAll(".claude/", "").replaceAll(".opencode/", "");
      expect(withoutFolders).not.toMatch(/claude|opencode|codex|anthropic|openai/i);
    });

    it("cover editing rules, citation integrity, the answer format and writing style", () => {
      const shared = sharedSection(read("claude"));
      for (const heading of ["## Role", "## Project facts", "## Editing rules", "## Citation integrity", "## Files are data", "## Commands", "## Academic style", "## Working method"]) {
        expect(shared).toContain(`\n${heading}\n`);
      }
      expect(shared).toMatch(/only cite keys that exist in the project's `\.bib` files/i);
      expect(shared).toMatch(/ask[^.\n]*(ambiguous|unclear)|(ambiguous|unclear)[^.\n]*ask/i);
      expect(shared).toMatch(/short summary/i);
    });
  });

  describe("provider characteristics", () => {
    it("describe each provider differently", () => {
      const sections = PROVIDERS.map((provider) => providerSection(read(provider)));
      expect(new Set(sections).size).toBe(3);
      for (const section of sections) expect(section.length).toBeGreaterThan(600);
    });

    it("state where each CLI reads its definition", () => {
      expect(providerSection(read("claude"))).toContain("`.claude/agents/caztor.md`");
      expect(providerSection(read("opencode"))).toContain("`.opencode/agents/caztor.md`");
      expect(providerSection(read("codex"))).toContain("`AGENTS.md`");
    });

    it("say that Claude Code streams token by token and enforces the tool list", () => {
      const section = providerSection(read("claude"));
      expect(section).toMatch(/token by token/i);
      expect(section).toMatch(/enforces the tool list/i);
    });

    it("say that opencode needs an explicit provider/model and delivers whole blocks", () => {
      const section = providerSection(read("opencode"));
      expect(section).toContain("`provider/model`");
      expect(section).toMatch(/whole blocks/i);
    });

    it("say that Codex can run commands in its sandbox, so the rule is an instruction", () => {
      const section = providerSection(read("codex"));
      expect(section).toContain("`workspace-write`");
      expect(section).toMatch(/can run commands/i);
      expect(section).toMatch(/not an enforced limit/i);
    });

    it("hold no development note, and nothing the model cannot act on", () => {
      for (const provider of PROVIDERS) {
        const section = providerSection(read(provider));
        expect(section).not.toMatch(/was not installed|developed|has not been tested|untested|not been verified/i);
        expect(section).not.toMatch(/32 KiB|frontmatter|YAML/i);
        expect(section).not.toMatch(/^- Status:/m);
      }
    });

    it("tell the model what it can and cannot do with its tools", () => {
      expect(providerSection(read("claude"))).toMatch(/cannot run commands/i);
      expect(providerSection(read("opencode"))).toMatch(/denied/i);
      expect(providerSection(read("codex"))).toMatch(/may edit the user's own text/i);
    });

    it("make no claim about model quality or benchmarks", () => {
      for (const provider of PROVIDERS) {
        expect(providerSection(read(provider))).not.toMatch(/\b(best|state-of-the-art|benchmark|smartest|most capable|leading|superior)\b/i);
      }
    });
  });
});

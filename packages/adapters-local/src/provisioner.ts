import { AGENT_BLOCK_BEGIN, AGENT_BLOCK_END, AGENT_TARGETS, hashBytes } from "@caztor/core";
import type { RelPath } from "@caztor/core";
import type { AgentDefinition, ContentHash, ProjectState, ProvisionerPort, ProvisionOutcome, ProviderId, StatePort } from "@caztor/core";
import { parseAgentFile } from "./agent-definition.ts";
import { basename, codeOf, dirname, joinPath } from "./containment.ts";
import type { FileSystem } from "./infra.ts";
import { createKeyedLock } from "./keyed-lock.ts";
import type { ProjectStore } from "./project-store.ts";
import { TEMP_PREFIX } from "./project-store.ts";

export interface ProvisionerOptions {
  fs: FileSystem;
  /** Absolute path of the project folder. */
  root: string;
  state: StatePort;
  /** Used to write a visible `AGENTS.md`, so a save by the user cannot be lost to the provisioner. */
  store: ProjectStore;
  /** Absolute path of the folder with the shipped definitions; see `defaultAgentsDir`. */
  agentsDir: string;
}

/** Permission bits of a file the provisioner creates. */
const NEW_FILE_MODE = 0o644;

/** Serializes provisioning of one project, also across several provisioner instances in this process. */
const provisionLock = createKeyedLock();

/** A refusal with a message fit for the user; it never carries a stack or a host path beyond the project's. */
class ProvisionError extends Error {}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

type Present = { kind: "absent" } | { kind: "other" } | { kind: "file"; bytes: Uint8Array; hash: ContentHash; mode: number };

/**
 * Writes the agent definition of the provider whose turn is starting. It deliberately targets folders the project
 * store refuses (`.claude/`, `.opencode/`), so it has its own guarded writer: every folder on the way must be a
 * real folder inside the project (a link is refused, even one that stays inside), and a definition that is itself a
 * link is treated as the user's own and never written through.
 */
export function createProvisioner(options: ProvisionerOptions): ProvisionerPort {
  const { fs, state } = options;
  const lockKey = `provision:${options.root}`;

  async function shipped(provider: ProviderId): Promise<{ bytes: Uint8Array; text: string; hash: ContentHash }> {
    try {
      const bytes = await fs.readFile(joinPath(options.agentsDir, `${provider}.md`));
      return { bytes, text: new TextDecoder().decode(bytes), hash: await hashBytes(bytes) };
    } catch (error) {
      throw new ProvisionError(`The shipped agent definition for ${provider} could not be read: ${errorText(error)}`);
    }
  }

  /** Makes sure each folder above `target` exists as a real folder and returns the folder's absolute path. */
  async function guardedFolder(target: string): Promise<string> {
    let current = await fs.realpath(options.root);
    for (const segment of target.split("/").slice(0, -1)) {
      current = joinPath(current, segment);
      try {
        const stats = await fs.lstat(current);
        if (stats.isSymbolicLink()) throw new ProvisionError(`${segment} is a link, so the agent definition was not written`);
        if (!stats.isDirectory()) throw new ProvisionError(`${segment} is not a folder, so the agent definition was not written`);
      } catch (error) {
        if (error instanceof ProvisionError) throw error;
        if (codeOf(error) !== "ENOENT") throw error;
        await fs.mkdir(current);
      }
    }
    if ((await fs.realpath(current)) !== current) throw new ProvisionError("The agent folder resolves outside the project, so nothing was written");
    return current;
  }

  async function inspect(full: string): Promise<Present> {
    try {
      const stats = await fs.lstat(full);
      if (stats.isSymbolicLink() || !stats.isFile()) return { kind: "other" };
      const bytes = await fs.readFile(full);
      return { kind: "file", bytes, hash: await hashBytes(bytes), mode: stats.mode };
    } catch (error) {
      if (codeOf(error) === "ENOENT") return { kind: "absent" };
      throw error;
    }
  }

  /** Atomic replace through a temporary name; `mode` is the permission bits of the result. */
  async function writeFileGuarded(full: string, bytes: Uint8Array, mode: number, mustBeAbsent = false): Promise<void> {
    const folder = dirname(full);
    const temp = joinPath(folder, `${TEMP_PREFIX}${crypto.randomUUID()}`);
    try {
      await fs.writeFile(temp, bytes, { exclusive: true, mode: 0o600 });
      if ((await fs.realpath(folder)) !== folder) throw new ProvisionError("The agent folder changed while writing, so nothing was written");
      await fs.chmod(temp, mode);
      if (mustBeAbsent && (await inspect(full)).kind !== "absent") throw new ProvisionError(`${basename(full)} appeared while it was being created, so nothing was written`);
      await fs.rename(temp, full);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function record(target: string, entry: { hash: ContentHash; createdByCaztor: boolean }): Promise<void> {
    const current = await state.load();
    const provisioned: ProjectState["provisioned"] = { ...current.provisioned, [target]: entry };
    await state.update({ provisioned });
  }

  function describe(provider: ProviderId, present: Uint8Array, hash: ContentHash, fallback: AgentDefinition): AgentDefinition {
    return parseAgentFile(provider, new TextDecoder().decode(present), hash) ?? { ...fallback, hash };
  }

  async function ensureNative(provider: "claude" | "opencode", replace: boolean) {
    const target = AGENT_TARGETS[provider];
    const canonical = await shipped(provider);
    const fallback = parseAgentFile(provider, canonical.text, canonical.hash);
    if (fallback === null) throw new ProvisionError(`The shipped agent definition for ${provider} is not valid`);

    const folder = await guardedFolder(target);
    const full = joinPath(folder, basename(target));
    const present = await inspect(full);
    const known = (await state.load()).provisioned[target];

    const done = (status: ProvisionOutcome["status"], agent: AgentDefinition) => ({ outcomes: [{ target, status }], agent });
    if (present.kind === "other") return done("skipped_user_modified", fallback);
    if (present.kind === "absent") {
      await writeFileGuarded(full, canonical.bytes, NEW_FILE_MODE, true);
      await record(target, { hash: canonical.hash, createdByCaztor: true });
      return done("created", fallback);
    }

    const current = describe(provider, present.bytes, present.hash, fallback);
    if (present.hash === canonical.hash) {
      if (known?.hash !== present.hash) await record(target, { hash: present.hash, createdByCaztor: known?.createdByCaztor ?? true });
      return done("unchanged", current);
    }
    if (known?.hash === present.hash || replace) {
      await writeFileGuarded(full, canonical.bytes, present.mode);
      await record(target, { hash: canonical.hash, createdByCaztor: known?.createdByCaztor ?? false });
      return done("updated", fallback);
    }
    return done("skipped_user_modified", current);
  }


  /** The managed block in `text`: where it starts and ends, none, or markers that cannot be trusted. */
  function findBlock(text: string): { kind: "none" } | { kind: "broken" } | { kind: "block"; start: number; end: number } {
    const begins = text.split(AGENT_BLOCK_BEGIN).length - 1;
    const ends = text.split(AGENT_BLOCK_END).length - 1;
    if (begins === 0 && ends === 0) return { kind: "none" };
    const start = text.indexOf(AGENT_BLOCK_BEGIN);
    const end = text.indexOf(AGENT_BLOCK_END);
    if (begins !== 1 || ends !== 1 || end < start) return { kind: "broken" };
    return { kind: "block", start, end: end + AGENT_BLOCK_END.length };
  }

  const encodeText = (text: string) => new TextEncoder().encode(text);

  async function ensureAgentsMd() {
    const target = AGENT_TARGETS.codex;
    const canonical = await shipped("codex");
    const body = `${canonical.text.trimEnd()}\n`;
    const bodyHash = await hashBytes(encodeText(body));
    const fallback = parseAgentFile("codex", body, bodyHash);
    if (fallback === null) throw new ProvisionError("The shipped agent definition for codex is not valid");
    const region = `${AGENT_BLOCK_BEGIN}\n${body}${AGENT_BLOCK_END}`;

    const full = joinPath(await guardedFolder(target), target);
    const present = await inspect(full);
    const known = (await state.load()).provisioned[target];
    const done = (status: ProvisionOutcome["status"], agent: AgentDefinition) => ({ outcomes: [{ target, status }], agent });

    if (present.kind === "other") return done("skipped_user_modified", fallback);
    if (present.kind === "absent") {
      await writeFileGuarded(full, encodeText(`${region}\n`), NEW_FILE_MODE, true);
      await record(target, { hash: bodyHash, createdByCaztor: true });
      return done("created", fallback);
    }

    const text = new TextDecoder().decode(present.bytes);
    const found = findBlock(text);
    if (found.kind === "broken") return done("skipped_user_modified", fallback);

    let next: string;
    let outsideIsEmpty: boolean;
    let status: ProvisionOutcome["status"];
    if (found.kind === "none") {
      const separator = text === "" ? "" : text.endsWith("\n") ? "\n" : "\n\n";
      next = `${text}${separator}${region}\n`;
      outsideIsEmpty = text.trim() === "";
      status = "created";
    } else {
      const current = text.slice(found.start, found.end);
      const outside = text.slice(0, found.start) + text.slice(found.end);
      outsideIsEmpty = outside.trim() === "";
      next = current === region ? text : text.slice(0, found.start) + region + text.slice(found.end);
      status = current === region ? "unchanged" : "updated";
    }

    // A file only Caztor wrote stays hidden; the first line the user adds makes it theirs, and visible.
    const createdByCaztor = known?.createdByCaztor === true && outsideIsEmpty;
    if (known?.createdByCaztor === true && !createdByCaztor) await record(target, { hash: known.hash, createdByCaztor: false });
    if (next !== text) {
      if (known?.createdByCaztor === true && createdByCaztor) {
        await writeFileGuarded(full, encodeText(next), present.mode);
      } else {
        const written = await options.store.write(target as RelPath, encodeText(next), present.hash);
        if (!written.ok) {
          const reason = written.error.code === "conflict" ? "AGENTS.md changed while it was being updated, so nothing was written. Try again." : `AGENTS.md could not be written (${written.error.code}).`;
          throw new ProvisionError(reason);
        }
      }
    }
    if (known?.hash !== bodyHash || known.createdByCaztor !== createdByCaztor) await record(target, { hash: bodyHash, createdByCaztor });
    return done(status, fallback);
  }

  return {
    ensure(provider, opts) {
      return provisionLock([lockKey], async () => {
        try {
          const value = provider === "codex" ? await ensureAgentsMd() : await ensureNative(provider, opts?.replace ?? false);
          return { ok: true as const, value };
        } catch (error) {
          return { ok: false as const, error: { message: errorText(error) } };
        }
      });
    },
  };
}

import { AGENT_TARGETS, hashBytes } from "@caztor/core";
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
  async function writeFileGuarded(full: string, bytes: Uint8Array, mode: number): Promise<void> {
    const folder = dirname(full);
    const temp = joinPath(folder, `${TEMP_PREFIX}${crypto.randomUUID()}`);
    try {
      await fs.writeFile(temp, bytes, { exclusive: true, mode: 0o600 });
      if ((await fs.realpath(folder)) !== folder) throw new ProvisionError("The agent folder changed while writing, so nothing was written");
      await fs.chmod(temp, mode);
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
      await writeFileGuarded(full, canonical.bytes, NEW_FILE_MODE);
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

  return {
    ensure(provider, opts) {
      return provisionLock([lockKey], async () => {
        try {
          if (provider === "codex") throw new ProvisionError("Provisioning AGENTS.md is not available yet");
          return { ok: true as const, value: await ensureNative(provider, opts?.replace ?? false) };
        } catch (error) {
          return { ok: false as const, error: { message: errorText(error) } };
        }
      });
    },
  };
}

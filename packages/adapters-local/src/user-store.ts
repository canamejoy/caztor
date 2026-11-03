import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Result } from "@caztor/core";
import type { FileSystem, FsStats } from "./infra.ts";

const STORE_DIR = "caztor";
const STORE_FILE = "users.json";
const LOCK_FILE = "users.json.lock";
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const GROUP_OR_OTHER = 0o077;
const STORE_VERSION = 1;
/** An invite works once, for seven days. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** 24 random bytes (192 bits) for invite codes, 32 for session secrets; both base64url. */
const INVITE_BYTES = 24;
const SECRET_BYTES = 32;
/** A lock older than this was left by a process that died while holding it. */
const STALE_LOCK_MS = 10_000;
const LOCK_RETRY_MS = 25;
const LOCK_WAIT_MS = 3_000;
/** The host is one fixed record, so its sessions survive restarts and it can never be revoked. */
export const HOST_USER_ID = "host";
const HOST_NAME = "Host";
const USER_NAME = /^[\p{L}\p{N}][\p{L}\p{N} .'_-]{0,59}$/u;

export type UserRole = "host" | "collaborator";

export interface UserView {
  id: string;
  name: string;
  role: UserRole;
  createdAt: number;
  /** How many browsers are signed in as this user. */
  sessions: number;
  /** Invites that were not used yet and have not expired. */
  pendingInvites: number;
}

export interface UserStoreError {
  code: "invalid_name" | "not_found" | "host_refused" | "io" | "busy" | "unsafe" | "corrupt";
  message: string;
}

export interface UserStore {
  /** The user a raw session secret belongs to, or null when no session matches. */
  findSession(secret: string): Promise<{ id: string; name: string; role: UserRole } | null>;
  list(): Promise<Result<UserView[], UserStoreError>>;
  /** Finds the collaborator with this name, or adds one, and makes a one-time code for them. The raw code is returned once and never stored. */
  createInvite(name: string): Promise<Result<{ user: UserView; code: string; expiresAt: number }, UserStoreError>>;
  /** Spends an invite and opens a session for its user. Null when the code is unknown, used or expired, without saying which. */
  redeemInvite(code: string): Promise<Result<{ secret: string; user: UserView } | null, UserStoreError>>;
  /** Opens a session for the host. */
  createHostSession(): Promise<Result<{ secret: string; user: UserView }, UserStoreError>>;
  /** Removes a collaborator with their sessions and invites, so every browser of theirs is signed out at once. */
  revoke(id: string): Promise<Result<void, UserStoreError>>;
}

export interface UserStoreOptions {
  fs: FileSystem;
  /** The same configuration area the key store uses; the users live in `<configHome>/caztor/users.json`. */
  configHome: string;
  /** The user id of this process. Null where the platform has none: the owner check is then skipped. */
  uid: number | null;
  now?: () => number;
  /** Pause while another process holds the lock. Tests replace it. */
  wait?: (ms: number) => Promise<void>;
}

interface StoredSession {
  hash: string;
  createdAt: number;
}
interface StoredUser {
  id: string;
  name: string;
  role: UserRole;
  createdAt: number;
  sessions: StoredSession[];
}
interface StoredInvite {
  hash: string;
  userId: string;
  expiresAt: number;
}
interface Stored {
  users: StoredUser[];
  invites: StoredInvite[];
}

export function userStorePaths(configHome: string): { dir: string; file: string; lock: string } {
  const dir = `${configHome.replace(/\/+$/, "")}/${STORE_DIR}`;
  return { dir, file: `${dir}/${STORE_FILE}`, lock: `${dir}/${LOCK_FILE}` };
}

/** SHA-256 of a secret, hex. Only this ever reaches the disk. */
export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

const fail = (code: UserStoreError["code"], message: string): Result<never, UserStoreError> => ({ ok: false, error: { code, message } });
const isMissing = (error: unknown): boolean => (error as { code?: string }).code === "ENOENT";
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isString = (value: unknown): value is string => typeof value === "string";

function parseFile(text: string): Stored | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const record = raw as { version?: unknown; users?: unknown; invites?: unknown } | null;
  if (typeof record !== "object" || record === null || record.version !== STORE_VERSION) return null;
  if (!Array.isArray(record.users) || !Array.isArray(record.invites)) return null;
  const users: StoredUser[] = [];
  for (const entry of record.users as Array<Record<string, unknown>>) {
    const { id, name, role, createdAt, sessions } = entry ?? {};
    if (!isString(id) || !isString(name) || (role !== "host" && role !== "collaborator") || !isNumber(createdAt) || !Array.isArray(sessions)) return null;
    const parsed: StoredSession[] = [];
    for (const session of sessions as Array<Record<string, unknown>>) {
      if (!isString(session?.["hash"]) || !isNumber(session?.["createdAt"])) return null;
      parsed.push({ hash: session["hash"], createdAt: session["createdAt"] });
    }
    users.push({ id, name, role, createdAt, sessions: parsed });
  }
  const invites: StoredInvite[] = [];
  for (const entry of record.invites as Array<Record<string, unknown>>) {
    if (!isString(entry?.["hash"]) || !isString(entry?.["userId"]) || !isNumber(entry?.["expiresAt"])) return null;
    invites.push({ hash: entry["hash"], userId: entry["userId"], expiresAt: entry["expiresAt"] });
  }
  return { users, invites };
}

/**
 * The people who may use this Caztor, outside every project. Only SHA-256 hashes of session secrets and invite codes
 * are stored. The folder and file are checked like the key store's: plain, owned by this user, closed to everyone else.
 * Writes take a lock file, so the CLI and the running server can both change the store; reads see a write at once.
 */
export function createUserStore(options: UserStoreOptions): UserStore {
  const { fs, configHome, uid } = options;
  const now = options.now ?? Date.now;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const { dir, file, lock } = userStorePaths(configHome);
  let queue: Promise<unknown> = Promise.resolve();
  let cache: { signature: string; stored: Stored } | null = null;

  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const result = queue.then(run, run);
    queue = result.catch(() => {});
    return result;
  };

  const unsafe = (what: string) => fail("unsafe", `The Caztor users ${what} must be a plain ${what} owned by you and closed to other users (chmod ${what === "folder" ? "700" : "600"}).`);

  function refuse(stats: FsStats, what: "folder" | "file"): Result<never, UserStoreError> | null {
    if (stats.isSymbolicLink() || (what === "folder" ? !stats.isDirectory() : !stats.isFile())) return unsafe(what);
    if (uid !== null && stats.uid !== uid) return unsafe(what);
    if ((stats.mode & GROUP_OR_OTHER) !== 0) return unsafe(what);
    return null;
  }

  async function load(): Promise<Result<Stored, UserStoreError>> {
    const empty: Stored = { users: [], invites: [] };
    try {
      const refusal = refuse(await fs.lstat(dir), "folder");
      if (refusal !== null) return refusal;
    } catch (error) {
      return isMissing(error) ? { ok: true, value: empty } : fail("io", "The users folder could not be checked.");
    }
    let stats: FsStats;
    try {
      stats = await fs.lstat(file);
    } catch (error) {
      return isMissing(error) ? { ok: true, value: empty } : fail("io", "The users file could not be checked.");
    }
    const refusal = refuse(stats, "file");
    if (refusal !== null) return refusal;
    const signature = `${stats.id}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;
    if (cache?.signature === signature) return { ok: true, value: structuredClone(cache.stored) };
    let text: string;
    try {
      text = new TextDecoder().decode(await fs.readFile(file));
    } catch {
      return fail("io", "The users file could not be read.");
    }
    const stored = parseFile(text);
    if (stored === null) return fail("corrupt", `The Caztor users file (${file}) cannot be read, so Caztor does not change it. Fix or remove the file.`);
    cache = { signature, stored };
    return { ok: true, value: structuredClone(stored) };
  }

  async function ensureDir(): Promise<Result<void, UserStoreError>> {
    try {
      await fs.mkdir(configHome, { recursive: true });
      await fs.mkdir(dir, { mode: DIR_MODE });
    } catch (error) {
      if ((error as { code?: string }).code !== "EEXIST") return fail("io", "The users folder could not be created.");
    }
    try {
      return refuse(await fs.lstat(dir), "folder") ?? { ok: true, value: undefined };
    } catch {
      return fail("io", "The users folder could not be checked.");
    }
  }

  /** Takes the lock file, waiting while another process holds it and removing one left by a process that died. */
  async function acquire(): Promise<Result<() => Promise<void>, UserStoreError>> {
    const started = now();
    for (;;) {
      try {
        await fs.writeFile(lock, new TextEncoder().encode(`${process.pid}\n`), { exclusive: true, mode: FILE_MODE });
        return { ok: true, value: () => fs.rm(lock, { force: true }).catch(() => {}) };
      } catch (error) {
        if ((error as { code?: string }).code !== "EEXIST") return fail("io", "The users lock could not be taken.");
      }
      const held = await fs.lstat(lock).catch(() => null);
      if (held !== null && now() - held.mtimeMs > STALE_LOCK_MS) {
        await fs.rm(lock, { force: true }).catch(() => {});
        continue;
      }
      if (now() - started > LOCK_WAIT_MS) return fail("busy", "Another Caztor is changing the users right now. Try again.");
      await wait(LOCK_RETRY_MS);
    }
  }

  async function save(stored: Stored): Promise<Result<void, UserStoreError>> {
    const temp = `${dir}/${STORE_FILE}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temp, new TextEncoder().encode(`${JSON.stringify({ version: STORE_VERSION, ...stored }, null, 2)}\n`), { exclusive: true, mode: FILE_MODE });
      await fs.rename(temp, file);
      return { ok: true, value: undefined };
    } catch {
      await fs.rm(temp, { force: true }).catch(() => {});
      return fail("io", "The users could not be saved.");
    }
  }

  /** Reads, changes and writes the store under the lock. Expired invites are dropped on every write. */
  function change<T>(edit: (stored: Stored) => Result<T, UserStoreError>): Promise<Result<T, UserStoreError>> {
    return serial(async () => {
      const prepared = await ensureDir();
      if (!prepared.ok) return prepared;
      const locked = await acquire();
      if (!locked.ok) return locked;
      try {
        const loaded = await load();
        if (!loaded.ok) return loaded;
        const stored = loaded.value;
        stored.invites = stored.invites.filter((invite) => invite.expiresAt > now());
        const outcome = edit(stored);
        if (!outcome.ok) return outcome;
        const saved = await save(stored);
        return saved.ok ? outcome : saved;
      } finally {
        await locked.value();
      }
    });
  }

  const viewOf = (stored: Stored, user: StoredUser): UserView => ({
    id: user.id,
    name: user.name,
    role: user.role,
    createdAt: user.createdAt,
    sessions: user.sessions.length,
    pendingInvites: stored.invites.filter((invite) => invite.userId === user.id && invite.expiresAt > now()).length,
  });

  const newSecret = (bytes: number) => randomBytes(bytes).toString("base64url");

  function openSession(stored: Stored, user: StoredUser): { secret: string; user: UserView } {
    const secret = newSecret(SECRET_BYTES);
    user.sessions.push({ hash: hashSecret(secret), createdAt: now() });
    return { secret, user: viewOf(stored, user) };
  }

  return {
    async findSession(secret) {
      if (secret === "") return null;
      const loaded = await load();
      if (!loaded.ok) return null;
      const hash = hashSecret(secret);
      for (const user of loaded.value.users) {
        if (user.sessions.some((session) => sameHash(session.hash, hash))) return { id: user.id, name: user.name, role: user.role };
      }
      return null;
    },

    list: () =>
      serial(async () => {
        const loaded = await load();
        if (!loaded.ok) return loaded;
        return { ok: true, value: loaded.value.users.map((user) => viewOf(loaded.value, user)) };
      }),

    createInvite(wanted) {
      const name = wanted.trim();
      if (!USER_NAME.test(name)) return Promise.resolve(fail("invalid_name", "Use a name of up to 60 letters, digits, spaces, dots, apostrophes, dashes or underscores."));
      return change((stored) => {
        let user = stored.users.find((entry) => entry.role === "collaborator" && entry.name.toLowerCase() === name.toLowerCase());
        if (user === undefined) {
          user = { id: randomUUID(), name, role: "collaborator", createdAt: now(), sessions: [] };
          stored.users.push(user);
        }
        const code = newSecret(INVITE_BYTES);
        const expiresAt = now() + INVITE_TTL_MS;
        stored.invites.push({ hash: hashSecret(code), userId: user.id, expiresAt });
        return { ok: true, value: { user: viewOf(stored, user), code, expiresAt } };
      });
    },

    redeemInvite(code) {
      const hash = hashSecret(code);
      return change((stored) => {
        const invite = stored.invites.find((entry) => sameHash(entry.hash, hash));
        const user = invite === undefined ? undefined : stored.users.find((entry) => entry.id === invite.userId);
        if (invite === undefined || user === undefined) return { ok: true, value: null };
        stored.invites = stored.invites.filter((entry) => entry !== invite);
        return { ok: true, value: openSession(stored, user) };
      });
    },

    createHostSession: () =>
      change((stored) => {
        let host = stored.users.find((entry) => entry.id === HOST_USER_ID);
        if (host === undefined) {
          host = { id: HOST_USER_ID, name: HOST_NAME, role: "host", createdAt: now(), sessions: [] };
          stored.users.push(host);
        }
        return { ok: true, value: openSession(stored, host) };
      }),

    revoke: (id) =>
      change((stored) => {
        const user = stored.users.find((entry) => entry.id === id);
        if (id === HOST_USER_ID || user?.role === "host") return fail("host_refused", "The host cannot be revoked.");
        if (user === undefined) return fail("not_found", "There is no collaborator with that id.");
        stored.users = stored.users.filter((entry) => entry !== user);
        stored.invites = stored.invites.filter((invite) => invite.userId !== id);
        return { ok: true, value: undefined };
      }),
  };
}

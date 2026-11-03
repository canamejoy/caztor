import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { nodeFileSystem } from "../src/node-infra.ts";
import { createUserStore, hashSecret, HOST_USER_ID, INVITE_TTL_MS, userStorePaths } from "../src/user-store.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(start = 1_000_000) {
  const configHome = realpathSync(mkdtempSync(join(tmpdir(), "caztor-users-")));
  dirs.push(configHome);
  let clock = start;
  const store = createUserStore({ fs: nodeFileSystem, configHome, uid: process.getuid?.() ?? null, now: () => clock, wait: async () => {} });
  const paths = userStorePaths(configHome);
  return { store, paths, configHome, advance: (ms: number) => (clock += ms), raw: () => readFileSync(paths.file, "utf8") };
}

describe("user store", () => {
  it("lives in <configHome>/caztor/users.json, 0600 in a 0700 folder, and stores only hashes", async () => {
    const { store, paths, raw } = setup();
    const invite = await store.createInvite("Ana");
    expect(invite.ok).toBe(true);
    if (!invite.ok) return;
    const redeemed = await store.redeemInvite(invite.value.code);
    expect(redeemed.ok && redeemed.value !== null).toBe(true);
    if (!redeemed.ok || redeemed.value === null) return;
    expect(statSync(paths.dir).mode & 0o777).toBe(0o700);
    expect(statSync(paths.file).mode & 0o777).toBe(0o600);
    const text = raw();
    expect(text).not.toContain(invite.value.code);
    expect(text).not.toContain(redeemed.value.secret);
    expect(text).toContain(hashSecret(redeemed.value.secret));
    expect(JSON.parse(text)).toMatchObject({ version: 1, users: [{ name: "Ana", role: "collaborator", sessions: [{ hash: hashSecret(redeemed.value.secret) }] }], invites: [] });
  });

  it("makes invite codes of at least 128 random bits in base64url that expire after 7 days", async () => {
    const { store } = setup();
    const first = await store.createInvite("Ana");
    const second = await store.createInvite("Ana");
    if (!first.ok || !second.ok) throw new Error("invite failed");
    expect(first.value.code).toMatch(/^[A-Za-z0-9_-]{22,}$/);
    expect(first.value.code).not.toBe(second.value.code);
    expect(first.value.expiresAt).toBe(1_000_000 + INVITE_TTL_MS);
    // The same name is the same collaborator, so a second invite attaches another browser.
    expect(second.value.user.id).toBe(first.value.user.id);
  });

  it("redeems an invite once, refuses an expired or unknown code, and finds the session", async () => {
    const { store, advance } = setup();
    const invite = await store.createInvite("Ana");
    const late = await store.createInvite("Bo");
    if (!invite.ok || !late.ok) throw new Error("invite failed");
    const once = await store.redeemInvite(invite.value.code);
    if (!once.ok || once.value === null) throw new Error("redeem failed");
    expect(await store.findSession(once.value.secret)).toEqual({ id: invite.value.user.id, name: "Ana", role: "collaborator" });
    expect(await store.redeemInvite(invite.value.code)).toEqual({ ok: true, value: null });
    expect(await store.redeemInvite("not-a-code")).toEqual({ ok: true, value: null });
    advance(INVITE_TTL_MS + 1);
    expect(await store.redeemInvite(late.value.code)).toEqual({ ok: true, value: null });
    expect(await store.findSession("forged")).toBeNull();
    expect(await store.findSession("")).toBeNull();
  });

  it("revokes a collaborator with their sessions and invites, and never the host", async () => {
    const { store, raw } = setup();
    const invite = await store.createInvite("Ana");
    if (!invite.ok) throw new Error("invite failed");
    const session = await store.redeemInvite(invite.value.code);
    const pending = await store.createInvite("Ana");
    if (!session.ok || session.value === null || !pending.ok) throw new Error("setup failed");
    const host = await store.createHostSession();
    if (!host.ok) throw new Error("host failed");
    expect(await store.revoke(invite.value.user.id)).toEqual({ ok: true, value: undefined });
    expect(await store.findSession(session.value.secret)).toBeNull();
    expect(await store.redeemInvite(pending.value.code)).toEqual({ ok: true, value: null });
    expect(JSON.parse(raw()).invites).toEqual([]);
    expect((await store.revoke(HOST_USER_ID)).ok).toBe(false);
    expect((await store.revoke("missing")).ok).toBe(false);
    expect(await store.findSession(host.value.secret)).toEqual({ id: HOST_USER_ID, name: "Host", role: "host" });
  });

  it("lists users with their session and pending invite counts", async () => {
    const { store } = setup();
    const invite = await store.createInvite("Ana");
    if (!invite.ok) throw new Error("invite failed");
    expect(await store.list()).toEqual({ ok: true, value: [{ id: invite.value.user.id, name: "Ana", role: "collaborator", createdAt: 1_000_000, sessions: 0, pendingInvites: 1 }] });
  });

  it("refuses an invalid name", async () => {
    const { store } = setup();
    expect(await store.createInvite("  ")).toMatchObject({ ok: false, error: { code: "invalid_name" } });
    expect(await store.createInvite("../x")).toMatchObject({ ok: false, error: { code: "invalid_name" } });
  });

  it("sees a change another process wrote, so a revoke from the CLI signs the browser out at once", async () => {
    const { store, configHome } = setup();
    const other = createUserStore({ fs: nodeFileSystem, configHome, uid: process.getuid?.() ?? null });
    const invite = await store.createInvite("Ana");
    if (!invite.ok) throw new Error("invite failed");
    const session = await store.redeemInvite(invite.value.code);
    if (!session.ok || session.value === null) throw new Error("redeem failed");
    expect(await other.findSession(session.value.secret)).not.toBeNull();
    expect((await other.revoke(invite.value.user.id)).ok).toBe(true);
    expect(await store.findSession(session.value.secret)).toBeNull();
  });

  it("waits for a held lock, takes over one left behind, and leaves no lock file", async () => {
    const { store, paths } = setup(Date.now());
    mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
    writeFileSync(paths.lock, "123\n");
    const old = (Date.now() - 60_000) / 1000;
    utimesSync(paths.lock, old, old);
    expect((await store.createInvite("Ana")).ok).toBe(true);
    expect(() => statSync(paths.lock)).toThrow();
  });

  it("refuses a store other users can read and never overwrites a corrupt one", async () => {
    const { store, paths } = setup();
    mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
    writeFileSync(paths.file, "{ not json", { mode: 0o600 });
    expect(await store.createInvite("Ana")).toMatchObject({ ok: false, error: { code: "corrupt" } });
    expect(readFileSync(paths.file, "utf8")).toBe("{ not json");
    writeFileSync(paths.file, JSON.stringify({ version: 1, users: [], invites: [] }));
    chmodSync(paths.file, 0o644);
    expect(await store.list()).toMatchObject({ ok: false, error: { code: "unsafe" } });
  });
});

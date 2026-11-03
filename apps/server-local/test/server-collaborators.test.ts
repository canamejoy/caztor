import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { nodeFileSystem } from "@caztor/adapters-local";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedSpawner } from "./support/scripted-spawner.ts";
import type { FetchHandler, Listener, ListenFn } from "../src/listen.ts";
import { startServer, type ServerOptions } from "../src/server.ts";

const webRoot = fileURLToPath(new URL("./fixtures/web", import.meta.url));
const PUBLIC = "box.tail1234.ts.net";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const scratch = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
};

interface Call {
  method?: string;
  host?: string;
  origin?: string;
  token?: string;
  cookie?: string;
  body?: unknown;
}

async function boot(options: Partial<Pick<ServerOptions, "host" | "publicNames" | "secure">> = {}, start = 1_000_000) {
  const home = scratch("caztor-collab-");
  const project = join(home, "paper");
  await nodeFileSystem.mkdir(project);
  writeFileSync(join(project, "main.tex"), "x");
  const bound: Array<{ hostname: string; fetch: FetchHandler }> = [];
  const listen: ListenFn = async ({ port, hostname, fetch }) => {
    bound.push({ hostname, fetch });
    return { port, close: async () => {} } satisfies Listener;
  };
  let clock = start;
  const server = await startServer({
    projectDir: project,
    webRoot,
    env: { PATH: "/none", HOME: home, TMPDIR: tmpdir() },
    fs: nodeFileSystem,
    listen,
    watcher: { watch: () => () => {} },
    spawner: new ScriptedSpawner(),
    now: () => clock,
    ...options,
  });
  const local = `127.0.0.1:${server.port}`;
  const request = async (path: string, call: Call = {}) => {
    const method = call.method ?? "GET";
    const host = call.host ?? local;
    const headers: Record<string, string> = { host };
    if (call.token !== undefined) headers["x-caztor-token"] = call.token;
    if (call.cookie !== undefined) headers["cookie"] = call.cookie;
    if (method !== "GET") {
      headers["origin"] = call.origin ?? `http://${host}`;
      headers["content-type"] = "application/json";
    } else if (call.origin !== undefined) headers["origin"] = call.origin;
    return bound[0]!.fetch(new Request(`http://${host}${path}`, { method, headers, ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }) }));
  };
  const host = (path: string, call: Call = {}) => request(path, { token: server.token, ...call });
  const usersFile = join(home, ".config", "caztor", "users.json");
  return { server, bound, request, host, home, usersFile, advance: (ms: number) => (clock += ms) };
}

const cookieOf = (response: Response) => {
  const header = response.headers.get("set-cookie");
  return header === null ? null : header.split(";")[0]!;
};
const metaToken = (html: string) => /<meta name="caztor-token" content="([^"]*)"/.exec(html)?.[1] ?? null;
const pathOf = (link: string) => new URL(link).pathname;

/** Opens the host link, then an invite for `name`, and returns the collaborator's cookie and page token. */
async function collaborator(setup: Awaited<ReturnType<typeof boot>>, name = "Ana") {
  const invited = await setup.host("/api/users/invites", { method: "POST", body: { name } });
  expect(invited.status).toBe(201);
  const { link, user } = (await invited.json()) as { link: string; user: { id: string } };
  const redeemed = await setup.request(pathOf(link), { host: PUBLIC });
  const cookie = cookieOf(redeemed)!;
  const page = await setup.request("/", { host: PUBLIC, cookie });
  const token = metaToken(await page.text())!;
  const call = (path: string, extra: Call = {}) => setup.request(path, { host: PUBLIC, cookie, token, ...extra });
  return { link, id: user.id, cookie, token, call, redeemed };
}

describe("the host on a loopback-only server", () => {
  it("keeps today's flow: the page carries the launch token and the API answers with it", async () => {
    const setup = await boot();
    expect(setup.bound[0]!.hostname).toBe("127.0.0.1");
    expect(setup.server.hostLink).toBeUndefined();
    const page = await setup.request("/");
    expect(page.status).toBe(200);
    expect(metaToken(await page.text())).toBe(setup.server.token);
    // Nobody else can reach this server, so the session answer is the single-user one, without a user.
    const session = await setup.host("/api/session");
    expect(await session.json()).not.toHaveProperty("user");
    expect((await setup.request("/api/session", { token: "wrong-token-0123456789" })).status).toBe(401);
    expect(() => statSync(setup.usersFile)).toThrow();
    await setup.server.close();
  });

  it("refuses invites while nothing is exposed", async () => {
    const setup = await boot();
    const invited = await setup.host("/api/users/invites", { method: "POST", body: { name: "Ana" } });
    expect(invited.status).toBe(409);
    expect(((await invited.json()) as { error: string }).error).toBe("not_exposed");
    await setup.server.close();
  });
});

describe("exposure", () => {
  it("refuses to bind beyond loopback without a public name", async () => {
    await expect(boot({ host: "0.0.0.0" })).rejects.toThrow(/--public-name/);
  });

  it("binds the given address and allows the public name in Host and Origin, refusing others", async () => {
    const setup = await boot({ host: "0.0.0.0", publicNames: [PUBLIC] });
    expect(setup.bound[0]!.hostname).toBe("0.0.0.0");
    expect((await setup.host("/api/files", { host: PUBLIC })).status).toBe(200);
    expect((await setup.host("/api/settings", { method: "PATCH", host: PUBLIC, body: { autoCompile: false } })).status).toBe(200);
    expect((await setup.host("/api/files", { host: "evil.ts.net" })).status).toBe(403);
    expect((await setup.host("/api/settings", { method: "PATCH", host: PUBLIC, origin: "http://evil.ts.net", body: { autoCompile: false } })).status).toBe(403);
    expect((await setup.host("/api/settings", { method: "PATCH", host: PUBLIC, origin: `https://${PUBLIC}`, body: { autoCompile: false } })).status).toBe(403);
    await setup.server.close();
  });

  it("allows https origins for public names with --secure", async () => {
    const setup = await boot({ publicNames: [PUBLIC], secure: true });
    expect(setup.bound[0]!.hostname).toBe("127.0.0.1");
    expect((await setup.host("/api/settings", { method: "PATCH", host: PUBLIC, origin: `https://${PUBLIC}`, body: { autoCompile: false } })).status).toBe(200);
    await setup.server.close();
  });

  it("serves a page without app or token to a visitor with no session, even on loopback", async () => {
    const setup = await boot({ publicNames: [PUBLIC] });
    for (const host of [PUBLIC, `127.0.0.1:${setup.server.port}`]) {
      const page = await setup.request("/", { host });
      const html = await page.text();
      expect(page.status).toBe(401);
      expect(html).toContain("Ask the host for an invite link");
      expect(html).not.toContain(setup.server.token);
      expect(html).not.toContain("caztor-token");
      expect(html).not.toContain("app.js");
    }
    await setup.server.close();
  });

  it("signs the host in with the one-time host link, which then stops working", async () => {
    const setup = await boot({ publicNames: [PUBLIC] });
    const link = setup.server.hostLink!;
    expect(link).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${setup.server.port}/host/[A-Za-z0-9_-]{43}$`));
    const opened = await setup.request(pathOf(link));
    expect(opened.status).toBe(200);
    expect(await opened.text()).toContain('http-equiv="refresh" content="0;url=/"');
    const setCookie = opened.headers.get("set-cookie")!;
    expect(setCookie).toMatch(/^caztor_session=[A-Za-z0-9_-]{43}; /);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).not.toContain("Secure");
    const page = await setup.request("/", { cookie: cookieOf(opened)! });
    expect(metaToken(await page.text())).toBe(setup.server.token);
    const again = await setup.request(pathOf(link));
    expect(again.status).toBe(403);
    expect(again.headers.get("set-cookie")).toBeNull();
    await setup.server.close();
  });
});

describe("invites", () => {
  it("returns a public link and redeems it once into a cookie session with its own page token", async () => {
    const setup = await boot({ publicNames: [PUBLIC] });
    const ana = await collaborator(setup);
    expect(ana.link).toMatch(new RegExp(`^http://${PUBLIC.replaceAll(".", "\\.")}/invite/[A-Za-z0-9_-]{32}$`));
    expect(ana.redeemed.status).toBe(200);
    expect(await ana.redeemed.clone().text()).toContain('content="0;url=/"');
    expect(ana.redeemed.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Strict/);
    expect(ana.redeemed.headers.get("set-cookie")).not.toContain("Secure");
    expect(ana.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(ana.token).not.toBe(setup.server.token);

    const session = await ana.call("/api/session");
    expect(session.status).toBe(200);
    expect(((await session.json()) as { user: { name: string; role: string } }).user).toEqual({ id: ana.id, name: "Ana", role: "collaborator" });
    // The cookie alone, the token alone, or the cookie with the launch token's slot filled by another token are refused.
    expect((await setup.request("/api/session", { host: PUBLIC, cookie: ana.cookie })).status).toBe(401);
    expect((await setup.request("/api/session", { host: PUBLIC, token: ana.token })).status).toBe(401);
    expect((await setup.request("/api/session", { host: PUBLIC, cookie: ana.cookie, token: "x".repeat(43) })).status).toBe(401);

    const reused = await setup.request(pathOf(ana.link), { host: PUBLIC });
    const unknown = await setup.request("/invite/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", { host: PUBLIC });
    expect(reused.status).toBe(403);
    expect(unknown.status).toBe(403);
    expect(reused.headers.get("set-cookie")).toBeNull();
    expect(await reused.text()).toBe(await unknown.text());

    const stored = readFileSync(setup.usersFile, "utf8");
    expect(statSync(setup.usersFile).mode & 0o777).toBe(0o600);
    expect(statSync(join(setup.home, ".config", "caztor")).mode & 0o777).toBe(0o700);
    for (const secret of [pathOf(ana.link).slice("/invite/".length), ana.cookie.split("=")[1]!, ana.token, setup.server.token]) expect(stored).not.toContain(secret);
    await setup.server.close();
  });

  it("refuses an expired invite with the same page", async () => {
    const setup = await boot({ publicNames: [PUBLIC] });
    const invited = await setup.host("/api/users/invites", { method: "POST", body: { name: "Bo" } });
    const { link, expiresAt } = (await invited.json()) as { link: string; expiresAt: number };
    expect(expiresAt).toBe(1_000_000 + 7 * 24 * 60 * 60 * 1000);
    setup.advance(7 * 24 * 60 * 60 * 1000 + 1);
    const late = await setup.request(pathOf(link), { host: PUBLIC });
    expect(late.status).toBe(403);
    expect(late.headers.get("set-cookie")).toBeNull();
    await setup.server.close();
  });

  it("marks the cookie Secure and the link https only with --secure", async () => {
    const setup = await boot({ publicNames: [PUBLIC], secure: true });
    const invited = await setup.host("/api/users/invites", { method: "POST", body: { name: "Ana" } });
    const { link } = (await invited.json()) as { link: string };
    expect(link.startsWith(`https://${PUBLIC}/invite/`)).toBe(true);
    const redeemed = await setup.request(pathOf(link), { host: PUBLIC });
    expect(redeemed.headers.get("set-cookie")).toContain("; Secure");
    await setup.server.close();
  });

  it("lists collaborators to the host and revokes one, ending their session at once", async () => {
    const setup = await boot({ publicNames: [PUBLIC] });
    const ana = await collaborator(setup);
    const listed = (await (await setup.host("/api/users")).json()) as { users: Array<{ id: string; name: string; role: string; sessions: number }> };
    expect(listed.users).toEqual([expect.objectContaining({ id: ana.id, name: "Ana", role: "collaborator", sessions: 1 })]);
    const revoked = await setup.host(`/api/users/${ana.id}`, { method: "DELETE" });
    expect(revoked.status).toBe(200);
    expect((await ana.call("/api/session")).status).toBe(401);
    const page = await setup.request("/", { host: PUBLIC, cookie: ana.cookie });
    expect(metaToken(await page.text())).toBeNull();
    expect(((await (await setup.host("/api/users")).json()) as { users: unknown[] }).users).toEqual([]);
    expect((await setup.host("/api/users/host", { method: "DELETE" })).status).toBe(409);
    expect((await setup.host("/api/users/missing", { method: "DELETE" })).status).toBe(404);
    await setup.server.close();
  });
});

describe("what a collaborator may do", () => {
  it("is refused the user routes and chat turns, and keeps files and compile", async () => {
    const setup = await boot({ publicNames: [PUBLIC] });
    const ana = await collaborator(setup);
    expect((await ana.call("/api/users")).status).toBe(403);
    expect((await ana.call("/api/users/invites", { method: "POST", body: { name: "Eve" } })).status).toBe(403);
    expect((await ana.call(`/api/users/${ana.id}`, { method: "DELETE" })).status).toBe(403);
    const turn = await ana.call("/api/chat/turns", { method: "POST", body: { provider: "claude", prompt: "hi" } });
    expect(turn.status).toBe(403);
    expect(await turn.json()).toMatchObject({ error: "collaborator_chat_unavailable", message: expect.stringContaining("Collaborator chat is not available yet") });
    expect((await ana.call("/api/chat/history")).status).toBe(403);
    expect((await ana.call("/api/credentials")).status).toBe(403);
    expect((await ana.call("/api/providers/claude/auth-mode", { method: "PUT", body: { mode: "api" } })).status).toBe(403);
    expect((await ana.call("/api/files")).status).toBe(200);
    expect((await ana.call("/api/compile/status")).status).toBe(200);
    // Any folder on the host's machine stays the host's choice; a collaborator moves only between listed projects.
    const elsewhere = await ana.call("/api/projects/open", { method: "POST", body: { path: setup.home } });
    expect(elsewhere.status).toBe(403);
    expect(await elsewhere.json()).toMatchObject({ error: "host_only" });
    expect((await ana.call("/api/projects/open", { method: "POST", body: { path: setup.server.root } })).status).toBe(200);
    await setup.server.close();
  });
});

describe("the host once collaborators can reach the server", () => {
  it("is named in the session answer", async () => {
    const setup = await boot({ publicNames: [PUBLIC] });
    const session = await setup.host("/api/session");
    expect(((await session.json()) as { user: unknown }).user).toEqual({ id: "host", name: "Host", role: "host" });
    await setup.server.close();
  });

  it("alone may change whether compiles are sandboxed; the other settings stay shared", async () => {
    const setup = await boot({ publicNames: [PUBLIC] });
    const ana = await collaborator(setup);
    const refused = await ana.call("/api/settings", { method: "PATCH", body: { sandboxedCompile: false } });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: "host_only", message: "Only the host can change whether compiles run in the sandbox." });
    expect((await ana.call("/api/settings", { method: "PATCH", body: { autoCompile: false, sandboxedCompile: true } })).status).toBe(403);
    expect((await ana.call("/api/settings", { method: "PATCH", body: { autoCompile: false } })).status).toBe(200);
    expect((await setup.host("/api/settings", { method: "PATCH", host: PUBLIC, body: { sandboxedCompile: true } })).status).toBe(200);
    const settings = ((await (await setup.host("/api/session")).json()) as { settings: Record<string, unknown> }).settings;
    expect(settings).toMatchObject({ autoCompile: false, sandboxedCompile: true });
    await setup.server.close();
  });

  it("refuses every compile, the host's too, while the sandbox cannot be used", async () => {
    const setup = await boot({ publicNames: [PUBLIC] });
    const ana = await collaborator(setup);
    for (const response of [await ana.call("/api/compile", { method: "POST" }), await setup.host("/api/compile", { method: "POST", host: PUBLIC })]) {
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: "sandbox_required", message: expect.stringContaining("every compile runs in the sandbox") });
    }
    await setup.server.close();
  });
});

describe("rate limits", () => {
  it("never refuse a valid session, however many forged cookies came first", async () => {
    const setup = await boot({ publicNames: [PUBLIC] });
    const ana = await collaborator(setup);
    const hostLink = await setup.request(pathOf(setup.server.hostLink!), { host: PUBLIC });
    const hostCookie = cookieOf(hostLink)!;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      await setup.request("/api/session", { host: PUBLIC, cookie: `caztor_session=forged${attempt}`, token: "y".repeat(43) });
      await setup.request("/", { host: PUBLIC, cookie: `caztor_session=forged${attempt}` });
    }
    expect((await ana.call("/api/session")).status).toBe(200);
    expect(metaToken(await (await setup.request("/", { host: PUBLIC, cookie: ana.cookie })).text())).toBe(ana.token);
    expect(metaToken(await (await setup.request("/", { host: PUBLIC, cookie: hostCookie })).text())).toBe(setup.server.token);
    await setup.server.close();
  });

  it("never refuse a valid invite, however many bad codes came first", async () => {
    const setup = await boot({ publicNames: [PUBLIC] });
    const invited = await setup.host("/api/users/invites", { method: "POST", body: { name: "Bo" } });
    const { link } = (await invited.json()) as { link: string };
    for (let attempt = 0; attempt < 25; attempt += 1) await setup.request(`/invite/bad${attempt}`, { host: PUBLIC });
    const redeemed = await setup.request(pathOf(link), { host: PUBLIC });
    expect(redeemed.status).toBe(200);
    expect(cookieOf(redeemed)).toMatch(/^caztor_session=/);
    await setup.server.close();
  });

  it("refuses invite redemption after 20 tries a minute from one address", async () => {
    const setup = await boot({ publicNames: [PUBLIC] });
    for (let attempt = 0; attempt < 20; attempt += 1) expect((await setup.request(`/invite/bad${attempt}`, { host: PUBLIC })).status).toBe(403);
    expect((await setup.request("/invite/bad", { host: PUBLIC })).status).toBe(429);
    setup.advance(61_000);
    expect((await setup.request("/invite/bad", { host: PUBLIC })).status).toBe(403);
    await setup.server.close();
  });

  it("refuses cookie checks after 20 failures a minute from one address", async () => {
    const setup = await boot({ publicNames: [PUBLIC] });
    for (let attempt = 0; attempt < 20; attempt += 1) {
      expect((await setup.request("/api/session", { host: PUBLIC, cookie: `caztor_session=forged${attempt}`, token: "y".repeat(43) })).status).toBe(401);
    }
    expect((await setup.request("/api/session", { host: PUBLIC, cookie: "caztor_session=forged", token: "y".repeat(43) })).status).toBe(429);
    // The host's launch token does not go through the cookie check.
    expect((await setup.host("/api/session", { host: PUBLIC })).status).toBe(200);
    await setup.server.close();
  });
});

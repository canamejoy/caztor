import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { nodeFileSystem } from "@caztor/adapters-local";
import type { AgentEvent, AgentRunnerPort } from "@caztor/core";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedSpawner } from "./support/scripted-spawner.ts";
import type { Listener, ListenFn } from "../src/listen.ts";
import { startServer } from "../src/server.ts";

const webRoot = fileURLToPath(new URL("./fixtures/web", import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const scratch = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
};
interface Listing {
  projects: Array<{ path: string; name: string; kind: string; active: boolean; title?: string; missingMain?: boolean }>;
}

async function open(options: { runners?: Partial<Record<"claude", AgentRunnerPort>> } = {}) {
  const home = scratch("caztor-home-");
  const first = join(home, "first");
  mkdirSync(first);
  writeFileSync(join(first, "first.tex"), "one");
  const paper = join(home, "papers", "spin");
  mkdirSync(join(paper, "paper"), { recursive: true });
  writeFileSync(join(paper, "papersmith.yaml"), "title: Spin\n");
  writeFileSync(join(paper, "paper", "main.tex"), "two");
  const handlers: Array<(request: Request) => Response | Promise<Response>> = [];
  const listen: ListenFn = async ({ port, fetch }) => {
    handlers.push(fetch);
    return { port, close: async () => {} } satisfies Listener;
  };
  const server = await startServer({
    projectDir: first,
    webRoot,
    env: { PATH: "/none", HOME: home, TMPDIR: tmpdir() },
    fs: nodeFileSystem,
    listen,
    watcher: { watch: () => () => {} },
    spawner: new ScriptedSpawner(),
    ...(options.runners === undefined ? {} : { runners: options.runners }),
  });
  const host = `127.0.0.1:${server.port}`;
  const call = async (method: string, path: string, body?: unknown, token: string = server.token, project?: string) =>
    handlers[0]!(
      new Request(`http://${host}${path}`, {
        method,
        headers: { host, "x-caztor-token": token, ...(project === undefined ? {} : { "x-caztor-project": project }), ...(method === "GET" ? {} : { origin: `http://${host}`, "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  const names = async () => ((await (await call("GET", "/api/files")).json()) as { entries: Array<{ path: string }> }).entries.map((entry) => entry.path);
  return { server, call, home, first, paper, names };
}

describe("switching projects", () => {
  it("lists the running project and the workspaces, marking the active one", async () => {
    const { server, call, first, paper } = await open();
    const listing = (await (await call("GET", "/api/projects")).json()) as Listing;
    expect(listing.projects).toEqual([
      { path: first, name: "first", kind: "folder", active: true },
      { path: paper, name: "spin", kind: "papersmith", title: "Spin", active: false },
    ]);
    await server.close();
  });

  it("serves the other project's files and session after a switch, tells open pages, and remembers it", async () => {
    const { server, call, first, paper, names } = await open();
    expect(await names()).toContain("first.tex");
    const stream = await call("GET", "/api/events");
    const reader = stream.body!.getReader();

    const switched = await call("POST", "/api/projects/open", { path: paper });
    expect(switched.status).toBe(200);
    expect(((await switched.json()) as Listing).projects.find((entry) => entry.active)?.path).toBe(paper);
    expect(await names()).toContain("paper/main.tex");
    expect(await names()).not.toContain("first.tex");
    expect(((await (await call("GET", "/api/session")).json()) as { project: { name: string } }).project.name).toBe("spin");
    expect(server.root).toBe(paper);

    let seen = "";
    while (!seen.includes("project_changed")) seen += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();

    await call("POST", "/api/projects/open", { path: first });
    expect(((await (await call("GET", "/api/projects")).json()) as Listing).projects.find((entry) => entry.active)?.path).toBe(first);
    await server.close();
  });

  it("compiles paper/main.tex when that is PaperSmith's main file", async () => {
    const { server, call, paper } = await open();
    await call("POST", "/api/projects/open", { path: paper });
    const answer = await call("POST", "/api/compile", {});
    expect(await answer.text()).not.toContain("no_main_file");
    await server.close();
  });

  it.each([
    ["a relative path", "papers/spin", 400, "invalid_path"],
    ["no path", undefined, 400, "invalid_path"],
    ["a missing folder", "/does/not/exist", 404, "not_found"],
    ["the root folder", "/", 403, "folder_refused"],
  ])("refuses %s, and keeps the project open", async (_label, path, status, error) => {
    const { server, call, names } = await open();
    const answer = await call("POST", "/api/projects/open", { path });
    expect(answer.status).toBe(status);
    expect(await answer.json()).toMatchObject({ error, message: expect.any(String) });
    expect(await names()).toContain("first.tex");
    await server.close();
  });

  it("refuses the home folder and a file, and accepts ~/ paths", async () => {
    const { server, call, home, first, paper } = await open();
    expect((await call("POST", "/api/projects/open", { path: home })).status).toBe(403);
    expect((await call("POST", "/api/projects/open", { path: "~" })).status).toBe(403);
    expect((await call("POST", "/api/projects/open", { path: join(first, "first.tex") })).status).toBe(404);
    expect((await call("POST", "/api/projects/open", { path: "~/papers/spin" })).status).toBe(200);
    expect(server.root).toBe(paper);
    await server.close();
  });

  it("refuses a parent of the home folder and a hidden folder inside it", async () => {
    const { server, call, home, names } = await open();
    mkdirSync(join(home, ".ssh"));
    expect((await call("POST", "/api/projects/open", { path: join(home, "..") })).status).toBe(403);
    expect((await call("POST", "/api/projects/open", { path: "~/.ssh" })).status).toBe(403);
    expect(await names()).toContain("first.tex");
    await server.close();
  });

  it("refuses a request meant for the project that was open before, and tells it apart from a current one", async () => {
    const { server, call, paper, first } = await open();
    const session = (await (await call("GET", "/api/session")).json()) as { project: { id: string } };
    await call("POST", "/api/projects/open", { path: paper });
    const before = await nodeFileSystem.readFile(join(paper, "paper", "main.tex"));
    const stale = await call("PUT", "/api/files/content?path=paper/main.tex", { content: "meant for the other", baseHash: null }, undefined, session.project.id);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: "project_changed", message: expect.any(String) });
    expect(await nodeFileSystem.readFile(join(paper, "paper", "main.tex"))).toEqual(before);

    const current = (await (await call("GET", "/api/session")).json()) as { project: { id: string } };
    expect(current.project.id).not.toBe(session.project.id);
    expect((await call("GET", "/api/files", undefined, undefined, current.project.id)).status).toBe(200);
    expect(first).toBeTruthy();
    await server.close();
  });

  it("needs the launch token", async () => {
    const { server, call, paper, names } = await open();
    expect((await call("POST", "/api/projects/open", { path: paper }, "wrong")).status).toBe(401);
    expect((await call("GET", "/api/projects", undefined, "wrong")).status).toBe(401);
    expect(await names()).toContain("first.tex");
    await server.close();
  });

  it("refuses while a turn runs, and allows it once the turn has ended", async () => {
    let finish = () => {};
    const ended = new Promise<void>((resolve) => (finish = resolve));
    const runner: AgentRunnerPort = {
      provider: "claude",
      isolation: "P2",
      detect: async () => ({ provider: "claude", installed: true, requiresModel: false }),
      async *runTurn(): AsyncGenerator<AgentEvent> {
        await ended;
        yield { type: "done", reason: "completed" };
      },
    } as AgentRunnerPort;
    const { server, call, first, paper, names } = await open({ runners: { claude: runner } });
    const turn = call("POST", "/api/chat/turns", { provider: "claude", prompt: "Hi" }).then((response) => response.text());
    await expect.poll(async () => (await call("GET", "/api/chat/turns/current")).status).toBe(200);

    const refused = await call("POST", "/api/projects/open", { path: paper });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "turn_running", message: expect.stringContaining("Stop") });
    expect(await names()).toContain("first.tex");

    finish();
    await turn;
    expect((await call("POST", "/api/projects/open", { path: paper })).status).toBe(200);
    expect(existsSync(first)).toBe(true);
    await server.close();
  });
});

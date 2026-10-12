import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashBytes } from "@caztor/core";
import { describe, expect, it } from "vitest";
import { cleanupProjects, harness } from "./support.ts";

cleanupProjects();

const encode = (text: string) => new TextEncoder().encode(text);
const hashOf = (text: string) => hashBytes(encode(text));
const query = (path: string) => `/api/files/content?path=${encodeURIComponent(path)}`;

describe("GET /api/files", () => {
  it("is rejected without the launch token", async () => {
    const h = harness();
    expect((await h.call("GET", "/api/files", { headers: { "x-caztor-token": "wrong" } })).status).toBe(401);
  });

  it("lists files and folders with sizes, binary files included, and hides reserved folders", async () => {
    const h = harness();
    writeFileSync(join(h.root, "main.tex"), "hello");
    writeFileSync(join(h.root, "logo.png"), Buffer.from([0x89, 0x50, 0x00, 0xff]));
    mkdirSync(join(h.root, "chapters"));
    writeFileSync(join(h.root, "chapters", "one.tex"), "1");
    mkdirSync(join(h.root, ".git"));
    mkdirSync(join(h.root, ".caztor"));
    writeFileSync(join(h.root, ".caztor", "state.json"), "{}");

    const response = await h.call("GET", "/api/files");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { entries: { path: string; kind: string; size: number }[] };
    const byPath = Object.fromEntries(body.entries.map((entry) => [entry.path, entry]));
    expect(byPath["main.tex"]).toEqual({ path: "main.tex", kind: "file", size: 5 });
    expect(byPath["logo.png"]).toEqual({ path: "logo.png", kind: "file", size: 4 });
    expect(byPath["chapters"]).toMatchObject({ kind: "dir" });
    expect(byPath["chapters/one.tex"]).toEqual({ path: "chapters/one.tex", kind: "file", size: 1 });
    expect(Object.keys(byPath).some((path) => path.startsWith(".git") || path.startsWith(".caztor"))).toBe(false);
  });
});

describe("GET /api/files/content", () => {
  it("is rejected without the launch token", async () => {
    const h = harness();
    writeFileSync(join(h.root, "main.tex"), "hello");
    expect((await h.call("GET", query("main.tex"), { headers: { "x-caztor-token": "" } })).status).toBe(401);
  });

  it("returns the text and its hash", async () => {
    const h = harness();
    writeFileSync(join(h.root, "main.tex"), "héllo \\LaTeX");
    const response = await h.call("GET", query("main.tex"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ path: "main.tex", content: "héllo \\LaTeX", hash: await hashOf("héllo \\LaTeX") });
  });

  it.each([
    ["a missing file", "nope.tex", 404, "not_found"],
    ["a traversal path", "../secret.txt", 403, "outside_root"],
    ["an absolute path", "/etc/passwd", 403, "outside_root"],
    ["a reserved folder", ".git/config", 403, "hidden"],
    ["the state folder", ".caztor/state.json", 403, "hidden"],
    ["a path starting with a dash", "-Z shell-escape.tex", 400, "invalid_path"],
  ])("answers %s with %i %s and a readable message", async (_label, path, status, code) => {
    const h = harness();
    const response = await h.call("GET", query(path));
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: code, message: expect.stringContaining(path), path });
  });

  it("refuses a symbolic link that points outside the project", async () => {
    const h = harness();
    writeFileSync(join(h.root, "..", `${h.deps.projectName}-secret.txt`), "secret");
    symlinkSync(join(h.root, "..", `${h.deps.projectName}-secret.txt`), join(h.root, "leak.txt"));
    const response = await h.call("GET", query("leak.txt"));
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("secret\"");
  });

  it("refuses a binary file as not text, and a text file over 2 MB as too large", async () => {
    const h = harness();
    writeFileSync(join(h.root, "logo.png"), Buffer.from([0xff, 0xfe, 0x00, 0x01]));
    writeFileSync(join(h.root, "big.tex"), "a".repeat(2 * 1024 * 1024 + 1));
    expect((await h.call("GET", query("logo.png"))).status).toBe(415);
    expect((await h.call("GET", query("big.tex"))).status).toBe(413);
  });

  it("requires the path parameter", async () => {
    const h = harness();
    const response = await h.call("GET", "/api/files/content");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_path" });
  });
});

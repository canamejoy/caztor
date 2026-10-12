import { hashBytes, type RelPath } from "@caztor/core";
import { describe, expect, it } from "vitest";
import type { FileSystem } from "../src/infra.ts";
import { createProjectStore, MAX_FILE_BYTES } from "../src/project-store.ts";
import { cleanupSandboxes, implementations } from "./support/fs-sandbox.ts";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const rel = (path: string) => path as RelPath;

cleanupSandboxes();

describe.each(implementations)("project store writes and containment: %s", (_name, create) => {
  async function setup(wrap: (fs: FileSystem) => FileSystem = (fs) => fs) {
    const box = create();
    const project = `${box.root}/project`;
    const outside = `${box.root}/outside`;
    await box.fs.mkdir(project, { recursive: true });
    await box.fs.mkdir(outside, { recursive: true });
    await box.fs.writeFile(`${outside}/secret.txt`, encode("secret"));
    const store = createProjectStore({ fs: wrap(box.fs), root: project });
    const text = async (path: string) => decode(await box.fs.readFile(path));
    return { ...box, project, outside, store, text };
  }

  describe("write", () => {
    it("creates a file only when none exists and returns the hash of what was written", async () => {
      const { store, project, text } = await setup();
      const created = await store.write(rel("a.tex"), encode("one"), null);
      expect(created).toEqual({ ok: true, value: { hash: await hashBytes(encode("one")) } });
      expect(await text(`${project}/a.tex`)).toBe("one");

      expect(await store.write(rel("a.tex"), encode("two"), null)).toEqual({ ok: false, error: { code: "exists", path: "a.tex" } });
      expect(await text(`${project}/a.tex`)).toBe("one");
    });

    it("saves over the hash it was based on and returns the new hash", async () => {
      const { store, project, text } = await setup();
      const first = await store.write(rel("a.tex"), encode("one"), null);
      const base = first.ok ? first.value.hash : null;
      const second = await store.write(rel("a.tex"), encode("two"), base);
      expect(second).toEqual({ ok: true, value: { hash: await hashBytes(encode("two")) } });
      expect(await text(`${project}/a.tex`)).toBe("two");
    });

    it("rejects a stale hash with a conflict carrying the current hash and leaves the file untouched", async () => {
      const { store, project, fs, text } = await setup();
      const first = await store.write(rel("a.tex"), encode("one"), null);
      const stale = first.ok ? first.value.hash : null;
      await fs.writeFile(`${project}/a.tex`, encode("changed elsewhere"));

      const result = await store.write(rel("a.tex"), encode("mine"), stale);
      expect(result).toEqual({
        ok: false,
        error: { code: "conflict", path: "a.tex", currentHash: await hashBytes(encode("changed elsewhere")) },
      });
      expect(await text(`${project}/a.tex`)).toBe("changed elsewhere");
    });

    it("reports a conflict with no current hash when the file based on a hash has vanished", async () => {
      const { store, project, fs } = await setup();
      const result = await store.write(rel("gone.tex"), encode("x"), await hashBytes(encode("old")));
      expect(result).toEqual({ ok: false, error: { code: "conflict", path: "gone.tex", currentHash: null } });
      expect((await fs.readdir(project)).length).toBe(0);
    });

    it("overwrites unconditionally for expect any, whether the file exists or not", async () => {
      const { store, project, text } = await setup();
      expect((await store.write(rel("a.tex"), encode("one"), "any")).ok).toBe(true);
      expect((await store.write(rel("a.tex"), encode("two"), "any")).ok).toBe(true);
      expect(await text(`${project}/a.tex`)).toBe("two");
    });

    it("writes binary data byte for byte", async () => {
      const { store, project, fs } = await setup();
      const bytes = new Uint8Array([0, 255, 128, 1]);
      await store.write(rel("figure.png"), bytes, null);
      expect(await fs.readFile(`${project}/figure.png`)).toEqual(bytes);
    });

    it("rejects uploads and saves into reserved folders without creating anything", async () => {
      const { store, project, fs } = await setup();
      for (const path of [".git/x", ".caztor/state.json", ".claude/a", ".opencode/a", "node_modules/pkg.js"]) {
        expect(await store.write(rel(path), encode("x"), null)).toEqual({ ok: false, error: { code: "hidden", path } });
      }
      expect(await fs.readdir(project)).toEqual([]);
    });

    it("refuses to write through a link that escapes the project, for the file and for a parent", async () => {
      const { store, project, outside, symlink, text } = await setup();
      symlink(`${outside}/secret.txt`, `${project}/leak.txt`);
      symlink(outside, `${project}/escape`);

      expect(await store.write(rel("leak.txt"), encode("pwned"), "any")).toMatchObject({ ok: false, error: { code: "outside_root" } });
      expect(await store.write(rel("escape/new.txt"), encode("pwned"), null)).toMatchObject({ ok: false, error: { code: "outside_root" } });
      expect(await store.write(rel("../outside/secret.txt"), encode("pwned"), "any")).toMatchObject({ ok: false, error: { code: "outside_root" } });
      expect(await text(`${outside}/secret.txt`)).toBe("secret");
    });

    it("refuses a dangling link, which could create a file outside the project", async () => {
      const { store, project, outside, symlink, fs } = await setup();
      symlink(`${outside}/new.txt`, `${project}/dangling.txt`);
      expect(await store.write(rel("dangling.txt"), encode("x"), "any")).toMatchObject({ ok: false, error: { code: "outside_root" } });
      await expect(fs.stat(`${outside}/new.txt`)).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("writes through a link that stays inside the project and keeps the link", async () => {
      const { store, project, fs, symlink, text } = await setup();
      await fs.writeFile(`${project}/real.tex`, encode("real"));
      symlink(`${project}/real.tex`, `${project}/alias.tex`);
      expect((await store.write(rel("alias.tex"), encode("via link"), "any")).ok).toBe(true);
      expect(await text(`${project}/real.tex`)).toBe("via link");
      expect((await fs.lstat(`${project}/alias.tex`)).isSymbolicLink()).toBe(true);
    });

    it("refuses directories, special files, a file used as a folder and a missing parent", async () => {
      const { store, project, fs, special } = await setup();
      await fs.mkdir(`${project}/folder`);
      await special(`${project}/pipe`);
      await fs.writeFile(`${project}/file.tex`, encode("f"));

      expect(await store.write(rel("folder"), encode("x"), "any")).toMatchObject({ ok: false, error: { code: "invalid_path" } });
      expect(await store.write(rel("pipe"), encode("x"), "any")).toMatchObject({ ok: false, error: { code: "invalid_path" } });
      expect(await store.write(rel("file.tex/inner.tex"), encode("x"), null)).toMatchObject({ ok: false, error: { code: "invalid_path" } });
      expect(await store.write(rel("missing/inner.tex"), encode("x"), null)).toMatchObject({ ok: false, error: { code: "not_found" } });
    });

    it("rejects a payload over 20 MB before touching the disk", async () => {
      const { store, project, fs } = await setup();
      const result = await store.write(rel("big.bin"), new Uint8Array(MAX_FILE_BYTES + 1), null);
      expect(result).toMatchObject({ ok: false, error: { code: "too_large" } });
      expect(await fs.readdir(project)).toEqual([]);
    });

    it("writes atomically: a failed replace keeps the old content and leaves no temporary file", async () => {
      const failing = (fs: FileSystem): FileSystem => ({
        readFile: (p) => fs.readFile(p),
        writeFile: (p, d, o) => fs.writeFile(p, d, o),
        mkdir: (p, o) => fs.mkdir(p, o),
        readdir: (p) => fs.readdir(p),
        stat: (p) => fs.stat(p),
        lstat: (p) => fs.lstat(p),
        realpath: (p) => fs.realpath(p),
        rename: () => Promise.reject(Object.assign(new Error("disk full"), { code: "ENOSPC" })),
        rm: (p, o) => fs.rm(p, o),
        copyFile: (a, b) => fs.copyFile(a, b),
      });
      const { store, project, fs, text } = await setup(failing);
      await fs.writeFile(`${project}/a.tex`, encode("old"));

      expect(await store.write(rel("a.tex"), encode("new"), "any")).toMatchObject({ ok: false, error: { code: "io" } });
      expect(await text(`${project}/a.tex`)).toBe("old");
      expect((await fs.readdir(project)).map((entry) => entry.name)).toEqual(["a.tex"]);
    });

    it("leaves no temporary file behind after a successful write and never lists one", async () => {
      const { store, project, fs } = await setup();
      await store.write(rel("a.tex"), encode("x"), null);
      expect((await fs.readdir(project)).map((entry) => entry.name)).toEqual(["a.tex"]);
      await fs.writeFile(`${project}/.caztor-tmp-123`, encode("partial"));
      expect((await store.list()).map((entry) => entry.path)).toEqual(["a.tex"]);
    });
  });
});

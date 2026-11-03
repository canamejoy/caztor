import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodeFileSystem } from "@caztor/adapters-local";
import { afterEach, describe, expect, it } from "vitest";
import { runUserCommand } from "../src/user-commands.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const home = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "caztor-cmd-")));
  dirs.push(dir);
  return dir;
};
const exposure = (publicNames: string[], secure = false) => ({ host: "127.0.0.1", publicNames, secure });

describe("user commands", () => {
  it("invites, lists and revokes through the users store, keeping no raw code", async () => {
    const dir = home();
    const env = { HOME: dir };
    const invited = await runUserCommand({ ok: true, command: "invite", name: "Ana", exposure: exposure(["box.ts.net"], true) }, { fs: nodeFileSystem, env });
    expect(invited.code).toBe(0);
    const link = /https:\/\/box\.ts\.net\/invite\/([A-Za-z0-9_-]{32})/.exec(invited.lines.join("\n"));
    expect(link).not.toBeNull();
    const file = join(dir, ".config", "caztor", "users.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toContain(link![1]);

    const listed = await runUserCommand({ ok: true, command: "users" }, { fs: nodeFileSystem, env });
    expect(listed.code).toBe(0);
    const id = (JSON.parse(readFileSync(file, "utf8")) as { users: Array<{ id: string }> }).users[0]!.id;
    expect(listed.lines.join("\n")).toContain(id);
    expect(listed.lines.join("\n")).toContain("Ana");

    const revoked = await runUserCommand({ ok: true, command: "revoke", id }, { fs: nodeFileSystem, env });
    expect(revoked.code).toBe(0);
    expect((await runUserCommand({ ok: true, command: "users" }, { fs: nodeFileSystem, env })).lines.join("\n")).toContain("No collaborators yet.");
    expect((await runUserCommand({ ok: true, command: "revoke", id }, { fs: nodeFileSystem, env })).code).toBe(1);
  });

  it("refuses an invite without a public name, since the link would not reach anyone", async () => {
    const dir = home();
    const result = await runUserCommand({ ok: true, command: "invite", name: "Ana", exposure: exposure([]) }, { fs: nodeFileSystem, env: { HOME: dir } });
    expect(result.code).toBe(1);
    expect(result.lines.join("\n")).toContain("--public-name");
    expect(() => statSync(join(dir, ".config", "caztor", "users.json"))).toThrow();
  });
});

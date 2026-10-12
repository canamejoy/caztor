import { describe, expect, it } from "vitest";
import { parseProjectDir } from "../src/cli.ts";

describe("parseProjectDir", () => {
  it("takes the first argument after the script as the project folder", () => {
    expect(parseProjectDir(["node", "main.ts", "/work/thesis"])).toEqual({ ok: true, projectDir: "/work/thesis" });
  });

  it("ignores a leading -- separator that npm start inserts", () => {
    expect(parseProjectDir(["node", "main.ts", "--", "/work/thesis"])).toEqual({ ok: true, projectDir: "/work/thesis" });
  });

  it.each([
    ["no argument", ["node", "main.ts"]],
    ["an empty argument", ["node", "main.ts", ""]],
    ["more than one folder", ["node", "main.ts", "a", "b"]],
    ["an option instead of a folder", ["node", "main.ts", "--port=1"]],
  ])("returns a usage message for %s", (_label, argv) => {
    const result = parseProjectDir(argv);
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ usage: expect.stringContaining("Usage: npm start -- <projectDir>") });
  });
});

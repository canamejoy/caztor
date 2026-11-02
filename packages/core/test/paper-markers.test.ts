import { describe, expect, it } from "vitest";
import { markersKept, paperMarkerLines } from "../src/paper-markers.ts";

const DOC = [
  "\\documentclass{article}",
  "%% paper-writing block intro.lead begin sha256=" + "a".repeat(64),
  "Some text.",
  "%% paper-writing block intro.lead end",
  "",
].join("\n");

describe("PaperSmith block markers", () => {
  it("are the lines that start with the marker prefix, valid or not, in order", () => {
    expect(paperMarkerLines(`${DOC}%% paper-writing block broken\r\n  %% paper-writing block indented\n`)).toEqual([
      `%% paper-writing block intro.lead begin sha256=${"a".repeat(64)}`,
      "%% paper-writing block intro.lead end",
      "%% paper-writing block broken",
    ]);
  });

  it("are kept when only the text between them changes", () => {
    expect(markersKept(DOC, DOC.replace("Some text.", "Other text.\nMore."))).toBe(true);
  });

  it.each([
    ["removed", DOC.replace("%% paper-writing block intro.lead end\n", "")],
    ["edited", DOC.replace("intro.lead end", "intro.lede end")],
    ["moved apart from its line start", DOC.replace("%% paper-writing block intro.lead end", "x %% paper-writing block intro.lead end")],
    ["duplicated", `${DOC}%% paper-writing block intro.lead end\n`],
  ])("are not kept when one is %s", (_label, after) => {
    expect(markersKept(DOC, after)).toBe(false);
  });

  it("do not limit a file that has none", () => {
    expect(markersKept("plain", "%% paper-writing block made by hand")).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { minimalChange } from "./diff.ts";

describe("minimalChange", () => {
  it("returns null for equal texts", () => {
    expect(minimalChange("same", "same")).toBeNull();
    expect(minimalChange("", "")).toBeNull();
  });

  it("replaces only the differing middle", () => {
    expect(minimalChange("hello brave world", "hello new world")).toEqual({ from: 6, to: 11, insert: "new" });
  });

  it("handles an insertion, a deletion, an append and a prepend", () => {
    expect(minimalChange("ab", "aXb")).toEqual({ from: 1, to: 1, insert: "X" });
    expect(minimalChange("aXb", "ab")).toEqual({ from: 1, to: 2, insert: "" });
    expect(minimalChange("ab", "abc")).toEqual({ from: 2, to: 2, insert: "c" });
    expect(minimalChange("bc", "abc")).toEqual({ from: 0, to: 0, insert: "a" });
  });

  it("replaces everything when nothing is shared", () => {
    expect(minimalChange("abc", "xyz")).toEqual({ from: 0, to: 3, insert: "xyz" });
    expect(minimalChange("", "new")).toEqual({ from: 0, to: 0, insert: "new" });
    expect(minimalChange("old", "")).toEqual({ from: 0, to: 3, insert: "" });
  });

  it("does not count the same character twice when the prefix and the suffix meet", () => {
    expect(minimalChange("aaa", "aa")).toEqual({ from: 2, to: 3, insert: "" });
    expect(minimalChange("aa", "aaa")).toEqual({ from: 2, to: 2, insert: "a" });
  });

  it("never splits a surrogate pair", () => {
    const change = minimalChange("x\u{1F600}y", "x\u{1F601}y");
    expect(change).toEqual({ from: 1, to: 3, insert: "\u{1F601}" });
    const tail = minimalChange("a\u{1F600}", "b\u{1F600}");
    expect(tail).toEqual({ from: 0, to: 1, insert: "b" });
  });

  it("applies to the old text to give the new one", () => {
    const pairs: Array<[string, string]> = [
      ["\\section{A}\ntext", "\\section{B}\ntext"],
      ["line1\nline2\nline3", "line1\nline3"],
      ["one", "one\ntwo"],
    ];
    for (const [before, after] of pairs) {
      const change = minimalChange(before, after);
      expect(change === null ? before : before.slice(0, change.from) + change.insert + before.slice(change.to)).toBe(after);
    }
  });
});

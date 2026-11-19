import { describe, expect, it } from "vitest";
import { explainedPassages, findPassages, plainText } from "./passages.ts";

describe("the passages a reply explains", () => {
  it("takes inline code, block quotes and quoted text that read as passages, without duplicates", () => {
    const reply = [
      "The key sentence is `each colour class is updated in parallel without conflicts`.",
      "> Exact colourings keep detailed balance",
      "> for every sweep.",
      'You wrote “the generator compiles a spin model into one kernel” and later "the generator compiles a spin model into one kernel".',
      "Open `paper/main.tex` and run `make`.",
    ].join("\n");
    expect(explainedPassages(reply)).toEqual([
      "each colour class is updated in parallel without conflicts",
      "Exact colourings keep detailed balance for every sweep.",
      "the generator compiles a spin model into one kernel",
    ]);
  });

  it("finds nothing in a reply that quotes nothing", () => {
    expect(explainedPassages("Equation 3 is exact because the colouring is proper.")).toEqual([]);
  });
});

describe("where a passage is", () => {
  it("finds it across line breaks, extra spaces, hyphenation and punctuation, as ranges of the original text", () => {
    const doc = "Intro.\nEach colour  class is up-\ndated in parallel, without conflicts. End.";
    const [range] = findPassages(doc, ["each colour class is updated in parallel without conflicts"]);
    expect(doc.slice(range!.from, range!.to)).toBe("Each colour  class is up-\ndated in parallel, without conflicts");
  });

  it("finds every occurrence and ignores passages too short to be meaningful", () => {
    const doc = "exact colourings keep balance here, and exact colourings keep balance there";
    expect(findPassages(doc, ["exact colourings keep balance"]).length).toBe(2);
    expect(findPassages(doc, ["here"])).toEqual([]);
  });

  it("reads LaTeX as the PDF shows it", () => {
    expect(plainText("Critical points~\\cite{chen1993} of the \\textbf{Heisenberg} model, $T_c$")).toBe("Critical points of the Heisenberg model, T_c");
  });
});

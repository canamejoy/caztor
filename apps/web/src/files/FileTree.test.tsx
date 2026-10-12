import type { FileEntry, RelPath } from "@caztor/core";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { apiError, createFakeApi, type FakeApiInit } from "../testing/fake-api.ts";
import { FileTree } from "./FileTree.tsx";

const file = (path: string, size = 10): FileEntry => ({ path: path as RelPath, kind: "file", size });
const dir = (path: string): FileEntry => ({ path: path as RelPath, kind: "dir", size: 0 });

const PROJECT: FileEntry[] = [file("main.tex", 120), dir("chapters"), file("chapters/intro.tex"), file("figure.png", 4000), file("refs.bib")];

function setup(init: FakeApiInit = {}, selectedPath: string | null = null) {
  const fake = createFakeApi({ files: PROJECT, contents: { "main.tex": "\\documentclass{article}" }, ...init });
  const view = render(<FileTree api={fake.api} selectedPath={selectedPath} />);
  return { fake, view };
}

/** Visible file and folder names in document order. */
const rows = () => screen.getAllByRole("listitem").map((item) => within(item).getAllByRole("button")[0]?.textContent ?? "");

describe("FileTree listing", () => {
  it("shows folders first, then files by name, with folder content nested", async () => {
    setup();
    expect(await screen.findByRole("button", { name: /main\.tex/ })).toBeInTheDocument();
    expect(rows().map((name) => name.replace(/Binary|Too large/, ""))).toEqual(["chapters", "intro.tex", "figure.png", "main.tex", "refs.bib"]);
  });

  it("shows a loading state, then an empty state for a project without files", async () => {
    setup({ files: [] });
    expect(screen.getByRole("status")).toHaveTextContent("Loading files");
    expect(await screen.findByText("This project has no files yet")).toBeInTheDocument();
  });

  it("collapses and expands a folder", async () => {
    const user = userEvent.setup();
    setup();
    const folder = await screen.findByRole("button", { name: /chapters/ });
    expect(folder).toHaveAttribute("aria-expanded", "true");
    await user.click(folder);
    expect(folder).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /intro\.tex/ })).toBeNull();
    await user.click(folder);
    expect(screen.getByRole("button", { name: /intro\.tex/ })).toBeInTheDocument();
  });

  it("never shows reserved folders even if the server lists them", async () => {
    setup({ files: [file("main.tex"), file(".git/config"), dir(".caztor"), file("node_modules/x.js")] });
    await screen.findByRole("button", { name: /main\.tex/ });
    expect(screen.queryByText(".git")).toBeNull();
    expect(screen.queryByText(".caztor")).toBeNull();
    expect(screen.queryByText("node_modules")).toBeNull();
  });

  it("explains a listing failure and retries on request", async () => {
    const user = userEvent.setup();
    const fake = createFakeApi({ files: PROJECT });
    fake.failAll(apiError("network", "Cannot reach the Caztor server. Check that it is still running.", 0));
    render(<FileTree api={fake.api} selectedPath={null} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot reach the Caztor server.");
    fake.recover();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /main\.tex/ })).toBeInTheDocument();
  });
});

describe("FileTree rows", () => {
  it("marks the selected file for assistive technology", async () => {
    setup({}, "refs.bib");
    expect(await screen.findByRole("button", { name: /refs\.bib/ })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("button", { name: /main\.tex/ })).not.toHaveAttribute("aria-current");
  });

  it("lists a binary file as binary and a text file over 2 MB as too large, and a plain text file with no badge", async () => {
    setup({ files: [file("figure.png", 4000), file("huge.tex", 3 * 1024 * 1024), file("main.tex", 12)] });
    expect(await screen.findByRole("button", { name: /figure\.png/ })).toHaveTextContent("Binary");
    expect(screen.getByRole("button", { name: /huge\.tex/ })).toHaveTextContent("Too large");
    expect(screen.getByRole("button", { name: /main\.tex/ }).textContent).toBe("main.tex");
  });
});

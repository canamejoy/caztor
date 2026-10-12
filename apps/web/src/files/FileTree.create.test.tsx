import type { FileEntry, RelPath } from "@caztor/core";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createFakeApi, type FakeApiInit } from "../testing/fake-api.ts";
import { FileTree } from "./FileTree.tsx";

const file = (path: string, size = 10): FileEntry => ({ path: path as RelPath, kind: "file", size });
const dir = (path: string): FileEntry => ({ path: path as RelPath, kind: "dir", size: 0 });
const PROJECT: FileEntry[] = [file("main.tex", 120), dir("chapters"), file("chapters/intro.tex")];

function setup(init: FakeApiInit = {}) {
  const fake = createFakeApi({ files: PROJECT, ...init });
  render(<FileTree api={fake.api} selectedPath={null} onOpen={() => {}} />);
  const user = userEvent.setup();
  return { fake, user };
}

const names = () => screen.getAllByRole("listitem").map((item) => within(item).getAllByRole("button")[0]?.textContent ?? "");

describe("creating files and folders", () => {
  it("creates a file from the toolbar and shows it in the tree", async () => {
    const { fake, user } = setup();
    await screen.findByRole("button", { name: /^main\.tex/ });
    await user.click(screen.getByRole("button", { name: "New file" }));
    await user.type(screen.getByRole("textbox", { name: "New file name" }), "refs.bib{Enter}");

    expect(fake.calls).toContain("createEntry refs.bib file");
    expect(await screen.findByRole("button", { name: /^refs\.bib/ })).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("creates a folder", async () => {
    const { fake, user } = setup();
    await screen.findByRole("button", { name: /^main\.tex/ });
    await user.click(screen.getByRole("button", { name: "New folder" }));
    await user.type(screen.getByRole("textbox", { name: "New folder name" }), "figs{Enter}");

    expect(fake.calls).toContain("createEntry figs dir");
    expect(await screen.findByRole("button", { name: /^figs/ })).toHaveAttribute("aria-expanded");
  });

  it("creates inside the folder that was last selected and says so", async () => {
    const { fake, user } = setup();
    await user.click(await screen.findByRole("button", { name: /^chapters/ }));
    await user.click(screen.getByRole("button", { name: "New file" }));
    expect(screen.getByText("New file in chapters")).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "New file name" }), "two.tex{Enter}");

    expect(fake.calls).toContain("createEntry chapters/two.tex file");
    expect(await screen.findByRole("button", { name: /^two\.tex/ })).toBeInTheDocument();
  });

  it("rejects a name collision with the readable message, keeps the form and leaves the existing file alone", async () => {
    const { fake, user } = setup();
    await screen.findByRole("button", { name: /^main\.tex/ });
    await user.click(screen.getByRole("button", { name: "New file" }));
    await user.type(screen.getByRole("textbox", { name: "New file name" }), "main.tex{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent('"main.tex" already exists. Choose another name.');
    expect(screen.getByRole("textbox", { name: "New file name" })).toHaveValue("main.tex");
    expect(names().filter((name) => name === "main.tex")).toHaveLength(1);
    expect(fake.state.files.find((entry) => entry.path === "main.tex")?.size).toBe(120);
  });

  it.each([
    ["an empty name", "{Enter}", "Enter a name."],
    ["a name with a slash", "a/b.tex{Enter}", "Names cannot contain / or \\."],
    ["a name with a backslash", "a\\b.tex{Enter}", "Names cannot contain / or \\."],
  ])("explains %s without sending a request", async (_label, typing, message) => {
    const { fake, user } = setup();
    await screen.findByRole("button", { name: /^main\.tex/ });
    await user.click(screen.getByRole("button", { name: "New file" }));
    await user.type(screen.getByRole("textbox", { name: "New file name" }), typing);

    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(fake.calls.some((call) => call.startsWith("createEntry"))).toBe(false);
  });

  it("closes the form on Escape without creating anything", async () => {
    const { fake, user } = setup();
    await screen.findByRole("button", { name: /^main\.tex/ });
    await user.click(screen.getByRole("button", { name: "New file" }));
    await user.type(screen.getByRole("textbox", { name: "New file name" }), "draft.tex{Escape}");

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(fake.calls.some((call) => call.startsWith("createEntry"))).toBe(false);
  });
});

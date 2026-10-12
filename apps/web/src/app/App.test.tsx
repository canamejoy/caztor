import type { RelPath } from "@caztor/core";
import { EditorView } from "@codemirror/view";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";
import { createLayoutStore } from "../layout/storage.ts";
import { apiError, createFakeApi } from "../testing/fake-api.ts";
import { App } from "./App.tsx";

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const layoutStore = () => createLayoutStore(window.localStorage);

describe("App", () => {
  it("shows the project name and the four panes once the session loads", async () => {
    const fake = createFakeApi({ projectName: "thesis" });
    render(<App api={fake.api} layoutStore={layoutStore()} />);

    expect(screen.getByRole("status")).toHaveTextContent("Opening project");
    expect(await screen.findByText("thesis")).toBeInTheDocument();
    expect(screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"))).toEqual(["Files", "LaTeX editor", "PDF preview", "Chat"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lists the project files in the file pane and opens one into the editor pane", async () => {
    const user = userEvent.setup();
    const fake = createFakeApi({
      files: [{ path: "main.tex" as RelPath, kind: "file", size: 24 }],
      contents: { "main.tex": "\\documentclass{article}" },
    });
    render(<App api={fake.api} layoutStore={layoutStore()} />);

    const tree = within(await screen.findByRole("region", { name: "Files" }));
    await user.click(await tree.findByRole("button", { name: /^main\.tex/ }));
    const editor = within(screen.getByRole("region", { name: "LaTeX editor" }));
    expect(await editor.findByText("main.tex")).toBeInTheDocument();
    expect(editor.getByRole("textbox", { name: "main.tex" })).toHaveTextContent("\\documentclass{article}");
  });

  it("follows the open file when it is renamed", async () => {
    const user = userEvent.setup();
    const fake = createFakeApi({ files: [{ path: "main.tex" as RelPath, kind: "file", size: 5 }], contents: { "main.tex": "hello" } });
    render(<App api={fake.api} layoutStore={layoutStore()} />);
    const tree = within(await screen.findByRole("region", { name: "Files" }));
    await user.click(await tree.findByRole("button", { name: /^main\.tex/ }));
    const editor = within(screen.getByRole("region", { name: "LaTeX editor" }));
    expect(await editor.findByText("main.tex")).toBeInTheDocument();

    await user.click(tree.getByRole("button", { name: "Rename main.tex" }));
    const input = tree.getByRole("textbox", { name: "New name for main.tex" });
    // jsdom does no layout, so a pointer click next to a divider hands focus to it; focus the box by script.
    act(() => input.focus());
    await user.keyboard("{Control>}a{/Control}thesis.tex{Enter}");
    expect(await editor.findByText("thesis.tex")).toBeInTheDocument();
  });

  it("closes the open file in the editor pane when it is deleted", async () => {
    const user = userEvent.setup();
    const fake = createFakeApi({ files: [{ path: "main.tex" as RelPath, kind: "file", size: 5 }], contents: { "main.tex": "hello" } });
    render(<App api={fake.api} layoutStore={layoutStore()} />);
    const tree = within(await screen.findByRole("region", { name: "Files" }));
    await user.click(await tree.findByRole("button", { name: /^main\.tex/ }));
    const editor = within(screen.getByRole("region", { name: "LaTeX editor" }));
    expect(await editor.findByRole("textbox", { name: "main.tex" })).toBeInTheDocument();

    await user.click(tree.getByRole("button", { name: "Delete main.tex" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    expect(await editor.findByText("No file open")).toBeInTheDocument();
  });

  it("shows the disclosure notice when it was not acknowledged for this project", async () => {
    const fake = createFakeApi({ settings: { disclosureAcknowledged: false } });
    render(<App api={fake.api} layoutStore={layoutStore()} />);
    expect(await screen.findByRole("dialog", { name: "Before you start" })).toBeInTheDocument();
  });

  it("saves the acknowledgement through the settings and does not show the notice again on reopen", async () => {
    const user = userEvent.setup();
    const fake = createFakeApi({ settings: { disclosureAcknowledged: false } });
    const first = render(<App api={fake.api} layoutStore={layoutStore()} />);

    await user.click(await screen.findByRole("button", { name: "I understand" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fake.calls).toContain('patchSettings {"disclosureAcknowledged":true}');
    expect(fake.state.settings.disclosureAcknowledged).toBe(true);

    first.unmount();
    render(<App api={fake.api} layoutStore={layoutStore()} />);
    expect(await screen.findByText("thesis")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the notice open when the acknowledgement cannot be saved", async () => {
    const user = userEvent.setup();
    const fake = createFakeApi({ settings: { disclosureAcknowledged: false } });
    render(<App api={fake.api} layoutStore={layoutStore()} />);
    const button = await screen.findByRole("button", { name: "I understand" });
    fake.failNext(apiError("io", "The settings could not be saved.", 500));

    await user.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("The settings could not be saved.");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("explains a failed load and retries on request", async () => {
    const user = userEvent.setup();
    const fake = createFakeApi();
    fake.failAll(apiError("network", "Cannot reach the Caztor server. Check that it is still running.", 0));
    render(<App api={fake.api} layoutStore={layoutStore()} />);

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Cannot reach the Caztor server. Check that it is still running.")).toBeInTheDocument();
    fake.recover();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("thesis")).toBeInTheDocument();
  });

  describe("editing", () => {
    const project = () =>
      createFakeApi({
        files: [
          { path: "main.tex" as RelPath, kind: "file", size: 5 },
          { path: "refs.bib" as RelPath, kind: "file", size: 8 },
        ],
        contents: { "main.tex": "hello", "refs.bib": "@book{k}" },
      });

    const typeInEditor = (text: string) => {
      const dom = within(screen.getByRole("region", { name: "LaTeX editor" })).getByRole("textbox").closest<HTMLElement>(".cm-editor");
      const view = dom === null ? null : EditorView.findFromDOM(dom);
      if (view === null) throw new Error("no editor view");
      act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: text }, userEvent: "input.type" }));
    };

    it("keeps the unsaved edits of a file when another one is opened, saves them, and shows them again", async () => {
      const user = userEvent.setup();
      const fake = project();
      render(<App api={fake.api} layoutStore={layoutStore()} />);
      const tree = within(await screen.findByRole("region", { name: "Files" }));
      await user.click(await tree.findByRole("button", { name: /^main\.tex/ }));
      await within(screen.getByRole("region", { name: "LaTeX editor" })).findByRole("textbox", { name: "main.tex" });
      typeInEditor(" draft");

      await user.click(tree.getByRole("button", { name: /^refs\.bib/ }));
      const editor = within(screen.getByRole("region", { name: "LaTeX editor" }));
      expect(await editor.findByRole("textbox", { name: "refs.bib" })).toHaveTextContent("@book{k}");
      await waitFor(() => expect(fake.disk("main.tex")?.content).toBe("hello draft"), { timeout: 3000 });

      await user.click(tree.getByRole("button", { name: /^main\.tex/ }));
      expect(await editor.findByRole("textbox", { name: "main.tex" })).toHaveTextContent("hello draft");
    });

    it("asks the browser to confirm leaving the page while an edit is not saved, and not otherwise", async () => {
      const user = userEvent.setup();
      const fake = project();
      render(<App api={fake.api} layoutStore={layoutStore()} />);
      const tree = within(await screen.findByRole("region", { name: "Files" }));
      await user.click(await tree.findByRole("button", { name: /^main\.tex/ }));
      await within(screen.getByRole("region", { name: "LaTeX editor" })).findByRole("textbox", { name: "main.tex" });

      const leave = () => {
        const event = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      };
      expect(leave()).toBe(false);
      typeInEditor("!");
      expect(leave()).toBe(true);
      await waitFor(() => expect(fake.disk("main.tex")?.content).toBe("hello!"), { timeout: 3000 });
      await waitFor(() => expect(leave()).toBe(false));
    });

    it("follows a rename with the unsaved text and saves it under the new name", async () => {
      const user = userEvent.setup();
      const fake = project();
      render(<App api={fake.api} layoutStore={layoutStore()} />);
      const tree = within(await screen.findByRole("region", { name: "Files" }));
      await user.click(await tree.findByRole("button", { name: /^main\.tex/ }));
      await within(screen.getByRole("region", { name: "LaTeX editor" })).findByRole("textbox", { name: "main.tex" });
      await user.click(tree.getByRole("button", { name: "Rename main.tex" }));
      const input = tree.getByRole("textbox", { name: "New name for main.tex" });
      act(() => input.focus());
      await user.keyboard("{Control>}a{/Control}thesis.tex{Enter}");
      const editor = within(screen.getByRole("region", { name: "LaTeX editor" }));
      expect(await editor.findByRole("textbox", { name: "thesis.tex" })).toHaveTextContent("hello");
      typeInEditor(" more");
      await waitFor(() => expect(fake.disk("thesis.tex")?.content).toBe("hello more"), { timeout: 3000 });
    });

    it("reloads an open clean file when the server reports a change, and asks about a file with unsaved edits", async () => {
      const user = userEvent.setup();
      const fake = project();
      render(<App api={fake.api} layoutStore={layoutStore()} />);
      const tree = within(await screen.findByRole("region", { name: "Files" }));
      await user.click(await tree.findByRole("button", { name: /^main\.tex/ }));
      const editor = within(screen.getByRole("region", { name: "LaTeX editor" }));
      const box = await editor.findByRole("textbox", { name: "main.tex" });
      expect(box).toHaveTextContent("hello");

      const hash = fake.changeOnDisk("main.tex", "rewritten by the agent");
      act(() => fake.emit({ id: 1, event: "file_changed", data: { path: "main.tex", hash } }));
      await waitFor(() => expect(box).toHaveTextContent("rewritten by the agent"));
      expect(screen.queryByText(/changed on disk while you have unsaved changes/)).toBeNull();

      typeInEditor(" +mine");
      const second = fake.changeOnDisk("main.tex", "rewritten again");
      act(() => fake.emit({ id: 2, event: "file_changed", data: { path: "main.tex", hash: second } }));
      expect(await screen.findByText(/changed on disk while you have unsaved changes/)).toBeInTheDocument();
      expect(box).toHaveTextContent("rewritten by the agent +mine");
    });

    it("checks the open files again when the event stream reconnects", async () => {
      const user = userEvent.setup();
      const fake = project();
      render(<App api={fake.api} layoutStore={layoutStore()} />);
      const tree = within(await screen.findByRole("region", { name: "Files" }));
      await user.click(await tree.findByRole("button", { name: /^main\.tex/ }));
      const box = await within(screen.getByRole("region", { name: "LaTeX editor" })).findByRole("textbox", { name: "main.tex" });
      fake.changeOnDisk("main.tex", "changed while offline");
      act(() => fake.emit({ id: null, event: "stream_resumed", data: null }));
      await waitFor(() => expect(box).toHaveTextContent("changed while offline"));
    });
  });
});

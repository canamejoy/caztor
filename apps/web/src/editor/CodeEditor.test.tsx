import { language } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CodeEditor } from "./CodeEditor.tsx";

function viewOf(container: HTMLElement): EditorView {
  const dom = container.querySelector<HTMLElement>(".cm-editor");
  const view = dom === null ? null : EditorView.findFromDOM(dom);
  if (view === null) throw new Error("The editor view was not rendered");
  return view;
}

/** Types in the view the way the keyboard would: a user-event transaction at the cursor. */
function type(view: EditorView, text: string): void {
  const at = view.state.selection.main.head;
  view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: "input.type" });
}

describe("CodeEditor", () => {
  it("shows the text with line numbers and an accessible name", () => {
    const { container } = render(<CodeEditor path="main.tex" text={"first\nsecond"} label="main.tex" onChange={() => {}} />);
    expect(screen.getByRole("textbox", { name: "main.tex" })).toBeInTheDocument();
    expect(container.querySelector(".cm-lineNumbers")).not.toBeNull();
    expect(viewOf(container).state.doc.toString()).toBe("first\nsecond");
  });

  it("is always editable and reports each edit with the whole new text", () => {
    const onChange = vi.fn();
    const { container } = render(<CodeEditor path="main.tex" text="abc" label="main.tex" onChange={onChange} />);
    const view = viewOf(container);
    expect(view.state.readOnly).toBe(false);
    expect(view.contentDOM.getAttribute("contenteditable")).toBe("true");
    type(view, "X");
    expect(onChange).toHaveBeenLastCalledWith("Xabc");
    type(view, "Y");
    expect(onChange).toHaveBeenLastCalledWith("XYabc");
  });

  it("picks the language from the file extension", () => {
    const { container, rerender } = render(<CodeEditor path="main.tex" text="" label="a" onChange={() => {}} />);
    expect(viewOf(container).state.facet(language)?.name).toBe("stex");
    rerender(<CodeEditor path="refs.bib" text="" label="a" onChange={() => {}} />);
    expect(viewOf(container).state.facet(language)?.name).toBe("bibtex");
    rerender(<CodeEditor path="notes.txt" text="" label="a" onChange={() => {}} />);
    expect(viewOf(container).state.facet(language)).toBeNull();
  });

  it("shows new text from outside without reporting it as an edit, keeping the cursor", () => {
    const onChange = vi.fn();
    const { container, rerender } = render(<CodeEditor path="main.tex" text="alpha beta gamma" label="a" onChange={onChange} />);
    const view = viewOf(container);
    view.dispatch({ selection: { anchor: 13 } });
    rerender(<CodeEditor path="main.tex" text="alpha BETA2 gamma" label="a" onChange={onChange} />);
    expect(view.state.doc.toString()).toBe("alpha BETA2 gamma");
    // The cursor was after the changed word, so it moves by the length difference and stays on "gamma".
    expect(view.state.selection.main.head).toBe(14);
    expect(onChange).not.toHaveBeenCalled();
    rerender(<CodeEditor path="main.tex" text="ALPHA BETA2 gamma" label="a" onChange={onChange} />);
    expect(view.state.selection.main.head).toBe(14);
  });

  it("keeps a cursor placed before the changed part where it was", () => {
    const { container, rerender } = render(<CodeEditor path="main.tex" text="one two three" label="a" onChange={() => {}} />);
    const view = viewOf(container);
    view.dispatch({ selection: { anchor: 2 } });
    rerender(<CodeEditor path="main.tex" text="one two THREE and more" label="a" onChange={() => {}} />);
    expect(view.state.selection.main.head).toBe(2);
  });

  it("keeps the scroll position when the text is replaced from outside", () => {
    const { container, rerender } = render(<CodeEditor path="main.tex" text={"line\n".repeat(200)} label="a" onChange={() => {}} />);
    const view = viewOf(container);
    view.scrollDOM.scrollTop = 420;
    rerender(<CodeEditor path="main.tex" text={`${"line\n".repeat(199)}changed`} label="a" onChange={() => {}} />);
    expect(view.scrollDOM.scrollTop).toBe(420);
  });

  it("restores the cursor of a file when switching back to it, and shows the text it is given", () => {
    const { container, rerender } = render(<CodeEditor path="main.tex" text="alpha beta" label="a" onChange={() => {}} />);
    const view = viewOf(container);
    view.dispatch({ selection: { anchor: 6 } });
    rerender(<CodeEditor path="refs.bib" text="@book{k}" label="a" onChange={() => {}} />);
    expect(view.state.doc.toString()).toBe("@book{k}");
    expect(view.state.selection.main.head).toBe(0);
    rerender(<CodeEditor path="main.tex" text="alpha beta" label="a" onChange={() => {}} />);
    expect(view.state.doc.toString()).toBe("alpha beta");
    expect(view.state.selection.main.head).toBe(6);
  });

  it("starts from the given text, not the remembered one, when the file changed while it was away", () => {
    const { container, rerender } = render(<CodeEditor path="main.tex" text="old text" label="a" onChange={() => {}} />);
    const view = viewOf(container);
    rerender(<CodeEditor path="refs.bib" text="x" label="a" onChange={() => {}} />);
    rerender(<CodeEditor path="main.tex" text="new text from disk" label="a" onChange={() => {}} />);
    expect(view.state.doc.toString()).toBe("new text from disk");
  });

  it("does not report a file switch as an edit", () => {
    const onChange = vi.fn();
    const { rerender } = render(<CodeEditor path="main.tex" text="a" label="a" onChange={onChange} />);
    rerender(<CodeEditor path="refs.bib" text="b" label="a" onChange={onChange} />);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("removes the view when unmounted", () => {
    const { container, unmount } = render(<CodeEditor path="main.tex" text="a" label="a" onChange={() => {}} />);
    act(() => unmount());
    expect(container.querySelector(".cm-editor")).toBeNull();
  });
});

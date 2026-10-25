import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { chatReducer, INITIAL_CHAT_STATE, type ChatState, type TurnEvent } from "@caztor/core";
import { MessageList } from "./MessageList.tsx";

const play = (events: TurnEvent[], prompt = "Please help"): ChatState =>
  events.reduce<ChatState>((state, event) => chatReducer(state, { type: "event", event }), chatReducer(INITIAL_CHAT_STATE, { type: "prompt_sent", prompt }));
const begin: TurnEvent = { type: "turn_started", turnId: "t1", provider: "claude", snapshotPartial: false, unprotected: [] };

describe("MessageList", () => {
  it("is a polite log region labelled for screen readers", () => {
    render(<MessageList timeline={[]} />);
    const log = screen.getByRole("log", { name: "Conversation" });
    expect(log).toHaveAttribute("aria-live", "polite");
  });

  it("shows the user message and the assistant message as styled blocks, with Markdown applied", () => {
    const state = play([begin, { type: "text", messageId: "m", text: "Here is **bold** and `code`." }, { type: "done", reason: "completed" }]);
    const { container } = render(<MessageList timeline={state.timeline} />);
    expect(screen.getByText("Please help").closest(".message--user")).not.toBeNull();
    const reply = container.querySelector(".message--assistant")!;
    expect(within(reply as HTMLElement).getByText("bold").tagName).toBe("STRONG");
    expect(container.querySelector("pre.markdown__code")).toBeNull();
  });

  it("shows tool cards in the order the events came, between pieces of text", () => {
    const state = play([
      begin,
      { type: "text", messageId: "a", text: "Looking." },
      { type: "tool_start", toolId: "x", name: "Edit", kind: "edit", path: "main.tex" },
      { type: "tool_end", toolId: "x", status: "done" },
      { type: "text", messageId: "b", text: "Finished." },
    ]);
    const { container } = render(<MessageList timeline={state.timeline} />);
    const order = [...container.querySelectorAll(".message--assistant, .tool-card")].map((node) => (node.classList.contains("tool-card") ? "tool" : node.textContent));
    expect(order).toEqual(["Looking.", "tool", "Finished."]);
  });

  it("shows the user text as plain text, never as markup", () => {
    const state = play([begin], "<b>hi</b> **not bold**");
    const { container } = render(<MessageList timeline={state.timeline} />);
    expect(container.querySelector(".message--user b, .message--user strong")).toBeNull();
    expect(screen.getByText("<b>hi</b> **not bold**")).toBeInTheDocument();
  });

  it("shows that the assistant is working while a turn runs without output, and not afterwards", () => {
    const running = play([begin]);
    const { rerender } = render(<MessageList timeline={running.timeline} />);
    expect(screen.getByText("Working")).toBeInTheDocument();
    rerender(<MessageList timeline={play([begin, { type: "done", reason: "completed" }]).timeline} />);
    expect(screen.queryByText("Working")).toBeNull();
  });

  it("says when a turn was stopped, and not when it completed", () => {
    const stopped = play([begin, { type: "text", messageId: "m", text: "Half" }, { type: "done", reason: "cancelled" }]);
    const { rerender } = render(<MessageList timeline={stopped.timeline} />);
    expect(screen.getByText("Stopped")).toBeInTheDocument();
    rerender(<MessageList timeline={play([begin, { type: "done", reason: "completed" }]).timeline} />);
    expect(screen.queryByText("Stopped")).toBeNull();
  });

  it("does not repeat a turn's text when rendered again with the same state", () => {
    const state = play([begin, { type: "text_delta", messageId: "m", text: "Hel" }, { type: "text_delta", messageId: "m", text: "lo" }]);
    const { container, rerender } = render(<MessageList timeline={state.timeline} />);
    rerender(<MessageList timeline={state.timeline} />);
    expect(container.querySelectorAll(".message--assistant")).toHaveLength(1);
    expect(screen.getByText("Hello")).toBeInTheDocument();
  });

  it("is not styled as a terminal: no monospace body, no prompt glyph", () => {
    const state = play([begin, { type: "text", messageId: "m", text: "Hello" }]);
    const { container } = render(<MessageList timeline={state.timeline} />);
    expect(container.textContent).not.toMatch(/[$>❯]\s/);
    expect(container.querySelector(".message--assistant")?.className).not.toMatch(/mono|terminal/);
  });
});

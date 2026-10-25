import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Composer } from "./Composer.tsx";

function setup(props: Partial<Parameters<typeof Composer>[0]> = {}) {
  const onSend = vi.fn();
  const onStop = vi.fn();
  const onDraftChange = vi.fn();
  render(<Composer draft="" running={false} onDraftChange={onDraftChange} onSend={onSend} onStop={onStop} {...props} />);
  return { onSend, onStop, onDraftChange, box: screen.getByRole("textbox", { name: "Message to the assistant" }) };
}

describe("Composer", () => {
  it("sends with Enter and with the Send button, and Shift+Enter only adds a new line", async () => {
    const { onSend, box } = setup({ draft: "Fix the title" });
    await userEvent.type(box, "{Shift>}{Enter}{/Shift}");
    expect(onSend).not.toHaveBeenCalled();
    await userEvent.type(box, "{Enter}");
    expect(onSend).toHaveBeenCalledWith("Fix the title");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSend).toHaveBeenCalledTimes(2);
  });

  it("reports what is typed so the draft can be kept", async () => {
    const { onDraftChange, box } = setup();
    await userEvent.type(box, "ab");
    expect(onDraftChange).toHaveBeenLastCalledWith("b");
    expect(onDraftChange).toHaveBeenCalledTimes(2);
  });

  it("does not send an empty message", async () => {
    const { onSend, box } = setup({ draft: "   " });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await userEvent.type(box, "{Enter}");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("while a turn runs: Send is disabled, Enter sends nothing, and Stop works", async () => {
    const { onSend, onStop, box } = setup({ draft: "next message", running: true });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await userEvent.type(box, "{Enter}");
    expect(onSend).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("offers no Stop button when nothing runs", () => {
    setup();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it("can be disabled with a reason that is shown and described", () => {
    const { box } = setup({ draft: "x", disabledReason: "codex is not installed." });
    expect(box).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(screen.getByText("codex is not installed.")).toBeInTheDocument();
    expect(box).toHaveAccessibleDescription("codex is not installed.");
  });

  it("returns focus to the message box after Stop", async () => {
    const { box } = setup({ running: true });
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(box).toHaveFocus();
  });
});

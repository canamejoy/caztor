import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { apiError, createFakeApi } from "../testing/fake-api.ts";
import { ChatController } from "./controller.ts";
import { ChatPanel } from "./ChatPanel.tsx";

async function setup(init: Parameters<typeof createFakeApi>[0] = {}, wait: (ms: number) => Promise<void> = async () => {}) {
  const fake = createFakeApi(init);
  const controller = new ChatController({ api: fake.api, wait });
  render(<ChatPanel controller={controller} />);
  await act(() => controller.load());
  return { fake, controller };
}

const box = () => screen.getByRole("textbox", { name: "Message to the assistant" });

describe("ChatPanel", () => {
  it("shows an invitation when there is no conversation yet", async () => {
    await setup();
    expect(screen.getByText(/ask the assistant/i)).toBeInTheDocument();
  });

  it("runs a whole exchange: send, stream with a tool card, finish", async () => {
    const { fake } = await setup();
    await userEvent.type(box(), "Fix the title{Enter}");
    await waitFor(() => expect(fake.chat.starts).toHaveLength(1));
    expect(screen.getByText("Fix the title")).toBeInTheDocument();
    expect(box()).toHaveValue("");
    expect(screen.getByRole("button", { name: "Stop" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    act(() => {
      fake.chat.begin("t1");
      fake.chat.emit({ type: "text_delta", messageId: "m", text: "I will " });
      fake.chat.emit({ type: "tool_start", toolId: "x", name: "Edit", kind: "edit", path: "main.tex" });
      fake.chat.emit({ type: "text_delta", messageId: "m", text: "edit it." });
    });
    expect(screen.getByText("I will edit it.")).toBeInTheDocument();
    expect(screen.getByText("main.tex")).toBeInTheDocument();
    expect(screen.getByText("Running")).toBeInTheDocument();
    act(() => {
      fake.chat.emit({ type: "tool_end", toolId: "x", status: "done" });
      fake.chat.emit({ type: "done", reason: "completed" });
      fake.chat.end();
    });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
    expect(screen.getByText("Done")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await userEvent.type(box(), "More");
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  });

  it("stops the running turn from the Stop button", async () => {
    const { fake } = await setup();
    await userEvent.type(box(), "Long job{Enter}");
    await waitFor(() => expect(fake.chat.starts).toHaveLength(1));
    act(() => fake.chat.begin("t1"));
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(fake.chat.stopped).toEqual(["t1"]));
  });

  it("restores the stored conversation", async () => {
    const fake = createFakeApi();
    fake.chat.history.claude = {
      provider: "claude",
      turns: [{ turnId: "t1", provider: "claude", prompt: "Earlier question", startedAt: 1, events: [{ type: "text", messageId: "m", text: "Earlier answer" }, { type: "done", reason: "completed" }] }],
      undoableTurnId: null,
      undoProblem: null,
      running: false,
      currentTurnId: null,
    };
    const controller = new ChatController({ api: fake.api, wait: async () => {} });
    render(<ChatPanel controller={controller} />);
    await act(() => controller.load());
    expect(screen.getByText("Earlier question")).toBeInTheDocument();
    expect(screen.getByText("Earlier answer")).toBeInTheDocument();
  });

  it("shows why a message was refused and keeps what was typed", async () => {
    const { fake } = await setup();
    fake.chat.refuseNext(apiError("busy", "A turn is already running.", 409));
    await userEvent.type(box(), "Hello{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("A turn is already running.");
    expect(box()).toHaveValue("Hello");
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows a loading failure with a way to try again", async () => {
    const fake = createFakeApi();
    fake.failNext(apiError("boom", "The server is not answering.", 500));
    const controller = new ChatController({ api: fake.api, wait: async () => {} });
    render(<ChatPanel controller={controller} />);
    await act(() => controller.load());
    expect(screen.getByRole("alert")).toHaveTextContent("The server is not answering.");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("says when the connection is being restored", async () => {
    // The pause before the next attempt never ends, so the pane stays in its reconnecting state.
    const { fake } = await setup({}, () => new Promise<void>(() => {}));
    await userEvent.type(box(), "Go{Enter}");
    await waitFor(() => expect(fake.chat.starts).toHaveLength(1));
    act(() => fake.chat.begin("t1"));
    act(() => fake.chat.drop());
    expect(await screen.findByText("Reconnecting")).toBeInTheDocument();
  });
});

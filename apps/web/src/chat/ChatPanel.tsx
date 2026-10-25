import { useEffect, useSyncExternalStore } from "react";
import { EmptyState } from "../components/EmptyState.tsx";
import { Composer } from "./Composer.tsx";
import type { ChatController } from "./controller.ts";
import { MessageList } from "./MessageList.tsx";
import "./ChatPanel.css";

interface ChatPanelProps {
  controller: ChatController;
}

/** The body of the chat pane: the conversation, what went wrong, and the message box. */
export function ChatPanel({ controller }: ChatPanelProps) {
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const provider = view.providers?.selected ?? null;
  const info = view.providers?.providers.find((candidate) => candidate.id === provider);

  useEffect(() => () => controller.dispose(), [controller]);

  if (view.loadError !== null) {
    return (
      <div className="chat-panel chat-panel--centered">
        <div role="alert" className="chat-panel__failure">
          <p>{view.loadError}</p>
          <button type="button" className="button" onClick={() => void controller.load()}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  const disabledReason = provider === null ? "Choose a provider to start." : info === undefined || info.installed ? null : (info.unavailableReason ?? `${provider} is not available.`);

  return (
    <div className="chat-panel">
      {view.chat.timeline.length === 0 && !view.loading ? (
        <div className="chat-panel__empty">
          <EmptyState title="Ask the assistant">Describe a change to your document. The assistant edits your files directly, and you can undo each turn.</EmptyState>
        </div>
      ) : (
        <MessageList timeline={view.chat.timeline} busy={view.chat.running} />
      )}
      {view.reconnecting ? (
        <p className="chat-panel__status" role="status">
          Reconnecting
        </p>
      ) : null}
      {view.problem === null ? null : (
        <div role="alert" className="chat-panel__problem">
          <span>{view.problem}</span>
          <button type="button" className="button chat-panel__dismiss" onClick={() => controller.clearProblem()}>
            Dismiss
          </button>
        </div>
      )}
      <Composer
        draft={provider === null ? "" : (view.drafts[provider] ?? "")}
        onDraftChange={(text) => provider !== null && controller.setDraft(provider, text)}
        onSend={(text) => void controller.send(text)}
        onStop={() => void controller.stop()}
        running={view.chat.running}
        disabledReason={disabledReason}
      />
    </div>
  );
}

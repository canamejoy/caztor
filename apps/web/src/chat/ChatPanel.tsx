import { useEffect, useState, useSyncExternalStore } from "react";
import { Dialog } from "../components/Dialog.tsx";
import { EmptyState } from "../components/EmptyState.tsx";
import { Composer } from "./Composer.tsx";
import type { ChatController } from "./controller.ts";
import { MessageList } from "./MessageList.tsx";
import { ProviderHeader } from "./ProviderHeader.tsx";
import { UndoConflictDialog } from "./UndoConflictDialog.tsx";
import { ProviderUnavailable } from "./ProviderUnavailable.tsx";
import "./ChatPanel.css";

interface ChatPanelProps {
  controller: ChatController;
  /** Opens a project file in the editor. */
  onOpenFile?: (path: string) => void;
}

/** The body of the chat pane: the conversation, what went wrong, and the message box. */
export function ChatPanel({ controller, onOpenFile }: ChatPanelProps) {
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const provider = view.providers?.selected ?? null;
  const info = view.providers?.providers.find((candidate) => candidate.id === provider);

  const [confirmingNewChat, setConfirmingNewChat] = useState(false);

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
      {view.providers === null ? null : (
        <ProviderHeader
          listing={view.providers}
          running={view.chat.running}
          onSelect={(next) => void controller.selectProvider(next)}
          onModel={(next, model) => controller.setModel(next, model)}
          onNewChat={() => setConfirmingNewChat(true)}
        />
      )}
      {provider !== null && info !== undefined && !info.installed ? (
        <ProviderUnavailable provider={provider} reason={info.unavailableReason ?? `${provider} is not installed.`} checking={view.checking} onRecheck={() => void controller.recheck()} />
      ) : null}
      {view.chat.timeline.length === 0 && !view.loading ? (
        <div className="chat-panel__empty">
          <EmptyState title="Ask the assistant">Describe a change to your document. The assistant edits your files directly, and you can undo each turn.</EmptyState>
        </div>
      ) : (
        <MessageList
          timeline={view.chat.timeline}
          busy={view.chat.running}
          undoableTurnId={view.chat.undoableTurnId}
          undone={view.undone}
          onUndo={(turnId) => void controller.undo(turnId)}
          {...(onOpenFile === undefined ? {} : { onOpenFile })}
          onReplaceDefinition={() => void controller.replaceDefinition()}
        />
      )}
      {view.chat.undoProblem === null ? null : <p className="chat-panel__status chat-panel__status--plain">Undo is unavailable: {view.chat.undoProblem}</p>}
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
      {view.undoChoice === null ? null : (
        <UndoConflictDialog
          conflicts={view.undoChoice.conflicts}
          onCancel={() => controller.cancelUndo()}
          onKeepMine={() => void controller.undo(view.undoChoice!.turnId, "skip_conflicts")}
          onOverwrite={() => void controller.undo(view.undoChoice!.turnId, "force")}
        />
      )}
      {confirmingNewChat ? (
        <Dialog
          title="Start a new chat?"
          onDismiss={() => setConfirmingNewChat(false)}
          actions={
            <>
              <button type="button" className="button" onClick={() => setConfirmingNewChat(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="button button--primary"
                onClick={() => {
                  setConfirmingNewChat(false);
                  void controller.newChat();
                }}
              >
                Start new chat
              </button>
            </>
          }
        >
          <p>The assistant will not remember this conversation, and it leaves this list. Your files and the undo history are not touched.</p>
        </Dialog>
      ) : null}
    </div>
  );
}

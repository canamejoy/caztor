import { useEffect, useState, useSyncExternalStore } from "react";
import { Dialog } from "../components/Dialog.tsx";
import { EmptyState } from "../components/EmptyState.tsx";
import { Composer } from "./Composer.tsx";
import type { ChatController } from "./controller.ts";
import { MessageList } from "./MessageList.tsx";
import { ProviderHeader } from "./ProviderHeader.tsx";
import { ANTIGRAVITY_ISOLATION_NOTICE } from "./providers.ts";
import "./NoticeBanner.css";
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
  const [reviewingConfig, setReviewingConfig] = useState(false);
  const [trustProblem, setTrustProblem] = useState<string | null>(null);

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

  const config = info?.projectConfig;
  const needsTrust = config !== undefined && !config.confirmed;
  const disabledReason =
    provider === null
      ? "Choose a provider to start."
      : info === undefined || info.installed
        ? needsTrust
          ? "Review this project's CLI configuration before chatting."
          : null
        : (info.unavailableReason ?? `${provider} is not available.`);

  async function trust(): Promise<void> {
    if (provider === null || config === undefined) return;
    const problem = await controller.trustProjectConfig(provider, config.fingerprint);
    setTrustProblem(problem);
    if (problem === null) setReviewingConfig(false);
  }

  return (
    <div className="chat-panel">
      {view.providers === null ? null : (
        <ProviderHeader
          listing={view.providers}
          running={view.chat.running}
          onSelect={(next) => void controller.selectProvider(next)}
          onModel={(next, model) => controller.setModel(next, model)}
          onAuthMode={(next, mode) => controller.setAuthMode(next, mode)}
          onSaveKey={(slot, key) => controller.saveKey(slot, key)}
          onDeleteKey={(slot) => controller.deleteKey(slot)}
          onNewChat={() => setConfirmingNewChat(true)}
        />
      )}
      {provider === "antigravity" ? (
        <p role="note" aria-label="Antigravity isolation" className="notice notice--warning chat-panel__isolation">
          {ANTIGRAVITY_ISOLATION_NOTICE}
        </p>
      ) : null}
      {provider !== null && info !== undefined && !info.installed ? (
        <ProviderUnavailable provider={provider} reason={info.unavailableReason ?? `${provider} is not installed.`} checking={view.checking} onRecheck={() => void controller.recheck()} />
      ) : null}
      {needsTrust && info?.installed ? (
        <div className="chat-panel__trust">
          <p>This project can run programs when the assistant starts, through its own CLI configuration.</p>
          <button type="button" className="button" onClick={() => { setTrustProblem(null); setReviewingConfig(true); }}>
            Review project configuration
          </button>
        </div>
      ) : null}
      {trustProblem === null || reviewingConfig ? null : (
        <p role="alert" className="chat-panel__problem">
          {trustProblem}
        </p>
      )}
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
          {...(info?.auth === undefined ? {} : { signIn: { mode: info.auth.mode, loginHint: info.auth.loginHint } })}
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
      {reviewingConfig && config !== undefined ? (
        <Dialog
          title="Trust this project's CLI configuration?"
          onDismiss={() => setReviewingConfig(false)}
          actions={
            <>
              <button type="button" className="button" onClick={() => setReviewingConfig(false)}>
                Cancel
              </button>
              <button type="button" className="button button--danger" onClick={() => void trust()}>
                Trust this project's CLI configuration
              </button>
            </>
          }
        >
          <p>These files in the project are read by the assistant's command-line program:</p>
          <ul className="chat-panel__config-files">
            {config.files.map((file) => (
              <li key={file}>{file}</li>
            ))}
          </ul>
          <p>Trusting them lets the project run programs on this computer, as you, whenever you chat. Trust them only if you wrote them or know where they came from.</p>
          <p>The choice is remembered for this project until one of these files changes.</p>
          {trustProblem === null ? null : <p role="alert">{trustProblem}</p>}
        </Dialog>
      ) : null}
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

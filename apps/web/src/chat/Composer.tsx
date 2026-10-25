import { useId, useRef, type KeyboardEvent } from "react";
import { Icon } from "../components/Icon.tsx";
import "./Composer.css";

interface ComposerProps {
  draft: string;
  onDraftChange: (text: string) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  /** A turn is running: Send is off and Stop is offered. */
  running: boolean;
  /** Why messages cannot be sent at all (no provider, provider missing); shown under the box. */
  disabledReason?: string | null;
}

const MAX_ROWS = 8;

/** The message box: Enter sends, Shift+Enter makes a new line, and while a turn runs Stop takes the lead. */
export function Composer({ draft, onDraftChange, onSend, onStop, running, disabledReason = null }: ComposerProps) {
  const reasonId = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const blocked = disabledReason !== null;
  const canSend = !running && !blocked && draft.trim() !== "";

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (canSend) onSend(draft);
  }

  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend) onSend(draft);
      }}
    >
      <textarea
        ref={box}
        className="composer__box"
        aria-label="Message to the assistant"
        aria-describedby={blocked ? reasonId : undefined}
        placeholder="Ask for a change to your document"
        rows={Math.min(MAX_ROWS, Math.max(2, draft.split("\n").length))}
        value={draft}
        disabled={blocked}
        onChange={(event) => onDraftChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {blocked ? (
        <p id={reasonId} className="composer__reason">
          {disabledReason}
        </p>
      ) : null}
      <div className="composer__actions">
        <span className="composer__hint">Enter to send, Shift+Enter for a new line</span>
        {running ? (
          <button
            type="button"
            className="button button--danger composer__button"
            onClick={() => {
              onStop();
              box.current?.focus();
            }}
          >
            <Icon name="stop" />
            Stop
          </button>
        ) : null}
        <button type="submit" className="button button--primary composer__button" disabled={!canSend}>
          <Icon name="send" />
          Send
        </button>
      </div>
    </form>
  );
}

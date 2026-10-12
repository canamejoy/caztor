import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import "./Dialog.css";

interface DialogProps {
  title: string;
  children: ReactNode;
  /** The buttons, right-aligned. The first focusable one receives focus when the dialog opens. */
  actions: ReactNode;
  /** Called when the user presses Escape. A dialog without it can only be closed by one of its actions. */
  onDismiss?: () => void;
}

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** A modal dialog: labelled, focus moves in on open, Tab stays inside and focus returns to where it was. */
export function Dialog({ title, children, actions, onDismiss }: DialogProps) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.querySelector<HTMLElement>(".dialog__actions button:not(:disabled)")?.focus();
    return () => previous?.focus();
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === "Escape" && onDismiss !== undefined) {
      event.stopPropagation();
      onDismiss();
    }
    if (event.key !== "Tab" || panel.current === null) return;
    const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0];
    const last = items[items.length - 1];
    if (first === undefined || last === undefined) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div className="dialog__backdrop" onKeyDown={onKeyDown}>
      <div ref={panel} className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId} className="dialog__title">
          {title}
        </h2>
        <div className="dialog__body">{children}</div>
        <div className="dialog__actions">{actions}</div>
      </div>
    </div>
  );
}

import { useSyncExternalStore } from "react";
import { EmptyState } from "../components/EmptyState.tsx";
import { CodeEditor } from "./CodeEditor.tsx";
import type { BufferStatus, EditorSession } from "./session.ts";
import "./EditorPane.css";

interface EditorPaneProps {
  session: EditorSession;
}

const STATUS_LABEL: Record<BufferStatus, string> = {
  saved: "Saved",
  saving: "Saving",
  dirty: "Unsaved changes",
  conflict: "Conflict",
  error: "Not saved",
};

/** The editor for the file the session has active: its name, save state and the text itself. */
export function EditorPane({ session }: EditorPaneProps) {
  const { buffers, active } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const buffer = active === null ? undefined : buffers.get(active);

  if (buffer === undefined) {
    return <EmptyState title="No file open">Select a LaTeX file in the project to start editing.</EmptyState>;
  }

  return (
    <div className="editor">
      <div className="editor__bar">
        <span className="editor__path" title={buffer.path}>
          {buffer.path}
        </span>
        <span role="status" className={`editor__status editor__status--${buffer.status}`}>
          {STATUS_LABEL[buffer.status]}
        </span>
      </div>
      {buffer.status === "error" ? (
        <div role="alert" className="editor__problem">
          <span>Not saved: {buffer.error}</span>
          <button type="button" className="button" onClick={() => void session.saveNow(buffer.path)}>
            Save again
          </button>
        </div>
      ) : null}
      <div className="editor__body">
        <CodeEditor
          path={buffer.path}
          text={buffer.text}
          label={buffer.path}
          onChange={(text) => session.edit(buffer.path, text)}
          onSave={() => void session.saveNow(buffer.path)}
        />
      </div>
    </div>
  );
}

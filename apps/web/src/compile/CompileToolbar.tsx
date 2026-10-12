import type { Capability } from "../api/types.ts";
import { Icon } from "../components/Icon.tsx";
import { describeCompile, type CompileState } from "./compile-state.ts";
import "./CompileToolbar.css";

interface CompileToolbarProps {
  state: CompileState;
  engine: Capability;
  onCompile: () => void;
  onCancel: () => void;
}

/** The compile control in the preview pane's header: what is happening, and Compile, which becomes Cancel while a run is going. */
export function CompileToolbar({ state, engine, onCompile, onCancel }: CompileToolbarProps) {
  const busy = state.running;
  const label = engine.available ? describeCompile(state) : "LaTeX engine not found";
  return (
    <div className="compile-toolbar">
      <span role="status" className={`compile-toolbar__status${busy ? " compile-toolbar__status--busy" : ""}`} title={label}>
        {label}
      </span>
      {busy ? (
        <button type="button" className="button compile-toolbar__button" onClick={onCancel}>
          <Icon name="stop" />
          Cancel
        </button>
      ) : (
        <button type="button" className="button button--primary compile-toolbar__button" disabled={!engine.available} onClick={onCompile}>
          <Icon name="play" />
          Compile
        </button>
      )}
    </div>
  );
}

import { useState } from "react";
import type { Settings } from "../api/types.ts";
import "./CompileOptions.css";

interface CompileOptionsProps {
  settings: Settings;
  /** Saves a change; resolves to a readable message when it failed. */
  onChange: (patch: Partial<Settings>) => Promise<string | null>;
}

/** The two switches next to the compile button. Both are remembered per project by the server. */
export function CompileOptions({ settings, onChange }: CompileOptionsProps) {
  const [problem, setProblem] = useState<string | null>(null);

  async function change(patch: Partial<Settings>): Promise<void> {
    setProblem(await onChange(patch));
  }

  return (
    <div className="compile-options">
      <label className="compile-options__switch">
        <input type="checkbox" checked={settings.stopOnFirstError} onChange={(event) => void change({ stopOnFirstError: event.target.checked })} />
        Stop on first error
      </label>
      <label className="compile-options__switch">
        <input type="checkbox" checked={settings.autoCompile} onChange={(event) => void change({ autoCompile: event.target.checked })} />
        Auto-compile
      </label>
      {problem === null ? null : (
        <p role="alert" className="compile-options__problem">
          {problem}
        </p>
      )}
    </div>
  );
}

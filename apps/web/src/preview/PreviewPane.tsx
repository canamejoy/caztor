import type { ApiClient, Capability, Settings } from "../api/types.ts";
import { CompileOptions } from "../compile/CompileOptions.tsx";
import type { CompileState } from "../compile/compile-state.ts";
import type { PdfEngine } from "./engine.ts";
import { PdfPreview } from "./PdfPreview.tsx";
import type { PrefsStore } from "./prefs.ts";
import "./PreviewPane.css";

/** Why compiling is impossible, in words the user can act on. */
export const ENGINE_MISSING_MESSAGE =
  "The LaTeX engine (Tectonic) was not found. Install Tectonic and make sure it is on the PATH, then reload this page.";

interface PreviewPaneProps {
  api: Pick<ApiClient, "readPdf">;
  engine: PdfEngine;
  engineStatus: Capability;
  compile: CompileState;
  settings: Settings;
  onSettingsChange: (patch: Partial<Settings>) => Promise<string | null>;
  prefs: PrefsStore;
}

/** The body of the preview pane: compile switches, notices, and the PDF. */
export function PreviewPane({ api, engine, engineStatus, compile, settings, onSettingsChange, prefs }: PreviewPaneProps) {
  return (
    <div className="preview-pane">
      <CompileOptions settings={settings} onChange={onSettingsChange} />
      {!engineStatus.available ? (
        <p role="alert" className="preview-pane__notice">
          {ENGINE_MISSING_MESSAGE}
        </p>
      ) : compile.problem !== null ? (
        <p role="alert" className="preview-pane__notice">
          {compile.problem}
        </p>
      ) : null}
      <div className="preview-pane__body">
        <PdfPreview api={api} engine={engine} compile={compile} prefs={prefs} />
      </div>
    </div>
  );
}

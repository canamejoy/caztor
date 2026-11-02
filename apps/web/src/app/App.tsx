import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ApiClient, FileContent, Session } from "../api/types.ts";
import { EditorPane } from "../editor/EditorPane.tsx";
import { EditorSession } from "../editor/session.ts";
import { DisclosureNotice } from "../disclosure/DisclosureNotice.tsx";
import { FileTree } from "../files/FileTree.tsx";
import { Workspace } from "../layout/Workspace.tsx";
import type { LayoutStore } from "../layout/storage.ts";
import { ChatController } from "../chat/controller.ts";
import { ChatPanel } from "../chat/ChatPanel.tsx";
import { startAutoCompile } from "../compile/auto-compile.ts";
import { CompileController } from "../compile/controller.ts";
import { CompileToolbar } from "../compile/CompileToolbar.tsx";
import { useSettings } from "../compile/useSettings.ts";
import type { PdfEngine } from "../preview/engine.ts";
import { pdfjsEngine } from "../preview/engine-pdfjs.ts";
import { createPrefsStore } from "../preview/prefs.ts";
import { PreviewPane } from "../preview/PreviewPane.tsx";
import type { StorageLike } from "../layout/storage.ts";
import { createThemeStore, type ThemeStore } from "../theme/theme.ts";
import { ThemeControl } from "../theme/ThemeControl.tsx";
import "./App.css";

interface AppProps {
  api: ApiClient;
  layoutStore: LayoutStore;
  /** Where zoom and scroll position of the preview are remembered; null: not remembered. */
  previewStorage?: StorageLike | null;
  /** Draws PDFs. Tests replace it; the default is PDF.js. */
  pdfEngine?: PdfEngine;
  /** The chosen color theme. By default nothing is remembered. */
  themeStore?: ThemeStore;
}

type Load = { state: "loading" } | { state: "failed"; message: string } | { state: "ready"; session: Session };

/** The application frame: a slim header, the four-pane workspace and the first-use notice. */
export function App({ api, layoutStore, previewStorage = null, pdfEngine = pdfjsEngine, themeStore }: AppProps) {
  const [theme] = useState(() => themeStore ?? createThemeStore(null));
  const [load, setLoad] = useState<Load>({ state: "loading" });

  const open = useCallback(() => {
    setLoad({ state: "loading" });
    api.getSession().then(
      (session) => setLoad({ state: "ready", session }),
      (error: unknown) => setLoad({ state: "failed", message: error instanceof Error ? error.message : "The project could not be opened." }),
    );
  }, [api]);

  useEffect(open, [open]);

  if (load.state === "loading") {
    return (
      <div className="app app--centered" role="status">
        Opening project
      </div>
    );
  }
  if (load.state === "failed") {
    return (
      <div className="app app--centered">
        <div role="alert" className="app__failure">
          <p>{load.message}</p>
          <button type="button" className="button" onClick={open}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  return (
    <Project
      api={api}
      layoutStore={layoutStore}
      previewStorage={previewStorage}
      pdfEngine={pdfEngine}
      theme={theme}
      session={load.session}
      onAcknowledged={(settings) => setLoad({ state: "ready", session: { ...load.session, settings } })}
    />
  );
}

interface ProjectProps {
  api: ApiClient;
  layoutStore: LayoutStore;
  previewStorage: StorageLike | null;
  pdfEngine: PdfEngine;
  theme: ThemeStore;
  session: Session;
  onAcknowledged: (settings: Session["settings"]) => void;
}

/** An open project: the header, the panes and the first-use notice. */
function Project({ api, layoutStore, previewStorage, pdfEngine, theme, session: projectSession, onAcknowledged }: ProjectProps) {
  const [session] = useState(() => new EditorSession({ api }));
  const editing = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [compiler] = useState(() => new CompileController({ api }));
  const compile = useSyncExternalStore(compiler.subscribe, compiler.getSnapshot);
  const [chat] = useState(() => new ChatController({ api }));
  const { settings, change } = useSettings(api, projectSession.settings);
  const prefs = useMemo(() => createPrefsStore(previewStorage, projectSession.project.name), [previewStorage, projectSession.project.name]);

  // Changes made outside the editor (an agent, another program) and compile progress arrive as events; a reconnect may have missed some.
  useEffect(
    () =>
      api.subscribeEvents((event) => {
        void session.handleEvent(event);
        compiler.handleEvent(event);
      }),
    [api, session, compiler],
  );
  useEffect(() => void compiler.refresh(), [compiler]);
  useEffect(() => void chat.load(), [chat]);

  // Compile shortly after each successful save while the switch is on.
  const current = useRef({ autoCompile: settings.autoCompile, engine: projectSession.engine.available });
  current.current = { autoCompile: settings.autoCompile, engine: projectSession.engine.available };
  useEffect(
    () =>
      startAutoCompile({
        onSaved: (listener) => session.onSaved(listener),
        isEnabled: () => current.current.autoCompile && current.current.engine,
        compile: () => void compiler.start(),
      }),
    [session, compiler],
  );

  // Leaving the page with an edit that is not saved yet asks the browser to confirm.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if ([...session.getSnapshot().buffers.values()].some((buffer) => buffer.status !== "saved")) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      void session.flushAll();
    };
  }, [session]);

  const openFile = (file: FileContent) => {
    session.open(file);
    session.setActive(file.path);
  };

  /** Opens a file and puts the cursor on a line. A file that is already open keeps its unsaved text. */
  async function openAt(path: string, line: number): Promise<string | null> {
    try {
      if (session.get(path) === undefined) session.open(await api.readFile(path));
      session.setActive(path);
      session.reveal(path, line);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : `${path} could not be opened.`;
    }
  }

  async function acknowledge(): Promise<void> {
    onAcknowledged(await api.patchSettings({ disclosureAcknowledged: true }));
  }

  return (
    <div className="app">
      <header className="app__bar">
        <span className="app__brand">Caztor</span>
        <span className="app__project">{projectSession.project.name}</span>
        <ThemeControl store={theme} />
      </header>
      <main className="app__main">
        <Workspace
          layoutStore={layoutStore}
          headers={{
            preview: (
              <CompileToolbar
                state={compile}
                engine={projectSession.engine}
                onCompile={() => void compiler.start()}
                onCancel={() => void compiler.cancel()}
              />
            ),
          }}
          content={{
            files: (
              <FileTree
                api={api}
                selectedPath={editing.active}
                onOpen={openFile}
                onRenamed={(from, to) => session.rename(from, to)}
                onDeleted={(path) => session.forget(path)}
              />
            ),
            preview: (
              <PreviewPane
                api={api}
                engine={pdfEngine}
                engineStatus={projectSession.engine}
                sandboxStatus={projectSession.sandbox}
                compile={compile}
                settings={settings}
                onSettingsChange={change}
                prefs={prefs}
                onOpenDiagnostic={openAt}
              />
            ),
            chat: <ChatPanel controller={chat} onOpenFile={(path) => void openAt(path, 1)} />,
            ...(editing.active === null ? {} : { editor: <EditorPane session={session} /> }),
          }}
        />
      </main>
      {projectSession.settings.disclosureAcknowledged ? null : <DisclosureNotice onAcknowledge={acknowledge} />}
    </div>
  );
}

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { ApiClient, FileContent, Session } from "../api/types.ts";
import { EditorPane } from "../editor/EditorPane.tsx";
import { EditorSession } from "../editor/session.ts";
import { DisclosureNotice } from "../disclosure/DisclosureNotice.tsx";
import { FileTree } from "../files/FileTree.tsx";
import { Workspace } from "../layout/Workspace.tsx";
import type { LayoutStore } from "../layout/storage.ts";
import "./App.css";

interface AppProps {
  api: ApiClient;
  layoutStore: LayoutStore;
}

type Load = { state: "loading" } | { state: "failed"; message: string } | { state: "ready"; session: Session };

/** The application frame: a slim header, the four-pane workspace and the first-use notice. */
export function App({ api, layoutStore }: AppProps) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [session] = useState(() => new EditorSession({ api }));
  const editing = useSyncExternalStore(session.subscribe, session.getSnapshot);

  const open = useCallback(() => {
    setLoad({ state: "loading" });
    api.getSession().then(
      (session) => setLoad({ state: "ready", session }),
      (error: unknown) => setLoad({ state: "failed", message: error instanceof Error ? error.message : "The project could not be opened." }),
    );
  }, [api]);

  useEffect(open, [open]);

  // Changes made outside the editor (an agent, another program) arrive as events; a reconnect may have missed some.
  useEffect(() => api.subscribeEvents((event) => void session.handleEvent(event)), [api, session]);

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

  const { session: projectSession } = load;
  const openFile = (file: FileContent) => {
    session.open(file);
    session.setActive(file.path);
  };

  async function acknowledge(): Promise<void> {
    const settings = await api.patchSettings({ disclosureAcknowledged: true });
    setLoad({ state: "ready", session: { ...projectSession, settings } });
  }

  return (
    <div className="app">
      <header className="app__bar">
        <span className="app__brand">Caztor</span>
        <span className="app__project">{projectSession.project.name}</span>
      </header>
      <main className="app__main">
        <Workspace
          layoutStore={layoutStore}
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
            ...(editing.active === null ? {} : { editor: <EditorPane session={session} /> }),
          }}
        />
      </main>
      {projectSession.settings.disclosureAcknowledged ? null : <DisclosureNotice onAcknowledge={acknowledge} />}
    </div>
  );
}

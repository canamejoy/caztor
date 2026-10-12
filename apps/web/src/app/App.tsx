import { useCallback, useEffect, useState } from "react";
import type { ApiClient, FileContent, Session } from "../api/types.ts";
import { EmptyState } from "../components/EmptyState.tsx";
import { DisclosureNotice } from "../disclosure/DisclosureNotice.tsx";
import { FileTree } from "../files/FileTree.tsx";
import { isWithin, movedPath } from "../files/tree.ts";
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
  const [openFile, setOpenFile] = useState<FileContent | null>(null);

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

  const { session } = load;
  /** An open file keeps pointing at the same content after it, or its folder, is renamed. */
  const follow = (from: string, to: string) =>
    setOpenFile((current) => (current === null ? null : { ...current, path: movedPath(current.path, from, to) }));
  /** The editor lets go of a file that was deleted, or whose folder was deleted. */
  const forget = (path: string) => setOpenFile((current) => (current !== null && isWithin(current.path, path) ? null : current));

  async function acknowledge(): Promise<void> {
    const settings = await api.patchSettings({ disclosureAcknowledged: true });
    setLoad({ state: "ready", session: { ...session, settings } });
  }

  return (
    <div className="app">
      <header className="app__bar">
        <span className="app__brand">Caztor</span>
        <span className="app__project">{session.project.name}</span>
      </header>
      <main className="app__main">
        <Workspace
          layoutStore={layoutStore}
          content={{
            files: <FileTree api={api} selectedPath={openFile?.path ?? null} onOpen={setOpenFile} onRenamed={follow} onDeleted={forget} />,
            // The editor replaces this summary; until then it confirms which file is open.
            ...(openFile === null
              ? {}
              : {
                  editor: (
                    <EmptyState title={openFile.path}>
                      Opened, {openFile.content.length.toLocaleString("en-US")} characters. Editing is not available yet.
                    </EmptyState>
                  ),
                }),
          }}
        />
      </main>
      {session.settings.disclosureAcknowledged ? null : <DisclosureNotice onAcknowledge={acknowledge} />}
    </div>
  );
}

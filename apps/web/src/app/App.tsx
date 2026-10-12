import { useCallback, useEffect, useState } from "react";
import type { ApiClient, Session } from "../api/types.ts";
import { DisclosureNotice } from "../disclosure/DisclosureNotice.tsx";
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
        <Workspace layoutStore={layoutStore} />
      </main>
      {session.settings.disclosureAcknowledged ? null : <DisclosureNotice onAcknowledge={acknowledge} />}
    </div>
  );
}

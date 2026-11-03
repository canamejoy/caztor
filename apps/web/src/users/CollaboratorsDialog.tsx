import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { ApiClient, Collaborator } from "../api/types.ts";
import { Dialog } from "../components/Dialog.tsx";
import "./CollaboratorsDialog.css";

interface CollaboratorsDialogProps {
  api: ApiClient;
  onClose: () => void;
  /** Puts text on the clipboard. Tests replace it; the default is the browser's clipboard. */
  copy?: (text: string) => Promise<void>;
}

const browserCopy = (text: string) => navigator.clipboard.writeText(text);
const messageOf = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

function statusOf(person: Collaborator): string {
  if (person.sessions > 0) return `Signed in on ${person.sessions} ${person.sessions === 1 ? "browser" : "browsers"}`;
  return person.pendingInvites > 0 ? "Invite not used yet" : "Not signed in";
}

/** Host only: who is invited, a one-time invite link per person, and revoking someone. */
export function CollaboratorsDialog({ api, onClose, copy = browserCopy }: CollaboratorsDialogProps) {
  const [people, setPeople] = useState<Collaborator[] | null>(null);
  const [name, setName] = useState("");
  const [invite, setInvite] = useState<{ name: string; link: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setPeople(await api.listCollaborators());
    } catch (error) {
      setProblem(messageOf(error, "The collaborators could not be listed."));
    }
  }, [api]);

  useEffect(() => void refresh(), [refresh]);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setProblem(null);
    setCopied(null);
    try {
      const made = await api.inviteCollaborator(name.trim());
      setInvite({ name: made.user.name, link: made.link });
      setName("");
      await refresh();
    } catch (error) {
      setProblem(messageOf(error, "The invite could not be created."));
    }
  }

  async function copyLink(link: string): Promise<void> {
    try {
      await copy(link);
      setCopied("Copied.");
    } catch {
      setCopied("Select the link and copy it.");
    }
  }

  async function revoke(person: Collaborator): Promise<void> {
    setProblem(null);
    try {
      await api.revokeCollaborator(person.id);
      if (invite?.name === person.name) setInvite(null);
      await refresh();
    } catch (error) {
      setProblem(messageOf(error, `${person.name} could not be revoked.`));
    }
  }

  return (
    <Dialog
      title="Collaborators"
      onDismiss={onClose}
      actions={
        <button type="button" className="button" onClick={onClose}>
          Close
        </button>
      }
    >
      <p>Each invite link works once, for 7 days, and signs one browser in. Send it only to the person it names.</p>
      <form className="collaborators__invite" onSubmit={(event) => void submit(event)}>
        <input className="text-input" aria-label="Name" placeholder="Name" value={name} onChange={(event) => setName(event.target.value)} />
        <button type="submit" className="button button--primary" disabled={name.trim() === ""}>
          Invite
        </button>
      </form>
      {invite === null ? null : (
        <div className="collaborators__link">
          <input className="text-input" readOnly aria-label={`Invite link for ${invite.name}`} value={invite.link} onFocus={(event) => event.target.select()} />
          <button type="button" className="button" onClick={() => void copyLink(invite.link)}>
            Copy link
          </button>
          {copied === null ? null : <span role="status">{copied}</span>}
        </div>
      )}
      {problem === null ? null : <p role="alert">{problem}</p>}
      {people === null ? null : people.length === 0 ? (
        <p className="collaborators__empty">Nobody is invited yet.</p>
      ) : (
        <ul className="collaborators__list" aria-label="Collaborators">
          {people.map((person) => (
            <li key={person.id} className="collaborators__person">
              <span className="collaborators__name">{person.name}</span>
              <span className="collaborators__status">{statusOf(person)}</span>
              <button type="button" className="button button--danger" aria-label={`Revoke ${person.name}`} onClick={() => void revoke(person)}>
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

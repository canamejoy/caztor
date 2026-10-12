import { useState, type ReactNode } from "react";
import type { ApiClient, FileContent } from "../api/types.ts";
import { EmptyState } from "../components/EmptyState.tsx";
import { Icon } from "../components/Icon.tsx";
import { buildTree, classifyFile, MAX_TEXT_BYTES, type TreeNode } from "./tree.ts";
import { useFileList } from "./useFileList.ts";
import "./FileTree.css";

interface FileTreeProps {
  api: ApiClient;
  /** The file open in the editor, if any. */
  selectedPath: string | null;
  /** Called with a file that was read successfully. */
  onOpen: (file: FileContent) => void;
}

type Notice = { tone: "info" | "error"; text: string };

/** Codes for which the server says the file can never be opened as text; the file is then shown as binary. */
const UNOPENABLE_CODES = new Set(["not_text", "too_large"]);

/** The project's files as a tree: select a text file to open it. */
export function FileTree({ api, selectedPath, onOpen }: FileTreeProps) {
  const { list, reload } = useFileList(api);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [learnedBinary, setLearnedBinary] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<Notice | null>(null);

  if (list.status === "loading") {
    return (
      <p role="status" className="file-tree__message">
        Loading files
      </p>
    );
  }
  if (list.status === "failed") {
    return (
      <div role="alert" className="file-tree__message file-tree__message--error">
        <p>{list.message}</p>
        <button type="button" className="button" onClick={reload}>
          Try again
        </button>
      </div>
    );
  }

  const tree = buildTree(list.entries);

  function toggle(path: string): void {
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }

  async function open(node: TreeNode): Promise<void> {
    setNotice(null);
    const kind = learnedBinary.has(node.path) ? "binary" : classifyFile(node);
    if (kind === "binary") {
      setNotice({ tone: "info", text: `${node.name} is a binary file and cannot be opened in the editor.` });
      return;
    }
    if (kind === "large") {
      setNotice({ tone: "info", text: `${node.name} is larger than ${MAX_TEXT_BYTES / (1024 * 1024)} MB and cannot be opened in the editor.` });
      return;
    }
    try {
      onOpen(await api.readFile(node.path));
    } catch (error) {
      const message = error instanceof Error ? error.message : `${node.name} could not be opened.`;
      const code = (error as { code?: string }).code ?? "";
      if (UNOPENABLE_CODES.has(code)) setLearnedBinary((current) => new Set(current).add(node.path));
      setNotice({ tone: UNOPENABLE_CODES.has(code) ? "info" : "error", text: message });
    }
  }

  function renderNode(node: TreeNode): ReactNode {
    if (node.kind === "dir") {
      const expanded = !collapsed.has(node.path);
      return (
        <li key={node.path}>
          <button type="button" className="file-tree__row" aria-expanded={expanded} onClick={() => toggle(node.path)}>
            <Icon name="chevron" className={expanded ? "file-tree__chevron file-tree__chevron--open" : "file-tree__chevron"} />
            <Icon name="folder" />
            <span className="file-tree__name">{node.name}</span>
          </button>
          {expanded && node.children.length > 0 ? <ul className="file-tree__list">{node.children.map(renderNode)}</ul> : null}
        </li>
      );
    }
    const kind = learnedBinary.has(node.path) ? "binary" : classifyFile(node);
    return (
      <li key={node.path}>
        <button
          type="button"
          className={kind === "text" ? "file-tree__row" : "file-tree__row file-tree__row--unopenable"}
          aria-current={node.path === selectedPath ? "true" : undefined}
          onClick={() => void open(node)}
        >
          <span className="file-tree__spacer" />
          <Icon name="file" />
          <span className="file-tree__name">{node.name}</span>
          {kind === "text" ? null : <span className="file-tree__badge">{kind === "binary" ? "Binary" : "Too large"}</span>}
        </button>
      </li>
    );
  }

  return (
    <div className="file-tree">
      {tree.length === 0 ? (
        <EmptyState title="This project has no files yet">Create a file or upload one to get started.</EmptyState>
      ) : (
        <nav aria-label="Project files">
          <ul className="file-tree__list file-tree__list--root">{tree.map(renderNode)}</ul>
        </nav>
      )}
      {notice === null ? null : (
        <p role={notice.tone === "error" ? "alert" : "status"} className={`file-tree__notice file-tree__notice--${notice.tone}`}>
          {notice.text}
        </p>
      )}
    </div>
  );
}

import { useState, type ReactNode } from "react";
import type { ApiClient } from "../api/types.ts";
import { EmptyState } from "../components/EmptyState.tsx";
import { Icon } from "../components/Icon.tsx";
import { buildTree, classifyFile, type TreeNode } from "./tree.ts";
import { useFileList } from "./useFileList.ts";
import "./FileTree.css";

interface FileTreeProps {
  api: ApiClient;
  /** The file open in the editor, if any. */
  selectedPath: string | null;
}

/** The project's files as a tree. */
export function FileTree({ api, selectedPath }: FileTreeProps) {
  const { list, reload } = useFileList(api);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());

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
    const kind = classifyFile(node);
    return (
      <li key={node.path}>
        <button
          type="button"
          className={kind === "text" ? "file-tree__row" : "file-tree__row file-tree__row--unopenable"}
          aria-current={node.path === selectedPath ? "true" : undefined}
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
    </div>
  );
}

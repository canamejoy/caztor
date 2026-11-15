/**
 * Messages between Caztor and the page that shows it in a frame (a PaperSmith dashboard). Both directions are pinned
 * to the one origin the server was started with: selections are addressed to it, and requests are taken only from the
 * parent window at that origin.
 */

export interface PdfSelection {
  text: string;
  /** One-based page number. */
  page: number;
}

export const SELECTION_MESSAGE = "caztor:pdf-selection";
export const COMPOSE_MESSAGE = "caztor:compose";

/** Tells the embedding page what was selected in the PDF. */
export function postSelection(origin: string, selection: PdfSelection): void {
  window.parent.postMessage({ type: SELECTION_MESSAGE, text: selection.text, page: selection.page }, origin);
}

/** Calls `onCompose` with the text of every compose request from the embedding page. Returns the function that stops listening. */
export function listenForCompose(origin: string, onCompose: (text: string) => void): () => void {
  const listener = (event: MessageEvent) => {
    if (event.origin !== origin || event.source !== window.parent) return;
    const data: unknown = event.data;
    if (typeof data !== "object" || data === null) return;
    const { type, text } = data as { type?: unknown; text?: unknown };
    if (type === COMPOSE_MESSAGE && typeof text === "string" && text.trim() !== "") onCompose(text);
  };
  window.addEventListener("message", listener);
  return () => window.removeEventListener("message", listener);
}

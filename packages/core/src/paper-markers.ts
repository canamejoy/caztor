/** Where PaperSmith keeps a workspace's paper, and the prefix of the comment lines that delimit its named blocks. */
export const PAPERSMITH_MAIN = "paper/main.tex";
export const PAPER_MARKER_PREFIX = "%% paper-writing block";

/** The marker lines of a document, in order. Like PaperSmith, a line counts only when it starts with the prefix. */
export function paperMarkerLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line.startsWith(PAPER_MARKER_PREFIX));
}

/** Whether `after` holds exactly the markers of `before`, in the same order. PaperSmith finds each block by them. */
export function markersKept(before: string, after: string): boolean {
  const kept = paperMarkerLines(before);
  if (kept.length === 0) return true;
  const now = paperMarkerLines(after);
  return now.length === kept.length && now.every((line, index) => line === kept[index]);
}

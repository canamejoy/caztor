import type { RelPath } from "./ports.ts";

/** The first line of the note that tells the agent about an undo; also how a test or a reader recognises it. */
export const REVERT_NOTE_HEADER = "[Note from Caztor: the user undid your previous changes. These files were restored to their earlier content:";
/** Files named in the note; the rest are counted. */
export const MAX_NOTE_FILES = 30;

/** A file name goes on one line of the note, so it cannot add lines of its own. */
const oneLine = (path: string) => path.replace(/\s+/g, " ").trim();

/**
 * The message given to the agent: the user's text, preceded by a note naming the files an undo reverted since the
 * agent last worked. Without an undo it is the user's text, unchanged.
 */
export function buildPrompt(userText: string, revertedFiles: readonly RelPath[]): string {
  if (revertedFiles.length === 0) return userText;
  const named = revertedFiles.slice(0, MAX_NOTE_FILES).map((path) => `- ${oneLine(path)}`);
  const more = revertedFiles.length - named.length;
  const lines = [
    REVERT_NOTE_HEADER,
    ...named,
    ...(more > 0 ? [`- and ${more} more file${more === 1 ? "" : "s"}`] : []),
    "Do not assume your earlier edits to them still exist; read them again before you change them.]",
  ];
  return `${lines.join("\n")}\n\n${userText}`;
}

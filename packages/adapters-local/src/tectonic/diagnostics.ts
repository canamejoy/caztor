import { parseRelPath } from "@caztor/core";
import type { Diagnostic, RelPath } from "@caztor/core";

/** Maps a file name as the engine printed it to a project file, or null when it is not one. */
export type FileResolver = (raw: string) => RelPath | null;

/** Accepts a name that is already a valid project path (a leading `./` is ignored). */
export const defaultFileResolver: FileResolver = (raw) => {
  const parsed = parseRelPath(raw.startsWith("./") ? raw.slice(2) : raw);
  return parsed.ok ? parsed.value : null;
};

const LOCATED = /^(.+?):(\d+): (.*)$/;
const TRANSCRIPT_RULE = /^={20,}$/;
const WRAPPER_START = "something bad happened inside XeTeX; its output follows:";
const WRAPPER_END = "the XeTeX engine had an unrecoverable error";
const IGNORED_ERRORS_MARKER = "errors were issued by the TeX engine, but were ignored";
const WARNINGS_MARKER = "warnings were issued by the TeX engine";
const CAUSED_BY = "caused by: ";

interface Entry {
  diagnostic: Diagnostic;
  located: boolean;
  causes: string[];
}

function located(severity: Diagnostic["severity"], rest: string, resolve: FileResolver): Entry | null {
  const match = LOCATED.exec(rest);
  if (match === null || match[1]!.includes("`")) return null;
  const raw = match[1]!;
  const message = match[3]!;
  const file = resolve(raw);
  const diagnostic: Diagnostic =
    file === null
      ? { severity, file: null, line: null, message: `${raw}: ${message}`, source: "stderr" }
      : { severity, file, line: Number(match[2]), message, source: "stderr" };
  return { diagnostic, located: file !== null, causes: [] };
}

function unlocated(severity: Diagnostic["severity"], message: string): Entry {
  return { diagnostic: { severity, file: null, line: null, message, source: "stderr" }, located: false, causes: [] };
}

const keyOf = ({ diagnostic: d }: Entry): string => `${d.severity}|${d.file}|${d.line}|${d.message}`;

/**
 * Reads the engine's stderr. TeX errors arrive as `error: <file>:<line>: <message>`; the engine's own wrapper lines
 * and the transcript it prints on a halt are not user errors and are dropped when a located error explains the failure.
 * A rerun repeats its errors, so identical diagnostics are listed once.
 */
export function parseStderr(text: string, resolve: FileResolver = defaultFileResolver): Diagnostic[] {
  const entries: Entry[] = [];
  let wrapper: Entry | null = null;
  let last: Entry | null = null;
  let awaitingTranscript = false;
  let inTranscript = false;

  const add = (entry: Entry): void => {
    last = entry;
    if (!entries.some((existing) => keyOf(existing) === keyOf(entry))) entries.push(entry);
  };

  for (const line of text.split(/\r?\n/)) {
    if (TRANSCRIPT_RULE.test(line)) {
      if (awaitingTranscript) inTranscript = true;
      else inTranscript = false;
      awaitingTranscript = false;
      continue;
    }
    if (inTranscript) continue;

    if (line.startsWith("error: ")) {
      const rest = line.slice("error: ".length);
      if (rest === WRAPPER_START) {
        awaitingTranscript = true;
      } else if (rest === WRAPPER_END) {
        wrapper = unlocated("error", rest);
        last = wrapper;
      } else {
        add(located("error", rest, resolve) ?? unlocated("error", rest));
      }
    } else if (line.startsWith("warning: ")) {
      const rest = line.slice("warning: ".length);
      if (rest.startsWith(IGNORED_ERRORS_MARKER) || rest.startsWith(WARNINGS_MARKER)) continue;
      add(located("warning", rest, resolve) ?? unlocated("warning", rest));
    } else if (line.startsWith(CAUSED_BY)) {
      (last as Entry | null)?.causes.push(line.slice(CAUSED_BY.length));
    }
  }

  const explained = entries.some((entry) => entry.diagnostic.severity === "error" && entry.located);
  const lastError = [...entries].reverse().find((entry) => entry.diagnostic.severity === "error");
  if (wrapper !== null) {
    if (!explained) entries.push(wrapper);
    else if (lastError !== undefined) lastError.causes.push(...wrapper.causes);
  }

  return entries.map(({ diagnostic, causes }) => (causes.length === 0 ? diagnostic : { ...diagnostic, detail: causes.join("\n") }));
}

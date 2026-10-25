import type { ChatHistoryPort, ChatTurnRecord, ProviderId, TurnEvent } from "@caztor/core";
import { PROVIDER_IDS } from "@caztor/core";
import type { FileSystem } from "./infra.ts";
import { createKeyedLock } from "./keyed-lock.ts";

/** The stored conversation of one provider keeps at most this many turns and this many bytes; the oldest turns go first. */
export const MAX_HISTORY_TURNS = 200;
export const MAX_HISTORY_BYTES = 1024 * 1024;
/** One prompt or one answer is shortened beyond this many characters. */
const MAX_TEXT_CHARS = 50_000;
const SHORTENED = "\n[shortened by Caztor to keep the saved conversation small]";

const EVENT_TYPES: ReadonlySet<string> = new Set([
  "session", "text_delta", "text", "tool_start", "tool_update", "tool_end", "notice", "error", "done", "turn_started", "files_changed",
]);

export interface ChatHistoryOptions {
  fs: FileSystem;
  /** Absolute path of the project folder. */
  root: string;
}

const lock = createKeyedLock();

/** The history location is a link or something else it must not use; the message is fit for the user. */
class ChatHistoryRefused extends Error {}
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function parseLine(line: string, provider: ProviderId): ChatTurnRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const { turnId, prompt, startedAt, events } = value;
  if (value["provider"] !== provider || typeof turnId !== "string" || typeof prompt !== "string" || typeof startedAt !== "number") return null;
  if (!Array.isArray(events)) return null;
  const known = events.filter((event): event is TurnEvent => isRecord(event) && typeof event["type"] === "string" && EVENT_TYPES.has(event["type"]));
  return { turnId, provider, prompt, startedAt, events: known };
}

const shorten = (text: string) => (text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) + SHORTENED : text);

function shortened(record: ChatTurnRecord): ChatTurnRecord {
  return {
    ...record,
    prompt: shorten(record.prompt),
    events: record.events.map((event) => (event.type === "text" || event.type === "text_delta" ? { ...event, text: shorten(event.text) } : event)),
  };
}

/** The conversation of each provider, one JSON line per turn, in `.caztor/chat/<provider>.jsonl`. */
export function createChatHistory(options: ChatHistoryOptions): ChatHistoryPort {
  const { fs, root } = options;
  const folder = `${root}/.caztor/chat`;
  const fileOf = (provider: ProviderId) => `${folder}/${provider}.jsonl`;

  /**
   * Refuses a `.caztor` or `.caztor/chat` that is a link or not a folder, and a history file that is a link, so the
   * history can neither be written nor read outside its own folder. A missing part is fine: it is created on write.
   */
  async function guard(provider: ProviderId): Promise<void> {
    const parts: Array<[string, boolean]> = [[`${root}/.caztor`, true], [folder, true], [fileOf(provider), false]];
    for (const [path, isFolder] of parts) {
      let stats;
      try {
        stats = await fs.lstat(path);
      } catch (error) {
        if ((error as { code?: string } | null)?.code === "ENOENT") return;
        throw error;
      }
      if (stats.isSymbolicLink()) throw new ChatHistoryRefused(isFolder ? `${path} is a link, not a plain folder` : `${path} is a link`);
      if (isFolder ? !stats.isDirectory() : !stats.isFile()) throw new ChatHistoryRefused(`${path} is not a plain ${isFolder ? "folder" : "file"}`);
    }
  }

  async function readTurns(provider: ProviderId): Promise<ChatTurnRecord[]> {
    let text: string;
    try {
      await guard(provider);
      text = new TextDecoder().decode(await fs.readFile(fileOf(provider)));
    } catch (error) {
      if (error instanceof ChatHistoryRefused || (error as { code?: string } | null)?.code === "ENOENT") return [];
      throw error;
    }
    const turns: ChatTurnRecord[] = [];
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      const turn = parseLine(line, provider);
      if (turn !== null) turns.push(turn);
    }
    return turns;
  }

  async function write(provider: ProviderId, turns: ChatTurnRecord[]): Promise<void> {
    let lines = turns.map((turn) => JSON.stringify(turn));
    let size = lines.reduce((sum, line) => sum + line.length + 1, 0);
    while (size > MAX_HISTORY_BYTES && lines.length > 1) {
      size -= lines[0]!.length + 1;
      lines = lines.slice(1);
    }
    await fs.mkdir(folder, { recursive: true });
    const temporary = `${fileOf(provider)}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, new TextEncoder().encode(lines.map((line) => `${line}\n`).join("")), { mode: 0o600 });
      await fs.rename(temporary, fileOf(provider));
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }

  return {
    load: (provider) => lock([fileOf(provider)], () => readTurns(provider)),
    append: (record) =>
      lock([fileOf(record.provider)], async () => {
        if (!PROVIDER_IDS.includes(record.provider)) throw new Error(`Unknown provider: ${record.provider}`);
        await guard(record.provider);
        const turns = await readTurns(record.provider);
        turns.push(shortened(record));
        await write(record.provider, turns.slice(-MAX_HISTORY_TURNS));
      }),
    clear: (provider) =>
      lock([fileOf(provider)], async () => {
        try {
          await guard(provider);
        } catch (error) {
          if (error instanceof ChatHistoryRefused) return;
          throw error;
        }
        await fs.rm(fileOf(provider), { force: true });
      }),
  };
}

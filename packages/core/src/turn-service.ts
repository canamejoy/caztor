import { compactEvents, type ChatHistoryPort } from "./chat-history.ts";
import { buildPrompt } from "./prompt.ts";
import type {
  AgentDefinition,
  AgentRunnerPort,
  ChangedFile,
  ProviderId,
  ProvisionerPort,
  ProvisionOutcome,
  RelPath,
  RestoreResult,
  Result,
  SnapshotPort,
  StatePort,
  TurnEvent,
  UserWrite,
} from "./ports.ts";

/** Turns kept undoable, as the design says. */
export const KEEP_TURNS = 20;
/** Longest message the chat accepts. */
export const MAX_PROMPT_CHARS = 100_000;

/** Why a turn did not start. Nothing was provisioned, captured or spawned. */
export type StartRefusal =
  | { code: "busy"; message: string }
  | { code: "invalid_prompt"; message: string }
  | { code: "unknown_provider"; message: string }
  | { code: "not_installed"; message: string }
  | { code: "model_required"; message: string };

export interface UserWriteRecording {
  /** Starts recording what the user saves through the file API. */
  begin(): void;
  /** What was saved so far, without stopping. */
  peek(): ReadonlyMap<RelPath, UserWrite>;
  /** Stops recording and returns what was saved. */
  end(): ReadonlyMap<RelPath, UserWrite>;
}

const sameWrites = (a: ReadonlyMap<RelPath, UserWrite>, b: ReadonlyMap<RelPath, UserWrite>): boolean =>
  a.size === b.size && [...b].every(([path, write]) => a.get(path)?.first === write.first && a.get(path)?.last === write.last && a.has(path));

export interface TurnServiceDeps {
  runners: Partial<Record<ProviderId, AgentRunnerPort>>;
  provisioner: ProvisionerPort;
  snapshots: SnapshotPort;
  state: StatePort;
  userWrites: UserWriteRecording;
  /** Makes the project store look at the disk now, so the editor learns what the agent changed. */
  rescan(): Promise<void>;
  history?: ChatHistoryPort;
  newId?: () => string;
  now?: () => number;
  keepTurns?: number;
}

export interface TurnSubscriber {
  /** `seq` counts from 1 within the turn. */
  onEvent(event: TurnEvent, seq: number): void;
  /** Called once, after the last event. */
  onEnd(): void;
}

export interface TurnSummary {
  turnId: string;
  provider: ProviderId;
  running: boolean;
}

export type UndoOutcome = RestoreResult | { status: "busy" };

export interface TurnService {
  /** Accepts the turn and runs it in the background; the answer comes before the agent starts. */
  start(req: { provider: ProviderId; prompt: string }): Promise<Result<{ turnId: string }, StartRefusal>>;
  /** Asks the running turn to stop. False when `turnId` is not the running turn. */
  stop(turnId: string): boolean;
  /**
   * Replays the events after `after` and then follows the turn. A dropped subscriber costs the turn nothing: it runs
   * on the server. Null when `turnId` is not the current or the last turn.
   */
  subscribe(turnId: string, subscriber: TurnSubscriber, after?: number): (() => void) | null;
  /** The running turn, or the last one that ended; null before the first. */
  current(): TurnSummary | null;
  undo(turnId: string, mode: "strict" | "skip_conflicts" | "force"): Promise<UndoOutcome>;
  /** Starts a new chat for the provider. False while a turn runs. */
  resetSession(provider: ProviderId): Promise<boolean>;
  /** Writes Caztor's definition over the one the user changed. Refused while a turn runs. */
  replaceDefinition(provider: ProviderId): Promise<Result<{ outcomes: ProvisionOutcome[] }, { code: "busy" | "provision_failed"; message: string }>>;
  /** Resolves when no turn runs. */
  idle(): Promise<void>;
  /** Stops the running turn and waits for it to end. */
  shutdown(): Promise<void>;
}

interface Turn {
  id: string;
  provider: ProviderId;
  prompt: string;
  startedAt: number;
  events: TurnEvent[];
  ended: boolean;
  controller: AbortController;
  subscribers: Set<TurnSubscriber>;
  finished: Promise<void>;
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * One chat turn at a time per project: provision the definition, start recording the user's saves, take the snapshot,
 * run the agent, then work out which files it changed. The turn runs on the server whether or not anyone listens.
 */
export function createTurnService(deps: TurnServiceDeps): TurnService {
  const { runners, provisioner, snapshots, state, userWrites, history } = deps;
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const now = deps.now ?? (() => Date.now());
  const keepTurns = deps.keepTurns ?? KEEP_TURNS;

  let starting = false;
  let last: Turn | null = null;
  /** Files an undo reverted since the agent last worked; the next prompt names them. */
  let reverted: RelPath[] = [];

  const running = () => last !== null && !last.ended;

  function emit(turn: Turn, event: TurnEvent): void {
    turn.events.push(event);
    const seq = turn.events.length;
    for (const subscriber of [...turn.subscribers]) {
      try {
        subscriber.onEvent(event, seq);
      } catch {
        // A failing subscriber must not stop the turn or the others.
      }
    }
  }

  async function finish(turn: Turn): Promise<void> {
    if (history !== undefined) {
      try {
        await history.append({
          turnId: turn.id,
          provider: turn.provider,
          prompt: turn.prompt,
          startedAt: turn.startedAt,
          events: compactEvents(turn.events),
        });
      } catch (error) {
        // A conversation that cannot be stored is still shown; it is just not restored after a reload.
        emit(turn, { type: "notice", level: "warning", message: `This conversation could not be saved, so it will not be restored after a reload: ${errorText(error)}` });
      }
    }
    turn.ended = true;
    const subscribers = [...turn.subscribers];
    turn.subscribers.clear();
    for (const subscriber of subscribers) {
      try {
        subscriber.onEnd();
      } catch {
        // See above.
      }
    }
  }

  const failTurn = (turn: Turn, code: "snapshot_failed" | "provider_error", message: string, detail?: string): void => {
    emit(turn, { type: "error", code, message, ...(detail === undefined ? {} : { detail }) });
    emit(turn, { type: "done", reason: "failed" });
  };

  /** Chooses between resuming and starting over, and tells the chat when the conversation starts over. */
  async function chooseSession(turn: Turn, runner: AgentRunnerPort, agent: AgentDefinition): Promise<string | null> {
    const record = (await state.load()).sessions[turn.provider];
    if (record === undefined) return null;
    if (record.agentHash !== agent.hash) {
      emit(turn, { type: "notice", level: "info", message: "New conversation started because the agent definition changed." });
      return null;
    }
    if (record.isolation !== runner.isolation) {
      emit(turn, { type: "notice", level: "info", message: "New conversation started because the isolation level changed." });
      return null;
    }
    return record.sessionId;
  }

  async function rememberSession(turn: Turn, runner: AgentRunnerPort, agent: AgentDefinition, sessionId: string): Promise<void> {
    const current = await state.load();
    await state.update({
      sessions: { ...current.sessions, [turn.provider]: { sessionId, agentHash: agent.hash, isolation: runner.isolation } },
    });
  }

  /** Runs the agent and forwards its events; makes sure the turn gets exactly one `done`. */
  async function runAgent(turn: Turn, runner: AgentRunnerPort, agent: AgentDefinition, model: string | null, sessionId: string | null, prompt: string): Promise<void> {
    const signal = turn.controller.signal;
    let doneSeen = false;
    let failure: unknown;
    try {
      for await (const event of runner.runTurn({ prompt, sessionId, model, agent }, signal)) {
        if (event.type === "session") await rememberSession(turn, runner, agent, event.sessionId).catch(() => {});
        emit(turn, event);
        if (event.type === "done") {
          doneSeen = true;
          break;
        }
      }
    } catch (error) {
      failure = error;
    }
    if (doneSeen) return;
    if (signal.aborted) {
      emit(turn, { type: "done", reason: "cancelled" });
      return;
    }
    if (failure !== undefined) failTurn(turn, "provider_error", "The agent stopped unexpectedly.", errorText(failure));
    else failTurn(turn, "provider_error", "The agent ended without finishing its answer.");
  }

  async function compare(turn: Turn, writes: ReadonlyMap<RelPath, UserWrite>): Promise<ChangedFile[]> {
    try {
      const found = await snapshots.diff(turn.id, writes);
      if (found.ok) return found.value;
      emit(turn, { type: "notice", level: "warning", message: `The list of changed files could not be worked out: ${found.error.message}` });
    } catch (error) {
      emit(turn, { type: "notice", level: "warning", message: `The list of changed files could not be worked out: ${errorText(error)}` });
    }
    return [];
  }

  /**
   * The recorder keeps running until the comparison is done, so a save that lands between the agent's last event and the
   * list of changes still counts as the user's. If one landed during the comparison, it is made again with the final record.
   */
  async function changedFiles(turn: Turn, endRecording: () => ReadonlyMap<RelPath, UserWrite>): Promise<ChangedFile[]> {
    try {
      await deps.rescan();
    } catch {
      // The periodic rescan will catch up.
    }
    const used = userWrites.peek();
    const files = await compare(turn, used);
    const final = endRecording();
    return sameWrites(used, final) ? files : compare(turn, final);
  }

  async function execute(turn: Turn, runner: AgentRunnerPort, model: string | null): Promise<void> {
    const signal = turn.controller.signal;
    const provisioned = await provisioner.ensure(turn.provider);
    if (!provisioned.ok) {
      failTurn(turn, "provider_error", `The agent definition could not be prepared: ${provisioned.error.message}`);
      return;
    }
    const { outcomes, agent } = provisioned.value;
    for (const outcome of outcomes) {
      if (outcome.status !== "skipped_user_modified") continue;
      emit(turn, {
        type: "notice",
        level: "warning",
        message: `${outcome.target} was changed by you, so Caztor kept your version. Replace it to use Caztor's definition.`,
        action: "replace_definition",
      });
    }
    const sessionId = await chooseSession(turn, runner, agent);
    if (signal.aborted) {
      emit(turn, { type: "done", reason: "cancelled" });
      return;
    }

    // Recording starts before the snapshot: a save that lands while the snapshot is taken belongs to the user.
    userWrites.begin();
    let recording = true;
    try {
      const captured = await snapshots.capture(turn.id);
      if (!captured.ok) {
        userWrites.end();
        recording = false;
        failTurn(turn, "snapshot_failed", `The turn did not start because a snapshot of your project could not be taken: ${captured.error.message}`);
        return;
      }
      await snapshots.prune(keepTurns).catch(() => []);
      emit(turn, {
        type: "turn_started",
        turnId: turn.id,
        provider: turn.provider,
        snapshotPartial: captured.value.partial,
        unprotected: captured.value.unprotected,
      });

      if (signal.aborted) emit(turn, { type: "done", reason: "cancelled" });
      else {
        const prompt = buildPrompt(turn.prompt, reverted);
        reverted = [];
        await runAgent(turn, runner, agent, model, sessionId, prompt);
      }

      const files = await changedFiles(turn, () => {
        recording = false;
        return userWrites.end();
      });
      emit(turn, { type: "files_changed", turnId: turn.id, files });
    } finally {
      if (recording) userWrites.end();
    }
  }

  return {
    async start({ provider, prompt }) {
      if (starting || running()) return { ok: false, error: { code: "busy", message: "A turn is already running. Wait for it to finish or stop it." } };
      starting = true;
      let runner: AgentRunnerPort;
      let model: string | null;
      try {
        if (prompt.trim() === "") return { ok: false, error: { code: "invalid_prompt", message: "Write a message first." } };
        if (prompt.length > MAX_PROMPT_CHARS) {
          return { ok: false, error: { code: "invalid_prompt", message: `The message is too long (the limit is ${MAX_PROMPT_CHARS.toLocaleString("en-US")} characters).` } };
        }
        const found = runners[provider];
        if (found === undefined) return { ok: false, error: { code: "unknown_provider", message: `There is no adapter for ${provider}.` } };
        runner = found;
        let status;
        try {
          status = await runner.detect();
        } catch (error) {
          return { ok: false, error: { code: "not_installed", message: `${provider} could not be checked: ${errorText(error)}` } };
        }
        if (!status.installed) {
          return { ok: false, error: { code: "not_installed", message: status.unavailableReason ?? `${provider} is not installed.` } };
        }
        model = (await state.load()).models[provider] ?? null;
        if (status.requiresModel && model === null) {
          return { ok: false, error: { code: "model_required", message: `Choose a model for ${provider} before sending a message.` } };
        }
      } finally {
        starting = false;
      }

      const turn: Turn = {
        id: newId(),
        provider,
        prompt,
        startedAt: now(),
        events: [],
        ended: false,
        controller: new AbortController(),
        subscribers: new Set(),
        finished: Promise.resolve(),
      };
      last = turn;
      turn.finished = execute(turn, runner, model)
        .catch((error: unknown) => {
          // Anything unforeseen still ends the turn with an error and a done.
          if (!turn.events.some((event) => event.type === "done")) failTurn(turn, "provider_error", "The turn failed unexpectedly.", errorText(error));
        })
        .then(() => finish(turn));
      return { ok: true, value: { turnId: turn.id } };
    },

    stop(turnId) {
      if (last === null || last.id !== turnId || last.ended || last.controller.signal.aborted) return false;
      last.controller.abort();
      return true;
    },

    subscribe(turnId, subscriber, after = 0) {
      const turn = last;
      if (turn === null || turn.id !== turnId) return null;
      turn.events.forEach((event, index) => {
        if (index + 1 > after) subscriber.onEvent(event, index + 1);
      });
      if (turn.ended) {
        subscriber.onEnd();
        return () => {};
      }
      turn.subscribers.add(subscriber);
      return () => void turn.subscribers.delete(subscriber);
    },

    current: () => (last === null ? null : { turnId: last.id, provider: last.provider, running: !last.ended }),

    async undo(turnId, mode) {
      if (starting || running()) return { status: "busy" };
      const result = await snapshots.restore(turnId, mode);
      if (result.status === "restored") {
        for (const file of result.files) if (!reverted.includes(file)) reverted.push(file);
      }
      try {
        await deps.rescan();
      } catch {
        // The periodic rescan will catch up.
      }
      return result;
    },

    async resetSession(provider) {
      if (starting || running()) return false;
      const { sessions } = await state.load();
      const { [provider]: _forgotten, ...rest } = sessions;
      await state.update({ sessions: rest });
      await history?.clear(provider);
      return true;
    },

    async replaceDefinition(provider) {
      if (starting || running()) return { ok: false, error: { code: "busy", message: "A turn is running. Try again when it has finished." } };
      const result = await provisioner.ensure(provider, { replace: true });
      if (!result.ok) return { ok: false, error: { code: "provision_failed", message: result.error.message } };
      return { ok: true, value: { outcomes: result.value.outcomes } };
    },

    async idle() {
      while (last !== null && !last.ended) await last.finished;
    },

    async shutdown() {
      if (last !== null && !last.ended) last.controller.abort();
      await this.idle();
    },
  };
}

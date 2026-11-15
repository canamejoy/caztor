import { randomUUID } from "node:crypto";
import { parseRelPath, type CompileEvent, type CompileRequest, type CompileResult, type CompilerPort, type Diagnostic, type RelPath } from "@caztor/core";
import type { Clock, FileSystem, ProcessSpawner } from "../infra.ts";
import { buildCompileEnv } from "./command.ts";

/**
 * A project whose source is not itself a LaTeX document can declare how it is built, in `.caztor/build.json`:
 *
 *     { "when": ["paper/main.tex"], "before": ["python3", "paper/build_preview.py"], "root": "paper/preview.tex" }
 *
 * Compiling a file listed in `when` first runs `before` (an argument list, no shell) in the project folder, then
 * compiles `root` instead. `.caztor/` is hidden from the file API, so only someone with access to the folder itself
 * declares the step. The step gets the engine's allowlisted environment, never API keys, and does not run in a
 * sandboxed compile: it is the project's own code, run as the host.
 */
export const RECIPE_FILE = ".caztor/build.json";
export const RECIPE_TIME_LIMIT_MS = 120_000;
const MAX_OUTPUT_BYTES = 16 * 1024;

export interface BuildRecipe {
  when: RelPath[];
  before: string[];
  root: RelPath;
}

export interface BuildRecipeOptions {
  fs: FileSystem;
  spawner: ProcessSpawner;
  clock: Clock;
  /** Absolute path of the project folder. */
  root: string;
  /** The server's environment. Only the engine's allowlisted names reach the step. */
  parentEnv: Readonly<Record<string, string | undefined>>;
  timeoutMs?: number;
}

type Parsed = { ok: true; recipe: BuildRecipe } | { ok: false; message: string };

export function parseRecipe(text: string): Parsed {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, message: "it is not valid JSON" };
  }
  if (typeof value !== "object" || value === null) return { ok: false, message: "it must be an object" };
  const { when, before, root } = value as Record<string, unknown>;
  if (!Array.isArray(when) || when.length === 0 || !when.every((item) => typeof item === "string")) return { ok: false, message: '"when" must list the files it applies to' };
  if (!Array.isArray(before) || before.length === 0 || !before.every((item) => typeof item === "string" && item !== "")) return { ok: false, message: '"before" must be a command as a list of arguments, for example ["python3", "build.py"]' };
  if (typeof root !== "string") return { ok: false, message: '"root" must be the file to compile' };
  const paths: RelPath[] = [];
  for (const path of [...(when as string[]), root]) {
    const parsed = parseRelPath(path);
    if (!parsed.ok) return { ok: false, message: `"${path}" is not a path inside the project` };
    paths.push(parsed.value);
  }
  return { ok: true, recipe: { when: paths.slice(0, -1), before: before as string[], root: paths[paths.length - 1]! } };
}

/** Wraps a compiler so that a project's build recipe runs before the files it names are compiled. */
export function withBuildRecipe(inner: CompilerPort, options: BuildRecipeOptions): CompilerPort {
  const { fs, spawner, clock, root } = options;
  const env = buildCompileEnv(options.parentEnv);
  const limit = options.timeoutMs ?? RECIPE_TIME_LIMIT_MS;

  async function load(): Promise<Parsed | null> {
    let bytes: Uint8Array;
    try {
      bytes = await fs.readFile(`${root}/${RECIPE_FILE}`);
    } catch {
      return null;
    }
    return parseRecipe(new TextDecoder().decode(bytes));
  }

  type StepOutcome = { status: "ok" } | { status: Exclude<CompileResult["status"], "success">; diagnostic?: Diagnostic };

  async function runStep(recipe: BuildRecipe, signal: AbortSignal): Promise<StepOutcome> {
    const [file, ...args] = recipe.before;
    const shown = recipe.before.join(" ");
    const child = spawner.spawn({ file: file!, args, cwd: root, env });
    let output = "";
    const collect = async (stream: AsyncIterable<Uint8Array>) => {
      const decoder = new TextDecoder();
      for await (const chunk of stream) {
        if (output.length < MAX_OUTPUT_BYTES) output += decoder.decode(chunk, { stream: true });
      }
    };
    let ended: "timed-out" | "cancelled" | null = null;
    const stop = (why: "timed-out" | "cancelled") => {
      ended ??= why;
      child.killGroup("SIGTERM");
      clock.setTimeout(() => child.killGroup("SIGKILL"), 2000);
    };
    const cancelTimer = clock.setTimeout(() => stop("timed-out"), limit);
    const onAbort = () => stop("cancelled");
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    try {
      const [exit] = await Promise.all([child.exit, collect(child.stdout), collect(child.stderr)]);
      if (ended === "cancelled") return { status: "cancelled" };
      if (ended === "timed-out") return { status: "timed-out", diagnostic: problem(`The build step \`${shown}\` took longer than ${Math.round(limit / 1000)} s and was stopped.`, output) };
      if (exit.code !== 0) return { status: "failed", diagnostic: problem(`The build step \`${shown}\` from ${RECIPE_FILE} failed with exit code ${exit.code ?? exit.signal}.`, output) };
      return { status: "ok" };
    } catch (error) {
      return { status: "failed", diagnostic: problem(`The build step \`${shown}\` from ${RECIPE_FILE} could not start: ${error instanceof Error ? error.message : String(error)}.`) };
    } finally {
      cancelTimer();
      signal.removeEventListener("abort", onAbort);
    }
  }

  async function* compile(req: CompileRequest, signal: AbortSignal): AsyncGenerator<CompileEvent> {
    const loaded = await load();
    if (loaded === null || (loaded.ok && !loaded.recipe.when.includes(req.main))) {
      yield* inner.compile(req, signal);
      return;
    }
    const compileId = randomUUID();
    const startedAt = clock.now();
    const finish = (status: CompileResult["status"], diagnostic?: Diagnostic): CompileEvent => ({
      type: "finished",
      compileId,
      result: { status, pdfRev: null, diagnostics: diagnostic === undefined ? [] : [diagnostic], durationMs: clock.now() - startedAt, logAvailable: false },
    });
    if (!loaded.ok) {
      yield { type: "started", compileId };
      yield finish("failed", problem(`The build recipe ${RECIPE_FILE} is not valid: ${loaded.message}.`));
      return;
    }
    const { recipe } = loaded;
    if (req.sandboxed === true) {
      yield { type: "started", compileId };
      yield finish("failed", problem(`${RECIPE_FILE} runs a project command before compiling ${req.main}, which a sandboxed compile does not allow. Turn off "Sandboxed compile", or compile ${recipe.root} directly.`));
      return;
    }
    yield { type: "started", compileId };
    const step = await runStep(recipe, signal);
    if (step.status !== "ok") {
      yield finish(step.status, step.diagnostic);
      return;
    }
    // The inner compiler announces its own run; the step's id is not reused for it.
    for await (const event of inner.compile({ ...req, main: recipe.root }, signal)) {
      if (event.type === "started") continue;
      yield event.type === "finished" ? { ...event, compileId } : event;
    }
  }

  return { available: () => inner.available(), readArtifact: (kind) => inner.readArtifact(kind), compile };
}

function problem(message: string, output?: string): Diagnostic {
  const detail = output?.trim();
  return { severity: "error", file: null, line: null, message, ...(detail === undefined || detail === "" ? {} : { detail: detail.slice(-4000) }), source: "caztor" };
}

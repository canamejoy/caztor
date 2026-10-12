export type ParsedArgs = { ok: true; projectDir: string } | { ok: false; usage: string };

const USAGE = "Usage: npm start -- <projectDir>";

/** `argv` is `process.argv`: runtime, script, then the arguments. Exactly one project folder is expected. */
export function parseProjectDir(argv: readonly string[]): ParsedArgs {
  const args = argv.slice(2);
  if (args[0] === "--") args.shift();
  const [projectDir, ...rest] = args;
  if (projectDir === undefined || projectDir === "" || projectDir.startsWith("-") || rest.length > 0) {
    return { ok: false, usage: USAGE };
  }
  return { ok: true, projectDir };
}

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

export interface Exposure {
  /** The address to bind. */
  host: string;
  /** The names collaborators reach Caztor by, allowed in Host and Origin besides loopback. */
  publicNames: string[];
  /** A TLS proxy fronts Caztor: cookies get `Secure`, links use https. */
  secure: boolean;
}

export type Command =
  | { ok: true; command: "serve"; projectDir: string; exposure: Exposure }
  | { ok: true; command: "invite"; name: string; exposure: Exposure }
  | { ok: true; command: "users" }
  | { ok: true; command: "revoke"; id: string }
  | { ok: false; usage: string };

const COMMAND_USAGE = [
  "Usage: npm start -- <projectDir> [--host <address>] [--public-name <name[:port]>]... [--secure]",
  "       npm start -- invite <name> [--public-name <name[:port]>] [--secure]",
  "       npm start -- users",
  "       npm start -- revoke <id>",
  "Environment: CAZTOR_HOST, CAZTOR_PUBLIC_NAME (comma separated), CAZTOR_SECURE=1.",
].join("\n");

/**
 * The command line, with exposure settings from the options or else from the environment. `invite`, `users` and
 * `revoke` come first, so a project folder with one of those names is given as `./invite`.
 */
export function parseCommand(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): Command {
  const args = argv.slice(2);
  if (args[0] === "--") args.shift();
  const usage = { ok: false, usage: COMMAND_USAGE } as const;
  const positional: string[] = [];
  let host: string | undefined;
  const names: string[] = [];
  let secure = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const [flag, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    if (flag === "--secure" && inline === undefined) secure = true;
    else if (flag === "--host" || flag === "--public-name") {
      const value = inline ?? args[(index += 1)];
      if (value === undefined || value === "" || value.startsWith("-")) return usage;
      if (flag === "--host") host = value;
      else names.push(value);
    } else if (arg.startsWith("-") || arg === "") return usage;
    else positional.push(arg);
  }
  const fromEnv = (env["CAZTOR_PUBLIC_NAME"] ?? "").split(",").map((name) => name.trim()).filter((name) => name !== "");
  const exposure: Exposure = {
    host: host ?? (env["CAZTOR_HOST"] || "127.0.0.1"),
    publicNames: names.length > 0 ? names : fromEnv,
    secure: secure || env["CAZTOR_SECURE"] === "1",
  };
  const [first, ...rest] = positional;
  if (first === "invite") return rest.length > 0 ? { ok: true, command: "invite", name: rest.join(" "), exposure } : usage;
  if (first === "users") return rest.length === 0 ? { ok: true, command: "users" } : usage;
  if (first === "revoke") return rest.length === 1 ? { ok: true, command: "revoke", id: rest[0]! } : usage;
  if (first === undefined || rest.length > 0) return usage;
  return { ok: true, command: "serve", projectDir: first, exposure };
}

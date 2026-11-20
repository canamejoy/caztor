import type { ProviderId } from "@caztor/core";
import type { FileSystem } from "../infra.ts";

/**
 * Which providers the host is already signed in to on this computer, from the sign-in files their own CLIs keep. In
 * account mode Caztor runs those CLIs with the host's home, so the same sign-in serves every project, a PaperSmith
 * workspace included. Only whether a non-empty regular file is there is checked; no file is read. A sign-in that has
 * expired shows up at the next turn, which reports it as before.
 */
export async function signedInProviders(fs: FileSystem, env: Readonly<Record<string, string | undefined>>): Promise<ProviderId[]> {
  const home = env["HOME"] ?? "";
  const files: Array<[ProviderId, string]> = [
    ["claude", `${env["CLAUDE_CONFIG_DIR"] || `${home}/.claude`}/.credentials.json`],
    ["pi", `${env["PI_CODING_AGENT_DIR"] || `${home}/.pi/agent`}/auth.json`],
    ["opencode", `${env["XDG_DATA_HOME"] || `${home}/.local/share`}/opencode/auth.json`],
    ["antigravity", `${home}/.gemini/antigravity-cli/antigravity-oauth-token`],
  ];
  const found: ProviderId[] = [];
  for (const [provider, file] of files) {
    if (provider === "claude" && (env["CLAUDE_CODE_OAUTH_TOKEN"] ?? "") !== "") {
      found.push(provider);
      continue;
    }
    if (home === "" && !file.startsWith("/")) continue;
    const stats = await fs.lstat(file).catch(() => null);
    if (stats !== null && stats.isFile() && !stats.isSymbolicLink() && stats.size > 0) found.push(provider);
  }
  return found;
}

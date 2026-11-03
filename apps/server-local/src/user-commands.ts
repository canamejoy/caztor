import { createUserStore, credentialConfigHome, type FileSystem } from "@caztor/adapters-local";
import type { Command } from "./cli.ts";
import { checkExposure } from "./server.ts";

type UserCommand = Extract<Command, { command: "invite" | "users" | "revoke" }>;

/**
 * `invite`, `users` and `revoke` change the users store directly, under its lock, rather than asking the running
 * server: no new channel and no launch token on disk are needed, and the server reads the store on every check,
 * so a revoke signs the collaborator out at once.
 */
export async function runUserCommand(
  command: UserCommand,
  deps: { fs: FileSystem; env: Readonly<Record<string, string | undefined>> },
): Promise<{ code: number; lines: string[] }> {
  const configHome = credentialConfigHome(deps.env);
  if (configHome === null) return { code: 1, lines: ["Caztor cannot tell where your configuration folder is (set HOME or XDG_CONFIG_HOME)."] };
  const store = createUserStore({ fs: deps.fs, configHome, uid: process.getuid?.() ?? null });

  if (command.command === "invite") {
    let publicNames: string[];
    try {
      publicNames = checkExposure(command.exposure.host, command.exposure.publicNames).publicNames;
    } catch (error) {
      return { code: 1, lines: [error instanceof Error ? error.message : String(error)] };
    }
    if (publicNames.length === 0) return { code: 1, lines: ["Give the name collaborators reach Caztor by, the same as the server's: --public-name <name[:port]> (and --secure behind a TLS proxy)."] };
    const made = await store.createInvite(command.name);
    if (!made.ok) return { code: 1, lines: [made.error.message] };
    const link = `${command.exposure.secure ? "https" : "http"}://${publicNames[0]}/invite/${made.value.code}`;
    return {
      code: 0,
      lines: [`Invite for ${made.value.user.name} (works once, until ${new Date(made.value.expiresAt).toISOString()}):`, link],
    };
  }

  if (command.command === "users") {
    const listed = await store.list();
    if (!listed.ok) return { code: 1, lines: [listed.error.message] };
    const collaborators = listed.value.filter((user) => user.role === "collaborator");
    if (collaborators.length === 0) return { code: 0, lines: ["No collaborators yet."] };
    return { code: 0, lines: collaborators.map((user) => `${user.id}  ${user.name}  signed in: ${user.sessions}  open invites: ${user.pendingInvites}`) };
  }

  const revoked = await store.revoke(command.id);
  if (!revoked.ok) return { code: 1, lines: [revoked.error.message] };
  return { code: 0, lines: [`Revoked ${command.id}. Their browsers are signed out.`] };
}

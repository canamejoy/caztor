import { describe, expect, it } from "vitest";
import { buildAgentSandboxedSpec, createAgentSandbox, type AgentSandboxProfile } from "../src/agent-sandbox.ts";
import type { SpawnSpec } from "../src/infra.ts";
import { FakeClock } from "./fakes/fake-clock.ts";
import { FakeSpawner } from "./fakes/fake-spawner.ts";
import { MemoryFileSystem } from "./fakes/memory-fs.ts";

const HOST_HOME = "/home/u";
const HOME = "/home/u/.config/caztor/users/alice-1/home";
const ROOT = "/home/u/proj";
const CLAUDE_REAL = "/home/u/.local/share/claude/versions/2.1.317";
const SYSTEM_FILES = ["/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf", "/etc/ld.so.cache", "/etc/localtime", "/etc/ssl/certs", "/etc/ca-certificates", "/etc/pki", "/etc/fonts"];

const profile: AgentSandboxProfile = { bwrap: "/usr/bin/bwrap", tool: CLAUDE_REAL, hostHome: HOST_HOME, home: HOME, root: ROOT, readOnly: [CLAUDE_REAL] };
const spec: SpawnSpec = {
  file: "/home/u/.local/bin/claude",
  args: ["-p", "--output-format", "stream-json"],
  cwd: ROOT,
  env: { PATH: "/usr/bin", HOME, CLAUDE_CONFIG_DIR: `${HOME}/.claude`, TMPDIR: "/var/tmp/x", XDG_RUNTIME_DIR: "/run/user/1000", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" },
  stdin: "Fix the typo",
};

const sources = (args: readonly string[]) =>
  args.flatMap((arg, index) => (["--bind", "--ro-bind", "--ro-bind-try", "--bind-try"].includes(arg) ? [args[index + 1]!] : []));

describe("buildAgentSandboxedSpec", () => {
  it("is the exact argument list: system read-only, the host's home hidden, then the CLI, the private home and the project", () => {
    expect(buildAgentSandboxedSpec(profile, spec)).toEqual({
      file: "/usr/bin/bwrap",
      cwd: ROOT,
      stdin: "Fix the typo",
      env: { PATH: "/usr/bin", HOME, CLAUDE_CONFIG_DIR: `${HOME}/.claude`, TMPDIR: "/tmp" },
      args: [
        "--unshare-all", "--share-net", "--die-with-parent", "--new-session",
        "--ro-bind", "/usr", "/usr",
        "--ro-bind-try", "/lib", "/lib", "--ro-bind-try", "/lib64", "/lib64", "--ro-bind-try", "/bin", "/bin", "--ro-bind-try", "/sbin", "/sbin",
        "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
        ...SYSTEM_FILES.flatMap((file) => ["--ro-bind-try", file, file]),
        "--ro-bind-try", "/etc/passwd", "/etc/passwd", "--ro-bind-try", "/etc/group", "/etc/group",
        "--tmpfs", HOST_HOME,
        "--ro-bind", CLAUDE_REAL, CLAUDE_REAL,
        "--bind", HOME, HOME,
        "--bind", ROOT, ROOT,
        "--chdir", ROOT, "--", CLAUDE_REAL, "-p", "--output-format", "stream-json",
      ],
    });
  });

  it("mounts the tmpfs over the host's home before anything under it, and never binds the home itself", () => {
    const { args } = buildAgentSandboxedSpec(profile, spec);
    const tmpfs = args.indexOf(HOST_HOME);
    expect(args[tmpfs - 1]).toBe("--tmpfs");
    args.forEach((arg, index) => {
      if (arg.startsWith(`${HOST_HOME}/`)) expect(index).toBeGreaterThan(tmpfs);
    });
    expect(sources(args)).not.toContain(HOST_HOME);
  });

  it("passes no D-Bus socket and no runtime folder", () => {
    const wrapped = buildAgentSandboxedSpec(profile, spec);
    expect(wrapped.env).not.toHaveProperty("DBUS_SESSION_BUS_ADDRESS");
    expect(wrapped.env).not.toHaveProperty("XDG_RUNTIME_DIR");
    expect(wrapped.args.some((arg) => arg.startsWith("/run"))).toBe(false);
  });
});

const ELF = "\u007fELF....";
const ok = { code: 0, signal: null } as const;

async function setup(layout: "claude" | "brew-script" | "brew-elf", options: { bwrap?: boolean; hostHome?: string | null; root?: string; protectedFolders?: string[] } = {}) {
  const files: Record<string, string> = {};
  if (options.bwrap !== false) files["/usr/bin/bwrap"] = ELF;
  if (layout === "claude") files[CLAUDE_REAL] = ELF;
  if (layout === "brew-script") {
    files["/opt/brew/lib/node_modules/pi/dist/cli.js"] = "#!/usr/bin/env node\nconsole.log(1)\n";
    files["/opt/brew/Cellar/node/26.8.2/bin/node"] = ELF;
  }
  if (layout === "brew-elf") files["/opt/brew/Cellar/opencode/1.19.0/bin/opencode"] = ELF;
  const fs = new MemoryFileSystem(files);
  for (const path of Object.keys(files)) await fs.chmod(path, 0o755);
  await fs.mkdir(HOME, { recursive: true });
  await fs.mkdir(ROOT, { recursive: true });
  await fs.mkdir("/home/u/.local/bin", { recursive: true });
  await fs.mkdir("/opt/brew/bin", { recursive: true });
  fs.symlink(CLAUDE_REAL, "/home/u/.local/bin/claude");
  fs.symlink("/opt/brew/lib/node_modules/pi/dist/cli.js", "/opt/brew/bin/pi");
  fs.symlink("/opt/brew/Cellar/node/26.8.2/bin/node", "/opt/brew/bin/node");
  fs.symlink("/opt/brew/Cellar/opencode/1.19.0/bin/opencode", "/opt/brew/bin/opencode");
  const spawner = new FakeSpawner();
  const env: Record<string, string> = { PATH: "/home/u/.local/bin:/opt/brew/bin:/usr/bin" };
  if (options.hostHome !== null) env["HOME"] = options.hostHome ?? HOST_HOME;
  const sandbox = createAgentSandbox({ fs, spawner, clock: new FakeClock(0), root: options.root ?? ROOT, env, ...(options.protectedFolders === undefined ? {} : { protectedFolders: options.protectedFolders }) });
  return { fs, spawner, sandbox };
}

const turnSpec = (file: string): SpawnSpec => ({ file, args: ["run"], cwd: ROOT, env: { PATH: "/usr/bin", HOME }, stdin: "go" });

describe("createAgentSandbox", () => {
  it("runs a native CLI from its real path, binding only that file and the libraries outside the system tree", async () => {
    const { spawner, sandbox } = await setup("claude");
    spawner.enqueue({ stdout: ["\tlibc.so.6 => /usr/lib/x86_64-linux-gnu/libc.so.6 (0x1)\n\t/lib64/ld-linux-x86-64.so.2 (0x2)\n"], exit: ok });
    spawner.enqueue({ stdout: ["2.1.317 (Claude Code)\n"], exit: ok });
    const wrapper = await sandbox.wrapper({ binary: "/home/u/.local/bin/claude", home: HOME });
    expect(wrapper.ok).toBe(true);
    expect(spawner.calls[0]).toMatchObject({ file: "ldd", args: [CLAUDE_REAL] });
    expect(spawner.calls[1]).toEqual(buildAgentSandboxedSpec(profile, { file: CLAUDE_REAL, args: ["--version"], cwd: ROOT, env: { PATH: "/home/u/.local/bin:/opt/brew/bin:/usr/bin", HOME } }));
    if (!wrapper.ok) return;
    expect(wrapper.value(turnSpec("/home/u/.local/bin/claude"))).toEqual(buildAgentSandboxedSpec(profile, turnSpec("/home/u/.local/bin/claude")));
  });

  it("binds the whole install prefix of a script CLI and of the interpreter its first line names", async () => {
    const { spawner, sandbox } = await setup("brew-script");
    spawner.enqueue({ stdout: ["\tlibuv.so.1 => /opt/brew/lib/libuv.so.1 (0x1)\n"], exit: ok });
    spawner.enqueue({ stdout: ["0.80.0\n"], exit: ok });
    const wrapper = await sandbox.wrapper({ binary: "/opt/brew/bin/pi", home: HOME });
    expect(spawner.calls[0]).toMatchObject({ file: "ldd", args: ["/opt/brew/Cellar/node/26.8.2/bin/node"] });
    const probe = spawner.calls[1]!;
    expect(sources(probe.args).filter((source) => source.startsWith("/opt"))).toEqual(["/opt/brew"]);
    expect(probe.args.slice(-3)).toEqual(["--", "/opt/brew/lib/node_modules/pi/dist/cli.js", "--version"]);
    expect(wrapper.ok).toBe(true);
  });

  it("binds the prefix of a native CLI kept in a package cellar", async () => {
    const { spawner, sandbox } = await setup("brew-elf");
    spawner.enqueue({ stdout: [""], exit: ok });
    spawner.enqueue({ stdout: ["1.19.0\n"], exit: ok });
    await sandbox.wrapper({ binary: "/opt/brew/bin/opencode", home: HOME });
    expect(sources(spawner.calls[1]!.args).filter((source) => source.startsWith("/opt"))).toEqual(["/opt/brew"]);
  });

  it("remembers a successful probe for the same CLI and home", async () => {
    const { spawner, sandbox } = await setup("claude");
    spawner.enqueue({ stdout: [""], exit: ok });
    spawner.enqueue({ stdout: ["2.1.317\n"], exit: ok });
    await sandbox.wrapper({ binary: "/home/u/.local/bin/claude", home: HOME });
    const again = await sandbox.wrapper({ binary: "/home/u/.local/bin/claude", home: HOME });
    expect(again.ok).toBe(true);
    expect(spawner.calls).toHaveLength(2);
  });

  it("refuses when bwrap is not installed, without running anything", async () => {
    const { spawner, sandbox } = await setup("claude", { bwrap: false });
    expect(await sandbox.wrapper({ binary: "/home/u/.local/bin/claude", home: HOME })).toEqual({ ok: false, reason: expect.stringMatching(/Bubblewrap \(bwrap\) was not found/) });
    expect(spawner.calls).toEqual([]);
  });

  it("refuses when the probe inside the sandbox fails, naming the kernel's refusal", async () => {
    const { spawner, sandbox } = await setup("claude");
    spawner.enqueue({ stdout: [""], exit: ok });
    spawner.enqueue({ stderr: ["bwrap: No permissions to create new namespace\n"], exit: { code: 1, signal: null } });
    const refused = await sandbox.wrapper({ binary: "/home/u/.local/bin/claude", home: HOME });
    expect(refused).toEqual({ ok: false, reason: expect.stringMatching(/user namespaces/) });
  });

  it("does not remember a failed probe", async () => {
    const { spawner, sandbox } = await setup("claude");
    spawner.enqueue({ stdout: [""], exit: ok });
    spawner.enqueue({ exit: { code: 1, signal: null } });
    expect((await sandbox.wrapper({ binary: "/home/u/.local/bin/claude", home: HOME })).ok).toBe(false);
    spawner.enqueue({ stdout: [""], exit: ok });
    spawner.enqueue({ stdout: ["2.1.317\n"], exit: ok });
    expect((await sandbox.wrapper({ binary: "/home/u/.local/bin/claude", home: HOME })).ok).toBe(true);
  });

  it("refuses when the host's home is not known, since it could not be hidden", async () => {
    const { spawner, sandbox } = await setup("claude", { hostHome: null });
    expect((await sandbox.wrapper({ binary: "/home/u/.local/bin/claude", home: HOME })).ok).toBe(false);
    expect(spawner.calls).toEqual([]);
  });

  it("refuses a project folder that holds the host's whole home", async () => {
    const { spawner, sandbox } = await setup("claude", { root: "/home" });
    const refused = await sandbox.wrapper({ binary: "/home/u/.local/bin/claude", home: HOME });
    expect(refused).toEqual({ ok: false, reason: expect.stringMatching(/project folder/) });
    expect(spawner.calls).toEqual([]);
  });

  it("refuses a private home reached through a link, or one that is the host's home", async () => {
    const { fs, spawner, sandbox } = await setup("claude");
    fs.symlink(HOME, "/home/u/linked-home");
    expect((await sandbox.wrapper({ binary: "/home/u/.local/bin/claude", home: "/home/u/linked-home" })).ok).toBe(false);
    expect((await sandbox.wrapper({ binary: "/home/u/.local/bin/claude", home: HOST_HOME })).ok).toBe(false);
    expect((await sandbox.wrapper({ binary: "/home/u/.local/bin/claude", home: "relative/home" })).ok).toBe(false);
    expect(spawner.calls).toEqual([]);
  });

  it("refuses a CLI whose install folder would contain the private home or the project", async () => {
    const { fs, spawner, sandbox } = await setup("claude");
    await fs.writeFile(`${ROOT}/tool`, new TextEncoder().encode(ELF));
    await fs.chmod(`${ROOT}/tool`, 0o755);
    expect((await sandbox.wrapper({ binary: `${ROOT}/tool`, home: HOME })).ok).toBe(false);
    expect(spawner.calls).toEqual([]);
  });

  it("never mounts the folder of every person's private things and the users store, outside the host's home too", async () => {
    const outside = "/srv/cfg/caztor";
    const own = `${outside}/users/alice-1/home`;
    const { fs, spawner, sandbox } = await setup("claude", { protectedFolders: [outside] });
    await fs.mkdir(own, { recursive: true });
    await fs.mkdir(`${outside}/users/bob-2/home`, { recursive: true });
    // A CLI installed in the protected folder would mount it, and with it other people's folders.
    await fs.writeFile(`${outside}/users/bob-2/home/tool`, new TextEncoder().encode(ELF));
    await fs.chmod(`${outside}/users/bob-2/home/tool`, 0o755);
    expect(await sandbox.wrapper({ binary: `${outside}/users/bob-2/home/tool`, home: own })).toEqual({ ok: false, reason: expect.stringMatching(/cannot be mounted/) });
    // A private home outside the protected folder is not one Caztor made.
    expect((await sandbox.wrapper({ binary: "/home/u/.local/bin/claude", home: HOME })).ok).toBe(false);
    expect(spawner.calls).toEqual([]);
    spawner.enqueue({ stdout: [""], exit: ok });
    spawner.enqueue({ stdout: ["2.1.317\n"], exit: ok });
    expect((await sandbox.wrapper({ binary: "/home/u/.local/bin/claude", home: own })).ok).toBe(true);
    const bound = sources(spawner.calls[1]!.args);
    expect(bound.filter((source) => source.startsWith(outside))).toEqual([own]);
  });

  it("refuses a project folder inside the protected folder", async () => {
    const { fs, spawner, sandbox } = await setup("claude", { protectedFolders: ["/home/u"] });
    void fs;
    expect((await sandbox.wrapper({ binary: "/home/u/.local/bin/claude", home: HOME })).ok).toBe(false);
    expect(spawner.calls).toEqual([]);
  });
});

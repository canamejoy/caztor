# Security

Caztor runs on your computer, as your user. This page lists what it protects, what it does not, and the opt-in sandbox. Sharing with collaborators adds its own rules, described in [Collaborators](collaborators.md).

## Disclosed limits

Caztor does not claim to be a sandbox. Open only projects you trust. The first-use window says the same.

- **Compiling can read any file you can read.** Tectonic is not confined to the project: a document can `\input` a file elsewhere in your home folder and put its text in the PDF or log. Shell escape stays disabled. This is accepted by default; the [sandbox](#opt-in-compile-sandbox) removes it when you enable it.
- **Agent reads are not confined to the project**, and **whatever an agent reads is sent to the model provider** of the assistant you chose (Anthropic, OpenAI, Google, or the provider you chose in opencode or Pi).
- **A project's own CLI configuration can run programs** once you trust it (see [A project's own CLI configuration](guide.md#a-projects-own-cli-configuration)). Trust it only for projects you wrote or know.
- **The provider CLI may put account details in the model's context**, for example the signed-in email address.
- **Codex can run commands** on your computer, inside its own sandbox (`--sandbox workspace-write`). Caztor cannot turn this off. Claude Code and opencode are restricted to file tools.
- Claude Code writes session transcripts under `~/.claude/projects` (see [Isolation](guide.md#isolation-from-your-global-cli-configuration)).
- **Antigravity is only partly isolated** and may start a disallowed tool before Caztor stops the turn (see [Antigravity: partial isolation](guide.md#antigravity-partial-isolation)).
- **Pi is only partly isolated**: its global settings and sign-in load, and it may start a disallowed tool before Caztor stops the turn (see [Pi: partial isolation](guide.md#pi-partial-isolation)).

## Opt-in compile sandbox

Off by default. When `bwrap` is installed and unprivileged user namespaces work on your kernel (Linux and WSL2), the compile options show **Sandboxed compile (experimental)**. Caztor decides this with a trial run of Tectonic inside bubblewrap when the page opens; if it fails, the option is hidden and the reason is listed in the session data.

Inside the sandbox Tectonic can read:

- the project folder (read-only),
- the Tectonic binary and the shared libraries it links against,
- the system folders and a few network files it needs (`/usr`, `/lib*`, `/bin`, `/etc/resolv.conf`, certificates, fonts),
- the Tectonic cache (`~/.cache/tectonic`, or `$TECTONIC_CACHE_DIR`).

It can write only `.caztor/build` and the cache. It sees a private `/tmp` and nothing else of your home folder. **The network stays available**, because package downloads need it, so the sandbox limits what a document can read, not what the engine can send. If the sandbox cannot start, the compile fails with a message telling you to turn the option off.

## The local server's security model

Unless you share it (see [Collaborators](collaborators.md)), the server accepts connections only on `127.0.0.1`. Every `/api` request must carry a launch token (32 random bytes made at startup, kept in memory and handed to the page inside `index.html`), the `Host` header must be the loopback address with the server's port, and a request with an `Origin` must come from that address. State-changing requests must be JSON (uploads: `application/octet-stream`). There are no CORS headers, and the page is served with a strict Content-Security-Policy. A web page on another site cannot call the server, but any program running as your user can read the printed address and the page.

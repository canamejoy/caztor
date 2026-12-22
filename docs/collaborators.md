# Sharing with collaborators (first version)

Collaborators use only a browser: you send each person an invite, which is a link plus a random access key, and they type the key on the page the link opens. Without the options below nothing changes: Caztor listens on loopback and your own browser works as before.

**Start Caztor reachable.** The recommended way is [Tailscale](https://tailscale.com): only devices on your tailnet can reach it, and `tailscale serve` adds HTTPS with your machine's MagicDNS name.

```sh
# Caztor stays on loopback; tailscale serve fronts it with HTTPS on your MagicDNS name.
tailscale serve --bg 4317
npm start -- path/to/project --public-name box.tail1234.ts.net --secure
```

Without a proxy, bind an address yourself, and name every host name collaborators type (with the port when it is not 80):

```sh
npm start -- path/to/project --host 100.101.102.103 --public-name box.tail1234.ts.net:4317
```

- `--host <address>` (`CAZTOR_HOST`): the IP address to bind, `127.0.0.1` by default. Anything but loopback is refused without a public name.
- `--public-name <name[:port]>` (`CAZTOR_PUBLIC_NAME`, comma separated; repeatable): the names allowed in `Host` and `Origin` besides loopback. Invite links use the first one.
- `--secure` (`CAZTOR_SECURE=1`): a TLS proxy fronts Caztor, so cookies get `Secure` and links and allowed origins use `https://`.

**Sign yourself in.** Once a public name is set, a browser without a session gets only "Ask the host for an invite link and its access key", even on `127.0.0.1`, because a proxy such as `tailscale serve` reaches Caztor through loopback too. At start Caztor prints a host link (`http://127.0.0.1:4317/host/...`): open it once and that browser is the host. It works once per launch; restart Caztor for a new one.

**Invite someone, step by step.**

1. In the app, open **Collaborators** in the header, type the person's name, and choose how long the key lasts: 1 hour, 1 day, 7 days (the default), 30 days, or until a date and time you pick (from 10 minutes to 365 days).
2. Press **Invite**. The dialog shows the link (`https://<public name>/invite/<id>`), the access key (four groups of five characters, such as `K7MQ2-XW4TR-9HJNP-3BVCE`), each with a copy button, and when the key expires. The key is shown only this once; Caztor keeps only its SHA-256 hash.
3. Send the person the link and the key, apart if you can (for example the link by mail and the key by message). The link holds no secret: a chat app that fetches it for a preview signs nobody in and uses nothing up.
4. They open the link, type the key (with or without dashes, in either case) and press **Sign in**. That browser is signed in with a cookie session. The same key signs in their other browsers too, such as a phone, until it expires.
5. When the key expires, it stops working and every browser signed in with it is signed out. Make a new invite for that person to keep going; inviting the same name again adds a key to the same person, with the same chat and logins.

The dialog lists, per person, how many browsers are signed in and each key's state: "expires in 6 days", "expired", "locked after 10 wrong keys", or "old invite, create a new one" for a one-time link made before this version (those no longer work; sessions they opened keep working until you revoke them). **Revoke key** ends one key and the browsers it signed in; **Revoke** removes the person, every key and every browser of theirs.

From a terminal, with the same public name and `--secure` as the server:

```sh
npm start -- invite "Ana" --for 7d --public-name box.tail1234.ts.net --secure   # prints the link, the key and the expiry
npm start -- invite "Ana" --for 2026-12-01T18:00 --public-name box.tail1234.ts.net
npm start -- users                 # people, their browsers, and each key's id and expiry
npm start -- revoke <id>           # a person's id removes the person; a key's id ends that key
```

`--for` takes `90m`, `24h`, `7d` or the date and time the key ends (ISO 8601); without it a key lasts 7 days. The commands change the users store directly (under a lock); the running server reads it on every check, so a revoke signs the person out at once. A folder named `invite`, `users` or `revoke` is opened as `./invite`.

**What is stored.** `<config>/caztor/users.json` (next to the key store, `~/.config/caztor` by default), mode 600 in a 700 folder: names, roles, invite ids with their expiry and wrong-key count, and SHA-256 hashes of session secrets and access keys, never the raw values. Each session made with a key carries that key's expiry and is refused from then on. A store of the first version loads as it is and is written in the new format on the next change. A session cookie is HttpOnly and SameSite=Strict, and its page carries a token of its own, never your launch token. The sign-in page posts the key back to its own link, with no script, and only from an allowed `Origin`. A wrong, expired, locked or unknown key gets the same 403 page, with nothing about why. After 10 wrong keys an invite locks, so even the right key no longer works, and the dialog shows it as locked. After twenty failed sign-ins or twenty failed cookie checks per address and minute, further failures get 429; a valid key, host link or session always works, because behind a proxy everyone shares one address.

**Compiles.** Once a public name is set, every compile, yours too, runs in the [compile sandbox](security.md#opt-in-compile-sandbox), whatever the project setting says, because a collaborator can write the source and the engine would otherwise read any file it is given a path to. Without bubblewrap compiles are refused with a message saying so. Only you can change the sandbox setting.

**What is shared, and what is not yet.**

- Shared: the projects in the navigator, files, compile and project settings, and the undo snapshots, because the files are shared. A collaborator cannot open a folder that is not in the project list.
- Per person: the chat history (a collaborator's in `<config>/caztor/users/<user id>/chat/<project key>/<provider>.jsonl`, outside the project, where no agent turn sees it; yours stays in `.caztor/chat/<provider>.jsonl`), agent sessions, the chosen provider and model, auth modes (kept under `users` in `.caztor/state.json`; yours stay where they were, and a project only you use never gets the key), API keys (`<config>/caztor/users/<user id>/credentials.json`, 600 in a 700 folder; yours stay in `<config>/caztor/credentials.json`) and what turns show about the CLI login. Each collaborator also has a private folder, `<config>/caztor/users/<user id>/home` (700, outside every project), that their turns use as `HOME`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, the `XDG_*` folders and `PI_CODING_AGENT_DIR`; agy gets only `HOME` and no D-Bus, so its login is written to a file there.
- One turn at a time per project, whoever runs it. Someone else's send, stop or undo is refused with "<name> has a turn running. Wait for it to finish." Only the person who ran a turn can follow it, running or finished; anyone else gets 404 with nothing of it. Only the person who ran a turn can undo it, you included, also after a restart: a collaborator's turn is known from their kept history. A turn nobody else ran stays yours to undo, as before.
- Each person chats with their own subscription or key: collaborators sign in from the browser (below), and their turns run sandboxed.

**Collaborator turns run sandboxed.** Every agent turn of a collaborator, with any of the five CLIs, runs inside [bubblewrap](https://github.com/containers/bubblewrap); yours never do. Inside, the CLI sees:

- the project, read-write, except its `.caztor/` folder, which is an empty tmpfs: your chat, the project state (with the trust records and your sessions), the snapshots and your CLI folders do not exist there. Back come, read-only, `.caztor/agents`, `.caztor/guides` and `.caztor/build`, and, writable, the per-turn folders the runners use (`opencode-xdg`, `opencode-data-api`, `pi-sessions`, `pi-agent-api`), each one the person's own, from `<private home>/.caztor-turns/<project key>/`;
- the project files your own turns load only after you trusted them, read-only when they exist: `.claude/`, `.opencode/`, `.agents/`, `.mcp.json`, `opencode.json[c]`. One a collaborator's turn creates is new to the trust check, so your next turn asks you again;
- the person's private folder, read-write, as `HOME` (every CLI's config folder is in it);
- read-only: `/usr`, `/lib*`, `/bin`, `/sbin`, the network and certificate files of `/etc`, `/etc/passwd` and `/etc/group`, and the CLI's own install folder found from its real path (the file itself, such as `~/.local/share/claude/versions/<v>` or `~/.local/bin/agy`, or the whole package prefix, such as the Homebrew prefix for opencode, pi and codex together with the `node` their first line names). A prefix inside your home (npm's `~/.local`) is never mounted: only the package's own folder (`~/.local/lib/node_modules/<package>`); a broad folder of your home (`~/.local`, `~/.config` and the like) is refused;
- an empty tmpfs over your home, so nothing else of it shows; a private `/tmp`; the network.

There is no D-Bus socket and no `XDG_RUNTIME_DIR`, new namespaces except the network's, a new session, and the sandbox ends with Caztor. Caztor's config folder is never mounted beyond the person's own home: no one sees the users store, the key stores, their own chat history or anyone else's private folder. The first turn of each CLI and person runs `<cli> --version` inside the sandbox; if bwrap is missing or that fails, the turn is refused with the reason (`isolation_failed`), never run without the sandbox.

**Signing collaborators in to their subscriptions.** In account mode the chat's sign-in panel has a **Sign in** button. It runs the provider's own login on your machine, for that person: inside their sandbox, with their private folder as `HOME`, so the login lands there and never mixes with yours or anyone else's. A dialog relays the CLI's text (links open in a new tab), shows a device code with a copy button, and has a box for the code a web page gives back. Your own **Sign in** runs the same command without a sandbox, as a terminal of yours would; the terminal hint stays as a fallback.

| Provider | What runs | What the person does |
|---|---|---|
| Claude Code | `claude auth login --claudeai` | opens the link, signs in, pastes the code the page shows |
| Codex | `codex login --device-auth` | opens the link and enters the device code shown |
| opencode | `opencode auth login -p openai -m "ChatGPT Pro/Plus (headless)"`, or opencode's own menu in a terminal for other providers | enters the device code, or follows the menu with the arrow keys |
| Pi | `pi` in a terminal (`script`), with `/login` typed for them | picks a provider with the arrow keys, then follows its link or code |
| Antigravity | `agy` in a terminal (`script`): signed out, it starts with its login menu | picks Google OAuth, opens the link, pastes the code |

One sign-in at a time per person; starting another ends the first. It ends after 10 minutes, or a minute after the dialog stops asking for it. Only that person sees it. A pasted line is never shown back, and known token and key shapes are masked. When the CLI exits successfully (for Pi: when it writes its `auth.json`; for agy: when `agy models` succeeds in the same sandbox) the provider shows as signed in for that person.

**What the host installs.** The CLIs collaborators will use (`claude`, `codex`, `opencode`, `pi`, `agy`), on the `PATH` Caztor starts with; [bubblewrap](https://github.com/containers/bubblewrap) (`bwrap`), with unprivileged user namespaces allowed; and util-linux `script` in `/usr/bin` for Pi and agy. Collaborators install nothing.

**Tailscale, step by step.**

1. Install Tailscale on the host and sign in (`tailscale up`); turn on MagicDNS and HTTPS certificates in the admin console.
2. Share the machine with each collaborator from the admin console (or add them to your tailnet); they install Tailscale and sign in too.
3. Start Caztor on loopback behind `tailscale serve`, as above: `tailscale serve --bg 4317` and `npm start -- path/to/project --public-name <machine>.<tailnet>.ts.net --secure`.
4. Open the printed host link once, then invite each person and send them their link and access key.

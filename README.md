# Caztor

[![CI](https://github.com/canamejoy/caztor/actions/workflows/ci.yml/badge.svg)](https://github.com/canamejoy/caztor/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Node.js 26](https://img.shields.io/badge/node-26-339933.svg?logo=node.js&logoColor=white)](.nvmrc)

![Caztor with a sample paper: file tree, LaTeX editor, compiled PDF and the assistant chat](docs/images/caztor.png)

**Caztor is a local-first LaTeX editor with an AI assistant beside the PDF.** You edit a paper, compile it with Tectonic and read the result in one window, and ask a command-line coding assistant (Claude Code, opencode, Antigravity or Pi) to change the text, with every assistant turn snapshotted so it can be undone.

It runs on your own computer, for one project folder at a time, behind a token-gated loopback server. A dark theme is included ([screenshot](docs/images/caztor-dark.png)).

## Features

- **Four panes:** file tree, CodeMirror editor with LaTeX and BibTeX highlighting and autosave, pdf.js preview that keeps zoom and scroll across compiles, and the assistant chat.
- **Compiling with Tectonic:** BibTeX, auto-compile, a clickable problem list, compiling the file open in the editor as well as the main one, and an opt-in [bubblewrap sandbox](docs/security.md#opt-in-compile-sandbox) on Linux.
- **An assistant chat that drives real CLIs:** Claude Code, opencode, Antigravity and Pi in the chat, plus a server-side Codex adapter built from its documentation. Each runs with file tools only and without your personal CLI setup (Antigravity and Pi only partly isolated), signs in with your subscription or a stored API key, and is stopped when it reaches for a tool outside the allowed set.
- **Per-turn undo:** a snapshot before every turn, a list of the files the assistant changed, and an undo that detects your own later edits.
- **PaperSmith integration:** a project rail for [PaperSmith](https://github.com/Daprosero/papersmith-ai) workspaces, protected block markers in the editor, the workspace's own tutor agents as slash commands, and embedding in `smith ui`.
- **Writing guides:** advisory section-by-section guides, derived from papersmith-ai, given to the assistant on every turn.
- **Collaborators (first version):** invite links with an access key, per-person accounts and chat history, and collaborator turns that always run sandboxed.

## Quick start

Requirements: [Node.js](https://nodejs.org/) 26 with npm, and [Tectonic](https://tectonic-typesetting.github.io/) on the `PATH`. For the chat, at least one of `claude`, `opencode`, `agy` or `pi` installed and signed in; without one, editing and compiling still work. `bwrap` (bubblewrap) is optional and enables the compile sandbox on Linux.

```sh
git clone https://github.com/canamejoy/caztor.git
cd caztor
npm ci
npm run build -w @caztor/web
npm start -- path/to/your/project
```

Open the address the terminal prints (`Caztor is running at http://127.0.0.1:4317 for ...`; the next free port is used when 4317 is busy). The first window asks you to read and accept the [disclosed limits](docs/security.md#disclosed-limits), once per project. The server runs straight from the TypeScript sources, so it needs no build step.

The [user guide](docs/guide.md) covers every pane, the providers, sign-in and the PaperSmith workspaces.

## Architecture

Caztor follows a hexagonal (ports and adapters) layout as an npm workspace in TypeScript:

```mermaid
flowchart LR
  web["apps/web<br/>React + CodeMirror + pdf.js"] -- "HTTP + SSE<br/>(launch token)" --> api
  subgraph server["apps/server-local (composition root)"]
    api["packages/api<br/>Hono routes, security middleware"] --> core["packages/core<br/>domain, ports, compile queue, turn service"]
    adapters["packages/adapters-local<br/>files, snapshots, Tectonic, bubblewrap, provider runners"] -. implements ports .-> core
  end
  adapters --> tools["Tectonic, bwrap,<br/>assistant CLIs"]
```

| Path | Role |
|---|---|
| `packages/core` | Domain logic and the ports (interfaces) everything else plugs into. No Node imports. |
| `packages/api` | The HTTP API as a Hono app: routes, the security gate, server-sent events. Web APIs only. |
| `packages/adapters-local` | Node adapters: the project folder, state, snapshots, Tectonic, the sandbox, one runner per assistant CLI. |
| `apps/server-local` | Wires the adapters into the API and serves the web app on loopback. |
| `apps/web` | The React front end. |
| `agents/`, `guides/` | The assistant's instructions per provider, and the distilled writing guides. |

`core` and `api` import no Node built-in, and a test enforces it, so a hosted deployment could swap the local adapters for cloud ones. More in [Development](docs/development.md).

## Security model

- The server binds `127.0.0.1` only, unless you explicitly share it with collaborators.
- Every API request needs a random launch token handed to the page, a loopback `Host` and a matching `Origin`; there are no CORS headers, and the page has a strict Content-Security-Policy.
- Assistants get file tools only and, as far as each CLI allows, none of your global configuration; a project's own CLI configuration must be trusted first, with an HMAC seal kept outside the project.
- Compiles never enable shell escape and can run in a bubblewrap sandbox; collaborators' compiles and assistant turns always do, each in a private home.

Caztor is not a sandbox for untrusted projects. Read [Security](docs/security.md) for the full model and its disclosed limits, and [SECURITY.md](SECURITY.md) to report a vulnerability.

## Documentation

- [User guide](docs/guide.md): panes, compiling, the chat and providers, snapshots, PaperSmith workspaces
- [Security](docs/security.md): disclosed limits, the compile sandbox, the server's security model
- [Collaborators](docs/collaborators.md): sharing a project over Tailscale or a LAN
- [Development](docs/development.md): tests, opt-in real-binary checks, project layout
- [Design specifications](openspec/specs/)
- [Contributing](CONTRIBUTING.md) and [Changelog](CHANGELOG.md)

## License

Caztor is licensed under the [Apache License 2.0](LICENSE). The writing guides are derived from [papersmith-ai](https://github.com/Daprosero/papersmith-ai), also Apache-2.0; attribution and the vendor-name notice are in [NOTICE.md](NOTICE.md), and the npm packages used at run time, with their licences, are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Caztor is independent and not affiliated with Anthropic, opencode, OpenAI or Google; each assistant is shown by its name, as text, and no vendor logo ships with it.

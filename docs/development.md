# Development

How the code is laid out and how to test it. Contribution rules are in [CONTRIBUTING.md](../CONTRIBUTING.md).

## Tests

```sh
npx vitest run    # about 3,600 tests, no real binary and no network
npx tsc -b        # typecheck
```

Opt-in checks use real programs. They are skipped unless the variable is set:

| Command | What it does |
|---|---|
| `CAZTOR_REAL_BIN=1 npx vitest run packages/adapters-local` | Real Tectonic compile, the [sandbox](security.md#opt-in-compile-sandbox) checks (it downloads packages into a temporary cache), and detection of the installed CLIs. Spends no tokens. |
| add `CAZTOR_REAL_CLAUDE=1` | Two real Claude Code turns. **Spends tokens.** `CAZTOR_REAL_CLAUDE_TURNS=1` runs one. |
| add `CAZTOR_REAL_OPENCODE=1` | opencode detection. With `CAZTOR_REAL_OPENCODE_TURNS=1` and `CAZTOR_REAL_OPENCODE_MODEL=provider/model` it runs real turns. **Spends tokens.** |
| add `CAZTOR_REAL_CODEX=1` | Checks every flag Caztor passes against `codex exec --help`. Spends nothing. |
| add `CAZTOR_REAL_AGY=1` | Antigravity detection, which is free. With `CAZTOR_REAL_AGY_TURNS=1`, one real turn. **Spends quota.** |
| add `CAZTOR_REAL_PI=1` | Pi detection only (`pi --version` and `pi --list-models`). Spends nothing; there is no real Pi turn test. |
| `CAZTOR_PLAYWRIGHT=/path/to/playwright/index.mjs node e2e/compile.mjs` | Browser checks (also `e2e/dialog.mjs`, `e2e/chat.mjs`); needs the web app built and a Chromium. See [`e2e/README.md`](../e2e/README.md). |
| `CAZTOR_PAPERSMITH_DIR=/path/to/papersmith-ai npx vitest run guides` | Rebuilds the guides from the pinned papersmith-ai commit and compares them byte for byte with the committed ones. Needs a papersmith-ai checkout. |

`CAZTOR_REAL_REPORT=<file>` appends what each real step showed to a file.

## Project layout

| Path | Role | Runs in a browser or Worker? |
|---|---|---|
| `packages/core` | Domain: paths, ports (interfaces), compile queue, turn service, chat reducer | Yes (no Node imports) |
| `packages/api` | The HTTP API as a Hono app: routes, security middleware, SSE | Yes (Web APIs only) |
| `packages/adapters-local` | Node adapters: project folder, state, snapshots, Tectonic, sandbox, provider runners | No |
| `apps/server-local` | Starts the server: loopback bind, token, static files | No |
| `apps/web` | The React app | Yes |
| `agents/` | Canonical agent definitions | n/a |
| `guides/`, `LICENSES/`, `scripts/` | Distilled writing guides (generated), the Apache-2.0 text, and the script that regenerates the guides | n/a |
| `e2e/` | Opt-in browser checks | n/a |

`packages/core` and `packages/api` import no Node built-in; a test enforces it. Everything the app needs from the machine is behind a port, which keeps a future Cloudflare deployment possible: the web app on Pages, `core` and `api` on a Worker, and the local adapters replaced by cloud ones (R2 or Durable Objects for files, a container for Tectonic). **The terminal-backed chat is local-only**: it needs the provider command-line programs on your machine, so a hosted version would need an API-based assistant instead.

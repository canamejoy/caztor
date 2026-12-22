# Security policy

## Reporting a vulnerability

Please report security problems privately, through GitHub's [private vulnerability reporting](https://github.com/canamejoy/caztor/security/advisories/new) for this repository, not in a public issue. Include the version or commit, what you did, what happened and what you expected, and, if you can, a minimal project or request that shows it. You will get an answer as soon as the report has been read, and a fix or a decision with its reasons once it has been reproduced.

Only the latest commit on `main` is supported.

## Security model in brief

Caztor is a local tool. It runs as your user, for one project folder at a time, and is **not** a sandbox for projects you do not trust. The full model and its disclosed limits are in [docs/security.md](docs/security.md) and [docs/collaborators.md](docs/collaborators.md).

- **Loopback only by default.** The server binds `127.0.0.1`. Binding any other address is refused unless a public name is configured for sharing.
- **Launch token.** Every `/api` request carries a 32-byte random token made at startup and handed to the page; the `Host` must be the loopback address with the server's port, and a request with an `Origin` must come from it. State-changing requests must be JSON (uploads: `application/octet-stream`). There are no CORS headers, and pages are served with a strict Content-Security-Policy.
- **Assistant isolation.** Each assistant CLI runs with file tools only and without your personal configuration, as far as that CLI allows (Antigravity and Pi are only partly isolated). A turn that reports any other tool is stopped. A project's own CLI configuration runs only after you trust it, recorded as an HMAC seal whose key lives outside every project.
- **Compile sandbox.** Shell escape is never enabled, and the engine gets only the environment variables it needs. On Linux an opt-in bubblewrap sandbox confines Tectonic to the project (read-only), its build folder and its cache.
- **Collaborator isolation.** Collaborators sign in with an invite link and an access key (only its SHA-256 hash is stored). Once sharing is on, every compile runs in the sandbox, and every collaborator turn runs in bubblewrap with a private home, without access to the host's chat, keys, trust records or other people's data.

## Out of scope

The limits listed in [docs/security.md](docs/security.md#disclosed-limits) are known and accepted, for example that an unsandboxed compile can read any file you can read, that what an assistant reads is sent to its model provider, and that Antigravity and Pi may start a disallowed tool before Caztor stops the turn.

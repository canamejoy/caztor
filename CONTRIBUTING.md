# Contributing to Caztor

Thank you for your interest. Issues and pull requests are welcome.

## Setup

You need Node.js 26 (see `.nvmrc`) and npm. Tectonic, bubblewrap and the assistant CLIs are only needed to run the app or the opt-in checks, not for the test suite.

```sh
npm ci
npm run build -w @caztor/web   # the web app the server serves
npm start -- path/to/a/project # runs the server from the TypeScript sources
```

Rebuild the web app after front-end changes; the server picks up server-side changes on restart.

## Tests

```sh
npx tsc -b        # typecheck every workspace
npx vitest run    # the whole suite: no real binary, no network, no tokens
```

Both run in CI on every push and pull request, together with the web build. Checks that use real programs (Tectonic, bubblewrap, the assistant CLIs, a browser) are opt-in through environment variables and are listed in [docs/development.md](docs/development.md).

When you change behaviour, add or update the test that pins it, through the public interface of the module. When you add or change a command, option or message, update the help text and the docs in the same change.

## Architecture rules

- `packages/core` and `packages/api` must not import Node built-ins (a test enforces it). Anything that needs the machine goes behind a port in `core` and is implemented in `packages/adapters-local`.
- Keep the security gate in `packages/api` intact: new routes go through the same token, `Host` and `Origin` checks.
- Run `npm run notices` after changing run-time dependencies and commit the updated `THIRD_PARTY_NOTICES.md` (CI checks that it is current).

## Commits and pull requests

Commits follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `build:`, `ci:`, `chore:`, with an optional scope, for example `fix(compile): keep the scroll position after an error`. Keep each commit to one coherent change with its tests and docs.

By contributing you agree that your contribution is licensed under the [Apache License 2.0](LICENSE), the project's licence.

# Browser checks (opt-in)

Real-browser checks that jsdom cannot do. They are not part of `npx vitest run`.

Requirements: the web app built (`npm run build -w @caztor/web`) and Playwright with a Chromium installed somewhere on
the machine. Point `CAZTOR_PLAYWRIGHT` at its `index.mjs` (or the package folder); add `LD_LIBRARY_PATH` if the
browser needs libraries from a non-standard place.

```sh
CAZTOR_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs node e2e/dialog.mjs
```

- `dialog.mjs`: Tab, Shift+Tab and focus after a confirmed delete.

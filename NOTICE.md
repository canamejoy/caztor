# Third-party notices

Caztor is an independent project. It is not affiliated with, endorsed by or sponsored by Anthropic, opencode (Anomaly) or OpenAI. The names and logos below belong to their owners and are used only to tell the user which command-line assistant is active in the chat.

## Provider logos

The logos are shipped unmodified, byte for byte as downloaded, in `apps/web/src/assets/providers/`. They were retrieved on 2026-10-25. Each vendor's brand rules apply to them; review those rules before Caztor is published.

| Asset | Owner | Official source | Terms |
|---|---|---|---|
| `claude.svg` (the Claude mark) | Anthropic | https://claude.ai/favicon.svg (the favicon the Claude web app serves; SHA-256 `b150888bc7257af83e3b85d3c2be4294f88986026f8168f6c12fc1fde6697350`) | Anthropic trademark. No open license is published with the file. Used here only to identify the Claude Code provider. Review Anthropic's brand guidelines before publishing. |
| `opencode-logo-light.svg` (mark for light backgrounds) | Anomaly (opencode) | `Logo/opencode-logo-light.svg` in https://raw.githubusercontent.com/anomalyco/opencode/dev/packages/console/app/public/opencode-brand-assets.zip, the "Download all assets" file of https://opencode.ai/brand (SHA-256 `5eeb3a5f14dbbccc03111296ecfd3cd05cc98844150d4f9d77ba921847953380`) | Published by the vendor on its brand page "to help you work with the OpenCode brand". The source repository's MIT license covers its code; the brand page states no separate license for the marks. |
| `opencode-logo-dark.svg` (mark for dark backgrounds) | Anomaly (opencode) | `Logo/opencode-logo-dark.svg` in https://raw.githubusercontent.com/anomalyco/opencode/dev/packages/console/app/public/opencode-brand-assets.zip (SHA-256 `4e84f87aa7bc2a5f8a72eeb08d3d4f1836b422189256d0bd5e7bfabc830d7ed0`) | Same as above. |
| OpenAI Codex | OpenAI | None found | No Codex logo could be obtained from an official source (see below), so none is shipped and the chat shows the name "Codex" as text. |

### Codex

The searched official sources were the `openai/codex` repository on GitHub (no logo file; only SVG icons of sample skills and a README splash screenshot), developers.openai.com (only the OpenAI Developers site logo and favicon, which are marks of the site, not of the Codex CLI) and openai.com/brand (blocked by a bot challenge, so it could not be read). A logo must be placed in `apps/web/src/assets/providers/` and listed here before it is used; nothing was drawn or approximated.

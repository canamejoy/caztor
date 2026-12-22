# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-22

First public release.

### Added

- Local web app with four panes: file tree, CodeMirror LaTeX and BibTeX editor with autosave and an on-disk change banner with a compare view, pdf.js preview that keeps zoom and scroll across compiles, and the assistant chat; light, dark and system themes.
- Compiling with Tectonic: BibTeX, auto-compile, stop on first error, a problem list linked to file and line, compiling the file open in the editor, build recipes for sources that do not compile on their own, and an opt-in bubblewrap compile sandbox on Linux.
- Assistant chat driving Claude Code, opencode, Antigravity and Pi, plus a server-side Codex adapter: streaming replies, tool cards, changed-file lists, slash commands, account or API-key sign-in, and isolated configurations with file tools only.
- Snapshots before every assistant turn with undo, including conflict handling for files edited after the turn.
- Highlighting of the passages a reply quotes, in the editor and on the PDF.
- Advisory writing guides, derived from papersmith-ai, provisioned for the assistant.
- PaperSmith integration: a project rail for workspaces, protected block markers, the workspace's tutor agents as slash commands, and embedding in `smith ui`.
- Sharing with collaborators (first version): invite links with expiring access keys, per-person accounts, chat history and sign-ins, and collaborator turns that run in bubblewrap.
- Token-gated loopback server with `Host` and `Origin` checks and a strict Content-Security-Policy.

[0.1.0]: https://github.com/canamejoy/caztor/releases/tag/v0.1.0

# User guide

How Caztor works, pane by pane. For setup see the [README](../README.md); for what Caztor protects against and what it does not, see [Security](security.md); for sharing a project, see [Collaborators](collaborators.md).

## PaperSmith workspaces and the project navigator

The rail at the left lists your projects: every [PaperSmith](https://github.com/Daprosero/papersmith-ai) workspace in `~/papers` (set `CAZTOR_PAPERS_DIR` to scan another folder), and every folder you opened before. A workspace is a folder holding `papersmith.yaml` or `.papersmith/config.json`. Click a project, or move with the arrow keys and press Enter. To open any other folder, type its path at the bottom of the rail. The **+** button creates a project: a new folder in the papers folder with a starter `main.tex`, which opens right away. It is a plain LaTeX project, not a PaperSmith workspace; `smith init` creates those.

- **Switching** saves open edits first and reloads the page. It is refused while a turn runs, or when an edit cannot be saved. A running compile is stopped.
- **In a workspace** Caztor knows the paper is `paper/main.tex`: it opens it and compiles it, with Tectonic into `.caztor/build`, so it does not write `paper/main.pdf`. When it does not exist yet, Caztor asks whether to create it the way PaperSmith's `paper_scaffold` does: `refs.bib`, `Figures/` and `.gitkeep`, without changing anything that exists, and `main.tex` as a short document that compiles, titled from `papersmith.yaml`. PaperSmith reads it like its own empty one (checked with its `status`, `open` and `substitute`). Because PaperSmith adds new blocks at the end of the file, after `\end{document}`, the editor then offers to move `\end{document}` back to the end.
- **Block markers.** PaperSmith writes the paper one named block at a time, between comment lines that start with `%% paper-writing block`, and keeps two regions, `declarations` and `provenance`, between lines that start with `%% paper-writing`. The editor shows them dimmed and does not let them change, and the server refuses a save of a `.tex` file that changes, removes or adds one. The agents are told to leave them alone, but their own tools are not blocked. Editing the text inside a block is fine; PaperSmith then asks to adopt it (`substitute --adopt`) before it writes that block again.
- **Hidden** from the tree and the file API: `.papersmith/`, `.pi/`, `.mcp.json`, `.env`, `.env.local` and `skills/kaggle-accounts/store/`. An agent's own tools are not bound by this, so do not treat it as a sandbox.
- **Not changed:** PaperSmith itself. Caztor only reads a workspace's markers. A chat turn adds Caztor's agent files to the workspace, as in any project, and the workspace's own CLI configuration needs your confirmation first.
- **Not walked:** folders that tools fill with files nobody edits here, at any depth: `.micromamba`, `.venv`, `.conda`, `__pycache__`, `node_modules`, `.git`, `.tox`, `.mypy_cache`, `.pytest_cache` and `.ruff_cache`. They are left out of the tree and of the scan every compile makes, so a workspace that holds Python environments compiles in seconds; a file inside one can still be opened by its path.

The choice of folders is kept in `caztor/projects.json` in your configuration folder. Folders with more than 300 entries start folded in the tree, except `paper`.

The theme control in the header offers System, Light and Dark. The PDF page stays white.

## Inside a PaperSmith dashboard

`npm start -- <workspace> --embed-origin http://127.0.0.1:<port>` (or `CAZTOR_EMBED_ORIGIN`) serves Caztor for the page of that origin, which shows it in a frame: `smith ui` starts it this way in its PDF tab. Only that exact origin may frame the pages (`frame-ancestors`); every other check of the security gate stays as it is. The server stays on its one project: the project rail is hidden and listing, opening or creating projects answers 503. The PDF text becomes selectable, and each selection is posted to the embedding page; a `caztor:compose` message from that page and origin adds its text to the chat box, which you then send yourself.

## The four panes

From left to right: the **file tree** (create, rename, delete, upload, folders), the **editor** (LaTeX and BibTeX highlighting, autosave, a banner and a compare view when a file changes on disk while you edit), the **PDF preview** (zoom and scroll are kept across compiles; a mark shows when the PDF is out of date) and the **chat**. The pane order is fixed and the sizes are remembered by the browser.

### Explained passages

When a reply quotes the paper (inline code, a `>` quote or text in quotation marks), those passages are marked in soft yellow in the editor and on the PDF pages. **Highlight explained passages**, above the message box, turns the marks off and on; the choice is remembered by the browser. Only the latest reply counts. Matching compares letters and digits, so line breaks, hyphenation and punctuation do not matter; on the PDF, LaTeX commands are read as printed (`\cite{...}` dropped, `\textbf{x}` as `x`). A quotation shorter than 20 letters is taken for a name or a path and not marked.

## Compiling

Compile with the toolbar button. Tectonic runs in the project folder and writes only under `.caztor/build/`. When the file open in the editor is a `.tex` file other than the main one, a second button, **Compile <file>**, compiles that file instead; Compile and auto-compile keep using the main file.

- **BibTeX is supported** (`\bibliography` with `bibtex`).
- **biblatex with biber is not supported.** Caztor detects it and says so instead of showing a cryptic engine error.
- **The first compile downloads packages** (Tectonic's support files) into its cache, which can take a few minutes. A run is stopped after 3 minutes, or 10 minutes once it has started downloading.
- Shell escape is never enabled. The engine receives only the environment variables it needs (`PATH`, `HOME`, cache and proxy variables, `TMPDIR`), never your API keys.
- Options next to the button: stop on first error, auto-compile, and, when available, the sandbox. They are saved per project.
- A problem list under the PDF links each message to the file and line. Opening a file outside the project is reported as a warning where Tectonic or its log shows it.

## The chat and the providers

Pick a provider in the chat header. Caztor starts the assistant's own command-line program for each turn, with the project folder as its working directory, and shows the answer, the tools it used and the files it changed.

| Provider | Notes |
|---|---|
| Claude Code (`claude`) | Tested with 2.1.296. The model list holds the current and recent `claude-` models known to Claude Code 2.1.317, since the CLI cannot list them; without a choice Caztor uses `claude-sonnet-5-5`. Another model name can be set with `/model <name>`. |
| opencode (`opencode`) | Tested with 1.19.0. A model is **required**, written `provider/model`, for example `openai/<model>`. Some models are rejected for ChatGPT-account sign-ins; the chat then says the model is not available and asks you to choose another. |
| Codex (`codex`) | **Not offered in the chat**: no PaperSmith harness drives it, so the selector leaves it out; the server code stays. **Built from documentation and untested**: `codex` was not installed during development, so its command line and output parsing come from published documentation and fixtures that are labelled as such. It runs without a model flag. Run the opt-in check below before relying on it. |
| Antigravity (`agy`) | Tested with 1.4.12 and Gemini 3.8 Flash. Signs in with your Google account only. The model is optional and the list comes from `agy models`. Runs with [partial isolation](#antigravity-partial-isolation). |
| Pi (`pi`) | Built for 1.4.0 from its documentation; no real turn was run during development. Signs in with Pi's own login or with a per-vendor API key. The model is optional in account mode and written `provider/model`, for example `anthropic/claude-sonnet-4-5`; the list comes from `pi --list-models`, which shows only the providers you are signed in to. Runs with [partial isolation](#pi-partial-isolation). |

Each provider's availability, version and (for opencode) model list are detected when the page opens; the header has a re-check action.

### Commands

Type `/` at the start of the message box to see the commands: `/new`, `/model [name]`, `/provider <name>` (opencode, claude, pi or antigravity), `/login`, `/recheck`, `/compile` and `/stop`. Move with the arrows, run with Enter, complete with Tab, close with Escape. They run in Caztor and never reach the assistant. The CLIs' own slash commands are not available, because a turn turns them off. Text after a slash that names no command, such as a path, is sent as a normal message.

**The project's own agents.** In a project with `.claude/agents/<name>.md` files, such as a PaperSmith workspace (`math-tutor`, `experiments-tutor`, `paper-reviewer` and the rest), the menu also lists each agent with the first sentence of its description. `/math-tutor <message>` sends the message as that agent: the server puts the agent's instructions before your message, so it works with every provider, and the chat shows what you typed. The turn keeps Caztor's rules and file tools; an agent that expects to run commands only reads and edits files here. When `.claude/skills` is PaperSmith's link to the workspace's `skills/`, the skill paths in the instructions are given through `skills/`, which Caztor's agent may read. Caztor's own agent (`caztor.md`) is not listed, and an agent never replaces a command of the same name.

### Account or API key

Each provider signs in with your subscription (**Account**) or with a key (**API key**), chosen in the chat header. The panel folds away once it has nothing left to ask. A provider you already signed in to on this computer counts as signed in from the start, so no sign-in is offered: Caztor checks that its CLI's own sign-in file is there (`~/.claude/.credentials.json` or `CLAUDE_CONFIG_DIR`, or `CLAUDE_CODE_OAUTH_TOKEN`; `~/.pi/agent/auth.json` or `PI_CODING_AGENT_DIR`, when it names a provider; `$XDG_DATA_HOME/opencode/auth.json`; `~/.gemini/antigravity-cli/antigravity-oauth-token`), without reading it. A sign-in that expired shows up at the next turn, as before.

| Subscription | Route |
|---|---|
| Claude Pro or Max | Claude Code in account mode |
| ChatGPT | opencode in account mode, with a model your plan accepts (the accepted models vary by plan and over time) |
| Google | Antigravity, account mode only |
| Any provider Pi can sign in to | Pi in account mode (run `pi`, then `/login`) |

Pi in API key mode keeps one key per vendor (`pi:anthropic`, `pi:openai`, `pi:google`, `pi:openrouter`, `pi:groq`, `pi:xai`, `pi:mistral`, `pi:deepseek`, `pi:cerebras`, `pi:opencode`), so it needs a model written `provider/model` to know which key to use. The key reaches Pi only as that vendor's environment variable, never on the command line, and Pi then runs with an empty agent folder (`.caztor/pi-agent-api`), so a saved login cannot win over the key.

Keys are stored in `$XDG_CONFIG_HOME/caztor/credentials.json` (or `~/.config/caztor/credentials.json`), mode 0600 in a 0700 folder, outside the project. The browser can set or delete a key but never read it back; it sees only whether one is set and its last four characters. A key reaches only the provider and vendor it belongs to.

**Upgrade note:** an exported `ANTHROPIC_API_KEY` no longer reaches Claude Code in account mode, and opencode account mode ignores exported vendor keys. To bill an API, choose API key mode and store the key.

### Isolation from your global CLI configuration

The assistant runs without your personal setup, so a turn is predictable and cheap (an unisolated one-word Claude turn measured about 25,000 input tokens). What that means for you:

- Your personal **MCP servers, hooks, plugins, skills and global `CLAUDE.md`** are not available to the chat assistant.
- For opencode, a separate configuration folder is used (`.caztor/opencode-xdg` in the project), so **custom providers defined in your global opencode config are hidden**. Your sign-in is kept. Caztor does not run opencode with your own configuration to find out which providers that hides.
- A turn is stopped with an "isolation failed" message if the assistant reports a tool outside the allowed set (read, edit, write, search), for example `Bash` or an MCP tool.
- Claude Code **still writes its own session transcripts** under `~/.claude/projects`; Caztor cannot prevent that.

### Antigravity: partial isolation

Antigravity cannot be isolated like the other providers, and the chat says so for as long as it is active:

- Your global settings, skills, agents and MCP servers in `~/.gemini/` may load, and no flag turns them off.
- Every turn stores your prompts, transcripts and conversation state under `~/.gemini/antigravity-cli/`.
- The agent definition allows six file tools and sets `commandExecutionPolicy: off`, yet `agy` still announces about 60 tools, including `run_command`. In a real test the model declined to run a command, which does not prove the CLI would block one.
- Caztor stops the turn when a tool outside the six appears, but **that tool may already have started**, so this limits damage and does not prevent it.
- A file under `.agents/` other than Caztor's definition blocks the chat until you review and trust it.
- A tool that `agy` denies still ends the turn in success; Caztor shows a warning naming it.

### Pi: partial isolation

Pi turns off everything it would load from the project (its `.pi/` folder, extensions, skills, prompt templates, themes, MCP servers and `AGENTS.md` or `CLAUDE.md` context files), runs offline from its own update checks, and gets only the tools `read`, `edit`, `write`, `grep`, `find` and `ls`. It is still partly isolated, and the chat says so for as long as it is active:

- In account mode your global Pi settings and sign-in in `~/.pi/agent/` load, and no flag turns them off.
- Caztor stops the turn when any other tool appears, for example `bash` or an MCP tool, but **that tool may already have started**.
- Pi's sessions are kept in the project, under `.caztor/pi-sessions`. The project's `.pi/` folder belongs to PaperSmith and Caztor never writes to it, so Pi needs no trust step.

### Agent definitions

The assistant's instructions live in the repository's `agents/` folder (`claude.md`, `opencode.md`, `codex.md`, `antigravity.md`, `pi.md`). Before the first turn of a provider, Caztor copies the matching file into your project:

| Provider | Written to | Ownership |
|---|---|---|
| Claude Code | `.claude/agents/caztor.md` | The whole file |
| opencode | `.opencode/agents/caztor.md` | The whole file |
| Codex | `AGENTS.md` | Only a block between `<!-- caztor:agent:begin -->` and `<!-- caztor:agent:end -->`; the rest of your file is untouched |
| Pi | `.caztor/agents/pi.md` | The whole file. Pi has no agent files, so this is passed as its system prompt (`--system-prompt`) |

A file you edited yourself is never overwritten (the chat offers a "Replace" action). Deleting the files, or the marked block, removes Caztor's instructions again. These folders are hidden from the file tree and left out of snapshots. opencode also installs its own plugin package (about 62 MB) into `.caztor/opencode-xdg` and into the project's `.opencode/`; both stay hidden and outside snapshots, and neither is a reason to ask for trust (see below). Caztor creates `.caztor/opencode-xdg` itself, readable only by you, and refuses to start opencode if it or `.caztor` is a symbolic link. Before each turn it checks that the folder holds only what opencode writes there (`opencode/opencode.json[c]` with display settings only, `.gitignore`, `node_modules`) and empties it otherwise, so a configuration planted there cannot run with your turn.

### Writing guides

Next to the definition, every turn makes sure the project holds a set of advisory writing guides in `.caztor/guides/`: ten guides (abstract, introduction, related work, methods, experimental set-up, results and discussion, limitations, conclusions, title and keywords, back matter), an `INDEX.md`, and `LICENSE-papersmith-ai.txt`. They are written before the snapshot, hidden from the file tree, refused by the file API, and left out of snapshots and the changed-files list. The definitions tell the assistant to read `.caztor/guides/INDEX.md` and then only the guide for the section it is working on, and to treat the guides as advice: your request, your document's structure and the venue template win. The same definitions allow the assistant to read `.caztor/build/last-compile.log` and `.caztor/guides/` and nothing else inside `.caztor/`, and never to write there.

- **Source.** The guides in the repository's `guides/` folder are condensed from the section guides of [papersmith-ai](https://github.com/Daprosero/papersmith-ai) at commit `1f09516` (Apache License 2.0). `node scripts/distill-guides.ts <papersmith-checkout>` regenerates them from that commit; `guides/SOURCE.json` records what was kept and removed. The licence text is shipped as `LICENSES/Apache-2.0.txt` and provisioned as `.caztor/guides/LICENSE-papersmith-ai.txt`; the notice is in [`NOTICE.md`](../NOTICE.md).
- **Your edits.** A guide you changed is never overwritten (the chat names the guide and offers "Replace"); a guide you deleted is written again on the next turn; a guide that is a link is never written through. A problem with the guides never stops a turn: the chat says the guides are unavailable and the turn goes on.
- **Updates.** New guides do not start a new conversation; a change to the agent definition does, once, and the chat says so.
- **Removal.** The provisioner removes only files whose content still matches what it wrote, and the guides go with the last provisioned definition. Until then a deleted guide is written again on the next turn.

### A project's own CLI configuration

A project folder can carry configuration that makes the assistant's program start other programs, so opening a project you did not write could run code. Before a turn Caztor looks for it:

| Provider | Files and folders that count |
|---|---|
| Claude Code | `.mcp.json`, `.claude/settings.json`, `.claude/settings.local.json` |
| opencode | `opencode.json` or `opencode.jsonc` (in the project, or in a parent folder up to the repository root) and `.opencode/opencode.json[c]`, unless they hold only display settings; and non-empty `.opencode/plugins/`, `tools/` or `commands/` folders |

If any exist, the turn is refused with an "isolation failed" message and the chat lists the files. **Review project configuration** opens a dialog; the default button is Cancel, and **Trust this project's CLI configuration** records your choice in `.caztor/state.json` as a seal of the files' hash: an HMAC with a key kept outside every project, in `<config>/caztor/trust.key` (600, never mounted in any sandbox), so a later change to any of the files asks again, and a record someone else writes into the project does not count. A confirmation made before this seal existed is asked for once more. Without a configuration folder the key lives only in memory, and a confirmation lasts until Caztor stops. Only you, the host, can trust; a collaborator gets 403. opencode's own checks (its version and model list) never run inside the project folder: opencode is started with `--pure` in a private temporary folder that is deleted afterwards. Codex has no such check, because its project configuration could not be tested here.

## Build recipe for a source that is not a document

Some projects keep their text in a file that does not compile by itself: a PaperSmith workspace can keep `paper/main.tex` as its store of blocks and build the paper with a script. Declare that build in `.caztor/build.json`:

```json
{ "when": ["paper/main.tex"], "before": ["python3", "paper/build_preview.py"], "root": "paper/preview.tex" }
```

Compiling a file listed in `when` (Compile, auto-compile, or Compile <file>) first runs `before` in the project folder, as an argument list without a shell, then compiles `root` and shows its PDF. Other files compile as before.

- It runs only once you confirm it on this computer: `npm start -- trust-build <projectDir>` checks the file, shows what will run and keeps an HMAC of its exact bytes in `.caztor/build.seal`, made with Caztor's private trust key. A recipe that arrives with a project (a clone, a shared folder, an archive), or one changed after you confirmed it, is refused with that command in the problem list.
- The step is your project's own code and runs as you, with the engine's environment only (`PATH`, `HOME`, cache, proxy and `TMPDIR`; never API keys). It is stopped after 2 minutes and when you cancel the compile.
- A sandboxed compile refuses to run it, and so does every compile once collaborators can reach the server, since those compiles always run in the sandbox.
- A step that fails shows its exit code and the end of its output in the problem list, and nothing is compiled.

## Snapshots and undo

Before every assistant turn Caztor saves a snapshot of the project's files (the newest 20 turns are kept, large or numerous files are skipped and reported). After the turn the chat lists the changed files. **Undo** puts the files back as they were; if you edited a file yourself after the turn, you choose between a strict undo that stops, skipping those files, or forcing it. Text you typed in the editor during a turn is not attributed to the assistant.

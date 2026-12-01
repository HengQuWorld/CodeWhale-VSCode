# CodeWhale for VS Code — a lightweight GUI frontend for the CodeWhale agent

[![Version](https://img.shields.io/badge/version-0.10.6-blue)](https://github.com/HengQuWorld/CodeWhale-VSCode)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![CI](https://github.com/HengQuWorld/CodeWhale-VSCode/actions/workflows/ci.yml/badge.svg)](https://github.com/HengQuWorld/CodeWhale-VSCode/actions/workflows/ci.yml)
[![Release](https://github.com/HengQuWorld/CodeWhale-VSCode/actions/workflows/release.yml/badge.svg)](https://github.com/HengQuWorld/CodeWhale-VSCode/actions/workflows/release.yml)
[![VS Code](https://img.shields.io/badge/VS%20Code-1.85+-informational)](https://code.visualstudio.com/)
[![VSIX](https://img.shields.io/badge/VSIX-~620%20KB-brightgreen)](https://github.com/HengQuWorld/CodeWhale-VSCode/releases)
[![macOS](https://img.shields.io/badge/macOS-supported-brightgreen)](#requirements)
[![Windows](https://img.shields.io/badge/Windows-supported-brightgreen)](#requirements)
[![Linux](https://img.shields.io/badge/Linux-supported-brightgreen)](#requirements)
[![HarmonyOS PC](https://img.shields.io/badge/HarmonyOS_PC-supported-brightgreen)](#requirements)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

CodeWhale for VS Code is the **graphical frontend** for [CodeWhale](https://github.com/codewhale-hq/Codewhale) — an open-source, actively developed coding agent. It brings the agent into a native VS Code sidebar, so you get the full engine (reading your workspace, editing files, running commands, searching the web, delegating to sub-agents) without leaving the editor.

Based on CodeWhale, community effort offers two surfaces over one engine: a **TUI** for people who live in the terminal, and this **GUI** for people who live in the editor. They share the same engine and core runtime concepts, but the GUI is intentionally optimized for the editor workflow and still leaves some advanced surfaces TUI-only.

The split is deliberate: **the agent stays in the engine, the ergonomics stay in the editor.** This extension never bundles, forks, or reimplements the agent — it is a thin, local GUI over a runtime you install and upgrade on your own schedule.

## Why it stays lightweight

| | |
|---|---|
| VSIX size (0.10.6) | ~630 KB |
| Runtime npm dependencies | **none** — webpack inlines the extension's own TypeScript (and `marked` for rendering) |
| Bundled engine or model | **none** — `codewhale` is a separate native binary |
| Duplicated agent logic | **none** — the GUI is an adapter over the engine's local runtime API |
| Authoritative conversation state store | **none in the extension** — the engine is the single source of truth for threads, turns, tools and file changes |

The frontend is a webview. `ChatProvider` runs in the extension host, speaks HTTP to `127.0.0.1`, and renders what the engine reports. When the installed engine exposes a newer runtime endpoint the UI uses it; when it does not, the feature is disabled with an explanation instead of failing at runtime — that is why Undo, Retry and snapshot Restore can show a muted "unavailable" state rather than a broken button.

Because nothing about the agent is copied into the extension, the engine can ship new capabilities and fixes without a frontend release.

### Engine compatibility for 0.10.6

0.10.6 runs on engine **v0.10.2**, the same floor 0.10.5 names, and everything it ships is client-side: Enter parking a message while a turn runs with Ctrl+Enter steering it, memos that can dispatch themselves when the turn ends, an approval that can allow a whole repository, and a cold start that is waited for instead of being killed at ten seconds. Two entries follow an engine surface newer than that floor without requiring it: the repository-wide approval rule — and answering a forced approval under Full Access — needs engine **v0.10.3**, which is where the runtime accepts `remember_scope` and the client claim the decision carries; running a stored-template command as a turn needs a build newer than any tagged engine release (`runtime_expands`). On an older engine each keeps the behaviour it had, so nothing in this release needs an engine upgrade.

What still needs a Codewhale build newer than any tagged engine release:

- **Cost and context that move during a turn** — the status bar's live figures ride on [Codewhale#7074](https://github.com/codewhale-hq/Codewhale/pull/7074), merged upstream 2026-10-25 and not yet in any tagged engine release. It is the engine half: the usage receipt each model call emits carries that call's own price and the prompt size the provider billed. Until an engine carries it the two chips settle when the turn ends, as they did before, and the conversation itself is unaffected.

- **Undo, fork and retry on conversations that received workspace drift notices** — an engine that has told a conversation about workspace, skills or memory drift (a `<context_update>` append) leaves that conversation unable to cut: every undo, fork and retry past the first notice refused with "Cannot identify an exact saved-history boundary". The engine half is [Codewhale#7234](https://github.com/codewhale-hq/Codewhale/pull/7234), merged upstream 2026-11-07 and not yet in a tagged engine release. Until a tagged engine carries it, a conversation with a drift notice keeps its turns whole; conversations without one cut normally.

- **Running stored-template commands from the composer** — on an engine whose command catalog marks an entry `runtime_expands`, typing `/name args` sends it as the turn's message and the model receives the template's instructions with the command's tool list narrowing the call; the catalog entry only exists in a Codewhale build newer than any tagged engine release. Completing the catalog and the `/hooks` and `/jobs` listings work on engine v0.10.2, which serves them, and `/help` tracks the engine build. Executing a plugin command or a builtin inside a conversation still does not — those routes are not in any tagged engine release — so such a command answers with its usage and names where it runs, and on v0.10.2 the catalog carries no plugin commands to complete.

On engine **v0.10.1** everything above holds except the three items that need **v0.10.2**; in particular a second VS Code window running this extension, or this extension beside the TUI, is refused there — the runtime ownership model that release introduced allowed one driving client per machine until [Codewhale#6924](https://github.com/codewhale-hq/Codewhale/pull/6924) landed.

On engine **v0.10.0** the rest stays as it was on 0.8.3: the Branch row is not offered (and a branch of a conversation that lost a tool call may refuse its first message), a command's change rows stop at the paths (and a session opened from the Sessions rail takes its patches from the session document rather than from the engine's own record of the call that made them), an open conversation stays on its provider, undo leaves the changed files on disk and Revert answers `409` for a snapshot that exists, a `[providers.<name>]` route is missing from the picker, a fork starts a session document of its own, and a large thread store is slow engine-side. The Skills panel dims its activation and detail view there with the reason, while listing, toggling and the install / update / remove / trust / audit actions keep working.

Keep the engine current with `codewhale update`; `codewhale --version` is the check.

An engine upgrade is one-way on the data it touches. A newer `codewhale` migrates what it runs on forward as it goes — turn records to their current schema, per-workspace sub-agent state to `v3` — and an older binary then refuses to open what the newer one wrote (for example `Turn schema v6 is newer than supported v5`). Swapping the engine binary back is therefore not a rollback: test a pre-release engine against a copy of your runtime data, and let `codewhale update` keep the installed engine moving forward.

## Preview

**Message navigation rail** — the dots along the right edge jump to any user message; `Ctrl/Cmd+Up` / `Ctrl/Cmd+Down` step between them.

![Message navigation rail](https://raw.githubusercontent.com/HengQuWorld/CodeWhale-VSCode/main/docs/media/01-message-nav.gif)

**Inline diff for file changes** — a change card opens the diff with correct line numbers, reconstructing the file the model actually saw.

![File change diff](https://raw.githubusercontent.com/HengQuWorld/CodeWhale-VSCode/main/docs/media/02-diff.gif)


## Highlights

**One entry point for three workloads** — Goals, Tasks and Threads are created and switched in the same sidebar. Think something through, hand something off, or just talk it over: each has its place, and you never carry context between windows.

**Steer the turn you are in, without stopping it** — When the model's approach starts drifting, or the real world hands you something new while it is still working, you do not have to hit Stop and start over. Type your guidance and press Ctrl+Enter (Cmd+Enter on macOS): it lands inside the running turn, the agent course-corrects from where it actually is, and the message carries a steer badge so you can see exactly where the conversation turned. A course correction stays part of the conversation instead of restarting it — and a bare Enter during a turn parks the message as a queued memo instead of starting a second turn or dropping what you typed.

**Work in parallel and put the whole engine to use** — Several tasks can move forward at once: every turn is owned by the Runtime, so a goal loop or a long task keeps running while you keep chatting in another thread. That is real concurrency, not a queue — you decide when to come back and collect results.

**Status and progress, visible at any moment** — The three peer tabs — Sessions, Threads and Activity — lay out what is happening right now: running threads, the live work panel, the change list, Fleet and sub-agent state, task progress. Each active thread holds one lightweight SSE stream, so status and progress stay live without a polling timer.

**The moment your decision is needed, it reaches you in one click** — When a background thread stops for an approval or a question, its own card carries a pending count (grouped under *Needs you*) and the toolbar's Agent label names it and shows the total. Approve or answer right in the card, without switching threads first.

**Roll back at the level you need — turn or file** — Not happy with the last turn? Undo and Retry act on that turn. Badly edited file? Per-file Revert restores just that one recorded change and names the restore point taken before it, leaving the file's other changes and every other file untouched. For a wider sweep, snapshots roll the workspace files back to a point in time.

**One workspace, many projects** — Plenty of work simply spans repositories. Symlink each project into a single folder, turn on VS Code's *follow symlinks* setting, and open that folder once: the agent sees every project as one tree, and you develop across all of them from one sidebar and one conversation.


## Requirements

| Requirement | Notes |
|---|---|
| **VS Code 1.85+** | Or a compatible IDE — Trae CN, and Huawei's CodeArts Agent on HarmonyOS PC, are supported |
| **CodeWhale engine** | The `codewhale` CLI. **Not bundled** — install it separately (below) |
| **Node.js** | Only for building the extension from source, or installing the engine via npm |
| **Operating system** | macOS, Windows, Linux, or HarmonyOS PC (through CodeArts Agent) |

### 1. Install the engine

The engine is a native binary published by the upstream project. macOS / Linux:

```bash
curl -fsSL https://codewhale.net/install.sh | sh
"$HOME/.local/bin/codewhale"
```

Windows: download the matching installer from [GitHub Releases](https://github.com/codewhale-hq/Codewhale/releases/latest).

Verify it is on your `PATH`:

```bash
codewhale --version
codewhale update          # keep the engine current
```

npm and Cargo are supported as secondary packaging routes (`npm install -g codewhale`). The engine is also where your model-provider connection lives — step 2 below wires it up with a single command.

> **Engine not found?** The extension searches the usual locations (`~/.cargo/bin`, Homebrew and npm global `node_modules`, `~/.local/share/codewhale`). If you installed via `install.sh` to `~/.local/bin` and VS Code does not inherit that `PATH`, set `brotherwhale.enginePath` explicitly.

> **On HarmonyOS PC** the engine must be built and signed for the platform: a device executes only signed code, and `chmod +x` does not change that. The engine repository's [HarmonyOS guide](https://github.com/codewhale-hq/Codewhale/blob/main/docs/HarmonyOS.md) covers the `aarch64-unknown-linux-ohos` cross-build and how to install the result; `scripts/ohos-sign-binary.sh` does build, strip, self-sign and verify in one step. Put the signed binary on `PATH`, or name it with `brotherwhale.enginePath`. Inside the Linux subsystem (融合开发引擎) the ordinary Linux ARM64 install works instead.

### 2. Configure your API key

Unfamiliar with the CodeWhale TUI? Skip it — one command in a plain terminal stores your provider key where the engine (and therefore this extension) reads it:

```bash
codewhale auth set --provider deepseek
```

Paste your DeepSeek API key when prompted — the input is hidden. Verify with `codewhale auth status --provider deepseek`; `codewhale auth status` on its own lists every provider route the engine knows. Keys stay in the engine's local credential store, and if you ever prefer the interactive route, the TUI's `/provider` and `/model` write to the same place. With a key in place the extension's default model (`deepseek-v4-pro`) works out of the box — switch models any time with `/model` in the chat input.

### 3. Install the extension

**Option A — VS Code Marketplace:** search for "CodeWhale" in the Extensions panel (`Cmd/Ctrl+Shift+X`) and click Install.

**Option B — build from source:**

```bash
git clone https://github.com/HengQuWorld/CodeWhale-VSCode.git
cd CodeWhale-VSCode
npm install
npm run compile
npx @vscode/vsce package --no-dependencies
```

Then install the generated `.vsix` (`Extensions: Install from VSIX...`), or from a terminal:

```bash
code --install-extension ./brotherwhale-vscode-0.10.6.vsix --force
```

> **Trae CN users:** if `code` is not on your `PATH`, use the bundled CLI:
> ```bash
> "/Applications/Trae CN.app/Contents/Resources/app/bin/code" --install-extension ./brotherwhale-vscode-0.10.6.vsix --force
> ```

**Option C — Open VSX:** [Open VSX](https://open-vsx.org/extension/hengquworld/brotherwhale-vscode) carries the same builds for editors outside Microsoft's ecosystem — VSCodium, and CodeArts on HarmonyOS PC, whose extension panel has an Open VSX page. Search "CodeWhale" and install; no VSIX to side-load.

### 4. Open it

Click the **CodeWhale icon** in the activity bar. The extension starts the engine on demand for your workspace, health-checks it, and reports **Ready** in the status bar. The first message is the slowest — after that the engine is reused.

## Features

### Chat that behaves like an agent, not a text box
- **Streaming turns** with a collapsible thinking panel, tool-call cards that show the actual arguments (e.g. the shell command as a `$ ...` block), and per-turn `↑/↓` token chips.
- **Mid-turn steering** — while a turn is running, **Ctrl+Enter** (Cmd+Enter on macOS) sends guidance into that turn instead of starting a new one (mirrors the engine's steering input), and a bare Enter parks the message as a queued memo rather than losing it; the steered message is marked with a steer badge, and guidance the engine discarded before the model read it says **not delivered** instead.
- **One send/stop button** that reflects the real turn state, plus **Undo** and **Retry** for the last turn.
- **Attachments** — `/attach`, the 📎 button, or **CodeWhale: Attach to Conversation** on a file in the Explorer's context menu; images can be pasted with `Ctrl/Cmd+V`, and a file dragged in from Finder or another window attaches the same way. (A drag that starts inside VS Code — from the Explorer tree or an editor tab — never reaches the chat webview: VS Code keeps it for its own editor-group drop target. Use the context-menu entry for those.)
- **Message navigation rail** — dots along the right edge jump to each user message; `Ctrl/Cmd+Up` / `Ctrl/Cmd+Down` step between them. The dots hold still as a conversation is laid out, sit in a strip clear of the scrollbar, and light the one that was clicked.
- **Scrolling from the conversation itself** — right-click the transcript for **Scroll here**, **To the top** and **To the bottom**; on the scrollbar, *Scroll here* means that place on the track, and on the words it brings the message under the pointer to the top. A right-click on selected text keeps the default menu, so copying still works.
- **Questions you can answer more than once** — a question the model offers several answers to ticks and unticks as you click, and a confirm button sends the whole set at once; a request carrying several questions numbers them and counts the answered ones.
- **A failed tool call says how it ended** — a card names the ending (failed, interrupted, cancelled) beside the exit code and how long the command ran, carries the reason the engine recorded for the turn, and keeps the command's output even when it changed no files.

### Modes and permission posture
Two independent controls, aligned with the engine's own vocabulary:

| Mode | Behavior |
|---|---|
| **Act** (`agent`) | Works autonomously, asking for approval according to the posture |
| **Plan** | Proposes a plan before touching anything |
| **Operate** | Long-running, orchestration-oriented work |

| Posture | Behavior |
|---|---|
| **Ask** | Every gated action needs approval |
| **Auto-Review** | The agent proceeds; the runtime reviews risky steps |
| **Full Access** | No approval prompts — implies auto-approval |

Switch from the status bar or with `/mode` (shortcuts `1`/`2`/`3`) and `/auto`. The legacy `/mode yolo` is kept as a one-way alias that means **Act + Full Access**; it is never shown as a mode of its own.

### Sessions, not just threads
- **Save and resume** conversations as sessions, with search and delete.
- **Per-turn auto-save**, so a reload or restart does not lose the thread.
- **Background threads keep running** — switching threads, sessions or starting a new chat no longer touches the running turn: the Runtime owns it, so a goal loop or a long turn keeps going while you work elsewhere. Switching back re-attaches the view to that turn (Stop and Steer work again); stopping one stays explicit (**Stop**).
- **Cross-workspace resumption** — loading a session from another project rebinds it to the workspace you are in.
- **Workspace filter** — show sessions from all workspaces or only the current one.
- **Archived sessions, on request** — the engine keeps a fixed number of conversations live and archives the rest, so a cabinet toggle beside the workspace filter lists archived records too, each row badged as archived; such a row opens and continues like any other conversation.
- **Attention surfacing** — a thread waiting on an approval or your input carries a count on its rail card (grouped under *Needs you*) and a total on the toolbar's **Agent** label, which names the longest-waiting thread. Approvals and questions from another thread can be answered inline in its rail card, without switching to it.
- **A chime when a turn finishes, and when the agent needs you** — audible from wherever you are: the cue rings for the conversation you are watching and for a parked thread finishing in the background, and a third, rising cue rings when an approval or a question is waiting — on the thread you are reading or on a parked one. A failed turn has its own low, rough cue; an interrupted turn stays silent, and anything arriving at the same moment is heard once. `brotherwhale.completionSound` turns it off.
- **Watched, not polled** — every background thread that is running or waiting on you holds one lightweight SSE stream, so the rail badge and the auto-save stay live without a polling timer, and a request that arrives while you are elsewhere shows up on the rail instead of waiting for a poll.
- Three peer sidebar tabs — **Sessions** (saved conversations), **Threads** (the active ones) and **Activity** (live agent status: Work, Changes, Memory, Memos, Automations, Fleet, Tasks, Agents) — each with a hint line saying what it holds.

### Changes and diffs in the editor
- A **Changes** section per conversation, with one card per recorded change, built from the engine's authoritative mutation metadata.
- **Diff view** with correct line numbers, reconstructing the file the model actually saw.
- **Open** a changed file directly in the editor, or **Diff** it inline.
- **Revert** restores one recorded change through the engine's file-scoped endpoint, naming the restore point taken before that change; the rest of the file's changes — and every other file — are left alone.
- Replayed sessions rebuild diffs from the recorded replacements — and deliberately show *no* diff rather than a fabricated one when the chain no longer lines up.

### Memos and scheduled work
- **Memos across conversations** — the Activity tab's **Memos** section lists every memo parked beside a composer, grouped by the conversation holding it with the most recently used conversation first. Clicking a group opens that conversation, where its memos still wait for you to run them; nothing runs from the list itself, and the list is read off the same queue the strip above the composer shows.
- **Memos that run themselves** — `brotherwhale.queueAutoDispatch` decides what a newly parked memo does: with it on, a memo parked while a turn runs is dispatched the moment that turn ends; with it off (the default), the memo waits for you to pick the moment. Each memo keeps the choice it was parked with, and the ⚡ button on its row flips that one memo either way. Only the head of the queue is ever dispatched automatically, so a memo you kept for yourself holds the automatic one behind it.
- **Automations** — the Activity tab's **Automations** section lists the engine's schedules with their state, next run and last run, and offers **Run now**, **Pause**, **Resume**, **Edit** and **Delete** on the row; a delete asks first. New schedules can be daily, weekly, hourly, one-off or a written expression, and can take their content from a parked memo, which fills the prompt and carries its attachments while leaving the memo untouched. **Edit** reopens the same form on the record's own name, content, schedule and permission and keeps its run history; a save carries the revision the panel read, so a record changed in another window is refused rather than overwritten. Running shell commands is a switch the form asks for and leaves off, so a schedule that does not need to execute gets only read-and-answer. A refusal from the engine — an expression it will not accept, a delete while a run is going — is shown where you typed, not swallowed.

### Tasks, agents, and Fleet
- **Tasks** — create from a modal, track progress, open a detail overlay, filter by workspace; background threads raise attention when they need you.
- **Agent runs** — delegated work with inline detail views.
- **Fleet** — managed multi-agent runs: workers, tasks, receipts, start/stop and per-worker interrupt/stop/restart, plus a live SSE event timeline filtered by issues / progress / all.

### Goal, memory, and skills
- **Thread Goal** — status, token budget (red when over), elapsed time and continuation count, with set / edit / complete / block / delete.
- **Background goals** — tick *Run on a background thread* when setting a goal and it moves to its own thread, inheriting the model, mode and permission posture of the one you are on; the Work panel lists those goals below the current one, with **Open Thread**. **Resume** re-arms a goal left parked by a Runtime restart (the engine has no startup sweep for them).
- **Memory** — `/memory` reads and writes the engine's native memory store through the runtime API. The notes the model proposes arrive as candidates you decide on: `/memory pending` lists them, and `/memory approve|reject|forget <id>` decide one. That review needs engine v0.10.0 (the Context Lens routes); on an older engine it says so.
- **Memory panel** — the Activity tab's **Memory** section, under Changes, lists what the engine remembers — including the notes the model proposed that no one has reviewed — and lets you approve, reject, exclude, pin or forget one without leaving the conversation, or add a note of your own. The list is the engine's Context Lens, so a control appears only where the runtime says you hold it, and a decision that lands on an entry which has since changed is refused and the list re-read rather than applied to stale state.
- **Notes** — `/note` for quick per-workspace notes.
- **Skills** — the Activity tab's **Skills** panel lists your skills and the shipped ones, switches each on or off, installs one from GitHub (`github:owner/repo`, a URL, or a registry name), and offers update / remove / trust / audit for the skills you own. `/skill <name>` arms a skill for your next message — its instructions go with that one message, while the message you see stays the one you typed — and "next message" means whichever way it leaves the composer: a send, mid-turn guidance, or a memo parked in the queue, which carries the skill until you run it. `/skill <name> <task>` sends the task immediately, `/skill <name> on|off` toggles it, and `/skills <name>` (or typing `/skill `) shows a skill's detail and completes its name. Install/update/remove/trust/audit and activation need an engine that answers the skill routes; on an older one the panel dims those controls and says why, and listing/toggling keep working.
- **MCP** — the Activity tab's **MCP** panel lists the engine's MCP servers, grouped by where each one is configured (**Project** / **Global** / **Plugin**), with its live connection state. Switch one on or off, connect it and read the tools it exposes, remove it, add a stdio/HTTP/SSE server with the form (or pick one of the suggested servers to fill it in, or paste a server config as JSON), set the server's environment variables one `KEY=value` per line, and review the servers other tools on this machine already have (`~/.claude.json`, a project `.mcp.json`, a marketplace) to approve or decline them one by one. `/mcp` opens the panel; `/mcp list` prints the servers in the conversation. Editing is the engine's: it owns the config and is its only writer, an entry owned by a project or plugin config is shown but not editable here, and on an engine without the MCP routes the panel says so rather than showing an empty list.
- **Snapshots** — `/restore` lists snapshots and can revert workspace files to one.

### Models, cost, and diagnostics
- **Provider and model switching** from the status bar, with a live model preview per provider.
- **Reasoning effort** from `off` to `max`.
- **Runtime-sourced cost** — usage and pricing come from the engine, so provider rate changes do not need a frontend release. `costCurrency` follows your UI language (`auto`), and unrecorded cost shows an em dash rather than an estimate.
- **Diagnostics** — `/context`, `/tokens`, `/cost`, `/status`, `/cache` (per-turn prefix-cache telemetry), `/system`, `/diff`, `/translate`.
- **Config panel** — the gear in the settings bar (or `/config`) reads and writes engine runtime config, including sandbox mode, strict tool mode, memory, search provider and prompt suggestion.

### Built for the editor
- Activity-bar container whose sidebar holds the **Sessions**, **Threads** and **Activity** tabs, the last grouping the Work, Changes, Memory, Memos, Automations, Fleet, Tasks, Agents, Skills and MCP panels. The threads panel sits beside the chat and takes its width from it rather than covering it, up to what that view can spare — the conversation keeps a column of its own however narrow the sidebar is — and closes with its ✕ button or `Esc`.
- Status bar for engine state, mode, posture, provider, model and reasoning effort, plus the session's cost, its token counts and how full the model's context window is — the cost and tokens rise with each model call while a turn runs, and the context reading turns emphatic from 80%.
- Resizable sidebar and input area; follows your VS Code theme.
- **English and Simplified Chinese** UI, following VS Code's display language.

## Commands

### VS Code commands (Command Palette)

| Command | Description |
|---|---|
| `CodeWhale: Open Chat` | Reveal the CodeWhale sidebar |
| `CodeWhale: New Thread` | Start a fresh conversation |
| `CodeWhale: Compact Context` | Compact the current conversation |
| `CodeWhale: Restart Engine` | Restart the local engine process |

### Slash commands (in chat)

**Core** — `/help`, `/clear`, `/home`, `/exit`, `/links`, `/feedback`, `/attach`, `/anchor`, `/jobs`, `/trust`, `/verbose`

**Config & models** — `/mode`, `/auto`, `/model`, `/models`, `/provider`, `/reasoning`, `/config`, `/settings`, `/workspace`, `/profile`, `/mcp`, `/init`

**Sessions & files** — `/sessions`, `/load`, `/save`, `/export`, `/rename`, `/compact`, `/edit`, `/undo`, `/retry`, `/restore`, `/diff`

**Tasks, agents & goals** — `/task`, `/goal`, `/skills`, `/skill`, `/note`, `/memory`

**Diagnostics** — `/status`, `/context`, `/tokens`, `/cost`, `/cache`, `/system`, `/translate`

> Some TUI-only commands are recognised but reported as unavailable in the GUI — for example `/agent`, `/subagents`, `/hooks`, `/queue`, `/stash`, `/review`, `/lsp`, `/theme`, `/statusline`. They answer with a reason instead of "unknown command", so the surface stays predictable.

## Settings

Search for `brotherwhale` in VS Code settings (`Cmd/Ctrl+,`).

| Setting | Default | Description |
|---|---|---|
| `brotherwhale.enginePath` | `"codewhale"` | Path to the engine binary. Leave at the default to use built-in discovery |
| `brotherwhale.defaultModel` | `"deepseek-v4-pro"` | Fallback model for new threads: used only when the route has no entry in `brotherwhale.modelByProvider` and its runtime catalog publishes no model |
| `brotherwhale.modelByProvider` | `{}` | The model each provider route's new threads start from, keyed by the route id (`model_provider_id` when it has one). Written by `/model` and the provider picker |
| `brotherwhale.defaultMode` | `"agent"` | `agent` (Act), `plan`, or `operate`. A legacy `yolo` value resolves to Act + Full Access |
| `brotherwhale.defaultPermissionPosture` | `"ask"` | `ask`, `auto_review`, or `full_access` |
| `brotherwhale.reasoningEffort` | `"auto"` | `auto`, `off`, `low`, `medium`, `high`, `max` |
| `brotherwhale.autoApprove` | `false` | Legacy fallback for auto-approval. Prefer the **Full Access** posture, which already implies it |
| `brotherwhale.costCurrency` | `"auto"` | `auto` follows the UI language (Chinese → CNY, otherwise USD), or force `usd` / `cny`. Falls back to USD when no native CNY price exists |
| `brotherwhale.completionSound` | `true` | Play a cue when a turn ends or the agent needs you — in the conversation you are reading or in a background thread: a soft chime for a finished turn, a low rough one for a failure, a rising one when an approval or a question is waiting. Interrupted turns stay silent, and events arriving at the same moment are heard once |
| `brotherwhale.telemetry` | `true` | Let the engine this window starts count anonymous usage. Application-scoped; what is collected is the engine's concern (see [Usage reporting](#usage-reporting)) |

### Recommended settings

Two engine-side options ship switched off; open the config panel with `/config` in the chat input and flip them on:

- **Allow Shell → `true`** — lets the agent run shell commands. Without it, tasks that need the terminal cannot run.
- **Auto Compact → `true`** — compacts the thread automatically as it approaches the context limit, instead of stopping mid-task when the context fills up.

To keep a session flowing without approving every gated step, switch the permission posture to **Full Access** in the posture dropdown of the chat panel — or make it the default for new threads with `brotherwhale.defaultPermissionPosture`. The default posture, Ask, needs your approval for every gated action; Auto-Review lets the agent proceed while the runtime reviews risky steps. Full Access runs with no approval prompts at all, so use it in workspaces you trust.

## How it works

```
CodeWhale sidebar (webview: HTML/CSS/JS rendered by the extension)
        │  postMessage
ChatProvider  (extension host: chat-provider.ts, i18n, session state)
        │  HTTP on 127.0.0.1:<ephemeral port>
codewhale serve  (the engine — installed and upgraded separately)
        │
your workspace + the model provider you configured in the engine
```

1. On activation the extension resolves the `codewhale` binary, allocates a free loopback port, and spawns `codewhale --workspace <folder> serve --http --host 127.0.0.1 --port <port>`.
2. Each trusted window owns the Runtime process it spawns: a fresh bearer token is generated per start and handed to the child through its environment (never on the command line), the extension waits for the child's own bind receipt before sending any request, and the local API rejects anonymous callers. No port state is persisted between sessions; only the child a window started is stopped on restart or shutdown.
3. The webview talks only to `ChatProvider`; `ChatProvider` talks only to the engine's runtime API. There is no second source of truth, and no agent logic in the extension.
4. At startup the extension probes which runtime endpoints exist, so features backed by newer API surfaces degrade gracefully on older engines.
5. Because everything is local, the engine owns model access, tools, and file mutations — the GUI only renders and steers them.

### Runtime ownership and recovery

Each trusted VS Code window starts its own authenticated local Runtime. Old port files are ignored; restarting never kills an unrelated service. The Runtime token is generated for that process and kept out of command arguments, settings, and logs.

Reloading or closing the extension stops that window's Runtime and interrupts active work. Completed, saved sessions remain available through Sessions. Save or finish active work before reloading; active-turn continuity across reload is not supported. Per-file Revert works against the engine's file-scoped restore endpoint; on an engine that predates it the control stays disabled with an explanation, and Undo last turn remains available through the existing thread API.

## Troubleshooting

**Engine fails to start**
- Check the install: `codewhale --version`.
- Run `CodeWhale: Restart Engine` from the Command Palette.
- Read the **CodeWhale** output channel (View → Output → CodeWhale); the engine log is also appended in the extension's global storage as `engine.log`.

**"Engine not found"**
- Set the full path in `brotherwhale.enginePath`, e.g. `/opt/homebrew/bin/codewhale` or `~/.local/bin/codewhale`.
- Confirm the binary works in a terminal outside VS Code first.

**The extension does not activate**
- Reload the window (`Developer: Reload Window`) and confirm VS Code 1.85+.

**A button is greyed out / "unavailable"**
- That feature needs a runtime endpoint your installed engine does not expose. Update the engine (`codewhale update`) — the UI enables the feature automatically once the endpoint appears.

**Installing a VSIX**
```bash
code --install-extension /path/to/brotherwhale-vscode-0.10.6.vsix --force
```

## FAQ

**How do I make the model think in Chinese?**

There is no separate "thinking language" switch. The engine's `locale` setting decides it, and the extension exposes that setting:

- In the chat input, run `/config locale zh-Hans`.
- Or open the config panel (`/config`), set **Display → Locale** to `zh-Hans`, and save.
- Or set it in the engine's own config: `codewhale config set locale zh-Hans`, or `locale = "zh-Hans"` in `~/.codewhale/config.toml`.

The engine then anchors the language rule with a native-language passage at both ends of the system prompt, so `reasoning_content` and the final reply stay in Simplified Chinese even as English code, logs, and search results pile up in the context.

Things worth knowing:

- With no `locale` (the default, `auto`), replies and reasoning follow the language of your latest message. An English UI locale does not force English — but it also does not reinforce Chinese, which is where the drift back to English thinking comes from.
- The prompt-level reinforcement ships for `zh-Hans` / `zh-CN` / `zh` only. `zh-Hant` localizes the interface but adds no reinforcement, so Traditional Chinese reasoning relies on you writing in Traditional Chinese.
- `brotherwhale.reasoningEffort` controls how *much* the model thinks, not the language it thinks in.
- For a single turn, just say "think in Chinese" in the message; `locale` is the session-wide default.

## Privacy & data

The extension talks to a **locally running** engine on `127.0.0.1`. Conversation data reaches your model provider only through the engine, using the provider, model and credentials you configured there. You control the provider, the model, and the data flow.

### Usage reporting

Usage counting lives in the **engine** the extension starts — the same code the CodeWhale CLI and TUI use. This frontend owns one switch, `brotherwhale.telemetry`, and the client name its sessions report as; what is collected, how it is identified, and where it is sent are the engine's implementation, documented in [`docs/TELEMETRY.md`](https://github.com/codewhale-hq/Codewhale/blob/main/docs/TELEMETRY.md).

Set it to `false` to turn reporting off. It is on by default and application-scoped (user settings only), so a workspace cannot turn it back on for you. The engine reads it at startup, so a change applies from the next engine start — **CodeWhale: Restart Engine** applies it immediately.

## Development

```bash
npm install
npm run compile   # development build with source maps
npm run watch     # rebuild on change
npm test          # vitest unit tests
npm run lint      # eslint
npm run package   # production build
npx @vscode/vsce package --no-dependencies   # build the VSIX
```

Project layout: `src/extension.ts` (entry) → `src/chat-provider.ts` (orchestration) → `src/api/` (engine process + runtime API client) → `src/commands/` (slash commands) → `src/webview/` (HTML/CSS/JS split by domain) → `src/utils/` (diff, cost, session state). See `AGENTS.md` for the deeper architecture and the "reuse the engine, never reimplement it" rule that keeps this frontend thin.

Pull requests follow the checklist in [CONTRIBUTING.md](CONTRIBUTING.md) (bilingual, English / 中文).

## Feedback & contributing

**Issues, discussions and pull requests are welcome — in English or Chinese.** Several of the best parts of this extension came from community pull requests ([#9](https://github.com/HengQuWorld/CodeWhale-VSCode/pull/9)–[#12](https://github.com/HengQuWorld/CodeWhale-VSCode/pull/12)), and there is plenty left to build.

- **Bugs and feature ideas** — [open an issue](https://github.com/HengQuWorld/CodeWhale-VSCode/issues/new/choose); bug reports and feature requests each have a template. Problems in the agent engine itself (`codewhale` CLI: prompts, models, providers, tools) belong [upstream](https://github.com/codewhale-hq/Codewhale/issues), not here.
- **Questions and ideas** — [Discussions](https://github.com/HengQuWorld/CodeWhale-VSCode/discussions), for anything that is not a bug.
- **Code** — [CONTRIBUTING.md](CONTRIBUTING.md) has the dev setup, the ground rules (the engine owns agent behavior; the GUI stays a thin adapter), and the PR checklist. First-time contributors are welcome — comment on an issue and a maintainer will help you find a starting point.

## Related projects

- **[CodeWhale](https://github.com/codewhale-hq/Codewhale)** — the open-source coding agent this extension fronts. Engine docs, releases, and provider setup live there.

## Contributors

Thanks to everyone who has improved this extension through pull requests:

- **[@eoli](https://github.com/eoli)** — [#9](https://github.com/HengQuWorld/CodeWhale-VSCode/pull/9) restored the sidebar resize handle with a hardened drag, redesigned the composer with a bottom toolbar, and moved the settings entry to the sidebar title-bar gear (after iterations in #4–#8); [#10](https://github.com/HengQuWorld/CodeWhale-VSCode/pull/10) added the sidebar **Activity** tab and per-tab hints, and gave the panel an agent status label and a close button; [#11](https://github.com/HengQuWorld/CodeWhale-VSCode/pull/11) added the floating approval panel with tool input details, the thinking tail preview with tool blocks clipped by default, and removed smooth scrolling so programmatic scrolls land reliably; [#12](https://github.com/HengQuWorld/CodeWhale-VSCode/pull/12) made a completed plan approvable and executable in one click, and moved the mode and permission dropdowns into the toolbar
- **[@Hmbown](https://github.com/Hmbown)** — [#2](https://github.com/HengQuWorld/CodeWhale-VSCode/pull/2) made each window own and authenticate its Runtime, and guarded per-file restore

## License

[MIT](LICENSE)

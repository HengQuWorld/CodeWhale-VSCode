# Change Log

## 0.10.7

Everything here is client-side. It works on every tagged engine: the floor stays at **v0.10.2**, where 0.10.4, 0.10.5 and 0.10.6 already had it, and the newest tag, **v0.10.5**, offers nothing this release waits on — no engine change is needed.

### Improvements

- **A finished turn says when it ended, not only how long it took** — The quiet line under an answer gave the turn's length (`⏱ 3m12s`) and what it spent, so a conversation read as a list of durations with no place on a timeline. The engine's own `TurnRecord.ended_at` was already there — the view simply never drew it — and the line now closes with the local date and clock time (`✓ finished Dec 2, 2026, 2:03 PM`, `✓ 完成于 2026-12-02 14:03`), tooltip "When this turn finished". The stamp is the engine's settled instant, in a live turn and in a transcript rebuilt from history alike, so reopening a conversation shows the same times it did live; a turn the engine never ended on record draws only what is true. Saved-session documents (`GET /v1/sessions/{id}`) carry no per-message time at all, so the Sessions view keeps its current reading until such a session is resumed into a thread.

### Upstream TUI PRs

This release does not depend on any of them — everything above runs on today's tagged engines — but the maintainer's engine-side PRs from the same week are all still open: [Codewhale#7764](https://github.com/codewhale-hq/Codewhale/pull/7764) — `feat(session): conversation-scoped session roles`; [Codewhale#7766](https://github.com/codewhale-hq/Codewhale/pull/7766) — `feat(app-server): probe provider model catalogs at startup`; [Codewhale#7767](https://github.com/codewhale-hq/Codewhale/pull/7767) — `feat(config): add a per-route literal_auto switch`. All three were opened 2026-12-11 and remain open, unmerged, with no CI results yet; when they land, engine-side, they are the halves the GUI will follow up on in a later release.

### Bug Fixes

- **Editing an automation no longer re-sends permissions it did not change** — The edit form re-sent its elevated-permission switches on every save, and the engine judges a request by what it names rather than by what changed, so a save that only moved the schedule could be refused for naming a permission the record already carries. A switch is now sent only when it actually moved; an untouched switch is simply left out and the record keeps what it has, and when there is nothing to compare against the form claims neither switch rather than guessing.

- **A tool call still running is no longer drawn as a failure** — Switching back to a thread left working in the background showed its command card as `✕ Failed` while the command was in fact still on the clock. The engine settles an item only when its turn ends, so a rebuild mid-turn finds the call `in_progress` — and `loadHistory` read only `completed`, folding every other status into `error`. A rebuilt transcript now keeps `in_progress` as `⟳ running...` and `queued` as `pending`, and gives a terminal state only to a call that really ended. The rebuilt row is registered for the result it has not received yet, so the turn's own `item.completed` settles it in place instead of leaving a spinner forever; a queued call starting updates that same row rather than adding a second one. The same correction covers a `file_change` record and an answer bubble that are still in flight, and a running turn's segment no longer gets a second empty placeholder (which also cleared those registrations) appended below it.

## 0.10.6

Everything here is client-side and works on engine **v0.10.2**, the same floor 0.10.5 names. Two of the entries follow engine surfaces newer than that floor: a repository-wide approval rule needs engine **v0.10.3**, and running a stored-template command as a turn needs a build newer than any tagged engine release. On older engines each keeps the behaviour it had before, so nothing in this release requires an engine upgrade.

### New Features

- **An approval can allow a whole repository, not only this conversation** — Answering an approval offered one box, "always allow calls like this", which kept the grant in the thread it was answered in; the same call in the next conversation asked again. The card now has a second box, **always allow calls like this in this whole repository**, which records a standing rule through the engine — background tasks in this project stop asking too. The two boxes are separate promises rather than a dropdown, and ticking neither keeps the old behaviour exactly. The panel also names itself as the surface answering the approval, which the engine requires before it will write a repository rule or answer a forced prompt.

- **A parked memo can run itself when the turn ends** — A memo used to wait for a click no matter what, so a message written mid-turn sat there even when it was plainly the next thing to run. `brotherwhale.queueAutoDispatch` decides the default for new memos: on, a memo parked while a turn runs is dispatched as soon as that turn ends; off, it waits for you. The choice is recorded per memo, so a memo parked under one setting keeps it, and each row's ⚡ button flips that one memo either way. Only the memo at the head of the queue is ever dispatched automatically — a memo you kept for yourself holds the automatic one behind it, because the queue is ordered. A memo that fails to dispatch comes back to the queue with its flag intact rather than disappearing.

### Improvements

- **Enter during a turn parks the message; Ctrl+Enter guides the turn** — Typing while the model was working used to steer the running turn on every Enter, so a message meant for later landed in the middle of the current answer. Bare Enter now parks it as a queued memo, exactly as the TUI's composer does, and steering moved to the explicit chord (Ctrl+Enter, Cmd+Enter on macOS) that the composer's steer button also stands for. Parking works even on an engine that cannot steer, where the text previously had nowhere to go.

- **An armed skill rides guidance and parked memos, not just new turns** — `/skill <name>` armed a skill for "the next message", but only a send consumed it: guidance sent into a running turn went out without the skill and left the chip lit for whatever message came next. An armed skill now goes with mid-turn guidance (with a closing that addresses the guidance rather than a request the model has already answered) and with a memo parked in the queue, which carries it until you run it; editing a memo gives the skill back to the composer. The bubble and the memo row name the skill, while the instruction itself stays on the wire. A skill is still one-shot.

- **A stored command's template runs inside the conversation** — Typing a stored-template command in the panel used to answer with its usage and tell you to run it in a terminal, even when the engine could expand it for a turn. On an engine whose catalog marks the command `runtime_expands`, the command is now sent as the turn's message: the model receives the template's instructions, the command's own tool list narrows the turn, and `/name args` reaches the engine exactly as typed. Engines that only expand templates in the terminal still get the old notice, so the command is never sent as a bare slash-word.

- **Tool rows say what a call did, not the engine's name for it** — A row used to read `Bash` or `Read`, the engine's internal tool name; it now reads **Run command**, **Read file**, **Search files** and so on. The mapping also covers the current names (`bash`, `read`, `read_media`, `grep_files`) and the newer tool surface (`load_skill`, `tool_search`, `present`), so a transcript restored from an older session and a live one name the same call the same way.

### Bug Fixes

- **A forced approval under Full Access can be answered again** — An approval the engine reserved for the person — the prompt Full Access still asks before a call it considers sensitive — refused every answer from the panel, so the only way past it was the terminal. The panel now identifies itself as the surface answering, which is what the engine checks before it accepts the decision; the same claim is what lets a repository-wide rule be written at all.

- **A slow cold start is waited for instead of killed at ten seconds** — Opening one large conversation after a reboot failed with "Failed to initialize: Engine failed to start within timeout" every time, and worked on the second try. The engine was healthy: on a 5GB history it announced its listener 0.2s after the extension had already given up and terminated the child, and the second open only passed because the page cache was warm. A launch now has a 60-second liveness ceiling instead of a 10-second budget — a child that exits is still reported immediately with its own error line, so a wrong path, a refused owner record or an occupied port still fails fast, and only a child that never speaks reaches the deadline. A launch that is still working says so in the output channel every five seconds. The timeout message also names what it saw: no listener ever announced (a large history still opening its store, where opening again reuses the work) or a listener announced but never answering its health check (another process holds the port), with the engine's own last line attached.

## 0.10.5

Everything in this release is client-side and works on engine **v0.10.2**, the same floor 0.10.4 names; nothing here waits on an engine build. Editing a schedule uses the automation routes engine **v0.10.0** introduced, the same ones `/automation` and the create form already use.

### New Features

- **A scheduled automation is edited from its row** — Changing what a schedule ran, or when it ran, used to mean deleting it and building a new one, which also threw away its run history. Each row now has an **Edit** action that reopens the create form with the record's own name, content, schedule and permission. A schedule the form recognizes — daily, weekly, hourly, one-off — comes back as that preset with its days and time; anything else opens as a written expression with the text untouched, so saving never rewrites a schedule the form could not express. A finished one-off stays editable, and the save carries the revision the panel read: a record changed in another window is refused with a note to reopen, rather than silently overwritten.

- **A memo's attachments come along into the schedule it makes** — Picking a memo used to carry only its text, so a screenshot or file parked on it disappeared without a word. The form now fills in the attachments too, written the way a send writes them — a file as the mention the run can read, anything else as an attachment line naming its path — and the row says how many ride along before the schedule exists. The composer's send path, its steer path and this panel now share that one writing rule, so the same picture cannot arrive described two ways depending on which door it came through.

### Improvements

- **A long conversation opens several times faster** — A thread with a few hundred messages used to sit on the previous conversation for seconds after the click, and the longer the history the worse it got, because every tool output was measured while the transcript was still growing. Outputs are now drawn straight away and measured when they come into view, which is the only moment their answer can be read; switching also sends the conversation once instead of twice and no longer holds the first row back for the running cost in the status bar.

- **Command changes are read a few at a time** — Opening a session used to ask the engine what every command in it changed all in the same instant, so a session with a few hundred commands opened a few hundred sockets at once; a busy runtime answered the batch with a connection reset and those diffs were silently lost. The reads are queued four at a time, still one request per call, and a read that answers after the reader has switched conversations is discarded instead of being written into the transcript that replaced it. The Changes panel also receives the state it ended a rebuild with once, rather than the whole session again for every change, while a single change — a revert, a command starting — still arrives immediately.

- **Reopening a window does not do the work twice** — Coming back to the last conversation fetched the stored session list twice, rebuilt and handed the whole transcript to the view twice within half a second, and asked the engine three unrelated questions one after another while the reader waited. Each now happens once, and the Sessions rail fills in beside the conversation instead of in front of it.

### Bug Fixes

- **Editing a schedule no longer moves it** — An hourly record that ran on the half hour came back running on the hour, one every three hours came back hourly, and a one-off carrying seconds lost them — every save looked successful and changed when the work would run. The form now adopts only a preset it can write back unchanged and hands anything else over as the written expression, so a schedule nobody edited is still the schedule that was there; hourly records also keep their minute past the hour. Saving an edit also leaves the record's approval exemption alone: the Execute switch decides whether a run may command the shell, and a record made elsewhere keeps whatever approval posture it already had.

- **A dropped event stream resumes instead of reporting an error** — A short connection reset while a thread was loading put a red "Event stream error: connect ECONNRESET" line in the panel, though the history was on disk and the transcript on screen. The stream is now reopened from the last event it delivered, so events that landed in between are replayed rather than lost, and the panel stays quiet; only a stream that has delivered nothing across several retries says so, once. A stream that died mid-turn no longer stays registered as open, so the turn's own recovery can resubscribe.

- **Prose between tool calls renders as it is written** — A long turn puts a paragraph between one call and the next, and those paragraphs stayed markdown source until the whole turn ended, so a turn with dozens of calls showed raw asterisks and unread lists under every card. The paragraph before a call is drawn when that call starts; a block already drawn is not rendered again, so a long turn costs one pass per paragraph rather than one per call. Streaming is untouched, and saved conversations are unchanged.

## 0.10.4

Everything in this release is client-side and works on engine **v0.10.2**, the same floor 0.10.3 names; nothing here waits on an engine build. The schedules the new panel lists and edits are served by the automation routes engine **v0.10.0** introduced, the same ones `/automation` uses.

### New Features

- **Every conversation's parked memos in one panel** — A memo parked beside the composer was only visible inside the conversation holding it, so a memo left in another chat was easy to forget. The Activity tab now has a **Memos** section listing them all, grouped by the conversation they belong to with the most recently used conversation first; each group carries its conversation's name and the memos under it, and clicking one opens that conversation. The memos still wait there for you to run them — nothing runs from the list itself — and a conversation whose title cannot be read is named by its id rather than dropped.

- **Scheduled work is a panel, not a prompt** — The Activity tab now has an **Automations** section: each schedule the engine holds, with its state, next run and last run, and **Run now**, **Pause**, **Resume** and **Delete** on the row. Deleting asks first, and anything the engine refuses — a delete while a run is still going, an expression it will not accept — is said out loud instead of being a click that does nothing. The create form can take its content from a parked memo, which fills the prompt and suggests a name while leaving the memo where it is; schedules can be daily, weekly, hourly, one-off or a written expression, and the form stays open until the engine answers, so a refusal lands on the text you typed rather than in the conversation behind the dialog. Running commands is a switch the form asks for and leaves off: without it a scheduled run can read and answer but not execute. A failed read keeps the rows the last good read painted and says the read failed, rather than claiming there are no schedules.

### Improvements

- **Ways into the model's reasoning language, written down** — The README answers how to keep the model thinking in Chinese: the engine's `locale` setting is the switch, with the config panel, `/config locale zh-Hans` and the engine's own config as the three ways to set it, and the answer names what the setting does not cover (`zh-Hant` localizes the interface but adds no prompt-level reinforcement, and reasoning effort is not a language choice). The welcome page's first suggestion now offers a scheduled docs consistency check instead of a generic "explain a concept" prompt.

### Bug Fixes

- **Markdown written before a question renders while the question waits** — When a turn stopped to ask a question or wait on an approval, the text the model had already written sat there as raw source — asterisks, list dashes, code fences — for as long as the prompt stayed open, because only a finished turn was ever rendered. What the turn has completed is now rendered as the prompt is drawn, so the conversation above it reads the way it will after the turn ends. Streaming itself is unchanged: the next token still arrives as plain text, and saved conversations are untouched — the engine writes those from its own turn records.

- **A conversation's memos are one click target** — A memo group offered two ways in — its conversation name and each memo line below it — and both did the same thing, so which one to press was a guess. The whole group is the button now: the name and its memos are its contents, and hover and focus light the block as a single thing.

- **The navigation rail sits against the scrollbar the host actually draws** — The rail read as a wide blank band beside the scrollbar, and where the host overlays its scrollbar on the content (the macOS default) the dots ended up underneath the moving thumb. The rail now takes its place from the scrollbar the host draws — measured rather than assumed — and the transcript keeps only a sliver of right padding, so the conversation sits closer to the edge.

## 0.10.3

Everything in this release is client-side and works on engine **v0.10.2**, the same floor 0.10.2 names; nothing here waits on an engine build.

### New Features

- **Right-clicking a conversation offers three ways to scroll** — Right-click the transcript and you get **Scroll here**, **To the top** and **To the bottom**, in place of the webview's default menu (Cut/Copy/Paste, over a panel that holds no editable field). Scroll here reads the gesture where it landed: on the scrollbar it means that place on the track, so a click a quarter down the bar puts you a quarter into the conversation, and it stays there as the rows it uncovers are laid out; on the words themselves it brings the message under the pointer to the top. To the bottom lands on the real end of the conversation rather than on an estimate of it. The menu closes on Escape, on a press elsewhere, and on a scroll — and a right-click on text you have selected is left to the default menu, which is the only way to copy it. Opened from the keyboard (Shift+F10) it appears inside the panel with the first entry focused, where it would otherwise have opened in the window's corner with "Scroll here" meaning the top of the conversation.

### Bug Fixes

- **The dot you click is the one that lights up** — Clicking a dot on the conversation's right edge scrolled to the right message but highlighted the dot above it, so the rail always looked one turn behind and Ctrl/Cmd+Down needed two presses to move. A jump lands its message below the prompt bar pinned over the top edge, but the rule that decides which dot is lit only allowed for the 20px reading margin — so the message it had just landed on read as still off screen, by exactly the bar's height (56px, measured). The landing, the highlight and the keyboard now share one reading edge. A message you scroll to normally still lights its own turn.

- **The navigation dots hold still, and get out of the scrollbar's way** — The rail along the conversation's right edge used to shuffle under the pointer: dots drifted as you scrolled, and one click rearranged nearly all of them at once. Each dot's place was a fraction of the transcript's height, and that height is not a constant — rows below the fold are laid out only as you reach them, so the total grows while you read, and a jump grows it in one frame. Measured in a browser, scrolling a thirty-turn conversation to its end added 26% to the height and walked dots along the rail; a single click moved 29 of 30. Places are now settled once, when the rail is drawn, so a scroll or a jump no longer touches them. The rail also had its dots sitting on top of the scrollbar with pointer events on, so a drag of the bar landed on a dot instead: it is now its own strip clear of the bar, hidden until the pointer comes near that edge, and the first and last dots no longer pile up on each other on a long conversation. A crowded rail shrinks its marks rather than merging them — 120 turns used to draw 6px dots 4.5px apart — and each mark keeps a full slot as its click target, so a dense rail is still pickable.

- **A navigation dot lands on the message it names** — Clicking a dot on the conversation's right edge sometimes stopped well short of its message: the row sat off the top of the view or down near the bottom, while the rail's own highlight named a different turn. A jump keeps re-aiming while the transcript settles, and it used to let go on the first frame that agreed with the aim — but the browser lays out the rows a jump uncovers on the *next* frame, and their real heights can move the target by hundreds of pixels. The landing is now only final once both the scroll and the row's place in the transcript have stood still for two frames, and the prompt bar that floats over the top edge is brought up to date before that, so a jumped-to row is never left sitting underneath it. A live turn also stops pinning the view back to its end while a landing is under way: picking a turn off the rail is you choosing where to read, not a request to be dragged to the bottom.

- **A conversation that takes a while to open says so** — Reopening a window on a long conversation, or opening one from the Threads or Sessions rail, used to leave the welcome page (or the conversation you were reading) on screen for the seconds the client spends rebuilding it, so the click looked like it had missed. The transcript now says it is loading the conversation, and the notice gives way to the conversation the moment it is drawn — or to the error, if it cannot be read.

### Upstream TUI PRs

- [Codewhale#7359](https://github.com/codewhale-hq/Codewhale/pull/7359) — **merged 2026-11-17, not yet in any engine release.** `fix(subagent): inherit the session's reviewed memory in child prompts` — a sub-agent's system prompt now carries the session's reviewed native-memory packet and its memory-hygiene guidance, the same bytes the root session's prompt carries. Until an engine carries it, a note you pinned in the **Memory** panel binds the conversation you are in but not the children it starts: a child's memory tools still run, but a pin enters only through that packet — lexical search does not surface it — so the agent that actually edits files works without it.

## 0.10.2

Everything in this release is client-side and works on engine **v0.10.2**, the same floor 0.10.1 names; nothing here waits on an engine build. The memory panel reads the Context Lens routes that engine **v0.10.0** introduced.

### New Features

- **Memory is a panel you decide from** — The Activity tab has a **Memory** section, directly under Changes, listing what the engine remembers — including notes the model proposed that no one has reviewed yet — with approve, reject, exclude, pin and forget on each entry, and a box to add a note of your own. The list is the engine's Context Lens, so the review controls appear only on entries the runtime says you may decide, and a decision that lands on an entry which has since changed is refused and the list re-read instead of being applied to stale state. Approving or forgetting says plainly what it does and what it cannot: later turns are given the note, and context already sent cannot be taken back. The actions sit in the section's toolbar beside refresh, the way the MCP and Skills panels do, and a note's box is yours to size — one line until you drag it taller, and the height is remembered across reloads. Nothing is sent, decided or deleted without your click.

### Improvements

- **The Skills panel's Install is a button again** — its look was written inside the task-card scope only, so outside a card it fell back to the browser's default white-on-black. The shared style is global now and the card adds only the icon-sized shape, so Install (in the toolbar, as **+**, with the scope select beside the field) matches the MCP panel's controls.

### Bug Fixes

- **A failed tool call says how it ended** — A card used to show one word, "error", and a run stopped before the command answered showed nothing at all, so a cancelled test run read the same as a hung one. Cards now name the ending — failed, interrupted or cancelled — show the command's exit code and how long it ran, and carry the reason the engine recorded for the turn. Failures are tinted, and a command's output stays on its card when the engine reports that it changed no files.

- **A conversation opens at its own end** — Opening or switching to a conversation used to land at an estimated bottom, sometimes a whole screen short of the real one, and the pin that put it there could switch auto-follow off for the rest of the session; a thread opened from the rail could even sit at its own top while its turns streamed in below the fold. A conversation is now drawn in one batch, pinned once, and followed for the frames the skipped rows take to paint, and a scroll the panel itself asked for no longer counts as you leaving.

- **A question waiting for you is drawn where you are reading** — A question was appended inside the message the host named — the turn's first assistant segment, which in a long turn sits far above the end — so a turn with a hundred tool calls showed its question off-screen while the bottom of the transcript looked stuck. It now goes to the end of the conversation and the view is brought down to it, and every rebuild redraws it from the client's own copy instead of only from the latest snapshot; it is let go when the runtime reports it answered or cancelled, including from another client, and a bar whose named message is gone falls back to the end rather than being dropped.

- **`/network` no longer blames VSCode's proxy** — The command answered that network rules are managed by VSCode's proxy settings, which sends you to a setting that cannot affect them: the host allow/deny list is the engine's own policy, and the engine is a separate process. The answer still says the command itself is a terminal job here, but it now says why — VSCode's proxy setting only routes VSCode's own traffic — and names what does work: read the list with `codewhale config get network`, change it with `codewhale config edit` under `[network]` allow/deny, or run `/network allow <host>` in the terminal. It also says the engine re-reads that table on the next turn, so no restart is needed.

- **Command help text reads as prose** — `/memory`'s answer marked its `pending` subcommand in backticks, which reach the banner as literal characters because the note is escaped plain text. It reads as prose now, and a test holds the whole registry to that shape — no backticks, no embedded newlines, no empty help text — so a new command cannot quietly bring the same rough edge back.

## 0.10.1

Everything in this release is client-side and works on engine **v0.10.2**, the same floor 0.10.0 names; nothing here waits on an engine build.

### New Features

- **A cue when the agent needs you** — An approval or a question waiting for an answer now rings its own rising three-note cue, told apart from the falling success chime and the rough failure one by shape alone, and it rings for the conversation you are reading and for a thread parked in the background. One wait is one sound: a request you have already been told about stays quiet, and answering it lets the next one be heard. `brotherwhale.completionSound` turns the whole set off.

- **A question with more than one right answer** — A question the model marked as multi-select used to be answered by its first click, so only one of its options could ever be picked. It now ticks and unticks without sending anything, and a confirm button carries the count and sends the whole set at once — one answer per selected option. The set is locked once confirmed, so a later click cannot contradict it.

- **Your archived conversations are one toggle away** — The engine keeps a fixed number of conversations live and archives the rest, so a project whose sessions had all aged out read "No conversations" over a history that was still on disk, and the search box could not reach it either. A cabinet toggle beside the workspace filter now lists archived records too, each row badged as archived — such a row opens and continues like any other conversation.

- **Set up an MCP server from a config another tool already has** — The add dialog takes a server config pasted as JSON — Claude-style `mcpServers` blocks, a single-key wrapper, or a bare entry — and fills the form from it, so a server can be set up from the config another tool shares instead of retyped field by field. Environment variables are settable for the first time, one `KEY=value` per line, passed to the engine and never echoed back in the listings.

### Bug Fixes

- **A request with several questions now reads as several questions** — The bar says how many there are, numbers them and counts the answered ones, and it keeps a pick filled and checked with the other options dimmed — in the conversation and on the thread card alike. A pick can still be changed before it is sent, only its last answer is used, and answering one request no longer closes another one's panel.

- **An agent run that already aged out says so** — A finished run leaves the run list about an hour after it settles, but its card stayed on screen and clicking it answered a bare "API error 404". The card now opens its own detail and refreshes the list, and when there is nothing left it says the run is gone instead of quoting the API.

## 0.10.0

The message queue — memos parked beside the composer — is entirely client-side and works on the same engine floor as 0.9.5 (**v0.10.2**). The slash-menu additions read the engine's own command catalog, hooks and background jobs: routes no tagged engine release serves yet, where an older engine answers 404 and the command keeps its shipped behaviour instead of pretending to run.

### New Features

- **Queue a message as a memo; run it when you choose** — The composer has a new queue button beside 📎 that parks the typed prompt — with its attachments — instead of sending it, and a strip above the composer lists everything parked for the current conversation. Nothing in the queue runs by itself: each memo carries ▶ (run now), ✎ (load back into the composer, text appended below whatever you have typed and the files returned to the attachment tray) and ✕ (remove), plus a clear-all. Running a memo while a turn is in flight guides that turn when the engine supports steering, and otherwise tells you it stays parked. A memo's stored file that has since gone missing is named and skipped, not silently dropped. Memos are saved per conversation under `~/.codewhale/message-queue/`, survive window reloads, and memos parked before the first send follow the conversation that send creates. The `/queue` slash command (`list` / `add` / `run` / `edit` / `drop` / `clear`) drives the same queue from the composer, and is no longer reported as TUI-only. (TUI /queue parity; `/stash` remains TUI-specific.)

- **Reopening the window comes back to the conversation you left** — A window used to open on an empty new chat, which parked memos invisible until the next send, and `/queue list` would report an empty queue while memos waited in the conversations they belonged to. The workspace now remembers the thread it last had open and reopens it at startup — history, chips and the queue strip together. `/queue list` with no conversation open sums up what is parked across conversations and points to the Threads rail, instead of claiming the queue is empty.

- **The queue strip folds** — The strip's header is a fold control (the sidebar's pattern): ▾/▸ hides the list but keeps the count, and the choice — like the panel's other remembered choices — survives window reloads.

- **`/queue list` opens the conversation it names** — The command is always the whole-workspace view now: the strip beside the composer already shows the current conversation's memos, so repeating them added nothing. The card lists one row per conversation holding memos — named by its rail title (not its raw id), with the memo count and a first-line preview — plus a row for the not-yet-sent draft bucket that opens a new chat. Clicking a row opens that conversation, where the queue strip is waiting; the numbered `run`/`edit`/`drop` arguments stay scoped to the view on screen, so a number always means the same memo its panel row does.

- **A command this extension does not ship still works** — The slash menu now completes the engine's own command surface — its builtins, its plugin commands, your `.md` commands — instead of only the ones this extension implements. Typing one of them no longer answers "Unknown command": a plugin command runs and its answer lands in the conversation, `/system`, `/tokens` and `/cost` run against the open conversation and report what the engine actually measured, and anything else answers with its usage and tells you it runs in the terminal. `/help` gained the engine's own list at the bottom, so it tracks the engine build instead of a copy in this file.

- **`/jobs` means background shell jobs; the schedules moved to `/automation`** — `/jobs` lists the shell jobs the engine is running, shows one job's output, and cancels one — the same meaning the terminal gives it. The scheduled automations it used to answer for now live at `/automation`, the terminal's spelling. `/jobs cancel` with no id refuses rather than guessing which job you meant.

- **`/new`, `/hooks` and `/subagents`** — `/new` starts a conversation the way the New-chat button does. `/hooks` lists the engine's configured hooks, read-only, including anything the engine refused or warned about at load. `/subagents` lists the delegated agent runs with their objective and latest note. None of the three were reachable before.

### Improvements

- **`/reasoning` speaks the engine's whole ladder** — `minimal`, `xhigh` and `ultra` are accepted instead of being rejected, and `none` is stored as `off`, the spelling the engine and the terminal both read back.

- **The command list stopped offering commands the engine does not have** — `/cycles`, `/cycle` and `/recall` are gone (no engine build registers them), and `/review` and `/agent` left the written-in list so the engine's live catalog answers for them.

### Bug Fixes

- **`/new` and `/interrupt` no longer answer "not available in GUI"** — both had a handler but were missing from the command list, so the list gated them out before the handler could run.

- **A job's status now reads correctly** — the engine reports `Running`/`Failed`, so the list's running and failed cues never lit; status matching is case-insensitive now.

## 0.9.5

Works on the same engine floor as 0.9.4 (**v0.10.2**); nothing here waits on an engine build.

### New Features

- **A turn that fails makes itself heard** — A turn that ends in failure — a dead network, a refused key — used to end in silence. It now plays its own harsh, buzzy cue, while the success chime became the softer falling-fifth tone, so you hear which kind of ending a turn had without reading the transcript. A turn you interrupted stays silent, and turns ending at the same moment are still heard once.

- **Terminal text joins the conversation in two clicks** — Select text in a terminal, right-click, and **Attach Terminal Selection** adds it to the composer as a quoted block, appended after anything already typed. The entry only appears when something is actually selected, and your clipboard is left untouched.

### Improvements

- **The view is named for what it does** — The sidebar view now reads **CodeWhale Agent** (Chinese: "CodeWhale 智能体") instead of "Chat" — in its title and in the commands that open it — so the panel says this is an agent that does real work, not just a chat window. Where the view docks into the bottom panel it is labelled just "CodeWhale Agent" rather than VS Code's doubled "CodeWhale: CodeWhale Agent".

### Bug Fixes

- **Undo no longer reads a served route as missing** — The runtime-capability probe treated every 404 as "no such route", and an engine that grew a GET preview on the previously POST-only patch-undo route answered the probe from its handler, whose unknown-thread 404 grayed Undo with "the runtime does not support patch-undo" although the endpoint worked. A 404 carrying the engine's error envelope now counts as the route existing; only a bare 404 means missing.

## 0.9.4

Everything here is client-side and works on engine **v0.10.2**, the floor 0.9.3 already names; nothing waits on an engine build.

### Bug Fixes

- **The engine's tool notes stay out of your conversation** — Reopening a saved conversation could open with a wall of JSON in a bubble of its own, as though you had typed it: the engine's note about which deferred tools are loaded. Those notes are now recognised and kept out, while the same JSON pasted and asked about remains your message.

- **A visible line between the sidebar and the conversation** — On themes that do not define the panel border colour (CodeArts on HarmonyOS PC among them), the sidebar and the chat ran together with no boundary, and the section rules inside the sidebar vanished too. The divider is now drawn by the separator between the panes in a colour that does not depend on the theme, always visible, thickening under the pointer without moving; the settings panel had the same hole and is fixed the same way.

- **The navigation rail's dots sit on their messages again** — The dots along the conversation's right edge drifted away from the messages they mark, and clicking one landed somewhere else entirely. Dots are now placed from the layout as it settles, the lit dot names the turn you are actually reading, and a click more than a screen and a half away lands immediately and corrects itself once the scroll stops. Removing a message (undo, retry) takes its dot with it.

## 0.9.3

Everything here is client-side and works on engine **v0.10.2**, the floor 0.9.2 already names; none of it waits on an engine build.

### New Features

- **The question stays in view, however long the answer runs** — Once a turn's prompt has scrolled completely out of sight, a bar at the top of the conversation names it — with the turn's number where the transcript carries one — and clicking it takes you back to that message. It is two lines at most and laid over the transcript rather than taking a row of its own, so a prompt taller than the window cannot push the answer it asked for off the screen. A guided message mid-turn is a second question inside the same turn, so the bar reads back to the prompt that opened it.

- **Every answer says how long its turn took** — The figure sits under the reply, and while a turn runs the status bar counts it up, so a slow turn looks slow instead of silent. The session's total model time accumulates beside it. These are the engine's own turn records, which is why reopening a conversation shows the same numbers; a turn the engine cannot time shows nothing rather than a zero, and switching conversations starts the total over.

- **A background task card names the command it is running** — The card used to show only a task id and how long it was willing to wait, so there was no telling what was actually running. The command now appears on the card and on the status line above the conversation, whether the task was started in this view or was already running when you came back to it. A wait on several tasks at once still shows just their ids, since no single command would be true for that card.

### Bug Fixes

- **The config panel names the files it actually writes** — Its subtitle pointed at `settings.json`, which the engine never writes. It now names `settings.toml` and `config.toml`, the files your change really lands in.

## 0.9.2

Everything here works on engine **v0.10.2** or newer. One reading needs a Codewhale build newer than any tagged engine release: the cost and context figures move *while* a turn runs only once the engine emits a priced usage receipt, and until then they settle when the turn ends, as before.

### New Features

- **The status bar says how full the context window is** — `Context 42%` sits beside the session cost and token counts, with the exact token readings on hover. From 80% it turns emphatic — the same threshold the terminal UI uses — because a nearly full window is what decides whether the next turn still fits. A route whose window cannot be bounded shows no reading rather than a zero it cannot prove.

- **Cost and context follow a turn while it runs** — The status bar used to sit still for a whole turn and then jump at the end. It now rises with each model call. Coming back to a conversation that is still working shows what it has spent so far, rather than the settled total it had when you left.

- **Guidance you sent mid-turn says whether the model actually read it** — When a turn ended before the engine took your guidance, the words stay where you typed them and the badge reads **not delivered**, so a turn that finished early cannot look like the model was told something it never saw.

- **A reopened conversation shows its guidance again** — Saved conversations mark the prompts that went into a running turn, read from the engine's own turn records rather than guessed from position, so a compacted history no longer badges its ordinary questions.

### Bug Fixes

- **The engine's own notes stay out of your conversation** — Opening a saved conversation printed the bookkeeping the engine writes for the model: the date, workspace and permission lines above every prompt, a compaction's handoff note as an enormous message nobody had typed, and runtime notices attributed to you. Those blocks are recognised and kept out, while a message that merely quotes one stays yours.

- **Long questions reload whole, and a condensed answer no longer repeats the question** — A reopened question was cut off at 280 characters, and a turn whose answer had been condensed into a summary printed its own question back underneath as the answer.

- **Copying a reply copies it** — Copying an answer out of the conversation put the caret in the input box and copied nothing: VS Code 1.143 restores the last focused element before it replays a copy, and in this panel that element is the composer. The conversation now takes focus on a press inside it, which leaves your selection alone; buttons, links and the focusable tool blocks keep their own focus, and taking focus draws no ring.

- **A paste that carries both words and a picture keeps the words** — Copying a region of a page, a card or a document often puts a picture of it on the clipboard beside the text, and the picture won. Words now paste as text, while screenshots and images copied on their own still arrive as images.

### Upstream TUI PRs

- [Codewhale#7074](https://github.com/codewhale-hq/Codewhale/pull/7074) — **merged 2026-10-25, not yet in any engine release.** `feat(runtime): show a turn's cost and context while it runs` — the usage receipt each model call emits now names that call's own price and the prompt size the provider billed, which is what lets the cost and context chips move during a turn instead of settling at the end.

## 0.9.1

Everything here works on engine **v0.10.0** or newer. The review commands read the engine's Context Lens routes, which arrive with that release — the floor this extension already documents — and on anything older they say the routes are missing rather than reporting that you have nothing to review; `/memory show`, `search` and `get` are unaffected.

### New Features

- **The memory the model proposes is now yours to decide on** — Codewhale never writes a memory by itself: a note the model offers arrives as a **candidate** and waits for you. `/memory pending` lists what is waiting, and `/memory approve <id>`, `reject <id>` and `forget <id>` decide it — approving is what puts a note into what the model is given from then on, while declining leaves it stored and out of context. A prefix that could mean two entries is refused rather than guessed, because the wrong guess here is an approval; and no decision rewrites what a model has already been told, so each command says it applies from then on. `/memory show`, `search` and `get` keep listing what is already kept, which is why a candidate never appeared there.

## 0.9.0

Everything here works on engine **v0.10.0** or newer. The MCP panel needs the management routes that release introduced — the layer each server belongs to, the configuration revision every edit presents, and the review of the servers other tools on this machine left behind; the rest is client-side and lights up on **v0.10.1**.

### New Features

- **MCP servers are managed from the chat window** — The Activity tab has an **MCP** panel: every server the engine knows about, grouped by where it is configured (project, global, plugin), with its live connection state. Turn one on or off, connect it and see the tools it offers, remove it, or add a server from a form — the suggested ones (Hugging Face, GitHub, Chrome DevTools, Playwright, container-use) fill it in for you. **Review imports** lists the servers other tools on this machine already have, so you can approve or decline them one at a time; nothing is imported until you say so, and an imported server arrives switched off. The engine owns the config file and is its only writer: entries belonging to a project or plugin are shown but marked as managed elsewhere, and an edit made in another window is refused rather than overwritten. `/mcp` opens the panel, `/mcp list` prints the servers in the conversation, and the copy that used to send you to VS Code settings — where nothing about MCP could be edited — is gone.

### Bug Fixes

- **Diff in a session opened from the Sessions rail opens a diff again** — Clicking **Diff** there opened the file instead, as if you had pressed **Open**.

- **A change's +/− counts read the same in a saved session as in its thread** — The same edit used to report different numbers depending on where you read it.

- **A saved session shows the diffs its thread shows** — Rows whose patch could not be rebuilt showed their size with no **Diff** next to them at all. A session the engine still holds now takes those patches from the engine's own records for the calls that made them; anything left over says why on hover instead of the button quietly going missing.

- **A conversation that contains a picture opens again from the Sessions rail** — It failed with "Failed to load session" and cleared the view. The same conversation opened fine as a thread.

- **A dialog no longer closes when your press slips off it** — Holding the mouse down inside one of the pop-ups (adding an MCP server, a task draft, a Fleet run, the route-change question) and releasing it after the pointer left the panel closed the dialog and threw away whatever had been typed. A click is reported against the nearest common ancestor of where the press began and where it was released, so a press that left the panel and came up over the dimmed area — a drag that slipped past the edge, a text selection pulled past the field, a release outside the window — looked exactly like a click on the backdrop. The press is checked too now, so only a gesture that both began and ended on the backdrop dismisses.

- **A tool call reads the same while it runs as it does after a reload** — A row drawn live used the raw engine name, so an MCP call showed `mcp__github__search_code` as it ran and "github / search code" once the conversation came back from history — the same call, two names, on every kind of tool. Both paths use the same label now: a call reads "Run command" or "github / search code" throughout, and the MCP label spaces each part properly, so the tool half no longer reads `search_code` beside a spaced server name.

- **Guidance sent mid-turn carries your pictures** — While a turn is running the composer guides that turn instead of starting a new one, and an image attached to the box was left behind: the words went to the model and the picture stayed in the composer, unmentioned. A guided message now carries what is attached, exactly as a normal send does — a screenshot reaches the model as a picture — and a guidance the engine refuses hands back both the words and the picture. An image with no text at all is a complete steer too; the guide button used to stay dim over it.

## 0.8.6

Everything here works on engine **v0.10.1** except the workspace-trust banner, whose engine half is still open upstream — on an engine that predates the route the banner simply stays hidden, and the rest of this release is unaffected.

### New Features

- **An untrusted workspace says what it is skipping, and takes one click to trust** — Without project trust the engine quietly leaves out the folder's skills, commands, hooks, MCP servers and project context; a banner above the conversation now names what is being skipped and records the decision in one click, through the engine rather than by editing your config, and a grant the engine did not actually record is reported as a failure. Trust starts from your next turn — except for project MCP servers, which only connect when a session begins, so the confirmation offers a restart.

### Bug Fixes

- **A window VS Code does not trust says why, and recovers on its own** — There the engine cannot start at all, and the sidebar used to come up dead with only "failed to connect", naming neither the cause nor the way out. It now offers the action that opens VS Code's Workspace Trust editor and re-binds the panel as soon as you grant trust — once per restricted stretch, rather than a toast on every retry.

- **Tool calls stay on screen after a reload** — Reloading the window or restarting the engine rebuilt the conversation with every tool call missing, and a session that only ran commands came back empty. Both ways the engine records a finished call are read now, so a call returns with its arguments, its result, and the change cards a command's own writes hang off.

- **A workspace can start again after another workspace's engine dies** — The engine keeps a single record of which process holds it, shared by every workspace, and an engine killed outright — a window reload, a crash — leaves that record behind; a window on a *different* workspace then refused to start over it until the file was deleted by hand. The extension now clears such a record on macOS and Linux as well as Windows, and only when the process it names is provably gone — a record naming a running CodeWhale, yours or another window's, is left exactly where it is — and the startup error names the file to delete, whatever platform you are on.

### Upstream TUI PRs

- [Codewhale#6959](https://github.com/codewhale-hq/Codewhale/pull/6959) — **open, unmerged.** `feat(api): read and write a workspace's project trust over the Runtime API` — the engine half of the trust banner: a route reading a workspace's trust verdict on `/v1/workspace/status` and one recording the decision. Until an engine carries it the banner stays hidden, and everything else in this release works without it.

## 0.8.5

Everything here is client-side and works on engine **v0.10.1**; none of it waits on an engine build.

### New Features

- **The Skills panel groups by where a skill lives, filters as you type, and folds** — The panel listed your skills and the shipped ones apart, which left its most common question unanswered: is this one mine and global, or does it belong to the project I am in? It groups by scope now — **Project** (the skill's `SKILL.md` sits inside the workspace) and **Global** — with the engine's own bundled set kept as a third group of its own, so *Global* means what you installed globally rather than everything outside the project. A box above the list filters by name and description as you type, inside the panel and without asking the engine for anything. Each group folds from its heading, and the folds are remembered the way the panel's other layout choices are: a group you keep shut stays shut when the window is reopened. Client-side entirely. The engine's listing carries each skill's real path but no scope, so the panel splits on containment against the workspace the engine itself reports — the same workspace the listing was produced from; a skill with no path, or a workspace that cannot be named, is grouped as global rather than guessed into the project. Bundled wins over scope in that check, so a bundled copy sitting in the global directory is never reported as something you installed.

- **A file picked in the Explorer can be attached to the conversation** — Right-click a file in the Explorer and choose **CodeWhale: Attach to Conversation**: the chat comes into view and the file lands in the composer as an attachment, exactly as if it had been dropped there (images still get their thumbnail and their up-front validation, everything else rides the same `@path` mention). It is a command rather than a drop because VS Code never hands an in-window drag to a webview: for a drag that began in its own DOM — an Explorer row, an editor tab — pointer events are held off the webview element for the whole drag (that is what makes a file dropped *over* a webview open in an editor group), so the chat sees no `dragover`, no `drop`, and not even the drag-over highlight. Measured, not assumed: with the drop listeners installed and logging to the console, a Shift-held drag from the tree produced no event in the webview and no message in the extension host, while the same file dragged in from Finder attached normally. Only a drag that starts outside this window reaches the composer, and nothing about that has changed.

### Bug Fixes

- **A dropped file the webview cannot read says so** — Chromium can hand the webview a `File` whose bytes it will not serve — the drag's source is gone, or the OS declines the read — and that failure arrives asynchronously, on a promise the drop handler cannot see. It was reported as nothing at all, which is indistinguishable from the drop never arriving: the composer stayed empty and said nothing. It posts an error now, named *The dropped file's contents could not be read*.

- **A ticked “always allow” survives the rail redrawing under it** — Ticking the remember box on a rail card and then taking a moment before clicking **Allow** could lose the tick: the rail is rebuilt on every thread-list publish, each rebuild makes a fresh box, and the choice lived only in the DOM. It is the sweep's own repaint that made this likely, since a waiting thread now redraws the rail about every 30 seconds. The tick is kept with the card and put back on each rebuild.

- **A waiting background thread reaches the rail even when nothing is watching it** — The Threads rail showed a waiting thread once and then went quiet: later approvals and questions raised no count on the card and nothing on the toolbar's **Agent** label, and the request only appeared if you opened that thread. The background sweep that exists to find attention nothing is watching was doing its job — it fetched the summary and armed a watch — but it published nothing, on the assumption that the watch it armed would cover it. It cannot: a watch is opened at the thread's live edge, so a request that was already pending when the watch opened is history which that stream never replays. The two halves together left such a request invisible to the rail forever. A sweep that finds someone waiting now paints the rail (and, because a sweep skips the branch-line fetch, fetches those rows' session ids first so painting it does not strip the rail's fork lines); a sweep that finds nobody waiting still leaves the rail alone, so the list is not rebuilt under the pointer every 30 seconds for no reason.

- **Background attention is back on the surfaces you already read** — A thread waiting on your approval or input shows it on its own rail card (grouped under *Needs you*) and in the toolbar's **Agent** label, which names the longest-waiting thread and counts the pending items. The VS Code notification this shipped with is gone, and with it the `brotherwhale.backgroundThreadNotifications` setting — a popup is not where a queue belongs, and the two surfaces it duplicated are the ones that stay in view. They react immediately now: the watch on that thread delivers the request, and the rail is repainted from it in the same breath.

- **“Always allow” no longer leaves a turn stuck on an approval** — Ticking the remember box on an approval and allowing recorded the decision in the engine as a *session grant* for that tool and call family, but this client still mirrored the behaviour that predated it: it flipped its own copy of the thread to **Full Access**. Those two had drifted apart. Full Access means “never ask again” to anything that reads the thread, and one of those readers is the very guard that decides whether to show you an approval — so the client stopped drawing the dialog while the engine kept prompting for every call the grant did not cover, and the turn sat there with nothing to click until you reopened the thread and its pending approvals were read back from the engine. The mirror is gone: a grant is the engine's own state, it never moves the posture (the engine is explicit that a mid-turn posture change used to fail the very call it was approving), so the thread stays on **Ask** and later requests reach you again. A grant also covers less than its name suggests — the tool *and* a call family for that conversation, so a different command still asks — and the checkbox now says so (“Always allow calls like this in this conversation”) instead of promising the whole thread.

- **A background thread waiting on an approval says so now** — Under the **Ask** posture a background thread — a goal you started on a thread of its own, a task, a conversation you switched away from — could block on a tool approval with nothing to show for it: no addition to the conversation, no rail badge, and the VS Code notice left to the 30-second discovery sweep and the summary fetch behind it, so it arrived far too late or not at all. The request surfaced reliably only by opening that thread, because opening it re-reads the thread's pending approvals while the live watch was dead. A watch opened for a thread this client had not watched before asked for `since_seq=Number.MAX_SAFE_INTEGER`, as a way of saying “skip the replay, deliver live events only” — and the runtime does not work that way. It delivers `seq > since_seq`, and the cursor a stream opens with is the same one its live pump continues from, so a cursor no event can exceed leaves a connection that opens, keeps alive, and is permanently silent, with no error anywhere to notice. Such a watch is now positioned at the thread's live edge instead (`since_seq=0` with `replay_limit=0`, the runtime's own “send no tail, but put the cursor at the end”), which is what “from now on” actually means to the engine. Every path that armed one is corrected: a newly discovered background thread, a background goal's fresh thread, and any watch the client re-arms after a drop. This is a regression rather than a gap that was always there: the watch replaced an earlier periodic refresh of the thread summary, which had covered exactly these threads, and its own notification decision also moved onto a summary refresh — so the case the deleted refresh handled had nothing left behind it once the watch could not deliver. The approval, the turn completion and the goal update on such a thread now arrive as they happen, so the notice is immediate, the rail badge follows, and the finished turn is saved without waiting for a poll.

- **An approval in the conversation marks the tool call it belongs to** — The runtime names the call an approval gates as `tool_call_id` on `approval.required`; the client read `call_id`, which that payload does not carry, and fell through to the approval's own `id` — a key no map holds. The request was then attached to whichever tool call happened to be running rather than the one being gated, so on a turn with more than one call the card and the panel marked the wrong row. It now reads the correlator the runtime documents.

- **The extension can start CodeWhale on Windows again** — It looked for the engine in a handful of fixed places and then ran the bare name `codewhale.exe`. On Windows that name is usually a `.cmd` shim, which Windows will not start without a command interpreter, and a window opened before you installed CodeWhale keeps the PATH it started with — so startup failed with `spawn codewhale.exe ENOENT` while `codewhale` worked fine in a terminal. It now looks where CodeWhale actually installs on Windows, falls back to your PATH, and runs a shim the way the terminal would. macOS and Linux are unchanged: the same installs still resolve to the same binary.

- **Reloading the window no longer leaves CodeWhale unable to start** — Reloading kills the engine outright, and the record it used to hold its store survives that; the engine then refused to start over it (`opening selected Windows owner; refusing fallback`) until the file was deleted by hand. The extension now clears a record whose process is provably gone — and only such a one: a record naming a running CodeWhale, yours or another window's, is left alone.

## 0.8.4

Everything here is client-side except where an entry says otherwise — the engine halves, and which engine release carries them, are listed under **Upstream TUI PRs** at the end of this section.

### New Features

- **Anonymous usage counting, with a switch to turn it off** — The engine can count how CodeWhale is used: your version, OS and CPU family, session length, and totals of turns, tool calls and approvals. Never your conversations, code, prompts or files, and only under a random ID kept on this machine and shared with your terminal sessions. It is on by default; set `brotherwhale.telemetry` to false to turn it off, which applies from the next engine start (**CodeWhale: Restart Engine** applies it now). The counting belongs to the engine, so what is collected follows its published contract rather than anything this GUI decides — and nothing interrupts you at startup to say so.

- **Skills got a place in the panel, and `/skill` can finally run one** — The Activity tab has a **Skills** section now: your skills and the shipped ones listed apart, a switch beside each, a box to install one from GitHub, and update / remove / trust / audit for the skills you own. And activating a skill works the way the terminal does — `/skill <name>` arms it for the *next* message, so the skill's instructions travel with that one message while the message on screen stays the one you typed; `/skill <name> <task>` sends the task straight away. A chip above the input shows what is armed and takes it back on click. This one is not client-only: the panel reads a skill's instructions over a runtime route that ships with the engine's skill lifecycle, and an engine without it says so instead of offering an activation that would fail.

### Bug Fixes

- **A sidebar the width of another window no longer pushes the conversation out of sight** — The panel's width is remembered, and that record is shared by every project, so a panel you sized in a wide window came back in a narrower one at its full width: it took the whole row, left the conversation zero pixels wide, and put the drag handle on the far edge. The panel is bounded by the room it is in now — it keeps the width you chose while there is space for it, is pushed back as the view narrows (the sidebar edge or the window, immediately, without reopening it), and always leaves the conversation a column of its own. With the panel open on a modest view the toolbar's controls past the edge — mode, permission, the agent chip — used to be laid out beyond the viewport, unseen and unclickable, and the row wraps instead of clipping there now; the width a drag was stopped at is also what gets remembered, rather than the wider one the drag kept asking for.

- **Folded Activity sections no longer draw their titles on top of each other** — Fold Work, Changes, Fleet, Tasks and Agents away and open the **Skills** list, and those five headers were squeezed into a few pixels each — their titles stacked over one another into an unreadable smear. A folded section's floor was zero, so the shared column could shrink it below its own header; the floor is the header now, and when even the headers no longer fit the tab scrolls, which is what it already said it would do.

- **The skills list stopped pointing at a command that did nothing** — Listing skills told you to run `/skills <name>` for the detail of a built-in, but the command took no arguments and answered with the same list again, so the one hint on screen led back to where you already were. `/skills <name>` now shows that skill's own detail — what it is, whether it is on, how it can be invoked, any aliases, and where it lives — and `/skills <prefix>` narrows the list.

### Known limitation

- **This extension can run only one instance at a time** — The engine's runtime ownership model, new in v0.10.1, allows one driving client per machine: a second VS Code window running this extension, or the extension alongside another CodeWhale client on the same machine, is refused instead of starting its own engine. The upstream fix — one control endpoint per runtime store, one driver per workspace so two engines never write one working tree — is [Codewhale#6924](https://github.com/codewhale-hq/Codewhale/pull/6924), still open; until an engine carries it, keep to one window, and one CodeWhale client on the machine at a time.

### Upstream TUI PRs

- [Codewhale#6869](https://github.com/codewhale-hq/Codewhale/pull/6869) — **merged 2026-10-06, released in engine v0.10.1.** `feat(runtime-api): serve a skill's body so a client can activate it` — the engine half of the Skills panel's activation and detail view. On engine v0.10.0 the panel dims those two with the reason, while listing, toggling and the install / update / remove / trust / audit actions keep working there.

- [5166473](https://github.com/codewhale-hq/Codewhale/commit/5166473369fbe548cd5b518ed1e697ce9d4b706a) — **in `main`, not yet in any tagged engine release.** `feat(telemetry): let an embedder declare the server's surface` — the engine half of the switch's companion: until an engine carries it, sessions this extension starts are counted as an anonymous `serve` instead of naming the client they belong to, while the off-switch itself works on any engine.

- [Codewhale#6924](https://github.com/codewhale-hq/Codewhale/pull/6924) — **open, unmerged.** `feat(runtime): one control endpoint per runtime store, one driver per workspace` — lifts the one-instance limit described under Known limitation above. Each runtime store derives its own control endpoint and each workspace admits one driver at a time, so one machine's CodeWhale clients — web, desktop, TUI and this extension — work side by side without two engines writing the same working tree.

## 0.8.3

Everything below is client-side and lights up on engine **v0.10.0** the moment you install it — except where an entry names its engine half: moving an open conversation to another provider needs a Codewhale build newer than any tagged engine release, and a command's row in the Changes panel keeps only its paths until an engine carries the new call-change route. Both are listed with their status under **Upstream TUI PRs** at the end of this section.

### New Features

- **The Changes panel now lists what a command changed** — A turn that edited its files by running something — a script, a `sed`, a build step — left the Changes panel with nothing to show for the work: the engine records a command's writes as a command execution, not as a file change, so a turn whose edits were all scripted read as a turn that changed nothing, and the panel answered with a sentence about what it could not see. A command's own writes now draw rows like any other change — New, Modified or Deleted, their own +/- counts, with Diff, Open and Revert on the card — while the conversation runs and again when you reopen it. The card carries a small mark that the record came from a command, because that record is a window of time rather than a cause: anything else writing the same workspace while the call ran is inside the difference, and a path the snapshots do not track — `node_modules/`, a `.gitignore` hit, a binary — cannot appear at all. The sentence the panel used to say about its own scope is gone with the limit it described.

- **The provider you switch to can now take the conversation with it** — Switching provider used to move only what the *next* conversation would start on: the one on screen stayed where it was created, and the only way to change that was to start a new conversation, giving up the history you were in the middle of. The runtime can move a conversation onto another route now, and with a conversation open the picker means that conversation — the chip already described its route rather than the picker's, and the choice now lands there too. It asks first, inside the panel: the move keeps the history but gives up the prefix that provider has cached of this conversation, so the next message goes to the new route whole — more expensive, and slower to start. Declining changes nothing at all, neither the conversation nor what new ones start on. With no conversation open, the picker still means what new conversations start on, which is all it can mean there. The same question guards `/model` on an open conversation — a provider caches each model's prefix separately, so switching the model re-sends the conversation just as changing the route does — and it is skipped when there is nothing to spend: no conversation open, or the model it already runs on. On an engine without the route, nothing is moved and the panel says so, rather than reporting a switch that did not happen. The engine half is `a05a1c734` (`feat(runtime): switch a thread's provider, or override it for one turn`) in Codewhale `main`: no tagged engine release in this checkout carries it yet, while the panel's own dev build does.

### Bug Fixes

- **A long turn no longer makes the panel look finished** — While the agent was doing something that takes a while — a build, a test run, a command that runs for minutes — the send button went back to a plain **Send** and the **Guide this turn** button left with it, so a conversation the agent was still answering read as ended; typing into the box brought the guide button back, which is how this was noticed. The panel was holding the turn against a five-minute clock rather than against the turn itself, so every turn that outlived five minutes gave up on its own. It goes by silence now instead of duration — a turn that keeps reporting stays marked as running however long it takes — and when a turn really has said nothing for five minutes the panel no longer decides for itself: it asks the engine whether that turn is still running, and keeps it when the answer is yes. The composer is handed back only when the engine says the turn is over, or when the engine cannot be reached to say anything at all.

- **Every DeepSeek model is selectable on the DeepSeek route again** — Picking `deepseek-v4-pro` (or `deepseek-v4-flash`, or `deepseek-reasoner`) answered “it belongs to concentrate”, leaving `deepseek-flash` as the only DeepSeek model the list would take. The panel treated *any* other provider's default model of the same name as proof the id belonged elsewhere, and the gateways that front DeepSeek ship the very same bare ids as their defaults — Concentrate's is `deepseek-v4-pro` — so the official route's own catalog was blocked by routes you had never configured. A route you cannot select no longer counts, and a model the route you are on is known to serve is never called foreign.

### Upstream TUI PRs

- [Codewhale#6817](https://github.com/Hmbown/Codewhale/pull/6817) — **open, unmerged.** `feat(runtime-api): read what one tool call changed, from the snapshots around it` — the engine half of "the Changes panel now lists what a command changed". The rows themselves come from what the engine already records, so a command's paths appear on any engine; the change kind, the line counts, the patch and the revert target that make a command's row an ordinary row need this route. Until an engine carries it, a command's row stops at the paths.

- [a05a1c734](https://github.com/Hmbown/Codewhale/commit/a05a1c73493975941e8f24ce01f81fc26353447b) — **in `main`, not yet in any tagged engine release.** `feat(runtime): switch a thread's provider, or override it for one turn` — the engine half of "the provider you switch to can now take the conversation with it", pushed to `main` directly rather than through a PR. On an engine without it nothing is moved and the panel says so.

## 0.8.2

Client-side only; verified against engine **v0.10.0**.

### Improvements

- **A long conversation no longer makes the panel sluggish to resize** — Dragging the edge of the conversation panel re-laid-out every message the conversation held — thousands of rows, each carrying rendered markdown and tool output — so the edge trailed behind the cursor while a short one dragged smoothly. Messages outside the viewport now skip that work, and a jump from the message rail still lands exactly on its row.

### Bug Fixes

- **A turn that failed now says why, instead of just stopping** — When the model service refused a request — the quota was spent, the key was rejected, the network was down — the answer's bubble simply ended and the transcript said nothing more, so a conversation that had been cut off looked exactly like a model with nothing to say. The engine records the reason on the turn and as its own error record, and the panel now reports it: live, as an error line under the answer, and after reopening the conversation, as the same line in the same place. A turn you stopped yourself still ends quietly.

## 0.8.1

Client-side only; verified against engine **v0.10.0**.

### Bug Fixes

- **The input box remembers what you sent, even after a restart** — Pressing ↑ to bring back an earlier prompt only worked within one session: restart the window (or reload the panel) and the list was empty, so a prompt you had spent time writing had to be retyped from memory. What you send is now kept per workspace on disk and handed back when the panel comes up, so ↑/↓ walk the same entries as before. Each workspace keeps its own list, it holds the same 200 entries as before, and slash commands are kept too.

- **The chime only rings when something has finished** — It could also be heard while nothing had: the cue was looked up relative to the directory the host process happened to run in, so running this extension's own tests played it, several times per run, on whoever ran them. The cue now comes only from the extension's own bundled file, by absolute path, and only if that file is really there — any other path is silence.

- **The sidebar comes back the way you left it** — Keeping the sidebar open lasted only until the window was reloaded: the next launch showed it shut again, and closing it was forgotten the same way, so a sidebar you actually work with had to be reopened every time. Whether it is open is now written down beside the width — the same way the Activity sections you hide are — and restored before the panel first paints, so a sidebar left open is never shown shut first. The 📋 toggle, the ✕ and `Esc` all record the choice; a window that has never made one keeps the old default and opens shut.

- **A section you folded stays folded** — Folding Work, Changes, Fleet, Tasks or Agents away lasted only until the next window too: every one of them came back open, so a tab you had arranged yourself had to be arranged again each time. Each section's fold is now remembered the same way the sections you hide are kept, in its own choice so the two cannot overwrite each other, and it is applied before the tab first paints — a section folded shut is never drawn open on the way to being folded.

## 0.8.0

Everything below is client-side, and all of it lights up on engine **v0.10.0** the moment you install it — except the **Branch** row, which calls an engine route v0.10.0 does not have, so on v0.10.0 no Branch row is drawn at all. Verified end to end against an engine built from the branch that adds the route (Codewhale `main` at `8a835d7c4`). The upstream PRs behind these features are listed with their status under **Upstream TUI PRs** at the end of this section.

### New Features

- **A finished turn is now something you can hear** — Working in another window made the end of a turn easy to miss: nothing said so, and the answer was simply waiting whenever you looked back. A short chime now rings when a turn finishes — for the conversation you are reading, and for a thread still running in the background, which is the case you are most likely away for. A turn that failed or was interrupted stays silent, and turns finishing at the same moment are heard once rather than as a rattle. It is on by default; `brotherwhale.completionSound` turns it off.

- **A branch now says which conversation it came from** — Branching left two conversations carrying the same title with nothing to say which was cut from which: both take their title from the same first message, and the branch is newer, so it was listed first. In the **Sessions** rail a branch is now drawn nested under its source, indented and joined to it by a guide line, with a ↳ in front of its title and a **Fork** chip whose tooltip names the source and how much it held at the cut. A branch of a branch nests one level deeper, and a family sorts where its newest member sorts, so the two rows move together. The **Threads** rail cannot nest the same way — it groups threads by what they are doing, and a branch often sits in a different group from its source — so a branch says it inline instead: "Branched from …" directly under the title, naming the source thread when it is on the rail. Either way, a branch whose source is not in the list keeps its place and says so, rather than reading as an unrelated conversation.

- **The Changes panel now says what it cannot list** — Its rows come from the engine's file-change records, and only the file tools produce those: a file written by a shell command is recorded as a command execution, so a turn whose edits all came from a script read as a turn that changed nothing — the panel showed nothing for it, with no hint that anything had happened. A turn that ran shell commands is now listed with a line saying how many, and the panel itself says once, above the list, that it reports only the changes the file tools made. That holds whether the conversation is running or was opened from the Sessions rail. (Editing files with the file tools is still what makes a change reviewable row by row, with diff, locate and revert.)

- **Undo and Retry now say they are working** — Both used to go quiet for the few seconds they take: the click was answered by a still screen, with no sign that anything was happening. The status bar now carries the activity dot a running turn gets, the conversation's own buttons and the composer's send hold for the duration with the reason on hover, and everything is released on success or failure. Asking for one while another is still running says so rather than starting a second.

- **A saved session can be opened as a live conversation** — Browsing an old conversation from the Sessions rail used to be read-only: the turns could be read, but nothing could be done with them, and a branch needs turns. The toolbar now offers **Continue** in exactly that view — it opens the session as a live conversation without sending anything — after which every finished turn offers Branch. Same action the Undo and Retry buttons were already performing silently on a viewed session, now available on purpose.

- **Branch a conversation from any of its answers** — Every answer in a live conversation now ends with a small **Branch** row. Click it and a new conversation opens holding that turn and everything before it, while the turns after it stay where they were, in a conversation left exactly as it was: what you had asked next is already in the input box, ready to edit or replace. Branching at the newest answer keeps the whole conversation, so you can carry on in a copy. No files are rolled back — both conversations work in the same workspace. Creating a branch takes a moment, so the click is answered where it happened: the row says it is working, the status bar keeps the same activity dot a running turn gets, and the composer holds its send until the branch lands — you can keep typing, and your text is still there (and sendable) the instant it does. Undo, Retry, New Thread and Compact hold for the same few seconds, because they act on the conversation that is being replaced; a second click cannot start a second branch. This needs an engine that has `POST /v1/threads/{id}/fork-at-turn` (a Codewhale build newer than v0.10.0); on an older engine the row is not offered at all, because the only fork those engines can do is of the last turn — which would cut somewhere other than the turn you clicked.
- **The Activity tab now shows only the sections you want** — Work, Changes, Fleet, Tasks and Agents used to take their slots whether or not you ever looked at them. A ⚙ beside the Activity hint opens a checklist of all five: untick one and it leaves the tab, tick it back and it returns, and the choice is still in place the next time you open the panel. Hiding is not the same as folding — a folded section keeps the header you click to reopen it, a hidden one leaves nothing behind — which is why that checklist always lists every section, hidden ones included, and stays where it is even when nothing else is left showing.
- **The Activity sections now share the height the panel has** — Work, Changes, Fleet, Tasks and Agents each used to stop at a fixed height, so folding one left everything it freed sitting empty at the bottom of the tab while a long list stayed in a small box. The open sections now share whatever the tab has: fold one and the others grow as it closes, hide one and they take the space at once, and a section with more to show gets more of it — a long Changes list ends up taller than a short Work panel. Each keeps its header and at least a couple of rows and scrolls the rest, and when even that will not fit, the tab itself scrolls rather than squeezing a section away.

### Improvements

- **The message rail now says which turn each dot is** — Hovering a dot on the rail gave you the first line of the message and nothing else, so a dot could only be matched to a turn by reading it. The tooltip now opens with the turn number — "Turn 3 · …" — and it is the same number the Changes panel heads its sections with, so a dot and a section can be read against each other instead of counted out.

### Bug Fixes

- **A new session no longer keeps the previous conversation's rail** — Starting a new session cleared the conversation but not the dots beside it: the rail was refreshed only when a message was drawn, and an emptied conversation draws none, so the old dots stayed on screen pointing at messages that were gone. The rail is now taken down with the transcript it mirrors, whether that is a new session or a switch to a conversation with no turns — and redrawing it no longer loses the one dot that was lit, which used to go out every time a message arrived and only come back once you scrolled.

### Upstream TUI PRs

- [Codewhale#6580](https://github.com/Hmbown/Codewhale/pull/6580) — **merged 2026-09-26, not yet in any engine release.** `feat(runtime-api): fork a thread at a named turn` — the engine half of "Branch a conversation from any of its answers". The Branch row is capability-gated on this route: against engine v0.10.0 the row is not drawn at all, and it appears the moment an engine carrying this is installed. Naming the turn keeps it and everything before it, and the receipt carries the first dropped turn's prompt — the text the composer hands back to you.

- [Codewhale#6664](https://github.com/Hmbown/Codewhale/pull/6664) — **open, unmerged.** `fix(tui): a fork continues when a turn lost its tool call` — found while using the Branch rows this release adds. A fork cut from a conversation holding a tool call that never produced a result — a failed tool, or a process that died mid-call — could fail its first message with `400 No tool output found for tool call …`, and a retry refuse to identify the history boundary. Until an engine carries the fix, a branch of such a conversation may refuse to continue; branching a conversation whose tool calls all completed is unaffected.

- [Codewhale#6646](https://github.com/Hmbown/Codewhale/pull/6646) — **open, unmerged.** `perf(tui): stop walking the whole item store to list or open a thread` — the engine half of the rails staying quick on a large store. Listing threads and opening one used to read every item file in the store — measured on a 140-thread store, opening took 1.3s warm / 6.7s cold and a page of the list 1.27s, costs the rails pay on every refresh and every click — and the fix bounds both reads to what the client asked for. Nothing here is blocked on it; until an engine carries it, a large store is simply slower engine-side than it needs to be.

## 0.7.5

Client-side only; verified against engine **v0.10.0**.

### New Features

- **A compaction now says what it did, right there in the conversation** — Pressing Compact used to answer with a bare "Context compacted" the instant the engine accepted the request, before a single message had moved, and the transcript stayed silent about the whole thing. Now both ends of the pass show up exactly where you are reading: a note when it starts, then the engine's own result — the messages and tokens before and after, and how much of the last round it kept. Tucked beneath that result is the handoff summary the engine just committed, folded away so you can read it without burying the chat it describes, and still there after a reload. The click is answered honestly at the edges too: with no conversation open, or with a turn already running, it tells you so instead of going quiet or handing back a raw engine error. A compaction also stops disturbing the last answer — its token usage is no longer stamped onto that answer, and in Plan mode it is no longer offered as a plan to approve. Because the pass has nothing to stream, the status bar quietly carries the same activity dot a running turn does, and the composer keeps offering Send the whole time.

- **The Changes panel now keeps the whole session, grouped by turn** — The panel used to hold only the turn in flight: send a message and its list was wiped, so everything the session had changed before that vanished from view. Now it keeps the whole story and tells it one section per turn — "Turn 3" with the prompt that started it, that turn's own change count and line delta, and the changes themselves — all beneath the session-wide summary. Click a section and it folds away, staying folded as the rest of the panel re-renders. Every change keeps its place in its file's history, so Diff, Locate and Revert still act on the very change you clicked, and switching to a thread or session with no changes clears the panel instead of leaving the previous one's rows behind.

### Improvements

- **Every release is now something you can check against what was built** — Tagged releases attach the VSIX and its SHA-256 checksums to a GitHub Release, right beside the changelog section for that version.
- **A lighter download** — The packaged extension no longer ships the Chinese README or the ESLint config, trimming about 19 KB off the VSIX.

### Bug Fixes

- **Undo and the Changes panel's per-file Revert roll back files again** — A conversation this client saved was bound to a session document that owned none of its workspace snapshots, so an undo forked the conversation and left every edited file on disk, while a per-file Revert answered `409` for a snapshot that did exist — a broken promise, in the one place you go to take a change back. The fix lives in the engine rather than the client ([Codewhale#6483](https://github.com/Hmbown/Codewhale/pull/6483), still open — see below), so the rollback starts landing once an engine carrying it is installed; the client half is already in place.

### Upstream TUI PRs

- [Codewhale#6483](https://github.com/Hmbown/Codewhale/pull/6483) — **open, unmerged.** `fix(tui): let undo roll back files for the turn it is undoing`. A welcome fix for this client's **Undo** and the Changes panel's per-file **Revert**, landed upstream in the engine rather than here: against engine v0.10.0, both leave the changed files on disk, and the Revert answers `409` for a snapshot that does exist. The client side is already in place; the rollback starts landing the moment an engine carrying this is installed.

## 0.7.4

Client-side only; verified against engine **v0.10.0**.

### Bug Fixes

- **A new conversation keeps the provider you picked, not whichever model another provider last set** — The model a new thread started with came from the single global `brotherwhale.defaultModel`, while the thread's provider was left to whatever route the runtime happened to be on. Those are two answers to one question, and nothing compared them. Choosing a model under the DeepSeek route therefore set the model for every route: on the Zhipu (`bigmodel-cn`) route the next conversation was pinned to `deepseek-flash`, and Zhipu answered `400 模型不存在` on the first message. The same pairing failed the legacy DeepSeek Anthropic route before a token was spent — its route check reported a missing key the user *had* configured, in another table. `POST /v1/threads` now carries the pair the picker is on (`model_provider` plus the exact `model_provider_id`) together with the model, so a thread can no longer be created on one route with another route's model, and a thread being rebuilt after its store was cleared comes back on the route it was running on rather than the picker's. Tasks and goal threads are created the same way. A runtime older than `model_provider_id` on the catalog is unaffected: nothing is claimed about a route it does not publish.

- **The model picker remembers one model per provider route** — `brotherwhale.defaultModel` is one value for every provider, so `/model deepseek-flash` on one route moved what the *next* provider's new conversations started from, and switching provider did not move it at all: the picker chip showed the model the runtime had just resolved (`glm-5.3`) while the conversation about to be created used the other value — the disagreement was silent until the provider refused. Each route now remembers its own model under `brotherwhale.modelByProvider` (keyed by the route's exact id, so the two DeepSeek routes never share a slot). `/model` and the provider picker write there; a route with nothing remembered falls back to the model its own runtime catalog publishes, and only then to `defaultModel`. The chip, the model list and the conversation about to be created all read that one value.

- **The two DeepSeek routes in the provider picker are told apart, and routes that cannot run are not offered** — The Runtime publishes the DeepSeek API twice: the vendor route (`deepseek`) and the legacy Anthropic dialect route (`deepseek-anthropic`). Both were labelled "DeepSeek", both answered the same model catalog, and only one of them held the user's key — so "DeepSeek" could be selected twice with different results, and the failure only appeared on the first message of the next conversation. Each row now appends its route id when another row shares its display name (`DeepSeek (deepseek)` / `DeepSeek (deepseek-anthropic)`), and carries its credential state: a route with no key is left out of the picker entirely, the route that is already active stays listed and says `no key configured`, and one that only needs a login is offered with `needs login`. The same rules drive the config panel's Provider select. A runtime that does not publish credential states shows every row as before.

- **A viewed session's route and model reach the toolbar** — Opening a saved session to look at it (before anything resumes it) showed the session's model on the chip and the *picker's* provider beside it: the provider was never published for that state, so the toolbar named one route while the conversation on screen would run on its own the moment a message resumed it. The session's route and model now travel with it, leaving with it too (resume, delete, 新建会话).

- **The picker says what the switch does and does not reach** — A conversation keeps the provider it was created on: an engine decision, for prefix-cache economics (`provider_identity_for_thread` resolves the thread's own route, neither `PATCH /v1/threads` nor `POST .../turns` carries a provider, and `resume-thread` says a caller that needs a different route is creating a conversation, not resuming one). The toolbar said otherwise. After switching to DeepSeek the chip read *DeepSeek* and the model menu listed DeepSeek's models, while the next message still went to the Zhipu route — and picking `deepseek-flash` from that menu wrote it onto a thread pinned to `bigmodel-cn`, so the provider answered `400 模型不存在`; read from the outside, "DeepSeek also fails". The chip, the model menu and the model request now all describe the route the open conversation runs on (the picker's route only when there is no conversation), the chip says `· this conversation` while the two differ, and a switch with such a conversation open offers the one action that does move it — a new conversation — instead of letting the next message land somewhere the user did not choose. Nothing in the client tries to re-route an open conversation; that stays the engine's decision.

- **`/model` refuses a model that belongs to another provider route** — The model menu is scoped to the route on screen now, but `/model <id>` can still name any id at all, and an id another route is known to use is the pair a provider answers `400 模型不存在` for. That id is refused with the route it belongs to; an id the route merely does not list is left to the provider, because the engine accepts a name-shaped id for a route whose catalog is not exhaustive and a client stricter than its engine would reject models that work. The check reads only the catalog the client already holds, so `/model` never waits on the network to answer.

## 0.7.3

Everything below is client-side and verified against engine **v0.10.0**, the
current engine release. Two behaviours are only half the story on their own: the
client half ships here, the engine half is newer than v0.10.0 and is in no
published engine yet. Each is marked inline, and both are listed with their
status under **Upstream TUI PRs** at the end of this section.

### New Features

- **The Changes panel says how many files, and every row can jump back to the card it came from** — The header named only how many change records the panel held, which is not the number a reader asking "what did this turn touch" is after: a file edited three times is three rows, so `(7)` could mean seven files or one. The header now gives both readings — `(7 change(s) · 3 file(s))` — counting distinct files the way the extension does, after normalising separators, so a path the runtime spelled with backslashes is not counted twice. Each row also gains a **Locate** action. The change a row summarises was made by a tool call, and that call's card in the conversation is where the context is; the button scrolls the stream to that card and flashes it. Row and card are matched on the identity the change already carries — the engine's call id when the runtime published one, otherwise the file path plus the change's position in that file's history — so one file changing several times cannot send you to the wrong change, the newest card wins when an older recording left two turns sharing a path and index, and a miss scrolls nowhere rather than somewhere wrong. The lookup is a scroll inside the webview, not a round trip through the extension.

### Bug Fixes

- **The composer's steering has a button of its own, instead of living behind the Stop button's face** — While a turn streams, the box says "Steer the running turn..." and Enter guides it — but the only control in the composer was the red **Stop** button, so the one thing a mouse user could click was the one action that ends the turn they were trying to guide: the placeholder advertised one action and the button performed its opposite. Typing is a second action now, so it gets a second control: a **guide** button beside Stop, revealed only while a turn that can take guidance is running, dimmed while the box is empty (its tooltip says what it is waiting for), and wired to exactly the path Enter takes, so the button and the key cannot drift apart. Stop keeps stopping and no longer clears the box — it is not the sender any more — and a steer the engine refuses hands the text back to the box (the TUI restores a steer it never took, "so nothing is lost"; a refused send already recovers this way). On an engine without steering, the composer is unchanged: Stop alone. The box also stops promising what it cannot do there — typing goes nowhere on such an engine, and it now says so instead of falling back to "Type a message...".

- **A thread loaded while its turn is still running can be steered again** — Switching back to a thread with a turn in flight, opening one from the rail, or resuming a session into a thread that is already busy all adopt that turn, and the composer did not know it: the history rebuild ends the streaming state (it replaces the whole conversation), and the streaming placeholder the host posts *before* that draw was the only thing that armed it — only `addMessage` for a streaming message does. So plain text typed at a running turn started a new one instead of steering it, the engine refused it (`Thread already has an active turn`), the recovery adopted the turn again without arming anything, and the loop repeated: mid-turn steering was unreachable for exactly the turns a user had just come back to, and once a delta arrived the button read **Stop** while the click sent the prompt. The rebuild now reads the transcript it just drew — a trailing streaming assistant bubble *is* a turn the engine is still running — so the streaming state and the Stop button come back with it. The send/stop button follows that same state rather than the status line's last message, so `ready` and `settingsUpdated`, which arrive right after a load and only describe the model, can no longer hand a live turn's composer back to Send, and a turn's own error clears the state before it repaints the status line. An adopted turn arms the state itself, deadline included, so the first prompt after a refused send steers instead of being refused again — and a turn whose engine went silent still releases the composer rather than holding it as Stop forever.

- **Every row of the provider list can be reached** — The provider menu holds 52 rows and had no height bound and no scroll (it was `overflow: hidden`, absolutely positioned inside the bar), so it laid out ~1300px of rows inside a panel around 600px tall: the rows at the far end could not be seen or scrolled to. That is where a user-defined `[providers.<name>]` route is listed, so a route configured in the TUI looked like it was missing from the GUI entirely. The menus are now bounded (`min(45vh, 420px)`) and scroll — measured in a browser against the real stylesheet, the last row went from `bottom: 1323px` in a 613px viewport with no scrollbar to reachable at the end of the scroll.

- **The config panel's Provider picker switches, and its Base URL then describes the route that is active** — Changing the Provider select only fetched a *preview* model list, and the panel's Base URL went on showing the previous route's endpoint: the value it offered to preview was a `default_base_url` the Runtime has never published (its catalog is a non-secret projection and deliberately carries no endpoints), so the field was never updated at all. The select now applies the switch — the same call the toolbar picker makes, named custom routes included — and the form is re-read from the engine, so the Base URL and the model belong to the route that is actually running. A user-defined `[providers.<name>]` route keeps its endpoint in the table it is named by and cannot be written through this key, so that input is disabled and names the table instead of offering an edit that cannot land.

- **A provider you configured in the TUI appears in the picker and can be selected** — A user-defined `[providers.<name>]` route is reported by the Runtime as the generic `custom` kind plus its own name in `model_provider_id`, and every surface here matched a route on the id alone: the picker could not mark which of two such routes was selected, the chip fell back to *Custom (OpenAI-compatible)*, and the model list asked for the generic kind without the exact id, so the route's own catalog never loaded. Each row now carries both ids, the switch and the model request send both, the chip and the selected mark resolve from the same pair, and an answer for a sibling route can no longer repaint the list of the one you selected. `/provider <name>` and `/models` accept the route's own name, and the config panel's **Provider** select offers that name and writes it to the `provider` key. (The Runtime must publish the route for any of this to matter: a user-defined `[providers.<name>]` route is absent from `GET /v1/providers` on engine v0.10.0, and the fix that lists it — [Codewhale#6404](https://github.com/Hmbown/Codewhale/pull/6404) — is merged but unreleased, so until an engine carrying it is installed the picker behaves as before. An engine that predates `model_provider_id` on the catalog also keeps working as before.)

- **A threadless `/mode`, `/auto` or `/trust` re-marks the defaults it just moved** — Those commands write `brotherwhale.defaultMode` / `defaultPermissionPosture` when the view has no conversation yet, but only the toolbar chips were told: the dropdown's *New threads* group is marked against the defaults copy the webview was last sent, so it went on ticking the value that no longer held until the panel was reloaded. The three writers now push the same `scopedDefaults` message the dropdown's own group does. A thread-scoped change still pushes nothing, because nothing in the default scope moved. The group's mark now also resolves a legacy `defaultMode: "yolo"` the way the chips and thread creation do (Act + Full Access), so a stale posture setting can no longer make the mark name a posture the next session will not start under — the chips, the mark, and the thread a new session creates are one resolution (`startupPosture` in `utils/modes.ts`).

- **A `brotherwhale.*` setting changed outside the panel reaches the toolbar** — Nothing subscribed to `workspace.onDidChangeConfiguration`, so a default changed in the VS Code settings editor, in another window, or in the config panel left the chips and the *New threads* marks describing the value from before it — and the next session would start under a mode and permission the toolbar never showed. The extension now re-announces both scopes when a `brotherwhale.*` setting changes: the active thread keeps its own mode and posture, and a view with no thread shows the defaults it will start with.

- **A task runs on the same new-session defaults as a chat thread** — A task runs on a runtime thread of its own, but `POST /v1/tasks` carried `mode` and the legacy `auto_approve` bit and no permission posture, so a task created under Auto-Review or Full Access ran on whatever the runtime happens to default to. The engine's task request now carries `permission_posture` — stored on the task record, handed to the thread the task runs on, and compared on admission replay — and both task entry points send it from the startup-default scope. A legacy `defaultMode: "yolo"` is normalized to Act + Full Access on the way out instead of sending an alias the runtime rejects.

- **A conversation keeps the session it saves to, instead of collecting one per visit** — The extension remembered which saved session a conversation writes to only in memory, and only on the two paths that set it explicitly: resuming a saved session, and `/save`. Opening a thread from the rail, coming back after a window reload, or parking a busy thread left the next auto-save with no session id — which is a request to create one — so a single conversation accumulated a session document per visit while the one it had been writing to was left behind with nothing referencing it. A measured store held 122 sessions for 64 bound threads, 58 of them unreferenced, and one conversation was spread over eight documents whose transcripts ran 390 → 438 → … → 753 messages; the Sessions list showed every one of them as an equal row, with nothing marking which was the live conversation. The binding is the runtime's and `GET /v1/threads/{id}` has always returned it — the client's type dropped it. Every path that opens a thread now reads it off the record, and every path that creates one drops it, so a new or rebuilt thread cannot save a transcript that never came from the document it still names. Two cases where trusting that binding would overwrite a document belonging to another thread are handled the same way, because saving *replaces* the stored transcript: an undo or retry fork inherits the source's session id on a runtime that predates the fork-owns-its-document fix, so it now drops that inheritance rather than writing its shorter history over the thread it came from — which would have left that thread unable to load at all — and a parked fork no longer re-derives a binding it deliberately dropped. Resuming a session that is already open, meanwhile, hands back the thread that holds it (`200`, not `201`): that thread's title is the user's, so the resume path only names a thread it actually created. (The session-id adoption takes effect against the runtime as it ships today; for a fork to *keep* a document rather than mint one on its first save, the runtime fix that gives a fork its own — TUI #6406 — has to be installed. That PR is open and unmerged, and is in no published engine.)

### Upstream TUI PRs

Status as of 2026-09-23, for the two behaviours above whose engine half is newer
than engine v0.10.0.

- [Codewhale#6404](https://github.com/Hmbown/Codewhale/pull/6404) — **merged 2026-09-23, not yet in any engine release.** `fix(api): expose user-defined [providers.<name>] routes to native clients`. The engine half of "A provider you configured in the TUI appears in the picker and can be selected". On engine v0.10.0 a `[providers.<name>]` route configured in the TUI is still absent from `GET /v1/providers`, so the picker cannot list or select it; the client side is in place and starts working the moment an engine carrying this is installed.

- [Codewhale#6406](https://github.com/Hmbown/Codewhale/pull/6406) — **open, unmerged.** `fix(tui): stop resume and fork from duplicating threads and sessions`. The engine half of the fork case in "A conversation keeps the session it saves to": without it, a fork mints a session document of its own on its first save rather than keeping the one it was bound to. The rest of that fix — the binding read off `GET /v1/threads/{id}`, and dropping an inherited binding rather than overwriting another thread's document — works against engine v0.10.0 as it ships.

## 0.7.2

### New Features

- **A waiting thread can be answered where you already are** — The toolbar's Agent chip read "Agent · 1" and opened the thread that was waiting, which took you out of the conversation you were in and landed you on a thread showing nothing to answer: the approval had been raised before this view subscribed, so the stream never repeated it, and the rail said "needs you" while the thread it opened looked idle. The chip now says what it counts (**1 waiting** — an approval and a question are both work), names the thread a click expands, and opens it in the panel's Threads tab instead of switching away. The card is where the request is answered, it survives a rail refresh, and an answered row does not come back on the next one; going to the thread is still one click from the card itself. Opening or switching to a waiting thread shows its approval too, so the rail and the thread agree on what is pending, the 📋 button is named for what the panel holds now, and viewing a saved session no longer hides the thread waiting on you.

- **Sub-agent cards say when each run happened** — A card reported a status, a role, a step count and a token total, but never a date: "Running tool, 12 steps" looked the same whether the agent had started a minute ago or had been sitting there since the morning, and a run left going overnight looked like it had just begun. Each card now carries a run-time line under its steps line — `Started 2026-09-19 14:32:05` plus either `Elapsed 8h49m` while it runs or `Duration 3m12s` once it settles — and an agent that has not started yet (queued, or waiting on your input) shows when it was created instead. The date is the point, not decoration: the Agents panel is built from persisted run records, so a card is often read on a later day than the one it started on. A record carrying no timestamps renders no line rather than a bare label, and the elapsed reading is a snapshot taken at render, refreshed on the next agent event — not a per-second ticker.

- **Approving a plan takes whatever you typed with it, and the button says so** — The plan-approve action already took the composer's contents as the instruction for the Act turn and put it ahead of the plan, but nothing said typing first was an option. Anything in the composer is now captured, cleared and sent with the approval — and restored to the composer if the approval fails — and the button's tooltip states the behaviour in both languages, from a new `planApproveButtonHint` rather than the label repeated.

- **Background attention that nothing is watching gets found** — The watcher only covered threads a summary refresh had already reported as busy, and the events that open a watch arrive on a watch already held, so a task or a goal started elsewhere (the CLI, another window, the TUI) could sit on an approval nothing here ever saw. A quiet 30-second sweep now looks for exactly that: it discovers and watches, never repaints the rail, and waits for the previous pass to finish before starting the next. The rail card's inline approval panel gains the **Always allow this thread** box too, so every surface that can answer an approval can now answer it for good.

### Improvements

- **The discovery sweep only runs when it could find something** — The sweep's summary fetch is the expensive half (25s measured on a large store), so it now runs only when this window already tracks a thread, or when the shared task list still holds something unfinished. An idle window with neither spends one small request per tick and never touches the summary store, and a gate that cannot be read falls through to the sweep rather than skipping it. The cost of the gate is that a window knowing of no thread and no task waits for the next foreground refresh to hear about one started elsewhere.

### Bug Fixes

- **A send refused because the thread is already running a turn recovers instead of failing** — Sending while a turn was already running failed with "Failed to send message: API error 409: Thread already has an active turn" and left it there: the message was gone from the input box, the send button had turned back from Stop to Send, and Stop could not have interrupted anything because this client held no turn id for the turn that blocked it. The running turn is now read back from the thread and adopted — id, streaming message, event stream, Stop button — so the same button that refused the send can stop the turn that refused it, and the unsent message comes back to the input box, text and attachments, with a note saying to press Stop and send again. Stop reads the turn back the same way when it holds no id, so a turn this client never started can be interrupted too. Only the busy refusal takes this path: a turn that ended in between still reports the failure, with the text already restored.

- **A background task's approvals stay visible and answerable** — A task runs on a runtime thread of its own, so the Tasks panel now follows the same events the thread watcher sees: a task created from the sidebar is watched from the moment it exists, and its approvals and finished turns refresh the panel too. The badge used to go stale the moment you switched away — exactly when the task needed an answer. The task detail panel's Allow/Deny now carries the approval float's remember box, and its wording is **Always allow this thread**, which is what the flag actually does; the old "Remember for this tool" promised a per-tool memory the runtime never had.

- **A thread whose goal is still running stays watched** — A thread with an active goal now stays watched after you switch away, so the rail badge, the notification and the auto-save keep up between two continuation passes — not only while a turn happens to be in flight. The "Run on a background thread" hint also now says what it does: a thread of its own, same workspace and model, without this conversation's history.

- **The mode and permission chips follow the active thread** — The status bar kept showing the previous thread's mode and permission after switching threads, resuming a session, clearing the view with 新建会话, or letting a goal create a thread, so the chips could name one posture while the turn actually ran under another. They now follow the active thread and fall back to the startup defaults when there is no thread — which is what the next thread inherits — and a thread the engine has discarded is rebuilt with its own mode and permission instead of the configured defaults, so a conversation the user already set up no longer changes posture behind them.

- **Background attention is decided from the summary, not from approval events** — The runtime emits `approval.required` on its auto-approve path too: a remembered "always allow" lifts the thread to Full Access, and every gated tool call then emits `approval.required` followed immediately by `approval.decided` with `"auto": true`, registering no pending approval in between. The watcher notified from the raw event, so a background thread running shell commands under a remembered allow produced one notice per tool call — an endless stream of "waiting for your approval or input" popups for a thread that never needed anyone. The notice is now decided from the summary's authoritative `pending_attention_count`, which cannot miss a real request because the runtime registers the pending approval before it sequences the event. Two consequences of the same mistake go with it: `notifiedAttention` is no longer cleared on an event-derived zero, which re-armed the notice while a real approval was still unanswered and announced the same approval twice, and `st.attention` is assigned from the summary instead of ratcheted with `Math.max`, which could only ever raise the count and pinned the rail badge once a decrement was lost.

## 0.7.1

### New Features

- **A finished plan can be approved and executed in one click** — A successful Plan-mode turn now carries a **Switch to Act & execute** action on the message that holds the plan. Taking it switches the thread to Act through the same `/mode agent` path the command uses, then sends a follow-up turn so the agent runs the plan already in the conversation, instead of making the user switch modes and restate the go-ahead. ([#12](https://github.com/HengQuWorld/CodeWhale-VSCode/pull/12) by [@eoli](https://github.com/eoli))

### Improvements

- **Mode and permission say which scope they change** — Both dropdowns used to move two things at once: the active thread *and* the startup default every new thread inherits. Each menu now lists its roster twice under two labels — **This thread**, then **New threads** below a rule — and only the second group writes `brotherwhale.defaultMode` / `defaultPermissionPosture`. `/mode`, `/auto` and the plan-approval action are thread-scoped for the same reason, so no command can move a default behind the user's back. In a view with no conversation yet (a new chat, a viewed session) a mode or permission choice still lands on the startup default, and the toast says so rather than letting the click go nowhere.

- **Mode and Permission moved down to the toolbar** — The two dropdowns sat in the settings bar, the row that describes the request (Provider, Model, Reasoning Effort); they decide *how* a turn runs, so they now sit beside the controls that steer it — new thread, compact, undo, retry — right-aligned at the end of the toolbar, and open upward because the toolbar sits below the messages area. The dropdown handler binds both bars instead of one, so the menus that stayed in the settings bar keep working. ([#12](https://github.com/HengQuWorld/CodeWhale-VSCode/pull/12) by [@eoli](https://github.com/eoli))

### Bug Fixes

- **Ask keeps its approval dialog when the thread still carries `trust_mode`** — The dialog was skipped on the legacy `auto_approve` / `trust_mode` bits, while the engine decides from the posture: Full Access auto-approves, Auto-Review auto-denies, and only Ask registers an approval a client has to answer. A thread moved from Full Access to Ask keeps `trust_mode: true` — switching posture patches `permission_posture` alone — so under Ask every request was dropped, and the turn stalled until the engine's approval timeout denied the tool. The posture decides now, in both directions: Ask shows the dialog, and a non-ask posture leaves the decision to the engine instead of asking for one it has already made.

- **Approving a plan no longer executes it under a mode that never changed** — The approval action sent its follow-up turn unconditionally, but `/mode` reports a failed thread patch as a message instead of throwing: when the switch failed the thread stayed in Plan, so the "execute" turn drew a second plan underneath a button that had just promised Act. The approval path now re-reads the thread's mode after the switch and stops with an error while it is still Plan, rather than sending the turn.

- **The plan approval follows the turn it belongs to, and survives a reload** — Two things decided it wrongly. It read the thread's mode at completion, which answers how the thread is set up *now*, so switching mode while the turn was still running offered or hid the action on the wrong turn; it is now decided by the mode the runtime records on the turn itself (falling back to the mode this client recorded when it started the turn, for runtimes that predate that field, and to the thread's mode for a turn nothing here started). And it only ever existed on the live turn-complete event, so reopening the thread dropped it while the plan it belonged to was still the last thing in the conversation; a rebuilt history now puts the action back on the message that carries the plan. Whichever message that is still only guessed from "the turn finished in Plan mode" — the runtime reports nothing that marks a message as *a plan*, so an answer given in Plan mode offers the action too.

- **The Threads rail no longer goes blank when its fetch is slow** — `GET /v1/threads/summary` builds every row from a full thread-detail read (`get_thread_detail` per thread, a whole-store turns+items walk), so it costs roughly a quarter-second per thread: 25.4s against a 72-thread / 189MB store, measured. That sat just inside the client's hard-coded 30s socket default and crossed it as soon as a turn was writing to the store. The failure then landed in a silent `catch` — no error, no retry, no `threadList` message — so the rail stayed empty until an unrelated watcher event happened to refresh it, which is what made it look intermittent rather than broken. The summary call now carries its own 60s timeout (`DEFAULT_REQUEST_TIMEOUT_MS` stays 30s for every other endpoint) and the catch reports instead of swallowing: one retry, but only for a failure that is actually transient — a refused or reset connection, which is what a request issued while the engine is relaunching on a fresh port sees — plus a `debugLog` line for either outcome. Overlapping refreshes are ordered by a generation token, so the slow fetch that started first can no longer publish its stale list over a newer one, or mark the rail failed after a newer fetch already succeeded.

- **The rail says what it is doing instead of presenting an empty list as the answer** — An empty rail while the fetch above was in flight was indistinguishable from "you have no threads". `refreshThreadList()` now announces the fetch with a `threadListLoading` message, and the rail renders a spinner and *Loading threads…* in place of the empty state, since "no conversations yet" is a guess until the fetch answers. The hint is scoped to the case that misleads — an empty rail: a rail that already lists threads refreshes behind them rather than putting a spinner under the list on every panel open. A fetch that failed says *Couldn't load the thread list* with a **Retry** button (`retryThreadList`) rather than sitting blank, over a populated rail too, since that list may be stale; a published list clears the row it replaces. New `threadsLoading` / `threadsLoadFailed` / `threadsRetry` strings in both languages, plus `webview-js-sidebar-runtime.test.ts`, which drives the real sidebar IIFE in a DOM stand-in — so it also guards the whole script block against the initialisation failure that takes the entire webview down with it.

### Upstream TUI PRs

- [Codewhale#6321](https://github.com/Hmbown/Codewhale/pull/6321) — feat(tui): record the mode each turn ran in on the turn (backs the plan-approval action deciding by the turn's own mode rather than the thread's current mode; older runtimes fall back to the client's recorded turn-start mode)

## 0.7.0

### New Features

- **Sidebar rebuilt around three peer tabs** — Sessions, Threads and Activity now sit as equal tabs under a hint line that says what each one holds; the Activity tab gathers the Work, Changes, Fleet, Tasks and Agents sections that used to be stacked under the session list as siblings of it, so the sidebar is one panel instead of a list plus five independent sections. The sections keep their own collapse behaviour inside that tab. The toolbar's `0 sessions` counter became an **Agent** label whose tooltip explains what the panel holds and which toggles it, and the tab bar gained a ✕ that collapses the panel. ([#10](https://github.com/HengQuWorld/CodeWhale-VSCode/pull/10) by [@eoli](https://github.com/eoli))

- **Changes moved up to sit directly under Work** — The Activity tab's section order was Work, Fleet, Tasks, Agents, Changes, which put the files a turn actually touched last, below three panels that are only busy when you use Fleet, Tasks or Agents. Changes now follows Work, so the tab reads in the order a session generates it: what it is working on, what it changed, then the delegation panels. Nothing else about the section moved: it keeps its own collapse state, `renderChanges()` still draws into `#tab-changes`, and the section order is now pinned by a test.

- **Background threads keep working while you switch** — Selecting another thread, session or a new chat used to walk away from the running turn; now it walks away *from the view* only. The Runtime owns every turn and keeps it running, so the GUI parks the outgoing thread as a background one and holds one lightweight SSE watch on it (`GET /v1/threads/{id}/events`) while it has a running turn or pending attention. The Threads rail groups the list into **Needs you** / **Running** / **Recent** from the summary's typed `pending_attention_count` (status prose never decides a group), a background thread's approvals and questions can be answered inline in its card — approval ids are global one-shot capabilities and user inputs name their thread, so neither needs a switch — and a busy thread reports a total on the toolbar's **Agent** label. A completed background turn auto-saves into its own session, so the Sessions list stays current without the thread ever being opened. Switching back re-attaches the view to the turn that is still running (Stop and Steer work again), and adopting a thread drops its background watch so the same events never arrive twice.

- **Background goal runs, and a way to re-arm a parked goal** — Setting a goal offers *Run on a background thread*: the goal moves to a dedicated thread that inherits the current thread's model, mode and permission posture, and the Runtime's `PUT /v1/threads/{id}/goal` kicks its first turn off server-side (`activate_thread_goal`). The Work panel lists background goals below the current one with their status, budget and elapsed time, plus **Open Thread**. Since the engine has no startup sweep, a goal left Active by a Runtime restart stays parked until something re-triggers it, so an Active goal also offers **Resume**, which re-PUTs it. Under the Ask posture the kickoff warns that each background tool approval blocks and then auto-denies after the engine timeout, because that is what the pinned posture will do.

- **Approvals moved into a floating panel that shows what will actually run** — Pending approvals render as a floating bar anchored to the bottom of the messages area instead of inline blocks: a warning header, the raw tool name, a formatted view of the input (the command, key/value rows), and Allow / Deny with a "remember" option, so the decision is made against exactly what will run. Several approvals can be pending at once, and the panel treats them as individuals: answering one retires exactly that one — the card in the stream states what is waiting while the panel owns the actions — and the panel hides only once it is empty. It is state-driven rather than event-only, so a rebuilt conversation (view switch, reopened sidebar, restored session) hands its awaiting-approval tool calls back to the panel instead of showing a request with nothing to click; stacked approvals scroll inside the bounded panel (max-height, sticky header) instead of overflowing the messages area; and an interrupt retires the approvals it drops instead of leaving their buttons drawable. ([#11](https://github.com/HengQuWorld/CodeWhale-VSCode/pull/11) by [@eoli](https://github.com/eoli))

- **Thinking preview shows the tail, tool blocks clip by default** — Streamed thinking renders as a collapsed preview pinned to the end of the content (last ~6 lines, fade-out mask at the top) until expanded. Tool input and output blocks are clipped by default with a semi-transparent veil hinting at hidden content; a block becomes scrollable on focus or click, which also removes the veil — and blocks carry `tabindex`, so the keyboard reaches the affordance exactly as a click does. The veil is drawn only where content is genuinely hidden: it is measured after layout, re-measured on resize (the panel is resizable, and a width change re-wraps the text), and a live tool call card is measured after it is inserted — the card most in need of the affordance used to be measured before it had any layout, so it never got one. ([#11](https://github.com/HengQuWorld/CodeWhale-VSCode/pull/11) by [@eoli](https://github.com/eoli))

### Improvements

- **Attention is watched, not polled** — The old sidebar polled the thread summary every 30 seconds while a turn ran, so a background thread waiting on an approval could sit unnoticed. Each busy background thread now holds its own event stream instead, and the notification that says so (`brotherwhale.backgroundThreadNotifications`, on by default) fires once per attention episode rather than once per event: a VS Code information message with **Open** that switches to the waiting thread. The watch set is reconciled from every thread-list refresh — the summary remains the authority for what is running or needs attention, and watcher events only refine it in between — and the cursor state behind those threads is pruned when they go quiet, so a long session does not accumulate cursors for threads it has finished with.

- **Switching is no longer an interruption decision** — The modal *Conversation in progress / Stop & Switch* is gone, along with `confirmSwitchWhenActive` and the three i18n strings behind it: nothing interrupts a running turn on the way out any more, so there is nothing to confirm. A turn is stopped by **Stop**, or by the engine's own timeout, and switching back now resumes observing the turn that was running (`turnStarted` re-fires for it, so the Stop/Steer controls come back).

- **`brotherwhale.showThreadList` removed** — The setting stopped hiding anything once the three tabs became peers: it was still contributed, documented and read by the chat provider, but the only thing left in the webview was a no-op assignment, so a user who set it saw the Threads tab anyway and nothing said so. The contribution, its `package.nls` strings, its three reads and the no-op it fed are gone; a `settings.json` that still carries it reports the key as unknown, which is the honest answer for a setting that no longer decides anything.

- **The panel closes with `Esc`** — Collapsing the panel used to mean finding its ✕. `Esc` now collapses an open panel too; inputs keep their own `Esc` handling (the slash menu, the task draft), and a keypress that reaches one of them is left alone.

- **Scrolling is no longer smooth, on purpose** — the webview's `scroll-behavior: smooth` made programmatic scrolls (following the streamed turn, jumping through history) animate to their destination, which hurt scroll reliability; it is removed so the view lands where it is asked to, immediately.

### Bug Fixes

- **The threads panel sits beside the chat again** — #10 made the panel an absolutely positioned overlay (opaque background, drop shadow) so that opening it would not take width from the chat. Taking that width was the point: the overlay covered the messages it exists to navigate, and no amount of resize could make the two visible at once on a wide view. The panel is an in-flow flex child of `#layout` again, so the chat is squeezed rather than covered, and the resize handle works from its own place in the row instead of being repositioned by every drag (the saved width still applies to the panel on load).

- **The Sessions empty state could stack** — `renderSessions()` removed `.session-empty-msg` nodes before each render but appends its empty state as `.work-empty`, so an empty result list (a search with no matches, or a workspace with no saved sessions) added another "no conversations" block on every re-render instead of replacing the one already there. Both list renderers now remove exactly what they create.

- **The goal slot's buttons work from a view that has no thread** — A goal is thread-scoped, but the GUI spends real time without a thread: 新建会话 clears it, and a saved session has none until it is resumed. Every goal action returned in silence there, so ＋ Set goal, Complete, Block, Delete and Resume all looked dead. Set goal now obtains the thread the way the first message would — resuming a viewed session into its own thread (the TUI restores a session's goal with the session, and the next message would have resumed it anyway) or creating one under 新建会话 — and an action still left with nothing to act on answers in a banner instead of returning silently. A background goal is unaffected: it is created on a thread of its own whether or not the view has one.

- **An open goal editor no longer outlives its thread, or fights the state pushes** — The extension pushes `goalState` on every sidebar refresh and turn end, and the slot rebuilt itself each time: a click on ＋ Set goal whose press and release straddled a push landed on the slot instead of the button, and a draft being typed was discarded. The slot now redraws only when the state actually changes, and never over an open editor — but a real view change (new chat, thread switch, opened session) resets it, so the previous conversation's goal, background list and half-written draft cannot survive into the next one, and a draft typed for one thread can no longer be saved against another.

- **A dropped goal save answers instead of freezing** — Set goal closed nothing on its failure path: the editor stayed mounted on screen with no answer, which is indistinguishable from a dead button. Saving now closes the editor as it sends, keeps the objective so a save the extension never confirms hands the draft back on the next open, and the extension answers every path (goalState, or an error banner). An empty objective cannot be submitted at all — the save button ships disabled until there is something to save — and a goal error no longer reports the turn it did not come from as finished.

## 0.6.2

### New Features

- **Settings gear in the sidebar title bar** — The config panel was reached through a gear button rendered inside the chat webview; the entry point now lives in the editor chrome instead. The CodeWhale sidebar's view title bar shows a native gear icon (`brotherwhale.openConfig`, contributed through `menus["view/title"]` in the navigation group), so it behaves like every other VSCode panel action and stays available regardless of webview state. The in-webview `#btn-config` button, its CSS and its click handler are gone, along with the redundant `brotherwhale.settings` tree view and `SettingsViewProvider`, leaving the gear as the single entry point; the `/config` slash command keeps opening the same panel.

- **Composer rebuilt as an input box with a bottom toolbar** — The input area is now a bordered box with a `:focus-within` highlight whose bottom edge is a toolbar: the attachment button sits on the left, a compact icon-only Send/Stop button is pinned to the far right (inline SVG paper-plane/square icons, since the webview does not load the codicon font, with titles and aria-labels switching with the streaming state), and the textarea fills the box above. The composer height is under explicit user control: the textarea keeps a 52px floor, the resize handle drags it between 52 and 340px (persisted as `codewhale:inputHeight`), and overflowing text scrolls inside the box instead of growing the frame — the previous auto-grow logic and its height resets on send and history recall, which made the frame jump while typing, are removed. The Stop state also now actually turns red; the `.streaming` rule had been outranked by the generic button background selector.

- **Sidebar resize handle restored with hardened drag** — The threads panel can be resized by dragging inside the webview again. The handle is back with the input handle's hardened pattern: window-level listeners, cleanup on mouseleave/blur, rAF-throttled width writes and an `is-resizing` guard (which also keeps tooltips from repositioning mid-drag), and the width persists across sessions via `codewhale:sidebarWidth`. The handle hides while the threads panel is collapsed, so a closed sidebar never shows a dead grip, and the input handle's cleanup now removes the window listeners it registers.

### Improvements

- **Goal UI consolidated into a single slot** — The thread goal was rendered twice (a standalone sidebar section plus an inline copy in the Work panel); all goal UI now lives in one dedicated `#work-goal` slot inside the Work panel. The chat provider no longer includes the goal in the workState payload — goal state flows exclusively through `refreshGoal` — and `/goal` slash commands now drive the engine's native thread goal API instead of writing local config settings. Outdated CLI-only commands (`/verbose`, `/profile`, `/translate`) are marked unavailable in the GUI.

- **Coherence banner and cycle count removed** — The TUI no longer emits `coherence.state` / `cycle.advanced` events or exposes `coherence_state` on thread records, so the dead chain is removed end to end: the `ThreadRecord` field, session-state fields, chat-provider event cases, webview banner/cycle rendering and reset paths, and the `coherence*` / `cycles` i18n keys. The Work panel empty state now keys on checklist + strategy. Regression coverage for sidebar clearing and the workState payload structure is kept; the fabricated state-machine tests are gone.

## 0.6.1

### Bug Fixes

- **A second editor window can start its own Runtime again** — Every window handed its Runtime child the same store, and the Runtime allows one process per store, so only the first window came up: the second child exited with "This runtime is already active in another process" before it bound its port, and the panel could only report "Engine exited before becoming ready". Each child now runs on `CODEWHALE_RUNTIME_DIR` under the extension's global storage, keyed by the workspace path, so the store a workspace uses is decided by the workspace rather than by which window happened to start first, and a reload comes back to the same history instead of a fresh store. Both env spellings are set, so an older Runtime isolates as well instead of silently sharing another window's store. Isolation moves the Runtime store only: tasks stay where the panel reads them and saved sessions stay shared. The shared store from earlier versions is no longer read, so a workspace's Threads list starts empty once; that store is left on disk untouched. A second window on the same workspace still cannot share a store, but it now shows the Runtime's own refusal instead of a generic message — the child's error line travels with the startup error, which makes every other startup failure legible too.

## 0.6.0

### New Features

- **Per-file Revert in the Changes panel, behind a file-scoped engine endpoint** — The **Revert** button on a change card is back, restored the way it should have been built the first time. The GUI now calls `POST /v1/threads/{id}/file-revert`, which restores exactly one path from the restore point the request names; the old implementation drove `POST /v1/snapshots/{id}/restore`, which restores the **whole workspace**, so "revert one file" silently rolled back every other file the session had touched. The engine will not guess which restore point is meant — an unrelated newer snapshot can erase later edits while leaving the change in place — so the GUI names the one taken before the tool call that produced the reviewed change (`tool:<call_id>`, resolved through `GET /v1/snapshots`) and sends the `sha256` of the bytes the panel showed, or `absent` for a file it saw deleted. That digest is captured while the change is recorded, so if the user edits the file afterwards the engine refuses with a `409` instead of overwriting the edit, and the panel re-reads the file and asks for a deliberate second click. Each refusal the engine can give — untrusted thread, changed file, pruned restore point, a turn already running in the workspace — is surfaced as its own guidance rather than as "API error 409". Reverting a file leaves every other file's recorded changes untouched. The Changes panel now keeps **one record per change instead of one merged record per file**: a file edited three times is three rows, each carrying its own diff and its own Revert, so unwinding one of them drops only that entry — the earlier changes, still on disk, stay listed and stay revertable. Per-file totals are summed where they are shown rather than stored on the record. The button stays disabled with an explanation when the connected engine predates the endpoint — the GUI never falls back to a workspace-wide restore, and replayed `revertFileChange` messages are refused rather than reinterpreted.

- **Images can be pasted and dragged into the composer** — `Ctrl/Cmd+V` of a screenshot, or a drag from Finder, Explorer or the VS Code Explorer, now attaches to the turn. Pasted and OS-dropped images are persisted under `~/.codewhale/clipboard-images/` and re-enter the turn through the same `[Attached image: …]` placeholder the TUI uses, so the engine expands them into image blocks exactly as it does for `/attach`; non-image drops land in `~/.codewhale/dropped-files/` and attach as ordinary `@path` files. Images are validated when they are attached rather than when the turn is sent: the bytes must sniff to PNG, JPEG, GIF or WebP and stay under 5 MiB, matching `image_attach.rs`, so a BMP, TIFF or oversized file is refused up front with an explanation instead of failing in-band after the turn has already run. A drop from the editor's file list keeps its real workspace path and needs no copy. Dragging *text* is left alone — prose and code selections keep their default insert rather than being read as a path — and the whole webview highlights while a file drag hovers. The thumbnail travels to the webview once, keyed by attachment, so a multi-megabyte image is not re-sent every time the attachment list changes.

### Improvements

- **Each window owns and authenticates its own Runtime** — Every trusted editor window now starts one Runtime child and stops only the child it owns. Startup waits for the child's successful-bind message before sending the generated bearer token — still compatible with Runtime 0.9.12, which requires a nonzero port — so a competing listener can no longer be handed the credentials during port selection; HTTP requests and existing event streams use that same token. Concurrent starts are deduplicated, and stop or restart cancels a pending startup before it can create another child, so a window reload cannot leave an orphaned engine behind. Runtime execution and policy settings are machine-scoped rather than per-window, and the extension is disabled in untrusted workspaces. The child's log lines are buffered so a token split across writes is still redacted. Closing or reloading the window interrupts the Runtime work it started, while saved sessions remain resumable; the unused fixed-port setting is gone.

### Bug Fixes

- **Undo no longer rolls back the whole workspace without trust** — The **Undo** button drove `POST /v1/threads/{id}/patch-undo`, which restores the *entire* workspace from a snapshot and then forks the last turn. The runtime applies no gate of its own, so in Ask or Auto-Review posture a single click silently reverted every file the session had touched, where the TUI's `/undo` refuses to touch files without `yolo`/`trust_mode`. The gate now lives in the engine, where the rollback target is actually known: it reads the thread's own `trust_mode` / `auto_approve` — the client does not get to assert it — and when a rollback target exists on an untrusted thread it refuses with a `409` explaining how to enable it. Nothing is changed in that case, and the turn is deliberately *not* forked either: dropping the turn while its file changes stay on disk leaves a workspace the transcript can no longer account for, which is worse than refusing outright. When there is provably nothing to roll back, an untrusted undo still forks the turn — that half needs no trust.

- **Undo reports the file outcome instead of staying silent** — The rollback summary was only shown when files *were* restored, so "nothing to revert" and "snapshot repo unavailable" both looked exactly like a successful undo; the user had no way to learn their workspace was untouched. The engine's `patch_result.summary` is now surfaced in both cases.

- **The Undo summary now describes what the undo changed** — `patch_undo_workspace_files()` and the TUI's `patch_undo()` built their "Files affected" list with `git diff --stat` run in the *user's* workspace against the *user's* `.git`. That reports the user's own uncommitted work: it could list files the restore never touched, and report nothing at all when that work happened to be committed. Both now use `SnapshotRepo::snapshot_diff_stat()`, which diffs the target snapshot against the working tree inside the side repo — captured *before* the restore, since afterwards the two sides agree by construction.

- **Engine refusals read as sentences, not wire envelopes** — the runtime's error body is a JSON envelope (`{"error":{"message":…}}`); the API client now unwraps it, so a deliberate refusal such as the patch-undo trust `409` is shown as the engine's own guidance instead of raw JSON.

- **First-run task persistence** — The `DEEPSEEK_TASKS_DIR` handed to the Runtime child points into the extension's global storage, which is not guaranteed to exist yet on a fresh install; it is now created recursively before the child is spawned, so task persistence cannot fail on a missing parent.

### Upstream TUI PRs

- [Codewhale#6111](https://github.com/Hmbown/Codewhale/pull/6111) — feat(tui): add a file-scoped restore endpoint and gate the whole-tree rollback (backs the per-file Revert control and the Undo trust gate)

## 0.5.1

### New Features

- **TUI Mode Surface Parity (Act / Plan / Operate)** — The status bar's mode picker now mirrors the TUI's roster instead of the retired `agent / plan / yolo` triple. `agent` displays as **Act** (its `AppMode::display_name()`), `operate` is selectable, and numeric shortcuts follow `/mode`: `1` = Act, `2` = Plan, `3` = Operate. `/mode yolo` (and `4` / `bypass`) stays a one-way compatibility alias that installs **Act + Full Access**, exactly like the TUI — it is never a visible mode.

- **Permission Posture as a Separate Dimension** — A new status-bar dropdown switches the thread's `permission_posture` independently of the mode (**Ask / Auto-Review / Full Access**, mirroring `Shift+Tab`), and `/auto` switches to Auto-Review. `ThreadRecord.permission_posture` is now modeled and sent on thread create/update/start-turn, so a non-full-access posture (e.g. Auto-Review) is no longer re-derived to Ask by the auto-approve compatibility input. "Remember" on an approval now also flips the local posture to Full Access.

- **`/memory` and `/restore` via the Runtime API** — `/memory` now reads and writes memory through the TUI runtime API instead of touching `~/.deepseek/memory.md` directly, and `/restore` lists snapshots and restores a chosen one via `GET /v1/snapshots` + `POST /v1/snapshots/{id}/restore`.

### Improvements

- **Config panel** — Default Mode offers Act / Plan / Operate, and the old Approval Mode list (`suggest / auto / on-request / untrusted`) is replaced by the canonical **Permission Posture** values `ask / auto-review / full-access` (exactly the engine's `approval_mode` enum; `use-tui-default` belongs to `approval_policy` and `never` is managed-policy-only).

- **Operate runtime handoff filtering** — Runtime-owned user-role messages (the one-time Operate contract, sub-agent and shell-completion handoffs) are no longer rendered as user bubbles when loading a saved session; the filter is structural (trailing `<turn_meta>` provenance), so a person quoting the envelope is unaffected.

### Configuration

- `brotherwhale.defaultMode` enum is now `agent | plan | operate` (a legacy `yolo` value still resolves to Act + Full Access). New setting `brotherwhale.defaultPermissionPosture` (`ask | auto_review | full_access`) supplies the starting posture for new threads.

- Removed the `brotherwhale.autoStartEngine` setting and its related code; the engine lifecycle is now managed by the runtime API.

### Bug Fixes

- **Send/Stop button no longer flickers during a turn** — Engine status prose (`<kind> started`, `Turn: in_progress`, history-load notices) is informational and arrives interleaved with stream deltas; it was routed through the streaming-state setter, so every reasoning-item start flipped the composer button back to **Send** until the next delta returned it to **Stop**. Status messages now repaint only the status-bar text, and a history load clears the running-turn state explicitly instead of as a side effect of that message.

- **Open and Diff on a reloaded session's changed files** — A recorded file path is the one the model requested, i.e. workspace-relative; resolving it against the TUI task data dir alone made every `Open` report "Artifact file is no longer available". Paths now resolve against the workspace the session was recorded in (then the open window's folders), with the task dir kept as the artifact fallback. The same replay also lost the `Diff` action: a saved session keeps no `file.mutation` receipt and the contract `edit` tool answers with a one-line summary, so there was no diff text to extract. Diffs are now rebuilt from the exact replacements recorded in each call's input, walking the file back from its content on disk; a chain that no longer lines up is left without a diff rather than given a fabricated one. Replayed change cards also stop reporting a file tool that failed — the live view shows no card for it either.

## 0.5.0

### New Features

- **Fleet Multi-Agent Management** — A Fleet sidebar section and detail overlay list managed multi-agent runs (workers, tasks, receipts) with start/stop, worker interrupt/stop/restart, and a live SSE event timeline (severity-coded, filterable by issues / progress / all). Detail rows join creation-time task specs so names, roles, objectives and prompts render instead of bare ids; receipt cards show score notes and open the saved session reply. "New from this run" prefills the create dialog, which validates duplicate role names / task ids and ASCII token ids before submit.

- **Thread Goal Control** — A Thread Goal section shows status, token budget usage (red when over budget), elapsed time and continuation count, with set / edit / complete / block / delete backed by the thread goal API.

### Improvements

- **Cross-Thread Attention Surfacing** — Background threads with pending approvals or inputs show a pulsing attention dot, and the thread list polls every 30s while a turn runs so approvals on other threads surface in the GUI.

- **i18n Table Injection** — The full i18n table is injected as escaped JSON so new translation keys reach every webview module automatically.

### Bug Fixes

- **Relative Time Day Boundary** — Fixed a day-boundary rounding bug in relative time display.

## 0.4.5

### New Features

- **Inline Tool Arguments** — Each tool call now renders its inputs in the tool-call card so you can see exactly what the agent is about to run, most notably the shell command for `exec_shell` as a `$ …` block. Seed-path tool_use arguments are recovered from the TUI runtime (`metadata.tool_name` is authoritative, JSON input parsed from `detail`), seed `detail` is no longer double-rendered as output, and a shell-tool whitelist with whole-segment fallback prevents misclassification.

### Bug Fixes

- **File-Change Cards From TUI Mutation Metadata** — File-change cards are now detected from the authoritative `metadata.mutation` diff attached to tool results, so newer TUI file tools (write, edit, fim_edit, unified File action) render cards regardless of tool name; the legacy name-based heuristic remains as a fallback for old recordings and seed replay. The duplicated diff-extraction paths are centralized into a single `detectFileChange`, and a seed-built card is rebuilt when the real tool result arrives to backfill the actual diff and added/removed line counts.

- **Diff Stat Counts** — `parseDiffStats` no longer miscounts code lines starting with `--` or `++` as file headers (only `---` / `+++` with a trailing space match), and `extractDiffForTool` reads the new `replace` array input while keeping the deprecated `changes` alias working. Write-style inputs synthesize a creation diff when the result embeds none, and edit tools count added/removed lines from the edits array.

## 0.4.4

### New Features

- **Runtime-Sourced Session Cost** — Replace the hardcoded client-side pricing table with thread-scoped usage totals fetched from the TUI runtime, so provider rate changes are picked up by updating the TUI rather than this extension. Adds a `costCurrency` setting (`auto` | `usd` | `cny`, default `auto`) that follows the interface language, and mirrors the TUI's `cost_display_currency` behavior: a CNY preference with no native-CNY spend falls back to USD, and unrecorded cost shows an honest em dash instead of a fabricated estimate.

### Bug Fixes

- **Per-Turn Usage Chips Persistence** — Turn usage is now stamped onto the final assistant message during history reload, so the reloaded transcript shows the same ↑/↓ token chip as the live view. Cache-write tokens are included in the full prompt-input total so the status bar matches the transcript.

## 0.4.3

### New Features

- **Mid-Turn Steering** — While a turn is streaming, plain text sent via Enter now guides the active turn instead of starting a new one (mirrors TUI's steering input `POST /v1/threads/{id}/turns/{turn_id}/steer`). The composer shows a "steer the running turn..." hint and keeps the send button as Stop; slash commands still block except `/interrupt` and `/clear`. Steered prompts render as interrupt bubbles with a steer pill badge, and subsequent output flows into a fresh streaming segment — in-flight tool updates keep landing on the segment they started on, and history reloads interleave steered messages as separate bubbles. Capability-gated with graceful fallback to the previous blocking behavior on older engines.

### Bug Fixes

- **Steer Badge Tooltip** — The steer badge now shows a dedicated "Sent as mid-turn steering" tooltip instead of reusing the composer's placeholder hint text.

## 0.4.2

### New Features

- **Message Navigation Rail** — Add a vertical navigation rail along the right edge of the chat messages panel. Each user message gets a clickable dot positioned proportionally to its location in the scrollable content; hovering shows a text preview and clicking smooth-scrolls to that message with a brief flash highlight. The dot nearest the viewport center is highlighted as active. Includes keyboard shortcuts: `Ctrl/Cmd+Up` jumps to the previous user message and `Ctrl/Cmd+Down` jumps to the next, both wrapping around at the ends of the conversation.

## 0.4.1

### New Features

- **Dynamic Provider Switching** — Provider dropdown with live model preview, switching providers without losing model preferences, and integrated provider/model catalog APIs for real-time backend registry updates.

- **Enhanced Task Workflow** — Modal-based task creation, compact task actions, attention indicators, and stable task detail handling with improved CSP compliance and thread-switch timing.

- **Workspace-Scoped Task List** — Filter tasks by workspace with async enrichment; task list shows tasks from all workspaces or just the current one.

## 0.4.0

### New Features

- **Inline Task & Agent Detail Views** — Route task and agent sidebar interactions to inline detail overlays in the main chat webview, including richer task process/result rendering and agent run detail views. Resolve task result artifacts using the TUI task path semantics, add result preview fallback support, and remove the deprecated standalone Agent Sessions panel command and implementation.

- **Config Panel** — Add a full-featured config panel UI that reads/writes TUI runtime config via `/v1/config` and `/v1/config/reload` APIs, supporting all GUI-relevant config keys including nested-table entries (sandbox_mode, strict_tool_mode, memory_enabled, search_provider, prompt_suggestion). Accessible via the `/config` slash command or the settings bar gear icon.

### Improvements

- **Workspace-Scoped Task List** — Remove thread-level filter from refreshTaskList() so the sidebar shows all tasks across the entire workspace instead of just the active thread.

### Bug Fixes

- **Sidebar Clear on Thread Switch** — Clear sidebar tasks, agents, work, and changes panels when switching threads, preventing stale data from the previous thread from persisting into the new thread context.

## 0.3.3

### Bug Fixes

- **Textarea Height on Resize** — Reset textarea inline height when the input area is manually resized via drag handle, so the textarea fills the new container height instead of staying at its auto-grown height

- **Workspace Thread Filtering** — Filter threads by current workspace on initialization, preventing the GUI from loading the most recent thread from a different project when creating a new session

- **Thread Update Field Preservation** — Merge partial API responses with existing thread data instead of overwriting, fixing a bug where `/mode agent` would silently revert to the config default after sending a message

### Improvements

- **Work Panel Animation Simplification** — Remove interactive-style animations (shimmer, pulse, hover translate) from read-only checklist and strategy items to match the static display style of session/thread lists

## 0.3.2

### Bug Fixes

- **Apply Patch Diff Preview** — Support diff preview for apply_patch tool outputs from input patch/changes

- **Session Reset State Cleanup** — Clear stale sidebar work and changes state when resetting the webview session, so old session data does not persist into new sessions

- **Accurate Diff Line Numbers** — Separate single-diff and cumulative-diff modes: per-card diffs in reasoning sessions now show full files with correct line numbers instead of only hunk fragments

- **Diff View Line Alignment** — Align diff view line numbers with actual file positions by reverse-applying diff hunks to current file content, making it easier to correlate hunks with their real positions

## 0.3.1

### New Features

- **Thread List Visibility Setting** — Add a config option to control whether the Threads tab is shown in the sidebar (hidden by default since Sessions are the user-facing conversation list)

- **Settings Dropdowns and Panel Polish** — Clickable dropdown menus for mode, model, and reasoning effort in the settings bar; refactored work and changes panels with CSS classes; added icons to empty-state messages; improved task card styling

- **Resizable Panels and Unified Send/Stop Button** — Drag handles for sidebar width and input area height resizing; unified send/stop button that toggles based on streaming state; improved input area layout

## 0.3.0

### New Features

- **Agent Runs Sidebar** — Added an Agent Runs panel with delegate cards so background agent activity and delegated work are easier to inspect from the GUI.

- **Session Search And Delete** — The sidebar now supports searching saved sessions and removing sessions you no longer need.

### Improvements

- **Streaming Status Animation** — Replaced the old blinking cursor with pulse and bounce dot animations for a clearer streaming-state indicator.

### Bug Fixes

- **Tool Call Terminal Events** — Fixed tool call terminal event handling to prevent GUI freezes while TUI commands are running.

- **Approval Freeze And Session Duplication** — Resolved approval-flow freezes and stopped concurrent turns from creating duplicate sessions.

- **Multi-Turn Event Isolation** — Prevented stale turn events from corrupting later multi-turn conversations.

- **Changes Panel Consistency** — Fixed repeated edits to the same file so every modification appears in the Changes panel instead of only the first one.

## 0.2.0

### New Features

- **Independent Changes Panel** — Added a dedicated Changes sidebar panel so file modifications are easier to inspect during a conversation, while also reducing duplicate change entries.

- **Per-Turn Session Auto-Save** — The GUI now saves the current session after each completed turn, improving recovery and continuation across restarts.

### Improvements

- **Session Recovery Performance** — Optimized session recovery to make better use of cached state and reduce unnecessary reload work.

- **Frontend Architecture Cleanup** — Reorganized the source tree into feature-focused modules, split the webview HTML/CSS/JS into smaller units, and centralized session state and engine/API synchronization for easier maintenance.

- **History Rendering And Test Coverage** — Improved chat history rendering and expanded the automated test suite around the refactored GUI flows.

### Bug Fixes

- **Changes Panel Sync** — File changes produced by tool calls now stay in sync with the Changes panel instead of being missed or shown inconsistently.

## 0.1.2

### New Features

- **Sessions Sidebar** — Browse and resume saved sessions from the sidebar. A new "Sessions" tab sits alongside the legacy "Threads" tab, with a workspace filter toggle to show sessions from all workspaces or just the current one.

- **File Attachments** — The `/attach` command now opens a native file picker. Attach images, videos, PDFs, or any file to your message. Attachments are embedded directly into the conversation text.

- **Cross-Workspace Thread Resumption** — Loading a thread from a different workspace now automatically updates its workspace to the current one, preventing stalled conversations and misdirected output.

- **Auto-Save Threads as Sessions** — Completed conversations are automatically saved as sessions, making them available for cross-workspace resumption. Deduplication ensures each thread is saved only once.

- **Session Loading Error Handling** — Friendly error messages when a session is not found (404) or the server encounters an error, with automatic session list refresh on failure.

- **Skills Slash Command** — Added `/skills` command to list and manage available skills.

- **Runtime API Capability Detection** — GUI now probes the running TUI backend at startup to discover available API endpoints (undo, retry, snapshot restore). Features depending on unmerged upstream PRs are automatically disabled rather than failing at runtime.

- **TUI Version Display** — The status bar now shows the connected TUI backend version, helping users and maintainers understand the runtime environment at a glance.

- **Improved Unavailable-Feature UX** — Undo, Retry, and Revert buttons now show a distinct "unavailable" visual style (dashed border, muted colors) with a reliable custom tooltip explaining why the feature is not available, replacing unreliable native `title` behavior.

### Improvements

- **Trust Mode Consistency** — Yolo mode now correctly sets both `trust_mode` and `auto_approve` flags. `/trust off` preserves these flags only when in yolo mode.

- **Session Save Compatibility** — `saveThreadAsSession()` now falls back to the mainline `POST /v1/sessions` endpoint when the `/v1/sessions/save-current` route is unavailable, preventing save failures on stock TUI builds.

- **i18n** — Added Chinese and English translations for sessions, workspace filter, file attachment labels, and unavailable-feature tooltips.

## 0.1.1

- Cross-platform support for Windows and Linux
- Updated documentation to reflect config namespace and vsix filename changes

## 0.1.0

- Renamed all references from codewhale to brotherwhale
- Initial release with CodeWhale branding

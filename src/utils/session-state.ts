/**
 * Unified session state for ChatProvider.
 *
 * Replaces the 20+ scattered instance variables that were manually
 * reset in handleNewThread(), loadThread(), loadSessionMessages(),
 * and cleanup(). A single reset() call now covers all fields.
 */

import type { ThreadRecord } from "../types";

export interface ContentBlock {
  type: "text" | "thinking" | "tool_call";
  content?: string;
  contentHtml?: string;
  toolCallIdx?: number;
}

export interface ToolCallInfo {
  name: string;
  displayName?: string;
  input: Record<string, unknown>;
  output?: string;
  status: "pending" | "running" | "complete" | "error" | "awaiting_approval";
  approvalId?: string;
  approvalSummary?: string;
  /** How a call that ended badly ended, when the engine said more than
   *  "error". An interrupted or canceled call is not a failure — the user or
   *  a newer turn ended it — and the row says which instead of claiming the
   *  tool broke. `status` stays `"error"` for all three so every existing
   *  terminal-state check keeps working; this field refines the label. */
  terminalState?: "failed" | "interrupted" | "canceled";
  /** The engine's own sentence for why the call produced no result.
   *
   *  A failed tool usually answers with its error text (`output`), but a call
   *  that was ended before it answered has no result at all: its record keeps
   *  the arguments it started with, and the reason lives on the turn. The
   *  card draws this instead of staying silent under a red status. */
  failureReason?: string;
  /** The engine's own shell status for the call (`Completed`, `TimedOut`,
   *  `Killed`, ...). `TimedOut` and `Killed` are outcomes a red dot alone
   *  cannot tell apart from a command that ran and exited non-zero. */
  shellStatus?: string;
  exitCode?: number | null;
  durationMs?: number;
  itemId?: string;
  /** The engine's own id for this call: `metadata.tool_use_id` in a rebuilt
   *  transcript, the `tool.id` of a live `item.started` envelope. It is the
   *  identity the engine labels the call's `tool:<call_id>` and
   *  `post-tool:<call_id>` workspace restore points with, so it is what a
   *  question about *this call's own* file changes has to be asked with. */
  callId?: string;
  /** The command a background shell task is running, for the call that polls
   *  it (`task_shell_wait`).
   *
   *  A poll's own arguments name only a task id, so the card could say
   *  "Shell task · running..." and nothing about what was running — a test
   *  suite and a dev server looked identical. The command is the one the task
   *  was started with: the engine reports it back on the poll's result, and
   *  the view also keeps it from the call that started the task. */
  taskCommand?: string;
  fileChange?: FileChangeInfo;
  /** Every change a command this call ran made in its workspace span, one
   *  record per path.
   *
   *  A file tool reports one change — its own edit — so `fileChange` holds it.
   *  A shell command's writes are not a tool edit at all: the engine records
   *  them as the difference between the restore points bracketing the call,
   *  which can name any number of paths, and there is no `metadata.mutation`
   *  to hang a single record on. They live here instead, and the card draws one
   *  file-change card per entry. */
  fileChanges?: FileChangeInfo[];
}

/**
 * One recorded change to one file.
 *
 * A record describes a single tool call's edit, never a running total for the
 * path: the panel lists what each call did, and reverting one of them must
 * leave the others reviewable. Per-file statistics are summed where they are
 * displayed (the sidebar's summary row), not stored.
 */
export interface FileChangeInfo {
  filePath: string;
  changeType: "created" | "modified" | "deleted";
  addedLines: number;
  removedLines: number;
  diff?: string;
  /** Position of this change within its file's history, counting only the
   *  changes that carry a diff (0-based). Rebuilding a change's before/after
   *  content walks the file's later changes back from what is on disk, so each
   *  change needs its own index. Assigned by `reindexFileChanges`. */
  changeIndex?: number;
  /** Engine call id of the tool call this record describes, when the runtime
   *  published one. The engine snapshots the whole workspace as
   *  `tool:<call_id>` before every file-modifying call, and the file-revert
   *  endpoint requires the client to name *that* snapshot — it never guesses
   *  "the newest snapshot that differs", because an unrelated newer snapshot
   *  can erase the user's later edits while leaving this change in place. */
  callId?: string;
  /** `sha256:<hex>` of the bytes this record was built from, or `absent` when
   *  the panel saw the file deleted. Sent as `expected_hash`, so the engine can
   *  tell "the file moved since the panel showed it" apart from "restore as
   *  reviewed". Captured when the change is recorded; records restored from an
   *  earlier session fall back to the current bytes at click time. */
  expectedHash?: string;
  toolName?: string;
  /** True when this record describes what a *command* the turn ran changed,
   *  rather than a file tool's own write.
   *
   *  It comes from the workspace restore points bracketing that one call, so
   *  it is the net difference of a time window: anything else that wrote the
   *  same workspace meanwhile is in it too, and snapshots see nothing under
   *  the paths they exclude (`.gitignore` entries, `node_modules/`, binary and
   *  media extensions). The card and the panel row say so rather than letting
   *  the change pass as an attributed edit. */
  fromCommand?: boolean;
  /** The change group (turn) this record belongs to, as a 1-based ordinal
   *  within the session's change list. The panel shows every turn's changes
   *  grouped by this number, so a record must know which turn produced it —
   *  the flat list is chronological but no longer turn-scoped. Assigned when
   *  the record is appended (`beginChangeTurn`). */
  turnIndex?: number;
}

/**
 * One turn that produced file changes, as the Changes panel groups them.
 *
 * `index` is the turn's ordinal within the session (1-based, matching the
 * conversation's turn order, not a renumbering of only the turns that changed
 * something): a reader looking at "Turn 4" can find the 4th turn. `label`
 * identifies the turn without reading the transcript — the user's own words,
 * clipped, empty for a turn the runtime started on its own.
 */
export interface ChangeTurnInfo {
  index: number;
  label: string;
  /** Engine id of the turn this group is, when the client knows it. Two views
   *  of one turn (a history rebuild, then the live stream that resumes it) name
   *  the same turn, so the second cannot open a duplicate section for it. */
  turnId?: string;
  /** Turn start, in ms. Absent for a live turn the client could not timestamp. */
  timestamp?: number;
  /** How many shell commands this turn ran.
   *
   *  Kept as the stand-in for rows a turn does not have: the panel lists a
   *  command's own changes like any other record (they come from the workspace
   *  restore points around that call), so this count is drawn **only** when a
   *  turn ran commands and none of their changes could be listed — a span the
   *  engine could not bound, a snapshot that has since been pruned, or a write
   *  to a path the snapshots exclude. Without it the group would be a header
   *  over nothing, and a command whose writes are invisible would read as a
   *  turn that changed nothing. */
  shellCommands?: number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  thinking?: string;
  contentHtml?: string;
  thinkingHtml?: string;
  toolCalls?: ToolCallInfo[];
  blocks?: ContentBlock[];
  status: "streaming" | "complete" | "error";
  timestamp: number;
  /** True when this user message was sent as mid-turn steering (TUI steer). */
  steered?: boolean;
  /** The skill this message was produced under, when the user armed one for
   *  it. The instruction itself is composed onto the wire (never into
   *  `content`); this is the name the bubble badges. Absent on a message that
   *  carried no skill, and on anything reconstructed from the engine's record
   *  — which stores the composed text and no such metadata. */
  skillName?: string;
  /** True when the runtime dropped this guidance before the model saw it
   *  (`turn.steer_dropped` — the turn moved on first). The words stay on
   *  screen where they were typed, labelled for what actually happened: a
   *  delivered steer they are not. */
  undelivered?: boolean;
  /** The conversation turn this bubble belongs to, numbered the way the
   *  Changes panel numbers its groups.
   *
   *  Stamped by the provider from the same counter `beginChangeTurn` opens
   *  groups with, so the message rail's dots and the panel's "Turn N" headers
   *  agree on which turn is which — including a steer, which is a second user
   *  bubble inside its turn, and a compaction, which consumes a number without
   *  leaving a bubble at all. Nothing in the webview counts user messages to
   *  guess it. Absent when no group was open for the bubble to belong to. */
  turnIndex?: number;
  /** The runtime turn this bubble *closes*, on a live thread's transcript.
   *
   *  Set only on the last assistant message of a turn: that bubble is the
   *  turn's end, and that is where the branch action belongs — branching keeps
   *  the turn it names, so the row sits under the answer a person is looking
   *  at rather than on the question above it. It is the anchor the action
   *  sends and the engine resolves against its own turn list, so the client
   *  never counts turns to guess which one was clicked. Absent in a viewed
   *  saved session, whose transcript is reconstructed from stored messages
   *  rather than from turns. */
  branchTurnId?: string;
  /** Per-turn usage, stamped onto a turn's final assistant message so the
   *  reloaded view shows the same ↑/↓ token chip as the live view. */
  usage?: {
    input_tokens: number;
    output_tokens: number;
  } | null;
  /** How long the turn this bubble closes took, in ms — the engine's own
   *  `TurnRecord.duration_ms`, stamped where `usage` is so a reloaded
   *  transcript reads the same figure the live one showed. Absent while a turn
   *  still runs (the status bar's clock ticks then) and for turns the engine
   *  never timed (queued, recovered, or a runtime older than the field). */
  durationMs?: number;
  /** When the turn this bubble closes finished, in epoch ms — the engine's own
   *  `TurnRecord.ended_at`.
   *
   *  Stamped beside `durationMs` so the meta line can close the turn with a
   *  date and a clock time, not merely a length: "3m12s" says how much work
   *  happened but not *when*, and a session's timeline needs both. Absent for
   *  turns the engine never ended on record (queued, recovered, or a runtime
   *  older than the field) and for transcripts rebuilt from a saved session,
   *  which stores messages rather than turn records. */
  completedAt?: number;
  /** The compaction handoff summary a note carries, when the engine has one for
   *  the thread. Rendered collapsed: it is the model's own record of the
   *  conversation before it, and it can run to thousands of words. */
  compactionSummary?: string;
}

export interface ChecklistItem {
  id: string;
  content: string;
  status: string;
}

/** A single step in an update_plan strategy, restored from session tool calls */
export interface StrategyStep {
  text: string;
  status: string;
}

export interface ActiveItem {
  kind: string;
  msgId: string;
  toolCallName?: string;
  toolCallIdx?: number;
  blockIdx?: number;
}

export interface UserInputState {
  threadId: string;
  /** The turn that asked, kept so a rebuilt transcript can put the question
   *  back under the message it belongs to without asking the engine again. */
  turnId?: string;
  questions: Array<{
    header: string;
    id: string;
    question: string;
    options: Array<{ label: string; description: string }>;
    /** Ticked rather than answered: the reply carries one answer per selected
     *  option, and only a confirm step sends it. */
    multi_select?: boolean;
    allow_free_text?: boolean;
  }>;
  answers: Array<{ id: string; label: string; value: string }>;
  answeredQuestions: Set<string>;
}

export interface SessionStats {
  sessionCostUsd: number;
  sessionCostCny: number;
  /** Monotonic high-water mark for displayed cost — survives session
   *  restarts so the UI never shows a lower total than previously seen
   *  (mirrors TUI's displayed_cost_high_water, ui.rs:9560-9567). */
  displayedCostHighWaterUsd: number;
  displayedCostHighWaterCny: number;
  lastCacheHitTokens: number;
  lastCacheMissTokens: number;
  lastInputTokens: number;
  lastOutputTokens: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  /** Cumulative input tokens across all turns (for display parity with
   *  TUI's session.total_tokens, ui.rs:9549). */
  totalTokens: number;
  /** Cumulative turn duration in seconds (mirrors TUI's
   *  cumulative_turn_duration, ui.rs:9573). */
  cumulativeTurnSecs: number;
}

// ── Session State ──

export interface SessionStateData {
  currentThread: ThreadRecord | null;
  viewingSessionId: string | null;
  /** Workspace a viewed session was recorded in. Its file tools recorded
   *  workspace-relative paths against *that* root, which is not necessarily
   *  the workspace currently open in VSCode. */
  viewingSessionWorkspace: string | null;
  /** Provider route a viewed session was saved on. A session that is only
   *  being *viewed* has no thread yet, so without this the toolbar described
   *  the picker's route while the conversation on screen would run on its own
   *  the moment a message resumed it. */
  viewingSessionProvider: string | null;
  viewingSessionProviderId: string | null;
  /** Model a viewed session was saved with. The toolbar's model chip and the
   *  route's model list both describe what is on screen, and for a viewed
   *  session that is this model — not the route's current default, which is
   *  what a lookup with no thread to read would fall back to. */
  viewingSessionModel: string | null;
  /** Session ID for auto-save — same thread always saves to the same session */
  currentSessionId: string | null;
  messages: ChatMessage[];
  lastEventSeq: number;
  currentTurnId: string | null;
  activeItems: Map<string, ActiveItem>;
  currentTextBlockIdx: number;
  currentThinkingBlockIdx: number;
  checklistItems: ChecklistItem[];
  checklistCompletionPct: number;
  /** Strategy steps from update_plan tool calls */
  strategySteps: StrategyStep[];
  turnFileChanges: FileChangeInfo[];
  /** Groups for `turnFileChanges`, in the order the turns began. A turn with no
   *  changes keeps its entry (later ordinals stay aligned with the
   *  conversation); the panel drops the empty ones at render time. */
  changeTurns: ChangeTurnInfo[];
  /** Ordinal of the change group currently being filled. 0 = none open; the
   *  next `beginChangeTurn` mints 1. */
  currentChangeTurn: number;
  stats: SessionStats;
  pendingApprovals: Map<string, ToolCallInfo>;
  pendingUserInputs: Map<string, UserInputState>;
  /** Cost snapshot from the original session, stashed by loadSessionMessages
   *  and restored after resumeSessionThread + loadThread (which zero stats
   *  because seeded turns have no usage data). Mirrors TUI's
   *  apply_loaded_session cost restoration. */
  pendingSessionCost: SessionCostSnapshot | null;
}

/** Cost fields restored from session.metadata.cost after resume. */
export interface SessionCostSnapshot {
  sessionCostUsd: number;
  sessionCostCny: number;
  subagentCostUsd: number;
  subagentCostCny: number;
  displayedCostHighWaterUsd: number;
  displayedCostHighWaterCny: number;
  totalTokens: number;
  cumulativeTurnSecs: number;
}

function createEmptyState(): SessionStateData {
  return {
    currentThread: null,
    viewingSessionId: null,
    viewingSessionWorkspace: null,
    viewingSessionProvider: null,
    viewingSessionProviderId: null,
    viewingSessionModel: null,
    currentSessionId: null,
    messages: [],
    lastEventSeq: 0,
    currentTurnId: null,
    activeItems: new Map(),
    currentTextBlockIdx: -1,
    currentThinkingBlockIdx: -1,
    checklistItems: [],
    checklistCompletionPct: 0,
    strategySteps: [],
    turnFileChanges: [],
    changeTurns: [],
    currentChangeTurn: 0,
    stats: {
      sessionCostUsd: 0,
      sessionCostCny: 0,
      displayedCostHighWaterUsd: 0,
      displayedCostHighWaterCny: 0,
      lastCacheHitTokens: 0,
      lastCacheMissTokens: 0,
      lastInputTokens: 0,
      lastOutputTokens: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalTokens: 0,
      cumulativeTurnSecs: 0,
    },
    pendingApprovals: new Map(),
    pendingUserInputs: new Map(),
    pendingSessionCost: null,
  };
}

/**
 * Manages session state with a single reset point.
 * All state transitions go through update() or direct property access.
 */
export class SessionStateStore {
  private state: SessionStateData = createEmptyState();

  /** Reset all session state to initial values */
  reset(): void {
    this.state = createEmptyState();
  }

  /** Get the mutable state object (for direct property access) */
  get data(): SessionStateData {
    return this.state;
  }

  /** Update specific fields of the state */
  update(patch: Partial<SessionStateData>): void {
    Object.assign(this.state, patch);
  }

  /** Update only the stats sub-object */
  updateStats(patch: Partial<SessionStats>): void {
    Object.assign(this.state.stats, patch);
  }

  /** Check if a thread is currently active */
  get hasActiveThread(): boolean {
    return this.state.currentThread !== null;
  }

  /** Check if viewing a saved session */
  get isViewingSession(): boolean {
    return this.state.viewingSessionId !== null;
  }
}

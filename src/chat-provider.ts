import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { SlashCommandHandler, HANDLERS, type SlashCommandContext } from "./commands/slash-command-handler";
import { getCommand } from "./commands/slash-commands";
import {
  CodeWhaleApiClient,
  CodeWhaleEngine,
  ProviderEntry,
  RuntimeApiCapabilities,
  RuntimeEvent,
  TaskRecord,
  ThreadRecord,
  TurnRecord,
  TurnItemRecord,
} from "./types";
import type {
  AgentRunRecord,
  TaskSummary,
  ThreadDetailResponse,
  CreateFleetRunRequest,
  ThreadSummary,
  ThreadGoal,
  WorkspaceSnapshotRef,
  CallChangesResponse,
} from "./types";
import { formatError, getErrorMessage, isApiNotFoundError, isTransientFetchError } from "./utils/error-handler";
import { promptWithAttachments as withAttachments } from "./utils/attachment-prompt";
import {
  providerEntryRouteKey,
  providerRouteKey,
  providerRouteSelectable,
} from "./utils/provider-route";
import { McpController } from "./chat-provider/mcp";
import { SkillController } from "./chat-provider/skills";
import { MemoryController } from "./chat-provider/memory";
import { FleetController } from "./chat-provider/fleet";
import { getWebviewHtml } from "./webview/webview-html";
import { renderMarkdown } from "./utils/markdown";
import { finalizeAssistantMessage, turnDurationMs, turnInstantMs, turnStartedAtMs } from "./utils/event-helpers";
import { formatCostAmount, resolveCostCurrency } from "./utils/cost-calculator";
import {
  MODE_LABELS,
  POSTURE_LABELS,
  POSTURE_WIRE,
  normalizeMode,
  normalizePosture,
  postureFromThread,
  startupPosture,
  type PermissionPosture,
  type TuiMode,
} from "./utils/modes";
import {
  parseDiffStats,
  parseDiffToSides,
  stripTurnMeta,
  isTurnMetaEnvelope,
  isInternalRuntimeHandoff,
  isInternalRuntimeHandoffText,
  reconstructOldContent,
  getDiffStateForIndex,
  extractRecordedEdits,
  reverseApplyRecordedEdits,
  formatRecordedEditsAsDiff,
  type RecordedEdit,
} from "./utils/diff-utils";
import { normalizePath, resolveRecordedFilePath } from "./utils/file-paths";
import { automationPermissionPatch } from "./utils/automation-edit";
import { loadInputHistory, pushInputHistory } from "./utils/input-history";
import {
  DRAFT_QUEUE_KEY,
  clearThreadQueue,
  setPromptAuto,
  dequeuePrompt,
  enqueuePrompt,
  loadMessageQueue,
  migrateThreadQueue,
  type QueuedAttachment,
  type QueuedPrompt,
  type QueuedSkill,
} from "./utils/message-queue";
import { loadLastThreadId, saveLastThreadId } from "./utils/last-thread";
import { imageBytesMatchMime, sniffImageMime } from "./utils/image-bytes";
import { defaultTasksDir, resolveTaskArtifactPath } from "./utils/task-paths";
import {
  extractCompactionSummary,
  isCompactionCheckpoint,
  compactionCheckpointBody,
  compactionCheckpointTextBody,
} from "./utils/compaction-summary";
import {
  playAttentionSound,
  playCompletionSound,
  playFailureSound,
  type CompletionCueKind,
} from "./utils/completion-sound";
import { MAX_EAGER_HASH_BYTES, sha256OfFile } from "./utils/file-hash";
import { t, webviewTranslations, currentLocale } from "./i18n";
import {
  buildSkillActivationInstruction,
  buildSkillSteerInstruction,
  composeSkillSteerPrompt,
  composeSkillTurnPrompt,
} from "./utils/skill-activation";
import { ConfigPanel } from "./config-panel";
import {
  SessionStateStore,
  type ChatMessage,
  type ContentBlock,
  type ToolCallInfo,
  type FileChangeInfo,
  type ChangeTurnInfo,
  type StrategyStep,
  type SessionCostSnapshot,
  type UserInputState,
} from "./utils/session-state";
import {
  friendlyToolName,
  isFileChangeTool,
  isShellTool,
  isShellTaskPollTool,
  backgroundTaskIdFromInput,
  shellCommandFromInput,
  extractFilePath,
  extractToolNameFromSummary,
  buildApprovalSummary,
  toolCallIdFromMetadata,
  toolDetailIsArguments,
  toolOutcomeFacts,
  toolTerminalState,
  toolCardStatusFromItemStatus,
  detectFileChange,
} from "./utils/tool-utils";


function mergeThreadRecord(
  current: ThreadRecord,
  updated: Partial<ThreadRecord> | undefined,
  fallback: Partial<ThreadRecord> = {},
): ThreadRecord {
  return {
    ...current,
    ...fallback,
    ...(updated || {}),
  };
}

/** One prompt compared across two transcripts of the same conversation.
 *
 *  A saved document and the Runtime's turn items describe the same turns but
 *  are not the same bytes: one carries the engine's metadata block inline, the
 *  other keeps it on the item. Collapsing runs of whitespace is enough to make
 *  the two agree on the prompt itself without pretending they are identical. */
function promptMatchKey(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The webview sends back the run card it drew; accept only something shaped
 *  like a run record, so a malformed payload cannot stand in for the engine's
 *  own answer. */
function isAgentRunRecord(value: unknown): value is AgentRunRecord {
  if (!value || typeof value !== "object") return false;
  const spec = (value as { spec?: unknown }).spec;
  return !!spec && typeof spec === "object";
}

/** A run is addressed by its run id, or by its worker id for records that
 *  predate run ids — the same rule the runtime's own lookup uses. */
function agentRunAnswers(record: AgentRunRecord, runId: string): boolean {
  const spec = record.spec;
  const effective = spec.run_id || spec.worker_id;
  return effective === runId || spec.worker_id === runId;
}

/** Which of a conversation's user prompts were mid-turn steering.
 *
 *  `steered` is false for the turn's own opening prompt and true for every
 *  later `user_message` item inside that turn; `undelivered` marks one the
 *  runtime discarded before the model saw it. */
type SteerMark = { text: string; steered: boolean; undelivered: boolean };

/** A skill held for a message not yet sent: the name the chip and the bubble
 *  badge show, and the `SKILL.md` body the wire prompt is composed from. The
 *  composed instruction itself is built per path — see `armedSkill`. */
type ArmedSkill = { name: string; body: string };

/**
 * One pending attachment. `previewUrl` is a transient thumbnail payload: it is
 * delivered to the webview once in its own message (see
 * `announceAttachmentPreview`) and deliberately kept out of the
 * `attachmentsChanged` list, which is re-published on every add / remove /
 * send.
 */
interface AttachmentRecord {
  id: string;
  kind: string;
  path: string;
  name: string;
  previewUrl?: string;
}

/**
 * One block of a saved session's message content, as the document stores it.
 *
 * The runtime writes these, not this client, so the shape is read defensively:
 * an expanded `[Attached image: …]` attachment arrives as a `null` entry, and a
 * block's `type` is whatever the runtime wrote. Fields are optional because a
 * reader may only look at the ones its own branch needs.
 */
interface SessionContentBlock {
  type: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string;
  content_blocks?: Array<{ type: string; text?: string }>;
  is_error?: boolean;
}

/**
 * Lightweight per-thread runtime cursor for a thread the view is not showing.
 * The runtime owns the turn (runtime_threads.rs owns the turn lifecycle), so
 * this only tracks what the rail badge, the auto-save target and the "is it
 * still busy" decision need while the user works elsewhere.
 */
interface BackgroundThreadState {
  lastEventSeq: number;
  currentTurnId: string | null;
  running: boolean;
  attention: number;
  /** Whether `attention` has already been announced by the cue. The count
   *  itself cannot answer that: a watcher event optimistically raises it too,
   *  and the runtime emits `approval.required` for calls it resolves itself.
   *  Only the summary's authoritative count rings the cue, once per waiting
   *  spell — cleared when the count reaches zero. */
  attentionAnnounced: boolean;
  /** Auto-save in-place target (same thread → same session). */
  sessionId: string | null;
  goal: ThreadGoal | null;
  goalChecked: boolean;
}

/** One runtime `turn.usage` receipt: a single model call's usage, priced on
 *  the route that served it when that route could price it. */
interface StepUsageReceipt {
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
  };
  billed_prompt_tokens?: number;
  cost?: { usd?: number; cny?: number } | null;
}

/** A thread's running figure for the turn in flight. */
interface LiveTurnUsage {
  /** The turn this figure describes; a different turn starts a new figure. */
  turnId: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  costUsd: number;
  costCny: number;
}

/** What one thread's context chip is drawn from. Every field is nullable
 *  because a route that cannot bound its window proves none of them. */
interface ThreadContextReading {
  /** The engine's estimate of the prompt it would send next. */
  inputTokens: number | null;
  /** The prompt size the provider billed for the newest step. */
  billedTokens: number | null;
  /** The route's window — the only thing a percentage can be taken against. */
  windowTokens: number | null;
}


export class ChatProvider implements vscode.WebviewViewProvider, SlashCommandContext {
  public static readonly viewType = "brotherwhale.chat";

  /**
   * Socket timeout for `GET /v1/threads/summary`.
   *
   * The runtime builds every summary row from a full thread-detail read, so
   * this endpoint costs roughly a quarter-second per thread (25.4s at 72
   * threads, 189MB store, measured 2026-09-17). It needs real headroom over
   * that — the point of this constant is that the timeout should not be the
   * thing that breaks the rail.
   */
  private static readonly THREAD_SUMMARY_TIMEOUT_MS = 60_000;
  /** How long to wait before reopening a dropped event stream, by consecutive
   *  failure. The first retry is nearly immediate (a socket reset by an engine
   *  that is still there); the tail is long enough to stop hammering one that
   *  is not, without giving up on it. */
  private static readonly EVENT_STREAM_RETRY_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000];
  /** Failures in a row before a drop is worth telling the reader about. One or
   *  two are routine; a stream that has not delivered anything across five
   *  retries is not. */
  private static readonly EVENT_STREAM_REPORT_AFTER = 5;
  /** How many call-change reads may be in flight at once. Each one is a local
   *  read, but a long session asks for a few dozen of them at the same
   *  instant, and a runtime that was momentarily busy — or restarting — reset
   *  the whole burst. Four keeps the pipe full without stacking a wall of
   *  sockets in front of an engine that has just come back. */
  private static readonly CALL_CHANGE_CONCURRENCY = 4;

  /** How long the optional steer-provenance read may take before a viewed
   *  session opens without its steer badges. A badge is never worth delaying a
   *  conversation, so this is short and the miss is silent: no marks is the same
   *  state as a session whose thread is gone. */
  private static readonly STEER_MARKS_TIMEOUT_MS = 5_000;

  /** Fetch attempts per refresh. Only a transient (connection-level) failure
   *  is retried inside `fetchThreadSummaries`; a timeout is not. */
  private static readonly THREAD_LIST_ATTEMPTS = 2;

  /** Rows the Sessions rail asks for while it shows active records only. */
  private static readonly SESSION_LIST_LIMIT = 100;

  /** Rows it asks for once archived records are included.
   *
   *  Archived records outnumber active ones on a long-lived machine (that is
   *  what `MAX_SESSIONS = 50` does to a store shared by every workspace), so
   *  the active-only limit would cut the archive off partway and the rail
   *  would offer a filter that hides most of what it names. The route clamps at
   *  500; asking for the clamp is what makes the view complete. */
  private static readonly SESSION_LIST_ARCHIVED_LIMIT = 500;

  private view?: vscode.WebviewView;
  public readonly api: CodeWhaleApiClient;
  public readonly engine: CodeWhaleEngine;
  private sessionState = new SessionStateStore();
  private slashHandler: SlashCommandHandler;
  private eventController: AbortController | null = null;
  /** A stream that dropped is reopened after this many milliseconds; the delay
   *  grows with consecutive failures and resets on the first event. */
  private eventStreamRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Consecutive dropped streams since the last event arrived. */
  private eventStreamFailures = 0;
  /** Whether the current run of failures has already been reported. The retry
   *  keeps going after it, so the message is said once per outage rather than
   *  once per attempt. */
  private eventStreamErrorReported = false;
  /** The thread the last-opened stream was for. Held separately from
   *  `currentThread` because a retry fires later, and it must reopen the
   *  conversation it was scheduled for rather than whichever one is on screen
   *  by then — or nothing at all if the view has moved on. */
  private eventControllerThreadId: string | null = null;
  private taskRefreshTimer: ReturnType<typeof setInterval> | null = null;
  private taskDetailRefreshTimer: ReturnType<typeof setInterval> | null = null;
  private activeTaskDetailId: string | null = null;
  private _disposables: vscode.Disposable[] = [];
  private currentAttachments: AttachmentRecord[] = [];
  /** Monotonic source of attachment ids; see AttachmentRecord. */
  private attachmentSeq = 0;
  private showAllWorkspaces: boolean = false;
  /** Whether the Sessions rail also lists archived records.
   *
   *  The engine hides them unless `include_archived` asks, and they are not
   *  rare — the store's cap archives every transcript past 50 active ones. On
   *  a workspace whose sessions have all aged out the rail therefore read "no
   *  conversations" over a full history. The toggle in the rail's search bar
   *  is the only thing that sets this; it changes the query, never a record. */
  private showArchivedSessions: boolean = false;
  /** Fallback workspace from the TUI, used when VS Code has no folder open. */
  private tuiWorkspace: string | null = null;
  /** The engine's verdict on this workspace (project skills, commands, hooks,
   *  MCP servers, context). `null` means it could not be read — either the
   *  engine is unreachable or it predates the field — and the panel shows no
   *  banner for a verdict nobody reported. Only `false` is actionable. */
  private workspaceTrusted: boolean | null = null;
  /** Whether the engine answers `workspace_trusted` at all. A `false` verdict
   *  on an engine with no write route would render a button that 404s, so the
   *  banner is gated on the engine being able to honour it. */
  private engineReportsWorkspaceTrust = false;
  /** Monotonic task-list refresh token used to drop stale async enrichment results. */
  private taskListRefreshToken: number = 0;
  /** Monotonic thread-list refresh token. The summary endpoint takes ~25s on a
   *  large store, so overlapping refreshes (sidebar opens, watcher errors) do
   *  finish out of order and a stale list must not clobber a newer one. */
  private threadListRefreshToken: number = 0;
  /** The same guard for the Memos panel: every queue mutation republishes it,
   *  and the title lookup is an async round trip, so an older answer must not
   *  land on top of a newer one. */
  private memosPanelRefreshToken: number = 0;
  /** The same guard for the Sessions rail. It has one more reason to need it:
   *  the archive toggle can be clicked twice while the first listing is still
   *  in flight, and the two answers land in either order. Whichever pass owns
   *  the rail is the one whose query the rows were asked for. */
  private sessionListRefreshToken: number = 0;
  private runtimeVersion: string | null = null;
  /** Cached provider list from `GET /v1/providers`. Refreshed on init and
   * after the active provider changes so the webview picker stays in sync. */
  private providersCache: ProviderEntry[] | null = null;
  /** The last model catalog `GET /v1/providers/{id}/models` answered for a
   *  route, keyed the way a route is (\`model_provider_id || id\`). Kept so
   *  `/model` can tell, synchronously and before it writes anything, whether
   *  the route on screen is *known* to serve the id it was handed. A stale
   *  entry only ever allows — it is never the reason a model is refused — so
   *  a route whose catalog changed underneath keeps passing ids through to the
   *  provider, which is the same answer the engine would give. */
  private routeModelCatalogs = new Map<string, readonly string[]>();
  /** Active provider id (mirrors `GuiConfigResponse.provider`). Used to
   * render the picker's selected value without waiting for a config refresh. */
  private currentProvider: string | null = null;
  /** Exact configured id of the active route, when the catalog reports one —
   * the `model_provider_id` that distinguishes two user-defined
   * `[providers.<name>]` routes from each other, both of which report the
   * generic `custom` id. Null when the route has no exact id (the legacy
   * root-level custom route) or the runtime predates the field. */
  private currentProviderId: string | null = null;
  private apiCapabilities: RuntimeApiCapabilities = {
    saveSession: false,
    threadUndo: false,
    threadPatchUndo: false,
    threadRetry: false,
    turnSteer: false,
    snapshotList: false,
    snapshotRestore: false,
    threadUsage: false,
    threadContext: false,
    threadFileRevert: false,
    threadForkAtTurn: false,
    callChanges: false,
    skillLifecycle: false,
    skillDetail: false,
    mcpServerManagement: false,
    memory: false,
  };

  /** The skill armed for the next outgoing message, if any. Set by `/skill
   *  <name>` (and the Skills panel's Activate action) and consumed — once —
   *  by whichever path the next message takes: a send composes it for a new
   *  turn, a steer for the running one, and a parked memo carries it until it
   *  runs. Holding it here rather than in the webview keeps the composition on
   *  the host, where the send path already is: a webview reload must not
   *  silently disarm a skill, and a message sent by any other route (a task
   *  kickoff, a restored draft) must not miss it.
   *
   *  The body is stored rather than a pre-composed instruction because the
   *  closing sentence differs by path — a fresh turn answers "the user's
   *  request", a steer addresses guidance inside a turn already running. */
  private armedSkill: ArmedSkill | null = null;

  /** One shell call whose own file changes the engine reported.
   *
   *  Keyed by the engine's call id (`metadata.tool_use_id` / the live
   *  `tool.id`), which is also the id on the call's `tool:` and `post-tool:`
   *  restore points — the only identity under which a shell command's writes
   *  are attributable at all, since a shell call produces no
   *  `metadata.mutation` for them. The thread and turn ids are remembered here
   *  rather than read from `currentThread` when the answer arrives, so a
   *  request cannot be sent for the wrong thread after the user moves on. */
  private shellCallRefs = new Map<string, { threadId: string | null; turnId: string | null }>();
  /** Paths a call's `post-tool` receipt recorded, by call id. Filled from the
   *  live `turn.workspace_snapshot` events and from a thread's
   *  `workspace_snapshots` on rebuild, which is what makes a card's first paint
   *  possible before — or without — the newer call-change route. */
  private shellCallPaths = new Map<string, string[]>();
  /** Calls whose full change records have been fetched, and calls with such a
   *  fetch in flight. Together they make the enrichment one request per call. */
  private shellCallsEnriched = new Set<string>();
  private shellCallsInFlight = new Set<string>();
  /** Calls waiting for a turn at the read below. A rebuilt transcript names
   *  every command it ran, so the demand arrives in one burst; the queue is
   *  what turns that burst into a few requests at a time. */
  private shellCallQueue: string[] = [];
  private shellCallsActive = 0;
  /** Bumped whenever the change records are dropped for a rebuild. A read that
   *  was already in flight when that happened describes a conversation this
   *  view no longer shows, so its answer is discarded rather than written into
   *  the new transcript's records. */
  private changeGeneration = 0;
  /** Which webview the transcript in `messages` was last delivered to, and for
   *  which thread. A rebuild is owed when the view is a new one (a reload has
   *  no DOM of its own) or the conversation changed — not when the host has
   *  just rebuilt this very conversation for this very view. */
  private deliveredTranscript: { threadId: string; generation: number } | null = null;
  /** Bumped by every `webviewReady`, so a transcript delivered to the previous
   *  view is never mistaken for one the current view holds. */
  private webviewGeneration = 0;
  /** How many wholesale rebuilds are currently suppressing the panel's
   *  per-change publish, and whether one was suppressed since the last flush. */
  private changesPanelBatchDepth = 0;
  private changesPanelFlushPending = false;
  /** Background shell tasks this view can name: `task_id` → the command the
   *  task runs.
   *
   *  A poll (`task_shell_wait`) is called with a task id and a timeout and
   *  nothing else, so a card built from its arguments could only say that
   *  *some* shell task was running — a test suite, a build and a dev server
   *  looked the same. Two calls can each teach the pairing: the call that
   *  started the task (its input holds the command, its result the `task_id`)
   *  and any poll of it (the engine returns both in the result metadata). A
   *  task started before this view was watching is named from its first poll.
   *  Keyed per transcript: task ids are only meaningful within a session. */
  private shellTaskCommands = new Map<string, string>();
  // Guard to prevent concurrent autoSaveSession calls.  When multiple
  // turn.completed events fire in quick succession (e.g. SSE reconnection
  // replaying buffered events) and currentSessionId is null, each call
  // would create a new session on the server, producing duplicates.
  private autoSaveInProgress = false;
  /** True while a memo parked as automatic is being dispatched by the end of
   *  the turn above it. Reconnect replays can deliver the same
   *  `turn.completed` more than once, and a second dispatch would run the
   *  memo twice. */
  private autoDispatchInFlight = false;
  /** True while an action this client started is replacing the conversation on
   *  screen — fork, undo, retry. It is both the single-flight guard (one click
   *  must not start the same swap twice) and the reason the webview holds the
   *  controls that act on a conversation: while the swap is in flight, a
   *  message or a second action has no destination that is still true when it
   *  lands. */
  private hostOperationInFlight = false;
  private readonly textArtifactPreviewStore = new Map<string, { content: string; language?: string }>();

  /** The engine's MCP servers: list, mutate, review imports. */
  private readonly mcp: McpController;

  /** The engine's skills: list, toggle, activate, install, mutate, audit. */
  private readonly skills: SkillController;

  /** The engine's native memory store, read and reviewed through the Lens. */
  private readonly memory: MemoryController;

  /** Managed multi-agent runs: the list, and the one open in the panel. */
  private readonly fleet: FleetController;

  // ── Background (non-viewed) thread support ──
  // The runtime owns every turn: it keeps running server-side when the
  // client switches away (runtime_threads.rs owns the turn lifecycle). The
  // GUI parks the outgoing thread here and keeps a lightweight per-thread
  // SSE watch so badges, notifications, and auto-save stay live.

  /** Lightweight runtime cursor for a thread that is not the current view. */
  private backgroundThreads = new Map<string, BackgroundThreadState>();
  /** The goal of the thread the view is on, as last read by refreshGoal().
   *  parkCurrentThread() reads it: an Active goal keeps the runtime working on
   *  that thread after the view leaves — the continuations are armed by the
   *  runtime, not by this stream — so the goal alone needs a watch, including
   *  between two passes when no turn is in flight. */
  private currentGoal: ThreadGoal | null = null;
  /** One SSE subscription per watched background thread. */
  private watchControllers = new Map<string, AbortController>();
  /** User inputs pending on background threads, answerable cross-thread
   *  (`POST /v1/user-input/{threadId}/{inputId}` names the thread). Unlike
   *  sessionState.pendingUserInputs this map survives view switches. */
  private backgroundUserInputs = new Map<string, UserInputState>();
  /** Debounced thread-list refresh driven by watcher events. */
  private threadListRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  /** True while a summary fetch is in flight, so a quiet discovery pass can
   *  yield to it instead of superseding the refresh that owns the rail. */
  private threadListFetchInFlight = false;
  /** The session-list read in flight, and the filters it was asked for. The
   *  startup read and the handshake that follows it ask for the same list; on
   *  a long history that list is tens of megabytes, and both would read and
   *  decode all of it to publish the same rows. */
  private sessionListInFlight: { key: string; promise: Promise<void> } | null = null;
  /** Slow discovery sweep for attention nothing is watching yet. Chained, never
   *  fixed-interval, and cleared with the view. */
  private attentionDiscoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private attentionDiscoveryActive = false;
  /** Threads with an in-flight background auto-save. */
  private backgroundSavingThreads = new Set<string>();
  /** The mode the turn in `currentTurnId` was started with, used only when the
   *  runtime does not report a mode on the turn record itself (see `turnMode`). */
  private activeTurnMode: { turnId: string; mode: TuiMode } | null = null;
  /** Turn ids belonging to a manual context compaction. A compaction runs as an
   *  ordinary runtime turn, but it is not a conversation turn: its
   *  `turn.completed` must not re-finalize the last answer (which would stamp
   *  the compaction's usage — and, in Plan mode, its plan-approval action — onto
   *  a message the user already has). Populated from the accepted compact call
   *  and drained when that turn ends. */
  private compactionTurns = new Set<string>();

  /** Turn ids already rolled into `cumulativeTurnSecs`.
   *
   *  A reconnecting stream can deliver a turn's completion twice — the same
   *  replay that made `autoSaveInProgress` necessary — and adding its length
   *  again would inflate the worked clock with seconds already counted. A turn
   *  id is unique per conversation, so remembering the ids is what makes the
   *  roll idempotent; `loadHistory` registers a thread's finished turns too,
   *  so a completion replayed after a rebuild is recognised. Display-only,
   *  never persisted, and emptied whenever the conversation's stats reset. */
  private countedTurnSecs = new Set<string>();

  /** Each thread's in-flight turn usage, accumulated from the runtime's
   *  per-call `turn.usage` receipts so the status bar moves while a long
   *  agentic turn runs instead of only when it ends.
   *
   *  Keyed by thread, not held as one running total, because a conversation
   *  can be parked to the background with its turn still going: the runtime
   *  persists a turn's usage only when the turn ends, so `GET .../usage`
   *  cannot restore this figure. Coming back to a thread therefore resumes its
   *  running number instead of starting again from the settled total. `turnId`
   *  names the turn the figure belongs to, so the next turn starts fresh.
   *
   *  Display-only: `turn.completed` drops the entry and the settled totals
   *  replace it, so nothing is counted twice. Never persisted. */
  private liveTurnUsageByThread = new Map<string, LiveTurnUsage>();

  /** Each thread's context-window reading: the engine's estimate taken between
   *  turns, the provider-billed prompt of the newest step, and the route's
   *  window. Keyed by thread for the same reason as the usage above — a parked
   *  conversation's reading must still describe it when the view returns, and
   *  must never describe a different one in the meantime. */
  private contextByThread = new Map<string, ThreadContextReading>();

  // Convenience accessors for session state
  public get currentThread(): ThreadRecord | null { return this.sessionState.data.currentThread; }
  public set currentThread(v: ThreadRecord | null) { this.sessionState.data.currentThread = v; }
  private get viewingSessionId(): string | null { return this.sessionState.data.viewingSessionId; }
  private set viewingSessionId(v: string | null) {
    this.sessionState.data.viewingSessionId = v;
    // The viewed route describes exactly the session being viewed: with no
    // session there is nothing on screen for it to describe, and a leftover
    // value would name a route the next message will not use. Cleared here so
    // every path that leaves a session (resume, delete, 新建会话) is covered by
    // one rule rather than five.
    if (v === null) {
      this.sessionState.data.viewingSessionProvider = null;
      this.sessionState.data.viewingSessionProviderId = null;
      this.sessionState.data.viewingSessionModel = null;
    }
  }
  private get viewingSessionWorkspace(): string | null { return this.sessionState.data.viewingSessionWorkspace; }
  private set viewingSessionWorkspace(v: string | null) { this.sessionState.data.viewingSessionWorkspace = v; }
  private get viewingSessionProvider(): string | null { return this.sessionState.data.viewingSessionProvider; }
  private set viewingSessionProvider(v: string | null) { this.sessionState.data.viewingSessionProvider = v; }
  private get viewingSessionProviderId(): string | null { return this.sessionState.data.viewingSessionProviderId; }
  private set viewingSessionProviderId(v: string | null) { this.sessionState.data.viewingSessionProviderId = v; }
  private get viewingSessionModel(): string | null { return this.sessionState.data.viewingSessionModel; }
  private set viewingSessionModel(v: string | null) { this.sessionState.data.viewingSessionModel = v; }
  private get currentSessionId(): string | null { return this.sessionState.data.currentSessionId; }
  private set currentSessionId(v: string | null) { this.sessionState.data.currentSessionId = v; }
  private get pendingSessionCost(): SessionCostSnapshot | null { return this.sessionState.data.pendingSessionCost; }
  private set pendingSessionCost(v: SessionCostSnapshot | null) { this.sessionState.data.pendingSessionCost = v; }
  public get messages(): ChatMessage[] { return this.sessionState.data.messages; }
  public set messages(v: ChatMessage[]) { this.sessionState.data.messages = v; }
  private get lastEventSeq(): number { return this.sessionState.data.lastEventSeq; }
  private set lastEventSeq(v: number) { this.sessionState.data.lastEventSeq = v; }
  private get currentTurnId(): string | null { return this.sessionState.data.currentTurnId; }
  private set currentTurnId(v: string | null) { this.sessionState.data.currentTurnId = v; }
  private get pendingApprovals(): Map<string, ToolCallInfo> { return this.sessionState.data.pendingApprovals; }
  private get pendingUserInputs() { return this.sessionState.data.pendingUserInputs; }
  /** Approval ids whose attention cue has already been rung, so a re-delivered
   *  request is not a second reason to interrupt the user. It is keyed on the
   *  request and not read off `pendingApprovals`: a request whose tool row never
   *  made it into the conversation (see `postPendingPrompts`) has no entry
   *  there, and would otherwise ring again on every re-delivery. Retiring the
   *  approval forgets it, which is what makes the next request audible. */
  private announcedApprovals = new Set<string>();
  /** Tool cards whose call the engine settled without an answer, each with the
   *  turn that settled it.
   *
   *  Those items carry no reason of their own, so the turn's terminal `error`
   *  is backfilled onto them — but only onto cards settled by *that* turn. A
   *  card from an earlier turn failed for its own reason, and a turn that
   *  never completes (the user switched threads mid-run) leaves its entries
   *  behind; the turn id is what keeps either from inheriting another turn's
   *  sentence. Drained at `turn.completed`. */
  private endedToolCards = new Map<ToolCallInfo, string>();
  private get activeItems() { return this.sessionState.data.activeItems; }
  private get currentTextBlockIdx(): number { return this.sessionState.data.currentTextBlockIdx; }
  private set currentTextBlockIdx(v: number) { this.sessionState.data.currentTextBlockIdx = v; }
  private get currentThinkingBlockIdx(): number { return this.sessionState.data.currentThinkingBlockIdx; }
  private set currentThinkingBlockIdx(v: number) { this.sessionState.data.currentThinkingBlockIdx = v; }
  private get checklistItems() { return this.sessionState.data.checklistItems; }
  private set checklistItems(v: { id: string; content: string; status: string }[]) { this.sessionState.data.checklistItems = v; }
  private get checklistCompletionPct(): number { return this.sessionState.data.checklistCompletionPct; }
  private set checklistCompletionPct(v: number) { this.sessionState.data.checklistCompletionPct = v; }
  private get strategySteps(): StrategyStep[] { return this.sessionState.data.strategySteps; }
  private set strategySteps(v: StrategyStep[]) { this.sessionState.data.strategySteps = v; }
  private get turnFileChanges(): FileChangeInfo[] { return this.sessionState.data.turnFileChanges; }
  private set turnFileChanges(v: FileChangeInfo[]) { this.sessionState.data.turnFileChanges = v; }
  private get changeTurns(): ChangeTurnInfo[] { return this.sessionState.data.changeTurns; }
  private set changeTurns(v: ChangeTurnInfo[]) { this.sessionState.data.changeTurns = v; }
  private get currentChangeTurn(): number { return this.sessionState.data.currentChangeTurn; }
  private set currentChangeTurn(v: number) { this.sessionState.data.currentChangeTurn = v; }
  public get sessionCostUsd(): number { return this.sessionState.data.stats.sessionCostUsd; }
  public set sessionCostUsd(v: number) { this.sessionState.data.stats.sessionCostUsd = v; }
  public get sessionCostCny(): number { return this.sessionState.data.stats.sessionCostCny; }
  public set sessionCostCny(v: number) { this.sessionState.data.stats.sessionCostCny = v; }
  public get displayedCostHighWaterUsd(): number { return this.sessionState.data.stats.displayedCostHighWaterUsd; }
  public set displayedCostHighWaterUsd(v: number) { this.sessionState.data.stats.displayedCostHighWaterUsd = v; }
  public get displayedCostHighWaterCny(): number { return this.sessionState.data.stats.displayedCostHighWaterCny; }
  public set displayedCostHighWaterCny(v: number) { this.sessionState.data.stats.displayedCostHighWaterCny = v; }
  public get totalTokens(): number { return this.sessionState.data.stats.totalTokens; }
  public set totalTokens(v: number) { this.sessionState.data.stats.totalTokens = v; }
  public get cumulativeTurnSecs(): number { return this.sessionState.data.stats.cumulativeTurnSecs; }
  public set cumulativeTurnSecs(v: number) { this.sessionState.data.stats.cumulativeTurnSecs = v; }
  public get lastCacheHitTokens(): number { return this.sessionState.data.stats.lastCacheHitTokens; }
  public set lastCacheHitTokens(v: number) { this.sessionState.data.stats.lastCacheHitTokens = v; }
  public get lastCacheMissTokens(): number { return this.sessionState.data.stats.lastCacheMissTokens; }
  public set lastCacheMissTokens(v: number) { this.sessionState.data.stats.lastCacheMissTokens = v; }
  public get lastInputTokens(): number { return this.sessionState.data.stats.lastInputTokens; }
  public set lastInputTokens(v: number) { this.sessionState.data.stats.lastInputTokens = v; }
  public get lastOutputTokens(): number { return this.sessionState.data.stats.lastOutputTokens; }
  public set lastOutputTokens(v: number) { this.sessionState.data.stats.lastOutputTokens = v; }
  public get totalInputTokens(): number { return this.sessionState.data.stats.totalInputTokens; }
  public set totalInputTokens(v: number) { this.sessionState.data.stats.totalInputTokens = v; }
  public get totalOutputTokens(): number { return this.sessionState.data.stats.totalOutputTokens; }
  public set totalOutputTokens(v: number) { this.sessionState.data.stats.totalOutputTokens = v; }

  constructor(
    private readonly extensionUri: vscode.Uri,
    engine: CodeWhaleEngine,
    api: CodeWhaleApiClient
  ) {
    this.engine = engine;
    this.api = api;
    this.api.bindEngine(engine);
    this.slashHandler = new SlashCommandHandler(this);
    this.mcp = new McpController({
      api: this.api,
      // Read live: the flag is filled in by the capability probe after
      // startup, so capturing it here would freeze the answer at "no".
      hasMcpManagement: () => this.apiCapabilities.mcpServerManagement,
      postMessage: (msg) => this.postMessage(msg),
      debugLog: (msg) => this.debugLog(msg),
    });
    this.skills = new SkillController({
      api: this.api,
      hasSkillDetail: () => this.apiCapabilities.skillDetail,
      workspaceRoot: () => this.tuiWorkspace || this.currentWorkspaceKey() || "",
      postMessage: (msg) => this.postMessage(msg),
      debugLog: (msg) => this.debugLog(msg),
      armSkill: (skill) => this.armSkill(skill),
      // Activation that carries its own task sends it straight away.
      sendMessage: (text) => this.sendMessage(text),
    });
    this.memory = new MemoryController({
      api: this.api,
      // Read live, like the other capability flags: the probe fills this in
      // after startup.
      hasMemoryStore: () => this.apiCapabilities.memory,
      // Passed so the panel also sees entries scoped to this conversation;
      // without it a session note would be invisible in the very thread it
      // applies to.
      currentThreadId: () => this.currentThread?.id ?? null,
      postMessage: (msg) => this.postMessage(msg),
      debugLog: (msg) => this.debugLog(msg),
    });
    this.fleet = new FleetController({
      api: this.api,
      postMessage: (msg) => this.postMessage(msg),
    });
  }

  /**
   * The audible cue for something the user may have looked away from — a turn
   * ending, or a request that needs them. The setting, the floor between cues
   * and the platform player all live in `utils/completion-sound`. A completed
   * turn rings the success chime, a failed one the failure cue, and a pending
   * approval or question the attention cue, so what happened is audible at once.
   *
   * A provider with no extension URI asks for nothing. The alternative — a
   * stand-in empty path — is what let a test-harness provider play the chime
   * for real: the player resolves a relative path against the process's own
   * working directory, and this repository's working directory holds the cue.
   */
  private playCompletionCue(kind: CompletionCueKind = "completed"): void {
    const extensionPath = this.extensionUri?.fsPath;
    if (!extensionPath) return;
    if (kind === "failed") playFailureSound(extensionPath);
    else if (kind === "attention") playAttentionSound(extensionPath);
    else playCompletionSound(extensionPath);
  }

  private debugLog(msg: string): void {
    try {
      const logDir = path.join(os.homedir(), ".codewhale-vscode-logs");
      if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
      fs.appendFileSync(path.join(logDir, "debug.log"), `${new Date().toISOString()} ${msg}\n`);
    } catch { /* ignore */ }
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext
  ): void {
    this.debugLog("resolveWebviewView called");
    this.view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    const html = getWebviewHtml(webviewView.webview, this.extensionUri, webviewTranslations(t()));
    this.debugLog("webview HTML set, length=" + html.length);
    webviewView.webview.html = html;

    webviewView.webview.onDidReceiveMessage(
      async (msg) => {
        try {
          this.debugLog(`onDidReceiveMessage: ${msg.type}`);
          await this.handleWebviewMessage(msg);
        } catch (err) {
          this.debugLog(`onDidReceiveMessage error: ${getErrorMessage(err)}`);
          this.postMessage({ type: "error", message: formatError("Internal error", err) });
        }
      },
      null,
      this._disposables
    );

    webviewView.onDidDispose(() => this.cleanup());

    this.startAttentionDiscoveryPoll();

    this.initializeThread().catch((err) => {
      this.debugLog(`initializeThread FAILED: ${getErrorMessage(err)}`);
      this.postMessage({ type: "error", message: formatError("Initialization failed", err) });
      this.postMessage({ type: "status", text: "Failed to connect to engine" });
    });
  }

  // ── WebView messages ──

  private async handleWebviewMessage(msg: Record<string, unknown>): Promise<void> {
    switch (msg.type as string) {
      case "debugUiProbe":
        this.debugLog(`debugUiProbe: ${JSON.stringify(msg.payload ?? {})}`);
        break;
      case "sendMessage":
        await this.handleSendMessage(msg.text as string);
        break;
      case "steer":
        await this.handleSteer(msg.text as string);
        break;
      case "slashCommand":
        await this.handleSlashCommand(
          msg.command as string,
          msg.args as string
        );
        break;
      case "setPosture":
        await this.handleSetPosture(msg.posture as string);
        break;
      case "setDefaultMode":
        await this.handleSetDefaultMode(msg.mode as string);
        break;
      case "setDefaultPosture":
        await this.handleSetDefaultPosture(msg.posture as string);
        break;
      case "approvePlan":
        await this.handleApprovePlan(msg.text as string | undefined);
        break;
      case "switchProvider":
        await this.handleSwitchProvider(
          msg.provider as string,
          msg.model as string | undefined,
          msg.providerId as string | undefined
        );
        break;
      case "switchProviderFromSlash":
        // Forwarded from the /provider slash command handler — convert to the
        // standard switchProvider flow so all state updates go through one path.
        await this.handleSwitchProvider(
          msg.provider as string,
          msg.model as string | undefined,
          msg.providerId as string | undefined
        );
        break;
      case "routeMoveAnswer":
        // The panel's answer to whatever it was asked — a route move or a model
        // switch. Asking writes nothing; the answer is what lets a write
        // happen, and the caller that asked is the one woken.
        this.handlePanelAnswer(!!msg.accept);
        break;
      case "requestProviderModels":
        await this.handleRequestProviderModels(
          msg.provider as string,
          undefined,
          msg.providerId as string | undefined
        );
        break;
      case "newThread":
        await this.handleNewThread();
        break;
      case "interrupt":
        await this.handleInterrupt();
        break;
      case "probeActiveTurn":
        // The view is holding a turn that has said nothing for its whole stall
        // deadline and is asking the engine whether it is still running. See
        // handleProbeActiveTurn.
        await this.handleProbeActiveTurn();
        break;
      case "compact":
        await this.handleCompact();
        break;
      case "approvalDecision":
        await this.handleApprovalDecision(
          msg.approvalId as string,
          msg.decision as "allow" | "deny",
          !!msg.remember,
          // A client that predates the second box sends no scope, and the
          // conversation grant is what it always asked for.
          msg.rememberScope === "workspace" ? "workspace" : "thread"
        );
        break;
      case "userInputSelect":
        await this.handleUserInputSelect(
          msg.inputId as string,
          msg.questionId as string,
          msg.optionIdx as number,
          msg.optionLabel as string
        );
        break;
      case "userInputConfirm":
        await this.handleUserInputConfirm(
          msg.inputId as string,
          msg.questionId as string,
          Array.isArray(msg.labels) ? (msg.labels as string[]) : []
        );
        break;
      case "userInputCancel":
        await this.handleUserInputCancel(msg.inputId as string);
        break;
      case "loadSession":
        await this.loadSessionMessages(msg.sessionId as string);
        break;
      case "loadThread":
        await this.loadThread(msg.threadId as string);
        break;
      case "toggleAllWorkspaces":
        this.showAllWorkspaces = !this.showAllWorkspaces;
        this.postSessionFilterState();
        // Fire all three refreshes in parallel — they're independent.
        await Promise.all([
          this.refreshSessionList(),
          this.refreshThreadList(),
          this.refreshTaskList(),
        ]);
        break;
      case "toggleArchivedSessions":
        this.showArchivedSessions = !this.showArchivedSessions;
        // The rail is told the new filter before the listing is asked for. The
        // fetch can take seconds and can fail outright; without this the
        // toggle would sit in its old state until rows arrive, which reads as
        // a click that did not land. Rows are still published with the filter
        // they were queried under, so the two never disagree.
        this.postSessionFilterState();
        // The search box is showing a query, so re-running that query is what
        // keeps the box and the list describing the same thing. Refreshing
        // instead would answer with every session while the box still reads
        // "something" — the two would disagree until the next keystroke.
        if (typeof msg.query === "string" && msg.query.trim()) {
          await this.handleSearchSessions(msg.query);
        } else {
          await this.refreshSessionList();
        }
        break;
      case "inputHistoryPush":
        // The composer records what was sent so ↑/↓ can walk it back. The
        // webview's copy dies with the panel; this is the disk copy.
        if (typeof msg.text === "string") {
          pushInputHistory(this.currentWorkspaceKey(), msg.text);
        }
        break;
      case "queueMessage":
        // Park the composer's text as a queued memo the user runs when they
        // choose (TUI /queue parity). The box was cleared optimistically; the
        // attachments in it stay — the memo is its text, not the box's files.
        if (typeof msg.text === "string") this.handleQueuePrompt(msg.text);
        break;
      case "queuedRun":
        // The user picking the moment: dispatch one parked memo now.
        if (typeof msg.id === "string") await this.handleRunQueuedPrompt(msg.id);
        break;
      case "queuedEdit":
        // The webview may send the text it wants in the box (its own draft
        // with the memo appended below it); only it knows what the box holds.
        if (typeof msg.id === "string") {
          this.handleEditQueuedPrompt(
            msg.id,
            typeof msg.text === "string" ? msg.text : undefined
          );
        }
        break;
      case "queuedDrop":
        if (typeof msg.id === "string") this.handleDropQueuedPrompt(msg.id);
        break;
      case "queuedToggleAuto":
        // The row's switch: one memo moves between "waits for me" and "runs
        // when the turn above it ends", without reparking it.
        if (typeof msg.id === "string") {
          this.handleToggleQueuedAuto(msg.id, msg.auto === true);
        }
        break;
      case "queuedClear":
        this.handleClearQueuedPrompts();
        break;
      case "refreshMemosPanel":
        await this.refreshMemosPanel();
        break;
      case "refreshAutomations":
        await this.refreshAutomationsPanel();
        break;
      case "createAutomation":
        await this.handleCreateAutomation(
          String(msg.name ?? ""),
          String(msg.prompt ?? ""),
          String(msg.rrule ?? ""),
          msg.allowShell === true
        );
        break;
      case "automationAction":
        await this.handleAutomationAction(String(msg.action ?? ""), String(msg.id ?? ""));
        break;
      case "updateAutomation":
        await this.handleUpdateAutomation({
          id: String(msg.id ?? ""),
          revision: typeof msg.revision === "number" ? msg.revision : undefined,
          name: String(msg.name ?? ""),
          prompt: String(msg.prompt ?? ""),
          rrule: String(msg.rrule ?? ""),
          allowShell: msg.allowShell === true,
        });
        break;
      case "webviewReady":
        // A new view has no DOM: whatever the transcript was delivered to, it
        // was not this.
        this.webviewGeneration += 1;
        try {
          // A question from the webview that just went away can never be
          // answered: settle it as a no rather than leaving whoever asked it
          // waiting on a dialog that no longer exists. (Nothing is written
          // before an answer, so a no is what the caller already handles.)
          this.settlePendingPanelQuestion();
          // A reloaded webview has lost both its preview cache and its copy
          // of the attachment list, while the host still holds the records
          // and would send them with the next turn. Re-announce the
          // thumbnails first, then republish the list, so the chips and
          // their thumbs come back together.
          this.reannounceAttachmentPreviews();
          this.postAttachmentsChanged();
          // Its input history went with it: hand back the disk copy so ↑/↓
          // walk the same entries after a reload as before.
          this.postInputHistory();
          // Same for the parked memos: the queue outlives the panel.
          this.postMessageQueue();
          // A reloaded view lost the transcript it had, and the answer is a
          // conversation the restore below has to rebuild. The handshake is
          // the first moment the webview is alive enough to be told, so the
          // announcement goes before the reads, not after them.
          if (this.currentThread?.id || loadLastThreadId(this.currentWorkspaceKey())) {
            this.announceConversationLoad();
          }
          await this.api.ensureReady();
          await this.syncWebviewState();
        } catch (err) {
          this.postMessage({
            type: "error",
            message: formatError("Failed to initialize", err),
          });
        }
        break;
      case "refreshSidebar":
        if (this.engine.isRunning) {
          this.api.syncFromEngine();
          this.refreshSessionList();
          this.refreshThreadList();
          this.refreshTaskList();
          this.refreshWorkPanel();
          this.refreshAgentRuns();
          void this.refreshFleetRuns();
          void this.refreshGoal();
          void this.refreshSkillList();
          void this.refreshMemoryPanel();
          void this.refreshMemosPanel();
          void this.refreshAutomationsPanel();
          void this.refreshMcpServers();
          void this.postCommandCatalog();
        }
        break;
      case "retryThreadList":
        // The rail's manual retry after a failed fetch. Unlike the automatic
        // refreshes this one is the user asking, so it always runs.
        await this.refreshThreadList();
        break;
      case "openDiff":
        this.handleOpenDiff(msg.filePath as string, msg.diff as string | undefined, msg.changeIndex as number | undefined);
        break;
      case "openFile":
        this.handleOpenFile(msg.filePath as string);
        break;
      case "openExternal":
        await this.handleOpenExternal(msg.url as string);
        break;
      case "attachFile":
        await this.handleAttachFile();
        break;
      case "removeAttachment":
        this.handleRemoveAttachment(msg.index as number);
        break;
      case "attachImage":
        await this.handleAttachImageInline(
          msg.mime as string,
          msg.dataUrl as string,
          typeof msg.name === "string" ? msg.name : undefined
        );
        break;
      case "attachPaths":
        this.handleAttachPaths(Array.isArray(msg.uris) ? msg.uris as string[] : []);
        break;
      case "attachFileBlob":
        this.handleAttachFileBlob(
          typeof msg.name === "string" ? msg.name : undefined,
          msg.dataUrl as string
        );
        break;
      case "dropTooLarge":
        this.postMessage({ type: "error", message: t().fileDropTooLarge });
        break;
      case "dropUnreadable":
        // The webview got a File it could not read — Chromium refused the
        // promise behind it. Answering here is the point: the read fails
        // asynchronously, so the drop itself cannot report anything.
        this.postMessage({ type: "error", message: t().fileDropUnreadable });
        break;
      case "undoLastTurn":
        await this.handleUndoLastTurn();
        break;
      case "forkFromTurn":
        await this.handleForkFromTurn(msg.turnId as string);
        break;
      case "continueSession":
        await this.handleContinueSession();
        break;
      case "retryLastTurn":
        await this.handleRetryLastTurn();
        break;
      case "revertFileChange":
        await this.handleRevertFileChange(
          msg.filePath as string,
          msg.changeType as string,
          msg.diff as string | undefined,
          msg.callId as string | undefined
        );
        break;
      case "deleteSession":
        await this.handleDeleteSession(msg.sessionId as string, msg.sessionTitle as string);
        break;
      case "searchSessions":
        await this.handleSearchSessions(msg.query as string);
        break;
      case "openConfigPanel":
        ConfigPanel.createOrShow(this.extensionUri, this.api);
        break;
      case "showAgentSessions":
        this.handleShowAgentSessions(
          msg.runId as string,
          isAgentRunRecord(msg.run) ? msg.run : undefined
        );
        break;
      case "refreshAgentRuns":
        this.refreshAgentRuns();
        break;
      case "showTaskDetail":
        this.handleShowTaskDetail(msg.taskId as string);
        break;
      case "closeTaskDetail":
        this.handleCloseTaskDetail();
        break;
      case "openTaskThread":
        await this.loadThread(msg.threadId as string);
        break;
      case "createTask":
        await this.handleCreateTaskFromSidebar(msg.prompt as string);
        break;
      case "cancelTask":
        await this.handleCancelTaskFromSidebar(msg.taskId as string);
        break;
      case "refreshTaskList":
        await this.refreshTaskList();
        break;
      case "refreshSkillList":
        await this.refreshSkillList();
        break;
      case "refreshMemoryPanel":
        await this.refreshMemoryPanel();
        break;
      case "memoryLensAction":
        // One click, one engine command. The panel sends the revision it
        // displayed, never a freshly read one: a write against an entry that
        // moved on is the engine's call to refuse, not this side's to guess.
        await this.memoryLensAction(
          msg.action as string,
          msg.id as string,
          msg.revision as number,
          { pinned: msg.pinned as boolean | undefined, suppressed: msg.suppressed as boolean | undefined }
        );
        break;
      case "rememberMemory":
        await this.rememberMemory(msg.text as string, msg.scope as string | undefined);
        break;
      case "toggleSkill":
        await this.setSkillEnabled(msg.name as string, msg.enabled as boolean);
        break;
      case "activateSkill":
        await this.activateSkill(msg.name as string, msg.task as string | undefined);
        break;
      case "installSkill":
        await this.installSkill(msg.source as string, msg.scope as string | undefined);
        break;
      case "updateSkill":
        await this.mutateSkill("update", msg.name as string);
        break;
      case "uninstallSkill":
        await this.mutateSkill("uninstall", msg.name as string);
        break;
      case "trustWorkspace":
        await this.handleTrustWorkspace();
        break;
      case "showWorkspaceTrustHelp":
        await this.showWorkspaceTrustHelp();
        break;
      case "trustSkill":
        await this.mutateSkill("trust", msg.name as string);
        break;
      case "auditSkill":
        await this.auditSkill(msg.name as string);
        break;
      case "refreshMcpList":
        await this.refreshMcpServers();
        break;
      case "toggleMcpServer":
        await this.setMcpServerEnabled(msg.name as string, msg.enabled as boolean);
        break;
      case "reconnectMcpServer":
        await this.reconnectMcpServer(msg.name as string);
        break;
      case "removeMcpServer":
        await this.removeMcpServer(msg.name as string);
        break;
      case "addMcpServer":
        await this.addMcpServer(msg.spec as Record<string, unknown>);
        break;
      case "showMcpTools":
        await this.showMcpServerTools(msg.name as string);
        break;
      case "refreshMcpImports":
        await this.refreshMcpImports();
        break;
      case "decideMcpImport":
        await this.decideMcpImport(
          msg.id as string,
          msg.contentHash as string,
          msg.decision === "approve" ? "approve" : "decline"
        );
        break;
      case "clearArmedSkill":
        this.clearArmedSkill();
        break;
      case "refreshFleetRuns":
        await this.refreshFleetRuns();
        break;
      case "showFleetDetail":
        await this.fleet.showFleetDetail(msg.runId as string);
        break;
      case "closeFleetDetail":
        this.fleet.handleCloseFleetDetail();
        break;
      case "startFleetRun":
        await this.fleet.handleStartFleetRun(msg.runId as string);
        break;
      case "stopFleetRun":
        await this.fleet.handleStopFleetRun(msg.runId as string);
        break;
      case "fleetWorkerAction":
        await this.fleet.handleFleetWorkerAction(msg.action as string, msg.workerId as string);
        break;
      case "createFleetRun":
        await this.fleet.handleCreateFleetRun(
          msg.payload as CreateFleetRunRequest,
          msg.startAfterCreate === true
        );
        break;
      case "requestFleetProfiles":
        await this.fleet.handleRequestFleetProfiles();
        break;
      case "fleetOpenSession":
        await this.fleet.handleFleetOpenSession(msg.sessionId as string);
        break;
      case "setGoal":
        await this.handleSetGoal(
          msg.objective as string,
          msg.tokenBudget as number | undefined,
          msg.background === true,
        );
        break;
      case "resumeGoal":
        await this.handleResumeGoal();
        break;
      case "showThreadAttention":
        await this.handleShowThreadAttention(msg.threadId as string);
        break;
      case "completeGoal":
        await this.handleCompleteGoal();
        break;
      case "blockGoal":
        await this.handleBlockGoal();
        break;
      case "deleteGoal":
        await this.handleDeleteGoal();
        break;
    }
  }

  private async syncWebviewState(): Promise<void> {
    // Same reason as the startup path: independent reads, so their round trips
    // overlap instead of queueing in front of the transcript's rebuild.
    await Promise.all([
      this.refreshRuntimeVersion(),
      this.refreshApiCapabilities(),
      this.refreshProviders(),
    ]);
    // A reloaded webview lost the banner with the rest of its DOM, so the
    // verdict has to be re-announced here, not only at init.
    void this.refreshWorkspaceTrust();
    this.refreshSessionList();
    this.refreshThreadList();
    this.refreshTaskList();
    this.refreshAgentRuns();
    void this.refreshFleetRuns();
    void this.refreshGoal();
    // The Skills panel and the `/skill <name>` completion both read this
    // inventory; the armed-skill chip reads the host's own armed state, which
    // outlives a webview reload.
    void this.refreshSkillList();
    // Same for memory: a reloaded webview lost the rows, and the store may
    // have changed while it was gone.
    void this.refreshMemoryPanel();
    // And for the schedules: they fire while no window is looking.
    void this.refreshAutomationsPanel();
    // The MCP panel's list travels on its own message; it is re-asked here so
    // a reloaded webview does not paint an empty panel until the next sidebar
    // refresh happens to fire.
    void this.refreshMcpServers();
    // The slash menu's engine tail has the same reason to be re-asked here:
    // it lives in the webview, which just lost its copy.
    void this.postCommandCatalog();
    this.postArmedSkill();

    if (this.currentThread?.id) {
      // A `webviewReady` that arrives after the startup read has already been
      // delivered to this very view has the conversation on screen: rebuilding
      // it again meant every turn and item re-serialised, re-rendered and the
      // whole transcript redrawn, which on a long conversation is a second
      // visible stall right after the first. Only a different view (a reload,
      // whose generation moved) or a different conversation owes a rebuild.
      const delivered = this.deliveredTranscript;
      const holdsIt =
        delivered !== null &&
        delivered.threadId === this.currentThread.id &&
        delivered.generation === this.webviewGeneration;
      if (!holdsIt) await this.loadHistory(this.currentThread.id);
      this.subscribeToEvents();
    } else {
      // A fresh window has no thread. The one this workspace last had open
      // is the conversation the user expects to come back to — parked memos
      // included, which is why this runs before the queue strip's final
      // publish below (loadThread publishes the strip with the thread).
      // A thread the engine no longer has (discarded, cleared store) just
      // falls through to the plain new-chat view.
      const last = loadLastThreadId(this.currentWorkspaceKey());
      if (last) {
        try {
          await this.loadThread(last);
        } catch {
          // loadThread reports its own failures; nothing to add.
        }
      }
      if (!this.currentThread?.id) {
        if (this.messages.length > 0) {
          this.postMessage({ type: "loadHistory", messages: this.messages });
        } else {
          this.postMessage({ type: "clearChat" });
        }
        // Nothing reopened, so the strip's view is the draft bucket — the
        // memos the next first send will adopt.
        this.postMessageQueue();
      }
    }

    // The Work and Changes panels are published after the rebuild, for the
    // reason `loadSessionMessages` gives at its own call site: the rebuild
    // clears the webview's shared diff store, and a Changes row keys its Diff
    // action into that store. Published first, every row of a reloaded webview
    // held a key the rebuild had already dropped.
    this.refreshWorkPanel();
    // Memory is thread-sensitive: the Lens read includes the session scope of
    // the conversation on screen, so the rows change with the thread.
    void this.refreshMemoryPanel();

    this.postMessage({
        type: "ready",
        model: this.getCurrentModel(),
        mode: this.getCurrentMode(),
        posture: this.getEffectivePosture(),
        reasoningEffort: this.getCurrentReasoningEffort(),
        provider: this.currentProvider || undefined,
        providerId: this.currentProviderId || undefined,
        runtimeVersion: this.runtimeVersion,
      });
    this.postScopedDefaults();
  }

  /** The startup defaults new threads inherit. They are process-scoped, not
   *  thread state, so they travel on their own message instead of riding
   *  `settingsUpdated` — the webview marks each dropdown group against its own
   *  source, and this is the source for the "new threads" group.
   *
   *  Both values come from the same resolution the chips and a new thread use,
   *  so the group's mark cannot name a posture the next session will not start
   *  under (a legacy `defaultMode: "yolo"`, for instance, is Full Access). */
  public postScopedDefaults(): void {
    this.postMessage({
      type: "scopedDefaults",
      mode: this.getCurrentMode(),
      posture: this.getCurrentPosture(),
    });
  }

  /** Publish the active thread's mode, permission, model, and reasoning.
   *
   *  Every path that assigns `currentThread` from `createThread` has to call
   *  this. The status-bar chips describe the *active thread*, so a thread the
   *  webview was never told about leaves them describing the one before it —
   *  and the disagreement stays invisible until a turn runs under the mode the
   *  chips do not show.
   *
   *  With no active thread (新建会话 has just cleared one) this publishes the
   *  startup defaults, which is exactly what the next thread will inherit. */
  private postCurrentSettings(): void {
    this.postMessage({
      type: "settingsUpdated",
      mode: normalizeMode(this.currentThread?.mode || this.getCurrentMode()),
      posture: this.getEffectivePosture(),
      model: this.currentThread?.model || this.getCurrentModel(),
      reasoningEffort: this.getCurrentReasoningEffort(),
    });
    // The picker describes the route the view is bound to, and the view's
    // binding changes with the conversation — so every thread change re-states
    // it. Sent from the same place as the model chip, because the two are the
    // same answer and must not be able to disagree.
    this.postProviders();
  }

  /** A `brotherwhale.*` setting changed outside this panel: the VS Code
   *  settings editor, another window, or the config panel.
   *
   *  Nothing in the webview reads the settings directly. The chips were last
   *  told the active thread's values and the dropdown's "New threads" group the
   *  startup defaults, so a change made anywhere else has to be re-announced —
   *  otherwise the toolbar goes on describing what a new session would have
   *  started with before the change, and the session that does start uses a
   *  mode and permission the UI never showed. */
  public handleConfigurationChanged(): void {
    this.postCurrentSettings();
    this.postScopedDefaults();
  }

  /** Change the startup mode for new threads only: the active thread keeps its
   *  own mode, which is the scope the dropdown's second group promises. */
  private async handleSetDefaultMode(mode: string): Promise<void> {
    const resolved = normalizeMode(mode);
    await vscode.workspace.getConfiguration("brotherwhale").update(
      "defaultMode",
      resolved,
      vscode.ConfigurationTarget.Global,
    );
    this.postScopedDefaults();
    this.postMessage({
      type: "info",
      message: `New threads will start in ${MODE_LABELS[resolved]}`,
    });
  }

  /** Change the startup permission posture for new threads only. */
  private async handleSetDefaultPosture(posture: string): Promise<void> {
    const resolved = normalizePosture(posture);
    await vscode.workspace.getConfiguration("brotherwhale").update(
      "defaultPermissionPosture",
      POSTURE_WIRE[resolved],
      vscode.ConfigurationTarget.Global,
    );
    this.postScopedDefaults();
    this.postMessage({
      type: "info",
      message: `New threads will start with ${POSTURE_LABELS[resolved]}`,
    });
  }

  // ── Initialization ──

  private async initializeThread(): Promise<void> {
    this.debugLog("initializeThread START");
    try {
      this.debugLog("calling api.ensureReady()...");
      await this.api.ensureReady();
      this.debugLog(`engine running on ${this.engine.baseUrl}`);
      // Three independent reads — the engine's workspace verdict, its version
      // and its route list — waited on one after another, which put their
      // round trips in series on the path between the engine coming up and the
      // conversation being reopened. Started together, the wait is the slowest
      // of them rather than their sum.
      //
      // One of them answers two questions: which workspace the engine itself
      // scanned (a fallback for a window with no folder open), and whether it
      // trusts it. Nothing here reads `config.toml` — the engine owns that.
      await Promise.all([
        this.refreshWorkspaceTrust(),
        this.refreshRuntimeVersion(),
        this.refreshApiCapabilities(),
      ]);

      this.debugLog("calling listThreads...");
      const allThreads = await this.api.listThreads({ limit: 100 });
      this.debugLog(`listThreads returned ${allThreads.length} threads`);
      // Read, not waited on. This answers the Sessions rail, and on a store
      // with a long history the answer is tens of megabytes — nothing the
      // conversation being reopened needs, and it used to sit between the
      // engine coming up and the first row of that conversation. The
      // handshake's own `syncWebviewState` asks again once the view can
      // actually receive it, so this is a head start, not the only read.
      void this.refreshSessionList();

      // Filter threads to the current workspace. The runtime thread store is
      // global (not scoped by workspace), so listThreads may return stale
      // threads from a previously-opened project.
      const currentWorkspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const threads = currentWorkspace
        ? allThreads.filter(t => t.workspace === currentWorkspace)
        : allThreads;

      const threadWithContent = threads.find(t => t.latest_turn_id !== null);
      
      if (threadWithContent) {
        this.currentThread = threadWithContent;
        // The conversation this window was last in keeps the session it writes
        // to. Dropping it here is how a reload turned the next auto-save into a
        // second document for the same history.
        this.currentSessionId = threadWithContent.session_id ?? null;
        // This branch runs before the webview has announced itself, so the
        // announcement may land nowhere — the `webviewReady` handshake
        // re-announces it, and either way `loadHistory` below is what the
        // reader ends up looking at. Posted here too because it costs nothing
        // and the handshake is not the only way in.
        this.announceConversationLoad();
        await this.loadHistory();
        this.subscribeToEvents();
      } else if (threads.length > 0) {
        this.currentThread = threads[0];
        this.currentSessionId = threads[0].session_id ?? null;
        this.postMessage({ type: "clearChat" });
        this.postMessage({ 
          type: "status", 
          text: "Ready - Start a new conversation" 
        });
      } else {
        this.postMessage({ type: "clearChat" });
        this.postMessage({ type: "status", text: "Ready - No threads yet" });
      }

      this.debugLog("initializeThread SUCCESS, posting ready");
      // Refresh provider list in the background so the picker is populated
      // even on first load. Don't await — this is best-effort and must not
      // block the ready signal.
      void this.refreshProviders();
      this.postMessage({ 
        type: "ready", 
        model: this.currentThread?.model || this.getCurrentModel(),
        mode: normalizeMode(this.currentThread?.mode || this.getCurrentMode()),
        posture: this.getEffectivePosture(),
        reasoningEffort: this.getCurrentReasoningEffort(),
        provider: this.currentProvider || undefined,
        providerId: this.currentProviderId || undefined,
        runtimeVersion: this.runtimeVersion,
      });
    } catch (err) {
      this.debugLog(`initializeThread ERROR: ${getErrorMessage(err)}\n${(err as Error).stack}`);
      this.postMessage({
        type: "error",
        message: formatError("Failed to initialize", err),
      });
      this.postMessage({
        type: "ready",
        model: this.currentThread?.model || this.getCurrentModel(),
        mode: normalizeMode(this.currentThread?.mode || this.getCurrentMode()),
        posture: this.getEffectivePosture(),
        reasoningEffort: this.getCurrentReasoningEffort(),
        provider: this.currentProvider || undefined,
        providerId: this.currentProviderId || undefined,
        runtimeVersion: this.runtimeVersion,
      });
    }
  }

  private async loadHistory(threadId?: string): Promise<number> {
    const id = threadId ?? this.currentThread?.id;
    if (!id) return 0;
    try {
      const detail = await this.api.getThreadDetail(id);
      this.messages = [];
      this.shellTaskCommands.clear();
      this.resetChangeGroups();
      // Every command in the conversation is about to be re-read, and each
      // answer rewrites the whole Changes payload; the panel is told once, at
      // the end of this rebuild (see `refreshChangesPanel`).
      this.beginChangesPanelBatch();
      this.lastEventSeq = detail.latest_seq ?? 0;
      const itemById = new Map(detail.items.map((item) => [item.id, item]));

      // The handoff summary the engine holds for this thread. The carrier keeps
      // one section — a later pass replaces it — so only the most recent
      // compaction turn may claim it; attaching it to an older one would show
      // the current summary against a superseded compaction.
      const compactionSummary = extractCompactionSummary(detail.thread?.system_prompt);
      const lastCompactionTurnId = [...detail.turns]
        .reverse()
        .find((turn) =>
          (turn.item_ids || []).some(
            (itemId) => itemById.get(itemId)?.kind === "context_compaction"
          )
        )?.id;

      // Finished work the thread already holds, summed on every rebuild so a
      // reopened conversation states its session total without waiting for the
      // next turn to end. Monotonic (max): the running figure may already have
      // gone further than this thread's own turns — a resumed session's
      // metadata, or a turn this view watched finish — and neither may roll it
      // back.
      let threadTurnMs = 0;
      const countedTurnIds: string[] = [];

      for (const turn of detail.turns) {
        // One group per turn, so the panel's sections follow the conversation's
        // turn order after a reload. Opened before the turn's items are read:
        // its changes are appended from `flushAssistantSegment`, which runs
        // inside this loop.
        this.beginChangeTurn(
          turn.input_summary,
          new Date(turn.created_at).getTime() || undefined,
          turn.id,
        );
        // A turn the engine still holds is not finished work: its own
        // `duration_ms` ticks while it runs, so counting it here and again at
        // `turn.completed` would count the same seconds twice.
        const turnIsRunning = turn.status === "in_progress" || turn.status === "queued";
        if (!turnIsRunning) {
          threadTurnMs += turnDurationMs(turn) ?? 0;
          countedTurnIds.push(turn.id);
        }
        // A mid-turn steer splits the turn into multiple assistant segments.
        // Segment state below resets at each steer boundary so history
        // renders like the live view: assistant → steer bubble → assistant
        // (TUI dispatch.rs flush_active_cell ordering).
        let content = "";
        let thinking = "";
        let toolCalls: ToolCallInfo[] = [];
        let blocks: ContentBlock[] = [];
        let currentTextBlock: ContentBlock | undefined;
        let currentThinkingBlock: ContentBlock | undefined;
        let segmentIdx = 0;
        let emittedUserBubble = false;
        // Whether the turn carries a user-message record at all — including one
        // this rebuild deliberately does not draw (a runtime-owned notice, a
        // compaction checkpoint). The summary fallbacks below exist for turns
        // with *no* user record; without this flag a filtered record made them
        // print the engine's summary as a question and then again as an answer.
        let sawUserItem = false;
        // A compaction is not a conversation turn: it contributes one note and
        // no question/answer pair (see the two fallbacks below).
        let isCompactionTurn = false;
        let compactionText: string | null = null;
        // Whether this turn already reads as failed in the rebuilt transcript.
        // The engine records why a turn failed as its own `error` item; once
        // that row exists, the placeholder below must not invent an answer out
        // of the user's own question and print it underneath the reason.
        let emittedErrorNote = false;
        const turnStartIdx = this.messages.length;

        // Turn-level: a tool in flight when the steer landed has its result
        // item persisted AFTER the steer item, so resolve by object
        // reference rather than a per-segment index.
        const toolCallById = new Map<string, ToolCallInfo>();
        const applyToolResult = (
          toolUseId: string,
          output: string,
          isError: boolean,
          metadata?: Record<string, unknown>,
          itemStatus?: string,
        ): void => {
          const tc = toolCallById.get(toolUseId);
          if (!tc) return;
          // A call the engine settled before it answered puts its own arguments
          // in `detail`; that is not a result to print.
          const detailIsArguments = toolDetailIsArguments(output, metadata);
          tc.output = output && !detailIsArguments ? output : undefined;
          tc.status = isError ? "error" : "complete";
          // The result item's own status is the finer fact: a call interrupted
          // or canceled onto this result must not read as a tool failure.
          tc.terminalState = isError ? (toolTerminalState(itemStatus) ?? "failed") : undefined;
          Object.assign(tc, toolOutcomeFacts(metadata));
          if (isError) {
            // A failed file tool never produced a mutation item live; keep the
            // replay aligned by dropping the provisional card we built from the
            // seed tool_use input.
            tc.fileChange = undefined;
            return;
          }
          // Rebuild the file-change card now that the real result (and any
          // mutation metadata) is available — seed-path tool items are first
          // seen with only their input.
          tc.fileChange = detectFileChange({
            toolName: tc.name,
            input: tc.input as Record<string, unknown> | undefined,
            output,
            metadata,
          });
        };

        // Keys under which a still-running card listens for its own ending.
        // Seeded history names a call by its item id; a merged item also
        // carries the call id in metadata, and either can arrive as
        // `event.item_id`.
        const pendingCallKeys = new Map<ToolCallInfo, string[]>();

        const flushAssistantSegment = (): void => {
          if (content || thinking || toolCalls.length > 0 || blocks.length > 0) {
            for (const b of blocks) {
              if ((b.type === "text" || b.type === "thinking") && b.content) {
                try { b.contentHtml = renderMarkdown(b.content); } catch { b.contentHtml = b.content; }
              }
            }
            this.messages.push({
              id: segmentIdx === 0 ? `assistant-${turn.id}` : `assistant-${turn.id}-s${segmentIdx}`,
              role: "assistant",
              // No invented answer text. A segment whose only records are
              // thinking or tool calls has no answer to show — and the old
              // fallback here printed the *question* into the answer bubble,
              // which is what a seeded compacted session looked like once its
              // answers had been condensed into the handoff note.
              content,
              thinking: thinking || undefined,
              toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
              blocks: blocks.length > 0 ? blocks : undefined,
              // A turn still writing its answer is not an error: the bubble
              // that holds its cards stays streaming until the engine's own
              // turn.completed settles it.
              status: turn.status === "completed"
                ? "complete"
                : turnIsRunning
                  ? "streaming"
                  : "error",
              timestamp: new Date(turn.ended_at || turn.created_at).getTime(),
            });

            for (const tc of toolCalls) {
              // One record per change: the panel lists what each tool call did,
              // so reverting one of them leaves the others reviewable.
              if (tc.fileChange) this.appendFileChange(tc.fileChange);
            }

            // A call the engine is still running is handed to the live event
            // path now: the rebuild drew it as "running...", and without this
            // registration its own item.completed/item.failed envelope would
            // find no card, leaving the row running for good after the turn
            // ends instead of settling where it stands.
            const segment = this.messages[this.messages.length - 1];
            for (let liveIdx = 0; liveIdx < toolCalls.length; liveIdx++) {
              const liveCall = toolCalls[liveIdx];
              if (liveCall.status !== "running" && liveCall.status !== "pending") continue;
              const entry = {
                kind: "tool_call",
                msgId: segment.id,
                toolCallName: liveCall.name,
                toolCallIdx: liveIdx,
              };
              for (const key of pendingCallKeys.get(liveCall) ?? []) {
                this.activeItems.set(key, entry);
              }
            }
          }
          content = "";
          thinking = "";
          toolCalls = [];
          blocks = [];
          currentTextBlock = undefined;
          currentThinkingBlock = undefined;
          segmentIdx++;
        };

        const turnItems = (turn.item_ids || [])
          .map((itemId) => itemById.get(itemId))
          .filter((item): item is TurnItemRecord => !!item);

        for (const item of turnItems) {
          switch (item.kind) {
            case "context_compaction": {
              // Nothing was asked and no model answer was produced. Replaying
              // this turn through the input_summary fallbacks below would print
              // the engine's own label for the request ("Manual context
              // compaction") as a user question and an assistant answer. The
              // engine's result text is the record worth keeping.
              isCompactionTurn = true;
              compactionText = ChatProvider.compactionNoteText(item, "");
              break;
            }
            case "user_message": {
              sawUserItem = true;
              const raw = item.detail || item.summary || "";
              // A thread's user item is one joined string, so the two
              // runtime-owned shapes have to be recognised on text: the
              // engine's own notices (MCP servers, background shells, the
              // Operate contract) and the compaction checkpoint — a handoff
              // note about the turns it replaced. Neither is something the
              // person typed, and drawing one as a user bubble is how a resumed
              // session opened with a wall of runtime text.
              if (isInternalRuntimeHandoffText(raw)) break;
              const checkpointBody = compactionCheckpointTextBody(raw);
              if (checkpointBody !== null) {
                this.messages.push({
                  id: `note-compaction-${item.id}`,
                  role: "system",
                  content: t().contextCompacted,
                  status: "complete",
                  timestamp: new Date(item.started_at || turn.created_at).getTime(),
                  compactionSummary: checkpointBody,
                });
                break;
              }
              const text = stripTurnMeta(raw).trim();
              if (!text) break;
              // A steer the engine never committed to the model still leaves a
              // record: `turn.steer_dropped` flips its item to `canceled`. The
              // words are the person's, so they stay on screen where they were
              // typed — but drawing them as a plain steer claims the model read
              // them, which is exactly what the runtime says did not happen.
              const undelivered = item.status === "canceled" || undefined;
              if (!emittedUserBubble) {
                emittedUserBubble = true;
                this.messages.push({
                  id: `user-${turn.id}`,
                  role: "user",
                  // The whole prompt, never a preview: this is the transcript a
                  // reload draws, and the live view showed every word of it.
                  // Truncating here made a reloaded turn quietly lose the rest
                  // of a long question (and could split a surrogate pair).
                  content: text,
                  status: "complete",
                  timestamp: new Date(item.started_at || turn.created_at).getTime(),
                  turnIndex: this.currentBubbleTurnIndex(),
                  undelivered,
                });
              } else {
                // Steer (TUI parity): flush the segment above it, then the
                // steer bubble, then continue accumulating into a fresh
                // segment — matching the live interrupt rendering.
                flushAssistantSegment();
                this.messages.push({
                  id: `user-steer-${item.id}`,
                  role: "user",
                  content: text,
                  status: "complete",
                  timestamp: new Date(item.started_at || turn.created_at).getTime(),
                  steered: true,
                  undelivered,
                  // A steer is a second bubble inside the turn above it, so it
                  // carries that turn's number rather than opening one.
                  turnIndex: this.currentBubbleTurnIndex(),
                });
              }
              break;
            }
            case "agent_message": {
              const text = item.detail || item.summary;
              if (!text) break;
              if (currentTextBlock) {
                currentTextBlock.content = (currentTextBlock.content || "") + text;
              } else {
                currentTextBlock = { type: "text", content: text };
                blocks.push(currentTextBlock);
              }
              content += text;
              break;
            }
            case "agent_reasoning": {
              const th = item.detail || item.summary;
              if (!th) break;
              if (currentThinkingBlock) {
                currentThinkingBlock.content = (currentThinkingBlock.content || "") + th;
              } else {
                currentThinkingBlock = { type: "thinking", content: th };
                blocks.push(currentThinkingBlock);
              }
              thinking += th;
              break;
            }
            // A command execution is the engine's own shell tool, classified
            // as a command rather than as a tool call. It is drawn as the same
            // row the live view already draws for it, and for a reason beyond
            // symmetry: a command's file-change cards hang off that row, so a
            // reloaded transcript that omitted the row would show changes
            // belonging to nothing.
            case "tool_call":
            case "command_execution": {
              currentTextBlock = undefined;
              currentThinkingBlock = undefined;
              const metadata = (item.metadata as Record<string, unknown>) || {};
              const toolResultFor = typeof metadata.tool_result_for === "string"
                ? metadata.tool_result_for
                : undefined;
              // A completed live turn persists each call as ONE item holding
              // both halves: the call's own identity (`tool_use_id`,
              // `tool_name`, `tool_input`) and the result marker
              // `tool_result_for`, which names that very call. Seeded history
              // persists them apart — a `tool_use` item, then the result item
              // that answers it. The engine rebuilds both shapes
              // (`reconstruct_messages_from_turns_with` emits the ToolUse and
              // the result from one merged item), so this rebuild must too:
              // read as a result alone, the merged item asked for a call that
              // was never seeded, found none, and dropped every tool call out
              // of the rebuilt transcript.
              const callOwnId = typeof metadata.tool_use_id === "string"
                ? metadata.tool_use_id
                : undefined;
              const mergedCallId = toolResultFor !== undefined
                && typeof metadata.tool_name === "string"
                && callOwnId === toolResultFor
                ? toolResultFor
                : undefined;
              if (toolResultFor && !mergedCallId) {
                applyToolResult(
                  toolResultFor,
                  item.detail || item.summary || "",
                  !!metadata.is_error,
                  metadata,
                  item.status,
                );
                break;
              }
              const tcIdx = toolCalls.length;
              // The TUI runtime persists seed-path tool_use items with summary
              // `name(input_json)` and tags them with `metadata.tool_name`.
              // `extractToolNameFromSummary` handles the live formats
              // (`name: output`, `name started`) but not the seed `name(...)`
              // form — so when the runtime supplies `tool_name`, it is the
              // authoritative name and must win over summary parsing.
              const rawName = typeof metadata.tool_name === "string"
                ? metadata.tool_name
                : extractToolNameFromSummary(item.summary || "");
              // Seed-path tool_use items persist their full arguments as a JSON
              // string in `detail` and tag themselves with `metadata.tool_name`.
              // Live-executed items overwrite `detail` with output, so only the
              // seed form carries recoverable input here. (The one live item
              // that also sets `tool_name` — request_user_input — stores a
              // non-JSON redaction marker in `detail`, so it never reaches the
              // parse branch.)
              //
              // A merged item hands the same arguments over the same way, one
              // step later: in `metadata.tool_input` — also a JSON string, and
              // the field the engine's own rebuild reads — while its `detail`
              // is the result. Parsing `detail` there would file the call's
              // *output* as its input.
              let toolInput: Record<string, unknown> = metadata;
              let toolOutput: string | undefined = item.detail || undefined;
              const persistedArgs = mergedCallId
                ? metadata.tool_input
                : typeof metadata.tool_name === "string" ? item.detail : undefined;
              if (typeof persistedArgs === "string") {
                try {
                  const parsed = JSON.parse(persistedArgs);
                  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                    toolInput = parsed as Record<string, unknown>;
                    // The field held the tool's *arguments*, not its output —
                    // don't also surface it as `output`, or the same arguments
                    // render twice (inline input block + a mislabeled output
                    // chunk) whenever no tool result overwrites it. A merged
                    // item's arguments came from `metadata.tool_input`, so its
                    // `detail` is still the result and stays.
                    if (!mergedCallId) toolOutput = undefined;
                  }
                } catch {
                  // not JSON (e.g. plain output) — keep metadata.
                }
              }
              const tcStatus = toolCardStatusFromItemStatus(item.status);
              const tc: ToolCallInfo = {
                name: rawName,
                // The same label the live path gives the row, so a reloaded
                // transcript does not fall back to the engine's raw tool name.
                displayName: rawName ? friendlyToolName(rawName) : undefined,
                input: toolInput,
                output: toolOutput,
                status: tcStatus,
                // A rebuilt transcript used to fold every non-completed item
                // into "error", so a call the engine was still running read as
                // a tool that broke. Only a settled ending has a terminal
                // state; a live call keeps none and waits for its own result.
                terminalState: tcStatus === "error"
                  ? (toolTerminalState(item.status) ?? "failed")
                  : undefined,
                ...toolOutcomeFacts(metadata),
                itemId: typeof metadata.tool_use_id === "string" ? metadata.tool_use_id : item.id,
                callId: toolCallIdFromMetadata(metadata),
              };
              if (tc.itemId && tc.itemId !== item.id) {
                pendingCallKeys.set(tc, [item.id, tc.itemId]);
              } else {
                pendingCallKeys.set(tc, [item.id]);
              }
              // A call the engine settled before it answered keeps its own
              // arguments in `detail`. Drawn as output that would print the
              // command a second time and blame it for the failure, so the
              // arguments stay arguments and the card says what the runtime
              // recorded instead.
              if (toolOutput && toolDetailIsArguments(toolOutput, metadata)) {
                tc.output = undefined;
              }
              // A poll of a background task carries only its id: the command is
              // paired here from the call that started the task, or read off
              // the poll's own recorded result, so a reloaded card says what
              // the task was doing instead of just naming the id.
              this.noteShellTaskCommand(tc, metadata);
              // A turn that ran a shell command may have changed files through
              // it. Those writes are not in any `metadata.mutation` — they are
              // the difference between the restore points the engine recorded
              // around this call — so the call is noted here and its changes
              // are read back once this turn's segments have been flushed.
              if (isShellTool(tc.name)) {
                this.noteShellCommandInChangeTurn(turn.id);
                this.noteShellCall(tc, {
                  callId: tc.callId,
                  threadId: id,
                  turnId: turn.id,
                });
              }
              if (tc.itemId) {
                toolCallById.set(tc.itemId, tc);
              }
              // Authoritative signal first: current TUI file tools carry
              // `metadata.mutation` (diff + per-file outcome). The legacy
              // name-based fallback covers old recordings and seed replay.
              const fileChange = detectFileChange({
                toolName: tc.name,
                input: tc.input as Record<string, unknown> | undefined,
                output: tc.output || "",
                metadata,
              });
              if (fileChange) {
                tc.fileChange = fileChange;
              }
              // A merged item carries its own result, so it settles the row
              // just built from its arguments. Last, so the card derived from
              // the real output and `metadata.mutation` replaces the
              // provisional one built from those arguments.
              if (mergedCallId) {
                applyToolResult(
                  mergedCallId,
                  item.detail || item.summary || "",
                  !!metadata.is_error,
                  metadata,
                  item.status,
                );
              }
              toolCalls.push(tc);
              blocks.push({ type: "tool_call", toolCallIdx: tcIdx });
              break;
            }
            case "file_change": {
              currentTextBlock = undefined;
              currentThinkingBlock = undefined;
              const tcIdx2 = toolCalls.length;
              const fcOutput = item.detail || "";
              const fcMeta = (item.metadata as Record<string, unknown>) || {};
              const fcToolName = extractToolNameFromSummary(item.summary || "");
              const fileChange = detectFileChange({
                toolName: fcToolName,
                input: fcMeta,
                output: fcOutput,
                metadata: fcMeta,
              });
              const fcTc: ToolCallInfo = {
                name: fcToolName || "file_change",
                displayName: friendlyToolName(fcToolName || "file_change"),
                input: fcMeta,
                output: fcOutput,
                // A file tool can be mid-write when the thread is rebuilt: the
                // engine settles its `file_change` item with the turn, not with
                // the call, so a live one is still running here.
                status: toolCardStatusFromItemStatus(item.status),
                itemId: item.id,
                fileChange,
              };
              pendingCallKeys.set(fcTc, [item.id]);
              toolCalls.push(fcTc);
              blocks.push({ type: "tool_call", toolCallIdx: tcIdx2 });
              break;
            }
            case "error": {
              // Why this turn failed, in the runtime's own words — a provider
              // refusal (quota exhausted, a rejected key), a dead network, a
              // turn that produced nothing at all. The live view banners the
              // same text when turn.completed arrives; without a case here a
              // reload dropped the record and the conversation just stopped.
              // It ends the segment it belongs to, so a partial answer stays
              // its own bubble and the reason reads under it, where the live
              // banner sat.
              flushAssistantSegment();
              const reason = (item.detail || item.summary || "").trim();
              if (reason) {
                emittedErrorNote = true;
                this.messages.push({
                  id: `error-${item.id}`,
                  role: "system",
                  content: reason,
                  status: "error",
                  timestamp: new Date(item.ended_at || item.started_at || turn.created_at).getTime(),
                });
              }
              break;
            }
          }
        }

        // Turns without a persisted user_message item (e.g. runtime-initiated
        // turns) still show the input summary as the turn's user bubble. A
        // compaction turn is excluded: that summary is the engine's label for
        // the request, and printing it would show a question nobody asked.
        if (!isCompactionTurn && !sawUserItem && turn.input_summary.trim()) {
          this.messages.splice(turnStartIdx, 0, {
            id: `user-${turn.id}`,
            role: "user",
            // Already the engine's own bounded summary (`SUMMARY_LIMIT`, cut
            // with an ellipsis); slicing it again dropped that ellipsis and
            // could split a surrogate pair.
            content: turn.input_summary.trim(),
            status: "complete",
            timestamp: new Date(turn.created_at).getTime(),
            turnIndex: this.currentBubbleTurnIndex(),
          });
        }

        flushAssistantSegment();

        // What this turn's commands changed, from the restore points the engine
        // recorded around each of them. Read after the turn's segments are
        // flushed: the cards these records hang off only exist then.
        this.applyTurnCallSnapshots(turn.workspace_snapshots, id);

        // Stamp the turn's usage onto its final assistant bubble so the
        // reloaded view shows the same ↑/↓ token chip as the live view
        // (which attaches usage to the last assistant message on
        // turn.completed). Only the last segment carries it, matching the
        // live path where messageComplete fires once per turn.
        if (turn.usage) {
          for (let mi = this.messages.length - 1; mi >= turnStartIdx; mi--) {
            if (this.messages[mi].role === "assistant") {
              this.messages[mi].usage = turn.usage;
              break;
            }
          }
        }

        if (isCompactionTurn) {
          // One note per compaction, carrying the same engine text the live view
          // reported. The engine keeps a single item per pass and rewrites it
          // with the outcome, so there is no separate "started" record to
          // replay — the reloaded transcript is the result, not the process.
          if (compactionText) {
            this.messages.push({
              id: `note-${turn.id}`,
              role: "system",
              content: compactionText,
              status: "complete",
              timestamp: new Date(turn.ended_at || turn.created_at).getTime(),
              // The body the live view showed, from the same record — so a
              // reload does not silently drop what the user could already read.
              ...(compactionSummary && turn.id === lastCompactionTurnId
                ? { compactionSummary }
                : {}),
            });
          }
        } else if (
          !emittedErrorNote &&
          // Only a turn with no user record of its own is left with nothing but
          // its summary to draw. A turn whose question is on screen and whose
          // answer was never written (a seeded compacted history, a turn that
          // never ran) must not answer itself: printing `input_summary` under
          // the question invents model output nobody wrote.
          !sawUserItem &&
          !this.messages.slice(turnStartIdx).some((m) => m.role === "assistant")
        ) {
          // Preserve the legacy behavior for turns with no assistant output
          // at all: emit the fallback bubble (input summary preview) rather
          // than rendering nothing for the turn.
          this.messages.push({
            id: `assistant-${turn.id}`,
            role: "assistant",
            content: turn.input_summary.slice(0, 100),
            // A turn whose record exists but whose work has not finished is
            // still running; only a settled turn can be called failed.
            status: turn.status === "completed"
              ? "complete"
              : turnIsRunning
                ? "streaming"
                : "error",
            timestamp: new Date(turn.ended_at || turn.created_at).getTime(),
          });
        }

        // The turn's last assistant bubble closes it, and that is where the
        // branch action belongs: a fork keeps the turn it names, so the row
        // sits under the answer rather than on the question. Only the closing
        // segment carries it — a steered turn's earlier segments are the same
        // turn, and a compaction is not a conversation turn at all.
        //
        // A turn still in flight is not a branch point either: its answer is
        // not written yet, so a fork naming it would keep a half-turn. Every
        // finished turn before it stays branchable, which is how a person
        // branches away from a turn that is going the wrong way without
        // stopping it.
        if (!isCompactionTurn && !turnIsRunning) {
          for (let mi = this.messages.length - 1; mi >= turnStartIdx; mi--) {
            if (this.messages[mi].role === "assistant") {
              this.messages[mi].branchTurnId = turn.id;
              // The same bubble carries the turn's own length, so a reloaded
              // transcript says how long the answer took without asking the
              // engine for a second read.
              this.messages[mi].durationMs = turnDurationMs(turn);
              // …and when it ended, which is the other half of the timeline:
              // the length says how much work, the stamp says when. The turn is
              // settled here, so `ended_at` is the engine's own instant; a
              // record that lacks it falls back to the bubble's own timestamp
              // rather than inventing "now" for an old answer.
              this.messages[mi].completedAt = turnInstantMs(turn.ended_at) ?? this.messages[mi].timestamp;
              break;
            }
          }
        }
      }

      // The thread's finished turns are a lower bound on the session's work
      // time; keep whichever is larger. Read before the stats refresh below,
      // which publishes the figure. Every one of them is now accounted for, so
      // a completion the stream replays for one of them is not rolled again.
      this.cumulativeTurnSecs = Math.max(this.cumulativeTurnSecs, Math.round(threadTurnMs / 1000));
      for (const turnId of countedTurnIds) this.countedTurnSecs.add(turnId);

      // Unconditional: the panel describes the thread that is now on screen.
      // Publishing only when something changed left the previous thread's
      // changes (and checklist) on screen after switching to a thread that
      // has none — the one case where "nothing to say" must still be said.
      this.refreshWorkPanel();

      // "Last turn" cache stats come from the most recent persisted usage
      // record; token/cost TOTALS are fetched from the TUI runtime below,
      // which owns the rate tables and the recorded-time pricing.
      for (const turn of detail.turns) {
        if (turn.usage) {
          const u = turn.usage;
          this.lastCacheHitTokens = u.prompt_cache_hit_tokens ?? 0;
          this.lastCacheMissTokens = u.prompt_cache_miss_tokens ?? Math.max(0, u.input_tokens - (u.prompt_cache_hit_tokens ?? 0));
          this.lastInputTokens = u.input_tokens;
          this.lastOutputTokens = u.output_tokens;
        }
      }
      // Read, but not waited on: these totals repaint a chip in the status
      // bar, and this rebuild is what the reader is actually waiting for.
      // Holding the transcript back for a round trip to the pricing engine
      // added that round trip to every switch; the read publishes its own
      // `sessionStats` when it lands (see `refreshThreadUsage`), so nothing
      // downstream has to wait for it here.
      void this.refreshThreadUsage(id);

      // Switching back into a thread whose turn is still running server-side:
      // re-align the view with that turn so live SSE routes correctly, the
      // Stop/Steer controls work, and turn.completed bookkeeping (usage,
      // auto-save) applies. The runtime kept the turn alive while we were
      // away; we only resume observing it.
      const lastTurn = detail.turns[detail.turns.length - 1];
      if (lastTurn && (lastTurn.status === "in_progress" || lastTurn.status === "queued")) {
        this.currentTurnId = lastTurn.id;
        // The rebuild already drew this turn's segment when it had any record
        // to draw — and registered the still-running cards on it for their own
        // results. A placeholder here would clear those registrations and
        // append an empty bubble below the cards that are already streaming.
        // Only a turn with no recorded output yet needs one.
        const segmentId = `assistant-${lastTurn.id}`;
        const hasSegment = this.messages.some(
          (m) => m.role === "assistant" && (m.id === segmentId || m.id.startsWith(`${segmentId}-s`))
        );
        if (!hasSegment) this.ensureAssistantPlaceholderForExternalTurn(lastTurn.id);
        this.startPeriodicTaskRefresh();
        this.postMessage({ type: "turnStarted", turnId: lastTurn.id, startedAtMs: turnStartedAtMs(lastTurn) });
      } else {
        // Back on an idle conversation. Any running figure still held for it
        // describes a turn the settled totals above already include — say, one
        // that finished after its background watch was dropped — so carrying
        // it would count that turn twice. The context chip is not re-read here
        // on purpose: `/context` goes through the thread's engine and would
        // load one just to paint a chip. The thread keeps the reading it
        // already has, which is why those readings are stored per thread.
        this.clearLiveTurnUsage(id);
      }
      // The running figure and the context reading are keyed by thread, so a
      // return to a parked conversation resumes them; repaint both now rather
      // than at the next receipt.
      this.sendSessionStats();
      this.publishContextUsage();

      // A conversation rebuilt from history keeps what it is still waiting on.
      // The runtime holds a pending approval across a view switch, but the
      // `approval.required` event that announced it sits behind the cursor this
      // view resumes from, so the stream never repeats it — without this a
      // thread the rail calls "needs you" opens looking idle, with no card and
      // no panel. Seeded *before* the rebuild so the webview's own copy of the
      // tool row carries it, which is what lets a later re-render redraw it.
      this.seedPendingApprovals(detail);
      this.postMessage({
        type: "loadHistory",
        messages: this.messages,
        planApprovalFor: this.planApprovalTargetId(this.turnMode(lastTurn)),
      });
      // What the view now holds. A handshake that follows this must not
      // rebuild the same conversation for the same view a second time.
      this.deliveredTranscript = { threadId: id, generation: this.webviewGeneration };
      // After the rebuild, never before: it clears the approval panel, so a
      // prompt offered ahead of it would be wiped by its own history draw.
      this.postPendingPrompts(id, detail);
      // The rebuild is done asking: send the panel the one state it ended
      // with, rather than the hundreds it asked for along the way.
      this.endChangesPanelBatch();
      this.postMessage({ type: "status", text: `Loaded ${this.messages.length / 2} turns` });
      return this.lastEventSeq;
    } catch (err) {
      // Closed on the way out too: a batch left open would keep suppressing the
      // panel for every conversation that follows.
      this.endChangesPanelBatch();
      this.postMessage({
        type: "error",
        message: formatError("Failed to load history", err),
      });
      return this.lastEventSeq;
    }
  }

  /** Re-attach the approvals a rebuilt conversation is still waiting on.
   *
   *  An approval outlives the view that raised it: the runtime keeps the
   *  waiter across a view switch, but the event that announced it is behind
   *  the cursor this view resumes from (`replay_events` skips
   *  `seq <= since_seq`), so the stream never repeats it. The typed pending
   *  list is the authority instead, and the tool row — not just the panel — is
   *  seeded with it: the renderer draws the request's line from the tool
   *  call's own state and re-hands every still-pending approval to the panel
   *  on each rebuild, so a re-render cannot quietly drop a request nobody
   *  answered.
   *
   *  `tool_call_id` is the correlator the runtime documents for exactly this
   *  ("a client resuming from a snapshot needs it to attach the prompt to the
   *  tool row it belongs to"), and it is the id history restores onto the row
   *  from the item's `tool_use_id`. */
  private seedPendingApprovals(detail: ThreadDetailResponse): void {
    for (const req of detail.pending_approvals || []) {
      const tc = req.tool_call_id ? this.findToolCall(req.tool_call_id) : undefined;
      if (!tc) continue;
      tc.status = "awaiting_approval";
      tc.displayName = friendlyToolName(req.tool_name);
      tc.approvalId = req.id;
      tc.approvalSummary =
        req.description || req.intent_summary || friendlyToolName(req.tool_name);
    }
  }

  /** Offer the prompts the message list cannot carry.
   *
   *  A user-input question is drawn into a message body by its own message
   *  rather than by the renderer, and an approval whose tool row never made it
   *  into the conversation has no card to hang a line on. The panel is the only
   *  place either can be answered, and a question has to sit in one of the maps
   *  `handleUserInputSelect` reads — an input the rail never expanded is in
   *  neither of them, so its buttons would post an answer nowhere. */
  private postPendingPrompts(threadId: string, detail: ThreadDetailResponse): void {
    const offered = new Set<string>();
    const offer = (inputId: string, questions: UserInputState["questions"], turnId?: string) => {
      if (offered.has(inputId)) return;
      offered.add(inputId);
      this.postMessage({
        type: "userInputRequired",
        messageId: this.messageIdForTurn(turnId),
        inputId,
        questions,
      });
    };

    for (const req of detail.pending_user_inputs || []) {
      // A rail card may already hold this question, with answers collected
      // there. Leave that state where it is — `handleUserInputSelect` reads both
      // maps — instead of registering a second, blank copy that would win the
      // lookup and throw the collected answers away. The bar is posted either
      // way: the question is on screen now, so it has to be answerable here.
      if (!this.pendingUserInputs.has(req.id) && !this.backgroundUserInputs.has(req.id)) {
        this.pendingUserInputs.set(req.id, {
          threadId,
          turnId: req.turn_id,
          questions: req.request.questions,
          answers: [],
          answeredQuestions: new Set(),
        });
      }
      offer(req.id, req.request.questions, req.turn_id);
    }

    // Then the questions this client already holds for this thread, whether or
    // not this snapshot names them.
    //
    // A rebuild clears the transcript, and the bar a question draws is part of
    // it — so every rebuild has to put the bar back. The engine's list is the
    // authority on what is new, but it is a point-in-time read: a snapshot that
    // races the settle bookkeeping can come back without a request this client
    // is still holding, and believing it alone erases a bar the turn is still
    // blocked on. The client's own hold is the copy that cannot vanish between
    // snapshots; it is only emptied when the runtime reports the request
    // answered or cancelled, or when this client submits it.
    //
    // Both holds are redrawn, not just the view's: a question answered from the
    // rail card without switching lives in the background map, and once this
    // thread is the one on screen that is no longer a reason to leave it off
    // the transcript.
    for (const [inputId, state] of this.pendingUserInputs) {
      if (state.threadId !== threadId) continue;
      offer(inputId, state.questions, state.turnId);
    }
    for (const [inputId, state] of this.backgroundUserInputs) {
      if (state.threadId !== threadId) continue;
      offer(inputId, state.questions, state.turnId);
    }

    for (const req of detail.pending_approvals || []) {
      // A row that rendered already carries this one; posting it again would
      // only re-open a panel that is already open.
      if (req.tool_call_id && this.findToolCall(req.tool_call_id)) continue;
      this.postMessage({
        type: "approvalRequired",
        approvalId: req.id,
        toolName: friendlyToolName(req.tool_name),
        rawToolName: req.tool_name,
        summary: req.description || req.intent_summary || friendlyToolName(req.tool_name),
      });
    }
  }

  /** Retire an approval everywhere this client still holds it: the live entry
   *  it was registered under, and every rebuilt tool row the same id was seeded
   *  onto (`seedPendingApprovals`). Passing null retires all of them, which is
   *  the interrupt case — nothing this client is holding is still pending then.
   *
   *  The rows need this as much as the live entry does: the webview draws a
   *  pending approval's line, and hands the request to the panel, from the tool
   *  call's own state, so a row still naming an answered approval would offer
   *  buttons for it again the next time the conversation is rebuilt from that
   *  state. */
  private retireApproval(approvalId: string | null, status: "running" | "error"): void {
    if (approvalId === null) this.pendingApprovals.clear();
    else this.pendingApprovals.delete(approvalId);
    // Its cue is spent: a later request id is a new one, and rings as such.
    if (approvalId === null) this.announcedApprovals.clear();
    else this.announcedApprovals.delete(approvalId);
    // The map's entry is one of these calls (it is resolved out of
    // `this.messages`), so the scan retires it along with the seeded rows.
    for (const msg of this.messages) {
      for (const tc of msg.toolCalls || []) {
        if (!tc.approvalId) continue;
        if (approvalId !== null && tc.approvalId !== approvalId) continue;
        tc.status = status;
        tc.approvalId = undefined;
      }
    }
  }

  /** The rebuilt tool row a pending approval gates, by provider call id. */
  private findToolCall(toolCallId: string): ToolCallInfo | undefined {
    for (const msg of this.messages) {
      for (const tc of msg.toolCalls || []) {
        if (tc.itemId === toolCallId) return tc;
      }
    }
    return undefined;
  }

  /** The message a turn's output rendered into, so a prompt belonging to that
   *  turn lands on it instead of on whatever came last. */
  private messageIdForTurn(turnId: string | undefined): string | undefined {
    const id = turnId ? `assistant-${turnId}` : "";
    if (id && this.messages.some((msg) => msg.id === id)) return id;
    return this.messages[this.messages.length - 1]?.id;
  }

  /**
   * Which prompts of a saved session were mid-turn steering, from the Runtime.
   *
   * A saved document cannot answer this. A steer and a fresh turn are written
   * identically — `role: "user"` plus the engine's metadata block — and a
   * compacted history legitimately holds long runs of user prompts whose answers
   * were condensed into the handoff note. Counting positions in that document
   * badged eighteen real turns as steering in one transcript.
   *
   * The Runtime does record it: a steer is a `user_message` item inside the turn
   * that was already running, and the turn's `input_summary`/first item is the
   * prompt that opened it. So when the thread that owns this document is still
   * in the store, its turn items are the authority — read, never guessed. No
   * thread (deleted, archived away, a document from another machine) means no
   * marks, which is the honest answer: steering is simply unknown there.
   *
   * Best-effort by design: this only decorates bubbles, so a Runtime that cannot
   * answer costs the badges, never the transcript. It never rejects — the
   * caller awaits it inside the session load, and a failed lookup must not be
   * able to report the document as unopenable.
   */
  private async sessionSteerMarks(sessionId: string): Promise<SteerMark[] | null> {
    try {
      const threads = await this.api.listThreads({
        limit: 200,
        include_archived: true,
        timeoutMs: ChatProvider.STEER_MARKS_TIMEOUT_MS,
      });
      const owners = (threads || [])
        .filter((thread) => thread.session_id === sessionId)
        // A conversation can be re-bound to a newer thread; the most recently
        // written one holds the current turn structure.
        .sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")));
      if (owners.length === 0) return null;

      const detail = await this.api.getThreadDetail(owners[0].id, {
        timeoutMs: ChatProvider.STEER_MARKS_TIMEOUT_MS,
      });
      const itemById = new Map(detail.items.map((item) => [item.id, item]));
      const marks: SteerMark[] = [];
      for (const turn of detail.turns) {
        let opening = true;
        for (const itemId of turn.item_ids || []) {
          const item = itemById.get(itemId);
          if (!item || item.kind !== "user_message") continue;
          // Records this client does not draw are not prompts either: a
          // runtime-owned notice or a compaction checkpoint must not consume the
          // "first prompt" slot and turn the real question into a steer.
          const raw = item.detail || item.summary || "";
          if (isInternalRuntimeHandoffText(raw)) continue;
          if (compactionCheckpointTextBody(raw) !== null) continue;
          const text = stripTurnMeta(raw).trim();
          if (!text) continue;
          marks.push({
            text,
            steered: !opening,
            undelivered: item.status === "canceled",
          });
          opening = false;
        }
      }
      // Nothing to decorate: behave exactly as if there were no thread.
      return marks.some((mark) => mark.steered) ? marks : null;
    } catch (err) {
      this.debugLog(`steer marks unavailable: ${getErrorMessage(err)}`);
      return null;
    }
  }

  public async loadSessionMessages(sessionId: string): Promise<void> {
    this.parkCurrentThread();
    // A saved document is read and replayed before anything can be drawn, and
    // a large one takes seconds; the view says so rather than leaving the
    // previous conversation on screen.
    this.announceConversationLoad();
    // Started before the document read and awaited only where the rebuild needs
    // it, so decoration never adds a serial round trip in front of a
    // conversation that is ready to draw.
    const steerMarksPromise = this.sessionSteerMarks(sessionId);
    try {
      const session = await this.api.getSession(sessionId);
      const title = session.metadata.title || "Session";

      this.sessionState.reset();
      this.shellTaskCommands.clear();
      // A different conversation's work is not this one's: the ids that guard
      // the worked total against a replayed completion belong to the stats
      // that were just zeroed.
      this.countedTurnSecs.clear();
      this.viewingSessionId = sessionId;
      // A saved session has no live engine behind it, so there is no live
      // context-window reading to show, and no running turn to describe.
      // Publishing against the session view (no thread) clears the chip
      // without discarding the readings the threads themselves still own.
      this.publishContextUsage();
      this.viewingSessionWorkspace = session.metadata.workspace || null;
      // The session's own provider route, not the picker's: this session was
      // saved on it and `POST /v1/sessions/{id}/resume-thread` builds its
      // thread from exactly these two fields. Without them the toolbar
      // described the picker's route while the conversation on screen would
      // run on its own as soon as a message resumed it — the model chip
      // followed the session and the provider chip did not.
      this.viewingSessionProvider = session.metadata.model_provider?.trim() || null;
      this.viewingSessionProviderId = session.metadata.model_provider_id?.trim() || null;
      this.viewingSessionModel = session.metadata.model?.trim() || null;

      // Tell the webview which model/mode this session uses so the status
      // bar reflects the loaded session (not the user's global default).
      // We deliberately do NOT update the global VSCode config — that would
      // permanently change defaultModel/defaultMode and cause every new
      // conversation to inherit the session's mode, even after the user
      // moves on to a different task (e.g. a plan-mode session would lock
      // the extension into plan mode forever).
      const sessionModel = session.metadata.model;
      const sessionMode = normalizeMode(session.metadata.mode || "agent");
      const cfg = vscode.workspace.getConfiguration("brotherwhale");
      // A session with no model recorded falls back to the model its own route
      // would run, not to one global value shared by every provider.
      const currentModel = this.getCurrentModel();
      this.postMessage({
        type: "settingsUpdated",
        model: sessionModel || currentModel,
        mode: sessionMode,
        posture: this.getCurrentPosture(),
        reasoningEffort: cfg.get<string>("reasoningEffort", "auto"),
      });
      // The provider chip and the model menu describe the route on screen, and
      // for a viewed session that route is this session's — so it is published
      // now, not only after a message resumes it into a thread.
      this.postProviders();

      // Stash the session's persisted cost so it can be restored after
      // resumeSessionThread + loadThread (which zero stats because seeded
      // turns have no usage data). Mirrors TUI's apply_loaded_session.
      const cost = session.metadata.cost;
      if (cost) {
        this.pendingSessionCost = {
          sessionCostUsd: cost.session_cost_usd || 0,
          sessionCostCny: cost.session_cost_cny || 0,
          subagentCostUsd: cost.subagent_cost_usd || 0,
          subagentCostCny: cost.subagent_cost_cny || 0,
          displayedCostHighWaterUsd: cost.displayed_cost_high_water_usd || 0,
          displayedCostHighWaterCny: cost.displayed_cost_high_water_cny || 0,
          totalTokens: session.metadata.total_tokens || 0,
          cumulativeTurnSecs: session.metadata.cumulative_turn_secs || 0,
        };
      }

      // A saved document can carry a block this client cannot read. The runtime
      // writes an expanded `[Attached image: …]` attachment's block as `null`,
      // and every reader below walks the blocks assuming objects — so one
      // unreadable entry used to throw "Cannot read properties of null" out of
      // the replay and take the whole session with it: the conversation would
      // not open at all, while the same conversation's thread, built from turn
      // items rather than this document, opened fine.
      //
      // Unreadable entries are dropped once, here, rather than guarded at each
      // of the dozen places that read a block's `type`. The text the runtime
      // wrote around the attachment still names it, so nothing readable is
      // lost, and a block nothing can read has nothing to render from.
      const rawMessages = (session.messages as Array<{
        role: string;
        content: Array<SessionContentBlock | null>;
      }>).map((message) => ({
        ...message,
        content: (Array.isArray(message.content) ? message.content : []).filter(
          (block): block is SessionContentBlock => !!block && typeof block === "object"
        ),
      }));

    const globalToolCalls: ToolCallInfo[] = [];
    const globalToolIdMap: Map<string, number> = new Map();
    const getToolResultText = (block: {
      content?: string;
      content_blocks?: Array<{ type: string; text?: string }>;
    }): string => {
      if (typeof block.content === "string") {
        return block.content;
      }
      if (Array.isArray(block.content_blocks)) {
        return block.content_blocks
          .map((part) => part.text || "")
          .filter((text) => text.length > 0)
          .join("\n");
      }
      return "";
    };
    const updateFileChangeCard = (toolCall: ToolCallInfo, failed: boolean): void => {
      if (failed) {
        // An unsuccessful file tool changed nothing, and the live view shows
        // no card for it either: the runtime reports it as `item.failed`,
        // which never reaches the change-card path. Drop the card the
        // tool_use block provisionally created so a replay matches.
        toolCall.fileChange = undefined;
        return;
      }
      if (!isFileChangeTool(toolCall.name) || !toolCall.input) return;
      const fileChange = detectFileChange({
        toolName: toolCall.name,
        input: toolCall.input as Record<string, unknown> | undefined,
        output: toolCall.output || "",
      });
      if (fileChange) {
        toolCall.fileChange = fileChange;
      }
    };

    let i = 0;
    // One change group per user turn, so a *viewed* session's Changes panel is
    // grouped by turn exactly like a live thread's. The appends themselves
    // happen after this pass (a card's fileChange is only final once its
    // tool_result has been read), so each tool call records the group it was
    // created in and the batch below replays that.
    this.resetChangeGroups();
    const changeTurnByCallIdx: number[] = [];
    // Steering provenance for this document, when the Runtime still keeps the
    // thread that owns it. Consumed in transcript order, matched by prompt text:
    // a document that has drifted from its thread matches nothing and keeps its
    // plain bubbles, rather than inheriting another transcript's badges.
    const marks = await steerMarksPromise;
    let markCursor = 0;
    const takeSteerMark = (text: string): SteerMark | undefined => {
      if (!marks) return undefined;
      const want = promptMatchKey(text);
      for (let k = markCursor; k < marks.length; k++) {
        if (promptMatchKey(marks[k].text) === want) {
          markCursor = k + 1;
          return marks[k];
        }
      }
      return undefined;
    };
    while (i < rawMessages.length) {
      const msg = rawMessages[i];

      if (msg.role === "user" && msg.content.every((b) => b.type === "tool_result")) {
        for (const block of msg.content) {
          if (block.type === "tool_result" && block.tool_use_id) {
            const idx = globalToolIdMap.get(block.tool_use_id);
            if (idx !== undefined && globalToolCalls[idx]) {
              const outputText = getToolResultText(block);
              globalToolCalls[idx].output = outputText;
              globalToolCalls[idx].status = block.is_error ? "error" : "complete";
              updateFileChangeCard(globalToolCalls[idx], !!block.is_error);
            }
          }
        }
        i++;
        continue;
      }

      if (msg.role === "user") {
        // Each user text is its own bubble, never concatenated into one blob.
        // What this loop must *not* do is guess which of them were mid-turn
        // steers: a saved session records a steer and a fresh turn identically
        // (`role: "user"` plus the engine's metadata block), and a compacted
        // history legitimately holds long runs of user prompts whose answers
        // were condensed away — so "follows another user message" is not
        // evidence of steering. Ranking them by that rule badged every retained
        // prompt after the first as a steer. Authority for steering is the
        // thread view, where a steer is its own `user_message` item inside a
        // turn; a session document carries no such marker at all.
        while (i < rawMessages.length && rawMessages[i].role === "user") {
          const textBlocks: string[] = [];
          for (const block of rawMessages[i].content || []) {
            if (block.type === "text" && block.text) {
              textBlocks.push(block.text);
            }
          }
          i++;

          // The runtime-owned check reads the blocks as stored: its second
          // signal is the provenance line in the *trailing* metadata block, so
          // it must run before that block is dropped from the prompt below.
          if (isInternalRuntimeHandoff(textBlocks)) continue;

          // A compaction's handoff note is persisted as a user-role message
          // (strict chat templates accept no other role mid-conversation), but
          // nobody typed it: it is the record of the turns it replaced. Drawn
          // as a user bubble it reads as a giant prompt, so it becomes the note
          // the thread view shows for the same event, with the whole handoff
          // kept beneath it — collapsed, because it can run to thousands of
          // words and is the only surviving account of those turns.
          if (isCompactionCheckpoint(textBlocks)) {
            this.messages.push({
              id: `note-compaction-${this.messages.length}`,
              role: "system",
              content: t().contextCompacted,
              status: "complete" as const,
              timestamp: Date.now(),
              compactionSummary: compactionCheckpointBody(textBlocks),
              _realContent: true,
            } as ChatMessage & { _realContent: boolean });
            continue;
          }

          // A live turn's user message is stored as two text blocks: the
          // person's prompt and the engine's `<turn_meta>` envelope appended
          // after it. Drop the envelope per block, the way the TUI does
          // (`message_text_for_history`), instead of joining first and peeling
          // only a *leading* envelope — the joined form put every reloaded
          // turn's date/workspace/posture preamble in the bubble.
          const combined = stripTurnMeta(
            textBlocks.filter((block) => !isTurnMetaEnvelope(block)).join("\n")
          );
          if (!combined.trim()) continue;

          // A steer the Runtime still remembers belongs to the turn above it,
          // not to a new one — the same rule the thread view applies from the
          // items themselves. Without a mark (no thread, or a document that no
          // longer matches it) the bubble is simply its own turn.
          const mark = takeSteerMark(combined);
          // A mark on the document's very first prompt has no turn to belong
          // to (the Runtime always records the opening prompt first), so it is
          // treated as an opening turn rather than filed under group 0.
          const isSteer = !!mark?.steered && this.currentChangeTurn > 0;
          const turnIndex = isSteer
            ? this.currentChangeTurn
            : this.beginChangeTurn(combined, Date.now());

          this.messages.push({
            id: `user-turn-${this.messages.length}`,
            role: "user",
            content: combined,
            status: "complete" as const,
            timestamp: Date.now(),
            steered: isSteer || undefined,
            undelivered: mark?.undelivered || undefined,
            turnIndex,
            _realContent: true,
          } as ChatMessage & { _realContent: boolean });
        }
      } else {
        const blocks: ContentBlock[] = [];
        const turnToolCallIndices: number[] = [];

        while (i < rawMessages.length && rawMessages[i].role !== "user") {
          for (const block of rawMessages[i].content || []) {
            if (block.type === "text" && block.text) {
              blocks.push({ type: "text", content: block.text });
            } else if (block.type === "thinking" && (block.thinking || block.text)) {
              blocks.push({ type: "thinking", content: block.thinking || block.text || "" });
            } else if ((block.type === "tool_use" || block.type === "server_tool_use") && block.id && block.name) {
              const idx = globalToolCalls.length;
              globalToolIdMap.set(block.id, idx);
              const toolCall: ToolCallInfo = {
                name: block.name,
                displayName: friendlyToolName(block.name),
                input: block.input || {},
                status: "pending",
                itemId: block.id,
              };
              updateFileChangeCard(toolCall, false);
              globalToolCalls.push(toolCall);
              changeTurnByCallIdx.push(this.currentChangeTurn);
              // A command run through a shell tool: this turn's changes may all
              // have come through it, and the Changes panel lists file-tool
              // changes only. Marked against the group this call was created
              // in — the index recorded just above, which the batch below also
              // replays — so the note lands on the turn that ran the command.
              if (isShellTool(toolCall.name)) {
                this.noteShellCommandInChangeTurn();
              }
              blocks.push({ type: "tool_call", toolCallIdx: idx });
              turnToolCallIndices.push(idx);
            } else if (block.type === "tool_result" && block.tool_use_id) {
              const idx = globalToolIdMap.get(block.tool_use_id);
              if (idx !== undefined && globalToolCalls[idx]) {
                const outputText = getToolResultText(block);
                globalToolCalls[idx].output = outputText;
                globalToolCalls[idx].status = block.is_error ? "error" : "complete";
                updateFileChangeCard(globalToolCalls[idx], !!block.is_error);
              }
            }
          }
          i++;
        }

        while (i < rawMessages.length && rawMessages[i].role === "user"
          && rawMessages[i].content.every((b) => b.type === "tool_result")) {
          for (const block of rawMessages[i].content) {
            if (block.type === "tool_result" && block.tool_use_id) {
              const idx = globalToolIdMap.get(block.tool_use_id);
              if (idx !== undefined && globalToolCalls[idx]) {
                const outputText = getToolResultText(block);
                globalToolCalls[idx].output = outputText;
                globalToolCalls[idx].status = block.is_error ? "error" : "complete";
                updateFileChangeCard(globalToolCalls[idx], !!block.is_error);
              }
            }
          }
          i++;
        }

        const finalText = blocks
          .filter((b) => b.type === "text")
          .map((b) => b.content || "")
          .join("\n")
          .trim();
        const hasThinking = blocks.some((b) => b.type === "thinking");

        const turnToolCalls = turnToolCallIndices.length > 0
          ? turnToolCallIndices.map((idx) => globalToolCalls[idx])
          : undefined;

        if (!finalText && !hasThinking && !turnToolCalls) continue;

        if (turnToolCallIndices.length > 0) {
          const globalToLocal = new Map<number, number>();
          turnToolCallIndices.forEach((gIdx, lIdx) => globalToLocal.set(gIdx, lIdx));
          for (const b of blocks) {
            if (b.type === "tool_call" && b.toolCallIdx !== undefined) {
              b.toolCallIdx = globalToLocal.get(b.toolCallIdx) ?? b.toolCallIdx;
            }
          }
        }

        this.messages.push({
          id: `assistant-turn-${this.messages.length}`,
          role: "assistant",
          content: finalText,
          toolCalls: turnToolCalls,
          blocks: blocks.length > 0 ? blocks : undefined,
          status: "complete" as const,
          timestamp: Date.now(),
          _realContent: true,
        } as ChatMessage & { _realContent: boolean });
      }
    }

    // Collect file changes from reconstructed tool calls so the sidebar
    // Changes panel reflects the loaded session (mirrors loadHistory).
    for (let ci = 0; ci < globalToolCalls.length; ci++) {
      const tc = globalToolCalls[ci];
      if (tc.fileChange) this.appendFileChange(tc.fileChange, changeTurnByCallIdx[ci]);
    }
    // The engine's own receipt for a call it made is authoritative; the
    // reconstruction covers whatever it leaves out (a session it does not hold,
    // or a call whose receipt it no longer keeps). Read in that order so a
    // derived patch never stands in for the runtime's own answer. Both run
    // *after* the transcript is posted, below: neither is needed to read the
    // conversation, and both can be slow.

    // ── Restore Work state from tool calls (checklist + strategy) ──
    // When viewing a saved session, the SSE event stream is not replaying,
    // so checklist / strategy must be reconstructed from the tool call inputs.
    // The tool output is just a text confirmation; the real data is in tc.input.
    let workRestored = false;
    for (let ti = globalToolCalls.length - 1; ti >= 0; ti--) {
      const tc = globalToolCalls[ti];
      if (!tc.input || Object.keys(tc.input).length === 0) continue;
      // Restore checklist from the last checklist_write (full state replacement)
      if (!workRestored && tc.name === "checklist_write") {
        const todos = tc.input.todos;
        if (Array.isArray(todos)) {
          const items = (todos as Array<Record<string, unknown>>).map((t, idx) => ({
            id: String(idx + 1),
            content: (t.content || "") as string,
            status: (t.status || "pending") as string,
          }));
          if (items.length > 0) {
            this.checklistItems = items;
            const done = items.filter(it => it.status === "completed").length;
            this.checklistCompletionPct = Math.round((done / items.length) * 100);
            workRestored = true;
          }
        }
      }
      // Restore strategy from the last update_plan
      if (tc.name === "update_plan") {
        const plan = tc.input.plan;
        if (Array.isArray(plan)) {
          this.strategySteps = (plan as Array<Record<string, unknown>>)
            .filter(s => typeof s.step === "string")
            .map(s => ({
              text: (s.step as string),
              status: (s.status || "pending") as string,
            }));
        }
      }
    }

    const msgCount = this.messages.length;
    const costUsd = session.metadata.cost?.session_cost_usd ?? 0;
    const costStr = costUsd > 0 ? ` | $${costUsd.toFixed(2)}` : "";
    const modelStr = session.metadata.model ? ` | ${session.metadata.model}` : "";

    this.postMessage({ type: "loadHistory", messages: this.messages, compactMode: true });
    // The diffs are resolved after the transcript is on screen. Their two
    // sources — the engine's receipts for these calls, and the files on disk —
    // are optional enrichment, and an engine that stops answering must not hold
    // the conversation hostage while the client waits out its socket timeout.
    // The panels are then published after that rebuild and never before it: the
    // rebuild clears the webview's shared diff store, and every Diff action the
    // Changes panel draws keys into that store, so panel state published first
    // left rows holding keys whose entries the rebuild had already dropped. A
    // Diff click then arrived with no diff and the host fell back to opening the
    // file — Open's behaviour under a Diff label, for every session opened from
    // the Sessions rail. The thread path publishes after its own rebuild for the
    // same reason (see `loadThread`).
    await this.fillSessionDiffsFromEngine(sessionId, globalToolCalls);
    this.backfillSessionFileDiffs(globalToolCalls);
    this.refreshWorkPanel();
    this.postMessage({
      type: "status",
      text: `Viewing: ${title.slice(0, 50)}${msgCount ? ` (${msgCount} msgs${costStr}${modelStr})` : ""}`
    });
    this.postMessage({
      type: "info",
      message: `Viewing session: ${title.slice(0, 80)}\n${msgCount} messages | ${session.metadata.total_tokens.toLocaleString()} tokens${costStr}${modelStr}\n\nStart typing to resume this session and continue the conversation.`
    });
    this.postMessage({ type: "sessionLoaded", sessionId: session.metadata.id });
    // A viewed session has no thread: the strip switches to the draft bucket,
    // the memos a resumed conversation inherits — not the previous thread's.
    // A reopen comes back to this view too, which means no thread.
    this.postMessageQueue();
    saveLastThreadId(this.currentWorkspaceKey(), null);
    // The Work panel's goal slot is thread-scoped and this view has no thread
    // yet, so it is re-pushed here the way the new-chat path does it: the slot
    // is reset by the sessionLoaded handler, and this replaces the previous
    // thread's goal with the session's own state (no goal, plus any background
    // goals still running).
    void this.refreshGoal();

    // Reflect the session's recorded stats so the stats bar doesn't keep
    // stale chips from the previously viewed thread. Cost metadata written
    // by TUI's runtime-API save endpoint is zero (it snapshots
    // messages/tokens but drops cost), so sessions with tokens but no
    // recorded cost render "—" in sendSessionStats instead of a fake
    // "<$0.0001". Input/output split is not recorded per session, so the
    // ↑/↓ chips stay hidden in view mode (totals appear in the info line).
    const viewCost = session.metadata.cost;
    this.sessionCostUsd = viewCost?.session_cost_usd || 0;
    this.sessionCostCny = viewCost?.session_cost_cny || 0;
    this.displayedCostHighWaterUsd = Math.max(
      viewCost?.displayed_cost_high_water_usd || 0,
      viewCost?.session_cost_usd || 0,
    );
    this.displayedCostHighWaterCny = Math.max(
      viewCost?.displayed_cost_high_water_cny || 0,
      viewCost?.session_cost_cny || 0,
    );
    this.totalTokens = session.metadata.total_tokens || 0;
    this.sendSessionStats();
    } catch (err) {
      const errorMsg = getErrorMessage(err);
      this.debugLog(`loadSessionMessages error: ${errorMsg}`);

      // Provide user-friendly error messages for common errors
      if (errorMsg.includes("404") || errorMsg.includes("not found")) {
        this.postMessage({
          type: "error",
          message: `Session not found. This session may have been deleted or is from a different workspace.\n\nSession ID: ${sessionId.slice(0, 8)}...`,
        });
        // Refresh session list to show current state
        this.refreshSessionList();
      } else if (errorMsg.includes("500") || errorMsg.includes("internal")) {
        this.postMessage({
          type: "error",
          message: `Server error while loading session. Please try again later.`,
        });
      } else {
        this.postMessage({
          type: "error",
          message: formatError("Failed to load session", err),
        });
      }

      // Reset state on error
      this.cleanup();
      this.postMessage({ type: "clearChat" });
    }
  }

  /** Forget the session binding this client is holding, because the thread it
   *  belongs to must not be saved under it.
   *
   *  `PUT /v1/sessions` makes the stored document match the saving thread's
   *  engine — it rewrites the transcript — so two threads must never write one
   *  document. Two of them otherwise would: a thread the runtime just created is
   *  empty and owns no session yet (the id still held belongs to the thread it
   *  replaced), and a fork's history is a prefix of the thread it came from, so
   *  *that* thread's document is the one thing it must not overwrite. Adopting a
   *  binding is `loadThread`'s job — never an inference from whatever id happened
   *  to be around. */
  private forgetSessionBinding(): void {
    this.currentSessionId = null;
  }

  /** Tell the view that a conversation is being rebuilt for it.
   *
   *  `GET /v1/threads/{id}` and the session read both cost seconds on a large
   *  conversation, and the webview has nothing to draw until they land. The
   *  announcement is what keeps the transcript from showing the previous
   *  conversation — or the welcome page, on a startup restore — as if the view
   *  were idle. Whatever draws next (loadHistory, clearChat) or fails (error)
   *  takes it away again; nothing here has to remember to. */
  private announceConversationLoad(): void {
    this.postMessage({ type: "conversationLoading", loading: true });
  }

  private async loadThread(threadId: string): Promise<void> {
    // Every way into a conversation lands here — a rail row, the startup
    // restore, a resumed session, undo/retry's fork — and each of them is a
    // read the runtime has to replay before a single row can be drawn. The
    // view says so instead of sitting on the previous conversation (or, at
    // startup, the welcome page) as if the click had missed.
    this.announceConversationLoad();
    // Switching parks the outgoing thread instead of interrupting it: the
    // runtime keeps the turn running server-side and the background watcher
    // keeps its badges/notifications alive (upstream web client behaviour).
    this.parkCurrentThread();
    // The thread we are about to view is no longer background: drop the
    // watcher it may still have, or its stream keeps delivering the same
    // events a second time (duplicate notifications, duplicate auto-saves).
    this.stopBackgroundWatch(threadId);
    this.backgroundThreads.delete(threadId);
    this.sessionState.reset();
    this.shellTaskCommands.clear();
    // The worked total restarts with the conversation it describes, so the
    // turns it already accounts for start from nothing here.
    this.countedTurnSecs.clear();
    // The readings are keyed by thread, so the outgoing conversation keeps
    // its own and this one shows its own: publishing now repaints for the
    // thread being opened rather than leaving the previous thread's numbers
    // under a different conversation.
    this.publishContextUsage();

    try {
      this.currentThread = await this.api.getThread(threadId);

      // If the thread's workspace doesn't match the current workspace,
      // update it so the engine operates on the current workspace's files
      // and events flow correctly through the current engine.
      const currentWorkspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (currentWorkspace && this.currentThread.workspace !== currentWorkspace) {
        const oldWorkspace = this.currentThread.workspace;
        try {
          const updatedThread = await this.api.updateThread(threadId, {
            workspace: currentWorkspace,
          });
          this.currentThread = mergeThreadRecord(this.currentThread, updatedThread, {
            workspace: currentWorkspace,
          });
          this.postMessage({
            type: "info",
            message: `Thread workspace updated: ${oldWorkspace} → ${currentWorkspace}`,
          });
        } catch {
          // Non-critical: the turn may still work with the old workspace
          this.postMessage({
            type: "info",
            message: `Thread workspace (${oldWorkspace}) differs from current (${currentWorkspace}). Continuing may redirect output to the original workspace.`,
          });
        }
      }

      // The runtime owns the thread → session binding and this record is the
      // only place a client can read it. Adopting it keeps auto-save an update
      // of the conversation's own document: without it the next completed turn
      // saves with no session id, the runtime mints a second document for the
      // same history, and the one this thread was bound to is left behind.
      // Every path that establishes `currentThread` has to read it from here.
      this.currentSessionId = this.currentThread.session_id ?? null;

      await this.loadHistory(threadId);
      this.subscribeToEvents();
      // The thread record only. `loadHistory` above has already handed this
      // view the transcript, and this message is the one that names the
      // conversation it belongs to: the handler reads `thread`/`threadId` and
      // nothing else out of it, so a second copy of `messages` was a second
      // full serialisation of the conversation plus a second markdown pass
      // over every block (see `postMessage`) — the same megabytes, twice, for
      // a field nobody reads.
      this.postMessage({
        type: "threadLoaded",
        thread: this.currentThread,
      });
      // threadLoaded carries the thread itself, but nothing reads mode or
      // permission out of it, so the chips would otherwise keep naming the
      // thread we just left. Every switch lands here — the Threads rail, a
      // resumed session, undo's and retry's forked threads — which makes this
      // the one place the change has to be published.
      this.postCurrentSettings();
      // The queue strip follows the conversation: this thread's parked memos
      // replace the previous thread's, the same way the chips do.
      this.postMessageQueue();
      // This is now the conversation a reopen should come back to — the
      // record the startup restore reads.
      saveLastThreadId(this.currentWorkspaceKey(), threadId);
      this.postMessage({
        type: "status",
        text: `Thread ${threadId.slice(0, 12)}: ${this.messages.length} messages`,
      });
      // Refresh sidebar task/agent lists for the new thread before returning
      // so the webview and tests observe a stable post-load state.
      await Promise.allSettled([
        this.refreshTaskList(),
        this.refreshAgentRuns(),
      ]);
      // Push current work/changes state for this thread
      this.refreshWorkPanel();
      // Push the thread-scoped goal (or null) for the newly loaded thread.
      void this.refreshGoal();
    } catch (err) {
      // The wait is over even though no conversation arrived; the error below
      // is the answer, and a spinner left above it would promise a load that
      // is not happening.
      this.postMessage({ type: "conversationLoading", loading: false });
      this.postMessage({
        type: "error",
        message: formatError("Failed to load thread", err),
      });
    }
  }

  // ── User actions ──

  private static readonly MEDIA_EXTENSIONS: Record<string, string> = {
    ".png": "image", ".jpg": "image", ".jpeg": "image",
    ".gif": "image", ".webp": "image", ".bmp": "image",
    ".tif": "image", ".tiff": "image", ".ppm": "image",
    ".mp4": "video", ".mov": "video", ".m4v": "video",
    ".webm": "video", ".avi": "video", ".mkv": "video",
  };

  public async handleAttachFile(): Promise<void> {
    try {
      const uris = await vscode.window.showOpenDialog({
        canSelectMany: true,
        canSelectFiles: true,
        canSelectFolders: false,
        openLabel: t().attachFiles,
        title: t().attachFiles,
      });
      if (!uris || uris.length === 0) return;

      let attached = false;
      for (const uri of uris) {
        // Isolation per path: one unreadable entry (a stat that fails with
        // something other than ENOENT) must not cost the user the rest of
        // the selection.
        try {
          attached = this.attachPathAsAttachment(uri.fsPath) || attached;
        } catch (err) {
          this.postMessage({
            type: "error",
            message: formatError("Failed to attach file", err),
          });
        }
      }

      // Reached even when a path throws, so the webview and the host can never
      // disagree about what the next send will carry.
      if (attached) {
        this.postAttachmentsChanged();
      }
    } catch (err) {
      this.postMessage({
        type: "error",
        message: formatError("Failed to attach file", err),
      });
    }
  }

  /**
   * Attach files the user picked outside the composer — today the Explorer's
   * context menu (`brotherwhale.attachToChat`).
   *
   * This exists because VS Code's own drag never reaches the chat webview: for
   * a drag that started inside the window, pointer events are held off the
   * webview element for its whole duration (that is what makes a file dropped
   * over a webview open in an editor group) and the view pane's own
   * reordering dnd consumes them on the container. Nothing observed at the
   * Explorer row can arrive in the webview, so the file has to come in by
   * command instead.
   *
   * The chat is revealed first, because the point of the action is seeing what
   * got attached; the attach itself is the same per-path flow a drop or the
   * 📎 dialog uses, so validation, the chip list and the `@path` mention stay
   * one implementation.
   */
  public async handleExplorerAttach(
    uris: ReadonlyArray<vscode.Uri | undefined> | undefined
  ): Promise<void> {
    const paths: string[] = [];
    for (const uri of uris ?? []) {
      const fsPath = uri && typeof uri.fsPath === "string" ? uri.fsPath : "";
      // A multi-selection arrives as the clicked resource *and* the whole
      // selection depending on the menu, so the same path can be named twice.
      if (!fsPath || paths.indexOf(fsPath) >= 0) continue;
      paths.push(fsPath);
    }
    if (paths.length === 0) return;

    await this.revealChatView();
    this.handleAttachPaths(paths);
  }

  /**
   * Attach the terminal's current selection (the terminal context menu's
   * `brotherwhale.attachTerminalSelectionToChat`).
   *
   * VS Code has no API for reading a terminal selection, so the host copies it
   * through the clipboard: the user's clipboard is saved, emptied, and restored
   * around `workbench.action.terminal.copySelection`, so the only observable
   * side effect of the menu action is the text landing in the composer. If
   * nothing was selected the clipboard comes back empty and the action is a
   * no-op with a warning instead of attaching stale clipboard content.
   *
   * Like the Explorer attach, the chat is revealed first — the point of the
   * action is seeing what was attached — and the text is appended to whatever
   * draft is already in the composer rather than replacing it.
   */
  public async handleTerminalSelectionAttach(): Promise<void> {
    const savedClipboard = await vscode.env.clipboard.readText();
    try {
      await vscode.env.clipboard.writeText("");
      await vscode.commands.executeCommand(
        "workbench.action.terminal.copySelection"
      );
    } catch {
      /* No active terminal or the copy was refused — the read below reports
       * the empty selection through the same path as a real no-op. */
    }
    let selection = "";
    try {
      selection = (await vscode.env.clipboard.readText()).trim();
    } finally {
      await vscode.env.clipboard.writeText(savedClipboard);
    }

    if (!selection) {
      void vscode.window.showWarningMessage(
        "CodeWhale: no terminal selection to attach."
      );
      return;
    }

    await this.revealChatView();
    this.postMessage({
      type: "appendInputText",
      text: "```\n" + selection + "\n```",
    });
  }

  /** Bring the chat into view, so anything the host attaches on the user's
   *  behalf is visible where the next send will pick it up. The container
   *  command is the documented way in and the view's own focus command only
   *  exists once the view has been registered — neither is worth losing the
   *  attachment over, so a failure here is not propagated. */
  private async revealChatView(): Promise<void> {
    try {
      await vscode.commands.executeCommand("workbench.view.extension.brotherwhale");
      await vscode.commands.executeCommand(`${ChatProvider.viewType}.focus`);
    } catch {
      /* the attach still has to happen */
    }
  }

  /**
   * Publish the current attachment list to the webview.
   *
   * The list carries no previewUrl. A 5 MiB image is a ~6.7 MiB base64 string
   * and this list is re-published on every add / remove / send, so re-sending
   * those bytes each time would push megabytes through postMessage to rebuild
   * a 44px thumbnail the webview already has. Previews travel once, in their
   * own message; see announceAttachmentPreview.
   */
  private postAttachmentsChanged(): void {
    this.postMessage({
      type: "attachmentsChanged",
      attachments: this.currentAttachments.map((att) => ({
        id: att.id,
        kind: att.kind,
        path: att.path,
        name: att.name,
      })),
    });
  }

  /** Hand the webview one thumbnail payload, keyed by attachment id. Sent when
   *  the attachment is created — and again on webview reload, where the
   *  webview's cache is gone. Never sent as part of the list. */
  private announceAttachmentPreview(att: AttachmentRecord): void {
    if (!att.previewUrl) return;
    this.postMessage({
      type: "attachmentPreview",
      id: att.id,
      previewUrl: att.previewUrl,
    });
  }

  /** The workspace whose input-history file the panel reads and writes. The
   *  same folder the engine keys its runtime store by, so a window reopening
   *  a workspace comes back to the history it wrote — and a different
   *  workspace does not inherit it. */
  private currentWorkspaceKey(): string {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";
  }

  /** Publish the composer's persisted input history, newest first, for a
   *  webview that just (re)loaded and therefore has an empty copy. */
  private postInputHistory(): void {
    this.postMessage({
      type: "inputHistory",
      entries: loadInputHistory(this.currentWorkspaceKey()),
    });
  }

  // ── Queued memos (TUI /queue parity) ──
  // Prompts the user parked instead of sending, dispatched only when they
  // pick the moment: ▶ in the panel runs one now, `/queue run <n>` does it
  // from the box. Parked before the first send they live under the draft
  // bucket and migrate onto the thread that send creates.

  /** Which bucket the queue actions address: the thread on screen, or the
   *  draft bucket while no thread exists (new chat, viewed saved session). */
  private queueThreadKey(): string {
    return this.currentThread?.id ?? DRAFT_QUEUE_KEY;
  }

  private messageQueueFor(threadKey: string): QueuedPrompt[] {
    return loadMessageQueue(this.currentWorkspaceKey())[threadKey] ?? [];
  }

  /** The queue strip's only feed: after every mutation, and whenever the
   *  thread on screen changes, the webview repaints from this. The Memos panel
   *  rides along: it shows every conversation's bucket, so the same moments
   *  that change this one change it too. */
  private postMessageQueue(): void {
    this.postMessage({
      type: "messageQueue",
      items: this.messageQueueFor(this.queueThreadKey()),
    });
    void this.refreshMemosPanel();
  }

  /** Every conversation's parked memos, for the Activity tab's Memos panel —
   *  the whole-workspace view `/queue list` prints, kept as a panel the reader
   *  can leave open. Titles are the rail's titles; a thread the engine no
   *  longer lists falls back to its id. */
  public async refreshMemosPanel(): Promise<void> {
    const token = ++this.memosPanelRefreshToken;
    const byThread = loadMessageQueue(this.currentWorkspaceKey());
    const holding = Object.entries(byThread).filter(([, list]) => list.length > 0);
    // Titles are decoration. With nothing parked there is nothing to name and
    // no reason to ask the engine.
    const titleById = new Map<string, string>();
    if (holding.length > 0) {
      try {
        const records = await this.api.listThreads({ limit: 200, timeoutMs: 5000 });
        for (const rec of records) {
          if (rec?.id) titleById.set(rec.id, rec.title || rec.id);
        }
      } catch {
        // The ids degrade fine.
      }
    }
    if (token !== this.memosPanelRefreshToken) return;
    const groups = holding.map(([key, list]) => ({
      // The webview routes a draft group to a new chat and a thread group to
      // loadThread; the id names which one.
      kind: key === DRAFT_QUEUE_KEY ? "draft" : "thread",
      id: key,
      title: key === DRAFT_QUEUE_KEY ? t().queueDraftTitle : titleById.get(key) || key,
      count: list.length,
      items: list.map((p) => ({
        id: p.id,
        text: p.text,
        ts: p.ts,
        attachments: (p.attachments ?? []).length,
        // The whole thing a pick should fill the content box with — text and
        // its attachment lines — written by the same rule a send uses. The
        // panel must not carry a second copy of that rule.
        pickPrompt: withAttachments(p.text, p.attachments ?? []),
      })),
    }));
    // Newest activity first: the conversation just parked into is the one the
    // reader is looking for. Ties keep the store's own order.
    const latestTs = (group: (typeof groups)[number]): number =>
      group.items.reduce((max, item) => Math.max(max, item.ts || 0), 0);
    groups.sort((a, b) => latestTs(b) - latestTs(a));
    this.postMessage({ type: "memosState", groups });
  }

  /** Park the composer's text — and the composer's attachments with it.
   *  The memo is what the box holds: text plus the files waiting to go
   *  with it, the same pair a send would have taken. Attachments are
   *  stored by path; a moved file degrades to a named miss when the memo
   *  runs, not to a silent loss of the whole memo. No-op on empty text.
   *
   *  An armed skill is consumed into the memo (TUI parity: `build_queued_message`
   *  takes `active_skill` into the queued message). Parking is the message —
   *  leaving the arming live would silently attach it to whatever went next.
   *
   *  `auto` decides whether the memo runs itself when the turn above it ends.
   *  Omitted, it follows `brotherwhale.queueAutoDispatch` — the setting is the
   *  default, the memo records what it was parked with, and the panel's row
   *  can flip that one memo afterwards. */
  public handleQueuePrompt(text: string, auto?: boolean): void {
    if (!text.trim()) return;
    const attachments: QueuedAttachment[] = this.currentAttachments.map((a) => ({
      path: a.path,
      name: a.name,
      kind: a.kind,
    }));
    const skill: QueuedSkill | undefined = this.armedSkill
      ? { name: this.armedSkill.name, body: this.armedSkill.body }
      : undefined;
    const runByItself = this.resolveQueueAuto(auto);
    enqueuePrompt(
      this.currentWorkspaceKey(),
      this.queueThreadKey(),
      text,
      attachments,
      skill,
      runByItself
    );
    if (skill) this.clearArmedSkill();
    if (this.currentAttachments.length > 0) {
      this.currentAttachments = [];
      this.postAttachmentsChanged();
    }
    const queuedCount = this.messageQueueFor(this.queueThreadKey()).length;
    this.postMessage({
      type: "info",
      message: runByItself
        ? t().queueQueuedAutoInfo.replace("{n}", String(queuedCount))
        : t().queueQueuedInfo.replace("{n}", String(queuedCount)),
    });
    this.postMessageQueue();
  }

  /** The automatic flag for a memo being parked: what the caller asked for,
   *  or the setting's default when the caller did not say. */
  private resolveQueueAuto(explicit?: boolean): boolean {
    if (typeof explicit === "boolean") return explicit;
    return vscode.workspace.getConfiguration("brotherwhale").get<boolean>(
      "queueAutoDispatch",
      false
    );
  }

  /** Rebuild live attachment records from a memo's stored paths. A file
   *  that has since gone missing is dropped here, and the caller says so —
   *  one gone file should not sink the whole memo, but it must not
   *  disappear silently either. Images get a fresh preview only when they
   *  go back to the composer; a dispatch needs just the path and kind. */
  private rebuildQueuedAttachments(
    stored: QueuedAttachment[],
    withPreview: boolean
  ): { records: AttachmentRecord[]; missing: string[] } {
    const records: AttachmentRecord[] = [];
    const missing: string[] = [];
    for (const att of stored) {
      const stat = fs.statSync(att.path, { throwIfNoEntry: false });
      if (!stat || !stat.isFile()) {
        missing.push(att.name);
        continue;
      }
      const record: AttachmentRecord = {
        id: this.nextAttachmentId(),
        kind: att.kind,
        path: att.path,
        name: att.name,
      };
      if (withPreview && att.kind === "image") {
        record.previewUrl = this.readImagePreviewDataUrl(att.path);
      }
      records.push(record);
    }
    return { records, missing };
  }

  private reportMissingQueuedAttachments(missing: string[]): void {
    if (missing.length === 0) return;
    this.postMessage({
      type: "info",
      message: t().queueAttachmentMissing.replace("{files}", missing.join(", ")),
    });
  }

  /** The user picking the moment for one parked memo. Where it goes is the
   *  same choice a composer send makes today, decided by the same state:
   *
   *  - Idle: a normal send (new turn on the current thread).
   *  - Turn running and the engine takes guidance: a steer into that turn —
   *    the TUI's SendQueuedNow promotes the oldest parked message into the
   *    active turn the same way.
   *  - Turn running, no guidance support: nothing to dispatch into, so the
   *    memo stays parked. That is the point of the queue — the user picks
   *    another moment (wait, or stop the turn) instead of losing it.
   *
   *  A refused dispatch re-parks the memo; the composer's own text and
   *  attachments are never touched by any of these paths, because the memo
   *  is not the box's content. */
  public async handleRunQueuedPrompt(id: string): Promise<void> {
    const key = this.queueThreadKey();
    const item = this.messageQueueFor(key).find((p) => p.id === id);
    if (!item) {
      // The list moved under the click (a run from two panels, a stale
      // repaint). Say so instead of silently doing nothing.
      this.postMessage({ type: "error", message: t().queueNotFound });
      return;
    }

    const busy = this.currentTurnId !== null;
    if (busy && !this.apiCapabilities.turnSteer) {
      this.postMessage({ type: "info", message: t().queueBusyKept });
      return;
    }

    // The memo rides with its stored attachments: files are re-read from
    // their paths at run time, so what goes out is what the file holds
    // now. A file gone missing is named and left out — the memo itself
    // still runs.
    const { records, missing } = this.rebuildQueuedAttachments(
      item.attachments ?? [],
      false
    );
    this.reportMissingQueuedAttachments(missing);

    // Off the queue before dispatching, so a success cannot double-run it
    // through a second click in the in-flight window. The requeue below is
    // the failure path.
    dequeuePrompt(this.currentWorkspaceKey(), key, id);
    this.postMessageQueue();

    let dispatched = false;
    // The memo's own skill rides either destination. Explicit `null` when it
    // has none, so a memo parked before the skill was armed never picks up
    // the composer's current arming.
    const memoSkill: ArmedSkill | null = item.skill
      ? { name: item.skill.name, body: item.skill.body }
      : null;
    if (busy) {
      dispatched = await this.handleSteer(item.text, records, memoSkill);
    } else {
      dispatched = await this.handleSendMessage(item.text, {
        queued: true,
        attachments: records,
        skill: memoSkill,
      });
    }
    if (!dispatched) {
      // Back where it was: a memo again, not a lost one — with the same
      // attachment list, skill and automatic flag it went out with. The thread
      // key is re-read — a dispatch that had to create the thread first moved
      // the queue's bucket mid-flight.
      enqueuePrompt(
        this.currentWorkspaceKey(),
        this.queueThreadKey(),
        item.text,
        item.attachments ?? [],
        item.skill,
        item.auto
      );
      this.postMessageQueue();
    }
  }

  /** Run the head of the queue by itself, when it was parked to do that.
   *
   *  Called from `turn.completed`: the turn above the queue just finished, and
   *  a memo marked automatic is waiting for exactly that moment. Only the head
   *  is considered — the queue is ordered, and a manual memo ahead of an
   *  automatic one holds it back, so an auto memo can never be pulled past
   *  work the user chose to run by hand. */
  private async drainAutoQueuedPrompt(): Promise<void> {
    if (this.autoDispatchInFlight) return;
    // Nothing to dispatch into yet, or a turn is still running (a second
    // turn.completed from a reconnect, say): the memo waits.
    if (!this.currentThread || this.currentTurnId) return;
    // A viewed saved session is read-only: its memos belong to the thread the
    // view will return to, not to the transcript on screen.
    if (this.viewingSessionId) return;
    const head = this.messageQueueFor(this.queueThreadKey())[0];
    if (!head || !head.auto) return;
    this.autoDispatchInFlight = true;
    try {
      this.postMessage({
        type: "info",
        message: t().queueAutoDispatchInfo,
      });
      await this.handleRunQueuedPrompt(head.id);
    } finally {
      this.autoDispatchInFlight = false;
    }
  }

  /** Load a parked memo back into the composer — text and attachments —
   *  and take it off the queue. `requestedText` is what the panel wants in
   *  the box: the memo itself, or the memo appended below the box's own
   *  content when that had text. The merge is decided in the webview
   *  because the box's live content is the webview's business; from here
   *  the text is simply handed back the same way a refused send hands text
   *  back. The memo's attachments return to the composer too — the same
   *  files, re-read from disk — merged ahead of whatever waits there. */
  public handleEditQueuedPrompt(id: string, requestedText?: string): void {
    const key = this.queueThreadKey();
    const item = this.messageQueueFor(key).find((p) => p.id === id);
    if (!item) {
      this.postMessage({ type: "error", message: t().queueNotFound });
      return;
    }
    dequeuePrompt(this.currentWorkspaceKey(), key, id);
    // The memo's skill comes back to the composer with its text: editing a
    // parked memo and sending it must mean the same thing it would have meant
    // running it (TUI restores `active_skill` from the queued message the same
    // way).
    if (item.skill) {
      this.armSkill({ name: item.skill.name, body: item.skill.body });
    }
    if ((item.attachments ?? []).length > 0) {
      const { records, missing } = this.rebuildQueuedAttachments(
        item.attachments ?? [],
        true
      );
      this.reportMissingQueuedAttachments(missing);
      if (records.length > 0) {
        this.restoreComposerAttachments(records);
      }
    }
    this.postMessage({
      type: "setInputText",
      text:
        typeof requestedText === "string" && requestedText
          ? requestedText
          : item.text,
    });
    this.postMessageQueue();
  }

  /** Remove one parked memo. The list repainting is the feedback; a miss
   *  says so rather than repainting an unchanged list. */
  public handleDropQueuedPrompt(id: string): void {
    const remaining = dequeuePrompt(this.currentWorkspaceKey(), this.queueThreadKey(), id);
    if (remaining === null) {
      this.postMessage({ type: "error", message: t().queueNotFound });
      return;
    }
    this.postMessageQueue();
  }

  /** Flip one memo between "waits for me" and "runs when the turn above it
   *  ends". A miss says so rather than repainting an unchanged list. */
  public handleToggleQueuedAuto(id: string, auto: boolean): void {
    const remaining = setPromptAuto(
      this.currentWorkspaceKey(),
      this.queueThreadKey(),
      id,
      auto
    );
    if (remaining === null) {
      this.postMessage({ type: "error", message: t().queueNotFound });
      return;
    }
    this.postMessage({
      type: "info",
      message: auto ? t().queueAutoOn : t().queueAutoOff,
    });
    this.postMessageQueue();
  }

  /** Drop every parked memo of the thread on screen. Reports the count the
   *  way the TUI's `/stash clear` does, so the user knows what they deleted. */
  public handleClearQueuedPrompts(): void {
    const dropped = clearThreadQueue(this.currentWorkspaceKey(), this.queueThreadKey());
    if (dropped === 0) {
      this.postMessage({ type: "info", message: t().queueAlreadyEmpty });
      return;
    }
    this.postMessage({ type: "info", message: t().queueCleared.replace("{n}", String(dropped)) });
    this.postMessageQueue();
  }

  /** The current thread's parked memos, for `/queue list`'s numbered view. */
  /** Every bucket's parked memos for this workspace, for `/queue list`'s
   *  whole-workspace view: the strip beside the composer already shows the
   *  current conversation's memos, so the command is the one place that
   *  answers "what is waiting, and where". */
  public queuedPromptsByThread(): Record<string, QueuedPrompt[]> {
    return loadMessageQueue(this.currentWorkspaceKey());
  }

  /** Move the draft bucket's memos onto the thread that just came into
   *  being, so memos parked before the first send follow the conversation
   *  they were written for. Called from both thread-creation sites in the
   *  send path (a fresh thread, and the recovery that replaces a thread the
   *  engine no longer has). */
  private migrateQueuedPromptsInto(threadId: string, previousKey: string | null): void {
    const fromKey = previousKey ?? DRAFT_QUEUE_KEY;
    const migrated = migrateThreadQueue(this.currentWorkspaceKey(), fromKey, threadId);
    if (migrated.length > 0) this.postMessageQueue();
  }

  /** Re-announce every live thumbnail, for a webview that just reloaded and
   *  therefore has an empty preview cache. */
  private reannounceAttachmentPreviews(): void {
    for (const att of this.currentAttachments) {
      this.announceAttachmentPreview(att);
    }
  }

  /** Hand the composer back the attachments a refused message was carrying.
   *
   *  Three things a plain republication gets wrong, and each would cost the
   *  user work they already did:
   *
   *  - The list is *merged*, not replaced: the composer stays live while the
   *    request is in flight, so an attachment added in that window would be
   *    wiped by a restore that overwrote the list it found.
   *  - Thumbnails are re-announced first. `postAttachmentsChanged` carries no
   *    `previewUrl` (see its own note), and the webview prunes cached
   *    thumbnails for attachments that leave the list — which is exactly what
   *    happened when the message took them. Publishing the list alone brings
   *    the chips back icon-only, so the bytes go first and the list follows.
   *  - The text is the caller's business: a refused send and a refused steer
   *    hand back the same thing they took (see `promptWithAttachments`), but
   *    only the caller knows that string.
   *
   *  Shared by both refusal paths so they cannot drift apart. */
  private restoreComposerAttachments(
    attachments: readonly AttachmentRecord[]
  ): void {
    if (attachments.length === 0) return;
    this.currentAttachments = [...attachments, ...this.currentAttachments];
    this.reannounceAttachmentPreviews();
    this.postAttachmentsChanged();
  }

  /**
   * Attach one path as an attachment record. Image-kind paths are validated
   * here at attach time — TUI /attach parity (contract.rs attach_media →
   * image_attach.rs): empty, oversized (>5 MiB) or bytes that sniff to none
   * of PNG/JPEG/GIF/WebP are refused up front with the shared image errors,
   * instead of failing in-band at send time (expand_attachment_blocks).
   * Failures post their own error and return false; callers must not add a
   * second message. Video and plain files carry no content restrictions
   * (the engine reads them via the @path mention).
   */
  private attachPathAsAttachment(filePath: string, displayName?: string): boolean {
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    if (!stat || !stat.isFile()) {
      this.postMessage({ type: "error", message: t().fileNotSupported });
      return false;
    }

    const ext = path.extname(filePath).toLowerCase();
    const kind = ChatProvider.MEDIA_EXTENSIONS[ext] ?? "file";
    const record: AttachmentRecord = {
      id: this.nextAttachmentId(),
      kind,
      path: filePath,
      name: displayName ? path.basename(displayName) : path.basename(filePath),
    };
    if (kind === "image") {
      if (stat.size > ChatProvider.MAX_INLINE_IMAGE_BYTES) {
        this.postMessage({ type: "error", message: t().imagePasteTooLarge });
        return false;
      }
      // A missing preview means the bytes failed the magic-byte sniff:
      // BMP/TIFF/SVG/renamed files or empty/corrupt content (readImage-
      // PreviewDataUrl re-stats and re-reads under the same 5 MiB bound).
      const previewUrl = this.readImagePreviewDataUrl(filePath);
      if (!previewUrl) {
        this.postMessage({ type: "error", message: t().imagePasteUnsupported });
        return false;
      }
      record.previewUrl = previewUrl;
    }
    this.currentAttachments.push(record);
    // Announced before the caller publishes the list, so the webview's cache
    // is populated by the time it renders the chip.
    this.announceAttachmentPreview(record);
    return true;
  }

  private nextAttachmentId(): string {
    this.attachmentSeq += 1;
    return `att-${this.attachmentSeq}`;
  }

  /** Best-effort data-URL thumbnail for an image file; undefined when the
   *  file is unreadable, oversized, or not a sniffable image. Preview only —
   *  the engine re-validates at expansion time regardless. */
  private readImagePreviewDataUrl(filePath: string): string | undefined {
    try {
      const stat = fs.statSync(filePath, { throwIfNoEntry: false });
      if (!stat || !stat.isFile() || stat.size > ChatProvider.MAX_INLINE_IMAGE_BYTES) return undefined;
      const bytes = fs.readFileSync(filePath);
      const mime = sniffImageMime(bytes);
      return mime ? `data:${mime};base64,${bytes.toString("base64")}` : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Attach one or more local paths referenced by uri-list / text drops from
   * the editor. Mirrors the normal file picker flow so drag-and-drop and the
   * attach button share the same attachment model. Per-file failures (missing
   * file, invalid image) are reported by attachPathAsAttachment itself.
   */
  private handleAttachPaths(uris: string[]): void {
    let attached = false;
    for (const uri of uris) {
      if (typeof uri !== "string" || !uri.trim()) continue;
      // Isolation per path: one bad entry (a stat that fails with something
      // other than ENOENT, a malformed file: URI) must not cost the user the
      // rest of the drop.
      try {
        // file: URIs arrive from uri-list drops; bare paths from text drops.
        // A home-relative path is accepted by the webview's text heuristic,
        // so expand it here — fs.statSync does not.
        const filePath = uri.startsWith("file:")
          ? vscode.Uri.parse(uri).fsPath
          : uri.startsWith("~/")
            ? path.join(os.homedir(), uri.slice(2))
            : uri;
        attached = this.attachPathAsAttachment(filePath) || attached;
      } catch (err) {
        this.postMessage({
          type: "error",
          message: formatError("Failed to attach dropped file", err),
        });
      }
    }
    // Reached even when a path throws, so the webview and the host can never
    // disagree about what the next send will carry.
    if (attached) {
      this.postAttachmentsChanged();
    }
  }

  /** Inline image mimes accepted from paste/drop, mirroring the TUI's sniff
   *  list in image_attach.rs (PNG/JPEG/GIF/WebP only). */
  private static readonly INLINE_IMAGE_EXTS: Record<string, string> = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/gif": ".gif",
    "image/webp": ".webp",
  };

  /** Per-image ceiling shared with TUI image_attach.rs MAX_IMAGE_BYTES. */
  private static readonly MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;

  /**
   * Persist a pasted/dropped image and register it as an attachment.
   *
   * TUI clipboard.rs parity: bytes land in ~/.codewhale/clipboard-images/
   * under a generated name, then flow through the existing
   * `[Attached image: <path>]` placeholder the engine expands into
   * ContentBlock::ImageUrl blocks. Validation (magic-byte sniff + 5 MiB)
   * matches image_attach.rs so failures surface here, before the turn is
   * sent, instead of as an in-band notice after it.
   */
  private async handleAttachImageInline(mime: string, dataUrl: string, name?: string): Promise<void> {
    try {
      const ext = ChatProvider.INLINE_IMAGE_EXTS[mime];
      const marker = `data:${mime};base64,`;
      if (!ext || !dataUrl.startsWith(marker)) {
        this.postMessage({ type: "error", message: t().imagePasteUnsupported });
        return;
      }
      const bytes = Buffer.from(dataUrl.slice(marker.length), "base64");
      if (bytes.length === 0 || !imageBytesMatchMime(bytes, mime)) {
        this.postMessage({ type: "error", message: t().imagePasteInvalid });
        return;
      }
      if (bytes.length > ChatProvider.MAX_INLINE_IMAGE_BYTES) {
        this.postMessage({ type: "error", message: t().imagePasteTooLarge });
        return;
      }
      const dir = path.join(os.homedir(), ".codewhale", "clipboard-images");
      fs.mkdirSync(dir, { recursive: true });
      const fileName = `clipboard-${Date.now()}-${Math.floor(Math.random() * 1e4)}${ext}`;
      const filePath = path.join(dir, fileName);
      fs.writeFileSync(filePath, bytes);
      // Display the original name (drag & drop), fall back to the stored one.
      const displayName = name ? path.basename(name) : fileName;
      const record: AttachmentRecord = {
        id: this.nextAttachmentId(),
        kind: "image",
        path: filePath,
        name: displayName,
        // The incoming data URL is already the exact preview payload.
        previewUrl: dataUrl,
      };
      this.currentAttachments.push(record);
      this.announceAttachmentPreview(record);
      this.postAttachmentsChanged();
    } catch (err) {
      this.postMessage({
        type: "error",
        message: formatError("Failed to attach image", err),
      });
    }
  }

  /** Transport cap for blob drops serialised through postMessage; the
   *  attach-file button has no cap because it references paths directly. */
  private static readonly MAX_DROPPED_FILE_BYTES = 50 * 1024 * 1024;

  /**
   * Persist a dropped OS file (Finder / Explorer) and register it as a file
   * attachment. Webview drops carry bytes, not paths, so the blob lands in
   * ~/.codewhale/dropped-files/ under a sanitized name and re-enters the
   * same @<path> mention the attach-file button produces. Mirrors the
   * clipboard-image flow above.
   */
  private handleAttachFileBlob(name: string | undefined, dataUrl: string): void {
    try {
      const marker = ";base64,";
      const idx = typeof dataUrl === "string" ? dataUrl.indexOf(marker) : -1;
      if (idx < 0) {
        this.postMessage({ type: "error", message: t().fileNotSupported });
        return;
      }
      const bytes = Buffer.from(dataUrl.slice(idx + marker.length), "base64");
      if (bytes.length === 0) {
        this.postMessage({ type: "error", message: t().fileNotSupported });
        return;
      }
      if (bytes.length > ChatProvider.MAX_DROPPED_FILE_BYTES) {
        this.postMessage({ type: "error", message: t().fileDropTooLarge });
        return;
      }
      const dir = path.join(os.homedir(), ".codewhale", "dropped-files");
      fs.mkdirSync(dir, { recursive: true });
      const safeName = ((name || "").split("/").pop() || "")
        .replace(/[^\w.-]+/g, "_")
        .slice(-80);
      const fileName = `dropped-${Date.now()}-${Math.floor(Math.random() * 1e4)}${safeName ? "-" + safeName : ""}`;
      const filePath = path.join(dir, fileName);
      fs.writeFileSync(filePath, bytes);
      // Display the original name (drag & drop), fall back to the stored one.
      if (this.attachPathAsAttachment(filePath, name ? path.basename(name) : fileName)) {
        this.postAttachmentsChanged();
      }
    } catch (err) {
      this.postMessage({
        type: "error",
        message: formatError("Failed to attach dropped file", err),
      });
    }
  }

  private handleRemoveAttachment(index: number): void {
    if (index >= 0 && index < this.currentAttachments.length) {
      this.currentAttachments.splice(index, 1);
      this.postAttachmentsChanged();
    }
  }

  /** A prompt with the composer's attachments appended as their own lines:
   *  an `@path` mention for a plain file (the engine reads it as a context
   *  reference, not as bytes) and `[Attached <kind>: <path>]` for media — the
   *  placeholder `image_attach::expand_attachment_blocks` turns into real
   *  image blocks, and the logged record of what the user attached. An
   *  attachment-only prompt is those lines and nothing else.
   *
   *  Shared by the send path and the steer path: guidance has to carry what a
   *  send carries, or a picture attached to a mid-turn message silently stays
   *  in the composer while the model is told nothing about it. */
  private static promptWithAttachments(
    text: string,
    attachments: readonly AttachmentRecord[]
  ): string {
    return withAttachments(text, attachments);
  }

  /** Send the composer's text as a new turn.
   *
   *  `opts.queued` marks a dispatch of a parked memo (the queue panel's ▶ or
   *  `/queue run`): the memo is self-contained — its own `opts.attachments`
   *  (re-read from the paths stored with the memo) ride instead of the
   *  box's, and a refused send re-parks the memo instead of dropping its
   *  text back into the composer. Resolves `false` when the turn did not
   *  start — the queue caller uses that to re-park; composer callers
   *  ignore the value as before.
   *
   *  Returns whether the send reached the engine (turn started). */
  private async handleSendMessage(
    text: string,
    opts?: { queued?: boolean; attachments?: AttachmentRecord[]; skill?: ArmedSkill | null }
  ): Promise<boolean> {
    const queued = opts?.queued === true;
    const composerAttachments =
      opts?.attachments !== undefined
        ? [...opts.attachments]
        : queued
          ? []
          : [...this.currentAttachments];
    if (!text.trim() && composerAttachments.length === 0) return false;

    const attachments = composerAttachments;
    if (!queued && opts?.attachments === undefined) {
      this.currentAttachments = [];
      this.postAttachmentsChanged();
    }

    // The optimistic user bubble is created inside the try block below, but a
    // refusal has to retract that exact bubble by id — so the id is minted
    // here, where the catch can still see it.
    const userMsgId = `user-${Date.now()}`;

    const fullText = ChatProvider.promptWithAttachments(text, attachments);

    // An armed skill rides the *next* message only, and it rides the wire
    // rather than the transcript: the bubble shows what the user typed, the
    // engine receives the skill instructions plus the request — the same
    // split TUI's `/skill <name>` makes (the instruction is composed into the
    // queued message, the transcript shows an "Activated skill" system line).
    //
    // `opts.skill` is the dispatch of a memo that carries its own skill; it is
    // explicit — `null` included — so running a memo never consumes (or is
    // silently joined by) the skill currently armed in the composer.
    const armedSkill = opts?.skill !== undefined ? opts.skill : this.armedSkill;
    const wireText = armedSkill
      ? composeSkillTurnPrompt(buildSkillActivationInstruction(armedSkill), fullText)
      : fullText;
    if (armedSkill && opts?.skill === undefined) this.clearArmedSkill();

    try {
      await this.api.ensureReady();

      if (this.viewingSessionId) {
        await this.resumeViewedSession(this.viewingSessionId);
      }

      if (!this.currentThread) {
        const cfg = vscode.workspace.getConfiguration("brotherwhale");
        // The route, not just the model: a new thread is created for the
        // provider the picker is on, and the model remembered for that
        // provider. Sending the model alone let the runtime pair it with
        // whichever provider was active — `deepseek-flash` under the Zhipu
        // route answered `400 模型不存在`.
        const route = this.newThreadRoute();
        const mode = normalizeMode(cfg.get<string>("defaultMode", "agent"));
        const posture = this.getCurrentPosture();
        const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        const autoApprove = posture === "full_access" || cfg.get<boolean>("autoApprove", false);
        this.currentThread = await this.api.createThread({
          model: route.model,
          model_provider: route.model_provider,
          model_provider_id: route.model_provider_id,
          mode,
          workspace,
          permission_posture: POSTURE_WIRE[posture],
          auto_approve: autoApprove,
          trust_mode: posture === "full_access",
        });
        // Memos parked before any thread existed were waiting under the draft
        // bucket; this is the thread they were written for.
        this.migrateQueuedPromptsInto(this.currentThread.id, null);
        saveLastThreadId(this.currentWorkspaceKey(), this.currentThread.id);
        this.forgetSessionBinding();
        this.subscribeToEvents();
        this.refreshSessionList();
        this.postCurrentSettings();
      }

      this.activeItems.clear();
      this.currentTextBlockIdx = -1;
      this.currentThinkingBlockIdx = -1;
      // A new turn, not a new panel: everything the session changed so far stays
      // listed under its own turn, and this turn's changes open a group below.
      this.beginChangeTurn(text, Date.now());

      const userMsg: ChatMessage = {
        id: userMsgId,
        role: "user",
        content: fullText,
        status: "complete",
        timestamp: Date.now(),
        turnIndex: this.currentBubbleTurnIndex(),
        // Named so the bubble can say the answer was produced under a skill —
        // the instruction itself stays on the wire, out of the transcript.
        skillName: armedSkill?.name,
      };
      this.messages.push(userMsg);
      this.postMessage({ type: "addMessage", message: userMsg });

      const assistantMsg: ChatMessage = {
        id: `assistant-${Date.now()}`,
        role: "assistant",
        content: "",
        status: "streaming",
        timestamp: Date.now(),
        toolCalls: [],
        blocks: [],
      };
      this.messages.push(assistantMsg);
      this.postMessage({ type: "addMessage", message: assistantMsg });

      // Verify current thread is still valid (may have been deleted)
      let threadOk = true;
      try { await this.api.getThread(this.currentThread.id); } catch { threadOk = false; }
      if (!threadOk) {
        // The engine no longer has this thread (an empty thread is discarded,
        // a cleared runtime store loses it). This is a *recovery* of the
        // conversation the user is already in, so it must carry that thread's
        // mode and permission: rebuilding from the startup defaults would
        // silently re-mode and re-permission a conversation the user had
        // already configured. The chips are republished below, so they follow
        // whatever this recovery produces instead of disagreeing with it.
        const replaced = this.currentThread;
        const mode = normalizeMode(replaced.mode);
        const posture = postureFromThread(replaced);
        // The recovery keeps the conversation's own route, not the picker's:
        // a thread that was running on `bigmodel-cn` must come back on
        // `bigmodel-cn` even if the picker has since moved on.
        const route = this.threadRoute(replaced);
        this.currentThread = await this.api.createThread({
          model: route.model,
          model_provider: route.model_provider,
          model_provider_id: route.model_provider_id,
          mode,
          workspace: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
          permission_posture: POSTURE_WIRE[posture],
          // Derived from the posture, like every other create site: the engine
          // reads `auto_approve` only when no posture is given, and never reads
          // `trust_mode` at all, so copying the replaced record's bits would
          // carry dead state — including the `trust_mode` + non-full posture
          // pairing that already cost this surface an approval bug.
          auto_approve: posture === "full_access",
          trust_mode: posture === "full_access",
        });
        // The old thread's bucket would be orphaned by the replacement: its
        // parked memos follow the conversation to the new id.
        this.migrateQueuedPromptsInto(this.currentThread.id, replaced.id);
        saveLastThreadId(this.currentWorkspaceKey(), this.currentThread.id);
        this.forgetSessionBinding();
        this.subscribeToEvents();
        this.refreshSessionList();
        this.postCurrentSettings();
      }

      // Ensure thread workspace matches current workspace before starting turn
      const currentWorkspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (currentWorkspace && this.currentThread.workspace !== currentWorkspace) {
        try {
          const updatedThread = await this.api.updateThread(this.currentThread.id, {
            workspace: currentWorkspace,
          });
          this.currentThread = mergeThreadRecord(this.currentThread, updatedThread, {
            workspace: currentWorkspace,
          });
        } catch { /* non-critical */ }
      }

      const cfg = vscode.workspace.getConfiguration("brotherwhale");
      const reasoningEffort = cfg.get<string>("reasoningEffort", "auto");
      const mode = normalizeMode(this.currentThread.mode);
      const model = this.currentThread.model;
      // Use the thread's persisted permission posture / auto_approve /
      // trust_mode instead of the config defaults.  A thread promoted to Full
      // Access outlives the window that promoted it, so reading the config here
      // (typically Ask) would override the thread's persisted state on every
      // new turn, re-prompting for approvals the user had already settled —
      // which then surfaces as "Request cancelled while awaiting approval" when
      // the turn is interrupted.  Sending the explicit posture is also what
      // keeps a non-ask posture (e.g. Auto-Review) from being re-derived to Ask
      // by the auto_approve compatibility input.
      //
      // Note what is *not* part of that state: an allow-and-remember decision.
      // It records a session grant, never a posture change (see
      // handleApprovalDecision), so this still sends the thread's own posture.

      // The context reading for the turn that is about to start. Issued first
      // and not awaited: the engine handles one operation at a time, so on an
      // idle engine this answers in milliseconds — before the first token —
      // and describes the prompt this turn will send. Awaiting it instead
      // would hold up Send for as long as a busy engine takes to notice (a
      // goal continuation this client did not start), and a chip is never
      // worth delaying the user's message.
      void this.refreshThreadContext(this.currentThread.id);

      const result = await this.api.startTurn(this.currentThread.id, wireText, {
        mode,
        model,
        reasoning_effort: reasoningEffort,
        permission_posture: POSTURE_WIRE[postureFromThread(this.currentThread)],
        auto_approve: this.currentThread.auto_approve,
        trust_mode: this.currentThread.trust_mode,
      });
      this.currentTurnId = result.turn.id;
      this.setCurrentChangeTurnId(result.turn.id);
      this.activeTurnMode = { turnId: result.turn.id, mode };
      // A new turn's figure starts at zero: the chip must not keep showing the
      // previous turn's money while this one is being dispatched. Only when no
      // turn is already in flight, though — a send the runtime refuses because
      // it is busy (recovered below) must leave the running turn's figure
      // alone, or its cost would restart mid-turn.
      if (!this.currentTurnId) {
        this.clearLiveTurnUsage(this.currentThread.id);
      }
      this.postMessage({ type: "turnStarted", turnId: result.turn.id, startedAtMs: turnStartedAtMs(result.turn) });
    } catch (err) {
      // A thread that already has a turn running is a state to recover from
      // rather than a send to report as failed: the prompt was refused
      // *because* there is a turn to stop, and stopping it is what unblocks
      // the user. See `recoverRefusedSend`.
      const recovered =
        this.isActiveTurnRefusal(err) &&
        (await this.recoverRefusedSend(userMsgId, text, attachments, { queued }));
      if (recovered) return false;
      this.postMessage({
        type: "error",
        message: formatError("Failed to send message", err),
      });
      return false;
    }
    return true;
  }

  /** The mode a turn ran in. The runtime records it on the turn itself, which
   *  is the only source that also answers for turns this client did not start
   *  (a retry, a background kickoff, a thread adopted mid-turn); the mode
   *  recorded here when the turn was started stands in for runtimes that
   *  predate the field, and the thread's mode for turns it never started. */
  private turnMode(turn: { id?: string; mode?: string | null } | undefined): TuiMode {
    if (turn?.mode) return normalizeMode(turn.mode);
    if (turn?.id && this.activeTurnMode?.turnId === turn.id) return this.activeTurnMode.mode;
    return normalizeMode(this.currentThread?.mode);
  }

  /** The message a rebuilt conversation should hang the plan-approval action on:
   *  the last one, when it is a finished assistant turn and the turn that
   *  produced it ran in plan mode. Without this the action only exists on the
   *  live turn-complete event, so reopening the thread silently loses it while
   *  the plan it belongs to is still the last thing in the conversation. */
  private planApprovalTargetId(mode: TuiMode): string | undefined {
    if (mode !== "plan") return undefined;
    const last = this.messages[this.messages.length - 1];
    if (!last || last.role !== "assistant" || last.status !== "complete") return undefined;
    return last.id;
  }

  /** Steer the active turn: append mid-turn user guidance without starting a
   *  new turn (mirrors TUI's steering input via POST /threads/{id}/turns/{turn_id}/steer).
   *  TUI parity (dispatch.rs steer_user_message): call the engine first and
   *  only touch the transcript on success; flush the streaming assistant
   *  segment so the steer bubble interrupts it, and route subsequent output
   *  to a fresh segment. The steered prompt is persisted server-side as a
   *  user_message item on the turn, so loadHistory renders it after reload.
   *
   *  Attachments the user put in the composer go with it: the prompt's
   *  `[Attached image: …]` lines are what the engine expands into image
   *  blocks, so guidance carrying a screenshot reaches the model as one. */
  private async handleSteer(
    text: string,
    attachmentsOverride?: AttachmentRecord[],
    skillOverride?: ArmedSkill | null
  ): Promise<boolean> {
    const trimmed = text.trim();
    // The composer's attachments ride the guidance exactly as they ride a
    // send — mid-turn guidance is often the picture itself ("this is what I
    // mean", "the error is here"). Read before anything can clear them, and
    // handed back untouched if the engine refuses the steer. An
    // attachment-only steer is a steer: the send path already accepts one.
    // A queued memo's dispatch passes an explicit [] — the memo is its text,
    // and the box's own attachments are not its business.
    const attachments =
      attachmentsOverride !== undefined
        ? [...attachmentsOverride]
        : [...this.currentAttachments];
    if (!trimmed && attachments.length === 0) return false;

    const thread = this.currentThread;
    const turnId = this.currentTurnId;
    if (!thread || !turnId) {
      this.postMessage({ type: "error", message: t().steerNoActiveTurn });
      return false;
    }
    if (!this.apiCapabilities.turnSteer) {
      this.postMessage({ type: "error", message: t().steerUnsupported });
      return false;
    }

    // The wire prompt carries the attachment lines. Guidance is not a fresh
    // request, so an armed skill rides it with a steer-shaped closing rather
    // than the turn's own — see buildSkillSteerInstruction. Same consume rule
    // as a send: the arming is one-shot. An explicit override (a memo's own
    // skill, `null` included) is not the composer's arming and never clears
    // it.
    const armedSkill = skillOverride !== undefined ? skillOverride : this.armedSkill;
    const prompt = ChatProvider.promptWithAttachments(trimmed, attachments);
    const wirePrompt = armedSkill
      ? composeSkillSteerPrompt(buildSkillSteerInstruction(armedSkill), prompt)
      : prompt;

    // The composer lets go of the attachments as soon as the guidance leaves
    // it — the same optimism a send makes, so a second click cannot send the
    // same picture twice. A refused steer hands them back below. A dispatch
    // from the queue never touched them, so it never hands them back.
    if (attachmentsOverride === undefined && attachments.length > 0) {
      this.currentAttachments = [];
      this.postAttachmentsChanged();
    }

    // TUI parity (dispatch.rs steer_user_message): the transcript is only
    // touched on success — the engine rejects steering when the turn is
    // stopping (interrupt requested) or already finished, and a refused steer
    // leaves no bubble behind.
    try {
      await this.api.steerTurn(thread.id, turnId, wirePrompt);
    } catch (err) {
      // The engine refused the guidance — a turn that moved on, a turn that is
      // stopping, a lost connection. The webview cleared the box the moment
      // the text left it, so the words go back where they came from — and the
      // attachments with them — TUI parity (`dispatch.rs` restores the failed
      // steer plus anything unattempted, "so nothing is lost"), and the same
      // recovery a refused send already gets. The steer button re-arms with
      // the restored text. A queued memo's dispatch never took the box's
      // content, so it has nothing to hand back — the caller re-parks the
      // memo from the false this returns.
      if (attachmentsOverride === undefined) {
        this.restoreComposerText(trimmed);
        this.restoreComposerAttachments(attachments);
      }
      this.postMessage({
        type: "error",
        message: formatError(t().steerFailed, err),
      });
      // A refused steer leaves the skill armed, like it leaves the words in
      // the box: the user's next attempt still carries what they chose.
      return false;
    }

    if (armedSkill && skillOverride === undefined) this.clearArmedSkill();

    const steerMsg: ChatMessage = {
      id: `user-steer-${Date.now()}`,
      role: "user",
      // What the user typed, not the composed instruction: the transcript
      // says what they asked, and the badge below names the skill the answer
      // was produced under. The engine's record holds the full wire text, so
      // a reload draws the instruction block itself — the same asymmetry a
      // skilled send already has.
      content: prompt,
      status: "complete",
      timestamp: Date.now(),
      steered: true,
      skillName: armedSkill?.name,
      // The running turn's own number: guidance is asked inside a turn, so the
      // rail names it the way the Changes panel files guidance-driven edits.
      turnIndex: this.currentBubbleTurnIndex(),
    };
    // Display-only: do NOT push into this.messages. The SSE router keys
    // item deltas and turn completion off this.messages[last] being the
    // streaming assistant message — appending a user message mid-turn
    // hijacks that routing (AI output invisible, streaming never cleared).
    // The steered prompt is persisted server-side as a user_message item
    // on the turn, so loadHistory restores it after any reload.
    this.postMessage({ type: "addMessage", message: steerMsg });

    // Interruption semantics (TUI parity, dispatch.rs steer_user_message):
    // flush_active_cell() commits the streaming content so the steer bubble
    // appears below what chronologically preceded it — but an EMPTY active
    // cell is discarded, not finalized. Same here: a streaming placeholder
    // with no content yet (steer raced the first delta, or a double-steer)
    // is removed instead of left as an empty bubble.
    const lastMsg = this.messages[this.messages.length - 1];
    if (lastMsg && lastMsg.role === "assistant" && lastMsg.status === "streaming") {
      const isEmpty = !lastMsg.content && !lastMsg.thinking
        && !(lastMsg.toolCalls && lastMsg.toolCalls.length > 0)
        && !(lastMsg.blocks && lastMsg.blocks.length > 0);

      if (isEmpty) {
        this.messages.pop();
        this.postMessage({ type: "removeMessage", messageId: lastMsg.id });
      } else {
        lastMsg.status = "complete";
        this.postMessage({ type: "messageComplete", messageId: lastMsg.id });
        // activeItems is intentionally kept: tool calls started before the
        // steer still route their item.completed updates to the old segment.
      }

      // New segment starts fresh blocks (text/thinking indices reset).
      this.currentTextBlockIdx = -1;
      this.currentThinkingBlockIdx = -1;

      const nextMsg: ChatMessage = {
        id: `assistant-${Date.now()}`,
        role: "assistant",
        content: "",
        status: "streaming",
        timestamp: Date.now(),
        toolCalls: [],
        blocks: [],
      };
      this.messages.push(nextMsg);
      this.postMessage({ type: "addMessage", message: nextMsg });
    }
    return true;
  }

  private async handleNewThread(): Promise<void> {
    // A running turn keeps running server-side; park it for the watcher
    // instead of clearing it with the view.
    this.parkCurrentThread();
    this.sessionState.reset();
    this.shellTaskCommands.clear();
    this.countedTurnSecs.clear();
    this.postMessage({ type: "clearChat" });
    // clearChat resets the conversation, not the mode and permission chips, so
    // they would otherwise keep showing the thread that was just cleared. With
    // no active thread this republishes the startup defaults — what the new
    // thread actually inherits, which is what the chips should describe.
    this.postCurrentSettings();
    // No thread on screen: the strip shows the draft bucket, the memos a new
    // conversation inherits once its first send creates the thread. And a
    // reopen comes back to exactly this — no thread — not to one the user
    // had already left.
    this.postMessageQueue();
    saveLastThreadId(this.currentWorkspaceKey(), null);
    // Clear stale sidebar data
    this.postMessage({ type: "taskList", tasks: [] });
    this.postMessage({ type: "agentRunList", runs: [] });
    void this.refreshGoal();
  }

  /** Auto-save the current thread as a session after each completed turn.
   *  Same thread → same session (via PUT with session_id), mirroring TUI's
   *  build_session_snapshot → SessionSnapshot persistence flow. */
  private async autoSaveSession(): Promise<void> {
    // Prevent concurrent saves.  When multiple turn.completed events fire
    // in quick succession (e.g. SSE reconnection replay) and
    // currentSessionId is still null, each concurrent call would create a
    // new session on the server, producing duplicates.
    if (this.autoSaveInProgress) {
      this.debugLog("[autoSaveSession] Save already in progress, skipping");
      return;
    }
    const thread = this.currentThread;
    if (!thread) {
      this.debugLog("[autoSaveSession] No current thread, skipping");
      return;
    }
    if (!this.apiCapabilities.saveSession) {
      this.debugLog("[autoSaveSession] saveSession capability not available, skipping");
      return;
    }
    this.autoSaveInProgress = true;
    try {
      this.debugLog(`[autoSaveSession] Saving thread ${thread.id} with sessionId=${this.currentSessionId}`);
      const result = await this.api.saveCurrentSession(thread.id, this.currentSessionId ?? undefined);
      this.currentSessionId = result.session_id;
      this.debugLog(`[autoSaveSession] Saved successfully, sessionId=${result.session_id}`);
    } catch (err) {
      this.debugLog(`[autoSaveSession] Failed: ${err instanceof Error ? err.message : String(err)}`);
      // Auto-save is best-effort; don't disrupt the UI on failure.
    } finally {
      this.autoSaveInProgress = false;
    }
  }

  /** Refresh the session list shown in the sidebar */
  public async refreshSessionList(): Promise<void> {
    // Both filters are read once, before the request: they can change while it
    // is in flight (the message listener is async and VS Code does not
    // serialize messages, so two clicks on the archive toggle overlap), and a
    // row must be filtered and published under the query it was asked for.
    const archived = this.showArchivedSessions;
    const showAll = this.showAllWorkspaces;
    // Same question, already being answered: hand back the answer instead of
    // asking the engine for the same megabytes a second time. A different
    // filter is a different question and reads again.
    const key = `${archived ? "a" : ""}|${showAll ? "w" : ""}`;
    if (this.sessionListInFlight?.key === key) return this.sessionListInFlight.promise;
    const token = ++this.sessionListRefreshToken;
    const fetchAndSend = async () => {
      const result = await this.api.listSessions(
        archived
          ? {
              limit: ChatProvider.SESSION_LIST_ARCHIVED_LIMIT,
              includeArchived: true,
            }
          : { limit: ChatProvider.SESSION_LIST_LIMIT }
      );
      let sessions = result.sessions || [];
      const currentWorkspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!showAll && currentWorkspace) {
        sessions = sessions.filter(s => s.workspace === currentWorkspace);
      }
      // Defensive: the backend can return the same session id multiple times
      // (e.g. when both TUI auto-save and an explicit /save fire for the same
      // thread). When duplicates collide, keep the record with the most recent
      // updated_at so the sidebar shows the latest snapshot, not a stale one.
      const latestById = new Map<string, typeof sessions[number]>();
      for (const s of sessions) {
        if (!s || !s.id) continue;
        const prev = latestById.get(s.id);
        if (!prev || (s.updated_at && (!prev.updated_at || s.updated_at > prev.updated_at))) {
          latestById.set(s.id, s);
        }
      }
      const deduped = Array.from(latestById.values());
      // A newer pass owns the rail now; its rows and its filter are the pair
      // that must be painted, not this one's.
      if (token !== this.sessionListRefreshToken) return;
      this.postMessage({
        type: "sessionList",
        sessions: deduped,
        showAllWorkspaces: showAll,
        showArchivedSessions: archived,
      });
    };
    const run = (async () => {
      try {
        await fetchAndSend();
      } catch {
        setTimeout(async () => {
          try { await fetchAndSend(); } catch { /* silent */ }
        }, 2000);
      }
    })();
    this.sessionListInFlight = { key, promise: run };
    try {
      await run;
    } finally {
      if (this.sessionListInFlight?.promise === run) this.sessionListInFlight = null;
    }
  }

  /** Refresh the thread list shown in the sidebar. Also drives the background
   *  watcher reconciliation (threads with running turns / pending attention
   *  get a lightweight SSE stream) and the toolbar Agent badge total. */
  private async refreshThreadList(quiet = false): Promise<void> {
    // A quiet pass exists to discover attention nothing is watching yet. It
    // must never take the rail over from a refresh that will publish, so it
    // yields to one already in flight.
    if (quiet && this.threadListFetchInFlight) return;
    const token = ++this.threadListRefreshToken;
    // The fetch below takes seconds-to-tens-of-seconds on a large store. A
    // silent wait behind an empty rail reads as "you have no threads", so the
    // rail is told a fetch is in flight and can say so. A quiet pass reports
    // no such wait: it is a discovery sweep, and announcing it would put a
    // spinner on a list it usually has no intention of repainting.
    if (!quiet) this.postMessage({ type: "threadListLoading", loading: true });

    this.threadListFetchInFlight = true;
    let threads: ThreadSummary[] | null;
    let sessionByThread: Map<string, string> | null = null;
    try {
      // The branch lines the rail draws come from the other fetch, which is
      // best-effort: losing it costs the lines, never the rows. A quiet pass
      // defers it — it usually will not paint, and a pass that turns out to
      // need it fetches it below, once it knows.
      [threads, sessionByThread] = await Promise.all([
        this.fetchThreadSummaries(token),
        quiet ? Promise.resolve(null) : this.fetchThreadSessions(token),
      ]);
    } finally {
      this.threadListFetchInFlight = false;
    }
    // A newer refresh owns the rail now; let it publish instead.
    if (token !== this.threadListRefreshToken) return;
    if (threads === null) {
      // Never fail to silence again: an unexplained empty rail is
      // indistinguishable from a dead panel. The rail offers a manual retry.
      // A quiet pass has nothing to report to, so it just tries again later.
      if (!quiet) this.postMessage({ type: "threadListLoading", loading: false, failed: true });
      return;
    }

    // Whether this pass paints the rail.
    //
    // A quiet pass is a discovery sweep and does not repaint for its own sake —
    // but a sweep that finds somebody waiting *must* paint, because it may be
    // the only thing that can. The watch it arms for that thread starts at the
    // live edge, so a request that was already pending when the watch opened is
    // history the stream will never replay; staying silent here left the rail
    // frozen with a waiting thread invisible until it was opened by hand.
    const waitingVisible = threads.some(
      (row) => row.id !== this.currentThread?.id && (row.pending_attention_count || 0) > 0,
    );

    if (sessionByThread) {
      for (const row of threads) {
        const session = sessionByThread.get(row.id);
        if (session) row.session_id = session;
      }
    }

    // Reconciled on every pass, including one that will not paint: arming a
    // watch for a thread nobody is watching is the sweep's whole job, and a
    // running thread found here needs it as much as a waiting one does.
    try {
      this.syncBackgroundWatchers(threads);
    } catch (err) {
      // A watcher problem must not cost the user the list itself, which is
      // exactly what the shared silent catch used to do.
      this.debugLog(`syncBackgroundWatchers failed: ${getErrorMessage(err)}`);
    }

    if (quiet && !waitingVisible) return;

    // Painting means the rows have to be complete: those lines are drawn from
    // `session_id`, and publishing rows without it would strip them off the
    // rail until the next full refresh. A quiet pass skipped that fetch because
    // it usually will not paint, so it makes the attempt here, once it knows it
    // will. A full pass has already made its own attempt and is left as it is.
    //
    // If the lookup fails, the rows are published anyway: a blank fork line is
    // a cosmetic gap, while a waiting thread the rail refuses to show is the
    // whole bug this pass exists to prevent.
    if (quiet && !sessionByThread) {
      const sessions = await this.fetchThreadSessions(token);
      if (token !== this.threadListRefreshToken) return;
      if (sessions) {
        for (const row of threads) {
          const session = sessions.get(row.id);
          if (session) row.session_id = session;
        }
      }
    }

    // The list is the whole story: the rail and the toolbar's Agent chip both
    // count attention off these summaries themselves (excluding the thread on
    // screen, whose cards are inline), so a second total computed here could
    // only ever disagree with what that chip says is waiting.
    this.postMessage({
      type: "threadList",
      threads,
      showAllWorkspaces: this.showAllWorkspaces,
    });
  }

  /**
   * Which saved session each live thread writes to, keyed by thread id.
   *
   * `GET /v1/threads/summary` — the route the rail paints from — omits the
   * binding, and the binding is what links a branch to the conversation it was
   * cut from: the document a fork is given names its source in
   * `parent_session_id`, while the two conversations carry the same title.
   * Read from `GET /v1/threads`, which answers with the thread records
   * themselves. Best-effort by design — a failure here leaves every row in
   * place and every row unmarked, which is what the rail did before this.
   */
  private async fetchThreadSessions(token: number): Promise<Map<string, string> | null> {
    try {
      const records = await this.api.listThreads({ limit: 100 });
      if (token !== this.threadListRefreshToken) return null;
      const byThread = new Map<string, string>();
      for (const record of records) {
        if (record.id && record.session_id) byThread.set(record.id, record.session_id);
      }
      return byThread;
    } catch (err) {
      this.debugLog(`fetchThreadSessions failed: ${getErrorMessage(err)}`);
      return null;
    }
  }

  /**
   * Fetch the thread summaries for one refresh.
   *
   * Returns `null` when the fetch failed after its one transient retry, or
   * when a newer refresh superseded this one (the caller distinguishes the two
   * by the token). The per-call timeout is deliberately not the client default:
   * `GET /v1/threads/summary` cost 25.4s against a 72-thread / 189MB store
   * (measured 2026-09-17), which sat inside a 30s default and crossed it as
   * soon as a turn was writing to the store.
   */
  private async fetchThreadSummaries(token: number): Promise<ThreadSummary[] | null> {
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= ChatProvider.THREAD_LIST_ATTEMPTS; attempt++) {
      try {
        return await this.api.listThreadsSummary({
          limit: 100,
          timeoutMs: ChatProvider.THREAD_SUMMARY_TIMEOUT_MS,
        });
      } catch (err) {
        lastError = err;
        if (token !== this.threadListRefreshToken) return null;
        if (attempt >= ChatProvider.THREAD_LIST_ATTEMPTS || !isTransientFetchError(err)) break;
        // The engine is mid-restart; give it the same moment the next health
        // probe waits for before asking again.
        await new Promise((resolve) => setTimeout(resolve, 500));
        if (token !== this.threadListRefreshToken) return null;
      }
    }
    this.debugLog(`refreshThreadList failed: ${getErrorMessage(lastError)}`);
    return null;
  }

  /** Delete a session with confirmation dialog */
  private async handleDeleteSession(sessionId: string, sessionTitle: string): Promise<void> {
    const confirmMsg = t().deleteSessionConfirmMessage.replace("{title}", sessionTitle || sessionId.slice(0, 8));
    const confirm = await vscode.window.showWarningMessage(
      t().deleteSessionConfirmTitle,
      { modal: true },
      confirmMsg,
    );
    if (confirm !== confirmMsg) return;
    try {
      await this.api.deleteSession(sessionId);
      // If the deleted session was the current one, clear the view
      if (this.viewingSessionId === sessionId) {
        this.viewingSessionId = null;
        this.messages = [];
        this.shellTaskCommands.clear();
        this.postMessage({ type: "clearChat" });
        this.postMessage({ type: "status", text: "Ready" });
      }
      if (this.currentSessionId === sessionId) {
        this.currentSessionId = null;
      }
      await this.refreshSessionList();
      vscode.window.setStatusBarMessage(t().deleteSessionSuccess, 3000);
    } catch (err) {
      vscode.window.showErrorMessage(`${t().deleteSessionFailed}: ${getErrorMessage(err)}`);
    }
  }

  /** Search sessions by query and update the sidebar */
  private async handleSearchSessions(query: string): Promise<void> {
    // Same read-once rule as `refreshSessionList`: this pass answers the
    // filters it started with, and a newer pass wins the rail.
    const archived = this.showArchivedSessions;
    const showAll = this.showAllWorkspaces;
    const token = ++this.sessionListRefreshToken;
    try {
      const result = await this.api.listSessions(
        archived
          ? {
              limit: ChatProvider.SESSION_LIST_ARCHIVED_LIMIT,
              search: query || undefined,
              includeArchived: true,
            }
          : { limit: ChatProvider.SESSION_LIST_LIMIT, search: query || undefined }
      );
      let sessions = result.sessions || [];
      const currentWorkspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!showAll && currentWorkspace) {
        sessions = sessions.filter(s => s.workspace === currentWorkspace);
      }
      if (token !== this.sessionListRefreshToken) return;
      this.postMessage({
        type: "sessionList",
        sessions,
        showAllWorkspaces: showAll,
        showArchivedSessions: archived,
      });
    } catch {
      // best-effort
    }
  }

  /** Tell the rail which filters are in force, before any listing answers.
   *
   *  The filter state is the extension's: it decides which query to send. This
   *  is the state alone, with no rows — so it can be published the moment a
   *  toggle is clicked, while the listing it starts is still in flight. */
  private postSessionFilterState(): void {
    this.postMessage({
      type: "sessionFilterState",
      showAllWorkspaces: this.showAllWorkspaces,
      showArchivedSessions: this.showArchivedSessions,
    });
  }

  /** Refresh the task list shown in the sidebar, scoped to the current workspace */
  /** Arm a skill for the next outgoing message. Its body is composed into
   *  that message's prompt by the path the message takes — a send, a steer,
   *  or a memo parked until later — exactly as TUI's `/skill <name>` does.
   *  Re-arming replaces any previous skill. */
  public armSkill(skill: {
    name: string;
    description?: string;
    body: string;
  }): void {
    this.armedSkill = { name: skill.name, body: skill.body };
    this.postMessage({
      type: "skillArmed",
      name: skill.name,
      description: skill.description ?? "",
    });
  }

  /** Drop the armed skill without sending anything (the chip's ✕). */
  public clearArmedSkill(): void {
    if (!this.armedSkill) return;
    this.armedSkill = null;
    this.postMessage({ type: "skillArmed", name: null });
  }

  /** Re-announce the armed skill, so a webview reload or a second window
   *  shows the chip the host still holds. */
  public postArmedSkill(): void {
    this.postMessage({
      type: "skillArmed",
      name: this.armedSkill?.name ?? null,
    });
  }

  /** Send a user message through the normal send pipeline. Used by `/skill
   *  <name> <task>`, where activation and submission are one user action.
   *
   *  While a turn is running this parks the message instead, the same choice
   *  the composer's Enter makes (TUI parity: `/skill x task` submitted mid-turn
   *  queues there too). Sending it would ask the engine to start a second turn
   *  on a busy thread, which it refuses — and the task would be lost. */
  public async sendMessage(text: string): Promise<void> {
    if (this.currentTurnId) {
      this.handleQueuePrompt(text);
      return;
    }
    await this.handleSendMessage(text);
  }

  // ── Workspace trust ──
  //
  // Two different trust decisions get conflated by name, and this panel keeps
  // them apart:
  //
  //  * VS Code's window trust. Without it the engine cannot even be spawned,
  //    so there is nothing to render — `CodeWhaleEngine` prompts for it and
  //    `onDidGrantWorkspaceTrust` calls `handleWorkspaceTrustGranted` below.
  //  * The engine's project-workspace trust. The window may be trusted while
  //    the engine still skips the folder's skills, commands, hooks, MCP
  //    servers and context. This banner is the one place that verdict is
  //    surfaced and settled without sending the user to a config file.

  /** Re-read the engine's verdict and push it to the panel. */
  public async refreshWorkspaceTrust(): Promise<void> {
    try {
      const status = await this.api.getWorkspaceStatus();
      // The engine owns this answer; the window's own folder is only a
      // fallback for a window with none open.
      this.tuiWorkspace = status.workspace;
      this.engineReportsWorkspaceTrust = typeof status.workspace_trusted === "boolean";
      this.workspaceTrusted = status.workspace_trusted ?? null;
      this.postWorkspaceTrust();
    } catch (err) {
      // A verdict nobody reported renders nothing; the panel keeps whatever it
      // had rather than inventing an untrusted state.
      this.debugLog(`refreshWorkspaceTrust failed: ${getErrorMessage(err)}`);
    }
  }

  private postWorkspaceTrust(): void {
    this.postMessage({
      type: "workspaceTrust",
      // An engine that cannot report or record the verdict gets no banner.
      supported: this.engineReportsWorkspaceTrust,
      trusted: this.workspaceTrusted === true,
      workspace: this.tuiWorkspace || this.currentWorkspaceKey() || "",
    });
  }

  /**
   * The user just trusted the VS Code window, which is what the engine's spawn
   * was waiting on. Bring it up and re-bind the panel instead of leaving the
   * user with a dead sidebar and a window reload to discover on their own.
   */
  public async handleWorkspaceTrustGranted(): Promise<void> {
    // The engine could not start while the window was restricted and it can
    // now. `initializeThread` brings it up and re-binds the panel, and it
    // reports its own failures — so there is nothing to catch here, only the
    // verdict to re-read once it has run.
    await this.initializeThread();
    await this.refreshWorkspaceTrust();
  }

  /**
   * The banner's primary action: record the decision through the engine's own
   * route.
   *
   * The GUI never touches `config.toml`. It cannot: the file is the user's,
   * the gate that reads it lives in the engine, and a second writer would be a
   * second source of truth for a security decision. So the click becomes one
   * `POST /v1/workspace/trust`, and the engine applies the same
   * `set_workspace_trust` the TUI's `/trust on --save` calls.
   */
  private async handleTrustWorkspace(): Promise<void> {
    try {
      const receipt = await this.api.setWorkspaceTrust(true);
      this.engineReportsWorkspaceTrust = true;
      this.workspaceTrusted = receipt.workspace_trusted;
      this.postWorkspaceTrust();
      if (!receipt.workspace_trusted) {
        // The engine writes and then reads the verdict back through its own
        // gate, so a `false` here means the record did not land where that gate
        // looks. The banner has already come back; say so instead of
        // congratulating the user on a decision the engine is not honouring.
        this.postMessage({
          type: "error",
          message: t().workspaceTrustFailed.replace("{error}", receipt.message),
        });
        return;
      }
      // The inventory the panel is showing was built while the workspace was
      // untrusted, so the project rows are missing from it.
      void this.refreshSkillList();
      const choice = await vscode.window.showInformationMessage(
        `${t().workspaceTrustGranted}\n${t().workspaceTrustMcpNote}`,
        t().workspaceTrustRestartAction,
      );
      if (choice === t().workspaceTrustRestartAction) {
        // Restarting is the user's call, offered rather than taken: a turn may
        // be in flight, and cutting one off to load MCP servers the user may
        // not even use would be a worse trade than one more click.
        await vscode.commands.executeCommand("brotherwhale.restartEngine");
        await this.refreshWorkspaceTrust();
        void this.refreshSkillList();
      }
    } catch (err) {
      this.postMessage({
        type: "error",
        message: t().workspaceTrustFailed.replace("{error}", getErrorMessage(err)),
      });
      // Re-announce the state so the banner's button comes back: the webview
      // disabled it on click, and a refusal must leave the user able to retry
      // rather than staring at a dead control.
      this.postWorkspaceTrust();
    }
  }

  /** The banner's escape hatch: hand the user the TUI command instead. */
  private async showWorkspaceTrustHelp(): Promise<void> {
    const workspace = this.tuiWorkspace || this.currentWorkspaceKey() || "";
    const command = `codewhale --workspace "${workspace}"`;
    const choice = await vscode.window.showInformationMessage(
      t().workspaceTrustTerminalHint.replace("{command}", command),
      t().workspaceTrustCopyAction,
    );
    if (choice === t().workspaceTrustCopyAction) {
      await vscode.env.clipboard.writeText(`${command}  # then: /trust on --save`);
      vscode.window.setStatusBarMessage(t().workspaceTrustCopied, 4000);
    }
  }

  // ── Skills ──
  //
  // The behaviour lives in `chat-provider/skills.ts`; these are the provider's
  // entry points into it, because the webview's messages and the slash
  // commands are routed through here.

  /** Push the current skill inventory to the webview's Skills panel. */
  public async refreshSkillList(): Promise<void> {
    return this.skills.refreshSkillList();
  }

  // ── Memory ──
  //
  // The behaviour lives in `chat-provider/memory.ts`; this is the provider's
  // entry point into it, because the webview's messages, the slash command and
  // the turn-end refresh all route through here.

  /** Push the engine's memory store to the webview's Memory panel. */
  public async refreshMemoryPanel(): Promise<void> {
    return this.memory.refreshMemoryPanel();
  }

  /** Apply one review action from the Memory panel (approve / reject / forget
   *  / preferences), against the revision that panel displayed. */
  public async memoryLensAction(
    action: string,
    id: string,
    revision: number,
    flags?: { pinned?: boolean; suppressed?: boolean }
  ): Promise<void> {
    return this.memory.act(action, id, revision, flags);
  }

  /** Store a note from the Memory panel. */
  public async rememberMemory(text: string, scope?: string): Promise<void> {
    return this.memory.remember(text, scope);
  }

  /** The `/new` command's engine: the same flow the webview's New-chat
   *  button drives, exposed to the slash-command context. */
  public async startNewThread(): Promise<void> {
    return this.handleNewThread();
  }

  /** Push the engine's command-catalog tail to the webview's slash menu: the
   *  commands the GUI neither handles nor lists, so typing "/" completes the
   *  engine's own surface (unhandled builtins, plugin commands, user `.md`
   *  commands) instead of only what this extension ships. Same channel the
   *  skill inventory rides; a failure keeps the shipped list. */
  private async postCommandCatalog(): Promise<void> {
    try {
      await this.api.ensureReady();
      const commands = await this.api.listCommands(this.currentThread?.id ?? undefined);
      const menu = commands
        .filter(
          (entry) =>
            !entry.hidden &&
            !entry.shadowed_by &&
            !HANDLERS[`/${entry.name}`] &&
            !getCommand(`/${entry.name}`)
        )
        .map((entry) => ({
          name: `/${entry.name}`,
          desc: entry.summary || entry.usage || "",
          category: "engine",
          empty: entry.show_in_empty_discovery,
        }));
      this.postMessage({ type: "commandCatalog", commands: menu });
    } catch {
      // An engine without a catalog (older runtime) is not an error the
      // composer should surface; the shipped menu stays.
    }
  }

  public async setSkillEnabled(name: string, enabled: boolean): Promise<void> {
    return this.skills.setSkillEnabled(name, enabled);
  }

  public async activateSkill(name: string, task?: string): Promise<void> {
    return this.skills.activateSkill(name, task);
  }

  public async installSkill(source: string, scope?: string): Promise<void> {
    return this.skills.installSkill(source, scope);
  }

  public async mutateSkill(
    kind: "update" | "uninstall" | "trust",
    name: string,
    scope?: string
  ): Promise<void> {
    return this.skills.mutateSkill(kind, name, scope);
  }

  public async auditSkill(name: string, scope?: string): Promise<void> {
    return this.skills.auditSkill(name, scope);
  }

  // ── MCP server management ──
  //
  // The behaviour lives in `chat-provider/mcp.ts`; these are the provider's
  // entry points into it, because the webview's messages (see the MCP branch
  // of `handleWebviewMessage`) and the slash commands are routed through here.

  public async refreshMcpServers(): Promise<void> {
    return this.mcp.refreshMcpServers();
  }

  public async setMcpServerEnabled(name: string, enabled: boolean): Promise<void> {
    return this.mcp.setMcpServerEnabled(name, enabled);
  }

  public async reconnectMcpServer(name: string): Promise<void> {
    return this.mcp.reconnectMcpServer(name);
  }

  public async removeMcpServer(name: string): Promise<void> {
    return this.mcp.removeMcpServer(name);
  }

  public async addMcpServer(spec: Record<string, unknown>): Promise<void> {
    return this.mcp.addMcpServer(spec);
  }

  public async showMcpServerTools(name: string): Promise<void> {
    return this.mcp.showMcpServerTools(name);
  }

  public async refreshMcpImports(): Promise<void> {
    return this.mcp.refreshMcpImports();
  }

  public async decideMcpImport(
    id: string,
    contentHash: string,
    decision: "approve" | "decline"
  ): Promise<void> {
    return this.mcp.decideMcpImport(id, contentHash, decision);
  }

  public async refreshTaskList(): Promise<void> {
    try {
      const refreshToken = ++this.taskListRefreshToken;
      // Determine current workspace: VS Code folder first, then TUI fallback.
      const currentWorkspace =
        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? this.tuiWorkspace ?? undefined;
      const result = await this.api.listTasks({
        limit: 50,
        workspace: !this.showAllWorkspaces ? currentWorkspace : undefined,
      });
      // Backend handles workspace filtering; push raw list immediately.
      this.postMessage({ type: "taskList", tasks: result.tasks });
      // Enrichment (attention badges from thread detail) runs async.
      void this.enrichTaskList(result.tasks, refreshToken);
    } catch {
      // best-effort
    }
  }

  // ── Automations panel (Activity → Automations) ──
  // The GUI's room for the schedules `/automation` lists in the terminal. The
  // engine owns them (`~/.codewhale/automations`, user-global); this side only
  // reads the list and forwards the four Runtime API actions. Creation goes
  // through `POST /v1/automations` — the same route the agent's `automation`
  // tool uses — so a schedule made here and one made in a conversation are the
  // same record.

  /** Publish the engine's schedules to the panel.
   *
   *  A failed read keeps the rows the last good read painted and says the read
   *  failed: answering with an empty list would claim there are no schedules,
   *  which is a different fact from "the engine did not answer". */
  public async refreshAutomationsPanel(): Promise<void> {
    try {
      await this.api.ensureReady();
      const records = await this.api.listAutomations();
      const automations = (Array.isArray(records) ? records : []).map((record) => ({
        id: record.id,
        name: record.name,
        prompt: record.prompt,
        rrule: record.rrule,
        status: record.status,
        next_run_at: record.next_run_at ?? null,
        last_run_at: record.last_run_at ?? null,
        // Carried so an edit can name the revision it read: the save is then
        // refused, not silently applied, if the record moved meanwhile.
        revision: typeof record.revision === "number" ? record.revision : null,
        allow_shell: record.allow_shell ?? null,
      }));
      this.lastAutomations = automations;
      this.postMessage({ type: "automationsState", automations, loaded: true });
    } catch (err) {
      this.debugLog(`refreshAutomationsPanel failed: ${getErrorMessage(err)}`);
      this.postMessage({ type: "automationsState", automations: this.lastAutomations, problem: t().automationsLoadFailed });
    }
  }

  /** The last list a successful read published, so a failed re-read does not
   *  blank the panel. */
  private lastAutomations: Array<Record<string, unknown>> = [];

  /** Create one schedule from the panel's form. The workspace the window has
   *  open becomes the run's directory unless the record already names one; the
   *  engine validates the rrule and the trust of that directory. */
  private async handleCreateAutomation(
    name: string,
    prompt: string,
    rrule: string,
    allowShell: boolean
  ): Promise<void> {
    const trimmedName = name.trim();
    const trimmedPrompt = prompt.trim();
    const trimmedRrule = rrule.trim();
    if (!trimmedName || !trimmedPrompt || !trimmedRrule) {
      // The form checks this before sending, so reaching here means the two
      // sides disagree about what is filled in. Answer anyway: a form left
      // waiting on an acknowledgment that never comes is worse than a refusal.
      // Naming one field here would guess which one is missing, so the form's
      // own validation message is not reused for a check it cannot see.
      this.postMessage({ type: "automationCreateFailed", message: t().automationsFailed });
      return;
    }
    try {
      await this.api.ensureReady();
      const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const created = await this.api.createAutomation({
        name: trimmedName,
        prompt: trimmedPrompt,
        rrule: trimmedRrule,
        ...(workspace ? { cwds: [workspace] } : {}),
        // One switch, two bits: a run nobody is watching cannot answer an
        // approval card, so executing and proceeding without approval travel
        // together. Workspace trust is left to the engine and the user's own
        // settings — widening that here would grant more than the switch says.
        // Without the switch the engine's defaults apply (read and answer).
        ...(allowShell ? { allow_shell: true, auto_approve: true } : {}),
      });
      const createdName = created?.name || trimmedName;
      this.postMessage({
        type: "info",
        message: t().automationsCreated.replace("{name}", createdName),
      });
      // The form is still open on the other side; this is what closes it.
      this.postMessage({ type: "automationCreated", name: createdName });
      await this.refreshAutomationsPanel();
    } catch (err) {
      // The refusal goes back to the form, which holds what the reader typed.
      const reason = getErrorMessage(err);
      this.postMessage({
        type: "error",
        message: `${t().automationsFailed}: ${reason}`,
      });
      this.postMessage({ type: "automationCreateFailed", message: reason });
    }
  }

  /** Save an edit to an existing schedule.
   *
   *  The whole editable surface is sent every time rather than just the fields
   *  that differ: the form is the record's editor, and a diff computed here
   *  would have to trust that the panel's snapshot and the engine's record
   *  agree — which is exactly what `expected_revision` exists to doubt. */
  private async handleUpdateAutomation(edit: {
    id: string;
    revision?: number;
    name: string;
    prompt: string;
    rrule: string;
    allowShell: boolean;
  }): Promise<void> {
    const name = edit.name.trim();
    const prompt = edit.prompt.trim();
    const rrule = edit.rrule.trim();
    if (!edit.id || !name || !prompt || !rrule) {
      this.postMessage({ type: "automationUpdateFailed", message: t().automationsFailed });
      return;
    }
    try {
      await this.api.ensureReady();
      // The snapshot this edit started from, so a permission bit is sent only
      // when its switch actually moved. The engine refuses a patch that names
      // an elevated permission, judging the request rather than the change —
      // so resending `allow_shell` on every save would reject an edit that
      // only moved the time. See `automationPermissionPatch`.
      const known = this.lastAutomations.find((row) => row.id === edit.id);
      const updated = await this.api.updateAutomation(edit.id, {
        name,
        prompt,
        rrule,
        // The switch is the record's own state, so an unticked box turns
        // execution off rather than leaving the old permission in place. It
        // travels with `auto_approve`, the pair the create form sets together.
        // An untouched switch sends neither, and the engine keeps what the
        // record already carries.
        ...automationPermissionPatch(edit.allowShell, known),
        ...(edit.revision !== undefined ? { expected_revision: edit.revision } : {}),
      });
      const updatedName = updated?.name || name;
      this.postMessage({
        type: "info",
        message: t().automationsUpdated.replace("{name}", updatedName),
      });
      this.postMessage({ type: "automationUpdated", name: updatedName });
      await this.refreshAutomationsPanel();
    } catch (err) {
      const reason = getErrorMessage(err);
      // A revision conflict is not a typo in the form: the record moved on,
      // so the list is re-read and the form says to reopen it.
      const conflict = reason.includes("409") || reason.includes("revision_conflict");
      const message = conflict ? t().automationsUpdateConflict : reason;
      this.postMessage({
        type: "error",
        message: `${t().automationsFailed}: ${message}`,
      });
      this.postMessage({ type: "automationUpdateFailed", message });
      if (conflict) await this.refreshAutomationsPanel();
    }
  }

  /** Run now / pause / resume / delete, then repaint from the engine rather
   *  than from the click: a pause the engine refused must not look paused. */
  private async handleAutomationAction(action: string, id: string): Promise<void> {
    if (!id) return;
    // Deleting is the one action with no undo — the record and its history go.
    // It asks first, and a no is a complete answer (nothing is written).
    if (action === "delete") {
      const known = this.lastAutomations.find((row) => row.id === id);
      const name = typeof known?.name === "string" ? known.name : id;
      const answer = await vscode.window.showWarningMessage(
        t().automationsDeleteConfirm.replace("{name}", name),
        { modal: true },
        t().automationsDelete
      );
      if (answer !== t().automationsDelete) return;
    }
    try {
      await this.api.ensureReady();
      if (action === "run") {
        const triggered = await this.api.runAutomation(id);
        this.postMessage({
          type: "info",
          message: `${t().automationsRunTriggered}${triggered?.name ? ` (${triggered.name})` : ""}`,
        });
      } else if (action === "pause") await this.api.pauseAutomation(id);
      else if (action === "resume") await this.api.resumeAutomation(id);
      else if (action === "delete") await this.api.deleteAutomation(id);
      else return;
      await this.refreshAutomationsPanel();
    } catch (err) {
      const reason = getErrorMessage(err);
      this.postMessage({
        type: "error",
        message: `${t().automationsFailed}: ${reason}`,
      });
      // The engine refuses some of these by design (a delete while a run is
      // still active); saying so in a dialog means the click is not silent.
      void vscode.window.showWarningMessage(`${t().automationsFailed}: ${reason}`);
    }
  }

  /** Enrich task list with pending-approval/input counts from thread details. */
  private async enrichTaskList(tasks: TaskSummary[], refreshToken: number): Promise<void> {
    try {
      const threadDetailCache = new Map<string, Promise<ThreadDetailResponse | null>>();
      const enriched = await Promise.all(
        tasks.map((task) => this.enrichTaskSummary(task, threadDetailCache))
      );
      if (refreshToken !== this.taskListRefreshToken) {
        return;
      }
      this.postMessage({ type: "taskList", tasks: enriched });
    } catch {
      // best-effort
    }
  }

  private async enrichTaskSummary(
    task: TaskSummary,
    threadDetailCache: Map<string, Promise<ThreadDetailResponse | null>>,
  ): Promise<TaskSummary> {
    if (!task.thread_id || this.isTerminalTaskStatus(task.status) || typeof this.api.getThreadDetail !== "function") {
      return task;
    }

    let detailPromise = threadDetailCache.get(task.thread_id);
    if (!detailPromise) {
      detailPromise = this.api.getThreadDetail(task.thread_id).catch(() => null);
      threadDetailCache.set(task.thread_id, detailPromise);
    }

    const threadDetail = await detailPromise;
    if (!threadDetail) {
      return task;
    }

    return {
      ...task,
      pending_approvals: threadDetail.pending_approvals || [],
      pending_user_inputs: threadDetail.pending_user_inputs || [],
    };
  }

  /** Refresh the agent runs list shown in the sidebar */
  public async refreshAgentRuns(): Promise<void> {
    try {
      const result = await this.api.listAgentRuns();
      this.postMessage({ type: "agentRunList", runs: result.runs });
    } catch {
      // best-effort — endpoint may not exist on older TUI versions
    }
  }

  // ── Fleet (managed multi-agent runs) ──
  //
  // The behaviour lives in `chat-provider/fleet.ts`; this is the provider's
  // entry point into it, because the sidebar's initial paint and the webview's
  // messages are routed through here.

  /** Refresh the Fleet run list shown in the sidebar. */
  public async refreshFleetRuns(): Promise<void> {
    return this.fleet.refreshFleetRuns();
  }


  /** Resume the saved session the view is showing into a thread of its own.
   *  Both callers that can be the first thing done to a viewed session —
   *  sending its first message, and setting its first goal — need the same
   *  thread, so they get it the same way: a goal attached to a thread of its
   *  own would run on a conversation the next message never uses, and nothing
   *  would be watching it. */
  private async resumeViewedSession(sessionId: string): Promise<void> {
    // Don't pass model/mode — let the backend use the session's persisted
    // values (runtime_api.rs:911-918 unwraps to session.metadata.model/mode).
    // Passing cfg defaults would override the session's original model/mode,
    // busting the prefix cache because the system prompt and tool catalog
    // change with the model/mode.
    const result = await this.api.resumeSessionThread(sessionId);
    // Only a thread this call *created* needs the placeholder title. A `200`
    // hands back the thread that already held the session, whose title is the
    // user's (or the one a previous resume gave it) — renaming it here would
    // overwrite that.
    if (result.created) {
      try {
        await this.api.updateThread(result.thread_id, {
          title: `Resumed: ${result.summary.slice(0, 50)}`,
        });
      } catch { /* non-critical */ }
    }

    this.viewingSessionId = null;
    await this.loadThread(result.thread_id);
    // Restore cost from the original session's metadata. loadThread →
    // loadHistory may already have computed totals from the new
    // thread's turns; MERGE with max rather than overwrite, because
    // sessions saved by TUI's runtime-API endpoint carry zero cost
    // metadata (the endpoint snapshots messages/tokens but drops cost)
    // and a plain assignment would zero out real figures. Mirrors TUI's
    // monotonic (high-water) cost display philosophy.
    if (this.pendingSessionCost) {
      this.sessionCostUsd = Math.max(this.sessionCostUsd, this.pendingSessionCost.sessionCostUsd);
      this.sessionCostCny = Math.max(this.sessionCostCny, this.pendingSessionCost.sessionCostCny);
      this.displayedCostHighWaterUsd = Math.max(this.displayedCostHighWaterUsd, this.pendingSessionCost.displayedCostHighWaterUsd);
      this.displayedCostHighWaterCny = Math.max(this.displayedCostHighWaterCny, this.pendingSessionCost.displayedCostHighWaterCny);
      this.totalTokens = Math.max(this.totalTokens, this.pendingSessionCost.totalTokens);
      this.cumulativeTurnSecs = Math.max(this.cumulativeTurnSecs, this.pendingSessionCost.cumulativeTurnSecs);
      this.pendingSessionCost = null;
      this.sendSessionStats();
    }
    // Preserve the original session ID so subsequent auto-saves update
    // the same session in-place (mirrors TUI's /load behavior). This is
    // safe because seed_thread_from_messages now stores the full original
    // messages (with tool_use/tool_result blocks) on the thread record
    // via seeded_messages, and ensure_engine_loaded uses those directly
    // for SyncSession — so the engine's session preserves the exact
    // prefix. Auto-save (PUT /v1/sessions) snapshots the engine's live
    // state, which includes the full tool blocks, so the original
    // session's messages stay cache-friendly for future resumes.
    this.currentSessionId = sessionId;
    this.refreshSessionList();
  }

  // ── Thread Goal (control plane) ──

  /** Push the active thread's goal (or null) plus any background goals to the
   *  webview. The Work panel's goal slot renders from this same message, so
   *  the goal is stated once. Background goals come from the watcher's
   *  per-thread cache (threads with active goals that are not the view). */
  public async refreshGoal(): Promise<void> {
    const threadId = this.currentThread?.id;
    let goal: ThreadGoal | null = null;
    if (threadId) {
      try {
        goal = await this.api.getThreadGoal(threadId);
      } catch {
        // Goal endpoint may not exist on older TUI versions — leave panel empty.
      }
    }
    const backgroundGoals: Array<ThreadGoal & { threadId: string }> = [];
    for (const [id, st] of this.backgroundThreads) {
      if (id === threadId) continue;
      if (st.goal && st.goal.status === "active") {
        backgroundGoals.push({ ...st.goal, threadId: id });
      }
    }
    this.currentGoal = goal;
    this.postMessage({ type: "goalState", goal, backgroundGoals });
  }

  private async handleSetGoal(
    objective: string,
    tokenBudget: number | undefined,
    background = false,
  ): Promise<void> {
    const trimmed = objective?.trim();
    if (!trimmed) {
      return;
    }
    try {
      if (background) {
        // Run the goal on a dedicated background thread: the runtime kicks
        // off the goal turn server-side on PUT and drives every continuation
        // itself (activate_thread_goal / settle_thread_goal_after_turn), so
        // the loop keeps running while the user works elsewhere. We stay on
        // the current thread and just watch the new one.
        //
        // The posture is pinned to the one the warning below talks about: a
        // new thread created without it takes the runtime's configured
        // default, which is not necessarily what the user runs here.
        //
        // There may be no current thread to inherit from (新建会话, or a saved
        // session opened from the Sessions tab); the configured defaults stand
        // in, because a background goal must not need a thread already running.
        const posture = this.getEffectivePosture();
        // The goal's thread runs on the conversation's own route when there is
        // one, and on the picker's active route when there is not — the same
        // pair the first message would create.
        const route = this.currentThread
          ? this.threadRoute(this.currentThread)
          : this.newThreadRoute();
        const thread = await this.api.createThread({
          model: route.model,
          model_provider: route.model_provider,
          model_provider_id: route.model_provider_id,
          mode: this.currentThread?.mode || this.getCurrentMode(),
          workspace: this.currentThread?.workspace ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
          title: trimmed.slice(0, 80),
          permission_posture: POSTURE_WIRE[posture],
          auto_approve: posture === "full_access",
          trust_mode: posture === "full_access",
        });
        await this.api.upsertThreadGoal(thread.id, trimmed, tokenBudget);
        const st = this.ensureBackgroundState(thread.id);
        st.lastEventSeq = 0;
        // This thread did not exist a moment ago, so there is no cursor to
        // resume from: watch it from the live edge. Arming the watch also
        // fetches the new thread's goal state.
        this.startBackgroundWatch(thread.id, null);
        let message = t().backgroundGoalStarted;
        // Posture decides how autonomous the loop is: under Ask, every tool
        // approval blocks the background turn and auto-denies after the
        // engine's timeout — warn instead of failing silently.
        if (posture === "ask") {
          message += "\n" + t().backgroundGoalAskHint;
        }
        this.postMessage({ type: "info", message });
        this.scheduleThreadListRefresh(0);
        return;
      }
      // A goal is thread-scoped, but the GUI spends real time in a threadless
      // state: 新建会话 clears currentThread (handleNewThread), and a saved
      // session from the Sessions tab has none until it is resumed. This used
      // to return silently here — no thread, no error, no answer to the
      // webview — so the Work panel's "＋ Set goal" button looked dead. Get the
      // thread the goal belongs to the same way the first message would, so it
      // lands on the conversation the user is about to have.
      if (!this.currentThread) {
        await this.ensureGoalThread();
      }
      const threadId = this.currentThread?.id;
      if (!threadId) {
        this.reportMissingGoalThread();
        return;
      }
      await this.api.upsertThreadGoal(threadId, trimmed, tokenBudget);
      await this.refreshGoal();
    } catch (err) {
      const message = `Failed to set goal: ${(err as Error).message}`;
      vscode.window.showErrorMessage(message);
      // The panel has to answer too: a dropped setGoal used to leave the
      // webview on a stale editor, which read as "the button does nothing".
      // keepStreaming: this error is not the turn's, and the turn it did not
      // come from may still be running — the banner is the whole answer.
      this.postMessage({ type: "error", message, keepStreaming: true });
    }
  }

  /** The thread a goal set from this view belongs to, obtained the way the
   *  first message would obtain it. Two views have no thread yet: 新建会话
   *  (handleNewThread), and a saved session opened from the Sessions tab —
   *  which is resumed into its own thread here rather than left behind, since
   *  the next message will resume it anyway and a goal is thread-scoped. */
  private async ensureGoalThread(): Promise<void> {
    if (this.viewingSessionId) {
      await this.resumeViewedSession(this.viewingSessionId);
      return;
    }
    const cfg = vscode.workspace.getConfiguration("brotherwhale");
    const mode = normalizeMode(cfg.get<string>("defaultMode", "agent"));
    const posture = this.getEffectivePosture();
    const route = this.newThreadRoute();
    this.currentThread = await this.api.createThread({
      model: route.model,
      model_provider: route.model_provider,
      model_provider_id: route.model_provider_id,
      mode,
      workspace: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
      permission_posture: POSTURE_WIRE[posture],
      auto_approve: posture === "full_access",
      trust_mode: posture === "full_access",
    });
    this.forgetSessionBinding();
    this.subscribeToEvents();
    await this.refreshSessionList();
    // This thread did not exist a moment ago and the webview has never been
    // told about it: without this the chips keep describing whatever the view
    // showed before the goal created one.
    this.postCurrentSettings();
  }

  /** Re-arm the current thread's goal. The runtime drives goal continuations
   *  on its own, but a Runtime restart leaves an Active goal parked until an
   *  explicit PUT or a user turn re-triggers it (activate_thread_goal has no
   *  startup sweep) — this button is that explicit trigger. */
  private async handleResumeGoal(): Promise<void> {
    const threadId = this.currentThread?.id;
    if (!threadId) {
      this.reportMissingGoalThread();
      return;
    }
    try {
      const goal = await this.api.getThreadGoal(threadId);
      if (!goal?.objective) return;
      await this.api.upsertThreadGoal(threadId, goal.objective, goal.token_budget || undefined);
      await this.refreshGoal();
    } catch (err) {
      vscode.window.showErrorMessage(`Failed to resume goal: ${(err as Error).message}`);
    }
  }

  private async handleCompleteGoal(): Promise<void> {
    const threadId = this.currentThread?.id;
    if (!threadId) {
      this.reportMissingGoalThread();
      return;
    }
    try {
      await this.api.completeThreadGoal(threadId);
      await this.refreshGoal();
    } catch (err) {
      vscode.window.showErrorMessage(`Failed to complete goal: ${(err as Error).message}`);
    }
  }

  private async handleBlockGoal(): Promise<void> {
    const threadId = this.currentThread?.id;
    if (!threadId) {
      this.reportMissingGoalThread();
      return;
    }
    try {
      await this.api.blockThreadGoal(threadId);
      await this.refreshGoal();
    } catch (err) {
      vscode.window.showErrorMessage(`Failed to block goal: ${(err as Error).message}`);
    }
  }

  private async handleDeleteGoal(): Promise<void> {
    const threadId = this.currentThread?.id;
    if (!threadId) {
      this.reportMissingGoalThread();
      return;
    }
    try {
      await this.api.deleteThreadGoal(threadId);
      await this.refreshGoal();
    } catch (err) {
      vscode.window.showErrorMessage(`Failed to delete goal: ${(err as Error).message}`);
    }
  }

  /** Answer a goal action that has no thread to act on. Complete/Block/
   *  Delete/Resume used to return in silence, so the goal card's buttons
   *  looked broken whenever the view had moved to a saved session. */
  private reportMissingGoalThread(): void {
    const message = t().goalNeedsThread;
    vscode.window.showErrorMessage(message);
    // keepStreaming: see handleSetGoal — a goal error must not stop the
    // streaming indicator of a turn it did not come from.
    this.postMessage({ type: "error", message, keepStreaming: true });
  }

  /** Open session panel showing a specific task's detail */
  private async handleShowTaskDetail(taskId: string): Promise<void> {
    try {
      this.activeTaskDetailId = taskId;
      const task = await this.api.getTask(taskId);
      const enrichedTask = await this.enrichTaskDetail(task);
      this.postMessage({ type: "taskDetail", task: enrichedTask });
      this.syncActiveTaskDetailPolling(enrichedTask.status);
    } catch (err) {
      if (this.activeTaskDetailId === taskId) {
        this.activeTaskDetailId = null;
      }
      this.stopActiveTaskDetailRefresh();
      vscode.window.showErrorMessage(`Failed to load task: ${(err as Error).message}`);
    }
  }

  private handleCloseTaskDetail(): void {
    this.activeTaskDetailId = null;
    this.stopActiveTaskDetailRefresh();
  }

  private async refreshActiveTaskDetail(): Promise<void> {
    if (!this.activeTaskDetailId) {
      return;
    }

    try {
      const task = await this.api.getTask(this.activeTaskDetailId);
      const enrichedTask = await this.enrichTaskDetail(task);
      this.postMessage({ type: "taskDetail", task: enrichedTask });
      this.syncActiveTaskDetailPolling(enrichedTask.status);
    } catch {
      this.stopActiveTaskDetailRefresh();
    }
  }

  private isTerminalTaskStatus(status: string | null | undefined): boolean {
    return status === "completed"
      || status === "failed"
      || status === "interrupted"
      || status === "canceled"
      || status === "cancelled";
  }

  private startActiveTaskDetailRefresh(): void {
    if (!this.activeTaskDetailId || this.taskDetailRefreshTimer) {
      return;
    }
    this.taskDetailRefreshTimer = setInterval(() => {
      void this.refreshActiveTaskDetail();
    }, 1500);
  }

  private stopActiveTaskDetailRefresh(): void {
    if (this.taskDetailRefreshTimer) {
      clearInterval(this.taskDetailRefreshTimer);
      this.taskDetailRefreshTimer = null;
    }
  }

  private syncActiveTaskDetailPolling(status: string | null | undefined): void {
    if (!this.activeTaskDetailId) {
      this.stopActiveTaskDetailRefresh();
      return;
    }
    if (this.isTerminalTaskStatus(status)) {
      this.stopActiveTaskDetailRefresh();
      return;
    }
    this.startActiveTaskDetailRefresh();
  }

  private async pollTaskStatus(taskId: string, attempts = 6, delayMs = 1000): Promise<void> {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        const task = await this.api.getTask(taskId);
        if (this.activeTaskDetailId === taskId) {
          const enrichedTask = await this.enrichTaskDetail(task);
          this.postMessage({ type: "taskDetail", task: enrichedTask });
        }
        await this.refreshTaskList();
        if (this.isTerminalTaskStatus(task.status)) {
          return;
        }
      } catch {
        return;
      }

      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  private async handleCreateTaskFromSidebar(prompt: string): Promise<void> {
    const trimmed = prompt.trim();
    if (!trimmed) {
      return;
    }

    try {
      await this.api.ensureReady();
      const taskCfg = vscode.workspace.getConfiguration("brotherwhale");
      // A task runs on a thread of its own, so it starts from the same
      // new-session defaults a chat thread does — including the permission,
      // which used to fall to the runtime's own default here, and the route,
      // which used to be the global `defaultModel` under whichever provider
      // happened to be active.
      const posture = this.getCurrentPosture();
      const route = this.newThreadRoute();
      const task = await this.api.createTask({
        prompt: trimmed,
        model: route.model,
        model_provider: route.model_provider,
        model_provider_id: route.model_provider_id,
        mode: normalizeMode(taskCfg.get<string>("defaultMode", "agent")),
        workspace: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
        permission_posture: POSTURE_WIRE[posture],
        auto_approve: posture === "full_access" || taskCfg.get<boolean>("autoApprove", false),
      });
      await this.refreshTaskList();
      // Every task runs on a runtime thread of its own, and the watcher
      // reconciles threads: without a list refresh nothing watches the new one,
      // so an approval it needs would sit unanswered with no notice and no
      // inline card. Refresh now, while we still know which thread to look for.
      this.scheduleThreadListRefresh();
      await this.handleShowTaskDetail(task.id);
    } catch (err) {
      vscode.window.showErrorMessage(`Failed to create task: ${(err as Error).message}`);
    }
  }

  private async handleCancelTaskFromSidebar(taskId: string): Promise<void> {
    if (!taskId) {
      return;
    }

    try {
      await this.api.ensureReady();
      await this.api.cancelTask(taskId);
      await this.refreshTaskList();
      void this.pollTaskStatus(taskId);
    } catch (err) {
      vscode.window.showErrorMessage(`Failed to cancel task: ${(err as Error).message}`);
    }
  }

  /** Show an agent run detail inside the main webview when a run id is known.
   *
   *  `clicked` is the record the card was drawn from. It matters because the
   *  runtime's run ledger age-evicts a finished run (about an hour) while the
   *  card that points at it stays on screen until the list is refreshed: the
   *  click is then a request for a run the runtime no longer holds. Falling
   *  back to the card's own record keeps the detail open, and re-asking for the
   *  list is what finally retires the stale card. */
  private async handleShowAgentSessions(
    runId: string,
    clicked?: AgentRunRecord
  ): Promise<void> {
    if (!runId) {
      return;
    }
    try {
      const run = await this.api.getAgentRun(runId);
      this.postMessage({ type: "agentDetail", run });
    } catch (err) {
      if (isApiNotFoundError(err)) {
        if (clicked && agentRunAnswers(clicked, runId)) {
          this.postMessage({ type: "agentDetail", run: clicked });
        } else {
          vscode.window.showWarningMessage(t().agentRunGone);
        }
        this.refreshAgentRuns();
        return;
      }
      vscode.window.showErrorMessage(`Failed to load agent run: ${(err as Error).message}`);
    }
  }

  private normalizeOptionalPath(value: unknown): string | null {
    return typeof value === "string" && value.trim() ? value : null;
  }

  private cacheTextArtifactPreview(filePath: string | null, content: string, language?: string): void {
    if (!filePath || !content) {
      return;
    }
    this.textArtifactPreviewStore.set(filePath, { content, language });
    if (path.isAbsolute(filePath)) {
      this.textArtifactPreviewStore.set(path.normalize(filePath), { content, language });
    }
  }

  private async readTaskTextArtifact(
    filePath: string | null,
    maxBytes = 256 * 1024,
  ): Promise<{ content: string; truncated: boolean } | null> {
    if (!filePath) {
      return null;
    }

    try {
      const absPath = resolveTaskArtifactPath(filePath);
      const buffer = await fs.promises.readFile(absPath);

      // Skip binary-ish content and keep the GUI focused on textual artifacts.
      if (buffer.includes(0)) {
        return null;
      }

      const truncated = buffer.length > maxBytes;
      const slice = truncated ? buffer.subarray(0, maxBytes) : buffer;
      return {
        content: slice.toString("utf8"),
        truncated,
      };
    } catch {
      return null;
    }
  }

  private async enrichTaskDetail(task: TaskRecord): Promise<TaskRecord> {
    const resultDetailPath = this.normalizeOptionalPath((task as TaskRecord & Record<string, unknown>).result_detail_path);
    const resultDetail = await this.readTaskTextArtifact(resultDetailPath);
    let pendingApprovals = ((task as TaskRecord & Record<string, unknown>).pending_approvals as TaskRecord["pending_approvals"] | undefined) || [];
    let pendingUserInputs = ((task as TaskRecord & Record<string, unknown>).pending_user_inputs as TaskRecord["pending_user_inputs"] | undefined) || [];

    if (task.thread_id) {
      try {
        const threadDetail = await this.api.getThreadDetail(task.thread_id);
        pendingApprovals = threadDetail.pending_approvals || [];
        pendingUserInputs = threadDetail.pending_user_inputs || [];
        for (const pending of pendingUserInputs) {
          this.pendingUserInputs.set(pending.id, {
            threadId: task.thread_id,
            turnId: pending.turn_id,
            questions: (pending.request?.questions || []).map((question) => ({
              header: question.header,
              id: question.id,
              question: question.question,
              options: question.options || [],
            })),
            answers: [],
            answeredQuestions: new Set(),
          });
        }
      } catch {
        // Keep task detail usable even when linked thread detail is unavailable.
      }
    }

    if (resultDetailPath && resultDetail?.content) {
      this.cacheTextArtifactPreview(resultDetailPath, resultDetail.content, "markdown");
    }

    return {
      ...task,
      result_detail_path: resultDetailPath,
      result_detail_content: resultDetail?.content ?? null,
      result_detail_truncated: resultDetail?.truncated ?? false,
      tool_calls: (task.tool_calls || []).map((toolCall) => ({
        ...toolCall,
        detail_path: this.normalizeOptionalPath(toolCall.detail_path),
        patch_ref: this.normalizeOptionalPath(toolCall.patch_ref),
      })),
      timeline: (task.timeline || []).map((entry) => ({
        ...entry,
        detail_path: this.normalizeOptionalPath(entry.detail_path),
      })),
      gates: ((task as TaskRecord & Record<string, unknown>).gates as TaskRecord["gates"] | undefined)?.map((gate) => ({
        ...gate,
        log_path: this.normalizeOptionalPath(gate.log_path),
      })) || [],
      attempts: ((task as TaskRecord & Record<string, unknown>).attempts as TaskRecord["attempts"] | undefined)?.map((attempt) => ({
        ...attempt,
        patch_path: this.normalizeOptionalPath(attempt.patch_path),
      })) || [],
      artifacts: ((task as TaskRecord & Record<string, unknown>).artifacts as TaskRecord["artifacts"] | undefined)?.map((artifact) => ({
        ...artifact,
        path: this.normalizeOptionalPath(artifact.path) || artifact.path,
      })) || [],
      github_events: ((task as TaskRecord & Record<string, unknown>).github_events as TaskRecord["github_events"] | undefined) || [],
      pending_approvals: pendingApprovals,
      pending_user_inputs: pendingUserInputs,
    };
  }

  /** Push the current work state to the webview Work panel.
   *
   *  The goal is not part of this payload: it is owned by the goal control plane
   *  (`goalState`), which the Work panel renders in its first slot. */
  public refreshWorkPanel(): void {
    this.postMessage({
      type: "workState",
      checklist: this.checklistItems,
      checklistCompletionPct: this.checklistCompletionPct,
      strategy: this.strategySteps,
    });
    this.refreshChangesPanel();
  }

  /**
   * Rebuilds the diffs a replayed session cannot recover from its own log.
   *
   * Session recordings keep no `file.mutation` receipt — the runtime stores the
   * authoritative diff on turn items, which belong to a thread the session log
   * does not name — and the contract `edit` tool answers with a one-line
   * summary rather than a diff. A reloaded Changes panel therefore had no diff
   * to offer for any file edited through `edit`, and its Diff action vanished.
   *
   * Each call's input still records the exact replacements it made, so the
   * diffs are reconstructed from those: walk a file's calls backwards from the
   * content on disk, emitting one hunk per recorded replacement. A chain that
   * does not line up (the file moved on since the session) is left without a
   * diff rather than given a fabricated one.
   */
  private backfillSessionFileDiffs(toolCalls: ToolCallInfo[]): void {
    const callsByPath = new Map<string, ToolCallInfo[]>();
    const editsByCall = new Map<ToolCallInfo, RecordedEdit[]>();
    for (const tc of toolCalls) {
      if (!tc.input || !isFileChangeTool(tc.name)) continue;
      const filePath = extractFilePath(tc.name, tc.input);
      if (!filePath) continue;
      const key = normalizePath(filePath);
      const calls = callsByPath.get(key) ?? [];
      calls.push(tc);
      callsByPath.set(key, calls);

      const edits = extractRecordedEdits(tc.input);
      if (edits.length > 0) {
        editsByCall.set(tc, edits);
      }
    }

    for (const calls of callsByPath.values()) {
      const recordedEditCalls = calls.filter((call) => editsByCall.has(call) && call.fileChange);
      if (recordedEditCalls.length === 0) continue;

      const missingCallDiff = recordedEditCalls.some((call) => !call.fileChange?.diff);
      const reconstructedByCall = new Map<ToolCallInfo, string>();

      if (missingCallDiff) {
        const absPath = resolveRecordedFilePath(
          recordedEditCalls[0].fileChange!.filePath,
          this.recordedPathRoots(),
          defaultTasksDir()
        );
        let content: string;
        try {
          content = fs.readFileSync(absPath, "utf8");
        } catch {
          continue;
        }

        for (let i = recordedEditCalls.length - 1; i >= 0; i--) {
          const call = recordedEditCalls[i];
          const edits = editsByCall.get(call)!;
          const patch = formatRecordedEditsAsDiff(call.fileChange!.filePath, content, edits);
          const before = patch === null ? null : reverseApplyRecordedEdits(content, edits);
          // The first link that does not verify ends the walk, because every
          // earlier call's post-state runs through it: continuing would be
          // guessing at what the file held then. What already verified is
          // *kept* — those patches describe the file as the reader sees it, and
          // dropping them took the whole file's history down with one broken
          // link. A call left without a diff reports its size and no patch;
          // the panel says so rather than hiding the row.
          if (patch === null || before === null) break;
          reconstructedByCall.set(call, patch);
          content = before;
        }
      }

      for (const call of recordedEditCalls) {
        const fileChange = call.fileChange!;
        // A diff the runtime issued for this change is authoritative and is
        // never replaced by a reconstruction.
        const diff = fileChange.diff ?? reconstructedByCall.get(call);
        if (diff) fileChange.diff = diff;
      }
    }
    // Every change carries its own position in its file's history; the diff
    // reconstruction above may have filled in diffs that shift later ones.
    this.reindexFileChanges();
  }

  /**
   * Open a new change group for the turn that is starting.
   *
   * The Changes panel shows every turn of the session, grouped by turn, so the
   * list is *not* cleared when a turn ends — a turn boundary only starts a new
   * group. The ordinal is the turn's position in the session (1-based), which
   * is what lets a group header be matched to the conversation instead of
   * renumbering only the turns that happened to touch a file.
   *
   * `label` is the user's own words for the turn, clipped: it is what makes a
   * group identifiable without reading the transcript. A turn the runtime
   * started on its own has none.
   *
   * `turnId`, when the caller knows it, makes this idempotent: a thread reopened
   * with a turn still in flight rebuilds that turn's group from history, then
   * resumes the live turn, and the second call must land on the group that is
   * already there rather than open a second section for one turn.
   */
  private beginChangeTurn(label?: string, timestamp?: number, turnId?: string): number {
    if (turnId) {
      const existing = this.changeTurns.find((turn) => turn.turnId === turnId);
      if (existing) {
        this.currentChangeTurn = existing.index;
        return existing.index;
      }
    }
    // One past the highest group, not one past the current one: adopting an
    // older turn's group (above) must not let the next turn reuse an index.
    const index = this.changeTurns.reduce((max, turn) => Math.max(max, turn.index), 0) + 1;
    this.currentChangeTurn = index;
    this.changeTurns.push({
      index,
      label: (label ?? "").replace(/\s+/g, " ").trim().slice(0, 120),
      turnId,
      timestamp,
    });
    return index;
  }

  /** The Changes panel's number for the turn now being filled, or undefined if
   *  no group is open.
   *
   *  A user bubble carries this so the message rail can name a turn the way the
   *  panel's sections do. `0` is "no group", not the first one — a bubble that
   *  wore it would point at a section that does not exist. */
  private currentBubbleTurnIndex(): number | undefined {
    return this.currentChangeTurn > 0 ? this.currentChangeTurn : undefined;
  }

  /** Name the engine turn the group now being filled belongs to. Called once
   *  the runtime answers a send with that turn's id — the group itself opens
   *  before the send, because the user's own words are the label and a turn the
   *  runtime refuses must not leave a section behind. */
  private setCurrentChangeTurnId(turnId: string): void {
    const current = this.changeTurns.find((turn) => turn.index === this.currentChangeTurn);
    if (current) current.turnId = turnId;
  }

  /** Record that a turn ran a shell command.
   *
   *  A command's own file changes are read from the workspace restore points
   *  the engine recorded around that call (see `noteShellCall` and
   *  `noteCallSnapshot`), so this count is not how the panel learns about them.
   *  It is what keeps a turn visible when none of them could be listed — the
   *  case where the group would otherwise be a header over nothing — and the
   *  panel draws it only then.
   *
   *  `turnId` names the engine turn the command belonged to when the caller
   *  knows it, and the group being filled is the fallback. Naming the turn
   *  matters while another one is still running: a send the runtime refuses
   *  opens a group of its own before the refusal is known, and the running
   *  turn's commands must not be counted into a section that is about to be
   *  taken back. It is also the ordinary case for the first events of a turn
   *  this client accepted, whose id arrives after them. */
  private noteShellCommandInChangeTurn(turnId?: string | null): void {
    const named = turnId
      ? this.changeTurns.find((turn) => turn.turnId === turnId)
      : undefined;
    const turn = named ?? this.changeTurns.find((t) => t.index === this.currentChangeTurn);
    if (!turn) return;
    turn.shellCommands = (turn.shellCommands ?? 0) + 1;
  }

  // ── A command's own file changes ──
  //
  // A file tool reports its own edit as `metadata.mutation`, which is what
  // `detectFileChange` reads. A shell command produces no mutation at all: the
  // engine classifies the call as a command execution, and its writes are
  // recorded only as the difference between the workspace restore points the
  // engine takes around it (`tool:<call_id>` and `post-tool:<call_id>`). That
  // difference is a time window, not an attributed edit, and it can name any
  // number of paths — so it cannot ride on `FileChangeInfo` the way a tool's
  // single edit does. It is read here, in two passes: the received
  // `changed_paths` draw the card immediately, and the engine's call-change
  // route replaces them with the change kind, line counts and patch when the
  // runtime is new enough to have it.

  /** Note that a tool call ran a command, so its own file changes can be read
   *  from the restore points that bracket it. */
  private noteShellCall(
    tc: ToolCallInfo,
    ids: { callId?: string; threadId?: string | null; turnId?: string | null }
  ): void {
    if (!ids.callId || !isShellTool(tc.name)) return;
    tc.callId = ids.callId;
    const known = this.shellCallRefs.get(ids.callId);
    if (known) {
      known.threadId = known.threadId ?? ids.threadId ?? null;
      known.turnId = known.turnId ?? ids.turnId ?? null;
    } else {
      this.shellCallRefs.set(ids.callId, {
        threadId: ids.threadId ?? null,
        turnId: ids.turnId ?? null,
      });
    }
    this.applyCallChanges(ids.callId);
  }

  /** Remember the command behind a background shell task, so a later poll of
   *  it can be named. Either half may be missing — a foreground command has no
   *  task id worth keeping, a poll result has no input command — and a partial
   *  pair teaches nothing. */
  private rememberShellTaskCommand(taskId: unknown, command: unknown): void {
    if (typeof taskId !== "string" || taskId === "") return;
    if (typeof command !== "string" || command === "") return;
    this.shellTaskCommands.set(taskId, command);
  }

  private shellTaskCommandFor(taskId: unknown): string | undefined {
    return typeof taskId === "string" && taskId !== ""
      ? this.shellTaskCommands.get(taskId)
      : undefined;
  }

  /** Read a completed call's result for a background task's command, and name
   *  it on the call itself when that call is the task's poll.
   *
   *  The command is authoritative in the engine's own metadata (`command` on a
   *  wait result) and is otherwise the input the task was started with, which
   *  is why both are recorded. The card only learns it when a poll is the call
   *  being drawn; a start call already shows its command as its own argument. */
  private noteShellTaskCommand(
    tc: ToolCallInfo,
    metadata?: Record<string, unknown> | null
  ): void {
    const resultCommand = typeof metadata?.command === "string" ? metadata.command : undefined;
    this.rememberShellTaskCommand(metadata?.task_id, resultCommand);
    this.rememberShellTaskCommand(metadata?.task_id, shellCommandFromInput(tc.input));
    if (!isShellTaskPollTool(tc.name)) return;
    const command = resultCommand || this.shellTaskCommandFor(backgroundTaskIdFromInput(tc.input));
    if (command) tc.taskCommand = command;
  }

  /** Settle a card whose call ended without a result of its own.
   *
   *  Three things the live view used to drop, all of them on the record: the
   *  item's own status (a call cut off by Stop or a newer turn is not a broken
   *  tool), the engine's numbers for a command (`exit_code`, `duration_ms`, and
   *  the shell's `TimedOut`/`Killed`), and — for a call the engine settled
   *  before it answered — the reason, which the item does not carry at all.
   *
   *  A call that did answer is untouched: its own error text is the answer,
   *  and it is already on the card. */
  private settleEndedToolCall(
    tc: ToolCallInfo,
    item: {
      detail?: string;
      summary?: string;
      status?: string;
      metadata?: Record<string, unknown>;
    } | undefined,
    fallbackReason?: string,
  ): void {
    const metadata = item?.metadata;
    const terminalState = toolTerminalState(item?.status) ?? "failed";
    tc.status = "error";
    tc.terminalState = terminalState;
    Object.assign(tc, toolOutcomeFacts(metadata));

    const detail = item?.detail || item?.summary || "";
    // `detail` holds the arguments for a call interrupted before it answered;
    // printing them as output would show the command twice and call it the
    // error.
    const hasResult = detail !== "" && !toolDetailIsArguments(detail, metadata);
    tc.output = hasResult ? detail : undefined;
    const reason = (fallbackReason || "").trim();
    tc.failureReason = hasResult ? undefined : reason || undefined;
  }

  /** Record what a call's `post-tool` receipt says changed in its span, then
   *  read the full records for it. */
  private noteCallSnapshot(
    callId: string,
    ids: { threadId?: string | null; turnId?: string | null },
    changedPaths: string[] | undefined
  ): void {
    const known = this.shellCallRefs.get(callId);
    // Only a call already known to be a command: a file tool's receipt would
    // otherwise be read as a command's span, and the same change would be
    // listed twice under two different identities.
    if (!known) return;
    known.threadId = known.threadId ?? ids.threadId ?? null;
    known.turnId = known.turnId ?? ids.turnId ?? null;
    if (changedPaths) this.shellCallPaths.set(callId, changedPaths);
    this.applyCallChanges(callId);
    this.enrichCallChanges(callId);
  }

  /** Read every `post-tool` receipt of one rebuilt turn, after its segments
   *  have been flushed into messages — until then the cards these rows belong
   *  to do not exist. */
  private applyTurnCallSnapshots(
    snapshots: WorkspaceSnapshotRef[] | undefined,
    threadId: string | null
  ): void {
    if (!snapshots || snapshots.length === 0) return;
    for (const snapshot of snapshots) {
      if (snapshot.kind !== "post_tool" || !snapshot.tool_call_id) continue;
      this.noteCallSnapshot(
        snapshot.tool_call_id,
        { threadId },
        snapshot.changed_paths
      );
    }
  }

  /** The change group (turn) a call's changes belong to, when the panel has a
   *  group for that turn. */
  private changeTurnIndexOf(turnId: string | null | undefined): number | undefined {
    if (!turnId) return undefined;
    return this.changeTurns.find((turn) => turn.turnId === turnId)?.index;
  }

  /** The row holding this very card object.
   *
   *  A live card may carry no call id (an older engine's `item.started` had
   *  none), so identity is the only handle the turn-end backfill can use. */
  private findToolCallRowFor(
    tc: ToolCallInfo,
  ): { msg: ChatMessage; idx: number } | undefined {
    for (const msg of this.messages) {
      const calls = msg.toolCalls;
      if (!calls) continue;
      const idx = calls.indexOf(tc);
      if (idx >= 0) return { msg, idx };
    }
    return undefined;
  }

  /** The tool call card a call id names, anywhere in the transcript. The
   *  transcript is scanned rather than a card reference kept, because the
   *  receipt and the card can arrive in either order — live, the snapshot
   *  precedes the call's `item.completed`; on a rebuild, every item is
   *  processed before the turn's receipts are read. */
  private findToolCallRow(callId: string): { msg: ChatMessage; idx: number } | undefined {
    for (const msg of this.messages) {
      const calls = msg.toolCalls;
      if (!calls) continue;
      for (let idx = 0; idx < calls.length; idx++) {
        if (calls[idx].callId === callId) return { msg, idx };
      }
    }
    return undefined;
  }

  /** The record one call already made for one path, if any. Two calls that
   *  touched the same path keep their own rows: each names its own restore
   *  point, so each is separately reviewable and separately revertible. */
  private findCallChange(callId: string, filePath: string): FileChangeInfo | undefined {
    const key = normalizePath(filePath);
    return this.turnFileChanges.find(
      (change) => change.callId === callId && normalizePath(change.filePath) === key
    );
  }

  /** One change a command made, before the engine has said what kind it is. */
  private newCallChange(
    filePath: string,
    callId: string,
    toolName: string | undefined
  ): FileChangeInfo {
    return {
      filePath,
      // The engine classifies this path in the call-change answer, not here;
      // until it does, the row claims only that the path changed.
      changeType: "modified",
      addedLines: 0,
      removedLines: 0,
      callId,
      toolName,
      fromCommand: true,
    };
  }

  /** Draw what is known so far about one call's changes: the paths its snapshot
   *  receipt named, under the card for that call. */
  private applyCallChanges(callId: string): void {
    const paths = this.shellCallPaths.get(callId);
    if (!paths || paths.length === 0) return;
    const found = this.findToolCallRow(callId);
    const toolName = found ? found.msg.toolCalls![found.idx].name : undefined;
    const turnIndex = this.changeTurnIndexOf(this.shellCallRefs.get(callId)?.turnId);
    const changes: FileChangeInfo[] = [];
    for (const filePath of paths) {
      let record = this.findCallChange(callId, filePath);
      if (!record) {
        record = this.newCallChange(filePath, callId, toolName);
        this.appendFileChange(record, turnIndex);
      }
      changes.push(record);
    }
    // Two events reach this for one call — its `post-tool` receipt and its
    // `item.completed` — and the second would re-send the whole session's
    // change list to the panel for records that are already drawn. Skipped
    // only here: what the engine answers later rewrites these same records in
    // place, and that must always be drawn (`applyCapturedCallChanges` must
    // not be guarded this way, or the diff would never reach the card).
    const drawn = found ? found.msg.toolCalls![found.idx].fileChanges : undefined;
    if (
      drawn !== undefined &&
      drawn.length === changes.length &&
      drawn.every((change, index) => change === changes[index])
    ) {
      return;
    }
    // A transcript rebuilt without a row for this call still gets the change
    // in the panel: the row is where a card is drawn, not what makes the
    // change real.
    if (found) this.publishCallChanges(found, changes);
    else this.refreshChangesPanel();
  }

  /** Push one call's changes to its card. The card is redrawn from the whole
   *  list every time, so the first paint's paths cannot survive under the
   *  engine's answer as stale rows. */
  private publishCallChanges(found: { msg: ChatMessage; idx: number }, changes: FileChangeInfo[]): void {
    found.msg.toolCalls![found.idx].fileChanges = changes;
    this.postMessage({
      type: "callChangesDetected",
      messageId: found.msg.id,
      toolCallIdx: found.idx,
      fileChanges: changes.map((change) => this.changeForWebview(change)),
    });
    this.refreshChangesPanel();
  }

  /** Ask the engine what one call changed, and replace the path-only first
   *  paint with the answer. One request per call; a runtime that predates the
   *  route keeps the first paint, and its absence is never an error the user
   *  sees. */
  private enrichCallChanges(callId: string): void {
    if (!this.apiCapabilities.callChanges) return;
    if (this.shellCallsEnriched.has(callId) || this.shellCallsInFlight.has(callId)) return;
    const ref = this.shellCallRefs.get(callId);
    const threadId = ref?.threadId ?? this.currentThread?.id ?? null;
    const turnId = ref?.turnId ?? null;
    if (!threadId || !turnId) return;
    // Marked as in flight here rather than at the request: the second receipt
    // for a call must not queue a second read while the first is still waiting
    // its turn.
    this.shellCallsInFlight.add(callId);
    this.shellCallQueue.push(callId);
    this.pumpShellCallQueue();
  }

  /** Start as many queued reads as the concurrency limit allows.
   *
   *  One at a time would leave seconds of latency on a long rebuild for no
   *  gain; unbounded is what produced the burst this queue exists to smooth. */
  private pumpShellCallQueue(): void {
    while (
      this.shellCallsActive < ChatProvider.CALL_CHANGE_CONCURRENCY &&
      this.shellCallQueue.length > 0
    ) {
      const callId = this.shellCallQueue.shift()!;
      this.shellCallsActive += 1;
      void this.readCallChanges(callId).finally(() => {
        this.shellCallsActive -= 1;
        this.pumpShellCallQueue();
      });
    }
  }

  private async readCallChanges(callId: string): Promise<void> {
    const generation = this.changeGeneration;
    const ref = this.shellCallRefs.get(callId);
    const threadId = ref?.threadId ?? this.currentThread?.id ?? null;
    const turnId = ref?.turnId ?? null;
    if (!threadId || !turnId) {
      this.shellCallsInFlight.delete(callId);
      return;
    }
    try {
      const answer = await this.api.getCallChanges(threadId, turnId, callId);
      this.shellCallsInFlight.delete(callId);
      if (generation !== this.changeGeneration) {
        // The transcript was replaced while this was in flight. Nothing is
        // remembered about the answer either: the call belongs to a
        // conversation this view has left, and its ids mean nothing here.
        return;
      }
      // Answered, whatever the answer: `unavailable` is a fact about the
      // span, so asking again would only repeat it.
      this.shellCallsEnriched.add(callId);
      if (answer.state !== "captured") return;
      this.applyCapturedCallChanges(callId, answer);
    } catch (err) {
      this.shellCallsInFlight.delete(callId);
      // A read that failed is left un-remembered, so the next receipt for the
      // call can ask again. It is not the reader's news: the first paint is
      // already on screen and this was the enrichment of it.
      this.debugLog(`getCallChanges(${callId}) failed: ${getErrorMessage(err)}`);
    }
  }

  /** Replace a call's path-only records with the engine's, which carry the
   *  change kind, the line counts and the patch for the same span. */
  private applyCapturedCallChanges(callId: string, answer: CallChangesResponse): void {
    const found = this.findToolCallRow(callId);
    const tc = found ? found.msg.toolCalls![found.idx] : undefined;
    const toolName = answer.tool_name ?? tc?.name;
    const turnIndex = this.changeTurnIndexOf(this.shellCallRefs.get(callId)?.turnId);
    const reported = new Set(answer.files.map((file) => normalizePath(file.path)));
    // A path the receipt named and this span's net difference does not hold is
    // no longer part of the answer, so its row must go with it.
    for (const stale of [...this.turnFileChanges]) {
      if (stale.callId !== callId || !stale.fromCommand) continue;
      if (reported.has(normalizePath(stale.filePath))) continue;
      this.turnFileChanges = this.turnFileChanges.filter((change) => change !== stale);
    }
    const changes: FileChangeInfo[] = [];
    for (const file of answer.files) {
      const record =
        this.findCallChange(callId, file.path) ?? this.newCallChange(file.path, callId, toolName);
      record.changeType =
        file.change === "created" ? "created" : file.change === "deleted" ? "deleted" : "modified";
      record.addedLines = file.added ?? 0;
      record.removedLines = file.removed ?? 0;
      record.diff = file.diff ?? undefined;
      record.toolName = toolName;
      // The revision the span itself left, so a revert is checked against the
      // bytes this change produced rather than against whatever the file holds
      // when the button is pressed. Never re-read from disk: the reviewed
      // revision is the engine's, and re-hashing would answer a different
      // question than the one the engine asks.
      if (file.revision) record.expectedHash = `sha256:${file.revision}`;
      else if (file.change === "deleted") record.expectedHash = "absent";
      if (!this.turnFileChanges.includes(record)) this.appendFileChange(record, turnIndex);
      changes.push(record);
    }
    this.reindexFileChanges();
    if (found) this.publishCallChanges(found, changes);
    else this.refreshChangesPanel();
  }

  /** One change, shaped the way the webview's renderer reads it. Both the
   *  Changes panel and a tool call's cards are fed from this, so the two can
   *  never disagree about what a record says. */
  private changeForWebview(fc: FileChangeInfo) {
    return {
      filePath: fc.filePath,
      changeType: fc.changeType,
      addedLines: fc.addedLines,
      removedLines: fc.removedLines,
      diff: fc.diff,
      changeIndex: fc.changeIndex,
      callId: fc.callId,
      toolName: fc.toolName,
      fromCommand: fc.fromCommand,
      turnIndex: fc.turnIndex,
    };
  }

  /** Drop every recorded change and every group. For a rebuild of the whole
   *  panel (a thread load, a fork) — never for a turn boundary, which keeps the
   *  session's earlier turns and opens a group instead (`beginChangeTurn`). */
  private resetChangeGroups(): void {
    this.turnFileChanges = [];
    this.changeTurns = [];
    this.currentChangeTurn = 0;
    // Call identities belong to the thread that was on screen: another
    // thread's cards are not in this transcript, and a stale id would attach
    // it to whatever call happens to carry the same one.
    this.shellCallRefs.clear();
    this.shellCallPaths.clear();
    this.shellCallsEnriched.clear();
    // The queued ids are dropped from both collections: the calls they name
    // belonged to the conversation being replaced, and leaving them marked as
    // in flight would make this transcript's calls with the same ids look
    // already answered.
    for (const queued of this.shellCallQueue) this.shellCallsInFlight.delete(queued);
    this.shellCallQueue = [];
    this.shellCallsInFlight.clear();
    // Reads already in flight were started for the records just dropped; the
    // generation is what tells them, when they answer, that their conversation
    // is gone. `shellCallsActive` is left alone on purpose: those reads still
    // hold their slots until they return, and decrementing for them twice
    // would let the next conversation start more than the limit.
    this.changeGeneration += 1;
  }

  /**
   * Take back the change group a refused send opened.
   *
   * `sendMessage` opens the group before it asks the runtime for a turn, so a
   * send the runtime refuses (a turn is already running) would otherwise leave
   * a group labelled with text the user retracted, sitting above the running
   * turn's changes. An untouched group is dropped outright; one the running
   * turn has already put changes into keeps its place in the turn order and
   * only loses the label, because a wrong label misattributes the changes and
   * a missing one merely says less.
   */
  private retractRefusedChangeTurn(): void {
    const last = this.changeTurns[this.changeTurns.length - 1];
    if (!last || last.index !== this.currentChangeTurn) return;
    if (this.turnFileChanges.some((fc) => fc.turnIndex === last.index)) {
      last.label = "";
      return;
    }
    this.changeTurns.pop();
    this.currentChangeTurn = last.index - 1;
  }

  /**
   * Append one change record to a turn's group. Records share their object with
   * the tool call card that produced them, so the panel and the card always
   * agree on the change's identity, index and reviewed digest.
   *
   * `turnIndex` names the group for callers that rebuild a session's history in
   * one pass (the tool call recorded which turn it belonged to); omit it for a
   * change arriving live, which belongs to the turn currently open.
   */
  private appendFileChange(change: FileChangeInfo, turnIndex?: number): void {
    if (this.turnFileChanges.includes(change)) return;
    const requested = turnIndex !== undefined && turnIndex > 0 ? turnIndex : this.currentChangeTurn;
    if (requested === 0) {
      // No turn open would mean no group to render under. Open one rather than
      // drop the record: an unlabelled group is still a better answer than a
      // change the panel cannot show.
      this.beginChangeTurn();
      change.turnIndex = this.currentChangeTurn;
    } else {
      // A group the caller named but never opened (a replay whose user message
      // was filtered out) is created here so its changes have somewhere to go.
      if (!this.changeTurns.some((turn) => turn.index === requested)) {
        this.changeTurns.push({ index: requested, label: "" });
        this.changeTurns.sort((a, b) => a.index - b.index);
      }
      change.turnIndex = requested;
      if (requested > this.currentChangeTurn) this.currentChangeTurn = requested;
    }
    this.turnFileChanges.push(change);
    this.reindexFileChanges();
  }

  /**
   * Number each change within its own file's history, counting only changes
   * that carry a diff. `changeIndex` is what a card's Diff action sends back:
   * reconstructing a change's before/after content means walking the file's
   * *later* changes back from what is on disk, so the index has to describe
   * the change, not the file.
   */
  private reindexFileChanges(): void {
    const nextIndexByPath = new Map<string, number>();
    for (const change of this.turnFileChanges) {
      if (!change.diff) {
        change.changeIndex = undefined;
        continue;
      }
      const key = normalizePath(change.filePath);
      const index = nextIndexByPath.get(key) ?? 0;
      change.changeIndex = index;
      nextIndexByPath.set(key, index + 1);
    }
  }

  /** The diffs of one file's changes, in the order `changeIndex` counts them. */
  private diffsForPath(filePath: string): string[] {
    const key = normalizePath(filePath);
    return this.turnFileChanges
      .filter((change) => normalizePath(change.filePath) === key && change.diff)
      .map((change) => change.diff!);
  }

  /**
   * Fills the diffs a replayed session cannot produce from its own document
   * with the engine's own receipts for the calls that made them.
   *
   * A saved session keeps no per-call diff — the runtime stores those on turn
   * items — so the Changes panel reconstructs them from the recorded edit
   * inputs against the file on disk (`backfillSessionFileDiffs`), which fails
   * as soon as the file has moved on. The engine's receipts are authoritative
   * and are exactly what the thread view draws, so a session the engine still
   * holds as a thread is filled from them first, and the reconstruction covers
   * only what they leave out. A session the engine cannot answer for (another
   * workspace, a pruned conversation, a document the TUI wrote) keeps the
   * reconstruction as its only source.
   *
   * Only changes that already have a row are filled: the panel's list and its
   * turn grouping are the session's own, and reading the thread's call spans
   * into them would add rows the transcript does not account for.
   *
   * A row is paired with its receipt by what the call *was* — its path and the
   * replacements it recorded — not by an id: a replayed transcript is built
   * from message blocks, which carry no call id, and the two documents are
   * written by different halves of the runtime. Matching on the call's own
   * content is the pairing both sides can always produce.
   */
  private async fillSessionDiffsFromEngine(
    sessionId: string,
    toolCalls: ToolCallInfo[]
  ): Promise<void> {
    // A change is identified by the call that made it: the file, and the exact
    // replacements it recorded. Field order is fixed here rather than inherited
    // from either document, so the same edit keys the same on both sides — and
    // the path is resolved first, because a file tool records the path the model
    // asked for while the engine records the one it resolved.
    const keyFor = (input: Record<string, unknown> | undefined, filePath: string): string | undefined => {
      const edits = extractRecordedEdits(input);
      if (edits.length === 0) return undefined;
      const absPath = resolveRecordedFilePath(
        filePath,
        this.recordedPathRoots(),
        defaultTasksDir()
      );
      const body = edits.map((edit) => `${edit.oldText}\u0000${edit.newText}`).join("\u0001");
      return `${normalizePath(absPath)}\u0002${body}`;
    };

    const pending = new Map<string, FileChangeInfo[]>();
    for (const call of toolCalls) {
      const change = call.fileChange;
      if (!change || change.diff) continue;
      const key = keyFor(call.input, change.filePath);
      if (!key) continue;
      const list = pending.get(key) ?? [];
      list.push(change);
      pending.set(key, list);
    }
    if (pending.size === 0) return;

    let detail: ThreadDetailResponse;
    try {
      detail = await this.api.getThreadDetail(sessionId);
    } catch {
      return;
    }

    for (const item of detail.items ?? []) {
      const metadata = item.metadata as Record<string, unknown> | null | undefined;
      // Where the runtime put the call's arguments: a merged item keeps them in
      // `metadata.tool_input`, an older seed-path item in `detail`.
      const rawInput = typeof metadata?.tool_input === "string"
        ? metadata.tool_input
        : typeof metadata?.tool_name === "string"
          ? item.detail
          : undefined;
      if (typeof rawInput !== "string") continue;
      let input: Record<string, unknown> | undefined;
      try {
        const parsed = JSON.parse(rawInput);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          input = parsed as Record<string, unknown>;
        }
      } catch {
        continue;
      }
      if (!input) continue;

      try {
        const signal = detectFileChange({
          toolName: typeof metadata?.tool_name === "string" ? metadata.tool_name : "",
          input,
          output: item.detail || "",
          metadata,
        });
        if (!signal?.diff) continue;
        const key = keyFor(input, signal.filePath);
        const records = key ? pending.get(key) : undefined;
        if (!records || records.length === 0) continue;

        // A retry records the same replacements twice: the receipts are read in
        // order, so the nth one answers the nth row still waiting for it.
        const change = records.shift()!;
        change.diff = signal.diff;
        // The counts travel with the patch they describe, so a row's numbers and
        // the diff it opens are read from one source — the engine's, which is
        // also the thread view's.
        const stats = parseDiffStats(signal.diff);
        change.addedLines = stats.added;
        change.removedLines = stats.removed;
      } catch {
        // One item this client cannot read is a change left without a patch,
        // not a session that fails to open: the reconstruction and the panel
        // both stand without it.
        continue;
      }
    }
    this.reindexFileChanges();
  }

  /** Push the recorded changes to the webview Changes panel.
   *
   *  One entry per change, not per file: the panel's Diff action reconstructs
   *  the change at `changeIndex` within its file's history, and its Revert
   *  action names the exact tool call (`callId`) whose restore point it wants.
   *
   *  The list spans the whole session, so it is published with the group each
   *  change belongs to (`turns`), and the panel draws one section per turn.
   *  Groups left with no changes — a turn that touched nothing, or one whose
   *  only change was just reverted — are dropped here, where the record list is
   *  authoritative, rather than in the renderer. */
  private refreshChangesPanel(): void {
    if (this.changesPanelBatchDepth > 0) {
      // Inside a rebuild: `changesState` is the whole session, so each publish
      // supersedes the one before it and only the last is worth delivering.
      // Rebuilding a conversation asks for hundreds of them — every command's
      // call-change answer rewrites one row — and each answers with the same
      // growing list serialised across the panel boundary. They are sent once,
      // when the rebuild is done with them; nothing outside a rebuild is
      // delayed, so a single change still reaches the panel immediately.
      this.changesPanelFlushPending = true;
      return;
    }
    this.postChangesState();
  }

  /** Suppress the panel's per-change publish until the matching end. */
  private beginChangesPanelBatch(): void {
    this.changesPanelBatchDepth += 1;
  }

  private endChangesPanelBatch(): void {
    if (this.changesPanelBatchDepth > 0) this.changesPanelBatchDepth -= 1;
    if (this.changesPanelBatchDepth > 0) return;
    if (!this.changesPanelFlushPending) return;
    this.changesPanelFlushPending = false;
    this.postChangesState();
  }

  /** The panel's payload, built and sent now. */
  private postChangesState(): void {
    const populated = new Set(this.turnFileChanges.map((fc) => fc.turnIndex));
    this.postMessage({
      type: "changesState",
      // A turn that ran shell commands is listed even with no change records:
      // the panel's own note about the commands it ran is the only thing it
      // has to report for such a turn, and dropping the group would hide it.
      turns: this.changeTurns.filter(
        (turn) => populated.has(turn.index) || (turn.shellCommands ?? 0) > 0
      ),
      changes: this.turnFileChanges.map((fc) => this.changeForWebview(fc)),
    });
  }

  private getWebviewCapabilities(): {
    saveSession: boolean;
    undoLastTurn: boolean;
    retryLastTurn: boolean;
    revertFileChange: boolean;
    turnSteer: boolean;
    forkFromTurn: boolean;
    skillLifecycle: boolean;
    skillDetail: boolean;
    mcpServerManagement: boolean;
  } {
    return {
      saveSession: this.apiCapabilities.saveSession,
      undoLastTurn: this.apiCapabilities.threadPatchUndo,
      retryLastTurn: this.apiCapabilities.threadRetry,
      // Per-file restore needs the engine's file-scoped `file-revert` route.
      // Without it the panel keeps the button disabled with an explanation:
      // the only other restore surface is the whole-workspace snapshot
      // restore, which would silently roll back unrelated files.
      revertFileChange: this.apiCapabilities.threadFileRevert,
      turnSteer: this.apiCapabilities.turnSteer,
      // Branching from a chosen turn needs the engine's `fork-at-turn` route.
      // Without it the transcript grows no per-turn branch action: the older
      // engines fork only the last turn, so a button that promised "continue
      // from here" would cut at the wrong turn and still answer success.
      forkFromTurn: this.apiCapabilities.threadForkAtTurn,
      // Install/update/remove/trust/audit need the engine's skill-lifecycle
      // family; activation additionally needs the detail route that hands
      // back the SKILL.md body. Each gates its own controls, so an engine
      // that lists skills but cannot activate one still gets a useful panel.
      skillLifecycle: this.apiCapabilities.skillLifecycle,
      skillDetail: this.apiCapabilities.skillDetail,
      // The whole MCP management family rides one flag: the panel's listing,
      // its mutations and the reviewed-import routes all come from the same
      // engine generation, so an engine that has any of them has all of them.
      mcpServerManagement: this.apiCapabilities.mcpServerManagement,
      // Memory is deliberately not announced here. Its capability flag cannot
      // say whether the store is *enabled* (that is a config answer the engine
      // gives at read time, 503), and the panel already learns more from a
      // failed read than from a boolean: it tells "this engine has no memory
      // routes" apart from "memory is turned off" and from a real failure.
    };
  }

  private postApiCapabilities(): void {
    this.postMessage({
      type: "apiCapabilities",
      capabilities: this.getWebviewCapabilities(),
    });
  }

  private async refreshApiCapabilities(): Promise<void> {
    try {
      this.apiCapabilities = await this.api.probeRuntimeCapabilities();
      // The probe result is otherwise invisible: a capability can be silently
      // false on an engine that supports the feature, and every gated control
      // just renders disabled with no reason. Log the raw set so a "button is
      // greyed out" report can be answered from this file instead of guesswork.
      this.debugLog(`apiCapabilities: ${JSON.stringify(this.apiCapabilities)}`);
    } catch (err) {
      // Never swallow the cause: an all-false set here is indistinguishable
      // from "the engine is old", and that misdiagnosis is expensive.
      this.debugLog(`probeRuntimeCapabilities failed: ${getErrorMessage(err)}`);
      this.apiCapabilities = {
        saveSession: false,
        threadUndo: false,
        threadPatchUndo: false,
        threadRetry: false,
        turnSteer: false,
        snapshotList: false,
        snapshotRestore: false,
        threadUsage: false,
        threadContext: false,
        threadFileRevert: false,
        threadForkAtTurn: false,
        callChanges: false,
        skillLifecycle: false,
        skillDetail: false,
        mcpServerManagement: false,
        memory: false,
      };
    }
    this.postApiCapabilities();
  }

  private async refreshRuntimeVersion(): Promise<void> {
    try {
      const info = await this.api.getRuntimeInfo();
      this.runtimeVersion = info.version || null;
    } catch {
      this.runtimeVersion = null;
    }
  }

  /**
   * Fetch the provider list from `GET /v1/providers` and push it to the
   * webview. Called on init and after a provider switch so the picker stays
   * in sync with the backend.
   *
   * Failures are logged but not surfaced to the user — the picker falls
   * back to the hard-coded deepseek-only list baked into the HTML.
   */
  private async refreshProviders(): Promise<void> {
    try {
      const resp = await this.api.listProviders();
      this.providersCache = resp.providers;
      this.currentProvider = resp.current;
      this.currentProviderId = resp.current_provider_id || null;
      this.postProviders(true);
    } catch (err) {
      this.debugLog(`refreshProviders failed: ${getErrorMessage(err)}`);
    }
  }

  /** The last route answer published. `postCurrentSettings()` runs on every
   *  chip-affecting action (an approval, a mode change, a thread switch), and
   *  every publish makes the webview re-request the route's model list, so a
   *  republish that says nothing new is skipped. `force` is for the one caller
   *  whose payload really changed: the catalog refresh itself. */
  private publishedRouteKey: string | null = null;

  /** Push the cached provider list + active provider to the webview. */
  private postProviders(force = false): void {
    if (!this.providersCache) return;
    const view = this.viewRoute();
    const routeKey = [
      this.currentProvider || "",
      this.currentProviderId || "",
      view?.provider || "",
      view?.providerId || "",
    ].join("|");
    if (!force && routeKey === this.publishedRouteKey) return;
    this.publishedRouteKey = routeKey;
    this.postMessage({
      type: "providersUpdated",
      providers: this.providersCache,
      current: this.currentProvider || "",
      currentProviderId: this.currentProviderId || "",
      // The route whatever is on screen will actually run on, which is not the
      // runtime's active route once the picker has moved: a conversation keeps
      // the provider it was created on (runtime_threads.rs::
      // provider_identity_for_thread reads the thread's saved route) until the
      // user agrees to move it (ChatProvider.moveConversationOntoRoute), and a
      // saved session that is only being viewed already knows the route its
      // resume will use. The webview reads its chip and its model list from
      // this, so neither can describe a route the next message will not use.
      viewProvider: view?.provider || "",
      viewProviderId: view?.providerId || "",
      viewModel: this.getCurrentModel(),
    });
  }

  /**
   * Handle `switchProvider` webview message: delegate to the TUI's
   * `POST /v1/providers/{id}/switch` endpoint, which atomically persists
   * `provider` (+ optional `model`), reloads config, and returns the
   * backend-resolved active model.
   *
   * This mirrors the TUI's `/provider` command flow exactly: the backend
   * decides whether to persist `model` based on whether the caller passed
   * one. Previously the GUI emulated this with separate
   * `setConfig({key:"provider"})` + `setConfig({key:"model"})` + `reloadConfig`
   * calls, which clobbered the user's per-provider `model` config with the
   * catalog default when the picker was clicked without an explicit model.
   *
   * The resolved `model` in the response is what the runtime will actually
   * use for new turns — display THAT, not the cached
   * `ProviderEntry.default_model`, so the UI matches reality when the user
   * has `[providers.<id>].model` configured.
   *
   * `modelProviderId` carries the exact configured route when the picker
   * selected a user-defined `[providers.<name>]` entry: those share the
   * generic `custom` id, so the pair is what names one route.
   *
   * With a conversation open, the click means that conversation, not the
   * runtime default: the chip and the model list already describe the route
   * the open conversation runs on, and a route the user is looking at is the
   * one they are switching. Moving it is the one action here that spends
   * something switching back cannot restore — the prefix the old provider has
   * cached of this conversation — so it is put to the user inside the panel
   * first (`routeMovePrompt`), and nothing at all is written until it is
   * answered. Only with no conversation open does the click go straight to the
   * runtime default, which is what the picker means there.
   */
  private async handleSwitchProvider(
    providerId: string,
    model?: string,
    modelProviderId?: string
  ): Promise<void> {
    const trimmed = providerId.trim();
    if (!trimmed) {
      this.postMessage({ type: "error", message: "Empty provider id" });
      return;
    }
    const exactRoute = modelProviderId?.trim() || undefined;

    // With a conversation open, the picker means that conversation: the chip
    // already reads the conversation's route rather than the picker's, so what
    // is on screen is what the user is switching. That move spends the
    // provider's cached prefix of this conversation — the reason the engine
    // pins a thread to a route at all — so it is asked about first, and a no
    // leaves the conversation, the runtime default and the chip exactly as
    // they were.
    const openThread = this.currentThread;
    const conversation = this.threadRouteOf(openThread);
    const conversationKey = providerRouteKey(conversation?.provider, conversation?.providerId);
    const targetKey = providerRouteKey(trimmed, exactRoute);
    if (openThread && conversationKey && targetKey && conversationKey !== targetKey) {
      // Read the catalog before naming the route's model to the user: the
      // model the move will land on is the route's own, and asking the runtime
      // for it is a read — the question must not be a switch in disguise.
      await this.refreshProviders();
      const targetModel = model?.trim() || this.getModelForRoute(trimmed, exactRoute);
      const agreed = await this.askPanel({
        kind: "route",
        provider: trimmed,
        providerId: exactRoute || "",
        from: conversation?.provider || "",
        fromProviderId: conversation?.providerId || "",
        model: targetModel,
      });
      if (!agreed) return;
      const moved = await this.moveConversationOntoRoute({
        provider: trimmed,
        providerId: exactRoute,
        key: targetKey,
        model: targetModel,
        from: conversationKey,
      });
      if (!moved) return;
      // The runtime default follows the conversation, or the picker would name
      // a route the next new conversation does not start on. Quiet, because
      // the move has already said what happened.
      await this.applyProviderSwitch(trimmed, undefined, exactRoute, { announce: false });
      return;
    }

    await this.applyProviderSwitch(trimmed, model, modelProviderId);
  }

  /** The question the panel has on screen, and the conversation it was asked
   *  about. Only one is ever up — the dialog is modal — and an answer settles
   *  it. Asking writes nothing, so a no (or an answer about a conversation that
   *  is no longer open) is simply "do nothing". */
  private pendingPanelConfirm: {
    resolve: (accept: boolean) => void;
    threadId: string;
  } | null = null;

  /** Put a question to the panel and resolve with the answer.
   *
   *  The question is pinned to the conversation that was open when it was
   *  asked: the dialog is modal, but the conversation under it can still be
   *  replaced (a new thread, a rail switch) before the answer arrives, and an
   *  answer about one conversation must not move another. A second question
   *  settles the first as a no rather than leaving its caller waiting — at that
   *  point neither has written anything, which is why a no is safe. */
  private askPanel(question: Record<string, unknown>): Promise<boolean> {
    const previous = this.pendingPanelConfirm;
    const threadId = this.currentThread?.id || "";
    const answered = new Promise<boolean>((resolve) => {
      this.pendingPanelConfirm = { resolve, threadId };
    });
    if (previous) previous.resolve(false);
    this.postMessage({ type: "routeMovePrompt", ...question });
    return answered;
  }

  /** The panel's answer to whatever it was asked. */
  private handlePanelAnswer(accept: boolean): void {
    const pending = this.pendingPanelConfirm;
    this.pendingPanelConfirm = null;
    if (!pending) return;
    pending.resolve(!!accept && this.currentThread?.id === pending.threadId);
  }

  /** Settle an open question as a no, for the cases where no answer can arrive:
   *  the webview reloaded, or the panel was closed. The caller that asked
   *  resumes — and does nothing, which is what a no means here. */
  private settlePendingPanelQuestion(): void {
    const pending = this.pendingPanelConfirm;
    this.pendingPanelConfirm = null;
    if (pending) pending.resolve(false);
  }

  /** Ask before an open conversation's model is switched.
   *
   *  A provider caches each model's prefix separately, so switching models
   *  mid-conversation is the same kind of spend as moving the conversation to
   *  another route: the next message is re-sent whole. `/model` — the model
   *  dropdown and the typed command both — goes through
   *  `SlashCommandContext`, which is this object, so the question lives here
   *  with the dialog. Answers true when the user agreed. */
  public async confirmModelSwitch(from: string, to: string): Promise<boolean> {
    const route = this.viewRoute();
    return this.askPanel({
      kind: "model",
      provider: route?.provider || "",
      providerId: route?.providerId || "",
      fromModel: from,
      model: to,
    });
  }

  /** Switch the runtime's active route — what new conversations start on —
   *  optionally overriding its model. The GUI's counterpart of the TUI's
   *  `/provider`: `POST /v1/providers/{id}/switch` persists the pair, reloads
   *  config, syncs the loaded engines, and answers with the model that actually
   *  resolves for the route. That answer is what the chip shows. */
  private async applyProviderSwitch(
    providerId: string,
    model?: string,
    modelProviderId?: string,
    opts: { announce?: boolean } = {}
  ): Promise<void> {
    const trimmed = providerId.trim();
    if (!trimmed) return;
    const exactRoute = modelProviderId?.trim() || undefined;
    try {
      // Single backend call: persists provider (+ model only when given),
      // reloads config, syncs to engines, and returns the resolved model.
      const effectiveModel = model?.trim() || undefined;
      const resp = await this.api.switchProvider(trimmed, effectiveModel, exactRoute);
      const resolvedModel = resp.model;

      // Remember the model the backend resolved for the route that is now
      // active, so the next thread created under it starts from the model the
      // user is looking at. This write lands in `modelByProvider` under this
      // route's key, never in the single global `defaultModel`: one global
      // value is what paired `deepseek-flash` with the Zhipu route when the
      // picker was switched here without naming a model.
      await this.refreshProviders();
      // Keyed by the route that was *asked for*: `refreshProviders` swallows a
      // failed catalog read, and a memory written under a stale active route
      // would pin this route's model onto another one.
      await this.rememberModelForRoute(resolvedModel, resp.provider || trimmed, exactRoute);

      await this.handleRequestProviderModels(trimmed, resolvedModel, exactRoute);
      this.postMessage({
        type: "settingsUpdated",
        model: resolvedModel,
        mode: this.getCurrentMode(),
        posture: this.getEffectivePosture(),
        reasoningEffort: this.getCurrentReasoningEffort(),
        provider: resp.provider || trimmed,
        providerId: this.currentProviderId || undefined,
      });
      if (opts.announce !== false) {
        this.postMessage({
          type: "info",
          message: resp.message ||
            `Provider switched to ${resp.provider || trimmed} (model: ${resolvedModel}).`,
        });
      }
    } catch (err) {
      this.postMessage({
        type: "error",
        message: `Failed to switch provider: ${getErrorMessage(err)}`,
      });
    }
  }

  /** Move the open conversation onto the route the user agreed to in the
   *  panel's question. Answers whether it moved: the caller that asked the
   *  question moves the runtime default only after it did.
   *
   *  The route pair is written first and the model second, deliberately. An
   *  engine older than the route on a thread refuses the first patch
   *  (`At least one thread field is required`) instead of accepting the whole
   *  thing and quietly changing only the model — which would leave a thread on
   *  the old route holding another route's model id, the pair a provider
   *  answers `400 模型不存在` for. So the second write only happens once the
   *  first one is confirmed by reading the route back off the record the engine
   *  returned: a 200 is not evidence, the record is.
   *
   *  What the move cannot preserve is the provider's prompt cache for this
   *  conversation; that is the cost the user was asked about. */
  private async moveConversationOntoRoute(target: {
    provider?: string | null;
    providerId?: string | null;
    key: string;
    model?: string;
    from: string;
  }): Promise<boolean> {
    const thread = this.currentThread;
    if (!thread || !target.key) return false;
    try {
      const moved = await this.api.updateThread(thread.id, {
        model_provider: target.provider || undefined,
        model_provider_id: target.providerId || undefined,
      });
      const landed = providerRouteKey(moved?.model_provider, moved?.model_provider_id);
      if (landed !== target.key) {
        this.postMessage({
          type: "error",
          message:
            `This conversation was not moved: the engine did not report ${target.key} back. ` +
            `Its next message still goes to ${target.from}, and nothing else was changed. ` +
            `Update the CodeWhale engine to switch routes mid-conversation.`,
        });
        return false;
      }
      // The thread takes the target route's own model, which is the value the
      // switch would resolve — so this second write is usually a no-op and is
      // skipped. It is not skipped when the two disagree (a model named for
      // the route, an explicit pick), because then the chip and the thread
      // would name different models. `auto` is the engine's own choice and is
      // left alone.
      const model = target.model?.trim();
      const movedModel = moved.model?.trim();
      const updated =
        model && movedModel && movedModel !== model && movedModel.toLowerCase() !== "auto"
          ? await this.api.updateThread(thread.id, { model })
          : moved;
      // `thread` is the record this ran against; `this.currentThread` may have
      // been replaced while the writes were in flight (a switch, a new thread),
      // and merging onto the wrong one would graft this route onto it.
      if (this.currentThread !== thread) return true;
      this.currentThread = mergeThreadRecord(thread, updated, {
        model_provider: moved.model_provider,
        model_provider_id: moved.model_provider_id,
      });
      // The picker and the conversation are the same route now, so the chip
      // drops the "· this conversation" marker and names the route the next
      // message really uses.
      this.postProviders();
      this.postMessage({
        type: "info",
        message:
          `This conversation now runs on ${target.key} (model: ${this.currentThread.model}). ` +
          `The history is kept; ${target.from}'s cache for it is not.`,
      });
      return true;
    } catch (err) {
      this.postMessage({
        type: "error",
        message: formatError(`Failed to move this conversation to ${target.key}`, err),
      });
      return false;
    }
  }

  /**
   * Handle `requestProviderModels` webview message: fetch the model catalog
   * for a provider and push it to the webview so the model dropdown can be
   * re-rendered. Used when the user picks a different provider.
   */
  private async handleRequestProviderModels(
    providerId: string,
    currentModel?: string,
    modelProviderId?: string
  ): Promise<void> {
    const trimmed = providerId.trim();
    if (!trimmed) return;
    // The list belongs to the route the *view* is bound to, not to the route
    // the caller named: once the picker has moved on, a conversation keeps
    // running on the provider it was created with, and offering the picker's
    // models is how `deepseek-flash` was chosen for a thread pinned to the
    // Zhipu route. The answer is labelled with the route it describes, so the
    // webview's own guard — chip route vs answer route — still matches.
    const bound = this.viewRoute();
    const targetProvider = bound?.provider || trimmed;
    const targetExact = bound ? bound.providerId : modelProviderId?.trim() || undefined;
    try {
      const resp = await this.api.listProviderModels(targetProvider, targetExact);
      // Determine whether this provider has a built-in catalog so the
      // webview can show a free-text hint when models is empty. The exact
      // route decides which entry owns the answer: two named routes share the
      // generic id.
      const info = this.findProviderEntry(targetProvider, targetExact);
      // The answer names the route it describes, and the webview drops an
      // answer whose route is not the one on screen. That id comes from the
      // catalog rather than from the caller: the provider catalog reports an
      // exact id for built-in providers too, so echoing only what the caller
      // passed would make every answer for a built-in provider look stale.
      const answeredRoute = info?.model_provider_id ?? targetExact ?? "";
      // Kept for `modelFitsViewRoute`: the route's own catalog is the one
      // answer that can say an id is *not* foreign to it, and `/model` has to
      // decide before it writes anything — no wire call fits there.
      this.routeModelCatalogs.set(
        providerRouteKey(targetProvider, targetExact),
        resp.models.map(m => m.id)
      );
      // The model of whatever is on screen wins over the caller's suggestion:
      // the chip and the list have to describe the same conversation the route
      // does. A viewed session has no thread to read, so its saved model is
      // the answer — falling through to the route's default here would repaint
      // the chip with a model the session never used.
      const effectiveCurrentModel = this.currentThread?.model?.trim()
        || (this.viewingSessionId ? this.viewingSessionModel?.trim() : undefined)
        || currentModel?.trim()
        || info?.default_model
        || undefined;
      this.postMessage({
        type: "providerModels",
        provider: targetProvider,
        providerId: answeredRoute,
        models: resp.models.map(m => m.id),
        currentModel: effectiveCurrentModel,
        hasCatalog: info ? info.has_model_catalog : (resp.models.length > 0),
      });
    } catch (err) {
      this.postMessage({
        type: "error",
        message: `Failed to list models for provider ${targetProvider}: ${getErrorMessage(err)}`,
      });
    }
  }

  /** Public accessor for slash command handlers (`/provider`, `/models`). */
  public getProvidersCache(): ProviderEntry[] | null {
    return this.providersCache;
  }

  /** Public accessor for the active provider id. */
  public getCurrentProvider(): string | null {
    return this.currentProvider;
  }

  /** Public accessor for the active route's exact configured id, when it has
   *  one. A user-defined `[providers.<name>]` route is named by this, not by
   *  its generic `custom` kind. */
  public getCurrentProviderId(): string | null {
    return this.currentProviderId;
  }

  /** The catalog entry for one route. The exact id is the tiebreaker: two
   *  named custom routes share the generic id, so matching on the id alone
   *  would answer with whichever one happens to be listed first. */
  private findProviderEntry(
    providerId: string,
    modelProviderId?: string
  ): ProviderEntry | undefined {
    const exact = modelProviderId?.trim();
    const candidates = this.providersCache?.filter(p => p.id === providerId) ?? [];
    if (exact) {
      const match = candidates.find(p => (p.model_provider_id || "") === exact);
      if (match) return match;
    }
    return candidates.find(p => !p.model_provider_id) || candidates[0];
  }

  /** The catalog entry for the route the picker is on, when the runtime has
   *  published one. */
  private activeProviderEntry(): ProviderEntry | undefined {
    if (!this.currentProvider) return undefined;
    return this.findProviderEntry(this.currentProvider, this.currentProviderId ?? undefined);
  }

  /** Every route's remembered model, keyed by `model_provider_id || id`.
   *
   *  One global `defaultModel` cannot serve two providers: it holds whatever
   *  route was touched last, so a thread created under a different route was
   *  pinned to that route's provider with another route's model id —
   *  `deepseek-flash` under the Zhipu route is `400 模型不存在`, and the same
   *  pairing failed the DeepSeek Anthropic route's credential check. Each
   *  route remembers its own; `defaultModel` stays as the last-resort
   *  fallback. */
  private providerModelMemory(): Record<string, string> {
    const raw = vscode.workspace
      .getConfiguration("brotherwhale")
      .get<Record<string, unknown>>("modelByProvider", {});
    const memory: Record<string, string> = {};
    if (raw && typeof raw === "object") {
      for (const [key, value] of Object.entries(raw)) {
        if (typeof value === "string" && value.trim()) memory[key] = value.trim();
      }
    }
    return memory;
  }

  /** The model a new thread of this route starts from.
   *
   *  Precedence: what this route last remembered, then the model the runtime's
   *  own catalog publishes for it (the user's `[providers.<id>].model`, which
   *  is provider-correct by construction), then the global `defaultModel` for a
   *  route the catalog cannot describe. A pass-through route publishes no
   *  catalog, so it keeps the fallback rather than a placeholder model id. */
  public getModelForRoute(provider?: string | null, providerId?: string | null): string {
    const key = providerRouteKey(provider, providerId);
    const remembered = key ? this.providerModelMemory()[key] : undefined;
    if (remembered) return remembered;
    const entry = provider ? this.findProviderEntry(provider, providerId ?? undefined) : undefined;
    const catalogModel = entry?.default_model?.trim();
    if (entry?.has_model_catalog && catalogModel) return catalogModel;
    return vscode.workspace
      .getConfiguration("brotherwhale")
      .get<string>("defaultModel", "deepseek-v4-pro");
  }

  /** Remember `model` for a route — the model its new threads start from.
   *
   *  Public because `/model` writes through the same path the provider picker
   *  does (`SlashCommandContext`), so the memory has exactly one author. */
  public async rememberModelForRoute(
    model: string,
    provider?: string | null,
    providerId?: string | null
  ): Promise<void> {
    const trimmed = model?.trim();
    if (!trimmed) return;
    // An explicit route wins outright; with none, the route *on screen* is the
    // one remembered for — the picker's only when nothing is open. Falling back
    // per-field instead would mix the two (`/provider volcengine` names no
    // exact id, and inheriting the previous provider's would write the model
    // onto the route the user just left).
    const explicit = provider !== undefined || providerId !== undefined;
    const route = explicit
      ? { provider: provider ?? undefined, providerId: providerId ?? undefined }
      : this.viewRoute();
    const key = providerRouteKey(route?.provider, route?.providerId);
    if (!key) return;
    const memory = this.providerModelMemory();
    if (memory[key] === trimmed) return;
    memory[key] = trimmed;
    await vscode.workspace
      .getConfiguration("brotherwhale")
      .update("modelByProvider", memory, vscode.ConfigurationTarget.Global);
  }

  /** The provider pair a thread created now must carry.
   *
   *  Only returned when the runtime published an exact id for the active
   *  route: the pair is what names one route, and `model_provider: "custom"`
   *  without it would mean the legacy root-level route instead of the named one
   *  the picker is showing. A runtime that publishes no exact id therefore
   *  keeps the pre-existing behaviour — provider omitted, the runtime's own
   *  active route used — rather than being pointed at the wrong one. */
  private activeRoutePair(): { model_provider?: string; model_provider_id?: string } {
    const active = this.activeProviderEntry();
    const provider = active?.id || this.currentProvider || undefined;
    const providerId = active?.model_provider_id || this.currentProviderId || undefined;
    if (!provider || !providerId) return {};
    return { model_provider: provider, model_provider_id: providerId };
  }

  /** Public accessor for `SlashCommandContext`: a command that creates a
   *  conversation sends the same three fields a chat thread's creation does. */
  public routeForNewConversation(): {
    model: string;
    model_provider?: string;
    model_provider_id?: string;
  } {
    return this.newThreadRoute();
  }

  /** The route a brand-new thread is created on: the picker's active provider
   *  plus the model remembered for it. */
  private newThreadRoute(): {
    model: string;
    model_provider?: string;
    model_provider_id?: string;
  } {
    const pair = this.activeRoutePair();
    return {
      ...pair,
      model: this.getModelForRoute(pair.model_provider, pair.model_provider_id),
    };
  }

  /** The route a thread record already carries, for a thread this client is
   *  rebuilding: its own provider pair and model, never the picker's. */
  private threadRoute(thread: ThreadRecord): {
    model: string;
    model_provider?: string;
    model_provider_id?: string;
  } {
    const provider = thread.model_provider?.trim() || undefined;
    const providerId = thread.model_provider_id?.trim() || undefined;
    const model = thread.model?.trim() || this.getModelForRoute(provider, providerId);
    if (!provider) return { model };
    // A built-in kind stands on its own: the runtime resolves it back to that
    // route and fills the exact id (verified against an engine — `POST
    // /v1/threads` with the kind alone answers 201 and stores both). The
    // literal `custom` kind does not: without an exact id it names the legacy
    // root-level route, which the runtime refuses outright once the live config
    // selects a named one ("legacy session records only the generic `custom`
    // provider kind, but the live config selects 'bigmodel-cn' … will not guess
    // or fall back"). That record keeps the pre-route behaviour — the runtime's
    // own active route — rather than turning a rebuild into a 400.
    if (!providerId && provider.toLowerCase() === "custom") return { model };
    return providerId
      ? { model, model_provider: provider, model_provider_id: providerId }
      : { model, model_provider: provider };
  }

  /** The provider pair a thread record carries, when it has one. */
  private threadRouteOf(
    thread: ThreadRecord | null | undefined
  ): { provider: string; providerId?: string } | null {
    const provider = thread?.model_provider?.trim();
    if (!provider) return null;
    return { provider, providerId: thread?.model_provider_id?.trim() || undefined };
  }

  /** The route this view is bound to: the open conversation's own route when it
   *  has one, then the route of a saved session being *viewed* (its next
   *  message resumes it into a thread on that route), then the picker's active
   *  route.
   *
   *  A conversation runs on the provider it was created on
   *  (`runtime_threads.rs::provider_identity_for_thread` resolves the thread's
   *  persisted route; the picker's `POST /v1/providers/{id}/switch` only moves
   *  the runtime default), so once the picker has moved on these are two
   *  different answers — until the user agrees to move the conversation, which
   *  writes its route (`PATCH /v1/threads/{id}`) and collapses the two into
   *  one. Everything that describes "what will happen when I send" — the
   *  provider chip, the model chip, the model list — has to read this one. */
  private viewRoute(): { provider: string; providerId?: string } | null {
    const thread = this.threadRouteOf(this.currentThread);
    if (thread) return thread;
    if (this.viewingSessionId && this.viewingSessionProvider) {
      return {
        provider: this.viewingSessionProvider,
        providerId: this.viewingSessionProviderId ?? undefined,
      };
    }
    if (!this.currentProvider) return null;
    return { provider: this.currentProvider, providerId: this.currentProviderId ?? undefined };
  }

  /** Whether `model` belongs to a provider route other than the one this view
   *  is bound to.
   *
   *  `/model <id>` can name any id at all, and an id that belongs to another
   *  provider is exactly the pair a provider answers `400 模型不存在` for (the
   *  Zhipu route received `deepseek-flash` this way). The rule is deliberately
   *  narrow — the id must be one another route is *known* to use, as that
   *  route's own catalog default or as the model remembered for it — because
   *  the engine itself accepts a name-shaped id for a route whose catalog does
   *  not list it (`normalize_runtime_config_model` validates the shape, not
   *  membership). Refusing everything outside the route's catalog would make
   *  the GUI stricter than the engine and reject models that work, which is a
   *  worse failure than passing one through to a provider that says no.
   *
   *  Two narrowings keep the rule from rejecting a model this route really
   *  serves. `GET /v1/providers` publishes every built-in kind, unconfigured
   *  ones included, each with its own static default — so a route the user
   *  cannot select is not evidence (an unconfigured Concentrate's
   *  `deepseek-v4-pro` must not veto the id on the DeepSeek route). And a
   *  route's own catalog wins outright: bare DeepSeek ids are shared by design
   *  between the official route and the gateways that front it, so an id this
   *  route's last model answer listed is never foreign, whatever another
   *  route's default happens to be. */
  public modelFitsViewRoute(model: string): {
    ok: boolean;
    route: string;
    /** The other route this id is known to belong to, when it is one. */
    foreign?: string;
  } {
    const trimmed = model?.trim() ?? "";
    const route = this.viewRoute();
    const routeKey = providerRouteKey(route?.provider, route?.providerId);
    if (!trimmed || !route) return { ok: true, route: routeKey };
    // This route's own catalog settles it before any other route is consulted.
    if (this.routeServesModel(routeKey, trimmed)) return { ok: true, route: routeKey };
    const memory = this.providerModelMemory();
    for (const entry of this.providersCache ?? []) {
      const entryKey = providerEntryRouteKey(entry);
      if (!entryKey || entryKey === routeKey) continue;
      // Only a route the picker offers is evidence about a model id: an
      // unconfigured kind publishes its static default too, and that default
      // is not a claim on the id.
      if (!providerRouteSelectable(entry)) continue;
      if (entry.default_model?.trim() === trimmed || memory[entryKey] === trimmed) {
        return { ok: false, route: routeKey, foreign: entryKey };
      }
    }
    return { ok: true, route: routeKey };
  }

  /** Whether the last model answer published for `routeKey` listed `model`.
   *
   *  Case-insensitive, matching how the runtime de-duplicates a catalog
   *  (`push_unique_model`). A miss means "not known here", never "not
   *  served": the caller keeps its narrower default rule rather than
   *  refusing. */
  private routeServesModel(routeKey: string, model: string): boolean {
    const catalog = this.routeModelCatalogs.get(routeKey);
    if (!catalog) return false;
    const wanted = model.toLowerCase();
    return catalog.some(id => id.trim().toLowerCase() === wanted);
  }

  private startPeriodicTaskRefresh(): void {
    this.stopPeriodicTaskRefresh();
    this.taskRefreshTimer = setInterval(() => {
      this.refreshTaskList();
    }, 2500);
  }

  // ── Background thread watcher ──
  // The runtime allows any number of concurrent per-thread event streams
  // (`GET /v1/threads/{id}/events?since_seq=N`), so instead of polling the
  // summary we open one lightweight SSE per background thread that has a
  // running turn or pending attention. Only lifecycle/approval/user-input
  // events are processed here — item deltas for a non-viewed thread are
  // dropped (its transcript is rebuilt from the server on switch-back).

  /** How a watch for a thread this client has never watched is opened: no
   *  durable replay, positioned at the thread's live edge.
   *
   *  That is `since_seq=0` plus `replay_limit=0`, the engine's own "send no
   *  tail, but put the cursor at the end" primitive (`publish_tail_event_replay`
   *  walks the journal, sets `base_seq` to the last event's seq and batches
   *  nothing), so only what happens from now on is delivered.
   *
   *  What must never be used is a cursor above the thread's real sequence.
   *  Delivery is `seq > since_seq` and the opening cursor is also the live
   *  pump's starting cursor (`replay_live_thread_events`), so a cursor nothing
   *  can exceed makes every event unreachable: the stream opens, keeps alive,
   *  and is permanently silent. Attention counts still come from the summary
   *  refresh, so skipping the backlog costs nothing — while *replaying* it
   *  would re-run `turn.completed`'s completion cue and auto-save for turns
   *  this client already handled. */
  private static readonly LIVE_EDGE_REPLAY_LIMIT = 0;

  /** Gap between quiet discovery sweeps (see startAttentionDiscoveryPoll).
   *  Long on purpose: this is a bootstrap for attention the watchers cannot
   *  see, not a live feed — a watch covers everything the moment it exists. */
  private static readonly ATTENTION_DISCOVERY_MS = 30_000;

  private ensureBackgroundState(threadId: string): BackgroundThreadState {
    let st = this.backgroundThreads.get(threadId);
    if (!st) {
      st = {
        lastEventSeq: 0,
        currentTurnId: null,
        running: false,
        attention: 0,
        attentionAnnounced: false,
        sessionId: null,
        goal: null,
        goalChecked: false,
      };
      this.backgroundThreads.set(threadId, st);
    }
    return st;
  }

  /**
   * Open the watch for one background thread.
   *
   * `sinceSeq` is the cursor to resume from, or `null` for a thread this client
   * has never watched — there is no cursor to resume from, and the thread's own
   * history is not what the watch is for, so that one is positioned at the live
   * edge (see LIVE_EDGE_REPLAY_LIMIT) and delivers only what happens next.
   *
   * `parked` is true when the caller is parking the thread it is leaving: at
   * that moment `currentThread` still names it, so the "never watch the thread
   * the view is on" rule has to be waived for that one call. Every other
   * caller relies on the rule. */
  private startBackgroundWatch(
    threadId: string,
    sinceSeq: number | null,
    parked = false,
  ): void {
    if (this.watchControllers.has(threadId)) return;
    if (!parked && threadId === this.currentThread?.id) return;
    // One error path for both cursors: drop the stream and let the next summary
    // refresh re-arm it if the thread still needs watching.
    const onEvent = (event: RuntimeEvent) => this.handleBackgroundEvent(threadId, event);
    const onError = () => {
      this.stopBackgroundWatch(threadId);
      this.scheduleThreadListRefresh();
    };
    const controller =
      sinceSeq === null
        ? this.api.streamEvents(
            threadId,
            0,
            onEvent,
            onError,
            ChatProvider.LIVE_EDGE_REPLAY_LIMIT,
          )
        : this.api.streamEvents(threadId, sinceSeq, onEvent, onError);
    this.watchControllers.set(threadId, controller);
    // One hook for "learn this thread's goal": goal state decides whether the
    // watch outlives the turn (an Active goal keeps continuing on its own).
    const st = this.backgroundThreads.get(threadId);
    if (st && !st.goalChecked) void this.refreshBackgroundGoal(threadId);
  }

  private stopBackgroundWatch(threadId: string): void {
    const controller = this.watchControllers.get(threadId);
    if (controller) controller.abort();
    this.watchControllers.delete(threadId);
  }

  private stopAllBackgroundWatches(): void {
    for (const controller of this.watchControllers.values()) controller.abort();
    this.watchControllers.clear();
  }

  /** Reconcile the watch set with a fresh summary list. Called from
   *  refreshThreadList — the summary is the authority for which threads
   *  are running or need attention; watcher events refine it in between. */
  private syncBackgroundWatchers(threads: ThreadSummary[]): void {
    const currentId = this.currentThread?.id;
    const wanted = new Set<string>();
    for (const sum of threads) {
      if (sum.id === currentId) continue;
      const status = String(sum.latest_turn_status || "");
      // The runtime's Debug-lowercased status spells "inprogress" without
      // the underscore; the turn record spells it "in_progress". Accept both.
      const running = status === "in_progress" || status === "inprogress" || status === "queued";
      const authoritativeAttention = sum.pending_attention_count || 0;
      const attention = authoritativeAttention > 0;
      if (!running && !attention) continue;
      wanted.add(sum.id);
      const st = this.ensureBackgroundState(sum.id);
      st.running = running || st.running;
      // The summary is the authority, so assign instead of ratcheting. The old
      // `Math.max` could only ever raise the count, so one lost decrement
      // pinned the count for the rest of the session.
      //
      // That count is what the rail's *Needs you* group and the toolbar's
      // Agent label are drawn from (the summary rides out on `threadList`),
      // so this assignment is the authoritative half of the attention display.
      // Reading it from the summary cannot miss a real request: the runtime
      // registers the pending approval before it sequences the event
      // ("Register before sequencing the event" in runtime_threads.rs), so any
      // event already observed is visible to a fetch issued afterwards.
      //
      // It is also what the attention cue is rung from, and for the same
      // reason: a raw `approval.required` is not evidence that the user is
      // needed — the runtime emits one for the calls it resolves itself too
      // (Full Access, Auto-Review, a remembered grant) — while this count only
      // moves for a request that was really registered as pending.
      //
      // One waiting spell is one cue: a thread this pass finds still waiting
      // after the previous pass already announced it stays silent, and the badge
      // is the report of it. A thread this client is hearing about for the first
      // time rings even though the request predates the pass — it is the
      // discovery path for attention raised where nothing here was watching
      // (another window, the terminal), and the fact it announces is exactly
      // true: somebody is waiting for the user.
      st.attention = authoritativeAttention;
      if (authoritativeAttention > 0 && !st.attentionAnnounced) {
        st.attentionAnnounced = true;
        this.playCompletionCue("attention");
      } else if (authoritativeAttention === 0) {
        st.attentionAnnounced = false;
      }
    }
    for (const id of wanted) {
      const st = this.backgroundThreads.get(id)!;
      // A thread this client has already watched resumes from the cursor that
      // watch reached; one it has only just learned about has none, and is
      // watched from the live edge instead.
      this.startBackgroundWatch(id, st.lastEventSeq > 0 ? st.lastEventSeq : null);
    }
    for (const [id, controller] of this.watchControllers) {
      if (wanted.has(id)) continue;
      const st = this.backgroundThreads.get(id);
      // Keep watching a thread whose goal is still active so continuation
      // turns and completion are observed (the runtime drives them alone).
      if (st?.goalChecked && st.goal?.status === "active") continue;
      controller.abort();
      this.watchControllers.delete(id);
    }
    // Drop cursor state for threads the summary no longer reports as busy and
    // that have no live stream: an aborted watcher or a park that never armed
    // one otherwise leaves its entry (and its sticky `running`) behind for the
    // rest of the session.
    for (const [id, st] of this.backgroundThreads) {
      if (wanted.has(id) || this.watchControllers.has(id)) continue;
      if (st.goalChecked && st.goal?.status === "active") continue;
      this.backgroundThreads.delete(id);
    }
  }

  private handleBackgroundEvent(threadId: string, event: RuntimeEvent): void {
    const st = this.backgroundThreads.get(threadId);
    if (!st) {
      this.stopBackgroundWatch(threadId);
      return;
    }
    st.lastEventSeq = event.seq;
    switch (event.event) {
      case "turn.lifecycle": {
        const pl = event.payload as { status?: string };
        if (pl.status === "running" || pl.status === "in_progress" || pl.status === "queued") {
          st.running = true;
          if (event.turn_id) st.currentTurnId = event.turn_id;
        }
        break;
      }
      case "turn.usage": {
        // The thread is parked, not gone: keep its running figure current so
        // returning to it shows what the turn has spent, not what the settled
        // totals last recorded (a running turn is not in them).
        const receipt = event.payload as StepUsageReceipt;
        if (receipt.usage) {
          this.accumulateStepReceipt(threadId, event.turn_id ?? null, receipt);
        }
        break;
      }
      case "turn.completed": {
        st.running = false;
        st.currentTurnId = null;
        // Its receipts are inside the turn record now; the settled totals the
        // view fetches when it returns are the record of the price.
        this.clearLiveTurnUsage(threadId);
        // Finishing on a thread the user is not looking at is the case the cue
        // exists for. A background watch sees the same turn record the view
        // does, so the terminal status is read the same way: a completed turn
        // rings the success chime, a failed one the failure cue. An
        // interrupted turn stays silent — the user stopped it themselves — and
        // a recovered ending is history, not news.
        const bgPayload = event.payload as { turn?: TurnRecord; recovered?: boolean };
        const bgStatus = bgPayload.turn?.status ?? "completed";
        if (!bgPayload.recovered && bgStatus === "completed") {
          this.playCompletionCue();
        } else if (!bgPayload.recovered && bgStatus === "failed") {
          this.playCompletionCue("failed");
        }
        void this.autoSaveSessionForThread(threadId);
        if (st.goalChecked && st.goal) void this.refreshBackgroundGoal(threadId);
        this.scheduleThreadListRefresh();
        this.refreshSessionList();
        // A finished task turn changes the Tasks panel too.
        this.refreshTaskList();
        break;
      }
      case "approval.required":
      case "user_input.required": {
        // Fast path for the rail badge only. Whether this is really the user's
        // turn to act is decided from the authoritative pending count in
        // syncBackgroundWatchers — see the note there. The attention cue is
        // rung from that same count, not from this event: the runtime also
        // emits `approval.required` for calls it resolves itself.
        st.attention += 1;
        this.scheduleThreadListRefresh();
        // The rail card is not the only surface: the Tasks panel reads the same
        // pending approvals off the task's thread (enrichTaskSummary), so a
        // background task must not keep showing a stale badge while the watch
        // is already telling the user it needs them.
        this.refreshTaskList();
        break;
      }
      case "approval.decided":
      case "approval.timeout":
      case "user_input.answered":
      case "user_input.canceled": {
        st.attention = Math.max(0, st.attention - 1);
        // The count the badge shows is the summary's, assigned in
        // syncBackgroundWatchers; this decrement only keeps the watcher's own
        // bookkeeping moving so a quiet thread can drop its watch. It never
        // drives a user-visible surface on its own — an event-derived zero is
        // not evidence that nothing is pending, which is why the summary owns
        // the count.
        // Only the user-input events carry an id from the map we keep here;
        // approval ids belong to a different namespace and are never cached.
        if (event.event === "user_input.answered" || event.event === "user_input.canceled") {
          const inputId = (event.payload as { id?: string }).id;
          if (inputId) this.backgroundUserInputs.delete(inputId);
        }
        this.scheduleThreadListRefresh();
        // The badge has to come down the same way it went up.
        this.refreshTaskList();
        break;
      }
      case "thread_goal_updated": {
        void this.refreshBackgroundGoal(threadId);
        break;
      }
      default:
        // item.* deltas for a non-viewed thread are intentionally ignored.
        break;
    }
    if (!st.running && st.attention <= 0 && !(st.goalChecked && st.goal?.status === "active")) {
      this.stopBackgroundWatch(threadId);
      this.backgroundThreads.delete(threadId);
    }
  }
  /** Debounced refresh so a burst of watcher events costs one summary fetch. */
  private scheduleThreadListRefresh(delayMs = 500): void {
    if (this.threadListRefreshTimer) return;
    this.threadListRefreshTimer = setTimeout(() => {
      this.threadListRefreshTimer = null;
      void this.refreshThreadList();
    }, delayMs);
  }

  /**
   * Discover attention that no watch can see yet.
   *
   * Everything else in this file reacts: a watch exists because a summary
   * refresh said the thread was busy, and the events that would open one only
   * arrive on a watch we already hold. A task or a goal started somewhere else
   * — the CLI, another window, the TUI — can therefore be waiting on an
   * approval that nothing here observes, and no amount of listening fixes it.
   * This sweep is that bootstrap: one quiet summary fetch, no rail republish,
   * and the next pass is chained after the previous one finishes rather than
   * fired on a fixed interval (the fetch has been measured at 25s on a large
   * store, so a fixed interval would stack them).
   */
  private startAttentionDiscoveryPoll(): void {
    this.attentionDiscoveryActive = true;
    this.scheduleAttentionDiscovery();
  }

  private stopAttentionDiscoveryPoll(): void {
    this.attentionDiscoveryActive = false;
    if (this.attentionDiscoveryTimer) {
      clearTimeout(this.attentionDiscoveryTimer);
      this.attentionDiscoveryTimer = null;
    }
  }

  private scheduleAttentionDiscovery(
    delayMs: number = ChatProvider.ATTENTION_DISCOVERY_MS,
  ): void {
    if (!this.attentionDiscoveryActive || this.attentionDiscoveryTimer) return;
    this.attentionDiscoveryTimer = setTimeout(() => {
      this.attentionDiscoveryTimer = null;
      void this.discoverBackgroundAttention()
        .catch(() => undefined)
        .then(() => this.scheduleAttentionDiscovery());
    }, delayMs);
  }

  /**
   * One discovery pass, gated on there being anything it could find.
   *
   * The summary walk is the expensive half (25s measured on a large store), so
   * it only runs when a thread this window already tracks exists, or when the
   * task list — small, and shared with every window on this workspace — still
   * holds something unfinished. An idle window with neither spends one small
   * request per tick and never touches the summary store.
   *
   * What the gate gives up: a window that knows of no thread and no task cannot
   * discover one that was started elsewhere in the meantime. That case waits for
   * the next foreground refresh (a user action, or a turn of this window) — the
   * alternative is walking the summary store every 30 seconds, forever.
   */
  private async discoverBackgroundAttention(): Promise<void> {
    if (this.backgroundThreads.size === 0 && !(await this.hasUnfinishedTask())) return;
    await this.refreshThreadList(true);
  }

  private async hasUnfinishedTask(): Promise<boolean> {
    try {
      const currentWorkspace =
        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? this.tuiWorkspace ?? undefined;
      const result = await this.api.listTasks({
        limit: 50,
        workspace: !this.showAllWorkspaces ? currentWorkspace : undefined,
      });
      return result.tasks.some((task) => !this.isTerminalTaskStatus(task.status));
    } catch {
      // A gate that cannot be read must not become a silent skip: one summary
      // fetch costs less than never noticing that something needs the user.
      return true;
    }
  }

  /** Auto-save a background thread's completed turn as a session (same
   *  thread → same session via PUT with session_id, mirroring the current
   *  view's autoSaveSession). Best-effort: the durable transcript lives in
   *  the runtime thread store either way — this only keeps the Sessions
   *  list fresh. */
  private async autoSaveSessionForThread(threadId: string): Promise<void> {
    if (!this.apiCapabilities.saveSession) return;
    if (this.backgroundSavingThreads.has(threadId)) return;
    this.backgroundSavingThreads.add(threadId);
    try {
      const st = this.backgroundThreads.get(threadId);
      const result = await this.api.saveCurrentSession(threadId, st?.sessionId ?? undefined);
      if (st) st.sessionId = result.session_id;
    } catch {
      // best-effort
    } finally {
      this.backgroundSavingThreads.delete(threadId);
    }
  }

  private async refreshBackgroundGoal(threadId: string): Promise<void> {
    const st = this.backgroundThreads.get(threadId);
    if (!st) return;
    try {
      st.goal = await this.api.getThreadGoal(threadId);
    } catch {
      st.goal = null;
    }
    st.goalChecked = true;
    // Republish the goal panel so background goal cards stay current.
    if (this.currentThread && this.currentThread.id !== threadId) {
      void this.refreshGoal();
    }
  }

  /** Fetch a background thread's pending approvals / user inputs for inline
   *  answering from the sidebar. Approval ids are global one-shot
   *  capabilities (`POST /v1/approvals/{id}` has no thread dimension), and
   *  user inputs name their thread, so both are answerable without
   *  switching. */
  private async handleShowThreadAttention(threadId: string): Promise<void> {
    if (threadId === this.currentThread?.id) return;
    try {
      const detail = await this.api.getThreadDetail(threadId);
      const approvals = detail.pending_approvals || [];
      const inputs = detail.pending_user_inputs || [];
      for (const req of inputs) {
        this.backgroundUserInputs.set(req.id, {
          threadId,
          turnId: req.turn_id,
          questions: req.request.questions,
          answers: [],
          answeredQuestions: new Set(),
        });
      }
      this.postMessage({ type: "threadAttention", threadId, approvals, inputs });
    } catch (err) {
      this.postMessage({
        type: "error",
        message: formatError("Failed to load thread attention", err),
      });
    }
  }

  /** Park the outgoing thread instead of interrupting it: the runtime keeps
   *  the turn running server-side, so record the cursor + pending counts and
   *  open a background watch. Mirrors the upstream web client's switch
   *  behaviour (selectThread → stopStream, never interrupt). */
  private parkCurrentThread(): void {
    const thread = this.currentThread;
    // A thread whose goal is still Active keeps working after the view leaves
    // it, and not only while a turn is in flight: the runtime arms the next
    // continuation pass itself (it is what keeps the loop alive for a thread
    // nobody is watching). The watcher already keeps such a watch — it is only
    // dropped when the thread is neither running, nor waiting, nor goal-active
    // — so arming it here is the other half of that same rule.
    const goalActive =
      !!thread && this.currentGoal?.status === "active" && this.currentGoal.thread_id === thread.id;
    if (thread && (this.currentTurnId || this.pendingApprovals.size > 0 || this.pendingUserInputs.size > 0 || goalActive)) {
      const st = this.ensureBackgroundState(thread.id);
      st.lastEventSeq = this.lastEventSeq;
      // The parked thread keeps writing to the session it is bound to. Seeded
      // from what this client is holding for it — not from the record — because
      // a binding it deliberately dropped (`forgetSessionBinding`) must not come
      // back through the background path.
      st.sessionId ??= this.currentSessionId;
      if (this.currentTurnId) {
        st.currentTurnId = this.currentTurnId;
        st.running = true;
      }
      st.attention = Math.max(st.attention, this.pendingApprovals.size + this.pendingUserInputs.size);
      // Whatever is waiting here has just been on screen: parking must not
      // announce it all over again as if it had arrived while away.
      st.attentionAnnounced = st.attention > 0;
      // `parked: true` — currentThread still names this thread until the
      // caller resets it, and the whole point of parking is to keep watching.
      // A real cursor resumes from it; `0` is not a cursor but the absence of
      // one, and passing it through would ask for the whole journal (`seq > 0`),
      // replaying turns this client already handled — a second completion cue
      // and a second auto-save. That is the live edge, not a replay.
      this.startBackgroundWatch(
        thread.id,
        this.lastEventSeq > 0 ? this.lastEventSeq : null,
        true,
      );
      if (this.currentTurnId) {
        this.postMessage({ type: "status", text: t().turnContinuesInBackground });
      }
    }
    this.abortEventStream();
    this.stopPeriodicTaskRefresh();
  }

  private abortEventStream(): void {
    this.eventController?.abort();
    this.eventController = null;
    // A retry scheduled for the conversation being left would reopen a stream
    // for a thread the view no longer shows.
    if (this.eventStreamRetryTimer) {
      clearTimeout(this.eventStreamRetryTimer);
      this.eventStreamRetryTimer = null;
    }
    this.eventStreamFailures = 0;
    this.eventStreamErrorReported = false;
    this.eventControllerThreadId = null;
  }

  private stopPeriodicTaskRefresh(): void {
    if (this.taskRefreshTimer) {
      clearInterval(this.taskRefreshTimer);
      this.taskRefreshTimer = null;
    }
  }

  public async handleInterrupt(): Promise<void> {
    if (this.currentThread) {
      try {
        await this.api.ensureReady();

        // A Stop the client cannot attribute to a turn id still has to reach
        // the engine. The id is missing exactly when the turn was not started
        // here — another client started it, or this view parked the thread and
        // left it running — and in those cases clearing only the view would
        // leave the thread busy, which is the state that refuses the next send.
        const turnId = this.currentTurnId ?? (await this.activeTurnFromEngine())?.id;
        if (turnId) {
          try {
            await this.api.interruptTurn(this.currentThread.id, turnId);
          } catch {
            // ignore - turn may already be completed
          }
        }

        this.currentTurnId = null;
        // Clear pending approvals immediately so the UI doesn't leave
        // approval bars visible while waiting for the turn.completed
        // event (which may be delayed or missed if the SSE stream
        // reconnects).  The turn.completed handler also clears these,
        // but this ensures the UI is responsive right away.
        //
        // Retiring the status on the way out is part of that: the webview
        // draws an approval's buttons from the tool call's own state, so a
        // re-render before turn.completed lands (view switch, reopened
        // sidebar, restored session) would otherwise offer buttons for an
        // approval this client has already dropped. Same retirement the
        // terminal path does, and the same the approval timeout does —
        // including rows a rebuilt conversation still names.
        this.retireApproval(null, "error");
        this.postMessage({ type: "turnInterrupted" });
      } catch {
        // ignore
      }
    }
  }

  /** The engine's refusal to start a turn on a thread that already has one
   *  (runtime_threads.rs `start_turn` → 409 "Thread already has an active
   *  turn"). Unlike the other refusals on the send path it names a state the
   *  user can act on, so it is recovered from instead of reported: the turn it
   *  refuses the prompt for is still there, and it is the way out. */
  private isActiveTurnRefusal(err: unknown): boolean {
    const message = getErrorMessage(err);
    return message.includes("API error 409") && message.includes("already has an active turn");
  }

  /** The turn the engine currently holds for this thread, as the engine sees
   *  it.
   *
   *  The GUI only knows turn ids for turns it started or adopted; a turn that
   *  another client started, or that this view parked and left running, lives
   *  only in the engine's active slot. Both Stop and the refusal recovery need
   *  that id, and the thread record is where the runtime publishes it — the
   *  same `in_progress`/`queued` rule `loadHistory` adopts a running turn by.
   *
   *  Returns undefined when the thread has no running turn and when the read
   *  itself failed: a read that answers nothing leaves callers on the state
   *  they already had rather than reporting a second failure. Callers that have
   *  to tell those two apart use `readEngineTurn()`.
   */
  private async activeTurnFromEngine(): Promise<TurnRecord | undefined> {
    return (await this.readEngineTurn()).turn;
  }

  /** What the engine says about this thread's turn, and whether it said
   *  anything at all.
   *
   *  `answered` is the half a watchdog needs: a read that failed and a turn
   *  that finished are opposite facts to a composer deciding whether to let go
   *  — one leaves the turn held, the other releases it — while a caller that
   *  only wants a turn to name (Stop, the refused-send recovery) is content to
   *  treat both as "nothing to name". Reaching the engine at all is what makes
   *  the difference, and only the engine's own answer may release a turn.
   */
  private async readEngineTurn(): Promise<{ answered: boolean; turn?: TurnRecord }> {
    const thread = this.currentThread;
    // No conversation on screen is an answer in itself: there is no turn this
    // view could be holding.
    if (!thread) return { answered: true };
    try {
      const detail = await this.api.getThreadDetail(thread.id);
      const lastTurn = detail.turns[detail.turns.length - 1];
      if (lastTurn && (lastTurn.status === "in_progress" || lastTurn.status === "queued")) {
        return { answered: true, turn: lastTurn };
      }
      return { answered: true };
    } catch {
      return { answered: false };
    }
  }

  /** Resume observing a turn the engine is already running on this thread:
   *  record its id so Stop can interrupt it, give its output a streaming
   *  message to land in, and tell the webview the turn is live (the send/stop
   *  button follows that message). Without the id, `handleInterrupt` has
   *  nothing to interrupt, so the composer would offer a Stop button that
   *  cannot stop anything and a Send button the engine keeps refusing. */
  private adoptActiveTurn(turn: TurnRecord): void {
    this.currentTurnId = turn.id;
    this.activeTurnMode = { turnId: turn.id, mode: this.turnMode(turn) };
    this.ensureAssistantPlaceholderForExternalTurn(turn.id);
    this.startPeriodicTaskRefresh();
    // An open stream for this thread is already delivering this turn's events;
    // re-subscribing would only re-read what it is about to deliver. With no
    // stream (a parked thread, an engine restarted under us) the turn would
    // otherwise never report its completion.
    if (!this.eventController) this.subscribeToEvents();
    this.postMessage({ type: "turnStarted", turnId: turn.id, startedAtMs: turnStartedAtMs(turn) });
  }

  /** Recover a send the engine refused for the thread's own running turn.
   *
   *  The refusal happens before the engine creates a turn, so the prompt was
   *  never accepted: the optimistic user bubble has to be retracted and the
   *  text (and its attachments) handed back, because the transcript must not
   *  claim a message the thread does not have, and the user's next move is to
   *  stop the turn that blocked them rather than retype what they wrote. The
   *  streaming placeholder stays — it is where the running turn's output
   *  lands, and `adoptActiveTurn` turns the composer's send button into a Stop
   *  button that this turn answers to.
   *
   *  Returns true when a running turn was adopted. False means the turn ended
   *  between the refusal and the read — there is nothing left to stop, so the
   *  caller reports the refusal with the text already restored. */
  private async recoverRefusedSend(
    userMsgId: string,
    text: string,
    attachments: readonly AttachmentRecord[],
    opts?: { queued?: boolean }
  ): Promise<boolean> {
    // Read the running turn before touching the transcript: this await is the
    // window in which the turn can still finish, and the retraction below is
    // the same either way.
    const turn = await this.activeTurnFromEngine();

    const idx = this.messages.findIndex((m) => m.id === userMsgId);
    if (idx >= 0) {
      this.messages.splice(idx, 1);
      this.postMessage({ type: "removeMessage", messageId: userMsgId });
    }
    this.retractRefusedChangeTurn();
    // A queued memo the engine refused (a turn appeared in the dispatch
    // window) is not composer text: putting it in the box would both clobber
    // what the user is typing and strand it there as a duplicate of the
    // still-parked entry. The queue caller re-parks it from the `false` this
    // returns.
    if (opts?.queued !== true) {
      this.restoreComposerText(text);
      this.restoreComposerAttachments(attachments);
    }

    if (!turn) return false;
    this.adoptActiveTurn(turn);
    this.postMessage({ type: "info", message: t().sendRefusedActiveTurn });
    return true;
  }

  /** Answer the view's question about a turn it has heard nothing about for its
   *  whole stall deadline: is this turn still running?
   *
   *  Only the engine can answer, and the answer is what decides the composer.
   *  The view cannot tell a long silent step from a turn that is over — its own
   *  silence is the only thing it has — and reading that silence as an ending
   *  is what told a user a running turn had finished: the send button back to
   *  Send, the steer button gone, while the engine kept working.
   *
   *  - Still running: adopted, which re-arms the view's deadline and puts the
   *    composer back on Stop/steer for the turn the engine is really holding.
   *  - Finished: the completion was lost with the stream it never arrived on,
   *    so the conversation is rebuilt from the engine — the answer that stream
   *    never delivered is on the thread, and the rebuild is also what releases
   *    the composer, through the same reset a finished turn performs.
   *  - Not answered: nothing is posted. The view keeps holding the turn it has
   *    and gives the composer back on its own a moment later. A read that
   *    failed says nothing about the turn, and the one thing this must not do
   *    is report a running turn as finished — which is the bug it exists for. */
  private async handleProbeActiveTurn(): Promise<void> {
    // What this client was holding when the view asked. The read below is a
    // round trip — up to the client's own socket timeout — and the user can act
    // inside it: Stop, a new prompt and a thread switch all change what is held.
    // An answer about a turn nobody is holding any more must not be acted on,
    // because adopting it is how the composer would go back to Stop/steer for a
    // turn the user has already stopped.
    const askedThreadId = this.currentThread?.id;
    const askedTurnId = this.currentTurnId;

    const answer = await this.readEngineTurn();

    if (this.currentThread?.id !== askedThreadId) return;
    // A turn id that was known and has since moved on (or gone) means the turn
    // the view holds is not the one the question was about. An id this client
    // never had — a turn another client started — has nothing to compare
    // against, so the engine's answer stays the best one there is.
    if (askedTurnId !== null && this.currentTurnId !== askedTurnId) return;

    if (answer.turn) {
      this.adoptActiveTurn(answer.turn);
      return;
    }
    if (!answer.answered) return;

    // The engine holds no turn for this thread: the one this view is holding is
    // over. Everything the turn left behind goes with it — the id Stop would
    // interrupt and Steer would guide, the mode it ran in, the items still
    // routed by id, the refresh this client keeps running for a live turn, and
    // the prompts it was waiting on, which would otherwise keep the rail's
    // attention badge and the background watch alive on a thread with nothing
    // in flight. The rebuild re-seeds whatever the engine still really holds.
    this.currentTurnId = null;
    this.activeTurnMode = null;
    this.activeItems.clear();
    this.pendingApprovals.clear();
    this.announcedApprovals.clear();
    this.pendingUserInputs.clear();
    this.stopPeriodicTaskRefresh();
    await this.loadHistory(this.currentThread?.id);
  }

  // confirmSwitchWhenActive was removed: switching no longer interrupts a
  // running turn. The runtime owns every turn and keeps it running when the
  // client walks away, so there is nothing to confirm — parkCurrentThread()
  // opens a background watch instead. Interruption stays explicit (Stop).

  /**
   * Undo the last turn, fully aligned with TUI's `/undo` command:
   * 1. Try snapshot-based file rollback (patch_undo)
   * 2. Remove the last conversation turn (fork_at_user_message)
   * 3. Save the updated session
   */
  public async handleUndoLastTurn(): Promise<void> {
    if (!this.apiCapabilities.threadPatchUndo) {
      this.postMessage({ type: "info", message: t().undoNotSupported });
      return;
    }

    // Undoing rolls the workspace back and forks the conversation: seconds of
    // work that streams nothing, and the same swap a fork performs. Announced
    // and held the same way, and refused while another swap is still running.
    if (!this.beginHostOperation(t().undoRunning)) {
      this.postMessage({ type: "info", message: t().operationBusy });
      return;
    }
    try {
      await this.runUndoLastTurn();
    } finally {
      this.endHostOperation();
    }
  }

  private async runUndoLastTurn(): Promise<void> {
    // A turn is what these actions need and a viewed recording does not have
    // one, so the session is resumed into a live thread first — the same step
    // `handleContinueSession` offers on its own.
    try {
      await this.resumeViewedSessionForAction();
    } catch (err) {
      this.postMessage({ type: "error", message: formatError("Failed to resume session", err) });
      return;
    }

    if (!this.currentThread) {
      this.postMessage({ type: "info", message: t().undoNoTurns });
      return;
    }

    try {
      await this.api.ensureReady();

      // The engine owns the trust decision, because it is the only side that
      // knows whether a rollback target actually exists. That lets it tell
      // "nothing to revert" (fork the turn, touch no files) apart from
      // "something to revert but this thread is not trusted" (refuse outright,
      // fork nothing). The GUI must not second-guess it by picking an endpoint,
      // or the two surfaces drift into "one refuses while the other silently
      // half-undoes" — a fork whose file changes stay on disk is a workspace
      // the transcript can no longer account for.
      const result = await this.api.patchUndoThreadTurn(this.currentThread.id);

      // Report the file outcome either way. Staying silent when nothing was
      // restored is how a user comes to believe their workspace was rolled
      // back when it was not.
      if (result.patch_result.summary) {
        this.postMessage({ type: "info", message: result.patch_result.summary });
      }

      await this.adoptForkedThread(result.thread, result.original_user_text);

      this.postMessage({
        type: "info",
        message: t().undoSuccess(result.thread.id),
      });
      this.refreshWorkPanel();
      this.refreshSessionList();
      this.postMessage({ type: "historyUpdated" });
    } catch (err) {
      const msg = getErrorMessage(err);
      if (msg.includes("exceeds") || msg.includes("No user turn")) {
        this.postMessage({ type: "info", message: t().undoNoTurns });
      } else if (msg.includes("outside trusted mode")) {
        // An expected refusal, not a failure: the engine declined to roll the
        // workspace back and said how to enable it. Surface that sentence on
        // its own rather than wrapping a deliberate policy answer in HTTP
        // framing ("Undo failed: API error 409: …").
        this.postMessage({ type: "info", message: msg.replace(/^API error \d+: /, "") });
      } else {
        this.postMessage({ type: "error", message: formatError("Undo failed", err) });
      }
    }
  }

  /**
   * A viewed saved session is a recording, not a conversation the runtime can
   * act on: nothing that wants a turn — undo, retry, a branch — can name one
   * until the session has been resumed into a live thread. This is that step,
   * and the one place it happens, so all three agree on what a resume does:
   * the session's cost is stashed across `loadThread` (which zeroes the stats)
   * and restored, and the binding to the session document is kept so the
   * resumed conversation still auto-saves where it came from.
   *
   * No-op when a live thread is already on screen. Throws what the resume
   * throws; callers report it in their own terms.
   */
  private async resumeViewedSessionForAction(): Promise<void> {
    if (!this.viewingSessionId || this.currentThread) return;
    await this.api.ensureReady();
    const sessionId = this.viewingSessionId;
    // Stash cost before resume — loadThread will zero stats.
    const session = await this.api.getSession(sessionId);
    const cost = session.metadata.cost;
    if (cost) {
      this.pendingSessionCost = {
        sessionCostUsd: cost.session_cost_usd || 0,
        sessionCostCny: cost.session_cost_cny || 0,
        subagentCostUsd: cost.subagent_cost_usd || 0,
        subagentCostCny: cost.subagent_cost_cny || 0,
        displayedCostHighWaterUsd: cost.displayed_cost_high_water_usd || 0,
        displayedCostHighWaterCny: cost.displayed_cost_high_water_cny || 0,
        totalTokens: session.metadata.total_tokens || 0,
        cumulativeTurnSecs: session.metadata.cumulative_turn_secs || 0,
      };
    }
    const result = await this.api.resumeSessionThread(sessionId);
    this.viewingSessionId = null;
    await this.loadThread(result.thread_id);
    // Restore cost (merge with max — see the resume-restore comment above) and
    // preserve the original session id for auto-save.
    if (this.pendingSessionCost) {
      this.sessionCostUsd = Math.max(this.sessionCostUsd, this.pendingSessionCost.sessionCostUsd);
      this.sessionCostCny = Math.max(this.sessionCostCny, this.pendingSessionCost.sessionCostCny);
      this.displayedCostHighWaterUsd = Math.max(this.displayedCostHighWaterUsd, this.pendingSessionCost.displayedCostHighWaterUsd);
      this.displayedCostHighWaterCny = Math.max(this.displayedCostHighWaterCny, this.pendingSessionCost.displayedCostHighWaterCny);
      this.totalTokens = Math.max(this.totalTokens, this.pendingSessionCost.totalTokens);
      this.cumulativeTurnSecs = Math.max(this.cumulativeTurnSecs, this.pendingSessionCost.cumulativeTurnSecs);
      this.pendingSessionCost = null;
      this.sendSessionStats();
    }
    this.currentSessionId = sessionId;
    this.refreshSessionList();
  }

  /**
   * Open the saved session being viewed as a live conversation, without
   * sending anything.
   *
   * A branch names the turn it is cut at, and turns only exist on a live
   * thread — a saved session is a document of messages. So this is what makes
   * a session branchable in the view a person actually browses: it is the same
   * resume undo and retry already perform silently, given a button because
   * "look at this old conversation, then continue it somewhere else" is a
   * thing people ask for by name.
   */
  public async handleContinueSession(): Promise<void> {
    if (!this.viewingSessionId || this.currentThread) {
      this.postMessage({ type: "info", message: t().continueSessionNoSession });
      return;
    }
    if (!this.beginHostOperation(t().continueSessionRunning)) {
      this.postMessage({ type: "info", message: t().operationBusy });
      return;
    }
    try {
      await this.resumeViewedSessionForAction();
      this.postMessage({ type: "info", message: t().continueSessionSuccess });
    } catch (err) {
      this.postMessage({ type: "error", message: formatError(t().continueSessionFailed, err) });
    } finally {
      this.endHostOperation();
    }
  }

  /**
   * Adopt the thread a fork answered with: put it on screen, load its
   * history, hand the dropped prompt back to the composer, and stop writing
   * to the document the fork was cut from.
   *
   * Shared by `/undo` (which forks the last turn away) and the per-turn
   * branch action, because both answer with the same receipt and both switch
   * the conversation. Kept in one place because the steps are not optional:
   * a path that skips the session unbind lets the next autosave write the
   * fork's shorter history over the thread it was cut from, and the source
   * conversation is then no longer loadable at all.
   */
  private async adoptForkedThread(
    forked: ThreadRecord,
    originalUserText?: string | null
  ): Promise<void> {
    // Which document the thread being forked writes to. A runtime that gives
    // a fork a document of its own answers with a different id below; one that
    // predates that hands the fork the source's id.
    const forkedFromSession = this.currentSessionId;

    // Park the conversation being left before its place is taken. A fork can
    // be cut while the source is still working, and the runtime keeps that
    // turn running: the background watch is what keeps its badge, its
    // completion and its auto-save alive while this view is elsewhere. Parked
    // here, not inside `loadThread`, because `parkCurrentThread` reads whatever
    // `currentThread` names and the next line replaces it.
    this.parkCurrentThread();

    // Switch to the new forked thread.
    this.currentThread = forked;
    this.messages = [];
    this.shellTaskCommands.clear();
    this.resetChangeGroups();
    this.currentTurnId = null;
    this.activeItems.clear();
    this.currentTextBlockIdx = -1;
    this.currentThinkingBlockIdx = -1;
    this.lastEventSeq = 0;

    // Load the forked thread's history.
    await this.loadThread(forked.id);
    // A fork's history is a prefix of the thread it came from, so that
    // thread's document is the one it must not rewrite: `PUT /v1/sessions`
    // replaces the stored transcript, and the source thread would be left
    // describing bytes that are gone. Nothing to do when the runtime gave the
    // fork a document of its own.
    if (this.currentSessionId && this.currentSessionId === forkedFromSession) {
      this.forgetSessionBinding();
    }

    // Put the user's message back in the input box so they can edit & re-send.
    if (originalUserText) {
      this.postMessage({ type: "setInputText", text: originalUserText });
    }
  }

  /**
   * Branch the conversation at one of its turns — the transcript's per-turn
   * "continue from here" action, and the fork form of TUI's Esc-Esc backtrack.
   *
   * The new thread keeps the chosen turn and everything before it; the turns
   * after it stay behind in a source conversation this never touches, and the
   * question that followed the branch point comes back to the composer as the
   * place to continue from (or clear). Choosing the last turn keeps the whole
   * conversation, which is a fork of it. No file rollback happens: both
   * conversations share one workspace, so rewinding it would rewind the one
   * that was left behind.
   *
   * `turnId` is the anchor the runtime resolves against its own turn list.
   * Nothing here counts turns or maps positions — a client-side count of the
   * rendered transcript is not the same list the engine cuts (steers,
   * image-only prompts and injected handoffs differ), and an off-by-one there
   * forks the wrong prefix while reporting success.
   *
   * A viewed saved session has no per-turn anchors (it is drawn from stored
   * messages, not from turns), so this action exists only on a live thread.
   */
  public async handleForkFromTurn(turnId: string): Promise<void> {
    if (!this.apiCapabilities.threadForkAtTurn) {
      this.postMessage({ type: "info", message: t().forkNotSupported });
      return;
    }
    if (!this.currentThread) {
      this.postMessage({ type: "info", message: t().forkNoThread });
      return;
    }
    // A branch can be taken while the source conversation is still working —
    // that is exactly when a person wants one ("this turn is going the wrong
    // way, take me back before it") — and taking it never interrupts that
    // turn: the runtime owns the running turn, and switching the view parks
    // the source with a watch that keeps its badge, its completion and its
    // auto-save alive. The one thing this refuses is starting a second swap
    // while the first is still running.
    //
    // The wait is announced before the engine is ensured ready, so starting a
    // cold engine is part of the wait the person is being told about rather
    // than silence in front of it.
    if (!this.beginHostOperation(t().forkRunning)) {
      this.postMessage({ type: "info", message: t().operationBusy });
      return;
    }

    try {
      await this.api.ensureReady();
      const result = await this.api.forkThreadAtTurn(this.currentThread.id, turnId);
      await this.adoptForkedThread(result.thread, result.original_user_text);

      this.postMessage({ type: "info", message: t().forkSuccess(result.thread.id) });
      this.refreshWorkPanel();
      this.refreshSessionList();
      this.postMessage({ type: "historyUpdated" });
    } catch (err) {
      const msg = getErrorMessage(err);
      if (msg.includes("not a user turn")) {
        this.postMessage({ type: "info", message: t().forkBadTurn });
      } else {
        this.postMessage({ type: "error", message: formatError(t().forkFailed, err) });
      }
    } finally {
      this.endHostOperation();
    }
  }

  /**
   * Retry the last turn via the server-side undo + re-send API.
   * This creates a new thread with the last turn removed and immediately
   * starts a new turn with the original user message, matching TUI's
   * `retry` behavior.
   */
  public async handleRetryLastTurn(): Promise<void> {
    if (!this.apiCapabilities.threadRetry) {
      this.postMessage({ type: "info", message: t().retryNotSupported });
      return;
    }

    // A retry forks the conversation and starts a turn in the new thread, so
    // it takes the same wait, the same hold, and the same single-flight rule
    // as a fork.
    if (!this.beginHostOperation(t().retryRunning)) {
      this.postMessage({ type: "info", message: t().operationBusy });
      return;
    }
    try {
      await this.runRetryLastTurn();
    } finally {
      this.endHostOperation();
    }
  }

  private async runRetryLastTurn(): Promise<void> {
    // A turn is what these actions need and a viewed recording does not have
    // one, so the session is resumed into a live thread first — the same step
    // `handleContinueSession` offers on its own.
    try {
      await this.resumeViewedSessionForAction();
    } catch (err) {
      this.postMessage({ type: "error", message: formatError("Failed to resume session", err) });
      return;
    }

    if (!this.currentThread) {
      this.postMessage({ type: "info", message: t().retryNoTurns });
      return;
    }

    try {
      await this.api.ensureReady();

      const result = await this.api.retryThreadTurn(this.currentThread.id);

      // Which document the thread being retried writes to — see the same
      // capture in `handleUndoLastTurn`.
      const forkedFromSession = this.currentSessionId;

      // Park the conversation being left before its place is taken, for the
      // same reason `adoptForkedThread` does: a retry can be asked for while
      // the turn it replaces is still running, and that turn keeps running.
      this.parkCurrentThread();

      // Switch to the new forked thread and subscribe to its events.
      this.currentThread = result.thread;
      this.messages = [];
      this.shellTaskCommands.clear();
      this.resetChangeGroups();
      this.currentTurnId = result.turn.id;
      this.activeItems.clear();
      this.currentTextBlockIdx = -1;
      this.currentThinkingBlockIdx = -1;
      this.lastEventSeq = 0;

      // Load the forked thread's history.
      await this.loadThread(result.thread.id);
      // Same reason as `handleUndoLastTurn`: the retried thread's document is
      // the one this fork must not rewrite.
      if (this.currentSessionId && this.currentSessionId === forkedFromSession) {
        this.forgetSessionBinding();
      }

      this.postMessage({
        type: "info",
        message: t().retrySuccess(result.thread.id),
      });
      this.refreshWorkPanel();
      this.refreshSessionList();
      this.postMessage({ type: "historyUpdated" });
    } catch (err) {
      const msg = getErrorMessage(err);
      if (msg.includes("exceeds") || msg.includes("No user") || msg.includes("no user text")) {
        this.postMessage({ type: "info", message: t().retryNoTurns });
      } else {
        this.postMessage({ type: "error", message: formatError("Retry failed", err) });
      }
    }
  }

  /**
   * Restore one change from the Changes panel.
   *
   * Uses the engine's file-scoped `file-revert` endpoint, never
   * `restoreSnapshot`: the snapshot restore endpoint restores the whole
   * workspace, so using it for "revert one file" would silently roll back
   * every other file the session touched.
   *
   * The callers name the change they are showing — the engine's
   * `tool:<call_id>` restore point taken before that tool call — and only that
   * record is dropped afterwards. Earlier changes to the same file are still
   * on disk, so they stay listed and stay revertable.
   *
   * When the connected engine predates the endpoint the button renders
   * disabled (see `getWebviewCapabilities`); replayed messages are refused
   * here as well rather than falling back to a workspace-wide restore.
   */
  private async handleRevertFileChange(
    filePath: string,
    _changeType: string,
    _diff: string | undefined,
    callId?: string
  ): Promise<void> {
    if (!this.apiCapabilities.threadFileRevert) {
      // Reject old/replayed webview messages as well as hiding the button.
      this.postMessage({ type: "info", message: t().revertNotSupported });
      return;
    }
    if (!this.currentThread) {
      this.postMessage({ type: "info", message: t().undoNoTurns });
      return;
    }

    const changesForPath = this.turnFileChanges.filter(
      (fc) => normalizePath(fc.filePath) === normalizePath(filePath)
    );
    // The card names the tool call that produced the change it is showing. A
    // message without one (an older webview bundle, or a replayed action)
    // falls back to the file's most recent change, which is what that button
    // always meant.
    const record = callId
      ? changesForPath.find((fc) => fc.callId === callId)
      : changesForPath[changesForPath.length - 1];

    // The engine restores exactly the restore point the client names; it never
    // picks "the newest snapshot that differs". The panel's identity for a
    // change is the tool call that produced it — the engine snapshots the
    // workspace as `tool:<call_id>` before every file-modifying call — so a
    // record without that id has nothing safe to name.
    if (!record?.callId) {
      this.postMessage({ type: "info", message: t().revertNoSnapshot });
      return;
    }

    try {
      await this.api.ensureReady();

      // Prove the revision before asking. An unprovable digest is refused
      // here rather than replaced by one taken at request time: the engine's
      // check for "the file moved since the review" can only protect the
      // user's own edits if the client sends the revision it actually showed.
      const expectedHash = this.expectedHashFor(record);
      if (!expectedHash) {
        this.postMessage({ type: "info", message: t().revertUnreadableFile });
        return;
      }

      const snapshotId = await this.findSnapshotId(`tool:${record.callId}`);
      if (!snapshotId) {
        this.postMessage({ type: "info", message: t().revertNoSnapshot });
        return;
      }

      const reverted = await this.api.revertThreadFile(this.currentThread.id, {
        path: record.filePath || filePath,
        snapshotId,
        expectedHash,
      });

      // Drop only the change that was unwound: earlier changes to the same
      // file are still on disk, so their records stay reviewable.
      this.turnFileChanges = this.turnFileChanges.filter((fc) => fc !== record);
      this.reindexFileChanges();
      this.refreshChangesPanel();
      this.postMessage({
        type: "info",
        message: t().revertSuccess(reverted.path || filePath),
      });
    } catch (err) {
      if (this.explainRevertRefusal(getErrorMessage(err), record)) return;
      this.postMessage({
        type: "error",
        message: formatError(t().revertFailed, err),
      });
    }
  }

  /** The `tool:<call_id>` restore point that preceded a recorded change, if the
   *  engine still lists it. The listing is workspace-wide and capped at 100 by
   *  the endpoint, so a pruned or aged-out snapshot reads as "not there" and
   *  the caller explains that instead of reverting some other revision. */
  private async findSnapshotId(label: string): Promise<string | undefined> {
    try {
      const snapshots = await this.api.listSnapshots({ limit: 100 });
      return snapshots.find((snapshot) => snapshot.label === label)?.id;
    } catch {
      return undefined;
    }
  }

  /** Roots for resolving a path the runtime recorded, engine workspace first:
   *  the engine hashes and restores the file *it* sees, so resolving against a
   *  different folder would describe a different revision. */
  private revertPathRoots(): string[] {
    const roots = [this.currentThread?.workspace, ...this.recordedPathRoots()];
    return roots.filter((root, index): root is string => !!root && roots.indexOf(root) === index);
  }

  private hashCurrentFile(filePath: string): string | undefined {
    const absPath = resolveRecordedFilePath(
      filePath,
      this.revertPathRoots(),
      defaultTasksDir()
    );
    return sha256OfFile(absPath);
  }

  /**
   * The digest the file-revert endpoint expects for a change record.
   *
   * A record carries the digest taken while it was recorded, so the engine can
   * tell "the user edited this file after the panel showed it" apart from
   * "restore as reviewed". Records rebuilt from an earlier session have no
   * such capture — the panel rebuilt them against the file's current contents,
   * so their digest is taken now. `undefined` means the revision cannot be
   * proved, and the caller refuses rather than send a digest it never saw.
   */
  private expectedHashFor(change: FileChangeInfo): string | undefined {
    return change.expectedHash ?? this.hashCurrentFile(change.filePath);
  }

  /**
   * Record the revision a change was recorded from, at the moment it is
   * recorded — before the user can edit the file behind the panel's back.
   *
   * Best-effort by design: a file too large to hash cheaply, or one that cannot
   * be read, simply leaves the record without a digest, and `expectedHashFor`
   * falls back to the current bytes when the user acts on it.
   */
  private stampReviewedHash(change: FileChangeInfo): void {
    if (!change.callId) return;
    const absPath = resolveRecordedFilePath(
      change.filePath,
      this.revertPathRoots(),
      defaultTasksDir()
    );
    const hash = sha256OfFile(absPath, { maxBytes: MAX_EAGER_HASH_BYTES });
    if (hash === undefined) return;
    // "absent" is a claim that the panel saw a deletion. Any other missing
    // path is a resolution problem, not a fact about the file.
    if (hash === "absent" && change.changeType !== "deleted") return;
    change.expectedHash = hash;
  }

  /**
   * Turn an engine refusal into the sentence the user needs, and refresh what
   * the engine reported as stale. Returns true when it was handled here.
   *
   * A 409 is a decision, not a failure: the engine declines exactly because the
   * client cannot see whether a restore point exists, is current, or is allowed
   * by the thread's trust. Reporting it as "Revert failed: API error 409" hides
   * the one piece of guidance that resolves it.
   */
  private explainRevertRefusal(message: string, record: FileChangeInfo): boolean {
    if (message.includes("outside trusted mode")) {
      this.postMessage({ type: "info", message: t().revertUntrusted });
      return true;
    }
    if (message.includes("changed after the selected change record")) {
      // The engine refused because the file moved since the panel recorded it.
      // Re-read the bytes now and keep them on the record, so the next click is
      // the deliberate re-review the engine asks for rather than a digest
      // invented at request time.
      record.expectedHash = this.hashCurrentFile(record.filePath);
      this.postMessage({ type: "info", message: t().revertFileChanged });
      return true;
    }
    if (message.includes("already matches snapshot")) {
      this.postMessage({ type: "info", message: t().revertNothingToRevert });
      return true;
    }
    if (
      message.includes("restore point is unavailable") ||
      message.includes("belongs to another session")
    ) {
      this.postMessage({ type: "info", message: t().revertStaleRecord });
      return true;
    }
    if (message.includes("active turn") || message.includes("is not available")) {
      this.postMessage({ type: "info", message: t().revertBusy });
      return true;
    }
    if (message.includes("no bound session")) {
      this.postMessage({ type: "info", message: t().revertNoSnapshot });
      return true;
    }
    return false;
  }

  public async handleCompact(): Promise<void> {
    // No conversation on screen: the click has nothing to compact. Reported
    // rather than dropped, because a silent no-op reads as a broken button.
    if (!this.currentThread) {
      this.postMessage({ type: "info", message: t().compactNoThread });
      return;
    }
    // A compaction is itself a turn and the runtime refuses a second one on a
    // busy thread. Refusing here turns an inevitable engine error into the
    // guidance the user needs (Stop first), and saves a doomed round trip.
    if (this.currentTurnId) {
      this.postMessage({ type: "info", message: t().compactRefusedActiveTurn });
      return;
    }
    try {
      const result = await this.api.compactThread(this.currentThread.id);
      // The runtime accepts the request and compacts asynchronously; the turn id
      // is what lets the event stream's completion report be told apart from a
      // conversation turn's. Never claim completion here — that arrives later.
      if (result?.turn?.id) {
        this.compactionTurns.add(result.turn.id);
      }
      this.postMessage({ type: "busy", active: true });
      this.postMessage({ type: "status", text: t().contextCompactionStarted });
    } catch (err) {
      this.postMessage({
        type: "error",
        message: formatError(t().compactFailed, err),
      });
    }
  }

  private async handleSlashCommand(command: string, args: string): Promise<void> {
    await this.slashHandler.handle(command, args);
  }

  /** Switch this thread's permission posture. Patches only
   *  `permission_posture` so the runtime derives `auto_approve` / `trust_mode`
   *  from the posture instead of the GUI sending stale cached booleans.
   *
   *  Thread-scoped on purpose: the startup default for *new* threads is a
   *  separate setting with its own dropdown group (`setDefaultPosture`), so a
   *  change here cannot silently move it. */
  private async handleSetPosture(posture: string): Promise<void> {
    const normalized = normalizePosture(posture);
    const wire = POSTURE_WIRE[normalized];

    let effective: PermissionPosture = normalized;
    let infoMessage: string;
    if (!this.currentThread) {
      // Threadless view (a new chat, or a saved session being viewed): the
      // startup default is the only scope a posture choice can move, and the
      // toast names it instead of letting the click land nowhere.
      await vscode.workspace.getConfiguration("brotherwhale").update(
        "defaultPermissionPosture",
        wire,
        vscode.ConfigurationTarget.Global,
      );
      this.postScopedDefaults();
      infoMessage = `No conversation yet — new threads will start with ${POSTURE_LABELS[normalized]}`;
    } else {
      try {
        const updated = await this.api.updateThread(this.currentThread.id, {
          permission_posture: wire,
        });
        this.currentThread = mergeThreadRecord(this.currentThread, updated, {
          permission_posture: wire,
        });
      } catch (err) {
        this.postMessage({
          type: "error",
          message: formatError("Failed to update permission posture", err),
        });
      }
      effective = postureFromThread(this.currentThread);
      infoMessage = `Permission posture changed to ${POSTURE_LABELS[effective]}`;
    }
    this.postMessage({
      type: "settingsUpdated",
      mode: normalizeMode(this.currentThread?.mode || this.getCurrentMode()),
      posture: effective,
      model: this.currentThread?.model || this.getCurrentModel(),
      reasoningEffort: this.getCurrentReasoningEffort(),
    });
    this.postMessage({ type: "info", message: infoMessage });
  }

  /** Approve the plan produced in plan mode: switch the thread (and the
   *  startup default) to Act, then send a follow-up turn telling the agent
   *  the mode changed so it executes the plan already in the conversation.
   *  `prompt` is whatever the user had typed in the composer when they clicked:
   *  a plan is rarely executed verbatim, so that instruction rides along with
   *  the approval instead of forcing a separate send afterwards. */
  private async handleApprovePlan(prompt?: string): Promise<void> {
    // Normalized once: it is both the instruction for the Act turn and the
    // text handed back to the composer when the approval does not go through.
    const instruction = (prompt || "").trim();
    try {
      // Switch to Act through the same path as `/mode agent` so the config
      // default and the current thread stay in sync, then let the follow-up
      // turn start with the thread's now-Act mode.
      await this.handleSlashCommand("/mode", "agent");
      // `/mode` reports a failed thread PATCH by message only and returns
      // normally, so confirm the thread actually switched before executing:
      // sending the follow-up turn while it is still in Plan mode produces
      // another plan, under an "approve & execute" button that promised Act.
      if (this.currentThread && normalizeMode(this.currentThread.mode) !== "agent") {
        this.postMessage({ type: "error", message: t().planApproveModeFailed });
        this.restoreComposerText(instruction);
        return;
      }
      // Two shapes, because one sentence cannot serve both: with no user
      // input the proceed line is the whole instruction ("execute the plan
      // above"), but appending a user override to that imperative would put
      // two conflicting orders in one message. When the user wrote something,
      // the plan stops being the order and becomes the default that their
      // instruction takes precedence over.
      await this.handleSendMessage(
        instruction
          ? `${t().planApproveWithPrompt}\n\n${instruction}`
          : t().planApproveProceed
      );
    } catch (err) {
      this.postMessage({
        type: "error",
        message: formatError("Failed to approve plan", err),
      });
      // Restoring here can leave the text in the composer as well as in the
      // transcript if the turn had already started and only the send failed.
      // That is recoverable — losing the instruction is not.
      this.restoreComposerText(instruction);
    }
  }

  /** Hand text back to the composer after a send that never happened. The
   *  webview clears its own input the moment the plan-approve button is
   *  clicked, so anything that stops the Act turn has to give the text back:
   *  otherwise the failure costs the user their instruction as well as the
   *  turn. No-op when the composer was empty, and harmless for a webview that
   *  cleared nothing. */
  private restoreComposerText(text: string): void {
    if (!text) return;
    this.postMessage({ type: "setInputText", text });
  }

  private async handleApprovalDecision(
    approvalId: string,
    decision: "allow" | "deny",
    remember = false,
    rememberScope: "thread" | "workspace" = "thread"
  ): Promise<void> {
    try {
      await this.api.decideApproval(approvalId, decision, remember, rememberScope);
      // `remember` is a *session grant*, and it must not move the posture.
      //
      // An earlier Runtime promoted the whole thread to Full Access on
      // `remember=true`, and this client mirrored that locally — it had to,
      // because the engine then auto-resolved later calls and this surface
      // would have opened a dialog for a request the engine had already
      // answered. The Runtime no longer does that: `remember=true` records a
      // grant scoped to the tool and its argument class, and *leaves the
      // posture alone* (runtime_threads.rs, "session grant never changes
      // posture"; the note there is explicit that a mid-turn posture change
      // used to fail the very call it was approving).
      //
      // Mirroring the old behaviour is not merely stale, it is the hang: the
      // engine keeps prompting in Ask, while a local copy reading Full Access
      // drops every one of those requests on the floor before the dialog —
      // `handleRuntimeEvent`'s `approval.required` decides from this thread's
      // posture — so the turn stalls on an approval nothing can answer until
      // the thread is reloaded and the record is read from the engine again.
      // The grants are the engine's own state (approval.grant_added,
      // `approval_grants[]` on thread detail); nothing about them belongs in
      // this thread's posture.
      this.retireApproval(approvalId, decision === "allow" ? "running" : "error");
      this.postMessage({ type: "approvalResolved", approvalId, decision });
      await this.refreshActiveTaskDetail();
      await this.refreshTaskList();
    } catch (err) {
      this.postMessage({
        type: "error",
        message: formatError("Approval failed", err),
      });
    }
  }

  private showApprovalDialog(
    _approvalId: string,
    _toolName: string,
    _summary: string
  ): void {
    this.view?.show?.(true);
  }

  /** Find the request a webview message names, and which surface owns it. */
  private findPendingUserInput(inputId: string):
    | { pending: UserInputState; owner: "view" | "background" }
    | undefined {
    const viewPending = this.pendingUserInputs.get(inputId);
    if (viewPending) return { pending: viewPending, owner: "view" };
    const backgroundPending = this.backgroundUserInputs.get(inputId);
    if (backgroundPending) return { pending: backgroundPending, owner: "background" };
    return undefined;
  }

  private async handleUserInputSelect(
    inputId: string,
    questionId: string,
    _optionIdx: number,
    optionLabel: string
  ): Promise<void> {
    // Background threads register their pending inputs in a separate map
    // that survives view switches; the view's map is checked first.
    const found = this.findPendingUserInput(inputId);
    if (!found) return;
    const { pending, owner } = found;

    // One answer per question. The bar lets a pick be changed until the last
    // question is answered, and a change must *replace* that question's answer:
    // the runtime is handed `answers` as the reply, so two entries for one
    // question would arrive as two contradicting answers to the same question.
    pending.answers = pending.answers.filter(a => a.id !== questionId);
    pending.answers.push({
      id: questionId,
      label: optionLabel,
      value: optionLabel,
    });
    // A multi-select question is ticked, not answered: its picks are not final
    // until the confirm button names the whole set, so a click must not mark it
    // answered — that would let a request with one ticked option submit itself.
    const question = pending.questions.find(q => q.id === questionId);
    if (question && question.multi_select) return;
    pending.answeredQuestions.add(questionId);
    await this.submitUserInputIfComplete(inputId, pending, owner);
  }

  /** Commit a multi-select question: the ticked labels become its answers.
   *
   *  The runtime takes one answer per selected option under the same question
   *  id (crates/tui's multi-select view builds its response the same way), so
   *  the whole set replaces whatever partial picks earlier clicks recorded. */
  private async handleUserInputConfirm(
    inputId: string,
    questionId: string,
    labels: string[]
  ): Promise<void> {
    const found = this.findPendingUserInput(inputId);
    if (!found) return;
    const { pending, owner } = found;
    if (!Array.isArray(labels) || labels.length === 0) return;
    const question = pending.questions.find(q => q.id === questionId);
    // Only a multi-select question has a confirm step; a single-select one was
    // already answered by its click, and confirming it again would replace that
    // answer with a stale copy.
    if (!question || !question.multi_select) return;
    const offered = new Set((question.options || []).map(o => o.label));
    const values = labels.filter(label => offered.has(label));
    if (values.length === 0) return;

    pending.answers = pending.answers.filter(a => a.id !== questionId);
    for (const label of values) {
      pending.answers.push({ id: questionId, label, value: label });
    }
    pending.answeredQuestions.add(questionId);
    await this.submitUserInputIfComplete(inputId, pending, owner);
  }

  /** Send the reply once every question has an answer, and retire the request.
   *
   *  Shared by the click path and the confirm path so both finish a request
   *  the same way — the last question answered, whatever kind it was. */
  private async submitUserInputIfComplete(
    inputId: string,
    pending: UserInputState,
    owner: "view" | "background"
  ): Promise<void> {
    const allAnswered = pending.questions.every(q => pending.answeredQuestions.has(q.id));
    if (!allAnswered) return;
    try {
      await this.api.submitUserInput(pending.threadId, inputId, pending.answers);
      if (owner === "view") this.pendingUserInputs.delete(inputId);
      else this.backgroundUserInputs.delete(inputId);
      this.postMessage({
        type: "userInputResolved",
        inputId,
        cancelled: false,
        answers: pending.answers,
      });
      await this.refreshActiveTaskDetail();
      await this.refreshTaskList();
    } catch (err) {
      this.postMessage({
        type: "error",
        message: `${formatError("Failed to submit user input", err)}. Use /interrupt to clear the stuck turn.`,
      });
      if (owner === "view") this.pendingUserInputs.delete(inputId);
      else this.backgroundUserInputs.delete(inputId);
    }
  }

  private async handleUserInputCancel(inputId: string): Promise<void> {
    const pending = this.pendingUserInputs.get(inputId) ?? this.backgroundUserInputs.get(inputId);
    try {
      if (pending) {
        await this.api.submitUserInput(pending.threadId, inputId, []);
      }
    } catch {
      // ignore cancellation errors
    }
    this.pendingUserInputs.delete(inputId);
    this.backgroundUserInputs.delete(inputId);
    this.postMessage({
      type: "userInputResolved",
      inputId,
      cancelled: true,
    });
    this.postMessage({
      type: "info",
      message: "User input cancelled. The turn will be interrupted. Use /interrupt if needed.",
    });
    await this.refreshActiveTaskDetail();
    await this.refreshTaskList();
  }

  private diffContentStore = new Map<string, string>();
  private diffProviderDisposable: vscode.Disposable | null = null;

  private ensureDiffProvider(): void {
    if (this.diffProviderDisposable) return;

    const store = this.diffContentStore;
    const provider: vscode.TextDocumentContentProvider = {
      onDidChange: undefined,
      provideTextDocumentContent(uri: vscode.Uri): string {
        return store.get(uri.toString()) || "";
      },
    };
    this.diffProviderDisposable = vscode.workspace.registerTextDocumentContentProvider("brotherwhale-diff", provider);
  }

  /** Workspace folders of the open VSCode window, in VSCode's order. */
  private workspaceRoots(): string[] {
    return (vscode.workspace.workspaceFolders ?? [])
      .map((folder) => folder.uri.fsPath)
      .filter((root): root is string => !!root);
  }

  /**
   * Roots to try when resolving a path the runtime recorded, most specific
   * first: a viewed session's own workspace, then the open window's folders.
   */
  private recordedPathRoots(): string[] {
    const roots = [this.viewingSessionWorkspace, ...this.workspaceRoots()];
    return roots.filter((root, index): root is string => !!root && roots.indexOf(root) === index);
  }

  private async handleOpenDiff(filePath: string, diff?: string, changeIndex?: number): Promise<void> {
    try {
      const absPath = resolveRecordedFilePath(filePath, this.recordedPathRoots(), defaultTasksDir());

      const diffs = this.diffsForPath(filePath);
      // The webview sends the diff it is holding, keyed per rendered card. That
      // store is emptied whenever the conversation is rebuilt, so a click that
      // lands after the wipe reports no diff even though this extension still
      // holds the change: read it back by the index the row was drawn with.
      // Without this, Diff silently fell through to opening the file.
      const recorded = diff
        ?? (changeIndex !== undefined && changeIndex >= 0 ? diffs[changeIndex] : undefined);

      if (recorded) {
        this.ensureDiffProvider();

        let oldContent: string;
        let newContent: string;

        if (changeIndex !== undefined && changeIndex >= 0 && changeIndex < diffs.length) {
          // Reconstruct this change's own before/after from the file's later
          // changes: a record describes one change, so the diff that opened
          // must be that change's, not the file's running total.
          try {
            const currentUri = vscode.Uri.file(absPath);
            const doc = await vscode.workspace.openTextDocument(currentUri);
            const state = getDiffStateForIndex(diffs, doc.getText(), changeIndex);
            if (state) {
              oldContent = state.oldContent;
              newContent = state.newContent;
            } else {
              // Reconstruction failed, fall back to parsing diff
              const parsed = parseDiffToSides(recorded);
              oldContent = parsed.oldContent;
              newContent = parsed.newContent;
            }
          } catch {
            const parsed = parseDiffToSides(recorded);
            oldContent = parsed.oldContent;
            newContent = parsed.newContent;
          }
        } else {
          // No recorded index (a single change, or a card from a session whose
          // chain no longer lines up): read the file and reverse-apply it.
          try {
            const currentUri = vscode.Uri.file(absPath);
            const doc = await vscode.workspace.openTextDocument(currentUri);
            newContent = doc.getText();
            const reconstructed = reconstructOldContent(newContent, recorded);
            oldContent = reconstructed !== null ? reconstructed : parseDiffToSides(recorded).oldContent;
          } catch {
            const parsed = parseDiffToSides(recorded);
            oldContent = parsed.oldContent;
            newContent = parsed.newContent;
          }
        }

        const diffId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        const oldUri = vscode.Uri.parse(`brotherwhale-diff:${absPath}?old&id=${diffId}`);
        const newUri = vscode.Uri.parse(`brotherwhale-diff:${absPath}?new&id=${diffId}`);

        this.diffContentStore.set(oldUri.toString(), oldContent);
        this.diffContentStore.set(newUri.toString(), newContent);

        const title = `${path.basename(filePath)} (Diff)`;
        await vscode.commands.executeCommand("vscode.diff", oldUri, newUri, title);
      } else {
        // Nothing left to compare against. Opening the file here is what made
        // the Diff action lie about what it does, so say what happened instead.
        this.postMessage({ type: "info", message: t().diffUnavailable });
      }
    } catch (err) {
      this.postMessage({ type: "error", message: formatError("Failed to open diff", err) });
    }
  }

  private async handleOpenFile(filePath: string): Promise<void> {
    try {
      // The card carries the path the runtime recorded, which for file tools is
      // workspace-relative — resolving that against the task artifacts dir
      // alone reported every ordinary edit as "no longer available".
      const normalizedAbsPath = resolveRecordedFilePath(
        filePath,
        this.recordedPathRoots(),
        defaultTasksDir(),
      );
      const preview = this.textArtifactPreviewStore.get(filePath) || this.textArtifactPreviewStore.get(normalizedAbsPath);

      if (!fs.existsSync(normalizedAbsPath)) {
        if (preview) {
          const doc = await vscode.workspace.openTextDocument({
            content: preview.content,
            language: preview.language || "plaintext",
          });
          await vscode.window.showTextDocument(doc);
          return;
        }
        void vscode.window.showWarningMessage(`Artifact file is no longer available: ${filePath}`);
        return;
      }

      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(normalizedAbsPath));
      await vscode.window.showTextDocument(doc);
    } catch (err) {
      this.postMessage({ type: "error", message: formatError("Failed to open file", err) });
    }
  }

  private async handleOpenExternal(url: string): Promise<void> {
    try {
      if (!url) {
        return;
      }
      await vscode.env.openExternal(vscode.Uri.parse(url));
    } catch (err) {
      this.postMessage({ type: "error", message: formatError("Failed to open link", err) });
    }
  }

  // ── SSE event stream ──

  private subscribeToEvents(): void {
    if (!this.currentThread) return;
    this.eventController?.abort();
    // An explicit subscribe (a switch, a resumed turn) supersedes a retry that
    // was waiting to do the same thing.
    if (this.eventStreamRetryTimer) {
      clearTimeout(this.eventStreamRetryTimer);
      this.eventStreamRetryTimer = null;
    }
    // Whatever this replaces is no longer what a late error is about.
    const controller = this.api.streamEvents(
      this.currentThread.id,
      this.lastEventSeq,
      (event: RuntimeEvent) => {
        // Delivery is the proof that the stream is healthy: a conversation that
        // survived a drop and resumed has nothing left to report about it.
        this.eventStreamFailures = 0;
        this.eventStreamErrorReported = false;
        this.handleRuntimeEvent(event);
      },
      (err: Error) => this.handleEventStreamDrop(controller, err),
    );
    this.eventController = controller;
    this.eventControllerThreadId = this.currentThread.id;
  }

  /** A live stream dropped.
   *
   *  These are ordinary: the runtime recycles idle connections, a laptop sleeps
   *  and wakes, an engine is restarted under this window. None of them is news
   *  the reader has to act on — the conversation is on screen and its history
   *  is on disk — and the stream resumes from `lastEventSeq`, so the events
   *  that landed while it was down are replayed by the runtime rather than
   *  missed. Dropping the stream silently and reopening it is what the
   *  background watchers already do.
   *
   *  So a drop is retried, not announced. Only a run of failures long enough
   *  that the panel is plainly not receiving anything is reported, and even
   *  then the retry keeps going: a runtime that comes back should reattach
   *  without the reader having to reopen the view. */
  private handleEventStreamDrop(controller: AbortController, err: Error): void {
    // A stream this client replaced on purpose is not a drop, and its late
    // error names a thread the view has already left.
    if (this.eventController !== controller) return;
    this.eventController = null;
    this.eventStreamFailures += 1;
    if (this.eventStreamFailures >= ChatProvider.EVENT_STREAM_REPORT_AFTER) {
      // Once per outage: the retry below is still running, and an error per
      // attempt would turn a runtime that is down into a stream of them.
      if (!this.eventStreamErrorReported) {
        this.eventStreamErrorReported = true;
        this.postMessage({ type: "error", message: `Event stream error: ${err.message}` });
      }
    } else {
      // Retired, not reported: the retry below is the answer to it.
      this.debugLog(`event stream dropped (${err.message}); retrying`);
    }
    this.scheduleEventStreamRetry();
  }

  /** Reopen the stream for the conversation still on screen, after a delay that
   *  grows while it keeps failing. */
  private scheduleEventStreamRetry(): void {
    if (this.eventStreamRetryTimer) return;
    const delays = ChatProvider.EVENT_STREAM_RETRY_DELAYS_MS;
    const delay = delays[Math.min(this.eventStreamFailures - 1, delays.length - 1)] ?? delays[delays.length - 1];
    this.eventStreamRetryTimer = setTimeout(() => {
      this.eventStreamRetryTimer = null;
      void this.reopenEventStream();
    }, delay);
  }

  private async reopenEventStream(): Promise<void> {
    const threadId = this.eventControllerThreadId;
    // Nothing to watch: the view was closed, or a conversation was cleared.
    if (!threadId || this.currentThread?.id !== threadId) return;
    if (this.eventController) return;
    try {
      // The engine this client last talked to may be gone — a restart gives it
      // a new port — and the stream has to be opened against the one that is
      // running now. `ensureReady` starts one if none is, and syncs the port
      // and token this client will use.
      await this.api.ensureReady();
    } catch (err) {
      // A retry that could not even reach the engine is still a failed attempt:
      // counting it is what keeps the delay growing instead of hammering a
      // runtime that is not there yet.
      this.eventStreamFailures += 1;
      this.debugLog(`event stream retry: engine not ready (${getErrorMessage(err)})`);
      this.scheduleEventStreamRetry();
      return;
    }
    if (this.currentThread?.id !== threadId || this.eventController) return;
    this.subscribeToEvents();
  }

  /** Let go of a request the runtime has settled.
   *
   *  Both maps are checked: the view's and the background watcher's. When the
   *  request was still ours, the bar is retired here — this is the path that
   *  covers an answer given in the terminal or another window, which otherwise
   *  leaves a prompt on screen for a turn that has already moved on.
   *
   *  No message is posted for a request this client no longer holds: our own
   *  submit already retired the bar and posted its resolution, and a second
   *  `userInputResolved` would clear another request's status line. */
  private retireAnsweredUserInput(event: RuntimeEvent): void {
    const pl = event.payload as { id?: string; input_id?: string };
    const inputId = pl.input_id || pl.id;
    if (!inputId) return;
    const heldView = this.pendingUserInputs.delete(inputId);
    const heldBackground = this.backgroundUserInputs.delete(inputId);
    if (!heldView && !heldBackground) return;
    this.postMessage({
      type: "userInputResolved",
      inputId,
      cancelled: event.event === "user_input.canceled",
    });
  }

  private handleRuntimeEvent(event: RuntimeEvent): void {
    this.lastEventSeq = event.seq;

    // A request leaving the runtime is bookkeeping about a prompt, not about a
    // turn, and it is handled before the stale-turn guard below: an answer can
    // land while a later turn is running, and dropping it as "stale" would
    // leave this client holding a request nobody is waiting on — which the
    // rebuild path would then redraw as a question that can never be answered.
    if (event.event === "user_input.answered" || event.event === "user_input.canceled") {
      this.retireAnsweredUserInput(event);
      return;
    }

    // Drop stale events from a previous turn. SSE is ordered within a single
    // connection, but a delayed turn.completed for turn A can arrive after
    // turn B has started (e.g. across reconnects or buffered chunks). Without
    // this guard the stale turn.completed would clobber currentTurnId (set to
    // null) so every subsequent item event for turn B gets dropped by the old
    // `currentTurnId` truthiness check — the root cause of "agent responds
    // with the previous message" in multi-turn chats.
    //
    // We intentionally do NOT require currentTurnId to be set before routing
    // item events: the backend (runtime_threads.rs::start_turn) emits the
    // first item events before the HTTP response carrying the turn id reaches
    // us. Routing by lastMsg instead of currentTurnId means those early
    // deltas are appended to the new assistant message instead of being
    // dropped on the floor.
    if (event.turn_id && this.currentTurnId && event.turn_id !== this.currentTurnId) {
      this.debugLog(
        `[handleRuntimeEvent] dropping stale event seq=${event.seq} ` +
        `type=${event.event} turn=${event.turn_id} (current=${this.currentTurnId})`
      );
      return;
    }

    if (event.item_id) {
      this.handleItemEvent(event);
    }

    try {
    switch (event.event) {
      case "turn.workspace_snapshot": {
        // The engine took a workspace restore point for the running turn. A
        // `post_tool` receipt closes one call's span and names the paths that
        // changed in it — the only record a shell command's own writes leave
        // behind. Receipts for calls this client does not know to be commands
        // are ignored downstream (`noteCallSnapshot`), so a file tool's
        // receipt is never read as a command's span.
        const pl = event.payload as Partial<WorkspaceSnapshotRef>;
        if (pl.kind === "post_tool" && pl.tool_call_id) {
          this.noteCallSnapshot(
            pl.tool_call_id,
            { threadId: this.currentThread?.id, turnId: event.turn_id },
            pl.changed_paths
          );
        }
        break;
      }

      case "turn.lifecycle": {
        const pl = event.payload as { status?: string };
        if (pl.status === "completed") break;
        if (pl.status === "running" || pl.status === "in_progress") {
          this.startPeriodicTaskRefresh();
          // Server-initiated turns (goal kickoff/continuation, agent mail)
          // have no preceding user message in this.messages, so the item
          // router would drop their assistant output. Ensure a streaming
          // placeholder exists so the work is visible instead of the goal
          // appearing to stay "active" without running. The envelope names the
          // turn, so this cannot open a second change group for a turn whose
          // group a history rebuild already made.
          this.ensureAssistantPlaceholderForExternalTurn(
            event.turn_id ?? this.currentTurnId ?? undefined,
          );
          this.scheduleThreadListRefresh();
        }
        this.postMessage({ type: "status", text: `Turn: ${pl.status || "unknown"}` });
        break;
      }

      case "turn.usage": {
        // One model call's receipt. The runtime reports usage per call, not
        // only per turn, so a long agentic turn can show what it has spent
        // and how full the window already is instead of standing still until
        // it ends. Everything here is display-only: `turn.completed` drops
        // this figure and the settled totals replace it.
        const threadId = event.thread_id || this.currentThread?.id;
        if (!threadId) break;
        this.accumulateStepReceipt(threadId, event.turn_id ?? null, event.payload as StepUsageReceipt);
        this.sendSessionStats();
        this.publishContextUsage();
        break;
      }

      case "turn.completed": {
        const pl = event.payload as { turn?: TurnRecord; recovered?: boolean };
        // A compaction turn is not a conversation turn: it must not finalize
        // the last answer standing in the transcript, nor stamp the
        // compaction's usage (and, in Plan mode, a plan-approval action) onto
        // it. Drained here so the set cannot grow without bound.
        const isCompactionTurn =
          !!pl.turn?.id && this.compactionTurns.delete(pl.turn.id);
        // The turn is over, so its length is settled: the engine measured it,
        // and rolling it into the session's total is what makes the status
        // bar's worked clock keep ticking across turns instead of restarting.
        // Every terminal turn counts — a failed or interrupted one was still
        // time the model spent, and so was a compaction — but only once, and
        // only when the record can say how long it ran.
        const turnDuration = this.rollTurnDuration(pl.turn);
        this.currentTurnId = null;
        if (pl.turn?.usage) {
          const u = pl.turn.usage;
          this.lastInputTokens = u.input_tokens;
          this.lastOutputTokens = u.output_tokens;
          this.lastCacheHitTokens = u.prompt_cache_hit_tokens ?? 0;
          this.lastCacheMissTokens = u.prompt_cache_miss_tokens ?? Math.max(0, u.input_tokens - (u.prompt_cache_hit_tokens ?? 0));
          this.totalInputTokens += u.input_tokens;
          this.totalOutputTokens += u.output_tokens;
          this.totalTokens += u.input_tokens + u.output_tokens;
          // This turn's own receipts are now represented by the record above
          // and, a moment later, by the settled totals; carrying the live
          // sum alongside either would count the same tokens twice.
          this.clearLiveTurnUsage(event.thread_id || this.currentThread?.id);
          // Cost comes from the TUI runtime (recorded-time provider rates),
          // not a client-side rate table. Fire-and-forget: the totals are
          // SET from the server response, so a delayed fetch can never
          // double-count, and the monotonic high-water mark keeps the
          // display stable meanwhile.
          void this.refreshThreadUsage();
        } else {
          // A turn that recorded nothing still ends: its provisional steps,
          // if any, described work no settled total will ever include.
          this.clearLiveTurnUsage(event.thread_id || this.currentThread?.id);
          this.sendSessionStats();
        }

        // The next prompt's reading: once the turn has settled the engine is
        // idle again, and its estimate now covers the answer that just
        // landed — which is the input the next turn will send, and so the
        // number the reasoning shows while that turn runs. Read whether or not
        // the turn recorded usage: a failed or interrupted turn still leaves
        // a conversation whose size the chip should describe.
        void this.refreshThreadContext();

        // The model's `remember` tool captures candidates while the turn runs,
        // so the panel's list is stale the moment one lands. Read it once the
        // turn has settled, which is also when the transcript stops moving.
        void this.refreshMemoryPanel();

        // TUI emits turn.completed for ALL terminal turn states
        // (completed / interrupted / failed) — it never emits
        // "turn.failed" or "turn.interrupted" (see runtime_threads.rs:3492).
        // Determine the effective status from the turn record.
        const turnStatus = pl.turn?.status || "completed";
        const isTerminalError = turnStatus === "failed" || turnStatus === "interrupted";

        // Safety net: finalize any toolCalls still "running" or
        // "awaiting_approval".  If their item.completed/item.failed/
        // item.interrupted events were missed (or never sent because the
        // turn was interrupted mid-execution), the toolCall would stay
        // "running" forever and the UI would freeze on "⟳ running...".
        // This mirrors the TUI's own cleanup in runtime_threads.rs:3395.
        // Scan ALL messages, not just the last one: a mid-turn steer splits
        // the turn into multiple assistant segments, and a tool started in
        // an earlier segment can still be running when the turn ends.
        const lastMsg = this.messages[this.messages.length - 1];
        // Every ending but a clean one leaves the calls with no result of
        // their own. `canceled` is included: the engine settles a canceled
        // turn's calls too, and they must not read as a tool that broke.
        const endedBadly =
          turnStatus === "failed" || turnStatus === "interrupted" || turnStatus === "canceled";
        const turnReason = (pl.turn?.error || "").trim();
        for (const msg of this.messages) {
          if (!msg.toolCalls) continue;
          for (let i = 0; i < msg.toolCalls.length; i++) {
            const tc = msg.toolCalls[i];
            if (tc.status === "running" || tc.status === "awaiting_approval") {
              tc.approvalId = undefined;
              if (endedBadly) {
                // No answer ever arrived. The reason is the turn's, and the
                // ending is the turn's status — not a generic "error" with
                // the word "Interrupted" printed as the tool's output.
                this.settleEndedToolCall(tc, { status: turnStatus }, turnReason);
              } else {
                tc.status = "complete";
              }
              this.postToolCallUpdate(msg.id, i, tc);
            }
          }
        }
        // A call the engine settled before it answered keeps its own arguments
        // and no reason; the turn that ended it has one. The live
        // `item.failed` envelope often carries none, so this is where those
        // cards finally learn why they stopped — and only those: a card from
        // an earlier turn keeps whatever reason its own turn gave it.
        if (endedBadly && turnReason) {
          const settledHere: ToolCallInfo[] = [];
          for (const [tc, settledTurn] of this.endedToolCards) {
            if (settledTurn !== (event.turn_id ?? "")) continue;
            settledHere.push(tc);
            if (tc.output || tc.failureReason) continue;
            tc.terminalState = tc.terminalState ?? (toolTerminalState(turnStatus) ?? "failed");
            tc.failureReason = turnReason;
            const row = this.findToolCallRowFor(tc);
            if (row) this.postToolCallUpdate(row.msg.id, row.idx, tc);
          }
          for (const tc of settledHere) this.endedToolCards.delete(tc);
        }
        // Clear pending approvals and active items for this turn.
        this.pendingApprovals.clear();
        this.announcedApprovals.clear();
        this.activeItems.clear();

        // The cue belongs to an ending that just happened. A completed turn
        // rings the success chime; a failed one — a dead network, a refused
        // key — rings the failure cue, so the user hears which kind of
        // ending it was. An interrupted turn stays silent: the user ended it
        // themselves. A compaction pass is not a conversation turn, and a
        // turn whose ending the runtime *recovered* (it died before
        // publishing one) is history, not news. TUI parity —
        // `notification_delivery.rs` prepares a sound only for a freshly
        // completed `RuntimeTurnStatus::Completed` turn; the failure cue is
        // the GUI's addition.
        if (turnStatus === "completed" && !isCompactionTurn && !pl.recovered) {
          this.playCompletionCue();
        } else if (turnStatus === "failed" && !isCompactionTurn && !pl.recovered) {
          this.playCompletionCue("failed");
        }

        if (!isCompactionTurn && lastMsg?.role === "assistant") {
          // The bubble closes this turn, so it carries the turn's own length —
          // stamped on the message this host holds as well as on the payload,
          // so a later re-render draws the same line the finalize message
          // just drew (the same rule `branchTurnId` follows).
          lastMsg.durationMs = turnDuration ?? lastMsg.durationMs;
          // The instant the answer finished, from the engine's own
          // `TurnRecord.ended_at`. A runtime that recovered the turn before it
          // could publish one has no record to read, and this client just saw
          // the ending — so now is the honest fallback, not an absent stamp.
          lastMsg.completedAt = turnInstantMs(pl.turn?.ended_at) ?? Date.now();
          // TUI parity (flush_active_cell): a streaming placeholder that
          // never received output (steer raced the turn end, or the model
          // returned nothing) is discarded, not finalized as an empty
          // bubble. loadHistory skips empty segments the same way, so the
          // live view and the reloaded view stay consistent.
          const isEmpty = lastMsg.status === "streaming" && !lastMsg.content
            && !lastMsg.thinking && !(lastMsg.toolCalls && lastMsg.toolCalls.length > 0)
            && !(lastMsg.blocks && lastMsg.blocks.length > 0);
          if (isEmpty) {
            this.messages.pop();
            // messageComplete is the webview's streaming-end signal (clears
            // the streaming flag, spinner timeout, and status bar); it is
            // sent even though the node is removed right after, because
            // removeMessage alone would leave the status bar stuck on
            // "streaming".
            this.postMessage(
              finalizeAssistantMessage(lastMsg, isTerminalError ? "error" : "complete", {
                usage: pl.turn?.usage,
                durationMs: lastMsg.durationMs,
                workedSecs: this.cumulativeTurnSecs,
              }),
            );
            this.postMessage({ type: "removeMessage", messageId: lastMsg.id });
          } else {
            // The bubble now closes the turn: keep the anchor on the message
            // this host holds as well as on the payload, so a later re-render
            // from `this.messages` draws the same row the finalize message
            // just drew.
            lastMsg.branchTurnId = pl.turn?.id;
            const payload = finalizeAssistantMessage(
              lastMsg,
              isTerminalError ? "error" : "complete",
              {
                usage: pl.turn?.usage,
                // The turn's own length, drawn on the meta line under the
                // answer. Carried in the payload because the live bubble is
                // updated from this message, not re-read from `this.messages`.
                durationMs: lastMsg.durationMs,
                // When it finished, beside how long it took. The meta line under
                // the answer draws both, so the transcript reads as a timeline
                // (12:41 → 12:44) rather than a list of lengths.
                completedAt: lastMsg.completedAt,
                // The session's finished work, now including this turn: the
                // clock under the answer stops with this message, so the
                // session reading must not wait for a stats round trip to
                // account for the turn that just ended.
                workedSecs: this.cumulativeTurnSecs,
                // The row itself is drawn from this payload — without it, a
                // turn sent in this session would offer no branch point until
                // the conversation was reopened, which is the case where
                // branching is most wanted.
                branchTurnId: lastMsg.branchTurnId,
                // In plan mode a successfully completed turn is the plan the
                // agent just produced; surface an "approve & execute" action
                // so the user can switch to Act and continue in one click.
                // The turn's own mode decides (the thread's may have moved on
                // since), but that is still "ran in Plan mode", not "is a
                // plan": the runtime reports nothing that marks a message as
                // *a plan* and Plan mode produces ordinary prose, so an answer
                // given in Plan mode offers the action too.
                planApproval: !isTerminalError && this.turnMode(pl.turn) === "plan",
              },
            );
            this.postMessage(payload);
          }
        }
        // A turn that failed has a reason, and the transcript used to keep it
        // to itself: the answer's bubble stopped on "error" with nothing to
        // read, so a provider refusal — quota exhausted, a dead network — was
        // indistinguishable from a model with nothing to say. The runtime
        // records the reason on the turn (and as an `error` item, which is what
        // a reload reads: see loadHistory), so the live half goes out as the
        // same banner every other failure this client reports already uses.
        if (turnStatus === "failed" && !isCompactionTurn) {
          const reason = (pl.turn?.error || "").trim();
          this.postMessage({ type: "error", message: reason || t().turnFailed });
        }
        // Auto-save session after each completed turn (mirrors TUI's
        // build_session_snapshot → SessionSnapshot). Same thread always
        // saves to the same session via PUT with session_id.
        if (this.activeTurnMode?.turnId === pl.turn?.id) this.activeTurnMode = null;
        this.autoSaveSession();
        this.refreshSessionList();
        this.stopPeriodicTaskRefresh();
        this.refreshTaskList();
        this.refreshWorkPanel();
        // Refresh the thread list too so running badges / groups update when
        // the current thread's turn ends.
        this.scheduleThreadListRefresh();
        // The runtime writes goal usage back at the terminal-turn boundary,
        // so re-fetch the goal to surface updated tokens_used/status instead
        // of leaving the panel on its pre-turn value.
        void this.refreshGoal();
        // A memo parked as automatic was waiting for exactly this moment: the
        // turn above it has ended and the engine is idle again. Issued last so
        // it runs against a transcript and a queue that are already settled.
        void this.drainAutoQueuedPrompt();
        break;
      }

      case "approval.required": {
        const pl = event.payload as Record<string, unknown>;
        const request = pl.request as Record<string, unknown> | undefined;
        const approvalId = (request?.approval_id as string) || (pl.approval_id as string) || (pl.id as string);
        // `tool_call_id` is the key the runtime documents for this correlation,
        // and the provider's call id is what it holds. The nested `call_id` is
        // the older shape of the same field, so it is accepted first for a
        // payload that still uses it. What is deliberately absent is the
        // approval's own `id`: reading that here correlated the request with a
        // value that is in no map, so the tool row was never found and the card
        // landed on whichever call happened to be running.
        const callId =
          (request?.call_id as string) ||
          (pl.tool_call_id as string) ||
          (pl.call_id as string);
        const toolName = (request?.tool_name as string) || (pl.tool_name as string) || "unknown";
        const toolInput = (request || pl) as Record<string, unknown>;
        if (!approvalId) break;

        // Only Ask reaches a client: the engine resolves the other postures
        // itself (Full Access auto-approves, Auto-Review auto-denies) and emits
        // the decision along with the request, so there is nothing to answer.
        // Ask registers a waiter and nothing but this client can answer it.
        // Decide from the posture for the same reason the engine does — the
        // legacy auto_approve / trust_mode bits outlive a posture switch
        // (handleSetPosture patches permission_posture alone), so a thread that
        // was in Full Access, or once remembered an allow, still reports
        // auto_approve: true while the engine is waiting on a dialog that this
        // guard would drop.
        const posture = this.currentThread ? postureFromThread(this.currentThread) : "ask";
        if (posture !== "ask") {
          break;
        }

        const lastMsg = this.messages[this.messages.length - 1];
        let tc: ToolCallInfo | undefined;
        let tcIdx: number | undefined;
        let tcMsg: ChatMessage | undefined = lastMsg;
        if (callId) {
          const active = this.activeItems.get(callId);
          if (active?.toolCallIdx !== undefined) {
            tcMsg = this.resolveActiveMessage(active, lastMsg);
            tcIdx = active.toolCallIdx;
            tc = tcMsg?.toolCalls?.[tcIdx];
          }
        }
        if (!tc && tcMsg?.toolCalls) {
          tc = tcMsg.toolCalls.find((t) => t.status === "running");
          if (tc) tcIdx = tcMsg.toolCalls.indexOf(tc);
        }

        // Safety net: if the tool call is already complete, the TUI has
        // already auto-approved and finished it.  Showing an approval
        // dialog now would freeze the UI (no approval.decided will arrive).
        if (tc && tc.status === "complete") {
          break;
        }

        // This is the one state the turn cannot leave without the user, and the
        // card can sit in a panel they are not looking at — so it rings the
        // attention cue, like an ending rings its own. A re-delivered event for
        // a request already announced here is the same request, not a second
        // one: the id set is what tells them apart.
        if (!this.announcedApprovals.has(approvalId)) {
          this.announcedApprovals.add(approvalId);
          this.playCompletionCue("attention");
        }

        const actualInput = tc?.input || toolInput;
        const summary = buildApprovalSummary(toolName, actualInput);

        // Same pause, same unrendered answer: the turn waits here too, so the
        // markdown written above the card is rendered before the card lands.
        this.renderSpokenBlocks(tcMsg?.id ?? lastMsg?.id);

        if (tc) {
          tc.status = "awaiting_approval";
          tc.approvalId = approvalId;
          tc.displayName = friendlyToolName(toolName);
          tc.approvalSummary = summary;
          this.pendingApprovals.set(approvalId, tc);
        }
        this.postMessage({
          type: "approvalRequired",
          // `tcMsg`, not `lastMsg`: `toolCallIdx` is an index into whichever
          // message owns the row, and a mid-turn steer splits the turn into
          // segments — so the row can live on an earlier message than the one
          // last in the transcript. The webview keys the card by this pair
          // (`tc-<messageId>-<toolCallIdx>`), and pairing one message's id with
          // another message's index would point it at the wrong row.
          messageId: tcMsg?.id ?? lastMsg?.id,
          toolCallIdx: tcIdx,
          approvalId,
          toolName: friendlyToolName(toolName),
          rawToolName: toolName,
          toolInput: actualInput,
          summary,
        });

        this.showApprovalDialog(approvalId, toolName, summary);
        break;
      }

      case "approval.decided": {
        const pl = event.payload as {
          approval_id?: string;
          decision?: string;
          remember?: boolean;
        };
        const approvalId = pl.approval_id;
        if (!approvalId) break;
        // `remember` is deliberately not mirrored onto this thread. It is a
        // session grant scoped to the tool and its argument class, and the
        // Runtime leaves the posture alone (see handleApprovalDecision).
        // Setting the legacy `auto_approve` here was enough on its own to
        // break that: `postureFromThread` falls back to `auto_approve` when a
        // record carries no `permission_posture`, so a grant would have
        // re-read as Full Access on a legacy thread and silenced every later
        // request — the same hang by the other door.
        this.retireApproval(approvalId, pl.decision === "allow" ? "running" : "error");
        this.postMessage({
          type: "approvalResolved",
          approvalId,
          decision: pl.decision || "deny",
        });
        break;
      }

      case "approval.timeout": {
        const pl = event.payload as {
          approval_id?: string;
          timeout_secs?: number;
        };
        const approvalId = pl.approval_id;
        if (!approvalId) break;
        this.retireApproval(approvalId, "error");
        this.postMessage({
          type: "approvalResolved",
          approvalId,
          decision: "deny",
        });
        this.postMessage({
          type: "error",
          message: `Approval timed out after ${pl.timeout_secs || 30}s — tool call was denied automatically`,
        });
        break;
      }

      case "sandbox.denied": {
        // Informational: TUI denied a tool call due to sandbox policy
        // (see runtime_threads.rs:3274).  The engine subsequently calls
        // deny_tool_call which produces item.completed/item.failed —
        // here we just surface the denial reason to the user so they
        // understand why the tool was rejected.
        const pl = event.payload as {
          tool_id?: string;
          tool_name?: string;
          reason?: string;
        };
        const toolName = pl.tool_name || "unknown";
        const reason = pl.reason || "sandbox policy";
        this.postMessage({
          type: "status",
          text: `${toolName} denied by sandbox: ${reason}`,
        });
        break;
      }

      case "user_input.required": {
        const pl = event.payload as {
          id?: string;
          request?: {
            questions?: Array<{
              header: string;
              id: string;
              question: string;
              options: Array<{ label: string; description: string }>;
            }>;
          };
        };
        const inputId = pl.id;
        const questions = pl.request?.questions;
        if (!inputId || !questions) break;

        const lastMsg = this.messages[this.messages.length - 1];
        let messageId: string | undefined;
        if (event.item_id) {
          const active = this.activeItems.get(event.item_id);
          if (active) {
            messageId = active.msgId;
          }
        }
        if (!messageId) {
          messageId = lastMsg?.id;
        }

        // The prompt is about to sit under the answer it is asking about, so
        // that answer is drawn as markdown first: the turn is blocked here and
        // will not reach `messageComplete` until the reader replies.
        this.renderSpokenBlocks(messageId);

        // A re-delivered event for a question already held here is the same
        // request, so it is not a second reason to ring.
        const isNewInput = !this.pendingUserInputs.has(inputId);
        this.pendingUserInputs.set(inputId, {
          threadId: event.thread_id,
          turnId: event.turn_id ?? undefined,
          questions,
          answers: [],
          answeredQuestions: new Set(),
        });
        // A question is the user's turn to speak: it rings the attention cue so
        // an answer the turn is blocked on is not missed from another window.
        if (isNewInput) this.playCompletionCue("attention");
        this.postMessage({
          type: "userInputRequired",
          messageId,
          inputId,
          questions,
        });
        break;
      }
    }
    } catch (err) {
      this.debugLog(`handleRuntimeEvent error on ${event.event}: ${getErrorMessage(err)}`);
    }
  }

  /** Resolve the message an active item belongs to. Mid-turn steers split a
   *  turn into multiple assistant segments, so an item started before a
   *  steer must keep routing its events to its original (earlier) segment —
   *  `messages[last]` is only correct for items started after the steer. */
  private resolveActiveMessage(
    active: { msgId?: string } | undefined,
    fallback: ChatMessage | undefined,
  ): ChatMessage | undefined {
    if (!active?.msgId) return fallback;
    return this.messages.find((m) => m.id === active.msgId) ?? fallback;
  }

  /** Ensure a streaming assistant placeholder exists for a server-initiated
   *  turn (goal kickoff/continuation, agent mail). Without it, `handleItemEvent`
   *  drops the turn's assistant output because there is no preceding user
   *  message in `this.messages`. */
  private ensureAssistantPlaceholderForExternalTurn(turnId?: string): void {
    const lastMsg = this.messages[this.messages.length - 1];
    if (lastMsg && lastMsg.role === "assistant" && lastMsg.status === "streaming") {
      return;
    }
    this.activeItems.clear();
    this.currentTextBlockIdx = -1;
    this.currentThinkingBlockIdx = -1;
    // A turn the runtime started (a goal kickoff, an agent mail): it is a turn
    // of this session like any other and gets its own change group. Its label
    // stays empty — the client never saw the prompt that started it, and
    // guessing one would misattribute the changes below it. Named by its turn
    // id when we have one, so reopening this thread mid-turn (which rebuilds
    // the group from history) does not get a second section for the same turn.
    this.beginChangeTurn(undefined, undefined, turnId);
    const assistantMsg: ChatMessage = {
      id: `assistant-${Date.now()}`,
      role: "assistant",
      content: "",
      status: "streaming",
      timestamp: Date.now(),
      toolCalls: [],
      blocks: [],
    };
    this.messages.push(assistantMsg);
    this.postMessage({ type: "addMessage", message: assistantMsg });
  }

  /** The one line a compaction contributes to the transcript.
   *
   *  The engine's own text is the source of truth in both directions: the live
   *  `item.completed` payload and the persisted turn item carry the same string,
   *  so the reloaded transcript shows exactly what the live view reported. It
   *  also names what the pass actually did (messages and tokens before/after,
   *  coverage) — detail a client-side template could not reconstruct.
   */
  private static compactionNoteText(
    item: { summary?: string | null; detail?: string | null } | undefined,
    fallback: string
  ): string {
    return (item?.detail || item?.summary || "").trim() || fallback;
  }

  /** Report a manual context compaction in the conversation window.
   *
   *  Both ends are worth showing: the process (the click was accepted and the
   *  pass is running) and the result. There is no stream to show — the engine's
   *  summarizer is one non-streaming call (a partial summary is deliberately
   *  never accepted), so it publishes started and then the outcome, nothing in
   *  between. The activity is therefore carried by the status bar's indicator,
   *  and the outcome line by the engine's own text.
   */
  private reportManualCompaction(
    event: RuntimeEvent,
    envelope: {
      item?: { summary?: string; detail?: string };
    }
  ): void {
    if (event.event === "item.started") {
      this.postMessage({ type: "busy", active: true });
      this.postMessage({ type: "info", message: t().contextCompactionStarted });
      return;
    }
    if (event.event === "item.completed") {
      // The summary body needs one more read (the engine keeps it on the thread
      // record, not in this event), so the result line is posted from there.
      void this.reportCompactionCompleted(envelope);
      return;
    }
    if (event.event === "item.failed") {
      this.postMessage({
        type: "error",
        message: formatError(
          t().compactFailed,
          envelope.item?.detail || envelope.item?.summary || ""
        ),
      });
      // The bar keeps the engine's own failure line, which it publishes for
      // this path — no text reset here, or the diagnosis would be wiped.
      this.postMessage({ type: "busy", active: false });
      return;
    }
    // item.canceled / item.interrupted: the conversation was never changed and
    // the engine publishes no status for it, so the bar is the one thing left
    // claiming the pass is still running.
    this.postMessage({ type: "busy", active: false });
    this.postMessage({ type: "status", text: t().ready });
  }

  /** Post the result line, carrying the handoff summary the engine committed.
   *
   *  The summary is a second read — the engine stores it on the thread record
   *  (`merge_summary_into_prompt`), not in the completion event — so a failure
   *  there must not cost the user the outcome: the result line is the report,
   *  the body is what makes it auditable.
   */
  private async reportCompactionCompleted(envelope: {
    item?: { summary?: string; detail?: string };
  }): Promise<void> {
    // Resolved before the first await, deliberately: the event belongs to the
    // thread that was on screen when it arrived, and the view may have moved on
    // by the time the read comes back. Reading it later would report another
    // conversation's handoff against this one.
    const threadId = this.currentThread?.id ?? null;
    let summary: string | null = null;
    try {
      summary = await this.readCompactionSummary(threadId);
    } catch (err) {
      this.debugLog(`compaction summary unavailable: ${getErrorMessage(err)}`);
    }
    this.postMessage({
      type: "info",
      message: ChatProvider.compactionNoteText(envelope.item, t().contextCompacted),
      ...(summary ? { compactionSummary: summary } : {}),
    });
    this.endCompactionActivity();
  }

  /** The handoff summary the engine holds for `threadId`, if any. */
  private async readCompactionSummary(threadId: string | null): Promise<string | null> {
    if (!threadId) return null;
    const thread = await this.api.getThread(threadId);
    return extractCompactionSummary(thread?.system_prompt);
  }

  /** Stop the status bar's activity indicator and settle its text.
   *
   *  The engine emits no status on a successful compaction, so without this the
   *  bar would keep claiming work that is over.
   */
  private endCompactionActivity(): void {
    this.postMessage({ type: "busy", active: false });
    this.postMessage({ type: "status", text: t().ready });
  }

  private handleItemEvent(event: RuntimeEvent): void {
    const itemId = event.item_id!;
    // Compaction rewrote the conversation, so every context reading taken
    // before it describes a prompt that no longer exists — including this
    // turn's billed-prompt receipts, which measured the pre-compaction input.
    // Drop the chip rather than keep a number the engine will contradict; the
    // reading taken when the turn settles repaints it. Checked before the
    // compaction report below so a manual compaction (which returns early) is
    // covered too.
    if (
      event.event === "item.completed" &&
      (event.payload as { item?: { kind?: string } }).item?.kind === "context_compaction"
    ) {
      this.clearContextEstimate();
    }
    // A manual compaction publishes itself as a `context_compaction` item. Its
    // outcome is the only thing that tells the user the click did something, so
    // it is handled before the assistant-routing guard below: a compaction can
    // land on a thread whose transcript is empty or ends on a user message, and
    // the report must not be dropped for that. Auto compactions are the
    // engine's own housekeeping and keep the generic status-only treatment.
    const envelope = event.payload as {
      item?: { kind?: string; summary?: string; detail?: string };
      auto?: boolean;
    };
    if (envelope.item?.kind === "context_compaction" && !envelope.auto) {
      // Remember the turn here as well as at the accepted call: a compaction
      // another client started (the TUI against the same runtime, or one whose
      // 202 this view never saw) still has to be kept out of the conversation
      // turn's completion handling below.
      if (event.turn_id) this.compactionTurns.add(event.turn_id);
      this.reportManualCompaction(event, envelope);
      return;
    }

    const lastMsg = this.messages[this.messages.length - 1];
    if (!lastMsg || lastMsg.role !== "assistant") return;

    switch (event.event) {
      case "item.started": {
        const pl = event.payload as {
          item?: { kind?: string; id?: string; summary?: string; detail?: string };
          tool?: { id?: string; name?: string; input?: Record<string, unknown> };
        };
        const kind = pl.item?.kind;
        if (!kind || !itemId) break;

        // A card rebuilt from history may already stand for this item — a
        // queued call the rebuild drew as pending. Its start is that same call
        // beginning, not a second one: settle the existing card instead of
        // pushing a duplicate row under it.
        const rebuilt = this.activeItems.get(itemId);
        if (rebuilt?.toolCallIdx !== undefined) {
          const holder = this.resolveActiveMessage(rebuilt, lastMsg);
          const rebuiltCall = holder?.toolCalls?.[rebuilt.toolCallIdx];
          if (holder && rebuiltCall && rebuiltCall.status === "pending") {
            rebuiltCall.status = "running";
            this.postToolCallUpdate(holder.id, rebuilt.toolCallIdx, rebuiltCall);
          }
          break;
        }

        this.activeItems.set(itemId, { kind, msgId: lastMsg.id });

        if (kind === "tool_call" || kind === "file_change" || kind === "command_execution") {
          // The text before this call is finished — the engine starts a tool
          // only after it stopped writing — so it is the prose that would
          // otherwise stay raw markdown under the tool's card until the turn
          // ends. Drawn before the row, so the card lands under prose that
          // already reads as prose.
          this.renderSpokenBlocks(lastMsg.id);
          this.currentTextBlockIdx = -1;
          this.currentThinkingBlockIdx = -1;

          const rawToolName = pl.tool?.name || "";
          const tc: ToolCallInfo = {
            name: rawToolName || pl.item?.summary || "unknown",
            // The label, next to the identity. `name` stays the engine's own
            // string because the checks below (`isShellTool`, the file-change
            // and command classification) key on it; the row *shows*
            // `displayName`, which is what makes an MCP call read as
            // "github / search code" rather than `mcp__github__search_code`.
            // The history path has always done this, so without it here the
            // same call reads one way while it runs and another way after a
            // reload.
            displayName: friendlyToolName(rawToolName),
            input: pl.tool?.input || {},
            status: "running",
            itemId,
            // The engine's own id for this call, which is also the id on the
            // `tool:`/`post-tool:` restore points recorded around it.
            callId: pl.tool?.id,
          };
          lastMsg.toolCalls = lastMsg.toolCalls || [];
          lastMsg.blocks = lastMsg.blocks || [];
          // A poll of a task this view already watched start is named straight
          // away, rather than showing "Shell task · running..." until its own
          // result arrives — which, for a `wait`, can be the whole timeout.
          if (isShellTaskPollTool(tc.name)) {
            tc.taskCommand = this.shellTaskCommandFor(backgroundTaskIdFromInput(tc.input));
          }
          const tcIdx = lastMsg.toolCalls.length;
          lastMsg.toolCalls.push(tc);
          const blockIdx = lastMsg.blocks.length;
          lastMsg.blocks.push({ type: "tool_call", toolCallIdx: tcIdx });
          const entry = {
            kind,
            msgId: lastMsg.id,
            toolCallName: rawToolName || tc.name,
            toolCallIdx: tcIdx,
            blockIdx,
          };
          this.activeItems.set(itemId, entry);
          if (pl.tool?.id) {
            this.activeItems.set(pl.tool.id, entry);
          }
          this.postMessage({
            type: "addToolCall",
            messageId: lastMsg.id,
            toolCallIdx: tcIdx,
            blockIdx,
            toolCall: tc,
          });
          // A shell command this turn ran. Its own file writes never arrive as
          // a `file_change` item — the engine classifies the call as a command
          // execution — so they are read from the restore points that bracket
          // it instead; the count is kept for a turn whose changes the engine
          // could not bound at all.
          if (kind === "command_execution" || isShellTool(tc.name)) {
            this.noteShellCommandInChangeTurn(event.turn_id);
            if (tc.callId) {
              this.noteShellCall(tc, {
                callId: tc.callId,
                threadId: this.currentThread?.id,
                turnId: event.turn_id,
              });
            }
            this.refreshChangesPanel();
          }
        }
        this.postMessage({ type: "status", text: `${kind} started` });
        break;
      }

      case "item.delta": {
        const pl = event.payload as { delta?: string; kind?: string };
        const delta = pl.delta || "";
        const kind = pl.kind;

        if (kind === "agent_message") {
          lastMsg.blocks = lastMsg.blocks || [];
          if (this.currentTextBlockIdx < 0) {
            this.currentTextBlockIdx = lastMsg.blocks.length;
            lastMsg.blocks.push({ type: "text", content: "" });
            this.postMessage({
              type: "addTextBlock",
              messageId: lastMsg.id,
              blockIdx: this.currentTextBlockIdx,
            });
          }
          const textBlock = lastMsg.blocks[this.currentTextBlockIdx];
          textBlock.content = (textBlock.content || "") + delta;
          lastMsg.content += delta;
          this.postMessage({
            type: "updateMessage",
            messageId: lastMsg.id,
            content: textBlock.content,
            blockIdx: this.currentTextBlockIdx,
          });
        } else if (kind === "agent_reasoning") {
          if (!delta) break;
          lastMsg.blocks = lastMsg.blocks || [];
          if (this.currentThinkingBlockIdx < 0) {
            this.currentThinkingBlockIdx = lastMsg.blocks.length;
            lastMsg.blocks.push({ type: "thinking", content: "" });
            this.postMessage({
              type: "addThinkingBlock",
              messageId: lastMsg.id,
              blockIdx: this.currentThinkingBlockIdx,
            });
          }
          const thinkingBlock = lastMsg.blocks[this.currentThinkingBlockIdx];
          thinkingBlock.content = (thinkingBlock.content || "") + delta;
          lastMsg.thinking = (lastMsg.thinking || "") + delta;
          this.postMessage({
            type: "updateThinking",
            messageId: lastMsg.id,
            thinking: thinkingBlock.content,
            blockIdx: this.currentThinkingBlockIdx,
          });
        }
        break;
      }

      case "item.completed": {
        const pl = event.payload as {
          item?: {
            kind?: string;
            id?: string;
            summary?: string;
            detail?: string;
            status?: string;
            metadata?: Record<string, unknown>;
          };
        };
        const kind = pl.item?.kind;
        const active = this.activeItems.get(itemId);
        this.activeItems.delete(itemId);

        if (kind === "tool_call" || kind === "file_change" || kind === "command_execution") {
          const msg = this.resolveActiveMessage(active, lastMsg)!;
          const tcIdx = active?.toolCallIdx;
          const tc = tcIdx !== undefined ? msg.toolCalls?.[tcIdx] : undefined;
          const toolName = active?.toolCallName || extractToolNameFromSummary(pl.item?.summary || "");

          if (tc) {
            tc.status = "complete";
            tc.output = pl.item?.detail || pl.item?.summary;
            // The result is where the engine names the command behind a
            // background task, so the poll card can say what it waited on.
            this.noteShellTaskCommand(tc, pl.item?.metadata);
            this.postMessage({
              type: "updateToolCall",
              messageId: msg.id,
              toolCallIdx: tcIdx!,
              toolName: tc.name,
              status: "complete",
              output: tc.output,
              ...(tc.taskCommand ? { taskCommand: tc.taskCommand } : {}),
            });
          }

          // Authoritative signal first: current TUI file tools attach
          // `metadata.mutation` to item.completed, independent of naming.
          const fcSignal = detectFileChange({
            toolName,
            input: tc?.input as Record<string, unknown> | undefined,
            output: pl.item?.detail || tc?.output || "",
            metadata: pl.item?.metadata as Record<string, unknown> | undefined,
          });
          if (fcSignal) {
            const fc: FileChangeInfo = fcSignal;
            this.stampReviewedHash(fc);
            if (tc) {
              tc.fileChange = fc;
            }
            // Appended, never merged into a per-file total: the card, the
            // Changes panel and the revert target all describe this one call.
            this.appendFileChange(fc);
            if (tcIdx !== undefined) {
              this.postMessage({
                type: "fileChangeDetected",
                messageId: msg.id,
                toolCallIdx: tcIdx,
                fileChange: fc,
              });
            }
            this.refreshWorkPanel();
          }
          // A command's own writes never arrive as a mutation, so the card is
          // filled from the restore points that bracket the call. The call is
          // complete by now, and the engine takes its closing receipt before
          // reporting that, so a snapshot this client missed can still be
          // answered for from the store.
          const completedCallId =
            tc?.callId ?? toolCallIdFromMetadata(pl.item?.metadata as Record<string, unknown>);
          if (tc) {
            this.noteShellCall(tc, {
              callId: completedCallId,
              threadId: this.currentThread?.id,
              turnId: event.turn_id,
            });
          }
          if (completedCallId && this.shellCallRefs.has(completedCallId)) {
            this.enrichCallChanges(completedCallId);
          }
          if (pl.item?.metadata?.task_updates) {
            const checklist = (pl.item.metadata.task_updates as Record<string, unknown>).checklist;
            if (checklist && typeof checklist === "object") {
              const cl = checklist as Record<string, unknown>;
              if (Array.isArray(cl.items)) {
                this.checklistItems = cl.items as { id: string; content: string; status: string }[];
              }
              if (typeof cl.completion_pct === "number") {
                this.checklistCompletionPct = cl.completion_pct;
              }
              this.refreshWorkPanel();
            }
          }
          if ([
            "agent_open", "agent_spawn", "agent_close", "agent_cancel",
            "todo_write", "todo_add", "todo_update",
            "checklist_write", "checklist_add", "checklist_update",
            "task_shell_start", "exec_shell",
          ].includes(toolName)) {
            this.refreshTaskList();
            this.refreshAgentRuns();
          }
        }
        break;
      }

      case "item.failed": {
        // TUI emits item.failed (not item.completed) when a tool execution
        // fails (e.g. edit_file search-not-found, non-unique match, stale
        // prior read).  Without this handler the toolCall status stays
        // "running" forever and the UI freezes on "⟳ running...".
        const pl = event.payload as {
          item?: {
            kind?: string;
            id?: string;
            summary?: string;
            detail?: string;
            status?: string;
            metadata?: Record<string, unknown>;
          };
          error?: string;
        };
        const kind = pl.item?.kind;
        const active = this.activeItems.get(itemId);
        this.activeItems.delete(itemId);

        if (kind === "tool_call" || kind === "file_change" || kind === "command_execution") {
          const msg = this.resolveActiveMessage(active, lastMsg)!;
          const tcIdx = active?.toolCallIdx;
          const tc = tcIdx !== undefined ? msg.toolCalls?.[tcIdx] : undefined;

          if (tc) {
            // The envelope's own `error` is the monitor's sentence for a turn
            // it had to end; the item's status says which ending this was.
            this.settleEndedToolCall(tc, pl.item, pl.error);
            this.endedToolCards.set(tc, event.turn_id ?? "");
            this.postToolCallUpdate(msg.id, tcIdx!, tc);
          }
        }
        break;
      }

      case "item.interrupted": {
        // TUI emits item.interrupted when a turn is interrupted (user
        // clicks stop, or a new turn supersedes the current one) for all
        // in-progress items (see runtime_threads.rs:3412,3437).  Without
        // this handler the toolCall status stays "running" forever.
        const pl = event.payload as {
          item?: {
            kind?: string;
            id?: string;
            summary?: string;
            detail?: string;
            status?: string;
            metadata?: Record<string, unknown>;
          };
          error?: string;
        };
        const kind = pl.item?.kind;
        const active = this.activeItems.get(itemId);
        this.activeItems.delete(itemId);

        if (kind === "tool_call" || kind === "file_change" || kind === "command_execution") {
          const msg = this.resolveActiveMessage(active, lastMsg)!;
          const tcIdx = active?.toolCallIdx;
          const tc = tcIdx !== undefined ? msg.toolCalls?.[tcIdx] : undefined;

          if (tc) {
            // An interrupted call did not fail: it was stopped. The item's own
            // status says so, and an item that never answered keeps its
            // arguments in `detail` — which `settleEndedToolCall` refuses to
            // print as an error.
            tc.approvalId = undefined;
            this.settleEndedToolCall(tc, pl.item, pl.error);
            this.endedToolCards.set(tc, event.turn_id ?? "");
            this.postToolCallUpdate(msg.id, tcIdx!, tc);
          }
        }
        break;
      }
    }
  }

  /** Send one card's settled state to the webview, including the parts the
   *  old `updateToolCall` envelope could not carry: which ending it was, the
   *  engine's exit code / duration / shell status, and the reason a call that
   *  never answered left behind. */
  private postToolCallUpdate(messageId: string, toolCallIdx: number, tc: ToolCallInfo): void {
    this.postMessage({
      type: "updateToolCall",
      messageId,
      toolCallIdx,
      toolName: tc.name,
      status: tc.status,
      output: tc.output,
      ...(tc.terminalState ? { terminalState: tc.terminalState } : {}),
      ...(tc.failureReason ? { failureReason: tc.failureReason } : {}),
      ...(tc.shellStatus ? { shellStatus: tc.shellStatus } : {}),
      ...(tc.exitCode !== undefined ? { exitCode: tc.exitCode } : {}),
      ...(tc.durationMs !== undefined ? { durationMs: tc.durationMs } : {}),
    });
  }

  // ── Command handlers (called from extension.ts) ──

  handleNewThreadCommand(): void {
    this.handleNewThread();
  }

  handleCompactCommand(): void {
    this.handleCompact();
  }

  // ── Helpers ──

  /** Pull thread-scoped usage + cost totals from the TUI runtime — the
   *  authoritative source for the session-cost display. Prefers the
   *  dedicated per-thread endpoint (recorded-time provider pricing in both
   *  published currencies, native CNY included); on older runtimes falls
   *  back to the `/v1/usage?group_by=thread` bucket (USD only). Totals are
   *  SET (never incremented), so retries cannot double-count, and the
   *  monotonic high-water mark keeps the display from reversing. */
  private async refreshThreadUsage(threadId?: string): Promise<void> {
    const id = threadId ?? this.currentThread?.id;
    if (!id) return;
    try {
      const totals = this.apiCapabilities.threadUsage
        ? await this.api.getThreadUsage(id)
        : (await this.api.getThreadUsageBucket(id)) ?? {
            input_tokens: 0,
            output_tokens: 0,
            cached_tokens: 0,
            cache_write_tokens: 0,
            reasoning_tokens: 0,
            cost_usd: 0,
            turns: 0,
          };
      // `totals.input_tokens` from the TUI's usage endpoint is the *billable*
      // (non-cached) input produced by `token_usage_for_pricing`, NOT the total
      // prompt input. The per-turn `usage.input_tokens` shown in the transcript
      // (and the TUI header "in") is the full prompt including cache hits and
      // cache writes. Reconstruct that same total so the status bar matches the
      // transcript instead of showing only the cache-miss slice.
      const totalInput = totals.input_tokens
        + totals.cached_tokens
        + (totals.cache_write_tokens ?? 0);
      this.totalInputTokens = totalInput;
      this.totalOutputTokens = totals.output_tokens;
      this.totalTokens = totalInput + totals.output_tokens;
      // CNY is the provider-published subtotal from the TUI pricing engine,
      // never an FX projection of the USD column. Absent (older runtime) or
      // zero (USD-only route) means "no native CNY coverage"; the display
      // then falls back to USD, mirroring TUI's cost_display_currency.
      this.sessionCostUsd = totals.cost_usd || 0;
      this.sessionCostCny = totals.cost_cny || 0;
      // Maintain monotonic high-water mark so the displayed cost never
      // decreases across turns or server-side undo (mirrors TUI #244).
      this.displayedCostHighWaterUsd = Math.max(this.displayedCostHighWaterUsd, this.sessionCostUsd);
      this.displayedCostHighWaterCny = Math.max(this.displayedCostHighWaterCny, this.sessionCostCny);
      // Deliberately no clear of the running figure here: these totals cover
      // only *settled* turns, so a turn still in flight is not inside them.
      // Clearing belongs to `turn.completed`, which is the moment the settled
      // totals actually supersede that turn's receipts.
      this.sendSessionStats();
    } catch {
      // Best-effort refresh: keep the last known totals on failure.
    }
  }

  /** Read the thread's context-window posture — what fraction of the model's
   *  window the input occupies.
   *
   *  `GET /v1/threads/{id}/context` answers through the thread's engine, and
   *  the engine handles one operation at a time: `SendMessage` runs the whole
   *  turn inside the loop, so a read issued while a turn is live waits behind
   *  that turn rather than answering. Polling during a turn is therefore
   *  pointless, which is why the reading is taken at the two moments the
   *  engine is between turns:
   *
   *  - as a send is issued, so the estimate covers the prompt that turn will
   *    send and is on screen for the reasoning that follows;
   *  - once a turn settles, whose estimate is the *next* prompt's.
   *
   *  A route that cannot bound a window reports `null`; the reading is then
   *  omitted rather than reconstructed from turn receipts, which carry tokens
   *  but not the window. */
  private async refreshThreadContext(threadId?: string): Promise<void> {
    const id = threadId ?? this.currentThread?.id;
    if (!id || !this.apiCapabilities.threadContext) return;
    // A turn this view is holding owns the engine: the request would queue
    // behind it and answer with a later moment than the one it describes. The
    // reading taken when that turn started stands.
    if (this.currentTurnId) return;
    try {
      const context = await this.api.getThreadContext(id);
      // The reading belongs to the thread it was measured for, so it is stored
      // against that thread — a reply that lands after a switch still describes
      // the conversation it was asked about, and is there when the view
      // returns. Publishing is what must follow the view, not storing.
      const previous = this.contextByThread.get(id);
      this.contextByThread.set(id, {
        inputTokens: typeof context.input_tokens === "number" ? context.input_tokens : null,
        // A step receipt may already describe a newer prompt than this read
        // (it arrived between the request and its answer); keep the larger,
        // the same max the terminal UI's meter takes.
        billedTokens: Math.max(
          typeof context.billed_input_tokens === "number" ? context.billed_input_tokens : 0,
          previous?.billedTokens ?? 0,
        ) || null,
        windowTokens: typeof context.window_tokens === "number" ? context.window_tokens : null,
      });
      if (this.currentThread?.id === id) this.publishContextUsage();
    } catch (err) {
      // Best-effort — the last reading stands — but never silent: a reading
      // that stops arriving is otherwise indistinguishable from an engine
      // that cannot produce one at all.
      this.debugLog(`refreshThreadContext(${id}) failed: ${getErrorMessage(err)}`);
    }
  }

  /** Roll one settled turn's length into the session's worked total, once.
   *
   *  Idempotent by turn id: a reconnecting stream can deliver the same
   *  `turn.completed` twice, and a rebuild registers the turns it counted from
   *  history — either way the seconds belong in the total exactly once.
   *
   *  Returns the turn's length (or undefined when the record cannot say) so
   *  the caller can stamp it on the answer that closes the turn rather than
   *  measuring it a second time.
   */
  private rollTurnDuration(turn?: TurnRecord | null): number | undefined {
    const duration = turnDurationMs(turn);
    if (duration === undefined) return undefined;
    if (!turn?.id) {
      // No id to deduplicate against: the one completed turn this client can
      // see is still work it has not counted, so it counts.
      this.cumulativeTurnSecs += Math.round(duration / 1000);
      return duration;
    }
    if (!this.countedTurnSecs.has(turn.id)) {
      this.countedTurnSecs.add(turn.id);
      this.cumulativeTurnSecs += Math.round(duration / 1000);
    }
    return duration;
  }

  private sendSessionStats(): void {
    const live = this.liveUsageForCurrentThread();
    // While a turn runs, the per-call receipts are the only figures that have
    // moved: the settled totals still describe the conversation through the
    // previous turn. Sum the two so the status bar rises with the work; the
    // settled fetch at `turn.completed` replaces this turn's contribution.
    const liveCacheTotal = live.cacheHitTokens + live.cacheMissTokens;
    const totalCacheHit = liveCacheTotal > 0 ? live.cacheHitTokens : this.lastCacheHitTokens;
    const totalCacheMiss = liveCacheTotal > 0 ? live.cacheMissTokens : this.lastCacheMissTokens;
    const total = totalCacheHit + totalCacheMiss;
    const cacheHitRate = total > 0 ? (totalCacheHit / total * 100) : 0;
    const inputTokens = this.totalInputTokens + live.inputTokens;
    const outputTokens = this.totalOutputTokens + live.outputTokens;
    const tokenTotal = this.totalTokens + live.inputTokens + live.outputTokens;
    const cfg = vscode.workspace.getConfiguration("brotherwhale");
    const configured = resolveCostCurrency(
      cfg.get<string>("costCurrency", "auto"),
      currentLocale(),
    );
    // Mirror the TUI's cost_display_currency: a CNY preference with no
    // native-CNY-priced spend falls back to USD rather than showing a
    // fabricated ¥0. Both figures use the monotonic high-water mark so the
    // cost never decreases across turns or session restarts (TUI #244), and
    // the in-flight turn's provisional price is folded in the same way the
    // terminal UI folds its pending estimate.
    const displayedUsd = Math.max(
      this.displayedCostHighWaterUsd,
      this.sessionCostUsd + live.costUsd,
    );
    const displayedCny = Math.max(
      this.displayedCostHighWaterCny,
      this.sessionCostCny + live.costCny,
    );
    const currency: "usd" | "cny" = configured === "cny" && displayedCny > 0
      ? "cny"
      : "usd";
    const costHighWater = currency === "cny" ? displayedCny : displayedUsd;
    let costDisplay: string;
    if (costHighWater > 0) {
      costDisplay = formatCostAmount(costHighWater, currency);
    } else {
      // Zero cost with tokens means "not recorded" (e.g. a session saved by
      // an older runtime that dropped cost metadata), not "free". An em
      // dash is honest; "<$0.0001" next to six-figure token counts would be
      // actively wrong. A genuinely empty session still shows the floor
      // marker, matching the pre-existing behavior.
      costDisplay = tokenTotal > 0 || inputTokens > 0 || outputTokens > 0
        ? "—"
        : formatCostAmount(0, currency);
    }
    this.postMessage({
      type: "sessionStats",
      cost: costDisplay,
      // Omit cacheHitRate when no cache sample exists (e.g. session view
      // mode): the webview hides the chip entirely rather than showing a
      // misleading "0.0%".
      ...(total > 0 ? { cacheHitRate: cacheHitRate.toFixed(1) } : {}),
      cacheHitTokens: totalCacheHit,
      cacheMissTokens: totalCacheMiss,
      totalInputTokens: inputTokens,
      totalOutputTokens: outputTokens,
      // Grand total for view modes that record no input/output split; the
      // webview renders a Σ chip when the split is unavailable.
      totalTokens: tokenTotal,
      lastInputTokens: this.lastInputTokens,
      lastOutputTokens: this.lastOutputTokens,
      // Finished model work across this conversation, in whole seconds. The
      // view adds the running turn's own elapsed time on top, which is how the
      // worked clock ticks continuously instead of jumping at each turn end.
      workedSecs: this.cumulativeTurnSecs,
    });
  }

  /** Publish the status bar's context chip for the thread on screen, from that
   *  thread's own reading lifted to the provider-billed prompt of its newest
   *  step — the same max the terminal UI's meter takes (#5577), so the two
   *  surfaces cannot disagree about pressure. A thread with no reading shows
   *  no chip: the window itself is only knowable from the engine, and a
   *  percentage without one would be invented. */
  private publishContextUsage(): void {
    const id = this.currentThread?.id;
    // A viewed session has no live engine behind it, and a view with no
    // thread has nothing to describe.
    if (!id || this.viewingSessionId) {
      this.postMessage({ type: "contextUsage", percent: null });
      return;
    }
    const reading = this.contextByThread.get(id);
    if (!reading) {
      this.postMessage({ type: "contextUsage", percent: null });
      return;
    }
    // The chip takes the larger of the engine's estimate and the newest
    // provider-billed prompt, the same rule the terminal UI's meter uses
    // (#5577), so the two surfaces cannot disagree about pressure.
    const used = Math.max(reading.inputTokens ?? 0, reading.billedTokens ?? 0);
    if (reading.inputTokens === null && !reading.billedTokens) {
      this.postMessage({ type: "contextUsage", percent: null });
      return;
    }
    const window = reading.windowTokens;
    const percent = window !== null && window > 0
      ? Math.max(0, Math.min(100, (used / window) * 100))
      : null;
    this.postMessage({
      type: "contextUsage",
      percent,
      usedTokens: used,
      windowTokens: window,
    });
  }

  /** The running figure for the thread on screen; zeros when it has none. */
  private liveUsageForCurrentThread(): LiveTurnUsage {
    const id = this.currentThread?.id;
    const figure = id ? this.liveTurnUsageByThread.get(id) : undefined;
    return figure ?? {
      turnId: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheHitTokens: 0,
      cacheMissTokens: 0,
      costUsd: 0,
      costCny: 0,
    };
  }

  /** Fold one model call's receipt into a thread's running figure, and lift
   *  that thread's context reading to the prompt the provider billed. */
  private accumulateStepReceipt(
    threadId: string,
    turnId: string | null,
    receipt: StepUsageReceipt,
  ): void {
    const usage = receipt.usage;
    if (!usage) return;
    const input = usage.input_tokens ?? 0;
    const output = usage.output_tokens ?? 0;
    const hit = usage.prompt_cache_hit_tokens ?? 0;
    const miss = usage.prompt_cache_miss_tokens ?? Math.max(0, input - hit);
    const previous = this.liveTurnUsageByThread.get(threadId);
    // A receipt naming a different turn is that turn's first: the previous
    // figure described a turn that already settled.
    const figure: LiveTurnUsage = previous && previous.turnId === turnId
      ? previous
      : {
          turnId,
          inputTokens: 0,
          outputTokens: 0,
          cacheHitTokens: 0,
          cacheMissTokens: 0,
          costUsd: 0,
          costCny: 0,
        };
    figure.inputTokens += input;
    figure.outputTokens += output;
    figure.cacheHitTokens += hit;
    figure.cacheMissTokens += miss;
    // `cost` is null when the route cannot price every token class this call
    // used. The step then contributes nothing to the live figure — the settled
    // total stays the record of what it cost — rather than reading as free.
    if (typeof receipt.cost?.usd === "number" && Number.isFinite(receipt.cost.usd)) {
      figure.costUsd += receipt.cost.usd;
    }
    if (typeof receipt.cost?.cny === "number" && Number.isFinite(receipt.cost.cny)) {
      figure.costCny += receipt.cost.cny;
    }
    this.liveTurnUsageByThread.set(threadId, figure);

    const billed = typeof receipt.billed_prompt_tokens === "number"
      ? receipt.billed_prompt_tokens
      : input;
    if (billed > 0) {
      const reading = this.contextByThread.get(threadId) ?? {
        inputTokens: null,
        billedTokens: null,
        windowTokens: null,
      };
      reading.billedTokens = Math.max(reading.billedTokens ?? 0, billed);
      this.contextByThread.set(threadId, reading);
    }
  }

  /** Drop the running figure for a thread. Called once the settled totals have
   *  replaced it, and when a new turn starts. */
  private clearLiveTurnUsage(threadId?: string | null): void {
    const id = threadId ?? this.currentThread?.id;
    if (id) this.liveTurnUsageByThread.delete(id);
  }

  /** Drop the readings that describe *how full* the conversation is, keeping
   *  the window they were measured against. Compaction rewrites the messages,
   *  so every token reading taken before it is stale — but the window belongs
   *  to the model route, which the compaction did not change. Keeping it lets
   *  the next step's receipt repaint a truthful percentage instead of leaving
   *  the chip blank for the rest of a long turn. */
  private clearContextEstimate(): void {
    const id = this.currentThread?.id;
    const reading = id ? this.contextByThread.get(id) : undefined;
    if (id && reading) {
      this.contextByThread.set(id, {
        ...reading,
        inputTokens: null,
        billedTokens: null,
      });
    }
    this.publishContextUsage();
  }

  /** The model of whatever this view is on: the open conversation's, else the
   *  viewed session's, else the one the picker's route would start a new
   *  conversation with. One answer, so the chip, `/model` with no argument and
   *  the model menu cannot name three different models. */
  public getCurrentModel(): string {
    const threadModel = this.currentThread?.model?.trim();
    if (threadModel) return threadModel;
    if (this.viewingSessionId && this.viewingSessionModel) return this.viewingSessionModel;
    return this.getModelForRoute(this.currentProvider, this.currentProviderId);
  }

  public getCurrentSessionId(): string | null {
    return this.currentSessionId;
  }

  public setCurrentSessionId(id: string | null): void {
    this.currentSessionId = id;
  }

  public async saveCurrentSession(threadId: string, sessionId?: string): Promise<{ session_id: string }> {
    return this.api.saveCurrentSession(threadId, sessionId);
  }

  private getCurrentMode(): string {
    const cfg = vscode.workspace.getConfiguration("brotherwhale");
    return normalizeMode(cfg.get<string>("defaultMode", "agent"));
  }

  /** Startup default permission posture. Legacy `defaultMode: "yolo"` is a
   *  one-way shorthand for Act + Full Access and still wins when set. */
  private getCurrentPosture(): PermissionPosture {
    const cfg = vscode.workspace.getConfiguration("brotherwhale");
    return startupPosture(
      cfg.get<string>("defaultMode", "agent"),
      cfg.get<string>("defaultPermissionPosture", "ask"),
    );
  }

  /** Effective posture for the active thread, falling back to the startup default. */
  private getEffectivePosture(): PermissionPosture {
    if (this.currentThread) return postureFromThread(this.currentThread);
    return this.getCurrentPosture();
  }

  private getCurrentReasoningEffort(): string {
    const cfg = vscode.workspace.getConfiguration("brotherwhale");
    return cfg.get<string>("reasoningEffort", "auto");
  }

  /** Announce work that takes seconds and streams nothing, and hold the
   *  controls that act on the conversation while it runs.
   *
   *  Returns false when another such operation already owns the conversation:
   *  the caller then does nothing, because two forks — or a fork and an undo —
   *  would each replace what the other is swapping away from. The label is
   *  what the composer, the toolbar and the status bar show.
   *
   *  Every caller must pair this with `endHostOperation` on every path,
   *  refusals and failures included: a view left holding its send with nothing
   *  running behind it is worse than the silence this replaced. */
  private beginHostOperation(label: string): boolean {
    if (this.hostOperationInFlight) return false;
    this.hostOperationInFlight = true;
    this.postMessage({ type: "status", text: label });
    this.postMessage({
      type: "hostOperation",
      active: true,
      label,
      hint: t().hostOperationHint,
    });
    return true;
  }

  private endHostOperation(): void {
    this.hostOperationInFlight = false;
    this.postMessage({ type: "hostOperation", active: false });
  }

  /** Markdown already flushed for a message's text blocks, keyed by the block
   *  array each render saw: the source length of every block it has drawn.
   *  A block whose text has not grown since cannot render differently, so the
   *  next boundary skips it — a long turn starts a tool call after every
   *  paragraph, and re-parsing the whole message each time would be work the
   *  reader never sees. Held weakly: the record belongs to the message object
   *  and goes with it. */
  private spokenRendered = new WeakMap<object, number[]>();

  /** Render the markdown a live turn has already written into its text blocks.
   *
   *  Streaming text arrives as plain text (`updateMessage`) and is turned into
   *  HTML only when the turn ends (`messageComplete`). A turn that stops to ask
   *  the reader a question — or to wait on an approval — does not end, so the
   *  answer above the prompt stayed markdown source: `**bold**`, lists and
   *  fenced code sat there unrendered for as long as the prompt was open. The
   *  prose between tool calls had the same problem for the whole turn: a
   *  paragraph the model wrote before calling a tool is finished there, and the
   *  next tool's card lands under raw markdown.
   *
   *  Text blocks only: a thinking block's collapsed preview is meant to be
   *  plain, and its next delta would replace rendered HTML with the plain
   *  stream anyway. */
  private renderSpokenBlocks(messageId?: string): void {
    if (!messageId) return;
    const msg = this.messages.find((m) => m.id === messageId);
    if (!msg || msg.role !== "assistant" || !msg.blocks?.length) return;
    const rendered = this.spokenRendered.get(msg) ?? [];
    const blockHtmls: { blockIdx: number; contentHtml: string }[] = [];
    for (let i = 0; i < msg.blocks.length; i++) {
      const block = msg.blocks[i];
      if (block.type !== "text" || !block.content) continue;
      const source = block.content;
      if (rendered[i] === source.length) continue;
      try {
        block.contentHtml = renderMarkdown(source);
      } catch {
        block.contentHtml = source;
      }
      rendered[i] = source.length;
      blockHtmls.push({ blockIdx: i, contentHtml: block.contentHtml });
    }
    if (blockHtmls.length === 0) return;
    this.spokenRendered.set(msg, rendered);
    this.postMessage({ type: "renderBlocks", messageId, blockHtmls });
  }

  /** Post a message to the webview, pre-rendering markdown fields */
  public postMessage(msg: Record<string, unknown>): void {
    // Pre-render markdown content for the webview
    switch (msg.type) {
      case "addMessage": {
        const m = msg.message as Record<string, unknown>;
        if (m && typeof m.content === "string") {
          try { m.contentHtml = renderMarkdown(m.content); } catch { m.contentHtml = m.content; }
        }
        if (m && typeof m.thinking === "string" && m.thinking) {
          try { m.thinkingHtml = renderMarkdown(m.thinking); } catch { m.thinkingHtml = m.thinking; }
        }
        if (m && Array.isArray(m.blocks)) {
          for (const b of m.blocks as Record<string, unknown>[]) {
            if ((b.type === "text" || b.type === "thinking") && typeof b.content === "string" && b.content) {
              try { b.contentHtml = renderMarkdown(b.content as string); } catch { b.contentHtml = b.content; }
            }
          }
        }
        break;
      }
      case "updateMessage":
        break;
      case "updateThinking":
        break;
      case "loadHistory":
      case "threadLoaded":
        if (Array.isArray(msg.messages)) {
          for (const m of msg.messages as Record<string, unknown>[]) {
            if (m && typeof m.content === "string") {
              try { m.contentHtml = renderMarkdown(m.content); } catch { m.contentHtml = m.content; }
            }
            if (m && typeof m.thinking === "string" && m.thinking) {
              try { m.thinkingHtml = renderMarkdown(m.thinking); } catch { m.thinkingHtml = m.thinking; }
            }
            if (m && Array.isArray(m.blocks)) {
              for (const b of m.blocks as Record<string, unknown>[]) {
                if ((b.type === "text" || b.type === "thinking") && typeof b.content === "string" && b.content) {
                  try { b.contentHtml = renderMarkdown(b.content as string); } catch { b.contentHtml = b.content; }
                }
              }
            }
          }
        }
        break;
    }
    this.debugLog(`postMessage: ${String(msg.type)}`);
    this.view?.webview.postMessage(msg);
  }

  private cleanup(): void {
    // The panel is going away, and so is anything it was asked: a question
    // with no panel to answer it stays unanswered rather than pending.
    this.settlePendingPanelQuestion();
    this.abortEventStream();
    this.stopPeriodicTaskRefresh();
    this.stopActiveTaskDetailRefresh();
    this.stopAttentionDiscoveryPoll();
    this.activeTaskDetailId = null;
    // A batch left open by an interrupted rebuild must not suppress the next
    // conversation's publishes.
    this.changesPanelBatchDepth = 0;
    this.changesPanelFlushPending = false;
    this.fleet.cleanup();
    this.diffContentStore.clear();
    this.diffProviderDisposable?.dispose();
    this.diffProviderDisposable = null;
  }

  dispose(): void {
    this.cleanup();
    if (this.threadListRefreshTimer) {
      clearTimeout(this.threadListRefreshTimer);
      this.threadListRefreshTimer = null;
    }
    this.stopAllBackgroundWatches();
    this.backgroundThreads.clear();
    this.backgroundUserInputs.clear();
    for (const d of this._disposables) {
      d.dispose();
    }
  }
}

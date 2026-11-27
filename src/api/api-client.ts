import * as http from "http";
import type {
  ThreadRecord,
  ThreadSummary,
  TurnRecord,
  TurnItemRecord,
  RuntimeEvent,
  StartTurnResponse,
  UndoTurnResponse,
  PatchUndoResult,
  PatchUndoResponse,
  RetryTurnResponse,
  SnapshotEntry,
  MemoryListResponse,
  MemoryEntryResponse,
  ClearMemoryResponse,
  MemoryLensSnapshot,
  MemoryLensAction,
  MemoryLensActionResponse,
  ThreadDetailResponse,
  ApprovalRequest,
  PendingApprovalRequest,
  PendingUserInputRequest,
  TaskSummary,
  TaskCounts,
  TaskToolCallSummary,
  TaskTimelineEntry,
  TaskRecord,
  SkillAuditResponse,
  SkillDetail,
  SkillEntry,
  SkillMutationReceiptResponse,
  SkillsResponse,
  EngineCommandEntry,
  RuntimeCommandResult,
  BuiltinCommandApiResponse,
  HooksResponse,
  JobListResponse,
  SetSkillEnabledResponse,
  SessionMetadata,
  SessionsResponse,
  SessionDetailResponse,
  ResumeSessionResponse,
  SaveThreadAsSessionRequest,
  SaveThreadAsSessionResponse,
  WorkspaceStatusResponse,
  WorkspaceTrustResponse,
  RuntimeInfoResponse,
  RuntimeApiCapabilities,
  UsageTotals,
  UsageBucket,
  UsageAggregation,
  ThreadUsageResponse,
  ThreadContextResponse,
  AutomationStatus,
  AutomationRunStatus,
  AutomationRecord,
  AutomationRunRecord,
  CreateAutomationRequest,
  UpdateAutomationRequest,
  AgentRunRecord,
  AgentRunsResponse,
  GuiConfigResponse,
  SetConfigRequest,
  SetConfigResponse,
  ReloadConfigResponse,
  ProvidersResponse,
  ProviderModelsResponse,
  SwitchProviderResponse,
  EventListener,
  EngineRef,
  FleetRunsResponse,
  FleetProfilesResponse,
  FleetRunSummary,
  FleetWorkersResponse,
  FleetReceiptsResponse,
  FleetWorker,
  FleetRuntimeEvent,
  CreateFleetRunRequest,
  CreateFleetRunResponse,
  ThreadGoal,
  RevertThreadFileResponse,
  CallChangesResponse,
  McpServersResponse,
  McpServerDetail,
  McpServerActionReceipt,
  McpToolsResponse,
  McpCreateServerRequest,
  McpImportPreview,
  McpImportReceipt,
} from "../types";

/**
 * Per-request socket timeout for Runtime API calls. Sized for the ordinary
 * local endpoints, which answer in milliseconds; the few endpoints that are
 * genuinely expensive (thread summaries) pass their own `timeoutMs` instead
 * of raising this floor for everyone.
 */
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

// Re-export types for backward compatibility
export type {
  ThreadRecord,
  ThreadSummary,
  TurnRecord,
  TurnItemRecord,
  RuntimeEvent,
  StartTurnResponse,
  UndoTurnResponse,
  PatchUndoResult,
  PatchUndoResponse,
  RetryTurnResponse,
  SnapshotEntry,
  MemoryListResponse,
  MemoryEntryResponse,
  ClearMemoryResponse,
  MemoryLensSnapshot,
  MemoryLensAction,
  MemoryLensActionResponse,
  ThreadDetailResponse,
  ApprovalRequest,
  PendingApprovalRequest,
  PendingUserInputRequest,
  TaskSummary,
  TaskCounts,
  TaskToolCallSummary,
  TaskTimelineEntry,
  TaskRecord,
  SkillAuditResponse,
  SkillDetail,
  SkillEntry,
  SkillMutationReceiptResponse,
  SkillsResponse,
  EngineCommandEntry,
  RuntimeCommandResult,
  BuiltinCommandApiResponse,
  HooksResponse,
  JobListResponse,
  SetSkillEnabledResponse,
  SessionMetadata,
  SessionsResponse,
  SessionDetailResponse,
  ResumeSessionResponse,
  SaveThreadAsSessionRequest,
  SaveThreadAsSessionResponse,
  WorkspaceStatusResponse,
  WorkspaceTrustResponse,
  RuntimeInfoResponse,
  RuntimeApiCapabilities,
  UsageTotals,
  UsageBucket,
  UsageAggregation,
  AutomationStatus,
  AutomationRunStatus,
  AutomationRecord,
  AutomationRunRecord,
  CreateAutomationRequest,
  UpdateAutomationRequest,
  AgentRunRecord,
  AgentRunsResponse,
  EventListener,
  EngineRef,
  ProvidersResponse,
  ProviderModelsResponse,
  SwitchProviderResponse,
  FleetRunsResponse,
  FleetRunSummary,
  FleetWorkersResponse,
  FleetReceiptsResponse,
  FleetWorker,
  FleetRuntimeEvent,
  CreateFleetRunRequest,
  CreateFleetRunResponse,
  ThreadGoal,
  RevertThreadFileResponse,
  CallChangesResponse,
  McpServersResponse,
  McpServerDetail,
  McpServerActionReceipt,
  McpToolsResponse,
  McpCreateServerRequest,
  McpImportPreview,
  McpImportReceipt,
};

const NOT_SYNCED: unique symbol = Symbol("NOT_SYNCED");

/**
 * Pull the human-readable message out of an engine error body.
 *
 * The runtime's `ApiError` serializes as a JSON envelope
 * (`{"error":{"message":...,"status":...}}`); showing the envelope itself
 * would bury the sentence the engine wrote for the user (e.g. the patch-undo
 * trust refusal). Non-JSON bodies are used as-is.
 */
function extractApiErrorMessage(data: string): string {
  const raw = data.slice(0, 500);
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: unknown } };
    const message = parsed?.error?.message;
    if (typeof message === "string" && message) {
      return message.slice(0, 500);
    }
  } catch {
    // Not a JSON envelope — use the body as-is.
  }
  return raw;
}

export class CodeWhaleApiClient {
  private authToken: string | null;
  private engine: EngineRef | null = null;
  private _lastSyncedBaseUrl: string | typeof NOT_SYNCED = NOT_SYNCED;
  private _lastSyncedToken: string | null | typeof NOT_SYNCED = NOT_SYNCED;

  constructor(private baseUrl: string, token?: string) {
    this.authToken = token ?? null;
  }

  /** Bind this API client to an engine for automatic sync */
  bindEngine(engine: EngineRef): void {
    this.engine = engine;
  }

  setToken(token: string | null): void {
    this.authToken = token;
  }

  setBaseUrl(url: string): void {
    this.baseUrl = url;
  }

  /**
   * Ensures the engine is running and synchronizes baseUrl/token
   * from the engine to this client. Replaces the repeated 3-line pattern:
   *   await engine.ensureRunning();
   *   api.setBaseUrl(engine.baseUrl);
   *   api.setToken(engine.token);
   */
  async ensureReady(): Promise<void> {
    if (this.engine) {
      await this.engine.ensureRunning();
    }
    this.syncFromEngine();
  }

  /**
   * Syncs baseUrl and token from the bound engine without calling
   * ensureRunning(). Useful when the engine is already known to be running.
   */
  syncFromEngine(): void {
    if (!this.engine) return;
    const currentUrl = this.engine.baseUrl;
    const currentToken = this.engine.token;

    if (this._lastSyncedBaseUrl !== currentUrl) {
      this.setBaseUrl(currentUrl);
      this._lastSyncedBaseUrl = currentUrl;
    }
    if (this._lastSyncedToken !== currentToken) {
      this.setToken(currentToken);
      this._lastSyncedToken = currentToken;
    }
  }

  // ── Threads ──

  async createThread(opts?: {
    model?: string;
    /** Provider kind for the new thread's route. Sent together with
     *  `model_provider_id` and `model`: a thread's route is one choice, and
     *  sending only the model let the runtime pair it with whichever provider
     *  happened to be active — a DeepSeek model id under the Zhipu route is
     *  `400 模型不存在`. */
    model_provider?: string;
    /** Exact configured route (`model_provider_id`), for a named
     *  `[providers.<name>]` route or a legacy dialect kind. */
    model_provider_id?: string;
    mode?: string;
    workspace?: string;
    allow_shell?: boolean;
    trust_mode?: boolean;
    auto_approve?: boolean;
    permission_posture?: string;
    system_prompt?: string;
    title?: string;
  }): Promise<ThreadRecord> {
    const body: Record<string, unknown> = {};
    if (opts?.model) body.model = opts.model;
    if (opts?.model_provider) body.model_provider = opts.model_provider;
    if (opts?.model_provider_id) body.model_provider_id = opts.model_provider_id;
    if (opts?.mode) body.mode = opts.mode;
    if (opts?.workspace) body.workspace = opts.workspace;
    if (opts?.allow_shell !== undefined) body.allow_shell = opts.allow_shell;
    if (opts?.trust_mode !== undefined) body.trust_mode = opts.trust_mode;
    if (opts?.auto_approve !== undefined) body.auto_approve = opts.auto_approve;
    if (opts?.permission_posture) body.permission_posture = opts.permission_posture;
    if (opts?.system_prompt) body.system_prompt = opts.system_prompt;
    if (opts?.title) body.title = opts.title;
    return (await this.post("/v1/threads", body)) as ThreadRecord;
  }

  async listThreads(opts?: {
    limit?: number;
    include_archived?: boolean;
    /** Overrides `DEFAULT_REQUEST_TIMEOUT_MS` for this call — for callers that
     *  treat the answer as optional decoration and would rather open without it
     *  than wait out a stalled engine. */
    timeoutMs?: number;
  }): Promise<ThreadRecord[]> {
    const params = new URLSearchParams();
    if (opts?.limit) params.set("limit", String(opts.limit));
    if (opts?.include_archived) params.set("include_archived", "true");
    const qs = params.toString() ? `?${params.toString()}` : "";
    return (await this.get(`/v1/threads${qs}`, opts?.timeoutMs)) as ThreadRecord[];
  }

  /**
   * `GET /v1/threads/summary`
   *
   * The runtime builds every row from a full thread-detail read
   * (`get_thread_detail` per thread, a whole-store turns+items walk), so this
   * is the one listing whose cost is seconds-per-thread: ~25s for 72 threads
   * against a 189MB store, measured 2026-09-17. It therefore takes its own
   * timeout rather than the 30s default, because a store busy with a running
   * turn used to push it past that default and the rail went blank.
   */
  async listThreadsSummary(opts?: {
    limit?: number;
    search?: string;
    /** Overrides `DEFAULT_REQUEST_TIMEOUT_MS` for this call. */
    timeoutMs?: number;
  }): Promise<ThreadSummary[]> {
    const params = new URLSearchParams();
    if (opts?.limit) params.set("limit", String(opts.limit));
    if (opts?.search) params.set("search", opts.search);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return (await this.get(`/v1/threads/summary${qs}`, opts?.timeoutMs)) as ThreadSummary[];
  }

  async getThread(threadId: string): Promise<ThreadRecord> {
    const resp = (await this.get(`/v1/threads/${threadId}`)) as ThreadRecord & {
      thread?: ThreadRecord;
    };
    // The server returns ThreadDetail { thread, turns, items, latest_seq }
    // so we must extract the inner ThreadRecord.
    if (resp && typeof resp === "object" && resp.thread) {
      return resp.thread;
    }
    return resp;
  }

  /**
   * Patch a thread. The route pair (`model_provider` + `model_provider_id`,
   * the same pair `POST /v1/threads` and the provider picker use) moves an
   * existing conversation onto another provider: the runtime preflights the
   * target route, saves it on the thread record, keeps the history, and the
   * next turn runs there. A runtime older than that field refuses the request
   * (`At least one thread field is required`) rather than accepting it and
   * changing nothing — see `ChatProvider.moveConversationOntoRoute`.
   */
  async updateThread(threadId: string, updates: {
    archived?: boolean;
    allow_shell?: boolean;
    trust_mode?: boolean;
    auto_approve?: boolean;
    mode?: string;
    permission_posture?: string;
    model?: string;
    model_provider?: string;
    model_provider_id?: string;
    title?: string;
    workspace?: string;
  }): Promise<ThreadRecord> {
    return (await this.patch(`/v1/threads/${threadId}`, updates)) as ThreadRecord;
  }

  // ── Turns ──

  async startTurn(
    threadId: string,
    prompt: string,
    opts?: { model?: string; mode?: string; reasoning_effort?: string; auto_approve?: boolean; trust_mode?: boolean; permission_posture?: string }
  ): Promise<StartTurnResponse> {
    const body: Record<string, unknown> = { prompt };
    if (opts?.model) body.model = opts.model;
    if (opts?.mode) body.mode = opts.mode;
    if (opts?.reasoning_effort) body.reasoning_effort = opts.reasoning_effort;
    if (opts?.auto_approve !== undefined) body.auto_approve = opts.auto_approve;
    if (opts?.trust_mode !== undefined) body.trust_mode = opts.trust_mode;
    if (opts?.permission_posture) body.permission_posture = opts.permission_posture;
    return (await this.post(
      `/v1/threads/${threadId}/turns`,
      body
    )) as StartTurnResponse;
  }

  async interruptTurn(threadId: string, turnId: string): Promise<void> {
    await this.post(`/v1/threads/${threadId}/turns/${turnId}/interrupt`, {});
  }

  /** Steer a running turn (mid-turn user guidance). Mirrors TUI's steering
   *  input: the prompt is appended as a user message on the active turn and
   *  delivered to the engine mid-stream. */
  async steerTurn(threadId: string, turnId: string, prompt: string): Promise<TurnRecord> {
    return (await this.post(
      `/v1/threads/${threadId}/turns/${turnId}/steer`,
      { prompt }
    )) as TurnRecord;
  }

  /** Request a manual context compaction. The engine accepts it (202) and does
   *  the work asynchronously on its own turn, reporting progress and outcome
   *  through the thread's event stream — so the returned turn id is the handle
   *  the caller uses to tell that turn apart from a normal one. */
  async compactThread(threadId: string, reason?: string): Promise<StartTurnResponse> {
    const body: Record<string, unknown> = {};
    if (reason) body.reason = reason;
    return (await this.post(
      `/v1/threads/${threadId}/compact`,
      body
    )) as StartTurnResponse;
  }

  // ── Undo / Retry ──

  async undoThreadTurn(
    threadId: string,
    opts?: { depth?: number }
  ): Promise<UndoTurnResponse> {
    const body: Record<string, unknown> = {};
    if (opts?.depth !== undefined) body.depth = opts.depth;
    return (await this.post(
      `/v1/threads/${threadId}/undo`,
      body
    )) as UndoTurnResponse;
  }

  /** Full undo that mirrors TUI's `/undo`: tries snapshot-based file
   *  rollback first, then removes the last conversation turn. */
  async patchUndoThreadTurn(
    threadId: string,
    opts?: { depth?: number }
  ): Promise<PatchUndoResponse> {
    const body: Record<string, unknown> = {};
    if (opts?.depth !== undefined) body.depth = opts.depth;
    return (await this.post(
      `/v1/threads/${threadId}/patch-undo`,
      body
    )) as PatchUndoResponse;
  }

  async retryThreadTurn(
    threadId: string,
    opts?: { depth?: number; prompt?: string }
  ): Promise<RetryTurnResponse> {
    const body: Record<string, unknown> = {};
    if (opts?.depth !== undefined) body.depth = opts.depth;
    if (opts?.prompt) body.prompt = opts.prompt;
    return (await this.post(
      `/v1/threads/${threadId}/retry`,
      body
    )) as RetryTurnResponse;
  }

  /** Fork a thread at one named user turn — the transcript's per-turn branch
   *  action. The fork keeps the turns *before* `turnId`, drops that turn and
   *  everything after, and answers with the same receipt `/undo` does, so the
   *  dropped prompt can go back into the composer for editing.
   *
   *  `turnId` comes from `GET /v1/threads/{id}` and must name a user turn.
   *  The engine resolves it deliberately: a client that counts turns to build
   *  a `depth` counts a different list (steers, image-only prompts and
   *  injected handoffs each sit on one side only) and forks the wrong prefix
   *  while reporting success. */
  async forkThreadAtTurn(
    threadId: string,
    turnId: string
  ): Promise<UndoTurnResponse> {
    return (await this.post(`/v1/threads/${threadId}/fork-at-turn`, {
      turn_id: turnId,
    })) as UndoTurnResponse;
  }

  // ── Snapshots ──

  async listSnapshots(opts?: { limit?: number }): Promise<SnapshotEntry[]> {
    const params = new URLSearchParams();
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    const qs = params.toString();
    const path = `/v1/snapshots${qs ? "?" + qs : ""}`;
    return (await this.get(path)) as SnapshotEntry[];
  }

  async restoreSnapshot(snapshotId: string): Promise<{ restored: string }> {
    return (await this.post(
      `/v1/snapshots/${snapshotId}/restore`,
      {}
    )) as { restored: string };
  }

  /** Restore a single file to the revision the change record was built from.
   *
   *  This is the file-scoped counterpart of `restoreSnapshot` and the only
   *  restore surface the Changes panel may use: the whole-workspace snapshot
   *  restore would roll back every other file the turn touched.
   *
   *  The engine restores exactly the snapshot the client names: `snapshotId`
   *  is the `tool:<call_id>` restore point taken before the selected change,
   *  and `expectedHash` is the `sha256:` digest of the bytes the panel showed
   *  (or `absent` when it showed the file deleted). It refuses with 409 rather
   *  than guess when the file moved since, so a stale review cannot silently
   *  overwrite later edits. */
  async revertThreadFile(
    threadId: string,
    revert: { path: string; snapshotId: string; expectedHash: string }
  ): Promise<RevertThreadFileResponse> {
    return (await this.post(`/v1/threads/${threadId}/file-revert`, {
      path: revert.path,
      snapshot_id: revert.snapshotId,
      expected_hash: revert.expectedHash,
    })) as RevertThreadFileResponse;
  }

  /** What one tool call changed, from the workspace restore points the engine
   *  recorded around it.
   *
   *  A shell command records no `metadata.mutation`, so its own writes reach
   *  the UI only through these two restore points (`tool:<call_id>` and
   *  `post-tool:<call_id>`, both on the turn record). The engine answers with
   *  the change kind, line counts and a patch per path, read from the two
   *  trees rather than from the work tree as it is now.
   *
   *  A `state` other than `captured` means the span will never resolve — the
   *  call was never bounded, or its closing snapshot was lost — which must be
   *  read as "unknown", never as "changed nothing". */
  async getCallChanges(
    threadId: string,
    turnId: string,
    toolCallId: string,
    opts?: { limit?: number }
  ): Promise<CallChangesResponse> {
    // The call id is the model endpoint's own opaque string, not one of ours:
    // it can carry characters that mean something in a URL path (a gateway
    // here hands back `call_01_...|<uuid>`). Encode every segment so the id
    // reaches the route as the engine recorded it, whatever it contains.
    const qs = opts?.limit ? `?limit=${opts.limit}` : "";
    return (await this.get(
      `/v1/threads/${encodeURIComponent(threadId)}/turns/${encodeURIComponent(turnId)}` +
        `/calls/${encodeURIComponent(toolCallId)}/changes${qs}`
    )) as CallChangesResponse;
  }

  // ── Memory (native store, mirrors TUI's /v1/memory) ──

  /** List native memory entries. `q` filters by full-text search;
   *  `scope` filters to "global" or "workspace". */
  async listMemory(opts?: {
    limit?: number;
    q?: string;
    scope?: "global" | "workspace";
  }): Promise<MemoryListResponse> {
    const params = new URLSearchParams();
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts?.q) params.set("q", opts.q);
    if (opts?.scope) params.set("scope", opts.scope);
    const qs = params.toString();
    const path = `/v1/memory${qs ? "?" + qs : ""}`;
    return (await this.get(path)) as MemoryListResponse;
  }

  async getMemoryEntry(id: number): Promise<MemoryEntryResponse> {
    return (await this.get(`/v1/memory/${id}`)) as MemoryEntryResponse;
  }

  /** Append a memory note. Scope defaults to "global" on the server. */
  async createMemoryEntry(
    text: string,
    scope?: "global" | "workspace"
  ): Promise<MemoryEntryResponse> {
    const body: Record<string, unknown> = { text };
    if (scope) body.scope = scope;
    return (await this.post("/v1/memory", body)) as MemoryEntryResponse;
  }

  /** Clear memory entries for the given scope (destructive). */
  async clearMemory(scope: "global" | "workspace" | "all"): Promise<ClearMemoryResponse> {
    return (await this.delete(
      `/v1/memory?scope=${encodeURIComponent(scope)}`
    )) as ClearMemoryResponse;
  }

  // ── Context Lens (review candidates, correct and forget) ──

  /** Read the Context Lens snapshot: what the store holds, why each entry is
   *  or is not in context, and which review controls this caller holds.
   *
   *  This is the only read that shows `candidate` entries — `listMemory`'s
   *  flat listing is filtered to live memory on the engine side — and it
   *  reports `can_review` / `can_forget` rather than implying them, so a
   *  caller can hide a control it does not hold instead of failing on click. */
  async getMemoryLens(opts?: {
    threadId?: string;
    after?: string;
    limit?: number;
  }): Promise<MemoryLensSnapshot> {
    const params = new URLSearchParams();
    if (opts?.threadId) params.set("thread_id", opts.threadId);
    if (opts?.after) params.set("after", opts.after);
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    const qs = params.toString();
    return (await this.get(
      `/v1/memory/lens${qs ? "?" + qs : ""}`
    )) as MemoryLensSnapshot;
  }

  /** Approve, reject, forget or re-preference one Lens entry.
   *
   *  `revision` is the revision the caller read. The engine treats a write
   *  against an entry that has moved on as a conflict rather than applying it
   *  to whatever now occupies that id, so callers pass what they displayed and
   *  re-read afterwards.
   *
   *  The response repeats the engine's own caveat: this changes what later
   *  turns are given, never what a model has already received. */
  async memoryLensAction(
    command: MemoryLensAction
  ): Promise<MemoryLensActionResponse> {
    return (await this.post("/v1/memory/lens/actions", {
      command,
    })) as MemoryLensActionResponse;
  }

  // ── Approvals ──

  /** Answer one approval.
   *
   *  `remember` records a grant scoped to the tool and its argument class. The
   *  runtime takes two scopes for it: `thread` keeps the grant in this
   *  conversation (the default, and what every engine before the field
   *  understood), `workspace` also writes a standing rule for this repository
   *  so a later call there stops asking. The engine rejects a scope sent
   *  without `remember`, or a workspace scope on a denial, so both are gated
   *  here rather than left to become a 400 the user sees as a failed click.
   *
   *  `client` names the surface answering. It is not decoration: an approval
   *  the engine reserved for the person (a forced prompt under Full Access) is
   *  answered only when the caller says it is an owner surface, and writing a
   *  repository-wide rule is gated the same way — without it the runtime
   *  answers 403 `owner_required` and the click looks broken. `desktop` is the
   *  honest label for a panel a person is clicking in; the bearer token this
   *  client holds is the master token, so the runtime accepts the claim. */
  async decideApproval(
    approvalId: string,
    decision: "allow" | "deny",
    remember = false,
    scope: "thread" | "workspace" = "thread"
  ): Promise<void> {
    const body: Record<string, unknown> = { decision, remember, client: "desktop" };
    if (remember && decision === "allow") body.remember_scope = scope;
    await this.post(`/v1/approvals/${approvalId}`, body);
  }

  // ── User Input ──

  async submitUserInput(
    threadId: string,
    inputId: string,
    answers: Array<{ id: string; label: string; value: string }>
  ): Promise<void> {
    await this.post(`/v1/user-input/${threadId}/${inputId}`, { answers });
  }

  // ── Detail ──

  async getThreadDetail(threadId: string, opts?: { timeoutMs?: number }): Promise<ThreadDetailResponse> {
    return (await this.get(
      `/v1/threads/${threadId}`,
      opts?.timeoutMs
    )) as ThreadDetailResponse;
  }

  // ── Health ──

  async health(): Promise<{ status: string; service: string; mode: string }> {
    return (await this.get("/health")) as { status: string; service: string; mode: string };
  }

  // ── Tasks ──

  async listTasks(opts?: { limit?: number; workspace?: string }): Promise<{ tasks: TaskSummary[]; counts: TaskCounts }> {
    const params = new URLSearchParams();
    if (opts?.limit) params.set("limit", String(opts.limit));
    if (opts?.workspace) params.set("workspace", opts.workspace);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return (await this.get(`/v1/tasks${qs}`)) as { tasks: TaskSummary[]; counts: TaskCounts };
  }

  async createTask(opts: {
    prompt: string;
    model?: string;
    /** Provider kind for the task thread's route; see `createThread`. */
    model_provider?: string;
    /** Exact configured route for the task thread; see `createThread`. */
    model_provider_id?: string;
    mode?: string;
    workspace?: string;
    auto_approve?: boolean;
    /** Permission posture the task's own thread starts on (`ask` /
     *  `auto_review` / `full_access`). The engine derives `auto_approve` from
     *  it, and only reads that bit when no posture is given. */
    permission_posture?: string;
  }): Promise<TaskRecord> {
    return (await this.post("/v1/tasks", opts)) as TaskRecord;
  }

  async getTask(taskId: string): Promise<TaskRecord> {
    return (await this.get(`/v1/tasks/${taskId}`)) as TaskRecord;
  }

  async cancelTask(taskId: string): Promise<void> {
    await this.post(`/v1/tasks/${taskId}/cancel`, {});
  }

  // ── Engine command catalog ──

  /** `GET /v1/commands` — the engine's live command catalog: builtins, the
   *  workspace's user commands, and plugin commands. Pass `threadId` to
   *  resolve plugin command registrations against that thread; the returned
   *  `registration_id` is the token `runThreadCommand` requires. */
  async listCommands(threadId?: string): Promise<EngineCommandEntry[]> {
    const params = new URLSearchParams();
    if (threadId) params.set("thread_id", threadId);
    const qs = params.toString();
    const path = `/v1/commands${qs ? "?" + qs : ""}`;
    const response = (await this.get(path)) as { commands: EngineCommandEntry[] };
    return response.commands ?? [];
  }

  /** `POST /v1/threads/{id}/commands` — execute one Runtime (plugin)
   *  command. `operation_key` is a fresh idempotency token: the engine
   *  refuses a reuse whose request does not match the recorded one, and
   *  replays the recorded result when it does. */
  async runThreadCommand(
    threadId: string,
    opts: {
      name: string;
      args: string;
      registrationId: string;
      expectedWorkspace: string;
    }
  ): Promise<RuntimeCommandResult> {
    return (await this.post(`/v1/threads/${threadId}/commands`, {
      name: opts.name,
      args: opts.args,
      registration_id: opts.registrationId,
      operation_key: `gui-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
      expected_workspace: opts.expectedWorkspace,
    })) as RuntimeCommandResult;
  }

  /** `POST /v1/threads/{id}/commands/builtin` — execute one terminal
   *  built-in command against the thread. Engines without the route (older
   *  builds) answer 404; callers fall back to describing the command. */
  async runBuiltinCommand(
    threadId: string,
    name: string,
    args?: string
  ): Promise<BuiltinCommandApiResponse> {
    return (await this.post(`/v1/threads/${threadId}/commands/builtin`, {
      name,
      ...(args ? { args } : {}),
    })) as BuiltinCommandApiResponse;
  }

  /** `GET /v1/hooks` — the engine's configured hooks, one table shared with
   *  the terminal. Pass `threadId` to resolve against that thread's
   *  workspace. */
  async listHooks(threadId?: string): Promise<HooksResponse> {
    const params = new URLSearchParams();
    if (threadId) params.set("thread_id", threadId);
    const qs = params.toString();
    return (await this.get(`/v1/hooks${qs ? "?" + qs : ""}`)) as HooksResponse;
  }

  /** `GET /v1/jobs` — every thread's tracked background shell jobs. */
  async listJobs(): Promise<JobListResponse> {
    return (await this.get("/v1/jobs")) as JobListResponse;
  }

  /** `POST /v1/threads/{id}/jobs/{jobId}/kill` — stop one background job.
   *  The job lives on a thread, so callers resolve `threadId` from
   *  `listJobs()` first. */
  async killThreadJob(threadId: string, jobId: string): Promise<void> {
    await this.post(`/v1/threads/${threadId}/jobs/${encodeURIComponent(jobId)}/kill`, {});
  }

  // ── Skills ──

  async listSkills(): Promise<SkillsResponse> {
    return (await this.get("/v1/skills")) as SkillsResponse;
  }

  /** One skill's routing metadata plus its SKILL.md body — the input to a
   *  client-side activation. Requires the engine's `skill_detail` capability;
   *  callers must gate on it (`apiCapabilities.skillDetail`) rather than
   *  discovering the 404 at activation time. */
  async getSkillDetail(name: string): Promise<SkillDetail> {
    return (await this.get(`/v1/skills/${encodeURIComponent(name)}`)) as SkillDetail;
  }

  async setSkillEnabled(name: string, enabled: boolean): Promise<SetSkillEnabledResponse> {
    return (await this.post(`/v1/skills/${encodeURIComponent(name)}`, { enabled })) as SetSkillEnabledResponse;
  }

  /** Install a remote skill (`github:owner/repo`, raw URL, or registry name)
   *  through the engine's mutation controller. The engine applies its own
   *  network policy: a host that needs approval answers 403 with the reason,
   *  and a denied host answers 403 too — the message tells them apart. */
  async installSkill(
    source: string,
    scope?: "project" | "global"
  ): Promise<SkillMutationReceiptResponse> {
    const body: Record<string, unknown> = { source };
    if (scope) body.scope = scope;
    return (await this.post("/v1/skills/install", body)) as SkillMutationReceiptResponse;
  }

  async updateSkill(
    name: string,
    opts?: { scope?: "project" | "global"; expectedDigest?: string }
  ): Promise<SkillMutationReceiptResponse> {
    const body: Record<string, unknown> = {};
    if (opts?.scope) body.scope = opts.scope;
    if (opts?.expectedDigest) body.expected_digest = opts.expectedDigest;
    return (await this.post(
      `/v1/skills/${encodeURIComponent(name)}/update`,
      body
    )) as SkillMutationReceiptResponse;
  }

  async uninstallSkill(
    name: string,
    opts?: { scope?: "project" | "global"; expectedDigest?: string }
  ): Promise<SkillMutationReceiptResponse> {
    const params = new URLSearchParams();
    if (opts?.scope) params.set("scope", opts.scope);
    if (opts?.expectedDigest) params.set("expected_digest", opts.expectedDigest);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return (await this.delete(
      `/v1/skills/${encodeURIComponent(name)}${qs}`
    )) as SkillMutationReceiptResponse;
  }

  async trustSkill(
    name: string,
    opts?: { scope?: "project" | "global"; expectedDigest?: string }
  ): Promise<SkillMutationReceiptResponse> {
    const body: Record<string, unknown> = {};
    if (opts?.scope) body.scope = opts.scope;
    if (opts?.expectedDigest) body.expected_digest = opts.expectedDigest;
    return (await this.post(
      `/v1/skills/${encodeURIComponent(name)}/trust`,
      body
    )) as SkillMutationReceiptResponse;
  }

  /** Read-only integrity/trust/provenance receipt for one skill. */
  async auditSkill(
    name: string,
    opts?: { scope?: "project" | "global" }
  ): Promise<SkillAuditResponse> {
    const params = new URLSearchParams();
    if (opts?.scope) params.set("scope", opts.scope);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return (await this.get(
      `/v1/skills/${encodeURIComponent(name)}/audit${qs}`
    )) as SkillAuditResponse;
  }

  // ── MCP servers ──
  //
  // The engine owns the MCP config and is its only writer, so every mutation
  // is conditional: the caller reads the list (which carries the revision) and
  // presents that revision back. Two clients editing at once cannot silently
  // overwrite each other — the loser gets `412` and re-reads. Only entries the
  // engine reports as `writable` (i.e. owned by the global config) can be
  // changed here; a project or plugin entry is refused with its origin named.

  async listMcpServers(): Promise<McpServersResponse> {
    return (await this.get("/v1/apps/mcp/servers")) as McpServersResponse;
  }

  /** The tools the model can currently see, grouped by server. With
   *  `connect: true` the engine tries to reach each server first (spawning a
   *  stdio child or opening the HTTP session) and reports the outcome per
   *  server, which is also how the panel's Connect action works. */
  async listMcpTools(opts?: { server?: string; connect?: boolean }): Promise<McpToolsResponse> {
    const params = new URLSearchParams();
    if (opts?.server) params.set("server", opts.server);
    if (opts?.connect) params.set("connect", "true");
    const qs = params.toString() ? `?${params.toString()}` : "";
    return (await this.get(`/v1/apps/mcp/tools${qs}`)) as McpToolsResponse;
  }

  async createMcpServer(
    request: McpCreateServerRequest,
    revision: string
  ): Promise<McpServerDetail> {
    return (await this.requestWithHeader(
      "POST",
      "/v1/apps/mcp/servers",
      request,
      { "If-Match": revision }
    )) as McpServerDetail;
  }

  async deleteMcpServer(name: string, revision: string): Promise<McpServerActionReceipt> {
    return (await this.requestWithHeader(
      "DELETE",
      `/v1/apps/mcp/servers/${encodeURIComponent(name)}`,
      undefined,
      { "If-Match": revision }
    )) as McpServerActionReceipt;
  }

  /** Turn one server on or off. The engine writes both the `enabled` and the
   *  legacy `disabled` flag, so the two can never disagree. */
  async setMcpServerEnabled(    name: string,
    enabled: boolean,
    revision: string
  ): Promise<McpServerActionReceipt> {
    const action = enabled ? "enable" : "disable";
    return (await this.requestWithHeader(
      "POST",
      `/v1/apps/mcp/servers/${encodeURIComponent(name)}/${action}`,
      {},
      { "If-Match": revision }
    )) as McpServerActionReceipt;
  }

  /** Retry one server's connection without disturbing its healthy siblings.
   *  Not conditional: it reads config, not writes. */
  async reconnectMcpServer(name: string): Promise<McpServerActionReceipt> {
    return (await this.post(
      `/v1/apps/mcp/servers/${encodeURIComponent(name)}/reconnect`,
      {}
    )) as McpServerActionReceipt;
  }

  /** Servers other tools found on this machine (Claude Code's `~/.claude.json`,
   *  a project's `.mcp.json`, a marketplace manifest). Reading never connects
   *  or spawns anything. */
  async previewMcpImports(): Promise<McpImportPreview> {
    return (await this.get("/v1/apps/mcp/imports")) as McpImportPreview;
  }

  /** Approve or decline one reviewed candidate. `contentHash` must be the one
   *  from the preview — the approval is bound to exactly what was read. */
  async applyMcpImport(
    request: { id: string; content_hash: string; decision: "approve" | "decline" },
    revision: string
  ): Promise<McpImportReceipt> {
    return (await this.requestWithHeader(
      "POST",
      "/v1/apps/mcp/imports",
      request,
      { "If-Match": revision }
    )) as McpImportReceipt;
  }

  // ── Sessions ──

  /**
   * `GET /v1/sessions`
   *
   * `includeArchived` is the Sessions rail's archive toggle. Without it the
   * engine answers with active records only — archived ones are hidden by the
   * shared projection, not missing from disk, so a workspace whose sessions
   * have all aged out looked empty and its history could not be searched.
   */
  async listSessions(opts?: {
    limit?: number;
    search?: string;
    includeArchived?: boolean;
  }): Promise<SessionsResponse> {
    const params = new URLSearchParams();
    if (opts?.limit) params.set("limit", String(opts.limit));
    if (opts?.search) params.set("search", opts.search);
    if (opts?.includeArchived) params.set("include_archived", "true");
    const qs = params.toString() ? `?${params.toString()}` : "";
    return (await this.get(`/v1/sessions${qs}`)) as SessionsResponse;
  }

  async getSession(sessionId: string): Promise<SessionDetailResponse> {
    return (await this.get(`/v1/sessions/${sessionId}`)) as SessionDetailResponse;
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.delete(`/v1/sessions/${sessionId}`);
  }

  // NOTE: the runtime's `ResumeSessionRequest` carries only model/mode
  // (see runtime_api/sessions.rs); a `permission_posture` sent here would be
  // silently dropped, so the resumed thread derives its posture from the
  // persisted session instead.
  async resumeSessionThread(sessionId: string, opts?: { model?: string; mode?: string }): Promise<ResumeSessionResponse & { created: boolean }> {
    const body: Record<string, unknown> = {};
    if (opts?.model) body.model = opts.model;
    if (opts?.mode) body.mode = opts.mode;
    const { statusCode, body: payload } = await this.requestWithStatus(
      "POST",
      `/v1/sessions/${sessionId}/resume-thread`,
      body
    );
    // `201` — the runtime created a thread for this session. `200` — the
    // session was already open, and this is the thread that holds it. The
    // caller has to tell them apart: renaming a reopened thread overwrites
    // whatever title it already carries.
    return { ...(payload as ResumeSessionResponse), created: statusCode === 201 };
  }

  async saveThreadAsSession(threadId: string, sessionId?: string): Promise<SaveThreadAsSessionResponse> {
    const result = (await this.post(
      `/v1/sessions`,
      { thread_id: threadId }
    )) as SaveThreadAsSessionResponse;
    const normalizedSessionId = sessionId?.trim();
    if (normalizedSessionId && normalizedSessionId !== result.session_id) {
      try {
        await this.delete(`/v1/sessions/${normalizedSessionId}`);
      } catch {
        // Best-effort cleanup when the runtime lacks in-place session update.
      }
    }
    return result;
  }

  /**
   * PUT /v1/sessions — save (or update) a session from the engine's live state.
   * If `sessionId` is provided, updates the existing session in-place (same
   * thread → same session). Otherwise creates a new session.
   * This mirrors TUI's `build_session_snapshot` auto-save behavior.
   *
   * Falls back to POST /v1/sessions on TUI < v0.8.61 (which lacks PUT).
   * POST always creates a new session, so same-thread dedup won't work,
   * but at least the save itself succeeds.
   */
  async saveCurrentSession(threadId: string, sessionId?: string): Promise<SaveThreadAsSessionResponse> {
    const body: Record<string, unknown> = { thread_id: threadId };
    if (sessionId) body.session_id = sessionId;
    try {
      return (await this.put(`/v1/sessions`, body)) as SaveThreadAsSessionResponse;
    } catch (err) {
      // PUT /v1/sessions was added in v0.8.61.  On older TUI the endpoint
      // returns 405 Method Not Allowed.  Fall back to POST which always
      // creates a new session (no in-place update, but at least the save
      // succeeds). The caller is responsible for logging the outcome.
      if (err instanceof Error && err.message.includes("405")) {
        return (await this.post(`/v1/sessions`, { thread_id: threadId })) as SaveThreadAsSessionResponse;
      }
      throw err;
    }
  }

  // ── Workspace ──

  async getWorkspaceStatus(): Promise<WorkspaceStatusResponse> {
    return (await this.get("/v1/workspace/status")) as WorkspaceStatusResponse;
  }

  /**
   * Record or revoke this workspace's trust.
   *
   * The engine owns the decision — it writes the same user config its own
   * `is_workspace_trusted` gate reads, through the same function behind the
   * TUI's `/trust on --save`. The GUI asks here rather than editing that file
   * itself, so there is exactly one writer and one source of truth.
   */
  async setWorkspaceTrust(trusted: boolean): Promise<WorkspaceTrustResponse> {
    return (await this.post("/v1/workspace/trust", { trusted })) as WorkspaceTrustResponse;
  }

  // ── Runtime ──

  async getRuntimeInfo(): Promise<RuntimeInfoResponse> {
    return (await this.get("/v1/runtime/info")) as RuntimeInfoResponse;
  }

  async probeRuntimeCapabilities(): Promise<RuntimeApiCapabilities> {
    const [
      saveSession,
      threadUndo,
      threadPatchUndo,
      threadRetry,
      turnSteer,
      snapshotList,
      snapshotRestore,
      threadUsage,
      threadContext,
      threadFileRevert,
      threadForkAtTurn,
      callChanges,
      runtimeFlags,
    ] = await Promise.all([
      this.probePath("/v1/sessions"),
      this.probePath("/v1/threads/__probe__/undo"),
      this.probePath("/v1/threads/__probe__/patch-undo"),
      this.probePath("/v1/threads/__probe__/retry"),
      this.probePath("/v1/threads/__probe__/turns/__probe__/steer"),
      this.probePath("/v1/snapshots"),
      this.probePath("/v1/snapshots/__probe__/restore"),
      // POST-probe: the usage route is GET-only, so a POST on an existing
      // route yields 405 Method Not Allowed (→ true), while a missing route
      // on older runtimes yields 404 (→ false). A GET probe would invoke
      // the handler and conflate "thread not found" 404 with "no route" 404.
      this.probePath("/v1/threads/__probe__/usage", "POST"),
      // Same POST-probe for the same reason: `/context` is GET-only, so a POST
      // answers 405 where the route exists and 404 where it does not. A GET
      // probe would run the handler, whose unknown-thread 404 is
      // indistinguishable from a missing route.
      this.probePath("/v1/threads/__probe__/context", "POST"),
      // GET-probe for the same reason in reverse: file-revert is POST-only, so
      // GET yields 405 on an engine that has it. Probing with POST would run
      // the handler and get 404 for the unknown `__probe__` thread — a false
      // negative that would disable the button on an engine that supports it.
      this.probePath("/v1/threads/__probe__/file-revert"),
      // GET-probe for the same reason: fork-at-turn is POST-only, so GET
      // answers 405 on the engine that has it and 404 on one predates
      // it. A POST probe would run the handler instead and read its
      // unknown-thread 404 as "no such route".
      this.probePath("/v1/threads/__probe__/fork-at-turn"),
      // GET-probe again: the call-change route is GET-only, so POST answers
      // 405 where it exists. A GET probe would run the handler and read its
      // unknown-thread 404 as "no such route".
      this.probePath(
        "/v1/threads/__probe__/turns/__probe__/calls/__probe__/changes",
        "POST"
      ),
      // Feature-detect the skill and MCP families from the engine's own
      // capability flags rather than by probing: a 404 from `/v1/skills/{name}`
      // means "no such skill", which is indistinguishable from "no such
      // route". (The install path *is* probeable — a GET there answers 405 —
      // but that only proves the install route, not the detail one.)
      this.probeRuntimeInfoFlags(),
    ]);

    return {
      saveSession,
      threadUndo,
      threadPatchUndo,
      threadRetry,
      turnSteer,
      snapshotList,
      snapshotRestore,
      threadUsage,
      threadContext,
      threadFileRevert,
      threadForkAtTurn,
      callChanges,
      skillLifecycle: runtimeFlags.skill_lifecycle,
      skillDetail: runtimeFlags.skill_detail,
      mcpServerManagement: runtimeFlags.mcp_server_management,
      memory: runtimeFlags.memory,
    };
  }

  /** Read `GET /v1/runtime/info`'s capability flags. Each defaults to false,
   *  so an engine that predates the field (or a failed request) disables the
   *  Skills panel's mutations and activation and the MCP panel entirely,
   *  rather than promising an operation the route will 404. */
  private async probeRuntimeInfoFlags(): Promise<{
    skill_lifecycle: boolean;
    skill_detail: boolean;
    mcp_server_management: boolean;
    memory: boolean;
  }> {
    try {
      const info = (await this.get("/v1/runtime/info")) as {
        capabilities?: Record<string, unknown>;
      };
      return {
        skill_lifecycle: info.capabilities?.skill_lifecycle === true,
        skill_detail: info.capabilities?.skill_detail === true,
        mcp_server_management: info.capabilities?.mcp_server_management === true,
        memory: info.capabilities?.memory === true,
      };
    } catch {
      return {
        skill_lifecycle: false,
        skill_detail: false,
        mcp_server_management: false,
        memory: false,
      };
    }
  }

  // ── Usage ──

  async getUsage(opts?: { since?: string; until?: string; group_by?: string }): Promise<UsageAggregation> {
    const params = new URLSearchParams();
    if (opts?.since) params.set("since", opts.since);
    if (opts?.until) params.set("until", opts.until);
    if (opts?.group_by) params.set("group_by", opts.group_by);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return (await this.get(`/v1/usage${qs}`)) as UsageAggregation;
  }

  /** Thread-scoped token + cost totals computed by the TUI runtime — the
   *  authoritative source for the GUI's session-cost display. Prefers the
   *  dedicated per-thread endpoint (recorded-time pricing in both published
   *  currencies, including native CNY); falls back to the
   *  `/v1/usage?group_by=thread` bucket on older runtimes, which carries
   *  USD only (no `cost_cny`). A thread with no turns returns zeros from
   *  the endpoint and has no bucket in the fallback. */
  async getThreadUsage(threadId: string): Promise<UsageTotals> {
    const resp = (await this.get(`/v1/threads/${threadId}/usage`)) as ThreadUsageResponse;
    return resp.totals;
  }

  /** Live context-window posture for one thread — how full the model's window
   *  is, as a percentage and in the token readings it was derived from.
   *  `live: false` means only the stored route resolved (no engine loaded) and
   *  `usage_percent` is null; the caller then shows no reading rather than a
   *  zero it cannot prove. */
  async getThreadContext(threadId: string): Promise<ThreadContextResponse> {
    return (await this.get(`/v1/threads/${threadId}/context`)) as ThreadContextResponse;
  }

  /** Fallback for runtimes without the per-thread usage endpoint: the
   *  same accumulation scoped via `group_by=thread` (USD only). */
  async getThreadUsageBucket(threadId: string): Promise<UsageBucket | undefined> {
    const aggregation = await this.getUsage({ group_by: "thread" });
    return aggregation.buckets.find((bucket) => bucket.key === threadId);
  }

  // ── Automations ──

  async listAutomations(): Promise<AutomationRecord[]> {
    return (await this.get("/v1/automations")) as AutomationRecord[];
  }

  async getAutomation(automationId: string): Promise<AutomationRecord> {
    return (await this.get(`/v1/automations/${automationId}`)) as AutomationRecord;
  }

  async createAutomation(req: CreateAutomationRequest): Promise<AutomationRecord> {
    return (await this.post("/v1/automations", req)) as AutomationRecord;
  }

  async updateAutomation(automationId: string, req: UpdateAutomationRequest): Promise<AutomationRecord> {
    return (await this.patch(`/v1/automations/${automationId}`, req)) as AutomationRecord;
  }

  async deleteAutomation(automationId: string): Promise<void> {
    await this.delete(`/v1/automations/${automationId}`);
  }

  async runAutomation(automationId: string): Promise<AutomationRecord> {
    return (await this.post(`/v1/automations/${automationId}/run`, {})) as AutomationRecord;
  }

  async pauseAutomation(automationId: string): Promise<AutomationRecord> {
    return (await this.post(`/v1/automations/${automationId}/pause`, {})) as AutomationRecord;
  }

  async resumeAutomation(automationId: string): Promise<AutomationRecord> {
    return (await this.post(`/v1/automations/${automationId}/resume`, {})) as AutomationRecord;
  }

  async listAutomationRuns(automationId: string, opts?: { limit?: number }): Promise<AutomationRunRecord[]> {
    const params = new URLSearchParams();
    if (opts?.limit) params.set("limit", String(opts.limit));
    const qs = params.toString() ? `?${params.toString()}` : "";
    return (await this.get(`/v1/automations/${automationId}/runs${qs}`)) as AutomationRunRecord[];
  }

  // ── Agent Runs ──

  async listAgentRuns(): Promise<AgentRunsResponse> {
    return (await this.get("/v1/agent-runs")) as AgentRunsResponse;
  }

  async getAgentRun(runId: string): Promise<AgentRunRecord> {
    return (await this.get(`/v1/agent-runs/${runId}`)) as AgentRunRecord;
  }

  // ── Fleet (managed multi-agent runs) ──

  /** Roster members usable as `agent_profile` on roles. Older TUI builds
   *  without `GET /v1/fleet/profiles` answer 404; callers treat that as
   *  "no profile list" and fall back to free-text entry. */
  async listFleetProfiles(): Promise<FleetProfilesResponse | null> {
    try {
      return (await this.get("/v1/fleet/profiles")) as FleetProfilesResponse;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.startsWith("API error 404")) return null;
      throw err;
    }
  }

  async listFleetRuns(): Promise<FleetRunsResponse> {
    return (await this.get("/v1/fleet/runs")) as FleetRunsResponse;
  }

  /** Create a managed Fleet run. Only `this_computer` target is executable
   *  by the local runtime. Returns the created run summary + any warnings. */
  async createFleetRun(req: CreateFleetRunRequest): Promise<CreateFleetRunResponse> {
    const body: Record<string, unknown> = {
      target: "this_computer",
      roles: req.roles.map((r) => ({
        name: r.name,
        agent_profile: r.agent_profile ?? null,
      })),
      workflow: {
        id: req.workflow_id,
        kind: "parallel",
        tasks: req.tasks.map((t) => {
          const task: Record<string, unknown> = {
            id: t.id,
            name: t.name,
            instructions: t.instructions,
            worker: { role: t.role },
          };
          if (t.objective) task.objective = t.objective;
          return task;
        }),
      },
    };
    if (req.name) body.name = req.name;
    if (req.max_workers !== undefined) body.max_workers = req.max_workers;
    return (await this.post("/v1/fleet/runs", body)) as CreateFleetRunResponse;
  }

  async getFleetRun(runId: string): Promise<FleetRunSummary> {
    return (await this.get(`/v1/fleet/runs/${encodeURIComponent(runId)}`)) as FleetRunSummary;
  }

  async listFleetRunWorkers(runId: string): Promise<FleetWorkersResponse> {
    return (await this.get(`/v1/fleet/runs/${encodeURIComponent(runId)}/workers`)) as FleetWorkersResponse;
  }

  async listFleetRunReceipts(runId: string): Promise<FleetReceiptsResponse> {
    return (await this.get(`/v1/fleet/runs/${encodeURIComponent(runId)}/receipts`)) as FleetReceiptsResponse;
  }

  async startFleetRun(runId: string): Promise<Record<string, unknown>> {
    return (await this.post(`/v1/fleet/runs/${encodeURIComponent(runId)}/start`, {})) as Record<string, unknown>;
  }

  async stopFleetRun(runId: string): Promise<Record<string, unknown>> {
    return (await this.post(`/v1/fleet/runs/${encodeURIComponent(runId)}/stop`, {})) as Record<string, unknown>;
  }

  async getFleetWorker(workerId: string): Promise<FleetWorker> {
    return (await this.get(`/v1/fleet/workers/${encodeURIComponent(workerId)}`)) as FleetWorker;
  }

  async interruptFleetWorker(workerId: string): Promise<Record<string, unknown>> {
    return (await this.post(`/v1/fleet/workers/${encodeURIComponent(workerId)}/interrupt`, {})) as Record<string, unknown>;
  }

  async stopFleetWorker(workerId: string): Promise<Record<string, unknown>> {
    return (await this.post(`/v1/fleet/workers/${encodeURIComponent(workerId)}/stop`, {})) as Record<string, unknown>;
  }

  async restartFleetWorker(workerId: string): Promise<Record<string, unknown>> {
    return (await this.post(`/v1/fleet/workers/${encodeURIComponent(workerId)}/restart`, {})) as Record<string, unknown>;
  }

  /** Subscribe to a Fleet run's live event stream (SSE). Returns an
   *  AbortController to close the stream. Each event is a FleetRuntimeEvent. */
  streamFleetEvents(
    runId: string,
    onEvent: (event: FleetRuntimeEvent) => void,
    onError?: (err: Error) => void
  ): AbortController {
    const controller = new AbortController();
    const path = `/v1/fleet/runs/${encodeURIComponent(runId)}/events`;
    const url = new URL(path, this.baseUrl);

    const headers: Record<string, string> = { Accept: "text/event-stream" };
    if (this.authToken) {
      headers["Authorization"] = `Bearer ${this.authToken}`;
    }

    const req = http.get(url, { headers, signal: controller.signal }, (res) => {
      if (res.statusCode && res.statusCode >= 400) {
        let body = "";
        res.on("data", (c: Buffer) => (body += c.toString()));
        res.on("end", () => onError?.(new Error(`SSE error ${res.statusCode}: ${body}`)));
        return;
      }

      let buffer = "";
      let currentData: string | null = null;

      res.on("data", (chunk: Buffer) => {
        buffer += chunk.toString();
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          if (line.startsWith("data:")) {
            currentData = line.slice(5).trim();
          } else if (line === "" && currentData) {
            try {
              onEvent(JSON.parse(currentData) as FleetRuntimeEvent);
            } catch {
              // skip malformed events
            }
            currentData = null;
          }
          // ignore event:/id:/comment lines
        }
      });

      res.on("error", (err: Error) => {
        if (!controller.signal.aborted) onError?.(err);
      });
    });

    req.on("error", (err: Error) => {
      if (!controller.signal.aborted) onError?.(err);
    });
    return controller;
  }

  // ── Thread Goal (control plane) ──

  /** Fetch the persistent goal for a thread. Returns null when the thread has
   *  no goal (the endpoint answers 404). */
  async getThreadGoal(threadId: string): Promise<ThreadGoal | null> {
    try {
      return (await this.get(`/v1/threads/${encodeURIComponent(threadId)}/goal`)) as ThreadGoal;
    } catch (err) {
      if (err instanceof Error && err.message.includes("404")) {
        return null;
      }
      throw err;
    }
  }

  async upsertThreadGoal(threadId: string, objective: string, tokenBudget?: number): Promise<ThreadGoal> {
    const body: Record<string, unknown> = { objective };
    if (tokenBudget !== undefined) body.token_budget = tokenBudget;
    return (await this.put(`/v1/threads/${encodeURIComponent(threadId)}/goal`, body)) as ThreadGoal;
  }

  async deleteThreadGoal(threadId: string): Promise<void> {
    await this.delete(`/v1/threads/${encodeURIComponent(threadId)}/goal`);
  }

  async completeThreadGoal(threadId: string): Promise<ThreadGoal> {
    return (await this.post(`/v1/threads/${encodeURIComponent(threadId)}/goal/complete`, {})) as ThreadGoal;
  }

  async blockThreadGoal(threadId: string): Promise<ThreadGoal> {
    return (await this.post(`/v1/threads/${encodeURIComponent(threadId)}/goal/block`, {})) as ThreadGoal;
  }

  // ── Config ──

  async getConfig(): Promise<GuiConfigResponse> {
    return (await this.get("/v1/config")) as GuiConfigResponse;
  }

  async setConfig(req: SetConfigRequest): Promise<SetConfigResponse> {
    return (await this.post("/v1/config", req)) as SetConfigResponse;
  }

  async reloadConfig(): Promise<ReloadConfigResponse> {
    return (await this.post("/v1/config/reload", {})) as ReloadConfigResponse;
  }

  // ── Provider / Model catalog ──

  /**
   * List all supported providers and the currently active one.
   *
   * Backed by `GET /v1/providers`. The GUI should call this on startup and
   * whenever the provider picker needs to be rendered, then cache the result
   * for the session.
   */
  async listProviders(): Promise<ProvidersResponse> {
    return (await this.get("/v1/providers")) as ProvidersResponse;
  }

  /**
   * List the built-in model catalog for a provider.
   *
   * Backed by `GET /v1/providers/{id}/models`. Returns an empty list for
   * pass-through providers (Ollama, Custom) — callers should fall back to a
   * free-text input when `ProviderEntry.has_model_catalog` is false.
   *
   * `modelProviderId` selects one exact configured route and must be the
   * `model_provider_id` the provider catalog published for it — without it, a
   * named `[providers.<name>]` route is not addressable at all.
   */
  async listProviderModels(
    providerId: string,
    modelProviderId?: string
  ): Promise<ProviderModelsResponse> {
    const exact = modelProviderId?.trim();
    const query = exact ? `?model_provider_id=${encodeURIComponent(exact)}` : "";
    return (await this.get(
      `/v1/providers/${encodeURIComponent(providerId)}/models${query}`
    )) as ProviderModelsResponse;
  }

  /**
   * Switch the active provider, optionally overriding the model.
   *
   * Backed by `POST /v1/providers/{id}/switch` — the GUI-facing counterpart
   * of the TUI's `/provider` slash command. The backend persists `provider`
   * always, and persists `model` only when `model` is provided, mirroring
   * `tui/ui.rs::switch_provider`. The resolved active model is returned in
   * the response and must be used for display (NOT the cached
   * `ProviderEntry.default_model`).
   *
   * `modelProviderId` selects one exact configured route (a user-defined
   * `[providers.<name>]` entry, addressed as `providerId = "custom"` plus the
   * route name) and must be the `model_provider_id` the catalog published.
   *
   * Callers SHOULD NOT chain `setConfig({key:"provider"})` + `reloadConfig()`
   * around this — that flow historically clobbered the user's per-provider
   * `model` config with the catalog default.
   */
  async switchProvider(
    providerId: string,
    model?: string,
    modelProviderId?: string
  ): Promise<SwitchProviderResponse> {
    const body: Record<string, unknown> = {};
    const trimmedModel = model?.trim();
    if (trimmedModel) body.model = trimmedModel;
    const exact = modelProviderId?.trim();
    if (exact) body.model_provider_id = exact;
    return (await this.post(
      `/v1/providers/${encodeURIComponent(providerId)}/switch`,
      body
    )) as SwitchProviderResponse;
  }

  // ── SSE Event Stream ──

  /**
   * Open one of the runtime's per-thread SSE streams.
   *
   * Delivery is `seq > since_seq`, and the cursor the stream starts from is the
   * same one the live pump continues from — so `sinceSeq` bounds both the
   * durable replay and every event that follows. A cursor above the thread's
   * own last sequence therefore cannot be reached by anything and leaves a
   * connection that opens, keeps alive, and never delivers an event.
   *
   * `replayLimit` is the engine's tail bound: 0 asks for no replay at all
   * while still positioning the cursor at the thread's last event, which is how
   * a caller says "watch from here on" without abandoning the live edge.
   * Omitting it replays from `sinceSeq`.
   */
  streamEvents(
    threadId: string,
    sinceSeq: number | null,
    onEvent: EventListener,
    onError?: (err: Error) => void,
    replayLimit?: number
  ): AbortController {
    const controller = new AbortController();
    const params = new URLSearchParams();
    // always send since_seq param (0 for initial)
    params.set("since_seq", String(sinceSeq ?? 0));
    if (replayLimit !== undefined) params.set("replay_limit", String(replayLimit));
    const qs = params.toString();
    const path = `/v1/threads/${threadId}/events?${qs}`;
    const url = new URL(path, this.baseUrl);

    const headers: Record<string, string> = { Accept: "text/event-stream" };
    if (this.authToken) {
      headers["Authorization"] = `Bearer ${this.authToken}`;
    }

    const req = http.get(
      url,
      { headers, signal: controller.signal },
      (res) => {
        if (res.statusCode && res.statusCode >= 400) {
          let body = "";
          res.on("data", (c: Buffer) => (body += c.toString()));
          res.on("end", () => onError?.(new Error(`SSE error ${res.statusCode}: ${body}`)));
          return;
        }

        let buffer = "";
        let currentEvent: string | null = null;
        let currentData: string | null = null;

        res.on("data", (chunk: Buffer) => {
          buffer += chunk.toString();
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            if (line.startsWith("event:")) {
              currentEvent = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              currentData = line.slice(5).trim();
            } else if (line === "" && currentEvent && currentData) {
              try {
                const parsed = JSON.parse(currentData) as RuntimeEvent;
                onEvent(parsed);
              } catch {
                // skip malformed events
              }
              currentEvent = null;
              currentData = null;
            }
            // ignore comment lines (starting with ':') and empty lines without event+data
          }
        });

        res.on("error", (err: Error) => {
          if (!controller.signal.aborted) onError?.(err);
        });
      }
    );

    req.on("error", (err: Error) => {
      if (!controller.signal.aborted) onError?.(err);
    });
    return controller;
  }

  // ── HTTP helpers ──

  private async get(path: string, timeoutMs?: number): Promise<unknown> {
    return this.request("GET", path, undefined, timeoutMs);
  }

  private async post(path: string, body: unknown): Promise<unknown> {
    return this.request("POST", path, body);
  }

  private async patch(path: string, body: unknown): Promise<unknown> {
    return this.request("PATCH", path, body);
  }

  private async delete(path: string): Promise<unknown> {
    return this.request("DELETE", path, undefined);
  }

  private async put(path: string, body: unknown): Promise<unknown> {
    return this.request("PUT", path, body);
  }

  /** A request carrying one extra header.
   *
   *  The MCP management family is the reason this exists: every mutation there
   *  is conditional (`If-Match: <revision>`), because the engine is the only
   *  writer of the MCP config and two clients editing it must not clobber each
   *  other. The plain helpers above have no header slot, and widening all of
   *  them to gain one would put a parameter nobody uses on every call site. */
  private async requestWithHeader(
    method: string,
    path: string,
    body: unknown,
    headers: Record<string, string>
  ): Promise<unknown> {
    const { statusCode, data } = await this.requestRaw(method, path, body, undefined, headers);
    if (statusCode >= 400) {
      throw new Error(`API error ${statusCode}: ${extractApiErrorMessage(data)}`);
    }
    try {
      return JSON.parse(data);
    } catch {
      return data;
    }
  }

  private async probePath(path: string, method: "GET" | "POST" = "GET"): Promise<boolean> {
    try {
      // Use GET instead of HEAD since TUI doesn't explicitly support HEAD.
      // For 404, return false; for other errors (401, 405, 500), still
      // return true since the endpoint exists (just requires auth, has a
      // different method, or has an internal error).
      //
      // A 404 needs one more look before meaning "no route": the router
      // answers an unknown route with an empty body, while a probe that
      // reached a handler gets the engine's JSON error envelope back
      // ("Thread not found: __probe__"). Engines grew GET previews on
      // previously POST-only routes (patch-undo), so reading every 404 as
      // "no route" disabled buttons a runtime actually serves.
      const { statusCode, data } = await this.requestRaw(method, path, method === "POST" ? {} : undefined);
      if (statusCode !== 404) {
        return true;
      }
      try {
        return Boolean(JSON.parse(data)?.error);
      } catch {
        return false;
      }
    } catch {
      return false;
    }
  }

  private request(
    method: string,
    path: string,
    body: unknown,
    timeoutMs?: number
  ): Promise<unknown> {
    return this.requestWithStatus(method, path, body, timeoutMs).then((response) => response.body);
  }

  /** `request` with the status line kept.
   *
   *  A route whose contract distinguishes "created it" (`201`) from an
   *  idempotent "handed the same thing back" (`200`) cannot be read from the
   *  body: the body is identical either way, and the status is the only
   *  structural signal there is. */
  private requestWithStatus(
    method: string,
    path: string,
    body: unknown,
    timeoutMs?: number
  ): Promise<{ statusCode: number; body: unknown }> {
    return this.requestRaw(method, path, body, timeoutMs).then(({ statusCode, data }) => {
      if (statusCode >= 400) {
        throw new Error(`API error ${statusCode}: ${extractApiErrorMessage(data)}`);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        parsed = data;
      }
      return { statusCode, body: parsed };
    });
  }

  private requestRaw(
    method: string,
    path: string,
    body: unknown,
    timeoutMs: number = DEFAULT_REQUEST_TIMEOUT_MS,
    extraHeaders?: Record<string, string>
  ): Promise<{ statusCode: number; data: string }> {
    return new Promise((resolve, reject) => {
      const url = new URL(path, this.baseUrl);
      const payload = body ? JSON.stringify(body) : undefined;

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (this.authToken) {
        headers["Authorization"] = `Bearer ${this.authToken}`;
      }
      if (payload) {
        headers["Content-Length"] = String(Buffer.byteLength(payload));
      }
      if (extraHeaders) {
        for (const [name, value] of Object.entries(extraHeaders)) {
          headers[name] = value;
        }
      }

      const req = http.request(
        url,
        { method, headers },
        (res) => {
          let data = "";
          res.on("data", (chunk: Buffer) => (data += chunk.toString()));
          res.on("end", () => {
            resolve({
              statusCode: res.statusCode ?? 0,
              data,
            });
          });
        }
      );

      req.on("error", reject);
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error(`Request timed out (${timeoutMs}ms)`));
      });
      if (payload) {
        req.write(payload);
      }
      req.end();
    });
  }
}

/**
 * Tool name/display utilities and file-change detection helpers.
 *
 * Extracted from chat-provider.ts for independent testing and reuse.
 */

import {
  diffLineRuns,
  extractDiffForTool,
  extractFilePathFromDiff,
  extractMutationFromMetadata,
  formatWriteInputAsDiff,
  outcomeToChangeType,
  parseDiffStats,
  shortPath,
  toDiffLines,
  truncate,
} from "./diff-utils";

// ── Tool name mappings ──

const FRIENDLY_TOOL_NAMES: Record<string, string> = {
  write: "Write file",
  edit: "Edit file",
  edit_file: "Edit file",
  fim_edit: "FIM edit",
  write_file: "Write file",
  read: "Read file",
  read_file: "Read file",
  read_media: "Read image",
  apply_patch: "Apply patch",
  replace_text: "Replace text",
  // The engine's shell tool is `bash`; `exec_shell*` are the older names it
  // still accepts as aliases, and a transcript restored from an older session
  // can still carry them.
  bash: "Run command",
  exec_shell: "Run command",
  exec_shell_wait: "Run command (wait)",
  task_shell_wait: "Shell task",
  list_directory: "List directory",
  list_dir: "List directory",
  search_files: "Search files",
  file_search: "Search files",
  grep_files: "Search files",
  move_file: "Move file",
  copy_file: "Copy file",
  delete_file: "Delete file",
  create_directory: "Create directory",
  web_search: "Web search",
  fetch_url: "Fetch URL",
  web_run: "Browse web",
  run_tests: "Run tests",
  image_analyze: "Analyze image",
  code_execution: "Run Python code",
  js_execution: "Run JavaScript code",
  request_user_input: "Ask user",
  checklist_add: "Add checklist item",
  checklist_update: "Update checklist item",
  checklist_list: "List checklist",
  checklist_write: "Write checklist",
  validate_data: "Validate data",
  retrieve_tool_result: "Retrieve result",
  read_mcp_resource: "Read MCP resource",
  load_skill: "Load skill",
  tool_search: "Search tools",
  context_archive_search: "Search earlier context",
  context_archive_get: "Read earlier context",
  present: "Present files",
};

export { FRIENDLY_TOOL_NAMES };

export function friendlyToolName(raw: string): string {
  if (FRIENDLY_TOOL_NAMES[raw]) return FRIENDLY_TOOL_NAMES[raw];
  // `mcp__<server>__<tool>`: the double underscore separates the three parts,
  // and each part's own underscores are word separators inside it. Replacing
  // only the doubled ones left the tool half reading `search_code` beside a
  // spaced server name.
  if (raw.startsWith("mcp__")) {
    return raw
      .slice(5)
      .split("__")
      .map((part) => part.replace(/_/g, " "))
      .join(" / ");
  }
  return raw.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

// ── File change detection ──

export const FILE_CHANGE_TOOLS = new Set([
  "write",
  "edit",
  "fim_edit",
  "write_file",
  "edit_file",
  "apply_patch",
  "replace_text",
  "delete_file",
  "move_file",
  "copy_file",
  "create_directory",
]);

export function isFileChangeTool(toolName: string): boolean {
  return FILE_CHANGE_TOOLS.has(toolName) || FILE_CHANGE_TOOLS.has(toolName.toLowerCase());
}

export function extractFilePath(_toolName: string, input: Record<string, unknown>): string {
  return (input.file_path || input.path || input.destination || input.source || "") as string;
}

export interface FileChangeSignal {
  filePath: string;
  changeType: "created" | "modified" | "deleted";
  addedLines: number;
  removedLines: number;
  diff?: string;
  toolName: string;
  /** Engine call id of the tool call, when the runtime published one in the
   *  item metadata. Names the `tool:<call_id>` snapshot the file-revert
   *  endpoint needs; see `FileChangeInfo.callId`. */
  callId?: string;
}

/**
 * The engine's tool-call identity for an item, if it published one.
 *
 * Live tool items carry `tool_use_id` (the id the engine also labels its
 * pre-tool workspace snapshot with); the request-user-input item uses
 * `tool_call_id` for the same purpose. An item without either is a recording
 * that predates the identity, so it cannot name a snapshot.
 */
/** The engine's own id for a tool call, from the item metadata that carries it.
 *
 *  Not only a file-change concern: it is the identity the engine labels the
 *  call's `tool:<call_id>` and `post-tool:<call_id>` workspace restore points
 *  with, so anything asking about one call's own workspace span matches on it.
 */
export function toolCallIdFromMetadata(
  metadata: Record<string, unknown> | null | undefined
): string | undefined {
  if (!metadata) return undefined;
  for (const key of ["tool_use_id", "tool_call_id"]) {
    const value = metadata[key];
    if (typeof value === "string" && value) return value;
  }
  return undefined;
}

/** How a call that did not succeed ended, in the engine's own terms. */
export type ToolTerminalState = "failed" | "interrupted" | "canceled";

/** The terminal state of an item, when it is one the row should name.
 *
 *  A live `item.failed` envelope says only that the item ended; the *reason*
 *  is the item's own status. Reading it matters because an interrupted call is
 *  not a broken one, and a card that calls every ending "error" teaches the
 *  user to distrust the red dot. */
export function toolTerminalState(
  status: string | null | undefined,
): ToolTerminalState | undefined {
  if (status === "interrupted") return "interrupted";
  if (status === "canceled") return "canceled";
  if (status === "failed") return "failed";
  return undefined;
}

/** The card status an item's lifecycle status means.
 *
 *  A rebuilt transcript used to read only `completed` and fold everything
 *  else into `error`, so a call the engine was still running — the ordinary
 *  shape of a thread the user left running in the background and then
 *  reopened — was drawn as a failure. The engine only settles a live item
 *  when its turn ends (`settle_turn_items`, `get_thread_detail`'s terminal
 *  repair), so `in_progress` at rebuild time means the call is still running,
 *  not that it broke.
 *
 *  `queued` never started, so it stays `pending` rather than claiming a run. */
export function toolCardStatusFromItemStatus(
  status: string | null | undefined,
): "pending" | "running" | "complete" | "error" {
  if (status === "completed") return "complete";
  if (status === "in_progress") return "running";
  if (status === "queued") return "pending";
  return "error";
}

/** Process facts the engine records on a call's item metadata. */
export interface ToolOutcomeFacts {
  /** `Completed` / `TimedOut` / `Killed` / … from the shell tool. */
  shellStatus?: string;
  exitCode?: number | null;
  durationMs?: number;
}

/** Read the outcome facts a card can show beside a failed call.
 *
 *  Only the engine's numbers are passed through: an exit code, how long the
 *  command ran, and the shell's own terminal status. The client never invents
 *  one — a missing `exit_code` stays missing rather than reading as success. */
export function toolOutcomeFacts(
  metadata: Record<string, unknown> | null | undefined,
): ToolOutcomeFacts {
  const facts: ToolOutcomeFacts = {};
  if (!metadata) return facts;
  if (typeof metadata.status === "string" && metadata.status) {
    facts.shellStatus = metadata.status;
  }
  if (typeof metadata.exit_code === "number") {
    facts.exitCode = metadata.exit_code;
  }
  const duration = metadata.duration_ms;
  if (typeof duration === "number" && Number.isFinite(duration) && duration >= 0) {
    facts.durationMs = duration;
  }
  return facts;
}

/** Whether an item's `detail` is the call's arguments rather than its result.
 *
 *  A call that ended before answering keeps the arguments it started with in
 *  `detail` (the engine settles the item where it lay and summarizes what is
 *  there). Drawn as output, the card would print the command twice and call
 *  the arguments an error.
 */
export function toolDetailIsArguments(
  detail: string | null | undefined,
  metadata: Record<string, unknown> | null | undefined,
): boolean {
  if (!detail || !metadata) return false;
  const args = metadata.tool_input;
  return typeof args === "string" && args !== "" && args === detail;
}

/**
 * Detects a file change for a completed tool call.
 *
 * Priority 1 — `metadata.mutation` (authoritative): every current TUI file
 * tool (`write` / `edit` / `apply_patch` / `File` actions / …) tags its
 * result with `event: "file.mutation"` or `"apply_patch.preflight"` plus
 * `mutation: { diff, files: [{ path, outcome }], renames }`. Detection works
 * regardless of tool naming, so file tools added by newer TUI versions
 * render cards without further GUI changes.
 *
 * Priority 2 — legacy name-based detection for payloads without mutation
 * metadata (old TUI recordings, seed-path replay): the diff is either
 * embedded in the tool output (write_file / edit_file) or carried by the
 * apply_patch input.
 */
export function detectFileChange(params: {
  toolName: string;
  input?: Record<string, unknown> | null;
  output?: string;
  metadata?: Record<string, unknown> | null;
}): FileChangeSignal | undefined {
  const toolName = params.toolName || "";
  const input = params.input || {};
  const output = params.output || "";

  const mutation = extractMutationFromMetadata(params.metadata);
  if (mutation) {
    const filePath =
      mutation.files[0]?.path ||
      mutation.renames[0]?.to ||
      (mutation.diff ? extractFilePathFromDiff(mutation.diff) : "") ||
      extractFilePath(toolName, input);
    if (!filePath) return undefined;
    const outcomes = mutation.files
      .map((f) => outcomeToChangeType(f.outcome))
      .filter((o): o is "created" | "modified" | "deleted" => o !== undefined);
    let changeType: "created" | "modified" | "deleted";
    if (outcomes.includes("created")) changeType = "created";
    else if (outcomes.includes("deleted")) changeType = "deleted";
    else if (outcomes.length > 0) changeType = outcomes[0];
    else changeType = legacyChangeType(toolName, !!mutation.diff);
    const stats = mutation.diff ? parseDiffStats(mutation.diff) : { added: 0, removed: 0 };
    return {
      filePath,
      changeType,
      addedLines: stats.added,
      removedLines: stats.removed,
      diff: mutation.diff,
      toolName,
      callId: toolCallIdFromMetadata(params.metadata),
    };
  }

  // Legacy fallback: closed tool-name set + diff embedded in output/input.
  if (!isFileChangeTool(toolName)) return undefined;
  const filePath = extractFilePath(toolName, input);
  if (!filePath) return undefined;

  let diff = extractDiffForTool(toolName, input, output);
  let synthesized = false;
  // `write`/`write_file` inputs carry the full content — synthesize a
  // creation diff when the result didn't embed one (saved-session replay).
  if (!diff && (toolName === "write" || toolName === "write_file") && typeof input.content === "string") {
    diff = formatWriteInputAsDiff(filePath, input.content);
    synthesized = true;
  }
  const stats = diff ? parseDiffStats(diff) : countEditStats(input);
  let changeType = legacyChangeType(toolName, !!diff && !synthesized);
  // Old TUI versions tagged `file_change` items with a flat change_type.
  const metaChangeType = params.metadata
    ? outcomeToChangeType(params.metadata.change_type as string | undefined)
    : undefined;
  if (metaChangeType) changeType = metaChangeType;
  return {
    filePath,
    changeType,
    addedLines: stats.added,
    removedLines: stats.removed,
    diff,
    toolName,
    callId: toolCallIdFromMetadata(params.metadata),
  };
}

function legacyChangeType(toolName: string, hasDiff: boolean): "created" | "modified" | "deleted" {
  if (toolName === "delete_file") return "deleted";
  if ((toolName === "write" || toolName === "write_file") && !hasDiff) return "created";
  return "modified";
}

/** Counts +/- lines for edit tools when no diff is available.
 *
 * `oldText` / `newText` are the block the model quoted to anchor its edit —
 * usually the changed lines plus a few untouched neighbours that make the
 * match unique. Counting every quoted line would report an untouched line as
 * both removed and added, so the two sides are diffed and only the lines that
 * actually differ are counted: the same reading `parseDiffStats` gives an
 * engine-issued diff, which is what keeps a replayed session's counts agreeing
 * with the same change's counts in a live thread. */
function countEditStats(input: Record<string, unknown>): { added: number; removed: number } {
  const statsFor = (oldText: unknown, newText: unknown): { added: number; removed: number } => {
    const runs = diffLineRuns(
      toDiffLines(typeof oldText === "string" ? oldText : ""),
      toDiffLines(typeof newText === "string" ? newText : ""),
    );
    let added = 0;
    let removed = 0;
    for (const run of runs) {
      if (run.kind === "insert") added += run.lines.length;
      else if (run.kind === "delete") removed += run.lines.length;
    }
    return { added, removed };
  };

  if (Array.isArray(input.edits)) {
    let added = 0;
    let removed = 0;
    for (const e of input.edits) {
      if (e && typeof e === "object") {
        const edit = e as Record<string, unknown>;
        const stats = statsFor(edit.oldText, edit.newText);
        added += stats.added;
        removed += stats.removed;
      }
    }
    return { added, removed };
  }
  return statsFor(input.search ?? input.oldText, input.replace ?? input.newText);
}

export function extractToolNameFromSummary(summary: string): string {
  const idx = summary.indexOf(":");
  if (idx > 0) return summary.slice(0, idx).trim();
  const spaceIdx = summary.indexOf(" ");
  if (spaceIdx > 0) return summary.slice(0, spaceIdx).trim();
  return summary.trim();
}

// ── Approval summaries ──

const TOOL_APPROVAL_SUMMARIES: Record<string, (input: Record<string, unknown>) => string> = {
  write_file: (i) => {
    const p = (i.file_path || i.path || "") as string;
    return p ? `Write to ${shortPath(p)}` : "Write a file";
  },
  read_file: (i) => {
    const p = (i.file_path || i.path || "") as string;
    return p ? `Read ${shortPath(p)}` : "Read a file";
  },
  apply_patch: (i) => {
    const p = (i.file_path || i.path || "") as string;
    return p ? `Patch ${shortPath(p)}` : "Apply a patch";
  },
  replace_text: (i) => {
    const p = (i.file_path || i.path || "") as string;
    return p ? `Replace text in ${shortPath(p)}` : "Replace text in a file";
  },
  exec_shell: (i) => {
    const c = (i.command || "") as string;
    return c ? `Run: ${truncate(c, 60)}` : "Run a shell command";
  },
  exec_shell_wait: (i) => {
    const c = (i.command || "") as string;
    return c ? `Run: ${truncate(c, 60)}` : "Run a shell command";
  },
  delete_file: (i) => {
    const p = (i.file_path || i.path || "") as string;
    return p ? `Delete ${shortPath(p)}` : "Delete a file";
  },
  move_file: (i) => {
    const s = (i.source || "") as string;
    const d = (i.destination || "") as string;
    return s && d ? `Move ${shortPath(s)} → ${shortPath(d)}` : "Move a file";
  },
  copy_file: (i) => {
    const s = (i.source || "") as string;
    const d = (i.destination || "") as string;
    return s && d ? `Copy ${shortPath(s)} → ${shortPath(d)}` : "Copy a file";
  },
  create_directory: (i) => {
    const p = (i.path || "") as string;
    return p ? `Create directory ${shortPath(p)}` : "Create a directory";
  },
  web_search: () => "Search the web",
  fetch_url: (i) => {
    const u = (i.url || "") as string;
    return u ? `Fetch ${truncate(u, 50)}` : "Fetch a URL";
  },
  code_execution: () => "Execute Python code",
  js_execution: () => "Execute JavaScript code",
  run_tests: () => "Run tests",
};

export function buildApprovalSummary(toolName: string, input: Record<string, unknown>): string {
  const builder = TOOL_APPROVAL_SUMMARIES[toolName];
  if (builder) return builder(input);
  return friendlyToolName(toolName);
}

// ── Shell commands ──

/** Tools that run a command or a script.
 *
 *  Two places need this predicate and cannot share code: the host (this file)
 *  and the webview script, which is a template string. The webview's copy is
 *  `isShellTool` in `webview-js-messages.ts` and must keep the same rules — it
 *  decides how a tool row is drawn, while this one decides whether a turn is
 *  marked as having run a shell command (the Changes panel says so, because a
 *  file written by a shell command is recorded as a command execution, not as
 *  a file change, and would otherwise look like a turn that changed nothing). */
export const SHELL_TOOL_NAMES = new Set([
  "exec_shell",
  "exec_shell_wait",
  "exec_shell_interact",
  "task_shell_start",
  "task_shell_wait",
  "code_execution",
  "js_execution",
]);

/** Whether a tool call runs a shell command, by exact name or by a shell-ish
 *  token as a whole segment of a dynamic name (`run_bash`, `mcp__shell`).
 *
 *  Deliberately not a substring match: `db_command` and `command_parser` are
 *  not shell tools, and a turn wrongly marked would put a note in front of a
 *  complete change list. */
export function isShellTool(toolName: string): boolean {
  if (SHELL_TOOL_NAMES.has(toolName)) return true;
  return /(?:^|[_/.-])(shell|bash|sh|exec|cmd)(?:[_/.-]|$)/i.test(toolName || "");
}

/** Tools that poll or stop a background shell task rather than run anything.
 *
 *  Their arguments name the task and how long to wait on it, never the command
 *  it is running, so a card built from those arguments alone says nothing about
 *  what the task does. `ToolCallInfo.taskCommand` carries the command into that
 *  card; these names are what decide the card has to be looked up at all. */
export const SHELL_TASK_POLL_TOOL_NAMES = new Set(["task_shell_wait", "exec_shell_wait"]);

export function isShellTaskPollTool(toolName: string): boolean {
  const name = toolName || "";
  return SHELL_TASK_POLL_TOOL_NAMES.has(name) || SHELL_TASK_POLL_TOOL_NAMES.has(name.toLowerCase());
}

/** The background task a call names, when it names exactly one.
 *
 *  A multi-task wait (`task_ids`) has no single command to show, and naming one
 *  of them would claim the card is about that task alone. It returns `undefined`
 *  there, so the card says only what the call itself says. */
export function backgroundTaskIdFromInput(
  input: Record<string, unknown> | null | undefined,
): string | undefined {
  const id = input?.task_id;
  return typeof id === "string" && id !== "" ? id : undefined;
}

/** The command a shell tool call runs, when its arguments carry one. */
export function shellCommandFromInput(
  input: Record<string, unknown> | null | undefined,
): string | undefined {
  if (!input) return undefined;
  for (const key of ["command", "cmd", "script"]) {
    const value = input[key];
    if (typeof value === "string" && value) return value;
  }
  return undefined;
}

// ── Task refresh trigger ──

export const TASK_REFRESH_TOOL_NAMES = new Set([
  "agent_open", "agent_spawn", "agent_close", "agent_cancel",
  "todo_write", "todo_add", "todo_update",
  "checklist_write", "checklist_add", "checklist_update",
  "task_shell_start", "exec_shell",
]);

export function shouldRefreshTaskList(toolName: string): boolean {
  return TASK_REFRESH_TOOL_NAMES.has(toolName);
}

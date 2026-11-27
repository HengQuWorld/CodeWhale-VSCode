/**
 * Slash command handler with dispatcher pattern.
 *
 * Each command is registered as a named handler function, tied to
 * the SlashCommandRegistry in slash-commands.ts. The giant switch
 * statement is replaced by a Map lookup.
 */

import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { exec } from "child_process";
import { t, currentLocale } from "../i18n";
import { formatCostAmount, resolveCostCurrency } from "../utils/cost-calculator";
import { isCommandAvailableInGui, getCommand } from "./slash-commands";
import {
  MODE_LABELS,
  POSTURE_LABELS,
  POSTURE_WIRE,
  isYoloAlias,
  modeLabel,
  normalizeMode,
  postureFromThread,
  postureLabel,
  resolveModeArg,
  startupPosture,
  type PermissionPosture,
  type TuiMode,
} from "../utils/modes";
import { formatError, getErrorMessage } from "../utils/error-handler";
import { DRAFT_QUEUE_KEY, type QueuedPrompt } from "../utils/message-queue";
import type { CodeWhaleApiClient, CodeWhaleEngine, ThreadRecord, TaskSummary, ProviderEntry, SkillEntry, EngineCommandEntry, MemoryLensAction, MemoryLensEntry, MemoryLensSnapshot } from "../types";
import { MEMORY_USAGE, collectMemoryLens, memoryLensId } from "../utils/memory-lens";

// ── Context interface for dependency injection ──

export interface SlashCommandContext {
  readonly api: CodeWhaleApiClient;
  readonly engine: CodeWhaleEngine;
  readonly currentThread: ThreadRecord | null;
  readonly messages: Array<{ role: string; content?: string }>;
  readonly sessionCostUsd: number;
  readonly sessionCostCny: number;
  readonly lastCacheHitTokens: number;
  readonly lastCacheMissTokens: number;
  readonly lastInputTokens: number;
  readonly lastOutputTokens: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;

  postMessage(msg: Record<string, unknown>): void;
  /** Install a remote skill through the engine's mutation controller. */
  installSkill(source: string, scope?: string): Promise<void>;
  /** Update, remove, or trust a managed skill by name. */
  mutateSkill(kind: "update" | "uninstall" | "trust", name: string, scope?: string): Promise<void>;
  /** Read-only integrity/trust/provenance receipt for one skill. */
  auditSkill(name: string, scope?: string): Promise<void>;
  /** Turn a skill on or off by name. */
  setSkillEnabled(name: string, enabled: boolean): Promise<void>;
  /** Activate a skill for the next message; with `task`, send it immediately. */
  activateSkill(name: string, task?: string): Promise<void>;
  /** Disarm the skill armed for the next message. */
  clearArmedSkill(): void;
  /** Push the current skill inventory to the webview's Skills panel. */
  refreshSkillList(): Promise<void>;
  /** Push the engine's memory store to the webview's Memory panel. Called
   *  after a `/memory` mutation so the panel cannot go on showing a row the
   *  command just decided. */
  refreshMemoryPanel(): Promise<void>;
  /** Re-announce the startup defaults — the values the dropdown's "New
   *  threads" group is marked against.
   *
   *  A threadless `/mode`, `/auto` or `/trust` writes
   *  `brotherwhale.defaultMode` / `defaultPermissionPosture`, and the webview
   *  only knows what it was last sent: without this the group goes on ticking
   *  the values that no longer hold, and the marks disagree with the chips
   *  until the webview reloads. */
  postScopedDefaults(): void;
  getCurrentModel(): string;
  /** Remember `model` as the model the route on screen's new threads start
   *  from. A model is remembered per route, so `/model` on one provider cannot
   *  change what another provider's new threads use. */
  rememberModelForRoute(
    model: string,
    provider?: string | null,
    providerId?: string | null
  ): Promise<void>;
  /** Whether `model` belongs to some other provider route than the one this
   *  view is bound to (the open conversation's or viewed session's route, else
   *  the picker's). `foreign` names that route when it does. */
  modelFitsViewRoute(model: string): {
    ok: boolean;
    route: string;
    foreign?: string;
  };
  /** Ask the panel before an open conversation's model is switched.
   *
   *  A provider caches each model's prefix separately, so changing the model
   *  mid-conversation is a spend of the same kind as moving the conversation
   *  to another route: the next message is re-sent whole. Answers true when
   *  the user agreed; the caller writes nothing before it does. */
  confirmModelSwitch(from: string, to: string): Promise<boolean>;
  /** The route a conversation created now would run on: the picker's active
   *  provider plus the model remembered for it. A command that creates a
   *  conversation (`/task add`) sends all three together — sending the model
   *  with another route's provider is the pair a provider answers
   *  `400 模型不存在` for. */
  routeForNewConversation(): {
    model: string;
    model_provider?: string;
    model_provider_id?: string;
  };
  /** Returns the cached provider list from `GET /v1/providers`, or null if
   * not yet loaded. Slash handlers (`/provider`, `/models`) use this to
   * render dynamic output instead of the hard-coded deepseek-only list. */
  getProvidersCache(): ProviderEntry[] | null;
  /** Returns the active provider id, or null if not yet loaded. */
  getCurrentProvider(): string | null;
  /** Returns the exact configured id of the active route, when it has one.
   *  A user-defined `[providers.<name>]` route is named by this rather than by
   *  its generic `custom` kind, so `/provider` can mark the route that is
   *  actually selected. */
  getCurrentProviderId(): string | null;
  /** Returns the current session ID tracking auto-save continuity, or null if none. */
  getCurrentSessionId(): string | null;
  /** Sets the current session ID for auto-save continuity. Pass null to reset. */
  setCurrentSessionId(id: string | null): void;
  /** Saves (or updates) a session snapshot from the engine's live state for the given thread. */
  saveCurrentSession(threadId: string, sessionId?: string): Promise<{ session_id: string }>;
  refreshSessionList(): void;
  refreshTaskList(): Promise<void>;
  refreshWorkPanel(): void;
  /** Re-fetch the current thread's goal from the runtime and push it to the
   * webview. Both the Goal panel and the Work panel's goal title read from it. */
  refreshGoal(): Promise<void>;
  loadSessionMessages(sessionId: string): Promise<void>;
  /** Start the conversation a `/new` asks for — the same flow the webview's
   *  New-chat button drives (createThread + rebind + announce). */
  startNewThread(): Promise<void>;
  /** Send a message the way the composer does — the path a stored-template
   *  command takes when the engine expands it for a runtime turn. Queues behind
   *  a running turn rather than starting a second one. */
  sendMessage(text: string): Promise<void>;
  handleInterrupt(): Promise<void>;
  handleCompact(): Promise<void>;
  handleUndoLastTurn(): Promise<void>;
  handleRetryLastTurn(): Promise<void>;
  handleAttachFile(): Promise<void>;
  /** Every bucket's parked memos for this workspace — `/queue list`'s
   *  whole-workspace view (the strip beside the composer already shows the
   *  current conversation's). */
  queuedPromptsByThread(): Record<string, QueuedPrompt[]>;
  handleQueuePrompt(text: string): void;
  handleRunQueuedPrompt(id: string): Promise<void>;
  handleEditQueuedPrompt(id: string): void;
  handleDropQueuedPrompt(id: string): void;
  handleClearQueuedPrompts(): void;
}

// ── Handler type ──

type CommandHandler = (ctx: SlashCommandContext, args: string) => Promise<void>;

// ── Helper: post "not available" message ──

function notAvailable(ctx: SlashCommandContext): void {
  ctx.postMessage({ type: "info", message: t().commandNotAvailableInGui });
}

/** One scannable line for a memo: its first line, capped. */
function queuePreviewLine(text: string): string {
  const head = text.split("\n")[0].trim();
  return head.length > 80 ? head.slice(0, 79) + "…" : head;
}

// ── Helper: get config shortcut ──

function cfg() {
  return vscode.workspace.getConfiguration("brotherwhale");
}

function mergeThreadUpdate(
  ctx: SlashCommandContext,
  updatedThread: ThreadRecord | undefined,
  fallback: Partial<ThreadRecord>
): void {
  if (!ctx.currentThread) return;
  if (updatedThread) {
    Object.assign(ctx.currentThread, updatedThread);
    return;
  }
  Object.assign(ctx.currentThread, fallback);
}

// ── Individual command handlers ──

async function handleMode(ctx: SlashCommandContext, args: string): Promise<void> {
  const arg = args.trim();
  if (!arg) {
    ctx.postMessage({
      type: "info",
      message: `Current mode: ${modeLabel(ctx.currentThread?.mode || cfg().get<string>("defaultMode", "agent"))} | Permission: ${POSTURE_LABELS[effectivePosture(ctx)]}\nUsage: /mode [act|plan|operate|1|2|3]`,
    });
    return;
  }

  // Legacy YOLO spellings are a one-way permission shorthand for Act + Full
  // Access, never a visible mode (mirrors TUI's `commands::mode`).
  if (isYoloAlias(arg)) {
    await applyMode(ctx, "agent", { posture: "full_access" });
    return;
  }

  const resolved = resolveModeArg(arg);
  if (!resolved) {
    ctx.postMessage({
      type: "info",
      message: `Current mode: ${modeLabel(ctx.currentThread?.mode || cfg().get<string>("defaultMode", "agent"))} | Permission: ${POSTURE_LABELS[effectivePosture(ctx)]}\nUsage: /mode [act|plan|operate|1|2|3]`,
    });
    return;
  }
  await applyMode(ctx, resolved);
}

/** `/auto` — TUI parity: switch the permission posture to Auto-Review so the
 *  agent just works, without changing the mode. */
async function handleAuto(ctx: SlashCommandContext, args: string): Promise<void> {
  if (args.trim()) {
    ctx.postMessage({ type: "info", message: "Usage: /auto" });
    return;
  }
  await applyPosture(ctx, "auto_review");
}

/** Apply a TUI mode to the current thread.
 *
 * Thread-scoped: the startup default new threads inherit is a separate setting
 * (`setDefaultMode`, the dropdown's second group), so a command cannot move it
 * behind the user's back.
 *
 * Patch only `mode` unless a posture is explicitly requested: the runtime
 * preserves the thread's effective posture when `auto_approve` is absent
 * (`runtime_policy_with_overrides`), and sending our stale cached posture
 * would silently overwrite the engine's. */
async function applyMode(
  ctx: SlashCommandContext,
  mode: TuiMode,
  opts?: { posture?: PermissionPosture }
): Promise<void> {
  const model = ctx.currentThread?.model || ctx.getCurrentModel();
  const reasoningEffort = cfg().get<string>("reasoningEffort", "auto");
  const posture = opts?.posture;

  let modeForUi = mode;
  let postureForUi = posture ?? effectivePosture(ctx);
  let modelForUi = model;
  let infoMessage = `Mode changed to ${MODE_LABELS[mode]}`;

  if (!ctx.currentThread) {
    // Threadless view (a new chat, or a saved session being viewed): there is no
    // conversation to scope a mode to, so the startup default is the only thing
    // this can move. Say which scope moved instead of letting the click land
    // nowhere.
    await cfg().update("defaultMode", mode, vscode.ConfigurationTarget.Global);
    if (posture) {
      await cfg().update("defaultPermissionPosture", POSTURE_WIRE[posture], vscode.ConfigurationTarget.Global);
    }
    // The default just moved, so the group that shows it has to be re-marked.
    ctx.postScopedDefaults();
    infoMessage = `No conversation yet — new threads will start in ${MODE_LABELS[mode]}`;
  } else {
    try {
      const updates: { mode: string; permission_posture?: string } = { mode };
      if (posture) updates.permission_posture = POSTURE_WIRE[posture];
      const updatedThread = await ctx.api.updateThread(ctx.currentThread.id, updates);
      mergeThreadUpdate(ctx, updatedThread, updates);
      modeForUi = normalizeMode(ctx.currentThread.mode);
      postureForUi = effectivePosture(ctx);
      modelForUi = ctx.currentThread.model;
    } catch (err) {
      ctx.postMessage({
        type: "error",
        message: `Failed to change this thread's mode: ${getErrorMessage(err)}`,
      });
      modeForUi = normalizeMode(ctx.currentThread.mode);
      postureForUi = effectivePosture(ctx);
      modelForUi = ctx.currentThread.model;
      infoMessage = `This thread remains in ${modeLabel(ctx.currentThread.mode)} mode`;
    }
  }
  ctx.postMessage({ type: "settingsUpdated", mode: modeForUi, posture: postureForUi, model: modelForUi, reasoningEffort });
  ctx.postMessage({ type: "info", message: infoMessage });
}

/** Apply a permission posture to the current thread.
 *
 * Thread-scoped for the same reason as `applyMode`: the startup default for new
 * threads is its own setting and its own dropdown group (`setDefaultPosture`). */
async function applyPosture(ctx: SlashCommandContext, posture: PermissionPosture): Promise<void> {
  const model = ctx.currentThread?.model || ctx.getCurrentModel();
  const reasoningEffort = cfg().get<string>("reasoningEffort", "auto");
  const mode = normalizeMode(ctx.currentThread?.mode || cfg().get<string>("defaultMode", "agent"));
  const wire = POSTURE_WIRE[posture];

  let postureForUi = posture;
  let infoMessage = `Permission posture changed to ${POSTURE_LABELS[posture]}`;
  if (!ctx.currentThread) {
    // Same threadless case as applyMode: the startup default is the only scope
    // available, and the toast names it.
    await cfg().update("defaultPermissionPosture", wire, vscode.ConfigurationTarget.Global);
    ctx.postScopedDefaults();
    infoMessage = `No conversation yet — new threads will start with ${POSTURE_LABELS[posture]}`;
  } else {
    try {
      const updatedThread = await ctx.api.updateThread(ctx.currentThread.id, {
        permission_posture: wire,
      });
      mergeThreadUpdate(ctx, updatedThread, { permission_posture: wire });
      postureForUi = effectivePosture(ctx);
    } catch (err) {
      ctx.postMessage({
        type: "error",
        message: `Failed to change this thread's permission posture: ${getErrorMessage(err)}`,
      });
      postureForUi = effectivePosture(ctx);
      infoMessage = `This thread remains on ${postureLabel(postureForUi)}`;
    }
  }
  ctx.postMessage({ type: "settingsUpdated", mode, posture: postureForUi, model, reasoningEffort });
  ctx.postMessage({ type: "info", message: infoMessage });
}

/** The posture a thread created from scratch starts with, resolved through the
 *  same shared rule the chips and the dropdown's "New threads" group use —
 *  otherwise a toast could name a posture the next session does not start
 *  under. */
function configuredStartupPosture(): PermissionPosture {
  return startupPosture(
    cfg().get<string>("defaultMode", "agent"),
    cfg().get<string>("defaultPermissionPosture", "ask"),
  );
}

/** The current thread's effective posture, falling back to the startup default. */
function effectivePosture(ctx: SlashCommandContext): PermissionPosture {
  if (ctx.currentThread) return postureFromThread(ctx.currentThread);
  return configuredStartupPosture();
}

async function handleModel(ctx: SlashCommandContext, args: string): Promise<void> {
  const model = args.trim();
  if (model) {
    // A model id belonging to another provider is the pair a provider answers
    // `400 模型不存在` for. Refuse that one while the reason can be named; an id
    // this route merely does not list is left to the provider, which is what
    // the engine does with it too.
    const fit = ctx.modelFitsViewRoute(model);
    if (!fit.ok) {
      ctx.postMessage({
        type: "error",
        message: `Cannot use ${model}: it belongs to ${fit.foreign}, not to this conversation's route (${fit.route}).`,
      });
      return;
    }
    // Switching a conversation's model spends the prefix the provider has
    // cached for it — each model's cache is its own — so the user is asked
    // before anything is written at all. A no leaves both the conversation and
    // what new conversations of this route start from exactly as they were.
    if (ctx.currentThread && model !== ctx.currentThread.model) {
      const agreed = await ctx.confirmModelSwitch(ctx.currentThread.model, model);
      if (!agreed) return;
    }
    // Remembered for the route on screen, not in the single global
    // `defaultModel`: one global value is shared by every provider, which is
    // how a model chosen for DeepSeek ended up pinned to a thread created
    // under the Zhipu route (`400 模型不存在`).
    await ctx.rememberModelForRoute(model);
    const defaultMode = normalizeMode(cfg().get<string>("defaultMode", "agent"));
    const reasoningEffort = cfg().get<string>("reasoningEffort", "auto");
    const posture = effectivePosture(ctx);
    let modeForUi: string = defaultMode;
    let modelForUi = model;
    let infoMessage = `Model changed to ${model}`;
    if (ctx.currentThread) {
      try {
        const updatedThread = await ctx.api.updateThread(ctx.currentThread.id, { model });
        mergeThreadUpdate(ctx, updatedThread, { model });
        modeForUi = normalizeMode(ctx.currentThread.mode);
        modelForUi = ctx.currentThread.model;
      } catch (err) {
        ctx.postMessage({
          type: "error",
          message: `Model remembered for this provider but failed to update current thread: ${getErrorMessage(err)}`,
        });
        modeForUi = normalizeMode(ctx.currentThread.mode);
        modelForUi = ctx.currentThread.model;
        infoMessage = `Model remembered for this provider as ${model}; current thread remains ${ctx.currentThread.model}`;
      }
    }
    ctx.postMessage({ type: "settingsUpdated", mode: modeForUi, posture, model: modelForUi, reasoningEffort });
    ctx.postMessage({ type: "info", message: infoMessage });
  } else {
    ctx.postMessage({ type: "info", message: `Current model: ${ctx.getCurrentModel()}` });
  }
}

async function handleModels(ctx: SlashCommandContext, _args: string): Promise<void> {
  // Prefer the dynamic provider catalog when available. Falls back to the
  // legacy hard-coded list only if the backend hasn't returned a provider
  // list yet (e.g. older TUI runtime without GET /v1/providers).
  const providers = ctx.getProvidersCache();
  const currentProvider = ctx.getCurrentProvider();
  const currentExact = ctx.getCurrentProviderId();
  if (providers && providers.length > 0) {
    const target =
      providers.find(
        p =>
          p.id === currentProvider &&
          (p.model_provider_id || "") === (currentExact || "")
      ) ||
      providers.find(p => p.id === currentProvider) ||
      providers[0];
    const targetName = target.model_provider_id || target.id;
    const lines: string[] = [`Available models for provider ${targetName} (${target.display_name}):`];
    if (target.has_model_catalog) {
      // Fetch live catalog via the API for accuracy. This is async but
      // handleModels is already async, so we can await it.
      try {
        const resp = await ctx.api.listProviderModels(
          target.id,
          target.model_provider_id || undefined
        );
        for (const m of resp.models) {
          lines.push(`- ${m.id}${m.id === ctx.getCurrentModel() ? " (current)" : ""}`);
        }
      } catch (err) {
        lines.push(`(failed to fetch model list: ${getErrorMessage(err)})`);
      }
    } else {
      lines.push("(this provider exposes no built-in model list; pass any model id to /model)");
    }
    lines.push("");
    lines.push(`Tip: switch provider via /provider <id>. Available providers: ${providers.map(p => p.model_provider_id || p.id).join(", ")}`);
    ctx.postMessage({ type: "info", message: lines.join("\n") });
    return;
  }
  ctx.postMessage({ type: "info", message: "Available models:\n- deepseek-v4-pro\n- deepseek-v4-flash\n- deepseek-chat (alias for deepseek-v4-flash)\n- deepseek-reasoner (alias for deepseek-v4-flash)" });
}

async function handleReasoning(ctx: SlashCommandContext, args: string): Promise<void> {
  // The value set is the engine's own effort ladder. `none` is the engine's
  // accepted spelling for `off`, so it is stored canonically: a GUI-written
  // "none" would read back as "off" in the TUI and look like a drift.
  const spelling = args.trim().toLowerCase();
  const effort = spelling === "none" ? "off" : spelling;
  if (["auto", "off", "minimal", "low", "medium", "high", "xhigh", "ultra", "max"].includes(effort)) {
    await cfg().update("reasoningEffort", effort, vscode.ConfigurationTarget.Global);
    ctx.postMessage({ type: "settingsUpdated", mode: normalizeMode(ctx.currentThread?.mode || cfg().get<string>("defaultMode", "agent")), posture: effectivePosture(ctx), model: ctx.getCurrentModel(), reasoningEffort: effort });
    ctx.postMessage({ type: "info", message: `Reasoning effort changed to ${effort}` });
  } else {
    ctx.postMessage({ type: "info", message: `Current reasoning effort: ${cfg().get<string>("reasoningEffort", "auto")}\nUsage: /reasoning [auto|off|minimal|low|medium|high|xhigh|ultra|max]` });
  }
}

async function handleConfig(ctx: SlashCommandContext, args: string): Promise<void> {
  const trimmed = args.trim();
  if (!trimmed) {
    // No args: open the config panel
    ctx.postMessage({ type: "openConfigPanel" });
    return;
  }

  // Parse "key value" or "key=value"
  const parts = trimmed.split(/[\s=]+/, 2);
  if (parts.length < 2) {
    // Just a key: show current value
    try {
      const config = await ctx.api.getConfig();
      const key = parts[0].toLowerCase();
      const value = (config as unknown as Record<string, unknown>)[key];
      if (value !== undefined) {
        ctx.postMessage({ type: "info", message: `${key} = ${value}` });
      } else {
        ctx.postMessage({ type: "error", message: `Unknown config key '${key}'` });
      }
    } catch (err) {
      ctx.postMessage({ type: "error", message: `Failed to read config: ${getErrorMessage(err)}` });
    }
    return;
  }

  const [key, value] = parts;
  try {
    const result = await ctx.api.setConfig({ key, value, persist: true });
    if (result.requires_reload) {
      await ctx.api.reloadConfig();
      ctx.postMessage({ type: "info", message: `${result.key} = ${result.value} (saved & reloaded)` });
    } else {
      ctx.postMessage({ type: "info", message: `${result.key} = ${result.value} (saved)` });
    }
  } catch (err) {
    ctx.postMessage({ type: "error", message: `Failed to set config: ${getErrorMessage(err)}` });
  }
}

async function handleSettings(ctx: SlashCommandContext, _args: string): Promise<void> {
  ctx.postMessage({ type: "info", message: `Current settings:\n- Mode: ${modeLabel(ctx.currentThread?.mode || cfg().get<string>("defaultMode", "agent"))}\n- Permission: ${POSTURE_LABELS[effectivePosture(ctx)]}\n- Model: ${ctx.getCurrentModel()}\n- Reasoning Effort: ${cfg().get<string>("reasoningEffort", "auto")}\n- Engine Path: ${cfg().get<string>("enginePath", "codewhale")}` });
}

async function handleInterrupt(ctx: SlashCommandContext, _args: string): Promise<void> {
  await ctx.handleInterrupt();
}

async function handleClear(ctx: SlashCommandContext, _args: string): Promise<void> {
  ctx.postMessage({ type: "clearChat" });
}

async function handleCompact(ctx: SlashCommandContext, _args: string): Promise<void> {
  await ctx.handleCompact();
}

async function handleExit(_ctx: SlashCommandContext, _args: string): Promise<void> {
  vscode.commands.executeCommand("workbench.action.closeSidebar");
}

async function handleRename(ctx: SlashCommandContext, args: string): Promise<void> {
  const title = args.trim();
  if (title && ctx.currentThread) {
    try {
      await ctx.api.updateThread(ctx.currentThread.id, { title });
      ctx.postMessage({ type: "info", message: `Thread renamed to: ${title}` });
      ctx.refreshSessionList();
    } catch (err) {
      ctx.postMessage({ type: "error", message: formatError("Failed to rename", err) });
    }
  } else if (!ctx.currentThread) {
    ctx.postMessage({ type: "error", message: "No active thread to rename" });
  } else {
    ctx.postMessage({ type: "error", message: "Usage: /rename <new title>" });
  }
}

async function handleSave(ctx: SlashCommandContext, _args: string): Promise<void> {
  if (ctx.currentThread) {
    try {
      const result = await ctx.saveCurrentSession(
        ctx.currentThread.id,
        ctx.getCurrentSessionId() ?? undefined,
      );
      ctx.setCurrentSessionId(result.session_id);
      ctx.refreshSessionList();
      ctx.postMessage({ type: "info", message: `Session saved (${result.session_id.slice(0, 8)})` });
    } catch (err) {
      ctx.postMessage({ type: "error", message: formatError("Failed to save", err) });
    }
  } else {
    ctx.postMessage({ type: "error", message: "No active thread to save" });
  }
}

async function handleExport(ctx: SlashCommandContext, _args: string): Promise<void> {
  if (ctx.currentThread) {
    try {
      const detail = await ctx.api.getThreadDetail(ctx.currentThread.id);
      const content = JSON.stringify(detail, null, 2);
      const doc = await vscode.workspace.openTextDocument({ content, language: "json" });
      vscode.window.showTextDocument(doc);
      ctx.postMessage({ type: "info", message: "Conversation exported" });
    } catch (err) {
      ctx.postMessage({ type: "error", message: formatError("Failed to export", err) });
    }
  } else {
    ctx.postMessage({ type: "error", message: "No active thread to export" });
  }
}

async function handleContext(ctx: SlashCommandContext, _args: string): Promise<void> {
  if (ctx.currentThread) {
    ctx.postMessage({ type: "info", message: `Thread: ${ctx.currentThread.id.slice(0, 12)}...\nMessages: ${ctx.messages.length}\nMode: ${cfg().get<string>("defaultMode", "agent")}\nModel: ${ctx.getCurrentModel()}` });
  } else {
    ctx.postMessage({ type: "info", message: "No active thread" });
  }
}

async function handleTokens(ctx: SlashCommandContext, args: string): Promise<void> {
  const tokenArg = args.trim().toLowerCase();

  if (tokenArg === "history" || tokenArg === "all" || tokenArg === "today" || tokenArg.startsWith("since ")) {
    try {
      await ctx.api.ensureReady();

      let since: string | undefined;
      let until: string | undefined;

      if (tokenArg === "today") {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        since = today.toISOString();
      } else if (tokenArg.startsWith("since ")) {
        const dateStr = tokenArg.slice(6).trim();
        try {
          const date = new Date(dateStr);
          since = date.toISOString();
        } catch {
          ctx.postMessage({ type: "error", message: `Invalid date format: ${dateStr}\nUsage: /tokens since YYYY-MM-DD` });
          return;
        }
      }

      const usage = await ctx.api.getUsage({ since, until, group_by: "day" });
      const totals = usage.totals;
      const cacheRate = totals.cached_tokens > 0
        ? ((totals.cached_tokens / (totals.input_tokens + totals.cached_tokens)) * 100).toFixed(1)
        : "0";

      const timeRange = usage.since && usage.until
        ? `${new Date(usage.since).toLocaleDateString()} - ${new Date(usage.until).toLocaleDateString()}`
        : "All time";

      ctx.postMessage({
        type: "info",
        message: `Token Usage (history - ${timeRange}):
  Total input: ${totals.input_tokens.toLocaleString()}
  Total output: ${totals.output_tokens.toLocaleString()}
  Cached tokens: ${totals.cached_tokens.toLocaleString()} (${cacheRate}% cache rate)
  Reasoning tokens: ${totals.reasoning_tokens.toLocaleString()}
  Total turns: ${totals.turns.toLocaleString()}
  Estimated cost: $${totals.cost_usd.toFixed(2)}

Usage: /tokens [history|today|since <date>]`
      });
    } catch (err) {
      ctx.postMessage({ type: "error", message: formatError("Failed to get usage history", err) });
    }
  } else {
    // Mirror the TUI's cost_display_currency: a CNY preference with no
    // native-CNY-priced spend falls back to USD rather than a fabricated ¥.
    const costStr = preferredCostString(
      resolveCostCurrency(cfg().get<string>("costCurrency", "auto"), currentLocale()),
      ctx.sessionCostUsd,
      ctx.sessionCostCny,
    );
    const cacheTotal = ctx.lastCacheHitTokens + ctx.lastCacheMissTokens;
    const cacheRate = cacheTotal > 0 ? (ctx.lastCacheHitTokens / cacheTotal * 100).toFixed(1) : "N/A";
    ctx.postMessage({ type: "info", message: `Token Usage (session):\n  Total input: ${ctx.totalInputTokens.toLocaleString()}\n  Total output: ${ctx.totalOutputTokens.toLocaleString()}\n  Last turn input: ${ctx.lastInputTokens.toLocaleString()}\n  Last turn output: ${ctx.lastOutputTokens.toLocaleString()}\n  Cache hit rate (last): ${cacheRate}%\n  Cache hit: ${ctx.lastCacheHitTokens.toLocaleString()} | miss: ${ctx.lastCacheMissTokens.toLocaleString()}\n  Estimated cost: ${costStr}\n\nUsage: /tokens [history|today|since <date>] for historical data` });
  }
}

/** Format cost in the preferred currency, falling back to USD when no
 *  native (provider-published) CNY subtotal exists — same rule as the
 *  TUI's `cost_display_currency`, so GUI and TUI never disagree. */
function preferredCostString(
  currency: "usd" | "cny",
  costUsd: number,
  costCny: number,
): string {
  if (currency === "cny" && costCny > 0) return formatCostAmount(costCny, "cny");
  return formatCostAmount(costUsd, "usd");
}

async function handleCost(ctx: SlashCommandContext, args: string): Promise<void> {
  const costArg = args.trim().toLowerCase();

  if (costArg === "history" || costArg === "all" || costArg === "today" || costArg.startsWith("since ")) {
    try {
      await ctx.api.ensureReady();

      let since: string | undefined;
      let until: string | undefined;

      if (costArg === "today") {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        since = today.toISOString();
      } else if (costArg.startsWith("since ")) {
        const dateStr = costArg.slice(6).trim();
        try {
          const date = new Date(dateStr);
          since = date.toISOString();
        } catch {
          ctx.postMessage({ type: "error", message: `Invalid date format: ${dateStr}\nUsage: /cost since YYYY-MM-DD` });
          return;
        }
      }

      const usage = await ctx.api.getUsage({ since, until, group_by: "day" });
      const totals = usage.totals;
      const cacheRate = totals.cached_tokens > 0
        ? ((totals.cached_tokens / (totals.input_tokens + totals.cached_tokens)) * 100).toFixed(1)
        : "0";

      const timeRange = usage.since && usage.until
        ? `${new Date(usage.since).toLocaleDateString()} - ${new Date(usage.until).toLocaleDateString()}`
        : "All time";

      // Native CNY subtotal from the TUI pricing engine when the runtime
      // publishes it; USD fallback mirrors TUI's cost_display_currency.
      const costDisplay = preferredCostString(
        resolveCostCurrency(cfg().get<string>("costCurrency", "auto"), currentLocale()),
        totals.cost_usd,
        totals.cost_cny ?? 0,
      );

      ctx.postMessage({
        type: "info",
        message: `Cost Summary (history - ${timeRange}):
  Total cost: ${costDisplay}
  Tokens: ↥${totals.input_tokens.toLocaleString()} ↧${totals.output_tokens.toLocaleString()}
  Cache hit rate: ${cacheRate}% (${totals.cached_tokens.toLocaleString()} cached)
  Reasoning tokens: ${totals.reasoning_tokens.toLocaleString()}
  Total turns: ${totals.turns.toLocaleString()}

Usage: /cost [history|today|since <date>]`
      });
    } catch (err) {
      ctx.postMessage({ type: "error", message: formatError("Failed to get cost history", err) });
    }
  } else {
    const costStr = preferredCostString(
      resolveCostCurrency(cfg().get<string>("costCurrency", "auto"), currentLocale()),
      ctx.sessionCostUsd,
      ctx.sessionCostCny,
    );
    const cacheTotal = ctx.lastCacheHitTokens + ctx.lastCacheMissTokens;
    const cacheRate = cacheTotal > 0 ? (ctx.lastCacheHitTokens / cacheTotal * 100).toFixed(1) : "N/A";
    ctx.postMessage({ type: "info", message: `Session Cost (approximate):\n  Total: ${costStr}\n  Tokens: ↥${ctx.totalInputTokens.toLocaleString()} ↧${ctx.totalOutputTokens.toLocaleString()}\n  Cache hit rate: ${cacheRate}% (hit: ${ctx.lastCacheHitTokens.toLocaleString()}, miss: ${ctx.lastCacheMissTokens.toLocaleString()})\n  Model: ${ctx.getCurrentModel()}\n\nUsage: /cost [history|today|since <date>] for historical data` });
  }
}

async function handleStatus(ctx: SlashCommandContext, _args: string): Promise<void> {
  try {
    await ctx.api.ensureReady();

    const runtimeInfo = await ctx.api.getRuntimeInfo();
    const running = ctx.engine.isRunning;
    const authInfo = runtimeInfo.auth_required ? "✓ (token required)" : "✗ (no auth)";

    ctx.postMessage({
      type: "info",
      message: `Runtime Status:
  Engine: ${running ? "Running ✓" : "Stopped ✗"}
  Host: ${runtimeInfo.bind_host}:${runtimeInfo.port}
  Version: ${runtimeInfo.version}
  Auth: ${authInfo}
  Thread: ${ctx.currentThread ? ctx.currentThread.id.slice(0, 12) + "..." : "None"}
  Mode: ${modeLabel(ctx.currentThread?.mode || cfg().get<string>("defaultMode", "agent"))}
  Permission: ${POSTURE_LABELS[effectivePosture(ctx)]}
  Model: ${ctx.getCurrentModel()}`
    });
  } catch (err) {
    const running = ctx.engine.isRunning;
    ctx.postMessage({
      type: "info",
      message: `Engine: ${running ? "Running" : "Stopped"}\nPort: ${ctx.engine.port}\nThread: ${ctx.currentThread ? ctx.currentThread.id.slice(0, 12) + "..." : "None"}\nMode: ${modeLabel(ctx.currentThread?.mode || cfg().get<string>("defaultMode", "agent"))}\nPermission: ${POSTURE_LABELS[effectivePosture(ctx)]}\nModel: ${ctx.getCurrentModel()}\n(${formatError("Runtime info unavailable", err)})`
    });
  }
}

async function handleHome(ctx: SlashCommandContext, _args: string): Promise<void> {
  ctx.postMessage({ type: "info", message: `Dashboard:\n- Threads: see sidebar\n- Mode: ${modeLabel(ctx.currentThread?.mode || cfg().get<string>("defaultMode", "agent"))}\n- Permission: ${POSTURE_LABELS[effectivePosture(ctx)]}\n- Model: ${ctx.getCurrentModel()}\n- Reasoning: ${cfg().get<string>("reasoningEffort", "auto")}` });
}

async function handleWorkspace(ctx: SlashCommandContext, _args: string): Promise<void> {
  try {
    await ctx.api.ensureReady();

    const status = await ctx.api.getWorkspaceStatus();
    const wsPath = status.workspace;
    const gitInfo = status.git_repo
      ? `\n  Git repo: ✓\n  Branch: ${status.branch || "N/A"}\n  Staged: ${status.staged} files\n  Unstaged: ${status.unstaged} files\n  Untracked: ${status.untracked} files\n  Ahead/Behind: ${status.ahead ?? 0}/${status.behind ?? 0}`
      : "\n  Git repo: ✗ (not a git repository)";

    ctx.postMessage({
      type: "info",
      message: `Workspace: ${wsPath}${gitInfo}\n\nUsage: /workspace [path] to change workspace (not implemented in GUI)`
    });
  } catch (err) {
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || "N/A";
    ctx.postMessage({ type: "info", message: `Workspace: ${ws}\n(${formatError("Git status unavailable", err)})` });
  }
}

async function handleTask(ctx: SlashCommandContext, args: string): Promise<void> {
  const taskSub = args.trim().split(/\s+/)[0]?.toLowerCase() || "";
  const taskRest = args.trim().slice(taskSub.length).trim();
  try {
    await ctx.api.ensureReady();
    if (taskSub === "add" && taskRest) {
      const taskCfg = vscode.workspace.getConfiguration("brotherwhale");
      // A task runs on a thread of its own, so its mode and permission come
      // from the same startup-default scope — the permission used to fall to
      // whatever the runtime defaults to instead.
      const posture = configuredStartupPosture();
      // One route, from one place: a task is a new conversation, so its
      // provider and model come from the same resolution a chat thread's does.
      // Taking the model from the view and the provider from the picker (as
      // this did) can send one route's model under another's provider.
      const route = ctx.routeForNewConversation();
      const task = await ctx.api.createTask({
        prompt: taskRest,
        model: route.model,
        model_provider: route.model_provider,
        model_provider_id: route.model_provider_id,
        mode: normalizeMode(taskCfg.get<string>("defaultMode", "agent")),
        workspace: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
        permission_posture: POSTURE_WIRE[posture],
        auto_approve: posture === "full_access" || taskCfg.get<boolean>("autoApprove", false),
      });
      ctx.postMessage({ type: "info", message: `Task created: ${task.id.slice(0, 8)} — "${taskRest.slice(0, 60)}" [${task.status}]` });
      await ctx.refreshTaskList();
    } else if (taskSub === "show" && taskRest) {
      const task = await ctx.api.getTask(taskRest);
      ctx.postMessage({ type: "taskDetail", task });
    } else if (taskSub === "cancel" && taskRest) {
      await ctx.api.cancelTask(taskRest);
      ctx.postMessage({ type: "info", message: `Task ${taskRest.slice(0, 8)} cancelled.` });
      await ctx.refreshTaskList();
    } else {
      const result = await ctx.api.listTasks({ limit: 20 });
      const tasks = result.tasks;
      if (tasks && tasks.length > 0) {
        const lines = tasks.map((t: TaskSummary) => {
          const statusIcon = t.status === "completed" ? "✓" : t.status === "running" ? "⟳" : t.status === "failed" ? "✗" : t.status === "queued" ? "⏳" : "·";
          return `${statusIcon} ${t.id.slice(0, 8)}: ${t.prompt_summary.slice(0, 40)} [${t.status}]`;
        });
        ctx.postMessage({ type: "info", message: `Tasks (${tasks.length}):\n${lines.join("\n")}\n\nUsage: /task add <prompt> | /task show <id> | /task cancel <id>` });
      } else {
        ctx.postMessage({ type: "info", message: "No tasks.\n\nUsage: /task add <prompt> | /task list | /task show <id> | /task cancel <id>" });
      }
    }
  } catch (err) {
    ctx.postMessage({ type: "info", message: `${formatError("Task error", err)}\n\nUsage: /task add <prompt> | /task list | /task show <id> | /task cancel <id>` });
  }
}

async function handleTrust(ctx: SlashCommandContext, args: string): Promise<void> {
  const sub = args.trim().toLowerCase();
  if (sub === "on") {
    await cfg().update("autoApprove", true, vscode.ConfigurationTarget.Global);
    await cfg().update(
      "defaultPermissionPosture",
      POSTURE_WIRE.full_access,
      vscode.ConfigurationTarget.Global
    );
    if (ctx.currentThread) {
      try {
        const updated = await ctx.api.updateThread(ctx.currentThread.id, {
          permission_posture: POSTURE_WIRE.full_access,
        });
        mergeThreadUpdate(ctx, updated, {
          permission_posture: POSTURE_WIRE.full_access,
          auto_approve: true,
          trust_mode: true,
        });
      } catch { /* non-critical */ }
    }
    // `/trust` writes the startup posture for every later session, thread or
    // not, so the "New threads" group has to be re-marked either way.
    ctx.postScopedDefaults();
    postCurrentSettings(ctx);
    ctx.postMessage({ type: "info", message: "Trust mode enabled (Full Access)" });
  } else if (sub === "off") {
    // A legacy startup default of `yolo` is Act + Full Access, so turning
    // trust off must not silently downgrade it.
    const isYolo = isYoloAlias(cfg().get<string>("defaultMode", "agent"));
    const posture: PermissionPosture = isYolo ? "full_access" : "ask";
    await cfg().update("autoApprove", isYolo, vscode.ConfigurationTarget.Global);
    await cfg().update(
      "defaultPermissionPosture",
      POSTURE_WIRE[posture],
      vscode.ConfigurationTarget.Global
    );
    if (ctx.currentThread) {
      try {
        const updated = await ctx.api.updateThread(ctx.currentThread.id, {
          permission_posture: POSTURE_WIRE[posture],
        });
        mergeThreadUpdate(ctx, updated, { permission_posture: POSTURE_WIRE[posture] });
      } catch { /* non-critical */ }
    }
    ctx.postScopedDefaults();
    postCurrentSettings(ctx);
    ctx.postMessage({ type: "info", message: "Trust mode disabled" });
  } else {
    ctx.postMessage({ type: "info", message: `Usage: /trust [on|off]\nAuto-approve is currently: ${cfg().get<boolean>("autoApprove", false) ? "on" : "off"}` });
  }
}

/** Push the current mode / posture / model / reasoning to the webview status bar. */
function postCurrentSettings(ctx: SlashCommandContext): void {
  ctx.postMessage({
    type: "settingsUpdated",
    mode: normalizeMode(ctx.currentThread?.mode || cfg().get<string>("defaultMode", "agent")),
    posture: effectivePosture(ctx),
    model: ctx.currentThread?.model || ctx.getCurrentModel(),
    reasoningEffort: cfg().get<string>("reasoningEffort", "auto"),
  });
}

async function handleInit(ctx: SlashCommandContext, _args: string): Promise<void> {
  vscode.commands.executeCommand("workbench.action.openSettings", "brotherwhale");
  ctx.postMessage({ type: "info", message: "Use the VSCode settings to configure CodeWhale. Open settings with /config." });
}

async function handleMcp(ctx: SlashCommandContext, args: string): Promise<void> {
  const trimmed = args.trim();
  // `/mcp` opens the panel that reads and changes the engine's MCP config. It
  // used to point at VSCode settings, where nothing about MCP could be edited:
  // the config lives on the engine, and a second editor written by hand in the
  // GUI would race the one the TUI and the API both go through.
  if (!trimmed || trimmed === "panel" || trimmed === "manage") {
    ctx.postMessage({ type: "openMcpPanel" });
    return;
  }
  if (trimmed === "list" || trimmed === "status") {
    await listMcpServers(ctx);
    return;
  }
  ctx.postMessage({
    type: "error",
    message:
      "Usage: /mcp — open the MCP panel (list servers, add, enable/disable, connect, review imports).\n" +
      "/mcp list — print the configured servers here.",
  });
}

/** Print the engine's MCP servers as text — the TUI's `/mcp list` shape.
 *
 *  The panel is the place to *change* anything; this exists because a command
 *  whose only answer is "look over there" is worse than one that also says
 *  what is there. */
async function listMcpServers(ctx: SlashCommandContext): Promise<void> {
  try {
    await ctx.api.ensureReady();
    const result = await ctx.api.listMcpServers();
    const servers = result.servers ?? [];
    if (servers.length === 0) {
      ctx.postMessage({
        type: "info",
        message: "No MCP servers configured. Run /mcp to open the panel and add one.",
      });
      return;
    }
    const lines = servers.map((server) => {
      const target = server.command || server.url || "";
      const state = server.enabled ? (server.connected ? "connected" : "enabled") : "disabled";
      const flags = [
        server.origin,
        state,
        ...(server.auth_required ? ["auth"] : []),
        ...(server.required ? ["required"] : []),
      ];
      return `  ${server.name} — ${flags.join(", ")}\n    ${target}`;
    });
    ctx.postMessage({
      type: "info",
      message: `MCP servers (${servers.length}):\n─────────────────────────────\n${lines.join("\n")}`,
    });
  } catch (err) {
    ctx.postMessage({
      type: "error",
      message:
        "Could not list MCP servers: " +
        (err instanceof Error ? err.message : String(err)) +
        "\nUpdating the CodeWhale engine enables the MCP panel.",
    });
  }
}

async function handleProvider(ctx: SlashCommandContext, args: string): Promise<void> {
  const trimmed = args.trim();
  const providers = ctx.getProvidersCache();
  const current = ctx.getCurrentProvider();
  const currentExact = ctx.getCurrentProviderId();
  // A named custom route is named by its exact id; every other route's exact id
  // repeats the generic one, which already says it.
  const currentName = current === "custom" && currentExact ? currentExact : current;

  // /provider <id> [model] — switch provider (and optionally model).
  if (trimmed) {
    const parts = trimmed.split(/\s+/);
    const requested = parts[0];
    const model = parts.slice(1).join(" ") || undefined;
    // A user-defined `[providers.<name>]` route is addressed by its own name:
    // the catalog lists it as the generic `custom` kind plus that exact id, and
    // this is the name the user configured and the one they will type. Accept
    // either spelling and translate to the pair the backend takes.
    const known = providers?.find(
      p => p.id === requested || p.model_provider_id === requested
    );
    const providerKind = known?.id ?? requested;
    const providerExact = known?.id === requested ? undefined : known?.model_provider_id || undefined;
    if (providers && !known) {
      ctx.postMessage({
        type: "error",
        message: `Unknown provider '${requested}'. Available: ${providers
          .map(p => p.model_provider_id || p.id)
          .join(", ")}`,
      });
      return;
    }
    // Delegate to the chat-provider's switchProvider flow (persist + reload +
    // refresh). Posting a switchProvider message lets the chat-provider own
    // the state machine instead of duplicating it here.
    ctx.postMessage({
      type: "switchProviderFromSlash",
      provider: providerKind,
      providerId: providerExact,
      model,
    });
    return;
  }

  // /provider — show current provider + available list.
  const lines: string[] = [];
  if (currentName) {
    lines.push(`Current provider: ${currentName}`);
  } else {
    lines.push("Current provider: (unknown — backend has not reported yet)");
  }
  if (providers && providers.length > 0) {
    lines.push("");
    lines.push("Available providers (use /provider <id> [model] to switch):");
    for (const p of providers) {
      // Name the route the user selects by, and mark the one that is selected:
      // two named custom routes share the generic id, so the exact id decides.
      const name = p.model_provider_id || p.id;
      const isActive = p.id === current && (p.model_provider_id || "") === (currentExact || "");
      lines.push(`- ${name}${isActive ? " *" : ""}  (${p.display_name})`);
    }
  } else {
    lines.push("");
    lines.push("Provider catalog not yet loaded. Use /config to set `provider` manually.");
  }
  ctx.postMessage({ type: "info", message: lines.join("\n") });
}

async function handleLinks(ctx: SlashCommandContext, _args: string): Promise<void> {
  ctx.postMessage({ type: "info", message: "DeepSeek Links:\n- API: https://api.deepseek.com\n- Docs: https://api-docs.deepseek.com\n- Status: https://status.deepseek.com" });
}

async function handleFeedback(_ctx: SlashCommandContext, _args: string): Promise<void> {
  vscode.commands.executeCommand("workbench.action.openIssueReporter");
}

async function handleHelp(ctx: SlashCommandContext, _args: string): Promise<void> {
  ctx.postMessage({ type: "info", message: `Available commands:
/mode [act|plan|operate|1|2|3] - Switch mode (legacy yolo = Act + Full Access)
/auto - Switch the permission posture to Auto-Review
/model [name] - Switch model
/models - List available models
/reasoning [auto|off|minimal|low|medium|high|xhigh|ultra|max] - Set reasoning effort
/config - Open VSCode settings
/settings - Show current settings
/clear - Clear chat
/compact - Compact context
/interrupt - Interrupt current turn (use when stuck)
/rename <title> - Rename thread
/save - Save conversation
/export - Export conversation
/context - Show context info
/status - Show engine status
/workspace [path] - Show/set workspace
/trust [on|off] - Toggle trust mode
/skills - List all available skills with status
/skill <name> [on|off] - Enable or disable a skill
/memory - Manage native memory (show/search/get/remember/clear)
/restore [N] - List snapshots or revert workspace files (requires trust mode)
/new - Start a new conversation
/hooks - List the engine's configured hooks
/automation - Manage scheduled automations (/jobs is background shell jobs now)
/subagents - List delegated agent runs
/init - Open settings for initialization
/mcp - Open the MCP server panel (/mcp list to print the servers)
/provider - Show provider info
/links - Show CodeWhale links
/feedback - Send feedback
/exit - Close sidebar

Commands with limited support in GUI:
/task, /note, /undo, /retry, /share,
/goal, /network, /queue, /stash,
/attach, /anchor, /sessions, /load,
/relay, /lsp, /rlm, /change, /cache, /system,
/edit, /diff, /logout, /tokens, /cost, /home

Not available in GUI (run it to see why):
/verbose, /profile, /translate` + await engineCommandHelpSection(ctx) });
}

/** `/help`'s live tail: the engine commands this GUI neither handles nor
 *  explains, read from `GET /v1/commands` so the section tracks the engine
 *  build instead of this file. An unreachable engine leaves the help exactly
 *  what the GUI ships. */
async function engineCommandHelpSection(ctx: SlashCommandContext): Promise<string> {
  try {
    await ctx.api.ensureReady();
    const commands = await ctx.api.listCommands(ctx.currentThread?.id);
    const guiHandled = new Set(Object.keys(HANDLERS));
    const lines: string[] = [];
    for (const entry of commands) {
      if (entry.hidden || entry.shadowed_by) continue;
      if (entry.kind !== "builtin") continue;
      if (guiHandled.has(`/${entry.name}`) || getCommand(`/${entry.name}`)) continue;
      lines.push(`/${entry.name}${entry.usage ? ` — ${entry.usage}` : ""}`);
    }
    if (lines.length === 0) return "";
    return `\n\nEngine commands with no GUI handler yet (they run in the CodeWhale terminal):\n${lines.join("\n")}`;
  } catch {
    return "";
  }
}

async function handleUndo(ctx: SlashCommandContext, _args: string): Promise<void> {
  await ctx.handleUndoLastTurn();
}

async function handleRetry(ctx: SlashCommandContext, _args: string): Promise<void> {
  await ctx.handleRetryLastTurn();
}

/** Usage line shared by every `/goal` reply. Mirrors the TUI surface except for
 *  pause/resume, which the runtime exposes no endpoint for. */
const GOAL_USAGE =
  "/goal <objective> [| budget: <tokens>] | /goal status | /goal done | /goal blocked | /goal clear";

/** Parse `"<objective> | budget: <n>"`. The budget is advisory telemetry in the
 *  engine (`ThreadGoal.token_budget`), so a malformed budget is dropped rather
 *  than failing the whole command. */
function parseGoalArgs(raw: string): { objective: string; budget?: number } {
  const pipeIdx = raw.indexOf("|");
  if (pipeIdx < 0) return { objective: raw.trim() };
  const objective = raw.slice(0, pipeIdx).trim();
  const match = raw.slice(pipeIdx + 1).match(/budget:\s*(\d+)/i);
  return { objective, budget: match ? parseInt(match[1], 10) : undefined };
}

/** Report the thread's goal without mutating it. */
async function reportGoal(ctx: SlashCommandContext, threadId: string): Promise<void> {
  const goal = await ctx.api.getThreadGoal(threadId);
  if (!goal) {
    ctx.postMessage({ type: "info", message: `No goal set for this thread.\nUsage: ${GOAL_USAGE}` });
    return;
  }
  const budget = goal.token_budget
    ? `\nBudget: ${goal.tokens_used.toLocaleString()} / ${goal.token_budget.toLocaleString()} tokens`
    : "";
  ctx.postMessage({
    type: "info",
    message: `Goal [${goal.status}]: ${goal.objective}${budget}\nUsage: ${GOAL_USAGE}`,
  });
}

/**
 * `/goal` — the goal is the thread's durable objective, owned and persisted by
 * the engine at `/v1/threads/{id}/goal`. That is the same record the Goal panel
 * edits and the same one the TUI renders as the work surface title ("Goal: …"),
 * so `/goal` and the Goal panel can no longer disagree.
 *
 * The previous implementation wrote an undeclared `goalObjective` setting
 * instead (never a real thread goal, and never visible in VSCode settings),
 * which left the Work panel's goal title tracking a value the engine ignored.
 */
async function handleGoal(ctx: SlashCommandContext, args: string): Promise<void> {
  const raw = args.trim();
  const sub = raw.toLowerCase();
  const threadId = ctx.currentThread?.id;

  if (!threadId) {
    ctx.postMessage({
      type: "info",
      message: `Goals belong to a thread — open a thread first.\nUsage: ${GOAL_USAGE}`,
    });
    return;
  }

  try {
    await ctx.api.ensureReady();

    if (!raw || sub === "status" || sub === "show") {
      await reportGoal(ctx, threadId);
      return;
    }

    if (sub === "clear" || sub === "reset") {
      await ctx.api.deleteThreadGoal(threadId);
      ctx.postMessage({ type: "info", message: "Goal cleared." });
    } else if (sub === "done" || sub === "complete") {
      const goal = await ctx.api.completeThreadGoal(threadId);
      ctx.postMessage({ type: "info", message: `Goal completed: "${goal.objective}"` });
    } else if (sub === "block" || sub === "blocked") {
      const goal = await ctx.api.blockThreadGoal(threadId);
      ctx.postMessage({ type: "info", message: `Goal blocked: "${goal.objective}"` });
    } else {
      const { objective, budget } = parseGoalArgs(raw);
      if (!objective) {
        ctx.postMessage({
          type: "info",
          message: `Goal objective must not be blank.\nUsage: ${GOAL_USAGE}`,
        });
        return;
      }
      const goal = await ctx.api.upsertThreadGoal(threadId, objective, budget);
      const budgetStr = goal.token_budget
        ? ` (budget: ${goal.token_budget.toLocaleString()} tokens)`
        : "";
      ctx.postMessage({ type: "info", message: `Goal set: "${goal.objective}"${budgetStr}` });
    }

    await ctx.refreshGoal();
  } catch (err) {
    ctx.postMessage({ type: "error", message: formatError("Goal error", err) });
  }
}

/** The alias TUI resolves `/skill new` to, so "start a new skill" lands on
 *  the shipped authoring workflow instead of a name that does not exist. */
const SKILL_CREATOR_ALIAS = "skill-creator";

function skillStatusIcon(enabled: boolean | undefined): string {
  return enabled ? "✓" : "○";
}

/** One line describing a skill in a text list or a detail block. */
function skillLine(skill: SkillEntry): string {
  const source =
    skill.source && skill.source !== "native" ? ` [${skill.source}]` : "";
  const invocation = skill.invocation ? ` (${skill.invocation})` : "";
  return `  ${skillStatusIcon(skill.enabled)} /${skill.name}${invocation} - ${
    skill.description || "(no description)"
  }${source}`;
}

/** Detail block for `\/skills <name>` — the command the listing used to point
 *  at without implementing. Carries the fields the engine reports: source
 *  (native vs reviewed-plugin snapshot), invocation policy, aliases, tier,
 *  and the on-disk locator (absent for plugin snapshots). */
function renderSkillDetail(skill: SkillEntry): string {
  const lines: string[] = [];
  lines.push(`/${skill.name}${skill.enabled ? "" : " (disabled)"}`);
  lines.push("─────────────────────────────");
  lines.push(skill.description || "(no description)");
  lines.push("");
  if (skill.invocation) lines.push(`Invocation: ${skill.invocation}`);
  if (skill.aliases && skill.aliases.length > 0) {
    lines.push(`Aliases: ${skill.aliases.join(", ")}`);
  }
  if (skill.source) lines.push(`Source: ${skill.source}`);
  if (skill.plugin_generation !== undefined && skill.plugin_generation !== null) {
    lines.push(`Plugin generation: ${skill.plugin_generation}`);
  }
  if (skill.bundled_tier) lines.push(`Tier: ${skill.bundled_tier}`);
  if (skill.path) lines.push(`Path: ${skill.path}`);
  lines.push("");
  lines.push(`Use /skill ${skill.name} to activate it for your next message.`);
  lines.push(`Use /skill ${skill.name} on|off to enable or disable it.`);
  return lines.join("\n");
}

async function handleSkills(ctx: SlashCommandContext, args: string): Promise<void> {
  const arg = args.trim();
  try {
    await ctx.api.ensureReady();
    const result = await ctx.api.listSkills();
    const skills = result.skills ?? [];

    const warnings = result.warnings && result.warnings.length > 0
      ? `\nWarnings:\n${result.warnings.map(w => `  - ${w}`).join("\n")}`
      : "";
    const dirInfo = result.directories && result.directories.length > 1
      ? `Skills directories:\n${result.directories.map(d => `  - ${d}`).join("\n")}`
      : `Skills directory: ${result.directory}`;

    // `/skills <name>` used to be advertised in this command's own output and
    // then ignored: the handler took no arguments, so the hint led back to the
    // same list. An exact name now renders that skill's detail, and anything
    // else is a name-prefix filter (TUI's `/skills <prefix>`).
    if (arg) {
      const needle = arg.toLowerCase();
      const exact = skills.find(s => s.name.toLowerCase() === needle);
      if (exact) {
        ctx.postMessage({ type: "info", message: renderSkillDetail(exact) });
        return;
      }
      const matches = skills.filter(s => s.name.toLowerCase().startsWith(needle));
      if (matches.length === 0) {
        ctx.postMessage({
          type: "error",
          message: `No skill matches '${arg}' (${skills.length} available).\nRun /skills to see them all.`,
        });
        return;
      }
      const listed = matches.map(skillLine).join("\n");
      ctx.postMessage({
        type: "info",
        message: `Skills matching '${arg}' (${matches.length} of ${skills.length}):\n─────────────────────────────\n${listed}`,
      });
      return;
    }

    if (skills.length === 0) {
      ctx.postMessage({
        type: "info",
        message: `No skills found.\n${dirInfo}${warnings}\n\nSkills are auto-triggered when enabled and the task matches.\nCreate skills in ~/.codewhale/skills/<name>/SKILL.md`,
      });
      return;
    }

    const userSkills = skills.filter(s => !s.is_bundled);
    const bundledSkills = skills.filter(s => s.is_bundled);

    let output = `Available skills (${skills.length}):\n─────────────────────────────\n`;

    if (userSkills.length > 0) {
      output += `Your skills (${userSkills.length}):\n`;
      for (const s of userSkills) output += `${skillLine(s)}\n`;
      if (bundledSkills.length > 0) output += "\n";
    }

    if (bundledSkills.length > 0) {
      // Bundled skills are shown in full when they are the only thing on
      // screen, and as the two curated tiers otherwise: an ambient list that
      // buries the user's own skills under fifty shipped ones is not a list
      // anyone reads.
      const core = bundledSkills.filter(s => s.bundled_tier === "core");
      const tooling = bundledSkills.filter(s => s.bundled_tier === "tools");
      if (userSkills.length > 0) {
        const untiered = bundledSkills.filter(s => !s.bundled_tier);
        for (const [label, group] of [
          ["Built-in skills (core)", core],
          ["Built-in skills (format & tooling)", tooling],
          ["Built-in skills", untiered],
        ] as const) {
          if (group.length === 0) continue;
          output += `${label} (${group.length}):\n`;
          output += `  ${group.map(s => `/${s.name}`).join(", ")}\n\n`;
        }
      } else {
        output += `Built-in skills (${bundledSkills.length}):\n`;
        for (const s of bundledSkills) output += `${skillLine(s)}\n`;
      }
    }

    ctx.postMessage({
      type: "info",
      message:
        `${output}\n/skill <name> activates a skill for your next message.\n` +
        `/skill <name> on|off enables or disables it, and /skills <name> shows its detail.\n` +
        `${dirInfo}${warnings}`,
    });
  } catch (err) {
    ctx.postMessage({ type: "error", message: formatError("Failed to list skills", err) });
  }
}

/** The `/skill` verbs that write to a skills root. They take an optional
 *  `--project` / `--global` scope; every other first token is a skill name. */
const SKILL_MUTATION_VERBS = new Set(["install", "update", "uninstall", "trust", "audit"]);

/** Pull `--project` / `-p` and `--global` / `-g` out of a token list, wherever
 *  they appear. `invalid` names the first `-x` token that is not one of those
 *  flags, so a mistyped scope is refused instead of silently targeting the
 *  wrong root. */
function parseSkillScopeFlags(tokens: string[]): {
  scope?: "project" | "global";
  rest: string[];
  invalid?: string;
} {
  let scope: "project" | "global" | undefined;
  let invalid: string | undefined;
  const rest: string[] = [];
  for (const token of tokens) {
    if (token === "--project" || token === "-p") scope = "project";
    else if (token === "--global" || token === "-g") scope = "global";
    else if (token.length > 1 && token.startsWith("-")) invalid ??= token;
    else rest.push(token);
  }
  return { scope, rest, invalid };
}

async function handleSkill(ctx: SlashCommandContext, args: string): Promise<void> {
  const raw = args.trim();
  if (!raw) {
    ctx.postMessage({
      type: "info",
      message:
        "Usage:\n" +
        "  /skill <name> [task]                    Activate a skill for your next message\n" +
        "  /skill <name> on|off                    Enable or disable a skill\n" +
        "  /skill cancel                           Disarm an activated skill\n" +
        "  /skill new                              Start the skill-creator workflow\n" +
        "  /skill install [--project|--global] <github:owner/repo|url|name>\n" +
        "  /skill update [--project|--global] <name>\n" +
        "  /skill uninstall [--project|--global] <name>\n" +
        "  /skill trust [--project|--global] <name>\n" +
        "  /skill audit [--project|--global] <name>",
    });
    return;
  }

  await ctx.api.ensureReady().catch(() => undefined);

  const tokens = raw.split(/\s+/);
  const first = tokens[0];

  // A scope flag may lead the line (`/skill --global install spec`) or follow
  // the verb (`/skill install --global spec`). Both nest to the same request.
  let leadingScope: "project" | "global" | undefined;
  let verb: string;
  let afterVerb: string[];
  if (first.startsWith("-")) {
    const leading = parseSkillScopeFlags(tokens);
    if (leading.invalid) {
      ctx.postMessage({
        type: "error",
        message: `Unknown flag '${leading.invalid}'. Use --project or --global.`,
      });
      return;
    }
    leadingScope = leading.scope;
    verb = (leading.rest[0] ?? "").toLowerCase();
    afterVerb = leading.rest.slice(1);
    if (!SKILL_MUTATION_VERBS.has(verb)) {
      // Not a mutation verb after the flags: the whole line is an activation,
      // task text and all.
      await ctx.activateSkill(first, tokens.slice(1).join(" ").trim() || undefined);
      return;
    }
  } else {
    verb = first.toLowerCase();
    afterVerb = tokens.slice(1);
  }

  const parsed = SKILL_MUTATION_VERBS.has(verb)
    ? parseSkillScopeFlags(afterVerb)
    : { scope: undefined, rest: afterVerb, invalid: undefined };
  if (parsed.invalid) {
    ctx.postMessage({
      type: "error",
      message: `Unknown flag '${parsed.invalid}'. Use --project or --global.`,
    });
    return;
  }
  const scope = leadingScope ?? parsed.scope;
  const rest = parsed.rest.join(" ").trim();

  switch (verb) {
    case "install":
      // Sub-commands dispatch before activation so a skill literally named
      // "install" cannot shadow the verb (TUI makes the same trade).
      await ctx.installSkill(rest, scope);
      return;
    case "update":
    case "uninstall":
    case "trust":
      await ctx.mutateSkill(verb, rest, scope);
      return;
    case "audit":
      await ctx.auditSkill(rest, scope);
      return;
    case "cancel":
    case "clear":
      ctx.clearArmedSkill();
      ctx.postMessage({ type: "info", message: "Activated skill cleared." });
      return;
    default:
      break;
  }

  const name = first;
  // `/skill new` is the alias for the shipped authoring workflow.
  const resolved = name.toLowerCase() === "new" ? SKILL_CREATOR_ALIAS : name;
  const task = afterVerb.join(" ").trim();

  // Backward-compatible toggle: the GUI's `/skill` has always understood
  // `<name> on|off`. Anything else after the name is the task TUI's
  // `/skill <name> <task>` would send.
  const action = task.toLowerCase();
  if (action === "on" || action === "enable" || action === "off" || action === "disable") {
    await ctx.setSkillEnabled(resolved, action === "on" || action === "enable");
    return;
  }

  await ctx.activateSkill(resolved, task || undefined);
}

async function handleAttach(ctx: SlashCommandContext, _args: string): Promise<void> {
  await ctx.handleAttachFile();
}

async function handleAnchor(ctx: SlashCommandContext, args: string): Promise<void> {
  const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!ws) {
    ctx.postMessage({ type: "info", message: "No workspace open. Anchors require an open workspace." });
    return;
  }
  const anchorDir = path.join(ws, ".deepseek");
  const anchorPath = path.join(anchorDir, "anchors.md");
  const anchorArg = args.trim();
  const anchorSub = anchorArg.split(/\s+/)[0]?.toLowerCase();
  const anchorRest = anchorArg.slice(anchorSub.length).trim();

  if (!anchorArg || anchorSub === "help") {
    ctx.postMessage({ type: "info", message: `Usage: /anchor <text> | /anchor list | /anchor remove <n>\nAnchors are auto-injected after compaction.\nAnchors path: ${anchorPath}` });
    return;
  }

  try {
    if (!fs.existsSync(anchorDir)) fs.mkdirSync(anchorDir, { recursive: true });
  } catch (err) {
    ctx.postMessage({ type: "error", message: formatError("Failed to create .deepseek directory", err) });
    return;
  }

  try {
    if (anchorSub === "list") {
      if (!fs.existsSync(anchorPath)) {
        ctx.postMessage({ type: "info", message: "No anchors set." });
      } else {
        const content = fs.readFileSync(anchorPath, "utf-8");
        const lines = content.split("\n").filter(l => l.trim().length > 0);
        if (lines.length === 0) {
          ctx.postMessage({ type: "info", message: "No anchors set." });
        } else {
          ctx.postMessage({ type: "info", message: `Anchors (${lines.length}):\n${lines.map((l, i) => `${i + 1}. ${l.replace(/^[-*]\s*/, "")}`).join("\n")}` });
        }
      }
    } else if (anchorSub === "remove" || anchorSub === "rm" || anchorSub === "delete") {
      const idx = parseInt(anchorRest, 10);
      if (isNaN(idx) || idx < 1) {
        ctx.postMessage({ type: "error", message: "Usage: /anchor remove <n>" });
        return;
      }
      if (!fs.existsSync(anchorPath)) {
        ctx.postMessage({ type: "error", message: "No anchors file." });
        return;
      }
      const content = fs.readFileSync(anchorPath, "utf-8");
      const lines = content.split("\n").filter(l => l.trim().length > 0);
      if (idx > lines.length) {
        ctx.postMessage({ type: "error", message: `Anchor ${idx} not found. Only ${lines.length} anchors.` });
        return;
      }
      lines.splice(idx - 1, 1);
      fs.writeFileSync(anchorPath, lines.join("\n") + "\n");
      ctx.postMessage({ type: "info", message: `Removed anchor ${idx}.` });
    } else {
      const text = anchorArg;
      const entry = `- ${text}\n`;
      fs.appendFileSync(anchorPath, entry);
      ctx.postMessage({ type: "info", message: `Anchor added: ${text}` });
    }
  } catch (err) {
    ctx.postMessage({ type: "error", message: formatError("Anchor error", err) });
  }
}

async function handleSessions(ctx: SlashCommandContext, args: string): Promise<void> {
  try {
    await ctx.api.ensureReady();

    const searchArg = args.trim();
    const searchMatch = searchArg.match(/^search\s+(.+)$/i);
    const searchQuery = searchMatch ? searchMatch[1].trim() : undefined;

    const result = await ctx.api.listSessions({ limit: 20, search: searchQuery });
    const sessions = result.sessions;

    if (sessions && sessions.length > 0) {
      const lines = sessions.map((s) => {
        const date = new Date(s.updated_at).toLocaleDateString();
        const tokens = s.total_tokens > 0 ? ` (${s.total_tokens.toLocaleString()} tokens)` : "";
        const mode = s.mode || "agent";
        const costUsd = s.cost?.session_cost_usd ?? 0;
        const cost = costUsd > 0 ? ` $${costUsd.toFixed(2)}` : "";
        const shortId = s.id.slice(0, 8);
        return `${shortId}: "${s.title.slice(0, 40)}" [${mode}] ${date}${tokens}${cost}`;
      });

      const searchHint = searchQuery ? ` matching "${searchQuery}"` : "";
      ctx.postMessage({
        type: "info",
        message: `Saved sessions${searchHint} (${sessions.length}):\n${lines.join("\n")}\n\nUsage: /load <session-id> to resume a session\nYou can use short ID (e.g., /load ${sessions[0]?.id.slice(0, 8)})\n/sessions search <query> to filter`
      });
    } else {
      const searchHint = searchQuery ? ` matching "${searchQuery}"` : "";
      ctx.postMessage({
        type: "info",
        message: `No saved sessions found${searchHint}.\n\nGUI no longer auto-creates session records.\nUsage: /sessions [search <query>]`
      });
    }
  } catch (err) {
    ctx.postMessage({ type: "error", message: formatError("Failed to list sessions", err) });
  }
}

async function handleLoad(ctx: SlashCommandContext, args: string): Promise<void> {
  const sessionIdInput = args.trim();

  if (!sessionIdInput) {
    ctx.postMessage({ type: "error", message: "Usage: /load <session-id>\nUse /sessions to find session IDs.\nYou can use short ID (e.g., first 8 characters)." });
    return;
  }

  try {
    await ctx.api.ensureReady();

    let sessionId = sessionIdInput;

    if (sessionIdInput.length < 36) {
      const sessionsResult = await ctx.api.listSessions({ limit: 100 });
      const sessions = sessionsResult.sessions || [];

      const matches = sessions.filter(s => s.id.startsWith(sessionIdInput));

      if (matches.length === 0) {
        ctx.postMessage({
          type: "error",
          message: `No session matches '${sessionIdInput}'.\nUse /sessions to list available sessions.`
        });
        return;
      } else if (matches.length === 1) {
        sessionId = matches[0].id;
      } else {
        const matchLines = matches.map((s, idx) => {
          const date = new Date(s.updated_at).toLocaleDateString();
          return `${idx + 1}. ${s.id}: "${s.title.slice(0, 40)}" (${date})`;
        });

        ctx.postMessage({
          type: "info",
          message: `Multiple sessions match '${sessionIdInput}' (${matches.length}):\n${matchLines.join("\n")}\n\nUse /load <full-id> to select specific session.`
        });
        return;
      }
    }

    await ctx.loadSessionMessages(sessionId);
  } catch (err) {
    if (getErrorMessage(err).includes("not found")) {
      ctx.postMessage({ type: "error", message: `Session '${sessionIdInput}' not found. Use /sessions to list available sessions.` });
    } else {
      ctx.postMessage({ type: "error", message: formatError("Failed to load session", err) });
    }
  }
}

async function handleChange(ctx: SlashCommandContext, _args: string): Promise<void> {
  ctx.postMessage({ type: "info", message: "Changelog: See the extension's CHANGELOG or visit the repository." });
}

async function handleCache(ctx: SlashCommandContext, _args: string): Promise<void> {
  if (ctx.currentThread) {
    try {
      const detail = await ctx.api.getThreadDetail(ctx.currentThread.id);
      const turns = detail.turns || [];
      const recentTurns = turns.slice(-10);
      let cacheInfo = "Cache telemetry (last 10 turns):\n";
      for (const turn of recentTurns) {
        const usage = turn.usage;
        if (usage) {
          const hit = usage.prompt_cache_hit_tokens ?? 0;
          const miss = usage.prompt_cache_miss_tokens ?? 0;
          const total = hit + miss;
          const ratio = total > 0 ? Math.round((hit / total) * 100) : 0;
          cacheInfo += `  Turn ${turn.id.slice(0, 8)}: cache hit ${hit}, miss ${miss} (${ratio}% hit rate)\n`;
        }
      }
      if (cacheInfo.trim().endsWith("turns):")) {
        cacheInfo += "  (no cache data available)";
      }
      ctx.postMessage({ type: "info", message: cacheInfo });
    } catch (err) {
      ctx.postMessage({ type: "error", message: formatError("Failed to get cache info", err) });
    }
  } else {
    ctx.postMessage({ type: "info", message: "No active thread for cache info." });
  }
}

async function handleSystem(ctx: SlashCommandContext, _args: string): Promise<void> {
  if (ctx.currentThread) {
    try {
      const detail = await ctx.api.getThreadDetail(ctx.currentThread.id);
      const sysPrompt = detail.thread.system_prompt || "(no system prompt)";
      const display = sysPrompt.length > 500
        ? sysPrompt.slice(0, 500) + `...\n\n(truncated, ${sysPrompt.length} chars total)`
        : sysPrompt;
      ctx.postMessage({ type: "info", message: `System Prompt (${cfg().get<string>("defaultMode", "agent")} mode):\n─────────────────────────────\n${display}` });
    } catch (err) {
      ctx.postMessage({ type: "error", message: formatError("Failed to get system prompt", err) });
    }
  } else {
    ctx.postMessage({ type: "info", message: "(no system prompt)" });
  }
}

async function handleEdit(ctx: SlashCommandContext, _args: string): Promise<void> {
  ctx.postMessage({ type: "loadLastUserMessage" });
}

async function handleDiff(ctx: SlashCommandContext, _args: string): Promise<void> {
  const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!ws) {
    ctx.postMessage({ type: "info", message: "No workspace open" });
    return;
  }
  try {
    const execAsync = (cmd: string, opts: { cwd: string; encoding: string }) =>
      new Promise<string>((resolve, reject) => {
        exec(cmd, { ...opts, timeout: 10000 }, (err, stdout) => {
          if (err) reject(err);
          else resolve(stdout as string);
        });
      });
    const statOutput = await execAsync("git diff --stat", { cwd: ws, encoding: "utf-8" });
    const nameOutput = await execAsync("git diff --name-only", { cwd: ws, encoding: "utf-8" });
    if (nameOutput.trim().length === 0) {
      ctx.postMessage({ type: "info", message: "No changes since session start" });
    } else {
      const files = nameOutput.trim().split("\n");
      ctx.postMessage({ type: "info", message: `Changed files (${files.length}):\n${files.map((f: string) => `- ${f}`).join("\n")}\n\n${statOutput.trim()}` });
    }
  } catch (err) {
    ctx.postMessage({ type: "info", message: `Git diff unavailable: ${formatError("", err)}` });
  }
}

async function handleAutomations(ctx: SlashCommandContext, args: string): Promise<void> {
  const automationArg = args.trim().toLowerCase();
  const automationParts = automationArg.split(/\s+/);
  const automationSub = automationParts[0] || "list";
  const automationId = automationParts[1] || "";

  try {
    await ctx.api.ensureReady();

    if (automationSub === "list" || automationSub === "") {
      const automations = await ctx.api.listAutomations();

      if (automations && automations.length > 0) {
        const lines = automations.map((a) => {
          const statusIcon = a.status === "active" ? "✓" : "○";
          const nextRun = a.next_run_at
            ? `Next: ${new Date(a.next_run_at).toLocaleString()}`
            : "No scheduled run";
          const lastRun = a.last_run_at
            ? `Last: ${new Date(a.last_run_at).toLocaleString()}`
            : "Never run";
          return `${statusIcon} ${a.id.slice(0, 8)}: "${a.name}" [${a.status}] ${nextRun} | ${lastRun}`;
        });

        ctx.postMessage({
          type: "info",
          message: `Automations (${automations.length}):\n${lines.join("\n")}\n\nUsage: /automation show <id> | /automation run <id> | /automation pause <id> | /automation resume <id> | /automation history <id>`
        });
      } else {
        ctx.postMessage({
          type: "info",
          message: `No automations found.\n\nAutomations are scheduled tasks that run automatically.\nCreate via TUI or use the automations API.\nUsage: /automation list`
        });
      }
    } else if (automationSub === "show" && automationId) {
      const automation = await ctx.api.getAutomation(automationId);
      const nextRun = automation.next_run_at
        ? new Date(automation.next_run_at).toLocaleString()
        : "Not scheduled";
      const lastRun = automation.last_run_at
        ? new Date(automation.last_run_at).toLocaleString()
        : "Never";

      ctx.postMessage({
        type: "info",
        message: `Automation: ${automation.name}
  ID: ${automation.id}
  Status: ${automation.status}
  Schedule: ${automation.rrule}
  Next run: ${nextRun}
  Last run: ${lastRun}
  Prompt: ${automation.prompt.slice(0, 200)}${automation.prompt.length > 200 ? "..." : ""}
  Workspaces: ${automation.cwds.length > 0 ? automation.cwds.join(", ") : "N/A"}

Usage: /automation run ${automation.id.slice(0, 8)} | /automation pause ${automation.id.slice(0, 8)} | /automation history ${automation.id.slice(0, 8)}`
      });
    } else if (automationSub === "run" && automationId) {
      const automation = await ctx.api.runAutomation(automationId);
      ctx.postMessage({
        type: "info",
        message: `Automation triggered: ${automation.name} (${automation.id.slice(0, 8)})\nStatus: ${automation.status}\nThe automation will execute according to its schedule.`
      });
    } else if (automationSub === "pause" && automationId) {
      const automation = await ctx.api.pauseAutomation(automationId);
      ctx.postMessage({
        type: "info",
        message: `Automation paused: ${automation.name} (${automation.id.slice(0, 8)})\nStatus: ${automation.status}\nUse /automation resume ${automation.id.slice(0, 8)} to resume.`
      });
    } else if (automationSub === "resume" && automationId) {
      const automation = await ctx.api.resumeAutomation(automationId);
      ctx.postMessage({
        type: "info",
        message: `Automation resumed: ${automation.name} (${automation.id.slice(0, 8)})\nStatus: ${automation.status}\nNext run: ${automation.next_run_at ? new Date(automation.next_run_at).toLocaleString() : "Not scheduled"}`
      });
    } else if (automationSub === "history" && automationId) {
      const runs = await ctx.api.listAutomationRuns(automationId, { limit: 10 });

      if (runs && runs.length > 0) {
        const lines = runs.map((r) => {
          const statusIcon = r.status === "completed" ? "✓" :
                             r.status === "running" ? "⏳" :
                             r.status === "failed" ? "✗" : "○";
          const scheduled = new Date(r.scheduled_for).toLocaleString();
          const started = r.started_at ? new Date(r.started_at).toLocaleString() : "N/A";
          const ended = r.ended_at ? new Date(r.ended_at).toLocaleString() : "N/A";
          const error = r.error ? ` Error: ${r.error.slice(0, 50)}` : "";
          return `${statusIcon} ${r.id.slice(0, 8)}: ${scheduled} → ${started} → ${ended} [${r.status}]${error}`;
        });

        ctx.postMessage({
          type: "info",
          message: `Automation runs (${runs.length}):\n${lines.join("\n")}\n\nUsage: /automation history <id>`
        });
      } else {
        ctx.postMessage({
          type: "info",
          message: `No run history found for automation ${automationId}.\n\nThe automation may not have executed yet.`
        });
      }
    } else {
      ctx.postMessage({ type: "error", message: `Usage: /automation list | /automation show <id> | /automation run <id> | /automation pause <id> | /automation resume <id> | /automation history <id>` });
    }
  } catch (err) {
    if (getErrorMessage(err).includes("not found")) {
      ctx.postMessage({ type: "error", message: `Automation '${automationId}' not found. Use /automation list to see available automations.` });
    } else {
      ctx.postMessage({ type: "error", message: formatError("Failed to manage automations", err) });
    }
  }
}

async function handleLogout(ctx: SlashCommandContext, _args: string): Promise<void> {
  ctx.postMessage({ type: "info", message: "To change API key, update the DEEPSEEK_API_KEY environment variable and restart VSCode." });
}

async function handleNote(ctx: SlashCommandContext, args: string): Promise<void> {
  const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!ws) {
    ctx.postMessage({ type: "info", message: "No workspace open. Notes require an open workspace." });
    return;
  }
  const notesDir = path.join(ws, ".deepseek");
  const notesPath = path.join(notesDir, "notes.md");
  const noteArg = args.trim();
  const sub = noteArg.split(/\s+/)[0]?.toLowerCase();
  const rest = noteArg.slice(sub.length).trim();

  if (!noteArg || sub === "help") {
    ctx.postMessage({ type: "info", message: `Usage: /note <text> | /note add <text> | /note list | /note show <n> | /note remove <n> | /note clear | /note path\nNotes path: ${notesPath}` });
    return;
  }

  try {
    if (!fs.existsSync(notesDir)) fs.mkdirSync(notesDir, { recursive: true });
  } catch (err) {
    ctx.postMessage({ type: "error", message: formatError("Failed to create .deepseek directory", err) });
    return;
  }

  try {
    if (sub === "path") {
      ctx.postMessage({ type: "info", message: `Notes path: ${notesPath}` });
    } else if (sub === "show") {
      const idx = parseInt(rest, 10);
      if (isNaN(idx) || idx < 1) {
        ctx.postMessage({ type: "error", message: "Usage: /note show <n>" });
        return;
      }
      if (!fs.existsSync(notesPath)) {
        ctx.postMessage({ type: "error", message: "No notes file." });
        return;
      }
      const content = fs.readFileSync(notesPath, "utf-8");
      const lines = content.split("\n").filter(l => l.trim().length > 0);
      if (idx > lines.length) {
        ctx.postMessage({ type: "error", message: `Note ${idx} not found. Only ${lines.length} notes.` });
        return;
      }
      ctx.postMessage({ type: "info", message: `Note ${idx}:\n${lines[idx - 1].replace(/^[-*]\s*/, "")}` });
    } else if (sub === "list") {
      if (!fs.existsSync(notesPath)) {
        ctx.postMessage({ type: "info", message: "No notes yet." });
      } else {
        const content = fs.readFileSync(notesPath, "utf-8");
        const lines = content.split("\n").filter(l => l.trim().length > 0);
        if (lines.length === 0) {
          ctx.postMessage({ type: "info", message: "No notes yet." });
        } else {
          ctx.postMessage({ type: "info", message: `Notes (${lines.length}):\n${lines.map((l, i) => `${i + 1}. ${l.replace(/^[-*]\s*/, "")}`).join("\n")}` });
        }
      }
    } else if (sub === "clear") {
      if (fs.existsSync(notesPath)) {
        fs.writeFileSync(notesPath, "");
        ctx.postMessage({ type: "info", message: "Notes cleared." });
      } else {
        ctx.postMessage({ type: "info", message: "No notes to clear." });
      }
    } else if (sub === "remove" || sub === "rm" || sub === "delete") {
      const idx = parseInt(rest, 10);
      if (isNaN(idx) || idx < 1) {
        ctx.postMessage({ type: "error", message: "Usage: /note remove <n>" });
        return;
      }
      if (!fs.existsSync(notesPath)) {
        ctx.postMessage({ type: "error", message: "No notes file." });
        return;
      }
      const content = fs.readFileSync(notesPath, "utf-8");
      const lines = content.split("\n").filter(l => l.trim().length > 0);
      if (idx > lines.length) {
        ctx.postMessage({ type: "error", message: `Note ${idx} not found. Only ${lines.length} notes.` });
        return;
      }
      lines.splice(idx - 1, 1);
      fs.writeFileSync(notesPath, lines.join("\n") + "\n");
      ctx.postMessage({ type: "info", message: `Removed note ${idx}.` });
    } else {
      const text = sub === "add" ? rest : noteArg;
      if (!text) {
        ctx.postMessage({ type: "error", message: "Note content cannot be empty" });
        return;
      }
      const timestamp = new Date().toISOString().slice(0, 16);
      const entry = `- [${timestamp}] ${text}\n`;
      fs.appendFileSync(notesPath, entry);
      ctx.postMessage({ type: "info", message: `Note added: ${text}` });
    }
  } catch (err) {
    ctx.postMessage({ type: "error", message: formatError("Note error", err) });
  }
}

function formatMemoryEntryLine(entry: { id: number; scope: string; stale: boolean; summary: string }): string {
  const staleMark = entry.stale ? " (stale)" : "";
  return `  #${entry.id} [${entry.scope}]${staleMark} ${entry.summary}`;
}

/** One line per entry for `/memory pending`: the review state, the short id
 *  the review subcommands take, and enough of the note to recognize it. */
function formatLensEntryLine(entry: MemoryLensEntry): string {
  const draft = entry.memory.draft;
  const title = draft.title || draft.body;
  return `  ${memoryLensId(entry)} [${entry.memory.status}, rev ${entry.memory.revision}] ${title}`;
}

/** Resolve `/memory approve|reject|forget <id>` against the current snapshot.
 *
 *  A prefix that matches more than one entry is refused rather than guessed:
 *  the wrong match here is an approve, and the two entries a prefix could mean
 *  are shown so the caller can paste a longer one. */
function resolveLensEntry(
  entries: MemoryLensEntry[],
  token: string
): { kind: "ok"; entry: MemoryLensEntry } | { kind: "none" } | { kind: "ambiguous"; matches: MemoryLensEntry[] } {
  const needle = token.trim().toLowerCase();
  if (!needle) return { kind: "none" };
  const matches = entries.filter((e) => e.memory.id.toLowerCase().startsWith(needle));
  if (matches.length === 1) return { kind: "ok", entry: matches[0] };
  if (matches.length === 0) return { kind: "none" };
  return { kind: "ambiguous", matches };
}

/** Read the whole Lens, a page at a time (`utils/memory-lens`).
 *
 *  The id a user types must resolve against every entry, not only the first
 *  page, or a store larger than one page would answer "no memory matches" for
 *  an entry it is holding. The shared walk carries the page bound; when it is
 *  hit, the caller is told the list was cut. */
async function collectLensEntries(
  ctx: SlashCommandContext
): Promise<{ entries: MemoryLensEntry[]; snapshot: MemoryLensSnapshot; truncated: boolean }> {
  return collectMemoryLens(ctx.api);
}

/** Read the Lens, or say that this engine has no such route.
 *
 *  The Lens arrived with the engine's reviewed memory store. On an engine that
 *  predates it, a review subcommand has to say so: answering "nothing awaits
 *  review" would be a claim about the store that the engine never made. Returns
 *  null once it has posted that explanation, so the caller stops there. */
async function readLensOrReport(
  ctx: SlashCommandContext
): Promise<{ entries: MemoryLensEntry[]; snapshot: MemoryLensSnapshot; truncated: boolean } | null> {
  try {
    return await collectLensEntries(ctx);
  } catch (err) {
    // The status is the discriminator, not any digits that happen to appear in
    // the message: the client throws `API error <status>: <body>`, and a body
    // that mentions 404 (an entry id, say) must not read as a missing route.
    if (!/^API error 404\b/.test(getErrorMessage(err))) throw err;
    ctx.postMessage({
      type: "error",
      message:
        "This engine has no Context Lens routes, so it cannot list or decide memory candidates — it predates the memory review API. /memory show, search and get still work.",
    });
    return null;
  }
}

/** What a completed review action means, in the engine's own terms.
 *
 *  The retraction caveat is stated on every action, approve included: a memory
 *  joins the context from the next turn on, and a turn that already ran keeps
 *  what it was given. */
function formatLensActionResult(
  verb: "approve" | "reject" | "forget",
  entry: MemoryLensEntry,
  cannotRetract: boolean
): string {
  const title = entry.memory.draft.title || entry.memory.draft.body;
  const head =
    verb === "approve"
      ? `Approved ${memoryLensId(entry)} (${title}) — it is given to later turns.`
      : verb === "reject"
        ? `Rejected ${memoryLensId(entry)} (${title}) — it will not be given to the model.`
        : `Forgotten ${memoryLensId(entry)} (${title}) — it will not be given to later turns.`;
  return head +
    (cannotRetract ? " Text already sent to the model cannot be retracted." : "");
}

/** Turn the engine's refusal codes into the next step the user needs.
 *
 *  A Lens error arrives as `{"error":"<code>"}` rather than the `error.message`
 *  envelope the client unwraps, so left alone it surfaces as raw JSON with no
 *  way forward. These are the codes a review action can actually produce; an
 *  unrecognised one falls back to the client's own message rather than being
 *  replaced by a guess. */
function formatLensFailure(err: unknown): string {
  const message = getErrorMessage(err);
  if (message.includes("revision_conflict")) {
    return "That memory changed since it was listed, so nothing was decided. Run /memory pending and act on the entry as it reads now.";
  }
  if (message.includes("invalid_state")) {
    return "That memory is not in a reviewable state — it may already have been decided. Run /memory pending to see what still awaits review.";
  }
  if (message.includes("validation_required")) {
    return "That memory needs a validation receipt before it can be approved, which this command cannot supply. It can still be rejected or forgotten.";
  }
  if (message.includes("denied")) {
    return "This runtime does not grant the permission that action needs; nothing was changed.";
  }
  return formatError("Memory error", err);
}

/**
 * `/memory` — manage the native memory store via the runtime API
 * (`/v1/memory`), the same store the TUI's `/memory native` subcommands
 * and the model's `remember` tool use. Never touches local files directly.
 *
 * `show` / `search` / `get` read the flat listing, which the engine filters to
 * live memory. `pending` and the review subcommands read the Context Lens
 * instead, because a candidate is not in that listing at all.
 */
async function handleMemory(ctx: SlashCommandContext, args: string): Promise<void> {
  const memArg = args.trim();
  const firstWord = memArg.split(/\s+/)[0] ?? "";
  const sub = firstWord.toLowerCase() || "show";
  const rest = memArg.slice(firstWord.length).trim();

  try {
    await ctx.api.ensureReady();

    if (sub === "help") {
      ctx.postMessage({ type: "info", message: `${MEMORY_USAGE}\n\nManage the native memory store via the runtime API — the same store the TUI's /memory native subcommands and the model's \`remember\` tool use.` });
      return;
    }

    if (sub === "show") {
      const result = await ctx.api.listMemory({ limit: 20 });
      if (!result.entries.length) {
        ctx.postMessage({ type: "info", message: `Memory is empty.\nAdd via /memory remember <note> or let the model use the \`remember\` tool.\n\n${MEMORY_USAGE}` });
      } else {
        const lines = result.entries.map(formatMemoryEntryLine);
        ctx.postMessage({ type: "info", message: `Native memory (${result.total}):\n${lines.join("\n")}\n\n${MEMORY_USAGE}` });
      }
      return;
    }

    if (sub === "pending") {
      const lens = await readLensOrReport(ctx);
      if (!lens) return;
      const { entries, snapshot, truncated } = lens;
      const candidates = entries.filter((e) => e.memory.status === "candidate");
      if (!candidates.length) {
        // The same rule as the id miss below: an empty window is not an empty
        // store, and saying "nothing awaits review" about a store this command
        // only read part of is a claim the engine never made.
        ctx.postMessage({
          type: "info",
          message: truncated
            ? "No memory candidates await review among the entries this command reads, and the store is larger than that — candidates past them were not listed."
            : "No memory candidates await review.",
        });
        return;
      }
      const lines = candidates.map(formatLensEntryLine);
      const how = snapshot.can_review
        ? "Approve with /memory approve <id>, decline with /memory reject <id>."
        : "This runtime does not grant review, so they cannot be decided here.";
      const cut = truncated ? "\n(The store is larger than this command reads; the list is cut.)" : "";
      ctx.postMessage({
        type: "info",
        message: `Memory candidates awaiting review (${candidates.length}):\n${lines.join("\n")}\n${how}${cut}`,
      });
      return;
    }

    if (sub === "search") {
      if (!rest) {
        ctx.postMessage({ type: "error", message: "Usage: /memory search <query>" });
        return;
      }
      const result = await ctx.api.listMemory({ q: rest, limit: 20 });
      if (!result.entries.length) {
        ctx.postMessage({ type: "info", message: "No memory matches." });
      } else {
        const lines = result.entries.map(formatMemoryEntryLine);
        ctx.postMessage({ type: "info", message: `Memory matches (${result.total}):\n${lines.join("\n")}` });
      }
      return;
    }

    if (sub === "get") {
      const id = parseInt(rest, 10);
      if (isNaN(id) || id < 1) {
        ctx.postMessage({ type: "error", message: "Usage: /memory get <id>" });
        return;
      }
      try {
        const { entry } = await ctx.api.getMemoryEntry(id);
        ctx.postMessage({ type: "info", message: formatMemoryEntryLine(entry) });
      } catch (err) {
        if (getErrorMessage(err).includes("not found")) {
          ctx.postMessage({ type: "error", message: `memory entry ${id} not found` });
        } else {
          throw err;
        }
      }
      return;
    }

    if (sub === "remember" || sub === "add") {
      let scope: "global" | "workspace" | undefined;
      let note = rest;
      const scopeMatch = note.match(/^(global|workspace)\s+(.+)$/i);
      if (scopeMatch) {
        scope = scopeMatch[1].toLowerCase() as "global" | "workspace";
        note = scopeMatch[2];
      }
      if (!note) {
        ctx.postMessage({ type: "error", message: "Usage: /memory remember [global|workspace] <note>" });
        return;
      }
      const { entry } = await ctx.api.createMemoryEntry(note, scope);
      ctx.postMessage({ type: "info", message: `Memory remembered as #${entry.id} (${entry.scope}): ${entry.summary}` });
      void ctx.refreshMemoryPanel();
      return;
    }

    if (sub === "approve" || sub === "reject" || sub === "forget") {
      if (!rest) {
        ctx.postMessage({ type: "error", message: `Usage: /memory ${sub} <id>` });
        return;
      }
      const lens = await readLensOrReport(ctx);
      if (!lens) return;
      const { entries, snapshot, truncated } = lens;
      const permission = sub === "forget" ? snapshot.can_forget : snapshot.can_review;
      if (!permission) {
        ctx.postMessage({
          type: "error",
          message: `This runtime does not grant ${sub === "forget" ? "forgetting" : "review"}; nothing was changed.`,
        });
        return;
      }
      const resolved = resolveLensEntry(entries, rest);
      if (resolved.kind === "none") {
        // A miss in a store larger than this command reads is not the same
        // claim as a miss in the whole store, and must not be stated as one.
        ctx.postMessage({
          type: "error",
          message: truncated
            ? `No memory matches '${rest}' among the entries this command reads, and the store is larger than that — an entry past them was not searched.`
            : `No memory matches '${rest}'. /memory pending lists the candidates.`,
        });
        return;
      }
      if (resolved.kind === "ambiguous") {
        const lines = resolved.matches.map(formatLensEntryLine);
        ctx.postMessage({
          type: "error",
          message: `'${rest}' matches ${resolved.matches.length} entries — use a longer id:\n${lines.join("\n")}`,
        });
        return;
      }
      // The revision read here is the one sent: the engine refuses a write
      // against an entry that moved on rather than applying it to whatever
      // now holds that id.
      const entry = resolved.entry;
      // Approve and reject are decisions a candidate is waiting for, and the
      // engine refuses them on anything else. Checking the state here turns a
      // likely double-approve into a sentence with a next step instead of the
      // engine's bare refusal code.
      if (sub !== "forget" && entry.memory.status !== "candidate") {
        ctx.postMessage({
          type: "error",
          message: `Memory ${memoryLensId(entry)} is ${entry.memory.status}, not a candidate, so there is nothing to ${sub} — /memory forget removes it instead.`,
        });
        return;
      }
      const command: MemoryLensAction =
        sub === "approve"
          ? { action: "approve", id: entry.memory.id, revision: entry.memory.revision }
          : sub === "reject"
            ? { action: "reject", id: entry.memory.id, revision: entry.memory.revision }
            : { action: "forget", id: entry.memory.id, revision: entry.memory.revision };
      let result: Awaited<ReturnType<CodeWhaleApiClient["memoryLensAction"]>>;
      try {
        result = await ctx.api.memoryLensAction(command);
      } catch (err) {
        ctx.postMessage({ type: "error", message: formatLensFailure(err) });
        return;
      }
      ctx.postMessage({
        type: "info",
        message: formatLensActionResult(
          sub,
          entry,
          result.already_sent_context_cannot_be_retracted
        ),
      });
      // The panel is the other surface for the same store and may be open
      // beside this transcript; fire-and-forget so a refresh cannot turn a
      // decided action into an error.
      void ctx.refreshMemoryPanel();
      return;
    }

    if (sub === "clear") {
      const scope = (rest || "all").toLowerCase();
      if (!["all", "global", "workspace"].includes(scope)) {
        ctx.postMessage({ type: "error", message: "Usage: /memory clear [all|global|workspace]" });
        return;
      }
      await ctx.api.clearMemory(scope as "all" | "global" | "workspace");
      ctx.postMessage({ type: "info", message: `Memory cleared (${scope}). This cannot be undone.` });
      void ctx.refreshMemoryPanel();
      return;
    }

    ctx.postMessage({ type: "error", message: `Unknown subcommand '${sub}'.\n${MEMORY_USAGE}` });
  } catch (err) {
    ctx.postMessage({ type: "error", message: formatError("Memory error", err) });
  }
}

/** `/new` — the conversation button as a command. Same flow, one entry:
 *  a new thread on the startup route, the view rebound to it. */
async function handleNew(ctx: SlashCommandContext, _args: string): Promise<void> {
  await ctx.startNewThread();
}

/** `/hooks` — read-only listing of the engine's configured hooks (`GET
 *  /v1/hooks`), the same table the TUI's `/hooks list` renders. Editing
 *  hooks stays where they live: the TUI and the config file. */
async function handleHooks(ctx: SlashCommandContext, _args: string): Promise<void> {
  try {
    await ctx.api.ensureReady();
    const result = await ctx.api.listHooks(ctx.currentThread?.id);
    if (!result.enabled) {
      ctx.postMessage({
        type: "info",
        message: `Hooks are disabled in this engine's config (${result.workspace}).\nEnable them in the TUI (/hooks) or the config file.`,
      });
      return;
    }
    if (result.hooks.length === 0) {
      ctx.postMessage({
        type: "info",
        message: `No hooks configured for ${result.workspace}.\nHooks live in the engine config and trusted plugins; /hooks lists them once configured.`,
      });
      return;
    }
    const lines = result.hooks.map((hook) => {
      const name = hook.name ? ` "${hook.name}"` : "";
      const flags = [hook.source, hook.background ? "background" : "foreground"];
      return `  [${hook.event}]${name} ${hook.command}\n    (${flags.join(", ")}, timeout ${hook.timeout_secs}s)`;
    });
    const problems = result.problems.length
      ? `\nProblems at load:\n${result.problems.map((p) => `  - ${p}`).join("\n")}`
      : "";
    ctx.postMessage({
      type: "info",
      message: `Hooks (${result.hooks.length}):\n${lines.join("\n")}${problems}`,
    });
  } catch (err) {
    ctx.postMessage({ type: "error", message: formatError("Failed to list hooks", err) });
  }
}

/** `/subagents` — the delegated agent runs, read-only (`GET /v1/agent-runs`).
 *  Spawning stays with the agent itself (TUI `/agent`), which no HTTP route
 *  exposes; listing is the half the GUI can truthfully answer. */
async function handleSubagents(ctx: SlashCommandContext, _args: string): Promise<void> {
  try {
    await ctx.api.ensureReady();
    const result = await ctx.api.listAgentRuns();
    const runs = result.runs ?? [];
    if (runs.length === 0) {
      ctx.postMessage({ type: "info", message: "No agent runs in this session." });
      return;
    }
    const lines = runs.map((run) => {
      const who = run.spec?.session_name || run.spec?.worker_id || run.spec?.run_id || "?";
      const role = run.spec?.role ? ` [${run.spec.role}]` : "";
      const objective = (run.spec?.objective || "").slice(0, 60);
      const note = run.latest_message || run.result_summary || run.error || "";
      return `  ${who}${role} (${run.status}) ${objective}\n    ${note.slice(0, 100)}`;
    });
    ctx.postMessage({
      type: "info",
      message: `Agent runs (${runs.length}):\n${lines.join("\n")}\n\nSpawning a sub-agent (/agent <task>) runs in the CodeWhale terminal.`,
    });
  } catch (err) {
    ctx.postMessage({ type: "error", message: formatError("Failed to list agent runs", err) });
  }
}

/** `/jobs` — background shell jobs (TUI /jobs parity), over `GET /v1/jobs`.
 *  The automations this command used to mean live at `/automation` now, the
 *  TUI's own spelling. `poll`/`wait`/`stdin` are interactive surfaces and
 *  stay in the TUI; list, show, and cancel are the read/stop half. */
async function handleShellJobs(ctx: SlashCommandContext, args: string): Promise<void> {
  const parts = args.trim().split(/\s+/).filter(Boolean);
  const sub = (parts[0] ?? "").toLowerCase();
  const rest = parts.slice(1).join(" ");
  const targetsJob = sub === "show" || sub === "cancel" || sub === "kill" || sub === "stop";
  const usage = "Usage: /jobs [list] | /jobs show <id> | /jobs cancel <id>";

  // `show`/`cancel` without an id must never fall back to "the first job":
  // an empty prefix matches every id, and cancelling the wrong job is not
  // recoverable.
  if (targetsJob && !rest) {
    ctx.postMessage({ type: "error", message: `Usage: /jobs ${sub === "show" ? "show" : "cancel"} <id>` });
    return;
  }

  try {
    await ctx.api.ensureReady();
    const { jobs } = await ctx.api.listJobs();

    if (!sub || sub === "list" || sub === "ls") {
      if (jobs.length === 0) {
        ctx.postMessage({
          type: "info",
          message: "No background jobs.\nJobs appear when the agent (or you) backgrounds a shell command.",
        });
        return;
      }
      const lines = jobs.map((job) => {
        // The engine serializes ShellStatus in PascalCase ("Running");
        // compare case-insensitively so the cue does not depend on that.
        const status = String(job.status).toLowerCase();
        const icon = job.stale ? "·" : status === "running" ? "⟳" : status === "failed" ? "✗" : "✓";
        const cmd = job.command.split("\n")[0].slice(0, 60);
        return `  ${icon} ${job.job_id.slice(0, 8)} [${status}${job.exit_code !== null && job.exit_code !== undefined ? ` exit ${job.exit_code}` : ""}] ${cmd}\n    (${job.owner}, thread ${job.thread_id.slice(0, 8)}, ${(job.elapsed_ms / 1000).toFixed(1)}s)`;
      });
      ctx.postMessage({
        type: "info",
        message: `Background jobs (${jobs.length}):\n${lines.join("\n")}\n\n${usage}`,
      });
      return;
    }

    if (!targetsJob) {
      ctx.postMessage({
        type: "info",
        message: `${usage}\n(poll, wait, and stdin stay in the TUI — they stream a live job)`,
      });
      return;
    }

    const job = jobs.find(
      (candidate) =>
        candidate.job_id === rest ||
        candidate.job_id.startsWith(rest) ||
        candidate.id === rest
    );
    if (!job) {
      ctx.postMessage({
        type: "error",
        message: `No job matches '${rest}'. /jobs lists what is tracked.`,
      });
      return;
    }
    const status = String(job.status).toLowerCase();

    if (sub === "show") {
      const tails = [
        job.stdout_tail ? `stdout:\n${job.stdout_tail}` : "",
        job.stderr_tail ? `stderr:\n${job.stderr_tail}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      ctx.postMessage({
        type: "info",
        message: `Job ${job.job_id.slice(0, 8)} [${status}] ${job.command}\ncwd: ${job.cwd}\n${tails || "(no output yet)"}`,
      });
      return;
    }

    await ctx.api.killThreadJob(job.thread_id, job.job_id);
    ctx.postMessage({
      type: "info",
      message: `Job ${job.job_id.slice(0, 8)} killed.`,
    });
  } catch (err) {
    ctx.postMessage({ type: "error", message: formatError("Job error", err) });
  }
}

// ── Command registry (dispatcher map) ──

const RESTORE_DEFAULT_LIST_LIMIT = 20;
const RESTORE_MAX_LIST_LIMIT = 100;
const RESTORE_MAX_INDEX = 1000;

function formatSnapshotTime(timestampSec: number): string {
  const d = new Date(timestampSec * 1000);
  if (isNaN(d.getTime())) return "unknown time";
  return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

/**
 * `/restore` — list snapshots or revert workspace files to the Nth-most-
 * recent snapshot, mirroring TUI's `/restore` (commands/groups/skills/
 * restore.rs): no arg lists 20 snapshots, `list [N]` lists more, `<N>`
 * restores. File mutation is gated on trust mode, same as the TUI.
 */
async function handleRestore(ctx: SlashCommandContext, args: string): Promise<void> {
  const trimmed = args.trim();
  const lower = trimmed.toLowerCase();

  try {
    await ctx.api.ensureReady();

    // Listing forms: no arg or "list [N]"
    if (!trimmed || lower.startsWith("list")) {
      let limit = RESTORE_DEFAULT_LIST_LIMIT;
      if (lower.startsWith("list")) {
        const extra = trimmed.slice(4).trim();
        if (extra) {
          const n = parseInt(extra, 10);
          if (isNaN(n) || n < 1) {
            ctx.postMessage({ type: "error", message: `Usage: /restore list [N]  (N must be >= 1; got '${extra}')` });
            return;
          }
          if (n > RESTORE_MAX_LIST_LIMIT) {
            ctx.postMessage({ type: "error", message: `Restore list limit must be <= ${RESTORE_MAX_LIST_LIMIT}; got ${n}.` });
            return;
          }
          limit = n;
        }
      }
      const snapshots = await ctx.api.listSnapshots({ limit });
      if (!snapshots.length) {
        ctx.postMessage({ type: "info", message: "No snapshots yet. Send a message to create the first pre-turn snapshot." });
        return;
      }
      const lines = snapshots.map((s, i) =>
        `  #${String(i + 1).padEnd(2)}  ${formatSnapshotTime(s.timestamp)}  ${s.id.slice(0, 8)}  ${s.label}`
      );
      ctx.postMessage({
        type: "info",
        message: `Recent snapshots (newest first; pass /restore <N> to revert; /restore list 50 shows more):\n${lines.join("\n")}`,
      });
      return;
    }

    // Restore form: /restore <N> (1-based, newest first)
    const n = parseInt(trimmed, 10);
    if (isNaN(n) || n < 1) {
      ctx.postMessage({ type: "error", message: `Usage: /restore <N> or /restore list [N]  (N is 1-based; got '${trimmed}')` });
      return;
    }
    if (n > RESTORE_MAX_INDEX) {
      ctx.postMessage({ type: "error", message: `Restore index must be <= ${RESTORE_MAX_INDEX}; got ${n}. Use /restore list [N] to inspect snapshots first.` });
      return;
    }

    const snapshots = await ctx.api.listSnapshots({ limit: Math.max(n, RESTORE_DEFAULT_LIST_LIMIT) });
    if (!snapshots.length) {
      ctx.postMessage({ type: "info", message: "No snapshots yet. Send a message to create the first pre-turn snapshot." });
      return;
    }
    if (n > snapshots.length) {
      ctx.postMessage({ type: "error", message: `Only ${snapshots.length} snapshot(s) available; asked for #${n}.` });
      return;
    }

    // Trust gate — mirrors TUI: refuse to mutate files outside trusted/full
    // access (TUI checks yolo || trust_mode; GUI's counterparts are
    // auto_approve || trust_mode on the current thread).
    const trusted = ctx.currentThread?.trust_mode || ctx.currentThread?.auto_approve;
    if (!trusted) {
      ctx.postMessage({
        type: "info",
        message: `Refusing to restore snapshot #${n} ('${snapshots[n - 1].label}') outside trusted mode.\nRun /trust on, then re-run /restore ${n}.`,
      });
      return;
    }

    const target = snapshots[n - 1];
    await ctx.api.restoreSnapshot(target.id);
    ctx.postMessage({
      type: "info",
      message: `Restored snapshot #${n} ('${target.label}', ${target.id.slice(0, 8)}). Workspace files have been reverted; conversation history is unchanged.`,
    });
  } catch (err) {
    ctx.postMessage({ type: "error", message: formatError("Restore failed", err) });
  }
}

/** `/queue` — park prompts as memos and run each when the user chooses.
 *
 *  TUI parity (`commands/groups/core/queue.rs`): numbered oldest-first like
 *  the TUI's `/queue list`, with `run`/`edit`/`drop`/`clear` addressing one
 *  entry by its 1-based number. The queue strip next to the composer is the
 *  same state in panel form; both stay in step because they call the same
 *  provider methods. */
async function handleQueue(ctx: SlashCommandContext, args: string): Promise<void> {
  const arg = args.trim();
  const sub = arg.split(/\s+/)[0]?.toLowerCase() ?? "";
  const rest = arg.slice(sub.length).trim();

  if (!arg || sub === "list" || sub === "ls" || sub === "show") {
    // Always the whole-workspace view. The strip beside the composer
    // already shows the current conversation's memos — repeating them here
    // adds nothing — so this is the one place that answers "what is
    // waiting, and where". Every bucket with memos gets a row:
    // conversations by their rail title, and the not-yet-sent draft bucket
    // by name. A click opens that conversation; the draft row opens a new
    // chat, where those memos wait.
    const byThread = ctx.queuedPromptsByThread();
    const holding = Object.entries(byThread).filter(([, list]) => list.length > 0);
    if (holding.length === 0) {
      ctx.postMessage({
        type: "info",
        message:
          "Queue empty. Park a prompt with the composer's queue button (or `/queue add <text>`) — it runs only when you choose, and it survives window reloads.",
      });
      return;
    }

    // Display titles, not raw ids: the title is what the Threads rail
    // shows, and it is what the user recognises. A stalled or ancient
    // engine must not hold the answer hostage — rows fall back to the
    // thread id.
    const titleById = new Map<string, string>();
    try {
      const records = await ctx.api.listThreads({ limit: 200, timeoutMs: 5000 });
      for (const rec of records) {
        if (rec?.id) titleById.set(rec.id, rec.title || rec.id);
      }
    } catch {
      // Titles are decoration; the ids degrade fine.
    }

    ctx.postMessage({
      type: "queueThreadList",
      header: t().queueThreadListHeader.replace("{n}", String(holding.length)),
      threads: holding.map(([key, list]) => ({
        // The webview routes a draft row to a new chat and a thread row to
        // loadThread; the id names which one.
        kind: key === DRAFT_QUEUE_KEY ? "draft" : "thread",
        id: key,
        title:
          key === DRAFT_QUEUE_KEY
            ? t().queueDraftTitle
            : titleById.get(key) || key,
        count: list.length,
        previews: list
          .slice(0, 3)
          .map((p: QueuedPrompt) => queuePreviewLine(p.text)),
        lastTs: list[list.length - 1].ts,
      })),
    });
    return;
  }

  if (sub === "add") {
    if (!rest) {
      ctx.postMessage({ type: "error", message: "Usage: /queue add <text>" });
      return;
    }
    ctx.handleQueuePrompt(rest);
    return;
  }

  if (sub === "clear") {
    ctx.handleClearQueuedPrompts();
    return;
  }

  const numbered = sub === "run" || sub === "edit" || sub === "drop" || sub === "remove" || sub === "rm";
  if (numbered) {
    // The numbered actions stay scoped to the view on screen — the same
    // queue the strip shows, numbered the same way — so a number always
    // means the same memo the panel row does.
    const currentKey = ctx.currentThread?.id ?? DRAFT_QUEUE_KEY;
    const prompts = ctx.queuedPromptsByThread()[currentKey] ?? [];
    const idx = parseInt(rest, 10);
    if (!Number.isInteger(idx) || idx < 1 || idx > prompts.length) {
      ctx.postMessage({
        type: "error",
        message: prompts.length === 0
          ? "Queue empty — nothing to address."
          : `Queue number out of range: 1..${prompts.length}. See /queue list.`,
      });
      return;
    }
    const id = prompts[idx - 1].id;
    if (sub === "run") {
      await ctx.handleRunQueuedPrompt(id);
    } else if (sub === "edit") {
      // Replace-the-composer semantics, same as the TUI's /queue edit: the
      // memo is loaded into the box and off the queue. (The panel's edit
      // button appends instead when the box already has text — that
      // guard lives where the box's content is visible.)
      ctx.handleEditQueuedPrompt(id);
    } else {
      ctx.handleDropQueuedPrompt(id);
    }
    return;
  }

  ctx.postMessage({
    type: "error",
    message: "Usage: /queue [list|add <text>|run <n>|edit <n>|drop <n>|clear]",
  });
}

const HANDLERS: Record<string, CommandHandler> = {
  "/mode": handleMode,
  "/auto": handleAuto,
  "/model": handleModel,
  "/models": handleModels,
  "/reasoning": handleReasoning,
  "/config": handleConfig,
  "/settings": handleSettings,
  "/interrupt": handleInterrupt,
  "/clear": handleClear,
  "/compact": handleCompact,
  "/exit": handleExit,
  "/rename": handleRename,
  "/save": handleSave,
  "/export": handleExport,
  "/context": handleContext,
  "/tokens": handleTokens,
  "/cost": handleCost,
  "/status": handleStatus,
  "/home": handleHome,
  "/workspace": handleWorkspace,
  "/task": handleTask,
  "/trust": handleTrust,
  "/init": handleInit,
  "/mcp": handleMcp,
  "/provider": handleProvider,
  "/links": handleLinks,
  "/feedback": handleFeedback,
  "/help": handleHelp,
  "/undo": handleUndo,
  "/retry": handleRetry,
  "/goal": handleGoal,
  "/skills": handleSkills,
  "/skill": handleSkill,
  "/attach": handleAttach,
  "/anchor": handleAnchor,
  "/sessions": handleSessions,
  "/load": handleLoad,
  "/change": handleChange,
  "/cache": handleCache,
  "/system": handleSystem,
  "/edit": handleEdit,
  "/diff": handleDiff,
  "/logout": handleLogout,
  "/note": handleNote,
  "/memory": handleMemory,
  "/restore": handleRestore,
  "/queue": handleQueue,
  "/new": handleNew,
  "/hooks": handleHooks,
  "/automation": handleAutomations,
  "/subagents": handleSubagents,
  "/jobs": handleShellJobs,
};

// ── Handler class ──

export class SlashCommandHandler {
  constructor(private ctx: SlashCommandContext) {}

  async handle(command: string, args: string): Promise<void> {
    const handler = HANDLERS[command];

    if (handler) {
      // Check availability from the slash-commands registry
      const availability = isCommandAvailableInGui(command);
      if (availability === "unavailable") {
        notAvailable(this.ctx);
        return;
      }
      await handler(this.ctx, args);
    } else {
      const known = getCommand(command);
      if (known) {
        // Known to the registry but no GUI handler → unavailable in GUI.
        // Surface the registry's helpText (which explains why) instead of
        // the misleading "Unknown command".
        this.ctx.postMessage({ type: "info", message: `${known.name}: ${known.helpText}` });
      } else {
        await this.handleEngineCommand(command, args);
      }
    }
  }

  /** Fall a locally-unknown command through to the engine's live command
   *  catalog (`GET /v1/commands`).
   *
   *  Three outcomes: a plugin (`extension`) command executes through
   *  `POST /v1/threads/{id}/commands` — the one command surface the engine
   *  exposes remotely — and its text comes back here; a builtin or user
   *  template command answers with its usage and where it runs, because the
   *  engine owns the spelling but only the terminal host executes those
   *  today; and a name the engine does not know either stays the classic
   *  unknown-command error. */
  private async handleEngineCommand(command: string, args: string): Promise<void> {
    const name = command.replace(/^\//, "").toLowerCase();
    let commands: EngineCommandEntry[];
    try {
      await this.ctx.api.ensureReady();
      commands = await this.ctx.api.listCommands(this.ctx.currentThread?.id);
    } catch (err) {
      this.ctx.postMessage({
        type: "error",
        message: `Unknown command: ${command}. Type /help for available commands.\n(Engine command catalog unavailable: ${getErrorMessage(err)})`,
      });
      return;
    }
    const entry = commands.find(
      (candidate) => candidate.name === name || candidate.aliases.includes(name)
    );
    if (!entry) {
      this.ctx.postMessage({
        type: "error",
        message: `Unknown command: ${command}. Type /help for available commands.`,
      });
      return;
    }
    if (entry.kind === "extension") {
      if (!this.ctx.currentThread) {
        this.ctx.postMessage({
          type: "error",
          message: `/${entry.name} is a plugin command and runs inside a conversation — open a thread first.`,
        });
        return;
      }
      if (!entry.registration_id) {
        this.ctx.postMessage({
          type: "error",
          message: `/${entry.name} needs to be re-resolved against this conversation; run it again.`,
        });
        return;
      }
      const workspace =
        this.ctx.currentThread.workspace ||
        vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ||
        "";
      try {
        const result = await this.ctx.api.runThreadCommand(this.ctx.currentThread.id, {
          name: entry.name,
          args,
          registrationId: entry.registration_id,
          expectedWorkspace: workspace,
        });
        this.ctx.postMessage({
          type: "info",
          message: result.text || `/${entry.name}: ${result.status}`,
        });
      } catch (err) {
        this.ctx.postMessage({ type: "error", message: formatError(`/${entry.name} failed`, err) });
      }
      return;
    }
    // builtin | user: the engine owns the spelling. Builtins execute against
    // the thread when the engine exposes the builtin route; a 404 from an
    // older engine (or a command with no conversation to run in) falls back
    // to describing where the command runs.
    if (entry.kind === "builtin") {
      const informative = () => {
        const lines: string[] = [`/${entry.name} — engine command (builtin)`];
        if (entry.usage) lines.push(`Usage: ${entry.usage}`);
        if (entry.summary) lines.push(entry.summary);
        lines.push(
          "This command runs in the CodeWhale terminal (TUI); this engine build has no remote builtin route for it yet."
        );
        this.ctx.postMessage({ type: "info", message: lines.join("\n") });
      };

      if (!this.ctx.currentThread) {
        informative();
        return;
      }
      try {
        const result = await this.ctx.api.runBuiltinCommand(
          this.ctx.currentThread.id,
          entry.name,
          args || undefined
        );
        this.ctx.postMessage({
          type: result.is_error ? "error" : "info",
          message: result.text || `/${entry.name}: ok`,
        });
        if (!result.text_only) {
          this.ctx.postMessage({
            type: "info",
            message: `/${entry.name} also asked the terminal host for an action this panel cannot perform.`,
          });
        }
      } catch (err) {
        if (/API error 404\b/.test(getErrorMessage(err))) {
          informative();
          return;
        }
        // A new-enough engine refused with a reason — surface that reason.
        this.ctx.postMessage({
          type: "error",
          message: formatError(`/${entry.name} failed`, err),
        });
      }
      return;
    }

    // user template commands: a newer engine expands `/name args` into the
    // command's own instructions on a turn sent over the Runtime API, with the
    // command's tool list narrowing what that turn may call. It says so per
    // entry — `runtime_expands` — because the route predates the expansion, so
    // an engine that lacks the field only expands templates in the terminal.
    // Sending `/name` to such an engine would put the literal slash-word in
    // front of the model, which is why the notice stays for those.
    if (entry.kind === "user" && entry.runtime_expands) {
      if (!this.ctx.currentThread) {
        this.ctx.postMessage({
          type: "error",
          message: `/${entry.name} expands into a message to the model — open a conversation first.`,
        });
        return;
      }
      // Sent exactly as typed: the engine parses the leading `/name` itself and
      // fills the template's arguments. The turn it starts names the command in
      // its receipt, so the transcript can show which one ran.
      await this.ctx.sendMessage(args ? `/${entry.name} ${args}` : `/${entry.name}`);
      return;
    }

    // user template commands expand in the terminal host.
    const lines: string[] = [`/${entry.name} — engine command (user)`];
    if (entry.usage) lines.push(`Usage: ${entry.usage}`);
    if (entry.summary) lines.push(entry.summary);
    lines.push(
      "User commands expand a stored template in the CodeWhale terminal (TUI)."
    );
    this.ctx.postMessage({ type: "info", message: lines.join("\n") });
  }
}

/** Expose the handler map for testing */
export { HANDLERS, type CommandHandler };

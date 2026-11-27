import { beforeEach, describe, expect, it, vi } from "vitest";
import { SlashCommandHandler, HANDLERS } from "./slash-command-handler";
import type { SlashCommandContext } from "./slash-command-handler";
import * as fs from "fs";

// ── Mock vscode ──

const vscodeState = vi.hoisted(() => {
  const configValues = new Map<string, unknown>([
    ["defaultMode", "agent"],
    ["defaultPermissionPosture", "ask"],
    ["defaultModel", "deepseek-v4-pro"],
    ["reasoningEffort", "auto"],
    ["autoApprove", false],
    ["costCurrency", "usd"],
    ["enginePath", "codewhale"],
  ]);

  return {
    configValues,
    updateMock: vi.fn(async (key: string, value: unknown) => {
      vscodeState.configValues.set(key, value);
    }),
    executeCommandMock: vi.fn(),
  };
});

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: vi.fn(() => ({
      get: (key: string, fallback?: unknown) =>
        vscodeState.configValues.has(key)
          ? vscodeState.configValues.get(key)
          : fallback,
      update: vscodeState.updateMock,
    })),
    workspaceFolders: [{ uri: { fsPath: "/workspace" } }],
  },
  commands: {
    executeCommand: vscodeState.executeCommandMock,
  },
  window: {
    showTextDocument: vi.fn(),
  },
  ConfigurationTarget: {
    Global: "global",
  },
  Uri: {
    file: (p: string) => ({ fsPath: p }),
  },
}));

// ── Mock fs, path, os, child_process ──

vi.mock("fs", () => ({
  existsSync: vi.fn(() => false),
  readFileSync: vi.fn(() => ""),
  writeFileSync: vi.fn(),
  appendFileSync: vi.fn(),
  mkdirSync: vi.fn(),
}));

vi.mock("path", () => ({
  join: vi.fn((...args: string[]) => args.join("/")),
}));

vi.mock("os", () => ({
  homedir: vi.fn(() => "/home/user"),
}));

vi.mock("child_process", () => ({
  exec: vi.fn(),
}));

// ── Mock i18n ──

vi.mock("../i18n", () => ({
  t: vi.fn(() => ({
    commandNotAvailableInGui: "This command is not available in GUI mode.",
    queueThreadListHeader: "Memos waiting in {n} other conversation(s) — click one to open it",
    queueDraftTitle: "New chat (draft)",
  })),
  currentLocale: vi.fn(() => "en"),
}));

// ── Mock cost-calculator ──

vi.mock("../utils/cost-calculator", () => ({
  resolveCostCurrency: vi.fn((configured: string | undefined, locale: string) => {
    if (configured === "usd" || configured === "cny") return configured;
    return locale.toLowerCase().startsWith("zh") ? "cny" : "usd";
  }),
  formatCostAmount: vi.fn((amount: number, currency: string) =>
    currency === "cny"
      ? (amount < 0.0001 ? "<¥0.0001" : amount < 0.01 ? `¥${amount.toFixed(4)}` : `¥${amount.toFixed(2)}`)
      : (amount < 0.0001 ? "<$0.0001" : amount < 0.01 ? `$${amount.toFixed(4)}` : `$${amount.toFixed(2)}`)
  ),
}));

// ── Mock slash-commands ──

const mockCommandRegistry = vi.hoisted(() => [
  { name: "/theme", desc: "Change theme", category: "unavailable", availability: "unavailable", helpText: "Not available: GUI uses VSCode's theme system." },
  { name: "/restore", desc: "Restore from snapshot", category: "session", availability: "full", helpText: "/restore [N|list [N]]" },
  { name: "/verbose", desc: "Toggle verbose mode", category: "unavailable", availability: "unavailable", helpText: "Not available: the GUI has no verbose output mode to toggle." },
  { name: "/profile", desc: "Switch profile", category: "unavailable", availability: "unavailable", helpText: "Not available: switching profiles must be passed to the engine at startup." },
  { name: "/translate", desc: "Toggle translation", category: "unavailable", availability: "unavailable", helpText: "Not available: translation mode is a TUI feature." },
]);

vi.mock("./slash-commands", () => ({
  isCommandAvailableInGui: vi.fn((name: string) => {
    // Default: most commands are available. /queue is full since the GUI
    // gained its own queue strip (TUI /queue parity).
    const unavailable = ["/theme", "/share", "/network", "/stash", "/statusline", "/relay", "/lsp", "/rlm", "/verbose", "/profile", "/translate"];
    if (unavailable.includes(name)) return "unavailable";
    return "full";
  }),
  getCommand: vi.fn((name: string) =>
    mockCommandRegistry.find((c) => c.name === name)
  ),
}));

// ── Helper: a thread goal record as the runtime returns it ──

function goalRecord(overrides: Record<string, unknown> = {}) {
  return {
    thread_id: "thread-1",
    goal_id: "goal-1",
    objective: "Ship refactor",
    status: "active",
    token_budget: null as number | null,
    tokens_used: 0,
    time_used_seconds: 0,
    continuation_count: 0,
    created_at: 0,
    updated_at: 0,
    ...overrides,
  };
}

// ── Helper: a Context Lens entry as the engine returns one ──

/** The Lens shape (`/v1/memory/lens`). Its `memory.id` is a UUID, unlike the
 *  flat listing's row number, and `status` is what makes a candidate visible
 *  here and nowhere else. */
function lensEntry(overrides: { id?: string; status?: string; revision?: number; title?: string } = {}) {
  const id = overrides.id ?? "ede5ced5-ff3c-4d74-86eb-eb3ea97279d8";
  const title = overrides.title ?? "alpha note";
  return {
    memory: {
      id,
      revision: overrides.revision ?? 1,
      status: overrides.status ?? "candidate",
      draft: {
        scope: { tenant: "local", user: "owner" },
        kind: "fact",
        title,
        body: title,
        key: null,
        tags: [],
        confidence: 0.5,
        importance: 0.5,
        evidence: [],
        repository_revision: null,
        dependencies: {},
        expires_at: null,
        valid_from: null,
        valid_until: null,
        parent_ids: [],
      },
      created_at: 0,
      updated_at: 0,
      content_hash: "hash",
    },
    freshness: "inactive",
    preferences: { revision: 0, pinned: false, suppressed: false },
    in_contexts: [],
  };
}

function lensSnapshot(
  entries: Array<ReturnType<typeof lensEntry>>,
  overrides: Record<string, unknown> = {}
) {
  return {
    schema: "codewhale.memory.lens/v1",
    entries,
    next_after: null as string | null,
    contexts: [],
    as_of: 0,
    can_review: true,
    can_forget: true,
    can_dispatch: true,
    ...overrides,
  };
}

// ── Helper: create context ──

function createContext(overrides: Partial<SlashCommandContext> = {}): SlashCommandContext {
  return {
    api: {
      updateThread: vi.fn(async () => undefined),
      ensureReady: vi.fn(async () => undefined),
      listSessions: vi.fn(async () => ({ sessions: [] })),
      getThreadDetail: vi.fn(async () => ({
        thread: { id: "thread-1", system_prompt: "You are helpful." },
        turns: [],
        items: [],
      })),
      getRuntimeInfo: vi.fn(async () => ({
        bind_host: "127.0.0.1",
        port: 54321,
        auth_required: false,
        version: "0.6.0",
      })),
      getWorkspaceStatus: vi.fn(async () => ({
        workspace: "/workspace",
        git_repo: true,
        branch: "main",
        staged: 1,
        unstaged: 2,
        untracked: 3,
        ahead: 0,
        behind: 0,
      })),
      listTasks: vi.fn(async () => ({
        tasks: [],
        counts: { queued: 0, running: 0, completed: 0, failed: 0, canceled: 0 },
      })),
      createTask: vi.fn(async () => ({
        id: "task-abc123456789",
        status: "queued",
      })),
      getTask: vi.fn(async () => ({
        id: "task-1",
        status: "completed",
        prompt: "test",
      })),
      cancelTask: vi.fn(async () => undefined),
      getUsage: vi.fn(async () => ({
        since: "2025-01-01",
        until: "2025-12-31",
        group_by: "day",
        totals: {
          input_tokens: 10000,
          output_tokens: 5000,
          cached_tokens: 8000,
          reasoning_tokens: 1000,
          cost_usd: 1.5,
          turns: 20,
        },
        buckets: [],
      })),
      listAutomations: vi.fn(async () => []),
      getAutomation: vi.fn(async () => ({
        id: "auto-1",
        name: "Test Automation",
        status: "active",
        rrule: "FREQ=DAILY",
        next_run_at: null,
        last_run_at: null,
        prompt: "Test prompt",
        cwds: [],
      })),
      runAutomation: vi.fn(async () => ({
        id: "auto-1",
        name: "Test Automation",
        status: "active",
      })),
      pauseAutomation: vi.fn(async () => ({
        id: "auto-1",
        name: "Test Automation",
        status: "paused",
      })),
      resumeAutomation: vi.fn(async () => ({
        id: "auto-1",
        name: "Test Automation",
        status: "active",
        next_run_at: null,
      })),
      listAutomationRuns: vi.fn(async () => []),
      listMemory: vi.fn(async () => ({ entries: [], total: 0 })),
      getMemoryEntry: vi.fn(async () => ({
        entry: { id: 1, scope: "global", workspace_id: null, summary: "alpha note", stale: false, line_start: 1, line_end: 1, status: "active" },
      })),
      createMemoryEntry: vi.fn(async () => ({
        entry: { id: 3, scope: "global", workspace_id: null, summary: "new note", stale: false, line_start: 3, line_end: 3, status: "active" },
      })),
      clearMemory: vi.fn(async () => ({ cleared: true })),
      getMemoryLens: vi.fn(async () => ({
        schema: "codewhale.memory.lens/v1",
        entries: [],
        next_after: null,
        contexts: [],
        as_of: 0,
        can_review: true,
        can_forget: true,
        can_dispatch: true,
      })),
      memoryLensAction: vi.fn(async () => ({
        ok: true,
        refresh_required: true,
        already_sent_context_cannot_be_retracted: true,
      })),
      listCommands: vi.fn(async () => []),
      listHooks: vi.fn(async () => ({
        workspace: "/workspace",
        enabled: true,
        hooks: [],
        problems: [],
      })),
      listJobs: vi.fn(async () => ({ jobs: [] })),
      killThreadJob: vi.fn(async () => undefined),
      listAgentRuns: vi.fn(async () => ({ runs: [] })),
      runBuiltinCommand: vi.fn(async () => ({
        name: "system",
        text: "engine answered",
        is_error: false,
        text_only: true,
      })),
      runThreadCommand: vi.fn(async () => ({
        operation_key: "gui-op-1",
        name: "demo-plugin-cmd",
        origin: "plugin",
        status: "completed",
        text: "plugin command output",
        extension: {},
        idempotent_replay: false,
      })),
      listSkills: vi.fn(async () => ({
        directory: "/home/user/.codewhale/skills",
        directories: ["/home/user/.codewhale/skills"],
        warnings: [],
        skills: [],
      })),
      setSkillEnabled: vi.fn(async (name: string, enabled: boolean) => ({ name, enabled })),
      getSkillDetail: vi.fn(async (name: string) => ({
        name,
        description: "A test skill",
        path: `/home/user/.codewhale/skills/${name}/SKILL.md`,
        enabled: true,
        is_bundled: false,
        source: "native",
        invocation: "model+user",
        aliases: [],
        body: "Do the thing.",
      })),
      installSkill: vi.fn(async (source: string, scope?: string) => ({
        name: source,
        outcome: "installed",
        scope: scope || "global",
        safe_target_path: "/home/user/.codewhale/skills/x",
      })),
      updateSkill: vi.fn(async (name: string, opts?: { scope?: string }) => ({
        name,
        outcome: "updated",
        scope: opts?.scope || "global",
        safe_target_path: "/home/user/.codewhale/skills/x",
      })),
      uninstallSkill: vi.fn(async (name: string, opts?: { scope?: string }) => ({
        name,
        outcome: "removed",
        scope: opts?.scope || "global",
        safe_target_path: "/home/user/.codewhale/skills/x",
      })),
      trustSkill: vi.fn(async (name: string, opts?: { scope?: string }) => ({
        name,
        outcome: "trusted",
        scope: opts?.scope || "global",
        safe_target_path: "/home/user/.codewhale/skills/x",
        trust_note: "advisory",
      })),
      auditSkill: vi.fn(async (name: string) => ({
        ambiguous: false,
        skills: [
          {
            name,
            safe_display_path: "/home/user/.codewhale/skills/x",
            source_kind: "codewhale_managed",
            scope: "global",
            digest: { state: "known", value: "sha256:abc" },
            trust: "untrusted",
            integrity: "ok",
            available_actions: ["trust"],
            warnings: [],
          },
        ],
      })),
      listSnapshots: vi.fn(async () => []),
      restoreSnapshot: vi.fn(async () => ({ restored: "snap" })),
      getThreadGoal: vi.fn(async () => null),
      upsertThreadGoal: vi.fn(async (_threadId: string, objective: string, tokenBudget?: number) =>
        goalRecord({ objective, token_budget: tokenBudget ?? null })),
      deleteThreadGoal: vi.fn(async () => undefined),
      completeThreadGoal: vi.fn(async () => goalRecord({ status: "complete" })),
      blockThreadGoal: vi.fn(async () => goalRecord({ status: "blocked" })),
    } as any,
    engine: {
      isRunning: true,
      port: 54321,
    } as any,
    currentThread: null,
    messages: [],
    sessionCostUsd: 0.05,
    sessionCostCny: 0.36,
    lastCacheHitTokens: 5000,
    lastCacheMissTokens: 1000,
    lastInputTokens: 6000,
    lastOutputTokens: 2000,
    totalInputTokens: 12000,
    totalOutputTokens: 4000,
    postMessage: vi.fn(),
    postScopedDefaults: vi.fn(),
    getCurrentModel: vi.fn(() => "deepseek-v4-pro"),
    rememberModelForRoute: vi.fn(async () => undefined),
    modelFitsViewRoute: vi.fn(() => ({ ok: true, route: "deepseek" })),
    confirmModelSwitch: vi.fn(async () => true),
    routeForNewConversation: vi.fn(() => ({ model: "deepseek-v4-pro" })),
    getProvidersCache: vi.fn(() => null),
    getCurrentProvider: vi.fn(() => null),
    getCurrentProviderId: vi.fn(() => null),
    getCurrentSessionId: vi.fn(() => null),
    setCurrentSessionId: vi.fn(),
    saveCurrentSession: vi.fn(async () => ({ session_id: "session-test" })),
    refreshSessionList: vi.fn(),
    refreshTaskList: vi.fn(async () => undefined),
    refreshWorkPanel: vi.fn(),
    refreshGoal: vi.fn(async () => undefined),
    loadSessionMessages: vi.fn(async () => undefined),
    handleInterrupt: vi.fn(async () => undefined),
    handleCompact: vi.fn(async () => undefined),
    handleUndoLastTurn: vi.fn(async () => undefined),
    handleRetryLastTurn: vi.fn(async () => undefined),
    handleAttachFile: vi.fn(async () => undefined),
    startNewThread: vi.fn(async () => undefined),
    sendMessage: vi.fn(async () => undefined),
    queuedPromptsByThread: vi.fn(() => ({})),
    handleQueuePrompt: vi.fn(),
    handleRunQueuedPrompt: vi.fn(async () => undefined),
    handleEditQueuedPrompt: vi.fn(),
    handleDropQueuedPrompt: vi.fn(),
    handleClearQueuedPrompts: vi.fn(),
    installSkill: vi.fn(async () => undefined),
    mutateSkill: vi.fn(async () => undefined),
    auditSkill: vi.fn(async () => undefined),
    setSkillEnabled: vi.fn(async () => undefined),
    activateSkill: vi.fn(async () => undefined),
    clearArmedSkill: vi.fn(),
    refreshSkillList: vi.fn(async () => undefined),
    refreshMemoryPanel: vi.fn(async () => undefined),
    ...overrides,
  };
}

// ══════════════════════════════════════════════════════════════
// Tests
// ══════════════════════════════════════════════════════════════

describe("SlashCommandHandler - Dispatcher Pattern", () => {
  beforeEach(() => {
    vscodeState.configValues.clear();
    vscodeState.configValues.set("defaultMode", "agent");
    vscodeState.configValues.set("defaultModel", "deepseek-v4-pro");
    vscodeState.configValues.set("reasoningEffort", "auto");
    vscodeState.configValues.set("autoApprove", false);
    vscodeState.configValues.set("costCurrency", "usd");
    vscodeState.configValues.set("enginePath", "codewhale");
    vscodeState.updateMock.mockClear();
    vscodeState.executeCommandMock.mockClear();
  });

  // ── Dispatcher routing ──

  describe("Command routing", () => {
    it("routes unknown command to error message", async () => {
      const ctx = createContext();
      const handler = new SlashCommandHandler(ctx);
      await handler.handle("/nonexistent", "");
      expect(ctx.postMessage).toHaveBeenCalledWith({
        type: "error",
        message: "Unknown command: /nonexistent. Type /help for available commands.",
      });
    });

    it("blocks unavailable commands that are in HANDLERS map", async () => {
      // /share is unavailable per slash-commands registry but let's test the
      // availability guard by temporarily adding a handler.
      // Since no HANDLERS entry is currently unavailable, we test the guard
      // by mocking isCommandAvailableInGui to return "unavailable" for /clear.
      const { isCommandAvailableInGui } = await import("./slash-commands");
      vi.mocked(isCommandAvailableInGui).mockReturnValueOnce("unavailable");

      const ctx = createContext();
      const handler = new SlashCommandHandler(ctx);
      await handler.handle("/clear", "");
      expect(ctx.postMessage).toHaveBeenCalledWith({
        type: "info",
        message: "This command is not available in GUI mode.",
      });
    });

    it("routes known-but-unavailable (not-in-HANDLERS) commands to their helpText", async () => {
      const ctx = createContext();
      const handler = new SlashCommandHandler(ctx);
      await handler.handle("/theme", "");
      expect(ctx.postMessage).toHaveBeenCalledWith({
        type: "info",
        message: "/theme: Not available: GUI uses VSCode's theme system.",
      });
    });

    it("HANDLERS map covers all expected commands", () => {
      const expectedCommands = [
        "/mode", "/model", "/models", "/reasoning", "/config", "/settings",
        "/interrupt", "/clear", "/compact", "/exit", "/rename", "/save",
        "/export", "/context", "/tokens", "/cost", "/status", "/home",
        "/workspace", "/task", "/trust", "/undo", "/retry",
        "/attach", "/goal", "/skills", "/skill", "/mcp", "/provider",
        "/links", "/feedback", "/anchor", "/sessions", "/load", "/change",
        "/cache", "/system", "/edit", "/diff",
        "/jobs", "/logout", "/note", "/memory",
      ];
      for (const cmd of expectedCommands) {
        expect(HANDLERS[cmd], `Missing handler for ${cmd}`).toBeDefined();
      }
    });

    it("every handler is registered as available in the real registry", async () => {
      // The dispatcher consults the static registry before running a handler:
      // a handler whose command is missing there is silently answered with
      // "not available in GUI". This suite mocks the registry, so read the
      // shipped one to catch a handler that was added without its row.
      const real = await vi.importActual<typeof import("./slash-commands")>(
        "./slash-commands"
      );
      const missing = Object.keys(HANDLERS).filter(
        (name) => real.isCommandAvailableInGui(name) === "unavailable"
      );
      expect(missing).toEqual([]);
    });

    it("every handler in HANDLERS is a function", () => {
      for (const [cmd, fn] of Object.entries(HANDLERS)) {
        expect(typeof fn, `Handler for ${cmd} should be a function`).toBe("function");
      }
    });
  });

  // ── /mode ──

  describe("/mode", () => {
    it("applies Act and patches only the mode so the runtime keeps the posture", async () => {
      const currentThread = {
        id: "thread-1",
        mode: "plan",
        model: "deepseek-v4-pro",
        trust_mode: false,
        auto_approve: false,
      } as any;
      const updateThread = vi.fn(async () => ({
        ...currentThread,
        mode: "agent",
      }));
      const postMessage = vi.fn();
      const ctx = createContext({
        api: { ...createContext().api, updateThread } as any,
        currentThread,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/mode", "agent");

      // Thread-scoped: the startup default for new threads has its own control
      // (the dropdown's second group), so a thread's mode command must not move it.
      expect(vscodeState.updateMock).not.toHaveBeenCalled();
      // Mode-only patch: sending auto_approve would let the runtime re-derive
      // (and possibly downgrade) the thread's permission posture.
      expect(updateThread).toHaveBeenCalledWith("thread-1", { mode: "agent" });
      expect(postMessage).toHaveBeenCalledWith({
        type: "settingsUpdated",
        mode: "agent",
        posture: "ask",
        model: "deepseek-v4-pro",
        reasoningEffort: "auto",
      });
      expect(currentThread.mode).toBe("agent");
    });

    it("keeps the local thread mode in sync even when updateThread returns no body", async () => {
      const currentThread = {
        id: "thread-1",
        mode: "plan",
        model: "deepseek-v4-pro",
        trust_mode: false,
        auto_approve: false,
      } as any;
      const updateThread = vi.fn(async () => undefined);
      const postMessage = vi.fn();
      const ctx = createContext({
        api: { ...createContext().api, updateThread } as any,
        currentThread,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/mode", "agent");

      expect(updateThread).toHaveBeenCalledWith("thread-1", { mode: "agent" });
      expect(currentThread.mode).toBe("agent");
      expect(postMessage).toHaveBeenCalledWith({
        type: "settingsUpdated",
        mode: "agent",
        posture: "ask",
        model: "deepseek-v4-pro",
        reasoningEffort: "auto",
      });
    });

    it("switches to plan mode", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/mode", "plan");

      expect(vscodeState.updateMock).toHaveBeenCalledWith("defaultMode", "plan", "global");
      // The value the "New threads" group is marked against just moved, so it
      // has to be re-announced — the chips alone would leave the group ticking
      // the old mode.
      expect(ctx.postScopedDefaults).toHaveBeenCalled();
    });

    it("maps numeric shortcuts to Act / Plan / Operate", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });

      const handler = new SlashCommandHandler(ctx);
      await handler.handle("/mode", "3");

      expect(vscodeState.updateMock).toHaveBeenCalledWith("defaultMode", "operate", "global");
    });

    it("treats yolo as the Act + Full Access compatibility alias", async () => {
      const currentThread = {
        id: "thread-1",
        mode: "plan",
        model: "deepseek-v4-pro",
        trust_mode: false,
        auto_approve: false,
      } as any;
      const updateThread = vi.fn(async () => ({
        ...currentThread,
        mode: "agent",
        permission_posture: "full_access",
      }));
      const postMessage = vi.fn();
      const ctx = createContext({
        api: { ...createContext().api, updateThread } as any,
        currentThread,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/mode", "yolo");

      // Thread-scoped, legacy alias included: both halves of "Act + Full Access"
      // land on the thread, and neither touches the startup defaults.
      expect(vscodeState.updateMock).not.toHaveBeenCalled();
      expect(updateThread).toHaveBeenCalledWith("thread-1", {
        mode: "agent",
        permission_posture: "full_access",
      });
      expect(currentThread.permission_posture).toBe("full_access");
      // Nothing in the startup-default scope moved, so nothing re-marks it.
      expect(ctx.postScopedDefaults).not.toHaveBeenCalled();
    });

    it("shows current mode when no valid arg given", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/mode", "");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info" })
      );
      const infoMsg = postMessage.mock.calls.find(
        (c: any) => c[0].type === "info" && c[0].message.includes("Current mode")
      );
      expect(infoMsg).toBeDefined();
    });
  });

  // ── /auto ──

  describe("/auto", () => {
    it("switches the permission posture to Auto-Review without touching the mode", async () => {
      const currentThread = {
        id: "thread-1",
        mode: "plan",
        model: "deepseek-v4-pro",
        auto_approve: false,
      } as any;
      const updateThread = vi.fn(async () => ({
        ...currentThread,
        permission_posture: "auto_review",
      }));
      const postMessage = vi.fn();
      const ctx = createContext({
        api: { ...createContext().api, updateThread } as any,
        currentThread,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/auto", "");

      // Thread-scoped: the startup posture for new threads is set from the
      // dropdown's second group, never as a side effect of a thread's posture.
      expect(vscodeState.updateMock).not.toHaveBeenCalled();
      // Posture-only patch: the mode (and therefore the thread's mode) is untouched.
      expect(updateThread).toHaveBeenCalledWith("thread-1", {
        permission_posture: "auto_review",
      });
      expect(vscodeState.updateMock).not.toHaveBeenCalledWith(
        "defaultMode",
        expect.anything(),
        expect.anything()
      );
      expect(currentThread.mode).toBe("plan");
      expect(postMessage).toHaveBeenCalledWith({
        type: "settingsUpdated",
        mode: "plan",
        posture: "auto_review",
        model: "deepseek-v4-pro",
        reasoningEffort: "auto",
      });
      expect(ctx.postScopedDefaults).not.toHaveBeenCalled();
    });

    it("moves the startup posture when there is no thread, and re-marks the group that shows it", async () => {
      const postMessage = vi.fn();
      const postScopedDefaults = vi.fn();
      const ctx = createContext({ postMessage, postScopedDefaults });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/auto", "");

      // No thread to scope it to, so the written default is the whole effect —
      // and the "New threads" group has to hear about it.
      expect(vscodeState.updateMock).toHaveBeenCalledWith(
        "defaultPermissionPosture",
        "auto_review",
        "global"
      );
      expect(postScopedDefaults).toHaveBeenCalled();
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "settingsUpdated", posture: "auto_review" })
      );
    });

    it("rejects arguments with a usage hint", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/auto", "on");

      expect(vscodeState.updateMock).not.toHaveBeenCalled();
      expect(postMessage).toHaveBeenCalledWith({ type: "info", message: "Usage: /auto" });
    });
  });

  // ── /model ──

  describe("/task", () => {
    it("creates the task on the route a new conversation would use, pair included", async () => {
      // The task's own thread is a new conversation. Taking its model from the
      // view and its provider from the picker (which this did) can send one
      // route's model under another route's provider — the pair a provider
      // answers `400 模型不存在` for.
      const createTask = vi.fn(async () => ({ id: "task-1", status: "pending" }));
      const postMessage = vi.fn();
      const ctx = createContext({
        api: { ...createContext().api, createTask, ensureReady: vi.fn(async () => undefined) } as any,
        postMessage,
        routeForNewConversation: vi.fn(() => ({
          model: "glm-5.3",
          model_provider: "custom",
          model_provider_id: "bigmodel-cn",
        })),
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/task", "add check the build");

      expect(createTask).toHaveBeenCalledWith(expect.objectContaining({
        prompt: "check the build",
        model: "glm-5.3",
        model_provider: "custom",
        model_provider_id: "bigmodel-cn",
      }));
    });
  });

  describe("/model", () => {
    it("switches model, updates the active thread, and posts settings update", async () => {
      const currentThread = {
        id: "thread-1",
        mode: "agent",
        model: "deepseek-v4-pro",
      } as any;
      const updateThread = vi.fn(async () => ({
        ...currentThread,
        model: "deepseek-v4-flash",
      }));
      const postMessage = vi.fn();
      const ctx = createContext({
        api: { ...createContext().api, updateThread } as any,
        currentThread,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/model", "deepseek-v4-flash");

      // Remembered for the active route, not written to the shared global
      // `defaultModel` that every provider reads from.
      expect(ctx.rememberModelForRoute).toHaveBeenCalledWith("deepseek-v4-flash");
      expect(vscodeState.updateMock).not.toHaveBeenCalledWith(
        "defaultModel", expect.anything(), expect.anything()
      );
      expect(updateThread).toHaveBeenCalledWith("thread-1", { model: "deepseek-v4-flash" });
      expect(postMessage).toHaveBeenCalledWith({
        type: "settingsUpdated",
        mode: "agent",
        posture: "ask",
        model: "deepseek-v4-flash",
        reasoningEffort: "auto",
      });
      expect(currentThread.model).toBe("deepseek-v4-flash");
    });

    it("refuses a model that belongs to another route, without touching the thread or the memory", async () => {
      const currentThread = { id: "thread-1", mode: "agent", model: "glm-5.3" } as any;
      const updateThread = vi.fn(async () => currentThread);
      const postMessage = vi.fn();
      const rememberModelForRoute = vi.fn(async () => undefined);
      const ctx = createContext({
        api: { ...createContext().api, updateThread } as any,
        currentThread,
        postMessage,
        rememberModelForRoute,
        modelFitsViewRoute: vi.fn(() => ({
          ok: false,
          route: "bigmodel-cn",
          foreign: "deepseek",
        })),
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/model", "deepseek-flash");

      expect(postMessage).toHaveBeenCalledWith({
        type: "error",
        message: expect.stringContaining("belongs to deepseek"),
      });
      expect(updateThread).not.toHaveBeenCalled();
      expect(rememberModelForRoute).not.toHaveBeenCalled();
      expect(currentThread.model).toBe("glm-5.3");
    });

    it("shows current model when no arg given", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/model", "");

      const infoMsg = postMessage.mock.calls.find(
        (c: any) => c[0].type === "info" && c[0].message.includes("Current model")
      );
      expect(infoMsg).toBeDefined();
    });

    it("asks before switching the open conversation's model, and writes nothing on a no", async () => {
      // A provider caches each model's prefix separately, so a mid-conversation
      // model switch spends the same thing a route move does: the next message
      // is re-sent whole. A no leaves the conversation and the route's
      // remembered model exactly as they were.
      const currentThread = {
        id: "thread-1",
        mode: "agent",
        model: "deepseek-v4-pro",
      } as any;
      const updateThread = vi.fn(async () => ({
        ...currentThread,
        model: "deepseek-v4-flash",
      }));
      const confirmModelSwitch = vi.fn(async () => false);
      const postMessage = vi.fn();
      const ctx = createContext({
        api: { ...createContext().api, updateThread } as any,
        currentThread,
        confirmModelSwitch,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/model", "deepseek-v4-flash");

      expect(confirmModelSwitch).toHaveBeenCalledWith("deepseek-v4-pro", "deepseek-v4-flash");
      expect(updateThread).not.toHaveBeenCalled();
      expect(ctx.rememberModelForRoute).not.toHaveBeenCalled();
      expect(currentThread.model).toBe("deepseek-v4-pro");
    });

    it("does not ask when the conversation already runs on that model", async () => {
      const currentThread = {
        id: "thread-1",
        mode: "agent",
        model: "deepseek-v4-pro",
      } as any;
      const ctx = createContext({ currentThread, confirmModelSwitch: vi.fn(async () => true) });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/model", "deepseek-v4-pro");

      // Nothing to spend: it is the model the conversation is on.
      expect(ctx.confirmModelSwitch).not.toHaveBeenCalled();
    });

    it("does not ask with no conversation open, where there is no cache to lose", async () => {
      const ctx = createContext({
        currentThread: null,
        confirmModelSwitch: vi.fn(async () => true),
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/model", "deepseek-v4-flash");

      expect(ctx.confirmModelSwitch).not.toHaveBeenCalled();
      expect(ctx.rememberModelForRoute).toHaveBeenCalledWith("deepseek-v4-flash");
    });
  });

  // ── /models ──

  describe("/models", () => {
    it("lists available models", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/models", "");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info" })
      );
      const msg = postMessage.mock.calls[0][0].message;
      expect(msg).toContain("deepseek-v4-pro");
      expect(msg).toContain("deepseek-v4-flash");
    });
  });

  // ── /reasoning ──

  describe("/reasoning", () => {
    it("sets reasoning effort", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/reasoning", "high");

      expect(vscodeState.updateMock).toHaveBeenCalledWith("reasoningEffort", "high", "global");
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "settingsUpdated", reasoningEffort: "high" })
      );
    });

    it("shows current effort when invalid arg given", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/reasoning", "");

      const infoMsg = postMessage.mock.calls.find(
        (c: any) => c[0].type === "info" && c[0].message.includes("Current reasoning")
      );
      expect(infoMsg).toBeDefined();
    });
  });

  // ── /config ──

  describe("/config", () => {
    it("opens config panel", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/config", "");

      expect(postMessage).toHaveBeenCalledWith({ type: "openConfigPanel" });
    });
  });

  // ── /settings ──

  describe("/settings", () => {
    it("shows current settings", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/settings", "");

      const msg = postMessage.mock.calls[0][0].message;
      expect(msg).toContain("Mode:");
      expect(msg).toContain("Model:");
    });
  });

  // ── /clear ──

  describe("/clear", () => {
    it("posts clearChat message", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/clear", "");

      expect(postMessage).toHaveBeenCalledWith({ type: "clearChat" });
    });
  });

  // ── /compact ──

  describe("/compact", () => {
    it("delegates to handleCompact", async () => {
      const ctx = createContext();
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/compact", "");

      expect(ctx.handleCompact).toHaveBeenCalledOnce();
    });
  });

  // ── /interrupt ──

  describe("/interrupt", () => {
    it("delegates to handleInterrupt", async () => {
      const ctx = createContext();
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/interrupt", "");

      expect(ctx.handleInterrupt).toHaveBeenCalledOnce();
    });
  });

  // ── /exit ──

  describe("/exit", () => {
    it("closes sidebar", async () => {
      const ctx = createContext();
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/exit", "");

      expect(vscodeState.executeCommandMock).toHaveBeenCalledWith(
        "workbench.action.closeSidebar"
      );
    });
  });

  // ── /undo ──

  describe("/undo", () => {
    it("delegates to handleUndoLastTurn", async () => {
      const ctx = createContext();
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/undo", "");

      expect(ctx.handleUndoLastTurn).toHaveBeenCalledOnce();
    });
  });

  // ── /retry ──

  describe("/retry", () => {
    it("delegates to handleRetryLastTurn", async () => {
      const ctx = createContext();
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/retry", "");

      expect(ctx.handleRetryLastTurn).toHaveBeenCalledOnce();
    });
  });

  // ── /attach ──

  describe("/attach", () => {
    it("delegates to handleAttachFile", async () => {
      const ctx = createContext();
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/attach", "");

      expect(ctx.handleAttachFile).toHaveBeenCalledOnce();
    });
  });

  // ── /queue ──

  describe("/queue", () => {
    const twoMemos = () => [
      { id: "q-1", text: "first memo", ts: 1 },
      { id: "q-2", text: "second memo", ts: 2 },
    ];

    it("list is always the whole-workspace view, draft bucket included", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        queuedPromptsByThread: () => ({
          ":draft": [
            { id: "q-d1", text: "parked before any send", ts: 1 },
          ],
          "thr_1": [
            { id: "q-t1", text: "first memo", ts: 2 },
            { id: "q-t2", text: "second memo", ts: 3 },
          ],
        }),
        api: {
          ...createContext().api,
          listThreads: vi.fn(async () => [{ id: "thr_1", title: "作业队列调研" }]),
        } as any,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/queue", "list");

      const card = postMessage.mock.calls.map((c) => c[0]).find((m) => m.type === "queueThreadList");
      expect(card).toBeDefined();
      expect(card.threads).toHaveLength(2);
      // The draft bucket is its own row: those memos belong to the chat the
      // next send will create, and the row opens it.
      const draftRow = card.threads.find((t: any) => t.kind === "draft");
      expect(draftRow.title).toBe("New chat (draft)");
      expect(draftRow.count).toBe(1);
      const threadRow = card.threads.find((t: any) => t.kind === "thread");
      expect(threadRow.title).toBe("作业队列调研");
      expect(threadRow.count).toBe(2);
    });

    it("empty queue says so instead of printing a header", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ queuedPromptsByThread: () => ({}), postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/queue", "");

      const info = postMessage.mock.calls.map((c) => c[0]).find((m) => m.type === "info");
      expect(info.message).toContain("Queue empty");
    });

    it("add parks the rest of the line as the memo text", async () => {
      const ctx = createContext();
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/queue", "add run the migration check");

      expect(ctx.handleQueuePrompt).toHaveBeenCalledWith("run the migration check");
    });

    it("run/edit/drop address the 1-based number of the view on screen", async () => {
      const ctx = createContext({
        currentThread: { id: "thr_1" } as any,
        queuedPromptsByThread: () => ({
          "thr_1": twoMemos(),
          "thr_other": [{ id: "q-x", text: "not mine", ts: 9 }],
        }),
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/queue", "run 2");
      expect(ctx.handleRunQueuedPrompt).toHaveBeenCalledWith("q-2");

      await handler.handle("/queue", "edit 1");
      expect(ctx.handleEditQueuedPrompt).toHaveBeenCalledWith("q-1");

      await handler.handle("/queue", "drop 2");
      expect(ctx.handleDropQueuedPrompt).toHaveBeenCalledWith("q-2");
    });

    it("clear delegates", async () => {
      const ctx = createContext();
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/queue", "clear");

      expect(ctx.handleClearQueuedPrompts).toHaveBeenCalledOnce();
    });

    it("a number out of range is an error, not a silent no-op", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        currentThread: { id: "thr_1" } as any,
        queuedPromptsByThread: () => ({ "thr_1": twoMemos() }),
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/queue", "run 3");

      expect(ctx.handleRunQueuedPrompt).not.toHaveBeenCalled();
      const err = postMessage.mock.calls.map((c) => c[0]).find((m) => m.type === "error");
      expect(err.message).toContain("1..2");
    });

    it("a fresh window with memos in other threads gets a clickable card, not a dead-end", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        queuedPromptsByThread: () => ({
          ":draft": [],
          "thr_1a165a06ddc74f86": [
            { id: "q-a", text: "first in old thread", ts: 1 },
            { id: "q-b", text: "second in old thread", ts: 2 },
          ],
        }),
        api: {
          ...createContext().api,
          // Rows show the rail's titles, not raw ids — that is what the
          // user recognises; a stalled engine degrades to ids.
          listThreads: vi.fn(async () => [
            { id: "thr_1a165a06ddc74f86", title: "作业队列调研" },
          ]),
        } as any,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/queue", "list");

      const card = postMessage.mock.calls.map((c) => c[0]).find((m) => m.type === "queueThreadList");
      expect(card).toBeDefined();
      expect(card.threads).toHaveLength(1);
      expect(card.threads[0].title).toBe("作业队列调研");
      expect(card.threads[0].count).toBe(2);
      expect(card.threads[0].previews[0]).toContain("first in old thread");
      // The webview opens the thread with the same message the rail sends.
      expect(card.threads[0].id).toBe("thr_1a165a06ddc74f86");
    });

    it("a thread the listing never answered still shows, by id", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        queuedPromptsByThread: () => ({
          "thr_9999": [{ id: "q-x", text: "orphaned thread memo", ts: 1 }],
        }),
        api: { ...createContext().api, listThreads: vi.fn(async () => []) } as any,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/queue", "list");

      const card = postMessage.mock.calls.map((c) => c[0]).find((m) => m.type === "queueThreadList");
      expect(card.threads[0].title).toBe("thr_9999");
    });

    it("a really-empty workspace still says queue empty", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        queuedPromptsByThread: () => ({}),
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/queue", "list");

      const info = postMessage.mock.calls.map((c) => c[0]).find((m) => m.type === "info");
      expect(info.message).toContain("Queue empty");
    });

    it("the card's rows carry the memo count", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        queuedPromptsByThread: () => ({
          "thr_1": [
            { id: "q-1", text: "memo with files", ts: 1, attachments: [{ path: "/tmp/a.txt", name: "a.txt", kind: "file" }] },
            { id: "q-2", text: "plain memo", ts: 2 },
          ],
        }),
        api: { ...createContext().api, listThreads: vi.fn(async () => []) } as any,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/queue", "list");

      const card = postMessage.mock.calls.map((c) => c[0]).find((m) => m.type === "queueThreadList");
      expect(card.threads[0].count).toBe(2);
      expect(card.threads[0].previews).toContain("plain memo");
    });

    it("an unknown subcommand prints the usage", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/queue", "explode");

      const err = postMessage.mock.calls.map((c) => c[0]).find((m) => m.type === "error");
      expect(err.message).toContain("Usage: /queue");
    });
  });

  // ── /rename ──

  describe("/rename", () => {
    it("renames thread with title", async () => {
      const updateThread = vi.fn(async () => undefined);
      const postMessage = vi.fn();
      const ctx = createContext({
        api: { ...createContext().api, updateThread } as any,
        currentThread: { id: "thread-1" } as any,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/rename", "New Title");

      expect(updateThread).toHaveBeenCalledWith("thread-1", { title: "New Title" });
      expect(ctx.refreshSessionList).toHaveBeenCalled();
    });

    it("errors when no active thread", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ currentThread: null, postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/rename", "Title");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: expect.stringContaining("No active thread") })
      );
    });

    it("errors when no title provided", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        currentThread: { id: "thread-1" } as any,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/rename", "");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: expect.stringContaining("Usage") })
      );
    });
  });

  // ── /save ──

  describe("/save", () => {
    it("errors when no active thread", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ currentThread: null, postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/save", "");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: expect.stringContaining("No active thread") })
      );
    });

    it("saves session and refreshes list", async () => {
      const postMessage = vi.fn();
      const saveCurrentSession = vi.fn(async () => ({ session_id: "sess-abc123" }));
      const setCurrentSessionId = vi.fn();
      const getCurrentSessionId = vi.fn(() => "session-prev");
      const refreshSessionList = vi.fn();
      const ctx = createContext({
        currentThread: { id: "thread-1" } as any,
        postMessage,
        saveCurrentSession,
        setCurrentSessionId,
        getCurrentSessionId,
        refreshSessionList,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/save", "");

      expect(saveCurrentSession).toHaveBeenCalledWith("thread-1", "session-prev");
      expect(setCurrentSessionId).toHaveBeenCalledWith("sess-abc123");
      expect(refreshSessionList).toHaveBeenCalled();
      expect(postMessage).toHaveBeenCalledWith({
         type: "info",
         message: "Session saved (sess-abc)",
       });
    });
  });

  // ── /export ──

  describe("/export", () => {
    it("errors when no active thread", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ currentThread: null, postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/export", "");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: expect.stringContaining("No active thread") })
      );
    });
  });

  // ── /context ──

  describe("/context", () => {
    it("shows thread context when active", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        currentThread: { id: "thread-1234567890ab" } as any,
        messages: [{ role: "user" }, { role: "assistant" }],
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/context", "");

      const msg = postMessage.mock.calls[0][0].message;
      expect(msg).toContain("thread-12345");
      expect(msg).toContain("Messages: 2");
    });

    it("shows no active thread when null", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ currentThread: null, postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/context", "");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", message: expect.stringContaining("No active thread") })
      );
    });
  });

  // ── /tokens ──

  describe("/tokens", () => {
    it("shows session token usage by default", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/tokens", "");

      const msg = postMessage.mock.calls[0][0].message;
      expect(msg).toContain("12,000");  // totalInputTokens
      expect(msg).toContain("4,000");   // totalOutputTokens
    });

    it("fetches usage history for 'history' arg", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/tokens", "history");

      expect(ctx.api.getUsage).toHaveBeenCalled();
      const msg = postMessage.mock.calls[0][0].message;
      expect(msg).toContain("Token Usage");
    });

    it("fetches usage for 'today' arg", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/tokens", "today");

      expect(ctx.api.getUsage).toHaveBeenCalledWith(
        expect.objectContaining({ group_by: "day" })
      );
    });

    it("handles API error for history", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        api: {
          ...createContext().api,
          ensureReady: vi.fn(async () => { throw new Error("Engine not running"); }),
        } as any,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/tokens", "history");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: expect.stringContaining("Engine not running") })
      );
    });
  });

  // ── /cost ──

  describe("/cost", () => {
    it("shows session cost by default", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/cost", "");

      const msg = postMessage.mock.calls[0][0].message;
      expect(msg).toContain("Session Cost");
    });

    it("fetches cost history for 'history' arg", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/cost", "history");

      expect(ctx.api.getUsage).toHaveBeenCalled();
    });

    it("history cost shows the native CNY subtotal when currency is cny", async () => {
      vscodeState.configValues.set("costCurrency", "cny");
      const base = createContext();
      const postMessage = vi.fn();
      const ctx = createContext({
        api: {
          ...base.api,
          getUsage: vi.fn(async () => ({
            since: "2025-01-01",
            until: "2025-12-31",
            group_by: "day",
            totals: {
              input_tokens: 10000,
              output_tokens: 5000,
              cached_tokens: 8000,
              reasoning_tokens: 1000,
              cost_usd: 1.5,
              // Provider-published CNY (DeepSeek native rows), never an FX
              // projection of cost_usd.
              cost_cny: 10.8,
              turns: 20,
            },
            buckets: [],
          })),
        } as any,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/cost", "history");

      const msg = postMessage.mock.calls[0][0].message;
      // ¥10.80 comes from the runtime's own CNY aggregate — a different
      // ratio than any FX conversion of $1.50 would produce.
      expect(msg).toContain("¥10.80");
    });

    it("history cost falls back to USD when no native CNY subtotal exists", async () => {
      vscodeState.configValues.set("costCurrency", "cny");
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/cost", "history");

      const msg = postMessage.mock.calls[0][0].message;
      // Default mock returns no cost_cny: a CNY preference without native
      // CNY coverage displays USD (mirrors TUI cost_display_currency)
      // instead of a fabricated ¥.
      expect(msg).toContain("$1.50");
    });
  });

  // ── /status ──

  describe("/status", () => {
    it("shows runtime status when engine available", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/status", "");

      const msg = postMessage.mock.calls[0][0].message;
      expect(msg).toContain("Runtime Status");
      expect(msg).toContain("Running");
    });

    it("shows fallback status when runtime info fails", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        api: {
          ...createContext().api,
          getRuntimeInfo: vi.fn(async () => { throw new Error("timeout"); }),
        } as any,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/status", "");

      const msg = postMessage.mock.calls[0][0].message;
      expect(msg).toContain("Engine:");
      expect(msg).toContain("timeout");
    });
  });

  // ── /home ──

  describe("/home", () => {
    it("shows dashboard info", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/home", "");

      const msg = postMessage.mock.calls[0][0].message;
      expect(msg).toContain("Dashboard");
      expect(msg).toContain("Mode:");
    });
  });

  // ── /workspace ──

  describe("/workspace", () => {
    it("shows workspace status", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/workspace", "");

      const msg = postMessage.mock.calls[0][0].message;
      expect(msg).toContain("/workspace");
      expect(msg).toContain("Git repo: ✓");
    });
  });

  // ── /task ──

  describe("/task", () => {
    it("lists tasks when no subcommand", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/task", "");

      expect(ctx.api.listTasks).toHaveBeenCalledWith({ limit: 20 });
    });

    it("creates task with 'add' subcommand", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/task", "add Fix the bug");

      expect(ctx.api.createTask).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: "Fix the bug" })
      );
      expect(ctx.refreshTaskList).toHaveBeenCalled();
    });

    it("shows task with 'show' subcommand", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/task", "show task-1");

      expect(ctx.api.getTask).toHaveBeenCalledWith("task-1");
    });

    it("cancels task with 'cancel' subcommand", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/task", "cancel task-1");

      expect(ctx.api.cancelTask).toHaveBeenCalledWith("task-1");
      expect(ctx.refreshTaskList).toHaveBeenCalled();
    });

    it("handles API error", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        api: {
          ...createContext().api,
          ensureReady: vi.fn(async () => { throw new Error("Engine down"); }),
        } as any,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/task", "");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", message: expect.stringContaining("Engine down") })
      );
    });
  });

  // ── /note ──

  describe("/note", () => {
    it("shows a specific note with 'show' subcommand", async () => {
      vi.mocked(fs.existsSync).mockImplementation((target: any) =>
        String(target).endsWith("/.deepseek") || String(target).endsWith("/notes.md")
      );
      vi.mocked(fs.readFileSync).mockReturnValue("- first note\n- second note\n");

      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/note", "show 2");

      expect(postMessage).toHaveBeenCalledWith({
        type: "info",
        message: "Note 2:\nsecond note",
      });
    });

    it("errors when requested note index is missing", async () => {
      vi.mocked(fs.existsSync).mockImplementation((target: any) =>
        String(target).endsWith("/.deepseek") || String(target).endsWith("/notes.md")
      );
      vi.mocked(fs.readFileSync).mockReturnValue("- only note\n");

      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/note", "show 3");

      expect(postMessage).toHaveBeenCalledWith({
        type: "error",
        message: "Note 3 not found. Only 1 notes.",
      });
    });
  });

  // ── /trust ──

  describe("/trust", () => {
    it("enables trust mode with 'on'", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/trust", "on");

      expect(vscodeState.updateMock).toHaveBeenCalledWith("autoApprove", true, "global");
      // `/trust` writes the posture later sessions start on, so the group that
      // shows it is re-marked whether or not there is a thread.
      expect(ctx.postScopedDefaults).toHaveBeenCalled();
    });

    it("disables trust mode with 'off'", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/trust", "off");

      expect(vscodeState.updateMock).toHaveBeenCalledWith("autoApprove", false, "global");
      expect(ctx.postScopedDefaults).toHaveBeenCalled();
    });

    it("shows usage when no arg", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/trust", "");

      const msg = postMessage.mock.calls[0][0].message;
      expect(msg).toContain("Usage:");
    });
  });

  // ── /goal ──

  describe("/goal", () => {
    it("sets the thread goal with objective and budget", async () => {
      const postMessage = vi.fn();
      const refreshGoal = vi.fn(async () => undefined);
      const ctx = createContext({
        postMessage,
        refreshGoal,
        currentThread: { id: "thread-1" } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/goal", "Ship refactor | budget: 1234");

      expect(ctx.api.upsertThreadGoal).toHaveBeenCalledWith("thread-1", "Ship refactor", 1234);
      expect(refreshGoal).toHaveBeenCalledOnce();
      expect(postMessage).toHaveBeenCalledWith({
        type: "info",
        message: expect.stringContaining('Goal set: "Ship refactor"'),
      });
    });

    it("sets the goal without a budget", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage, currentThread: { id: "thread-1" } as any });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/goal", "Just do it");

      expect(ctx.api.upsertThreadGoal).toHaveBeenCalledWith("thread-1", "Just do it", undefined);
    });

    it("clears the goal via the API", async () => {
      const postMessage = vi.fn();
      const refreshGoal = vi.fn(async () => undefined);
      const ctx = createContext({
        postMessage,
        refreshGoal,
        currentThread: { id: "thread-1" } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/goal", "clear");

      expect(ctx.api.deleteThreadGoal).toHaveBeenCalledWith("thread-1");
      expect(refreshGoal).toHaveBeenCalledOnce();
      expect(postMessage).toHaveBeenCalledWith({ type: "info", message: "Goal cleared." });
    });

    it("completes the goal with 'done'", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage, currentThread: { id: "thread-1" } as any });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/goal", "done");

      expect(ctx.api.completeThreadGoal).toHaveBeenCalledWith("thread-1");
      expect(ctx.api.upsertThreadGoal).not.toHaveBeenCalled();
    });

    it("blocks the goal with 'blocked'", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage, currentThread: { id: "thread-1" } as any });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/goal", "blocked");

      expect(ctx.api.blockThreadGoal).toHaveBeenCalledWith("thread-1");
    });

    it("reports the current goal for 'status'", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage, currentThread: { id: "thread-1" } as any });
      (ctx.api.getThreadGoal as any).mockResolvedValue(
        goalRecord({ objective: "Ship refactor", token_budget: 2000, tokens_used: 500 })
      );
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/goal", "status");

      const message = postMessage.mock.calls[0][0].message;
      expect(message).toContain("Ship refactor");
      expect(message).toContain("active");
    });

    it("reports when the thread has no goal", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage, currentThread: { id: "thread-1" } as any });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/goal", "");

      expect(ctx.api.getThreadGoal).toHaveBeenCalledWith("thread-1");
      expect(postMessage.mock.calls[0][0].message).toContain("No goal set for this thread");
    });

    it("explains that goals are thread-scoped when no thread is open", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage, currentThread: null });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/goal", "Ship refactor");

      expect(ctx.api.upsertThreadGoal).not.toHaveBeenCalled();
      expect(postMessage.mock.calls[0][0].message).toContain("Goals belong to a thread");
    });
  });

  // ── Commands the GUI does not implement ──

  describe("commands without a GUI implementation", () => {
    // These used to write config keys that package.json never declared, so every
    // use raised "no registered configuration" from VSCode — and the values they
    // wrote were never read by anything. They are now registry-only: no handler,
    // unavailable, and the dispatcher surfaces the explanation.
    it.each(["/verbose", "/profile", "/translate"])(
      "%s explains itself instead of writing an undeclared setting",
      async (cmd) => {
        const postMessage = vi.fn();
        const ctx = createContext({ postMessage });
        const handler = new SlashCommandHandler(ctx);

        await handler.handle(cmd, "on");

        expect(vscodeState.updateMock).not.toHaveBeenCalled();
        expect(postMessage.mock.calls[0][0].message).toContain("Not available");
      }
    );
  });

  // ── /edit ──

  describe("/edit", () => {
    it("posts loadLastUserMessage", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/edit", "");

      expect(postMessage).toHaveBeenCalledWith({ type: "loadLastUserMessage" });
    });
  });

  // ── /logout ──

  describe("/logout", () => {
    it("shows API key change instructions", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/logout", "");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", message: expect.stringContaining("DEEPSEEK_API_KEY") })
      );
    });
  });

  // ── /change ──

  describe("/change", () => {
    it("shows changelog info", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/change", "");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", message: expect.stringContaining("CHANGELOG") })
      );
    });
  });

  // ── /sessions ──

  describe("/sessions", () => {
    it("lists saved sessions", async () => {
      const postMessage = vi.fn();
      const listSessions = vi.fn(async () => ({
        sessions: [
          {
            id: "sess-1234567890abcdef",
            title: "Test Session",
            updated_at: new Date().toISOString(),
            total_tokens: 1000,
            mode: "agent",
            cost: { session_cost_usd: 0.05 },
          },
        ],
      }));
      const ctx = createContext({
        api: { ...createContext().api, listSessions } as any,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/sessions", "");

      expect(listSessions).toHaveBeenCalled();
      const msg = postMessage.mock.calls[0][0].message;
      expect(msg).toContain("Test Session");
    });

    it("handles empty sessions list", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/sessions", "");

      const msg = postMessage.mock.calls[0][0].message;
      expect(msg).toContain("No saved sessions");
    });
  });

  // ── /load ──

  describe("/load", () => {
    it("errors when no session ID provided", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/load", "");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: expect.stringContaining("Usage") })
      );
    });

    it("loads session by ID", async () => {
      const postMessage = vi.fn();
      const loadSessionMessages = vi.fn(async () => undefined);
      const listSessions = vi.fn(async () => ({
        sessions: [{ id: "sess-12345678-1234-1234-1234-1234567890ab", title: "Test" }],
      }));
      const ctx = createContext({
        api: { ...createContext().api, listSessions } as any,
        postMessage,
        loadSessionMessages,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/load", "sess-12345678-1234-1234-1234-1234567890ab");

      expect(loadSessionMessages).toHaveBeenCalledWith("sess-12345678-1234-1234-1234-1234567890ab");
    });
  });

  // ── /jobs ──

  describe("/automation (the automations flow /jobs used to own)", () => {
    it("lists automations with 'list' subcommand", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/automation", "list");

      expect(ctx.api.listAutomations).toHaveBeenCalled();
    });

    it("shows automation with 'show' subcommand", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/automation", "show auto-1");

      expect(ctx.api.getAutomation).toHaveBeenCalledWith("auto-1");
    });

    it("runs automation with 'run' subcommand", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/automation", "run auto-1");

      expect(ctx.api.runAutomation).toHaveBeenCalledWith("auto-1");
    });

    it("pauses automation with 'pause' subcommand", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/automation", "pause auto-1");

      expect(ctx.api.pauseAutomation).toHaveBeenCalledWith("auto-1");
    });

    it("resumes automation with 'resume' subcommand", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/automation", "resume auto-1");

      expect(ctx.api.resumeAutomation).toHaveBeenCalledWith("auto-1");
    });

    it("shows history with 'history' subcommand", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/automation", "history auto-1");

      expect(ctx.api.listAutomationRuns).toHaveBeenCalledWith("auto-1", { limit: 10 });
    });

    it("shows usage error for invalid subcommand", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/automation", "invalid");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: expect.stringContaining("Usage") })
      );
    });
  });

  // ── /system ──

  describe("/system", () => {
    it("shows system prompt when thread is active", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        currentThread: { id: "thread-1" } as any,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/system", "");

      const msg = postMessage.mock.calls[0][0].message;
      expect(msg).toContain("System Prompt");
    });

    it("shows no system prompt when no thread", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ currentThread: null, postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/system", "");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", message: expect.stringContaining("no system prompt") })
      );
    });
  });

  // ── /cache ──

  describe("/cache", () => {
    it("shows cache telemetry when thread is active", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        currentThread: { id: "thread-1" } as any,
        postMessage,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/cache", "");

      expect(ctx.api.getThreadDetail).toHaveBeenCalledWith("thread-1");
    });

    it("shows no thread message when no thread", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ currentThread: null, postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/cache", "");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", message: expect.stringContaining("No active thread") })
      );
    });
  });

  // ── /provider ──

  describe("/provider", () => {
    it("shows provider info", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/provider", "");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info" })
      );
    });
  });

  // ── /mcp ──

  describe("/mcp", () => {
    it("opens the MCP panel instead of pointing at VSCode settings", async () => {
      // The engine owns the MCP config, so VSCode settings has nothing to
      // edit: the command has to bring the reader to the panel that does.
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/mcp", "");

      expect(postMessage).toHaveBeenCalledWith({ type: "openMcpPanel" });
      expect(vscodeState.executeCommandMock).not.toHaveBeenCalledWith(
        "workbench.action.openSettings",
        "brotherwhale"
      );
    });

    it("prints the configured servers for /mcp list", async () => {
      const postMessage = vi.fn();
      const listMcpServers = vi.fn(async () => ({
        revision: "mcp-v1-absent",
        servers: [
          {
            name: "github",
            origin: "global",
            writable: true,
            auth_required: false,
            enabled: true,
            required: false,
            command: null,
            url: "https://api.githubcopilot.com/mcp/",
            connected: true,
            enabled_tools: [],
            disabled_tools: [],
          },
        ],
      }));
      const ctx = createContext({
        postMessage,
        api: { ensureReady: vi.fn(async () => undefined), listMcpServers } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/mcp", "list");

      const message = (postMessage.mock.calls[0][0] as { message: string }).message;
      expect(message).toContain("MCP servers (1)");
      expect(message).toContain("github");
      expect(message).toContain("connected");
      expect(message).toContain("https://api.githubcopilot.com/mcp/");
    });

    it("names the reason when the engine cannot list MCP servers", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ensureReady: vi.fn(async () => undefined),
          listMcpServers: vi.fn(async () => {
            throw new Error("API error 404: Not Found");
          }),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/mcp", "list");

      const message = postMessage.mock.calls[0][0] as { type: string; message: string };
      expect(message.type).toBe("error");
      expect(message.message).toContain("Could not list MCP servers");
      expect(message.message).toContain("404");
    });
  });

  // ── /links ──

  describe("/links", () => {
    it("shows CodeWhale links", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/links", "");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info" })
      );
    });
  });

  // ── /feedback ──

  describe("/feedback", () => {
    it("opens feedback URL", async () => {
      const ctx = createContext();
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/feedback", "");

      expect(vscodeState.executeCommandMock).toHaveBeenCalledWith(
        "workbench.action.openIssueReporter"
      );
    });
  });

  // ── /init ──

  describe("/init", () => {
    it("opens settings for initialization", async () => {
      const ctx = createContext();
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/init", "");

      expect(vscodeState.executeCommandMock).toHaveBeenCalledWith(
        "workbench.action.openSettings",
        "brotherwhale"
      );
    });
  });

  // ── /memory (native store via runtime API — never touches local files) ──

  describe("/memory", () => {
    it("lists native memory entries via the API on show", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          listMemory: vi.fn(async () => ({
            entries: [
              { id: 1, scope: "global", workspace_id: null, summary: "alpha note", stale: false, line_start: 1, line_end: 1, status: "active" },
            ],
            total: 1,
          })),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "");

      expect(ctx.api.listMemory).toHaveBeenCalledWith({ limit: 20 });
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", message: expect.stringContaining("#1 [global] alpha note") })
      );
    });

    it("reports empty memory without touching the filesystem", async () => {
      const postMessage = vi.fn();
      vi.mocked(fs.readFileSync).mockClear();
      vi.mocked(fs.writeFileSync).mockClear();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "show");

      expect(ctx.api.listMemory).toHaveBeenCalled();
      expect(fs.readFileSync).not.toHaveBeenCalled();
      expect(fs.writeFileSync).not.toHaveBeenCalled();
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", message: expect.stringContaining("Memory is empty") })
      );
    });

    it("search passes the query to the API", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "search alpha");

      expect(ctx.api.listMemory).toHaveBeenCalledWith({ q: "alpha", limit: 20 });
    });

    it("remember posts a new entry through the API", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "remember workspace likes tea");

      expect(ctx.api.createMemoryEntry).toHaveBeenCalledWith("likes tea", "workspace");
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", message: expect.stringContaining("#3") })
      );
    });

    it("clear defaults to the all scope", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "clear");

      expect(ctx.api.clearMemory).toHaveBeenCalledWith("all");
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", message: expect.stringContaining("Memory cleared (all)") })
      );
    });

    it("rejects an unknown subcommand with usage", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "bogus");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: expect.stringContaining("Unknown subcommand 'bogus'") })
      );
    });

    // ── Context Lens: candidates are invisible to the flat listing, so the
    // review subcommands read the Lens instead ──

    it("pending lists the candidates and not the live entries", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          listMemory: vi.fn(async () => ({ entries: [], total: 0 })),
          getMemoryLens: vi.fn(async () =>
            lensSnapshot([
              lensEntry({ id: "ede5ced5-ff3c-4d74-86eb-eb3ea97279d8", title: "diff is shadowed" }),
              lensEntry({ id: "aaaaaaaa-0000-0000-0000-000000000000", status: "active", title: "already kept" }),
            ])
          ),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "pending");

      const message = postMessage.mock.calls[0][0].message as string;
      expect(message).toContain("awaiting review (1)");
      expect(message).toContain("ede5ced5 [candidate, rev 1] diff is shadowed");
      expect(message).not.toContain("already kept");
      expect(message).toContain("/memory approve <id>");
      // The flat listing has no candidate in it at all.
      expect(ctx.api.listMemory).not.toHaveBeenCalled();
    });

    it("pending says so when nothing awaits review", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () =>
            lensSnapshot([lensEntry({ id: "aaaaaaaa-0000-0000-0000-000000000000", status: "active" })])
          ),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "pending");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("No memory candidates await review") })
      );
    });

    it("pending does not offer the review hint when the runtime withholds review", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => lensSnapshot([lensEntry()], { can_review: false })),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "pending");

      const message = postMessage.mock.calls[0][0].message as string;
      expect(message).toContain("does not grant review");
      expect(message).not.toContain("/memory approve <id>");
    });

    it("approve posts the entry's current revision", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => lensSnapshot([lensEntry({ revision: 3 })])),
          memoryLensAction: vi.fn(async () => ({
            ok: true,
            refresh_required: true,
            already_sent_context_cannot_be_retracted: true,
          })),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "approve ede5ced5");

      expect(ctx.api.memoryLensAction).toHaveBeenCalledWith({
        action: "approve",
        id: "ede5ced5-ff3c-4d74-86eb-eb3ea97279d8",
        revision: 3,
      });
      const message = postMessage.mock.calls[0][0].message as string;
      expect(message).toContain("Approved ede5ced5");
      // The engine's caveat is repeated, not swallowed.
      expect(message).toContain("cannot be retracted");
    });

    it("approve accepts the full uuid it printed truncated", async () => {
      const ctx = createContext({
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => lensSnapshot([lensEntry()])),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "approve ede5ced5-ff3c-4d74-86eb-eb3ea97279d8");

      expect(ctx.api.memoryLensAction).toHaveBeenCalledWith(
        expect.objectContaining({ action: "approve" })
      );
    });

    it("refuses an ambiguous prefix instead of guessing which entry to approve", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () =>
            lensSnapshot([
              lensEntry({ id: "ede5ced5-ff3c-4d74-86eb-eb3ea97279d8", title: "first" }),
              lensEntry({ id: "ede5c0aa-1111-2222-3333-444455556666", title: "second" }),
            ])
          ),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "approve ede5");

      expect(ctx.api.memoryLensAction).not.toHaveBeenCalled();
      const message = postMessage.mock.calls[0][0].message as string;
      expect(message).toContain("matches 2 entries");
      expect(message).toContain("first");
      expect(message).toContain("second");
    });

    it("reports an id that matches nothing without asking the engine to act", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => lensSnapshot([lensEntry()])),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "approve deadbeef");

      expect(ctx.api.memoryLensAction).not.toHaveBeenCalled();
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: expect.stringContaining("No memory matches 'deadbeef'") })
      );
    });

    it("resolves an id that sits on a later page", async () => {
      // A store larger than one page must not answer "no memory matches" for
      // an entry it is holding.
      const second = "f00dbabe-1111-2222-3333-444455556666";
      const getMemoryLens = vi.fn(async (opts?: { after?: string }) =>
        opts?.after
          ? lensSnapshot([lensEntry({ id: second, title: "page two" })])
          : lensSnapshot([lensEntry({ id: "ede5ced5-ff3c-4d74-86eb-eb3ea97279d8", title: "page one" })], {
              next_after: "ede5ced5-ff3c-4d74-86eb-eb3ea97279d8",
            })
      );
      const ctx = createContext({
        api: { ...createContext().api, getMemoryLens } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "approve f00dbabe");

      expect(ctx.api.memoryLensAction).toHaveBeenCalledWith({
        action: "approve",
        id: second,
        revision: 1,
      });
    });

    it("reject posts a rejection for the resolved entry", async () => {
      const ctx = createContext({
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => lensSnapshot([lensEntry()])),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "reject ede5ced5");

      expect(ctx.api.memoryLensAction).toHaveBeenCalledWith({
        action: "reject",
        id: "ede5ced5-ff3c-4d74-86eb-eb3ea97279d8",
        revision: 1,
      });
    });

    it("forget acts only where the runtime grants forgetting", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => lensSnapshot([lensEntry({ status: "active" })], { can_forget: false })),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "forget ede5ced5");

      expect(ctx.api.memoryLensAction).not.toHaveBeenCalled();
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: expect.stringContaining("does not grant forgetting") })
      );
    });

    it("forgets an active entry and states the retraction caveat", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => lensSnapshot([lensEntry({ status: "active", revision: 2 })])),
          memoryLensAction: vi.fn(async () => ({
            ok: true,
            refresh_required: true,
            already_sent_context_cannot_be_retracted: true,
          })),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "forget ede5ced5");

      expect(ctx.api.memoryLensAction).toHaveBeenCalledWith({
        action: "forget",
        id: "ede5ced5-ff3c-4d74-86eb-eb3ea97279d8",
        revision: 2,
      });
      const message = postMessage.mock.calls[0][0].message as string;
      expect(message).toContain("Forgotten ede5ced5");
      expect(message).toContain("cannot be retracted");
    });

    it("asks for an id when a review subcommand is given none", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "approve");

      expect(ctx.api.getMemoryLens).not.toHaveBeenCalled();
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: expect.stringContaining("Usage: /memory approve <id>") })
      );
    });

    it("says the engine has no Lens routes instead of reporting an empty store", async () => {
      // An engine that predates the review API must not be reported as a store
      // with nothing to review: that is a claim about the user's memory that
      // the engine never made.
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => {
            throw new Error("API error 404: not found");
          }),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "pending");

      const message = postMessage.mock.calls[0][0].message as string;
      expect(message).toContain("no Context Lens routes");
      expect(message).not.toContain("No memory candidates await review");
    });

    it("does not claim the whole store lacks an id it only searched part of", async () => {      const postMessage = vi.fn();
      const pages: Array<{ after?: string }> = [];
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          // Every page reports another one, so the bound is what ends the walk.
          getMemoryLens: vi.fn(async (opts?: { after?: string }) => {
            pages.push(opts ?? {});
            return lensSnapshot([lensEntry({ id: `${pages.length}0000000-0000-0000-0000-000000000000` })], {
              next_after: `${pages.length}0000000-0000-0000-0000-000000000000`,
            });
          }),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "approve ffffffff");

      expect(pages).toHaveLength(5);
      expect(ctx.api.memoryLensAction).not.toHaveBeenCalled();
      const message = postMessage.mock.calls[0][0].message as string;
      expect(message).toContain("the store is larger than that");
    });

    it("does not say nothing awaits review when it only read part of the store", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          // Every page holds a live entry and reports another page, so the walk
          // ends on the bound with no candidate seen.
          getMemoryLens: vi.fn(async (opts?: { after?: string }) =>
            lensSnapshot([lensEntry({ id: `${(opts?.after ? 2 : 1)}0000000-0000-0000-0000-000000000000`, status: "active" })], {
              next_after: `${(opts?.after ? 2 : 1)}0000000-0000-0000-0000-000000000000`,
            })
          ),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "pending");

      const message = postMessage.mock.calls[0][0].message as string;
      expect(message).toContain("the store is larger than that");
      expect(message).not.toBe("No memory candidates await review.");
    });

    it("says plainly that nothing awaits review when the whole store was read", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () =>
            lensSnapshot([lensEntry({ status: "active" })])
          ),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "pending");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ message: "No memory candidates await review." })
      );
    });

    it("refuses to approve an entry that is not a candidate, before asking the engine", async () => {
      // A double approve is the likely way to get here, and the engine answers
      // it with a bare refusal code. The state is known from the snapshot, so
      // the command can answer with a next step instead.
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => lensSnapshot([lensEntry({ status: "active" })])),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "approve ede5ced5");

      expect(ctx.api.memoryLensAction).not.toHaveBeenCalled();
      const message = postMessage.mock.calls[0][0].message as string;
      expect(message).toContain("is active, not a candidate");
      expect(message).toContain("/memory forget");
    });

    it("refuses to reject an entry that is not a candidate", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => lensSnapshot([lensEntry({ status: "rejected" })])),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "reject ede5ced5");

      expect(ctx.api.memoryLensAction).not.toHaveBeenCalled();
      expect(postMessage.mock.calls[0][0].message).toContain("is rejected, not a candidate");
    });

    it("still forgets a live entry, which is not a candidate", async () => {
      const ctx = createContext({
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => lensSnapshot([lensEntry({ status: "active" })])),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "forget ede5ced5");

      expect(ctx.api.memoryLensAction).toHaveBeenCalledWith(
        expect.objectContaining({ action: "forget" })
      );
    });

    it("turns the engine's revision-conflict code into a next step", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => lensSnapshot([lensEntry()])),
          memoryLensAction: vi.fn(async () => {
            throw new Error('API error 422: {"error":"revision_conflict"}');
          }),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "approve ede5ced5");

      const message = postMessage.mock.calls[0][0].message as string;
      expect(message).toContain("changed since it was listed");
      // The raw envelope must not reach the user.
      expect(message).not.toContain("revision_conflict");
    });

    it("turns a validation-required refusal into a sentence naming the alternative", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => lensSnapshot([lensEntry()])),
          memoryLensAction: vi.fn(async () => {
            throw new Error('API error 422: {"error":"validation_required"}');
          }),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "approve ede5ced5");

      expect(postMessage.mock.calls[0][0].message).toContain("validation receipt");
    });

    it("keeps a specific, unrecognised failure readable rather than replacing it", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => lensSnapshot([lensEntry()])),
          memoryLensAction: vi.fn(async () => {
            throw new Error("socket hang up");
          }),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "approve ede5ced5");

      expect(postMessage.mock.calls[0][0].message).toContain("socket hang up");
    });

    it("reports a Lens failure that is not a missing route as an error", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => {
            throw new Error("API error 500: internal");
          }),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "pending");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: expect.stringContaining("Memory error") })
      );
    });

    it("does not read a 404 that is not the route as a missing route", async () => {
      // The client throws `API error <status>: <body>`; only the status decides
      // whether the route is missing, not digits inside the body.
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => {
            throw new Error("API error 422: entry 404 was not found");
          }),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "pending");

      const message = postMessage.mock.calls[0][0].message as string;
      expect(message).not.toContain("no Context Lens routes");
      expect(message).toContain("entry 404 was not found");
    });

    it("reports a Lens failure that is not a missing route as an error", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          getMemoryLens: vi.fn(async () => {
            throw new Error("API error 500: internal");
          }),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/memory", "pending");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: expect.stringContaining("Memory error") })
      );
    });
  });

  // ── /restore (snapshot list + trust-gated revert, mirrors TUI) ──

  describe("/restore", () => {
    const SNAPSHOTS = [
      { id: "aaaaaaaa11111111", label: "pre-turn:2", timestamp: 1_700_000_000 },
      { id: "bbbbbbbb22222222", label: "pre-turn:1", timestamp: 1_699_000_000 },
    ];

    it("lists snapshots when no arg given", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          listSnapshots: vi.fn(async () => SNAPSHOTS),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/restore", "");

      expect(ctx.api.listSnapshots).toHaveBeenCalledWith({ limit: 20 });
      const msg = postMessage.mock.calls[0][0].message;
      expect(msg).toContain("#1");
      expect(msg).toContain("pre-turn:2");
      expect(msg).toContain("aaaaaaaa");
    });

    it("shows the empty message when there are no snapshots", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({ postMessage });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/restore", "");

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", message: expect.stringContaining("No snapshots yet") })
      );
    });

    it("refuses to restore outside trusted mode (mirrors TUI trust gate)", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        currentThread: { id: "thread-1", trust_mode: false, auto_approve: false } as any,
        api: {
          ...createContext().api,
          listSnapshots: vi.fn(async () => SNAPSHOTS),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/restore", "2");

      expect(ctx.api.restoreSnapshot).not.toHaveBeenCalled();
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", message: expect.stringContaining("Refusing to restore snapshot #2") })
      );
    });

    it("restores the Nth snapshot when the thread is trusted", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        currentThread: { id: "thread-1", trust_mode: true, auto_approve: false } as any,
        api: {
          ...createContext().api,
          listSnapshots: vi.fn(async () => SNAPSHOTS),
          restoreSnapshot: vi.fn(async () => ({ restored: "ok" })),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/restore", "2");

      expect(ctx.api.restoreSnapshot).toHaveBeenCalledWith("bbbbbbbb22222222");
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", message: expect.stringContaining("Restored snapshot #2 ('pre-turn:1', bbbbbbbb)") })
      );
    });

    it("errors when the requested index exceeds the available snapshots", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        currentThread: { id: "thread-1", trust_mode: true, auto_approve: true } as any,
        api: {
          ...createContext().api,
          listSnapshots: vi.fn(async () => SNAPSHOTS),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/restore", "9");

      expect(ctx.api.restoreSnapshot).not.toHaveBeenCalled();
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: expect.stringContaining("Only 2 snapshot(s) available") })
      );
    });

    it("list [N] passes the explicit limit", async () => {
      const postMessage = vi.fn();
      const ctx = createContext({
        postMessage,
        api: {
          ...createContext().api,
          listSnapshots: vi.fn(async () => SNAPSHOTS),
        } as any,
      });
      const handler = new SlashCommandHandler(ctx);

      await handler.handle("/restore", "list 50");

      expect(ctx.api.listSnapshots).toHaveBeenCalledWith({ limit: 50 });
    });
  });
  // ── /skills and /skill ──

  describe("/skills", () => {
    const SKILLS = [
      {
        name: "pdf",
        description: "Read and write PDFs",
        path: "/home/user/.codewhale/skills/pdf/SKILL.md",
        enabled: true,
        is_bundled: false,
        source: "native",
        invocation: "model+user",
        aliases: ["pdf-tool"],
        bundled_tier: null,
      },
      {
        name: "review",
        description: "Review code",
        path: "/bundle/review/SKILL.md",
        enabled: true,
        is_bundled: true,
        source: "native",
        invocation: "model+user",
        aliases: [],
        bundled_tier: "core",
      },
      {
        name: "pdf-merge",
        description: "Merge PDFs",
        path: "/bundle/pdf-merge/SKILL.md",
        enabled: false,
        is_bundled: true,
        source: "native",
        invocation: "explicit-only",
        aliases: [],
        bundled_tier: "tools",
      },
    ];

    function skillContext() {
      return createContext({
        api: {
          ...createContext().api,
          listSkills: vi.fn(async () => ({
            directory: "/home/user/.codewhale/skills",
            directories: ["/home/user/.codewhale/skills"],
            warnings: [],
            skills: SKILLS,
          })),
        } as any,
      });
    }

    it("lists the inventory with its tiers and the real /skill hints", async () => {
      const ctx = skillContext();
      await new SlashCommandHandler(ctx).handle("/skills", "");

      const message = vi.mocked(ctx.postMessage).mock.calls
        .map((c) => (c[0] as { message?: string }).message || "")
        .join("\n");
      expect(message).toContain("Available skills (3)");
      expect(message).toContain("/pdf");
      expect(message).toContain("/review");
      // The old hint pointed at `/skills <name>` for details, which the handler
      // ignored; the new one names the commands that actually exist.
      expect(message).toContain("/skill <name> activates a skill");
      expect(message).not.toContain("run /skills <name> for details");
    });

    it("renders one skill's detail for an exact name", async () => {
      const ctx = skillContext();
      await new SlashCommandHandler(ctx).handle("/skills", "pdf");

      const message = vi.mocked(ctx.postMessage).mock.calls
        .map((c) => (c[0] as { message?: string }).message || "")
        .join("\n");
      expect(message).toContain("/pdf");
      expect(message).toContain("Read and write PDFs");
      expect(message).toContain("Invocation: model+user");
      expect(message).toContain("Aliases: pdf-tool");
      expect(message).toContain("Path: /home/user/.codewhale/skills/pdf/SKILL.md");
    });

    it("filters by name prefix when no exact name matches", async () => {
      const ctx = skillContext();
      await new SlashCommandHandler(ctx).handle("/skills", "pdf");

      // `pdf` is exact, so this documents the prefix path with a partial that
      // is not a full name.
      const prefixCtx = skillContext();
      await new SlashCommandHandler(prefixCtx).handle("/skills", "pd");
      const prefixMessage = vi.mocked(prefixCtx.postMessage).mock.calls
        .map((c) => (c[0] as { message?: string }).message || "")
        .join("\n");
      expect(prefixMessage).toContain("Skills matching 'pd' (2 of 3)");
      expect(ctx).toBeDefined();
    });

    it("says nothing matched instead of showing an empty list", async () => {
      const ctx = skillContext();
      await new SlashCommandHandler(ctx).handle("/skills", "nope");

      expect(ctx.postMessage).toHaveBeenCalledWith({
        type: "error",
        message: expect.stringContaining("No skill matches 'nope'"),
      });
    });
  });

  describe("/skill", () => {
    it("activates a skill for the next message", async () => {
      const ctx = createContext();
      await new SlashCommandHandler(ctx).handle("/skill", "pdf");

      expect(ctx.activateSkill).toHaveBeenCalledWith("pdf", undefined);
    });

    it("passes a trailing task through to the activation send", async () => {
      const ctx = createContext();
      await new SlashCommandHandler(ctx).handle("/skill", "pdf extract the tables");

      expect(ctx.activateSkill).toHaveBeenCalledWith("pdf", "extract the tables");
    });

    it("resolves /skill new to the shipped skill-creator workflow", async () => {
      const ctx = createContext();
      await new SlashCommandHandler(ctx).handle("/skill", "new");

      expect(ctx.activateSkill).toHaveBeenCalledWith("skill-creator", undefined);
    });

    it("keeps the on/off toggle the GUI has always had", async () => {
      const ctx = createContext();
      await new SlashCommandHandler(ctx).handle("/skill", "pdf off");

      expect(ctx.setSkillEnabled).toHaveBeenCalledWith("pdf", false);
      expect(ctx.activateSkill).not.toHaveBeenCalled();
    });

    it("dispatches install ahead of activation, with a scope flag", async () => {
      const ctx = createContext();
      await new SlashCommandHandler(ctx).handle("/skill", "install --project github:owner/repo");

      expect(ctx.installSkill).toHaveBeenCalledWith("github:owner/repo", "project");
      expect(ctx.activateSkill).not.toHaveBeenCalled();
    });

    it("routes update, uninstall and trust with their explicit scope", async () => {
      for (const verb of ["update", "uninstall", "trust"]) {
        const ctx = createContext();
        await new SlashCommandHandler(ctx).handle("/skill", `${verb} --global pdf`);
        expect(ctx.mutateSkill).toHaveBeenCalledWith(verb, "pdf", "global");
      }
    });

    it("routes audit to the audit surface", async () => {
      const ctx = createContext();
      await new SlashCommandHandler(ctx).handle("/skill", "audit pdf");

      expect(ctx.auditSkill).toHaveBeenCalledWith("pdf", undefined);
    });

    it("refuses an unknown scope instead of guessing a root", async () => {
      const ctx = createContext();
      await new SlashCommandHandler(ctx).handle("/skill", "install --workspace github:owner/repo");

      expect(ctx.installSkill).not.toHaveBeenCalled();
      expect(ctx.postMessage).toHaveBeenCalledWith({
        type: "error",
        message: expect.stringContaining("Unknown flag '--workspace'"),
      });
    });

    it("disarms an activated skill", async () => {
      const ctx = createContext();
      await new SlashCommandHandler(ctx).handle("/skill", "cancel");

      expect(ctx.clearArmedSkill).toHaveBeenCalled();
    });

    it("prints usage rather than activating on a bare /skill", async () => {
      const ctx = createContext();
      await new SlashCommandHandler(ctx).handle("/skill", "");

      expect(ctx.activateSkill).not.toHaveBeenCalled();
      expect(ctx.postMessage).toHaveBeenCalledWith({
        type: "info",
        message: expect.stringContaining("/skill <name> [task]"),
      });
    });
  });

  // ── Engine command fall-through ──

  describe("Engine command fall-through", () => {
    /** One catalog row as `GET /v1/commands` returns it. */
    function catalogEntry(overrides: Record<string, unknown> = {}) {
      return {
        name: "fleet",
        aliases: [] as string[],
        summary: "Fleet control surface",
        usage: "/fleet [members|setup|teams|workers|help]",
        subcommands: [],
        takes_arguments: false,
        requires_argument: false,
        requires_required_argument: false,
        composer_wants_trailing_space: false,
        palette_runs_directly: true,
        show_in_empty_discovery: true,
        kind: "builtin",
        binding: "host",
        discovery: "primary",
        hidden: false,
        ...overrides,
      };
    }

    /** A context whose catalog and runtime-command mocks are the test's own,
     *  wired through the same overrides the other suites use. */
    function fallThroughContext(opts: {
      catalog?: unknown[];
      catalogError?: Error;
      runThreadCommand?: ReturnType<typeof vi.fn>;
      runBuiltinCommand?: ReturnType<typeof vi.fn>;
      currentThread?: Record<string, unknown> | null;
    } = {}) {
      const postMessage = vi.fn();
      const runThreadCommand =
        opts.runThreadCommand ??
        vi.fn(async () => ({
          operation_key: "gui-op-1",
          name: "demo-plugin-cmd",
          origin: "plugin",
          status: "completed",
          text: "plugin command output",
          extension: {},
          idempotent_replay: false,
        }));
      const runBuiltinCommand =
        opts.runBuiltinCommand ??
        vi.fn(async () => ({
          name: "system",
          text: "engine answered",
          is_error: false,
          text_only: true,
        }));
      const listCommands = opts.catalogError
        ? vi.fn(async () => {
            throw opts.catalogError;
          })
        : vi.fn(async () => opts.catalog ?? []);
      const sendMessage = vi.fn(async () => undefined);
      const ctx = createContext({
        api: {
          ...createContext().api,
          listCommands,
          runThreadCommand,
          runBuiltinCommand,
        } as any,
        currentThread: (opts.currentThread ?? null) as any,
        postMessage,
        // The composer path a `runtime_expands` template command takes, so a
        // test can tell an executed command from one that only got a notice.
        sendMessage,
      });
      return { ctx, postMessage, listCommands, runThreadCommand, runBuiltinCommand, sendMessage };
    }

    it("keeps the classic unknown-command error when the catalog does not know the name either", async () => {
      const { ctx, postMessage } = fallThroughContext({ catalog: [] });
      await new SlashCommandHandler(ctx).handle("/nonexistent", "");
      expect(postMessage).toHaveBeenCalledWith({
        type: "error",
        message: "Unknown command: /nonexistent. Type /help for available commands.",
      });
    });

    it("runs a plugin (extension) command through the runtime endpoint and posts its text", async () => {
      const { ctx, postMessage } = fallThroughContext({
        catalog: [
          catalogEntry({
            name: "demo-plugin-cmd",
            kind: "extension",
            binding: "extension",
            origin: "plugin:demo",
            registration_id: "abc123",
          }),
        ],
        currentThread: { id: "thread-1", workspace: "/workspace" },
      });
      await new SlashCommandHandler(ctx).handle("/demo-plugin-cmd", "arg text");

      expect(ctx.api.runThreadCommand).toHaveBeenCalledWith("thread-1", {
        name: "demo-plugin-cmd",
        args: "arg text",
        registrationId: "abc123",
        expectedWorkspace: "/workspace",
      });
      const infoMsg = postMessage.mock.calls.find(
        (c: any) => c[0].type === "info" && c[0].message === "plugin command output"
      );
      expect(infoMsg).toBeDefined();
    });

    it("answers a builtin engine command with usage and the terminal note, without executing it", async () => {
      const { ctx, postMessage } = fallThroughContext({ catalog: [catalogEntry()] });
      await new SlashCommandHandler(ctx).handle("/fleet", "");

      expect(ctx.api.runThreadCommand).not.toHaveBeenCalled();
      const infoMsg = postMessage.mock.calls.find(
        (c: any) =>
          c[0].type === "info" &&
          c[0].message.includes("/fleet [members|setup|teams|workers|help]")
      );
      expect(infoMsg).toBeDefined();
      expect(infoMsg![0].message).toContain("terminal");
    });

    it("sends a template command as a turn when the engine expands user commands", async () => {
      // 0.10.5 taught the turn endpoint to expand `/name args` with the same
      // template the terminal uses. The catalog says so per entry; without the
      // flag the old notice was the only honest answer, because the literal
      // slash-word would have reached the model instead of the template.
      const { ctx, postMessage, sendMessage, runThreadCommand } = fallThroughContext({
        catalog: [
          catalogEntry({
            name: "ship",
            kind: "user",
            binding: "prompt",
            runtime_expands: true,
          }),
        ],
        currentThread: { id: "thread-1", workspace: "/workspace" },
      });

      await new SlashCommandHandler(ctx).handle("/ship", "--dry-run");

      expect(sendMessage).toHaveBeenCalledWith("/ship --dry-run");
      // Not the plugin route: a user template is expanded by the engine's turn
      // handler, not executed as an extension command.
      expect(runThreadCommand).not.toHaveBeenCalled();
      const notice = postMessage.mock.calls.find((c: any) =>
        String(c[0].message).includes("CodeWhale terminal")
      );
      expect(notice).toBeUndefined();
    });

    it("keeps the terminal notice for an engine that cannot expand templates", async () => {
      const { ctx, postMessage, sendMessage } = fallThroughContext({
        // A catalog from before the field: no `runtime_expands` at all.
        catalog: [catalogEntry({ name: "ship", kind: "user", binding: "prompt" })],
        currentThread: { id: "thread-1", workspace: "/workspace" },
      });

      await new SlashCommandHandler(ctx).handle("/ship", "");

      expect(sendMessage).not.toHaveBeenCalled();
      const notice = postMessage.mock.calls.find((c: any) =>
        String(c[0].message).includes("terminal")
      );
      expect(notice).toBeDefined();
    });

    it("refuses a template command with no conversation to send it in", async () => {
      const { ctx, postMessage, sendMessage } = fallThroughContext({
        catalog: [
          catalogEntry({
            name: "ship",
            kind: "user",
            binding: "prompt",
            runtime_expands: true,
          }),
        ],
        currentThread: null,
      });

      await new SlashCommandHandler(ctx).handle("/ship", "");

      expect(sendMessage).not.toHaveBeenCalled();
      const errMsg = postMessage.mock.calls.find((c: any) => c[0].type === "error");
      expect(errMsg![0].message).toContain("open a conversation first");
    });

    it("says the catalog was unreachable when the engine does not answer", async () => {
      const { ctx, postMessage } = fallThroughContext({
        catalogError: new Error("API error 500: no catalog"),
      });
      await new SlashCommandHandler(ctx).handle("/nonexistent", "");

      const errMsg = postMessage.mock.calls.find((c: any) => c[0].type === "error");
      expect(errMsg).toBeDefined();
      expect(errMsg![0].message).toContain("Engine command catalog unavailable");
    });

    it("refuses a plugin command with no conversation to run it in", async () => {
      const { ctx, postMessage } = fallThroughContext({
        catalog: [
          catalogEntry({
            name: "demo-plugin-cmd",
            kind: "extension",
            binding: "extension",
            registration_id: "abc123",
          }),
        ],
        currentThread: null,
      });
      await new SlashCommandHandler(ctx).handle("/demo-plugin-cmd", "");

      expect(ctx.api.runThreadCommand).not.toHaveBeenCalled();
      const errMsg = postMessage.mock.calls.find((c: any) => c[0].type === "error");
      expect(errMsg![0].message).toContain("open a thread first");
    });

    it("resolves engine aliases to the canonical command", async () => {
      const { ctx, postMessage } = fallThroughContext({
        catalog: [
          catalogEntry({ name: "workflow", aliases: ["wf"], usage: "/workflow [objective]" }),
        ],
      });
      await new SlashCommandHandler(ctx).handle("/wf", "");

      const infoMsg = postMessage.mock.calls.find((c: any) => c[0].type === "info");
      expect(infoMsg![0].message).toContain("/workflow — engine command (builtin)");
    });

    it("starts a new conversation on /new", async () => {
      const ctx = createContext();
      await new SlashCommandHandler(ctx).handle("/new", "");

      expect(ctx.startNewThread).toHaveBeenCalled();
    });

    it("lists configured hooks read-only", async () => {
      const ctx = createContext();
      (ctx.api.listHooks as any).mockResolvedValue({
        workspace: "/workspace",
        enabled: true,
        hooks: [
          {
            name: "notify",
            event: "turn.completed",
            command: "say done",
            background: true,
            timeout_secs: 30,
            source: "global",
          },
        ],
        problems: ["one bad hook was skipped"],
      });
      await new SlashCommandHandler(ctx).handle("/hooks", "");

      const infoMsg = (ctx.postMessage as any).mock.calls.find((c: any) => c[0].type === "info");
      expect(infoMsg![0].message).toContain("turn.completed");
      expect(infoMsg![0].message).toContain("one bad hook was skipped");
    });

    it("says hooks are disabled instead of listing none", async () => {
      const ctx = createContext();
      (ctx.api.listHooks as any).mockResolvedValue({
        workspace: "/workspace",
        enabled: false,
        hooks: [],
        problems: [],
      });
      await new SlashCommandHandler(ctx).handle("/hooks", "");

      const infoMsg = (ctx.postMessage as any).mock.calls.find((c: any) => c[0].type === "info");
      expect(infoMsg![0].message).toContain("disabled");
    });

    it("lists background shell jobs and resolves a cancel by job id prefix", async () => {
      const ctx = createContext();
      (ctx.api.listJobs as any).mockResolvedValue({
        jobs: [
          {
            id: "call-1",
            job_id: "job-abcdef123456",
            command: "npm test",
            cwd: "/workspace",
            status: "running",
            background: true,
            exit_code: null,
            elapsed_ms: 4200,
            stdout_tail: "",
            stderr_tail: "",
            stdin_available: false,
            stale: false,
            thread_id: "thread-9",
            owner: "agent",
          },
        ],
      });
      const handler = new SlashCommandHandler(ctx);
      await handler.handle("/jobs", "");
      const listMsg = (ctx.postMessage as any).mock.calls.find((c: any) => c[0].type === "info");
      expect(listMsg![0].message).toContain("npm test");

      await handler.handle("/jobs", "cancel job-abc");
      expect(ctx.api.killThreadJob).toHaveBeenCalledWith("thread-9", "job-abcdef123456");
    });

    it("refuses /jobs cancel with no id instead of matching the first job", async () => {
      const ctx = createContext();
      (ctx.api.listJobs as any).mockResolvedValue({
        jobs: [
          {
            id: "call-1",
            job_id: "job-abcdef123456",
            command: "npm test",
            cwd: "/workspace",
            status: "Running",
            background: true,
            exit_code: null,
            elapsed_ms: 4200,
            stdout_tail: "",
            stderr_tail: "",
            stdin_available: false,
            stale: false,
            thread_id: "thread-9",
            owner: "agent",
          },
        ],
      });
      const handler = new SlashCommandHandler(ctx);
      await handler.handle("/jobs", "cancel");

      // An empty prefix would match every job; the guard keeps it from
      // killing one the user never named.
      expect(ctx.api.killThreadJob).not.toHaveBeenCalled();
      const errMsg = (ctx.postMessage as any).mock.calls.find((c: any) => c[0].type === "error");
      expect(errMsg![0].message).toContain("/jobs cancel <id>");
    });

    it("renders a PascalCase engine status and an unknown job id honestly", async () => {
      const ctx = createContext();
      (ctx.api.listJobs as any).mockResolvedValue({
        jobs: [
          {
            id: "call-1",
            job_id: "job-abcdef123456",
            command: "npm test",
            cwd: "/workspace",
            status: "Running",
            background: true,
            exit_code: null,
            elapsed_ms: 4200,
            stdout_tail: "",
            stderr_tail: "",
            stdin_available: false,
            stale: false,
            thread_id: "thread-9",
            owner: "agent",
          },
        ],
      });
      const handler = new SlashCommandHandler(ctx);
      await handler.handle("/jobs", "");
      const listMsg = (ctx.postMessage as any).mock.calls.find((c: any) => c[0].type === "info");
      expect(listMsg![0].message).toContain("[running]");
      expect(listMsg![0].message).toContain("⟳");

      await handler.handle("/jobs", "show job-zzz");
      const errMsg = (ctx.postMessage as any).mock.calls.find((c: any) => c[0].type === "error");
      expect(errMsg![0].message).toContain("No job matches");
    });

    it("sends /automation down the automations flow /jobs used to own", async () => {
      const ctx = createContext();
      await new SlashCommandHandler(ctx).handle("/automation", "list");

      // The automations handler is reached through the same code path: a
      // listAutomations call is its fingerprint.
      expect(ctx.api.listAutomations).toHaveBeenCalled();
    });

    it("accepts the engine's full effort set on /reasoning", async () => {
      const ctx = createContext();
      const handler = new SlashCommandHandler(ctx);
      await handler.handle("/reasoning", "xhigh");
      expect(vscodeState.configValues.get("reasoningEffort")).toBe("xhigh");

      // `none` is the engine's alias for `off`; storing it verbatim would
      // read back as "off" in the TUI and look like the two surfaces disagree.
      await handler.handle("/reasoning", "none");
      expect(vscodeState.configValues.get("reasoningEffort")).toBe("off");

      await handler.handle("/reasoning", "ultra");
      expect(vscodeState.configValues.get("reasoningEffort")).toBe("ultra");
    });

    it("still rejects a reasoning value the engine does not know", async () => {
      const ctx = createContext();
      await new SlashCommandHandler(ctx).handle("/reasoning", "blast");

      expect(vscodeState.configValues.get("reasoningEffort")).toBe("auto");
      const infoMsg = (ctx.postMessage as any).mock.calls.find(
        (c: any) => c[0].type === "info" && c[0].message.includes("xhigh")
      );
      expect(infoMsg).toBeDefined();
    });

    it("lists delegated agent runs read-only", async () => {
      const ctx = createContext();
      (ctx.api.listAgentRuns as any).mockResolvedValue({
        runs: [
          {
            spec: {
              worker_id: "w-1",
              run_id: "r-1",
              parent_run_id: null,
              session_name: "reviewer",
              objective: "review the diff",
              role: "reviewer",
            },
            status: "completed",
            latest_message: "found two issues",
            result_summary: null,
            error: null,
          },
        ],
      });
      await new SlashCommandHandler(ctx).handle("/subagents", "");

      const infoMsg = (ctx.postMessage as any).mock.calls.find((c: any) => c[0].type === "info");
      expect(infoMsg![0].message).toContain("reviewer");
      expect(infoMsg![0].message).toContain("found two issues");
    });

    it("executes a builtin engine command through the builtin route when one is open", async () => {
      // /modeldb: a real engine builtin the GUI neither handles nor lists —
      // /system would never reach the fall-through (the GUI owns it).
      const { ctx, runBuiltinCommand, postMessage } = fallThroughContext({
        catalog: [
          {
            name: "modeldb",
            aliases: [],
            summary: "System prompt",
            usage: "/system",
            subcommands: [],
            takes_arguments: false,
            requires_argument: false,
            requires_required_argument: false,
            composer_wants_trailing_space: false,
            palette_runs_directly: true,
            show_in_empty_discovery: true,
            kind: "builtin",
            binding: "host",
            hidden: false,
          },
        ],
        currentThread: { id: "thread-1", workspace: "/workspace" },
      });
      (runBuiltinCommand as any).mockResolvedValue({
        name: "modeldb",
        text: "model database: 3 routes",
        is_error: false,
        text_only: true,
      });
      await new SlashCommandHandler(ctx).handle("/modeldb", "");

      expect(runBuiltinCommand).toHaveBeenCalledWith("thread-1", "modeldb", undefined);
      const infoMsg = postMessage.mock.calls.find(
        (c: any) => c[0].type === "info" && c[0].message === "model database: 3 routes"
      );
      expect(infoMsg).toBeDefined();
    });

    it("falls back to the descriptive answer on an engine without the builtin route", async () => {
      const { ctx, runBuiltinCommand, postMessage } = fallThroughContext({
        catalog: [
          {
            name: "fleet",
            aliases: [],
            summary: "Fleet control surface",
            usage: "/fleet [members|setup|teams|workers|help]",
            subcommands: [],
            takes_arguments: false,
            requires_argument: false,
            requires_required_argument: false,
            composer_wants_trailing_space: false,
            palette_runs_directly: true,
            show_in_empty_discovery: true,
            kind: "builtin",
            binding: "host",
            hidden: false,
          },
        ],
        currentThread: { id: "thread-1", workspace: "/workspace" },
      });
      (runBuiltinCommand as any).mockRejectedValue(
        new Error("API error 404: no remotely executable builtin command 'fleet'")
      );
      await new SlashCommandHandler(ctx).handle("/fleet", "");

      const infoMsg = postMessage.mock.calls.find(
        (c: any) => c[0].type === "info" && c[0].message.includes("/fleet [members|setup|teams|workers|help]")
      );
      expect(infoMsg).toBeDefined();
      expect(infoMsg![0].message).toContain("no remote builtin route");
    });

    it("surfaces a new-enough engine's refusal reason instead of the fallback", async () => {
      const { ctx, runBuiltinCommand, postMessage } = fallThroughContext({
        catalog: [
          {
            name: "advisor",
            aliases: [],
            summary: "Advisor telemetry",
            usage: "/advisor [on|off|status]",
            subcommands: [],
            takes_arguments: false,
            requires_argument: false,
            requires_required_argument: false,
            composer_wants_trailing_space: false,
            palette_runs_directly: true,
            show_in_empty_discovery: true,
            kind: "builtin",
            binding: "host",
            hidden: false,
          },
        ],
        currentThread: { id: "thread-1", workspace: "/workspace" },
      });
      (runBuiltinCommand as any).mockRejectedValue(
        new Error("API error 409: this thread has no live context estimate yet; send a message first")
      );
      await new SlashCommandHandler(ctx).handle("/advisor", "");

      const errMsg = postMessage.mock.calls.find((c: any) => c[0].type === "error");
      expect(errMsg).toBeDefined();
      expect(errMsg![0].message).toContain("no live context estimate");
    });

    it("appends the engine-only builtin list to /help, skipping commands the GUI owns", async () => {
      const { ctx, postMessage } = fallThroughContext({
        catalog: [catalogEntry(), catalogEntry({ name: "clear" })],
      });
      await new SlashCommandHandler(ctx).handle("/help", "");

      const infoMsg = postMessage.mock.calls.find(
        (c: any) => c[0].type === "info" && String(c[0].message).includes("Engine commands")
      );
      expect(infoMsg).toBeDefined();
      expect(infoMsg![0].message).toContain("/fleet — /fleet [members|setup|teams|workers|help]");
      expect(infoMsg![0].message).not.toContain("/clear — ");
    });
  });
});

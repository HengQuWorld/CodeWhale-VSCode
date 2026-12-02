import { describe, it, expect, vi } from "vitest";
import { getWebviewHtml, WebviewTranslations } from "./webview-html";
import { ACTIVITY_SECTION_KEYS } from "./webview-js-sidebar";
import { SIDEBAR_PANEL_MAX_WIDTH, SIDEBAR_PANEL_MIN_WIDTH } from "./webview-css";

// Mock vscode since webview-html.ts imports it
vi.mock("vscode", () => ({
  Uri: {
    file: (p: string) => ({ fsPath: p }),
    joinPath: (...args: string[]) => ({ fsPath: args.join("/") }),
  },
}));

function makeTr(): WebviewTranslations {
  return {
    commandAutomation: "/automation", commandNew: "/new", locale: "en",
    history: "History",
    threads: "Threads",
    sessions: "Sessions",
    tasks: "Tasks",
    work: "Work",
    activity: "Activity",
    agentStatus: "Agent",
    agentStatusTitle: "Open agent panel",
    agentStatusWaiting: "{count} waiting",
    agentStatusWaitingOne: "“{title}” is waiting for your approval or input — click to answer it here",
    agentStatusWaitingMany: "{count} threads need you — click to answer the longest-waiting “{title}”",
    closePanel: "Close panel",
    activityTabHint: "Agent activity",
    activitySectionsTitle: "Sections to show",
    activitySectionsHint: "Untick a section to hide it here — your choice is remembered.",
    activityAllHidden: "Every section is hidden. Open ⚙ above to bring one back.",
    newThread: "New Thread",
    compact: "Compact",
    interrupt: "Interrupt",
    togglePanel: "Toggle Panel",
    send: "Send",
    inputPlaceholder: "Type a message...",
    initializing: "Initializing...",
    ready: "Ready",
    thinking: "Thinking...",
    streaming: "Streaming...",
    processing: "Processing...",
    turnElapsedTitle: "This turn has been running for {duration}",
    turnDurationTooltip: "How long this turn took",
    turnCompletedAt: "finished {time}",
    turnCompletedAtTooltip: "When this turn finished",
    sessionWorked: "worked {duration}",
    sessionWorkedTooltip: "Model work so far: finished turns plus the running one",
    error: "Error",
    toolInterrupted: "interrupted",
    toolTimedOut: "timed out",
    toolKilled: "killed",
    toolExitCode: "exit {code}",
    approvalAwaiting: "Approval Required",
    noConversations: "No conversations",
    threadAttention: "Waiting for your approval or input — click to open",
    threadsNeedsYou: "Needs you",
    threadsRunning: "Running",
    threadsRecent: "Recent",
    threadsLoading: "Loading threads…",
    threadsLoadFailed: "Couldn't load the thread list",
    threadsRetry: "Retry",
    loadingConversation: "Loading conversation…",
    goalBackgroundRun: "Run on a background thread",
    goalBackgroundHint: "Background goals keep working while you chat here.",
    goalBackgroundSection: "Background goals",
    goalResume: "Resume",
    noTasks: "No tasks",
    taskCreate: "New Task",
    taskCreateTitle: "Create Task",
    taskCreatePlaceholder: "Describe the background task...",
    taskCreateSubmit: "Create",
    taskRefresh: "Refresh",
    taskDetails: "Details",
    taskOpenThread: "Open Thread",
    taskAttention: "Attention",
    taskNeedsAttention: "Needs attention",
    taskPendingApprovals: "Pending Approvals",
    taskPendingInputs: "Pending Inputs",
    taskContinueInThread: "Continue in thread",
    approvalRemember: "Always allow calls like this in this conversation",
    approvalRememberRepo: "Always allow calls like this in this whole repository",
    threadsCountPattern: "{n} threads",
    modelLabel: "Model",
    workspaceLabel: "Workspace",
    loadedThreadPattern: "Loaded: {0}",
    contextUsageLabel: "Context",
    contextUsageTooltip: "Model context window: {percent}% used ({used} of {window} tokens)",
    contextUsageTooltipNoWindow: "Model context window: {percent}% used",
    showAllWorkspaces: "Show all workspaces",
    filterCurrentWorkspace: "Current workspace",
    showArchivedSessions: "Show archived sessions",
    hideArchivedSessions: "Hide archived sessions",
    approvalRequired: "Approval required",
    allow: "Allow",
    deny: "Deny",
    thinkingToggle: "Thinking",
    thinkingOpen: "▶ Thinking",
    thinkingClose: "▼ Thinking",
    steerPlaceholder: "Steer the running turn...",
    steerAction: "Guide this turn (Enter)",
    steerNeedsText: "Type a message to guide the running turn",
    steerUnavailablePlaceholder: "A turn is running — this engine cannot take guidance",
    steerBadge: "steer",
    steerBadgeTitle: "Sent as mid-turn steering",
    steerUndelivered: "not delivered",
    steerUndeliveredTitle:
      "The turn ended before the engine committed this guidance, so the model never saw it — send it again",
    modeLabel: "Mode",
    permissionLabel: "Permission",
    scopeThreadLabel: "This thread",
    scopeDefaultLabel: "New threads",
    scopeDefaultTitle: "New conversations start here; this one keeps its own setting.",
    reasoningEffortLabel: "Reasoning",
    providerNeedsLogin: "needs login",
    providerNoKey: "no key configured",
    threadRouteMarker: "this conversation",
    routeMoveTitle: "Move this conversation?",
    routeMoveBody:
      "It runs on {from}. Moving it to {to} (model {model}) keeps the history, but {from} has this conversation cached as a prefix: the next message goes to {to} in full, so it costs more and takes longer to start.",
    routeMoveConfirm: "Move this conversation",
    routeMoveCancel: "Keep it here",
    modelChangeTitle: "Switch this conversation's model?",
    modelChangeBody:
      "It runs on {from}. Switching from {fromModel} to {model} keeps the history, but a cached prefix belongs to one model: the next message is sent whole, so it costs more and takes longer to start.",
    modelChangeConfirm: "Switch the model",
    planApproveButton: "Switch to Act & execute",
    planApproveButtonHint:
      "Switch to Act & execute. Anything you type in the box below first goes with this approval and takes precedence over the plan.",
    welcomeTitle: "CodeWhale",
    welcomeSubtitle: "Your AI coding partner",
    welcomeQuote: "The best way to predict the future is to invent it.",
    welcomeQuoteAuthor: "Alan Kay",
    welcomeSuggestionTitle: "Try asking",
    welcomeSuggestion1: "Explain this code",
    welcomeSuggestion2: "Write a test",
    welcomeSuggestion3: "Find bugs",
    welcomeSuggestion4: "Refactor this",
    noActiveWork: "No active work",
    cancel: "Cancel",
    goal: "Goal",
    checklist: "Checklist",
    strategy: "Strategy",
    completionPct: "0%",
    readyTimedOut: "Ready timed out",
    note: "Note",
    compactionSummaryLabel: "Compaction summary",
    noPreviousMessage: "No previous message",
    justNow: "just now",
    minutesAgoPattern: "{n} min ago",
    hoursAgoPattern: "{n}h ago",
    daysAgoPattern: "{n}d ago",
    commandMode: "/mode",
    commandModel: "/model",
    commandModels: "/models",
    commandReasoning: "/reasoning",
    commandConfig: "/config",
    commandSettings: "/settings",
    commandClear: "/clear",
    commandInterrupt: "/interrupt",
    commandHelp: "/help",
    commandCompact: "/compact",
    commandExit: "/exit",
    commandRename: "/rename",
    commandSave: "/save",
    commandExport: "/export",
    commandContext: "/context",
    commandTokens: "/tokens",
    commandCost: "/cost",
    commandStatus: "/status",
    commandHome: "/home",
    commandWorkspace: "/workspace",
    commandTask: "/task",
    commandJobs: "/jobs",
    commandNote: "/note",
    commandMemory: "/memory",
    commandTrust: "/trust",
    commandVerbose: "/verbose",
    commandTheme: "/theme",
    commandUndo: "/undo",
    commandRetry: "/retry",
    commandShare: "/share",
    commandGoal: "/goal",
    commandSkills: "/skills",
    commandSkill: "/skill",
    commandMcp: "/mcp",
    commandNetwork: "/network",
    commandProvider: "/provider",
    commandQueue: "/queue",
    commandStash: "/stash",
    commandHooks: "/hooks",
    commandSubagents: "/subagents",
    commandAgent: "/agent",
    commandLinks: "/links",
    commandFeedback: "/feedback",
    commandAttach: "/attach",
    commandAnchor: "/anchor",
    commandSessions: "/sessions",
    commandLoad: "/load",
    commandRelay: "/relay",
    commandInit: "/init",
    commandLsp: "/lsp",
    commandReview: "/review",
    commandRestore: "/restore",
    commandRlm: "/rlm",
    commandChange: "/change",
    commandCache: "/cache",
    commandProfile: "/profile",
    commandTranslate: "/translate",
    commandSystem: "/system",
    commandEdit: "/edit",
    commandDiff: "/diff",
    commandStatusline: "/statusline",
    commandLogout: "/logout",
    commandNotAvailableInGui: "Not available in GUI",
    attachFiles: "Attach files",
    removeAttachment: "Remove",
    attachedFileCount: "{n} files attached",
    fileNotSupported: "File type not supported",
    changes: "Changes",
    noFileChanges: "No file changes in this session",
    undoLastTurn: "Undo last turn",
    retryLastTurn: "Retry last turn",
    undoLabel: "Undo",
    retryLabel: "Retry",
    undoUnsupportedTooltip: "Undo not supported",
    retryUnsupportedTooltip: "Retry not supported",
    continueSessionLabel: "Continue",
    continueSessionTooltip: "Open this saved session as a live conversation",
    forkFromTurnLabel: "Branch",
    forkFromTurnTooltip: "Branch from here",
    forkRunning: "Branching this conversation…",
    hostOperationHint: "This is still being created",
    revertUnsupportedTooltip: "Revert not supported",
    fileCreated: "Created",
    fileDeleted: "Deleted",
    fileModified: "Modified",
    viewDiff: "View Diff",
    viewDiffTooltip: "View file diff",
    diffUnavailableTooltip: "The file has changed since this edit, so its diff could not be rebuilt.",
    diffUnavailable: "This change's diff is no longer held, so there is nothing to compare.",
    openFile: "Open File",
    openFileTooltip: "Open file in editor",
    revertFile: "Revert",
    revertFileTooltip: "Revert file changes",
    fileChanges: "File Changes",
    changesCount: "{n} change(s)",
    changeFromCommand: "from the command's workspace span",
    filesCount: "{n} file(s)",
    changeTurnLabel: "Turn {n}",
    turnPromptPinTooltip: "Jump back to this turn's prompt",
    turnPromptNoText: "This prompt has no text",
    transcriptScrollHere: "Scroll here",
    transcriptScrollTop: "To the top",
    transcriptScrollBottom: "To the bottom",
    locateChange: "Locate",
    locateChangeTooltip: "Jump to the tool call card that made this change",
    userInputAwaiting: "Input required",
    userInputQuestionsCount: "{count} questions",
    userInputProgress: "{done}/{total} answered",
    userInputMultiHint: "One choice per question",
    userInputSelected: "selected",
    userInputConfirmSelect: "Confirm {count}",
    userInputConfirmed: "confirmed",
    userInputMultiSelectHint: "Select all that apply",
    searchSessions: "Search",
    searchPlaceholder: "Search sessions...",
    deleteSession: "Delete",
    deleteSessionConfirmTitle: "Delete session?",
    deleteSessionConfirmMessage: 'This will permanently delete the session "{title}". This cannot be undone.',
    deleteSessionConfirmButton: "Delete",
    deleteSessionSuccess: "Session deleted",
    deleteSessionFailed: "Failed to delete session",
    noSearchResults: "No matching sessions",
    sessionForkBadge: "Fork",
    sessionArchivedBadge: "Archived",
    sessionArchivedBadgeTitle:
      "Past the active-session window, so the rail hides it unless you show archived sessions. It opens and continues like any other conversation.",
    forkFromMissing: "Branched from “{source}” — not in this list",
    threadForkFrom: "Branched from “{source}”",
    forkTooltip: "Branched from “{source}”: the branch keeps that conversation up to the point it was cut, and the turns after it stayed behind.",
    forkTooltipPoint: "The conversation it came from had {count} messages at that point.",
    // Agent panel
    agents: "Agents",
    skills: "Skills",
    skillsInstall: "Install",
    skillsInstallPlaceholder: "github:owner/repo",
    skillsInstallProject: "Project",
    skillsInstallGlobal: "Global",
    skillsRefresh: "Refresh",
    skillsEmpty: "No skills installed.",
    skillsActivate: "Activate",
    skillsUpdate: "Update",
    skillsUninstall: "Remove",
    skillsTrust: "Trust",
    skillsAudit: "Audit",
    skillsEnable: "Enable",
    skillsDisable: "Disable",
    skillsArmed: "Skill {name} armed",
    skillsArmedClear: "Cancel",
    skillBadgeTitle: "Carries skill {name}",
    skillsNoActivation: "No activation.",
    skillsNoLifecycle: "No lifecycle.",
    skillsSearchPlaceholder: "Search skills…",
    skillsNoMatch: "No skills match your search.",
    skillsProject: "Project",
    skillsGlobal: "Global",
    skillsBuiltIn: "Built-in",
    mcp: "MCP",
    mcpRefresh: "Refresh",
    mcpAdd: "Add server",
    mcpImports: "Review imports",
    mcpEmpty: "No MCP servers configured.",
    mcpNoManagement: "This engine has no MCP management routes.",
    mcpConnect: "Connect and list tools",
    mcpEnable: "Enable",
    mcpDisable: "Disable",
    mcpRemove: "Remove",
    mcpConnected: "Connected",
    mcpNotConnected: "Not connected",
    mcpAuthRequired: "Needs authentication",
    mcpRequired: "Required",
    mcpManagedElsewhere: "Managed by a project or plugin configuration.",
    mcpGroupProject: "Project",
    mcpGroupGlobal: "Global",
    mcpGroupPlugin: "Plugin",
    mcpGroupOther: "Other",
    mcpToolsTitle: "Tools",
    mcpNoTools: "This server exposes no tools.",
    mcpAddTitle: "Add MCP server",
    mcpFieldName: "Name",
    mcpFieldTransport: "Type",
    mcpFieldCommand: "Command",
    mcpFieldArgs: "Arguments (one per line)",
    mcpFieldUrl: "URL",
    mcpFieldEnv: "Environment variables (KEY=value per line)",
    mcpPasteJson: "Paste JSON",
    mcpPasteFill: "Fill form",
    mcpPasteError: "Not an MCP server JSON.",
    mcpAddSubmit: "Add",
    mcpCancel: "Cancel",
    mcpSuggested: "Suggested",
    mcpImportsTitle: "Import from other tools",
    mcpImportsEmpty: "Nothing to import.",
    mcpImportsProblems: "Some sources could not be read:",
    mcpApprove: "Approve",
    mcpDecline: "Decline",
    mcpImportBlocked: "Blocked at source",
    mcpImportConflict: "Name already in use",
    // Memory panel
    memory: "Memory",
    memoryRefresh: "Refresh",
    memoryEmpty: "No memory yet.",
    memoryNoMatch: "No memory matches this filter.",
    memorySearchPlaceholder: "Search memory…",
    memoryRememberPlaceholder: "Remember a note…",
    memoryRemember: "Remember",
    memoryScopeGlobal: "Global",
    memoryScopeWorkspace: "Workspace",
    memoryScopeSession: "This conversation",
    memoryFilterAll: "All",
    memoryFilterPending: "Pending",
    memoryStatusCandidate: "Candidate",
    memoryStatusActive: "Active",
    memoryStatusStale: "Stale",
    memoryStatusSuperseded: "Superseded",
    memoryStatusRejected: "Rejected",
    memoryApprove: "Approve",
    memoryReject: "Reject",
    memoryForget: "Forget",
    memoryPin: "Pin",
    memoryUnpin: "Unpin",
    memorySuppress: "Exclude",
    memoryUnsuppress: "Include again",
    memoryFreshnessLabel: "Freshness: {value}",
    memoryInContext: "In context",
    memoryNoStore: "This engine has no memory routes.",
    memoryTruncated: "More entries exist.",
    memoryPinnedBadge: "Pinned",
    memorySuppressedBadge: "Excluded",
    memos: "Memos",
    memosRefresh: "Refresh memos",
    memosEmpty: "No parked memos in any conversation.",
    memosOpenThread: "Open this conversation",
    automations: "Automations",
    automationsRefresh: "Refresh automations",
    automationsEmpty: "No scheduled automations.",
    automationsCreate: "New automation",
    automationsCreateTitle: "Create automation",
    automationsNamePlaceholder: "Name",
    automationsPromptPlaceholder: "What should run",
    automationsSourceManual: "Write it",
    automationsSourceMemos: "From a memo",
    automationsMemosEmpty: "No parked memos.",
    automationsMemosPick: "Use this memo",
    automationsPromptFromMemo: "Filled from a memo",
    automationsScheduleLabel: "Schedule",
    automationsPresetDaily: "Daily",
    automationsPresetWeekly: "Weekly",
    automationsPresetHourly: "Hourly",
    automationsPresetOnce: "Once",
    automationsPresetCustom: "Custom",
    automationsTimeLabel: "Time",
    automationsMinuteLabel: "Minute past the hour",
    automationsDayLabels: "Mon,Tue,Wed,Thu,Fri,Sat,Sun",
    automationsRrulePlaceholder: "FREQ=…",
    automationsCreateSubmit: "Create",
    automationsRunNow: "Run now",
    automationsPause: "Pause",
    automationsResume: "Resume",
    automationsDelete: "Delete",
    automationsNextRun: "Next {when}",
    automationsNeverRun: "Never run",
    automationsNotScheduled: "Not scheduled",
    automationsCreated: "Automation created: {name}",
    automationsFailed: "Automation request failed",
    automationsLoadFailed: "Could not read automations.",
    automationsAllowShell: "Allow shell commands",
    automationsRunTriggered: "Automation triggered.",
    automationsCreateNeeds: "Still needed: {fields}",
    automationsFieldName: "a name",
    automationsFieldPrompt: "the content",
    automationsFieldDate: "a date",
    automationsFieldSchedule: "a schedule",
    automationsTimePast: "That moment has passed.",
    automationsDeleteConfirm: "Delete “{name}”?",
    automationsEdit: "Edit",
    automationsEditTitle: "Edit automation",
    automationsUpdateSubmit: "Save",
    automationsUpdated: "Automation updated: {name}",
    automationsUpdateConflict: "Changed elsewhere — reopen it.",
    noAgentRuns: "No agent runs",
    agentStatusQueued: "Queued",
    agentStatusStarting: "Starting",
    agentStatusRunning: "Running",
    agentStatusWaitingForUser: "Waiting for input",
    agentStatusModelWait: "Waiting for model",
    agentStatusRunningTool: "Running tool",
    agentStatusCompleted: "Completed",
    agentStatusFailed: "Failed",
    agentStatusCancelled: "Cancelled",
    agentStatusInterrupted: "Interrupted",
    agentObjective: "Objective",
    agentModel: "Model",
    agentSteps: "Steps",
    agentResult: "Result",
    agentError: "Error",
    agentRole: "Role",
    agentArtifacts: "Artifacts",
    agentUsage: "Token usage",
    agentStartTime: "Started",
    agentCreatedAt: "Created",
    agentElapsed: "Elapsed",
    agentDuration: "Duration",
    agentSpawned: "Spawned",
    agentDelegating: "Delegating",
    agentFanout: "Fan-out",
    // Fleet panel
    fleet: "Fleet",
    noFleetRuns: "No Fleet runs",
    fleetWorkers: "Workers",
    fleetTasks: "Tasks",
    fleetReceipts: "Receipts",
    fleetStart: "Start",
    fleetStop: "Stop",
    fleetRestart: "Restart",
    fleetStatus: "Status",
    fleetAttempts: "Attempts",
    fleetScore: "Score",
    fleetViewReply: "View reply",
    fleetTaskInstructions: "Prompt",
    fleetNewFromRun: "New from this run",
    fleetNewFromRunHint: "Prefill the create dialog with this run's roles and tasks",
    fleetEvFilterIssues: "Issues",
    fleetEvFilterProgress: "Progress",
    fleetEvFilterAll: "All",
    fleetTaskFailure: "Failure",
    fleetEvRunCreated: "Run created",
    fleetEvRunStatus: "Run status",
    fleetEvEnqueued: "Task enqueued",
    fleetEvLeased: "Task leased",
    fleetEvTerminal: "Task ended",
    fleetEvReceipt: "Receipt",
    fleetEvHeartbeat: "Heartbeat",
    fleetEvAlert: "Alert",
    fleetInterrupt: "Interrupt",
    fleetStEnqueued: "Enqueued",
    fleetStLeased: "Leased",
    fleetStCompleted: "Completed",
    fleetStFailed: "Failed",
    fleetStCancelled: "Cancelled",
    fleetStUnknown: "Unknown",
    fleetStOnline: "Online",
    fleetStBusy: "Busy",
    fleetStOffline: "Offline",
    fleetStUnhealthy: "Unhealthy",
    fleetStDraining: "Draining",
    fleetStRetired: "Retired",
    fleetStQueued: "Queued",
    fleetStPending: "Pending",
    fleetStRunning: "Running",
    fleetStPaused: "Paused",
    fleetStEnqueuedHint: "Queued — waiting for a worker to pick it up",
    fleetLatestMessage: "Latest message",
    fleetNoWorkers: "No workers yet",
    fleetNoTasks: "No tasks yet",
    fleetNoReceipts: "No receipts yet",
    fleetRunId: "Run",
    fleetTaskCount: "Tasks",
    fleetWorkerCount: "Workers",
    fleetCreate: "Create Fleet run",
    fleetCreateDesc: "Launch several agents in parallel. Step 1: fill in basics · Step 2: declare roles (who does it) · Step 3: add tasks and pick a role for each (what to do).",
    fleetCreateName: "Name (optional)",
    fleetCreateWorkflowId: "Workflow ID",
    fleetCreateMaxWorkers: "Max workers (optional)",
    fleetCreateRoles: "Roles",
    fleetCreateRolesHint: "Optional: which agent profile this role uses",
    fleetProfileNone: "Default (no profile)",
    fleetCreateStartNow: "Start immediately after creation",
    fleetCreateBasics: "Basics",
    fleetCreateBasicsDesc: "Give this run an optional display name and a unique workflow ID.",
    fleetCreateRolesDesc: "Each role becomes one worker. The optional agent_profile selects which agent configuration backs the role.",
    fleetCreateTasksDesc: "Each task is assigned to one role. Every declared role must be used by at least one task.",
    fleetCreateTasks: "Tasks",
    fleetCreateAddRole: "Add role",
    fleetCreateAddTask: "Add task",
    fleetCreateTaskId: "Task ID",
    fleetCreateTaskName: "Task name",
    fleetCreateTaskRole: "Role",
    fleetCreateTaskObjective: "Objective (optional)",
    fleetCreateTaskInstructions: "Instructions",
    fleetCreateRemove: "Remove",
    fleetCreateSubmit: "Create run",
    fleetCreateTokenError: "must be a simple ASCII token",
    fleetCreateDuplicate: "is used more than once in this run",
    // Goal control plane
    goalStatus: "Status",
    goalBudget: "Budget",
    goalTokensUsed: "Tokens used",
    goalTimeUsed: "Time used",
    goalContinuations: "Continuations",
    goalSet: "Set goal",
    goalEdit: "Edit",
    goalComplete: "Complete",
    goalBlock: "Block",
    goalDelete: "Delete",
    goalObjectivePlaceholder: "Describe the objective…",
    goalNoGoal: "No goal set for this thread",
    goalTokenBudgetLabel: "Token budget (optional)",
    goalCreatedAt: "Created",
    goalBudgetTooltip: "Tokens consumed vs. the goal's token budget",
    goalTokensUsedTooltip: "Total tokens consumed while pursuing this goal",
    goalTimeUsedTooltip: "Total active time spent pursuing this goal",
    goalContinuationsTooltip: "How many times this goal has been continued",
    goalBudgetExceeded: "over budget",
    workspaceUntrustedTitle: "This workspace is not trusted",
    workspaceUntrustedBody:
      "Project skills, commands, hooks, MCP servers and project context are skipped until you trust it.",
    workspaceTrustAction: "Trust this workspace",
    workspaceTrustTerminalAction: "Do it in the terminal",
    workspaceTrustDismiss: "Hide",
    queueAction: "Queue as memo — runs only when you choose",
    queueTitle: "Queued memos ({n}) — nothing runs until you pick",
    queueTitleAuto: "Queued memos ({n}) — ⚡ ones run when the turn ends",
    queueClear: "Clear all queued memos",
    queueRunTitle: "Run now",
    queueEditTitle: "Load into the composer",
    queueDropTitle: "Remove from queue",
    queueQueuedInfo: "Parked as a queued memo — nothing runs until you choose ({n} waiting).",
    queueQueuedAutoInfo: "Parked as a queued memo — it runs on its own when the current turn ends ({n} waiting).",
    queueAutoDispatchInfo: "The turn ended — running the automatic memo at the head of the queue.",
    queueAutoOn: "This memo will run when the turn above it ends.",
    queueAutoOff: "This memo now waits for you.",
    queueAutoEnableTitle: "Run this memo automatically when the turn ends",
    queueAutoDisableTitle: "Keep this memo until you run it yourself",
    queueAutoBadge: "auto",
    queueBusyKept: "A turn is still running and this engine cannot take mid-turn guidance, so the memo stays queued. Run it after the turn ends — or stop the turn first.",
    queueAlreadyEmpty: "Queue already empty.",
    queueCleared: "Cleared {n} queued memo(s).",
    queueNotFound: "That queued memo is no longer in the queue — the list may have changed.",
    queueCollapse: "Collapse the queue",
    queueExpand: "Expand the queue",
    queueAttachmentMissing: "Attached file(s) no longer found and left out: {files}",
    queueThreadListHeader: "Memos waiting in {n} other conversation(s) — click one to open it",
    queueDraftTitle: "New chat (draft)",
  };
}

function makeMockWebview() {
  return {
    asWebviewUri: (uri: any) => uri,
  } as any;
}

function makeMockExtensionUri() {
  return { fsPath: "/test/extension" } as any;
}

describe("webview-html.ts assembler", () => {
  it("returns a complete HTML document", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("</html>");
  });

  it("contains CSP header with nonce", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain("style-src 'nonce-");
    expect(html).toContain("script-src 'nonce-");
  });

  it("allows data-url images for attachment previews", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain("img-src data:");
  });

  it("contains CSS from webview-css module", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain("--bg:");
    expect(html).toContain("--fg:");
    expect(html).toContain("#layout");
    expect(html).toContain("#messages");
  });

  it("contains HTML structure with all key elements", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain('id="layout"');
    expect(html).toContain('id="threads-panel"');
    expect(html).toContain('id="sidebar-resize-handle"');
    expect(html).toContain('id="input-resize-handle"');
    expect(html).toContain('id="chat-area"');
    expect(html).toContain('id="messages"');
    expect(html).toContain('id="input-area"');
    expect(html).toContain('id="toolbar"');
    expect(html).toContain('id="settings-bar"');
    expect(html).toContain('id="status"');
    expect(html).toContain('id="ui-tooltip"');
    expect(html).toContain('id="debug-panel"');
  });

  it("makes the transcript focusable without adding it to the tab ring", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    // A selection made in the transcript is only still the document's
    // selection when the host replays a copy if the transcript itself holds
    // focus; VS Code 1.143 otherwise moves focus back to the composer, which
    // collapses the selection and copies nothing. `-1` keeps it out of the tab
    // order, so this adds no keyboard stop.
    expect(html).toContain('<div id="messages" tabindex="-1">');
    expect(html).not.toContain('id="messages" tabindex="0"');
  });

  it("ships the pinned turn prompt inside the transcript's wrapper, hidden", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    // The messages script only shows and fills this bar; if the element is not
    // in the template the whole feature is silently absent, which no runtime
    // test can see (they hand the module its own stand-in element).
    expect(html).toContain('id="turn-context" class="turn-context"');
    expect(html).toContain('id="turn-context-text"');
    expect(html).toContain('id="turn-context-turn"');
    // Hidden in the shipped markup: nothing is pinned until a prompt has
    // scrolled above the transcript's top edge.
    expect(html).toMatch(/id="turn-context"[^>]*\shidden>/);
    expect(html).toContain('title="Jump back to this turn\'s prompt"');
  });

  it("contains sidebar sections", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain('id="sidebar-threads"');
    expect(html).toContain('id="sidebar-work"');
    expect(html).toContain('id="sidebar-tasks"');
    expect(html).toContain('id="sidebar-changes"');
    expect(html).toContain('id="tab-sessions"');
    expect(html).toContain('id="tab-threads-list"');
    expect(html).toContain('id="tab-work"');
    expect(html).toContain('id="tab-tasks"');
    expect(html).toContain('id="tab-changes"');
    expect(html).toContain('id="tab-memory"');
  });

  it("orders the Activity sections as Work, Changes, Memory, Fleet, Tasks, Agents", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    // Changes sits directly under Work: it is the highest-signal section for a
    // running session, so it must not fall below Fleet/Tasks/Agents. Memory
    // follows Changes — what the session changed, then what it learned — and
    // stays above the run-management sections for the same reason.
    const ordered = [
      'sidebar-work',
      'sidebar-changes',
      'sidebar-memory',
      'sidebar-fleet',
      'sidebar-tasks',
      'sidebar-agents',
    ];
    const positions = ordered.map((id) => html.indexOf(`id="${id}"`));
    positions.forEach((pos) => expect(pos).toBeGreaterThan(-1));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("ships the Activity section picker above the sections it governs", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain('id="activity-sections-toggle"');
    expect(html).toContain('id="activity-sections-picker"');
    expect(html).toContain('id="activity-sections-empty"');
    // The picker is the only way back to a hidden section, so it has to sit
    // above the sections and outside every one of them.
    expect(html.indexOf('id="activity-sections-picker"')).toBeLessThan(
      html.indexOf('id="sidebar-work"'),
    );
    expect(html.indexOf('id="activity-sections-empty"')).toBeLessThan(
      html.indexOf('id="sidebar-work"'),
    );
  });

  it("keeps the goal inside the Work panel instead of its own section", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    // The goal used to be a second sidebar section, which duplicated the Work
    // panel's goal row. It is now the Work panel's first slot, and the body
    // below it is the second — so both live under one section.
    expect(html).not.toContain('id="sidebar-goal"');
    expect(html).not.toContain('id="tab-goal"');
    expect(html).toContain('id="work-goal"');
    expect(html).toContain('id="work-body"');
    expect(html).toMatch(/id="tab-work"[\s\S]*id="work-goal"[\s\S]*id="work-body"/);
    // The goal renderer must target that slot, not a container of its own.
    expect(html).toContain("getElementById('work-goal')");
  });

  it("contains input area with all controls", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain('id="input"');
    expect(html).toContain('id="btn-send-stop"');
    expect(html).toContain('id="btn-attach"');
    expect(html).toContain('id="slash-menu"');
    expect(html).toContain('id="attachments-area"');
  });

  it("ships a steer button the composer can offer beside Stop", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    const toolbarStart = html.indexOf('id="input-toolbar"');
    const toolbar = html.slice(toolbarStart, html.indexOf('id="status"'));

    // Two actions, two controls: Stop ends the running turn, this one sends
    // the text into it. Reading order is attach -> guide -> stop.
    expect(toolbar).toContain('id="btn-steer"');
    expect(toolbar).toContain('btn-icon-steer');
    expect(toolbar.indexOf('id="btn-attach"')).toBeLessThan(toolbar.indexOf('id="btn-steer"'));
    expect(toolbar.indexOf('id="btn-steer"')).toBeLessThan(
      toolbar.indexOf('id="btn-send-stop"')
    );
    // It ships hidden: the input module reveals it only while a turn that can
    // take guidance is running, so an idle composer is unchanged.
    expect(toolbar).not.toContain('is-active');
  });

  it("stacks the composer's textarea above a bottom toolbar", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    const boxStart = html.indexOf('id="input-box"');
    const toolbarStart = html.indexOf('id="input-toolbar"');
    const composer = html.slice(boxStart, toolbarStart);
    const toolbar = html.slice(toolbarStart, html.indexOf('id="status"'));

    // The textarea sits inside the composer, above the toolbar.
    expect(boxStart).toBeGreaterThan(-1);
    expect(composer).toContain('id="input"');
    expect(composer).not.toContain('id="btn-attach"');
    // Attach comes first (left) and send last (far right) in the toolbar.
    expect(toolbar).toContain('id="btn-attach"');
    expect(toolbar).toContain('id="btn-send-stop"');
    expect(toolbar.indexOf('id="btn-attach"')).toBeLessThan(
      toolbar.indexOf('id="btn-send-stop"')
    );
  });

  it("drags the textarea's own height within the CSS bounds", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());

    // The handle sizes the textarea rather than the whole area: the composer
    // follows it, and text past that height scrolls inside the box.
    expect(html).toContain("var MIN_INPUT_HEIGHT = 52;");
    expect(html).toContain("var MAX_INPUT_HEIGHT = 340;");
    expect(html).toContain("inputEl.style.height = newHeight + 'px';");
    expect(html).not.toContain("function minAreaHeight()");
  });

  it("keeps the send control icon-only", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());

    // A plane for send, a square for stop, and no text labels left over.
    expect(html).toContain("btn-icon-send");
    expect(html).toContain("btn-icon-stop");
    expect(html).not.toContain("btn-text-send");
    expect(html).not.toContain("btn-text-stop");
  });

  it("contains toolbar buttons", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain('id="btn-new-thread"');
    expect(html).toContain('id="btn-threads"');
    expect(html).toContain('id="btn-compact"');
    expect(html).toContain('id="btn-undo"');
    expect(html).toContain('id="btn-retry"');
  });

  it("injects translation strings into HTML", () => {
    const tr = makeTr();
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), tr);
    expect(html).toContain(tr.sessions);
    expect(html).toContain(tr.threads);
    expect(html).toContain(tr.send);
    expect(html).toContain(tr.inputPlaceholder);
    expect(html).toContain(tr.initializing);
    expect(html).toContain(tr.newThread);
    expect(html).toContain(tr.compact);
    expect(html).toContain(tr.interrupt);
  });

  it("contains shared state initialization script", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain("acquireVsCodeApi");
    expect(html).toContain("window.__wvVscode");
    expect(html).toContain("window.__wvDiffStore");
    expect(html).toContain("window.__wvDiffIdCounter");
    expect(html).toContain("window.__wvApiCapabilities");
    expect(html).toContain("window.__wvSidebar");
  });

  it("includes all module scripts (shared state + modules = 12)", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    const scriptCount = (html.match(/<script nonce=/g) || []).length;
    expect(scriptCount).toBe(12);
  });

  it("drags the sidebar width with hardened listeners and persists it", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());

    // Restored handle wired to the threads panel, sized with rAF-throttled
    // writes, freed on mouseleave/blur, and persisted across sessions.
    expect(html).toContain("getElementById('sidebar-resize-handle')");
    expect(html).toContain("getElementById('threads-panel')");
    expect(html).toContain("window.addEventListener('mousemove', onMouseMove)");
    expect(html).toContain("window.addEventListener('mouseleave', onMouseUp)");
    expect(html).toContain("window.addEventListener('blur', onMouseUp)");
    expect(html).toContain("requestAnimationFrame");
    expect(html).toContain("cancelAnimationFrame");
    expect(html).toContain("localStorage.getItem('codewhale:sidebarWidth')");
    expect(html).toContain("localStorage.setItem('codewhale:sidebarWidth'");
    expect(html).toContain("panel.style.width = newWidth + 'px';");
  });

  it("clamps the width it restores and drags to the sheet's own bounds", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());

    // One set of numbers for the panel's floor and ceiling, shared with the
    // stylesheet that bounds the panel by the room (see webview-css.ts): the
    // script decides what may be written, the sheet what may be drawn, and both
    // have to agree on where that is.
    expect(html).toContain(`w >= ${SIDEBAR_PANEL_MIN_WIDTH} && w <= ${SIDEBAR_PANEL_MAX_WIDTH}`);
    expect(html).toContain(`if (newWidth < ${SIDEBAR_PANEL_MIN_WIDTH}) newWidth = ${SIDEBAR_PANEL_MIN_WIDTH};`);
    expect(html).toContain(`if (newWidth > ${SIDEBAR_PANEL_MAX_WIDTH}) newWidth = ${SIDEBAR_PANEL_MAX_WIDTH};`);
  });

  it("adopts the width on screen when a drag ends", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());

    // The drag counts from where the grip started, so past the point where the
    // sheet stops the panel it asks for widths that are never drawn. Saving that
    // request would reopen the panel — in a window with the room for it — wider
    // than the width the user left behind, which is the width the store now
    // contradicts. The drawn width is the one adopted into the style and the
    // store, so what is remembered is what was there.
    expect(html).toContain("var finalWidth = Math.round(panel.getBoundingClientRect().width);");
    expect(html).toContain("panel.style.width = finalWidth + 'px';");
    expect(html).toContain("localStorage.setItem('codewhale:sidebarWidth', String(finalWidth));");
  });

  it("contains utilities module output", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain("window.__wvEscapeHtml");
    expect(html).toContain("window.__wvFormatRelativeTime");
    expect(html).toContain("window.__wvI18n");
  });

  it("embeds the plan-approve tooltip that states the input option", () => {
    const tr = makeTr();
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), tr);
    // The hint has to survive the JSON embedding: `webviewTranslations()` could
    // drop it while `WebviewTranslations` still declared it, and the button
    // would then render a tooltip reading "undefined".
    expect(html).toContain(tr.planApproveButtonHint);
  });

  it("contains debug module output", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain("window.__wvDbg");
    expect(html).toContain("window.__wvPostUiProbe");
  });

  it("contains tooltip module output", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain("function showTooltipForTarget");
    expect(html).toContain("function hideTooltip");
  });

  it("contains sidebar module output", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain("function renderSessions");
    expect(html).toContain("function renderThreads");
    expect(html).toContain("function renderTasks");
    expect(html).toContain("function renderWork");
    expect(html).toContain("window.__wvSidebar = {");
  });

  it("contains messages module output", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain("function addMessage");
    expect(html).toContain("function renderToolCall");
    expect(html).toContain("window.__wvMessages = {");
  });

  it("contains input module output", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain("function sendMessage");
    expect(html).toContain("slashMenuOpen");
  });

  it("contains event handler module output", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain("window.addEventListener('message'");
    expect(html).toContain("case 'ready'");
    expect(html).toContain("case 'addMessage'");
  });

  it("generates unique nonces for each call", () => {
    const html1 = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    const html2 = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    const nonce1 = html1.match(/nonce-([a-zA-Z0-9]{32})/)?.[1];
    const nonce2 = html2.match(/nonce-([a-zA-Z0-9]{32})/)?.[1];
    expect(nonce1).toBeTruthy();
    expect(nonce2).toBeTruthy();
    expect(nonce1).not.toBe(nonce2);
  });

  it("handles zh-cn locale", () => {
    const tr = makeTr();
    tr.locale = "zh-cn";
    tr.sessions = "会话";
    tr.threads = "线程";
    tr.send = "发送";
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), tr);
    expect(html).toContain("会话");
    expect(html).toContain("线程");
    expect(html).toContain("发送");
    expect(html).toContain("var __locale = 'zh-cn'");
  });

  it("sidebar state has all required fields", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain("sessions: []");
    expect(html).toContain("activeSessionId: null");
    expect(html).toContain("threads: []");
    expect(html).toContain("activeThreadId: null");
    expect(html).toContain("showAllWorkspaces: false");
    expect(html).toContain("showArchivedSessions: false");
    expect(html).toContain("sidebarTab: 'sessions'");
    expect(html).toContain("workState:");
    expect(html).toContain("renderSessions:");
    expect(html).toContain("renderThreads:");
    expect(html).toContain("renderTasks:");
    expect(html).toContain("renderWork:");
    expect(html).toContain("switchSidebarTab:");
  });

  it("gives the archive toggle an element for the script to bind to", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    // The sidebar resolves this id while the IIFE loads: a template that lost
    // the element would throw there and take the panel's whole script block
    // down, so the two halves are asserted together.
    expect(html).toContain('id="archive-filter-toggle"');
    expect(html).toContain("getElementById('archive-filter-toggle')");
    // Hidden by default: archived records are the exception the reader opts
    // into, not the set the rail starts from.
    expect(html).toContain('id="archive-filter-toggle" role="button" tabindex="0"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('title="Show archived sessions"');
  });

  it("API capabilities default to all false", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain("saveSession: false");
    expect(html).toContain("undoLastTurn: false");
    expect(html).toContain("retryLastTurn: false");
    expect(html).toContain("revertFileChange: false");
  });

  it("contains task detail overlay element", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain('id="task-detail-overlay"');
  });

  it("contains settings bar with mode, model, reasoning", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain('id="current-mode"');
    expect(html).toContain('id="current-model"');
    expect(html).toContain('id="current-reasoning"');
  });

  it("renders the TUI mode roster (Act / Plan / Operate) and the permission posture", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain('id="dropdown-mode"');
    expect(html).toContain('data-value="agent"');
    expect(html).toContain('data-value="plan"');
    expect(html).toContain('data-value="operate"');
    expect(html).toContain('>Act<');
    expect(html).toContain('>Plan<');
    expect(html).toContain('>Operate<');
    // `yolo` is a compatibility alias, never a visible mode.
    expect(html).not.toContain('data-value="yolo"');

    expect(html).toContain('id="current-posture"');
    expect(html).toContain('id="dropdown-posture"');
    expect(html).toContain('data-value="ask"');
    expect(html).toContain('data-value="auto_review"');
    expect(html).toContain('data-value="full_access"');
    expect(html).toContain('>Auto-Review<');
    expect(html).toContain('>Full Access<');
  });

  it("offers the mode and permission roster under both scopes", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());

    // Each roster appears twice: once for this thread, once as the startup
    // default new threads inherit. The scope is on the item so a click can be
    // addressed to one of them instead of inferred.
    expect(html).toContain("This thread");
    expect(html).toContain("New threads");
    for (const scope of ["thread", "default"]) {
      for (const value of ["agent", "plan", "operate", "ask", "auto_review", "full_access"]) {
        expect(html).toContain(`data-scope="${scope}" data-value="${value}"`);
      }
    }
    // The label alone does not say what the second group changes, so it carries
    // a title.
    expect(html).toContain("New conversations start here");
  });

  it("contains status bar with status text and stats", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain('id="status-text"');
    expect(html).toContain('id="status-stats"');
  });

  it("contains the agent panel toggle", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain('id="agent-panel-toggle"');
  });

  it("contains workspace filter toggle", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain('id="workspace-filter-toggle"');
  });

  it("contains sidebar tab buttons", () => {
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    expect(html).toContain('id="tab-sessions-btn"');
    expect(html).toContain('id="tab-threads-btn"');
  });

  it("draws a section and a header for every Activity section key", () => {
    // The script walks ACTIVITY_SECTION_KEYS to hide a section, to fold it and
    // to bind the header that folds it, and it skips an element it cannot find
    // — silently. So the ids the template writes have to answer to those keys:
    // a renamed header would otherwise be a section that quietly stops folding.
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    for (const key of ACTIVITY_SECTION_KEYS) {
      expect(html).toContain(`id="sidebar-${key}"`);
      expect(html).toContain(`id="${key}-section-toggle"`);
    }
  });

  it("ships the workspace-trust banner hidden, with the ids its script binds", () => {
    // The banner is the panel's only surface for the engine's project-workspace
    // trust. It must arrive hidden — an empty amber bar on every load would be
    // worse than none — and every button the event handler binds has to exist,
    // because a missing one is a click that silently does nothing.
    const html = getWebviewHtml(makeMockWebview(), makeMockExtensionUri(), makeTr());
    const banner = html.slice(html.indexOf('id="workspace-trust-banner"'));
    expect(banner).toContain('hidden');
    expect(html).toContain('id="workspace-trust-banner"');
    expect(html).toContain('id="workspace-trust-grant"');
    expect(html).toContain('id="workspace-trust-terminal"');
    expect(html).toContain('id="workspace-trust-dismiss"');
    // The copy travels with the markup, not baked into the script.
    expect(html).toContain("This workspace is not trusted");
    expect(html).toContain("Trust this workspace");
  });
});

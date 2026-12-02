import * as vscode from "vscode";

// ── Translation data ──

interface Translations {
  locale: string; // "en" or "zh-cn"
  history: string;
  threads: string;
  sessions: string;
  tasks: string;
  work: string;
  activity: string;
  agentStatus: string;
  agentStatusTitle: string;
  /** Chip suffix while other threads wait on the user: "{count} waiting". */
  agentStatusWaiting: string;
  /** Chip tooltip with one waiting thread; `{title}` names the thread the
   *  click expands, and the answer is given where the click lands. */
  agentStatusWaitingOne: string;
  /** Chip tooltip with several waiting threads; `{count}` threads need you and
   *  `{title}` names the longest-waiting one the click expands. */
  agentStatusWaitingMany: string;
  closePanel: string;
  activityTabHint: string;
  /** Activity tab's section picker: the ⚙ button's tooltip and the heading of
   *  the list it opens. */
  activitySectionsTitle: string;
  /** Activity tab's section picker: what unticking a box does, and that the
   *  choice outlives the reload. */
  activitySectionsHint: string;
  /** Activity tab, shown once every section is hidden: the picker above it is
   *  the only way back, so the message has to point at it. */
  activityAllHidden: string;
  newThread: string;
  compact: string;
  interrupt: string;
  /** Toolbar panel toggle (📋): what the panel holds, and the fact that a
   *  thread waiting on the user is answered inside it. */
  togglePanel: string;
  send: string;
  inputPlaceholder: string;
  initializing: string;
  ready: string;
  thinking: string;
  streaming: string;
  processing: string;
  /** Status bar's live clock while a turn runs; `{duration}` is the elapsed
   *  time, filled in by the webview on each tick. */
  turnElapsedTitle: string;
  /** Tooltip on a finished answer's duration reading. */
  turnDurationTooltip: string;
  /** The completion stamp on a finished answer's meta line; `{time}` is a
   *  local date and clock time, filled in by the webview. */
  turnCompletedAt: string;
  /** Tooltip on that completion stamp. */
  turnCompletedAtTooltip: string;
  /** Status bar's session total: model work across finished turns, plus the
   *  running turn. `{duration}` is filled in by the webview. */
  sessionWorked: string;
  sessionWorkedTooltip: string;
  error: string;
  /** Fallback for a failed turn the runtime recorded no reason for: the
   *  failure itself is still the user's business, so it is said rather than
   *  letting the conversation stop without a word. */
  turnFailed: string;
  /** A tool row whose call was cut off before it answered. It did not fail —
   *  the user stopped the turn, or a newer turn superseded it — and a row that
   *  says "error" for both teaches the reader to distrust the red dot. */
  toolInterrupted: string;
  /** The shell's own terminal statuses on a call that produced no result. */
  toolTimedOut: string;
  toolKilled: string;
  /** A command's exit code, drawn beside a failed call: `{code}` is the
   *  engine's number. Only shown when the engine recorded one. */
  toolExitCode: string;
  approvalAwaiting: string;
  /** Checkbox label on an approval: allowing with it records a *session grant*
   *  scoped to the tool and its argument class for this conversation, and it
   *  deliberately does not move the thread's posture (runtime_threads.rs, the
   *  session-grant path). The wording names that scope — promising the whole
   *  thread, or a per-tool memory that outlives the conversation, would both
   *  describe something the runtime does not do. */
  approvalRemember: string;
  /** Second box on an approval: allowing with this one records the standing
   *  rule for this whole repository (`remember_scope: "workspace"`) instead
   *  of only this conversation. The engine writes it into the user's
   *  `permissions.toml` rules, so a later call in the same repo — in any
   *  conversation — stops asking. Ticking it implies the conversation grant. */
  approvalRememberRepo: string;
  userInputRequired: string;
  userInputAwaiting: string;
  /** Bar header when one request carries several questions: "{count}
   *  questions". The count is the point — a two-question bar otherwise reads
   *  as one question with two groups of buttons. */
  userInputQuestionsCount: string;
  /** Running count beside that header: "{done}/{total} answered". */
  userInputProgress: string;
  /** What to do with a multi-question bar: pick one per question, and the
   *  reply is sent once the last one is answered. */
  userInputMultiHint: string;
  /** Set on a question once its option was clicked, before the reply is sent
   *  — the click has to be visible, or the bar looks like it ignored it. */
  userInputSelected: string;
  /** A multi-select question's commit button: "{count} picked, confirm". The
   *  count is part of the label because the button is the only thing that says
   *  how many ticks are riding on it. */
  userInputConfirmSelect: string;
  /** That button once the question is committed: what was sent. */
  userInputConfirmed: string;
  /** Under a multi-select question: a click ticks rather than answers. */
  userInputMultiSelectHint: string;
  noConversations: string;
  threadAttention: string;
  threadsNeedsYou: string;
  threadsRunning: string;
  threadsRecent: string;
  /** Rail status while `GET /v1/threads/summary` is in flight. */
  threadsLoading: string;
  /** Rail status when that fetch failed and the user can retry. */
  threadsLoadFailed: string;
  threadsRetry: string;
  /** Shown in the transcript while a conversation is being rebuilt for the
   *  view: the startup restore, a rail click, a fork or a resume. A large
   *  session takes seconds to arrive, and a still welcome page reads as if
   *  the click did nothing. */
  loadingConversation: string;
  turnContinuesInBackground: string;
  backgroundGoalStarted: string;
  backgroundGoalAskHint: string;
  goalBackgroundRun: string;
  goalBackgroundHint: string;
  goalBackgroundSection: string;
  goalResume: string;
  noTasks: string;
  taskCreate: string;
  taskCreateTitle: string;
  taskCreatePlaceholder: string;
  taskCreateSubmit: string;
  taskRefresh: string;
  taskDetails: string;
  taskOpenThread: string;
  taskAttention: string;
  taskNeedsAttention: string;
  taskPendingApprovals: string;
  taskPendingInputs: string;
  taskContinueInThread: string;
  threadsCount: (n: number) => string;
  modelLabel: string;
  workspaceLabel: string;
  modeLabel: string;
  permissionLabel: string;
  scopeThreadLabel: string;
  scopeDefaultLabel: string;
  scopeDefaultTitle: string;
  reasoningEffortLabel: string;
  /** Provider picker suffix: this route's credential slot needs a login. */
  providerNeedsLogin: string;
  /** Provider picker suffix: this route has no key configured. Shown on the
   *  active route, which stays listed even when unconfigured. */
  providerNoKey: string;
  /** Chip suffix while the open conversation runs on a route other than the
   *  one the picker selected (that choice applies to new conversations). */
  threadRouteMarker: string;
  /** Confirmation shown before an open conversation is moved onto the route the
   *  picker just selected, and its price. `{from}`/`{to}` name the routes and
   *  `{model}` the model the target route starts from. */
  routeMoveTitle: string;
  routeMoveBody: string;
  routeMoveConfirm: string;
  routeMoveCancel: string;
  /** The same confirmation for switching an open conversation's model within one
   *  route: `{from}` names the route, `{fromModel}`/`{model}` the models.
   *  A provider caches each model's prefix separately, so the price is the
   *  same. */
  modelChangeTitle: string;
  modelChangeBody: string;
  modelChangeConfirm: string;
  planApproveButton: string;
  planApproveButtonHint: string;
  planApproveProceed: string;
  planApproveWithPrompt: string;
  planApproveModeFailed: string;
  welcomeTitle: string;
  welcomeSubtitle: string;
  welcomeQuote: string;
  welcomeQuoteAuthor: string;
  welcomeSuggestionTitle: string;
  welcomeSuggestion1: string;
  welcomeSuggestion2: string;
  welcomeSuggestion3: string;
  welcomeSuggestion4: string;
  noActiveWork: string;
  cancel: string;
  goal: string;
  checklist: string;
  strategy: string;
  completionPct: string;
  readyTimedOut: string;
  note: string;
  /** Toggle label on the collapsed body of a compaction result (see
   *  `WebviewTranslations`). */
  compactionSummaryLabel: string;
  noPreviousMessage: string;
  justNow: string;
  minutesAgoPattern: string;
  hoursAgoPattern: string;
  daysAgoPattern: string;
  loadedThread: (title: string) => string;
  contextCompacted: string;
  compactFailed: string;
  /** Posted when a manual compaction is accepted, in the conversation window
   *  and on the status bar. Phrased as a completed act ("started") rather than
   *  an ongoing one: the line stays in the transcript after the pass ends, and
   *  "compacting now" would read as a lie next to its own result. */
  contextCompactionStarted: string;
  /** Guidance for a compact click the engine would refuse because the thread
   *  already has a turn running: it names the way out (Stop). */
  compactRefusedActiveTurn: string;
  /** Posted when Compact is clicked with no conversation open. */
  compactNoThread: string;
  sendFailed: string;
  /** Guidance for a send the engine refused because the thread already has a
   *  turn running: it names the way out (Stop) rather than the refusal. */
  sendRefusedActiveTurn: string;
  initFailed: string;
  eventStreamError: string;
  steerNoActiveTurn: string;
  steerUnsupported: string;
  steerFailed: string;
  steerPlaceholder: string;
  /** The composer's steering action, as the button that carries it names
   *  itself (see webview-html.ts). */
  steerAction: string;
  /** The same button while the box is empty. */
  steerNeedsText: string;
  /** What the box says while a turn runs on an engine that cannot steer. */
  steerUnavailablePlaceholder: string;
  steerBadge: string;
  steerBadgeTitle: string;
  /** Composer's queue button: what parking does, and that nothing runs
   *  until the user picks the moment (TUI /queue parity). */
  queueAction: string;
  /** Queue strip title; `{n}` is the parked count, filled in by the webview. */
  queueTitle: string;
  /** The same title while at least one memo is marked automatic: the plain
   *  "nothing runs until you pick" would be wrong then. */
  queueTitleAuto: string;
  /** The strip's clear-all button. */
  queueClear: string;
  /** Row buttons: run this memo now / load it back into the composer /
   *  take it off the queue. */
  queueRunTitle: string;
  queueEditTitle: string;
  queueDropTitle: string;
  /** Posted when a prompt is parked; `{n}` is the queue's new length. */
  queueQueuedInfo: string;
  /** The same, for a memo parked to run itself when the turn above it ends. */
  queueQueuedAutoInfo: string;
  /** Posted as an automatic memo is dispatched by the end of the turn above. */
  queueAutoDispatchInfo: string;
  /** Row switch: the memo waits for the user / runs when the turn ends. */
  queueAutoOn: string;
  queueAutoOff: string;
  /** The switch's tooltip, by the state the row is in now. */
  queueAutoEnableTitle: string;
  queueAutoDisableTitle: string;
  /** The chip that marks an automatic memo on its row. */
  queueAutoBadge: string;
  /** A ▶ on a memo while a turn runs on an engine without steer support:
   *  the memo stays parked, and the message says what the way out is. */
  queueBusyKept: string;
  /** Clear clicked on an already-empty queue. */
  queueAlreadyEmpty: string;
  /** Clear that dropped some memos; `{n}` is how many. */
  queueCleared: string;
  /** The clicked memo is gone (a stale panel, a second window). */
  queueNotFound: string;
  /** The strip's fold control, both states. */
  queueCollapse: string;
  queueExpand: string;
  /** A memo's stored attachment file is gone when it runs or loads back;
   *  `{files}` names what was left out. */
  queueAttachmentMissing: string;
  /** /queue list's whole-workspace summary header; `{n}` is how many
   *  conversations hold memos. */
  queueThreadListHeader: string;
  /** The summary's row for memos parked before any send created a thread. */
  queueDraftTitle: string;
  /** Badge on guidance the runtime dropped before the model saw it. */
  steerUndelivered: string;
  steerUndeliveredTitle: string;
  engineRestarted: string;
  engineRestartFailed: string;
  engineNotRunning: string;
  approvalRequired: string;
  allow: string;
  deny: string;
  thinkingToggle: string;
  thinkingOpen: string;
  thinkingClose: string;
  /** "{n} threads" / "{n} 个会话" — webview JS replaces {n} */
  threadsCountPattern: string;
  /** "Loaded: {0}" / "已加载: {0}" */
  loadedThreadPattern: string;
  /** Status-bar context reading: the label before the percentage, and the
   *  tooltip that spells out the token readings. `{used}` and `{window}` are
   *  absent when the route cannot bound its window, hence the second form. */
  contextUsageLabel: string;
  contextUsageTooltip: string;
  contextUsageTooltipNoWindow: string;
  /** "Show all workspaces" / "显示所有工作区" */
  showAllWorkspaces: string;
  /** "Current workspace only" / "仅当前工作区" */
  filterCurrentWorkspace: string;
  /** The Sessions rail's archive toggle, named by the action it performs:
   *  this is the title while archived records are hidden. */
  showArchivedSessions: string;
  /** The same toggle once archived records are listed. */
  hideArchivedSessions: string;
  // Slash commands
  commandMode: string;
  commandModel: string;
  commandModels: string;
  commandReasoning: string;
  commandConfig: string;
  commandSettings: string;
  commandClear: string;
  commandInterrupt: string;
  commandHelp: string;
  commandCompact: string;
  commandExit: string;
  commandRename: string;
  commandSave: string;
  commandExport: string;
  commandContext: string;
  commandTokens: string;
  commandCost: string;
  commandStatus: string;
  commandHome: string;
  commandWorkspace: string;
  commandTask: string;
  commandJobs: string;
  commandAutomation: string;
  commandNew: string;
  commandNote: string;
  commandMemory: string;
  commandTrust: string;
  commandVerbose: string;
  commandTheme: string;
  commandUndo: string;
  commandRetry: string;
  commandShare: string;
  commandGoal: string;
  commandSkills: string;
  commandSkill: string;
  commandMcp: string;
  commandNetwork: string;
  commandProvider: string;
  commandQueue: string;
  commandStash: string;
  commandHooks: string;
  commandSubagents: string;
  commandAgent: string;
  commandLinks: string;
  commandFeedback: string;
  commandAttach: string;
  commandAnchor: string;
  commandSessions: string;
  commandLoad: string;
  commandRelay: string;
  commandInit: string;
  commandLsp: string;
  commandReview: string;
  commandRestore: string;
  commandRlm: string;
  commandChange: string;
  commandCache: string;
  commandProfile: string;
  commandTranslate: string;
  commandSystem: string;
  commandEdit: string;
  commandDiff: string;
  commandStatusline: string;
  commandLogout: string;
  commandNotAvailableInGui: string;
  attachFiles: string;
  removeAttachment: string;
  attachedFileCount: string;
  fileNotSupported: string;
  imagePasteUnsupported: string;
  imagePasteInvalid: string;
  imagePasteTooLarge: string;
  fileDropTooLarge: string;
  /** A dropped/pasted blob whose bytes the webview could not read at all. */
  fileDropUnreadable: string;
  changes: string;
  noFileChanges: string;
  fileChanges: string;
  changesCount: string;
  filesCount: string;
  /** Marks a change card whose record is a command's workspace span rather
   *  than a file tool's own edit: the difference between the restore points
   *  around that call, which is a net change of a time window. */
  changeFromCommand: string;
  /** Group header for one turn's changes in the Changes panel: "Turn 3". The
   *  number is the turn's ordinal in the session, matching the conversation. */
  changeTurnLabel: string;
  /** Tooltip on the prompt pinned above the transcript: the click jumps back
   *  to the message it names. */
  turnPromptPinTooltip: string;
  /** What the pinned bar says for a prompt that carried no text (an
   *  attachment-only send), so the bar is never blank. */
  turnPromptNoText: string;
  /** The transcript's right-click menu, on the scrollbar: move the view so the
   *  point you right-clicked comes to the top. */
  transcriptScrollHere: string;
  /** ... the first message. */
  transcriptScrollTop: string;
  /** ... the last message. */
  transcriptScrollBottom: string;
  locateChange: string;
  locateChangeTooltip: string;
  viewDiff: string;
  viewDiffTooltip: string;
  diffUnavailableTooltip: string;
  diffUnavailable: string;
  openFile: string;
  openFileTooltip: string;
  noChanges: string;
  changesThisTurn: string;
  fileCreated: string;
  fileModified: string;
  fileDeleted: string;
  addedLines: string;
  removedLines: string;
  // Undo / Retry / Revert
  undoLastTurn: string;
  retryLastTurn: string;
  undoLabel: string;
  retryLabel: string;
  revertFile: string;
  revertFileTooltip: string;
  revertThisFile: string;
  revertConfirmTitle: string;
  revertConfirmMessage: string;
  revertConfirmButton: string;
  revertCancelButton: string;
  revertNotSupported: string;
  revertNoSnapshot: string;
  revertFileChanged: string;
  revertNothingToRevert: string;
  revertUnreadableFile: string;
  revertUntrusted: string;
  revertBusy: string;
  revertStaleRecord: string;
  revertSuccess: (filePath: string) => string;
  revertFailed: string;
  revertUnsupportedTooltip: string;
  undoConfirmTitle: string;
  undoConfirmMessage: string;
  undoConfirmButton: string;
  undoNotSupported: string;
  undoUnsupportedTooltip: string;
  retryConfirmTitle: string;
  retryConfirmMessage: string;
  retryConfirmButton: string;
  undoNoTurns: string;
  undoSuccess: (turnId: string) => string;
  retryNoTurns: string;
  retrySuccess: (turnId: string) => string;
  retryInterrupted: string;
  retryNotSupported: string;
  retryUnsupportedTooltip: string;
  // Fork from a chosen turn
  forkFromTurnLabel: string;
  forkFromTurnTooltip: string;
  forkNotSupported: string;
  forkNoThread: string;
  forkBadTurn: string;
  forkRunning: string;
  hostOperationHint: string;
  undoRunning: string;
  retryRunning: string;
  operationBusy: string;
  continueSessionLabel: string;
  continueSessionTooltip: string;
  continueSessionRunning: string;
  continueSessionSuccess: string;
  continueSessionNoSession: string;
  continueSessionFailed: string;
  forkSuccess: (turnId: string) => string;
  forkFailed: string;
  // Last-turn summary
  lastTurnLabel: string;
  lastTurnNoPrevious: string;
  // Revert for newly created files
  revertWillDelete: string;
  // Session search & delete
  searchSessions: string;
  searchPlaceholder: string;
  deleteSession: string;
  deleteSessionConfirmTitle: string;
  deleteSessionConfirmMessage: string;
  deleteSessionConfirmButton: string;
  deleteSessionSuccess: string;
  deleteSessionFailed: string;
  /** The modal that guards removing an MCP server: it rewrites the user's
   *  config file, and the app has no undo for it. `{name}` is the server. */
  mcpRemoveConfirmTitle: string;
  mcpRemoveConfirmMessage: string;
  mcpRemoveConfirmButton: string;
  noSearchResults: string;
  /** Badge on a session the engine recorded a source for: it was branched from
   *  another conversation. See webview-html.ts for the full contract of this
   *  family of strings (sessionForkBadge, forkFromMissing, threadForkFrom,
   *  forkTooltip, forkTooltipPoint). */
  sessionForkBadge: string;
  forkFromMissing: string;
  /** Badge on a row the engine has archived: the transcript is out of the
   *  active window but still fully readable and resumable. */
  sessionArchivedBadge: string;
  /** Tooltip for that badge: says what "archived" did and did not cost. */
  sessionArchivedBadgeTitle: string;
  /** The Threads rail's inline lineage line: which conversation a live thread
   *  was branched from. `{source}` is that conversation's title, or its
   *  shortened session id when it is not in either listing. */
  threadForkFrom: string;
  forkTooltip: string;
  forkTooltipPoint: string;
  // Agent panel
  agents: string;
  skills: string;
  skillsInstall: string;
  skillsInstallPlaceholder: string;
  skillsInstallProject: string;
  skillsInstallGlobal: string;
  skillsRefresh: string;
  skillsEmpty: string;
  skillsActivate: string;
  skillsUpdate: string;
  skillsUninstall: string;
  skillsTrust: string;
  skillsAudit: string;
  skillsEnable: string;
  skillsDisable: string;
  skillsArmed: string;
  skillsArmedClear: string;
  /** The badge on a message or memo that carries a skill, {name} replaced. */
  skillBadgeTitle: string;
  skillsNoActivation: string;
  skillsNoLifecycle: string;
  /** Live filter over the inventory's name and description. */
  skillsSearchPlaceholder: string;
  /** Shown when the filter matches none of the listed skills. */
  skillsNoMatch: string;
  /** Inventory group headings: where a skill's SKILL.md lives, then the
   *  engine's own bundled set. */
  skillsProject: string;
  skillsGlobal: string;
  skillsBuiltIn: string;
  // MCP panel
  /** Activity section title. */
  mcp: string;
  mcpRefresh: string;
  mcpAdd: string;
  mcpImports: string;
  mcpEmpty: string;
  /** Shown when the engine has no `/v1/apps/mcp/*` routes at all. */
  mcpNoManagement: string;
  mcpConnect: string;
  mcpEnable: string;
  mcpDisable: string;
  mcpRemove: string;
  mcpConnected: string;
  mcpNotConnected: string;
  mcpAuthRequired: string;
  mcpRequired: string;
  /** Tooltip on the actions of a project/plugin entry, which the global
   *  editor must not silently rewrite. */
  mcpManagedElsewhere: string;
  mcpGroupProject: string;
  mcpGroupGlobal: string;
  mcpGroupPlugin: string;
  mcpGroupOther: string;
  /** "Tools (3)" — the count is filled in. */
  mcpToolsTitle: string;
  mcpNoTools: string;
  mcpAddTitle: string;
  mcpFieldName: string;
  mcpFieldTransport: string;
  mcpFieldCommand: string;
  mcpFieldArgs: string;
  mcpFieldUrl: string;
  /** Label of the add dialog's environment textarea: one `KEY=value` per
   *  line, sent to the engine as the server's `env` map. */
  mcpFieldEnv: string;
  /** Toggle that opens the paste-a-server-JSON box in the add dialog. */
  mcpPasteJson: string;
  /** Button that parses the pasted JSON and fills the fields above it. */
  mcpPasteFill: string;
  /** Shown under the paste box when the text is not a server entry. */
  mcpPasteError: string;
  mcpAddSubmit: string;
  mcpCancel: string;
  mcpSuggested: string;
  mcpImportsTitle: string;
  mcpImportsEmpty: string;
  mcpImportsProblems: string;
  mcpApprove: string;
  mcpDecline: string;
  mcpImportBlocked: string;
  mcpImportConflict: string;
  // Memory panel
  /** Activity section title. */
  memory: string;
  memoryRefresh: string;
  memoryEmpty: string;
  /** Shown when the search or the status filter matches no listed entry. */
  memoryNoMatch: string;
  memorySearchPlaceholder: string;
  /** The add-note form: the placeholder for a note's text, the scope it is
   *  filed under, and the word on the toolbar's add action (a glyph, so this is
   *  its tooltip and its accessible name). */
  memoryRememberPlaceholder: string;
  memoryRemember: string;
  /** Scope options for the add row, and the badge on every row. */
  memoryScopeGlobal: string;
  memoryScopeWorkspace: string;
  /** An entry that applies to this conversation only. */
  memoryScopeSession: string;
  memoryFilterAll: string;
  /** "Pending (2)" — the count is filled in by the panel. */
  memoryFilterPending: string;
  memoryStatusCandidate: string;
  memoryStatusActive: string;
  memoryStatusStale: string;
  memoryStatusSuperseded: string;
  memoryStatusRejected: string;
  /** Row actions: the buttons are glyphs, so these are their tooltips. */
  memoryApprove: string;
  memoryReject: string;
  memoryForget: string;
  memoryPin: string;
  memoryUnpin: string;
  memorySuppress: string;
  memoryUnsuppress: string;
  /** Row meta: why the engine considers the entry fresh, stale or expired.
   *  `{value}` is the engine's own freshness word, shown as it arrives. */
  memoryFreshnessLabel: string;
  memoryInContext: string;
  /** Shown when the engine has no memory routes at all. */
  memoryNoStore: string;
  /** Note above a list that is only the store's first page. */
  memoryTruncated: string;
  memoryPinnedBadge: string;
  memorySuppressedBadge: string;
  // Memos panel
  /** Activity section: the prompts parked across every conversation. */
  memos: string;
  memosRefresh: string;
  memosEmpty: string;
  /** Row tooltip: clicking a memo opens the conversation holding it; the
   *  memo itself still waits for the reader there. */
  memosOpenThread: string;
  // Automations panel
  /** Activity section: the schedules that run on their own. */
  automations: string;
  automationsRefresh: string;
  automationsEmpty: string;
  automationsCreate: string;
  automationsCreateTitle: string;
  automationsNamePlaceholder: string;
  automationsPromptPlaceholder: string;
  /** Source picker: the prompt is typed in the form. */
  automationsSourceManual: string;
  /** Source picker: the prompt is taken from a parked memo. */
  automationsSourceMemos: string;
  automationsMemosEmpty: string;
  /** Tooltip on a memo row in the source picker. */
  automationsMemosPick: string;
  /** Tooltip on the prompt box once a memo filled it. */
  automationsPromptFromMemo: string;
  automationsScheduleLabel: string;
  automationsPresetDaily: string;
  automationsPresetWeekly: string;
  automationsPresetHourly: string;
  automationsPresetOnce: string;
  automationsPresetCustom: string;
  automationsTimeLabel: string;
  /** Hourly schedules pick a minute past the hour, not an hour of the day. */
  automationsMinuteLabel: string;
  /** Seven weekday short labels, comma-separated, Monday first. */
  automationsDayLabels: string;
  automationsRrulePlaceholder: string;
  automationsCreateSubmit: string;
  automationsRunNow: string;
  automationsPause: string;
  automationsResume: string;
  automationsDelete: string;
  /** Row meta; `{when}` is a formatted local time. */
  automationsNextRun: string;
  automationsNeverRun: string;
  automationsNotScheduled: string;
  /** Confirmation posted after a create; `{name}` is the automation's name. */
  automationsCreated: string;
  automationsFailed: string;
  /** The panel's read failed; its rows (if any) are what an earlier read left. */
  automationsLoadFailed: string;
  /** Create-form switch: a run without it may read and answer but not execute. */
  automationsAllowShell: string;
  /** Posted after "run now"; the run itself proceeds in the background. */
  automationsRunTriggered: string;
  /** Create-form validation: what is still missing, `{fields}` lists them. */
  automationsCreateNeeds: string;
  automationsFieldName: string;
  automationsFieldPrompt: string;
  automationsFieldDate: string;
  automationsFieldSchedule: string;
  /** A one-off schedule whose moment has already passed. */
  automationsTimePast: string;
  /** Delete confirmation; `{name}` is the schedule's name. */
  automationsDeleteConfirm: string;
  /** Row action: reopen this schedule in the form. */
  automationsEdit: string;
  automationsEditTitle: string;
  automationsUpdateSubmit: string;
  /** Confirmation after an edit; `{name}` is the schedule's name. */
  automationsUpdated: string;
  /** The record changed elsewhere between the read and the save. */
  automationsUpdateConflict: string;
  noAgentRuns: string;
  agentRunGone: string;
  agentStatusQueued: string;
  agentStatusStarting: string;
  agentStatusRunning: string;
  agentStatusWaitingForUser: string;
  agentStatusModelWait: string;
  agentStatusRunningTool: string;
  agentStatusCompleted: string;
  agentStatusFailed: string;
  agentStatusCancelled: string;
  agentStatusInterrupted: string;
  agentObjective: string;
  agentModel: string;
  agentSteps: string;
  agentResult: string;
  agentError: string;
  agentRole: string;
  agentArtifacts: string;
  agentUsage: string;
  agentStartTime: string;
  agentCreatedAt: string;
  agentElapsed: string;
  agentDuration: string;
  agentSpawned: string;
  agentDelegating: string;
  agentFanout: string;
  // Fleet panel
  fleet: string;
  noFleetRuns: string;
  fleetWorkers: string;
  fleetTasks: string;
  fleetReceipts: string;
  fleetStart: string;
  fleetStop: string;
  fleetRestart: string;
  fleetStatus: string;
  fleetAttempts: string;
  fleetScore: string;
  fleetViewReply: string;
  fleetTaskInstructions: string;
  fleetNewFromRun: string;
  fleetNewFromRunHint: string;
  fleetEvFilterIssues: string;
  fleetEvFilterProgress: string;
  fleetEvFilterAll: string;
  fleetTaskFailure: string;
  fleetEvRunCreated: string;
  fleetEvRunStatus: string;
  fleetEvEnqueued: string;
  fleetEvLeased: string;
  fleetEvTerminal: string;
  fleetEvReceipt: string;
  fleetEvHeartbeat: string;
  fleetEvAlert: string;
  fleetInterrupt: string;
  fleetStEnqueued: string;
  fleetStLeased: string;
  fleetStCompleted: string;
  fleetStFailed: string;
  fleetStCancelled: string;
  fleetStUnknown: string;
  fleetStOnline: string;
  fleetStBusy: string;
  fleetStOffline: string;
  fleetStUnhealthy: string;
  fleetStDraining: string;
  fleetStRetired: string;
  fleetStQueued: string;
  fleetStPending: string;
  fleetStRunning: string;
  fleetStPaused: string;
  fleetStEnqueuedHint: string;
  fleetLatestMessage: string;
  fleetNoWorkers: string;
  fleetNoTasks: string;
  fleetNoReceipts: string;
  fleetRunId: string;
  fleetTaskCount: string;
  fleetWorkerCount: string;
  fleetCreate: string;
  fleetCreateDesc: string;
  fleetCreateName: string;
  fleetCreateWorkflowId: string;
  fleetCreateMaxWorkers: string;
  fleetCreateRoles: string;
  fleetCreateRolesHint: string;
  fleetProfileNone: string;
  fleetCreateStartNow: string;
  fleetCreateBasics: string;
  fleetCreateBasicsDesc: string;
  fleetCreateRolesDesc: string;
  fleetCreateTasksDesc: string;
  fleetCreateTasks: string;
  fleetCreateAddRole: string;
  fleetCreateAddTask: string;
  fleetCreateTaskId: string;
  fleetCreateTaskName: string;
  fleetCreateTaskRole: string;
  fleetCreateTaskObjective: string;
  fleetCreateTaskInstructions: string;
  fleetCreateRemove: string;
  fleetCreateSubmit: string;
  fleetCreateTokenError: string;
  fleetCreateDuplicate: string;
  // Goal control plane
  goalStatus: string;
  goalBudget: string;
  goalTokensUsed: string;
  goalTimeUsed: string;
  goalContinuations: string;
  goalSet: string;
  goalEdit: string;
  goalComplete: string;
  goalBlock: string;
  goalDelete: string;
  goalObjectivePlaceholder: string;
  goalNoGoal: string;
  goalTokenBudgetLabel: string;
  goalCreatedAt: string;
  goalBudgetTooltip: string;
  goalTokensUsedTooltip: string;
  goalTimeUsedTooltip: string;
  goalContinuationsTooltip: string;
  goalBudgetExceeded: string;
  // ── Workspace trust (L1 prompt + L3 banner) ──
  /** VS Code's window trust, when the engine refused to start under it. */
  workspaceTrustRequiredTitle: string;
  /** Opens VS Code's own Workspace Trust editor (`workbench.trust.manage`). */
  workspaceTrustManageAction: string;
  /** Webview banner: the engine-scope decision project content waits on. */
  workspaceUntrustedTitle: string;
  workspaceUntrustedBody: string;
  workspaceTrustAction: string;
  workspaceTrustTerminalAction: string;
  workspaceTrustDismiss: string;
  /** Toast after the engine recorded the user's decision. */
  workspaceTrustGranted: string;
  /** Project MCP servers are connected during a session boot, not per turn. */
  workspaceTrustMcpNote: string;
  workspaceTrustRestartAction: string;
  workspaceTrustFailed: string;
  /** `{command}` is the copyable TUI command for the engine-scope trust. */
  workspaceTrustTerminalHint: string;
  workspaceTrustCopyAction: string;
  workspaceTrustCopied: string;
  goalNeedsThread: string;
}

const en: Translations = {
  locale: "en",
  history: "History", threads: "Threads", sessions: "Sessions", tasks: "Tasks", work: "Work", activity: "Activity",
  agentStatus: "Agent", agentStatusTitle: "Open agent panel — sessions, threads, activity", closePanel: "Close panel",
  agentStatusWaiting: "{count} waiting", agentStatusWaitingOne: "“{title}” is waiting for your approval or input — click to answer it here", agentStatusWaitingMany: "{count} threads need you — click to answer the longest-waiting “{title}”",
  activityTabHint: "Live agent status: work, changes, tasks, agents",
  activitySectionsTitle: "Sections to show", activitySectionsHint: "Untick a section to hide it here — your choice is remembered.", activityAllHidden: "Every section is hidden. Open ⚙ above to bring one back.",
  newThread: "+ New", compact: "⬒ Compact", interrupt: "■ Stop",
  togglePanel: "Open or close the panel — sessions, threads, and anything waiting on you", send: "Send",
  inputPlaceholder: "Ask CodeWhale...",
  initializing: "Initializing...", ready: "Ready",
  thinking: "Thinking...", streaming: "Streaming...", processing: "Processing...",
  turnElapsedTitle: "This turn has been running for {duration}",
  turnDurationTooltip: "How long this turn took",
  turnCompletedAt: "finished {time}",
  turnCompletedAtTooltip: "When this turn finished",
  sessionWorked: "worked {duration}",
  sessionWorkedTooltip: "Model work so far: finished turns plus the running one",
  error: "Error", approvalAwaiting: "⏳ Awaiting approval...", approvalRemember: "Always allow calls like this in this conversation", approvalRememberRepo: "Always allow calls like this in this whole repository",
  toolInterrupted: "interrupted", toolTimedOut: "timed out", toolKilled: "killed", toolExitCode: "exit {code}",
  turnFailed: "The turn failed without a reported reason.",
  userInputRequired: "Input required",
  userInputAwaiting: "⏳ Awaiting your input...",
  userInputQuestionsCount: "{count} questions to answer",
  userInputProgress: "{done}/{total} answered",
  userInputMultiHint: "The reply is sent once every question has an answer.",
  userInputSelected: "✓ selected",
  userInputConfirmSelect: "Confirm {count} selected",
  userInputConfirmed: "✓ {count} confirmed",
  userInputMultiSelectHint: "Select all that apply, then confirm.",
  noConversations: "No conversations yet", threadAttention: "Waiting for your approval or input — click to open", threadsNeedsYou: "Needs you", threadsRunning: "Running", threadsRecent: "Recent",
  threadsLoading: "Loading threads…", threadsLoadFailed: "Couldn't load the thread list", threadsRetry: "Retry",
  loadingConversation: "Loading conversation…",
  turnContinuesInBackground: "Turn continues running in the background",
  backgroundGoalStarted: "Background goal started on its own thread — it works from the objective alone and keeps running while you work elsewhere.",
  backgroundGoalAskHint: "Note: the Ask posture blocks each tool approval in the background and auto-denies after the engine timeout — consider Auto-Review or Full Access for background goals.",
  goalBackgroundRun: "Run on a background thread", goalBackgroundHint: "Starts a thread of its own: same workspace and model, but none of this conversation — the run works from the objective alone. Ask posture auto-denies approvals after a timeout.",
  goalBackgroundSection: "Background goals", goalResume: "Resume", noTasks: "No tasks",
  taskCreate: "New Task", taskCreateTitle: "Create Task", taskCreatePlaceholder: "Describe the background task…", taskCreateSubmit: "Create", taskRefresh: "Refresh", taskDetails: "Details",
  taskOpenThread: "Open Thread", taskAttention: "Attention", taskNeedsAttention: "Needs attention", taskPendingApprovals: "Pending Approvals", taskPendingInputs: "Pending Inputs", taskContinueInThread: "Continue in thread",
  threadsCount: (n) => `${n} thread${n !== 1 ? "s" : ""}`,
  modelLabel: "Model", workspaceLabel: "Workspace",
  modeLabel: "Mode", permissionLabel: "Permission", reasoningEffortLabel: "Reasoning Effort",
  scopeThreadLabel: "This thread", scopeDefaultLabel: "New threads",
  scopeDefaultTitle: "New conversations start here; this one keeps its own setting.",
  providerNeedsLogin: "needs login", providerNoKey: "no key configured",
  threadRouteMarker: "this conversation",
  routeMoveTitle: "Move this conversation?",
  routeMoveBody: "It runs on {from}. Moving it to {to} (model {model}) keeps the history, but {from} has this conversation cached as a prefix: the next message goes to {to} in full, so it costs more and takes longer to start.",
  routeMoveConfirm: "Move this conversation",
  routeMoveCancel: "Keep it here",
  modelChangeTitle: "Switch this conversation's model?",
  modelChangeBody: "It runs on {from}. Switching from {fromModel} to {model} keeps the history, but a cached prefix belongs to one model: the next message is sent whole, so it costs more and takes longer to start.",
  modelChangeConfirm: "Switch the model",
  planApproveButton: "Switch to Act & execute", planApproveProceed: "Plan approved. Mode is now Act — proceed with the plan above.",
  planApproveButtonHint: "Switch to Act & execute. Anything you type in the box below first goes with this approval and takes precedence over the plan.",
  planApproveWithPrompt: "Plan approved. Mode is now Act. The instruction below takes precedence over the plan above:",
  planApproveModeFailed: "Couldn't switch the thread to Act — it is still in Plan mode, so the plan was not executed.",
  welcomeTitle: "CodeWhale",
  welcomeSubtitle: "Technology serves the enduring mission of civilization",
  welcomeQuote: "To establish the heart for heaven and earth, to secure life for the people, to continue the lost learning of past sages, and to establish peace for all generations.",
  welcomeQuoteAuthor: "— Zhang Zai",
  welcomeSuggestionTitle: "How can I help you today?",
  welcomeSuggestion1: "Set up a scheduled task for me: run a docs consistency check every day before I leave work",
  welcomeSuggestion2: "Write or refactor code",
  welcomeSuggestion3: "Analyze a problem step by step",
  welcomeSuggestion4: "Explore a topic in depth",
  noActiveWork: "No active work",
  cancel: "Cancel",
  goal: "Goal",
  checklist: "Checklist",
  strategy: "Strategy",
  completionPct: "{n}% complete",
  readyTimedOut: "Ready (stream timed out)",
  note: "Note",
  compactionSummaryLabel: "Compaction summary",
  noPreviousMessage: "No previous message to edit",
  justNow: "just now",
  minutesAgoPattern: "{n}m ago",
  hoursAgoPattern: "{n}h ago",
  daysAgoPattern: "{n}d ago",
  loadedThread: (title) => `Loaded: ${title}`,
  contextCompacted: "Context compacted", compactFailed: "Compact failed",
  contextCompactionStarted: "Context compaction started",
  compactRefusedActiveTurn: "This thread is already running a turn, so it can't be compacted yet. Press Stop, then try again.",
  compactNoThread: "Open or start a conversation before compacting.",
  sendFailed: "Failed to send message", initFailed: "Failed to initialize",
  sendRefusedActiveTurn: "This thread is already running a turn, so this message was not sent. It is back in the input box — press Stop to interrupt the running turn, then send it again.",
  eventStreamError: "Event stream error",
  steerNoActiveTurn: "No running turn to steer",
  steerUnsupported: "Steering is not supported by this engine version",
  steerFailed: "Failed to steer",
  steerPlaceholder: "A turn is running — Enter queues, Ctrl+Enter guides it",
  steerAction: "Guide this turn (Ctrl+Enter)",
  steerNeedsText: "Type a message to guide the running turn",
  steerUnavailablePlaceholder: "A turn is running — Enter queues the message",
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
  queueThreadListHeader: "Memos waiting across {n} conversation(s) — click one to open it",
  queueDraftTitle: "New chat (draft)",
  steerBadge: "steer",
  steerBadgeTitle: "Sent as mid-turn steering",
  steerUndelivered: "not delivered",
  steerUndeliveredTitle: "The turn ended before the engine committed this guidance, so the model never saw it — send it again",
  engineRestarted: "CodeWhale engine restarted",
  engineRestartFailed: "Failed to restart engine",
  engineNotRunning: "CodeWhale engine is not running",
  approvalRequired: "Approval required", allow: "Allow", deny: "Deny",
  thinkingToggle: "▶ Thinking", thinkingOpen: "▼ Thinking", thinkingClose: "▶ Thinking",
  threadsCountPattern: "{n} threads",
  loadedThreadPattern: "Loaded: {0}",
  contextUsageLabel: "Context",
  contextUsageTooltip: "Model context window: {percent}% used ({used} of {window} tokens)",
  contextUsageTooltipNoWindow: "Model context window: {percent}% used",
  showAllWorkspaces: "Show all workspaces",
  filterCurrentWorkspace: "Current workspace only",
  showArchivedSessions: "Show archived sessions",
  hideArchivedSessions: "Hide archived sessions",
  commandMode: "/mode - Switch mode (act/plan/operate)",
  commandModel: "/model - Switch model",
  commandModels: "/models - List available models",
  commandReasoning: "/reasoning - Set reasoning effort",
  commandConfig: "/config - Open settings",
  commandSettings: "/settings - Show current settings",
  commandClear: "/clear - Clear chat",
  commandInterrupt: "/interrupt - Interrupt current turn",
  commandHelp: "/help - Show help",
  commandCompact: "/compact - Compact context",
  commandExit: "/exit - Close sidebar",
  commandRename: "/rename - Rename current thread",
  commandSave: "/save - Save conversation",
  commandExport: "/export - Export conversation",
  commandContext: "/context - Show context info",
  commandTokens: "/tokens - Show token usage",
  commandCost: "/cost - Show cost info",
  commandStatus: "/status - Show engine status",
  commandHome: "/home - Show dashboard",
  commandWorkspace: "/workspace - Set workspace",
  commandTask: "/task - Manage tasks",
  commandJobs: "/jobs [list] | show <id> | cancel <id> - Background shell jobs",
  commandAutomation: "/automation - Manage scheduled automations",
  commandNew: "/new - Start a new conversation",
  commandNote: "/note <text> | add | list | remove <n> | clear | path - Manage workspace notes",
  commandMemory: "/memory [show|pending|search <query>|get <id>|remember <note>|approve <id>|reject <id>|forget <id>|clear <scope>] - Manage the native memory store",
  commandTrust: "/trust - Manage trust settings",
  commandVerbose: "/verbose - Toggle verbose mode",
  commandTheme: "/theme - Change theme (not available in GUI)",
  commandUndo: "/undo - Shows last turn info (full undo not supported via API)",
  commandRetry: "/retry - Retry last turn",
  commandShare: "/share - Share conversation (not available: requires TUI HTTP server)",
  commandGoal: "/goal <objective> [| budget: <tokens>] | /goal clear - Set or clear session goal",
  commandSkills: "/skills - List skills (/skills <name> for detail)",
  commandSkill: "/skill - Run a skill now",
  commandMcp: "/mcp - Manage MCP servers",
  commandNetwork: "/network - Manage network rules",
  commandProvider: "/provider - Switch API provider",
  commandQueue: "/queue - Manage message queue",
  commandStash: "/stash - Stash/restore messages",
  commandHooks: "/hooks - Manage hooks",
  commandSubagents: "/subagents - List sub-agents",
  commandAgent: "/agent - Spawn a sub-agent",
  commandLinks: "/links - Show CodeWhale links",
  commandFeedback: "/feedback - Send feedback",
  commandAttach: "/attach - Attach a file",
  commandAnchor: "/anchor <text> | list | remove <n> - Manage compaction anchors",
  commandSessions: "/sessions - Manage sessions",
  commandLoad: "/load - Load a session",
  commandRelay: "/relay - Relay to next agent",
  commandInit: "/init - Initialize project config",
  commandLsp: "/lsp - LSP settings",
  commandReview: "/review - Review code",
  commandRestore: "/restore - Restore from snapshot",
  commandRlm: "/rlm - Recursive language model",
  commandChange: "/change - View changelog",
  commandCache: "/cache - Show per-turn prefix-cache telemetry for last 10 turns",
  commandProfile: "/profile <name> - Switch to a named config profile",
  commandTranslate: "/translate - Toggle translation mode on/off",
  commandSystem: "/system - Show the current system prompt",
  commandEdit: "/edit - Load the last user message into the input for editing",
  commandDiff: "/diff - Show git diff output for the workspace",
  commandStatusline: "/statusline - Status line info",
  commandLogout: "/logout - Logout",
  commandNotAvailableInGui: "This command is not available in the VSCode extension. Use the TUI terminal instead.",
  attachFiles: "Attach Files",
  removeAttachment: "Remove",
  attachedFileCount: "{n} file(s) attached",
  fileNotSupported: "File type not supported",
  imagePasteUnsupported: "Only PNG, JPEG, GIF and WebP images can be attached",
  imagePasteInvalid: "The image content could not be read",
  imagePasteTooLarge: "Image exceeds the 5 MB per-image limit; downscale or crop it first",
  fileDropTooLarge: "Dropped file exceeds the 50 MB limit; use the attach button for larger files",
  fileDropUnreadable: "The dropped file's contents could not be read; use the attach button instead",
  changes: "Changes",
  noFileChanges: "No file changes in this session",
  fileChanges: "Changes",
  changesCount: "{n} change(s)",
  filesCount: "{n} file(s)",
  changeFromCommand: "from the command's workspace span",
  changeTurnLabel: "Turn {n}",
  turnPromptPinTooltip: "Jump back to this turn's prompt",
  turnPromptNoText: "This prompt has no text",
  transcriptScrollHere: "Scroll here",
  transcriptScrollTop: "To the top",
  transcriptScrollBottom: "To the bottom",
  locateChange: "Locate",
  locateChangeTooltip: "Jump to the tool call card that made this change",
  viewDiff: "View Diff",
  viewDiffTooltip: "Open diff view for this file",
  diffUnavailableTooltip: "The file has changed since this edit, so its diff could not be rebuilt. The +/- counts describe the edit itself.",
  diffUnavailable: "This change's diff is no longer held, so there is nothing to compare. Open the file instead, or reload the session.",
  openFile: "Open File",
  openFileTooltip: "Open file in editor",
  noChanges: "No file changes this turn",
  changesThisTurn: "Changes This Turn",
  fileCreated: "created",
  fileModified: "modified",
  fileDeleted: "deleted",
  addedLines: "+{n}",
  removedLines: "-{n}",
  // Undo / Retry / Revert
  undoLastTurn: "Undo last turn",
  retryLastTurn: "Retry last turn",
  undoLabel: "Undo",
  retryLabel: "Retry",
  revertFile: "Revert",
  revertFileTooltip: "Revert the most recent recorded change to this file",
  revertThisFile: "Revert this file",
  revertConfirmTitle: "Revert file changes?",
  revertConfirmMessage: 'This will restore "{filePath}" to its pre-turn state. This cannot be undone. Continue?',
  revertConfirmButton: "Revert",
  revertCancelButton: "Cancel",
  revertNotSupported: "Single-file revert is unavailable. Use Undo last turn to restore the changes for the whole turn.",
  revertNoSnapshot: "This change has no engine restore point of its own, so it cannot be reverted: workspace snapshots may be disabled, or the restore point has already been pruned. Use Undo last turn to restore the whole turn.",
  revertFileChanged: "This file changed after the panel recorded the change, so nothing was reverted. The change record now reflects the file's current bytes — click Revert again to restore it.",
  revertNothingToRevert: "This file already matches the recorded restore point; there was nothing to revert.",
  revertUnreadableFile: "Could not read this file to verify its current contents, so nothing was reverted. Use Undo last turn instead.",
  revertUntrusted: "The engine only restores workspace files in a trusted thread. Turn on /trust or switch this thread to Full Access, then retry.",
  revertBusy: "The engine is busy with another turn in this workspace, or its workspace directory is unavailable. Wait for the turn to finish and retry.",
  revertStaleRecord: "The engine no longer holds the restore point for this change. Reload the session and select the change again.",
  revertSuccess: (filePath) => `Reverted "${filePath}" to its previously recorded state.`,
  revertFailed: "Revert failed",
  revertUnsupportedTooltip: "Single-file revert is unavailable. Use Undo last turn.",
  undoConfirmTitle: "Undo last turn?",
  undoConfirmMessage: "This will remove the last user/assistant exchange from the view. The server-side turn history is preserved, so the AI will still see your previous message in future turns.",
  undoConfirmButton: "Undo",
  undoNotSupported: "Undo is unavailable because the connected TUI runtime does not support patch-undo yet.",
  undoUnsupportedTooltip: "Undo is unavailable in the connected TUI runtime",
  retryConfirmTitle: "Retry last turn?",
  retryConfirmMessage: "This will remove the last exchange and re-send your last message. The original assistant response will be replaced.",
  retryConfirmButton: "Retry",
  undoNoTurns: "No turns to undo. The conversation is empty.",
  undoSuccess: (turnId) => `Undone turn ${turnId}. The exchange is hidden from the view; use /load-session to recover if needed.`,
  retryNoTurns: "No previous user message to retry.",
  retrySuccess: (turnId) => `Retrying with turn ${turnId}…`,
  retryInterrupted: "Retry was interrupted. A turn is already running — use /interrupt first.",
  retryNotSupported: "Retry is unavailable because the connected TUI runtime does not support server-side retry yet.",
  retryUnsupportedTooltip: "Retry is unavailable in the connected TUI runtime",
  // Fork from a chosen turn
  forkFromTurnLabel: "Branch",
  forkFromTurnTooltip: "Continue in a new conversation from this answer: it keeps this turn and everything before it, leaves the rest here, and puts what you asked next into the input box.",
  forkNotSupported: "Branching from a chosen turn is unavailable because the connected TUI runtime does not support fork-at-turn yet.",
  forkNoThread: "Branching needs an open conversation. Use Continue to open this saved session, then branch from one of its turns.",
  forkBadTurn: "That turn is no longer a branch point in this conversation. Reload it and pick again — nothing was changed.",
  forkRunning: "Branching this conversation…",
  hostOperationHint: "This is still being created — sending waits for it so your message lands in the conversation you are looking at.",
  undoRunning: "Undoing the last turn…",
  retryRunning: "Retrying the last turn…",
  operationBusy: "Another action is still finishing. One moment, then try again.",
  continueSessionLabel: "Continue",
  continueSessionTooltip: "Open this saved session as a live conversation so you can keep working in it — or branch from one of its turns. Nothing is sent.",
  continueSessionRunning: "Opening this conversation…",
  continueSessionSuccess: "Opened as a live conversation. Every finished turn now offers Branch.",
  continueSessionNoSession: "No saved session is open to continue.",
  continueSessionFailed: "Could not open this conversation",
  forkSuccess: (turnId) => `Branched into ${turnId}. It holds this turn and everything before it; what you asked next is back in the input box. The conversation you branched from is untouched.`,
  forkFailed: "Fork failed",
  // Last-turn summary
  lastTurnLabel: "Last turn",
  lastTurnNoPrevious: "No previous turn found.",
  // Revert for newly created files
  revertWillDelete: "(will be deleted)",
  // Session search & delete
  searchSessions: "Search",
  searchPlaceholder: "Search sessions...",
  deleteSession: "Delete",
  deleteSessionConfirmTitle: "Delete session?",
  deleteSessionConfirmMessage: 'This will permanently delete the session "{title}". This cannot be undone.',
  deleteSessionConfirmButton: "Delete",
  deleteSessionSuccess: "Session deleted",
  deleteSessionFailed: "Failed to delete session",
  mcpRemoveConfirmTitle: "Remove MCP server?",
  mcpRemoveConfirmMessage:
    'This removes "{name}" from your global MCP configuration. Project and plugin entries are not affected.',
  mcpRemoveConfirmButton: "Remove",
  noSearchResults: "No matching sessions",
  sessionForkBadge: "Fork",
  forkFromMissing: "Branched from “{source}” — not in this list",
  sessionArchivedBadge: "Archived",
  sessionArchivedBadgeTitle:
    "Past the active-session window, so the rail hides it unless you show archived sessions. It opens and continues like any other conversation.",
  threadForkFrom: "Branched from “{source}”",
  forkTooltip: "Branched from “{source}”: the branch keeps that conversation up to the point it was cut, and the turns after it stayed behind.",
  forkTooltipPoint: "The conversation it came from had {count} messages at that point.",
  // Agent panel
  agents: "Agents",
  skills: "Skills",
  skillsInstall: "Install",
  skillsInstallPlaceholder: "github:owner/repo, URL, or registry name",
  skillsInstallProject: "Project",
  skillsInstallGlobal: "Global",
  skillsRefresh: "Refresh",
  skillsEmpty: "No skills installed. Create ~/.codewhale/skills/<name>/SKILL.md, or install one from GitHub.",
  skillsActivate: "Activate for the next message",
  skillsUpdate: "Update",
  skillsUninstall: "Remove",
  skillsTrust: "Trust",
  skillsAudit: "Audit",
  skillsEnable: "Enable",
  skillsDisable: "Disable",
  skillsArmed: "Skill '{name}' is armed for your next message",
  skillsArmedClear: "Cancel the armed skill",
  skillBadgeTitle: "Carries skill '{name}'",
  skillsNoActivation: "This engine cannot hand back a skill's body, so activation is unavailable. Listing and toggling still work.",
  skillsNoLifecycle: "This engine has no skill install/update/remove/trust routes; the panel can list and toggle only.",
  skillsSearchPlaceholder: "Search skills…",
  skillsNoMatch: "No skills match your search.",
  skillsProject: "Project",
  skillsGlobal: "Global",
  skillsBuiltIn: "Built-in",
  // MCP panel
  mcp: "MCP",
  mcpRefresh: "Refresh",
  mcpAdd: "Add server",
  mcpImports: "Review imports",
  mcpEmpty: "No MCP servers configured. Add one, or review what other tools on this machine already have.",
  mcpNoManagement: "This engine has no MCP management routes; update the CodeWhale engine to manage servers here.",
  mcpConnect: "Connect and list tools",
  mcpEnable: "Enable",
  mcpDisable: "Disable",
  mcpRemove: "Remove",
  mcpConnected: "Connected",
  mcpNotConnected: "Not connected",
  mcpAuthRequired: "Needs authentication",
  mcpRequired: "Required",
  mcpManagedElsewhere: "This entry belongs to a project or plugin configuration; change it at its source.",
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
  mcpImportsEmpty: "Nothing to import from ~/.claude.json, a project .mcp.json, or the marketplace.",
  mcpImportsProblems: "Some sources could not be read:",
  mcpApprove: "Approve",
  mcpDecline: "Decline",
  mcpImportBlocked: "Blocked at source",
  mcpImportConflict: "Name already in use",
  // Memory panel
  memory: "Memory",
  memoryRefresh: "Refresh",
  memoryEmpty: "No memory yet. A note you add here — or one the model remembers — appears in this list.",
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
  memoryApprove: "Approve — later turns are given it",
  memoryReject: "Reject — it will not be given to the model",
  memoryForget: "Forget — it will not be given to later turns",
  memoryPin: "Pin — keep its place in the context budget",
  memoryUnpin: "Unpin",
  memorySuppress: "Exclude — keep it stored but never give it to the model",
  memoryUnsuppress: "Include again",
  memoryFreshnessLabel: "Freshness: {value}",
  memoryInContext: "In context",
  memoryNoStore: "This engine has no memory routes. Update the CodeWhale engine to maintain memory here.",
  memoryTruncated: "Showing the first page of the store; more entries exist.",
  memoryPinnedBadge: "Pinned",
  memorySuppressedBadge: "Excluded",
  // Memos panel
  memos: "Memos",
  memosRefresh: "Refresh memos",
  memosEmpty: "No parked memos in any conversation. Park one with the composer's queue button — it waits here until you choose to run it.",
  memosOpenThread: "Open this conversation — its memos stay parked until you run them",
  // Automations panel
  automations: "Automations",
  automationsRefresh: "Refresh automations",
  automationsEmpty: "No scheduled automations. Create one and it runs on its own — the prompt can come from a parked memo.",
  automationsCreate: "New automation",
  automationsCreateTitle: "Create automation",
  automationsNamePlaceholder: "Name — what this schedule is for",
  automationsPromptPlaceholder: "What should run on each occurrence…",
  automationsSourceManual: "Write it",
  automationsSourceMemos: "From a memo",
  automationsMemosEmpty: "No parked memos to take a prompt from. Park one with the composer's queue button first.",
  automationsMemosPick: "Use this memo as the prompt",
  automationsPromptFromMemo: "Filled from a parked memo — edit it here and the memo itself is left untouched",
  automationsScheduleLabel: "Schedule",
  automationsPresetDaily: "Daily",
  automationsPresetWeekly: "Weekly",
  automationsPresetHourly: "Hourly",
  automationsPresetOnce: "Once",
  automationsPresetCustom: "Custom",
  automationsTimeLabel: "Time",
  automationsMinuteLabel: "Minute past the hour",
  automationsDayLabels: "Mon,Tue,Wed,Thu,Fri,Sat,Sun",
  automationsRrulePlaceholder: "FREQ=… (e.g. FREQ=CRON;EXPR=30 9 * * 1-5)",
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
  automationsLoadFailed: "Could not read the automations from the engine. The rows below are from an earlier read.",
  automationsAllowShell: "Allow shell commands — a run without this can read and answer but not execute",
  automationsRunTriggered: "Automation triggered — it runs in the background.",
  automationsCreateNeeds: "Still needed: {fields}",
  automationsFieldName: "a name",
  automationsFieldPrompt: "the content to run",
  automationsFieldDate: "a date",
  automationsFieldSchedule: "a schedule expression",
  automationsTimePast: "That moment has already passed — pick a later time.",
  automationsDeleteConfirm: "Delete the scheduled task “{name}”? Its run history goes with it.",
  automationsEdit: "Edit",
  automationsEditTitle: "Edit automation",
  automationsUpdateSubmit: "Save",
  automationsUpdated: "Automation updated: {name}",
  automationsUpdateConflict: "This schedule was changed somewhere else while you were editing. The list is refreshed — reopen it and try again.",
  noAgentRuns: "No agent runs",
  agentRunGone: "That agent run is no longer in this runtime — a finished run is dropped from the run list about an hour after it settles.",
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
  fleetCreateTokenError: "must be a simple ASCII token: letters, digits, '-', '_', '.' (max 128 bytes)",
  fleetCreateDuplicate: "is used more than once in this run; ids must be unique within a run",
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
  goalNeedsThread: "No active thread for this goal — send a message to start one, then set the goal again.",
  workspaceTrustRequiredTitle: "CodeWhale cannot start: this workspace is not trusted.",
  workspaceTrustManageAction: "Manage Workspace Trust",
  workspaceUntrustedTitle: "This workspace is not trusted",
  workspaceUntrustedBody: "Project skills, commands, hooks, MCP servers and project context are skipped until you trust it. Nothing else is affected.",
  workspaceTrustAction: "Trust this workspace",
  workspaceTrustTerminalAction: "Do it in the terminal",
  workspaceTrustDismiss: "Hide",
  workspaceTrustGranted: "Workspace trusted. Project skills, commands, hooks and context load from your next turn.",
  workspaceTrustMcpNote: "Project MCP servers load after the engine restarts.",
  workspaceTrustRestartAction: "Restart engine",
  workspaceTrustFailed: "Could not trust the workspace: {error}",
  workspaceTrustTerminalHint: "To trust it from a terminal instead, run {command}, then `/trust on --save`.",
  workspaceTrustCopyAction: "Copy command",
  workspaceTrustCopied: "Command copied to the clipboard.",
};

const zhCn: Translations = {
  locale: "zh-cn",
  history: "历史", threads: "线程", sessions: "会话", tasks: "任务", work: "工作", activity: "活动",
  agentStatus: "智能体", agentStatusTitle: "打开智能体面板 — 会话、线程、活动", closePanel: "关闭面板",
  agentStatusWaiting: "{count} 项待处理", agentStatusWaitingOne: "「{title}」正在等待你的审批或输入 — 点击在此答复", agentStatusWaitingMany: "{count} 条线程等你处理 — 点击答复等待最久的「{title}」",
  activityTabHint: "智能体实时状态：工作、变更、任务、子代理",
  activitySectionsTitle: "显示哪些区块", activitySectionsHint: "取消勾选即可隐藏该区块，选择会被记住。", activityAllHidden: "所有区块都已隐藏，点上方 ⚙ 可恢复。",
  newThread: "+ 新建", compact: "⬒ 压缩", interrupt: "■ 停止",
  togglePanel: "打开或关闭面板 — 会话、线程，以及等待你的请求", send: "发送",
  inputPlaceholder: "向 CodeWhale 提问...",
  initializing: "初始化中...", ready: "就绪",
  thinking: "思考中...", streaming: "输出中...", processing: "处理中...",
  turnElapsedTitle: "本轮已运行 {duration}",
  turnDurationTooltip: "本轮耗时",
  turnCompletedAt: "完成于 {time}",
  turnCompletedAtTooltip: "本轮的完成时间",
  sessionWorked: "已工作 {duration}",
  sessionWorkedTooltip: "本会话的模型工作时长：已完成轮次加上当前轮次",
  error: "错误", approvalAwaiting: "⏳ 等待审批...", approvalRemember: "在本对话中始终允许此类调用", approvalRememberRepo: "在本仓库中始终允许此类调用",
  toolInterrupted: "已中断", toolTimedOut: "已超时", toolKilled: "已终止", toolExitCode: "退出码 {code}",
  turnFailed: "本轮执行失败，引擎未给出原因。",
  userInputRequired: "需要输入",
  userInputAwaiting: "⏳ 等待您的输入...",
  userInputQuestionsCount: "共 {count} 个问题",
  userInputProgress: "已答 {done}/{total}",
  userInputMultiHint: "全部问题都有答案后自动提交。",
  userInputSelected: "✓ 已选择",
  userInputConfirmSelect: "确认选择 {count} 项",
  userInputConfirmed: "✓ 已确认 {count} 项",
  userInputMultiSelectHint: "可多选，选好后点确认。",
  noConversations: "暂无会话", threadAttention: "等待你的审批或输入——点击打开", threadsNeedsYou: "等你处理", threadsRunning: "运行中", threadsRecent: "最近",
  threadsLoading: "正在加载线程…", threadsLoadFailed: "线程列表加载失败", threadsRetry: "重试",
  loadingConversation: "正在加载会话…",
  turnContinuesInBackground: "回合将在后台继续运行",
  backgroundGoalStarted: "后台目标已在独立线程启动——它只依据目标本身工作，你在别处时不受影响。",
  backgroundGoalAskHint: "注意：Ask 姿态下后台的每次工具审批都会阻塞，超时后自动拒绝——后台目标建议使用 Auto-Review 或 Full Access。",
  goalBackgroundRun: "在后台线程运行", goalBackgroundHint: "会另开一条线程：工作区和模型相同，但不带本条对话的历史，只依据目标本身工作。Ask 姿态下审批超时会自动拒绝。",
  goalBackgroundSection: "后台目标", goalResume: "恢复运行", noTasks: "暂无任务",
  taskCreate: "新建任务", taskCreateTitle: "新建任务", taskCreatePlaceholder: "描述要后台执行的任务…", taskCreateSubmit: "创建", taskRefresh: "刷新", taskDetails: "详情",
  taskOpenThread: "打开线程", taskAttention: "待处理", taskNeedsAttention: "需要处理", taskPendingApprovals: "待授权", taskPendingInputs: "待输入", taskContinueInThread: "在线程中继续",
  threadsCount: (n) => `${n} 个会话`,
  modelLabel: "模型", workspaceLabel: "工作区",
  modeLabel: "模式", permissionLabel: "权限", reasoningEffortLabel: "思考深度",
  scopeThreadLabel: "当前会话", scopeDefaultLabel: "新会话默认",
  scopeDefaultTitle: "新会话以此启动；当前会话保持自己的设置。",
  providerNeedsLogin: "需登录", providerNoKey: "未配置密钥",
  threadRouteMarker: "当前会话",
  routeMoveTitle: "把这个会话迁过去？",
  routeMoveBody: "它现在跑在 {from}。迁到 {to}（模型 {model}）会保留全部历史，但 {from} 已把这段对话缓存为前缀：下一条消息会全量发给 {to}，因此更贵、起步也更慢。",
  routeMoveConfirm: "迁移这个会话",
  routeMoveCancel: "保持不动",
  modelChangeTitle: "给当前会话换模型？",
  modelChangeBody: "它现在跑在 {from}。从 {fromModel} 换到 {model} 会保留全部历史，但缓存的前缀属于某一个模型：下一条消息会全量发送，因此更贵、起步也更慢。",
  modelChangeConfirm: "换模型",
  planApproveButton: "切换到 Act 并执行", planApproveProceed: "计划已确认，模式已切换为 Act。请按上面的计划开始执行。",
  planApproveButtonHint: "切换到 Act 并执行。先在下面输入框写下的内容会随本次批准一起发送，并优先于上面的计划。",
  planApproveWithPrompt: "计划已确认，模式已切换为 Act。以下指示优先于上面的计划：",
  planApproveModeFailed: "无法把当前会话切换到 Act（仍处于 Plan 模式），计划未执行。",
  welcomeTitle: "CodeWhale",
  welcomeSubtitle: "科技服务文明传承的长线使命",
  welcomeQuote: "为天地立心，为生民立命，为往圣继绝学，为万世开太平。",
  welcomeQuoteAuthor: "—— 张载",
  welcomeSuggestionTitle: "今天想探索什么？",
  welcomeSuggestion1: "帮我创建定时任务：每天下班前运行文档一致性检查",
  welcomeSuggestion2: "编写或重构代码",
  welcomeSuggestion3: "逐步分析一个问题",
  welcomeSuggestion4: "深入探索某个话题",
  noActiveWork: "暂无进行中的工作",
  cancel: "取消",
  goal: "目标",
  checklist: "检查清单",
  strategy: "策略",
  completionPct: "已完成 {n}%",
  readyTimedOut: "就绪（流超时）",
  note: "提示",
  compactionSummaryLabel: "压缩摘要",
  noPreviousMessage: "没有可编辑的上一条消息",
  justNow: "刚刚",
  minutesAgoPattern: "{n}分钟前",
  hoursAgoPattern: "{n}小时前",
  daysAgoPattern: "{n}天前",
  loadedThread: (title) => `已加载: ${title}`,
  contextCompacted: "上下文已压缩", compactFailed: "压缩失败",
  contextCompactionStarted: "已开始压缩上下文",
  compactRefusedActiveTurn: "会话正在运行，暂时无法压缩。请先停止当前回合再试。",
  compactNoThread: "请先打开或新建一个会话，再进行压缩。",
  sendFailed: "发送消息失败", initFailed: "初始化失败",
  sendRefusedActiveTurn: "该会话已有正在运行的回合，这条消息未发送。已放回输入框——点击停止按钮中断正在运行的回合后，再重新发送。",
  eventStreamError: "事件流错误",
  steerNoActiveTurn: "当前没有进行中的回复可引导",
  steerUnsupported: "当前引擎版本不支持引导",
  steerFailed: "引导失败",
  steerPlaceholder: "回合进行中 — Enter 排队，Ctrl+Enter 引导本轮",
  steerAction: "引导当前回合（Ctrl+Enter）",
  steerNeedsText: "输入内容后可引导当前回合",
  steerUnavailablePlaceholder: "回合运行中 — Enter 排队，等本轮结束后执行",
  queueAction: "压入队列备忘——由你决定何时执行",
  queueTitle: "队列备忘（{n}）——选择执行前不会运行",
  queueTitleAuto: "队列备忘（{n}）——带 ⚡ 的会在回合结束后自动执行",
  queueClear: "清空全部队列备忘",
  queueRunTitle: "立即执行",
  queueEditTitle: "放回输入框",
  queueDropTitle: "从队列移除",
  queueQueuedInfo: "已压入队列备忘——在你选择执行前不会运行（共 {n} 条）。",
  queueQueuedAutoInfo: "已压入队列备忘——当前回合结束后会自动执行（共 {n} 条）。",
  queueAutoDispatchInfo: "回合已结束——开始执行队列最前面的自动备忘。",
  queueAutoOn: "这条备忘会在它上面那一轮结束后自动执行。",
  queueAutoOff: "这条备忘改为等你手动执行。",
  queueAutoEnableTitle: "回合结束后自动执行这条备忘",
  queueAutoDisableTitle: "保留这条备忘，等你手动执行",
  queueAutoBadge: "自动",
  queueBusyKept: "回合仍在运行，当前引擎不支持回合中引导——备忘保留在队列。等回合结束后执行，或先停止回合。",
  queueAlreadyEmpty: "队列备忘已为空。",
  queueCleared: "已清空 {n} 条队列备忘。",
  queueNotFound: "这条队列备忘已不在队列中——列表可能已刷新。",
  queueCollapse: "收起队列",
  queueExpand: "展开队列",
  queueAttachmentMissing: "以下附件文件已找不到，已跳过：{files}",
  queueThreadListHeader: "{n} 个会话中有待执行的备忘——点击打开",
  queueDraftTitle: "新对话（未发送）",
  steerBadge: "引导",
  steerBadgeTitle: "作为中途引导发送",
  steerUndelivered: "未送达",
  steerUndeliveredTitle: "本回合在引擎接收之前已结束，模型没有看到这段引导 — 请重新发送",
  engineRestarted: "CodeWhale 引擎已重启",
  engineRestartFailed: "重启引擎失败",
  engineNotRunning: "CodeWhale 引擎未运行",
  approvalRequired: "需要审批", allow: "允许", deny: "拒绝",
  thinkingToggle: "▶ 思考过程", thinkingOpen: "▼ 思考过程", thinkingClose: "▶ 思考过程",
  threadsCountPattern: "{n} 个会话",
  loadedThreadPattern: "已加载: {0}",
  contextUsageLabel: "上下文",
  contextUsageTooltip: "模型上下文窗口：已用 {percent}%（{used} / {window} tokens）",
  contextUsageTooltipNoWindow: "模型上下文窗口：已用 {percent}%",
  showAllWorkspaces: "显示所有工作区",
  filterCurrentWorkspace: "仅当前工作区",
  showArchivedSessions: "显示已归档会话",
  hideArchivedSessions: "隐藏已归档会话",
  commandMode: "/mode - 切换模式 (act/plan/operate)",
  commandModel: "/model - 切换模型",
  commandModels: "/models - 列出可用模型",
  commandReasoning: "/reasoning - 设置思考深度",
  commandConfig: "/config - 打开设置",
  commandSettings: "/settings - 显示当前设置",
  commandClear: "/clear - 清空聊天",
  commandInterrupt: "/interrupt - 中断当前对话",
  commandHelp: "/help - 显示帮助",
  commandCompact: "/compact - 压缩上下文",
  commandExit: "/exit - 关闭侧边栏",
  commandRename: "/rename - 重命名当前会话",
  commandSave: "/save - 保存对话",
  commandExport: "/export - 导出对话",
  commandContext: "/context - 显示上下文信息",
  commandTokens: "/tokens - 显示 Token 用量",
  commandCost: "/cost - 显示费用信息",
  commandStatus: "/status - 显示引擎状态",
  commandHome: "/home - 显示仪表盘",
  commandWorkspace: "/workspace - 设置工作区",
  commandTask: "/task - 管理任务",
  commandJobs: "/jobs [list] | show <id> | cancel <id> - 后台 shell 作业",
  commandAutomation: "/automation - 管理定时自动化任务",
  commandNew: "/new - 开始新会话",
  commandNote: "/note <文本> | add | list | remove <n> | clear | path - 管理工作区笔记",
  commandMemory: "/memory [show|pending|search <查询>|get <id>|remember <笔记>|approve <id>|reject <id>|forget <id>|clear <范围>] - 管理原生记忆库",
  commandTrust: "/trust - 管理信任设置",
  commandVerbose: "/verbose - 切换详细模式",
  commandTheme: "/theme - 更改主题 (GUI中不可用)",
  commandUndo: "/undo - 显示上一轮信息（完整撤销不受API支持）",
  commandRetry: "/retry - 重试上次对话",
  commandShare: "/share - 分享对话（不可用：需TUI HTTP服务器）",
  commandGoal: "/goal <目标> [| budget: <tokens>] | /goal clear - 设定或清除会话目标",
  commandSkills: "/skills - 列出技能（/skills <名称> 查看详情）",
  commandSkill: "/skill - 立即运行技能",
  commandMcp: "/mcp - 管理 MCP 服务器",
  commandNetwork: "/network - 管理网络规则",
  commandProvider: "/provider - 切换 API 提供商",
  commandQueue: "/queue - 管理消息队列",
  commandStash: "/stash - 暂存/恢复消息",
  commandHooks: "/hooks - 管理钩子",
  commandSubagents: "/subagents - 列出子代理",
  commandAgent: "/agent - 启动子代理",
  commandLinks: "/links - 显示 CodeWhale 链接",
  commandFeedback: "/feedback - 发送反馈",
  commandAttach: "/attach - 附加文件",
  commandAnchor: "/anchor <文本> | list | remove <n> - 管理压缩锚点",
  commandSessions: "/sessions - 管理会话",
  commandLoad: "/load - 加载会话",
  commandRelay: "/relay - 传递给下一个代理",
  commandInit: "/init - 初始化项目配置",
  commandLsp: "/lsp - LSP 设置",
  commandReview: "/review - 审查代码",
  commandRestore: "/restore - 从快照恢复",
  commandRlm: "/rlm - 递归语言模型",
  commandChange: "/change - 查看更新日志",
  commandCache: "/cache - 显示最近10轮的前缀缓存遥测数据",
  commandProfile: "/profile <名称> - 切换到指定配置档案",
  commandTranslate: "/translate - 开关翻译模式",
  commandSystem: "/system - 显示当前系统提示词",
  commandEdit: "/edit - 将上一条用户消息加载到输入框进行编辑",
  commandDiff: "/diff - 显示工作区的 git diff 输出",
  commandStatusline: "/statusline - 状态栏信息",
  commandLogout: "/logout - 登出",
  commandNotAvailableInGui: "此命令在 VSCode 扩展中不可用，请使用 TUI 终端。",
  attachFiles: "附加文件",
  removeAttachment: "移除",
  attachedFileCount: "已附加 {n} 个文件",
  fileNotSupported: "不支持的文件类型",
  imagePasteUnsupported: "仅支持附加 PNG、JPEG、GIF、WebP 图片",
  imagePasteInvalid: "无法读取图片内容",
  imagePasteTooLarge: "图片超过单张 5 MB 上限，请先缩小或裁剪",
  fileDropTooLarge: "拖拽文件超过 50 MB 上限，更大的文件请使用附件按钮添加",
  fileDropUnreadable: "无法读取拖入文件的内容，请改用附件按钮添加",
  changes: "变更",
  noFileChanges: "本次会话无文件变更",
  fileChanges: "文件变更",
  changesCount: "{n} 处变更",
  filesCount: "{n} 个文件",
  changeFromCommand: "来自命令的工作区快照",
  changeTurnLabel: "第 {n} 轮",
  turnPromptPinTooltip: "跳回本轮的提示词",
  turnPromptNoText: "本轮提示词没有文字内容",
  transcriptScrollHere: "到这里",
  transcriptScrollTop: "到顶",
  transcriptScrollBottom: "到底",
  locateChange: "定位",
  locateChangeTooltip: "跳转到产生此变更的工具调用卡片",
  viewDiff: "查看差异",
  viewDiffTooltip: "在差异视图中对比文件变更",
  diffUnavailableTooltip: "该文件在此次编辑之后又有了改动，无法还原这次编辑的差异视图。+/- 描述的是这次编辑本身的规模。",
  diffUnavailable: "已不再持有该变更的差异内容，无法打开对比视图。可改用「打开文件」，或重新加载会话。",
  openFile: "打开文件",
  openFileTooltip: "在编辑器中打开文件",
  noChanges: "本轮无文件变更",
  changesThisTurn: "本轮文件变更",
  fileCreated: "新建",
  fileModified: "修改",
  fileDeleted: "删除",
  addedLines: "+{n}",
  removedLines: "-{n}",
  // 撤销 / 重试 / 回滚
  undoLastTurn: "撤销上一轮",
  retryLastTurn: "重试上一轮",
  undoLabel: "撤销",
  retryLabel: "重试",
  revertFile: "回滚",
  revertFileTooltip: "回滚此文件最近一次的变更记录",
  revertThisFile: "回滚此文件",
  revertConfirmTitle: "确认回滚文件?",
  revertConfirmMessage: '这将把「{filePath}」恢复到本轮开始之前的状态。该操作不可撤销,是否继续?',
  revertConfirmButton: "回滚",
  revertCancelButton: "取消",
  revertNotSupported: "暂不支持单文件回滚。请使用“撤销上一轮”恢复整轮更改。",
  revertNoSnapshot: "该变更没有对应的引擎还原点,无法单独回滚:工作区快照可能已关闭,或该还原点已被清理。请改用“撤销上一轮”恢复整轮更改。",
  revertFileChanged: "面板记录该变更之后,文件内容发生了变化,因此没有执行回滚。变更记录已按文件当前内容刷新,再次点击“回滚”即可恢复。",
  revertNothingToRevert: "该文件已与记录的还原点一致,无需回滚。",
  revertUnreadableFile: "无法读取该文件以核对当前内容,因此没有执行回滚。请改用“撤销上一轮”。",
  revertUntrusted: "引擎仅在受信任的线程中恢复工作区文件。请开启 /trust 或把该线程切换为完全访问后重试。",
  revertBusy: "引擎正在该工作区执行另一轮对话,或其工作区目录不可用。请等待本轮结束后重试。",
  revertStaleRecord: "引擎已不再持有该变更的还原点。请重新加载会话后再选择该变更。",
  revertSuccess: (filePath) => `已将「${filePath}」回滚到上一次记录的状态。`,
  revertFailed: "回滚失败",
  revertUnsupportedTooltip: "暂不支持单文件回滚。请使用“撤销上一轮”。",
  undoConfirmTitle: "确认撤销上一轮?",
  undoConfirmMessage: "这会从视图中移除最后一组用户/助手消息。服务器端的轮次历史仍然保留,AI 在后续轮次中仍会看到你之前的内容。",
  undoConfirmButton: "撤销",
  undoNotSupported: "当前连接的 TUI 运行时尚未提供 patch-undo 接口,无法执行撤销。",
  undoUnsupportedTooltip: "当前 TUI 运行时不支持撤销",
  retryConfirmTitle: "确认重试上一轮?",
  retryConfirmMessage: "这会移除最后一组消息,并重新发送你最后一条消息。原助手回复将被覆盖。",
  retryConfirmButton: "重试",
  undoNoTurns: "没有可撤销的轮次,对话为空。",
  undoSuccess: (turnId) => `已撤销轮次 ${turnId}。该组消息已在视图中隐藏;如需恢复,可使用 /load-session。`,
  retryNoTurns: "没有可重试的用户消息。",
  retrySuccess: (turnId) => `正在重试轮次 ${turnId}…`,
  retryInterrupted: "重试被中断:当前已有一个轮次正在运行,请先使用 /interrupt。",
  retryNotSupported: "当前连接的 TUI 运行时尚未提供 retry 接口,无法执行重试。",
  retryUnsupportedTooltip: "当前 TUI 运行时不支持重试",
  // 从指定轮次分叉
  forkFromTurnLabel: "分叉",
  forkFromTurnTooltip: "从这条回答继续:新会话保留这一轮及之前的对话,之后的对话留在原会话,并把原来接下来问的内容放回输入框。",
  forkNotSupported: "当前连接的 TUI 运行时尚未提供 fork-at-turn 接口,无法从指定轮次分叉。",
  forkNoThread: "分叉需要一个已打开的会话:点「继续」把该会话打开,再从其中某一轮分叉。",
  forkBadTurn: "该轮次已不是这次对话的分叉点。请重新加载后再次选择,当前没有任何内容被改动。",
  forkRunning: "正在分叉这段对话…",
  hostOperationHint: "操作还在进行中——发送会等到它完成,这样消息才会落在你正在看的这段对话里。",
  undoRunning: "正在撤销上一轮…",
  retryRunning: "正在重试上一轮…",
  operationBusy: "另一个操作还没结束,请稍候再试。",
  continueSessionLabel: "继续",
  continueSessionTooltip: "把这个已保存的会话打开成活动会话,以便在它里面继续工作,或从其中某一轮分叉。不会发送任何内容。",
  continueSessionRunning: "正在打开该会话…",
  continueSessionSuccess: "已作为活动会话打开。现在每条回答下方都有「分叉」。",
  continueSessionNoSession: "当前没有可继续的已保存会话。",
  continueSessionFailed: "打开该会话失败",
  forkSuccess: (turnId) => `已分叉到 ${turnId}:新会话保留这一轮及之前的对话,原来接下来问的内容已放回输入框;原会话保持不变。`,
  forkFailed: "分叉失败",
  // 上一轮信息
  lastTurnLabel: "上一轮",
  lastTurnNoPrevious: "没有可用的上一轮。",
  // 针对新建文件的回滚
  revertWillDelete: "(将删除该文件)",
  // 会话搜索与删除
  searchSessions: "搜索",
  searchPlaceholder: "搜索会话...",
  deleteSession: "删除",
  deleteSessionConfirmTitle: "确认删除会话?",
  deleteSessionConfirmMessage: "将永久删除会话「{title}」，此操作不可撤销。",
  deleteSessionConfirmButton: "删除",
  deleteSessionSuccess: "会话已删除",
  deleteSessionFailed: "删除会话失败",
  mcpRemoveConfirmTitle: "移除 MCP 服务器?",
  mcpRemoveConfirmMessage: "将从全局 MCP 配置中移除「{name}」。项目与插件里的条目不受影响。",
  mcpRemoveConfirmButton: "移除",
  noSearchResults: "没有匹配的会话",
  sessionForkBadge: "分叉",
  forkFromMissing: "分叉自「{source}」— 不在当前列表中",
  sessionArchivedBadge: "已归档",
  sessionArchivedBadgeTitle:
    "已超出活动会话窗口，因此默认不显示；打开和继续使用与其它会话完全一样。",
  threadForkFrom: "分叉自「{source}」",
  forkTooltip: "分叉自「{source}」：此分支保留到分叉点为止的对话，其后的轮次留在原会话。",
  forkTooltipPoint: "分叉时原会话已有 {count} 条消息。",
  // Agent panel
  agents: "子代理",
  skills: "技能",
  skillsInstall: "安装",
  skillsInstallPlaceholder: "github:owner/repo、URL 或 registry 名称",
  skillsInstallProject: "项目",
  skillsInstallGlobal: "全局",
  skillsRefresh: "刷新",
  skillsEmpty: "尚未安装技能。可创建 ~/.codewhale/skills/<name>/SKILL.md，或从 GitHub 安装。",
  skillsActivate: "为下一条消息激活",
  skillsUpdate: "更新",
  skillsUninstall: "移除",
  skillsTrust: "信任",
  skillsAudit: "审计",
  skillsEnable: "启用",
  skillsDisable: "禁用",
  skillsArmed: "技能「{name}」已就绪，将应用于下一条消息",
  skillsArmedClear: "取消已就绪的技能",
  skillBadgeTitle: "本条消息携带技能「{name}」",
  skillsNoActivation: "当前引擎无法返回技能正文，因此不能激活；列表与开关仍可用。",
  skillsNoLifecycle: "当前引擎没有技能安装/更新/移除/信任接口；面板只能列表与开关。",
  skillsSearchPlaceholder: "搜索技能…",
  skillsNoMatch: "没有匹配的技能。",
  skillsProject: "项目",
  skillsGlobal: "全局",
  skillsBuiltIn: "内置技能",
  // MCP panel
  mcp: "MCP",
  mcpRefresh: "刷新",
  mcpAdd: "添加服务器",
  mcpImports: "审查导入",
  mcpEmpty: "尚未配置 MCP 服务器。可以添加一个，或查看本机其他工具已有的配置。",
  mcpNoManagement: "当前引擎没有 MCP 管理接口；如需在此管理，请更新 CodeWhale 引擎。",
  mcpConnect: "连接并列出工具",
  mcpEnable: "启用",
  mcpDisable: "禁用",
  mcpRemove: "移除",
  mcpConnected: "已连接",
  mcpNotConnected: "未连接",
  mcpAuthRequired: "需要认证",
  mcpRequired: "必需",
  mcpManagedElsewhere: "该条目属于项目或插件配置，请在其来源处修改。",
  mcpGroupProject: "项目",
  mcpGroupGlobal: "全局",
  mcpGroupPlugin: "插件",
  mcpGroupOther: "其他",
  mcpToolsTitle: "工具",
  mcpNoTools: "该服务器未提供任何工具。",
  mcpAddTitle: "添加 MCP 服务器",
  mcpFieldName: "名称",
  mcpFieldTransport: "类型",
  mcpFieldCommand: "命令",
  mcpFieldArgs: "参数（每行一个）",
  mcpFieldUrl: "URL",
  mcpFieldEnv: "环境变量（每行 KEY=value）",
  mcpPasteJson: "粘贴 JSON",
  mcpPasteFill: "填充表单",
  mcpPasteError: "不是有效的 MCP 服务器 JSON。",
  mcpAddSubmit: "添加",
  mcpCancel: "取消",
  mcpSuggested: "推荐",
  mcpImportsTitle: "从其他工具导入",
  mcpImportsEmpty: "~/.claude.json、项目 .mcp.json 与市场里都没有可导入的项。",
  mcpImportsProblems: "以下来源无法安全读取：",
  mcpApprove: "批准",
  mcpDecline: "拒绝",
  mcpImportBlocked: "来源处已禁用",
  mcpImportConflict: "名称已被占用",
  // Memory panel
  memory: "记忆",
  memoryRefresh: "刷新",
  memoryEmpty: "还没有记忆。你在这里添加的、或模型记住的内容，都会出现在这里。",
  memoryNoMatch: "没有符合当前筛选的记忆。",
  memorySearchPlaceholder: "搜索记忆…",
  memoryRememberPlaceholder: "记一条…",
  memoryRemember: "记住",
  memoryScopeGlobal: "全局",
  memoryScopeWorkspace: "工作区",
  memoryScopeSession: "本次对话",
  memoryFilterAll: "全部",
  memoryFilterPending: "待审",
  memoryStatusCandidate: "候选",
  memoryStatusActive: "生效",
  memoryStatusStale: "陈旧",
  memoryStatusSuperseded: "已取代",
  memoryStatusRejected: "已拒绝",
  memoryApprove: "批准 —— 之后的回合会得到它",
  memoryReject: "拒绝 —— 不会交给模型",
  memoryForget: "遗忘 —— 之后的回合不会再得到它",
  memoryPin: "固定 —— 保住它在上下文预算里的位置",
  memoryUnpin: "取消固定",
  memorySuppress: "排除 —— 仍保留在库中，但永不交给模型",
  memoryUnsuppress: "重新纳入",
  memoryFreshnessLabel: "新鲜度：{value}",
  memoryInContext: "已在上下文中",
  memoryNoStore: "当前引擎没有记忆接口。如需在此维护记忆，请更新 CodeWhale 引擎。",
  memoryTruncated: "只显示第一页；库中还有更多条目。",
  memoryPinnedBadge: "已固定",
  memorySuppressedBadge: "已排除",
  // Memos panel
  memos: "备忘",
  memosRefresh: "刷新备忘",
  memosEmpty: "所有会话都没有待执行的备忘。用输入框的队列按钮压入一条，它会在这里等你决定何时执行。",
  memosOpenThread: "打开此会话——其中的备忘在你执行前不会运行",
  // Automations panel
  automations: "定时任务",
  automationsRefresh: "刷新定时任务",
  automationsEmpty: "还没有定时任务。新建一个，它就会按计划自己运行——内容可以直接从备忘里选。",
  automationsCreate: "新建定时任务",
  automationsCreateTitle: "新建定时任务",
  automationsNamePlaceholder: "名称——这个计划是做什么的",
  automationsPromptPlaceholder: "每次运行时执行什么……",
  automationsSourceManual: "自己写",
  automationsSourceMemos: "从备忘选择",
  automationsMemosEmpty: "没有可选的备忘。先用输入框的队列按钮压入一条。",
  automationsMemosPick: "用这条备忘作为执行内容",
  automationsPromptFromMemo: "内容来自一条备忘——在这里修改不会改动备忘本身",
  automationsScheduleLabel: "计划",
  automationsPresetDaily: "每天",
  automationsPresetWeekly: "每周",
  automationsPresetHourly: "每小时",
  automationsPresetOnce: "一次",
  automationsPresetCustom: "自定义",
  automationsTimeLabel: "时间",
  automationsMinuteLabel: "每小时的分钟",
  automationsDayLabels: "一,二,三,四,五,六,日",
  automationsRrulePlaceholder: "FREQ=…（例如 FREQ=CRON;EXPR=30 9 * * 1-5）",
  automationsCreateSubmit: "创建",
  automationsRunNow: "立即运行",
  automationsPause: "暂停",
  automationsResume: "恢复",
  automationsDelete: "删除",
  automationsNextRun: "下次 {when}",
  automationsNeverRun: "从未运行",
  automationsNotScheduled: "未排期",
  automationsCreated: "已创建定时任务：{name}",
  automationsFailed: "定时任务操作失败",
  automationsLoadFailed: "无法从引擎读取定时任务；下面显示的是上一次读到的内容。",
  automationsAllowShell: "允许执行命令——不勾选时，任务只能读取和回答，不能执行",
  automationsRunTriggered: "已触发定时任务——它会在后台运行。",
  automationsCreateNeeds: "还差：{fields}",
  automationsFieldName: "名称",
  automationsFieldPrompt: "要执行的内容",
  automationsFieldDate: "日期",
  automationsFieldSchedule: "计划表达式",
  automationsTimePast: "这个时间已经过去了——请选一个更晚的时间。",
  automationsDeleteConfirm: "删除定时任务「{name}」？它的运行历史也会一并删除。",
  automationsEdit: "编辑",
  automationsEditTitle: "编辑定时任务",
  automationsUpdateSubmit: "保存",
  automationsUpdated: "已更新定时任务：{name}",
  automationsUpdateConflict: "这个任务在你编辑期间被别处修改了。列表已刷新，请重新打开再试。",
  noAgentRuns: "暂无子代理运行",
  agentRunGone: "该子代理运行已不在当前引擎中——已结束的运行约一小时后会从运行列表里清理。",
  agentStatusQueued: "排队中",
  agentStatusStarting: "启动中",
  agentStatusRunning: "运行中",
  agentStatusWaitingForUser: "等待输入",
  agentStatusModelWait: "等待模型",
  agentStatusRunningTool: "执行工具中",
  agentStatusCompleted: "已完成",
  agentStatusFailed: "失败",
  agentStatusCancelled: "已取消",
  agentStatusInterrupted: "已中断",
  agentObjective: "目标",
  agentModel: "模型",
  agentSteps: "步骤",
  agentResult: "结果",
  agentError: "错误",
  agentRole: "角色",
  agentArtifacts: "产物",
  agentUsage: "Token 用量",
  agentStartTime: "运行时刻",
  agentCreatedAt: "创建于",
  agentElapsed: "已运行",
  agentDuration: "耗时",
  agentSpawned: "已启动",
  agentDelegating: "委派中",
  agentFanout: "扇出",
  // Fleet panel
  fleet: "车队",
  noFleetRuns: "暂无车队运行",
  fleetWorkers: "工作者",
  fleetTasks: "任务",
  fleetReceipts: "回执",
  fleetStart: "启动",
  fleetStop: "停止",
  fleetRestart: "重启",
  fleetStatus: "状态",
  fleetAttempts: "尝试",
  fleetScore: "得分",
  fleetViewReply: "查看最后回复",
  fleetTaskInstructions: "提示词",
  fleetNewFromRun: "从此创建新运行",
  fleetNewFromRunHint: "用本运行的角色和任务预填创建对话框",
  fleetEvFilterIssues: "异常",
  fleetEvFilterProgress: "进展",
  fleetEvFilterAll: "全部",
  fleetTaskFailure: "失败原因",
  fleetEvRunCreated: "运行创建",
  fleetEvRunStatus: "状态变更",
  fleetEvEnqueued: "任务入队",
  fleetEvLeased: "任务领取",
  fleetEvTerminal: "任务结束",
  fleetEvReceipt: "任务回执",
  fleetEvHeartbeat: "心跳",
  fleetEvAlert: "告警",
  fleetInterrupt: "中断",
  fleetStEnqueued: "已入队",
  fleetStLeased: "已领取",
  fleetStCompleted: "已完成",
  fleetStFailed: "失败",
  fleetStCancelled: "已取消",
  fleetStUnknown: "未知",
  fleetStOnline: "在线",
  fleetStBusy: "忙碌",
  fleetStOffline: "离线",
  fleetStUnhealthy: "异常",
  fleetStDraining: "退出中",
  fleetStRetired: "已退役",
  fleetStQueued: "排队中",
  fleetStPending: "等待中",
  fleetStRunning: "运行中",
  fleetStPaused: "已暂停",
  fleetStEnqueuedHint: "排队中，等待 worker 领取执行",
  fleetLatestMessage: "最新消息",
  fleetNoWorkers: "暂无工作者",
  fleetNoTasks: "暂无任务",
  fleetNoReceipts: "暂无回执",
  fleetRunId: "运行",
  fleetTaskCount: "任务数",
  fleetWorkerCount: "工作者数",
  fleetCreate: "创建车队运行",
  fleetCreateDesc: "并行启动多个 agent。第 1 步填写基本信息 · 第 2 步声明角色（谁来做）· 第 3 步添加任务并给每个任务指定角色（做什么）。",
  fleetCreateName: "名称（可选）",
  fleetCreateWorkflowId: "工作流 ID",
  fleetCreateMaxWorkers: "最大并发数（可选）",
  fleetCreateRoles: "角色",
  fleetCreateRolesHint: "可选：该角色使用的代理配置",
  fleetProfileNone: "默认（不指定 profile）",
  fleetCreateStartNow: "创建后立即启动",
  fleetCreateBasics: "基本信息",
  fleetCreateBasicsDesc: "为本次运行起一个可选的显示名，并填一个唯一的工作流 ID。",
  fleetCreateRolesDesc: "每个角色对应一类工作者。agent_profile 可选，用于指定该角色使用的代理配置。",
  fleetCreateTasksDesc: "每个任务指定一个角色。所有声明的角色都必须至少被一个任务使用。",
  fleetCreateTasks: "任务",
  fleetCreateAddRole: "添加角色",
  fleetCreateAddTask: "添加任务",
  fleetCreateTaskId: "任务 ID",
  fleetCreateTaskName: "任务名",
  fleetCreateTaskRole: "角色",
  fleetCreateTaskObjective: "目标（可选）",
  fleetCreateTaskInstructions: "指令",
  fleetCreateRemove: "移除",
  fleetCreateSubmit: "创建运行",
  fleetCreateTokenError: "必须是简单的 ASCII 标识：字母、数字、'-'、'_'、'.'（最长 128 字节）",
  fleetCreateDuplicate: "在本运行中重复；ID 在同一运行内必须唯一",
  // Goal control plane
  goalStatus: "状态",
  goalBudget: "预算",
  goalTokensUsed: "已用 Token",
  goalTimeUsed: "已用时长",
  goalContinuations: "续接次数",
  goalSet: "设定目标",
  goalEdit: "编辑",
  goalComplete: "完成",
  goalBlock: "阻塞",
  goalDelete: "删除",
  goalObjectivePlaceholder: "描述目标…",
  goalNoGoal: "该线程尚未设定目标",
  goalTokenBudgetLabel: "Token 预算（可选）",
  goalCreatedAt: "创建于",
  goalBudgetTooltip: "已用 Token 与该目标 Token 预算的对比",
  goalTokensUsedTooltip: "为达成此目标已消耗的 Token 总量",
  goalTimeUsedTooltip: "为达成此目标已花费的有效时长",
  goalContinuationsTooltip: "该目标被续接的次数",
  goalBudgetExceeded: "已超预算",
  goalNeedsThread: "目标需要线程：先发送一条消息开始对话，再设定目标。",
  workspaceTrustRequiredTitle: "CodeWhale 无法启动：当前工作区未受信任。",
  workspaceTrustManageAction: "管理信任工作区",
  workspaceUntrustedTitle: "此工作区未受信任",
  workspaceUntrustedBody: "在信任之前，项目 skills、命令、hooks、MCP 服务器和项目上下文都会被跳过；其余功能不受影响。",
  workspaceTrustAction: "信任此工作区",
  workspaceTrustTerminalAction: "在终端中完成",
  workspaceTrustDismiss: "隐藏",
  workspaceTrustGranted: "已信任此工作区。项目 skills、命令、hooks 与项目上下文将在下一轮对话中生效。",
  workspaceTrustMcpNote: "项目 MCP 服务器将在引擎重启后加载。",
  workspaceTrustRestartAction: "重启引擎",
  workspaceTrustFailed: "无法信任该工作区：{error}",
  workspaceTrustTerminalHint: "若要在终端中完成，请运行 {command}，然后执行 `/trust on --save`。",
  workspaceTrustCopyAction: "复制命令",
  workspaceTrustCopied: "命令已复制到剪贴板。",
};

const translations: Record<string, Translations> = {
  en, "en-us": en, "en-gb": en,
  "zh-cn": zhCn, "zh-CN": zhCn, "zh-tw": zhCn, zh: zhCn,
};

// ── Public API ──

/** Full translation table for extension-side messages */
export function t(): Translations {
  const lang = vscode.env.language.toLowerCase();
  return translations[lang] || en;
}

/** Returns "zh-cn" or "en" */
export function currentLocale(): string {
  const lang = vscode.env.language.toLowerCase();
  if (lang.startsWith("zh")) return "zh-cn";
  return "en";
}

/**
 * JSON-serialisable subset for embedding in webview HTML.
 * Functions (threadsCount, loadedThread) are serialised as replaceable strings.
 */
export function webviewTranslations(tr: Translations) {
  return {
    locale: tr.locale || "en",
    history: tr.history,
    threads: tr.threads,
    sessions: tr.sessions,
    tasks: tr.tasks,
    work: tr.work,
    activity: tr.activity,
    agentStatus: tr.agentStatus,
    agentStatusTitle: tr.agentStatusTitle,
    agentStatusWaiting: tr.agentStatusWaiting,
    agentStatusWaitingOne: tr.agentStatusWaitingOne,
    agentStatusWaitingMany: tr.agentStatusWaitingMany,
    closePanel: tr.closePanel,
    activityTabHint: tr.activityTabHint,
    activitySectionsTitle: tr.activitySectionsTitle,
    activitySectionsHint: tr.activitySectionsHint,
    activityAllHidden: tr.activityAllHidden,
    newThread: tr.newThread,
    compact: tr.compact,
    interrupt: tr.interrupt,
    togglePanel: tr.togglePanel,
    send: tr.send,
    inputPlaceholder: tr.inputPlaceholder,
    initializing: tr.initializing,
    ready: tr.ready,
    thinking: tr.thinking,
    streaming: tr.streaming,
    processing: tr.processing,
    turnElapsedTitle: tr.turnElapsedTitle,
    turnDurationTooltip: tr.turnDurationTooltip,
    turnCompletedAt: tr.turnCompletedAt,
    turnCompletedAtTooltip: tr.turnCompletedAtTooltip,
    sessionWorked: tr.sessionWorked,
    sessionWorkedTooltip: tr.sessionWorkedTooltip,
    error: tr.error,
    toolInterrupted: tr.toolInterrupted,
    toolTimedOut: tr.toolTimedOut,
    toolKilled: tr.toolKilled,
    toolExitCode: tr.toolExitCode,
    approvalAwaiting: tr.approvalAwaiting,
    approvalRemember: tr.approvalRemember,
    approvalRememberRepo: tr.approvalRememberRepo,
    userInputRequired: tr.userInputRequired,
    userInputAwaiting: tr.userInputAwaiting,
    userInputQuestionsCount: tr.userInputQuestionsCount,
    userInputProgress: tr.userInputProgress,
    userInputMultiHint: tr.userInputMultiHint,
    userInputSelected: tr.userInputSelected,
    userInputConfirmSelect: tr.userInputConfirmSelect,
    userInputConfirmed: tr.userInputConfirmed,
    userInputMultiSelectHint: tr.userInputMultiSelectHint,
    noConversations: tr.noConversations,
    threadAttention: tr.threadAttention,
    threadsNeedsYou: tr.threadsNeedsYou,
    threadsRunning: tr.threadsRunning,
    threadsRecent: tr.threadsRecent,
    threadsLoading: tr.threadsLoading,
    threadsLoadFailed: tr.threadsLoadFailed,
    threadsRetry: tr.threadsRetry,
    loadingConversation: tr.loadingConversation,
    goalBackgroundRun: tr.goalBackgroundRun,
    goalBackgroundHint: tr.goalBackgroundHint,
    goalBackgroundSection: tr.goalBackgroundSection,
    goalResume: tr.goalResume,
    noTasks: tr.noTasks,
    taskCreate: tr.taskCreate,
    taskCreateTitle: tr.taskCreateTitle,
    taskCreatePlaceholder: tr.taskCreatePlaceholder,
    taskCreateSubmit: tr.taskCreateSubmit,
    taskRefresh: tr.taskRefresh,
    taskDetails: tr.taskDetails,
    taskOpenThread: tr.taskOpenThread,
    taskAttention: tr.taskAttention,
    taskNeedsAttention: tr.taskNeedsAttention,
    taskPendingApprovals: tr.taskPendingApprovals,
    taskPendingInputs: tr.taskPendingInputs,
    taskContinueInThread: tr.taskContinueInThread,
    threadsCountPattern: tr.threadsCountPattern,
    modelLabel: tr.modelLabel,
    workspaceLabel: tr.workspaceLabel,
    loadedThreadPattern: tr.loadedThreadPattern,
    contextUsageLabel: tr.contextUsageLabel,
    contextUsageTooltip: tr.contextUsageTooltip,
    contextUsageTooltipNoWindow: tr.contextUsageTooltipNoWindow,
    showAllWorkspaces: tr.showAllWorkspaces,
    showArchivedSessions: tr.showArchivedSessions,
    hideArchivedSessions: tr.hideArchivedSessions,
    filterCurrentWorkspace: tr.filterCurrentWorkspace,
    approvalRequired: tr.approvalRequired,
    allow: tr.allow,
    deny: tr.deny,
    thinkingToggle: tr.thinkingToggle,
    thinkingOpen: tr.thinkingOpen,
    thinkingClose: tr.thinkingClose,
    contextCompacted: tr.contextCompacted,
    compactionSummaryLabel: tr.compactionSummaryLabel,
    compactFailed: tr.compactFailed,
    sendFailed: tr.sendFailed,
    initFailed: tr.initFailed,
    eventStreamError: tr.eventStreamError,
    steerPlaceholder: tr.steerPlaceholder,
    steerAction: tr.steerAction,
    steerNeedsText: tr.steerNeedsText,
    steerUnavailablePlaceholder: tr.steerUnavailablePlaceholder,
    queueAction: tr.queueAction,
    queueTitle: tr.queueTitle,
    queueTitleAuto: tr.queueTitleAuto,
    queueClear: tr.queueClear,
    queueRunTitle: tr.queueRunTitle,
    queueEditTitle: tr.queueEditTitle,
    queueDropTitle: tr.queueDropTitle,
    queueQueuedInfo: tr.queueQueuedInfo,
    queueQueuedAutoInfo: tr.queueQueuedAutoInfo,
    queueAutoDispatchInfo: tr.queueAutoDispatchInfo,
    queueAutoOn: tr.queueAutoOn,
    queueAutoOff: tr.queueAutoOff,
    queueAutoEnableTitle: tr.queueAutoEnableTitle,
    queueAutoDisableTitle: tr.queueAutoDisableTitle,
    queueAutoBadge: tr.queueAutoBadge,
    queueBusyKept: tr.queueBusyKept,
    queueAlreadyEmpty: tr.queueAlreadyEmpty,
    queueCleared: tr.queueCleared,
    queueNotFound: tr.queueNotFound,
    queueCollapse: tr.queueCollapse,
    queueExpand: tr.queueExpand,
    queueAttachmentMissing: tr.queueAttachmentMissing,
    queueThreadListHeader: tr.queueThreadListHeader,
    queueDraftTitle: tr.queueDraftTitle,
    steerBadge: tr.steerBadge,
    steerBadgeTitle: tr.steerBadgeTitle,
    steerUndelivered: tr.steerUndelivered,
    steerUndeliveredTitle: tr.steerUndeliveredTitle,
    engineRestarted: tr.engineRestarted,
    engineRestartFailed: tr.engineRestartFailed,
    engineNotRunning: tr.engineNotRunning,
    modeLabel: tr.modeLabel,
    permissionLabel: tr.permissionLabel,
    scopeThreadLabel: tr.scopeThreadLabel,
    scopeDefaultLabel: tr.scopeDefaultLabel,
    scopeDefaultTitle: tr.scopeDefaultTitle,
    reasoningEffortLabel: tr.reasoningEffortLabel,
    providerNeedsLogin: tr.providerNeedsLogin,
    providerNoKey: tr.providerNoKey,
    threadRouteMarker: tr.threadRouteMarker,
    routeMoveTitle: tr.routeMoveTitle,
    routeMoveBody: tr.routeMoveBody,
    routeMoveConfirm: tr.routeMoveConfirm,
    routeMoveCancel: tr.routeMoveCancel,
    modelChangeTitle: tr.modelChangeTitle,
    modelChangeBody: tr.modelChangeBody,
    modelChangeConfirm: tr.modelChangeConfirm,
    planApproveButton: tr.planApproveButton,
    planApproveButtonHint: tr.planApproveButtonHint,
    welcomeTitle: tr.welcomeTitle,
    welcomeSubtitle: tr.welcomeSubtitle,
    welcomeQuote: tr.welcomeQuote,
    welcomeQuoteAuthor: tr.welcomeQuoteAuthor,
    welcomeSuggestionTitle: tr.welcomeSuggestionTitle,
    welcomeSuggestion1: tr.welcomeSuggestion1,
    welcomeSuggestion2: tr.welcomeSuggestion2,
    welcomeSuggestion3: tr.welcomeSuggestion3,
    welcomeSuggestion4: tr.welcomeSuggestion4,
    noActiveWork: tr.noActiveWork,
    cancel: tr.cancel,
    goal: tr.goal,
    checklist: tr.checklist,
    strategy: tr.strategy,
    completionPct: tr.completionPct,
    readyTimedOut: tr.readyTimedOut,
    note: tr.note,
    noPreviousMessage: tr.noPreviousMessage,
    justNow: tr.justNow,
    minutesAgoPattern: tr.minutesAgoPattern,
    hoursAgoPattern: tr.hoursAgoPattern,
    daysAgoPattern: tr.daysAgoPattern,
    commandMode: tr.commandMode,
    commandModel: tr.commandModel,
    commandModels: tr.commandModels,
    commandReasoning: tr.commandReasoning,
    commandConfig: tr.commandConfig,
    commandSettings: tr.commandSettings,
    commandClear: tr.commandClear,
    commandInterrupt: tr.commandInterrupt,
    commandHelp: tr.commandHelp,
    commandCompact: tr.commandCompact,
    commandExit: tr.commandExit,
    commandRename: tr.commandRename,
    commandSave: tr.commandSave,
    commandExport: tr.commandExport,
    commandContext: tr.commandContext,
    commandTokens: tr.commandTokens,
    commandCost: tr.commandCost,
    commandStatus: tr.commandStatus,
    commandHome: tr.commandHome,
    commandWorkspace: tr.commandWorkspace,
    commandTask: tr.commandTask,
    commandJobs: tr.commandJobs,
    commandAutomation: tr.commandAutomation,
    commandNew: tr.commandNew,
    commandNote: tr.commandNote,
    commandMemory: tr.commandMemory,
    commandTrust: tr.commandTrust,
    commandVerbose: tr.commandVerbose,
    commandTheme: tr.commandTheme,
    commandUndo: tr.commandUndo,
    commandRetry: tr.commandRetry,
    commandShare: tr.commandShare,
    commandGoal: tr.commandGoal,
    commandSkills: tr.commandSkills,
    commandSkill: tr.commandSkill,
    commandMcp: tr.commandMcp,
    commandNetwork: tr.commandNetwork,
    commandProvider: tr.commandProvider,
    commandQueue: tr.commandQueue,
    commandStash: tr.commandStash,
    commandHooks: tr.commandHooks,
    commandSubagents: tr.commandSubagents,
    commandAgent: tr.commandAgent,
    commandLinks: tr.commandLinks,
    commandFeedback: tr.commandFeedback,
    commandAttach: tr.commandAttach,
    commandAnchor: tr.commandAnchor,
    commandSessions: tr.commandSessions,
    commandLoad: tr.commandLoad,
    commandRelay: tr.commandRelay,
    commandInit: tr.commandInit,
    commandLsp: tr.commandLsp,
    commandReview: tr.commandReview,
    commandRestore: tr.commandRestore,
    commandRlm: tr.commandRlm,
    commandChange: tr.commandChange,
    commandCache: tr.commandCache,
    commandProfile: tr.commandProfile,
    commandTranslate: tr.commandTranslate,
    commandSystem: tr.commandSystem,
    commandEdit: tr.commandEdit,
    commandDiff: tr.commandDiff,
    commandStatusline: tr.commandStatusline,
    commandLogout: tr.commandLogout,
    commandNotAvailableInGui: tr.commandNotAvailableInGui,
    attachFiles: tr.attachFiles,
    removeAttachment: tr.removeAttachment,
    attachedFileCount: tr.attachedFileCount,
    fileNotSupported: tr.fileNotSupported,
    changes: tr.changes,
    noFileChanges: tr.noFileChanges,
    fileChanges: tr.fileChanges,
    changesCount: tr.changesCount,
    filesCount: tr.filesCount,
    changeFromCommand: tr.changeFromCommand,
    changeTurnLabel: tr.changeTurnLabel,
    turnPromptPinTooltip: tr.turnPromptPinTooltip,
    turnPromptNoText: tr.turnPromptNoText,
    transcriptScrollHere: tr.transcriptScrollHere,
    transcriptScrollTop: tr.transcriptScrollTop,
    transcriptScrollBottom: tr.transcriptScrollBottom,
    locateChange: tr.locateChange,
    locateChangeTooltip: tr.locateChangeTooltip,
    viewDiff: tr.viewDiff,
    viewDiffTooltip: tr.viewDiffTooltip,
    diffUnavailableTooltip: tr.diffUnavailableTooltip,
    diffUnavailable: tr.diffUnavailable,
    openFile: tr.openFile,
    openFileTooltip: tr.openFileTooltip,
    noChanges: tr.noChanges,
    changesThisTurn: tr.changesThisTurn,
    fileCreated: tr.fileCreated,
    fileModified: tr.fileModified,
    fileDeleted: tr.fileDeleted,
    addedLines: tr.addedLines,
    removedLines: tr.removedLines,
    // Undo / Retry / Revert
    undoLastTurn: tr.undoLastTurn,
    retryLastTurn: tr.retryLastTurn,
    undoLabel: tr.undoLabel,
    retryLabel: tr.retryLabel,
    revertFile: tr.revertFile,
    revertFileTooltip: tr.revertFileTooltip,
    revertThisFile: tr.revertThisFile,
    revertConfirmTitle: tr.revertConfirmTitle,
    revertConfirmMessage: tr.revertConfirmMessage,
    revertConfirmButton: tr.revertConfirmButton,
    revertCancelButton: tr.revertCancelButton,
    revertNotSupported: tr.revertNotSupported,
    revertSuccess: tr.revertSuccess,
    revertFailed: tr.revertFailed,
    revertUnsupportedTooltip: tr.revertUnsupportedTooltip,
    undoConfirmTitle: tr.undoConfirmTitle,
    undoConfirmMessage: tr.undoConfirmMessage,
    undoConfirmButton: tr.undoConfirmButton,
    undoNotSupported: tr.undoNotSupported,
    undoUnsupportedTooltip: tr.undoUnsupportedTooltip,
    retryConfirmTitle: tr.retryConfirmTitle,
    retryConfirmMessage: tr.retryConfirmMessage,
    retryConfirmButton: tr.retryConfirmButton,
    undoNoTurns: tr.undoNoTurns,
    undoSuccess: tr.undoSuccess,
    retryNoTurns: tr.retryNoTurns,
    retrySuccess: tr.retrySuccess,
    retryInterrupted: tr.retryInterrupted,
    retryNotSupported: tr.retryNotSupported,
    retryUnsupportedTooltip: tr.retryUnsupportedTooltip,
    // Fork from a chosen turn
    forkFromTurnLabel: tr.forkFromTurnLabel,
    forkFromTurnTooltip: tr.forkFromTurnTooltip,
    continueSessionLabel: tr.continueSessionLabel,
    continueSessionTooltip: tr.continueSessionTooltip,
    forkRunning: tr.forkRunning,
    hostOperationHint: tr.hostOperationHint,
    lastTurnLabel: tr.lastTurnLabel,
    lastTurnNoPrevious: tr.lastTurnNoPrevious,
    revertWillDelete: tr.revertWillDelete,
    // Session search & delete
    searchSessions: tr.searchSessions,
    searchPlaceholder: tr.searchPlaceholder,
    deleteSession: tr.deleteSession,
    deleteSessionConfirmTitle: tr.deleteSessionConfirmTitle,
    deleteSessionConfirmMessage: tr.deleteSessionConfirmMessage,
    deleteSessionConfirmButton: tr.deleteSessionConfirmButton,
    deleteSessionSuccess: tr.deleteSessionSuccess,
    deleteSessionFailed: tr.deleteSessionFailed,
    noSearchResults: tr.noSearchResults,
    sessionForkBadge: tr.sessionForkBadge,
    forkFromMissing: tr.forkFromMissing,
    sessionArchivedBadge: tr.sessionArchivedBadge,
    sessionArchivedBadgeTitle: tr.sessionArchivedBadgeTitle,
    threadForkFrom: tr.threadForkFrom,
    forkTooltip: tr.forkTooltip,
    forkTooltipPoint: tr.forkTooltipPoint,
    // Agent panel
    agents: tr.agents,
    skills: tr.skills,
    skillsInstall: tr.skillsInstall,
    skillsInstallPlaceholder: tr.skillsInstallPlaceholder,
    skillsInstallProject: tr.skillsInstallProject,
    skillsInstallGlobal: tr.skillsInstallGlobal,
    skillsRefresh: tr.skillsRefresh,
    skillsEmpty: tr.skillsEmpty,
    skillsActivate: tr.skillsActivate,
    skillsUpdate: tr.skillsUpdate,
    skillsUninstall: tr.skillsUninstall,
    skillsTrust: tr.skillsTrust,
    skillsAudit: tr.skillsAudit,
    skillsEnable: tr.skillsEnable,
    skillsDisable: tr.skillsDisable,
    skillsArmed: tr.skillsArmed,
    skillsArmedClear: tr.skillsArmedClear,
    skillBadgeTitle: tr.skillBadgeTitle,
    skillsNoActivation: tr.skillsNoActivation,
    skillsNoLifecycle: tr.skillsNoLifecycle,
    skillsSearchPlaceholder: tr.skillsSearchPlaceholder,
    skillsNoMatch: tr.skillsNoMatch,
    skillsProject: tr.skillsProject,
    skillsGlobal: tr.skillsGlobal,
    skillsBuiltIn: tr.skillsBuiltIn,
    // MCP panel
    mcp: tr.mcp,
    mcpRefresh: tr.mcpRefresh,
    mcpAdd: tr.mcpAdd,
    mcpImports: tr.mcpImports,
    mcpEmpty: tr.mcpEmpty,
    mcpNoManagement: tr.mcpNoManagement,
    mcpConnect: tr.mcpConnect,
    mcpEnable: tr.mcpEnable,
    mcpDisable: tr.mcpDisable,
    mcpRemove: tr.mcpRemove,
    mcpConnected: tr.mcpConnected,
    mcpNotConnected: tr.mcpNotConnected,
    mcpAuthRequired: tr.mcpAuthRequired,
    mcpRequired: tr.mcpRequired,
    mcpManagedElsewhere: tr.mcpManagedElsewhere,
    mcpGroupProject: tr.mcpGroupProject,
    mcpGroupGlobal: tr.mcpGroupGlobal,
    mcpGroupPlugin: tr.mcpGroupPlugin,
    mcpGroupOther: tr.mcpGroupOther,
    mcpToolsTitle: tr.mcpToolsTitle,
    mcpNoTools: tr.mcpNoTools,
    mcpAddTitle: tr.mcpAddTitle,
    mcpFieldName: tr.mcpFieldName,
    mcpFieldTransport: tr.mcpFieldTransport,
    mcpFieldCommand: tr.mcpFieldCommand,
    mcpFieldArgs: tr.mcpFieldArgs,
    mcpFieldUrl: tr.mcpFieldUrl,
    mcpFieldEnv: tr.mcpFieldEnv,
    mcpPasteJson: tr.mcpPasteJson,
    mcpPasteFill: tr.mcpPasteFill,
    mcpPasteError: tr.mcpPasteError,
    mcpAddSubmit: tr.mcpAddSubmit,
    mcpCancel: tr.mcpCancel,
    mcpSuggested: tr.mcpSuggested,
    mcpImportsTitle: tr.mcpImportsTitle,
    mcpImportsEmpty: tr.mcpImportsEmpty,
    mcpImportsProblems: tr.mcpImportsProblems,
    mcpApprove: tr.mcpApprove,
    mcpDecline: tr.mcpDecline,
    mcpImportBlocked: tr.mcpImportBlocked,
    mcpImportConflict: tr.mcpImportConflict,
    // Memory panel
    memory: tr.memory,
    memoryRefresh: tr.memoryRefresh,
    memoryEmpty: tr.memoryEmpty,
    memoryNoMatch: tr.memoryNoMatch,
    memorySearchPlaceholder: tr.memorySearchPlaceholder,
    memoryRememberPlaceholder: tr.memoryRememberPlaceholder,
    memoryRemember: tr.memoryRemember,
    memoryScopeGlobal: tr.memoryScopeGlobal,
    memoryScopeWorkspace: tr.memoryScopeWorkspace,
    memoryScopeSession: tr.memoryScopeSession,
    memoryFilterAll: tr.memoryFilterAll,
    memoryFilterPending: tr.memoryFilterPending,
    memoryStatusCandidate: tr.memoryStatusCandidate,
    memoryStatusActive: tr.memoryStatusActive,
    memoryStatusStale: tr.memoryStatusStale,
    memoryStatusSuperseded: tr.memoryStatusSuperseded,
    memoryStatusRejected: tr.memoryStatusRejected,
    memoryApprove: tr.memoryApprove,
    memoryReject: tr.memoryReject,
    memoryForget: tr.memoryForget,
    memoryPin: tr.memoryPin,
    memoryUnpin: tr.memoryUnpin,
    memorySuppress: tr.memorySuppress,
    memoryUnsuppress: tr.memoryUnsuppress,
    memoryFreshnessLabel: tr.memoryFreshnessLabel,
    memoryInContext: tr.memoryInContext,
    memoryNoStore: tr.memoryNoStore,
    memoryTruncated: tr.memoryTruncated,
    memoryPinnedBadge: tr.memoryPinnedBadge,
    memorySuppressedBadge: tr.memorySuppressedBadge,
    memos: tr.memos,
    memosRefresh: tr.memosRefresh,
    memosEmpty: tr.memosEmpty,
    memosOpenThread: tr.memosOpenThread,
    automations: tr.automations,
    automationsRefresh: tr.automationsRefresh,
    automationsEmpty: tr.automationsEmpty,
    automationsCreate: tr.automationsCreate,
    automationsCreateTitle: tr.automationsCreateTitle,
    automationsNamePlaceholder: tr.automationsNamePlaceholder,
    automationsPromptPlaceholder: tr.automationsPromptPlaceholder,
    automationsSourceManual: tr.automationsSourceManual,
    automationsSourceMemos: tr.automationsSourceMemos,
    automationsMemosEmpty: tr.automationsMemosEmpty,
    automationsMemosPick: tr.automationsMemosPick,
    automationsPromptFromMemo: tr.automationsPromptFromMemo,
    automationsScheduleLabel: tr.automationsScheduleLabel,
    automationsPresetDaily: tr.automationsPresetDaily,
    automationsPresetWeekly: tr.automationsPresetWeekly,
    automationsPresetHourly: tr.automationsPresetHourly,
    automationsPresetOnce: tr.automationsPresetOnce,
    automationsPresetCustom: tr.automationsPresetCustom,
    automationsTimeLabel: tr.automationsTimeLabel,
    automationsMinuteLabel: tr.automationsMinuteLabel,
    automationsDayLabels: tr.automationsDayLabels,
    automationsRrulePlaceholder: tr.automationsRrulePlaceholder,
    automationsCreateSubmit: tr.automationsCreateSubmit,
    automationsRunNow: tr.automationsRunNow,
    automationsPause: tr.automationsPause,
    automationsResume: tr.automationsResume,
    automationsDelete: tr.automationsDelete,
    automationsNextRun: tr.automationsNextRun,
    automationsNeverRun: tr.automationsNeverRun,
    automationsNotScheduled: tr.automationsNotScheduled,
    automationsCreated: tr.automationsCreated,
    automationsFailed: tr.automationsFailed,
    automationsLoadFailed: tr.automationsLoadFailed,
    automationsAllowShell: tr.automationsAllowShell,
    automationsRunTriggered: tr.automationsRunTriggered,
    automationsCreateNeeds: tr.automationsCreateNeeds,
    automationsFieldName: tr.automationsFieldName,
    automationsFieldPrompt: tr.automationsFieldPrompt,
    automationsFieldDate: tr.automationsFieldDate,
    automationsFieldSchedule: tr.automationsFieldSchedule,
    automationsTimePast: tr.automationsTimePast,
    automationsDeleteConfirm: tr.automationsDeleteConfirm,
    automationsEdit: tr.automationsEdit,
    automationsEditTitle: tr.automationsEditTitle,
    automationsUpdateSubmit: tr.automationsUpdateSubmit,
    automationsUpdated: tr.automationsUpdated,
    automationsUpdateConflict: tr.automationsUpdateConflict,
    noAgentRuns: tr.noAgentRuns,
    agentRunGone: tr.agentRunGone,
    agentStatusQueued: tr.agentStatusQueued,
    agentStatusStarting: tr.agentStatusStarting,
    agentStatusRunning: tr.agentStatusRunning,
    agentStatusWaitingForUser: tr.agentStatusWaitingForUser,
    agentStatusModelWait: tr.agentStatusModelWait,
    agentStatusRunningTool: tr.agentStatusRunningTool,
    agentStatusCompleted: tr.agentStatusCompleted,
    agentStatusFailed: tr.agentStatusFailed,
    agentStatusCancelled: tr.agentStatusCancelled,
    agentStatusInterrupted: tr.agentStatusInterrupted,
    agentObjective: tr.agentObjective,
    agentModel: tr.agentModel,
    agentSteps: tr.agentSteps,
    agentResult: tr.agentResult,
    agentError: tr.agentError,
    agentRole: tr.agentRole,
    agentArtifacts: tr.agentArtifacts,
    agentUsage: tr.agentUsage,
    agentStartTime: tr.agentStartTime,
    agentCreatedAt: tr.agentCreatedAt,
    agentElapsed: tr.agentElapsed,
    agentDuration: tr.agentDuration,
    agentSpawned: tr.agentSpawned,
    agentDelegating: tr.agentDelegating,
    agentFanout: tr.agentFanout,
    // Fleet panel
    fleet: tr.fleet,
    noFleetRuns: tr.noFleetRuns,
    fleetWorkers: tr.fleetWorkers,
    fleetTasks: tr.fleetTasks,
    fleetReceipts: tr.fleetReceipts,
    fleetStart: tr.fleetStart,
    fleetStop: tr.fleetStop,
    fleetRestart: tr.fleetRestart,
    fleetStatus: tr.fleetStatus,
    fleetAttempts: tr.fleetAttempts,
    fleetScore: tr.fleetScore,
    fleetViewReply: tr.fleetViewReply,
    fleetTaskInstructions: tr.fleetTaskInstructions,
    fleetNewFromRun: tr.fleetNewFromRun,
    fleetNewFromRunHint: tr.fleetNewFromRunHint,
    fleetEvFilterIssues: tr.fleetEvFilterIssues,
    fleetEvFilterProgress: tr.fleetEvFilterProgress,
    fleetEvFilterAll: tr.fleetEvFilterAll,
    fleetTaskFailure: tr.fleetTaskFailure,
    fleetEvRunCreated: tr.fleetEvRunCreated,
    fleetEvRunStatus: tr.fleetEvRunStatus,
    fleetEvEnqueued: tr.fleetEvEnqueued,
    fleetEvLeased: tr.fleetEvLeased,
    fleetEvTerminal: tr.fleetEvTerminal,
    fleetEvReceipt: tr.fleetEvReceipt,
    fleetEvHeartbeat: tr.fleetEvHeartbeat,
    fleetEvAlert: tr.fleetEvAlert,
    fleetInterrupt: tr.fleetInterrupt,
    fleetStEnqueued: tr.fleetStEnqueued,
    fleetStLeased: tr.fleetStLeased,
    fleetStCompleted: tr.fleetStCompleted,
    fleetStFailed: tr.fleetStFailed,
    fleetStCancelled: tr.fleetStCancelled,
    fleetStUnknown: tr.fleetStUnknown,
    fleetStOnline: tr.fleetStOnline,
    fleetStBusy: tr.fleetStBusy,
    fleetStOffline: tr.fleetStOffline,
    fleetStUnhealthy: tr.fleetStUnhealthy,
    fleetStDraining: tr.fleetStDraining,
    fleetStRetired: tr.fleetStRetired,
    fleetStQueued: tr.fleetStQueued,
    fleetStPending: tr.fleetStPending,
    fleetStRunning: tr.fleetStRunning,
    fleetStPaused: tr.fleetStPaused,
    fleetStEnqueuedHint: tr.fleetStEnqueuedHint,
    fleetLatestMessage: tr.fleetLatestMessage,
    fleetNoWorkers: tr.fleetNoWorkers,
    fleetNoTasks: tr.fleetNoTasks,
    fleetNoReceipts: tr.fleetNoReceipts,
    fleetRunId: tr.fleetRunId,
    fleetTaskCount: tr.fleetTaskCount,
    fleetWorkerCount: tr.fleetWorkerCount,
    fleetCreate: tr.fleetCreate,
    fleetCreateDesc: tr.fleetCreateDesc,
    fleetCreateName: tr.fleetCreateName,
    fleetCreateWorkflowId: tr.fleetCreateWorkflowId,
    fleetCreateMaxWorkers: tr.fleetCreateMaxWorkers,
    fleetCreateRoles: tr.fleetCreateRoles,
    fleetCreateRolesHint: tr.fleetCreateRolesHint,
    fleetProfileNone: tr.fleetProfileNone,
    fleetCreateStartNow: tr.fleetCreateStartNow,
    fleetCreateBasics: tr.fleetCreateBasics,
    fleetCreateBasicsDesc: tr.fleetCreateBasicsDesc,
    fleetCreateRolesDesc: tr.fleetCreateRolesDesc,
    fleetCreateTasksDesc: tr.fleetCreateTasksDesc,
    fleetCreateTasks: tr.fleetCreateTasks,
    fleetCreateAddRole: tr.fleetCreateAddRole,
    fleetCreateAddTask: tr.fleetCreateAddTask,
    fleetCreateTaskId: tr.fleetCreateTaskId,
    fleetCreateTaskName: tr.fleetCreateTaskName,
    fleetCreateTaskRole: tr.fleetCreateTaskRole,
    fleetCreateTaskObjective: tr.fleetCreateTaskObjective,
    fleetCreateTaskInstructions: tr.fleetCreateTaskInstructions,
    fleetCreateRemove: tr.fleetCreateRemove,
    fleetCreateSubmit: tr.fleetCreateSubmit,
    fleetCreateTokenError: tr.fleetCreateTokenError,
    fleetCreateDuplicate: tr.fleetCreateDuplicate,
    // Goal control plane
    goalStatus: tr.goalStatus,
    goalBudget: tr.goalBudget,
    goalTokensUsed: tr.goalTokensUsed,
    goalTimeUsed: tr.goalTimeUsed,
    goalContinuations: tr.goalContinuations,
    goalSet: tr.goalSet,
    goalEdit: tr.goalEdit,
    goalComplete: tr.goalComplete,
    goalBlock: tr.goalBlock,
    goalDelete: tr.goalDelete,
    goalObjectivePlaceholder: tr.goalObjectivePlaceholder,
    goalNoGoal: tr.goalNoGoal,
    goalTokenBudgetLabel: tr.goalTokenBudgetLabel,
    goalCreatedAt: tr.goalCreatedAt,
    goalBudgetTooltip: tr.goalBudgetTooltip,
    goalTokensUsedTooltip: tr.goalTokensUsedTooltip,
    goalTimeUsedTooltip: tr.goalTimeUsedTooltip,
    goalContinuationsTooltip: tr.goalContinuationsTooltip,
    goalBudgetExceeded: tr.goalBudgetExceeded,
    // Workspace trust banner
    workspaceUntrustedTitle: tr.workspaceUntrustedTitle,
    workspaceUntrustedBody: tr.workspaceUntrustedBody,
    workspaceTrustAction: tr.workspaceTrustAction,
    workspaceTrustTerminalAction: tr.workspaceTrustTerminalAction,
    workspaceTrustDismiss: tr.workspaceTrustDismiss,
  };
}

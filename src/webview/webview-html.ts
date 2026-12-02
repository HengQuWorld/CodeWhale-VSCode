import * as vscode from "vscode";
import {
  getWebviewCss,
  SIDEBAR_PANEL_MAX_WIDTH,
  SIDEBAR_PANEL_MIN_WIDTH,
} from "./webview-css";
import { getUtilitiesScript } from "./webview-js-utilities";
import { getDebugScript } from "./webview-js-debug";
import { getTooltipScript } from "./webview-js-tooltip";
import { getSidebarScript } from "./webview-js-sidebar";
import { getMessagesScript } from "./webview-js-messages";
import { getInputScript } from "./webview-js-input";
import { getEventHandlerScript } from "./webview-js-event-handler";
import { getFleetScript } from "./webview-js-fleet";
import { getGoalScript } from "./webview-js-goal";
import {
  MODE_LABELS,
  MODE_VALUES,
  POSTURE_LABELS,
  POSTURE_VALUES,
} from "../utils/modes";

/** Status-bar dropdown options, generated from the single source of truth in
 *  `utils/modes.ts` so a roster change cannot drift between engine and UI.
 *
 *  Mode and permission carry two scopes and the roster alone says nothing about
 *  which one a row belongs to, so each dropdown lists the same values twice:
 *  the top group is what *this* thread runs with, the bottom group the startup
 *  default new threads inherit. The items carry `data-scope` so the click
 *  handler addresses one without inferring it, and the two groups are compared
 *  against their own source when the current value is marked. */
function scopedDropdownItems(
  values: readonly string[],
  labels: Record<string, string>,
  tr: WebviewTranslations,
): string {
  const item = (value: string, scope: "thread" | "default") =>
    `<div class="dropdown-item" data-scope="${scope}" data-value="${value}">${labels[value]}</div>`;
  return [
    `<div class="dropdown-group">${tr.scopeThreadLabel}</div>`,
    ...values.map((value) => item(value, "thread")),
    `<div class="dropdown-group dropdown-group-default" title="${tr.scopeDefaultTitle}">${tr.scopeDefaultLabel}</div>`,
    ...values.map((value) => item(value, "default")),
  ].join("\n              ");
}

export interface WebviewTranslations {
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
  /** Status bar's live turn clock, and the duration reading under a finished
   *  answer; both are formatted and filled in by the webview. */
  turnElapsedTitle: string;
  turnDurationTooltip: string;
  /** Completion stamp on the meta line under a finished answer; `{time}` is a
   *  local date and clock time formatted by the webview. */
  turnCompletedAt: string;
  turnCompletedAtTooltip: string;
  sessionWorked: string;
  sessionWorkedTooltip: string;
  error: string;
  /** The ending a tool row names when the call did not fail on its own: the
   *  reader stopped the turn, or the shell ran out of time / had to be
   *  killed. `{code}` in `toolExitCode` is a command's exit code. */
  toolInterrupted: string;
  toolTimedOut: string;
  toolKilled: string;
  toolExitCode: string;
  approvalAwaiting: string;
  noConversations: string;
  threadAttention: string;
  threadsNeedsYou: string;
  threadsRunning: string;
  threadsRecent: string;
  threadsLoading: string;
  threadsLoadFailed: string;
  threadsRetry: string;
  /** What the transcript says while a conversation is being rebuilt for the
   *  view (startup restore, a rail click, a fork or a resume). */
  loadingConversation: string;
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
  approvalRemember: string;
  /** Second approval box: allowing with it writes the standing rule for the
   *  whole repository rather than only this conversation. Optional so an older
   *  caller's i18n object still typechecks; the renderer falls back to
   *  `approvalRemember` when it is missing, which keeps the panel showing one
   *  box instead of an unlabelled second one. */
  approvalRememberRepo?: string;
  threadsCountPattern: string; // "{n} threads" / "{n} 个会话"
  modelLabel: string;
  workspaceLabel: string;
  loadedThreadPattern: string; // "Loaded: {0}" / "已加载: {0}"
  /** Status-bar context reading: the label before the percentage, and the two
   *  tooltip forms — with and without a bounded window to divide by. */
  contextUsageLabel: string;
  contextUsageTooltip: string;
  contextUsageTooltipNoWindow: string;
  showAllWorkspaces: string;
  filterCurrentWorkspace: string;
  /** The Sessions rail's archive toggle: the action it performs while archived
   *  records are hidden, and the one it performs once they are listed. */
  showArchivedSessions: string;
  hideArchivedSessions: string;
  approvalRequired: string;
  allow: string;
  deny: string;
  thinkingToggle: string;
  thinkingOpen: string;
  thinkingClose: string;
  steerPlaceholder: string;
  /** The composer's steering action, as the button that carries it names
   *  itself: the explicit chord (Ctrl/Cmd+Enter) guides the running turn, and
   *  this button is the same gesture with a mouse. A bare Enter parks the
   *  message as a memo instead. */
  steerAction: string;
  /** The same button while the box is empty: it names what it is waiting
   *  for instead of looking like a control that would send nothing. */
  steerNeedsText: string;
  /** What the box says while a turn runs: Enter parks the message as a memo,
   *  and the explicit chord guides the turn. */
  steerUnavailablePlaceholder: string;
  steerBadge: string;
  steerBadgeTitle: string;
  /** The chip on a message or memo that carries a skill (`{name}`). */
  skillBadgeTitle: string;
  /** Composer's queue button, the strip's title/clear and row buttons, and
   *  the host's queue info messages — the parked-memo feature (TUI /queue
   *  parity). The host posts the strip's rows; the webview only renders. */
  queueAction: string;
  queueTitle: string;
  /** The same title while at least one memo is marked automatic: the plain
   *  "nothing runs until you pick" would be wrong then. */
  queueTitleAuto: string;
  queueClear: string;
  queueRunTitle: string;
  queueEditTitle: string;
  queueDropTitle: string;
  queueQueuedInfo: string;
  /** Parking messages for a memo that will run itself, and the line the host
   *  posts as it does. */
  queueQueuedAutoInfo: string;
  queueAutoDispatchInfo: string;
  /** The row's automatic switch: what each flip did, the tooltip for the
   *  state the row is in, and the chip that marks an automatic memo. */
  queueAutoOn: string;
  queueAutoOff: string;
  queueAutoEnableTitle: string;
  queueAutoDisableTitle: string;
  queueAutoBadge: string;
  queueBusyKept: string;
  queueAlreadyEmpty: string;
  queueCleared: string;
  queueNotFound: string;
  queueCollapse: string;
  queueExpand: string;
  queueAttachmentMissing: string;
  queueThreadListHeader: string;
  queueDraftTitle: string;
  /** Badge on guidance the runtime dropped before the model saw it. */
  steerUndelivered: string;
  steerUndeliveredTitle: string;
  modeLabel: string;
  permissionLabel: string;
  scopeThreadLabel: string;
  scopeDefaultLabel: string;
  scopeDefaultTitle: string;
  reasoningEffortLabel: string;
  /** Provider picker suffix for a route whose credential slot needs a login. */
  providerNeedsLogin: string;
  /** Provider picker suffix for a route with no key configured. */
  providerNoKey: string;
  /** Chip suffix while an open conversation runs on another route than the
   *  picker's active one; the picker's choice applies to new conversations. */
  threadRouteMarker: string;
  /** Confirmation asked inside the panel, before an open conversation is moved
   *  onto the route the picker just selected, and the price of that move. */
  routeMoveTitle: string;
  routeMoveBody: string;
  routeMoveConfirm: string;
  routeMoveCancel: string;
  /** The same question for switching an open conversation's model within one
   *  route: a provider caches each model's prefix separately. */
  modelChangeTitle: string;
  modelChangeBody: string;
  modelChangeConfirm: string;
  planApproveButton: string;
  planApproveButtonHint: string;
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
  /** Toggle label on the collapsed body of a compaction result: the handoff
   *  summary the engine now holds in place of the older conversation. */
  compactionSummaryLabel: string;
  noPreviousMessage: string;
  justNow: string;
  minutesAgoPattern: string;
  hoursAgoPattern: string;
  daysAgoPattern: string;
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
  changes: string;
  noFileChanges: string;
  undoLastTurn: string;
  retryLastTurn: string;
  undoLabel: string;
  retryLabel: string;
  undoUnsupportedTooltip: string;
  retryUnsupportedTooltip: string;
  /** The transcript's per-turn branch action, drawn under the assistant
   *  message that closes a live thread's turn — and only when the engine has
   *  the `fork-at-turn` route, because the older engines fork the last turn
   *  only, so a button promising "continue from here" would cut somewhere
   *  else. */
  /** The toolbar's action for a viewed saved session: open it as a live
   *  conversation, which is what makes its turns branchable. */
  continueSessionLabel: string;
  continueSessionTooltip: string;
  forkFromTurnLabel: string;
  forkFromTurnTooltip: string;
  /** Shown while the fork is being created: on the status bar, on the row that
   *  was clicked, and (as a placeholder) in the composer, whose send is held
   *  until the conversation stops moving. */
  forkRunning: string;
  /** Why the composer is holding: the message would otherwise land in the
   *  conversation being replaced. Shown on the held send button's hover, where
   *  the composer explains itself. */
  hostOperationHint: string;
  revertUnsupportedTooltip: string;
  fileCreated: string;
  fileDeleted: string;
  fileModified: string;
  viewDiff: string;
  viewDiffTooltip: string;
  diffUnavailableTooltip: string;
  diffUnavailable: string;
  openFile: string;
  openFileTooltip: string;
  revertFile: string;
  revertFileTooltip: string;
  fileChanges: string;
  /** "{n} change(s)" — how many change records the sidebar's Changes panel
   *  lists, as opposed to the number of distinct files they touch. */
  changesCount: string;
  /** "{n} file(s)" — the distinct-file reading of the same list. */
  filesCount: string;
  /** Marks a change card whose record is a command's workspace span rather
   *  than a file tool's own edit. */
  changeFromCommand: string;
  /** "Turn {n}" — the header of one turn's section in the Changes panel. */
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
  userInputAwaiting: string;
  /** "{count} questions to answer" — the bar's header when one request holds
   *  several questions. */
  userInputQuestionsCount: string;
  /** "{done}/{total} answered" beside that header. */
  userInputProgress: string;
  /** What to do with a multi-question bar. */
  userInputMultiHint: string;
  /** Marks a question whose option was clicked but whose reply is still
   *  waiting on the other questions. */
  userInputSelected: string;
  /** A multi-select question's commit button, with its tick count. */
  userInputConfirmSelect: string;
  /** That button once the question is committed. */
  userInputConfirmed: string;
  /** Says a click ticks rather than answers. */
  userInputMultiSelectHint: string;
  // Session search & delete
  searchSessions: string;
  searchPlaceholder: string;
  deleteSession: string;
  deleteSessionConfirmTitle: string;
  deleteSessionConfirmMessage: string;
  deleteSessionConfirmButton: string;
  deleteSessionSuccess: string;
  deleteSessionFailed: string;
  noSearchResults: string;
  /** Badge on a session the engine recorded a source for.
   *  (`SessionMetadata.parent_session_id` is written when a fork gets its own
   *  document.) */
  sessionForkBadge: string;
  /** Badge on a row the engine archived, plus the tooltip that says what
   *  archiving did not take away: it still opens and continues. */
  sessionArchivedBadge: string;
  sessionArchivedBadgeTitle: string;
  /** Origin line for a branch whose source is not in the list the rail is
   *  showing — archived, deleted, or filtered out by search or workspace.
   *  `{source}` is the source session's shortened id, the only name there is. */
  forkFromMissing: string;
  /** The Threads rail's inline lineage line: which conversation a live thread
   *  was branched from. `{source}` is that conversation's title, or its
   *  shortened session id when it is not in either listing. */
  threadForkFrom: string;
  /** Tooltip behind either rail's branch mark — the Sessions rail's Fork chip,
   *  the Threads rail's lineage line. `{source}` is the source's title when one
   *  is known and its shortened id otherwise. */
  forkTooltip: string;
  /** Appended to `forkTooltip` when the engine recorded how much the source
   *  held at the cut; `{count}` is that message count. */
  forkTooltipPoint: string;
  // Agent panel
  agents: string;
  /** Activity section title for the skill inventory. */
  skills: string;
  /** Skills panel toolbar: install a remote skill, and re-read the inventory. */
  skillsInstall: string;
  skillsInstallPlaceholder: string;
  skillsInstallProject: string;
  skillsInstallGlobal: string;
  skillsRefresh: string;
  skillsEmpty: string;
  /** Detail-view / row action labels. */
  skillsActivate: string;
  skillsUpdate: string;
  skillsUninstall: string;
  skillsTrust: string;
  skillsAudit: string;
  skillsEnable: string;
  skillsDisable: string;
  /** Composer chip shown while a skill is armed for the next message. */
  skillsArmed: string;
  skillsArmedClear: string;
  /** Shown when the engine lists skills but cannot hand back bodies. */
  skillsNoActivation: string;
  /** Shown when the engine predates the skill lifecycle family. */
  skillsNoLifecycle: string;
  /** Placeholder for the live filter over the inventory's name and description. */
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
  mcpToolsTitle: string;
  mcpNoTools: string;
  mcpAddTitle: string;
  mcpFieldName: string;
  mcpFieldTransport: string;
  mcpFieldCommand: string;
  mcpFieldArgs: string;
  mcpFieldUrl: string;
  mcpFieldEnv: string;
  mcpPasteJson: string;
  mcpPasteFill: string;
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
  memory: string;
  memoryRefresh: string;
  memoryEmpty: string;
  memoryNoMatch: string;
  memorySearchPlaceholder: string;
  memoryRememberPlaceholder: string;
  memoryRemember: string;
  memoryScopeGlobal: string;
  memoryScopeWorkspace: string;
  memoryScopeSession: string;
  memoryFilterAll: string;
  memoryFilterPending: string;
  memoryStatusCandidate: string;
  memoryStatusActive: string;
  memoryStatusStale: string;
  memoryStatusSuperseded: string;
  memoryStatusRejected: string;
  memoryApprove: string;
  memoryReject: string;
  memoryForget: string;
  memoryPin: string;
  memoryUnpin: string;
  memorySuppress: string;
  memoryUnsuppress: string;
  memoryFreshnessLabel: string;
  memoryInContext: string;
  memoryNoStore: string;
  memoryTruncated: string;
  memoryPinnedBadge: string;
  memorySuppressedBadge: string;
  // Memos panel
  memos: string;
  memosRefresh: string;
  memosEmpty: string;
  memosOpenThread: string;
  // Automations panel
  automations: string;
  automationsRefresh: string;
  automationsEmpty: string;
  automationsCreate: string;
  automationsCreateTitle: string;
  automationsNamePlaceholder: string;
  automationsPromptPlaceholder: string;
  automationsSourceManual: string;
  automationsSourceMemos: string;
  automationsMemosEmpty: string;
  automationsMemosPick: string;
  automationsPromptFromMemo: string;
  automationsScheduleLabel: string;
  automationsPresetDaily: string;
  automationsPresetWeekly: string;
  automationsPresetHourly: string;
  automationsPresetOnce: string;
  automationsPresetCustom: string;
  automationsTimeLabel: string;
  automationsMinuteLabel: string;
  automationsDayLabels: string;
  automationsRrulePlaceholder: string;
  automationsCreateSubmit: string;
  automationsRunNow: string;
  automationsPause: string;
  automationsResume: string;
  automationsDelete: string;
  automationsNextRun: string;
  automationsNeverRun: string;
  automationsNotScheduled: string;
  automationsCreated: string;
  automationsFailed: string;
  automationsLoadFailed: string;
  automationsAllowShell: string;
  automationsRunTriggered: string;
  automationsCreateNeeds: string;
  automationsFieldName: string;
  automationsFieldPrompt: string;
  automationsFieldDate: string;
  automationsFieldSchedule: string;
  automationsTimePast: string;
  automationsDeleteConfirm: string;
  automationsEdit: string;
  automationsEditTitle: string;
  automationsUpdateSubmit: string;
  automationsUpdated: string;
  automationsUpdateConflict: string;
  noAgentRuns: string;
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
  /** Workspace-trust banner. The engine reports the verdict
   *  (`workspace_trusted`); this banner is the one place the panel asks the
   *  user to act on a `false` without sending them to a config file. */
  workspaceUntrustedTitle: string;
  workspaceUntrustedBody: string;
  workspaceTrustAction: string;
  workspaceTrustTerminalAction: string;
  workspaceTrustDismiss: string;
}

export function getWebviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  tr: WebviewTranslations
): string {
  const nonce = getNonce();
  const css = getWebviewCss();

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src data:;">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>CodeWhale Chat</title>
  <style nonce="${nonce}">
${css}
  </style>
</head>
<body>
  <div id="task-detail-overlay" class="task-detail-overlay"></div>
  <div id="agent-detail-overlay" class="task-detail-overlay"></div>
  <div id="fleet-detail-overlay" class="task-detail-overlay"></div>
  <div id="fleet-create-overlay" class="task-detail-overlay"></div>
  <div id="task-create-overlay" class="task-detail-overlay"></div>
  <div id="automation-create-overlay" class="task-detail-overlay"></div>
  <div id="mcp-add-overlay" class="task-detail-overlay"></div>
  <div id="mcp-imports-overlay" class="task-detail-overlay"></div>
  <div id="route-move-overlay" class="route-move-overlay">
    <div class="route-move-panel" role="dialog" aria-modal="true">
      <div class="route-move-title" id="route-move-title">${tr.routeMoveTitle}</div>
      <div class="route-move-body" id="route-move-body"></div>
      <div class="route-move-actions">
        <button class="route-move-btn" id="route-move-cancel" type="button">${tr.routeMoveCancel}</button>
        <button class="route-move-btn primary" id="route-move-confirm" type="button">${tr.routeMoveConfirm}</button>
      </div>
    </div>
  </div>
  <div id="layout">
    <div id="threads-panel">
      <div class="sidebar-section" id="sidebar-threads" data-active-tab="sessions">
        <div class="sidebar-tabs">
          <button class="sidebar-tab active" id="tab-sessions-btn" data-tab="sessions">${tr.sessions}</button>
          <button class="sidebar-tab" id="tab-threads-btn" data-tab="threads">${tr.threads}</button>
          <button class="sidebar-tab" id="tab-activity-btn" data-tab="activity">${tr.activity}</button>
          <button class="sidebar-close-btn" id="sidebar-close-btn" title="${tr.closePanel}" aria-label="${tr.closePanel}">✕</button>
        </div>
        <div class="sidebar-section-body" id="tab-sessions">
          <div class="session-search-bar" id="session-search-bar">
            <span class="sidebar-section-action" id="archive-filter-toggle" role="button" tabindex="0" title="${tr.showArchivedSessions}" aria-label="${tr.showArchivedSessions}" aria-pressed="false" style="opacity:0.5">🗄</span>
            <span class="sidebar-section-action" id="workspace-filter-toggle" title="${tr.showAllWorkspaces}">🌐</span>
            <input type="text" class="session-search-input" id="session-search-input" placeholder="${tr.searchPlaceholder}">
          </div>
        </div>
        <div class="sidebar-section-body" id="tab-threads-list"></div>
        <div class="sidebar-section-body" id="tab-activity">
          <div class="sidebar-tab-hint sidebar-tab-hint-row">
            <span>${tr.activityTabHint}</span>
            <button type="button" class="sidebar-sections-toggle" id="activity-sections-toggle" title="${tr.activitySectionsTitle}" aria-label="${tr.activitySectionsTitle}" aria-expanded="false">⚙</button>
          </div>
          <div class="activity-sections-picker" id="activity-sections-picker"></div>
          <div class="activity-sections-empty" id="activity-sections-empty">${tr.activityAllHidden}</div>
          <div class="sidebar-section" id="sidebar-work">
            <div class="sidebar-section-header" id="work-section-toggle">
              <span class="sidebar-section-title">🎯 ${tr.work}</span>
              <span class="sidebar-section-arrow">▼</span>
            </div>
            <div class="sidebar-section-body" id="tab-work">
              <div id="work-goal"></div>
              <div id="work-body"></div>
            </div>
          </div>
          <div class="sidebar-section" id="sidebar-changes">
            <div class="sidebar-section-header" id="changes-section-toggle">
              <span class="sidebar-section-title">📝 ${tr.changes}</span>
              <span class="sidebar-section-arrow">▼</span>
            </div>
            <div class="sidebar-section-body" id="tab-changes"></div>
          </div>
          <div class="sidebar-section" id="sidebar-memory">
            <div class="sidebar-section-header" id="memory-section-toggle">
              <span class="sidebar-section-title">🧠 ${tr.memory}</span>
              <span class="sidebar-section-arrow">▼</span>
            </div>
            <div class="sidebar-section-body" id="tab-memory"></div>
          </div>
          <div class="sidebar-section" id="sidebar-memos">
            <div class="sidebar-section-header" id="memos-section-toggle">
              <span class="sidebar-section-title">📌 ${tr.memos}</span>
              <span class="sidebar-section-arrow">▼</span>
            </div>
            <div class="sidebar-section-body" id="tab-memos"></div>
          </div>
          <div class="sidebar-section" id="sidebar-automations">
            <div class="sidebar-section-header" id="automations-section-toggle">
              <span class="sidebar-section-title">⏰ ${tr.automations}</span>
              <span class="sidebar-section-arrow">▼</span>
            </div>
            <div class="sidebar-section-body" id="tab-automations"></div>
          </div>
          <div class="sidebar-section" id="sidebar-fleet">
            <div class="sidebar-section-header" id="fleet-section-toggle">
              <span class="sidebar-section-title">🚀 ${tr.fleet}</span>
              <span class="sidebar-section-arrow">▼</span>
            </div>
            <div class="sidebar-section-body" id="tab-fleet"></div>
          </div>
          <div class="sidebar-section" id="sidebar-tasks">
            <div class="sidebar-section-header" id="tasks-section-toggle">
              <span class="sidebar-section-title">⚙ ${tr.tasks}</span>
              <span class="sidebar-section-arrow">▼</span>
            </div>
            <div class="sidebar-section-body" id="tab-tasks"></div>
          </div>
          <div class="sidebar-section" id="sidebar-agents">
            <div class="sidebar-section-header" id="agents-section-toggle">
              <span class="sidebar-section-title">🤖 ${tr.agents}</span>
              <span class="sidebar-section-arrow">▼</span>
            </div>
            <div class="sidebar-section-body" id="tab-agents"></div>
          </div>
          <div class="sidebar-section" id="sidebar-skills">
            <div class="sidebar-section-header" id="skills-section-toggle">
              <span class="sidebar-section-title">🧩 ${tr.skills}</span>
              <span class="sidebar-section-arrow">▼</span>
            </div>
            <div class="sidebar-section-body" id="tab-skills"></div>
          </div>
          <div class="sidebar-section" id="sidebar-mcp">
            <div class="sidebar-section-header" id="mcp-section-toggle">
              <span class="sidebar-section-title">🔌 ${tr.mcp}</span>
              <span class="sidebar-section-arrow">▼</span>
            </div>
            <div class="sidebar-section-body" id="tab-mcp"></div>
          </div>
        </div>
      </div>
    </div>
    <div id="sidebar-resize-handle" title="Drag to resize sidebar"></div>

    <div id="chat-area">
      <div id="workspace-trust-banner" class="workspace-trust-banner" hidden role="status">
        <span class="workspace-trust-glyph" aria-hidden="true">🔒</span>
        <div class="workspace-trust-text">
          <div class="workspace-trust-title">${tr.workspaceUntrustedTitle}</div>
          <div class="workspace-trust-body">${tr.workspaceUntrustedBody}</div>
        </div>
        <div class="workspace-trust-actions">
          <button type="button" class="btn-trust-workspace" id="workspace-trust-grant">${tr.workspaceTrustAction}</button>
          <button type="button" class="btn-trust-terminal" id="workspace-trust-terminal">${tr.workspaceTrustTerminalAction}</button>
          <button type="button" class="btn-trust-dismiss" id="workspace-trust-dismiss" title="${tr.workspaceTrustDismiss}" aria-label="${tr.workspaceTrustDismiss}">✕</button>
        </div>
      </div>
      <div id="settings-bar">
        <button id="btn-threads" title="${tr.togglePanel}">📋</button>
        <div class="setting-item">
          <span class="setting-label">Provider:</span>
          <div class="setting-dropdown" data-setting="provider">
            <span class="setting-value" id="current-provider">deepseek</span>
            <div class="dropdown-menu" id="dropdown-provider">
              <div class="dropdown-item" data-value="deepseek">deepseek</div>
            </div>
          </div>
        </div>
        <div class="setting-item">
          <span class="setting-label">${tr.modelLabel}:</span>
          <div class="setting-dropdown" data-setting="model">
            <span class="setting-value" id="current-model">deepseek-v4-pro</span>
            <div class="dropdown-menu" id="dropdown-model">
              <div class="dropdown-item" data-value="deepseek-v4-pro">deepseek-v4-pro</div>
              <div class="dropdown-item" data-value="deepseek-v4-flash">deepseek-v4-flash</div>
              <div class="dropdown-item" data-value="deepseek-chat">deepseek-chat</div>
              <div class="dropdown-item" data-value="deepseek-reasoner">deepseek-reasoner</div>
            </div>
          </div>
        </div>
        <div class="setting-item">
          <span class="setting-label">${tr.reasoningEffortLabel}:</span>
          <div class="setting-dropdown" data-setting="reasoning">
            <span class="setting-value" id="current-reasoning">auto</span>
            <div class="dropdown-menu" id="dropdown-reasoning">
              <div class="dropdown-item" data-value="auto">auto</div>
              <div class="dropdown-item" data-value="off">off</div>
              <div class="dropdown-item" data-value="low">low</div>
              <div class="dropdown-item" data-value="medium">medium</div>
              <div class="dropdown-item" data-value="high">high</div>
              <div class="dropdown-item" data-value="max">max</div>
            </div>
          </div>
        </div>
      </div>
      <div id="messages-wrapper">
        <!-- Focusable but not tab-reachable: the transcript takes focus on a
             press inside it, so a selection made there survives the host's
             copy (see claimTranscriptFocus in the messages script). -->
        <div id="messages" tabindex="-1"></div>
        <!-- The prompt of the turn the reader is inside, pinned above the
             transcript once that prompt itself has scrolled out of view (see
             updateTurnContext in the messages script). The transcript's own
             bubbles are never pinned: a pasted log can be taller than the
             viewport, and pinning it whole would hide the answer it asked
             for. Clicking the bar is the same jump a rail dot makes. -->
        <button type="button" id="turn-context" class="turn-context" title="${tr.turnPromptPinTooltip}" hidden>
          <span class="turn-context-turn" id="turn-context-turn"></span>
          <span class="turn-context-text" id="turn-context-text"></span>
        </button>
        <div id="approval-float" class="approval-float" hidden></div>
        <div id="message-nav"></div>
      </div>
      <div id="toolbar">
        <button id="btn-new-thread">${tr.newThread}</button>
        <button id="btn-continue-session" title="${tr.continueSessionTooltip}" hidden>${tr.continueSessionLabel}</button>
        <button id="btn-compact">${tr.compact}</button>
        <button id="btn-undo" title="${tr.undoLastTurn}">↩ ${tr.undoLabel}</button>
        <button id="btn-retry" title="${tr.retryLastTurn}">🔁 ${tr.retryLabel}</button>
        <div class="setting-item toolbar-settings">
          <span class="setting-label">${tr.modeLabel}:</span>
          <div class="setting-dropdown" data-setting="mode">
            <span class="setting-value" id="current-mode" data-value="${MODE_VALUES[0]}">${MODE_LABELS[MODE_VALUES[0]]}</span>
            <div class="dropdown-menu" id="dropdown-mode">
              ${scopedDropdownItems(MODE_VALUES, MODE_LABELS, tr)}
            </div>
          </div>
        </div>
        <div class="setting-item">
          <span class="setting-label">${tr.permissionLabel}:</span>
          <div class="setting-dropdown" data-setting="posture">
            <span class="setting-value" id="current-posture" data-value="${POSTURE_VALUES[0]}">${POSTURE_LABELS[POSTURE_VALUES[0]]}</span>
            <div class="dropdown-menu" id="dropdown-posture">
              ${scopedDropdownItems(POSTURE_VALUES, POSTURE_LABELS, tr)}
            </div>
          </div>
        </div>
        <span class="agent-panel-toggle" id="agent-panel-toggle" role="button" tabindex="0" title="${tr.agentStatusTitle}" aria-label="${tr.agentStatusTitle}">${tr.agentStatus}</span>
      </div>
      <div id="input-resize-handle" title="Drag to resize input area"></div>
      <div id="input-area">
        <div id="slash-menu"></div>
        <div id="message-queue" hidden>
          <div class="mq-head" id="mq-head">
            <button type="button" class="mq-toggle" id="mq-toggle" title="${tr.queueCollapse}" aria-label="${tr.queueCollapse}" aria-expanded="true">▾</button>
            <span class="mq-title" id="mq-title"></span>
            <button type="button" class="mq-clear" id="mq-clear" title="${tr.queueClear}" aria-label="${tr.queueClear}">✕</button>
          </div>
          <div id="mq-items"></div>
        </div>
        <div id="skill-armed" class="skill-armed" hidden>
          <span class="skill-armed-glyph">🧩</span>
          <span class="skill-armed-label" id="skill-armed-label"></span>
          <button type="button" class="skill-armed-clear" id="skill-armed-clear" title="${tr.skillsArmedClear}" aria-label="${tr.skillsArmedClear}">✕</button>
        </div>
        <div id="attachments-area"></div>
        <div id="input-box">
          <textarea id="input" placeholder="${tr.inputPlaceholder}" rows="1"></textarea>
          <div id="input-toolbar">
            <button id="btn-attach" title="${tr.attachFiles}">📎</button>
            <button id="btn-queue" title="${tr.queueAction}" aria-label="${tr.queueAction}">
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path fill="currentColor" d="M4.98 4a.5.5 0 0 0-.39.188L1.54 8H6a.5.5 0 0 1 .5.5 1.5 1.5 0 1 0 3 0A.5.5 0 0 1 10 8h4.46l-3.05-3.812A.5.5 0 0 0 11.02 4H4.98z"/><path fill="currentColor" d="M1 9v4.5A1.5 1.5 0 0 0 2.5 15h11a1.5 1.5 0 0 0 1.5-1.5V9H12.5a2.5 2.5 0 0 1-2.45 2h-3.1A2.5 2.5 0 0 1 4.5 9H1z"/></svg>
            </button>
            <div class="input-actions">
              <button id="btn-steer" class="btn-steer" data-tooltip="${tr.steerAction}" aria-label="${tr.steerAction}">
                <svg class="btn-icon-steer" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M3.2 11h9.9l-3.2-3.2L11.3 6.4 16.9 12l-5.6 5.6-1.4-1.4 3.2-3.2H3.2z"/><rect x="18.4" y="5" width="2.1" height="14" rx="1.05" fill="currentColor"/></svg>
              </button>
              <button id="btn-send-stop" class="btn-send-stop" title="${tr.send}" aria-label="${tr.send}">
                <svg class="btn-icon-send" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M3.4 20.4l17.45-7.48a1 1 0 0 0 0-1.84L3.4 3.6a.993.993 0 0 0-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91z"/></svg>
                <svg class="btn-icon-stop" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="4.5" y="4.5" width="15" height="15" rx="2.5" fill="currentColor"/></svg>
              </button>
            </div>
          </div>
        </div>
      </div>
      <div class="status-bar" id="status">
        <span class="status-left" id="status-text">${tr.initializing}</span>
        <span class="status-right" id="status-stats"></span>
      </div>
      <div id="ui-tooltip" role="tooltip" aria-hidden="true"></div>
      <div id="debug-panel" class="debug-panel"></div>
    </div>
  </div>

  <script nonce="${nonce}">
    // ── Shared state initialization (must run before IIFE modules) ──
    (function() {
      'use strict';
      // Acquire vscode API and store on window for all modules
      var vscode;
      try {
        vscode = acquireVsCodeApi();
      } catch(e) {
        document.title = 'FATAL: acquireVsCodeApi failed: ' + e.message;
      }
      if (!vscode) {
        document.body.innerHTML = '<div class="fatal-webview-message">FATAL: acquireVsCodeApi() returned null. Webview cannot communicate with extension.</div>';
      }
      window.__wvVscode = vscode;

      // Shared diff store for file changes
      window.__wvDiffStore = new Map();
      window.__wvDiffIdCounter = { value: 0 };

      // Shared API capabilities
      window.__wvApiCapabilities = { saveSession: false, undoLastTurn: false, retryLastTurn: false, revertFileChange: false, forkFromTurn: false };

      // Sidebar state exposed for event handler
      window.__wvSidebar = {
        sessions: [],
        activeSessionId: null,
        threads: [],
        activeThreadId: null,
        showAllWorkspaces: false,
        showArchivedSessions: false,
        sidebarTab: 'sessions',
        workState: { checklist: [], checklistCompletionPct: 0, strategy: [] },
        changesState: [],
        changeTurns: [],
        renderSessions: function() {},
        renderThreads: function() {},
        renderTasks: function() {},
        renderWork: function() {},
        renderChanges: function() {},
        switchSidebarTab: function() {},
        closeTaskDetail: function() {},
        showTaskDetail: function() {},
        closeAgentDetail: function() {},
        showAgentDetail: function() {},
        setSessions: function(s) { this.sessions = s; },
        setActiveSessionId: function(id) { this.activeSessionId = id; },
        setThreads: function(t) { this.threads = t; },
        setActiveThreadId: function(id) { this.activeThreadId = id; },
        setShowAllWorkspaces: function(v) { this.showAllWorkspaces = v; },
        setShowArchivedSessions: function(v) { this.showArchivedSessions = v; },
        setWorkState: function(ws) { this.workState = ws; },
        setChangesState: function(cs, turns) { this.changesState = cs; this.changeTurns = turns || []; },
      };
    })();
  </script>
  <script nonce="${nonce}">
    ${getUtilitiesScript(tr)}
  </script>
  <script nonce="${nonce}">
    (function() {
      'use strict';
      var handle = document.getElementById('sidebar-resize-handle');
      var panel = document.getElementById('threads-panel');
      if (!handle || !panel) return;

      // Restore saved width from previous session. What is restored is the
      // width that was *chosen*, not the one that fitted at the time: the sheet
      // clamps what is drawn to the room there is now, so a preference saved in
      // a wider window opens narrower here and comes back whole when the view
      // does — instead of being forgotten the first time the sidebar is narrow.
      try {
        var savedWidth = localStorage.getItem('codewhale:sidebarWidth');
        if (savedWidth) {
          var w = parseInt(savedWidth, 10);
          if (w >= ${SIDEBAR_PANEL_MIN_WIDTH} && w <= ${SIDEBAR_PANEL_MAX_WIDTH}) {
            panel.style.width = w + 'px';
          }
        }
      } catch(e) { /* localStorage may not be available */ }

      var startX, startWidth;
      var lastClientX = 0;
      var rafId = null;

      function onMouseDown(e) {
        startX = e.clientX;
        startWidth = panel.getBoundingClientRect().width;
        handle.classList.add('active');
        document.body.classList.add('is-resizing');
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
        window.addEventListener('mouseleave', onMouseUp);
        window.addEventListener('blur', onMouseUp);
        e.preventDefault();
      }

      function onMouseMove(e) {
        if (startX === undefined) return;
        lastClientX = e.clientX;
        if (rafId !== null) return;
        rafId = requestAnimationFrame(function() {
          rafId = null;
          if (startX === undefined) return;
          var newWidth = startWidth + (lastClientX - startX);
          if (newWidth < ${SIDEBAR_PANEL_MIN_WIDTH}) newWidth = ${SIDEBAR_PANEL_MIN_WIDTH};
          if (newWidth > ${SIDEBAR_PANEL_MAX_WIDTH}) newWidth = ${SIDEBAR_PANEL_MAX_WIDTH};
          panel.style.width = newWidth + 'px';
        });
      }

      function onMouseUp() {
        handle.classList.remove('active');
        document.body.classList.remove('is-resizing');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        window.removeEventListener('mouseleave', onMouseUp);
        window.removeEventListener('blur', onMouseUp);
        if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
        // Save width for next session — the width on screen, which is not
        // always the one the drag asked for: past the point where the
        // conversation would lose its own column the sheet stops the panel, so
        // the drag keeps counting while the panel stays put. Adopting the drawn
        // width here is what keeps the style, the store and the screen from
        // disagreeing — otherwise the next window would reopen the panel wider
        // than the user left it, at a width the store no longer records.
        //
        // A width of zero is the one answer that is not a width: the panel was
        // closed mid-drag (Esc), so nothing was drawn to adopt and recording a
        // zero would throw the reader's choice away in favour of the default.
        try {
          var finalWidth = Math.round(panel.getBoundingClientRect().width);
          if (finalWidth > 0) {
            panel.style.width = finalWidth + 'px';
            localStorage.setItem('codewhale:sidebarWidth', String(finalWidth));
          }
        } catch(e) { /* ignore localStorage errors */ }
        startX = undefined;
        startWidth = undefined;
      }

      handle.addEventListener('mousedown', onMouseDown);
    })();
  </script>
  <script nonce="${nonce}">
    (function() {
      'use strict';
      var handle = document.getElementById('input-resize-handle');
      var inputArea = document.getElementById('input-area');
      var inputEl = document.getElementById('input');
      if (!handle || !inputArea || !inputEl) return;

      // The drag sizes the textarea itself; the composer box and #input-area are
      // content-sized and simply follow it. These bounds mirror webview-css.ts:
      // the textarea's two-row min-height, and 340px which keeps the whole input
      // area inside its own 400px max-height.
      var MIN_INPUT_HEIGHT = 52;
      var MAX_INPUT_HEIGHT = 340;

      // Restore the height chosen in a previous session
      try {
        var savedHeight = localStorage.getItem('codewhale:inputHeight');
        if (savedHeight) {
          var h = parseInt(savedHeight, 10);
          if (h >= MIN_INPUT_HEIGHT && h <= MAX_INPUT_HEIGHT) {
            inputEl.style.height = h + 'px';
          }
        }
      } catch(e) { /* localStorage may not be available */ }

      var startY, startHeight;
      var lastClientY = 0;
      var rafId = null;

      function onMouseDown(e) {
        startY = e.clientY;
        startHeight = inputEl.getBoundingClientRect().height;
        handle.classList.add('active');
        // Freezes #input-area's height transition so the box tracks the drag.
        inputArea.classList.add('resizing');
        document.body.classList.add('is-resizing');
        document.body.style.cursor = 'row-resize';
        document.body.style.userSelect = 'none';
        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
        window.addEventListener('mouseleave', onMouseUp);
        window.addEventListener('blur', onMouseUp);
        e.preventDefault();
      }

      function onMouseMove(e) {
        if (startY === undefined) return;
        var newHeight = startHeight - (e.clientY - startY);
        if (newHeight < MIN_INPUT_HEIGHT) newHeight = MIN_INPUT_HEIGHT;
        if (newHeight > MAX_INPUT_HEIGHT) newHeight = MAX_INPUT_HEIGHT;
        inputEl.style.height = newHeight + 'px';
      }

      function onMouseUp() {
        handle.classList.remove('active');
        inputArea.classList.remove('resizing');
        document.body.classList.remove('is-resizing');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        window.removeEventListener('mouseleave', onMouseUp);
        window.removeEventListener('blur', onMouseUp);
        // Save the height for next session
        try {
          var finalHeight = inputEl.getBoundingClientRect().height;
          localStorage.setItem('codewhale:inputHeight', String(Math.round(finalHeight)));
        } catch(e) { /* ignore localStorage errors */ }
        startY = undefined;
        startHeight = undefined;
      }

      handle.addEventListener('mousedown', onMouseDown);
    })();
  </script>
  <script nonce="${nonce}">
    ${getDebugScript(tr)}
  </script>
  <script nonce="${nonce}">
    ${getTooltipScript()}
  </script>
  <script nonce="${nonce}">
    ${getSidebarScript(tr)}
  </script>
  <script nonce="${nonce}">
    ${getMessagesScript(tr)}
  </script>
  <script nonce="${nonce}">
    ${getInputScript(tr)}
  </script>
  <script nonce="${nonce}">
    ${getFleetScript(tr)}
  </script>
  <script nonce="${nonce}">
    ${getGoalScript(tr)}
  </script>
  <script nonce="${nonce}">
    ${getEventHandlerScript(tr)}
  </script>
</body>
</html>`;
}

function getNonce(): string {
  let result = "";
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (let i = 0; i < 32; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

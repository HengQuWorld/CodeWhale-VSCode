import { describe, it, expect } from "vitest";
import { ACTIVITY_SECTION_KEYS, SKILL_GROUP_KEYS, getSidebarScript } from "./webview-js-sidebar";
import { makeTr } from "./webview-test-helpers";

describe("webview-js-sidebar.ts", () => {
  it("returns a non-empty string", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toBeTruthy();
    expect(script.length).toBeGreaterThan(100);
  });

  it("is wrapped in an IIFE", () => {
    const script = getSidebarScript(makeTr());
    expect(script.startsWith("(function()")).toBe(true);
    expect(script.endsWith("})();")).toBe(true);
  });

  it("uses strict mode", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("'use strict'");
  });

  it("references __wvEscapeHtml from utilities", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("window.__wvEscapeHtml");
  });

  it("references __wvI18n from utilities", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("window.__wvI18n");
  });

  it("contains renderSessions function", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("function renderSessions");
  });

  it("contains renderThreads function", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("function renderThreads");
  });

  it("contains renderTasks function", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("function renderTasks");
  });

  it("adds task card action buttons for details and result access", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("detailsBtn.title = __i18n.taskDetails || 'Details'");
    expect(script).toContain("resultBtn.title = __i18n.agentResult || 'Result'");
  });

  it("renders task toolbar icon controls and create dialog", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("function openTaskCreateDialog");
    expect(script).toContain("task-create-overlay");
    expect(script).toContain("task-icon-btn primary");
    expect(script).toContain("task-create-textarea");
    expect(script).toContain("type: 'createTask'");
    expect(script).toContain("type: 'refreshTaskList'");
  });

  it("renders compact icon buttons for task card actions", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("detailsBtn.className = 'task-action-btn'");
    expect(script).toContain("resultBtn.className = 'task-action-btn'");
    expect(script).toContain("cancelBtn.className = 'task-action-btn danger'");
  });

  it("renders attention badges for tasks waiting on approvals or input", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("Array.isArray(t.pending_approvals)");
    expect(script).toContain("Array.isArray(t.pending_user_inputs)");
    expect(script).toContain("task-attention-badge");
    expect(script).toContain("task-attention-meta");
  });

  it("routes sidebar task cancel actions through direct task messages", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("type: 'cancelTask'");
    expect(script).toContain("detail-task-cancel");
    expect(script).toContain("detail-task-refresh");
  });

  it("contains renderWork function", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("function renderWork");
  });

  it("contains sidebar tab switching logic", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("function switchSidebarTab");
  });

  it("contains task detail rendering", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("function showTaskDetail");
    expect(script).toContain("function closeTaskDetail");
    expect(script).toContain("type: 'closeTaskDetail'");
  });

  it("offers the remember box on a task's pending approval, read from that row", () => {
    const script = getSidebarScript(makeTr());
    // Answering every tool call by hand is what makes a background task
    // unusable, so the box the approval float shows has to be here too.
    expect(script).toContain('class="approval-remember"');
    expect(script).toContain("__i18n.approvalRemember");
    expect(script).toContain("var remember = !!(rememberBox && rememberBox.checked) || !!(rememberRepoBox && rememberRepoBox.checked);");
    // The same pair of boxes on a rail card's inline approval panel.
    expect(script).toContain("var remember = !!box.checked || !!repoBox.checked;");
    // The repository-wide scope is a separate box on every surface, so the
    // wider grant is never the accidental reading of the narrow one.
    expect(script).toContain('class="remember-repo-check"');
    expect(script).toContain("rememberScope = (rememberRepoBox && rememberRepoBox.checked) ? 'workspace' : 'thread'");
    // Read from the row it belongs to: the same approval can also be sitting on
    // a rail card, and the first match in the document would decide for the user.
    expect(script).toContain("approvalBtn.closest('.detail-list-item')");
  });

  it("renders richer task process sections and overlay actions", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("Full Result");
    expect(script).toContain("Verification Gates");
    expect(script).toContain("renderOpenFileButton");
    expect(script).toContain("detail-open-external");
  });

  it("contains agent detail rendering", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("function showAgentDetail");
    expect(script).toContain("function closeAgentDetail");
  });

  it("contains threads panel toggle", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("function toggleThreadsPanel");
  });

  it("handles workspace filter toggle", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("workspace-filter-toggle");
    expect(script).toContain("toggleAllWorkspaces");
  });

  it("binds each Activity section's header to the fold", () => {
    const script = getSidebarScript(makeTr());
    // Bound by the section roster rather than by the class: the sections whose
    // fold is remembered are the same list the picker hides, and their header
    // ids are built from the keys. Asserted on the wiring itself — what the
    // binding does is covered by the runtime tests, this guards that it is
    // still there and still keyed by the roster.
    expect(script).toContain("ACTIVITY_SECTION_KEYS[sectionToggleIndex]");
    expect(script).toContain("document.getElementById(key + '-section-toggle')");
    expect(script).toContain("setActivitySectionCollapsed(key, collapsing)");
  });

  it("carries the Activity roster into the script it generates", () => {
    const script = getSidebarScript(makeTr());
    // The list is interpolated, not retyped. A roster that stopped being
    // embedded would leave the reader filtered against an undefined name, so
    // the injected value itself is what is asserted here.
    expect(script).toContain(
      `var ACTIVITY_SECTION_KEYS = ${JSON.stringify(ACTIVITY_SECTION_KEYS)};`,
    );
  });

  it("carries the Skills group roster into the script it generates", () => {
    const script = getSidebarScript(makeTr());
    // Same interpolation, same reason — this one is what the fold is validated
    // against, so a dropped roster would make every fold silently refuse.
    expect(script).toContain(`var SKILL_GROUP_KEYS = ${JSON.stringify(SKILL_GROUP_KEYS)};`);
  });

  it("wires render functions to window.__wvSidebar", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("window.__wvSidebar = {");
    expect(script).toContain("renderSessions: renderSessions");
    expect(script).toContain("renderThreads: renderThreads");
    expect(script).toContain("renderTasks: renderTasks");
    expect(script).toContain("renderWork: renderWork");
    expect(script).toContain("switchSidebarTab: switchSidebarTab");
  });

  it("exposes getter/setter for sessions, threads, workState", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("setSessions:");
    expect(script).toContain("setActiveSessionId:");
    expect(script).toContain("setThreads:");
    expect(script).toContain("setActiveThreadId:");
    expect(script).toContain("setShowAllWorkspaces:");
    expect(script).toContain("setShowArchivedSessions:");
    expect(script).toContain("setWorkState:");
  });

  it("uses __wvFormatRelativeTime for time display", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("window.__wvFormatRelativeTime");
  });

  it("keeps the agent panel toggle in the sidebar and makes it own its badge", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("agent-panel-toggle");
    expect(script).not.toContain("__wvFormatThreadsCount");
    // One owner: the label, the tooltip and the click target are all built from
    // the thread list this module already holds, so a count can never point at
    // a thread the click cannot find.
    expect(script).toContain("refreshAgentAttentionBadge");
    expect(script).toContain("agentStatusWaiting");
  });

  it("groups the thread rail by attention and run state", () => {
    const script = getSidebarScript(makeTr());
    // Grouping authority is the server-typed pending count, never status prose;
    // "Running" tolerates the server's two turn-status spellings.
    expect(script).toContain("function threadIsRunning");
    expect(script).toContain("pending_attention_count");
    expect(script).toContain("thread-group-header");
    expect(script).toContain("s === 'in_progress' || s === 'inprogress' || s === 'queued'");
  });

  it("renders cross-thread attention inline inside the thread card", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("thread-attention-count");
    expect(script).toContain("showThreadAttention: showThreadAttention");
    expect(script).toContain("thread-attention-approval");
    expect(script).toContain("thread-attention-input");
    // Approval ids are global one-shot capabilities; user inputs carry their
    // thread — both are answerable without switching threads.
    expect(script).toContain("approvalDecision");
    expect(script).toContain("userInputSelect");
    expect(script).toContain("userInputCancel");
    // Panel clicks must not bubble into the item's loadThread handler.
    expect(script).toContain("panel.addEventListener('click', function(e) { e.stopPropagation(); })");
  });

  it("falls back to opening a thread whose card is not in the rail", () => {
    const script = getSidebarScript(makeTr());
    // A thread outside the rendered rail (another workspace, or past the
    // summary limit) has no card to hang the inline panel on — switching to it
    // is the only way left to reach its approvals. Only the request that asked
    // for the card may do that; a repaint after a rebuild just leaves it be.
    // The behaviour itself is driven in the runtime suite.
    expect(script).toContain("function renderThreadAttention(allowFallback)");
    expect(script).toContain("if (allowFallback && threadId)");
    // Both row removals share one helper, and both keep the expanded payload in
    // step with it — the row is gone either way, but the rail is rebuilt on the
    // next thread list, and a payload still holding an answered request would
    // put its buttons back on the card.
    expect(script).toContain("function removeThreadAttentionRow");
    expect(script).toContain("removeThreadAttentionRow('.thread-attention-approval");
    expect(script).toContain("removeThreadAttentionRow('.thread-attention-input");
    expect(script).toContain("dropThreadAttentionEntry");
  });

  it("does not render file changes in work panel (TUI design: file changes are shown inline, not in Work sidebar)", () => {
    const script = getSidebarScript(makeTr());
    expect(script).not.toContain("workState.fileChanges");
  });

  it("renders the work body only, leaving the goal to the goal module", () => {
    const script = getSidebarScript(makeTr());
    // The Work section owns two slots; the goal module fills the first one, so
    // the work renderer must not touch it — and must not restate the goal.
    expect(script).toContain("getElementById('work-body')");
    expect(script).not.toContain("getElementById('tab-work')");
    expect(script).not.toContain("workState.goal");
  });

  it("contains renderChanges function for the Changes panel", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("function renderChanges");
  });

  it("wires renderChanges to window.__wvSidebar", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("renderChanges: renderChanges");
  });

  it("exposes setChangesState getter/setter", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("setChangesState:");
    expect(script).toContain("getChangesState:");
  });

  it("renders file changes in the Changes panel, not the Work panel", () => {
    const script = getSidebarScript(makeTr());
    expect(script).toContain("changesState");
    expect(script).toContain("tab-changes");
    expect(script).not.toContain("workState.fileChanges");
  });

  it("lists one row per change, each pointing at its own diff", () => {
    const script = getSidebarScript(makeTr());
    // A file edited three times is three rows: the row names the change it
    // shows, so the Diff action reconstructs that change rather than the
    // file's running total.
    expect(script).toContain("data-change-index=");
    expect(script).toContain("changeIndex: changeIdx !== null");
    expect(script).not.toContain("useCumulative: true");
  });

  it("reports the change count and the file count side by side", () => {
    const script = getSidebarScript(makeTr());
    // Rows are changes, not files: a file edited three times is three rows.
    // The header names both readings so the second cannot be mistaken for the
    // first.
    expect(script).toContain("function countChangedFiles");
    expect(script).toContain("__i18n.changesCount.replace('{n}'");
    expect(script).toContain("__i18n.filesCount.replace('{n}'");
  });

  it("counts distinct files after normalising the path separators", () => {
    const script = getSidebarScript(makeTr());
    // Same normalisation the extension applies, so a path the runtime wrote
    // with backslashes is not counted twice.
    expect(script).toContain("function normalizeChangePath");
  });

  it("offers a Locate action on every change row", () => {
    const script = getSidebarScript(makeTr());
    // Each row names the change it came from, so Locate lands on that change's
    // card in the stream rather than on the file's first card.
    expect(script).toContain("change-goto-card");
    expect(script).toContain("data-call-id=");
    expect(script).toContain("revealFileChangeCard");
  });

  it("generates a script the webview can parse", () => {
    // The webview scripts are string-built, so nothing else type-checks them.
    expect(() => new Function(getSidebarScript(makeTr()))).not.toThrow();
  });

  describe("agent run time", () => {
    it("formats a full timestamp and a compact duration", () => {
      const script = getSidebarScript(makeTr());
      expect(script).toContain("function formatAgentTimestamp");
      expect(script).toContain("function formatAgentDuration");
      expect(script).toContain("function formatAgentRunTime");
    });

    it("renders the run-time line on every agent card", () => {
      const script = getSidebarScript(makeTr());
      expect(script).toContain("agent-detail agent-runtime");
      expect(script).toContain("__i18n.agentStartTime");
      expect(script).toContain("__i18n.agentElapsed");
      expect(script).toContain("__i18n.agentDuration");
      expect(script).toContain("__i18n.agentCreatedAt");
    });
  });
});

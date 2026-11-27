/**
 * Webview JS sidebar module — injected into the webview as an IIFE.
 * Handles sessions, threads, tasks, work panel rendering, and sidebar tab switching.
 */
import type { WebviewTranslations } from "./webview-html";
import { recommendedMcpServers } from "../utils/mcp-utils";

/** The Activity tab's sections, in the order the tab draws them.
 *
 * One roster for four things that must agree: the template's section blocks and
 * their headers (`webview-html.ts`), the sections the picker lists and hides,
 * the sections whose fold is remembered, and the header each fold is bound to.
 * It is injected into the script below rather than written twice, and the
 * template's own ids are checked against it by `webview-html.test.ts`. */
export const ACTIVITY_SECTION_KEYS = ['work', 'changes', 'memory', 'memos', 'automations', 'fleet', 'tasks', 'agents', 'skills', 'mcp'] as const;

/** The Skills panel's scope groups, in the order it draws them.
 *
 * One roster for two things that must agree: the headings `renderSkills`
 * paints, and the keys whose fold is remembered in the webview's store. A
 * group added here is foldable and remembered without a second place to
 * register it, and a key left over from another build cannot fold a heading
 * this one no longer draws. */
export const SKILL_GROUP_KEYS = ['project', 'global', 'builtin'] as const;

export function getSidebarScript(_tr: WebviewTranslations): string {
  return `(function(){
  'use strict';
  var __i18n = window.__wvI18n;
  var __wvEscapeHtml = window.__wvEscapeHtml;
  var __wvFormatRelativeTime = window.__wvFormatRelativeTime;
  var __wvBackdropClickGuard = window.__wvBackdropClickGuard;
  var vscode = window.__wvVscode;

  /** Say a conversation was asked for, before the host has answered.
   *
   *  Opening a row is a round trip: the provider reads the thread/session and
   *  rebuilds it, which is seconds on a large conversation. The transcript
   *  would otherwise keep the previous conversation (or the welcome page)
   *  until then, so the click looks like it missed. The host's own
   *  conversationLoading message and the rebuilt transcript both land on
   *  the same screen, and any of them clears it. */
  function announceConversationLoad() {
    if (window.__wvMessages && window.__wvMessages.renderLoading) {
      window.__wvMessages.renderLoading();
    }
  }

  // ── Sidebar state ──
  var sessions = [];
  var activeSessionId = null;
  var threads = [];
  var activeThreadId = null;
  var showAllWorkspaces = false;
  // Whether the rail lists archived sessions. The engine hides them unless the
  // extension asks, so this is a *query* switch, not a client-side filter: the
  // rows it turns on are not in the sessions list until the toggle has
  // round-tripped.
  var showArchivedSessions = false;
  var sidebarTab = 'sessions';
  var agentPanelToggleEl = document.getElementById('agent-panel-toggle');
  var sessionSearchQuery = '';
  var taskDraftPrompt = '';

  // ── Activity section visibility ──
  // The reader decides which of the Activity tab's sections are on screen, and
  // that choice is kept in localStorage so it survives a reload. Only the
  // hidden keys are stored: a section shipped later starts visible instead of
  // being hidden by an older preference that never knew about it. Hiding is not
  // collapsing — a collapsed section keeps its header (the thing you click to
  // reopen it), a hidden one leaves nothing behind, which is why the picker
  // lists every section including the hidden ones.
  var ACTIVITY_SECTION_KEYS = ${JSON.stringify(ACTIVITY_SECTION_KEYS)};
  var ACTIVITY_SECTIONS_STORAGE_KEY = 'codewhale:activitySections';
  var hiddenActivitySections = [];
  var activitySectionsPickerOpen = false;

  // ── Activity section folding ──
  // Which of those sections the reader folded shut, kept the same way as the
  // hidden ones: folded keys only, so a section shipped later starts open, and
  // in its own key so the two choices cannot overwrite each other. Folding is
  // not hiding — a folded section keeps the header you click to reopen it.
  var COLLAPSED_SECTIONS_STORAGE_KEY = 'codewhale:collapsedSections';
  var collapsedActivitySections = [];

  // ── Skills panel group folding ──
  // The Skills panel's scope groups fold too, and the same way: folded keys
  // only, so a group added later starts open, in its own key so this choice
  // cannot overwrite the Activity one — the two stores hold different kinds of
  // name (section ids there, group names here) and sharing one would make each
  // list's reader reject the other's entries.
  var SKILLS_COLLAPSED_GROUPS_STORAGE_KEY = 'codewhale:skillsCollapsedGroups';
  var SKILL_GROUP_KEYS = ${JSON.stringify(SKILL_GROUP_KEYS)};
  var collapsedSkillGroups = [];

  // ── MCP roster ──
  // The servers Codewhale suggests, injected from the host so this list and
  // the TUI's /mcp recommendations are one list. Nothing here installs
  // anything: picking one fills the add form in, and the reader still submits
  // it. The pin/endpoint strings are the ones the TUI would write.
  var MCP_RECOMMENDATIONS = ${JSON.stringify(recommendedMcpServers())};

  // ── Sidebar panel open state ──
  // Whether the sidebar is open is a layout choice, not a fact about this one
  // look: it is kept in the same store as the width, so the window reopens the
  // way the reader left it. Nothing stored — a first run — leaves the panel's
  // own default, which is shut; the ✕, Esc and the 📋 toggle all record the
  // choice through setThreadsPanelOpen, the one mutator.
  var SIDEBAR_OPEN_STORAGE_KEY = 'codewhale:sidebarOpen';

  // ── Work state ──
  var workState = { checklist: [], checklistCompletionPct: 0, strategy: [] };

  // ── Changes state ──
  // changesState holds the whole session's changes, in turn order;
  // changeTurnsState names the turns they are grouped by. (The panel was
  // turn-scoped once, so a caller that publishes only a change list — an older
  // host, or a test — still renders, as one ungrouped list.)
  var changesState = [];
  var changeTurnsState = [];
  /** Turn indices the reader folded shut, keyed by String(index). Purely
   *  presentational: a re-render (every detected change re-renders) must not
   *  spring open a group the reader collapsed. */
  var collapsedChangeTurns = Object.create(null);

  // ── Agent runs state ──
  var agentRuns = [];

  // ── Agent status label helper ──
  function agentStatusLabel(status) {
    var map = {
      queued: __i18n.agentStatusQueued,
      starting: __i18n.agentStatusStarting,
      running: __i18n.agentStatusRunning,
      waiting_for_user: __i18n.agentStatusWaitingForUser,
      model_wait: __i18n.agentStatusModelWait,
      running_tool: __i18n.agentStatusRunningTool,
      completed: __i18n.agentStatusCompleted,
      failed: __i18n.agentStatusFailed,
      cancelled: __i18n.agentStatusCancelled,
      interrupted: __i18n.agentStatusInterrupted,
    };
    return map[status] || status;
  }

  function agentStatusIcon(status) {
    if (status === 'completed') return '\\u2713';
    if (status === 'failed') return '\\u2717';
    if (status === 'cancelled') return '\\u2298';
    if (status === 'interrupted') return '\\u2717';
    if (status === 'running' || status === 'starting' || status === 'running_tool' || status === 'model_wait') return '\\u27F3';
    if (status === 'queued') return '\\u23F3';
    if (status === 'waiting_for_user') return '\\u2709';
    return '\\u00B7';
  }

  function agentStatusColor(status) {
    if (status === 'completed') return '#4caf50';
    if (status === 'failed' || status === 'interrupted') return '#f44336';
    if (status === 'cancelled') return '#888';
    if (status === 'running' || status === 'starting' || status === 'running_tool' || status === 'model_wait') return '#ff9800';
    if (status === 'queued') return '#888';
    if (status === 'waiting_for_user') return '#2196f3';
    return '#888';
  }

  function agentStatusClass(status) {
    if (status === 'completed') return 'status-completed';
    if (status === 'failed' || status === 'interrupted') return 'status-failed';
    if (status === 'cancelled') return 'status-canceled';
    if (status === 'running' || status === 'starting' || status === 'running_tool' || status === 'model_wait') return 'status-running';
    if (status === 'queued') return 'status-queued';
    if (status === 'waiting_for_user') return 'status-muted';
    return 'status-muted';
  }

  function formatAgentTokenUsage(usage) {
    if (!usage) return '';
    var inp = usage.input_tokens || 0;
    var out = usage.output_tokens || 0;
    if (inp === 0 && out === 0) return '';
    var inpK = inp >= 1000 ? (inp / 1000).toFixed(1) + 'k' : String(inp);
    var outK = out >= 1000 ? (out / 1000).toFixed(1) + 'k' : String(out);
    return inpK + ' / ' + outK;
  }

  function formatDetailTime(value) {
    if (!value) return '-';
    var date = typeof value === 'number' ? new Date(value) : new Date(String(value));
    if (isNaN(date.getTime())) return '-';
    return date.toLocaleString();
  }

  function agentIsRunning(status) {
    return status === 'running' || status === 'starting' || status === 'running_tool' || status === 'model_wait';
  }

  function agentIsLive(status) {
    return agentIsRunning(status) || status === 'queued' || status === 'waiting_for_user';
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  /** Full local timestamp — YYYY-MM-DD HH:MM:SS — for an epoch-ms instant,
   *  or '' when the instant is absent. The date belongs in it: an agent can
   *  outlive the session it was started from, so a bare clock time cannot say
   *  which day it ran. */
  function formatAgentTimestamp(ms) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0) return '';
    var date = new Date(ms);
    if (isNaN(date.getTime())) return '';
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) +
      ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds());
  }

  /** Compact elapsed time: 12s, 3m07s, 2h14m. */
  function formatAgentDuration(ms) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return '';
    var total = Math.floor(ms / 1000);
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor((total % 3600) / 60);
    var seconds = total % 60;
    if (hours > 0) return hours + 'h' + pad2(minutes) + 'm';
    if (minutes > 0) return minutes + 'm' + pad2(seconds) + 's';
    return seconds + 's';
  }

  /** Run-time line for one agent: the moment it started running, plus how
   *  long it has run (still live) or took (settled). Records that never
   *  started — queued, or waiting on the user — fall back to their creation
   *  time so the card still answers "when?". Values are read from the run
   *  record at render time; the panel re-renders as runs change. */
  function formatAgentRunTime(r) {
    var startedMs = typeof r.started_at_ms === 'number' ? r.started_at_ms : 0;
    var completedMs = typeof r.completed_at_ms === 'number' ? r.completed_at_ms : 0;
    var startedAt = formatAgentTimestamp(startedMs);
    if (startedAt) {
      var parts = [__i18n.agentStartTime + ' ' + startedAt];
      var endMs = completedMs > 0 ? completedMs : (agentIsRunning(r.status) ? Date.now() : 0);
      var duration = endMs > startedMs ? formatAgentDuration(endMs - startedMs) : '';
      if (duration) {
        parts.push((completedMs > 0 ? __i18n.agentDuration : __i18n.agentElapsed) + ' ' + duration);
      }
      return parts.join(' \\u00B7 ');
    }
    var createdAt = formatAgentTimestamp(typeof r.created_at_ms === 'number' ? r.created_at_ms : 0);
    return createdAt ? (__i18n.agentCreatedAt + ' ' + createdAt) : '';
  }

  function hasOwnData(value) {
    if (!value) return false;
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === 'object') return Object.keys(value).length > 0;
    return true;
  }

  function renderJsonBlock(value) {
    return '<pre class="detail-json">' + __wvEscapeHtml(JSON.stringify(value, null, 2)) + '</pre>';
  }

  function taskToolStatusIcon(status) {
    if (status === 'completed' || status === 'success') return '\\u2713';
    if (status === 'running' || status === 'in_progress' || status === 'queued') return '\\u27F3';
    if (status === 'failed' || status === 'error' || status === 'interrupted') return '\\u2717';
    if (status === 'canceled' || status === 'cancelled') return '\\u2298';
    return '\\u00B7';
  }

  function taskStatusIcon(status) {
    if (status === 'completed') return '\\u2713';
    if (status === 'running' || status === 'in_progress') return '\\u27F3';
    if (status === 'failed' || status === 'interrupted') return '\\u2717';
    if (status === 'queued') return '\\u23F3';
    if (status === 'canceled' || status === 'cancelled') return '\\u2298';
    return '\\u00B7';
  }

  function taskStatusColor(status) {
    if (status === 'completed') return '#4caf50';
    if (status === 'running' || status === 'in_progress') return '#ff9800';
    if (status === 'failed' || status === 'interrupted') return '#f44336';
    if (status === 'queued') return '#888';
    if (status === 'canceled' || status === 'cancelled') return '#888';
    return '#888';
  }

  function taskStatusClass(status) {
    if (status === 'completed') return 'status-completed';
    if (status === 'running' || status === 'in_progress') return 'status-running';
    if (status === 'failed' || status === 'interrupted') return 'status-failed';
    if (status === 'queued') return 'status-queued';
    if (status === 'canceled' || status === 'cancelled') return 'status-canceled';
    return 'status-muted';
  }

  function taskIsCancelable(status) {
    return status === 'running' || status === 'in_progress' || status === 'queued';
  }

  function timelineKindLabel(kind) {
    if (!kind) return 'event';
    return String(kind).replace(/_/g, ' ');
  }

  function renderOpenFileButton(filePath, label) {
    if (!filePath) return '';
    return '<button class="detail-action-btn detail-open-file" data-file-path="' + __wvEscapeHtml(filePath) + '">' + __wvEscapeHtml(label || 'Open') + '</button>';
  }

  function renderOpenExternalButton(url, label) {
    if (!url) return '';
    return '<button class="detail-action-btn detail-open-external" data-url="' + __wvEscapeHtml(url) + '">' + __wvEscapeHtml(label || 'Open Link') + '</button>';
  }

  function renderDetailCodeBlock(text, className) {
    return '<pre class="' + __wvEscapeHtml(className || 'detail-text-block') + '">' + __wvEscapeHtml(text || '') + '</pre>';
  }

  function attachDetailOverlayActions(overlay, closeFn) {
    // The backdrop check has to know where the press started: a press inside
    // the detail panel that comes up over the backdrop still reports the
    // overlay as the click's target. See __wvBackdropClickGuard.
    var backdropClicked = __wvBackdropClickGuard(overlay);
    overlay.onclick = function(e) {
      if (backdropClicked(e)) {
        closeFn();
        return;
      }
      var target = e.target;
      var closeBtn = target.closest && target.closest('.close-btn');
      if (closeBtn) {
        e.stopPropagation();
        closeFn();
        return;
      }
      var openFileBtn = target.closest && target.closest('.detail-open-file');
      if (openFileBtn) {
        e.stopPropagation();
        var filePath = openFileBtn.getAttribute('data-file-path');
        if (filePath) vscode.postMessage({ type: 'openFile', filePath: filePath });
        return;
      }
      var openExternalBtn = target.closest && target.closest('.detail-open-external');
      if (openExternalBtn) {
        e.stopPropagation();
        var url = openExternalBtn.getAttribute('data-url');
        if (url) vscode.postMessage({ type: 'openExternal', url: url });
        return;
      }
      var taskCancelBtn = target.closest && target.closest('.detail-task-cancel');
      if (taskCancelBtn) {
        e.stopPropagation();
        var taskId = taskCancelBtn.getAttribute('data-task-id');
        if (taskId) vscode.postMessage({ type: 'cancelTask', taskId: taskId });
        return;
      }
      var taskRefreshBtn = target.closest && target.closest('.detail-task-refresh');
      if (taskRefreshBtn) {
        e.stopPropagation();
        var refreshTaskId = taskRefreshBtn.getAttribute('data-task-id');
        if (refreshTaskId) vscode.postMessage({ type: 'showTaskDetail', taskId: refreshTaskId });
        else vscode.postMessage({ type: 'refreshTaskList' });
        return;
      }
      var taskThreadBtn = target.closest && target.closest('.detail-task-open-thread');
      if (taskThreadBtn) {
        e.stopPropagation();
        var threadId = taskThreadBtn.getAttribute('data-thread-id');
        if (threadId) vscode.postMessage({ type: 'openTaskThread', threadId: threadId });
        return;
      }
      var approvalBtn = target.closest && target.closest('.detail-approval-action');
      if (approvalBtn) {
        e.stopPropagation();
        var approvalId = approvalBtn.getAttribute('data-approval-id');
        var decision = approvalBtn.getAttribute('data-decision');
        if (approvalId && decision) {
          // Read the box from this row, never from the document: the same
          // approval can be on a rail card at the same time, and the first
          // match in DOM order would decide for the user without being asked.
          var approvalRow = approvalBtn.closest ? approvalBtn.closest('.detail-list-item') : null;
          var rememberBox = approvalRow ? approvalRow.querySelector('.remember-check[data-approval-id="' + approvalId + '"]') : null;
          var rememberRepoBox = approvalRow ? approvalRow.querySelector('.remember-repo-check[data-approval-id="' + approvalId + '"]') : null;
          var remember = !!(rememberBox && rememberBox.checked) || !!(rememberRepoBox && rememberRepoBox.checked);
          var decisionMessage = { type: 'approvalDecision', approvalId: approvalId, decision: decision, remember: remember };
          if (remember) decisionMessage.rememberScope = (rememberRepoBox && rememberRepoBox.checked) ? 'workspace' : 'thread';
          vscode.postMessage(decisionMessage);
        }
        return;
      }
      var userInputOptionBtn = target.closest && target.closest('.detail-user-input-option');
      if (userInputOptionBtn) {
        e.stopPropagation();
        var inputId = userInputOptionBtn.getAttribute('data-input-id');
        var questionId = userInputOptionBtn.getAttribute('data-question-id');
        var optionIdx = userInputOptionBtn.getAttribute('data-option-idx');
        var optionLabel = userInputOptionBtn.getAttribute('data-option-label');
        if (inputId && questionId && optionIdx !== null && optionLabel) {
          vscode.postMessage({
            type: 'userInputSelect',
            inputId: inputId,
            questionId: questionId,
            optionIdx: parseInt(optionIdx),
            optionLabel: optionLabel,
          });
        }
        return;
      }
      var userInputCancelBtn = target.closest && target.closest('.detail-user-input-cancel');
      if (userInputCancelBtn) {
        e.stopPropagation();
        var cancelInputId = userInputCancelBtn.getAttribute('data-input-id');
        if (cancelInputId) vscode.postMessage({ type: 'userInputCancel', inputId: cancelInputId });
      }
    };
  }
  // Shared with the message cards' own Diff actions; this panel keys its rows
  // by the change's identity (see changeRowHtml) rather than by a counter.
  var _diffStore = window.__wvDiffStore;

  // ── Render Sessions ──
  var _sessionSearchInited = false;
  var _searchDebounce = null;

  function initSessionSearch() {
    if (_sessionSearchInited) return;
    var searchInput = document.getElementById('session-search-input');
    if (!searchInput) return;
    searchInput.value = sessionSearchQuery;
    searchInput.addEventListener('input', function() {
      sessionSearchQuery = searchInput.value;
      if (_searchDebounce) clearTimeout(_searchDebounce);
      _searchDebounce = setTimeout(function() {
        vscode.postMessage({ type: 'searchSessions', query: sessionSearchQuery });
      }, 300);
    });
    _sessionSearchInited = true;
  }

  /** One entry of a map built from engine ids, or null.
   *
   *  Every such map in this module is built without a prototype
   *  (Object.create(null)): an id is engine data, so one spelled "constructor"
   *  must not answer with a function and one spelled "__proto__" must not be
   *  swallowed by an assignment. This reader then needs no hasOwnProperty of
   *  its own, but keeps the null answer for a missing key explicit. */
  function mapLookup(byId, id) {
    return id && Object.prototype.hasOwnProperty.call(byId, id) ? byId[id] : null;
  }

  /** The ancestors of a session that this list actually holds, nearest first.
   *
   *  The engine records the fork in the session's own parent_session_id when a
   *  branch is given a document of its own, so the rail draws the recorded
   *  relationship instead of inferring one from titles or timestamps. The walk
   *  stops on a repeated id: a corrupted chain must not loop the render, and a
   *  row that cannot be placed is drawn at the top level rather than dropped.
   */
  function sessionAncestors(byId, session) {
    var chain = [];
    var seen = Object.create(null);
    seen[session.id] = true;
    var current = session;
    while (true) {
      var parentId = current.parent_session_id ? String(current.parent_session_id) : '';
      var parent = mapLookup(byId, parentId);
      if (!parent || seen[parent.id]) break;
      seen[parent.id] = true;
      chain.push(parent);
      current = parent;
    }
    return chain;
  }

  /** The rail's order: whole families, each source above the sessions branched
   *  from it.
   *
   *  The engine sorts sessions by recency, which is right for unrelated rows
   *  and wrong inside a family: a branch is newer than the session it was cut
   *  from, so recency alone floats the child above its own source with nothing
   *  saying the two are related. A family therefore sorts where its newest
   *  member sorts, and inside it the source leads and its branches follow.
   */
  function buildSessionFamilies(list) {
    var byId = Object.create(null);
    var appeared = Object.create(null);
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      if (entry && entry.id && !Object.prototype.hasOwnProperty.call(byId, entry.id)) {
        byId[entry.id] = entry;
        appeared[entry.id] = i;
      }
    }

    var childrenOf = Object.create(null);
    var roots = [];
    for (var j = 0; j < list.length; j++) {
      var session = list[j];
      // A duplicate row was already dropped by the first pass; anything else
      // that is not a session this list holds is not this loop's to place.
      if (!session || !session.id || mapLookup(byId, session.id) !== session) continue;
      var ancestors = sessionAncestors(byId, session);
      if (ancestors.length === 0) {
        // No source in this list — archived, deleted, or filtered out by the
        // search box and the workspace toggle. The row is kept where the
        // engine put it and marked as a branch, never hidden for want of the
        // row it came from.
        roots.push(session);
        continue;
      }
      var parentId = ancestors[0].id;
      if (!Object.prototype.hasOwnProperty.call(childrenOf, parentId)) childrenOf[parentId] = [];
      childrenOf[parentId].push(session);
    }

    // A chain that loops — a corrupted document naming its own descendant as
    // its source — would attach every session in the cycle to another one and
    // leave the whole family with no root at all, i.e. off the rail. Anything
    // no root reaches is promoted to one, so a bad link costs the nesting and
    // never the row.
    var reachable = Object.create(null);
    function markReachable(session) {
      if (reachable[session.id]) return;
      reachable[session.id] = true;
      var kids = Object.prototype.hasOwnProperty.call(childrenOf, session.id) ? childrenOf[session.id] : [];
      for (var k = 0; k < kids.length; k++) markReachable(kids[k]);
    }
    for (var rootIndex = 0; rootIndex < roots.length; rootIndex++) markReachable(roots[rootIndex]);
    for (var listed = 0; listed < list.length; listed++) {
      var orphan = list[listed];
      if (!orphan || !orphan.id || mapLookup(byId, orphan.id) !== orphan) continue;
      if (reachable[orphan.id]) continue;
      roots.push(orphan);
      markReachable(orphan);
    }

    // Newest activity anywhere in the family, so both ends move together when
    // either is touched.
    var newest = Object.create(null);
    function newestAt(session) {
      if (Object.prototype.hasOwnProperty.call(newest, session.id)) return newest[session.id];
      newest[session.id] = '';
      var at = String(session.updated_at || '');
      var kids = Object.prototype.hasOwnProperty.call(childrenOf, session.id) ? childrenOf[session.id] : [];
      for (var k = 0; k < kids.length; k++) {
        var kidAt = newestAt(kids[k]);
        if (kidAt > at) at = kidAt;
      }
      newest[session.id] = at;
      return at;
    }
    // A missing timestamp sorts last, and a tie keeps the engine's order.
    function byRecency(a, b) {
      var aAt = newestAt(a);
      var bAt = newestAt(b);
      if (aAt !== bAt) return aAt > bAt ? -1 : 1;
      return appeared[a.id] - appeared[b.id];
    }
    roots.sort(byRecency);
    for (var id in childrenOf) {
      if (Object.prototype.hasOwnProperty.call(childrenOf, id)) childrenOf[id].sort(byRecency);
    }
    return { roots: roots, childrenOf: childrenOf };
  }

  /** The tooltip behind a branch mark: where the branch came from, and how
   *  much the conversation it was cut from held at that point. source is a
   *  title when one is known and the shortened id otherwise; branchPoint is
   *  the source's message count at the cut, which the engine records only for
   *  a branch it gave a document of its own. */
  function forkTooltipText(source, branchPoint) {
    var text = __i18n.forkTooltip.replace('{source}', source);
    if (branchPoint) {
      text += ' ' + __i18n.forkTooltipPoint.replace('{count}', String(branchPoint));
    }
    return text;
  }

  /** One saved session's row. The nested flag marks a row drawn under the
   *  session it was branched from; an orphan branch keeps the mark without the
   *  nesting. */
  function renderSessionItem(s, parent, nested) {
    var el = document.createElement('div');
    el.className = 'thread-item'
      + (s.id === activeSessionId ? ' active' : '')
      + (nested ? ' session-fork-child' : '')
      + (s.archived ? ' session-archived' : '');
    el.setAttribute('data-session-id', s.id);

    var titleEl = document.createElement('div');
    titleEl.className = 'thread-title';
    var titleText = s.title || s.id.slice(0, 8);
    if (nested) {
      // A branch keeps the source's first user message, so the engine derives
      // the SAME title for both. The chevron is what tells this row from the
      // one above it; without it the pair read as two identical rows.
      var glyph = document.createElement('span');
      glyph.className = 'session-fork-glyph';
      glyph.setAttribute('aria-hidden', 'true');
      glyph.textContent = '\\u21B3';
      titleEl.appendChild(glyph);
      titleEl.appendChild(document.createTextNode(titleText));
    } else {
      titleEl.textContent = titleText;
    }
    el.appendChild(titleEl);

    if (s.parent_session_id && !nested) {
      // The source is not in what this list holds. Saying so is the honest
      // half of the relationship; the badge alone would claim a source the
      // reader cannot reach.
      var originEl = document.createElement('div');
      originEl.className = 'session-fork-origin';
      originEl.textContent = __i18n.forkFromMissing.replace(
        '{source}',
        String(s.parent_session_id).slice(0, 8)
      );
      el.appendChild(originEl);
    }

    var metaEl = document.createElement('div');
    metaEl.className = 'thread-meta';

    var modeEl = document.createElement('span');
    modeEl.className = 'session-mode-badge';
    modeEl.textContent = s.mode || 'agent';
    metaEl.appendChild(modeEl);

    if (s.parent_session_id) {
      var forkBadge = document.createElement('span');
      forkBadge.className = 'session-fork-badge';
      forkBadge.textContent = __i18n.sessionForkBadge;
      forkBadge.title = forkTooltipText(
        parent ? (parent.title || parent.id.slice(0, 8)) : String(s.parent_session_id).slice(0, 8),
        s.forked_from_message_count
      );
      metaEl.appendChild(forkBadge);
    }

    if (showAllWorkspaces && s.workspace) {
      var wsEl = document.createElement('span');
      wsEl.className = 'session-workspace';
      var wsName = s.workspace.split('/').pop() || s.workspace;
      wsEl.textContent = wsName;
      wsEl.title = s.workspace;
      metaEl.appendChild(wsEl);
    }

    if (s.archived) {
      // An archived row opens and resumes exactly like an active one — the
      // engine has no separate read route for it — so the only thing telling
      // them apart is this badge. Without it the rail would present history
      // the retention window already retired as if it were still current.
      var archivedBadge = document.createElement('span');
      archivedBadge.className = 'session-archived-badge';
      archivedBadge.textContent = __i18n.sessionArchivedBadge;
      archivedBadge.title = __i18n.sessionArchivedBadgeTitle;
      metaEl.appendChild(archivedBadge);
    }

    if (s.message_count) {
      var msgEl = document.createElement('span');
      msgEl.textContent = s.message_count + ' msgs';
      metaEl.appendChild(msgEl);
    }

    // Cost (if available)
    if (s.cost && typeof s.cost.session_cost_usd === 'number' && s.cost.session_cost_usd > 0) {
      var costEl = document.createElement('span');
      costEl.className = 'session-cost';
      costEl.textContent = '$' + s.cost.session_cost_usd.toFixed(2);
      metaEl.appendChild(costEl);
    }

    // Total tokens (if available)
    if (typeof s.total_tokens === 'number' && s.total_tokens > 0) {
      var tokEl = document.createElement('span');
      tokEl.className = 'session-tokens';
      if (s.total_tokens >= 1000) {
        tokEl.textContent = (s.total_tokens / 1000).toFixed(1) + 'k';
      } else {
        tokEl.textContent = String(s.total_tokens);
      }
      metaEl.appendChild(tokEl);
    }

    if (s.updated_at) {
      var timeEl = document.createElement('span');
      timeEl.textContent = __wvFormatRelativeTime(s.updated_at);
      metaEl.appendChild(timeEl);
    }

    el.appendChild(metaEl);
    return el;
  }

  function renderSessions() {
    var container = document.getElementById('tab-sessions');
    if (!container) return;
    var count = sessions.length;

    var filterToggle = document.getElementById('workspace-filter-toggle');
    if (filterToggle) {
      filterToggle.textContent = showAllWorkspaces ? '\\uD83C\\uDF0D' : '\\uD83C\\uDF10';
      filterToggle.title = showAllWorkspaces ? __i18n.filterCurrentWorkspace : __i18n.showAllWorkspaces;
      filterToggle.style.opacity = showAllWorkspaces ? '1' : '0.5';
    }

    var archiveToggle = document.getElementById('archive-filter-toggle');
    if (archiveToggle) {
      // Both the title and the opacity name the state the filter is in: a
      // dimmed cabinet means archived records are hidden, which is what the
      // empty rail a user just saw was describing.
      var archiveAction = showArchivedSessions ? __i18n.hideArchivedSessions : __i18n.showArchivedSessions;
      archiveToggle.title = archiveAction;
      archiveToggle.setAttribute('aria-label', archiveAction);
      archiveToggle.setAttribute('aria-pressed', showArchivedSessions ? 'true' : 'false');
      archiveToggle.style.opacity = showArchivedSessions ? '1' : '0.5';
    }

    // Ensure search bar exists (only created once)
    initSessionSearch();

    // Remove only session items, keep the hint and the search bar
    var existing = container.querySelectorAll('.thread-item, .work-empty, .session-forks');
    for (var r = 0; r < existing.length; r++) {
      existing[r].remove();
    }

    if (count === 0) {
      var el = document.createElement('div');
      el.className = 'work-empty';
      var msg = sessionSearchQuery ? __i18n.noSearchResults : __i18n.noConversations;
      el.innerHTML = '<div class="work-empty-icon">\\uD83D\\uDCCB</div><div class="work-empty-text">' + __wvEscapeHtml(msg) + '</div>';
      container.appendChild(el);
      return;
    }

    var families = buildSessionFamilies(sessions);
    // One row per session, whatever the recorded lineage says: a document that
    // names two sessions each other's source is drawn as far as it can be
    // walked rather than followed round for ever.
    var drawn = Object.create(null);
    for (var f = 0; f < families.roots.length; f++) {
      appendSessionFamily(container, families, families.roots[f], 0, null, drawn);
    }
  }

  /** A session's row, then the sessions branched from it in a group of their
   *  own. The group's guide line is the CSS half of the relationship; the
   *  nesting is what makes a branch's own branch read as one level deeper. */
  function appendSessionFamily(container, families, session, depth, parent, drawn) {
    if (drawn[session.id]) return;
    drawn[session.id] = true;
    var el = renderSessionItem(session, parent, depth > 0);

    // Delete button
    var deleteBtn = document.createElement('button');
    deleteBtn.className = 'session-delete-btn';
    deleteBtn.textContent = '\\u2715';
    deleteBtn.title = __i18n.deleteSession;
    (function(sessionId, sessionTitle) {
      deleteBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        vscode.postMessage({ type: 'deleteSession', sessionId: sessionId, sessionTitle: sessionTitle });
      });
    })(session.id, session.title || session.id.slice(0, 8));
    el.appendChild(deleteBtn);

    (function(sessionId) {
      el.addEventListener('click', function() {
        announceConversationLoad();
        vscode.postMessage({ type: 'loadSession', sessionId: sessionId });
      });
    })(session.id);

    container.appendChild(el);

    var children = Object.prototype.hasOwnProperty.call(families.childrenOf, session.id)
      ? families.childrenOf[session.id]
      : [];
    if (children.length === 0) return;
    var group = document.createElement('div');
    group.className = 'session-forks';
    container.appendChild(group);
    for (var i = 0; i < children.length; i++) {
      appendSessionFamily(group, families, children[i], depth + 1, session, drawn);
    }
  }

  // ── Render Threads ──
  // Threads are grouped like the upstream web client's rail: "Needs you"
  // (pending_attention_count > 0, excluding the active view which shows its
  // cards inline), "Running" (turn in progress), then "Recent". The server's
  // typed pending count is the only attention authority — status prose never
  // participates in the grouping decision.
  function threadIsRunning(t) {
    var s = String(t.latest_turn_status || '');
    return s === 'in_progress' || s === 'inprogress' || s === 'queued';
  }

  /** Where each live thread was branched from, keyed by thread id.
   *
   *  Read from what the two listings already say: the thread's own session
   *  (merged onto every row by the extension, because the summary route omits
   *  it) and that session's parent. A branch takes its title from the same
   *  first user message as the conversation it was cut from, so a live branch
   *  and its source arrive here reading exactly alike — this is the fact that
   *  can tell them apart. Threads with no session, or whose session records no
   *  source, get no entry: the rail marks nothing it cannot name.
   */
  function threadForkOrigins() {
    var sessionsById = Object.create(null);
    for (var i = 0; i < sessions.length; i++) {
      var session = sessions[i];
      if (session && session.id) sessionsById[session.id] = session;
    }
    var threadBySession = Object.create(null);
    for (var j = 0; j < threads.length; j++) {
      var thread = threads[j];
      if (thread && thread.id && thread.session_id) {
        threadBySession[String(thread.session_id)] = thread;
      }
    }
    var origins = Object.create(null);
    for (var k = 0; k < threads.length; k++) {
      var row = threads[k];
      if (!row || !row.id || !row.session_id) continue;
      var ownSessionId = String(row.session_id);
      var own = mapLookup(sessionsById, ownSessionId);
      var sourceSessionId = own && own.parent_session_id ? String(own.parent_session_id) : '';
      if (!sourceSessionId || sourceSessionId === ownSessionId) continue;
      // The source is named by its thread when that thread is on the rail —
      // the row the user can click — and by its saved session otherwise.
      var sourceThread = mapLookup(threadBySession, sourceSessionId);
      var sourceSession = mapLookup(sessionsById, sourceSessionId);
      var title = '';
      if (sourceThread && sourceThread.title) title = String(sourceThread.title);
      else if (sourceSession && sourceSession.title) title = String(sourceSession.title);
      origins[row.id] = {
        title: title,
        sessionId: sourceSessionId,
        branchPoint: own.forked_from_message_count || 0,
      };
    }
    return origins;
  }

  function renderThreadItem(t, forkFrom) {
    var el = document.createElement('div');
    el.className = 'thread-item' + (t.id === activeThreadId ? ' active' : '');
    el.setAttribute('data-thread-id', t.id);

    var headRow = document.createElement('div');
    headRow.className = 'thread-head-row';

    var titleEl = document.createElement('div');
    titleEl.className = 'thread-title';
    titleEl.textContent = t.title || t.id.slice(0, 8);
    headRow.appendChild(titleEl);

    // Attention badge: a background thread is waiting for an approval or
    // user input. The active thread already shows its own approval card
    // inline, so skip it there.
    var attention = t.pending_attention_count;
    if (attention && attention > 0 && t.id !== activeThreadId) {
      el.classList.add('has-attention');
      el.title = __i18n.threadAttention;
      var badge = document.createElement('button');
      badge.className = 'thread-attention-count';
      badge.type = 'button';
      badge.title = __i18n.threadAttention;
      badge.textContent = String(attention);
      (function(threadId) {
        badge.addEventListener('click', function(e) {
          e.stopPropagation();
          vscode.postMessage({ type: 'showThreadAttention', threadId: threadId });
        });
      })(t.id);
      headRow.appendChild(badge);
    }

    el.appendChild(headRow);

    if (forkFrom) {
      // Inline, not nested: this rail is grouped by what each thread is doing
      // (needs you / running / recent), and a branch often sits in a different
      // group from the thread it came from. Marrying a branch to its children
      // here would have to break that grouping or draw a row twice.
      var forkEl = document.createElement('div');
      forkEl.className = 'thread-fork-origin';
      forkEl.textContent = forkFrom.title
        ? __i18n.threadForkFrom.replace('{source}', forkFrom.title)
        : __i18n.forkFromMissing.replace('{source}', String(forkFrom.sessionId).slice(0, 8));
      forkEl.title = forkTooltipText(
        forkFrom.title || String(forkFrom.sessionId).slice(0, 8),
        forkFrom.branchPoint
      );
      el.appendChild(forkEl);
    }

    if (t.preview) {
      var previewEl = document.createElement('div');
      previewEl.className = 'thread-preview';
      previewEl.textContent = t.preview;
      el.appendChild(previewEl);
    }

    var metaEl = document.createElement('div');
    metaEl.className = 'thread-meta';

    if (t.latest_turn_status) {
      var statusEl = document.createElement('span');
      statusEl.className = 'turn-status ' + t.latest_turn_status;
      statusEl.textContent = t.latest_turn_status;
      metaEl.appendChild(statusEl);
    }

    var modeEl = document.createElement('span');
    modeEl.textContent = t.mode || '';
    metaEl.appendChild(modeEl);

    if (t.updated_at) {
      var timeEl = document.createElement('span');
      timeEl.textContent = __wvFormatRelativeTime(t.updated_at);
      metaEl.appendChild(timeEl);
    }

    el.appendChild(metaEl);

    (function(threadId) {
      el.addEventListener('click', function() {
        announceConversationLoad();
        vscode.postMessage({ type: 'loadThread', threadId: threadId });
      });
    })(t.id);

    return el;
  }

  function renderThreadGroupHeader(label) {
    var header = document.createElement('div');
    header.className = 'thread-group-header';
    header.textContent = label;
    return header;
  }

  // ── Thread rail fetch status ──
  // The summary fetch behind this rail costs roughly a quarter-second per
  // thread on the runtime, so an empty rail is normally "still loading", not
  // "you have no threads". Say which one it is, and when the fetch failed say
  // that too instead of leaving the rail blank.
  function renderThreadListStatus(kind) {
    var container = document.getElementById('tab-threads-list');
    if (!container) return;
    var stale = container.querySelectorAll('.thread-list-status');
    for (var s = 0; s < stale.length; s++) {
      stale[s].remove();
    }
    // Any other value is a clear: the caller has real content to show instead.
    if (kind !== 'loading' && kind !== 'failed') return;
    // A populated rail already answers the question, so a refresh behind it is
    // invisible on purpose — a spinner under the list on every panel open would
    // be noise. The empty rail is the case that misleads.
    if (kind === 'loading' && container.querySelectorAll('.thread-item').length > 0) {
      return;
    }
    // While a fetch is in flight, "no conversations yet" is a guess, not a fact.
    if (kind === 'loading') {
      var guesses = container.querySelectorAll('.work-empty');
      for (var g = 0; g < guesses.length; g++) {
        guesses[g].remove();
      }
    }

    var el = document.createElement('div');
    el.className = 'thread-list-status ' + kind;

    if (kind === 'failed') {
      var failedText = document.createElement('span');
      failedText.className = 'thread-list-status-text';
      failedText.textContent = __i18n.threadsLoadFailed;
      el.appendChild(failedText);

      var retry = document.createElement('button');
      retry.className = 'thread-list-retry';
      retry.type = 'button';
      retry.textContent = __i18n.threadsRetry;
      retry.addEventListener('click', function(e) {
        e.stopPropagation();
        vscode.postMessage({ type: 'retryThreadList' });
      });
      el.appendChild(retry);
    } else {
      var spinner = document.createElement('span');
      spinner.className = 'thread-list-spinner';
      el.appendChild(spinner);

      var loadingText = document.createElement('span');
      loadingText.className = 'thread-list-status-text';
      loadingText.textContent = __i18n.threadsLoading;
      el.appendChild(loadingText);
    }

    container.appendChild(el);
  }

  // ── Toolbar Agent chip ──
  // The chip is the only chrome that says "another thread is waiting on you".
  // Its label, its tooltip and its click target are all derived from this one
  // list, so what it promises and where it lands cannot disagree. The number
  // is the pending-item total (approvals + user inputs), not a thread count:
  // one thread can be waiting on two things.
  var ATTENTION_TITLE_MAX = 24;

  function threadAttentionCount(t) {
    var n = Number(t && t.pending_attention_count);
    return isFinite(n) && n > 0 ? n : 0;
  }

  // Threads waiting on the user, longest wait first. The active thread is
  // excluded: its cards render inline, so it is not "elsewhere".
  function agentAttentionThreads() {
    var waiting = [];
    for (var i = 0; i < threads.length; i++) {
      var t = threads[i];
      if (!t || !t.id || t.id === activeThreadId) continue;
      if (threadAttentionCount(t) > 0) {
        waiting.push({ t: t, index: i, at: Date.parse(t.updated_at || '') });
      }
    }
    // Oldest first: updated_at is when the thread last moved, so the oldest
    // one has been sitting unanswered the longest. A thread with no usable
    // timestamp cannot be ordered; it queues behind the dated ones in list
    // order rather than jumping the line.
    waiting.sort(function(a, b) {
      var aDated = !isNaN(a.at), bDated = !isNaN(b.at);
      if (aDated && bDated && a.at !== b.at) return a.at - b.at;
      if (aDated !== bDated) return aDated ? -1 : 1;
      return a.index - b.index;
    });
    var out = [];
    for (var w = 0; w < waiting.length; w++) out.push(waiting[w].t);
    return out;
  }

  function attentionTitle(t) {
    var title = String((t && t.title) || '').trim();
    if (!title) title = String((t && t.id) || '').slice(0, 8);
    if (title.length > ATTENTION_TITLE_MAX) title = title.slice(0, ATTENTION_TITLE_MAX - 1) + '\u2026';
    return title;
  }

  function setAgentChipHint(text) {
    if (!agentPanelToggleEl) return;
    agentPanelToggleEl.setAttribute('data-tooltip', text);
    agentPanelToggleEl.setAttribute('title', text);
    agentPanelToggleEl.setAttribute('aria-label', text);
  }

  // The chip says what it counts and names where a click lands. "Agent · 1"
  // read as an agent count; the number is a work queue on other threads, and
  // an unexplained yellow is worse than no badge at all.
  function refreshAgentAttentionBadge() {
    if (!agentPanelToggleEl) return;
    var waiting = agentAttentionThreads();
    if (waiting.length === 0) {
      agentPanelToggleEl.textContent = __i18n.agentStatus;
      agentPanelToggleEl.classList.remove('has-attention');
      setAgentChipHint(__i18n.agentStatusTitle);
      return;
    }
    var items = 0;
    for (var i = 0; i < waiting.length; i++) items += threadAttentionCount(waiting[i]);
    var oldest = attentionTitle(waiting[0]);
    var template = waiting.length === 1 ? __i18n.agentStatusWaitingOne : __i18n.agentStatusWaitingMany;
    var hint = String(template).replace('{title}', oldest).replace('{count}', String(waiting.length));
    agentPanelToggleEl.textContent = __i18n.agentStatus + ' \u00b7 ' +
      String(__i18n.agentStatusWaiting).replace('{count}', String(items));
    agentPanelToggleEl.classList.add('has-attention');
    setAgentChipHint(hint);
  }

  // Clicking the chip shows the waiting thread's card where attention is
  // answered — expanded in the panel, on the tab that holds it — instead of
  // switching threads out from under a conversation the user is in the middle
  // of. Going to the thread is still one click away, from the card itself.
  function showAgentAttentionInPanel() {
    var waiting = agentAttentionThreads();
    if (waiting.length === 0) return false;
    setThreadsPanelOpen(true);
    switchSidebarTab('threads');
    vscode.postMessage({ type: 'showThreadAttention', threadId: waiting[0].id });
    return true;
  }

  function renderThreads() {
    // The chip counts the same list this function paints, so it is refreshed
    // here: a thread that just became active stops being counted as
    // "elsewhere", and its cards are the ones already on screen.
    refreshAgentAttentionBadge();
    var container = document.getElementById('tab-threads-list');
    if (!container) return;
    var count = threads.length;

    // The container holds only rendered items — thread cards, group headers,
    // the fetch status and the empty placeholder. Clear them before painting
    // the fresh list.
    var existing = container.querySelectorAll('.thread-item, .work-empty, .thread-group-header, .thread-list-status');
    for (var r = 0; r < existing.length; r++) {
      existing[r].remove();
    }

    if (count === 0) {
      var el = document.createElement('div');
      el.className = 'work-empty';
      el.innerHTML = '<div class="work-empty-icon">\\uD83D\\uDCCB</div><div class="work-empty-text">' + __wvEscapeHtml(__i18n.noConversations) + '</div>';
      container.appendChild(el);
      return;
    }

    var needsYou = [], running = [], recent = [];
    for (var i = 0; i < threads.length; i++) {
      var t = threads[i];
      var attention = (t.pending_attention_count || 0) > 0 && t.id !== activeThreadId;
      if (attention) needsYou.push(t);
      else if (threadIsRunning(t)) running.push(t);
      else recent.push(t);
    }

    var forkOrigins = threadForkOrigins();
    var groups = [
      { label: __i18n.threadsNeedsYou, items: needsYou },
      { label: __i18n.threadsRunning, items: running },
      { label: __i18n.threadsRecent, items: recent },
    ];
    for (var g = 0; g < groups.length; g++) {
      if (groups[g].items.length === 0) continue;
      container.appendChild(renderThreadGroupHeader(groups[g].label));
      for (var j = 0; j < groups[g].items.length; j++) {
        var item = groups[g].items[j];
        container.appendChild(renderThreadItem(item, mapLookup(forkOrigins, item.id)));
      }
    }
    // Every one of those items is new, so an expanded attention card was
    // thrown away with the row that held it — draw it again from its payload.
    renderThreadAttention(false);
  }

  // ── Inline background-thread attention ──
  // Renders a background thread's pending approvals / user inputs inside its
  // thread card so they can be answered without switching. Buttons reuse the
  // approvalDecision / userInputSelect / userInputCancel messages; approval
  // ids are global one-shot capabilities and user inputs name their thread,
  // so both are answerable cross-thread.

  // The expanded card, kept as the payload rather than as whatever DOM happens
  // to be on screen: the rail is rebuilt out of every thread list, and a rebuild
  // replaces the row that holds the card. Re-rendering it from this puts it back
  // where it was, instead of vanishing under the pointer of someone about to
  // click Allow.
  var expandedAttention = null;

  function forgetThreadAttention() {
    expandedAttention = null;
  }

  function showThreadAttention(msg) {
    expandedAttention = {
      threadId: msg.threadId || '',
      approvals: (msg.approvals || []).slice(),
      inputs: (msg.inputs || []).slice(),
      // Ticked "remember" boxes, by approval id. The rail is rebuilt out of
      // every thread list — including the discovery sweep's repaint while a
      // thread waits — and a rebuild replaces the whole card. Without this the
      // tick would be lost between ticking it and clicking Allow.
      remember: {},
      // The same, for the second box: a repository-wide rule instead of one
      // scoped to this conversation.
      rememberRepo: {},
      // Picks already made in a multi-question request, by input id and then
      // question id. The row outlives the click (it leaves only when the last
      // question is answered), so a repaint in between has to redraw them.
      inputPicks: {},
    };
    renderThreadAttention(true);
  }

  /** Put the expanded card back on its thread's row. The allow-fallback flag
   *  belongs to the request that asked for it: a card the rail cannot hold
   *  (another workspace, or past the summary limit) leaves opening the thread as
   *  the only way left to reach its approvals. A repaint after a rebuild never
   *  falls back — a row that is not there is not somewhere to send the user. */
  function renderThreadAttention(allowFallback) {
    if (!expandedAttention) return;
    var container = document.getElementById('tab-threads-list');
    if (!container) return;
    var threadId = expandedAttention.threadId;
    if (threadId === activeThreadId) {
      // The thread is on screen now, and its requests are answered in the
      // conversation: one request, one place to answer it.
      forgetThreadAttention();
      return;
    }
    var item = container.querySelector('.thread-item[data-thread-id="' + threadId + '"]');
    if (!item) {
      if (allowFallback && threadId) {
        vscode.postMessage({ type: 'loadThread', threadId: threadId });
      }
      return;
    }

    // Exactly one card is expanded, and this payload is it: anything a
    // previous payload left on another row is stale, and would be the one to
    // vanish on the next rebuild rather than this one.
    var openCards = container.querySelectorAll('.thread-attention');
    for (var c = 0; c < openCards.length; c++) openCards[c].remove();

    var approvals = expandedAttention.approvals;
    var inputs = expandedAttention.inputs;
    if (approvals.length === 0 && inputs.length === 0) {
      forgetThreadAttention();
      return;
    }

    var panel = document.createElement('div');
    panel.className = 'thread-attention';
    // Clicks on the panel must not bubble to the thread item's own click
    // handler (which switches threads).
    panel.addEventListener('click', function(e) { e.stopPropagation(); });

    for (var a = 0; a < approvals.length; a++) {
      var approval = approvals[a];
      var row = document.createElement('div');
      row.className = 'thread-attention-approval';
      row.setAttribute('data-approval-id', approval.id || '');
      row.innerHTML =
        '<div class="thread-attention-text"><strong>' + __wvEscapeHtml(approval.tool_name || 'tool') + '</strong> ' +
        __wvEscapeHtml(approval.description || approval.intent_summary || '') + '</div>';
      // The same remember box the approval float and the task detail panel
      // offer: allowing with it records a session grant for this tool and its
      // argument class in this conversation. The runtime does not promote the
      // thread, so a later call the grant does not cover still asks.
      var rememberLabel = document.createElement('label');
      rememberLabel.className = 'approval-remember';
      var rememberBox = document.createElement('input');
      rememberBox.type = 'checkbox';
      rememberBox.className = 'remember-check';
      rememberBox.setAttribute('data-approval-id', approval.id || '');
      // Restore what the user already ticked: this card is rebuilt on every
      // rail publish, and a rebuild must not silently drop the choice.
      rememberBox.checked = !!(expandedAttention.remember && expandedAttention.remember[approval.id || '']);
      (function(approvalId, box) {
        box.addEventListener('change', function() {
          if (!expandedAttention) return;
          expandedAttention.remember[approvalId] = !!box.checked;
        });
      })(approval.id || '', rememberBox);
      rememberLabel.appendChild(rememberBox);
      rememberLabel.appendChild(document.createTextNode(' ' + __i18n.approvalRemember));

      // The second scope: a standing rule for this whole repository. Kept as
      // its own box so the two grants stay two separate promises, and so a
      // runtime that never heard of the field still gets the first box alone.
      var repoLabel = document.createElement('label');
      repoLabel.className = 'approval-remember';
      var repoBox = document.createElement('input');
      repoBox.type = 'checkbox';
      repoBox.className = 'remember-repo-check';
      repoBox.setAttribute('data-approval-id', approval.id || '');
      repoBox.checked = !!(expandedAttention.rememberRepo && expandedAttention.rememberRepo[approval.id || '']);
      (function(approvalId, box) {
        box.addEventListener('change', function() {
          if (!expandedAttention) return;
          expandedAttention.rememberRepo[approvalId] = !!box.checked;
        });
      })(approval.id || '', repoBox);
      repoLabel.appendChild(repoBox);
      repoLabel.appendChild(document.createTextNode(' ' + (__i18n.approvalRememberRepo || __i18n.approvalRemember)));

      var btns = document.createElement('div');
      btns.className = 'thread-attention-buttons';
      (function(approvalId, box, repoBox) {
        function answer(decision) {
          var remember = !!box.checked || !!repoBox.checked;
          var message = { type: 'approvalDecision', approvalId: approvalId, decision: decision, remember: remember };
          if (remember) message.rememberScope = repoBox.checked ? 'workspace' : 'thread';
          vscode.postMessage(message);
        }
        var allow = document.createElement('button');
        allow.className = 'thread-attention-btn allow';
        allow.type = 'button';
        allow.textContent = __i18n.allow;
        allow.addEventListener('click', function(e) { e.stopPropagation(); answer('allow'); });
        var deny = document.createElement('button');
        deny.className = 'thread-attention-btn deny';
        deny.type = 'button';
        deny.textContent = __i18n.deny;
        deny.addEventListener('click', function(e) { e.stopPropagation(); answer('deny'); });
        btns.appendChild(allow);
        btns.appendChild(deny);
      })(approval.id || '', rememberBox, repoBox);
      row.appendChild(rememberLabel);
      row.appendChild(repoLabel);
      row.appendChild(btns);
      panel.appendChild(row);
    }

    for (var u = 0; u < inputs.length; u++) {
      var pending = inputs[u];
      var questions = pending.request && Array.isArray(pending.request.questions) ? pending.request.questions : [];
      var inputRow = document.createElement('div');
      inputRow.className = 'thread-attention-input';
      inputRow.setAttribute('data-input-id', pending.id || '');
      // A request can carry several questions and its row only leaves once all
      // of them are answered, so the count and every pick have to stay on
      // screen: a pick a repaint forgets reads as a click that never landed.
      var pickMap = {};
      if (expandedAttention) {
        var inputKey = pending.id || '';
        if (!expandedAttention.inputPicks[inputKey]) expandedAttention.inputPicks[inputKey] = {};
        pickMap = expandedAttention.inputPicks[inputKey];
      }
      renderThreadAttentionQuestions(inputRow, pending.id || '', questions, pickMap);
      (function(inputId) {
        var cancel = document.createElement('button');
        cancel.className = 'thread-attention-btn cancel';
        cancel.type = 'button';
        cancel.textContent = __i18n.cancel;
        cancel.addEventListener('click', function(e) { e.stopPropagation(); vscode.postMessage({ type: 'userInputCancel', inputId: inputId }); });
        inputRow.appendChild(cancel);
      })(pending.id || '');
      panel.appendChild(inputRow);
    }

    item.appendChild(panel);
  }

  /** One request's questions, drawn inside the attention card.
   *
   *  Scoped per request rather than inlined in the loop above: the picks a
   *  click records live in this closure, so two requests waiting on the same
   *  card cannot read each other's map.
   *
   *  pickMap[questionId] holds { picks: [optionIdx], confirmed: bool }. A
   *  single-select question is confirmed by its own click; a multi-select one
   *  collects ticks until its confirm button sends the set — the same rule the
   *  conversation's own bar follows, because both answer one request. */
  function renderThreadAttentionQuestions(inputRow, inputId, questions, pickMap) {
    var entryFor = function(questionId) {
      return Object.prototype.hasOwnProperty.call(pickMap, questionId) ? pickMap[questionId] : null;
    };
    var entryPicks = function(entry) {
      return entry && Array.isArray(entry.picks) ? entry.picks : [];
    };
    // Several questions in one request read as one question with a pile of
    // buttons unless the bar says how many there are and numbers them.
    var multiQuestion = questions.length > 1;
    if (multiQuestion) {
      var summary = document.createElement('div');
      summary.className = 'thread-attention-qcount';
      summary.textContent = __i18n.userInputQuestionsCount.replace('{count}', String(questions.length));
      inputRow.appendChild(summary);
    }
    for (var q = 0; q < questions.length; q++) {
      var question = questions[q];
      var entry = entryFor(question.id);
      var isMultiSelect = !!question.multi_select;
      var qEl = document.createElement('div');
      qEl.className = 'thread-attention-question';
      if (entry && entry.confirmed) qEl.classList.add('is-answered');
      qEl.innerHTML = '<div class="thread-attention-text">' +
        (multiQuestion ? '<span class="thread-attention-qidx">' + (q + 1) + '</span>' : '') +
        '<strong>' + __wvEscapeHtml(question.header || '') + '</strong> ' + __wvEscapeHtml(question.question || '') + '</div>';
      var opts = document.createElement('div');
      opts.className = 'thread-attention-buttons';
      var confirmBtn = null;
      // Every option button of this question, so a toggle and its confirm can
      // repaint the row without a full re-render of the card.
      var buttons = [];
      for (var o = 0; o < (question.options || []).length; o++) {
        buttons.push(threadAttentionOption(
          question, o, question.options[o], inputId, pickMap, qEl, buttons, isMultiSelect,
          function() { return confirmBtn; },
        ));
      }
      for (var b = 0; b < buttons.length; b++) opts.appendChild(buttons[b]);
      if (isMultiSelect) {
        var multiRow = document.createElement('div');
        multiRow.className = 'thread-attention-multi-row';
        confirmBtn = document.createElement('button');
        confirmBtn.className = 'thread-attention-btn confirm';
        confirmBtn.type = 'button';
        confirmBtn.title = __i18n.userInputMultiSelectHint;
        confirmBtn.addEventListener('click', function(e) {
          e.stopPropagation();
          var state = pickMap[question.id];
          if (!state || state.confirmed || state.picks.length === 0) return;
          var sorted = state.picks.slice().sort(function(a, b) { return a - b; });
          var labels = [];
          for (var p = 0; p < sorted.length; p++) {
            var option = (question.options || [])[sorted[p]];
            if (option) labels.push(option.label);
          }
          state.confirmed = true;
          qEl.classList.add('is-answered');
          paintThreadAttentionQuestion(buttons, state, isMultiSelect, confirmBtn);
          vscode.postMessage({ type: 'userInputConfirm', inputId: inputId, questionId: question.id, labels: labels });
        });
        multiRow.appendChild(confirmBtn);
        opts.appendChild(multiRow);
      }
      paintThreadAttentionQuestion(buttons, entry, isMultiSelect, confirmBtn);
      qEl.appendChild(opts);
      inputRow.appendChild(qEl);
    }
  }

  /** One option of one question: its button, its state and its click.
   *
   *  buttons is the question's list so far, which is also how the paint
   *  finds this button's index: option index and list position are the same
   *  thing here, and confirmBtnOf is read at click time because the confirm
   *  button is built after the options. */
  function threadAttentionOption(question, optIdx, optLabel, inputId, pickMap, qEl, buttons, isMulti, confirmBtnOf) {
    var btn = document.createElement('button');
    btn.className = 'thread-attention-btn';
    btn.type = 'button';
    btn.textContent = optLabel.label;
    btn.title = optLabel.description || '';
    btn.setAttribute('data-option-label', optLabel.label);
    btn.addEventListener('click', function(e) {
      e.stopPropagation();
      var state = pickMap[question.id];
      if (!state) {
        state = { picks: [], confirmed: false };
        pickMap[question.id] = state;
      }
      // A confirmed multi-select question is closed: its set was already sent,
      // and another tick would contradict it. A single-select one stays open —
      // its answer is one label, and re-picking replaces it (the host replaces
      // that question's answer rather than appending a second one).
      if (state.confirmed && isMulti) return;
      // Same option again on a single-select question: already answered this
      // way, and a second identical answer is a duplicate reply.
      if (!isMulti && state.confirmed && state.picks.length === 1 && state.picks[0] === optIdx) return;
      if (isMulti) {
        // Tick or untick: nothing is sent until the confirm button.
        var at = state.picks.indexOf(optIdx);
        if (at >= 0) state.picks.splice(at, 1);
        else state.picks.push(optIdx);
      } else {
        state.picks = [optIdx];
        state.confirmed = true;
        qEl.classList.add('is-answered');
        vscode.postMessage({ type: 'userInputSelect', inputId: inputId, questionId: question.id, optionIdx: optIdx, optionLabel: optLabel.label });
      }
      paintThreadAttentionQuestion(buttons, state, isMulti, confirmBtnOf());
    });
    return btn;
  }

  /** Repaint one question's buttons and its confirm label from its state.
   *
   *  A single-select question is answered by its click, so its other options
   *  dim; a multi-select one shows exactly the ticks it holds. */
  function paintThreadAttentionQuestion(buttons, state, isMulti, confirmBtn) {
    var picks = state && Array.isArray(state.picks) ? state.picks : [];
    var confirmed = !!(state && state.confirmed);
    for (var b = 0; b < buttons.length; b++) {
      var btn = buttons[b];
      var chosen = picks.indexOf(b) >= 0;
      var label = btn.getAttribute('data-option-label') || '';
      btn.classList.toggle('is-selected', chosen);
      btn.classList.toggle('is-dimmed', confirmed && !chosen);
      btn.textContent = (chosen ? '\u2713 ' : '') + label;
    }
    if (confirmBtn) {
      confirmBtn.disabled = confirmed || picks.length === 0;
      confirmBtn.textContent = confirmed
        ? __i18n.userInputConfirmed.replace('{count}', String(picks.length))
        : __i18n.userInputConfirmSelect.replace('{count}', String(picks.length));
    }
  }

  /** Remove one inline attention row, plus any panel it leaves empty. */
  function removeThreadAttentionRow(rowSelector) {
    var container = document.getElementById('tab-threads-list');
    if (!container) return;
    var row = container.querySelector(rowSelector);
    if (row) row.remove();
    var panels = container.querySelectorAll('.thread-attention');
    for (var i = 0; i < panels.length; i++) {
      if (!panels[i].querySelector('.thread-attention-approval, .thread-attention-input')) {
        panels[i].remove();
      }
    }
  }

  function removeThreadAttentionApproval(approvalId) {
    if (!approvalId) return;
    dropThreadAttentionEntry('approvals', approvalId);
    removeThreadAttentionRow('.thread-attention-approval[data-approval-id="' + approvalId + '"]');
  }

  function removeThreadAttentionInput(inputId) {
    if (!inputId) return;
    dropThreadAttentionEntry('inputs', inputId);
    removeThreadAttentionRow('.thread-attention-input[data-input-id="' + inputId + '"]');
  }

  /** Retire an answered row from the expanded payload too. Removing the row
   *  empties the card either way, but the rail is rebuilt on the next thread
   *  list, and a payload still holding a request that has been answered would
   *  put its buttons back on the card. */
  function dropThreadAttentionEntry(list, id) {
    if (!expandedAttention) return;
    expandedAttention[list] = expandedAttention[list].filter(function(entry) {
      return String((entry && entry.id) || '') !== String(id);
    });
    // The answered request's picks go with it, so nothing stale can be read
    // back if its id ever reaches the card again.
    if (list === 'inputs') delete expandedAttention.inputPicks[String(id)];
    if (expandedAttention.approvals.length === 0 && expandedAttention.inputs.length === 0) {
      forgetThreadAttention();
    }
  }

  // ── Switch Sidebar Tab ──
  // Sessions / Threads / Activity are peers and always visible; there is no
  // setting that hides one of them.
  function switchSidebarTab(tab) {
    sidebarTab = tab;
    var section = document.getElementById('sidebar-threads');
    var tabs = ['sessions', 'threads', 'activity'];
    for (var i = 0; i < tabs.length; i++) {
      var btn = document.getElementById('tab-' + tabs[i] + '-btn');
      if (btn) btn.classList.toggle('active', tabs[i] === tab);
    }
    if (section) section.setAttribute('data-active-tab', tab);
  }

  function closeTaskCreateDialog() {
    var overlay = document.getElementById('task-create-overlay');
    if (overlay) {
      overlay.style.display = 'none';
      overlay.innerHTML = '';
      overlay.onclick = null;
    }
  }

  function submitTaskDraftAndClose() {
    var trimmed = String(taskDraftPrompt || '').trim();
    if (!trimmed) return;
    vscode.postMessage({ type: 'createTask', prompt: trimmed });
    taskDraftPrompt = '';
    closeTaskCreateDialog();
  }

  function openTaskCreateDialog() {
    var overlay = document.getElementById('task-create-overlay');
    if (!overlay) return;
    var html = '<div class="task-create-panel">';
    html += '<div class="task-create-header">';
    html += '<h3>' + __wvEscapeHtml(__i18n.taskCreateTitle || __i18n.taskCreate || 'Create Task') + '</h3>';
    html += '<button class="close-btn task-create-close" type="button">\\u2715</button>';
    html += '</div>';
    html += '<div class="task-create-body">';
    html += '<textarea class="task-create-textarea" id="task-create-textarea" placeholder="' + __wvEscapeHtml(__i18n.taskCreatePlaceholder || 'Describe the background task...') + '">' + __wvEscapeHtml(taskDraftPrompt) + '</textarea>';
    html += '</div>';
    html += '<div class="task-create-footer">';
    html += '<button class="detail-action-btn task-create-cancel" type="button">' + __wvEscapeHtml(__i18n.cancel || 'Cancel') + '</button>';
    html += '<button class="detail-action-btn task-create-submit" type="button">' + __wvEscapeHtml(__i18n.taskCreateSubmit || 'Create') + '</button>';
    html += '</div></div>';
    overlay.innerHTML = html;
    overlay.style.display = 'flex';
    // Text typed into this form must survive a press that slips off the panel:
    // the release alone would otherwise read as a click on the backdrop.
    var backdropClicked = __wvBackdropClickGuard(overlay);
    overlay.onclick = function(e) {
      var target = e.target;
      if (backdropClicked(e) ||
          (target.closest && (target.closest('.task-create-close') || target.closest('.task-create-cancel')))) {
        closeTaskCreateDialog();
        return;
      }
      if (target.closest && target.closest('.task-create-submit')) {
        var submitInput = document.getElementById('task-create-textarea');
        if (submitInput && typeof submitInput.value === 'string') {
          taskDraftPrompt = submitInput.value;
        }
        submitTaskDraftAndClose();
      }
    };
    var input = document.getElementById('task-create-textarea');
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      input.addEventListener('input', function() {
        taskDraftPrompt = input.value;
      });
      input.addEventListener('keydown', function(e) {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          submitTaskDraftAndClose();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closeTaskCreateDialog();
        }
      });
    }
  }

  // ── Render Tasks ──
  function renderTasks(tasks) {
    var container = document.getElementById('tab-tasks');
    if (!container) return;
    container.innerHTML = '';
    var controls = document.createElement('div');
    controls.className = 'task-toolbar';
    var createBtn = document.createElement('button');
    createBtn.className = 'task-icon-btn primary';
    createBtn.type = 'button';
    createBtn.title = __i18n.taskCreate || 'New Task';
    createBtn.setAttribute('aria-label', __i18n.taskCreate || 'New Task');
    createBtn.textContent = '+';
    createBtn.onclick = function() {
      openTaskCreateDialog();
    };
    var refreshBtn = document.createElement('button');
    refreshBtn.className = 'task-icon-btn';
    refreshBtn.type = 'button';
    refreshBtn.title = __i18n.taskRefresh || 'Refresh';
    refreshBtn.setAttribute('aria-label', __i18n.taskRefresh || 'Refresh');
    refreshBtn.textContent = '\\u21BB';
    refreshBtn.onclick = function() {
      vscode.postMessage({ type: 'refreshTaskList' });
    };
    controls.appendChild(createBtn);
    controls.appendChild(refreshBtn);
    container.appendChild(controls);
    if (!tasks || tasks.length === 0) {
      var el = document.createElement('div');
      el.className = 'work-empty';
      el.innerHTML = '<div class="work-empty-icon">\\u2699</div><div class="work-empty-text">' + __wvEscapeHtml(__i18n.noTasks) + '</div>';
      container.appendChild(el);
      return;
    }
    for (var i = 0; i < tasks.length; i++) {
      var t = tasks[i];
      var card = document.createElement('div');
      card.className = 'task-card';
      var statusIcon = taskStatusIcon(t.status);
      var statusClass = taskStatusClass(t.status);
      var title = (t.prompt_summary || t.id).slice(0, 30);
      var pendingApprovalCount = Array.isArray(t.pending_approvals) ? t.pending_approvals.length : 0;
      var pendingInputCount = Array.isArray(t.pending_user_inputs) ? t.pending_user_inputs.length : 0;
      var attentionCount = pendingApprovalCount + pendingInputCount;
      var attentionTitle = __i18n.taskNeedsAttention || 'Needs attention';
      if (pendingApprovalCount > 0 || pendingInputCount > 0) {
        var parts = [];
        if (pendingApprovalCount > 0) parts.push(pendingApprovalCount + ' ' + (__i18n.taskPendingApprovals || 'Pending Approvals'));
        if (pendingInputCount > 0) parts.push(pendingInputCount + ' ' + (__i18n.taskPendingInputs || 'Pending Inputs'));
        attentionTitle += ': ' + parts.join(' · ');
      }
      var attentionBadge = attentionCount > 0
        ? '<span class="task-attention-badge" title="' + __wvEscapeHtml(attentionTitle) + '">' + attentionCount + '</span>'
        : '';
      var attentionMeta = attentionCount > 0
        ? ' <span class="task-attention-meta" title="' + __wvEscapeHtml(attentionTitle) + '">\\u26A0 ' + __wvEscapeHtml(__i18n.taskAttention || 'Attention') + '</span>'
        : '';
      card.innerHTML =
        '<div class="task-header">' +
          '<span class="task-status-icon ' + statusClass + '">' + statusIcon + '</span>' +
          '<span class="task-title">' + __wvEscapeHtml(title) + '</span>' +
          attentionBadge +
        '</div>' +
        '<div class="task-meta">' + __wvEscapeHtml(t.status) + ' \\u00B7 ' + __wvEscapeHtml(t.model || '') + attentionMeta + '</div>';
      (function(taskId, taskStatus, hasResult) {
        card.addEventListener('click', function(e) {
          if (e.target.tagName === 'BUTTON') return;
          vscode.postMessage({ type: 'showTaskDetail', taskId: taskId });
        });
        var actions = document.createElement('div');
        actions.className = 'task-actions';
        var detailsBtn = document.createElement('button');
        detailsBtn.type = 'button';
        detailsBtn.className = 'task-action-btn';
        detailsBtn.title = __i18n.taskDetails || 'Details';
        detailsBtn.setAttribute('aria-label', __i18n.taskDetails || 'Details');
        detailsBtn.textContent = '\\u2139';
        detailsBtn.onclick = function() {
          vscode.postMessage({ type: 'showTaskDetail', taskId: taskId });
        };
        actions.appendChild(detailsBtn);
        if (hasResult) {
          var resultBtn = document.createElement('button');
          resultBtn.type = 'button';
          resultBtn.className = 'task-action-btn';
          resultBtn.title = __i18n.agentResult || 'Result';
          resultBtn.setAttribute('aria-label', __i18n.agentResult || 'Result');
          resultBtn.textContent = '\\u25A4';
          resultBtn.onclick = function() {
            vscode.postMessage({ type: 'showTaskDetail', taskId: taskId });
          };
          actions.appendChild(resultBtn);
        }
        if (taskIsCancelable(taskStatus)) {
          var cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'task-action-btn danger';
          cancelBtn.title = __i18n.cancel;
          cancelBtn.setAttribute('aria-label', __i18n.cancel);
          cancelBtn.textContent = '\\u25A0';
          cancelBtn.onclick = function() {
            vscode.postMessage({ type: 'cancelTask', taskId: taskId });
          };
          actions.appendChild(cancelBtn);
        }
        card.appendChild(actions);
      })(t.id, t.status, !!(t.result_detail_path || t.result_summary));
      container.appendChild(card);
    }
  }

  // ── Render Skills ──
  // The inventory panel. It groups the engine's rows by scope — project (the
  // skill's SKILL.md sits inside the workspace), global (anywhere else), and
  // the engine's own bundled set, which is kept apart so "Global" means what
  // the user installed globally — and filters them by a live search over name
  // and description. A capability that is off dims its control with the reason
  // rather than hiding it, so the panel still says what the engine can do.
  var skillInventory = { skills: [], directory: '', warnings: [] };
  // The panel's filter, kept across re-renders: a toggle refreshes the list
  // from the engine, and the search the user typed has to survive that.
  var skillSearchQuery = '';

  /** Case-insensitive name/description match. The panel shows the name and the
   *  description, so those are the two fields a reader can search by; a row is
   *  never matched on a string it does not display. */
  function skillMatchesQuery(skill, query) {
    if (!query) return true;
    var q = query.toLowerCase();
    return (skill.name || '').toLowerCase().indexOf(q) !== -1 ||
      (skill.description || '').toLowerCase().indexOf(q) !== -1;
  }

  function skillCapabilities() {
    return window.__wvApiCapabilities || {};
  }

  function skillActionButton(label, glyph, enabled, disabledReason, handler) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'task-action-btn';
    btn.textContent = glyph;
    btn.title = enabled ? label : disabledReason;
    btn.setAttribute('aria-label', label);
    if (!enabled) {
      btn.classList.add('is-unavailable');
      btn.setAttribute('aria-disabled', 'true');
    }
    btn.onclick = function(e) {
      e.stopPropagation();
      if (!enabled) return;
      handler();
    };
    return btn;
  }

  function skillRow(skill) {
    var card = document.createElement('div');
    card.className = 'task-card skill-card';
    var caps = skillCapabilities();
    var invocation = skill.invocation || '';
    var userInvocable = !invocation || invocation === 'model+user' || invocation === 'explicit-only';

    var header = document.createElement('div');
    header.className = 'task-header';
    var toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'skill-toggle' + (skill.enabled ? ' on' : '');
    toggle.textContent = skill.enabled ? '\u2713' : '\u25CB';
    toggle.title = skill.enabled ? __i18n.skillsDisable : __i18n.skillsEnable;
    toggle.setAttribute('aria-label', toggle.title);
    (function(name, enabled) {
      toggle.onclick = function(e) {
        e.stopPropagation();
        vscode.postMessage({ type: 'toggleSkill', name: name, enabled: !enabled });
      };
    })(skill.name, skill.enabled);
    header.appendChild(toggle);
    var title = document.createElement('span');
    title.className = 'task-title';
    title.textContent = '/' + skill.name;
    title.title = skill.path || skill.name;
    header.appendChild(title);
    if (invocation && invocation !== 'model+user') {
      var badge = document.createElement('span');
      badge.className = 'skill-badge';
      badge.textContent = invocation;
      badge.title = invocation;
      header.appendChild(badge);
    }
    if (skill.source && skill.source !== 'native') {
      var sourceBadge = document.createElement('span');
      sourceBadge.className = 'skill-badge';
      sourceBadge.textContent = 'plugin';
      sourceBadge.title = skill.source;
      header.appendChild(sourceBadge);
    }
    card.appendChild(header);

    var meta = document.createElement('div');
    meta.className = 'task-meta';
    meta.textContent = skill.description || '';
    card.appendChild(meta);

    var actions = document.createElement('div');
    actions.className = 'task-actions';
    // Activate: client-side composition, so it needs the detail route.
    actions.appendChild(skillActionButton(
      __i18n.skillsActivate, '\u25B8',
      !!caps.skillDetail && userInvocable,
      !caps.skillDetail ? __i18n.skillsNoActivation : (invocation || 'disabled'),
      function() { vscode.postMessage({ type: 'activateSkill', name: skill.name }); }
    ));
    actions.appendChild(skillActionButton(
      __i18n.skillsAudit, '\u2139', !!caps.skillLifecycle, __i18n.skillsNoLifecycle,
      function() { vscode.postMessage({ type: 'auditSkill', name: skill.name }); }
    ));
    if (!skill.is_bundled) {
      actions.appendChild(skillActionButton(
        __i18n.skillsUpdate, '\u21BB', !!caps.skillLifecycle, __i18n.skillsNoLifecycle,
        function() { vscode.postMessage({ type: 'updateSkill', name: skill.name }); }
      ));
      actions.appendChild(skillActionButton(
        __i18n.skillsTrust, '\u2714', !!caps.skillLifecycle, __i18n.skillsNoLifecycle,
        function() { vscode.postMessage({ type: 'trustSkill', name: skill.name }); }
      ));
      actions.appendChild(skillActionButton(
        __i18n.skillsUninstall, '\u2715', !!caps.skillLifecycle, __i18n.skillsNoLifecycle,
        function() { vscode.postMessage({ type: 'uninstallSkill', name: skill.name }); }
      ));
    }
    card.appendChild(actions);
    return card;
  }

  function renderSkills(inventory) {
    var container = document.getElementById('tab-skills');
    if (!container) return;
    if (inventory) {
      skillInventory = {
        skills: inventory.skills || [],
        directory: inventory.directory || '',
        warnings: inventory.warnings || [],
      };
    }
    var skills = skillInventory.skills;
    var caps = skillCapabilities();
    container.innerHTML = '';

    // The form's two fields exist before the toolbar so its add button can
    // reach them: the button is in the toolbar, where the MCP panel keeps its
    // own add action, and the row below holds only what a skill install needs
    // — a source and where to put it.
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'skill-install-input';
    input.placeholder = __i18n.skillsInstallPlaceholder;
    input.setAttribute('aria-label', __i18n.skillsInstall);
    var select = document.createElement('select');
    select.className = 'skill-install-scope';
    select.setAttribute('aria-label', __i18n.skillsInstall);
    [['global', __i18n.skillsInstallGlobal], ['project', __i18n.skillsInstallProject]].forEach(function(opt) {
      var o = document.createElement('option');
      o.value = opt[0];
      o.textContent = opt[1];
      select.appendChild(o);
    });

    var controls = document.createElement('div');
    controls.className = 'task-toolbar';
    // Same pair, same order, same colours as the MCP panel's toolbar: the add
    // action is the accent-filled icon button, the refresh is quiet. An engine
    // without the lifecycle routes greys the add exactly as MCP does when it
    // has no management routes.
    var installBtn = document.createElement('button');
    installBtn.type = 'button';
    installBtn.className = 'task-icon-btn primary';
    installBtn.title = __i18n.skillsInstall;
    installBtn.setAttribute('aria-label', __i18n.skillsInstall);
    installBtn.textContent = '+';
    installBtn.disabled = !caps.skillLifecycle;
    installBtn.onclick = function() {
      var source = input.value.trim();
      if (!source) {
        // Nothing to install yet is not an error; put the caret where the
        // source goes.
        input.focus();
        return;
      }
      vscode.postMessage({ type: 'installSkill', source: source, scope: select.value });
      input.value = '';
    };
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') { e.preventDefault(); installBtn.click(); }
    });
    var refreshBtn = document.createElement('button');
    refreshBtn.className = 'task-icon-btn';
    refreshBtn.type = 'button';
    refreshBtn.title = __i18n.skillsRefresh;
    refreshBtn.setAttribute('aria-label', __i18n.skillsRefresh);
    refreshBtn.textContent = '\u21BB';
    refreshBtn.onclick = function() { vscode.postMessage({ type: 'refreshSkillList' }); };
    controls.appendChild(installBtn);
    controls.appendChild(refreshBtn);
    container.appendChild(controls);

    if (caps.skillLifecycle) {
      var installRow = document.createElement('div');
      installRow.className = 'skill-install-row';
      installRow.appendChild(input);
      installRow.appendChild(select);
      container.appendChild(installRow);
    } else {
      var note = document.createElement('div');
      note.className = 'skill-capability-note';
      note.textContent = __i18n.skillsNoLifecycle;
      container.appendChild(note);
    }

    if (skills.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'work-empty';
      empty.innerHTML = '<div class="work-empty-icon">\uD83E\uDDE9</div><div class="work-empty-text">' + __wvEscapeHtml(__i18n.skillsEmpty) + '</div>';
      container.appendChild(empty);
      return;
    }

    // Search box, then the rows. The input sits outside the row container so
    // filtering repaints the rows alone — rebuilding the input on every
    // keystroke would drop focus and the caret mid-word.
    var searchRow = document.createElement('div');
    searchRow.className = 'skill-search-row';
    var searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'skill-search-input';
    searchInput.placeholder = __i18n.skillsSearchPlaceholder;
    searchInput.setAttribute('aria-label', __i18n.skillsSearchPlaceholder);
    searchInput.value = skillSearchQuery;
    searchRow.appendChild(searchInput);
    container.appendChild(searchRow);

    var rows = document.createElement('div');
    rows.className = 'skill-rows';
    container.appendChild(rows);

    function paintSkillRows() {
      rows.innerHTML = '';
      var visible = skillInventory.skills.filter(function(s) {
        return skillMatchesQuery(s, skillSearchQuery);
      });
      if (visible.length === 0) {
        var none = document.createElement('div');
        none.className = 'work-empty';
        none.innerHTML = '<div class="work-empty-icon">\uD83D\uDD0D</div><div class="work-empty-text">' + __wvEscapeHtml(__i18n.skillsNoMatch) + '</div>';
        rows.appendChild(none);
        return;
      }
      // Built-in is checked first: the engine marks its own bundle, and a
      // bundled copy that happens to live in the global dir must not be
      // reported as something the user installed globally.
      var projectSkills = [];
      var globalSkills = [];
      var bundledSkills = [];
      visible.forEach(function(s) {
        if (s.is_bundled) bundledSkills.push(s);
        else if (s.scope === 'project') projectSkills.push(s);
        else globalSkills.push(s);
      });
      function group(key, title, groupRows) {
        if (groupRows.length === 0) return;
        // The count is the match count, so a folded group still says how many
        // rows it is holding — a reader who searched and sees a folded
        // heading never has to guess whether the typing worked.
        var folded = isSkillGroupCollapsed(key);
        var head = document.createElement('button');
        head.type = 'button';
        head.className = 'skill-group-title' + (folded ? ' collapsed' : '');
        head.setAttribute('data-skill-group', key);
        head.setAttribute('aria-expanded', folded ? 'false' : 'true');
        var arrow = document.createElement('span');
        arrow.className = 'skill-group-arrow';
        arrow.textContent = '\u25BE';
        var label = document.createElement('span');
        label.className = 'skill-group-label';
        label.textContent = title + ' (' + groupRows.length + ')';
        head.appendChild(arrow);
        head.appendChild(label);
        head.onclick = function() { toggleSkillGroup(key); };
        rows.appendChild(head);
        var body = document.createElement('div');
        body.className = 'skill-group-body' + (folded ? ' collapsed' : '');
        body.setAttribute('data-skill-group-body', key);
        groupRows.forEach(function(s) { body.appendChild(skillRow(s)); });
        rows.appendChild(body);
      }
      group('project', __i18n.skillsProject || 'Project', projectSkills);
      group('global', __i18n.skillsGlobal || 'Global', globalSkills);
      group('builtin', __i18n.skillsBuiltIn || 'Built-in', bundledSkills);
    }

    // Folding repaints the rows, which replaces the heading the reader just
    // used; focus is put back on the new one so a keyboard reader is not
    // dropped to the top of the panel by their own click.
    function toggleSkillGroup(key) {
      setSkillGroupCollapsed(key, !isSkillGroupCollapsed(key));
      paintSkillRows();
      var restored = rows.querySelector('[data-skill-group="' + key + '"]');
      if (restored && restored.focus) restored.focus();
    }

    searchInput.addEventListener('input', function() {
      skillSearchQuery = searchInput.value;
      paintSkillRows();
    });

    paintSkillRows();

    if (skillInventory.warnings && skillInventory.warnings.length > 0) {
      var warn = document.createElement('div');
      warn.className = 'skill-capability-note';
      warn.textContent = skillInventory.warnings.join('\\n');
      container.appendChild(warn);
    }
    if (!caps.skillDetail) {
      var actNote = document.createElement('div');
      actNote.className = 'skill-capability-note';
      actNote.textContent = __i18n.skillsNoActivation;
      container.appendChild(actNote);
    }
  }

  // ── Render Memory ──
  // The engine's native memory store, read through the Context Lens. Every row
  // is one entry; the buttons are exactly the review controls the engine says
  // this caller holds (canReview / canForget), which is why they are not
  // guessed from who is asking. Nothing is decided here: a click posts the
  // action together with the revision the row displayed, and the host re-reads
  // the store, so what stays on screen is the engine's answer rather than this
  // panel's assumption.
  var memoryState = { entries: [], canReview: false, canForget: false, truncated: false, problem: null };
  // The reader's filter, kept across refreshes: an approve round-trips through
  // the engine and repaints the panel, and the filter typed before that has to
  // survive it. Not persisted — this is the visit's view, not a long-term
  // choice like a section fold.
  var memorySearchQuery = '';
  var memoryStatusFilter = 'all';
  // The note box's height is the reader's, not the panel's: it is dragged with
  // the native resize grip and remembered the way the sidebar's own width is,
  // because a re-render (every refresh, every action, every finished turn)
  // rebuilds the form and would otherwise snap it back to one line.
  var MEMORY_NOTE_HEIGHT_STORAGE_KEY = 'codewhale:memoryNoteHeight';
  /** The note being typed. Module-level for the same reason as the search box:
   *  a refresh repaints the panel, and the sentence being written is not
   *  something a background refresh should eat. Not persisted — unlike the
   *  height, an unsent draft is the visit's, not a layout choice. */
  var memoryNoteDraft = '';

  function storedMemoryNoteHeight() {
    var storage = webviewLocalStorage();
    if (!storage) return 0;
    var raw;
    try { raw = storage.getItem(MEMORY_NOTE_HEIGHT_STORAGE_KEY); } catch (e) { return 0; }
    var px = parseInt(raw, 10);
    // Only a height this panel could have written: a positive, finite number.
    return isFinite(px) && px > 0 ? px : 0;
  }

  function saveMemoryNoteHeight(px) {
    var storage = webviewLocalStorage();
    if (!storage || !isFinite(px) || px <= 0) return;
    try { storage.setItem(MEMORY_NOTE_HEIGHT_STORAGE_KEY, String(Math.round(px))); } catch (e) { /* a full store is not worth failing the drag */ }
  }

  /** The order rows are drawn in: what needs a decision first, then what is in
   *  use, then what is history. A panel sorted by id would bury a candidate
   *  under rows the reader has already reviewed. */
  var MEMORY_STATUS_ORDER = ['candidate', 'active', 'stale', 'superseded', 'rejected'];

  function memoryStatusLabel(status) {
    var labels = {
      candidate: __i18n.memoryStatusCandidate,
      active: __i18n.memoryStatusActive,
      stale: __i18n.memoryStatusStale,
      superseded: __i18n.memoryStatusSuperseded,
      rejected: __i18n.memoryStatusRejected,
    };
    return labels[status] || status || '';
  }

  function memoryScopeLabel(scope) {
    if (scope === 'session') return __i18n.memoryScopeSession;
    if (scope === 'workspace') return __i18n.memoryScopeWorkspace;
    return __i18n.memoryScopeGlobal;
  }

  function memoryMatchesQuery(entry, query) {
    if (!query) return true;
    var q = query.toLowerCase();
    return (entry.title || '').toLowerCase().indexOf(q) !== -1 ||
      (entry.body || '').toLowerCase().indexOf(q) !== -1;
  }

  function memoryStatusRank(status) {
    var rank = MEMORY_STATUS_ORDER.indexOf(status);
    return rank === -1 ? MEMORY_STATUS_ORDER.length : rank;
  }

  /** One entry. The title is what the reader recognizes; the body is shown only
   *  when it says more than the title, so a note captured without one does not
   *  print the same sentence twice. */
  function memoryRow(entry) {
    var card = document.createElement('div');
    card.className = 'task-card memory-card';

    var header = document.createElement('div');
    header.className = 'task-header';
    var status = document.createElement('span');
    status.className = 'memory-status-badge is-' + (entry.status || 'unknown');
    status.textContent = memoryStatusLabel(entry.status);
    status.title = memoryStatusLabel(entry.status);
    header.appendChild(status);
    var title = document.createElement('span');
    title.className = 'task-title';
    title.textContent = entry.title || entry.shortId;
    // The short id is what /memory approve|reject|forget take, so hovering a
    // row says which entry it is in the vocabulary of the command line too.
    title.title = entry.shortId ? entry.shortId + ' — ' + (entry.title || '') : (entry.title || '');
    header.appendChild(title);
    var scope = document.createElement('span');
    scope.className = 'skill-badge';
    scope.textContent = memoryScopeLabel(entry.scope);
    scope.title = memoryScopeLabel(entry.scope);
    header.appendChild(scope);
    card.appendChild(header);

    if (entry.body && entry.body !== entry.title) {
      var body = document.createElement('div');
      body.className = 'task-meta memory-body';
      body.textContent = entry.body;
      card.appendChild(body);
    }

    var meta = document.createElement('div');
    meta.className = 'task-meta memory-meta';
    if (entry.freshness) {
      var fresh = document.createElement('span');
      fresh.className = 'memory-freshness';
      fresh.textContent = __i18n.memoryFreshnessLabel.replace('{value}', entry.freshness);
      meta.appendChild(fresh);
    }
    if (entry.inContext) {
      var ctx = document.createElement('span');
      ctx.className = 'memory-context-flag';
      ctx.textContent = __i18n.memoryInContext;
      meta.appendChild(ctx);
    }
    if (entry.pinned) {
      var pin = document.createElement('span');
      pin.className = 'memory-flag';
      pin.textContent = '\u2691';
      pin.title = __i18n.memoryPinnedBadge;
      meta.appendChild(pin);
    }
    if (entry.suppressed) {
      var excluded = document.createElement('span');
      excluded.className = 'memory-flag is-excluded';
      excluded.textContent = __i18n.memorySuppressedBadge;
      excluded.title = __i18n.memorySuppressedBadge;
      meta.appendChild(excluded);
    }
    card.appendChild(meta);

    var actions = document.createElement('div');
    actions.className = 'task-actions';
    // Monochrome glyphs, like every other row action in the sidebar (MCP's
    // ↻ ✓ ✕, Skills' ▸ ℹ ↻ ✔ ✕). An emoji pin or basket draws in its own
    // colours and reads as a different kind of control than the ones beside it.
    // The controls are exactly the capabilities the engine reported for this
    // caller: a dead button whose tooltip cannot say why would be worse than
    // its absence. Approve and reject additionally apply only to a candidate —
    // the engine refuses them on anything else, so they are not drawn where
    // they would fail.
    if (memoryState.canReview) {
      if (entry.status === 'candidate') {
        actions.appendChild(skillActionButton(
          __i18n.memoryApprove, '\u2713', true, __i18n.memoryApprove, function() {
            vscode.postMessage({ type: 'memoryLensAction', action: 'approve', id: entry.id, revision: entry.revision });
          }
        ));
        actions.appendChild(skillActionButton(
          __i18n.memoryReject, '\u2715', true, __i18n.memoryReject, function() {
            vscode.postMessage({ type: 'memoryLensAction', action: 'reject', id: entry.id, revision: entry.revision });
          }
        ));
      }
      // Pin and exclude are preferences: one engine command carries both
      // flags, so the panel sends the pair it wants rather than a delta the
      // engine would have to infer. They carry the *preference* row's revision,
      // not the entry's: the engine compares it against the prefs it holds, and
      // an entry nobody has pinned yet has none (0) while the memory itself is
      // already at 2. Sending the memory revision here is refused every time.
      actions.appendChild(skillActionButton(
        entry.pinned ? __i18n.memoryUnpin : __i18n.memoryPin,
        '\u2691', true,
        entry.pinned ? __i18n.memoryUnpin : __i18n.memoryPin,
        function() {
          vscode.postMessage({
            type: 'memoryLensAction', action: 'preferences', id: entry.id,
            revision: entry.preferencesRevision,
            pinned: !entry.pinned, suppressed: !!entry.suppressed
          });
        }
      ));
      actions.appendChild(skillActionButton(
        entry.suppressed ? __i18n.memoryUnsuppress : __i18n.memorySuppress,
        '\u2298', true,
        entry.suppressed ? __i18n.memoryUnsuppress : __i18n.memorySuppress,
        function() {
          vscode.postMessage({
            type: 'memoryLensAction', action: 'preferences', id: entry.id,
            revision: entry.preferencesRevision,
            pinned: !!entry.pinned, suppressed: !entry.suppressed
          });
        }
      ));
    }
    if (memoryState.canForget) {
      actions.appendChild(skillActionButton(
        __i18n.memoryForget, '\u232B', true, __i18n.memoryForget, function() {
          vscode.postMessage({ type: 'memoryLensAction', action: 'forget', id: entry.id, revision: entry.revision });
        }
      ));
    }
    card.appendChild(actions);
    return card;
  }

  function renderMemory(next) {
    var container = document.getElementById('tab-memory');
    if (!container) return;
    if (next) {
      memoryState = {
        entries: next.entries || [],
        canReview: !!next.canReview,
        canForget: !!next.canForget,
        truncated: !!next.truncated,
        problem: next.problem || null,
      };
    }
    container.innerHTML = '';

    var problem = memoryState.problem;
    // No store to write to: the add button is present but disabled, the way the
    // MCP panel greys its own add when the engine has no management routes.
    var noStore = !!problem && (problem.kind === 'unsupported' || problem.kind === 'disabled');

    // The form's fields are created before the toolbar so the toolbar's add
    // button can reach them: the button lives in the toolbar, above the row it
    // commits.
    var addInput = document.createElement('textarea');
    addInput.className = 'memory-add-input';
    addInput.rows = 1;
    addInput.placeholder = __i18n.memoryRememberPlaceholder;
    addInput.setAttribute('aria-label', __i18n.memoryRemember);
    var addScope = document.createElement('select');
    addScope.className = 'skill-install-scope memory-add-scope';
    addScope.setAttribute('aria-label', __i18n.memoryRemember);
    [['global', __i18n.memoryScopeGlobal], ['workspace', __i18n.memoryScopeWorkspace]].forEach(function(opt) {
      var o = document.createElement('option');
      o.value = opt[0];
      o.textContent = opt[1];
      addScope.appendChild(o);
    });

    var controls = document.createElement('div');
    controls.className = 'task-toolbar';
    // The same pair the MCP panel's toolbar carries, in the same order and the
    // same colours: the add action wears the accent fill and everything else is
    // quiet. Its word is in the tooltip because the glyph is the panel-wide
    // "add", not a per-panel verb.
    var addBtn = document.createElement('button');
    addBtn.className = 'task-icon-btn primary';
    addBtn.type = 'button';
    addBtn.title = __i18n.memoryRemember;
    addBtn.setAttribute('aria-label', __i18n.memoryRemember);
    addBtn.textContent = '+';
    addBtn.disabled = noStore;
    addBtn.onclick = function() {
      var text = addInput.value.trim();
      if (!text) {
        // An empty box is not an error worth a message; put the caret where the
        // missing text goes.
        addInput.focus();
        return;
      }
      vscode.postMessage({ type: 'rememberMemory', text: text, scope: addScope.value });
      addInput.value = '';
      // The sent note is no longer a draft. The height stays: it is the
      // reader's layout choice, not a property of what was in the box.
      memoryNoteDraft = '';
    };
    var refreshBtn = document.createElement('button');
    refreshBtn.className = 'task-icon-btn';
    refreshBtn.type = 'button';
    refreshBtn.title = __i18n.memoryRefresh;
    refreshBtn.setAttribute('aria-label', __i18n.memoryRefresh);
    refreshBtn.textContent = '\u21BB';
    refreshBtn.onclick = function() { vscode.postMessage({ type: 'refreshMemoryPanel' }); };
    // The scope sits in the toolbar with the actions, at the row's start: one
    // line of controls, then the field. It is created above, before the
    // buttons, so it lands in that order. With no store to write to it is
    // greyed like the add button: a scope dropdown that governs nothing reads
    // as an option that was silently ignored.
    addScope.disabled = noStore;
    controls.appendChild(addScope);
    controls.appendChild(addBtn);
    controls.appendChild(refreshBtn);
    container.appendChild(controls);
    // No store at all, or one the engine has turned off: the reason, and
    // nothing that would fail on click. A refresh stays available because the
    // config may be fixed while the window is open.
    if (problem && (problem.kind === 'unsupported' || problem.kind === 'disabled')) {
      var note = document.createElement('div');
      note.className = 'skill-capability-note';
      note.textContent = problem.kind === 'unsupported' ? __i18n.memoryNoStore : problem.message;
      container.appendChild(note);
      return;
    }
    // A failed read over rows the panel already had: keep the rows and say
    // they are what was last read, rather than blanking the list.
    if (problem) {
      var warn = document.createElement('div');
      warn.className = 'skill-capability-note memory-problem';
      warn.textContent = problem.message;
      container.appendChild(warn);
    }

    // The note itself. The scope and the actions are in the toolbar above, so
    // what is left is the field, alone on its row and the full width of the
    // panel: a note is prose, and a field sharing a row with a select is about
    // twenty characters wide — narrow enough that every note is written blind to
    // its own start.
    //
    // Its height is the reader's to set: one line to begin with, dragged taller
    // with the textarea's own resize grip. It does not grow by itself. The two
    // cannot both own the height — a handler that writes it on every keystroke
    // would overwrite the height the reader just dragged — and the panel cannot
    // guess how long the note will be.
    var addRow = document.createElement('div');
    addRow.className = 'memory-add-row';

    // The draft survives a repaint. Everything from a refresh to a finished
    // background turn rebuilds this panel, and the sentence being written is
    // not something a refresh should eat.
    addInput.value = memoryNoteDraft;
    addInput.addEventListener('input', function() {
      memoryNoteDraft = addInput.value;
    });

    // Restore the height the reader left the box at. Written inline because it
    // is a pixel value the stylesheet cannot know; the CSS min-height still
    // holds the one-line floor when nothing was ever stored.
    var storedHeight = storedMemoryNoteHeight();
    if (storedHeight > 0) addInput.style.height = storedHeight + 'px';
    // A drag on the native grip fires no event of its own, and the pointer may
    // leave the box before the button comes up, so the height is read whenever
    // the box's own size changes.
    if (typeof ResizeObserver !== 'undefined') {
      var heightObserver = new ResizeObserver(function() {
        // A hidden panel measures every box at zero; that is not a height the
        // reader chose, and storing it would pin the field to nothing.
        if (addInput.offsetHeight > 0) saveMemoryNoteHeight(addInput.offsetHeight);
      });
      heightObserver.observe(addInput);
    }

    // Enter is a newline — a memory body is prose, and the engine stores it as
    // written. Cmd/Ctrl+Enter is the submit, the shortcut every other
    // multi-line box in the panel follows.
    addInput.addEventListener('keydown', function(e) {
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      addBtn.click();
    });

    addRow.appendChild(addInput);
    container.appendChild(addRow);

    if (memoryState.entries.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'work-empty';
      empty.innerHTML = '<div class="work-empty-icon">\uD83E\uDDE0</div><div class="work-empty-text">' + __wvEscapeHtml(__i18n.memoryEmpty) + '</div>';
      container.appendChild(empty);
      return;
    }

    var pending = memoryState.entries.filter(function(e) { return e.status === 'candidate'; }).length;
    var filterRow = document.createElement('div');
    filterRow.className = 'memory-filter-row';
    function filterChip(key, text) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'memory-filter-chip' + (memoryStatusFilter === key ? ' active' : '');
      btn.setAttribute('data-memory-filter', key);
      btn.setAttribute('aria-pressed', memoryStatusFilter === key ? 'true' : 'false');
      btn.textContent = text;
      btn.onclick = function() {
        memoryStatusFilter = key;
        // Only the chips and the rows are repainted: rebuilding the whole panel
        // would take the search box out from under the cursor.
        var chips = filterRow.querySelectorAll('.memory-filter-chip');
        for (var i = 0; i < chips.length; i++) {
          var on = chips[i].getAttribute('data-memory-filter') === key;
          chips[i].classList.toggle('active', on);
          chips[i].setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        paintMemoryRows();
      };
      return btn;
    }
    filterRow.appendChild(filterChip('all', __i18n.memoryFilterAll + ' (' + memoryState.entries.length + ')'));
    filterRow.appendChild(filterChip('pending', __i18n.memoryFilterPending + ' (' + pending + ')'));
    container.appendChild(filterRow);

    // The search box sits outside the row container so typing repaints only
    // the rows — a rebuilt input would drop focus and the caret mid-word.
    var searchRow = document.createElement('div');
    searchRow.className = 'skill-search-row';
    var searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'skill-search-input';
    searchInput.placeholder = __i18n.memorySearchPlaceholder;
    searchInput.setAttribute('aria-label', __i18n.memorySearchPlaceholder);
    searchInput.value = memorySearchQuery;
    searchRow.appendChild(searchInput);
    container.appendChild(searchRow);

    var rows = document.createElement('div');
    rows.className = 'memory-rows';
    container.appendChild(rows);

    function paintMemoryRows() {
      rows.innerHTML = '';
      var visible = memoryState.entries.filter(function(entry) {
        if (memoryStatusFilter === 'pending' && entry.status !== 'candidate') return false;
        return memoryMatchesQuery(entry, memorySearchQuery);
      });
      visible.sort(function(a, b) {
        var byStatus = memoryStatusRank(a.status) - memoryStatusRank(b.status);
        if (byStatus !== 0) return byStatus;
        if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });
      if (visible.length === 0) {
        var none = document.createElement('div');
        none.className = 'work-empty';
        none.innerHTML = '<div class="work-empty-icon">\uD83D\uDD0D</div><div class="work-empty-text">' + __wvEscapeHtml(__i18n.memoryNoMatch) + '</div>';
        rows.appendChild(none);
        return;
      }
      visible.forEach(function(entry) { rows.appendChild(memoryRow(entry)); });
    }

    searchInput.addEventListener('input', function() {
      memorySearchQuery = searchInput.value;
      paintMemoryRows();
    });

    paintMemoryRows();

    if (memoryState.truncated) {
      var cut = document.createElement('div');
      cut.className = 'skill-capability-note';
      cut.textContent = __i18n.memoryTruncated;
      container.appendChild(cut);
    }
  }

  // ── Render Memos ──
  // The whole workspace's parked prompts, grouped by the conversation they
  // wait in. The composer's strip shows the conversation on screen; this is
  // the one place that answers "what is parked, and where". A row opens its
  // conversation — running a memo stays a deliberate act there, never a side
  // effect of looking at the list.
  var memosState = { groups: [] };

  /** One scannable line for a memo: its first line, capped. */
  function memoPreviewLine(text) {
    var head = String(text || '').split(/\\r?\\n/)[0].trim();
    return head.length > 100 ? head.slice(0, 99) + '\u2026' : head;
  }

  function openMemoGroup(group) {
    if (!group) return;
    // A draft group is the bucket memos park into before any thread exists:
    // the conversation those memos are waiting for is a new chat.
    if (group.kind === 'draft') {
      announceConversationLoad();
      vscode.postMessage({ type: 'newThread' });
      return;
    }
    if (!group.id) return;
    announceConversationLoad();
    vscode.postMessage({ type: 'loadThread', threadId: group.id });
  }

  function renderMemos(next) {
    var container = document.getElementById('tab-memos');
    if (!container) return;
    if (next) memosState = { groups: Array.isArray(next.groups) ? next.groups : [] };
    container.innerHTML = '';

    // The refresh sits in a toolbar like every other panel's, so the reader
    // can re-read the disk after parking a memo in another window.
    var controls = document.createElement('div');
    controls.className = 'task-toolbar';
    var refreshBtn = document.createElement('button');
    refreshBtn.className = 'task-icon-btn';
    refreshBtn.type = 'button';
    refreshBtn.title = __i18n.memosRefresh;
    refreshBtn.setAttribute('aria-label', __i18n.memosRefresh);
    refreshBtn.textContent = '\u21BB';
    refreshBtn.onclick = function() {
      vscode.postMessage({ type: 'refreshMemosPanel' });
    };
    controls.appendChild(refreshBtn);
    container.appendChild(controls);

    if (memosState.groups.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'work-empty';
      var emptyIcon = document.createElement('div');
      emptyIcon.className = 'work-empty-icon';
      emptyIcon.textContent = '\uD83D\uDCCC';
      empty.appendChild(emptyIcon);
      var emptyText = document.createElement('div');
      emptyText.className = 'work-empty-text';
      emptyText.textContent = __i18n.memosEmpty;
      empty.appendChild(emptyText);
      container.appendChild(empty);
      return;
    }

    memosState.groups.forEach(function(group) {
      // One click target per conversation, not two. The header and its rows
      // would otherwise each be a button doing the same thing, and the second
      // one only asks the reader which of them is the real one. The group is
      // the button; the name and the memos are its content.
      var box = document.createElement('button');
      box.type = 'button';
      box.className = 'memo-group';
      box.title = __i18n.memosOpenThread;
      box.setAttribute('aria-label', String(group.title || group.id || '') + ' — ' + __i18n.memosOpenThread);
      box.onclick = function() { openMemoGroup(group); };

      var head = document.createElement('span');
      head.className = 'memo-group-title';
      var nameEl = document.createElement('span');
      nameEl.className = 'memo-group-name';
      nameEl.textContent = String(group.title || group.id || '');
      head.appendChild(nameEl);
      var countEl = document.createElement('span');
      countEl.className = 'memo-group-count';
      countEl.textContent = '\uD83D\uDCCE ' + Number(group.count || 0);
      head.appendChild(countEl);
      box.appendChild(head);

      (Array.isArray(group.items) ? group.items : []).forEach(function(item) {
        var row = document.createElement('span');
        row.className = 'memo-row';
        // The preview is one capped line; the tooltip carries the memo whole.
        row.title = String(item.text || '');
        var textEl = document.createElement('span');
        textEl.className = 'memo-row-text';
        textEl.textContent = memoPreviewLine(item.text);
        row.appendChild(textEl);
        if (Number(item.attachments) > 0) {
          var clipEl = document.createElement('span');
          clipEl.className = 'memo-row-meta';
          clipEl.textContent = '\uD83D\uDCCE ' + Number(item.attachments);
          row.appendChild(clipEl);
        }
        if (Number(item.ts) > 0) {
          var timeEl = document.createElement('span');
          timeEl.className = 'memo-row-meta';
          timeEl.textContent = __wvFormatRelativeTime(item.ts);
          row.appendChild(timeEl);
        }
        box.appendChild(row);
      });

      container.appendChild(box);
    });

    // The create dialog's picker is a live view of this snapshot, not a copy
    // taken when it opened: a memo parked while the form is open becomes
    // pickable without closing and reopening it.
    var automationOverlay = document.getElementById('automation-create-overlay');
    if (automationDraft && automationDraft.source === 'memos' && automationOverlay &&
        automationOverlay.style.display === 'flex') {
      paintAutomationCreateDialog(false);
    }
  }

  // ── Render Automations ──
  // The schedules that run on their own — the panel behind the terminal's
  // /automation command, created here instead of only by typing a prompt at the
  // agent. One row per schedule: its state, when it next runs, and the four
  // actions the Runtime API offers. The prompt of a new schedule can be
  // written in the form or taken from a parked memo, which is what turns
  // "remind me about this later" into "run this every morning".
  var automationsState = { automations: [], problem: null };

  var AUTOMATION_DAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

  function automationIsPaused(automation) {
    return !!automation && automation.status === 'paused';
  }

  /** Local wall-clock text for an engine timestamp; empty when unusable. */
  function automationTimeText(iso) {
    if (!iso) return '';
    var when = new Date(iso);
    if (isNaN(when.getTime())) return '';
    return when.toLocaleString();
  }

  function automationActionButton(label, glyph, className, handler) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'task-action-btn' + (className ? ' ' + className : '');
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.textContent = glyph;
    btn.onclick = function(e) {
      if (e && e.stopPropagation) e.stopPropagation();
      handler();
    };
    return btn;
  }

  function renderAutomations(next) {
    var container = document.getElementById('tab-automations');
    if (!container) return;
    if (next) {
      automationsState = {
        automations: Array.isArray(next.automations) ? next.automations : [],
        problem: next.problem || null,
      };
    }
    container.innerHTML = '';

    // The create button and the refresh sit in a toolbar like every other
    // panel's, so a schedule added from another window can be re-read here.
    var controls = document.createElement('div');
    controls.className = 'task-toolbar';
    var createBtn = document.createElement('button');
    createBtn.className = 'task-icon-btn primary';
    createBtn.type = 'button';
    createBtn.title = __i18n.automationsCreate;
    createBtn.setAttribute('aria-label', __i18n.automationsCreate);
    createBtn.textContent = '+';
    createBtn.onclick = function() { openAutomationCreateDialog(); };
    controls.appendChild(createBtn);
    var refreshBtn = document.createElement('button');
    refreshBtn.className = 'task-icon-btn';
    refreshBtn.type = 'button';
    refreshBtn.title = __i18n.automationsRefresh;
    refreshBtn.setAttribute('aria-label', __i18n.automationsRefresh);
    refreshBtn.textContent = '\u21BB';
    refreshBtn.onclick = function() {
      vscode.postMessage({ type: 'refreshAutomations' });
    };
    controls.appendChild(refreshBtn);
    container.appendChild(controls);

    // A failed read is not an empty schedule list: the rows kept below are
    // what an earlier read left, so the note sits above them. With no rows to
    // keep, the empty state below carries the same words once instead.
    if (automationsState.problem && automationsState.automations.length > 0) {
      var problem = document.createElement('div');
      problem.className = 'automation-problem';
      problem.textContent = String(automationsState.problem);
      container.appendChild(problem);
    }

    if (automationsState.automations.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'work-empty';
      var emptyIcon = document.createElement('div');
      emptyIcon.className = 'work-empty-icon';
      emptyIcon.textContent = '\u23F0';
      empty.appendChild(emptyIcon);
      var emptyText = document.createElement('div');
      emptyText.className = 'work-empty-text';
      emptyText.textContent = automationsState.problem
        ? String(automationsState.problem)
        : __i18n.automationsEmpty;
      empty.appendChild(emptyText);
      container.appendChild(empty);
      return;
    }

    automationsState.automations.forEach(function(automation) {
      var paused = automationIsPaused(automation);
      var card = document.createElement('div');
      card.className = 'automation-card' + (paused ? ' is-paused' : '');

      var head = document.createElement('div');
      head.className = 'automation-head';
      var dot = document.createElement('span');
      dot.className = 'automation-status-dot';
      dot.textContent = paused ? '\u25CB' : '\u25CF';
      head.appendChild(dot);
      var nameEl = document.createElement('span');
      nameEl.className = 'automation-name';
      nameEl.textContent = String(automation.name || automation.id || '');
      // The prompt is what the schedule actually runs; the row says it on
      // hover instead of spending a line per schedule on it.
      nameEl.title = String(automation.prompt || '');
      head.appendChild(nameEl);
      card.appendChild(head);

      var meta = document.createElement('div');
      meta.className = 'automation-meta';
      var bits = [];
      if (automation.rrule) bits.push(String(automation.rrule));
      var nextText = automationTimeText(automation.next_run_at);
      bits.push(nextText
        ? __i18n.automationsNextRun.replace('{when}', nextText)
        : __i18n.automationsNotScheduled);
      bits.push(automationTimeText(automation.last_run_at) || __i18n.automationsNeverRun);
      meta.textContent = bits.join(' \u00B7 ');
      meta.title = meta.textContent;
      card.appendChild(meta);

      var actions = document.createElement('div');
      actions.className = 'automation-actions';
      var id = String(automation.id || '');
      actions.appendChild(automationActionButton(
        __i18n.automationsRunNow, '\u25B6', '',
        function() { vscode.postMessage({ type: 'automationAction', action: 'run', id: id }); }
      ));
      actions.appendChild(automationActionButton(
        paused ? __i18n.automationsResume : __i18n.automationsPause,
        paused ? '\u25B6' : '\u23F8',
        '',
        function() {
          vscode.postMessage({
            type: 'automationAction',
            action: paused ? 'resume' : 'pause',
            id: id,
          });
        }
      ));
      actions.appendChild(automationActionButton(
        __i18n.automationsEdit, '\u270E', '',
        function() { openAutomationEditDialog(automation); }
      ));
      actions.appendChild(automationActionButton(
        __i18n.automationsDelete, '\u2715', 'danger',
        function() { vscode.postMessage({ type: 'automationAction', action: 'delete', id: id }); }
      ));
      card.appendChild(actions);

      container.appendChild(card);
    });
  }

  // ── Automation create dialog ──
  // The draft lives here rather than in the DOM so a repaint (switching the
  // source, changing the preset) cannot eat what the reader typed. Nothing is
  // written until Create: the host asks the engine and reports its receipt.
  var automationDraft = null;
  /** Kept out of the draft so a repaint (switching the source or the preset)
   *  cannot swallow the reason the last Create was refused. */
  var automationFormProblem = '';
  /** A create is in flight. The form stays open until the host answers, so a
   *  refusal lands in front of the reader instead of in the transcript behind
   *  a dialog that already closed. */
  var automationSubmitting = false;
  var automationSubmitTimer = null;

  /** YYYY-MM-DD for a local day, which is what a date input reads back. */
  function automationLocalDate(dayOffset) {
    var when = new Date();
    when.setDate(when.getDate() + (dayOffset || 0));
    return when.getFullYear() + '-' + pad2(when.getMonth() + 1) + '-' + pad2(when.getDate());
  }

  /** Read one schedule back into the form's own vocabulary.
   *
   *  The expression is the record's truth, so a shape the form cannot express
   *  falls back to the custom preset with the text intact — the reader can then
   *  edit it directly. Guessing a preset from an unfamiliar expression would
   *  silently rewrite the schedule on save. */
  function automationDraftFromRrule(rrule) {
    var raw = String(rrule || '').trim();
    var draft = {
      preset: 'custom',
      time: '09:00',
      minute: 0,
      days: ['MO'],
      date: automationLocalDate(1),
      rrule: raw,
    };
    var cron = /^FREQ=CRON;EXPR=(\\d{1,2}) (\\d{1,2}) \\* \\* \\*$/.exec(raw);
    if (cron) {
      draft.preset = 'daily';
      draft.time = pad2(parseInt(cron[2], 10)) + ':' + pad2(parseInt(cron[1], 10));
      return draft;
    }
    var weekly = /^FREQ=WEEKLY;BYDAY=([A-Z,]+);BYHOUR=(\\d{1,2});BYMINUTE=(\\d{1,2})$/.exec(raw);
    if (weekly) {
      draft.preset = 'weekly';
      draft.days = weekly[1].split(',').filter(function(code) {
        return AUTOMATION_DAY_CODES.indexOf(code) >= 0;
      });
      if (draft.days.length === 0) draft.days = ['MO'];
      draft.time = pad2(parseInt(weekly[2], 10)) + ':' + pad2(parseInt(weekly[3], 10));
      return draft;
    }
    // Only every hour: any other INTERVAL would be silently reset to 1 if
    // the form claimed it. An hour-of-day anchor is not part of this preset
    // either, so a record carrying one stays in the custom field, untouched.
    var hourly = /^FREQ=HOURLY;(?:INTERVAL=1;)?BYMINUTE=(\\d{1,2})$/.exec(raw);
    if (hourly) {
      draft.preset = 'hourly';
      draft.minute = parseInt(hourly[1], 10) || 0;
      return draft;
    }
    // Anchored: a record whose moment carries seconds cannot be written back
    // from a minute field, so it stays in the custom field with its seconds.
    var once = /^FREQ=ONCE;AT=(\\d{4}-\\d{2}-\\d{2})T(\\d{2}):(\\d{2})$/.exec(raw);
    if (once) {
      draft.preset = 'once';
      draft.date = once[1];
      draft.time = once[2] + ':' + once[3];
      return draft;
    }
    return draft;
  }

  function newAutomationDraft() {
    return {
      /** The record being edited; null means this form creates a new one. */
      editingId: null,
      revision: null,
      name: '',
      prompt: '',
      // The memo picker is the point of this form, so it opens on it. With no
      // parked memo the list says so and the reader switches to writing.
      source: 'memos',
      memoId: null,
      preset: 'daily',
      time: '09:00',
      /** Hourly schedules fire at this minute past the hour. */
      minute: 0,
      days: ['MO'],
      // Tomorrow: a one-off defaults to a moment that has not passed, so the
      // form never opens pre-filled with an impossible answer.
      date: automationLocalDate(1),
      rrule: '',
      allowShell: false,
    };
  }

  function automationDraftFromRecord(record) {
    var draft = newAutomationDraft();
    var schedule = automationDraftFromRrule(record && record.rrule);
    draft.editingId = String((record && record.id) || '');
    draft.revision = record && typeof record.revision === 'number' ? record.revision : null;
    draft.name = String((record && record.name) || '');
    draft.prompt = String((record && record.prompt) || '');
    // Editing starts on the text box, not the memo list: the content is
    // already the record's, and the picker is there for replacing it.
    draft.source = 'manual';
    draft.preset = schedule.preset;
    draft.time = schedule.time;
    draft.minute = schedule.minute;
    draft.days = schedule.days;
    draft.date = schedule.date;
    draft.rrule = schedule.rrule;
    draft.allowShell = !!record && record.allow_shell === true;
    return draft;
  }

  /** The rrule the form describes. Empty means the form is not answerable
   *  yet (a custom schedule with no expression, a one-off with no date), and
   *  Create refuses rather than sending a schedule the engine would reject. */
  function automationRruleFromDraft(draft) {
    var timeParts = String(draft.time || '09:00').split(':');
    var hour = parseInt(timeParts[0], 10);
    var minute = parseInt(timeParts[1], 10);
    if (isNaN(hour)) hour = 9;
    if (isNaN(minute)) minute = 0;
    if (draft.preset === 'daily') {
      return 'FREQ=CRON;EXPR=' + minute + ' ' + hour + ' * * *';
    }
    if (draft.preset === 'weekly') {
      var picked = draft.days && draft.days.length > 0 ? draft.days : ['MO'];
      // Monday-first, whatever order they were clicked in: the expression is
      // read by people, and click order means nothing outside this form.
      var days = AUTOMATION_DAY_CODES.filter(function(code) {
        return picked.indexOf(code) >= 0;
      });
      return 'FREQ=WEEKLY;BYDAY=' + days.join(',') +
        ';BYHOUR=' + hour + ';BYMINUTE=' + minute;
    }
    if (draft.preset === 'hourly') {
      // An hour-of-day would be ignored by an every-hour schedule, so the form
      // offers the minute past the hour instead — and writes back the minute
      // the record already had rather than resetting it.
      var minuteOfHour = parseInt(draft.minute, 10);
      if (isNaN(minuteOfHour) || minuteOfHour < 0 || minuteOfHour > 59) minuteOfHour = 0;
      return 'FREQ=HOURLY;INTERVAL=1;BYMINUTE=' + minuteOfHour;
    }
    if (draft.preset === 'once') {
      if (!draft.date) return '';
      return 'FREQ=ONCE;AT=' + draft.date + 'T' + pad2(hour) + ':' + pad2(minute);
    }
    return String(draft.rrule || '').trim();
  }

  function closeAutomationCreateDialog() {
    // A close ends the attempt as far as the form is concerned: the timer that
    // guards a silent host must not repaint a dialog the reader dismissed.
    if (automationSubmitTimer) {
      clearTimeout(automationSubmitTimer);
      automationSubmitTimer = null;
    }
    automationSubmitting = false;
    var overlay = document.getElementById('automation-create-overlay');
    if (!overlay) return;
    overlay.style.display = 'none';
    overlay.innerHTML = '';
    overlay.onclick = null;
  }

  /** Pull whatever is in the form into the draft.
   *
   *  The draft is updated on input, but a field the reader never typed into
   *  (a date picker left on its default, a control the browser filled) has no
   *  input event to record — so the submit reads the DOM as the truth about
   *  what is on screen rather than trusting the draft alone. */
  function readAutomationForm() {
    if (!automationDraft) return;
    var overlay = document.getElementById('automation-create-overlay');
    if (!overlay) return;
    function valueOf(selector) {
      var el = overlay.querySelector ? overlay.querySelector(selector) : null;
      return el && typeof el.value === 'string' ? el.value : null;
    }
    var name = valueOf('.automation-name-input');
    if (name !== null) automationDraft.name = name;
    var prompt = valueOf('.automation-prompt-input');
    if (prompt !== null) automationDraft.prompt = prompt;
    var time = valueOf('.automation-time-input');
    if (time) automationDraft.time = time;
    var minute = valueOf('.automation-minute-input');
    if (minute !== null && minute !== '') automationDraft.minute = parseInt(minute, 10) || 0;
    var date = valueOf('.automation-date-input');
    if (date !== null) automationDraft.date = date;
    var rrule = valueOf('.automation-rrule-input');
    if (rrule !== null) automationDraft.rrule = rrule;
    var allow = overlay.querySelector ? overlay.querySelector('.automation-allow-shell-input') : null;
    if (allow && typeof allow.checked === 'boolean') automationDraft.allowShell = allow.checked;
  }

  /** Say in the form itself what is still missing. A Create that does nothing
   *  is the worst answer: it reads as a broken button rather than as a form
   *  still waiting on an answer. */
  function setAutomationFormProblem(message) {
    automationFormProblem = message || '';
    var overlay = document.getElementById('automation-create-overlay');
    if (!overlay) return;
    var slot = overlay.querySelector ? overlay.querySelector('.automation-form-problem') : null;
    if (!slot) return;
    slot.textContent = message || '';
    slot.style.display = message ? 'block' : 'none';
  }

  function submitAutomationDraft() {
    if (!automationDraft) return;
    readAutomationForm();
    var name = String(automationDraft.name || '').trim();
    var prompt = String(automationDraft.prompt || '').trim();

    var missing = [];
    if (!name) missing.push(__i18n.automationsFieldName);
    if (!prompt) missing.push(__i18n.automationsFieldPrompt);
    // A one-off needs its day as well as its clock, and the date box may still
    // be showing the browser's suggested day rather than the draft's.
    if (automationDraft.preset === 'once' && !String(automationDraft.date || '').trim()) {
      missing.push(__i18n.automationsFieldDate);
    }
    if (automationDraft.preset === 'custom' && !String(automationDraft.rrule || '').trim()) {
      missing.push(__i18n.automationsFieldSchedule);
    }
    if (missing.length > 0) {
      var separator = String(__i18n.locale || '').indexOf('zh') === 0 ? '\u3001' : ', ';
      setAutomationFormProblem(
        __i18n.automationsCreateNeeds.replace('{fields}', missing.join(separator))
      );
      return;
    }

    var rrule = automationRruleFromDraft(automationDraft);
    if (!rrule) {
      setAutomationFormProblem(
        __i18n.automationsCreateNeeds.replace('{fields}', __i18n.automationsFieldSchedule)
      );
      return;
    }
    // A one-off in the past would be accepted by the engine and then never
    // fire; say so now, while the reader is still looking at the form. Only
    // for a new schedule: an existing one whose moment has passed is being
    // edited for its name or text, and refusing that would block the edit.
    if (!automationDraft.editingId && automationDraft.preset === 'once') {
      var when = new Date(rrule.slice('FREQ=ONCE;AT='.length));
      if (!isNaN(when.getTime()) && when.getTime() <= Date.now()) {
        setAutomationFormProblem(__i18n.automationsTimePast);
        return;
      }
    }

    automationSubmitting = true;
    setAutomationFormProblem('');
    paintAutomationCreateDialog(false);
    if (automationSubmitTimer) clearTimeout(automationSubmitTimer);
    // A host that never answers must not leave the button dead forever.
    automationSubmitTimer = setTimeout(function() {
      automationSubmitTimer = null;
      if (!automationSubmitting) return;
      automationSubmitting = false;
      var overlay = document.getElementById('automation-create-overlay');
      if (!overlay || overlay.style.display !== 'flex') return;
      paintAutomationCreateDialog(false);
      setAutomationFormProblem(__i18n.automationsFailed);
    }, 30000);

    if (automationDraft.editingId) {
      vscode.postMessage({
        type: 'updateAutomation',
        id: automationDraft.editingId,
        // Only when the snapshot carried one: an engine that does not report
        // revisions must not be sent a precondition it never advertised.
        revision: automationDraft.revision,
        name: name,
        prompt: prompt,
        rrule: rrule,
        allowShell: !!automationDraft.allowShell,
      });
      return;
    }
    vscode.postMessage({
      type: 'createAutomation',
      name: name,
      prompt: prompt,
      rrule: rrule,
      allowShell: !!automationDraft.allowShell,
    });
  }

  /** The host's answer to a create or an edit. Success closes the form — the
   *  row it made arrives on its own; failure leaves the form standing with the
   *  reason, so nothing the reader typed is lost to a refusal. */
  function settleAutomationSave(ok, message) {
    if (automationSubmitTimer) {
      clearTimeout(automationSubmitTimer);
      automationSubmitTimer = null;
    }
    automationSubmitting = false;
    if (ok) {
      automationFormProblem = '';
      closeAutomationCreateDialog();
      return;
    }
    // A refusal only has a form to land on if the reader has not dismissed it.
    // Reopening a dialog they closed would take the failure and put it in front
    // of them a second time, as if the click had just happened.
    var overlay = document.getElementById('automation-create-overlay');
    if (!overlay || overlay.style.display !== 'flex') return;
    setAutomationFormProblem(message || __i18n.automationsFailed);
    paintAutomationCreateDialog(false);
  }

  /** The parked memos, newest conversation first (the host's order), each row
   *  one click that copies its text into the prompt box. The memo on disk is
   *  never consumed: it stays parked, and this schedule gets its own copy. */
  function buildAutomationMemoPicker() {
    var list = document.createElement('div');
    list.className = 'automation-memo-list';
    var entries = [];
    memosState.groups.forEach(function(group) {
      (Array.isArray(group.items) ? group.items : []).forEach(function(item) {
        entries.push({ group: group, item: item });
      });
    });
    if (entries.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'automation-memo-empty';
      empty.textContent = __i18n.automationsMemosEmpty;
      list.appendChild(empty);
      return list;
    }
    entries.forEach(function(entry) {
      var item = entry.item;
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'automation-memo-row' +
        (automationDraft.memoId === item.id ? ' is-selected' : '');
      row.title = __i18n.automationsMemosPick;
      var text = document.createElement('span');
      text.className = 'automation-memo-text';
      text.textContent = memoPreviewLine(item.text);
      row.appendChild(text);
      // A memo's attachments come with it, so the row says how many instead
      // of letting the reader discover it in the content afterwards.
      if (Number(item.attachments) > 0) {
        var clip = document.createElement('span');
        clip.className = 'automation-memo-clip';
        clip.textContent = '\uD83D\uDCCE ' + Number(item.attachments);
        row.appendChild(clip);
      }
      var from = document.createElement('span');
      from.className = 'automation-memo-from';
      from.textContent = String(entry.group.title || entry.group.id || '');
      row.appendChild(from);
      row.onclick = function() {
        // The host writes what a pick fills in, attachments included: a path
        // the scheduled run can read, rather than a picture the memo pointed
        // at and the schedule cannot see.
        automationDraft.prompt = String(
          item.pickPrompt != null ? item.pickPrompt : (item.text || '')
        );
        automationDraft.memoId = item.id;
        // A schedule still needs a name, and the memo's first line is the
        // honest guess. It is only a guess: typing over it is one keystroke,
        // and leaving it blank would refuse the Create for a field the reader
        // never saw as empty.
        if (!String(automationDraft.name || '').trim()) {
          automationDraft.name = memoPreviewLine(item.text).slice(0, 60);
        }
        automationFormProblem = '';
        paintAutomationCreateDialog(false);
      };
      list.appendChild(row);
    });
    return list;
  }

  function automationSelectField(className, options, selected) {
    var select = document.createElement('select');
    select.className = className;
    options.forEach(function(pair) {
      var option = document.createElement('option');
      option.value = pair[0];
      option.textContent = pair[1];
      if (selected === pair[0]) option.selected = true;
      select.appendChild(option);
    });
    // Set on the control as well as the option: a select with a selected option
    // reports it through its value in a real document, and the tests' stand-in
    // only carries what is written to it.
    if (selected) select.value = selected;
    return select;
  }

  /** Repaint the form from the draft. Focus is taken only by the open that
   *  started it: changing the source or the preset must not pull the cursor
   *  out of the field the reader is in. */
  function paintAutomationCreateDialog(focusName) {
    var overlay = document.getElementById('automation-create-overlay');
    if (!overlay || !automationDraft) return;
    overlay.innerHTML = '';

    var panel = document.createElement('div');
    panel.className = 'task-create-panel automation-create-panel';

    var header = document.createElement('div');
    header.className = 'task-create-header';
    var editing = !!automationDraft.editingId;
    var heading = document.createElement('h3');
    heading.className = 'automation-create-title';
    heading.textContent = editing ? __i18n.automationsEditTitle : __i18n.automationsCreateTitle;
    header.appendChild(heading);
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'close-btn automation-create-close';
    closeBtn.textContent = '\u2715';
    closeBtn.title = __i18n.cancel;
    closeBtn.setAttribute('aria-label', __i18n.cancel);
    closeBtn.onclick = function() { closeAutomationCreateDialog(); };
    header.appendChild(closeBtn);
    panel.appendChild(header);

    var body = document.createElement('div');
    body.className = 'task-create-body automation-create-body';

    var problem = document.createElement('div');
    problem.className = 'automation-form-problem';
    problem.textContent = automationFormProblem;
    problem.style.display = automationFormProblem ? 'block' : 'none';
    body.appendChild(problem);

    var nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'automation-input automation-name-input';
    nameInput.placeholder = __i18n.automationsNamePlaceholder;
    nameInput.value = automationDraft.name;
    nameInput.addEventListener('input', function() {
      automationDraft.name = nameInput.value;
      setAutomationFormProblem('');
    });
    body.appendChild(nameInput);

    var sourceRow = document.createElement('div');
    sourceRow.className = 'automation-source-row';
    [['manual', __i18n.automationsSourceManual], ['memos', __i18n.automationsSourceMemos]]
      .forEach(function(pair) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'automation-source-btn' +
          (automationDraft.source === pair[0] ? ' is-active' : '');
        btn.setAttribute('data-source', pair[0]);
        btn.textContent = pair[1];
        btn.onclick = function() {
          automationDraft.source = pair[0];
          paintAutomationCreateDialog();
        };
        sourceRow.appendChild(btn);
      });
    body.appendChild(sourceRow);

    if (automationDraft.source === 'memos') {
      body.appendChild(buildAutomationMemoPicker());
    }

    var promptInput = document.createElement('textarea');
    promptInput.className = 'task-create-textarea automation-prompt-input';
    promptInput.placeholder = __i18n.automationsPromptPlaceholder;
    promptInput.value = automationDraft.prompt;
    if (automationDraft.memoId) promptInput.title = __i18n.automationsPromptFromMemo;
    promptInput.addEventListener('input', function() {
      automationDraft.prompt = promptInput.value;
      // Typing over a memo-filled prompt makes it the reader's own text, so
      // the "filled from a memo" hint and any stale refusal both go.
      if (automationDraft.memoId) {
        automationDraft.memoId = null;
        promptInput.title = '';
      }
      setAutomationFormProblem('');
    });
    body.appendChild(promptInput);

    // An unattended run cannot answer an approval card, so the permission is
    // decided here, before the schedule exists. Off means the run may read and
    // answer but not execute — the Runtime's own default, said out loud.
    var allowShellRow = document.createElement('label');
    allowShellRow.className = 'automation-allow-shell';
    var allowShellBox = document.createElement('input');
    allowShellBox.type = 'checkbox';
    allowShellBox.className = 'automation-allow-shell-input';
    allowShellBox.checked = !!automationDraft.allowShell;
    allowShellBox.addEventListener('change', function() {
      automationDraft.allowShell = !!allowShellBox.checked;
    });
    allowShellRow.appendChild(allowShellBox);
    var allowShellText = document.createElement('span');
    allowShellText.className = 'automation-allow-shell-text';
    allowShellText.textContent = __i18n.automationsAllowShell;
    allowShellRow.appendChild(allowShellText);
    body.appendChild(allowShellRow);

    var scheduleRow = document.createElement('div');
    scheduleRow.className = 'automation-schedule-row';
    var scheduleLabel = document.createElement('span');
    scheduleLabel.className = 'automation-field-label';
    scheduleLabel.textContent = __i18n.automationsScheduleLabel;
    scheduleRow.appendChild(scheduleLabel);

    var presetOptions = [
      ['daily', __i18n.automationsPresetDaily],
      ['weekly', __i18n.automationsPresetWeekly],
      ['hourly', __i18n.automationsPresetHourly],
      ['once', __i18n.automationsPresetOnce],
      ['custom', __i18n.automationsPresetCustom],
    ];
    var presetSelect = automationSelectField(
      'automation-preset-select', presetOptions, automationDraft.preset
    );
    presetSelect.addEventListener('change', function() {
      automationDraft.preset = presetSelect.value || 'daily';
      paintAutomationCreateDialog();
    });
    scheduleRow.appendChild(presetSelect);

    if (automationDraft.preset !== 'custom' && automationDraft.preset !== 'hourly') {
      var timeInput = document.createElement('input');
      timeInput.type = 'time';
      timeInput.className = 'automation-time-input';
      timeInput.title = __i18n.automationsTimeLabel;
      timeInput.setAttribute('aria-label', __i18n.automationsTimeLabel);
      timeInput.value = automationDraft.time;
      timeInput.addEventListener('input', function() {
        automationDraft.time = timeInput.value || '09:00';
      });
      scheduleRow.appendChild(timeInput);
    }

    if (automationDraft.preset === 'hourly') {
      var minuteInput = document.createElement('input');
      minuteInput.type = 'number';
      minuteInput.min = '0';
      minuteInput.max = '59';
      minuteInput.className = 'automation-minute-input';
      minuteInput.title = __i18n.automationsMinuteLabel;
      minuteInput.setAttribute('aria-label', __i18n.automationsMinuteLabel);
      minuteInput.value = String(automationDraft.minute);
      minuteInput.addEventListener('input', function() {
        automationDraft.minute = parseInt(minuteInput.value, 10) || 0;
      });
      scheduleRow.appendChild(minuteInput);
    }

    if (automationDraft.preset === 'once') {
      var dateInput = document.createElement('input');
      dateInput.type = 'date';
      dateInput.className = 'automation-date-input';
      dateInput.min = automationLocalDate(0);
      dateInput.value = automationDraft.date;
      dateInput.addEventListener('input', function() {
        automationDraft.date = dateInput.value || '';
        setAutomationFormProblem('');
      });
      scheduleRow.appendChild(dateInput);
    }

    if (automationDraft.preset === 'custom') {
      var rruleInput = document.createElement('input');
      rruleInput.type = 'text';
      rruleInput.className = 'automation-rrule-input';
      rruleInput.placeholder = __i18n.automationsRrulePlaceholder;
      rruleInput.value = automationDraft.rrule;
      rruleInput.addEventListener('input', function() {
        automationDraft.rrule = rruleInput.value;
        setAutomationFormProblem('');
      });
      scheduleRow.appendChild(rruleInput);
    }
    body.appendChild(scheduleRow);

    if (automationDraft.preset === 'weekly') {
      var dayRow = document.createElement('div');
      dayRow.className = 'automation-day-row';
      var dayCodes = AUTOMATION_DAY_CODES;
      var dayLabels = String(__i18n.automationsDayLabels || '').split(',');
      dayCodes.forEach(function(code, index) {
        var dayBtn = document.createElement('button');
        dayBtn.type = 'button';
        var picked = automationDraft.days.indexOf(code) >= 0;
        dayBtn.className = 'automation-day-btn' + (picked ? ' is-active' : '');
        dayBtn.setAttribute('data-day', code);
        dayBtn.textContent = dayLabels[index] || code;
        dayBtn.onclick = function() {
          var at = automationDraft.days.indexOf(code);
          if (at >= 0) automationDraft.days.splice(at, 1);
          else automationDraft.days.push(code);
          paintAutomationCreateDialog();
        };
        dayRow.appendChild(dayBtn);
      });
      body.appendChild(dayRow);
    }

    panel.appendChild(body);

    var footer = document.createElement('div');
    footer.className = 'task-create-footer';
    var cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'detail-action-btn automation-create-cancel';
    cancelBtn.textContent = __i18n.cancel;
    cancelBtn.onclick = function() { closeAutomationCreateDialog(); };
    footer.appendChild(cancelBtn);
    var submitBtn = document.createElement('button');
    submitBtn.type = 'button';
    submitBtn.className = 'detail-action-btn primary automation-create-submit';
    submitBtn.textContent = editing
      ? __i18n.automationsUpdateSubmit
      : __i18n.automationsCreateSubmit;
    submitBtn.disabled = automationSubmitting;
    submitBtn.onclick = function() { submitAutomationDraft(); };
    footer.appendChild(submitBtn);
    panel.appendChild(footer);

    overlay.appendChild(panel);
    overlay.style.display = 'flex';
    // A press that slips off the panel is not a cancel: the same guard the
    // task dialog uses keeps a released drag from closing the form.
    var backdropClicked = __wvBackdropClickGuard(overlay);
    overlay.onclick = function(e) {
      if (backdropClicked(e)) closeAutomationCreateDialog();
    };

    if (focusName) {
      nameInput.focus();
      // Editing opens on a name that is already there, so it is selected
      // rather than merely pointed at: typing replaces it in one keystroke.
      if (editing && nameInput.setSelectionRange) {
        nameInput.setSelectionRange(0, String(nameInput.value || '').length);
      }
    }
  }

  function openAutomationCreateDialog() {
    automationDraft = newAutomationDraft();
    automationFormProblem = '';
    automationSubmitting = false;
    paintAutomationCreateDialog(true);
    // The picker reads the panel's last snapshot; ask for a fresh one so a memo
    // parked in another window is pickable here too.
    vscode.postMessage({ type: 'refreshMemosPanel' });
  }

  /** Reopen one schedule in the same form, prefilled from the row the panel is
   *  showing. Its revision rides along so the save is refused rather than
   *  silently applied if the record moved in the meantime. */
  function openAutomationEditDialog(record) {
    if (!record) return;
    automationDraft = automationDraftFromRecord(record);
    automationFormProblem = '';
    automationSubmitting = false;
    paintAutomationCreateDialog(true);
    vscode.postMessage({ type: 'refreshMemosPanel' });
  }

  // ── Render MCP ──
  // The engine's MCP servers, grouped by the config layer that owns each one:
  // a project entry lives in the workspace's .mcp.json, a plugin entry came
  // in with a reviewed plugin, and the rest are the user's global config. Only
  // global entries are writable through the API, so a project or plugin row
  // keeps its buttons and greys them with the reason — a server missing from
  // the list would read as a bug, and one whose switch quietly rewrote the
  // global file would be worse.
  var mcpState = { servers: [], revision: '', supported: true, loaded: false };
  /** Tools already read, keyed by server name. A null entry marks one whose
   *  read is in flight, so the row can say so instead of showing "no tools" —
   *  which is a different claim. */
  var mcpToolsByServer = {};
  var mcpExpandedServer = null;
  var mcpImportsState = { candidates: [], problems: [], loaded: false };
  var mcpImportsOpen = false;

  function mcpBadge(text, cls) {
    var badge = document.createElement('span');
    badge.className = 'skill-badge' + (cls ? ' ' + cls : '');
    badge.textContent = text;
    badge.title = text;
    return badge;
  }

  function mcpOriginLabel(origin) {
    if (origin === 'project') return __i18n.mcpGroupProject;
    if (origin === 'plugin') return __i18n.mcpGroupPlugin;
    if (origin === 'global') return __i18n.mcpGroupGlobal;
    return __i18n.mcpGroupOther;
  }

  function mcpStatusDot(server) {
    var connected = !!server.connected;
    var dot = document.createElement('span');
    dot.className = 'mcp-status-dot ' + (connected ? 'connected' : 'idle');
    var title = connected ? __i18n.mcpConnected : __i18n.mcpNotConnected;
    if (!connected && server.auth_required) title = __i18n.mcpAuthRequired;
    dot.title = title;
    dot.setAttribute('aria-label', title);
    dot.textContent = connected ? '\u25CF' : '\u25CB';
    return dot;
  }

  function mcpToolRow(tool) {
    var row = document.createElement('div');
    row.className = 'mcp-tool-row';
    var name = document.createElement('div');
    name.className = 'mcp-tool-name';
    name.textContent = tool.name;
    name.title = tool.prefixed_name || tool.name;
    row.appendChild(name);
    if (tool.description) {
      var desc = document.createElement('div');
      desc.className = 'mcp-tool-desc';
      desc.textContent = tool.description;
      row.appendChild(desc);
    }
    return row;
  }

  /** The tools read for one server, shown under its row. The connection line
   *  is not decoration: an empty tool list from a server that never answered
   *  and one from a server with no tools look identical otherwise. */
  function mcpToolsPanel(name) {
    var panel = document.createElement('div');
    panel.className = 'mcp-tools';
    var entry = mcpToolsByServer[name];
    if (!entry) {
      var loading = document.createElement('div');
      loading.className = 'mcp-tools-note';
      loading.textContent = '\u2026';
      panel.appendChild(loading);
      return panel;
    }
    var connection = null;
    var connections = entry.connections || [];
    for (var i = 0; i < connections.length; i++) {
      if (connections[i].server === name) { connection = connections[i]; break; }
    }
    var title = document.createElement('div');
    title.className = 'mcp-tools-title';
    title.textContent = __i18n.mcpToolsTitle + ' (' + (entry.tools || []).length + ')';
    panel.appendChild(title);
    if (connection && !connection.connected) {
      var problem = document.createElement('div');
      problem.className = 'mcp-tools-error';
      problem.textContent = connection.auth_required
        ? __i18n.mcpAuthRequired + ' \u2014 codewhale mcp login ' + name
        : (connection.error || __i18n.mcpNotConnected);
      panel.appendChild(problem);
      return panel;
    }
    var tools = entry.tools || [];
    if (tools.length === 0) {
      var none = document.createElement('div');
      none.className = 'mcp-tools-note';
      none.textContent = __i18n.mcpNoTools;
      panel.appendChild(none);
      return panel;
    }
    for (var t = 0; t < tools.length; t++) panel.appendChild(mcpToolRow(tools[t]));
    return panel;
  }

  function mcpServerRow(server) {
    var card = document.createElement('div');
    card.className = 'task-card mcp-card';
    var writable = !!server.writable;

    var header = document.createElement('div');
    header.className = 'task-header';
    header.appendChild(mcpStatusDot(server));
    var title = document.createElement('span');
    title.className = 'task-title';
    title.textContent = server.name;
    header.appendChild(title);
    header.appendChild(mcpBadge(mcpOriginLabel(server.origin)));
    if (server.auth_required) header.appendChild(mcpBadge(__i18n.mcpAuthRequired, 'mcp-badge-warn'));
    if (server.required) header.appendChild(mcpBadge(__i18n.mcpRequired, 'mcp-badge-warn'));
    card.appendChild(header);

    var subtitle = server.command || server.url || '';
    if (subtitle) {
      var meta = document.createElement('div');
      meta.className = 'task-meta mcp-command';
      meta.textContent = subtitle;
      meta.title = subtitle;
      card.appendChild(meta);
    }

    var actions = document.createElement('div');
    actions.className = 'task-actions';
    actions.appendChild(skillActionButton(
      __i18n.mcpConnect, '\u27F3', mcpState.supported, __i18n.mcpNoManagement,
      function() { toggleMcpTools(server.name); }
    ));
    actions.appendChild(skillActionButton(
      server.enabled ? __i18n.mcpDisable : __i18n.mcpEnable,
      server.enabled ? '\u2713' : '\u25CB',
      writable, __i18n.mcpManagedElsewhere,
      function() {
        vscode.postMessage({ type: 'toggleMcpServer', name: server.name, enabled: !server.enabled });
      }
    ));
    actions.appendChild(skillActionButton(
      __i18n.mcpRemove, '\u2715', writable, __i18n.mcpManagedElsewhere,
      function() { vscode.postMessage({ type: 'removeMcpServer', name: server.name }); }
    ));
    card.appendChild(actions);

    if (mcpExpandedServer === server.name) card.appendChild(mcpToolsPanel(server.name));
    return card;
  }

  /** Expand a server to read its tools — the read the TUI's /mcp doctor
   *  performs, and the only way to see whether a stdio server actually
   *  starts. Collapsing drops the cached read so the next expand asks again. */
  function toggleMcpTools(name) {
    if (mcpExpandedServer === name) {
      mcpExpandedServer = null;
      renderMcp();
      return;
    }
    mcpExpandedServer = name;
    mcpToolsByServer[name] = null;
    renderMcp();
    vscode.postMessage({ type: 'showMcpTools', name: name });
  }

  function renderMcp(inventory) {
    var container = document.getElementById('tab-mcp');
    if (!container) return;
    if (inventory) {
      mcpState = {
        servers: inventory.servers || [],
        revision: inventory.revision || '',
        supported: inventory.supported !== false,
        loaded: true,
      };
    }
    container.innerHTML = '';

    var controls = document.createElement('div');
    controls.className = 'task-toolbar';
    var addBtn = document.createElement('button');
    addBtn.className = 'task-icon-btn primary';
    addBtn.type = 'button';
    addBtn.title = __i18n.mcpAdd;
    addBtn.setAttribute('aria-label', __i18n.mcpAdd);
    addBtn.textContent = '+';
    addBtn.disabled = !mcpState.supported;
    addBtn.onclick = function() { openMcpAddDialog(); };
    var importsBtn = document.createElement('button');
    importsBtn.className = 'task-icon-btn';
    importsBtn.type = 'button';
    importsBtn.title = __i18n.mcpImports;
    importsBtn.setAttribute('aria-label', __i18n.mcpImports);
    importsBtn.textContent = '\uD83D\uDCE5';
    importsBtn.disabled = !mcpState.supported;
    importsBtn.onclick = function() { openMcpImportsDialog(); };
    var refreshBtn = document.createElement('button');
    refreshBtn.className = 'task-icon-btn';
    refreshBtn.type = 'button';
    refreshBtn.title = __i18n.mcpRefresh;
    refreshBtn.setAttribute('aria-label', __i18n.mcpRefresh);
    refreshBtn.textContent = '\u21BB';
    refreshBtn.onclick = function() { vscode.postMessage({ type: 'refreshMcpList' }); };
    controls.appendChild(addBtn);
    controls.appendChild(importsBtn);
    controls.appendChild(refreshBtn);
    container.appendChild(controls);

    if (!mcpState.supported) {
      var note = document.createElement('div');
      note.className = 'skill-capability-note';
      note.textContent = __i18n.mcpNoManagement;
      container.appendChild(note);
      return;
    }
    if (mcpState.servers.length === 0) {
      // Before the first answer there is nothing to say: "none configured" is
      // a claim about the engine's config, and a read that failed does not
      // support it.
      if (!mcpState.loaded) return;
      var empty = document.createElement('div');
      empty.className = 'work-empty';
      empty.innerHTML = '<div class="work-empty-icon">\uD83D\uDD0C</div><div class="work-empty-text">' +
        __wvEscapeHtml(__i18n.mcpEmpty) + '</div>';
      container.appendChild(empty);
      return;
    }

    var groups = { project: [], global: [], plugin: [], other: [] };
    mcpState.servers.forEach(function(server) {
      var key = groups[server.origin] ? server.origin : 'other';
      groups[key].push(server);
    });
    [['project', __i18n.mcpGroupProject], ['global', __i18n.mcpGroupGlobal],
     ['plugin', __i18n.mcpGroupPlugin], ['other', __i18n.mcpGroupOther]].forEach(function(pair) {
      var rows = groups[pair[0]];
      if (rows.length === 0) return;
      rows.sort(function(a, b) { return String(a.name).localeCompare(String(b.name)); });
      var head = document.createElement('div');
      head.className = 'skill-group-title mcp-group-title';
      head.textContent = pair[1] + ' (' + rows.length + ')';
      container.appendChild(head);
      for (var i = 0; i < rows.length; i++) container.appendChild(mcpServerRow(rows[i]));
    });
  }

  /** Cache one server's tool read and repaint if its row is the expanded one.
   *  The cache is keyed by name and kept even while collapsed, so a late answer
   *  for a row the reader has since folded away is still there when they come
   *  back to it. */
  function renderMcpTools(server, tools, connections) {
    if (!server) return;
    mcpToolsByServer[server] = { tools: tools || [], connections: connections || [] };
    if (mcpExpandedServer === server) renderMcp();
  }

  /** Bring the MCP panel on screen: open the sidebar, switch to Activity, make
   *  sure the MCP section is neither hidden nor folded, then scroll to it.
   *
   *  The refresh is asked for explicitly rather than left to the panel-open
   *  path: setThreadsPanelOpen only re-asks when it actually opened the
   *  panel, so /mcp on an already-open sidebar would otherwise show a list
   *  that is as old as the last unrelated refresh. */
  function showMcpPanel() {
    setActivitySectionVisible('mcp', true);
    setActivitySectionCollapsed('mcp', false);
    setThreadsPanelOpen(true);
    switchSidebarTab('activity');
    var section = document.getElementById('sidebar-mcp');
    if (section && section.scrollIntoView) section.scrollIntoView({ block: 'nearest' });
    vscode.postMessage({ type: 'refreshMcpList' });
  }

  // ── MCP add dialog ──
  function closeMcpAddDialog() {
    var overlay = document.getElementById('mcp-add-overlay');
    if (!overlay) return;
    overlay.style.display = 'none';
    overlay.innerHTML = '';
    overlay.onclick = null;
  }

  function mcpAddTransport() {
    var select = document.getElementById('mcp-add-transport');
    return select ? select.value : 'stdio';
  }

  /** Show the field the chosen transport needs. A stdio server cannot have a
   *  URL and a remote one has no command, so the form only ever offers one of
   *  them — the engine rejects a request carrying neither, and this keeps the
   *  reader from filling in the half it would ignore. */
  function syncMcpAddFields() {
    var stdio = mcpAddTransport() === 'stdio';
    var commandField = document.getElementById('mcp-add-command-field');
    var argsField = document.getElementById('mcp-add-args-field');
    var urlField = document.getElementById('mcp-add-url-field');
    if (commandField) commandField.hidden = !stdio;
    if (argsField) argsField.hidden = !stdio;
    if (urlField) urlField.hidden = stdio;
  }

  function applyMcpSuggestion(index) {
    var rec = MCP_RECOMMENDATIONS[index];
    if (!rec) return;
    var name = document.getElementById('mcp-add-name');
    var command = document.getElementById('mcp-add-command');
    var args = document.getElementById('mcp-add-args');
    var url = document.getElementById('mcp-add-url');
    var env = document.getElementById('mcp-add-env');
    var transport = document.getElementById('mcp-add-transport');
    if (name) name.value = rec.id;
    // A recommendation replaces the launch wholesale, so an env block left
    // over from an earlier paste would ride along under someone else's
    // command. Cleared with the rest of the fields it belongs to.
    if (env) env.value = '';
    if (rec.url) {
      if (transport) transport.value = 'http';
      if (url) url.value = rec.url;
      if (command) command.value = '';
      if (args) args.value = '';
    } else {
      if (transport) transport.value = 'stdio';
      if (command) command.value = rec.command || '';
      if (args) args.value = (rec.args || []).join('\\n');
      if (url) url.value = '';
    }
    syncMcpAddFields();
  }

  /** KEY=value lines — the env textarea's format — into the map the engine
   *  stores. Blank lines and '#' comments are skipped; so is a line that
   *  cannot name a variable (no '=', or nothing before it). The value keeps
   *  everything after the *first* '=', because a value may contain one. */
  function mcpEnvFromText(text) {
    var env = {};
    var lines = String(text || '').split(/\\r?\\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line || line.charAt(0) === '#') continue;
      var eq = line.indexOf('=');
      if (eq <= 0) continue;
      var key = line.slice(0, eq).trim();
      if (!key) continue;
      env[key] = line.slice(eq + 1).trim();
    }
    return env;
  }

  /** One server entry out of pasted JSON. Three shapes are accepted, because
   *  servers are shared in all three: a Claude-style "{mcpServers:{name:{…}}}"
   *  block, a single-key "{name:{…}}" wrapper, and a bare "{command…}" or
   *  "{url…}" entry. The first entry wins — the dialog adds one server at a
   *  time. {error:'parse'} is unreadable JSON; {error:'shape'} is JSON that
   *  names no server. */
  function mcpEntryFromJson(text) {
    var parsed;
    try { parsed = JSON.parse(String(text || '')); } catch (err) { return { error: 'parse' }; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: 'shape' };
    var isEntry = function(c) {
      return !!c && typeof c === 'object' && !Array.isArray(c) &&
        ((typeof c.command === 'string' && c.command) || (typeof c.url === 'string' && c.url));
    };
    var name = null;
    var entry = null;
    if (parsed.mcpServers && typeof parsed.mcpServers === 'object' && !Array.isArray(parsed.mcpServers)) {
      for (var key in parsed.mcpServers) {
        if (!Object.prototype.hasOwnProperty.call(parsed.mcpServers, key)) continue;
        if (isEntry(parsed.mcpServers[key])) { name = key; entry = parsed.mcpServers[key]; break; }
      }
      if (!entry) return { error: 'shape' };
    } else if (isEntry(parsed)) {
      entry = parsed;
      if (typeof parsed.name === 'string' && parsed.name) name = parsed.name;
    } else {
      var keys = Object.keys(parsed);
      if (keys.length === 1 && isEntry(parsed[keys[0]])) { name = keys[0]; entry = parsed[keys[0]]; }
      else return { error: 'shape' };
    }
    var args = [];
    if (Array.isArray(entry.args)) {
      for (var i = 0; i < entry.args.length; i++) {
        if (typeof entry.args[i] === 'string') args.push(entry.args[i]);
      }
    } else if (typeof entry.args === 'string' && entry.args.trim()) {
      args = entry.args.trim().split(/\\s+/);
    }
    var env = {};
    if (entry.env && typeof entry.env === 'object' && !Array.isArray(entry.env)) {
      for (var ek in entry.env) {
        if (!Object.prototype.hasOwnProperty.call(entry.env, ek)) continue;
        if (typeof entry.env[ek] === 'string') env[ek] = entry.env[ek];
      }
    }
    var sse = entry.type === 'sse' || entry.transport === 'sse';
    return {
      name: name || '',
      transport: sse ? 'sse' : (entry.url ? 'http' : 'stdio'),
      command: typeof entry.command === 'string' ? entry.command : '',
      args: args,
      url: typeof entry.url === 'string' ? entry.url : '',
      env: env
    };
  }

  /** The paste box's Fill action: parse, and on a server entry write every
   *  field it names — the others keep what they had — then fold the box. A
   *  paste that names no server says so under the box, where the reader is
   *  already looking, instead of silently filling nothing. */
  function applyMcpPasteJson() {
    var paste = document.getElementById('mcp-paste-json');
    var error = document.getElementById('mcp-paste-error');
    var parsed = mcpEntryFromJson(paste ? paste.value : '');
    if (parsed.error || (!parsed.command && !parsed.url)) {
      if (error) { error.textContent = __i18n.mcpPasteError; error.hidden = false; }
      return;
    }
    if (error) error.hidden = true;
    if (parsed.name) {
      var nameEl = document.getElementById('mcp-add-name');
      if (nameEl) nameEl.value = parsed.name;
    }
    var command = document.getElementById('mcp-add-command');
    var args = document.getElementById('mcp-add-args');
    var url = document.getElementById('mcp-add-url');
    var env = document.getElementById('mcp-add-env');
    var transport = document.getElementById('mcp-add-transport');
    if (command) command.value = parsed.command;
    if (args) args.value = parsed.args.join('\\n');
    if (url) url.value = parsed.url;
    if (env) env.value = Object.keys(parsed.env).map(function(k) { return k + '=' + parsed.env[k]; }).join('\\n');
    if (transport) transport.value = parsed.transport;
    syncMcpAddFields();
    var body = document.getElementById('mcp-paste-body');
    if (body) body.hidden = true;
  }

  function submitMcpAddDialog() {
    var nameEl = document.getElementById('mcp-add-name');
    var name = nameEl ? nameEl.value.trim() : '';
    if (!name) {
      if (nameEl && nameEl.focus) nameEl.focus();
      return;
    }
    var stdio = mcpAddTransport() === 'stdio';
    var commandEl = document.getElementById('mcp-add-command');
    var argsEl = document.getElementById('mcp-add-args');
    var urlEl = document.getElementById('mcp-add-url');
    var spec = { name: name, transport: mcpAddTransport() };
    if (stdio) {
      spec.command = commandEl ? commandEl.value.trim() : '';
      spec.args = argsEl
        ? argsEl.value.split('\\n').map(function(line) { return line.trim(); }).filter(Boolean)
        : [];
    } else {
      spec.url = urlEl ? urlEl.value.trim() : '';
    }
    var envEl = document.getElementById('mcp-add-env');
    var env = mcpEnvFromText(envEl ? envEl.value : '');
    if (Object.keys(env).length > 0) spec.env = env;
    vscode.postMessage({ type: 'addMcpServer', spec: spec });
    closeMcpAddDialog();
  }

  function openMcpAddDialog() {
    var overlay = document.getElementById('mcp-add-overlay');
    if (!overlay) return;
    var e = __wvEscapeHtml;
    var html = '<div class="task-create-panel mcp-panel">';
    html += '<div class="task-create-header">';
    html += '<h3>' + e(__i18n.mcpAddTitle) + '</h3>';
    html += '<button class="close-btn mcp-add-close" type="button">\u2715</button></div>';
    html += '<div class="task-create-body mcp-add-body">';
    html += '<button type="button" class="mcp-paste-toggle" id="mcp-paste-toggle">' + e(__i18n.mcpPasteJson) + '</button>';
    html += '<div id="mcp-paste-body" hidden>';
    html += '<textarea id="mcp-paste-json" rows="5"></textarea>';
    html += '<div class="mcp-paste-error" id="mcp-paste-error" hidden></div>';
    html += '<button type="button" class="detail-action-btn mcp-paste-fill" id="mcp-paste-fill">' + e(__i18n.mcpPasteFill) + '</button>';
    html += '</div>';
    html += '<label class="mcp-field"><span>' + e(__i18n.mcpFieldName) + '</span>';
    html += '<input type="text" id="mcp-add-name" placeholder="my-server" /></label>';
    html += '<label class="mcp-field"><span>' + e(__i18n.mcpFieldTransport) + '</span>';
    html += '<select id="mcp-add-transport">';
    html += '<option value="stdio">stdio</option><option value="http">http</option><option value="sse">sse</option>';
    html += '</select></label>';
    html += '<label class="mcp-field" id="mcp-add-command-field"><span>' + e(__i18n.mcpFieldCommand) + '</span>';
    html += '<input type="text" id="mcp-add-command" placeholder="npx" /></label>';
    html += '<label class="mcp-field" id="mcp-add-args-field"><span>' + e(__i18n.mcpFieldArgs) + '</span>';
    html += '<textarea id="mcp-add-args" rows="3" placeholder="-y\\n@scope/mcp-server"></textarea></label>';
    html += '<label class="mcp-field" id="mcp-add-url-field" hidden><span>' + e(__i18n.mcpFieldUrl) + '</span>';
    html += '<input type="text" id="mcp-add-url" placeholder="https://" /></label>';
    html += '<label class="mcp-field" id="mcp-add-env-field"><span>' + e(__i18n.mcpFieldEnv) + '</span>';
    html += '<textarea id="mcp-add-env" rows="2" placeholder="API_KEY=your-key"></textarea></label>';
    html += '<div class="mcp-suggestions"><div class="mcp-suggestions-title">' + e(__i18n.mcpSuggested) + '</div>';
    for (var i = 0; i < MCP_RECOMMENDATIONS.length; i++) {
      html += '<button type="button" class="mcp-suggestion" data-mcp-suggestion="' + i + '" title="' +
        e(MCP_RECOMMENDATIONS[i].label) + '">' + e(MCP_RECOMMENDATIONS[i].id) + '</button>';
    }
    html += '</div></div>';
    html += '<div class="task-create-footer">';
    html += '<button class="detail-action-btn mcp-add-cancel" type="button">' + e(__i18n.mcpCancel) + '</button>';
    html += '<button class="detail-action-btn mcp-add-submit" type="button">' + e(__i18n.mcpAddSubmit) + '</button>';
    html += '</div></div>';
    overlay.innerHTML = html;
    overlay.style.display = 'flex';
    // A half-filled form must survive a press that slips off the panel — the
    // release alone would otherwise read as a click on the backdrop.
    var backdropClicked = __wvBackdropClickGuard(overlay);
    overlay.onclick = function(event) {
      var target = event.target;
      if (backdropClicked(event) ||
          (target.closest && (target.closest('.mcp-add-close') || target.closest('.mcp-add-cancel')))) {
        closeMcpAddDialog();
        return;
      }
      var pasteToggle = target.closest && target.closest('.mcp-paste-toggle');
      if (pasteToggle) {
        var pasteBody = document.getElementById('mcp-paste-body');
        if (pasteBody) {
          pasteBody.hidden = !pasteBody.hidden;
          pasteToggle.classList.toggle('open', !pasteBody.hidden);
        }
        return;
      }
      if (target.closest && target.closest('.mcp-paste-fill')) {
        applyMcpPasteJson();
        return;
      }
      var suggestion = target.closest && target.closest('[data-mcp-suggestion]');
      if (suggestion) {
        applyMcpSuggestion(Number(suggestion.getAttribute('data-mcp-suggestion')));
        return;
      }
      if (target.closest && target.closest('.mcp-add-submit')) submitMcpAddDialog();
    };
    var pasteArea = document.getElementById('mcp-paste-json');
    if (pasteArea) {
      pasteArea.setAttribute('placeholder',
        '{\\n  "mcpServers": {\\n    "my-server": {\\n      "command": "npx", "args": ["-y", "pkg"],\\n      "env": {"API_KEY": "key"}\\n    }\\n  }\\n}}');
    }
    var transport = document.getElementById('mcp-add-transport');
    if (transport) transport.addEventListener('change', syncMcpAddFields);
    syncMcpAddFields();
    var nameInput = document.getElementById('mcp-add-name');
    if (nameInput) nameInput.focus();
    // Assigned rather than added: the overlay outlives the dialog, and a
    // handler registered per open would pile up on it.
    overlay.onkeydown = function(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMcpAddDialog();
      }
    };
  }

  // ── MCP imports dialog ──
  function closeMcpImportsDialog() {
    mcpImportsOpen = false;
    var overlay = document.getElementById('mcp-imports-overlay');
    if (!overlay) return;
    overlay.style.display = 'none';
    overlay.innerHTML = '';
    overlay.onclick = null;
  }

  function openMcpImportsDialog() {
    var overlay = document.getElementById('mcp-imports-overlay');
    if (!overlay) return;
    mcpImportsOpen = true;
    overlay.style.display = 'flex';
    renderMcpImports();
    vscode.postMessage({ type: 'refreshMcpImports' });
  }

  function mcpImportCard(candidate) {
    var e = __wvEscapeHtml;
    var blocked = !!candidate.hard_blocked;
    var conflict = !!candidate.conflict;
    var html = '<div class="mcp-import-card">';
    html += '<div class="task-header"><span class="task-title">' + e(candidate.name) + '</span>';
    html += '<span class="skill-badge">' + e(candidate.source_kind) + '</span>';
    if (blocked) html += '<span class="skill-badge mcp-badge-warn">' + e(__i18n.mcpImportBlocked) + '</span>';
    if (conflict) html += '<span class="skill-badge mcp-badge-warn">' + e(__i18n.mcpImportConflict) + '</span>';
    html += '</div>';
    html += '<div class="task-meta mcp-command" title="' + e(candidate.source_path) + '">' + e(candidate.source_path) + '</div>';
    html += '<div class="task-meta">' + e(candidate.transport) + ' \u00B7 ' + e(candidate.destination) + '</div>';
    var credentials = (candidate.env_keys || []).concat(candidate.header_keys || []);
    if (credentials.length > 0) {
      html += '<div class="task-meta">' + e(credentials.join(', ')) + '</div>';
    }
    html += '<div class="task-actions">';
    // Approve is refused for a source that is disabled, or whose name is
    // already taken — the engine refuses those, and it says so here rather than
    // after the click. Decline stays live in both cases: declining one is a
    // real decision (it is remembered until the source changes), and a reader
    // who does not want it should not have to leave it unanswered forever.
    html += '<button type="button" class="detail-action-btn mcp-import-approve"' +
      ' data-mcp-import-id="' + e(candidate.id) + '"' +
      ' data-mcp-import-hash="' + e(candidate.content_hash) + '"' +
      (blocked || conflict ? ' disabled' : '') + '>' + e(__i18n.mcpApprove) + '</button>';
    html += '<button type="button" class="detail-action-btn mcp-import-decline"' +
      ' data-mcp-import-id="' + e(candidate.id) + '"' +
      ' data-mcp-import-hash="' + e(candidate.content_hash) + '">' + e(__i18n.mcpDecline) + '</button>';
    html += '</div></div>';
    return html;
  }

  /** Paint the import review.
   *
   *  Called with a payload when the engine answers and without one when the
   *  dialog needs repainting from what is already known — the overlay only
   *  exists while it is open, so a payload arriving after it was closed is
   *  kept in mcpImportsState and shown on the next open. */
  function renderMcpImports(payload) {
    if (payload) {
      mcpImportsState = {
        candidates: payload.candidates || [],
        problems: payload.problems || [],
        loaded: true,
      };
    }
    if (!mcpImportsOpen) return;
    var overlay = document.getElementById('mcp-imports-overlay');
    if (!overlay) return;
    var e = __wvEscapeHtml;
    var html = '<div class="task-create-panel mcp-panel">';
    html += '<div class="task-create-header">';
    html += '<h3>' + e(__i18n.mcpImportsTitle) + '</h3>';
    html += '<button class="close-btn mcp-imports-close" type="button">\u2715</button></div>';
    html += '<div class="task-create-body mcp-imports-body">';
    if (!mcpImportsState.loaded) {
      html += '<div class="mcp-tools-note">\u2026</div>';
    } else if (mcpImportsState.candidates.length === 0) {
      html += '<div class="mcp-tools-note">' + e(__i18n.mcpImportsEmpty) + '</div>';
    } else {
      for (var i = 0; i < mcpImportsState.candidates.length; i++) {
        html += mcpImportCard(mcpImportsState.candidates[i]);
      }
    }
    var problems = mcpImportsState.problems || [];
    if (problems.length > 0) {
      html += '<div class="mcp-tools-error">' + e(__i18n.mcpImportsProblems) + '</div>';
      for (var p = 0; p < problems.length; p++) {
        html += '<div class="mcp-tools-note">' + e(problems[p].source_kind + ': ' + problems[p].message) + '</div>';
      }
    }
    html += '</div></div>';
    overlay.innerHTML = html;
    var backdropClicked = __wvBackdropClickGuard(overlay);
    overlay.onclick = function(event) {
      var target = event.target;
      if (backdropClicked(event) || (target.closest && target.closest('.mcp-imports-close'))) {
        closeMcpImportsDialog();
        return;
      }
      var approve = target.closest && target.closest('.mcp-import-approve');
      var decline = target.closest && target.closest('.mcp-import-decline');
      var button = approve || decline;
      if (!button || button.disabled) return;
      vscode.postMessage({
        type: 'decideMcpImport',
        id: button.getAttribute('data-mcp-import-id'),
        contentHash: button.getAttribute('data-mcp-import-hash'),
        decision: approve ? 'approve' : 'decline',
      });
    };
    // Assigned rather than added: the overlay outlives the dialog, and a
    // handler registered per open would pile up on it.
    overlay.onkeydown = function(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMcpImportsDialog();
      }
    };
  }

  // ── Render Agent Runs ──
  function renderAgents(runs) {
    var container = document.getElementById('tab-agents');
    if (!container) return;
    container.innerHTML = '';
    if (!runs || runs.length === 0) {
      var el = document.createElement('div');
      el.className = 'work-empty';
      el.innerHTML = '<div class="work-empty-icon">\\uD83E\\uDD16</div><div class="work-empty-text">' + __wvEscapeHtml(__i18n.noAgentRuns) + '</div>';
      container.appendChild(el);
      return;
    }
    // Sort: running first, then by updated_at desc
    var sorted = runs.slice().sort(function(a, b) {
      var aActive = agentIsLive(a.status) ? 0 : 1;
      var bActive = agentIsLive(b.status) ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      return (b.updated_at_ms || 0) - (a.updated_at_ms || 0);
    });
    for (var i = 0; i < sorted.length; i++) {
      var r = sorted[i];
      var spec = r.spec || {};
      var card = document.createElement('div');
      card.className = 'agent-card' + (agentIsRunning(r.status) ? ' agent-active' : '');
      var icon = agentStatusIcon(r.status);
      var statusClass = agentStatusClass(r.status);
      var statusLabel = agentStatusLabel(r.status);
      var objective = (spec.objective || r.spec.run_id || '').slice(0, 60);
      var role = spec.role || '';
      var model = spec.model || '';
      var steps = r.steps_taken || 0;
      var html =
        '<div class="agent-header">' +
          '<span class="agent-status-icon ' + statusClass + '">' + icon + '</span>' +
          '<span class="agent-objective">' + __wvEscapeHtml(objective) + '</span>' +
        '</div>' +
        '<div class="agent-meta">' +
          '<span class="agent-status-badge ' + statusClass + '">' + __wvEscapeHtml(statusLabel) + '</span>';
      if (role) {
        html += ' <span class="agent-role-badge">' + __wvEscapeHtml(role) + '</span>';
      }
      html += ' <span class="agent-model-badge">' + __wvEscapeHtml(model) + '</span>';
      html += '</div>';
      // Steps & tokens
      var tokenUsage = formatAgentTokenUsage(r.usage);
      html += '<div class="agent-detail">';
      html += __i18n.agentSteps + ': ' + steps;
      if (tokenUsage) {
        html += ' \\u00B7 ' + __i18n.agentUsage + ': ' + __wvEscapeHtml(tokenUsage);
      }
      html += '</div>';
      // Run time — the clock moment this agent started running and how long
      // it has been at it.
      var runTime = formatAgentRunTime(r);
      if (runTime) {
        html += '<div class="agent-detail agent-runtime">' + __wvEscapeHtml(runTime) + '</div>';
      }
      // Result or error
      if (r.status === 'completed' && r.result_summary) {
        html += '<div class="agent-result">' + __wvEscapeHtml(r.result_summary.slice(0, 120)) + '</div>';
      }
      if ((r.status === 'failed' || r.status === 'interrupted') && r.error) {
        html += '<div class="agent-error-text">' + __wvEscapeHtml(r.error.slice(0, 120)) + '</div>';
      }
      // Artifacts
      if (r.artifacts && r.artifacts.length > 0) {
        html += '<div class="agent-artifacts">';
        for (var ai = 0; ai < r.artifacts.length && ai < 3; ai++) {
          var art = r.artifacts[ai];
          var artPath = (art.path || '').split('/').pop() || art.path || '';
          html += '<span class="agent-artifact-chip">' + __wvEscapeHtml(artPath) + '</span>';
        }
        if (r.artifacts.length > 3) {
          html += '<span class="agent-artifact-more">+' + (r.artifacts.length - 3) + '</span>';
        }
        html += '</div>';
      }
      card.innerHTML = html;
      (function(runData) {
        card.addEventListener('click', function(e) {
          if (e.target.tagName === 'BUTTON') return;
          var runId = runData.spec && (runData.spec.run_id || runData.spec.worker_id);
          // The card the reader clicked is also the record to show. Sent along
          // because a finished run is age-evicted from the runtime's ledger
          // while its card stays on screen, and the detail should still open.
          vscode.postMessage({ type: 'showAgentSessions', runId: runId || '', run: runData });
        });
      })(r);
      container.appendChild(card);
    }
  }

  // ── Render Work ──
  // The panel's first slot (#work-goal) is the goal control plane, owned by the
  // goal module; this renders the body below it. The goal is deliberately not
  // repeated here.
  function renderWork() {
    var container = document.getElementById('work-body');
    if (!container) return;
    container.innerHTML = '';
    var hasContent = workState.checklist.length > 0 || workState.strategy.length > 0;
    if (!hasContent) {
      var el = document.createElement('div');
      el.className = 'work-empty';
      el.innerHTML = '<div class="work-empty-icon">&#9668;&#65039;</div><div class="work-empty-text">' + __wvEscapeHtml(__i18n.noActiveWork) + '</div>';
      container.appendChild(el);
      return;
    }
    // ── Checklist ──
    if (workState.checklist.length > 0) {
      var section = document.createElement('div');
      section.className = 'work-section';
      var html = '<div class="work-section-title"><span class="work-section-title-icon">\\u2611</span>' + __wvEscapeHtml(__i18n.checklist);
      if (workState.checklistCompletionPct > 0) {
        var pct = Number(workState.checklistCompletionPct);
        var pctStr = __i18n.completionPct.replace('{n}', String(pct));
        html += ' <span class="work-section-subtitle">' + __wvEscapeHtml(pctStr) + '</span>';
      }
      html += '</div>';
      // Progress bar
      if (workState.checklistCompletionPct > 0) {
        var pct = Number(workState.checklistCompletionPct);
        var fillClass = pct >= 100 ? 'completed' : pct >= 40 ? 'in-progress' : 'partial';
        html += '<div class="work-progress-bar-bg"><div class="work-progress-bar-fill ' + fillClass + '" data-progress-pct="' + pct + '"></div></div>';
      }
      for (var ci = 0; ci < workState.checklist.length; ci++) {
        var item = workState.checklist[ci];
        var icon = item.status === 'completed' ? '\\u2713' : item.status === 'in_progress' ? '\\u27F3' : '\\u25CB';
        var itemClass = 'work-checklist-item' + (item.status === 'completed' ? ' completed' : '') + (item.status === 'in_progress' ? ' in-progress' : '');
        html += '<div class="' + itemClass + '"><span class="work-checklist-icon">' + icon + '</span><span class="work-checklist-text">' + __wvEscapeHtml(item.content) + '</span></div>';
      }
      section.innerHTML = html;
      section.querySelectorAll('.work-progress-bar-fill[data-progress-pct]').forEach(function(fillEl) {
        var pctAttr = fillEl.getAttribute('data-progress-pct');
        if (pctAttr) fillEl.style.width = pctAttr + '%';
      });
      container.appendChild(section);
    }
    // ── Strategy Steps ──
    if (workState.strategy.length > 0) {
      var section = document.createElement('div');
      section.className = 'work-section';
      var html = '<div class="work-section-title"><span class="work-section-title-icon">\\uD83D\\uDCD0</span>' + __wvEscapeHtml(__i18n.strategy) + '</div>';
      for (var si = 0; si < workState.strategy.length; si++) {
        var step = workState.strategy[si];
        var icon = step.status === 'completed' ? '\\u2713' : step.status === 'in_progress' ? '\\u27F3' : '\\u25CB';
        var stepClass = 'work-strategy-step' + (step.status === 'completed' ? ' completed' : '') + (step.status === 'in_progress' ? ' in-progress' : '');
        html += '<div class="' + stepClass + '"><span class="work-strategy-icon">' + icon + '</span><span class="work-strategy-text">' + __wvEscapeHtml(step.text) + '</span></div>';
      }
      section.innerHTML = html;
      container.appendChild(section);
    }
  }

  // ── Render Changes ──
  /** One path, one spelling: mirror the extension's own path normalisation, so
   *  the file count cannot double-count a path written with backslashes. */
  function normalizeChangePath(filePath) {
    return String(filePath === undefined || filePath === null ? '' : filePath).replace(/\\\\/g, '/').replace(/\\/+$/, '');
  }

  /** How many distinct files the change list touches.
   *
   *  The panel lists one row per recorded change, so a file edited three times
   *  is three rows; the header also reports the file count, which is the number
   *  a reader asking "what did this turn touch" actually wants. */
  function countChangedFiles(changes) {
    // A prototype-less map, not a plain object: a file can be called
    // "constructor" or "toString", and those read as already-seen on a bare
    // object literal. (This block is a template literal: no backticks here.)
    var seen = Object.create(null);
    var count = 0;
    for (var i = 0; i < changes.length; i++) {
      var path = normalizeChangePath(changes[i].filePath);
      if (!path || seen[path]) continue;
      seen[path] = true;
      count++;
    }
    return count;
  }

  /** One change row. Shared by the grouped and the flat list so a row can only
   *  ever be spelled one way — the Locate identity it carries is what keeps a
   *  file changed twice from scrolling to the wrong card. */
  function changeRowHtml(fc) {
    var changeIcon = fc.changeType === 'created' ? 'A' : fc.changeType === 'deleted' ? 'D' : 'M';
    var changeTypeLabel = fc.changeType === 'created' ? __i18n.fileCreated : fc.changeType === 'deleted' ? __i18n.fileDeleted : __i18n.fileModified;
    var shortP = fc.filePath.replace(/\\\\/g, '/').split('/').slice(-3).join('/');
    var displayPath = fc.filePath.replace(/\\\\/g, '/').split('/').length > 3 ? '\u2026/' + shortP : fc.filePath;
    // A key that belongs to the change, not to this draw. The panel re-renders
    // on every detected change and now holds every turn's diffs, so a key
    // minted per render would leave a copy of every diff behind on each one —
    // and a key reused by two rows would open the wrong patch.
    //
    // The path and the change's own index already identify it: the host numbers
    // diffs per file, in order, so no two diff-bearing records share the pair.
    // The call id is appended only to keep two rows apart in a payload that
    // breaks that (one call reporting changes to two files, both at index 0).
    var diffKey = 'k:' + normalizeChangePath(fc.filePath) +
      ':' + (fc.changeIndex === undefined || fc.changeIndex === null ? 'x' : fc.changeIndex) +
      ':' + (fc.callId || '-');
    if (fc.diff) _diffStore.set(diffKey, fc.diff);
    var html = '<div class="change-item change-type-' + fc.changeType + '">';
    html += '<span class="change-badge change-badge-' + fc.changeType + '" title="' + __wvEscapeHtml(changeTypeLabel) + '">' + changeIcon + '</span>';
    html += '<span class="change-path" title="' + __wvEscapeHtml(fc.filePath) + '">' + __wvEscapeHtml(displayPath) + '</span>';
    if (fc.addedLines > 0 || fc.removedLines > 0) {
      html += '<span class="change-stats">';
      if (fc.addedLines > 0) html += '<span class="change-added">+' + fc.addedLines + '</span>';
      if (fc.removedLines > 0) html += '<span class="change-removed">-' + fc.removedLines + '</span>';
      html += '</span>';
    }
    html += '<span class="change-actions">';
    if (fc.diff) {
      html += '<button class="change-btn change-view-diff" data-file-path="' + __wvEscapeHtml(fc.filePath) + '" data-diff-key="' + __wvEscapeHtml(diffKey) + '" data-change-index="' + (fc.changeIndex !== undefined ? fc.changeIndex : '') + '" title="' + __wvEscapeHtml(__i18n.viewDiffTooltip) + '">Diff</button>';
    } else if (fc.addedLines > 0 || fc.removedLines > 0) {
      // A change whose size is known but whose patch is not: the runtime issued
      // no diff for it and the file has moved on since, so the recorded edit
      // cannot be placed. The counts stay — they describe the edit itself — and
      // the action stays too, disabled and saying why. A row showing +18 -11
      // with no Diff at all read as a missing button rather than as a patch
      // that could not be rebuilt.
      html += '<button class="change-btn change-view-diff is-unavailable" aria-disabled="true" data-disabled="true" data-tooltip="' + __wvEscapeHtml(__i18n.diffUnavailableTooltip) + '">Diff</button>';
    }
    if (fc.changeType !== 'deleted') {
      html += '<button class="change-btn change-open-file" data-file-path="' + __wvEscapeHtml(fc.filePath) + '" title="' + __wvEscapeHtml(__i18n.openFileTooltip) + '">Open</button>';
    }
    // Locate, not open: this change also has a card in the stream, inside the
    // tool call that made it, and that card is the context this row only
    // summarizes. The row carries the same identity the card does (see
    // revealFileChangeCard), so one file changing several times cannot send
    // the reader to the wrong change.
    html += '<button class="change-btn change-goto-card" data-file-path="' + __wvEscapeHtml(fc.filePath) + '" data-change-index="' + (fc.changeIndex !== undefined && fc.changeIndex !== null ? fc.changeIndex : '') + '" data-call-id="' + __wvEscapeHtml(fc.callId || '') + '" title="' + __wvEscapeHtml(__i18n.locateChangeTooltip) + '">' + __wvEscapeHtml(__i18n.locateChange) + '</button>';
    html += '</span>';
    html += '</div>';
    return html;
  }

  /** The changes of one turn, in the order they were recorded. */
  function changesOfTurn(turnIndex) {
    var own = [];
    for (var i = 0; i < changesState.length; i++) {
      if (changesState[i].turnIndex === turnIndex) own.push(changesState[i]);
    }
    return own;
  }

  /** How many shell commands the session's turns ran, as far as this panel was
   *  told. Zero is the ordinary case, and it is also the answer for a panel
   *  fed by a host that does not count them. */
  function countShellCommands() {
    var total = 0;
    for (var i = 0; i < changeTurnsState.length; i++) {
      total += changeTurnsState[i].shellCommands || 0;
    }
    return total;
  }

  /** The per-turn reading a group header carries: how many changes, and the
   *  line delta. The file count stays in the session-wide summary — a header
   *  is read at a glance, and four numbers at a glance is three too many. */
  function turnMetaLabel(changes) {
    var added = 0, removed = 0;
    for (var i = 0; i < changes.length; i++) {
      added += changes[i].addedLines || 0;
      removed += changes[i].removedLines || 0;
    }
    var parts = [__i18n.changesCount.replace('{n}', String(changes.length))];
    if (added > 0 || removed > 0) parts.push('+' + added + ' -' + removed);
    return parts.join(' \u00B7 ');
  }

  /** Forget folds that name a turn this payload no longer lists.
   *
   *  The map is keyed by the turn's ordinal, which is per-session, so a fold can
   *  outlive its turn and (for the same ordinal in a later session) outlive its
   *  session. Pruning bounds the map and keeps it honest about what is on
   *  screen; a fold inherited by another session's same-numbered turn is left
   *  alone, because nothing in the payload tells the two sessions apart and a
   *  section that stays folded is not worth a session id on the wire. */
  function pruneCollapsedChangeTurns() {
    var live = Object.create(null);
    for (var i = 0; i < changeTurnsState.length; i++) {
      live[String(changeTurnsState[i].index)] = true;
    }
    for (var key in collapsedChangeTurns) {
      if (!live[key]) delete collapsedChangeTurns[key];
    }
  }

  /** Whether every change can be placed in a published group.
   *
   *  If one cannot — a host that names turns but forgets to mark a change, or a
   *  group the extension dropped while a change still points at it — the list is
   *  drawn flat. An ungrouped row is a smaller problem than a row the panel
   *  silently drops, and this is the only place that can be decided. */
  function canGroupByTurn() {
    if (!changeTurnsState || changeTurnsState.length === 0) return false;
    var known = Object.create(null);
    for (var i = 0; i < changeTurnsState.length; i++) {
      known[String(changeTurnsState[i].index)] = true;
    }
    for (var j = 0; j < changesState.length; j++) {
      var index = changesState[j].turnIndex;
      if (index === undefined || index === null || !known[String(index)]) return false;
    }
    return true;
  }

  function renderChanges() {
    var container = document.getElementById('tab-changes');
    if (!container) return;
    container.innerHTML = '';
    // NOTE: Do NOT clear _diffStore here. Message cards in the stream share
    // this store; clearing it invalidates their diff keys (especially during
    // real-time inference where fileChangeDetected is sent before
    // refreshWorkPanel). It is cleared on loadHistory/clearChat instead.
    // A session can list no changes at all and still have something to say:
    // a turn that ran shell commands is reported for what this panel cannot
    // see (see the panel hint below), so only a payload with neither changes
    // nor a shell count is genuinely empty.
    var shellCommandTotal = countShellCommands();
    if ((!changesState || changesState.length === 0) && shellCommandTotal === 0) {
      changeTurnsState = [];
      collapsedChangeTurns = Object.create(null);
      var el = document.createElement('div');
      el.className = 'work-empty';
      el.innerHTML = '<div class="work-empty-icon">\\uD83D\\uDCC4</div><div class="work-empty-text">' + __wvEscapeHtml(__i18n.noFileChanges) + '</div>';
      container.appendChild(el);
      return;
    }
    // Summary header. Entries are changes, not files: a file edited three
    // times is three rows, each with its own diff and its own revert target.
    var header = document.createElement('div');
    header.className = 'work-section';
    var createdCount = 0, modifiedCount = 0, deletedCount = 0;
    var totalAdded = 0, totalRemoved = 0;
    for (var si = 0; si < changesState.length; si++) {
      if (changesState[si].changeType === 'created') createdCount++;
      else if (changesState[si].changeType === 'deleted') deletedCount++;
      else modifiedCount++;
      totalAdded += changesState[si].addedLines || 0;
      totalRemoved += changesState[si].removedLines || 0;
    }
    var fileCount = countChangedFiles(changesState);
    var summaryParts = [];
    if (createdCount > 0) summaryParts.push('<span class="change-summary-item change-summary-created">' + createdCount + ' ' + __wvEscapeHtml(__i18n.fileCreated) + '</span>');
    if (modifiedCount > 0) summaryParts.push('<span class="change-summary-item change-summary-modified">' + modifiedCount + ' ' + __wvEscapeHtml(__i18n.fileModified) + '</span>');
    if (deletedCount > 0) summaryParts.push('<span class="change-summary-item change-summary-deleted">' + deletedCount + ' ' + __wvEscapeHtml(__i18n.fileDeleted) + '</span>');
    if (totalAdded > 0 || totalRemoved > 0) {
      summaryParts.push('<span class="change-summary-item change-summary-lines"><span class="change-added">+' + totalAdded + '</span> <span class="change-removed">-' + totalRemoved + '</span></span>');
    }
    // The two readings side by side: how many change records are listed, and
    // how many distinct files those records touch. This header covers the whole
    // session; each group below carries its own turn's reading.
    var countLabel = __i18n.changesCount.replace('{n}', String(changesState.length)) +
      ' \\u00B7 ' + __i18n.filesCount.replace('{n}', String(fileCount));
    header.innerHTML = '<div class="work-section-title"><span class="work-section-title-icon">\\uD83D\\uDCC1</span>' + __wvEscapeHtml(__i18n.fileChanges) + ' <span class="work-section-subtitle">(' + __wvEscapeHtml(countLabel) + ')</span></div><div class="change-summary-row">' + summaryParts.join(' ') + '</div>';
    // The header is the counts and nothing else.
    container.appendChild(header);

    // Change list
    var list = document.createElement('div');
    list.className = 'work-section change-list';

    if (!canGroupByTurn()) {
      // No turn grouping was published (an older host, or a caller that only
      // sets the change list), or a change cannot be placed in one: a single
      // flat list, as before. Folds cannot be drawn here, and the turns they
      // name are gone: drop them rather than let them come back later.
      collapsedChangeTurns = Object.create(null);
      var flat = '';
      for (var fi = 0; fi < changesState.length; fi++) flat += changeRowHtml(changesState[fi]);
      list.innerHTML = flat;
    } else {
      // One group per turn, oldest first, so the list reads like the
      // conversation. Turns with changes are drawn, and so are turns that ran
      // shell commands: a turn whose edits all came from a script would
      // otherwise read as a turn that changed nothing. A gap in the numbering
      // is honest: the indices are the turns' own ordinals, so "Turn 3" still
      // names the third turn of the conversation.
      pruneCollapsedChangeTurns();
      for (var ti = 0; ti < changeTurnsState.length; ti++) {
        var turn = changeTurnsState[ti];
        var own = changesOfTurn(turn.index);
        var shellCount = turn.shellCommands || 0;
        if (own.length === 0 && shellCount === 0) continue;
        var group = document.createElement('div');
        group.className = 'change-turn-group';
        if (collapsedChangeTurns[String(turn.index)]) group.classList.add('collapsed');
        var turnHeader = document.createElement('div');
        turnHeader.className = 'change-turn-header';
        turnHeader.setAttribute('data-turn-index', String(turn.index));
        var turnTitle = __i18n.changeTurnLabel.replace('{n}', String(turn.index));
        var turnHtml = '<span class="change-turn-arrow">\\u25BE</span>';
        turnHtml += '<span class="change-turn-title">' + __wvEscapeHtml(turnTitle) + '</span>';
        if (turn.label) {
          turnHtml += '<span class="change-turn-preview" title="' + __wvEscapeHtml(turn.label) + '">' + __wvEscapeHtml(turn.label) + '</span>';
        }
        turnHtml += '<span class="change-turn-meta">' + __wvEscapeHtml(turnMetaLabel(own)) + '</span>';
        turnHeader.innerHTML = turnHtml;
        var items = document.createElement('div');
        items.className = 'change-turn-items';
        var rows = '';
        for (var ci = 0; ci < own.length; ci++) rows += changeRowHtml(own[ci]);
        items.innerHTML = rows;
        group.appendChild(turnHeader);
        group.appendChild(items);
        list.appendChild(group);
      }
    }
    container.appendChild(list);

    // Click delegation for the diff / open / locate actions, and for folding a
    // turn's group shut.
    list.addEventListener('click', function(e) {
      var target = e.target;
      var turnHeaderEl = target.closest && target.closest('.change-turn-header');
      if (turnHeaderEl) {
        // A header only ever exists inside a group (see renderChanges), so its
        // parent is that group — nothing else to check, and nothing to drift
        // out of sync with how the group was drawn.
        var groupEl = turnHeaderEl.parentElement;
        var turnIndex = turnHeaderEl.getAttribute('data-turn-index');
        if (groupEl && turnIndex !== null) {
          var folded = groupEl.classList.toggle('collapsed');
          // Remembered so the next render (any detected change re-renders the
          // panel) does not unfold what the reader folded.
          if (folded) collapsedChangeTurns[String(turnIndex)] = true;
          else delete collapsedChangeTurns[String(turnIndex)];
        }
      } else if (target.classList.contains('change-view-diff')) {
        // A disabled one is the row saying its patch could not be rebuilt, not
        // a button waiting to be pressed.
        if (target.getAttribute('aria-disabled') === 'true' || target.getAttribute('data-disabled') === 'true') return;
        var filePath = target.getAttribute('data-file-path');
        var diffKey = target.getAttribute('data-diff-key');
        var changeIdx = target.getAttribute('data-change-index');
        vscode.postMessage({ type: 'openDiff', filePath: filePath, diff: (diffKey ? _diffStore.get(diffKey) : undefined) || undefined, changeIndex: changeIdx !== null && changeIdx !== '' ? parseInt(changeIdx) : undefined });
      } else if (target.classList.contains('change-open-file')) {
        var openPath = target.getAttribute('data-file-path');
        vscode.postMessage({ type: 'openFile', filePath: openPath });
      } else if (target.classList.contains('change-goto-card')) {
        // The card lives in this same document, so this is a scroll rather than
        // a round trip through the extension. The messages module owns the
        // lookup and loads after this one, hence the guard.
        var gotoIndex = target.getAttribute('data-change-index');
        if (window.__wvMessages && window.__wvMessages.revealFileChangeCard) {
          window.__wvMessages.revealFileChangeCard({
            filePath: target.getAttribute('data-file-path'),
            callId: target.getAttribute('data-call-id') || undefined,
            changeIndex: gotoIndex !== null && gotoIndex !== '' ? parseInt(gotoIndex, 10) : undefined
          });
        }
      }
    });
  }

  // ── Task Detail ──
  function closeTaskDetail() {
    var overlay = document.getElementById('task-detail-overlay');
    if (overlay) {
      overlay.style.display = 'none';
      overlay.innerHTML = '';
      overlay.onclick = null;
    }
    vscode.postMessage({ type: 'closeTaskDetail' });
  }

  function showTaskDetail(task) {
    var overlay = document.getElementById('task-detail-overlay');
    if (!overlay) return;
    var statusIcon = taskStatusIcon(task.status);
    var statusClass = taskStatusClass(task.status);
    var duration = task.duration_ms ? (task.duration_ms / 1000).toFixed(1) + 's' : '-';
    var prompt = task.prompt || task.prompt_summary || '';
    var resultText = task.result_summary || '';
    var fullResultText = task.result_detail_content || '';
    var checklistItems = task.checklist && Array.isArray(task.checklist.items) ? task.checklist.items : [];
    var gates = Array.isArray(task.gates) ? task.gates : [];
    var attempts = Array.isArray(task.attempts) ? task.attempts : [];
    var artifacts = Array.isArray(task.artifacts) ? task.artifacts : [];
    var githubEvents = Array.isArray(task.github_events) ? task.github_events : [];
    var pendingApprovals = Array.isArray(task.pending_approvals) ? task.pending_approvals : [];
    var pendingInputs = Array.isArray(task.pending_user_inputs) ? task.pending_user_inputs : [];
    var html = '<div class="task-detail-panel">';
    html += '<button class="close-btn" type="button">\\u2715</button>';
    html += '<h3>' + statusIcon + ' Task ' + __wvEscapeHtml((task.id || '').slice(0, 8)) + '</h3>';
    html += '<div class="detail-actions">';
    html += '<button class="detail-action-btn detail-task-refresh" data-task-id="' + __wvEscapeHtml(task.id || '') + '">' + __wvEscapeHtml(__i18n.taskRefresh || 'Refresh') + '</button>';
    if (task.thread_id) {
      html += '<button class="detail-action-btn detail-task-open-thread" data-thread-id="' + __wvEscapeHtml(task.thread_id) + '">' + __wvEscapeHtml(__i18n.taskOpenThread || 'Open Thread') + '</button>';
    }
    if (taskIsCancelable(task.status)) {
      html += '<button class="detail-action-btn detail-task-cancel" data-task-id="' + __wvEscapeHtml(task.id || '') + '">' + __wvEscapeHtml(__i18n.cancel) + '</button>';
    }
    html += '</div>';
    html += '<div class="detail-section"><div class="detail-label">Status</div><div class="detail-value ' + statusClass + '">' + __wvEscapeHtml(task.status) + '</div></div>';
    html += '<div class="detail-section"><div class="detail-label">Model / Mode</div><div class="detail-value">' + __wvEscapeHtml(task.model) + ' \\u00B7 ' + __wvEscapeHtml(task.mode) + '</div></div>';
    if (task.workspace) {
      html += '<div class="detail-section"><div class="detail-label">Workspace</div><div class="detail-value">' + __wvEscapeHtml(task.workspace) + '</div></div>';
    }
    html += '<div class="detail-section"><div class="detail-label">Created / Started / Ended</div><div class="detail-value">' + __wvEscapeHtml(formatDetailTime(task.created_at)) + ' \\u00B7 ' + __wvEscapeHtml(formatDetailTime(task.started_at)) + ' \\u00B7 ' + __wvEscapeHtml(formatDetailTime(task.ended_at)) + '</div></div>';
    html += '<div class="detail-section"><div class="detail-label">Duration</div><div class="detail-value">' + duration + '</div></div>';
    if (task.runtime_event_count) {
      html += '<div class="detail-section"><div class="detail-label">Runtime Events</div><div class="detail-value">' + __wvEscapeHtml(String(task.runtime_event_count)) + '</div></div>';
    }
    if (task.hunt_verdict) {
      html += '<div class="detail-section"><div class="detail-label">Verdict</div><div class="detail-value">' + __wvEscapeHtml(task.hunt_verdict) + '</div></div>';
    }
    if (task.thread_id || task.turn_id) {
      html += '<div class="detail-section"><div class="detail-label">Thread / Turn</div><div class="detail-value">' + __wvEscapeHtml(task.thread_id || '-') + ' \\u00B7 ' + __wvEscapeHtml(task.turn_id || '-') + '</div></div>';
    }
    html += '<div class="detail-section"><div class="detail-label">Prompt</div><div class="detail-value">' + __wvEscapeHtml(prompt) + '</div></div>';
    if (resultText) {
      html += '<div class="detail-section"><div class="detail-label">Result</div><div class="detail-value result">' + __wvEscapeHtml(resultText) + '</div></div>';
    }
    if (task.result_detail_path) {
      html += '<div class="detail-section"><div class="detail-label">Result Artifact</div><div class="detail-value">' + __wvEscapeHtml(task.result_detail_path) + '</div><div class="detail-actions">' + renderOpenFileButton(task.result_detail_path, 'Open Result File') + '</div></div>';
    }
    if (fullResultText) {
      html += '<div class="detail-section"><div class="detail-label">Full Result</div><div class="detail-value"><div class="markdown">' + simpleMarkdown(fullResultText) + '</div></div>';
      if (task.result_detail_truncated) {
        html += '<div class="detail-subtle">Preview truncated in GUI. Use "Open Result File" for the full artifact.</div>';
      }
      html += '</div>';
    }
    if (task.error) {
      html += '<div class="detail-section"><div class="detail-label">Error</div><div class="detail-value error">' + __wvEscapeHtml(task.error) + '</div></div>';
    }
    if (pendingApprovals.length > 0 || pendingInputs.length > 0) {
      html += '<div class="detail-section"><div class="detail-label">' + __wvEscapeHtml(__i18n.taskAttention || 'Attention') + '</div>';
      if (pendingApprovals.length > 0) {
        html += '<div class="detail-subsection"><div class="detail-sublabel">' + __wvEscapeHtml(__i18n.taskPendingApprovals || 'Pending Approvals') + '</div>';
        for (var pa = 0; pa < pendingApprovals.length; pa++) {
          var approval = pendingApprovals[pa];
          var approvalIdAttr = __wvEscapeHtml(approval.id || '');
          html += '<div class="detail-list-item">';
          html += '<div><strong>' + __wvEscapeHtml(approval.tool_name || 'tool') + '</strong></div>';
          html += '<div class="detail-subtle">' + __wvEscapeHtml(approval.description || approval.intent_summary || '') + '</div>';
          // The same remember box the approval float offers. Allowing with it
          // records a session grant for this tool and its argument class in
          // this conversation — the runtime does not promote the thread, so a
          // later call the grant does not cover still asks, here and everywhere
          // else.
          html += '<label class="approval-remember"><input type="checkbox" class="remember-check" data-approval-id="' + approvalIdAttr + '" /> ' + __wvEscapeHtml(__i18n.approvalRemember) + '</label>';
          // The repository-wide scope, offered the same way here as on the
          // approval float: allowing with this one writes the standing rule
          // for this repo, so a background task stops asking there too.
          html += '<label class="approval-remember"><input type="checkbox" class="remember-repo-check" data-approval-id="' + approvalIdAttr + '" /> ' + __wvEscapeHtml(__i18n.approvalRememberRepo || __i18n.approvalRemember) + '</label>';
          html += '<div class="detail-actions">';
          html += '<button class="detail-action-btn detail-approval-action" data-approval-id="' + approvalIdAttr + '" data-decision="allow">' + __wvEscapeHtml(__i18n.allow) + '</button>';
          html += '<button class="detail-action-btn detail-approval-action" data-approval-id="' + approvalIdAttr + '" data-decision="deny">' + __wvEscapeHtml(__i18n.deny) + '</button>';
          html += '</div></div>';
        }
        html += '</div>';
      }
      if (pendingInputs.length > 0) {
        html += '<div class="detail-subsection"><div class="detail-sublabel">' + __wvEscapeHtml(__i18n.taskPendingInputs || 'Pending Inputs') + '</div>';
        for (var pu = 0; pu < pendingInputs.length; pu++) {
          var pending = pendingInputs[pu];
          var questions = pending.request && Array.isArray(pending.request.questions) ? pending.request.questions : [];
          html += '<div class="detail-list-item">';
          for (var pq = 0; pq < questions.length; pq++) {
            var question = questions[pq];
            html += '<div><strong>' + __wvEscapeHtml(question.header || '') + '</strong></div>';
            html += '<div class="detail-subtle">' + __wvEscapeHtml(question.question || '') + '</div>';
            html += '<div class="detail-option-list">';
            for (var po = 0; po < (question.options || []).length; po++) {
              var option = question.options[po];
              html += '<button class="detail-action-btn detail-user-input-option" data-input-id="' + __wvEscapeHtml(pending.id || '') + '" data-question-id="' + __wvEscapeHtml(question.id || '') + '" data-option-idx="' + po + '" data-option-label="' + __wvEscapeHtml(option.label || '') + '">' + __wvEscapeHtml(option.label || '') + ': ' + __wvEscapeHtml(option.description || '') + '</button>';
            }
            html += '</div>';
          }
          html += '<div class="detail-actions">';
          html += '<button class="detail-action-btn detail-user-input-cancel" data-input-id="' + __wvEscapeHtml(pending.id || '') + '">' + __wvEscapeHtml(__i18n.cancel || 'Cancel') + '</button>';
          if (task.thread_id) {
            html += '<button class="detail-action-btn detail-task-open-thread" data-thread-id="' + __wvEscapeHtml(task.thread_id) + '">' + __wvEscapeHtml(__i18n.taskContinueInThread || 'Continue in thread') + '</button>';
          }
          html += '</div></div>';
        }
        html += '</div>';
      }
      html += '</div>';
    }
    if (checklistItems.length > 0) {
      html += '<div class="detail-section"><div class="detail-label">Checklist</div>';
      if (typeof task.checklist.completion_pct === 'number') {
        html += '<div class="detail-subtle">Completion: ' + __wvEscapeHtml(String(task.checklist.completion_pct)) + '%</div>';
      }
      for (var ci = 0; ci < checklistItems.length; ci++) {
        var item = checklistItems[ci];
        html += '<div class="detail-list-item"><span class="detail-chip">' + __wvEscapeHtml(item.status || 'pending') + '</span> ' + __wvEscapeHtml(item.content || '') + '</div>';
      }
      html += '</div>';
    }
    if (task.tool_calls && task.tool_calls.length > 0) {
      html += '<div class="detail-section"><div class="detail-label">Tool Calls (' + task.tool_calls.length + ')</div>';
      for (var tci = 0; tci < task.tool_calls.length; tci++) {
        var tc = task.tool_calls[tci];
        var tcStatus = taskToolStatusIcon(tc.status);
        var tcDur = tc.duration_ms ? ' (' + (tc.duration_ms / 1000).toFixed(1) + 's)' : '';
        html += '<div class="tool-call-item">' + tcStatus + ' ' + __wvEscapeHtml(tc.name) + tcDur;
        if (tc.input_summary) html += '<div class="tool-call-subtle">In: ' + __wvEscapeHtml(tc.input_summary) + '</div>';
        if (tc.output_summary) html += '<div class="tool-call-subtle">Out: ' + __wvEscapeHtml(tc.output_summary) + '</div>';
        if (tc.detail_path || tc.patch_ref) {
          html += '<div class="detail-actions">';
          html += renderOpenFileButton(tc.detail_path, 'Open Detail');
          html += renderOpenFileButton(tc.patch_ref, 'Open Patch');
          html += '</div>';
        }
        html += '</div>';
      }
      html += '</div>';
    }
    if (task.timeline && task.timeline.length > 0) {
      html += '<div class="detail-section"><div class="detail-label">Timeline</div>';
      for (var ti = 0; ti < task.timeline.length; ti++) {
        var entry = task.timeline[ti];
        var time = entry.timestamp ? formatDetailTime(entry.timestamp) : '';
        html += '<div class="timeline-item">[' + __wvEscapeHtml(time) + '] ' + __wvEscapeHtml(timelineKindLabel(entry.kind)) + ': ' + __wvEscapeHtml(entry.summary || '');
        if (entry.detail_path) {
          html += '<div class="detail-actions">' + renderOpenFileButton(entry.detail_path, 'Open Detail') + '</div>';
        }
        html += '</div>';
      }
      html += '</div>';
    }
    if (gates.length > 0) {
      html += '<div class="detail-section"><div class="detail-label">Verification Gates (' + gates.length + ')</div>';
      for (var gi = 0; gi < gates.length; gi++) {
        var gate = gates[gi];
        html += '<div class="detail-list-item">';
        html += '<div><span class="detail-chip">' + __wvEscapeHtml(gate.status || 'unknown') + '</span> <strong>' + __wvEscapeHtml(gate.gate || 'gate') + '</strong> \\u00B7 ' + __wvEscapeHtml(gate.summary || '') + '</div>';
        html += '<div class="detail-subtle">' + __wvEscapeHtml(gate.command || '') + '</div>';
        html += '<div class="detail-subtle">cwd: ' + __wvEscapeHtml(gate.cwd || '') + '</div>';
        if (gate.log_path) {
          html += '<div class="detail-actions">' + renderOpenFileButton(gate.log_path, 'Open Log') + '</div>';
        }
        html += '</div>';
      }
      html += '</div>';
    }
    if (attempts.length > 0) {
      html += '<div class="detail-section"><div class="detail-label">Attempts (' + attempts.length + ')</div>';
      for (var ai = 0; ai < attempts.length; ai++) {
        var attempt = attempts[ai];
        html += '<div class="detail-list-item">';
        html += '<div><span class="detail-chip">' + __wvEscapeHtml(attempt.selected ? 'selected' : 'candidate') + '</span> Attempt ' + __wvEscapeHtml(String(attempt.attempt_index)) + '/' + __wvEscapeHtml(String(attempt.attempt_count)) + '</div>';
        html += '<div>' + __wvEscapeHtml(attempt.summary || '') + '</div>';
        if (attempt.changed_files && attempt.changed_files.length > 0) {
          html += '<div class="detail-subtle">Files: ' + __wvEscapeHtml(attempt.changed_files.slice(0, 6).join(', '));
          if (attempt.changed_files.length > 6) html += ' …';
          html += '</div>';
        }
        if (attempt.verification && attempt.verification.length > 0) {
          html += '<div class="detail-subtle">Verification: ' + __wvEscapeHtml(attempt.verification.join(' · ')) + '</div>';
        }
        if (attempt.patch_path) {
          html += '<div class="detail-actions">' + renderOpenFileButton(attempt.patch_path, 'Open Patch') + '</div>';
        }
        html += '</div>';
      }
      html += '</div>';
    }
    if (artifacts.length > 0) {
      html += '<div class="detail-section"><div class="detail-label">Artifacts (' + artifacts.length + ')</div>';
      for (var ar = 0; ar < artifacts.length; ar++) {
        var artifact = artifacts[ar];
        html += '<div class="detail-list-item">';
        html += '<div><strong>' + __wvEscapeHtml(artifact.label || 'artifact') + '</strong></div>';
        if (artifact.summary) html += '<div>' + __wvEscapeHtml(artifact.summary) + '</div>';
        html += '<div class="detail-subtle">' + __wvEscapeHtml(artifact.path || '') + '</div>';
        html += '<div class="detail-actions">' + renderOpenFileButton(artifact.path, 'Open Artifact') + '</div>';
        html += '</div>';
      }
      html += '</div>';
    }
    if (githubEvents.length > 0) {
      html += '<div class="detail-section"><div class="detail-label">GitHub Events (' + githubEvents.length + ')</div>';
      for (var ge = 0; ge < githubEvents.length; ge++) {
        var event = githubEvents[ge];
        html += '<div class="detail-list-item">';
        html += '<div><span class="detail-chip">' + __wvEscapeHtml(event.action || 'event') + '</span> ' + __wvEscapeHtml(event.summary || '') + '</div>';
        html += '<div class="detail-subtle">' + __wvEscapeHtml(event.target || '') + ' #' + __wvEscapeHtml(String(event.number || '')) + ' \\u00B7 ' + __wvEscapeHtml(formatDetailTime(event.recorded_at)) + '</div>';
        if (event.url) {
          html += '<div class="detail-actions">' + renderOpenExternalButton(event.url, 'Open GitHub') + '</div>';
        }
        html += '</div>';
      }
      html += '</div>';
    }
    html += '</div>';
    overlay.innerHTML = html;
    overlay.style.display = 'flex';
    attachDetailOverlayActions(overlay, closeTaskDetail);
  }

  // ── Agent Detail ──
  function closeAgentDetail() {
    var overlay = document.getElementById('agent-detail-overlay');
    if (overlay) {
      overlay.style.display = 'none';
      overlay.innerHTML = '';
      overlay.onclick = null;
    }
  }

  function showAgentDetail(run) {
    var overlay = document.getElementById('agent-detail-overlay');
    if (!overlay) return;
    var spec = run.spec || {};
    var statusIcon = agentStatusIcon(run.status);
    var statusClass = agentStatusClass(run.status);
    var statusLabel = agentStatusLabel(run.status);
    var objective = spec.objective || '';
    var role = spec.role || '';
    var model = spec.model || '';
    var steps = run.steps_taken || 0;
    var tokenUsage = formatAgentTokenUsage(run.usage);
    var runId = spec.run_id || spec.worker_id || '';
    var parentId = run.parent_run_id || '';
    var createdAt = run.created_at_ms ? new Date(run.created_at_ms).toLocaleString() : '-';
    var updatedAt = run.updated_at_ms ? new Date(run.updated_at_ms).toLocaleString() : '-';
    var startedAt = run.started_at_ms ? new Date(run.started_at_ms).toLocaleString() : '-';
    var completedAt = run.completed_at_ms ? new Date(run.completed_at_ms).toLocaleString() : '-';
    var events = Array.isArray(run.events) ? run.events : [];

    var html = '<div class="task-detail-panel">';
    html += '<button class="close-btn" type="button">\\u2715</button>';
    html += '<h3>' + statusIcon + ' ' + __wvEscapeHtml(__i18n.agents) + '</h3>';

    // Status
    html += '<div class="detail-section"><div class="detail-label">Status</div>';
    html += '<div class="detail-value ' + statusClass + '">' + __wvEscapeHtml(statusLabel) + '</div></div>';

    // Run ID
    if (runId) {
      html += '<div class="detail-section"><div class="detail-label">Run ID</div>';
      html += '<div class="detail-value detail-monospace">' + __wvEscapeHtml(runId) + '</div></div>';
    }

    // Objective
    if (objective) {
      html += '<div class="detail-section"><div class="detail-label">' + __wvEscapeHtml(__i18n.agentObjective) + '</div>';
      html += '<div class="detail-value">' + __wvEscapeHtml(objective) + '</div></div>';
    }

    // Role & Model
    if (role || model) {
      html += '<div class="detail-section"><div class="detail-label">' + __wvEscapeHtml(__i18n.agentRole) + ' / ' + __wvEscapeHtml(__i18n.agentModel) + '</div>';
      html += '<div class="detail-value">';
      if (role) html += __wvEscapeHtml(role);
      if (role && model) html += ' \\u00B7 ';
      if (model) html += __wvEscapeHtml(model);
      html += '</div></div>';
    }

    // Steps & tokens
    html += '<div class="detail-section"><div class="detail-label">' + __wvEscapeHtml(__i18n.agentSteps) + ' / ' + __wvEscapeHtml(__i18n.agentUsage) + '</div>';
    html += '<div class="detail-value">' + steps;
    if (tokenUsage) html += ' \\u00B7 ' + __wvEscapeHtml(tokenUsage);
    html += '</div></div>';

    // Parent run
    if (parentId) {
      html += '<div class="detail-section"><div class="detail-label">Parent Run</div>';
      html += '<div class="detail-value detail-monospace">' + __wvEscapeHtml(parentId) + '</div></div>';
    }

    // Timestamps
    html += '<div class="detail-section"><div class="detail-label">Created</div>';
    html += '<div class="detail-value">' + __wvEscapeHtml(createdAt) + '</div></div>';
    html += '<div class="detail-section"><div class="detail-label">Started</div>';
    html += '<div class="detail-value">' + __wvEscapeHtml(startedAt) + '</div></div>';
    html += '<div class="detail-section"><div class="detail-label">Updated</div>';
    html += '<div class="detail-value">' + __wvEscapeHtml(updatedAt) + '</div></div>';
    html += '<div class="detail-section"><div class="detail-label">Completed</div>';
    html += '<div class="detail-value">' + __wvEscapeHtml(completedAt) + '</div></div>';

    if (run.latest_message) {
      html += '<div class="detail-section"><div class="detail-label">Latest Activity</div>';
      html += '<div class="detail-value">' + __wvEscapeHtml(run.latest_message) + '</div></div>';
    }

    // Result
    if (run.result_summary) {
      html += '<div class="detail-section"><div class="detail-label">' + __wvEscapeHtml(__i18n.agentResult) + '</div>';
      html += '<div class="detail-value result">' + __wvEscapeHtml(run.result_summary) + '</div></div>';
    }

    // Error
    if (run.error) {
      html += '<div class="detail-section"><div class="detail-label">' + __wvEscapeHtml(__i18n.agentError) + '</div>';
      html += '<div class="detail-value error">' + __wvEscapeHtml(run.error) + '</div></div>';
    }

    // Artifacts
    if (run.artifacts && run.artifacts.length > 0) {
      html += '<div class="detail-section"><div class="detail-label">' + __wvEscapeHtml(__i18n.agentArtifacts) + ' (' + run.artifacts.length + ')</div>';
      for (var ai = 0; ai < run.artifacts.length; ai++) {
        var art = run.artifacts[ai];
        var artPath = art.path || '';
        var artKind = art.kind || '';
        html += '<div class="tool-call-item">\\u00B7 ' + __wvEscapeHtml(artPath);
        if (artKind) html += ' <span class="text-muted">(' + __wvEscapeHtml(artKind) + ')</span>';
        html += '</div>';
      }
      html += '</div>';
    }

    if (events.length > 0) {
      html += '<div class="detail-section"><div class="detail-label">Events</div>';
      for (var ei = 0; ei < events.length; ei++) {
        var ev = events[ei];
        html += '<div class="timeline-item">[' + __wvEscapeHtml(formatDetailTime(ev.timestamp_ms)) + '] ' + __wvEscapeHtml(timelineKindLabel(ev.kind)) + ': ' + __wvEscapeHtml(ev.summary || '') + '</div>';
      }
      html += '</div>';
    }

    if (hasOwnData(run.follow_up)) {
      html += '<div class="detail-section"><div class="detail-label">Follow Up</div><div class="detail-value">' + renderJsonBlock(run.follow_up) + '</div></div>';
    }

    if (hasOwnData(run.recommended_action)) {
      html += '<div class="detail-section"><div class="detail-label">Recommended Action</div><div class="detail-value">' + renderJsonBlock(run.recommended_action) + '</div></div>';
    }

    if (hasOwnData(run.verification)) {
      html += '<div class="detail-section"><div class="detail-label">Verification</div><div class="detail-value">' + renderJsonBlock(run.verification) + '</div></div>';
    }

    html += '</div>';
    overlay.innerHTML = html;
    overlay.style.display = 'flex';
    attachDetailOverlayActions(overlay, closeAgentDetail);
  }

  // ── Sidebar toggle ──
  /** The webview's own store; absent under a locked-down host, in which case a
   *  layout choice — which sections are shown, whether the panel is open —
   *  simply does not outlive the panel. */
  function webviewLocalStorage() {
    try { return window.localStorage || null; } catch (e) { return null; }
  }

  function loadSidebarOpen() {
    var storage = webviewLocalStorage();
    if (!storage) return null;
    var raw;
    try { raw = storage.getItem(SIDEBAR_OPEN_STORAGE_KEY); } catch (e) { return null; }
    // Only the two values this module writes count as a choice. Anything else
    // (a hand-edited store, or a shape another build wrote) is not a choice to
    // honour, so it leaves the default alone rather than reading as "closed".
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return null;
  }

  function saveSidebarOpen(open) {
    var storage = webviewLocalStorage();
    if (!storage) return;
    try {
      storage.setItem(SIDEBAR_OPEN_STORAGE_KEY, open ? 'true' : 'false');
    } catch (e) { /* a full or blocked store is not worth failing the click */ }
  }

  /** Paint the stored choice. Used for the first paint and nowhere else (the
   *  toggle above writes; this reads), and it posts nothing: the host pushes the
   *  panel's contents on its own first sync whether or not the sidebar is
   *  visible, and a message sent this early would outrun the handler that would
   *  read the answer. */
  function applyStoredSidebarOpen() {
    var threadsPanel = document.getElementById('threads-panel');
    if (threadsPanel) threadsPanel.classList.toggle('open', loadSidebarOpen() === true);
  }

  /** The one mutator: the 📋 toggle, the ✕ and Esc all open and close through
   *  here, so what is stored cannot drift from what is on screen. */
  function setThreadsPanelOpen(open) {
    var threadsPanel = document.getElementById('threads-panel');
    if (!threadsPanel) return;
    var opening = open && !threadsPanel.classList.contains('open');
    threadsPanel.classList.toggle('open', open);
    saveSidebarOpen(open);
    if (opening) {
      void threadsPanel.offsetHeight;
      vscode.postMessage({ type: 'refreshSidebar' });
    }
  }

  function toggleThreadsPanel() {
    var threadsPanel = document.getElementById('threads-panel');
    setThreadsPanelOpen(!(threadsPanel && threadsPanel.classList.contains('open')));
  }

  // ── Activity section visibility: the store and the picker ──
  function loadHiddenActivitySections() {
    var storage = webviewLocalStorage();
    if (!storage) return;
    var raw;
    try { raw = storage.getItem(ACTIVITY_SECTIONS_STORAGE_KEY); } catch (e) { return; }
    if (!raw) return;
    var parsed;
    try { parsed = JSON.parse(raw); } catch (e) { return; }
    if (!Array.isArray(parsed)) return;
    // Drop keys this build does not know, so a stale list cannot hide a section
    // twice over or bring back a name that no longer exists.
    hiddenActivitySections = ACTIVITY_SECTION_KEYS.filter(function(key) {
      return parsed.indexOf(key) !== -1;
    });
  }

  function saveHiddenActivitySections() {
    var storage = webviewLocalStorage();
    if (!storage) return;
    try {
      storage.setItem(ACTIVITY_SECTIONS_STORAGE_KEY, JSON.stringify(hiddenActivitySections));
    } catch (e) { /* a full or blocked store is not worth failing the click */ }
  }

  function isActivitySectionVisible(key) {
    return hiddenActivitySections.indexOf(key) === -1;
  }

  function activitySectionLabel(key) {
    // Same words the section headers use, so a ticked row and the section it
    // governs read as the same thing.
    var labels = {
      work: __i18n.work,
      changes: __i18n.changes,
      memory: __i18n.memory,
      memos: __i18n.memos,
      automations: __i18n.automations,
      fleet: __i18n.fleet,
      tasks: __i18n.tasks,
      agents: __i18n.agents,
      skills: __i18n.skills,
      mcp: __i18n.mcp,
    };
    return labels[key] || key;
  }

  function activitySectionIcon(key) {
    var icons = {
      work: '\uD83C\uDFAF',
      changes: '\uD83D\uDCDD',
      memory: '\uD83E\uDDE0',
      memos: '\uD83D\uDCCC',
      automations: '\u23F0',
      fleet: '\uD83D\uDE80',
      tasks: '\u2699',
      agents: '\uD83E\uDD16',
      skills: '\uD83E\uDDE9',
      mcp: '\uD83D\uDD0C',
    };
    return icons[key] || '';
  }

  function renderActivitySectionsPicker() {
    var picker = document.getElementById('activity-sections-picker');
    if (!picker) return;
    var html = '<div class="activity-sections-title">' + __wvEscapeHtml(__i18n.activitySectionsTitle) + '</div>';
    html += '<div class="activity-sections-hint">' + __wvEscapeHtml(__i18n.activitySectionsHint) + '</div>';
    for (var i = 0; i < ACTIVITY_SECTION_KEYS.length; i++) {
      var key = ACTIVITY_SECTION_KEYS[i];
      html += '<label class="activity-section-option">' +
        '<input type="checkbox" class="activity-section-checkbox" data-activity-section="' + key + '"' +
        (isActivitySectionVisible(key) ? ' checked' : '') + '>' +
        '<span class="activity-section-option-icon">' + activitySectionIcon(key) + '</span>' +
        '<span class="activity-section-option-label">' + __wvEscapeHtml(activitySectionLabel(key)) + '</span>' +
        '</label>';
    }
    picker.innerHTML = html;
  }

  /** Fold the choice into the DOM: the sections themselves, the picker's own
   *  checkboxes (rebuilt so they match the truth rather than the click), and the
   *  note that stands in when nothing is left showing. */
  function applyActivitySectionVisibility() {
    var anyVisible = false;
    for (var i = 0; i < ACTIVITY_SECTION_KEYS.length; i++) {
      var key = ACTIVITY_SECTION_KEYS[i];
      var visible = isActivitySectionVisible(key);
      if (visible) anyVisible = true;
      var section = document.getElementById('sidebar-' + key);
      if (section) section.classList.toggle('hidden', !visible);
    }
    var empty = document.getElementById('activity-sections-empty');
    if (empty) empty.classList.toggle('visible', !anyVisible);
    renderActivitySectionsPicker();
  }

  function setActivitySectionVisible(key, visible) {
    if (ACTIVITY_SECTION_KEYS.indexOf(key) === -1) return;
    var shouldHide = !visible;
    if (shouldHide === !isActivitySectionVisible(key)) return;
    if (shouldHide) {
      hiddenActivitySections.push(key);
    } else {
      hiddenActivitySections = hiddenActivitySections.filter(function(item) { return item !== key; });
    }
    saveHiddenActivitySections();
    applyActivitySectionVisibility();
  }

  function setActivitySectionsPickerOpen(open) {
    activitySectionsPickerOpen = !!open;
    var picker = document.getElementById('activity-sections-picker');
    if (picker) picker.classList.toggle('open', activitySectionsPickerOpen);
    var button = document.getElementById('activity-sections-toggle');
    if (button) button.setAttribute('aria-expanded', activitySectionsPickerOpen ? 'true' : 'false');
  }

  function toggleActivitySectionsPicker() {
    setActivitySectionsPickerOpen(!activitySectionsPickerOpen);
  }

  // ── Activity section folding: the store and the toggle ──
  // The reader's fold is a layout choice like the ones above, so it is kept the
  // same way and for the same reason — a section folded shut stayed folded only
  // until the window was reloaded, which made the fold look like it had never
  // counted.
  function loadCollapsedActivitySections() {
    var storage = webviewLocalStorage();
    if (!storage) return;
    var raw;
    try { raw = storage.getItem(COLLAPSED_SECTIONS_STORAGE_KEY); } catch (e) { return; }
    if (!raw) return;
    var parsed;
    try { parsed = JSON.parse(raw); } catch (e) { return; }
    if (!Array.isArray(parsed)) return;
    // Same guard as the hidden list: a stale key cannot fold a section twice
    // over or name one that another build had and this one does not.
    collapsedActivitySections = ACTIVITY_SECTION_KEYS.filter(function(key) {
      return parsed.indexOf(key) !== -1;
    });
  }

  function saveCollapsedActivitySections() {
    var storage = webviewLocalStorage();
    if (!storage) return;
    try {
      storage.setItem(COLLAPSED_SECTIONS_STORAGE_KEY, JSON.stringify(collapsedActivitySections));
    } catch (e) { /* a full or blocked store is not worth failing the click */ }
  }

  function isActivitySectionCollapsed(key) {
    return collapsedActivitySections.indexOf(key) !== -1;
  }

  /** Fold the choice into the sections themselves. The first paint and the
   *  mutator below both come through here, so what is on screen cannot disagree
   *  with what is stored. */
  function applyActivitySectionCollapse() {
    for (var i = 0; i < ACTIVITY_SECTION_KEYS.length; i++) {
      var key = ACTIVITY_SECTION_KEYS[i];
      var section = document.getElementById('sidebar-' + key);
      if (section) section.classList.toggle('collapsed', isActivitySectionCollapsed(key));
    }
  }

  function setActivitySectionCollapsed(key, collapsed) {
    if (ACTIVITY_SECTION_KEYS.indexOf(key) === -1) return;
    var shouldFold = !!collapsed;
    if (shouldFold === isActivitySectionCollapsed(key)) return;
    if (shouldFold) {
      collapsedActivitySections.push(key);
    } else {
      collapsedActivitySections = collapsedActivitySections.filter(function(item) { return item !== key; });
    }
    saveCollapsedActivitySections();
    applyActivitySectionCollapse();
  }

  // ── Skills panel group folding: the store and the toggle ──
  // The panel's scope groups fold, and the choice is kept the same way as the
  // Activity fold above and for the same reason: a group folded shut sprang
  // back open on every reload, which made the fold look like it had never
  // counted. Folded keys only, so a group added later starts open. The keys are
  // checked against the roster, so a store written by another build cannot fold
  // a heading this one does not draw, nor keep a stale name alive through the
  // next write.
  function loadCollapsedSkillGroups() {
    var storage = webviewLocalStorage();
    if (!storage) return;
    var raw;
    try { raw = storage.getItem(SKILLS_COLLAPSED_GROUPS_STORAGE_KEY); } catch (e) { return; }
    if (!raw) return;
    var parsed;
    try { parsed = JSON.parse(raw); } catch (e) { return; }
    if (!Array.isArray(parsed)) return;
    collapsedSkillGroups = SKILL_GROUP_KEYS.filter(function(key) {
      return parsed.indexOf(key) !== -1;
    });
  }

  function saveCollapsedSkillGroups() {
    var storage = webviewLocalStorage();
    if (!storage) return;
    try {
      storage.setItem(SKILLS_COLLAPSED_GROUPS_STORAGE_KEY, JSON.stringify(collapsedSkillGroups));
    } catch (e) { /* a full or blocked store is not worth failing the click */ }
  }

  function isSkillGroupCollapsed(key) {
    return collapsedSkillGroups.indexOf(key) !== -1;
  }

  function setSkillGroupCollapsed(key, collapsed) {
    if (SKILL_GROUP_KEYS.indexOf(key) === -1) return;
    var shouldFold = !!collapsed;
    if (shouldFold === isSkillGroupCollapsed(key)) return;
    if (shouldFold) {
      collapsedSkillGroups.push(key);
    } else {
      collapsedSkillGroups = collapsedSkillGroups.filter(function(item) { return item !== key; });
    }
    saveCollapsedSkillGroups();
  }

  // ── Sidebar section collapse toggle ──
  // Bound by the roster above rather than by the class, so the sections that
  // can be hidden and the sections whose fold is remembered are one and the
  // same list: a section added there is folded, remembered and listed in the
  // picker without a second place to register it.
  for (var sectionToggleIndex = 0; sectionToggleIndex < ACTIVITY_SECTION_KEYS.length; sectionToggleIndex++) {
    (function(key) {
      var header = document.getElementById(key + '-section-toggle');
      if (!header) return;
      header.addEventListener('click', function() {
        var collapsing = !isActivitySectionCollapsed(key);
        setActivitySectionCollapsed(key, collapsing);
        // A folded Agents section keeps the list it painted last time, and the
        // runtime drops a finished run about an hour after it settles. Opening
        // the section asks for the truth instead of showing a card that can no
        // longer be opened.
        if (!collapsing && key === 'agents') {
          vscode.postMessage({ type: 'refreshAgentRuns' });
        }
        // Same for Automations: the schedule may have run (or been paused in
        // another window) while this section was folded away.
        if (!collapsing && key === 'automations') {
          vscode.postMessage({ type: 'refreshAutomations' });
        }
      });
    })(ACTIVITY_SECTION_KEYS[sectionToggleIndex]);
  }

  // ── Activity section picker ──
  var activitySectionsToggle = document.getElementById('activity-sections-toggle');
  if (activitySectionsToggle) {
    activitySectionsToggle.addEventListener('click', function(e) {
      if (e && e.stopPropagation) e.stopPropagation();
      toggleActivitySectionsPicker();
    });
  }
  var activitySectionsPicker = document.getElementById('activity-sections-picker');
  if (activitySectionsPicker) {
    // Delegated: the rows are rebuilt on every change, so one listener per
    // checkbox would have to be re-attached to each of them.
    activitySectionsPicker.addEventListener('change', function(e) {
      var target = e && e.target;
      if (!target || !target.getAttribute) return;
      var key = target.getAttribute('data-activity-section');
      // Checked here as well as in the setter below: this key goes into a
      // selector, so it has to be one of ours before it goes anywhere.
      if (ACTIVITY_SECTION_KEYS.indexOf(key) === -1) return;
      setActivitySectionVisible(key, !!target.checked);
      // Rebuilding the rows replaces the box the reader just used, which would
      // drop a keyboard reader back to the top of the panel after every tick.
      var restored = activitySectionsPicker.querySelector('[data-activity-section="' + key + '"]');
      if (restored && restored.focus) restored.focus();
    });
  }

  // ── Tab switching ──
  document.getElementById('tab-sessions-btn').addEventListener('click', function() {
    switchSidebarTab('sessions');
  });
  document.getElementById('tab-threads-btn').addEventListener('click', function() {
    switchSidebarTab('threads');
  });
  document.getElementById('tab-activity-btn').addEventListener('click', function() {
    switchSidebarTab('activity');
  });

  // ── Close (collapse) button ──
  document.getElementById('sidebar-close-btn').addEventListener('click', function() {
    // Through the mutator, not straight at the class: the click is a choice
    // about the layout, and the choice is what gets stored for next time.
    setThreadsPanelOpen(false);
  });

  // ── Workspace filter toggle ──
  document.getElementById('workspace-filter-toggle').addEventListener('click', function(e) {
    e.stopPropagation();
    vscode.postMessage({ type: 'toggleAllWorkspaces' });
  });

  // ── Archive filter toggle ──
  // The query travels with the click: the extension answers with the list that
  // query describes, so a search in the box is never silently replaced by the
  // whole store.
  var archiveToggleEl = document.getElementById('archive-filter-toggle');
  archiveToggleEl.addEventListener('click', function(e) {
    e.stopPropagation();
    vscode.postMessage({ type: 'toggleArchivedSessions', query: sessionSearchQuery });
  });
  // It carries role="button", so it has to answer the keyboard the way the
  // pointer does — the same bargain the agent chip makes below.
  archiveToggleEl.addEventListener('keydown', function(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    vscode.postMessage({ type: 'toggleArchivedSessions', query: sessionSearchQuery });
  });

  // ── Threads panel toggle buttons ──
  document.getElementById('btn-threads').addEventListener('click', toggleThreadsPanel);
  if (agentPanelToggleEl) {
    agentPanelToggleEl.addEventListener('click', function() {
      if (showAgentAttentionInPanel()) return;
      toggleThreadsPanel();
    });
    // The chip carries role="button", so it has to answer Enter and Space the
    // way the pointer does — a clickable span that ignores the keyboard is
    // only half an affordance.
    agentPanelToggleEl.addEventListener('keydown', function(e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (showAgentAttentionInPanel()) return;
      toggleThreadsPanel();
    });
  }

  // ── Escape closes the panel ──
  // Same effect as the ✕ button, without hunting for it. Inputs keep their own
  // Escape handling (slash menu, task draft) — skip when one has focus.
  document.addEventListener('keydown', function(e) {
    if (e.key !== 'Escape') return;
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    var panel = document.getElementById('threads-panel');
    if (panel && panel.classList.contains('open')) setThreadsPanelOpen(false);
  });

  // ── Expose for event handler module ──
  window.__wvSidebar = {
    renderSessions: renderSessions,
    renderThreads: renderThreads,
    renderThreadListStatus: renderThreadListStatus,
    showThreadAttention: showThreadAttention,
    removeThreadAttentionApproval: removeThreadAttentionApproval,
    removeThreadAttentionInput: removeThreadAttentionInput,
    renderTasks: renderTasks,
    renderAgents: renderAgents,
    renderSkills: renderSkills,
    renderMemory: renderMemory,
    renderMemos: renderMemos,
    renderAutomations: renderAutomations,
    openAutomationCreateDialog: openAutomationCreateDialog,
    closeAutomationCreateDialog: closeAutomationCreateDialog,
    openAutomationEditDialog: openAutomationEditDialog,
    settleAutomationSave: settleAutomationSave,
    setAutomationFormProblem: setAutomationFormProblem,
    renderMcp: renderMcp,
    renderMcpTools: renderMcpTools,
    renderMcpImports: renderMcpImports,
    /** The add dialog's paste parser and env-line reader, exported because
     *  the unit tests drive them directly — the test DOM keeps an overlay's
     *  HTML as a string, so its fields are not queryable there. */
    parseMcpPaste: mcpEntryFromJson,
    parseMcpEnvText: mcpEnvFromText,
    /** Bring the MCP panel into view: open the sidebar on the Activity tab with
     *  the MCP section shown and unfolded. /mcp is the reason this exists —
     *  a command that only printed a list would leave the reader to find the
     *  panel the list describes. */
    showMcpPanel: showMcpPanel,
    renderWork: renderWork,
    renderChanges: renderChanges,
    switchSidebarTab: switchSidebarTab,
    /** The reader's choice of Activity sections: the one mutator that keeps the
     *  sections, the picker and the store in step, and a copy of it. */
    setActivitySectionVisible: setActivitySectionVisible,
    getHiddenActivitySections: function() { return hiddenActivitySections.slice(); },
    /** Which Activity sections are folded shut, and the one mutator that keeps
     *  the sections and the store in step — the init paint reads it too. */
    setActivitySectionCollapsed: setActivitySectionCollapsed,
    getCollapsedActivitySections: function() { return collapsedActivitySections.slice(); },
    closeTaskDetail: closeTaskDetail,
    showTaskDetail: showTaskDetail,
    closeAgentDetail: closeAgentDetail,
    showAgentDetail: showAgentDetail,
    getSessions: function() { return sessions; },
    setSessions: function(v) { sessions = v; },
    getActiveSessionId: function() { return activeSessionId; },
    setActiveSessionId: function(v) { activeSessionId = v; },
    getThreads: function() { return threads; },
    setThreads: function(v) { threads = v; },
    getActiveThreadId: function() { return activeThreadId; },
    setActiveThreadId: function(v) { activeThreadId = v; },
    getShowAllWorkspaces: function() { return showAllWorkspaces; },
    setShowAllWorkspaces: function(v) { showAllWorkspaces = v; },
    getShowArchivedSessions: function() { return showArchivedSessions; },
    setShowArchivedSessions: function(v) { showArchivedSessions = v; },
    getWorkState: function() { return workState; },
    setWorkState: function(v) { workState = v; },
    getChangesState: function() { return changesState; },
    getChangeTurnsState: function() { return changeTurnsState; },
    /** Publish the session's changes and the turns they are grouped by. The
     *  turn list is optional: a caller with only a flat list (older host, a
     *  test) gets the ungrouped rendering, and omitting it clears the groups
     *  so a stale grouping cannot survive a reset. */
    setChangesState: function(v, turns) {
      changesState = v || [];
      changeTurnsState = turns || [];
    },
    getAgentRuns: function() { return agentRuns; },
    setAgentRuns: function(v) { agentRuns = v; },
    getSessionSearchQuery: function() { return sessionSearchQuery; },
    setSessionSearchQuery: function(v) { sessionSearchQuery = v; },
  };

  // Paint what the reader chose last time before anything else can draw the
  // panel or a section, so neither flashes the other state on the way there.
  loadHiddenActivitySections();
  applyActivitySectionVisibility();
  loadCollapsedActivitySections();
  applyActivitySectionCollapse();
  loadCollapsedSkillGroups();
  applyStoredSidebarOpen();

  closeTaskDetail();
  closeAgentDetail();
  // Paint the chip from whatever is already known before the first thread
  // list lands; the template's base label stays as the no-JS fallback.
  refreshAgentAttentionBadge();
  })();`;
}

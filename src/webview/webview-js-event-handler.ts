/**
 * Webview JS event handler module — injected into the webview as an IIFE.
 * Handles the window 'message' event listener with the main switch statement.
 */
import type { WebviewTranslations } from "./webview-html";
import { MODE_LABELS, POSTURE_LABELS } from "../utils/modes";
import { PROVIDER_PICKER_JS } from "../utils/provider-route";

export function getEventHandlerScript(tr: WebviewTranslations): string {
  return `(function(){
  'use strict';
  var __i18n = window.__wvI18n;
  var __cwProviderText = {
    needsLogin: ${JSON.stringify(tr.providerNeedsLogin)},
    noKey: ${JSON.stringify(tr.providerNoKey)}
  };
${PROVIDER_PICKER_JS}
  var __wvEscapeHtml = window.__wvEscapeHtml;
  var __wvFormatLoadedThread = window.__wvFormatLoadedThread;
  var __wvBackdropClickGuard = window.__wvBackdropClickGuard;
  var vscode = window.__wvVscode;
  var messagesEl = document.getElementById('messages');
  var inputEl = document.getElementById('input');
  var statusTextEl = document.getElementById('status-text');
  /** The status line a host operation set, while it is the one on screen. See
   *  the hostOperation case: the operation owns the line only until something
   *  else posts one. */
  var hostOperationStatusText = '';
  var statusStatsEl = document.getElementById('status-stats');
  var currentModeEl = document.getElementById('current-mode');
  var currentPostureEl = document.getElementById('current-posture');
  var currentModelEl = document.getElementById('current-model');
  var currentReasoningEl = document.getElementById('current-reasoning');
  var currentProviderEl = document.getElementById('current-provider');
  var dropdownProviderEl = document.getElementById('dropdown-provider');
  var dropdownModelEl = document.getElementById('dropdown-model');
  var _diffStore = window.__wvDiffStore;
  var _diffIdCounter = window.__wvDiffIdCounter;

  var apiCapabilities = window.__wvApiCapabilities || {};
  var runtimeVersion = '';
  var sessionStats = null;
  /** The context-window reading for the thread on screen, or null when the
   *  engine cannot prove one. The host reads it before a send and after each
   *  turn settles; the status bar paints it beside cost and tokens. */
  var contextUsage = null;
  // Startup defaults for new threads, seeded by the backend's scopedDefaults
  // message. They are process-scoped, so they never ride settingsUpdated
  // (which describes the active thread) — the mode/permission dropdowns show
  // both scopes and each group is marked against its own source.
  var scopedDefaults = { mode: '', posture: '' };

  var approvalFloatEl = document.getElementById('approval-float');

  function showApprovalFloat(approvalId, summaryText, rawToolName, toolInput) {
    if (!approvalFloatEl || !approvalId) return;
    if (approvalFloatEl.querySelector('.approval-item[data-approval-id="' + approvalId + '"]')) return;
    approvalFloatEl.removeAttribute('hidden');
    if (!approvalFloatEl.querySelector('.approval-float-header')) {
      var header = document.createElement('div');
      header.className = 'approval-float-header';
      header.textContent = '\\u26A0 ' + __i18n.approvalRequired;
      approvalFloatEl.insertBefore(header, approvalFloatEl.firstChild);
    }
    var inputHtml = '';
    if (window.__wvMessages && window.__wvMessages.renderToolInput) {
      inputHtml = window.__wvMessages.renderToolInput({ name: rawToolName || '', input: toolInput || {} });
    }
    var item = document.createElement('div');
    item.className = 'approval-item';
    item.setAttribute('data-approval-id', approvalId);
    // The second scope the runtime added: a standing rule for the whole
    // repository, not only this conversation. Its own box rather than a
    // dropdown so the two grants read as two separate promises, and so ticking
    // neither keeps the old behaviour exactly.
    var repoRememberHtml =
      '<label class="approval-remember"><input type="checkbox" data-approval-id="' + approvalId + '" class="remember-repo-check" /> ' + __wvEscapeHtml(__i18n.approvalRememberRepo || __i18n.approvalRemember) + '</label>';
    item.innerHTML =
      '<div class="approval-text">\\u26A0 ' + summaryText + '</div>' +
      inputHtml +
      '<label class="approval-remember"><input type="checkbox" data-approval-id="' + approvalId + '" class="remember-check" /> ' + __wvEscapeHtml(__i18n.approvalRemember) + '</label>' +
      repoRememberHtml +
      '<div class="approval-buttons"><button class="btn-allow" data-approval-id="' + approvalId + '" data-decision="allow">' + __i18n.allow + '</button><button class="btn-deny" data-approval-id="' + approvalId + '" data-decision="deny">' + __i18n.deny + '</button></div>';
    approvalFloatEl.appendChild(item);
    // More than one approval can be outstanding and the newest is the one the
    // user has to see, so keep the panel scrolled to it.
    approvalFloatEl.scrollTop = approvalFloatEl.scrollHeight;
  }

  /**
   * Retire exactly one answered approval. Approvals are keyed by id in the
   * provider's pending map and several can be outstanding at once (a turn with
   * two tool calls, a parked thread's approval), so clearing the whole panel
   * here would leave the others pending with nothing left to click.
   */
  function removeApprovalItem(approvalId) {
    // A blank id is not an instruction to wipe the panel — that is what the
    // explicit clear() is for; this is the exported contract, so it must not
    // re-create the cleared-others bug for a future caller.
    if (!approvalFloatEl || !approvalId) return;
    var item = approvalFloatEl.querySelector('.approval-item[data-approval-id="' + approvalId + '"]');
    if (item) item.remove();
    if (!approvalFloatEl.querySelector('.approval-item')) hideApprovalFloat();
  }

  function hideApprovalFloat() {
    if (!approvalFloatEl) return;
    approvalFloatEl.innerHTML = '';
    approvalFloatEl.setAttribute('hidden', '');
  }

  /** Empty the transcript for a wholesale replace — a history load, a new chat.
   *
   *  The message rail's dots are a mirror of what this container holds, so
   *  wiping the container alone leaves the previous conversation's dots on the
   *  empty one: a new session kept the old rail because only addMessage()
   *  refreshed it, and a cleared transcript never reaches addMessage(). Both
   *  replaces go through here, so the rail can only fall out of step by
   *  bypassing this function. */
  function clearTranscript() {
    messagesEl.innerHTML = '';
    // The rows are gone; the observer's list of "what is on screen" still
    // names them, and a resize would then measure detached elements.
    if (window.__wvMessages && window.__wvMessages.resetClipState) {
      window.__wvMessages.resetClipState();
    }
    if (window.__wvMessages && window.__wvMessages.clearNavDots) {
      window.__wvMessages.clearNavDots();
    }
    // The pinned prompt names a row that no longer exists; without this it
    // would sit over the new, empty transcript until the next scroll.
    if (window.__wvMessages && window.__wvMessages.clearTurnContext) {
      window.__wvMessages.clearTurnContext();
    }
    // The reader's position went with the rows. Without this drop, a reader who
    // had scrolled up in the previous conversation carried that flag into the
    // next one: every auto-follow in it was refused, so a thread opened from
    // the rail (or a new chat started after reading back) sat at the top while
    // its turns streamed in below the fold.
    if (window.__wvMessages && window.__wvMessages.setUserScrolledUp) {
      window.__wvMessages.setUserScrolledUp(false);
    }
    // A loading screen announced a conversation that was on its way; drawing
    // one (or emptying the view for a new chat) is that announcement's answer.
    if (window.__wvMessages && window.__wvMessages.clearLoading) {
      window.__wvMessages.clearLoading();
    }
    hideApprovalFloat();
  }

  // The panel is the only place an approval can be answered, so the message
  // renderer re-shows every approval that is still pending after it rebuilds a
  // conversation (view switch, reopened sidebar, restored session) — buttons
  // must not vanish just because the DOM was redrawn.
  window.__wvApproval = {
    show: showApprovalFloat,
    remove: removeApprovalItem,
    clear: hideApprovalFloat,
  };

  // Mode / permission-posture display maps, mirroring the TUI's
  // AppMode::display_name() and ApprovalMode::permission_chip_label().
  var __wvModeLabels = ${JSON.stringify(MODE_LABELS)};
  var __wvPostureLabels = ${JSON.stringify(POSTURE_LABELS)};

  function modeDisplay(value) {
    var key = String(value || '').trim().toLowerCase();
    return __wvModeLabels[key] || value || '';
  }

  function postureDisplay(value) {
    var key = String(value || '').trim().toLowerCase();
    return __wvPostureLabels[key] || value || '';
  }

  function applyModeDisplay(value) {
    if (!currentModeEl) return;
    var key = String(value || '').trim().toLowerCase();
    currentModeEl.setAttribute('data-value', key || 'agent');
    currentModeEl.textContent = modeDisplay(key || 'agent');
  }

  function applyPostureDisplay(value) {
    if (!currentPostureEl) return;
    var key = String(value || '').trim().toLowerCase();
    currentPostureEl.setAttribute('data-value', key || 'ask');
    currentPostureEl.textContent = postureDisplay(key || 'ask');
  }

  // ── Streaming state helpers ──
  var statusBarEl = document.getElementById('status');

  function setStreamingState(streaming, label) {
    if (statusBarEl) {
      if (streaming) {
        statusBarEl.classList.add('is-streaming');
      } else {
        statusBarEl.classList.remove('is-streaming');
      }
    }
    if (streaming) {
      // A turn is live from the moment the composer says so, even when no
      // 'turnStarted' names it (a transcript rebuilt around a running turn):
      // the clock is anchored, not reset, so re-arming cannot restart it.
      ensureTurnClock();
    }
    if (statusTextEl) {
      statusTextEl.textContent = label || (streaming ? __i18n.thinking : __i18n.ready);
    }
    // The button follows the turn, not the caller. This is also called by
    // messages that only paint the status line — 'ready' and
    // 'settingsUpdated' arrive right after a thread is loaded, when a turn may
    // still be running and adopted — and a button that trusted the argument
    // would offer Send for a live turn, or (with the flag armed) label itself
    // Stop while the click, which reads the flag, sent a new prompt instead.
    // The streaming flag is the same state Enter routes on, so the button and
    // the composer always agree: Stop exactly while the key steers.
    if (window.__wvInput && window.__wvInput.updateSendStopButton) {
      var live = !!(window.__wvMessages && window.__wvMessages.isStreaming());
      window.__wvInput.updateSendStopButton(live);
    }
  }

  // Informational engine prose ("<kind> started", "Turn: in_progress",
  // "Loaded N turns") arrives interleaved with stream deltas and says nothing
  // about whether the turn is still running. It may only repaint the
  // status-bar text: routing it through setStreamingState() cleared the
  // streaming flag on every one of those messages, so the send/stop button
  // flickered between send and stop throughout a turn.
  function setStatusText(text) {
    if (statusTextEl) statusTextEl.textContent = text;
  }

  /** Continue is for a viewed saved session only: with a live thread on screen
   *  there is nothing to open. One function so the two views cannot both think
   *  they are the other. */
  function showContinueSession(visible) {
    var btn = document.getElementById('btn-continue-session');
    if (btn) btn.hidden = !visible;
  }

  /** How long a running turn may say nothing before the view stops taking its
   *  own silence for an answer and asks the engine instead. */
  var STALL_SILENCE_MS = 300000;

  /** How long the view waits for that answer before giving the composer back
   *  anyway. The host answers from its own state or from one read of the
   *  thread, so an answer normally lands in a moment — and the read it makes
   *  carries a 30 s socket timeout, which is the worst an answer that is coming
   *  at all can take. Sized above that on purpose: a slow engine still gets its
   *  answer in before the composer is handed back, and only a host that cannot
   *  reach the engine at all lets this deadline run out. */
  var STALL_PROBE_GRACE_MS = 45000;

  /** True between asking about a silent turn and the answer arriving. */
  var stallProbeOutstanding = false;

  /** Bound how long the view waits for a turn it has armed to *say something*.
   *
   *  Every place that arms the streaming state calls this, so an armed state
   *  always carries the same give-up deadline: a turn whose engine died, or
   *  one the runtime still describes as running after the client lost its
   *  stream, releases the composer instead of holding it as Stop/steer
   *  forever. Re-arming restarts the deadline, which is what the streaming
   *  placeholder is for — a turn nobody can be steered into is worse than one
   *  the next prompt starts fresh.
   *
   *  The deadline is a bound on SILENCE, not on how long a turn may take:
   *  every message that reports the turn's own activity renews it through
   *  renewStallTimeoutFor() below. Armed once and never renewed it was a bound
   *  on duration instead, so any turn running longer than five minutes — a long
   *  build, a long-running command, an agent working through many steps —
   *  dropped the streaming flag mid-turn: the send button went back to Send,
   *  the steer button disappeared with it, and a conversation the engine was
   *  still answering read as finished until the user typed something. */
  function armStallTimeout() {
    var st = window.__wvMessages.getStreamingTimeout();
    if (st) clearTimeout(st);
    // Arming is itself the end of any question still out: a turn that just
    // spoke, or one just adopted, starts its five minutes of silence over.
    stallProbeOutstanding = false;
    window.__wvMessages.setStreamingTimeout(setTimeout(onStallDeadline, STALL_SILENCE_MS));
  }

  /** The deadline came due. With nothing said for the whole of it, the view
   *  asks the engine whether the turn is still running — and gives the composer
   *  back only if that question goes unanswered.
   *
   *  A turn's silence is not evidence that it ended, and treating it as an
   *  ending is what told a user a running turn had finished: Send where Stop
   *  had been, the steer button gone, while the engine kept working. Only the
   *  engine can say, and only the host can ask it — so the view holds the turn
   *  it has and asks. The answer arrives through the ordinary messages: a turn
   *  still running comes back as turnStarted (which re-arms, question and all),
   *  and one that finished comes back as the rebuild a finished turn produces.
   *  Neither arriving means the host could not reach the engine, which says
   *  nothing about the turn either — that is the case the grace deadline
   *  bounds, and it is the only one where the view decides for itself. */
  function onStallDeadline() {
    if (!window.__wvMessages || !window.__wvMessages.isStreaming()) return;
    if (stallProbeOutstanding) {
      stallProbeOutstanding = false;
      window.__wvMessages.setStreaming(false);
      window.__wvMessages.setStreamingTimeout(null);
      // This view no longer holds a turn, so it must not keep timing one: a
      // turn announced only by its placeholder (a goal kickoff, agent mail)
      // would otherwise be read as a continuation of the turn just given up.
      endTurnClock();
      setStreamingState(false, __i18n.readyTimedOut);
      return;
    }
    stallProbeOutstanding = true;
    // Armed in the probe's own name rather than through armStallTimeout(),
    // which would clear the flag that says a question is out.
    window.__wvMessages.setStreamingTimeout(setTimeout(onStallDeadline, STALL_PROBE_GRACE_MS));
    vscode.postMessage({ type: 'probeActiveTurn' });
  }

  /** The messages that are a running turn saying something about itself: a
   *  delta of prose or thinking, a tool card and its progress, a file-change
   *  card, an approval or a question the turn is waiting on. Each one is proof
   *  the engine is still there, so each one restarts the stall deadline.
   *
   *  Deliberately not included: every other message the host posts. The
   *  periodic task and thread refreshes arrive on the host's own timer while
   *  it *believes* a turn is running, so counting them would renew the
   *  deadline for a turn the engine has stopped reporting — exactly the state
   *  the deadline exists to end. */
  var TURN_ACTIVITY_MESSAGES = {
    updateMessage: true,
    updateThinking: true,
    addTextBlock: true,
    addThinkingBlock: true,
    addToolCall: true,
    updateToolCall: true,
    fileChangeDetected: true,
    approvalRequired: true,
    approvalResolved: true,
    userInputRequired: true,
    userInputResolved: true
  };

  /** Renew the deadline for a message envelope, when the message is a running
   *  turn's own activity. True when it was.
   *
   *  Only renews a turn that is actually armed: an unarmed view has nothing to
   *  hold, and arming one from a delta would offer Stop/steer for a turn this
   *  client is not holding — including a straggling delta for a turn that has
   *  already completed, which arrives after its messageComplete. */
  function renewStallTimeoutFor(msg) {
    if (!msg || !TURN_ACTIVITY_MESSAGES[msg.type]) return false;
    if (!window.__wvMessages || !window.__wvMessages.isStreaming()) return false;
    armStallTimeout();
    return true;
  }

  function showThinkingActivity(messageId, label) {
    var bodyEl = document.getElementById('body-' + messageId);
    if (!bodyEl) return;
    var existing = bodyEl.querySelector('.thinking-activity');
    if (existing) {
      var labelEl = existing.querySelector('.thinking-activity-label');
      if (labelEl) labelEl.textContent = label || __i18n.thinking;
      return;
    }
    var indicator = document.createElement('div');
    indicator.className = 'thinking-activity';
    indicator.innerHTML = '<div class="thinking-activity-dots"><span></span><span></span><span></span></div><span class="thinking-activity-label">' + __wvEscapeHtml(label || __i18n.thinking) + '</span>';
    bodyEl.insertBefore(indicator, bodyEl.firstChild);
  }

  function updateThinkingActivityLabel(messageId, label) {
    var bodyEl = document.getElementById('body-' + messageId);
    if (!bodyEl) return;
    var indicator = bodyEl.querySelector('.thinking-activity');
    if (indicator) {
      var labelEl = indicator.querySelector('.thinking-activity-label');
      if (labelEl) labelEl.textContent = label || __i18n.thinking;
    }
  }

  function hideThinkingActivity(messageId) {
    var bodyEl = document.getElementById('body-' + messageId);
    if (!bodyEl) return;
    var indicator = bodyEl.querySelector('.thinking-activity');
    if (indicator) indicator.remove();
  }

  /** What the live "working" row says about a tool call.
   *
   *  A card may know the command behind a background shell task even though
   *  the call itself names only the task id; the command is what the row should
   *  carry, because it is the answer to "what is it doing?". The row is one
   *  line, so a multi-line command is cut at its first line and at a readable
   *  length — the card below it still shows the command in full. */
  function toolActivityLabel(toolCall) {
    if (!toolCall) return '';
    var command = typeof toolCall.taskCommand === 'string' ? toolCall.taskCommand : '';
    if (command) {
      var firstLine = command.split('\\n')[0].trim();
      if (firstLine) {
        return firstLine.length > 64 ? firstLine.slice(0, 63) + '\\u2026' : firstLine;
      }
    }
    return toolCall.displayName || '';
  }

  /** Add or refresh the command line on a card whose command arrived after the
   *  card was drawn.
   *
   *  A poll is started before its result is known, so the command it names can
   *  only be read off the result — the same line the card would have drawn had
   *  the command been known when it was rendered. */
  function applyTaskCommandToCard(tcEl, command) {
    var inputEl = tcEl.querySelector('.tool-input');
    if (!inputEl) {
      inputEl = document.createElement('div');
      inputEl.className = 'tool-input';
      // Directly under the header row, where renderToolInput puts it. A card
      // drawn with no input block has no other anchor, and appending would put
      // the command below the call's output.
      var header = tcEl.querySelector('.tool-status') || tcEl.querySelector('.tool-name');
      if (header) tcEl.insertBefore(inputEl, header.nextSibling);
      else tcEl.appendChild(inputEl);
    }
    var cmdEl = inputEl.querySelector('.tool-input-command');
    if (!cmdEl) {
      cmdEl = document.createElement('div');
      cmdEl.className = 'tool-input-command';
      cmdEl.setAttribute('tabindex', '0');
      inputEl.insertBefore(cmdEl, inputEl.firstChild);
    }
    cmdEl.textContent = '$ ' + command;
    if (window.__wvMessages.markClippedBlocks) window.__wvMessages.markClippedBlocks(tcEl);
  }

  /** The status bar's context reading: how much of the model's window the
   *  conversation currently occupies.
   *
   *  A route that cannot bound its window reports no percentage, and the chip
   *  is omitted rather than drawing a zero the engine did not prove. The
   *  reading turns emphatic from 80% — the same threshold the TUI's
   *  information line uses — because a nearly full window is consequential
   *  (the next turn may compact) without being a failure. */
  function contextChipHtml() {
    if (!contextUsage || typeof contextUsage.percent !== 'number') return '';
    if (!isFinite(contextUsage.percent)) return '';
    var pct = Math.max(0, Math.min(100, Math.round(contextUsage.percent)));
    var used = typeof contextUsage.usedTokens === 'number' ? Number(contextUsage.usedTokens).toLocaleString() : null;
    var window = typeof contextUsage.windowTokens === 'number' ? Number(contextUsage.windowTokens).toLocaleString() : null;
    var title = (used !== null && window !== null)
      ? __i18n.contextUsageTooltip.replace('{percent}', String(pct)).replace('{used}', used).replace('{window}', window)
      : __i18n.contextUsageTooltipNoWindow.replace('{percent}', String(pct));
    return '<span class="stat-chip context' + (pct >= 80 ? ' context-full' : '') + '" title="' +
      __wvEscapeHtml(title) + '">' + __wvEscapeHtml(__i18n.contextUsageLabel) + ' ' + pct + '%</span>';
  }

  // ── Turn clock ──
  //
  // Two readings, the pair the TUI's phase strip carries: how long the turn on
  // screen has been running, and how much model work the conversation has
  // done in total. The anchor is the engine's own 'started_at' (the host sends
  // it with 'turnStarted'), so a turn this view adopted mid-flight is timed
  // from when it really began rather than from when the window noticed.

  /** When the turn on screen began, in epoch ms; 0 while no turn is timed. */
  var turnClockStartMs = 0;
  /** The one-second repaint, alive only while a turn is running. */
  var turnClockTimer = null;

  /** Finished model work across the conversation, in seconds — the host's own
   *  monotonic total. Absent on a runtime that does not report it. */
  function workedSecs() {
    return sessionStats && typeof sessionStats.workedSecs === 'number' && isFinite(sessionStats.workedSecs)
      ? Math.max(0, sessionStats.workedSecs)
      : 0;
  }

  function turnIsLive() {
    return !!(window.__wvMessages && window.__wvMessages.isStreaming());
  }

  /** Elapsed time of the running turn, or 0 when none is being timed. */
  function liveTurnElapsedMs() {
    if (!turnClockStartMs || !turnIsLive()) return 0;
    return Math.max(0, Date.now() - turnClockStartMs);
  }

  /** The session's worked total as text, or null when it has nothing to add.
   *
   *  Below a minute a fresh session's total is furniture, not information (the
   *  TUI's worked chip uses the same floor), and on a session's first turn the
   *  two readings are the same duration — stating it twice says nothing. */
  function workedReading(turnElapsedMs) {
    var totalMs = workedSecs() * 1000 + Math.max(0, turnElapsedMs || 0);
    if (totalMs < 60000) return null;
    if (turnElapsedMs > 0 && Math.floor(totalMs / 1000) === Math.floor(turnElapsedMs / 1000)) return null;
    var text = window.__wvFormatElapsed(totalMs);
    return text || null;
  }

  function turnClockChipHtml() {
    if (!turnClockStartMs || !turnIsLive()) return '';
    var text = window.__wvFormatElapsed(liveTurnElapsedMs());
    if (!text) return '';
    return '<span class="stat-chip turn-clock" id="turn-clock" title="' +
      __wvEscapeHtml(__i18n.turnElapsedTitle.replace('{duration}', text)) + '">\u23F1 ' +
      __wvEscapeHtml(text) + '</span>';
  }

  function workedChipHtml(turnElapsedMs) {
    var text = workedReading(turnElapsedMs);
    if (!text) return '';
    return '<span class="stat-chip worked" id="worked-clock" title="' +
      __wvEscapeHtml(__i18n.sessionWorkedTooltip) + '">' +
      __wvEscapeHtml(__i18n.sessionWorked.replace('{duration}', text)) + '</span>';
  }

  /** Repaint the clock once a second, in place.
   *
   *  Swapping the two chips' text keeps every other chip's tooltip alive; the
   *  full row is redrawn only when the set of chips itself changes (the worked
   *  reading crossing its floor) or a chip is missing. */
  function tickTurnClock() {
    if (!turnIsLive() || !turnClockStartMs) {
      // Every path that lets go of a turn ends the clock at that moment, so a
      // tick arriving here means a path did not. A re-arm always happens in the
      // same task that dropped the flag, so a whole second with no live turn is
      // proof there is nothing left to count: end the clock rather than let the
      // next turn — which may be announced only by its placeholder — be timed
      // from this one's start.
      endTurnClock();
      return;
    }
    var elapsedMs = liveTurnElapsedMs();
    var clockEl = document.getElementById('turn-clock');
    var workedEl = document.getElementById('worked-clock');
    var workedText = workedReading(elapsedMs);
    if (!clockEl || (!!workedEl !== !!workedText)) {
      renderStatusStats();
      return;
    }
    var text = window.__wvFormatElapsed(elapsedMs);
    if (!text) return;
    clockEl.textContent = '\u23F1 ' + text;
    clockEl.setAttribute('title', __i18n.turnElapsedTitle.replace('{duration}', text));
    if (workedEl && workedText) {
      workedEl.textContent = __i18n.sessionWorked.replace('{duration}', workedText);
    }
  }

  /** Anchor the clock on the turn the host named. The start instant is the
   *  engine's own; absent (a queued turn) or in the future (clock skew), the
   *  receipt time is the honest anchor. */
  function startTurnClock(startedAtMs) {
    var now = Date.now();
    turnClockStartMs = (typeof startedAtMs === 'number' && isFinite(startedAtMs) && startedAtMs > 0 && startedAtMs <= now)
      ? startedAtMs
      : now;
    if (!turnClockTimer) turnClockTimer = setInterval(tickTurnClock, 1000);
    renderStatusStats();
  }

  /** Arm the clock for a turn whose start this view never heard — a
   *  server-initiated turn, or a redraw around one. Any anchor already held for
   *  the turn on screen is kept, so re-arming never restarts the count. */
  function ensureTurnClock() {
    if (!turnClockStartMs) turnClockStartMs = Date.now();
    if (!turnClockTimer) turnClockTimer = setInterval(tickTurnClock, 1000);
  }

  /** The turn ended: forget its start so the next turn is timed from its own
   *  beginning, and take the reading off the row. */
  function endTurnClock() {
    turnClockStartMs = 0;
    if (turnClockTimer) {
      clearInterval(turnClockTimer);
      turnClockTimer = null;
    }
    renderStatusStats();
  }

  function renderStatusStats() {
    if (!statusStatsEl) return;
    var statsHtml = '';
    if (runtimeVersion) {
      statsHtml += '<span class="stat-chip">TUI ' + __wvEscapeHtml(runtimeVersion) + '</span>';
    }
    // The live readings first: how long the turn has been running and how much
    // work the conversation has done, then context, cost and tokens.
    var turnElapsed = liveTurnElapsedMs();
    statsHtml += turnClockChipHtml();
    statsHtml += workedChipHtml(turnElapsed);
    // Right after the version, before cost: this is the reading that decides
    // whether the next turn still fits, so it belongs on the row that answers
    // what this session is costing.
    statsHtml += contextChipHtml();
    if (sessionStats && sessionStats.cost) {
      statsHtml += '<span class="stat-chip cost">' + __wvEscapeHtml(sessionStats.cost) + '</span>';
    }
    if (sessionStats && sessionStats.cacheHitRate !== undefined) {
      var rate = parseFloat(sessionStats.cacheHitRate);
      var cacheClass = 'cache-neutral';
      if (rate > 80) cacheClass = 'cache-good';
      else if (rate >= 40) cacheClass = 'cache-warn';
      else if (rate > 0) cacheClass = 'cache-bad';
      statsHtml += '<span class="stat-chip ' + cacheClass + '">Cache: ' + sessionStats.cacheHitRate + '%</span>';
    }
    if (sessionStats && (sessionStats.totalInputTokens || sessionStats.totalOutputTokens)) {
      statsHtml += '<span class="stat-chip tokens">\\u2191' + Number(sessionStats.totalInputTokens || 0).toLocaleString() + ' \\u2193' + Number(sessionStats.totalOutputTokens || 0).toLocaleString() + '</span>';
    } else if (sessionStats && sessionStats.totalTokens) {
      // Session view mode: the persisted session records only a grand
      // token total (no input/output split), so render a sum chip instead
      // of hiding all token information.
      statsHtml += '<span class="stat-chip tokens">\\u03a3' + Number(sessionStats.totalTokens).toLocaleString() + '</span>';
    }
    statusStatsEl.innerHTML = statsHtml;
  }

  // ── Provider / model dropdown renderers ──
  // These rebuild the dropdown items from data pushed by the backend so the
  // picker reflects the live provider registry instead of the hard-coded
  // deepseek-only list baked into the HTML.

  // The provider list + active ids last pushed by the backend. The dropdown,
  // the chip and the stale-response guard all read the same source, so a label
  // can never describe a different route than the one that is selected.
  var lastProviders = [];
  var lastProvider = '';
  var lastProviderId = '';
  // The route whatever is on screen runs on — the open conversation's, or a
  // viewed session's — pushed alongside the picker's.
  var lastViewProvider = '';
  var lastViewProviderId = '';

  // Two user-defined routes report the same generic id ('custom') and differ
  // only by 'model_provider_id', so an entry is the selected one only when
  // both match. An engine that does not report 'current_provider_id' predates
  // named routes entirely — fall back to the id so nothing regresses there.
  function providerEntryIsActive(p, currentId, currentExactId, exactKnown) {
    if (p.id !== currentId) return false;
    if (!exactKnown) return true;
    return (p.model_provider_id || '') === (currentExactId || '');
  }

  /** Whether what is on screen runs on a different route than the picker's.
   *
   *  A conversation keeps the provider it was created on and a viewed session
   *  carries its own, so once the picker has moved on, "where will my next
   *  message go" and "what did I just switch to" are different routes. The
   *  chip and the model list answer the first question; the dropdown still
   *  marks the second. */
  function threadRouteDiffers() {
    if (!lastViewProvider) return false;
    if (lastViewProvider !== (lastProvider || '')) return true;
    return (lastViewProviderId || '') !== (lastProviderId || '');
  }

  /** The provider pair the model list must be requested for: the one on screen
   *  when there is something, otherwise the picker's. */
  function modelListRoute() {
    if (lastViewProvider) {
      return { provider: lastViewProvider, providerId: lastViewProviderId || '' };
    }
    return { provider: lastProvider || '', providerId: lastProviderId || '' };
  }

  /** Paint the chip from the cached catalog — one place decides the label, so
   *  the chip, the dropdown's mark and the model guard cannot disagree. */
  function applyProviderLabel() {
    if (!currentProviderEl) return;
    var route = modelListRoute();
    // The chip carries the route the model list is fetched for, so the answer's
    // own guard (chip route vs answer route) compares like with like.
    currentProviderEl.setAttribute('data-provider-id', route.provider || '');
    currentProviderEl.setAttribute('data-model-provider-id', route.providerId || '');
    var entry = providerEntryFor(route.provider, route.providerId);
    var label = entry
      ? __cwProviderLabel(entry, lastProviders, __cwProviderText)
      : (route.providerId || route.provider || '');
    if (threadRouteDiffers()) label = label + ' · ' + __i18n.threadRouteMarker;
    currentProviderEl.textContent = label;
  }

  /** The catalog entry for a route, by the same pair the picker matches on. */
  function providerEntryFor(providerId, exactId) {
    if (!providerId) return null;
    var exactKnown = !!exactId;
    for (var i = 0; i < lastProviders.length; i++) {
      if (providerEntryIsActive(lastProviders[i], providerId, exactId, exactKnown)) {
        return lastProviders[i];
      }
    }
    return null;
  }

  // ── Asking before something spends this conversation's cached prefix ──
  //
  // Two actions do: moving the conversation onto another route, and switching
  // its model within the route. Both ask here, in one dialog, and the host
  // writes nothing until it is answered.

  /** The question on screen, while the dialog is open. */
  var routeMovePrompt = null;

  /** The name a route is shown by, from the catalog the picker already holds. */
  function routeMoveLabel(provider, providerId) {
    var entry = providerEntryFor(provider, providerId);
    if (entry) return __cwProviderLabel(entry, lastProviders, __cwProviderText);
    return providerId || provider || '';
  }

  /** Fill the {tokens} of a translated sentence.
   *
   *  Split/join rather than a plain string replace: these sentences name a
   *  route at both ends ({from} ... {from}), and replacing a plain string
   *  pattern takes only the first occurrence — which left the tail of the
   *  warning reading literally "{from}" and "{to}". Split/join also cannot
   *  eat {fromModel} while filling {from}, which taking them in the other order
   *  would. */
  function fillTemplate(template, values) {
    var text = String(template);
    for (var key in values) {
      if (!Object.prototype.hasOwnProperty.call(values, key)) continue;
      text = text.split('{' + key + '}').join(String(values[key]));
    }
    return text;
  }

  function closeRouteMoveDialog() {
    routeMovePrompt = null;
    var overlay = document.getElementById('route-move-overlay');
    if (overlay) overlay.classList.remove('open');
  }

  function openRouteMoveDialog(prompt) {
    var overlay = document.getElementById('route-move-overlay');
    var body = document.getElementById('route-move-body');
    if (!overlay || !body) return;
    routeMovePrompt = prompt;
    var titleEl = document.getElementById('route-move-title');
    var confirmBtn = document.getElementById('route-move-confirm');
    var model = prompt.model || '';
    if (prompt.kind === 'model') {
      // Same question, same cost: the prefix a provider cached belongs to one
      // model, so the next message is sent whole there too.
      if (titleEl) titleEl.textContent = __i18n.modelChangeTitle;
      if (confirmBtn) confirmBtn.textContent = __i18n.modelChangeConfirm;
      body.textContent = fillTemplate(__i18n.modelChangeBody, {
        from: routeMoveLabel(prompt.provider, prompt.providerId),
        fromModel: prompt.fromModel || '',
        model: model,
      });
    } else {
      if (titleEl) titleEl.textContent = __i18n.routeMoveTitle;
      if (confirmBtn) confirmBtn.textContent = __i18n.routeMoveConfirm;
      body.textContent = fillTemplate(__i18n.routeMoveBody, {
        from: routeMoveLabel(prompt.from, prompt.fromProviderId),
        to: routeMoveLabel(prompt.provider, prompt.providerId),
        model: model,
      });
    }
    overlay.classList.add('open');
  }

  /** Answer the open question — true to go ahead, false for no. Nothing is
   *  posted when there is no question, so a stray click cannot answer one that
   *  has already been settled. */
  function answerRouteMove(accept) {
    var prompt = routeMovePrompt;
    closeRouteMoveDialog();
    if (!prompt) return;
    vscode.postMessage({ type: 'routeMoveAnswer', accept: !!accept });
  }

  (function wireRouteMoveDialog() {
    var overlay = document.getElementById('route-move-overlay');
    var confirmBtn = document.getElementById('route-move-confirm');
    var cancelBtn = document.getElementById('route-move-cancel');
    if (confirmBtn) confirmBtn.addEventListener('click', function() { answerRouteMove(true); });
    if (cancelBtn) cancelBtn.addEventListener('click', function() { answerRouteMove(false); });
    // Clicking the dimmed area answers no, the way the other overlays close —
    // but only when the press landed there too: a press inside the dialog that
    // slips past its edge reports this overlay as the click's target and would
    // otherwise answer the question for the reader.
    if (overlay) {
      var backdropClicked = __wvBackdropClickGuard(overlay);
      overlay.addEventListener('click', function(e) {
        if (backdropClicked(e)) answerRouteMove(false);
      });
    }
  })();

  /**
   * The workspace-trust banner.
   *
   * The verdict is the engine's, pushed on the workspaceTrust message; the
   * webview only renders it and reports the click. Hiding is local and lasts
   * until the panel reloads: the host does not record a dismissal, so a
   * decision this consequential is never suppressed for good by one stray
   * click.
   */
  var workspaceTrustBannerEl = document.getElementById('workspace-trust-banner');
  var workspaceTrustGrantEl = document.getElementById('workspace-trust-grant');
  /** One write in flight at a time. The disabled attribute already stops a
   *  real mouse, but the decision must not be filed twice however the click
   *  arrives, so the guard is in the handler too. */
  var workspaceTrustPending = false;
  /** A hide applies to this panel only. The host records no dismissal, so the
   *  banner returns on the next reload rather than being silenced for good by
   *  one stray click. */
  var workspaceTrustDismissed = false;

  function renderWorkspaceTrustBanner(msg) {
    if (!workspaceTrustBannerEl) return;
    // supported: false is an engine that cannot answer the question at all; a
    // banner whose button would 404 is worse than no banner.
    if (!msg.supported || msg.trusted) {
      workspaceTrustBannerEl.setAttribute('hidden', '');
      return;
    }
    if (workspaceTrustDismissed) return;
    workspaceTrustBannerEl.removeAttribute('hidden');
    // The host re-announces the state after a refusal, which is what puts the
    // button back; until then the write it started is still the open one.
    workspaceTrustPending = false;
    if (workspaceTrustGrantEl) workspaceTrustGrantEl.disabled = false;
  }

  (function wireWorkspaceTrustBanner() {
    var terminalEl = document.getElementById('workspace-trust-terminal');
    var dismissEl = document.getElementById('workspace-trust-dismiss');
    if (workspaceTrustGrantEl) {
      workspaceTrustGrantEl.addEventListener('click', function() {
        if (workspaceTrustPending) return;
        workspaceTrustPending = true;
        workspaceTrustGrantEl.disabled = true;
        vscode.postMessage({ type: 'trustWorkspace' });
      });
    }
    if (terminalEl) {
      terminalEl.addEventListener('click', function() {
        vscode.postMessage({ type: 'showWorkspaceTrustHelp' });
      });
    }
    if (dismissEl && workspaceTrustBannerEl) {
      dismissEl.addEventListener('click', function() {
        workspaceTrustDismissed = true;
        workspaceTrustBannerEl.setAttribute('hidden', '');
      });
    }
  })();

  function renderProviderDropdown(providers, currentId, currentExactId, viewProvider, viewProviderId) {
    if (!dropdownProviderEl) return;
    lastProviders = providers;
    lastProvider = currentId || '';
    lastProviderId = currentExactId || '';
    lastViewProvider = viewProvider || '';
    lastViewProviderId = viewProviderId || '';
    var exactKnown = !!lastProviderId;
    dropdownProviderEl.innerHTML = '';
    for (var i = 0; i < providers.length; i++) {
      var p = providers[i];
      var isActive = providerEntryIsActive(p, currentId, currentExactId, exactKnown);
      // A route with no key configured is not a choice — it only spends the
      // user's first message to explain itself, and the two DeepSeek routes
      // proved how expensive that is. The route that is already active stays
      // listed whatever its state, or the chip would name a row the picker
      // cannot show.
      if (!__cwProviderVisible(p, isActive)) continue;
      var item = document.createElement('div');
      item.className = 'dropdown-item';
      item.setAttribute('data-value', p.id);
      // The exact configured id is what names one route when several share the
      // generic kind; the switch request carries both.
      item.setAttribute('data-model-provider-id', p.model_provider_id || '');
      // Route id appended whenever two rows share a display name (both DeepSeek
      // routes are called "DeepSeek"), plus the credential state when the route
      // is not ready.
      var label = __cwProviderLabel(p, providers, __cwProviderText);
      if (isActive) {
        label = label + ' \\u2713';
      }
      item.textContent = label;
      dropdownProviderEl.appendChild(item);
    }
    applyProviderLabel();
  }

  function renderModelDropdown(models, currentModel) {
    if (!dropdownModelEl) return;
    dropdownModelEl.innerHTML = '';
    for (var i = 0; i < models.length; i++) {
      var id = models[i];
      var item = document.createElement('div');
      item.className = 'dropdown-item';
      item.setAttribute('data-value', id);
      item.textContent = id === currentModel ? id + ' \\u2713' : id;
      dropdownModelEl.appendChild(item);
    }
  }

  // ── Tell extension we're ready ──
  vscode.postMessage({ type: 'webviewReady' });

  // ── Settings dropdown handlers ──
  (function(){
    var settingBars = ['settings-bar', 'toolbar']
      .map(function(id){ return document.getElementById(id); })
      .filter(Boolean);
    if (!settingBars.length) return;

    function closeAllDropdowns() {
      for (var i = 0; i < settingBars.length; i++) {
        var menus = settingBars[i].querySelectorAll('.dropdown-menu');
        for (var j = 0; j < menus.length; j++) { menus[j].classList.remove('open'); }
      }
    }

    function highlightCurrent(dropdown) {
      var wrapper = dropdown.parentElement;
      var valueEl = wrapper.querySelector('.setting-value');
      // Prefer the canonical data-value (mode/posture show friendly labels);
      // fall back to the visible text for dropdowns whose value is its label.
      var currentVal = valueEl
        ? (valueEl.getAttribute('data-value') || valueEl.textContent).trim()
        : '';
      var setting = wrapper.getAttribute('data-setting');
      var items = dropdown.querySelectorAll('.dropdown-item');
      for (var i = 0; i < items.length; i++) {
        // A dropdown holds the same roster twice, scoped: the top group is this
        // thread's value, the bottom one the startup default. Each group is
        // compared against its own source, so the two marks can differ without
        // either of them lying.
        var scope = items[i].getAttribute('data-scope') || 'thread';
        var expected = scope === 'default' ? (scopedDefaults[setting] || '') : currentVal;
        items[i].classList.toggle(
          'selected',
          !!expected && items[i].getAttribute('data-value') === expected,
        );
      }
    }

    function onClick(e) {
      var target = e.target;

      // Toggle dropdown on setting-value click
      if (target.classList.contains('setting-value')) {
        var dropdown = target.parentElement.querySelector('.dropdown-menu');
        if (!dropdown) return;
        var isOpen = dropdown.classList.contains('open');
        closeAllDropdowns();
        if (!isOpen) {
          highlightCurrent(dropdown);
          dropdown.classList.add('open');
        }
        e.stopPropagation();
        return;
      }

      // Select item from dropdown
      if (target.classList.contains('dropdown-item')) {
        var val = target.getAttribute('data-value');
        var exactVal = target.getAttribute('data-model-provider-id') || '';
        var dd = target.parentElement;
        var setting = dd.parentElement.getAttribute('data-setting');
        closeAllDropdowns();
        if (val && setting) {
          var scope = target.getAttribute('data-scope') || 'thread';
          if (scope === 'default' && (setting === 'mode' || setting === 'posture')) {
            // The lower group sets the startup default only. The active thread
            // keeps its own value, so nothing here patches it — that is the
            // whole point of splitting the two scopes apart.
            vscode.postMessage(setting === 'mode'
              ? { type: 'setDefaultMode', mode: val }
              : { type: 'setDefaultPosture', posture: val });
          } else if (setting === 'mode') {
            vscode.postMessage({ type: 'slashCommand', command: '/mode', args: val });
          } else if (setting === 'posture') {
            vscode.postMessage({ type: 'setPosture', posture: val });
          } else if (setting === 'model') {
            vscode.postMessage({ type: 'slashCommand', command: '/model', args: val });
          } else if (setting === 'reasoning') {
            vscode.postMessage({ type: 'slashCommand', command: '/reasoning', args: val });
          } else if (setting === 'provider') {
            // Switching provider triggers a runtime reload. The model list
            // will be re-rendered when the backend pushes providerModels.
            // A named custom route is named by its exact configured id; the
            // generic kind alone would be ambiguous between two of them.
            vscode.postMessage({
              type: 'switchProvider',
              provider: val,
              providerId: exactVal || undefined,
            });
          }
        }
      }
    }

    for (var k = 0; k < settingBars.length; k++) {
      settingBars[k].addEventListener('click', onClick);
    }
  })();

  // Close dropdowns when clicking elsewhere
  document.addEventListener('click', function() {
    var containers = ['settings-bar', 'toolbar'];
    for (var c = 0; c < containers.length; c++) {
      var bar = document.getElementById(containers[c]);
      if (!bar) continue;
      var menus = bar.querySelectorAll('.dropdown-menu');
      for (var i = 0; i < menus.length; i++) { menus[i].classList.remove('open'); }
    }
  });

  // ── Keyboard shortcuts for global navigation ──
  document.addEventListener('keydown', function(e) {
    // Esc answers the route question the same way its ✕ does. It is checked
    // before the shortcuts below so a dialog on screen owns the keyboard.
    if (e.key === 'Escape' && routeMovePrompt) {
      e.preventDefault();
      answerRouteMove(false);
      return;
    }
    // Ctrl+Up / Ctrl+Down: jump between user messages
    if ((e.ctrlKey || e.metaKey) && e.key === 'ArrowUp') {
      e.preventDefault();
      if (window.__wvMessages && window.__wvMessages.jumpToUserMessage) {
        window.__wvMessages.jumpToUserMessage('prev');
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'ArrowDown') {
      e.preventDefault();
      if (window.__wvMessages && window.__wvMessages.jumpToUserMessage) {
        window.__wvMessages.jumpToUserMessage('next');
      }
    }
  });

  // ── Main message handler ──
  window.addEventListener('message', function(event) {
    var msg = event.data;
    // One choke point for the stall deadline: every message the turn's own
    // activity is reported in arrives here, so renewing before the switch is
    // what keeps the deadline a bound on silence rather than on turn length.
    renewStallTimeoutFor(msg);
    switch (msg.type) {
      case 'ready':
        window.__wvSidebar.closeTaskDetail();
        window.__wvSidebar.closeAgentDetail();
        if (window.__wvFleet) window.__wvFleet.closeFleetDetail();
        setStreamingState(false, '${tr.ready} (' + (msg.model || 'deepseek-v4-pro') + ')');
        if (msg.mode) applyModeDisplay(msg.mode);
        if (msg.posture) applyPostureDisplay(msg.posture);
        if (msg.model) currentModelEl.textContent = msg.model;
        if (msg.reasoningEffort) currentReasoningEl.textContent = msg.reasoningEffort;
        if (msg.provider) {
          lastProvider = msg.provider;
          lastProviderId = msg.providerId || '';
          applyProviderLabel();
        }
        runtimeVersion = msg.runtimeVersion || runtimeVersion || '';
        renderStatusStats();
        break;

      case 'settingsUpdated':
        if (msg.model) {
          setStreamingState(false, '${tr.ready} (' + msg.model + ')');
        }
        if (msg.mode) applyModeDisplay(msg.mode);
        if (msg.posture) applyPostureDisplay(msg.posture);
        if (msg.model) currentModelEl.textContent = msg.model;
        if (msg.reasoningEffort) currentReasoningEl.textContent = msg.reasoningEffort;
        if (msg.provider) {
          lastProvider = msg.provider;
          lastProviderId = msg.providerId || '';
          applyProviderLabel();
        }
        break;

      case 'workspaceTrust':
        renderWorkspaceTrustBanner(msg);
        break;

      case 'scopedDefaults':
        // Startup defaults for new threads — the lower half of the mode and
        // permission dropdowns. The menus close the moment a value is picked,
        // so caching is enough: highlightCurrent re-marks every time one opens.
        scopedDefaults.mode = msg.mode || '';
        scopedDefaults.posture = msg.posture || '';
        break;

      case 'routeMovePrompt':
        // The host is asking before it writes: either moving the open
        // conversation onto another route, or switching its model. Both spend
        // the provider's cached prefix of this conversation, so both are asked
        // here, inside the panel, and nothing is written until this answers.
        openRouteMoveDialog({
          kind: msg.kind || 'route',
          provider: msg.provider || '',
          providerId: msg.providerId || '',
          from: msg.from || '',
          fromProviderId: msg.fromProviderId || '',
          fromModel: msg.fromModel || '',
          model: msg.model || '',
        });
        break;

      case 'providersUpdated':
        // Backend pushed the full provider list, the picker's active route, and
        // the route the open conversation runs on. Re-render the provider
        // dropdown, then ask for the *conversation's* model list: that is the
        // list whose models the next message can actually use, and offering
        // another route's models here is how deepseek-flash was picked for a
        // thread pinned to the Zhipu route.
        if (Array.isArray(msg.providers) && dropdownProviderEl && currentProviderEl) {
          renderProviderDropdown(
            msg.providers,
            msg.current || '',
            msg.currentProviderId || '',
            msg.viewProvider || '',
            msg.viewProviderId || ''
          );
          var route = modelListRoute();
          if (!route.provider) {
            route = { provider: msg.providers[0] && msg.providers[0].id, providerId: '' };
          }
          if (route.provider) {
            vscode.postMessage({
              type: 'requestProviderModels',
              provider: route.provider,
              providerId: route.providerId || undefined,
            });
          }
        }
        break;

      case 'providerModels':
        // Backend pushed the model catalog for a provider. Re-render the
        // model dropdown. For pass-through providers (Ollama, Custom) with
        // no built-in catalog, show a placeholder item so the dropdown
        // isn't empty — the user can still set a model via /model.
        if (dropdownModelEl) {
          var activeProviderId = currentProviderEl
            ? (currentProviderEl.getAttribute('data-provider-id') || '').trim()
            : '';
          var activeExactId = currentProviderEl
            ? (currentProviderEl.getAttribute('data-model-provider-id') || '').trim()
            : '';
          var responseProviderId = (msg.provider || '').trim();
          var responseExactId = (msg.providerId || '').trim();
          // Both halves must match, or a slower answer for a sibling custom
          // route would repaint the model list of the one just selected.
          if (
            (activeProviderId && responseProviderId && activeProviderId !== responseProviderId) ||
            activeExactId !== responseExactId
          ) {
            break;
          }
          var models = Array.isArray(msg.models) ? msg.models : [];
          var selectedModel = (msg.currentModel || '').trim();
          if (!selectedModel && currentModelEl) {
            selectedModel = currentModelEl.textContent.trim();
          }
          if (selectedModel && currentModelEl) {
            currentModelEl.textContent = selectedModel;
            setStreamingState(false, '${tr.ready} (' + selectedModel + ')');
          }
          if (models.length === 0 && !msg.hasCatalog) {
            // No-catalog provider: show a single placeholder hint.
            dropdownModelEl.innerHTML = '';
            var hint = document.createElement('div');
            hint.className = 'dropdown-item';
            hint.setAttribute('data-value', '');
            hint.textContent = '(enter model id with /model)';
            hint.style.opacity = '0.6';
            hint.style.pointerEvents = 'none';
            dropdownModelEl.appendChild(hint);
          } else {
            renderModelDropdown(models, selectedModel);
          }
        }
        break;

      case 'sessionList':
        window.__wvSidebar.setSessions(msg.sessions || []);
        window.__wvSidebar.setShowAllWorkspaces(!!msg.showAllWorkspaces);
        // The filter state is the extension's — it decided which query to ask
        // — so the rail takes it back with the rows, exactly as it takes the
        // workspace scope. Rendering from a local guess would let a dimmed
        // cabinet describe a list that includes archived rows.
        window.__wvSidebar.setShowArchivedSessions(!!msg.showArchivedSessions);
        window.__wvSidebar.renderSessions();
        break;

      case 'threadList':
        window.__wvSidebar.setThreads(msg.threads || []);
        window.__wvSidebar.setShowAllWorkspaces(!!msg.showAllWorkspaces);
        window.__wvSidebar.renderThreads();
        // The toolbar Agent chip (label, tooltip, click target) is refreshed by
        // renderThreads: it reads this same list, so the count it shows and the
        // request it offers to answer cannot disagree.
        break;

      case 'threadListLoading':
        // The summary fetch is the slow part of the rail (seconds, not
        // milliseconds), so the rail shows what it is doing instead of an
        // empty list that reads as "no threads".
        if (window.__wvSidebar && window.__wvSidebar.renderThreadListStatus) {
          window.__wvSidebar.renderThreadListStatus(
            msg.failed ? 'failed' : (msg.loading ? 'loading' : null),
          );
        }
        break;

      case 'sessionFilterState':
        // The filter alone, with no rows: published the moment a toggle is
        // clicked so its state answers the click instead of waiting out the
        // listing. The rows that follow carry the same state.
        window.__wvSidebar.setShowAllWorkspaces(!!msg.showAllWorkspaces);
        window.__wvSidebar.setShowArchivedSessions(!!msg.showArchivedSessions);
        window.__wvSidebar.renderSessions();
        break;

      case 'threadAttention':
        if (window.__wvSidebar && window.__wvSidebar.showThreadAttention) {
          window.__wvSidebar.showThreadAttention(msg);
        }
        break;

      case 'sessionLoaded':
        // A viewed session can be opened as a live conversation, which is what
        // makes its turns branchable at all — so the action belongs to this
        // view and only this view.
        showContinueSession(true);
        window.__wvSidebar.setActiveSessionId(msg.sessionId || null);
        window.__wvSidebar.renderSessions();
        // A saved session is viewed without a thread, so no thread is the one
        // on screen any more. Both the rail's "needs you" grouping and the
        // toolbar chip hide the thread they think the view holds — leave the
        // last one named here and a session view silently hides its requests
        // from both.
        window.__wvSidebar.setActiveThreadId(null);
        window.__wvSidebar.renderThreads();
        // A saved session is viewed without a thread, so the goal slot belongs
        // to no thread at all: drop the previous one's card, its background
        // list and any open editor before the extension pushes the session's
        // own state (the goal control plane is thread-scoped).
        if (window.__wvGoal) window.__wvGoal.reset();
        break;

      case 'conversationLoading':
        // The host names a wait it is in: rebuilding a conversation for this
        // view takes seconds when the session is large, and the view is not
        // idle while it does. A loading:false reply is the host's own "the
        // wait is over even though nothing was drawn"; a failed load reports
        // that on its own, so this is only the quiet path.
        if (window.__wvMessages) {
          if (msg.loading === false) {
            if (window.__wvMessages.clearLoading) window.__wvMessages.clearLoading();
          } else if (window.__wvMessages.renderLoading) {
            window.__wvMessages.renderLoading(msg.text);
          }
        }
        break;

      case 'threadLoaded':
        showContinueSession(false);
        window.__wvSidebar.setActiveThreadId(msg.threadId || msg.thread?.id || null);
        window.__wvSidebar.renderThreads();
        // Close any open detail overlay from the previous thread
        window.__wvSidebar.closeTaskDetail();
        window.__wvSidebar.closeAgentDetail();
        if (window.__wvFleet) window.__wvFleet.closeFleetDetail();
        // Clear stale work/changes state from previous thread
        window.__wvSidebar.setWorkState({ checklist: [], checklistCompletionPct: 0, strategy: [] });
        window.__wvSidebar.setChangesState([]);
        window.__wvSidebar.renderWork();
        window.__wvSidebar.renderChanges();
        // Clear stale task/agent data from previous thread
        window.__wvSidebar.renderTasks([]);
        window.__wvSidebar.setAgentRuns([]);
        window.__wvSidebar.renderAgents([]);
        // The goal slot is thread-scoped too. Switching threads is a real view
        // change, not one of the pushes applyState is built to survive: an
        // editor left open here would keep the draft written for the thread we
        // just left and save it against this one. The extension pushes this
        // thread's goal (goalState) right after this message, which is what
        // draws the new card.
        if (window.__wvGoal) window.__wvGoal.reset();
        break;

      case 'taskList':
        window.__wvSidebar.renderTasks(msg.tasks || []);
        break;

      case 'mcpServerList':
        window.__wvSidebar.renderMcp({
          servers: msg.servers || [],
          revision: msg.revision || '',
          supported: msg.supported !== false
        });
        break;

      case 'mcpTools':
        window.__wvSidebar.renderMcpTools(msg.server, msg.tools || [], msg.connections || []);
        break;

      case 'mcpImports':
        window.__wvSidebar.renderMcpImports({
          candidates: msg.candidates || [],
          problems: msg.problems || []
        });
        break;

      case 'openMcpPanel':
        window.__wvSidebar.showMcpPanel();
        break;

      case 'skillList':
        window.__wvSidebar.renderSkills({
          skills: msg.skills || [],
          directory: msg.directory || '',
          warnings: msg.warnings || []
        });
        if (window.__wvInput && window.__wvInput.setSkillNames) {
          window.__wvInput.setSkillNames(
            (msg.skills || []).map(function(s) { return s.name; })
          );
        }
        break;

      case 'commandCatalog':
        // The engine's command tail (what the GUI neither handles nor
        // lists), for slash-menu completion of the engine's own surface.
        if (window.__wvInput && window.__wvInput.setEngineCommands) {
          window.__wvInput.setEngineCommands(msg.commands || []);
        }
        break;

      case 'skillArmed': {
        // The host owns the armed skill; this only paints the composer chip.
        // A null name is the disarm (sent back after the arming was consumed
        // by a send, and by the chip's own ✕).
        var armedEl = document.getElementById('skill-armed');
        var armedLabel = document.getElementById('skill-armed-label');
        if (armedEl && armedLabel) {
          if (msg.name) {
            armedLabel.textContent = (__i18n.skillsArmed || "Skill '{name}' armed")
              .replace('{name}', msg.name);
            armedEl.hidden = false;
          } else {
            armedLabel.textContent = '';
            armedEl.hidden = true;
          }
        }
        break;
      }

      case 'agentRunList':
        window.__wvSidebar.setAgentRuns(msg.runs || []);
        window.__wvSidebar.renderAgents(msg.runs || []);
        break;

      case 'fleetRunList':
        if (window.__wvFleet) {
          window.__wvFleet.setFleetRuns(msg.runs || []);
          window.__wvFleet.setFleetStatus(msg.status || null);
          window.__wvFleet.renderFleet();
        }
        break;

      case 'fleetProfiles':
        if (window.__wvFleet) {
          window.__wvFleet.setFleetProfiles(msg.profiles || []);
        }
        break;

      case 'fleetRunDetail':
        if (window.__wvFleet) {
          window.__wvSidebar.closeTaskDetail();
          window.__wvSidebar.closeAgentDetail();
          window.__wvFleet.showFleetDetail(msg);
        }
        break;

      case 'fleetEvent':
        if (window.__wvFleet) {
          window.__wvFleet.handleFleetEvent(msg.event);
        }
        break;

      case 'fleetSessionReply':
        if (window.__wvFleet) {
          window.__wvFleet.showFleetReply(msg.sessionId, msg.reply);
        }
        break;

      case 'goalState':
        if (window.__wvGoal) {
          // applyState, not a setGoal/setEditing pair: it keeps an editor the
          // user has open (these pushes are usually unrelated: sidebar refresh,
          // thread switch, turn end) and skips the redraw when the rendered
          // state is unchanged. Rebuilding the slot swaps the button node out
          // from under the cursor — a click spanning the rebuild lands on the
          // common ancestor and never reaches the button, which read as "＋ Set
          // goal does nothing" — and it threw away the draft.
          window.__wvGoal.applyState(msg.goal || null, msg.backgroundGoals || []);
        }
        break;

      case 'workState':
        window.__wvSidebar.setWorkState({
          checklist: msg.checklist || [],
          checklistCompletionPct: msg.checklistCompletionPct || 0,
          strategy: msg.strategy || [],
        });
        window.__wvSidebar.renderWork();
        break;

      case 'changesState':
        window.__wvSidebar.setChangesState(msg.changes || [], msg.turns || []);
        window.__wvSidebar.renderChanges();
        break;

      case 'memoryState':
        // The panel draws the engine's answer, capabilities included: the
        // review and forget controls come from canReview / canForget, so a
        // runtime that does not grant them shows no button rather than one
        // that fails on click.
        window.__wvSidebar.renderMemory({
          entries: msg.entries || [],
          canReview: !!msg.canReview,
          canForget: !!msg.canForget,
          truncated: !!msg.truncated,
          problem: msg.problem || null
        });
        break;

      case 'memosState':
        // The Activity tab's Memos section: every conversation's parked prompts,
        // grouped by the conversation they wait in. The host owns the read; this
        // only paints what it sent.
        if (window.__wvSidebar && window.__wvSidebar.renderMemos) {
          window.__wvSidebar.renderMemos({ groups: Array.isArray(msg.groups) ? msg.groups : [] });
        }
        break;

      case 'automationCreated':
      case 'automationUpdated':
        // The form waits for this: only the host knows whether the engine
        // accepted the schedule, so the dialog closes on the answer rather
        // than on the click. Creating and editing share one form, so they
        // share one acknowledgment.
        if (window.__wvSidebar && window.__wvSidebar.settleAutomationSave) {
          window.__wvSidebar.settleAutomationSave(true);
        }
        break;

      case 'automationCreateFailed':
      case 'automationUpdateFailed':
        if (window.__wvSidebar && window.__wvSidebar.settleAutomationSave) {
          window.__wvSidebar.settleAutomationSave(false, msg.message ? String(msg.message) : '');
        }
        break;

      case 'automationsState':
        // The Activity tab's Automations section. Rows and their actions are
        // posted by the host, which is the only half that talks to the
        // Runtime API; a create is acknowledged with a fresh list, not with
        // the row painted here.
        if (window.__wvSidebar && window.__wvSidebar.renderAutomations) {
          window.__wvSidebar.renderAutomations({
            automations: Array.isArray(msg.automations) ? msg.automations : [],
            loaded: msg.loaded !== false,
            problem: msg.problem ? String(msg.problem) : null
          });
        }
        break;

      case 'apiCapabilities':
        apiCapabilities = Object.assign({}, apiCapabilities, msg.capabilities || {});
        window.__wvApiCapabilities = apiCapabilities;
        window.__wvInput.applyApiCapabilities();
        window.__wvSidebar.renderWork();
        break;

      case 'taskDetail':
        window.__wvSidebar.closeAgentDetail();
        window.__wvSidebar.showTaskDetail(msg.task);
        break;

      case 'agentDetail':
        window.__wvSidebar.closeTaskDetail();
        window.__wvSidebar.showAgentDetail(msg.run);
        break;

      case 'loadHistory':
        window.__wvSidebar.closeTaskDetail();
        window.__wvSidebar.closeAgentDetail();
        if (window.__wvFleet) window.__wvFleet.closeFleetDetail();
        // Clear shared diff store when switching sessions so stale entries
        // from the previous session don't leak into the new one.
        _diffStore.clear();
        _diffIdCounter.value = 0;
        // A history load replaces the whole conversation (thread/session
        // switch, or a webview reload), so end any running-turn display here.
        // This used to happen as a side effect of the trailing status
        // message, which no longer touches the streaming state.
        window.__wvMessages.setStreaming(false);
        var loadHistoryTimeout = window.__wvMessages.getStreamingTimeout();
        if (loadHistoryTimeout) {
          clearTimeout(loadHistoryTimeout);
          window.__wvMessages.setStreamingTimeout(null);
        }
        setStreamingState(false, __i18n.ready);
        clearTranscript();
        // Draw the whole conversation inside one batch, then pin once. Row by
        // row the transcript pinned after every append, and each of those
        // assignments forces the layout the lazy rows exist to avoid — while
        // still landing on the sum of the per-row height estimates rather than
        // on the end the rows really take. Closing the batch is what scrolls,
        // and it keeps re-pinning for the frames it takes those rows to paint.
        if (window.__wvMessages.beginTranscriptBatch) window.__wvMessages.beginTranscriptBatch();
        try {
          for (var i = 0; i < msg.messages.length; i++) {
            var m = msg.messages[i];
            var showRole = !msg.compactMode || !!m._realContent;
            window.__wvMessages.addMessage(m, showRole);
          }
          // A rebuilt plan-mode conversation keeps the approve action it had
          // live: the backend names the message that should carry it.
          if (msg.planApprovalFor && window.__wvMessages.renderPlanApproveButton) {
            window.__wvMessages.renderPlanApproveButton(msg.planApprovalFor);
          }
        } finally {
          if (window.__wvMessages.endTranscriptBatch) window.__wvMessages.endTranscriptBatch();
        }
        // A transcript that ends on a streaming assistant bubble is a turn the
        // engine is still running: adopting one while switching back, opening
        // a thread that has a turn in flight, or resuming a session into an
        // already-busy thread. The reset above cannot stay the last word on
        // the streaming state — the host posts that turn's 'turnStarted' and
        // its streaming placeholder *before* this draw, and a rebuild only
        // arms the state through 'addMessage' for a streaming message, which
        // the reset has already wiped. Left un-armed, the composer offers Send
        // for a live turn: plain text starts a new turn (the engine refuses a
        // busy thread), and once a delta arrives the Stop button is labelled
        // from the status bar while the click still reads this flag, so it
        // sends instead of stopping. The trailing bubble is the invariant —
        // a finished turn finalizes it to complete/error first.
        var lastLoaded = msg.messages[msg.messages.length - 1];
        if (lastLoaded && lastLoaded.role === 'assistant' && lastLoaded.status === 'streaming') {
          window.__wvMessages.setStreaming(true);
          armStallTimeout();
          showThinkingActivity(lastLoaded.id, __i18n.thinking);
          setStreamingState(true, __i18n.thinking);
        } else {
          // No trailing streaming bubble: this draw replaced the turn with
          // history, so the view holds none. The anchor goes with it — the
          // clock it belonged to is not the clock of whatever runs next.
          endTurnClock();
        }
        // The rail was cleared with the container by clearTranscript; the
        // messages drawn below rebuild it through addMessage() once there are
        // any, and a load with none leaves it empty rather than stale.
        break;

      case 'addMessage':
        window.__wvMessages.addMessage(msg.message);
        if (msg.message.status === 'streaming') {
          window.__wvMessages.setStreaming(true);
          armStallTimeout();
          showThinkingActivity(msg.message.id, __i18n.thinking);
          setStreamingState(true, __i18n.thinking);
        }
        break;

      case 'removeMessage':
        window.__wvMessages.removeMessage(msg.messageId);
        break;

      case 'updateMessage': {
        var blockIdx = msg.blockIdx !== undefined ? msg.blockIdx : 0;
        var contentEl = document.getElementById('content-' + msg.messageId + '-' + blockIdx);
        if (!contentEl) {
          var bodyEl = document.getElementById('body-' + msg.messageId);
          if (bodyEl) {
            contentEl = document.createElement('div');
            contentEl.className = 'content streaming-indicator';
            contentEl.id = 'content-' + msg.messageId + '-' + blockIdx;
            contentEl.setAttribute('data-block-idx', String(blockIdx));
            var insertBefore = bodyEl.querySelector('[data-block-idx="' + (blockIdx + 1) + '"]');
            if (insertBefore) {
              bodyEl.insertBefore(contentEl, insertBefore);
            } else {
              bodyEl.appendChild(contentEl);
            }
          }
        }
        if (contentEl) {
          contentEl.textContent = msg.content || '';
          window.__wvMessages.smartScrollToBottom();
        }
        updateThinkingActivityLabel(msg.messageId, __i18n.streaming);
        setStreamingState(true, __i18n.streaming);
        break;
      }

      case 'renderBlocks': {
        // The turn is paused here — a question or an approval is waiting for
        // the reader — so it will not reach messageComplete to turn its plain
        // streamed text into markdown. The host renders the blocks it has
        // finished writing and names them by the content-<message>-<idx> ids
        // updateMessage writes them into; one that is no longer on screen (a
        // rebuild raced this) is skipped.
        var renderedBlocks = msg.blockHtmls || [];
        for (var bi = 0; bi < renderedBlocks.length; bi++) {
          var renderedEl = document.getElementById('content-' + msg.messageId + '-' + renderedBlocks[bi].blockIdx);
          if (renderedEl) renderedEl.innerHTML = renderedBlocks[bi].contentHtml;
        }
        break;
      }

      case 'updateThinking': {
        var blockIdx = msg.blockIdx !== undefined ? msg.blockIdx : 0;
        var thinkingEl = document.getElementById('thinking-' + msg.messageId + '-' + blockIdx);
        var block = thinkingEl ? thinkingEl.parentElement : null;
        if (!block) {
          var bodyEl = document.getElementById('body-' + msg.messageId);
          if (bodyEl) {
            block = window.__wvMessages.createThinkingBlock(msg.messageId, blockIdx);
            var insertBefore = bodyEl.querySelector('[data-block-idx="' + (blockIdx + 1) + '"]');
            if (insertBefore) {
              bodyEl.insertBefore(block, insertBefore);
            } else {
              bodyEl.appendChild(block);
            }
          }
        }
        if (block) {
          window.__wvMessages.updateThinkingBlock(block, msg.thinking);
          window.__wvMessages.smartScrollToBottom();
        }
        updateThinkingActivityLabel(msg.messageId, __i18n.thinking);
        setStreamingState(true, __i18n.thinking);
        break;
      }

      case 'addTextBlock': {
        var bodyEl = document.getElementById('body-' + msg.messageId);
        if (bodyEl) {
          var blockIdx = msg.blockIdx;
          var contentEl = document.createElement('div');
          contentEl.className = 'content streaming-indicator';
          contentEl.id = 'content-' + msg.messageId + '-' + blockIdx;
          contentEl.setAttribute('data-block-idx', String(blockIdx));
          var insertBefore = bodyEl.querySelector('[data-block-idx="' + (blockIdx + 1) + '"]');
          if (insertBefore) {
            bodyEl.insertBefore(contentEl, insertBefore);
          } else {
            bodyEl.appendChild(contentEl);
          }
          window.__wvMessages.smartScrollToBottom();
        }
        break;
      }

      case 'addThinkingBlock': {
        var bodyEl = document.getElementById('body-' + msg.messageId);
        if (bodyEl) {
          var blockIdx = msg.blockIdx;
          var block = window.__wvMessages.createThinkingBlock(msg.messageId, blockIdx);
          var insertBefore = bodyEl.querySelector('[data-block-idx="' + (blockIdx + 1) + '"]');
          if (insertBefore) {
            bodyEl.insertBefore(block, insertBefore);
          } else {
            bodyEl.appendChild(block);
          }
          window.__wvMessages.smartScrollToBottom();
        }
        break;
      }

      case 'addToolCall': {
        var bodyEl = document.getElementById('body-' + msg.messageId);
        if (bodyEl) {
          var tcEl = document.createElement('div');
          tcEl.innerHTML = window.__wvMessages.renderToolCall(msg.messageId, msg.toolCall, msg.toolCallIdx);
          var child = tcEl.firstElementChild;
          if (msg.blockIdx !== undefined) {
            child.setAttribute('data-block-idx', String(msg.blockIdx));
            var insertBefore = bodyEl.querySelector('[data-block-idx="' + (msg.blockIdx + 1) + '"]');
            if (insertBefore) {
              bodyEl.insertBefore(child, insertBefore);
            } else {
              bodyEl.appendChild(child);
            }
          } else {
            var contentEl = bodyEl.querySelector('.content');
            if (contentEl) {
              bodyEl.insertBefore(child, contentEl);
            } else {
              bodyEl.appendChild(child);
            }
          }
          // Measured only now that the card is in the document: a detached node
          // has no layout, so measuring it there answered nothing at all.
          if (window.__wvMessages.markClippedBlocks) window.__wvMessages.markClippedBlocks(child);
          window.__wvMessages.smartScrollToBottom();
        }
        var activityLabel = toolActivityLabel(msg.toolCall);
        if (activityLabel) {
          updateThinkingActivityLabel(msg.messageId, activityLabel);
        }
        break;
      }

      case 'updateToolCall': {
        var tcEl = document.getElementById('tc-' + msg.messageId + '-' + msg.toolCallIdx);
        if (tcEl) {
          // The envelope now carries which ending the call had and the numbers
          // behind it, so the card is re-settled as a whole — the status word,
          // the exit line, and the reason a call that never answered left
          // behind. Re-lettering the status alone is what left an interrupted
          // command reading as a bare "error".
          if (window.__wvMessages.applyToolOutcome) {
            window.__wvMessages.applyToolOutcome(tcEl, {
              status: msg.status,
              terminalState: msg.terminalState,
              failureReason: msg.failureReason,
              shellStatus: msg.shellStatus,
              exitCode: msg.exitCode,
              durationMs: msg.durationMs,
            });
          } else {
            // The messages module draws this card, so it is always loaded; this
            // branch exists only so a bundle missing it still settles the row.
            var statusSpan = tcEl.querySelector('.tool-status');
            if (statusSpan) {
              var statusIcon = '';
              var statusText = msg.status;
              if (msg.status === 'running') { statusIcon = '\\u27F3'; statusText = 'running...'; }
              else if (msg.status === 'complete') { statusIcon = '\\u2713'; statusText = 'completed'; }
              else if (msg.status === 'error') { statusIcon = '\\u2717'; statusText = 'error'; }
              else if (msg.status === 'awaiting_approval') { statusIcon = '\\u26A0'; statusText = __i18n.approvalAwaiting; }
              statusSpan.textContent = statusIcon + ' ' + statusText;
            }
          }
          if (typeof msg.taskCommand === 'string' && msg.taskCommand) {
            // A background-task poll learns its command only from its result,
            // so the card grows that line now rather than staying as bare as
            // the call's own arguments.
            applyTaskCommandToCard(tcEl, msg.taskCommand);
          }
          if (msg.output) {
            var outputEl = tcEl.querySelector('.tool-output');
            if (!outputEl) {
              outputEl = document.createElement('div');
              outputEl.className = 'tool-output';
              outputEl.setAttribute('tabindex', '0');
              tcEl.appendChild(outputEl);
            }
            outputEl.textContent = msg.output;
            if (window.__wvMessages.markClippedBlocks) window.__wvMessages.markClippedBlocks(tcEl);
          }
          window.__wvMessages.smartScrollToBottom();
        }
        break;
      }

      case 'fileChangeDetected': {
        var tcEl = document.getElementById('tc-' + msg.messageId + '-' + msg.toolCallIdx);
        if (tcEl && msg.fileChange) {
          var existingOutput = tcEl.querySelector('.tool-output');
          if (existingOutput) existingOutput.remove();
          var existingCard = tcEl.querySelector('.file-change-card');
          if (!existingCard) {
            var card = document.createElement('div');
            card.innerHTML = window.__wvMessages.renderFileChangeCard(msg.fileChange);
            var cardEl = card.firstElementChild;
            var approvalBar = tcEl.querySelector('.approval-bar');
            if (approvalBar) {
              tcEl.insertBefore(cardEl, approvalBar);
            } else {
              tcEl.appendChild(cardEl);
            }
          }
          window.__wvMessages.smartScrollToBottom();
        }
        break;
      }

      case 'callChangesDetected': {
        // The file changes a *command* this call ran produced, one record per
        // path. The whole set is redrawn every time — the first paint is the
        // paths the workspace snapshots named, the second is what the engine
        // answered for the span, and the second must not sit under the first.
        var callTcEl = document.getElementById('tc-' + msg.messageId + '-' + msg.toolCallIdx);
        var callChanges = msg.fileChanges;
        if (callTcEl && Array.isArray(callChanges)) {
          // Only a call that actually changed something loses its raw output:
          // the cards stand in for it. An empty answer means "no changes", and
          // deleting the output for it removed the only record of what the
          // command printed.
          if (callChanges.length > 0) {
            var callOutput = callTcEl.querySelector('.tool-output');
            if (callOutput) callOutput.remove();
          }
          var prior = callTcEl.querySelectorAll('.file-change-card.is-from-call');
          for (var pi = 0; pi < prior.length; pi++) prior[pi].remove();
          var callApprovalBar = callTcEl.querySelector('.approval-bar');
          for (var ci = 0; ci < callChanges.length; ci++) {
            var callCard = document.createElement('div');
            callCard.innerHTML = window.__wvMessages.renderFileChangeCard(callChanges[ci]);
            var callCardEl = callCard.firstElementChild;
            if (!callCardEl) continue;
            callCardEl.classList.add('is-from-call');
            if (callApprovalBar) callTcEl.insertBefore(callCardEl, callApprovalBar);
            else callTcEl.appendChild(callCardEl);
          }
          window.__wvMessages.smartScrollToBottom();
        }
        break;
      }

      case 'approvalRequired': {
        var summaryText = __wvEscapeHtml(msg.summary || __i18n.approvalRequired);
        // The card keeps a read-only line naming the request. The allow/deny
        // buttons live in the panel only: one approval, one way to answer it.
        var approvalLine = '<div class="approval-text">\\u26A0 ' + summaryText + '</div>';
        if (msg.toolCallIdx !== undefined) {
          var tcEl = document.getElementById('tc-' + msg.messageId + '-' + msg.toolCallIdx);
          if (tcEl) {
            var nameSpan = tcEl.querySelector('.tool-name');
            if (nameSpan && msg.toolName) nameSpan.textContent = '\\uD83D\\uDD27 ' + msg.toolName;
            var statusSpan = tcEl.querySelector('.tool-status');
            if (statusSpan) statusSpan.textContent = '\\u26A0 ' + __i18n.approvalAwaiting;
            if (!tcEl.querySelector('.approval-bar')) {
              var bar = document.createElement('div');
              bar.className = 'approval-bar';
              bar.setAttribute('data-approval-id', msg.approvalId);
              bar.innerHTML = approvalLine;
              tcEl.appendChild(bar);
              window.__wvMessages.smartScrollToBottom();
            }
          }
        } else {
          var bodyEl = document.getElementById('body-' + msg.messageId);
          if (bodyEl && !bodyEl.querySelector('.approval-bar')) {
            var bar = document.createElement('div');
            bar.className = 'approval-bar';
            bar.setAttribute('data-approval-id', msg.approvalId);
            bar.innerHTML = approvalLine;
            bodyEl.appendChild(bar);
            window.__wvMessages.smartScrollToBottom();
          }
        }
        setStreamingState(true, __i18n.approvalAwaiting);
        showApprovalFloat(msg.approvalId, summaryText, msg.rawToolName, msg.toolInput);
        break;
      }

      case 'approvalResolved': {
        // One answer retires one request. Several approvals can be pending at
        // once, so neither the panel nor the cards' status lines may be cleared
        // wholesale here — that is how the remaining ones lost their only way
        // to be answered.
        var answeredCards = [];
        if (msg.approvalId) {
          document.querySelectorAll('.approval-bar[data-approval-id="' + msg.approvalId + '"]').forEach(function(bar) {
            var card = bar.closest ? bar.closest('.tool-call') : null;
            if (card) answeredCards.push(card);
            bar.remove();
          });
          removeApprovalItem(msg.approvalId);
        } else {
          hideApprovalFloat();
          document.querySelectorAll('.approval-bar').forEach(function(bar) { bar.remove(); });
        }
        // Also retire the inline sidebar card for a background thread's
        // approval (answered without switching) — keyed by approval id.
        if (window.__wvSidebar && window.__wvSidebar.removeThreadAttentionApproval) {
          window.__wvSidebar.removeThreadAttentionApproval(msg.approvalId);
        }
        var resolvedStatus = msg.decision === 'allow' ? '\\u27F3 running...' : (msg.decision === 'deny' ? '\\u2717 denied' : '');
        if (resolvedStatus) {
          if (msg.approvalId) {
            // Only the card that was waiting on this id moves on; every other
            // card still showing "awaiting approval" is still waiting.
            for (var ai = 0; ai < answeredCards.length; ai++) {
              var answeredSpans = answeredCards[ai].querySelectorAll('.tool-status');
              for (var aj = 0; aj < answeredSpans.length; aj++) answeredSpans[aj].textContent = resolvedStatus;
            }
          } else {
            document.querySelectorAll('.tool-status').forEach(function(span) {
              if (span.textContent && span.textContent.includes(__i18n.approvalAwaiting)) {
                span.textContent = resolvedStatus;
              }
            });
          }
        }
        setStreamingState(true, __i18n.streaming);
        break;
      }

      case 'userInputRequired': {
        var inputId = msg.inputId;
        var questions = msg.questions || [];
        // Several questions arrive in one bar. Say so in a header with a
        // running count: without it a two-question request reads as a single
        // question with two unrelated groups of buttons, and answering the
        // first one looks like nothing happened — the bar is *meant* to stay,
        // because the rest are still open.
        var multi = questions.length > 1;
        var questionsHtml = '';
        if (multi) {
          questionsHtml += '<div class="user-input-title-row">';
          questionsHtml += '<span class="user-input-title">' + __wvEscapeHtml(__i18n.userInputQuestionsCount.replace('{count}', String(questions.length))) + '</span>';
          questionsHtml += '<span class="user-input-progress">' + __wvEscapeHtml(__i18n.userInputProgress.replace('{done}', '0').replace('{total}', String(questions.length))) + '</span>';
          questionsHtml += '</div>';
          questionsHtml += '<div class="user-input-hint">' + __wvEscapeHtml(__i18n.userInputMultiHint) + '</div>';
        }
        for (var qi = 0; qi < questions.length; qi++) {
          var q = questions[qi];
          // A multi-select question is not answered by a click: the click
          // ticks, and a confirm button sends the whole ticked set. Markup
          // says which kind it is so the click handler never has to guess.
          var isMultiSelect = !!q.multi_select;
          questionsHtml += '<div class="user-input-question' + (isMultiSelect ? ' is-multi' : '') + '" data-question-id="' + __wvEscapeHtml(q.id) + '"' + (isMultiSelect ? ' data-multi="1"' : '') + '>';
          questionsHtml += '<div class="user-input-qhead">';
          if (multi) questionsHtml += '<span class="user-input-qidx">' + (qi + 1) + '</span>';
          questionsHtml += '<span class="user-input-header">' + __wvEscapeHtml(q.header) + '</span>';
          questionsHtml += '<span class="user-input-qstatus"></span>';
          questionsHtml += '</div>';
          questionsHtml += '<div class="user-input-text">' + __wvEscapeHtml(q.question) + '</div>';
          questionsHtml += '<div class="user-input-options">';
          for (var optIdx = 0; optIdx < (q.options || []).length; optIdx++) {
            var opt = q.options[optIdx];
            questionsHtml += '<button type="button" class="btn-user-input-option" aria-pressed="false" data-input-id="' + __wvEscapeHtml(inputId) + '" data-question-id="' + __wvEscapeHtml(q.id) + '" data-option-idx="' + optIdx + '" data-option-label="' + __wvEscapeHtml(opt.label) + '"><span class="user-input-check" aria-hidden="true"></span>' + __wvEscapeHtml(opt.label) + ': ' + __wvEscapeHtml(opt.description || '') + '</button>';
          }
          questionsHtml += '</div>';
          if (isMultiSelect) {
            questionsHtml += '<div class="user-input-multi-row">';
            questionsHtml += '<button type="button" class="btn-user-input-confirm" disabled data-input-id="' + __wvEscapeHtml(inputId) + '" data-question-id="' + __wvEscapeHtml(q.id) + '">' + __wvEscapeHtml(__i18n.userInputConfirmSelect.replace('{count}', '0')) + '</button>';
            questionsHtml += '<span class="user-input-multi-hint">' + __wvEscapeHtml(__i18n.userInputMultiSelectHint) + '</span>';
            questionsHtml += '</div>';
          }
          questionsHtml += '</div>';
        }
        setStreamingState(true, __i18n.userInputAwaiting);
        // At the end of the conversation, never inside the message the host
        // names. That message is the turn's *first* assistant segment, and a
        // long turn can put it tens of thousands of pixels up — the observed
        // case is a turn with 120 tool calls, where the bar was drawn above the
        // whole of it while the reader sat at the bottom watching a spinner and
        // a turn that looked stuck "thinking". The bar is the only place this
        // request can be answered, so it goes where the reader is looking, and
        // the view is brought to it even if they had scrolled away.
        //
        // Re-posted on every rebuild (the host keeps the request until it is
        // answered), so a bar that is already on screen is replaced rather
        // than duplicated.
        var staleBar = document.getElementById('user-input-' + inputId);
        if (staleBar) staleBar.remove();
        var bar = document.createElement('div');
        bar.className = 'user-input-bar';
        bar.id = 'user-input-' + inputId;
        // Tool rows hang their state lines off this id, and userInputResolved
        // retires the bar it names rather than every bar on screen.
        bar.setAttribute('data-input-id', inputId);
        bar.innerHTML = '<div class="user-input-icon">\\u2753</div><div class="user-input-content">' + questionsHtml + '</div><div class="user-input-buttons"><button class="btn-user-input-cancel" data-input-id="' + inputId + '">' + __i18n.cancel + '</button></div>';
        messagesEl.appendChild(bar);
        if (window.__wvMessages.scrollToBottom) window.__wvMessages.scrollToBottom();
        else window.__wvMessages.smartScrollToBottom();
        break;
      }

      case 'userInputResolved':
        // Retire the bar this input owned. Other requests can be open at the
        // same time (two turns, a view and a background thread), and clearing
        // every bar would take their unanswerable-elsewhere buttons with it.
        if (msg.inputId) {
          document.querySelectorAll('.user-input-bar[data-input-id="' + msg.inputId + '"]').forEach(function(bar) { bar.remove(); });
        } else {
          document.querySelectorAll('.user-input-bar').forEach(function(bar) { bar.remove(); });
        }
        // Also retire the inline sidebar card for a background thread's
        // input (answered without switching) — keyed by input id.
        if (window.__wvSidebar && window.__wvSidebar.removeThreadAttentionInput) {
          window.__wvSidebar.removeThreadAttentionInput(msg.inputId);
        }
        if (!msg.cancelled) {
          document.querySelectorAll('.tool-status').forEach(function(span) {
            if (span.textContent && span.textContent.includes(__i18n.userInputAwaiting)) {
              span.textContent = '\\u2713 submitted';
            }
          });
        } else {
          document.querySelectorAll('.tool-status').forEach(function(span) {
            if (span.textContent && span.textContent.includes(__i18n.userInputAwaiting)) {
              span.textContent = '\\u2717 cancelled';
            }
          });
        }
        setStreamingState(true, __i18n.streaming);
        break;

      case 'messageComplete': {
        var msgBodyEl = document.getElementById('body-' + msg.messageId);
        if (msgBodyEl) {
          msgBodyEl.querySelectorAll('.content.streaming-indicator').forEach(function(el) { el.classList.remove('streaming-indicator'); });
        }
        if (msg.usage || typeof msg.durationMs === 'number' || typeof msg.completedAt === 'number') {
          var msgEl = document.getElementById('msg-' + msg.messageId);
          if (msgEl && window.__wvMessages.renderTurnMeta) {
            // Duration and tokens share the line under the answer, drawn by
            // the messages module so this bubble reads the same as one rebuilt
            // from history. The completion stamp closes that line: the turn's
            // length says how long it took, the stamp says when it ended.
            window.__wvMessages.renderTurnMeta(msgEl, {
              durationMs: msg.durationMs,
              completedAt: msg.completedAt,
              usage: msg.usage,
            });
          }
        }
        if (typeof msg.workedSecs === 'number' && isFinite(msg.workedSecs)) {
          // The turn that just ended is already inside the host's total. Adopt
          // it with this message: the clock under the answer stops here, and
          // waiting for the settled-stats round trip would let the session
          // reading dip to the previous total in between.
          sessionStats = Object.assign({}, sessionStats, { workedSecs: msg.workedSecs });
        }
        if (msg.blockHtmls && msgBodyEl) {
          for (var bhi = 0; bhi < msg.blockHtmls.length; bhi++) {
            var bh = msg.blockHtmls[bhi];
            var blockEl = msgBodyEl.querySelector('[data-block-idx="' + bh.blockIdx + '"]');
            if (blockEl) {
              var contentEl = blockEl.classList.contains('content') ? blockEl : blockEl.querySelector('.content');
              var thinkingEl = blockEl.classList.contains('thinking-block') ? blockEl.querySelector('.thinking-content') : null;
              if (contentEl) contentEl.innerHTML = bh.contentHtml;
              if (thinkingEl) thinkingEl.innerHTML = bh.contentHtml;
            }
          }
        } else {
          if (msg.contentHtml && msgBodyEl) {
            msgBodyEl.querySelectorAll('.content').forEach(function(el) { el.innerHTML = msg.contentHtml; });
          }
          if (msg.thinkingHtml && msgBodyEl) {
            msgBodyEl.querySelectorAll('.thinking-content').forEach(function(el) { el.innerHTML = msg.thinkingHtml; });
          }
        }
        if (msg.planApproval && window.__wvMessages.renderPlanApproveButton) {
          window.__wvMessages.renderPlanApproveButton(msg.messageId);
        }
        // The turn just ended, so this bubble now closes it: give it the branch
        // row a reloaded transcript would carry. Without this the turns sent in
        // this session would offer no branch point until it was reopened.
        if (msg.branchTurnId && window.__wvMessages.renderTurnForkAction) {
          window.__wvMessages.renderTurnForkAction(msg.messageId, msg.branchTurnId);
        }
        window.__wvMessages.setStreaming(false);
        var st = window.__wvMessages.getStreamingTimeout();
        if (st) { clearTimeout(st); window.__wvMessages.setStreamingTimeout(null); }
        hideThinkingActivity(msg.messageId);
        // The turn is over: its settled duration now lives under the answer
        // and the row's clock comes down.
        endTurnClock();
        setStreamingState(false, msg.error ? __i18n.error : __i18n.ready);
        break;
      }

      case 'turnStarted':
        // A turn is running the moment the host says so — including one this
        // client never started, which it adopted while loading a thread that
        // had a turn in flight. Arming the flag here is what makes the
        // composer steer (and Stop) that turn instead of offering to start a
        // second one the engine refuses, and the deadline comes with the flag
        // so an adopted turn cannot hold the composer past a silent engine.
        window.__wvMessages.setStreaming(true);
        armStallTimeout();
        setStreamingState(true, __i18n.processing);
        // Anchored on the engine's own start, so a turn adopted mid-flight is
        // timed from when it began rather than from when this view heard of
        // it. Done after setStreamingState so the fallback anchor it may have
        // set cannot win over the engine's.
        startTurnClock(msg.startedAtMs);
        break;

      case 'turnInterrupted':
        window.__wvMessages.setStreaming(false);
        var st = window.__wvMessages.getStreamingTimeout();
        if (st) { clearTimeout(st); window.__wvMessages.setStreamingTimeout(null); }
        endTurnClock();
        setStreamingState(false, __i18n.ready);
        document.querySelectorAll('.thinking-activity').forEach(function(el) { el.remove(); });
        document.querySelectorAll('.approval-bar').forEach(function(bar) { bar.remove(); });
        document.querySelectorAll('.user-input-bar').forEach(function(bar) { bar.remove(); });
        hideApprovalFloat();
        break;

      case 'sessionStats': {
        sessionStats = {
          cost: msg.cost,
          cacheHitRate: msg.cacheHitRate,
          totalInputTokens: msg.totalInputTokens,
          totalOutputTokens: msg.totalOutputTokens,
          totalTokens: msg.totalTokens,
          // Finished model work across the conversation, in seconds. The row's
          // worked reading adds the running turn to it; a runtime that does
          // not report it leaves the chip to the turn's own clock alone.
          workedSecs: msg.workedSecs,
        };
        renderStatusStats();
        break;
      }

      case 'contextUsage': {
        // A null percentage is the host saying "no reading for this thread"
        // (it clears on a switch and for a saved session, which has no live
        // engine to measure). Keeping the previous number in that case would
        // describe one conversation with another's context.
        contextUsage = typeof msg.percent === 'number'
          ? {
              percent: msg.percent,
              usedTokens: typeof msg.usedTokens === 'number' ? msg.usedTokens : null,
              windowTokens: typeof msg.windowTokens === 'number' ? msg.windowTokens : null,
            }
          : null;
        renderStatusStats();
        break;
      }

      case 'status':
        setStatusText(msg.text);
        break;

      case 'hostOperation': {
        // The host is doing something that owns this conversation for a few
        // seconds and produces nothing to stream: creating a fork, or undoing
        // a turn. Same activity dot as the busy message, plus a reason the
        // composer can show while it holds its send — the conversation is
        // being replaced under it, so a message sent now would land in a
        // transcript the person is about to leave. The textarea stays open,
        // because the typing is theirs.
        var hostLabel = msg.active ? (msg.label || '') : '';
        if (statusBarEl) statusBarEl.classList.toggle('is-streaming', !!msg.active);
        if (window.__wvInput && window.__wvInput.setHostOperation) {
          window.__wvInput.setHostOperation(hostLabel, msg.active ? (msg.hint || '') : '');
        }
        if (hostLabel) {
          // Remembered so the end of the operation can tell whether the line it
          // set is still the one on screen: an operation that ends with no
          // result of its own (a refused turn, say) would otherwise leave the
          // status bar claiming work that is over. A result that did land —
          // the new thread's line, or an error — has already replaced it, and
          // must not be overwritten here.
          hostOperationStatusText = msg.label || '';
        } else if (statusTextEl && statusTextEl.textContent === hostOperationStatusText) {
          setStatusText(__i18n.ready);
          hostOperationStatusText = '';
        }
        if (!msg.active && window.__wvMessages && window.__wvMessages.clearPendingTurnFork) {
          window.__wvMessages.clearPendingTurnFork();
        }
        break;
      }

      case 'busy': {
        // A pass that produces no tokens still has to look alive. Context
        // compaction is exactly that — one non-streaming summary call, so no
        // deltas ever arrive and the wait is otherwise silent. This paints the
        // status bar's activity dot and nothing else: not the
        // messages-streaming flag (which would arm the stall deadline and
        // offer a Stop button with nothing to stop) and not the status text
        // (the 'status' message owns that).
        if (statusBarEl) statusBarEl.classList.toggle('is-streaming', !!msg.active);
        break;
      }

      case 'setInputText':
        if (msg.text && inputEl) {
          // Through the input module's own writer: it is the one place that
          // refreshes what depends on the box's text (the steer button sends
          // it), and the restore that matters most is a refused send — the
          // turn is adopted right after, so the guidance the user typed has
          // to be sendable the moment it lands back.
          if (window.__wvInput && window.__wvInput.setComposerText) {
            window.__wvInput.setComposerText(msg.text);
          } else {
            inputEl.value = msg.text;
          }
          inputEl.focus();
          inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
        }
        break;

      case 'appendInputText': {
        // Terminal-selection attach and friends: the text lands *after*
        // whatever draft is already in the box, never over it — the user's
        // half-typed guidance is worth more than the quoted block.
        const appendText = msg.text || '';
        if (appendText && inputEl) {
          const current = inputEl.value || '';
          const joined = current
            ? current.replace(/\\s+$/, '') + '\\n\\n' + appendText
            : appendText;
          if (window.__wvInput && window.__wvInput.setComposerText) {
            window.__wvInput.setComposerText(joined);
          } else {
            inputEl.value = joined;
          }
          inputEl.focus();
          inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
        }
        break;
      }

      case 'attachmentsChanged':
        window.__wvInput.setCurrentAttachments(msg.attachments || []);
        window.__wvInput.renderAttachments();
        if (inputEl) inputEl.focus();
        break;

      // Thumbnails travel separately from the list (and always before it), so
      // a 5 MiB image is not re-sent on every add / remove / send. Cached by
      // the input module; no re-render needed, the list follows.
      case 'attachmentPreview':
        window.__wvInput.setAttachmentPreview(msg.id, msg.previewUrl);
        break;

      // The host's persisted copy of what this workspace has sent, newest
      // first. Replaces the in-memory list wholesale — it arrives only when
      // the webview (re)loads and its own copy is empty or stale.
      case 'inputHistory':
        window.__wvInput.setInputHistory(Array.isArray(msg.entries) ? msg.entries : []);
        break;

      case 'messageQueue':
        // The parked-memo strip: the host owns the queue (per thread,
        // disk-persisted) and republishes the list after every mutation and
        // thread switch; this only repaints from it.
        if (window.__wvInput && window.__wvInput.renderMessageQueue) {
          window.__wvInput.renderMessageQueue(Array.isArray(msg.items) ? msg.items : []);
        }
        break;

      case 'queueThreadList': {
        // The /queue list cross-conversation summary: one clickable row per
        // conversation holding parked memos. A click opens that thread via
        // the same message the rail's items send, and the queue strip
        // travels with the switch (the host republishes on threadLoaded).
        var qtl = document.createElement('div');
        qtl.className = 'system-message queue-thread-card';
        var qtlRows = '';
        var qtlThreads = Array.isArray(msg.threads) ? msg.threads : [];
        qtlThreads.forEach(function(th) {
          var previews = Array.isArray(th.previews) ? th.previews : [];
          var tip = previews.join('\\n');
          qtlRows += '<button type="button" class="queue-thread-row" data-kind="' + __wvEscapeHtml(th.kind || 'thread') + '" data-thread-id="' + __wvEscapeHtml(th.id) + '" title="' + __wvEscapeHtml(tip) + '">' +
            '<span class="qtr-title">' + __wvEscapeHtml(th.title || th.id) + '</span>' +
            '<span class="qtr-meta">📎 ' + Number(th.count || 0) + '</span>' +
            '<span class="qtr-preview">' + __wvEscapeHtml(previews[0] || '') + '</span>' +
            '<span class="qtr-open">›</span>' +
            '</button>';
        });
        qtl.innerHTML = '<span class="msg-label note">' + __wvEscapeHtml(__i18n.note) + '</span><span class="msg-body">' + __wvEscapeHtml(msg.header || '') + '</span>' +
          (qtlRows ? '<div class="queue-thread-rows">' + qtlRows + '</div>' : '');
        qtl.addEventListener('click', function(e) {
          var row = e.target && e.target.closest ? e.target.closest('.queue-thread-row') : null;
          if (!row) return;
          // A draft row opens a new chat — that is the conversation those
          // memos are waiting for; a thread row opens that conversation.
          if (row.getAttribute('data-kind') === 'draft') {
            vscode.postMessage({ type: 'newThread' });
            return;
          }
          var threadId = row.getAttribute('data-thread-id');
          if (!threadId) return;
          vscode.postMessage({ type: 'loadThread', threadId: threadId });
        });
        messagesEl.appendChild(qtl);
        window.__wvMessages.smartScrollToBottom();
        break;
      }

      case 'clearChat':
        showContinueSession(false);
        window.__wvSidebar.closeTaskDetail();
        window.__wvSidebar.closeAgentDetail();
        if (window.__wvFleet) window.__wvFleet.closeFleetDetail();
        // Clear shared diff store when starting a new chat.
        _diffStore.clear();
        _diffIdCounter.value = 0;
        clearTranscript();
        window.__wvMessages.setStreaming(false);
        var st = window.__wvMessages.getStreamingTimeout();
        if (st) { clearTimeout(st); window.__wvMessages.setStreamingTimeout(null); }
        endTurnClock();
        setStreamingState(false, __i18n.ready);
        sessionStats = null;
        contextUsage = null;
        renderStatusStats();
        window.__wvMessages.renderWelcome();
        // Clear sidebar Work panel state so stale data from the previous
        // session doesn't persist into the new one.
        window.__wvSidebar.setWorkState({ checklist: [], checklistCompletionPct: 0, strategy: [] });
        window.__wvSidebar.setChangesState([]);
        window.__wvSidebar.renderWork();
        window.__wvSidebar.renderChanges();
        // Clear task/agent panels too
        window.__wvSidebar.renderTasks([]);
        window.__wvSidebar.setAgentRuns([]);
        window.__wvSidebar.renderAgents([]);
        // The goal slot lives in the Work panel but is owned by the goal control
        // plane, so it needs its own reset — a stale goal (or a half-written
        // draft) from the previous thread must not survive a cleared view.
        if (window.__wvGoal) {
          window.__wvGoal.reset();
        }
        break;

      case 'openConfigPanel':
        vscode.postMessage({ type: 'openConfigPanel' });
        break;

      case 'error': {
        // Not every error is the turn's. A goal error carries keepStreaming
        // because the turn it did not come from may still be running: stopping
        // the streaming indicator (and clearing its stall timeout) would
        // report that turn as finished and stop watching it for a stall.
        //
        // The streaming flag is cleared before the status line is repainted,
        // not after: the flag is what the send/stop button and the Enter
        // routing read, so a repaint that ran ahead of it would leave the
        // composer offering Stop for a turn this error just ended — and
        // steering, which needs a turn, would be refused by the engine.
        var keepStreaming = msg.keepStreaming === true;
        if (!keepStreaming) {
          // A load that failed has nothing left to wait for; the banner below
          // is what the reader should be looking at instead of the spinner.
          if (window.__wvMessages.clearLoading) window.__wvMessages.clearLoading();
          window.__wvMessages.setStreaming(false);
          var st = window.__wvMessages.getStreamingTimeout();
          if (st) { clearTimeout(st); window.__wvMessages.setStreamingTimeout(null); }
          // This error ended the turn, so the clock ends with it: the next turn
          // is timed from its own beginning.
          endTurnClock();
          setStreamingState(false, __i18n.error);
        }
        var errEl = document.createElement('div');
        errEl.className = 'error-banner';
        errEl.innerHTML = '<span class="msg-label error">' + __wvEscapeHtml(__i18n.error) + '</span><span>' + __wvEscapeHtml(msg.message) + '</span>';
        messagesEl.appendChild(errEl);
        // The reason a turn stopped is not something to leave below the fold.
        // Asked for through the module so the pin it lands on is the module's
        // own: assigning scrollTop here fires a scroll event the listener
        // cannot tell from the reader moving, and one that lands short of the
        // end (the rows around it are still estimates) then reports the reader
        // as having scrolled away.
        if (window.__wvMessages.scrollToBottom) {
          window.__wvMessages.scrollToBottom();
        } else {
          window.__wvMessages.setUserScrolledUp(false);
          messagesEl.scrollTop = messagesEl.scrollHeight;
        }
        break;
      }

      case 'info': {
        var infoEl = document.createElement('div');
        infoEl.className = 'system-message';
        // A compaction result carries the handoff summary the engine committed;
        // it hangs off the same line, collapsed.
        infoEl.innerHTML = '<span class="msg-label note">' + __wvEscapeHtml(__i18n.note) + '</span><span class="msg-body">' + __wvEscapeHtml(msg.message) + '</span>' +
          (msg.compactionSummary && window.__wvMessages && window.__wvMessages.renderCompactionSummary
            ? window.__wvMessages.renderCompactionSummary(msg.compactionSummary)
            : '');
        messagesEl.appendChild(infoEl);
        window.__wvMessages.smartScrollToBottom();
        break;
      }

      case 'loadLastUserMessage': {
        var userMsgs = messagesEl.querySelectorAll('.message.user .message-body');
        if (userMsgs.length > 0) {
          var lastMsg = userMsgs[userMsgs.length - 1];
          inputEl.value = lastMsg.textContent || '';
          inputEl.focus();
          inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
        } else {
          var infoEl = document.createElement('div');
          infoEl.className = 'system-message';
          infoEl.innerHTML = '<span class="msg-label note">' + __wvEscapeHtml(__i18n.note) + '</span><span class="msg-body">' + __wvEscapeHtml(__i18n.noPreviousMessage) + '</span>';
          messagesEl.appendChild(infoEl);
          window.__wvMessages.smartScrollToBottom();
        }
        break;
      }
    }
  });
  })();`;
}

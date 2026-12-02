/**
 * Webview JS messages module — injected into the webview as an IIFE.
 * Handles message rendering: addMessage, renderToolCall, renderFileChangeCard,
 * thinking toggle, approval decisions, welcome screen.
 */
import type { WebviewTranslations } from "./webview-html";

export function getMessagesScript(_tr: WebviewTranslations): string {
  return `(function(){
  'use strict';
  var __i18n = window.__wvI18n;
  var __wvEscapeHtml = window.__wvEscapeHtml;
  var vscode = window.__wvVscode;
  var messagesEl = document.getElementById('messages');
  var inputEl = document.getElementById('input');
  var _diffStore = window.__wvDiffStore;
  var _diffIdCounter = window.__wvDiffIdCounter;

  // ── Streaming state ──
  var isStreaming = false;
  var streamingTimeout = null;
  var userScrolledUp = false;
  var SCROLL_BOTTOM_THRESHOLD = 80;
  var _navScrollTimer = null;
  /** How many nested transcript batches are open (see beginTranscriptBatch). */
  var _batchDepth = 0;
  /** Animation frames the settle may still spend re-pinning after a rebuild. */
  var _settleFrames = 0;
  var _settleFrame = 0;
  /** Where the last programmatic scroll asked to land, or -1. The scroll event
   *  that assignment fires is the module talking to itself; this is how the
   *  listener below tells it from the reader moving. Consumed by one event. */
  var _pinnedScrollTop = -1;
  var SETTLE_FRAME_LIMIT = 4;

  // ── Approval handoff ──
  // An approval is state, not a one-shot event: every render that draws a tool
  // call still waiting for a decision hands it to the floating panel that owns
  // the buttons (window.__wvApproval, defined by the event-handler script).
  // That is what keeps a rebuilt conversation — view switch, reopened sidebar,
  // restored session — answerable instead of showing a request with nothing to
  // click.
  function flushPendingApprovals(toolCalls) {
    if (!toolCalls || toolCalls.length === 0) return;
    if (!window.__wvApproval || !window.__wvApproval.show) return;
    for (var i = 0; i < toolCalls.length; i++) {
      var tc = toolCalls[i];
      window.__wvApproval.show(
        tc.approvalId,
        __wvEscapeHtml(tc.approvalSummary || __i18n.approvalRequired),
        tc.name,
        tc.input
      );
    }
  }

  // ── Thinking block rendering (collapsed by default; preview clipped via CSS) ──
  function thinkingPlainText(content, contentHtml) {
    if (typeof content === 'string' && content !== '') return content;
    if (typeof contentHtml === 'string' && contentHtml !== '') {
      var tmp = document.createElement('div');
      tmp.innerHTML = contentHtml;
      return tmp.textContent || '';
    }
    return '';
  }

  function createThinkingBlock(messageId, blockIdx) {
    var block = document.createElement('div');
    block.className = 'thinking-block';
    block.setAttribute('data-block-idx', String(blockIdx));
    block.innerHTML =
      '<div class="thinking-toggle">' + __wvEscapeHtml(__i18n.thinkingClose) + '</div>' +
      '<div class="thinking-preview"></div>' +
      '<div class="thinking-content" id="thinking-' + messageId + '-' + blockIdx + '"></div>';
    return block;
  }

  function updateThinkingBlock(blockEl, contentText, contentHtml) {
    var text = thinkingPlainText(contentText, contentHtml);
    var previewEl = blockEl.querySelector('.thinking-preview');
    if (previewEl) previewEl.textContent = text;
    var contentEl = blockEl.querySelector('.thinking-content');
    if (contentEl) {
      if (typeof contentHtml === 'string' && contentHtml !== '') {
        contentEl.innerHTML = contentHtml;
      } else {
        var streamEl = contentEl.querySelector('.thinking-stream');
        if (!streamEl) {
          contentEl.innerHTML = '<div class="thinking-stream"></div>';
          streamEl = contentEl.querySelector('.thinking-stream');
        }
        if (streamEl) streamEl.textContent = text;
      }
    }
  }

  /** A row's height before it has ever been painted.
   *
   *  content-visibility: auto (webview-css) skips layout and paint for the
   *  rows outside the viewport — laying out thousands of rendered tool outputs
   *  is what made the panel reflow on every drag of its width. A skipped row
   *  still has to occupy space, so the sheet gives it
   *  contain-intrinsic-size: auto <length>, and this is that length: a rough
   *  height from what the row draws, replaced by the browser with the real one
   *  the first time the row is painted.
   *
   *  The estimate reads the message the way the transcript draws it — its text
   *  and thinking at about 60 characters a line, a line each for the headers and
   *  tool outputs around it. A row that guesses short only shortens the
   *  scrollbar until the row is seen, so the cap errs high. */
  function estimateMessageHeight(msg) {
    var chars = 0;
    var rows = 0;
    if (msg.content) chars += String(msg.content).length;
    if (msg.compactionSummary) chars += String(msg.compactionSummary).length;
    var blocks = msg.blocks || [];
    for (var bi = 0; bi < blocks.length; bi++) {
      var block = blocks[bi] || {};
      rows += 1;
      if (block.content) chars += String(block.content).length;
      // Rendered markup is at least half tags; count only its text's worth.
      if (block.contentHtml) chars += String(block.contentHtml).length / 2;
      // A tool call draws a header row and its input box on top of the block.
      if (block.type === 'tool_call') rows += 2;
    }
    var toolCalls = msg.toolCalls || [];
    for (var ti = 0; ti < toolCalls.length; ti++) {
      rows += 2;
      var input = toolCalls[ti] && toolCalls[ti].input;
      if (input !== undefined && input !== null) chars += String(input).length / 2;
    }
    var estimate = 28 + rows * 34 + (chars / 60) * 18;
    return Math.round(Math.max(64, Math.min(4000, estimate)));
  }

  // ── Keeping the end of the transcript in view ──
  //
  // "The bottom" is not one number here. Rows are laid out lazily
  // (content-visibility: auto in webview-css), so while a rebuild is still
  // running synchronously the height the container reports is the sum of the
  // per-row estimates this module handed each of them. scrollTop = scrollHeight
  // lands on that *estimated* end, and the rows near it then grow past the
  // estimate the first time the browser paints them — leaving the view short of
  // the real end by however much they grew, which is the whole of a screen for
  // a transcript of long answers. A rebuild also used to pin once per row, and
  // each assignment forces the layout the lazy rows exist to avoid.
  //
  // So: a rebuild draws inside a batch, and the batch ends with one pin that
  // repeats on the frames that follow while those rows are painted.

  function cancelScrollSettle() {
    if (_settleFrame && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(_settleFrame);
    }
    _settleFrame = 0;
    _settleFrames = 0;
  }

  /** One assignment to the end, remembering where it asked to land. */
  function pinToEnd() {
    var before = messagesEl.scrollTop;
    messagesEl.scrollTop = messagesEl.scrollHeight;
    var after = messagesEl.scrollTop;
    // Only an assignment that moved the view emits a scroll event. One that
    // changed nothing leaves no event to match, and a target kept from here
    // would swallow the reader's next scroll if it happened to land on the
    // same offset — a scroll is the one signal that must never be eaten.
    _pinnedScrollTop = after === before ? -1 : after;
  }

  function scrollGapFromBottom() {
    return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight;
  }

  function isNearBottom() {
    return scrollGapFromBottom() < SCROLL_BOTTOM_THRESHOLD;
  }

  /** Pin to the end now, then again on the following frames while the rows the
   *  browser had skipped are painted and the transcript grows underneath the
   *  view. Bounded, and abandoned the moment the reader scrolls themselves: a
   *  pin that never lets go is a transcript that cannot be read. */
  function settleScrollToBottom() {
    cancelScrollSettle();
    pinToEnd();
    _settleFrames = SETTLE_FRAME_LIMIT;
    stepScrollSettle();
  }

  function stepScrollSettle() {
    _settleFrame = requestAnimationFrame(function() {
      _settleFrame = 0;
      if (_settleFrames <= 0) return;
      _settleFrames--;
      // The reader took over, or the layout has already reached the pin.
      if (userScrolledUp || scrollGapFromBottom() <= 2) {
        _settleFrames = 0;
        // Nothing more is going to be pinned. A target left behind could
        // swallow the reader's next scroll if it happened to land on the same
        // offset.
        _pinnedScrollTop = -1;
        return;
      }
      pinToEnd();
      if (_settleFrames > 0) stepScrollSettle();
    });
  }

  function smartScrollToBottom() {
    // Inside a batch the whole conversation is drawn first and pinned once at
    // the end; a pin per row would measure estimates anyway.
    if (_batchDepth > 0) return;
    if (userScrolledUp) return;
    // A jump in flight is the reader choosing where to read. Pinning to the end
    // here would drag them back — and it did: a delta arriving in the frames a
    // landing takes undid it completely, leaving the row they picked thousands
    // of pixels above the view. _jumpTarget is declared below (var, hoisted);
    // it is set for exactly as long as a landing is in flight, so this leaves
    // no state behind once the jump lets go.
    if (_jumpTarget) return;
    pinToEnd();
  }

  /** Bring the end of the conversation into view even if the reader had
   *  scrolled away. Reserved for what cannot wait: a turn is blocked on it and
   *  the control that unblocks it is at the end of the transcript, or the whole
   *  conversation was just replaced. */
  function scrollToBottomForced() {
    userScrolledUp = false;
    settleScrollToBottom();
  }

  /** Open a batch for a wholesale rebuild of the transcript: rows drawn inside
   *  it do not scroll, and the close pins the rebuilt conversation to its end. */
  function beginTranscriptBatch() {
    _batchDepth += 1;
    cancelScrollSettle();
  }

  function endTranscriptBatch() {
    if (_batchDepth > 0) _batchDepth -= 1;
    if (_batchDepth > 0) return;
    // A conversation the reader has not seen yet has no position of its own to
    // keep: the rows they were looking at belonged to the previous one.
    scrollToBottomForced();
  }

  // Single scroll listener: maintains userScrolledUp flag, and keeps the
  // message rail honest while the transcript moves. Scrolling is also what
  // paints the rows the browser had skipped, so the layout under the dots
  // changes as it goes — the rail has to be re-placed, not just re-marked.
  // (syncNavRail is a hoisted function declaration, so it is callable here
  // even though it is defined later in the IIFE.)
  messagesEl.addEventListener('scroll', function() {
    // A scroll this module asked for is not the reader moving. The event can
    // arrive after the container grew — the lazy rows were just painted — so
    // the gap it measures is the estimate's error, not an intent, and treating
    // it as one switched off every later auto-follow for the session.
    var askedForIt = _pinnedScrollTop >= 0 && Math.abs(messagesEl.scrollTop - _pinnedScrollTop) <= 2;
    _pinnedScrollTop = -1;
    if (askedForIt) {
      // Leave the flag as the module left it; the settle decides what becomes
      // of the remaining gap.
    } else if (isNearBottom()) {
      userScrolledUp = false;
    } else {
      userScrolledUp = true;
    }
    scheduleTurnContextUpdate();
    // The menu names a place on a track that has just moved.
    closeTranscriptMenu();
    if (_navScrollTimer) return;
    _navScrollTimer = setTimeout(function() {
      syncNavRail();
      _navScrollTimer = null;
    }, 80);
  });

  // ── Pinned turn prompt ──
  //
  // An answer can run for hundreds of lines, and once the question that asked
  // for it has scrolled out of view nothing on screen says which turn this is.
  // The bar at the top of the transcript names the prompt of the turn the
  // reader is inside and jumps back to it. It is deliberately not a sticky
  // copy of the bubble: a pasted log can be taller than the viewport, and
  // pinning it whole would hide the answer it asked for.
  var turnContextEl = document.getElementById('turn-context');
  var turnContextTurnEl = document.getElementById('turn-context-turn');
  var turnContextTextEl = document.getElementById('turn-context-text');
  /** The prompt the bar currently names, or null while it is hidden. */
  var _turnContextTarget = null;
  var _turnContextFrame = 0;
  /** The transcript's user bubbles, in document order, once queried.
   *  Re-querying them on every scroll frame is a full walk of a transcript
   *  that can hold thousands of rows; the three places that change the
   *  transcript drop the cache instead. */
  var _promptRows = null;

  function promptRows() {
    if (!_promptRows) _promptRows = messagesEl.querySelectorAll('.message.user');
    return _promptRows;
  }

  function invalidatePromptRows() {
    _promptRows = null;
  }

  /** A one-line reading of a prompt: its bubble's text, whitespace collapsed.
   *  Only asked for when the bar's subject changes, never per scroll frame. */
  function turnPromptPreview(el) {
    if (!el) return '';
    var body = el.querySelector ? el.querySelector('.message-body') : null;
    var text = String((body && body.textContent) || '').replace(/\\s+/g, ' ').trim();
    return text.length > 200 ? text.slice(0, 197) + '\\u2026' : text;
  }

  /** The prompt of the turn at the top edge: the last user bubble whose whole
   *  box has scrolled above the transcript's top.
   *
   *  Rows are in document order, so their vertical extents only grow; that
   *  makes this a binary search instead of a walk over every turn. A prompt
   *  still (even partly) on screen needs no bar — it is its own context. */
  function pinnedTurnPrompt() {
    var userMsgs = promptRows();
    if (userMsgs.length === 0) return null;
    var containerTop = messagesEl.getBoundingClientRect().top;
    var lo = 0, hi = userMsgs.length - 1, found = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      var rect = userMsgs[mid].getBoundingClientRect();
      if (rect.top + rect.height <= containerTop) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (found < 0) return null;
    // A steer is a second user bubble inside the same turn (see addMessage);
    // the prompt that opened the turn is what answers "what is this answer
    // answering?". None of the leading bubbles can be steers, so this walk
    // always lands on one.
    while (found > 0 && userMsgs[found].classList.contains('steered')) found--;
    return userMsgs[found];
  }

  function updateTurnContext() {
    if (!turnContextEl) return;
    // Not laid out (the view is hidden): every row measures at the origin,
    // which reads as "the first prompt is above the top". Leave the bar as it
    // is until there is a real box to measure against.
    if (!messagesEl.clientHeight) return;
    var target = pinnedTurnPrompt();
    if (target !== _turnContextTarget) {
      _turnContextTarget = target;
      if (target) {
        var preview = turnPromptPreview(target);
        if (turnContextTextEl) {
          turnContextTextEl.textContent = preview || __i18n.turnPromptNoText;
        }
        if (turnContextTurnEl) {
          var turnIndex = parseInt(target.getAttribute('data-turn-index') || '', 10);
          // The bar and the Changes panel number a turn the same way, so a
          // reader can carry the number across. A transcript that carries
          // none — a viewed saved session — shows the words alone rather
          // than a number invented here.
          turnContextTurnEl.textContent = !isNaN(turnIndex) && turnIndex > 0
            ? __i18n.changeTurnLabel.replace('{n}', String(turnIndex))
            : '';
        }
      }
    }
    turnContextEl.hidden = !target;
  }

  /** Recompute on the next frame: a scroll fires many times per frame and this
   *  reads layout. */
  function scheduleTurnContextUpdate() {
    if (!turnContextEl || _turnContextFrame) return;
    _turnContextFrame = requestAnimationFrame(function() {
      _turnContextFrame = 0;
      updateTurnContext();
    });
  }

  /** Drop the pin, for a transcript that was just replaced wholesale. */
  function clearTurnContext() {
    _turnContextTarget = null;
    invalidatePromptRows();
    if (turnContextEl) turnContextEl.hidden = true;
  }

  /** How much of the transcript's top the bar is covering right now.
   *
   *  The bar floats over the transcript rather than taking a row of its own, so
   *  anything scrolled to the very top of the viewport would land behind it.
   *  The jump actions ask for this and scroll that much further. */
  function turnContextOverlayHeight() {
    if (!turnContextEl || turnContextEl.hidden) return 0;
    return turnContextEl.offsetHeight || 0;
  }

  /** How far below the transcript's top edge the readable area begins.
   *
   *  One number, asked by three questions that have to agree: where a jump
   *  lands a row (scrollTargetFor), which dot is lit (syncNavRail), and which
   *  turn a keyboard step counts as current (jumpToUserMessage). The 20px slack
   *  is a reading margin — a row flush against the very top edge reads as cut
   *  off — and the bar floats over that edge, so it is part of the margin
   *  whenever it is showing.
   *
   *  The bar was the missing half of it. It was left out of the highlight rule
   *  while the landing aimed with it, so a jump put its row exactly behind the
   *  bar — 76px down, the bar being 56px tall — and a rule asking for 20px saw
   *  the row as still below the edge. Every dot clicked lit the one before it,
   *  measured in a browser on a forty-turn transcript: off by one, on all 6
   *  dots tried, for exactly the bar's height. */
  function readingMarginPx() {
    return 20 + turnContextOverlayHeight();
  }

  if (turnContextEl) {
    // The bar is a jump back to the prompt it names, the same move a rail dot
    // makes.
    turnContextEl.addEventListener('click', function() {
      if (_turnContextTarget) scrollToMessage(_turnContextTarget);
    });
  }

  // ── Loading Screen ──
  // A conversation the host has to rebuild — a long thread, a large saved
  // session — takes seconds to arrive. Without this the view kept whatever it
  // already had (the welcome page on startup, the previous conversation on a
  // rail click), which reads as if nothing had been asked for.
  //
  // The paint is delayed: a short conversation arrives inside the delay and
  // the spinner would otherwise flash for a frame on every switch. The delay
  // is also why the pending timer is tracked — a transcript that arrived first
  // must be able to cancel the paint, not just remove what is on screen.
  var LOADING_SHOW_DELAY_MS = 150;
  var _loadingScreenEl = null;
  var _loadingTimer = null;
  // Which announcement the pending timer speaks for. A timer already in the
  // queue cannot be relied on to stay cancelled, so the callback compares this
  // token against its own and paints nothing once it has been superseded.
  var _loadingToken = null;

  function paintLoadingScreen(label) {
    var screen = document.createElement('div');
    screen.className = 'conversation-loading';
    var spinner = document.createElement('span');
    spinner.className = 'conversation-loading-spinner';
    var text = document.createElement('span');
    text.className = 'conversation-loading-text';
    text.textContent = label;
    screen.appendChild(spinner);
    screen.appendChild(text);
    // The welcome page describes an idle empty view, which is the opposite of
    // what a load in flight means: it goes rather than sitting under the
    // spinner and promising suggestions that are not clickable yet.
    var welcome = messagesEl.querySelector('.welcome-screen');
    if (welcome) welcome.remove();
    messagesEl.appendChild(screen);
    _loadingScreenEl = screen;
    // The previous conversation is still above it, and a long one puts this
    // row past the fold — the reader would be looking at the transcript they
    // clicked away from and see no sign that anything started.
    scrollToBottomForced();
  }

  /** Show that a conversation is on its way. Idempotent: the host may announce
   *  the same load more than once (the startup restore reaches it from two
   *  paths), and only the label would change. */
  function renderLoading(text) {
    var label = typeof text === 'string' && text !== '' ? text : __i18n.loadingConversation;
    if (_loadingScreenEl) {
      var current = _loadingScreenEl.querySelector('.conversation-loading-text');
      if (current) current.textContent = label;
      return;
    }
    if (_loadingTimer !== null) {
      clearTimeout(_loadingTimer);
      _loadingTimer = null;
    }
    var token = {};
    _loadingToken = token;
    _loadingTimer = setTimeout(function() {
      if (_loadingToken !== token) return;
      _loadingToken = null;
      _loadingTimer = null;
      // Something drew the conversation while the timer was pending; the
      // screen that belongs there is already on screen.
      if (_loadingScreenEl) return;
      paintLoadingScreen(label);
    }, LOADING_SHOW_DELAY_MS);
  }

  /** Take the loading screen away — the conversation it announced is here, or
   *  the load failed and its own error says so. */
  function clearLoading() {
    if (_loadingTimer !== null) {
      clearTimeout(_loadingTimer);
      _loadingTimer = null;
    }
    _loadingToken = null;
    if (_loadingScreenEl) {
      // Detached already (a wholesale innerHTML replace took it) is not an
      // error: remove() is a no-op for a node with no parent.
      _loadingScreenEl.remove();
      _loadingScreenEl = null;
    }
    // A screen painted before this module first held the reference (or left
    // behind by a wholesale innerHTML replace) still names a wait that is
    // over; nothing else knows how to take it away.
    var stray = messagesEl.querySelector('.conversation-loading');
    while (stray) {
      stray.remove();
      stray = messagesEl.querySelector('.conversation-loading');
    }
  }

  // ── Welcome Screen ──
  function renderWelcome() {
    // An idle empty view is the answer to any pending load announcement: the
    // two describe opposite states and must never share the transcript.
    clearLoading();
    var existing = messagesEl.querySelector('.welcome-screen');
    if (existing) return;
    var welcome = document.createElement('div');
    welcome.className = 'welcome-screen';
    var suggestions = [
      { text: __i18n.welcomeSuggestion1, prompt: __i18n.welcomeSuggestion1 },
      { text: __i18n.welcomeSuggestion2, prompt: __i18n.welcomeSuggestion2 },
      { text: __i18n.welcomeSuggestion3, prompt: __i18n.welcomeSuggestion3 },
      { text: __i18n.welcomeSuggestion4, prompt: __i18n.welcomeSuggestion4 },
    ];
    welcome.innerHTML =
      '<div class="welcome-brand">' + __wvEscapeHtml(__i18n.welcomeTitle) + '</div>' +
      '<div class="welcome-subtitle">' + __wvEscapeHtml(__i18n.welcomeSubtitle) + '</div>' +
      '<div class="welcome-quote-block">' +
        '<div class="welcome-quote-text">' + __wvEscapeHtml(__i18n.welcomeQuote) + '</div>' +
        '<div class="welcome-quote-author">' + __wvEscapeHtml(__i18n.welcomeQuoteAuthor) + '</div>' +
      '</div>' +
      '<div class="welcome-suggestions-title">' + __wvEscapeHtml(__i18n.welcomeSuggestionTitle) + '</div>' +
      '<div class="welcome-suggestions">' +
        suggestions.map(function(s) {
          return '<button class="welcome-suggestion" data-prompt="' + __wvEscapeHtml(s.prompt) + '">' + __wvEscapeHtml(s.text) + '</button>';
        }).join('') +
      '</div>';
    messagesEl.appendChild(welcome);
    welcome.addEventListener('click', function(e) {
      var btn = e.target.closest('.welcome-suggestion');
      if (btn && btn.dataset.prompt) {
        inputEl.value = btn.dataset.prompt;
        inputEl.focus();
      }
    });
  }

  // ── Render Delegate Card (for agent_open / agent_spawn / agent_close / agent_cancel) ──
  function renderDelegateCard(msgId, tc, tcIdx) {
    var toolName = tc.name || '';
    var isSpawn = (toolName === 'agent_open' || toolName === 'agent_spawn');
    var isClose = (toolName === 'agent_close');
    var isCancel = (toolName === 'agent_cancel');
    var statusIcon = '';
    var statusText = '';
    var cardClass = 'delegate-card';

    if (tc.status === 'running') {
      statusIcon = '\\u27F3';
      statusText = isSpawn ? __i18n.agentDelegating : 'running...';
      cardClass += ' delegate-running';
    } else if (tc.status === 'complete') {
      statusIcon = '\\u2713';
      statusText = __i18n.agentStatusCompleted;
      cardClass += ' delegate-completed';
    } else if (tc.status === 'error') {
      statusIcon = '\\u2717';
      statusText = __i18n.agentStatusFailed;
      cardClass += ' delegate-failed';
    } else {
      statusIcon = '\\u25EF';
      statusText = tc.status || '';
    }

    // Parse input for objective, role, model
    var objective = '';
    var role = '';
    var model = '';
    var inputStr = '';
    if (typeof tc.input === 'string') {
      inputStr = tc.input;
    } else if (tc.input && typeof tc.input === 'object') {
      try { inputStr = JSON.stringify(tc.input); } catch(e) { inputStr = ''; }
    }
    if (inputStr) {
      try {
        var parsed = JSON.parse(inputStr);
        objective = parsed.objective || parsed.prompt || '';
        role = parsed.role || '';
        model = parsed.model || '';
      } catch(e) {
        objective = inputStr.slice(0, 80);
      }
    }

    // Parse output for result summary
    var resultSummary = '';
    var outputStr = '';
    if (typeof tc.output === 'string') {
      outputStr = tc.output;
    }
    if (outputStr && isClose && tc.status === 'complete') {
      resultSummary = outputStr.slice(0, 150);
    }

    var html = '<div class="' + cardClass + '" id="tc-' + msgId + '-' + tcIdx + '">';
    // Header
    html += '<div class="delegate-header">';
    if (isSpawn) {
      html += '<span class="delegate-icon">\\uD83E\\uDDE0</span>';
      html += '<span class="delegate-title">' + __wvEscapeHtml(__i18n.agentSpawned) + '</span>';
    } else if (isCancel) {
      html += '<span class="delegate-icon">\\u2298</span>';
      html += '<span class="delegate-title">' + __wvEscapeHtml(__i18n.agentStatusCancelled) + '</span>';
    } else if (isClose) {
      html += '<span class="delegate-icon">\\u2713</span>';
      html += '<span class="delegate-title">' + __wvEscapeHtml(__i18n.agentStatusCompleted) + '</span>';
    } else {
      html += '<span class="delegate-icon">\\uD83E\\uDDE0</span>';
      html += '<span class="delegate-title">' + __wvEscapeHtml(toolName) + '</span>';
    }
    html += ' <span class="delegate-status status-muted">' + statusIcon + ' ' + statusText + '</span>';
    html += '</div>';

    // Objective
    if (objective) {
      html += '<div class="delegate-objective">' + __wvEscapeHtml(objective.slice(0, 120)) + '</div>';
    }

    // Meta: role + model
    if (role || model) {
      html += '<div class="delegate-meta">';
      if (role) html += '<span class="delegate-role-badge">' + __wvEscapeHtml(role) + '</span>';
      if (model) html += '<span class="delegate-model-badge">' + __wvEscapeHtml(model) + '</span>';
      html += '</div>';
    }

    // Result summary
    if (resultSummary) {
      html += '<div class="delegate-result">' + __wvEscapeHtml(resultSummary) + '</div>';
    }

    // Error output
    if (tc.status === 'error' && outputStr) {
      html += '<div class="delegate-error-text">' + __wvEscapeHtml(outputStr.slice(0, 150)) + '</div>';
    }

    html += '</div>';
    return html;
  }

  // ── Render Tool Input Details ──
  // Surfaces the tool's arguments inline so the user can judge what the agent
  // is about to do — most importantly the exact shell command for exec_shell.
  // Metadata-only keys (tool_use_id, tool_result_for, …) are filtered out.
  var TOOL_INPUT_META_KEYS = {
    tool_use_id: true, tool_name: true, tool_call_id: true,
    tool_result_for: true, input_provenance: true,
    agent_mail_message_id: true, response_redacted: true,
    task_updates: true,
    approval_id: true, call_id: true
  };

  var SHELL_TOOL_NAMES = {
    exec_shell: true, exec_shell_wait: true, exec_shell_interact: true,
    task_shell_start: true, task_shell_wait: true,
    code_execution: true, js_execution: true
  };

  var COMMAND_KEYS = ['command', 'cmd', 'script', 'code', 'javascript', 'python'];

  function toolInputObject(tc) {
    var input = tc.input;
    if (!input) return {};
    if (typeof input === 'string') {
      try {
        var parsed = JSON.parse(input);
        return parsed && typeof parsed === 'object' ? parsed : {};
      } catch (e) { return {}; }
    }
    return typeof input === 'object' ? input : {};
  }

  function isShellTool(name) {
    if (SHELL_TOOL_NAMES[name]) return true;
    // Fallback for MCP/dynamic tools: match shell-ish tokens as whole
    // segments delimited by _ / - / . (e.g. mcp__shell, run_bash) rather
    // than any substring, so names like db_command or command_parser are not
    // treated as shell tools just for containing those letters. First-class
    // exec_*/code_*/js_* tools live in SHELL_TOOL_NAMES, so the ambiguous
    // command/cmd substring match is dropped.
    return /(?:^|[_/.-])(shell|bash|sh|exec|cmd)(?:[_/.-]|$)/i.test(name || '');
  }

  function formatToolInputValue(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    try {
      var s = JSON.stringify(value);
      return s === undefined ? '' : s;
    } catch (e) { return String(value); }
  }

  function truncateToolInputValue(value, max) {
    if (typeof value !== 'string') return value;
    if (value.length <= max) return value;
    return value.slice(0, max) + '\\u2026';
  }

  function renderToolInput(tc) {
    var input = toolInputObject(tc);
    var keys = Object.keys(input).filter(function(k) {
      return !TOOL_INPUT_META_KEYS[k] && input[k] !== null && input[k] !== undefined && input[k] !== '';
    });
    // A poll of a background shell task names only the task id, so its own
    // arguments say that something is running and nothing about what. The
    // command is resolved by the host (ToolCallInfo.taskCommand) from the call
    // that started the task or the poll's own result, and drawn here as the
    // command line the card would show for the real thing.
    var taskCommand = typeof tc.taskCommand === 'string' ? tc.taskCommand : '';
    if (keys.length === 0 && taskCommand === '') return '';

    var commandKey = null;
    if (isShellTool(tc.name)) {
      for (var ci = 0; ci < COMMAND_KEYS.length; ci++) {
        if (input[COMMAND_KEYS[ci]] !== undefined && input[COMMAND_KEYS[ci]] !== null && input[COMMAND_KEYS[ci]] !== '') {
          commandKey = COMMAND_KEYS[ci];
          break;
        }
      }
    }

    var commandText = commandKey ? formatToolInputValue(input[commandKey]) : taskCommand;
    var html = '<div class="tool-input">';
    if (commandText) {
      html += '<div class="tool-input-command" tabindex="0">$ ' + __wvEscapeHtml(commandText) + '</div>';
    }
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (key === commandKey) continue;
      var value = truncateToolInputValue(formatToolInputValue(input[key]), 240);
      if (value === '') continue;
      html += '<div class="tool-input-row">';
      html += '<span class="tool-input-key">' + __wvEscapeHtml(key) + '</span>';
      html += '<span class="tool-input-value">' + __wvEscapeHtml(value) + '</span>';
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  // ── Render Tool Call ──

  /** What a call that ended badly is called.
   *
   *  "error" alone is the one thing the old row ever said, and it conflated
   *  three different endings: the tool failed, the reader stopped the turn,
   *  or the shell ran out of time. The engine says which (the item's
   *  terminalState and the shell's own shellStatus), so the row repeats it
   *  instead of flattening all three into the same red word. */
  function toolEndLabel(tc) {
    if (tc.shellStatus === 'TimedOut') return __i18n.toolTimedOut;
    if (tc.shellStatus === 'Killed' || tc.shellStatus === 'Canceled') {
      // "Killed" is a process that had to be killed (a timeout, a stop);
      // "Canceled" is a call the engine withdrew. Both are endings the reader
      // caused or the engine imposed, never a broken tool.
      return tc.shellStatus === 'Killed' ? __i18n.toolKilled : __i18n.agentStatusCancelled;
    }
    if (tc.terminalState === 'interrupted') return __i18n.toolInterrupted;
    if (tc.terminalState === 'canceled') return __i18n.agentStatusCancelled;
    return __i18n.agentStatusFailed;
  }

  /** The icon + word in a card's header for its current status. */
  function toolStatusParts(tc) {
    if (tc.status === 'running') return { icon: '\\u27F3', text: 'running...' };
    if (tc.status === 'complete') return { icon: '\\u2713', text: 'completed' };
    if (tc.status === 'error') return { icon: '\\u2717', text: toolEndLabel(tc) };
    if (tc.status === 'awaiting_approval') return { icon: '\\u26A0', text: __i18n.approvalAwaiting };
    if (tc.status === 'pending') return { icon: '\\u25EF', text: 'pending' };
    return { icon: '', text: tc.status || '' };
  }

  /** The outcome line under a finished call's header: how it exited and how
   *  long it ran.
   *
   *  Only what the engine recorded is drawn. A failed command with no recorded
   *  exit code (a validation refusal, a blocked call) gets no "exit" chip
   *  rather than an invented zero, and a call with no duration gets no clock. */
  function toolOutcomeParts(tc) {
    var parts = [];
    // Only a failed call gets the note. A successful command's row already
    // reads as done, and a duration under every other card would be noise on
    // the rows nobody is asking about.
    if (tc.status === 'error') {
      if (tc.shellStatus === 'TimedOut') parts.push(__i18n.toolTimedOut);
      else if (tc.shellStatus === 'Killed') parts.push(__i18n.toolKilled);
      var exitsBadly = typeof tc.exitCode === 'number' && tc.exitCode !== 0;
      if (exitsBadly) {
        parts.push(__i18n.toolExitCode.replace('{code}', String(tc.exitCode)));
      }
      if (typeof tc.durationMs === 'number' && tc.durationMs >= 0 && window.__wvFormatElapsed) {
        var elapsed = window.__wvFormatElapsed(tc.durationMs);
        if (elapsed) parts.push(elapsed);
      }
    }
    return parts;
  }

  /** The engine's reason under a call that ended without an answer.
   *
   *  An interrupted tool writes no error of its own, and a turn that died
   *  mid-call leaves the sentence on the turn. Without this the card stops at
   *  a red dot, which is exactly what made a failed turn look like a hang. */
  function toolFailureReason(tc) {
    return typeof tc.failureReason === 'string' ? tc.failureReason.trim() : '';
  }

  /** Everything the card knows about how the call ended, under its header.
   *
   *  One block rather than two siblings, because a live card grows this after
   *  it was first drawn: a single host keeps the exit line and the reason in
   *  their fixed order however many times the update arrives. */
  function renderToolNote(tc) {
    var inner = renderToolNoteInner(tc);
    return inner ? '<div class="tool-note">' + inner + '</div>' : '';
  }

  /** The note's own rows, without the block around them. Split out because a
   *  live card rewrites the block's contents from here. */
  function renderToolNoteInner(tc) {
    var parts = toolOutcomeParts(tc);
    var reason = toolFailureReason(tc);
    var html = '';
    if (parts.length > 0) {
      html += '<div class="tool-outcome">' + __wvEscapeHtml(parts.join(' \\u00B7 ')) + '</div>';
    }
    if (reason) {
      html += '<div class="tool-failure-reason">' + __wvEscapeHtml(reason) + '</div>';
    }
    return html;
  }

  /** Re-settle a live card in place once its call ends.
   *
   *  The row used to be re-lettered only: status, then whatever output the
   *  envelope carried. A call that ended without an answer therefore kept a
   *  bare "error" and nothing else. The update says which ending it was and
   *  why, so the header and the note are both rewritten here. */
  function applyToolOutcome(tcEl, info) {
    if (!tcEl) return;
    var parts = toolStatusParts(info);
    var statusSpan = tcEl.querySelector('.tool-status');
    if (statusSpan) statusSpan.textContent = parts.icon + ' ' + parts.text;
    if (info.status === 'error') tcEl.classList.add('is-error');
    else tcEl.classList.remove('is-error');

    var noteHtml = renderToolNoteInner(info);
    var noteEl = tcEl.querySelector('.tool-note');
    if (!noteHtml) {
      if (noteEl) noteEl.remove();
      return;
    }
    if (!noteEl) {
      noteEl = document.createElement('div');
      noteEl.className = 'tool-note';
      // Directly under the header, where renderToolCall puts it: above the
      // command and the output, never appended below them.
      var anchor = tcEl.querySelector('.tool-status') || tcEl.querySelector('.tool-name');
      if (anchor) tcEl.insertBefore(noteEl, anchor.nextSibling);
      else tcEl.insertBefore(noteEl, tcEl.firstChild);
    }
    noteEl.innerHTML = noteHtml;
  }

  function renderToolCall(msgId, tc, tcIdx) {
    // Delegate card for agent tools
    var toolName = tc.name || '';
    if (toolName === 'agent_open' || toolName === 'agent_spawn' || toolName === 'agent_close' || toolName === 'agent_cancel') {
      return renderDelegateCard(msgId, tc, tcIdx);
    }

    var parts = toolStatusParts(tc);
    var statusIcon = parts.icon;
    var statusText = parts.text;
    var cardClass = 'tool-call' + (tc.status === 'error' ? ' is-error' : '');

    var html = '<div class="' + cardClass + '" id="tc-' + msgId + '-' + tcIdx + '">';
    html += '<span class="tool-name">\\uD83D\\uDD27 ' + __wvEscapeHtml(tc.displayName || tc.name) + '</span>';
    html += ' <span class="tool-status status-muted">' + statusIcon + ' ' + statusText + '</span>';
    html += renderToolNote(tc);
    html += renderToolInput(tc);
    if (tc.fileChange) {
      html += renderFileChangeCard(tc.fileChange);
    } else if (tc.fileChanges && tc.fileChanges.length > 0) {
      // A command's writes are one record per path, so the card is drawn once
      // per record: a single card could only name one of them. Like a file
      // tool's card, these stand in for the call's raw output.
      for (var fci = 0; fci < tc.fileChanges.length; fci++) {
        html += renderFileChangeCard(tc.fileChanges[fci]);
      }
    } else if (tc.output) {
      html += '<div class="tool-output" tabindex="0">' + __wvEscapeHtml(tc.output) + '</div>';
    }
    if (tc.status === 'awaiting_approval' && tc.approvalId) {
      // Read-only, on purpose: this names what is waiting where it waits, and
      // the floating panel carries the buttons (see flushPendingApprovals). One
      // approval must not offer two sets of allow/deny. The id travels with the
      // line so the resolve path can retarget exactly this card.
      html += '<div class="approval-bar" data-approval-id="' + tc.approvalId + '">';
      html += '<div class="approval-text">\\u26A0 ' + __wvEscapeHtml(tc.approvalSummary || __i18n.approvalRequired) + '</div>';
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  // ── Render File Change Card ──
  function renderFileChangeCard(fc) {
    var changeTypeLabel = fc.changeType === 'created' ? __i18n.fileCreated : fc.changeType === 'deleted' ? __i18n.fileDeleted : __i18n.fileModified;
    var shortP = fc.filePath.replace(/\\\\\\\\/g, '/').split('/').slice(-3).join('/');
    var displayPath = fc.filePath.replace(/\\\\\\\\/g, '/').split('/').length > 3 ? '\\u2026/' + shortP : fc.filePath;
    var diffKey = fc.filePath + '@' + (++_diffIdCounter.value);
    if (fc.diff) _diffStore.set(diffKey, fc.diff);
    // The card names the change it was built from, so the sidebar's Changes
    // panel can find it again (see revealFileChangeCard). The call id is the
    // engine's own identity for the tool call; the change index is the change's
    // position within its file's history. Neither is guaranteed: recordings
    // that predate the call id carry only the path.
    var fcIndex = fc.changeIndex !== undefined && fc.changeIndex !== null ? String(fc.changeIndex) : '';
    var html = '<div class="file-change-card' + (fc.fromCommand ? ' is-from-call' : '') + '" data-fc-path="' + __wvEscapeHtml(fc.filePath) + '" data-fc-index="' + fcIndex + '" data-fc-call-id="' + __wvEscapeHtml(fc.callId || '') + '">';
    html += '<div class="fc-header">';
    html += '<span class="fc-path" title="' + __wvEscapeHtml(fc.filePath) + '">\\uD83D\\uDCDD ' + __wvEscapeHtml(displayPath) + '</span>';
    html += '<span class="fc-badge ' + fc.changeType + '">' + __wvEscapeHtml(changeTypeLabel) + '</span>';
    // A command's change is the net difference of a time window, not an edit
    // this tool made, and the reader is owed that distinction on the card
    // itself: the badge would otherwise read as "this command wrote exactly
    // this".
    if (fc.fromCommand) {
      html += '<span class="fc-source">' + __wvEscapeHtml(__i18n.changeFromCommand) + '</span>';
    }
    if (fc.addedLines > 0 || fc.removedLines > 0) {
      html += '<span class="fc-stats">';
      if (fc.addedLines > 0) html += '<span class="added">+' + fc.addedLines + '</span> ';
      if (fc.removedLines > 0) html += '<span class="removed">-' + fc.removedLines + '</span>';
      html += '</span>';
    }
    html += '</div>';
    if (fc.toolName) {
      var friendlyName = fc.toolName.replace(/_/g, ' ').replace(/\\b\\w/g, function(c) { return c.toUpperCase(); });
      html += '<div class="fc-tool-info fc-tool-info-muted">\\uD83D\\uDD27 ' + __wvEscapeHtml(friendlyName) + '</div>';
    }
    html += '<div class="fc-actions">';
    if (fc.diff) {
      html += '<button class="fc-view-diff" data-file-path="' + __wvEscapeHtml(fc.filePath) + '" data-diff-key="' + diffKey + '" data-change-index="' + (fc.changeIndex !== undefined ? fc.changeIndex : '') + '" title="' + __wvEscapeHtml(__i18n.viewDiffTooltip) + '">\\uD83D\\uDD0D ' + __wvEscapeHtml(__i18n.viewDiff) + '</button>';
    }
    if (fc.changeType !== 'deleted') {
      html += '<button class="fc-open-file" data-file-path="' + __wvEscapeHtml(fc.filePath) + '" title="' + __wvEscapeHtml(__i18n.openFileTooltip) + '">\\uD83D\\uDCC4 ' + __wvEscapeHtml(__i18n.openFile) + '</button>';
    }
    var apiCapabilities = window.__wvApiCapabilities || {};
    if (apiCapabilities.revertFileChange) {
      html += '<button class="fc-revert" data-file-path="' + __wvEscapeHtml(fc.filePath) + '" data-change-type="' + __wvEscapeHtml(fc.changeType) + '" data-diff-key="' + (fc.diff ? diffKey : '') + '" data-call-id="' + __wvEscapeHtml(fc.callId || '') + '" title="' + __wvEscapeHtml(__i18n.revertFileTooltip) + '">\\u21A9 ' + __wvEscapeHtml(__i18n.revertFile) + '</button>';
    } else {
      html += '<button class="fc-revert is-unavailable" aria-disabled="true" data-disabled="true" data-tooltip="' + __wvEscapeHtml(__i18n.revertUnsupportedTooltip) + '">\\u21A9 ' + __wvEscapeHtml(__i18n.revertFile) + '</button>';
    }
    html += '</div>';
    html += '</div>';
    return html;
  }

  // ── Reveal File Change Card ──
  /** Scroll the card a recorded change came from into view and flash it.
   *
   *  The sidebar's Changes panel lists one row per change and offers a Locate
   *  action on each; this is what that action calls. The row and the card
   *  describe the *same* change object, so they are matched on what that object
   *  already carries: the call id when the runtime published one, else the file
   *  path plus the change's index within that file's history. Matching on the
   *  path alone is the last resort for a recording that carries neither, and
   *  landing on the right file beats landing on nothing.
   *
   *  A miss is not an error: the panel can list a change whose tool call the
   *  view no longer holds. Returns whether a card was found. */
  function revealFileChangeCard(ref) {
    if (!ref || !ref.filePath) return false;
    var wantedIndex = ref.changeIndex === undefined || ref.changeIndex === null ? '' : String(ref.changeIndex);
    var cards = messagesEl.querySelectorAll('.file-change-card');
    var exactCall = null, exactIndex = null, samePath = null;
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      if (card.getAttribute('data-fc-path') !== ref.filePath) continue;
      // Every tier takes the last match rather than the first. The panel lists
      // the current turn's changes and the stream is in chronological order, so
      // the newest card is the current turn's. A recording old enough to carry
      // no call id can leave the same path and index on two turns' cards, and
      // the older card is then the wrong answer.
      samePath = card;
      if (card.getAttribute('data-fc-index') === wantedIndex) exactIndex = card;
      if (ref.callId && card.getAttribute('data-fc-call-id') === ref.callId) exactCall = card;
    }
    var target = exactCall || exactIndex || samePath;
    if (!target) return false;
    // Same scroll-and-flash the message rail uses; the card wears jump-flash
    // through its own rule in webview-css.
    scrollToMessage(target);
    return true;
  }

  // ── Add Message ──

  function removeMessage(id) {
    var el = document.getElementById('msg-' + id);
    if (el) el.remove();
    // The row may have been the prompt the bar names, and it certainly had a
    // dot of its own — a dot left behind here points at nothing and clicking
    // it does nothing, which is what undo/retry looked like.
    invalidatePromptRows();
    scheduleTurnContextUpdate();
    scheduleNavUpdate();
  }

  /** A collapsed body for a compaction note.
   *
   *  A details/summary element provides the expand without any script or state
   *  to keep in sync, which matters because this text is the model's own
   *  handoff record and can run to thousands of words — laid out open it would
   *  bury the conversation it describes.
   */
  function renderCompactionSummary(summaryText) {
    if (!summaryText) return '';
    return '<details class="compaction-summary">' +
      '<summary>' + __wvEscapeHtml(__i18n.compactionSummaryLabel) + '</summary>' +
      '<pre class="compaction-summary-body">' + __wvEscapeHtml(summaryText) + '</pre>' +
      '</details>';
  }

  /** The quiet line under the answer that closes a turn: how long the turn
   *  took, then what it spent.
   *
   *  One home for the markup, reached from two places: addMessage (a
   *  transcript rebuilt from history) and the event handler's messageComplete
   *  (a turn that just ended in this session). Either half can be missing — an
   *  adopted turn the engine never timed, a runtime that recorded no usage —
   *  and then the line carries only what is true, or is not drawn at all. The
   *  duration is the engine's settled figure, never a client-side estimate. */
  function renderTurnMeta(container, msg) {
    if (!container || !msg) return;
    var duration = (typeof msg.durationMs === 'number' && isFinite(msg.durationMs) && msg.durationMs >= 0)
      ? window.__wvFormatElapsed(msg.durationMs)
      : '';
    var tokens = msg.usage
      ? '\u2191' + (msg.usage.input_tokens || 0) + ' \u2193' + (msg.usage.output_tokens || 0)
      : '';
    var completedAt = (typeof msg.completedAt === 'number' && window.__wvFormatCompletedAt)
      ? window.__wvFormatCompletedAt(msg.completedAt)
      : '';
    var parts = [];
    if (duration) parts.push('\u23F1 ' + duration);
    if (tokens) parts.push(tokens);
    // The end of the turn, said as a date and a clock time. The length alone
    // cannot place an answer in the conversation's timeline; this stamp can.
    if (completedAt) parts.push('\u2713 ' + __i18n.turnCompletedAt.replace('{time}', completedAt));
    if (parts.length === 0) return;
    var el = container.querySelector('.usage-info');
    if (!el) {
      el = document.createElement('div');
      el.className = 'usage-info';
      container.appendChild(el);
    }
    el.textContent = parts.join(' \u00B7 ');
    if (completedAt) {
      el.setAttribute('title', __i18n.turnCompletedAtTooltip);
    } else if (duration) {
      el.setAttribute('title', __i18n.turnDurationTooltip);
    } else {
      el.removeAttribute('title');
    }
  }

  function addMessage(msg, showRole) {
    // A new row can be the prompt the bar is about to name.
    invalidatePromptRows();
    var welcomeEl = messagesEl.querySelector('.welcome-screen');
    if (welcomeEl) welcomeEl.remove();

    // A system message is a note, not a chat turn: nothing was asked and no
    // model answer was produced. It is drawn with the same markup the live
    // 'info' message uses, so a reloaded transcript shows the same line the
    // user saw live (a compaction result, for instance).
    //
    // A system message carrying status 'error' is the exception, and it is the
    // runtime's own record of why a turn failed (a provider refusal, a dead
    // network). The live view draws that text as an error banner, so the
    // reloaded row is the same element with the same markup — otherwise the
    // reason a conversation stopped would survive only until it was reopened.
    if (msg.role === 'system' && msg.status === 'error') {
      var errorEl = document.createElement('div');
      errorEl.className = 'error-banner';
      errorEl.id = 'msg-' + msg.id;
      errorEl.innerHTML = '<span class="msg-label error">' + __wvEscapeHtml(__i18n.error) + '</span><span>' + __wvEscapeHtml(msg.content) + '</span>';
      messagesEl.appendChild(errorEl);
      smartScrollToBottom();
      return;
    }

    if (msg.role === 'system') {
      var noteEl = document.createElement('div');
      noteEl.className = 'system-message';
      noteEl.style.containIntrinsicSize = 'auto ' + estimateMessageHeight(msg) + 'px';
      noteEl.id = 'msg-' + msg.id;
      noteEl.innerHTML = '<span class="msg-label note">' + __wvEscapeHtml(__i18n.note) + '</span><span class="msg-body">' + __wvEscapeHtml(msg.content) + '</span>' + renderCompactionSummary(msg.compactionSummary);
      messagesEl.appendChild(noteEl);
      smartScrollToBottom();
      return;
    }

    var el = document.createElement('div');
    el.className = 'message ' + msg.role + (msg.steered ? ' steered' : '') + (msg.undelivered ? ' undelivered' : '');
    el.id = 'msg-' + msg.id;
    // The space this row takes until the browser has painted it once: its
    // content-visibility: auto skips layout offscreen, and this is the
    // height it is skipped *at*.
    el.style.containIntrinsicSize = 'auto ' + estimateMessageHeight(msg) + 'px';
    // The turn this bubble belongs to, as the Changes panel numbers turns. The
    // rail reads it back off the element to name the turn in a dot's tooltip,
    // so it is carried here rather than counted out of the user messages — a
    // steer is a second bubble inside the same turn and a compaction consumes
    // a number without leaving one.
    if (typeof msg.turnIndex === 'number' && msg.turnIndex > 0) {
      el.setAttribute('data-turn-index', String(msg.turnIndex));
    }

    var html = '';
    if (showRole !== false) {
      html += '<div class="role">' + __wvEscapeHtml(msg.role);
      if (msg.undelivered) {
        // The runtime dropped this guidance before the model saw it. The words
        // stay where they were typed, labelled for what actually happened —
        // an unread steer badge would claim a delivery that never occurred.
        html += ' <span class="steer-badge undelivered" title="' + __wvEscapeHtml(__i18n.steerUndeliveredTitle) + '">' + __wvEscapeHtml(__i18n.steerUndelivered) + '</span>';
      } else if (msg.steered) {
        html += ' <span class="steer-badge" title="' + __wvEscapeHtml(__i18n.steerBadgeTitle) + '">' + __wvEscapeHtml(__i18n.steerBadge) + '</span>';
      }
      if (msg.skillName) {
        // The skill's instruction rode the wire, not the bubble (see
        // composeSkillTurnPrompt): the badge is the only trace in the
        // transcript, and it is what tells a reader why the answer sounds
        // like the skill.
        var skillTitle = ((__i18n && __i18n.skillBadgeTitle) || "Carries skill '{name}'")
          .replace('{name}', msg.skillName);
        html += ' <span class="skill-badge" title="' + __wvEscapeHtml(skillTitle) + '">🧩 ' + __wvEscapeHtml(msg.skillName) + '</span>';
      }
      html += '</div>';
    }
    html += '<div class="message-body" id="body-' + msg.id + '"></div>';

    el.innerHTML = html;
    messagesEl.appendChild(el);
    smartScrollToBottom();

    var bodyEl = el.querySelector('.message-body');
    var pendingApprovals = [];

    if (msg.blocks && msg.blocks.length > 0) {
      for (var bi = 0; bi < msg.blocks.length; bi++) {
        var b = msg.blocks[bi];
        if (b.type === 'thinking') {
          var block = createThinkingBlock(msg.id, bi);
          updateThinkingBlock(block, b.content, b.contentHtml);
          bodyEl.appendChild(block);
        } else if (b.type === 'tool_call') {
          var tcIdx = b.toolCallIdx;
          var tc = msg.toolCalls && msg.toolCalls[tcIdx];
          if (tc) {
            var tcEl = document.createElement('div');
            tcEl.innerHTML = renderToolCall(msg.id, tc, tcIdx);
            var child = tcEl.firstElementChild;
            child.setAttribute('data-block-idx', String(bi));
            bodyEl.appendChild(child);
            if (tc.status === 'awaiting_approval' && tc.approvalId) pendingApprovals.push(tc);
          }
        } else if (b.type === 'text') {
          var content = b.contentHtml !== undefined ? b.contentHtml : __wvEscapeHtml(b.content || '');
          var contentEl = document.createElement('div');
          contentEl.className = 'content' + (msg.status === 'streaming' ? ' streaming-indicator' : '');
          contentEl.id = 'content-' + msg.id + '-' + bi;
          contentEl.setAttribute('data-block-idx', String(bi));
          contentEl.innerHTML = content;
          bodyEl.appendChild(contentEl);
        }
      }
    } else {
      if (msg.thinkingHtml !== undefined || msg.thinking !== undefined) {
        var block = createThinkingBlock(msg.id, 0);
        updateThinkingBlock(block, msg.thinking, msg.thinkingHtml);
        bodyEl.appendChild(block);
      }

      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (var i = 0; i < msg.toolCalls.length; i++) {
          var tc = msg.toolCalls[i];
          var tcEl = document.createElement('div');
          tcEl.innerHTML = renderToolCall(msg.id, tc, i);
          bodyEl.appendChild(tcEl.firstElementChild);
          if (tc.status === 'awaiting_approval' && tc.approvalId) pendingApprovals.push(tc);
        }
      }

      var content = msg.contentHtml !== undefined ? msg.contentHtml : (msg.content || '');
      if (content) {
        var contentEl = document.createElement('div');
        contentEl.className = 'content' + (msg.status === 'streaming' ? ' streaming-indicator' : '');
        contentEl.id = 'content-' + msg.id + '-0';
        contentEl.innerHTML = content;
        bodyEl.appendChild(contentEl);
      } else if (msg.status === 'streaming') {
        var contentEl = document.createElement('div');
        contentEl.className = 'content streaming-indicator';
        contentEl.id = 'content-' + msg.id + '-0';
        bodyEl.appendChild(contentEl);
      }
    }

    renderTurnMeta(el, msg);

    // Per-turn branch action. The anchor is the runtime turn id this bubble
    // carries: only the turn's closing assistant message has one, and only a
    // live thread's transcript has them at all — a viewed saved session is
    // drawn from stored messages, not from turns. The engine resolves the id
    // against its own turn list, so nothing here counts turns or positions to
    // guess which one was clicked.
    if (msg.branchTurnId) {
      var actionsEl = buildTurnForkAction(msg.branchTurnId);
      if (actionsEl) el.appendChild(actionsEl);
    }

    smartScrollToBottom();
    scheduleNavUpdate();
    flushPendingApprovals(pendingApprovals);
    // Measurement is owed, but not now: see watchClippedBlocks. Asking this row
    // whether it clips means laying its output out, and doing that per row
    // during a rebuild laid out the whole growing transcript once per row —
    // seconds on a long conversation, for rows still far below the fold.
    watchClippedBlocks(el);
  }

  // ── Branch from a turn ──
  /**
   * The branch row for one turn, or null when the engine cannot honour it.
   *
   * One home for the markup, used both by addMessage (a transcript rebuilt
   * from history) and by renderTurnForkAction (a turn that finished in this
   * session), so a live turn and a reloaded one offer the same control.
   */
  function buildTurnForkAction(turnId) {
    var caps = window.__wvApiCapabilities || {};
    // An engine without the route forks only the last turn, so a button
    // promising "continue from here" would cut at the wrong turn and still
    // answer success. It is not drawn at all rather than left dead.
    if (!caps.forkFromTurn) return null;
    var actionsEl = document.createElement('div');
    actionsEl.className = 'message-actions';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'turn-fork-btn';
    btn.setAttribute('data-turn-id', turnId);
    btn.setAttribute('title', __i18n.forkFromTurnTooltip);
    btn.setAttribute('aria-label', __i18n.forkFromTurnLabel);
    btn.textContent = '\u2442 ' + __i18n.forkFromTurnLabel;
    actionsEl.appendChild(btn);
    return actionsEl;
  }

  /** Mark the row that was clicked as the one being worked on. Creating a fork
   *  takes a few seconds; without this the click is answered only by a status
   *  line somewhere else, and a second click looks free. */
  function markTurnForkPending(btn) {
    if (!btn) return;
    btn.classList.add('is-pending');
    btn.setAttribute('aria-disabled', 'true');
    btn.textContent = '\u2442 ' + __i18n.forkRunning;
    btn.setAttribute('title', __i18n.forkRunning);
  }

  /** Release every pending row: the fork landed or failed. */
  function clearPendingTurnFork() {
    var pending = messagesEl.querySelectorAll('.turn-fork-btn.is-pending');
    for (var i = 0; i < pending.length; i++) {
      pending[i].classList.remove('is-pending');
      pending[i].setAttribute('aria-disabled', 'false');
      pending[i].textContent = '\u2442 ' + __i18n.forkFromTurnLabel;
      pending[i].setAttribute('title', __i18n.forkFromTurnTooltip);
    }
  }

  /** Give a turn that just finished on screen the branch row it will keep
   *  offering after a reload. Called when the host finalizes a turn, because
   *  the anchor only exists once the turn has an id. */
  function renderTurnForkAction(messageId, turnId) {
    var msgEl = document.getElementById('msg-' + messageId);
    if (!msgEl) return;
    if (msgEl.querySelector('.message-actions')) return;
    var actionsEl = buildTurnForkAction(turnId);
    if (actionsEl) msgEl.appendChild(actionsEl);
  }

  // ── Plan approval (plan mode → Act) ──
  function renderPlanApproveButton(messageId) {
    var msgEl = document.getElementById('msg-' + messageId);
    if (!msgEl) return;
    if (msgEl.querySelector('.plan-approve-btn')) return;
    var btn = document.createElement('button');
    btn.className = 'plan-approve-btn';
    btn.textContent = __i18n.planApproveButton;
    // The title says more than the label it used to repeat: the click reads
    // whatever is in the composer as the instruction for the Act turn, and the
    // label never mentioned it — so a user with something to add had no way to
    // learn that typing it first carries it into the execution.
    btn.title = __i18n.planApproveButtonHint;
    msgEl.appendChild(btn);
  }

  // ── Thinking Toggle ──
  function toggleThinking(el) {
    var block = el.parentElement;
    if (!block) return;
    var isOpen = block.classList.contains('open');
    if (isOpen) {
      block.classList.remove('open');
      el.textContent = __i18n.thinkingClose;
    } else {
      block.classList.add('open');
      el.textContent = __i18n.thinkingOpen;
    }
    // The row just changed height, so every row below it moved — the rail's
    // dots included.
    scheduleNavUpdate();
  }

  // ── Approval Decision ──
  // ── User-input selection ──
  //
  // A click on an option is not self-evidently a click. The bar only retires
  // once every question in it is answered, so with two questions the first
  // answer leaves the bar on screen unchanged — which reads as "my click was
  // dropped" and gets clicked again. The mark is optimistic and local: the
  // host still owns the answer, and userInputResolved retires the bar when
  // the reply lands.
  function markUserInputSelection(groupEl, chosenEl, barEl) {
    if (!groupEl || !chosenEl) return;
    var opts = groupEl.querySelectorAll('.btn-user-input-option');
    for (var i = 0; i < opts.length; i++) {
      var opt = opts[i];
      var isChosen = opt === chosenEl;
      opt.classList.toggle('is-selected', isChosen);
      opt.classList.toggle('is-dimmed', !isChosen);
      opt.setAttribute('aria-pressed', isChosen ? 'true' : 'false');
      var check = opt.querySelector('.user-input-check');
      // The check mark lives in the button's own span (the renderer draws it
      // empty), so showing it is a text change — nothing has to be inserted
      // into, or pulled out of, a button that is already on screen.
      if (check) check.textContent = isChosen ? '\u2713 ' : '';
    }
    groupEl.classList.add('is-answered');
    var statusEl = groupEl.querySelector('.user-input-qstatus');
    if (statusEl) statusEl.textContent = __i18n.userInputSelected;
    updateUserInputProgress(barEl);
  }

  /** "{done}/{total} answered" on a multi-question bar, counted from what is
   *  marked on screen rather than from a closure variable: the bar outlives
   *  the click, and a rebuilt bar starts from its own markup. */
  function updateUserInputProgress(barEl) {
    if (!barEl || !barEl.querySelectorAll) return;
    var groups = barEl.querySelectorAll('.user-input-question');
    if (groups.length < 2) return;
    var done = 0;
    for (var i = 0; i < groups.length; i++) {
      if (groups[i].classList.contains('is-answered')) done++;
    }
    var progressEl = barEl.querySelector('.user-input-progress');
    if (!progressEl) return;
    progressEl.textContent = __i18n.userInputProgress
      .replace('{done}', String(done))
      .replace('{total}', String(groups.length));
    progressEl.classList.toggle('is-complete', done >= groups.length);
  }

  /** Tick or untick one option of a multi-select question.
   *
   *  The option is a switch, not an answer: the runtime is sent one answer per
   *  ticked option, and only when the question is confirmed. Nothing here
   *  posts, so a person can tick three things and change their mind twice
   *  without the turn ever seeing it. */
  function toggleUserInputOption(groupEl, btnEl) {
    if (!groupEl || !btnEl || groupEl.classList.contains('is-answered')) return;
    var chosen = !btnEl.classList.contains('is-selected');
    btnEl.classList.toggle('is-selected', chosen);
    btnEl.setAttribute('aria-pressed', chosen ? 'true' : 'false');
    var check = btnEl.querySelector('.user-input-check');
    if (check) check.textContent = chosen ? '\u2713 ' : '';
    updateUserInputConfirm(groupEl);
  }

  /** Keep the confirm button honest: how many ticks ride on it, and that a
   *  question with nothing ticked cannot be committed. */
  function updateUserInputConfirm(groupEl) {
    if (!groupEl) return;
    var confirmBtn = groupEl.querySelector('.btn-user-input-confirm');
    if (!confirmBtn) return;
    var count = groupEl.querySelectorAll('.btn-user-input-option.is-selected').length;
    confirmBtn.disabled = count === 0;
    confirmBtn.textContent = __i18n.userInputConfirmSelect.replace('{count}', String(count));
    confirmBtn.classList.toggle('is-empty', count === 0);
  }

  /** Commit a multi-select question: lock its options and send the ticked set.
   *
   *  Locking is what makes the answer final — without it a click after the
   *  send would raise a second, contradicting answer for a question the host
   *  has already taken. */
  function confirmUserInputGroup(btnEl, groupEl, barEl) {
    if (!groupEl || !btnEl || groupEl.classList.contains('is-answered')) return;
    var chosen = groupEl.querySelectorAll('.btn-user-input-option.is-selected');
    if (chosen.length === 0) return;
    var labels = [];
    for (var i = 0; i < chosen.length; i++) labels.push(chosen[i].getAttribute('data-option-label'));
    var opts = groupEl.querySelectorAll('.btn-user-input-option');
    for (var j = 0; j < opts.length; j++) {
      opts[j].disabled = true;
      if (!opts[j].classList.contains('is-selected')) opts[j].classList.add('is-dimmed');
    }
    btnEl.disabled = true;
    btnEl.textContent = __i18n.userInputConfirmed.replace('{count}', String(labels.length));
    groupEl.classList.add('is-answered');
    var statusEl = groupEl.querySelector('.user-input-qstatus');
    if (statusEl) statusEl.textContent = __i18n.userInputSelected;
    updateUserInputProgress(barEl);
    vscode.postMessage({
      type: 'userInputConfirm',
      inputId: btnEl.getAttribute('data-input-id'),
      questionId: btnEl.getAttribute('data-question-id'),
      labels: labels,
    });
  }

  function decideApproval(approvalId, decision, btnEl) {
    var checkbox = null;
    var repoBox = null;
    if (btnEl && btnEl.closest) {
      var container = btnEl.closest('.approval-item, .approval-bar');
      if (container) {
        checkbox = container.querySelector('.remember-check[data-approval-id="' + approvalId + '"]');
        repoBox = container.querySelector('.remember-repo-check[data-approval-id="' + approvalId + '"]');
      }
    }
    if (!checkbox) checkbox = document.querySelector('.remember-check[data-approval-id="' + approvalId + '"]');
    if (!repoBox) repoBox = document.querySelector('.remember-repo-check[data-approval-id="' + approvalId + '"]');
    var remember = !!(checkbox && checkbox.checked);
    var repo = !!(repoBox && repoBox.checked);
    var message = {
      type: 'approvalDecision',
      approvalId: approvalId,
      decision: decision,
      // The repository box is a grant too, so it stands in for the other one
      // rather than requiring the user to tick both.
      remember: remember || repo
    };
    // Only a remember that is actually happening carries a scope: the runtime
    // refuses a scope sent with remember=false, and a repository rule on a
    // denial is not a thing it accepts.
    if (remember || repo) message.rememberScope = repo ? 'workspace' : 'thread';
    vscode.postMessage(message);
  }

  // ── Clipped blocks and their single scrollable window ──
  //
  // A tool output / command block is longer than it looks whenever its content
  // exceeds max-height, and CSS cannot ask whether it does. markClippedBlocks
  // measures after layout and records the answer as .is-clipped, which is what
  // draws the "there is more here" veil: an unconditional veil dimmed one-line
  // outputs that hid nothing and read as a rendering fault.
  function markClippedBlocks(root) {
    var scope = root || messagesEl;
    if (!scope || !scope.querySelectorAll) return;
    var blocks = scope.querySelectorAll('.tool-output, .tool-input-command');
    // Every measurement first, every class after. A read that follows a write
    // throws the layout away and forces it again, so the interleaved version
    // cost one reflow per block: a rebuilt transcript paid it once for each of
    // its outputs, and the batch that exists to defer exactly that work could
    // not defer it. Read together, the layout is computed once and the rest of
    // the pass is arithmetic.
    var clipped = new Array(blocks.length);
    for (var i = 0; i < blocks.length; i++) {
      var el = blocks[i];
      // Not laid out (the view is hidden): measuring would answer "everything
      // is clipped". Leave the answer it already has.
      if (!el.clientHeight) { clipped[i] = null; continue; }
      clipped[i] = el.scrollHeight - el.clientHeight > 2;
    }
    for (var j = 0; j < blocks.length; j++) {
      if (clipped[j] === null) continue;
      var block = blocks[j];
      // A class that is already right is not rewritten: an unchanged class
      // list is not what should invalidate the layout this pass just read.
      if (clipped[j]) {
        if (!block.classList.contains('is-clipped')) block.classList.add('is-clipped');
      } else if (block.classList.contains('is-clipped')) {
        block.classList.remove('is-clipped');
      }
    }
  }

  /** Measure a block that is on screen right now.
   *
   *  Reading scrollHeight forces the block's content to lay out, so asking a
   *  row the browser has skipped (content-visibility: auto) costs the whole
   *  layout that skip exists to avoid. A rebuilt transcript holds hundreds of
   *  them, which is why measuring every row up front was seconds of work for
   *  answers nobody could see yet. A block is therefore measured when it comes
   *  into view — the one moment the answer can be on screen — and what the
   *  reader never scrolls to is never laid out. */
  function measureClippedBlock(el) {
    if (!el || !el.clientHeight) return;
    if (el.scrollHeight - el.clientHeight > 2) {
      if (!el.classList.contains('is-clipped')) el.classList.add('is-clipped');
    } else if (el.classList.contains('is-clipped')) {
      el.classList.remove('is-clipped');
    }
  }

  var CLIP_SELECTOR = '.tool-output, .tool-input-command';
  // Blocks the observer has most recently called intersecting. A resize
  // re-wraps exactly these (they are the ones whose measurement can change
  // while the reader is looking at it), so the panel does not re-measure a
  // whole conversation to answer a question about the visible screen.
  var _clippedInView = new Set();
  // Everything ever handed to the observer. An observer holds its targets
  // until it is told to let go, so the rows of a transcript that has been
  // replaced have to be named back one by one — otherwise every conversation
  // this view ever opened stays in the intersection calculation.
  var _observedClips = new Set();
  // Environments without IntersectionObserver (the test harness) fall back to
  // measuring on append, which is what the panel did before.
  var _clipObserver = null;
  if (typeof IntersectionObserver === 'function') {
    _clipObserver = new IntersectionObserver(function(entries) {
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        var el = entry.target;
        if (entry.isIntersecting) {
          _clippedInView.add(el);
          measureClippedBlock(el);
        } else {
          _clippedInView.delete(el);
        }
      }
    }, { root: messagesEl, rootMargin: '200px 0px' });
  }

  /** Hand the blocks a new row drew to the observer (or measure them now when
   *  there is no observer to wait for). */
  function watchClippedBlocks(root) {
    var scope = root || messagesEl;
    if (!scope || !scope.querySelectorAll) return;
    if (!_clipObserver) {
      markClippedBlocks(scope);
      return;
    }
    var blocks = scope.querySelectorAll(CLIP_SELECTOR);
    for (var i = 0; i < blocks.length; i++) {
      _observedClips.add(blocks[i]);
      _clipObserver.observe(blocks[i]);
    }
  }

  /** Re-measure only what is on screen: a resize invalidates those answers and
   *  leaves the rest as the observer will settle them when they scroll in. */
  function remeasureVisibleClippedBlocks() {
    _clippedInView.forEach(function(el) { measureClippedBlock(el); });
  }

  /** Forget the rows of a transcript that was just replaced, so a rebuild does
   *  not keep measuring elements that are no longer in the document. */
  function resetClipState() {
    if (_clipObserver) {
      _observedClips.forEach(function(el) { _clipObserver.unobserve(el); });
    }
    _observedClips.clear();
    _clippedInView.clear();
  }

  // A resize re-wraps the text, so the answer markClippedBlocks measured can
  // stop being true (the panel is resizable). Re-measure instead of leaving a
  // veil that is no longer earned, or missing one that is.
  var _clipMeasureTimer = null;
  window.addEventListener('resize', function() {
    if (_clipMeasureTimer) clearTimeout(_clipMeasureTimer);
    _clipMeasureTimer = setTimeout(function() {
      _clipMeasureTimer = null;
      remeasureVisibleClippedBlocks();
      // The rows moved, so which prompt is above the top edge may have
      // changed with them.
      scheduleTurnContextUpdate();
      // They moved the rail's dots too — and a resize is also the first
      // moment a transcript that was hidden behind a collapsed panel has a
      // layout at all, so the rail may still be missing entirely.
      scheduleNavUpdate();
      // The edge the rail is revealed from is the panel's right edge, and it
      // has just moved. (Dots themselves are percentages of the rail and need
      // no re-placing.)
      _navEdgeRight = null;
      // Its three entries name places in a transcript that has just been
      // re-measured. It is placed in viewport coordinates, so it would sit over
      // the wrong row if it stayed.
      closeTranscriptMenu();
    }, 150);
  });

  // Only one block scrolls at a time and the chat keeps the wheel until the
  // user picks one. Picking means clicking it or focusing it with the keyboard
  // — a clipped block is focusable (tabindex in the markup) so both ways in.
  function setActiveScrollable(target) {
    var scrollables = messagesEl.querySelectorAll('.tool-output.scrollable, .tool-input-command.scrollable');
    for (var si = 0; si < scrollables.length; si++) {
      if (scrollables[si] !== target) scrollables[si].classList.remove('scrollable');
    }
    if (target) target.classList.add('scrollable');
  }

  // ── Focus on press, so a selection survives the host's copy ──
  // VS Code's webview shell replays a host copy into the frame, and before it
  // does, it restores the document's *last focused* element whenever the
  // frame's activeElement has fallen back to the body. In this panel that
  // element is the composer, so copying an answer moved the caret into the
  // input box and collapsed the selection the copy was meant to take: ⌘C
  // produced nothing at all (VS Code 1.143.0, microsoft/vscode f5f64f08ab).
  //
  // A press inside the transcript therefore has to leave the transcript
  // focused. Anything that takes focus on its own — a button, a link, a tool
  // block's tabindex — is left to do so; that is also what keeps those blocks
  // keyboard-scrollable.
  var OWNS_FOCUS_TAGS = { A: 1, BUTTON: 1, INPUT: 1, SELECT: 1, SUMMARY: 1, TEXTAREA: 1 };

  function ownsFocus(el) {
    if (!el || typeof el.getAttribute !== 'function') return false;
    var tag = String(el.tagName || '').toUpperCase();
    if (OWNS_FOCUS_TAGS[tag]) return tag !== 'A' || el.getAttribute('href') !== null;
    if (el.getAttribute('tabindex') !== null) return true;
    if (el.getAttribute('contenteditable') === 'true') return true;
    return false;
  }

  function claimTranscriptFocus(e) {
    var node = e && e.target;
    // Walk to the container: the press may land on text several boxes deep,
    // and only the nearest owning element decides.
    while (node && node !== messagesEl) {
      if (ownsFocus(node)) return;
      node = node.parentElement;
    }
    // preventScroll matters: taking focus must not move the conversation the
    // reader is in the middle of selecting.
    if (document.activeElement !== messagesEl && messagesEl.focus) {
      messagesEl.focus({ preventScroll: true });
    }
  }

  // Capture phase: a handler deeper in the tree may stop propagation, and the
  // press still has to leave the transcript focused.
  messagesEl.addEventListener('mousedown', claimTranscriptFocus, true);

  // ── Event delegation for message area clicks ──
  messagesEl.addEventListener('click', function(e) {
    var target = e.target;

    if (target.classList.contains('fc-view-diff')) {
      var filePath = target.getAttribute('data-file-path');
      var diffKey = target.getAttribute('data-diff-key');
      var changeIdx = target.getAttribute('data-change-index');
      if (filePath) {
        vscode.postMessage({ type: 'openDiff', filePath: filePath, diff: (diffKey ? _diffStore.get(diffKey) : undefined) || undefined, changeIndex: changeIdx !== null && changeIdx !== '' ? parseInt(changeIdx) : undefined });
      }
      return;
    }

    if (target.classList.contains('fc-open-file')) {
      var filePath = target.getAttribute('data-file-path');
      if (filePath) {
        vscode.postMessage({ type: 'openFile', filePath: filePath });
      }
      return;
    }

    if (target.classList.contains('fc-revert')) {
      if (target.getAttribute('aria-disabled') === 'true' || target.getAttribute('data-disabled') === 'true') {
        return;
      }
      var filePath = target.getAttribute('data-file-path');
      var changeType = target.getAttribute('data-change-type') || 'modified';
      var diffKey = target.getAttribute('data-diff-key');
      // The card names the change it is showing: one file can be changed more
      // than once, and reverting one of them must not touch the others.
      var callId = target.getAttribute('data-call-id') || undefined;
      if (filePath) {
        vscode.postMessage({ type: 'revertFileChange', filePath: filePath, changeType: changeType, diff: (diffKey ? _diffStore.get(diffKey) : undefined) || undefined, callId: callId });
      }
      return;
    }

    // Branch the conversation at this turn: a live thread's bubble carries
    // the turn id the engine resolves, so the click never guesses a position.
    if (target.classList.contains('turn-fork-btn')) {
      if (target.getAttribute('aria-disabled') === 'true') return;
      var forkTurnId = target.getAttribute('data-turn-id');
      if (forkTurnId) {
        // Acknowledge where the click happened, before the host's own status
        // line arrives: this row is the thing that will look broken if the
        // next few seconds pass in silence.
        markTurnForkPending(target);
        vscode.postMessage({ type: 'forkFromTurn', turnId: forkTurnId });
      }
      return;
    }

    if (target.classList.contains('thinking-toggle')) {
      toggleThinking(target);
    }

    if (target.classList.contains('plan-approve-btn')) {
      if (!target.disabled) {
        target.disabled = true;
        // The plan is rarely executed verbatim, so whatever the user already
        // typed in the composer travels with the approval: it becomes the
        // instruction for the Act turn instead of a second send. Read and
        // clear here so the text cannot also be sent again as its own turn.
        var planPrompt = inputEl ? inputEl.value.trim() : '';
        if (inputEl) {
          inputEl.value = '';
          // Clearing the field by hand skips the input listener that owns the
          // slash menu, so a menu a slash draft had opened would stay open with
          // stale entries and swallow the next Enter. Fire it ourselves.
          inputEl.dispatchEvent(new Event('input'));
        }
        vscode.postMessage({ type: 'approvePlan', text: planPrompt });
      }
      return;
    }

    if (target.classList.contains('btn-allow') || target.classList.contains('btn-deny')) {
      var approvalId = target.getAttribute('data-approval-id');
      var decision = target.getAttribute('data-decision');
      if (approvalId && decision) {
        decideApproval(approvalId, decision, target);
      }
    }

    if (target.classList.contains('btn-user-input-option')) {
      var inputId = target.getAttribute('data-input-id');
      var questionId = target.getAttribute('data-question-id');
      var optionIdx = target.getAttribute('data-option-idx');
      var optionLabel = target.getAttribute('data-option-label');
      if (inputId && questionId && optionIdx !== null && optionLabel) {
        var groupEl = target.closest ? target.closest('.user-input-question') : null;
        var barEl = target.closest ? target.closest('.user-input-bar') : null;
        // A multi-select question ticks here and is sent by its confirm
        // button; a single-select one is answered by this click.
        if (groupEl && groupEl.getAttribute('data-multi') === '1') {
          toggleUserInputOption(groupEl, target);
          return;
        }
        // Already the chosen option: say it once. A second identical answer
        // for the same question would otherwise travel to the runtime as a
        // duplicate reply.
        var alreadyChosen = target.classList.contains('is-selected');
        if (groupEl) markUserInputSelection(groupEl, target, barEl);
        if (!alreadyChosen) {
          vscode.postMessage({
            type: 'userInputSelect',
            inputId: inputId,
            questionId: questionId,
            optionIdx: parseInt(optionIdx),
            optionLabel: optionLabel,
          });
        }
      }
      return;
    }

    if (target.classList.contains('btn-user-input-confirm')) {
      confirmUserInputGroup(
        target,
        target.closest ? target.closest('.user-input-question') : null,
        target.closest ? target.closest('.user-input-bar') : null,
      );
      return;
    }

    if (target.classList.contains('btn-user-input-cancel')) {
      var inputId = target.getAttribute('data-input-id');
      if (inputId) {
        vscode.postMessage({ type: 'userInputCancel', inputId: inputId });
      }
    }

    // Scrollable tool/command output windows: don't let the wheel steal focus
    // from the chat while browsing history. They stay clipped (overflow hidden)
    // until the user picks one, at which point it becomes the single active
    // scrollable window; picking another (or empty space) moves it.
    setActiveScrollable(target.closest ? target.closest('.tool-output, .tool-input-command') : null);
  });

  // Tabbing into a clipped block makes it the active scrollable window too, so
  // a keyboard user can read a 200px window's worth of output without a mouse.
  messagesEl.addEventListener('focusin', function(e) {
    var el = e.target;
    if (!el || !el.classList || typeof el.classList.contains !== 'function') return;
    if (el.classList.contains('tool-output') || el.classList.contains('tool-input-command')) {
      setActiveScrollable(el);
    }
  });

  var approvalFloatEl = document.getElementById('approval-float');
  if (approvalFloatEl) {
    approvalFloatEl.addEventListener('click', function(e) {
      var target = e.target;
      if (target.classList.contains('btn-allow') || target.classList.contains('btn-deny')) {
        var approvalId = target.getAttribute('data-approval-id');
        var decision = target.getAttribute('data-decision');
        if (approvalId && decision) decideApproval(approvalId, decision, target);
      }
    });
  }

  // ── Message Navigation ──
  var navRail = document.getElementById('message-nav');
  var navDots = [];
  var activeDotIndex = -1;
  /** Frames spent waiting for the transcript to have a scroll height. Bounded
   *  (see updateNavDots): a panel that is never laid out must not leave a
   *  frame loop spinning behind it. */
  var _navBuildWaits = 0;
  var NAV_BUILD_WAIT_LIMIT = 60;
  /** How far into the rail's own track the first and last dots stop, in
   *  percent. The reading is mapped into what is left, so no dot is ever
   *  pushed off the strip and none are stacked on the ends. */
  var NAV_TRACK_INSET = 1.5;
  /** The dot's drawn size on a rail with room to spare, and the smallest it is
   *  ever drawn. */
  var NAV_DOT_MAX_PX = 6;
  var NAV_DOT_MIN_PX = 1;  /** How much of the gap between two dots one dot's *mark* may take. Below 1 so
   *  a crowded rail keeps daylight between the marks instead of drawing one
   *  continuous bar. */
  var NAV_DOT_GAP_SHARE = 0.75;
  /** The tallest a dot's hit box gets. The box is as tall as the room the dot
   *  has (so the boxes tile the strip exactly — no gaps, no overlap, and every
   *  pixel of the rail picks the nearest dot), capped so a rail of a dozen
   *  turns does not hand each dot a hit box a third of the screen tall. */
  var NAV_HIT_MAX_PX = 18;
  /** Which user messages the dots were built for. Their places are frozen at
   *  that moment (see placeNavDots), so a rebuild is only owed when this
   *  changes — an answer arriving changes no dot's place, and rebuilding the
   *  rail for every streaming delta is what made it twitch. */
  var _navSignature = null;

  /** The breathing gap the rail keeps from whatever scrollbar the host is
   *  drawing, and how wide an overlay thumb paints when nothing is reserved.
   *  The inset itself is measured, not assumed — see applyNavRailInset. */
  var NAV_RAIL_GAP_PX = 2;
  var NAV_OVERLAY_THUMB_PX = 11;

  // Opening a compaction note (a <details>) changes how tall its row is, and
  // every dot below it moves with it. The toggle event does not bubble, hence the
  // capture listener; the thinking-block toggle asks for the same refresh
  // directly (see toggleThinking).
  messagesEl.addEventListener('toggle', function() { scheduleNavUpdate(); }, true);

  /** Get the plain-text preview of a user message (first ~80 chars). */
  function getUserMsgPreview(el) {
    var body = el.querySelector('.message-body');
    if (!body) return '';
    var text = (body.textContent || '').trim().replace(/\\s+/g, ' ');
    return text.length > 80 ? text.slice(0, 77) + '...' : text;
  }

  /** What a dot's tooltip says: which turn the message opens, then its words.
   *
   *  The number is the provider's own (data-turn-index, the Changes panel's
   *  group index), so the rail and the panel name a turn the same way and a
   *  reader can carry one over to the other. A transcript that carries none —
   *  an older payload, a message the provider could not place — shows the
   *  words alone rather than a number invented here, which would be a
   *  different count wearing the same label. */
  function navDotTooltip(el) {
    var preview = getUserMsgPreview(el);
    var turnIndex = parseInt(el.getAttribute('data-turn-index') || '', 10);
    if (isNaN(turnIndex) || turnIndex <= 0) return preview;
    var label = __i18n.changeTurnLabel.replace('{n}', String(turnIndex));
    // A bubble can carry no words at all (an attachment-only send), and a
    // separator with nothing after it reads as a tooltip that lost its text.
    return preview ? label + ' \\u00B7 ' + preview : label;
  }

  /** Empty the rail and forget which dot was active.
   *
   *  The dots are a mirror of the transcript, not state of their own, so a
   *  transcript replaced wholesale — a new session, a switch to a thread with
   *  no turns — has to take them with it. A dot left behind points at a
   *  message that is no longer on screen; the rail's own CSS only hides an
   *  empty one, it cannot notice that the messages under it are gone. */
  function clearNavDots() {
    if (!navRail) return;
    while (navRail.firstChild) navRail.removeChild(navRail.firstChild);
    navDots = [];
    activeDotIndex = -1;
    // A replacement transcript is a fresh start for the wait below too.
    _navBuildWaits = 0;
    _navSignature = null;
  }

  /** Light the dot of the turn the reader is inside, and only that one. */
  function setActiveDot(idx) {
    if (idx === activeDotIndex) return;
    if (activeDotIndex >= 0 && navDots[activeDotIndex]) {
      navDots[activeDotIndex].el.classList.remove('active');
    }
    if (idx >= 0 && navDots[idx]) {
      navDots[idx].el.classList.add('active');
    }
    activeDotIndex = idx;
  }

  /** Pin the rail just outside the scrollbar the host actually draws.
   *
   *  The scrollbar's geometry is the host's, not ours: a classic native bar
   *  reserves a strip on the right (measured live — ~15px), a macOS overlay
   *  bar reserves nothing and paints its thumb over the content while
   *  scrolling (~11px wide). The sheet's 'right' is the overlay-mode default;
   *  when a strip is reserved this overwrites it so the rail hugs the strip.
   *  Either way the dot hit boxes — pointer-events on while the rail shows —
   *  stay out of the live scrollbar, so a scrollbar drag never lands on a
   *  dot. Runs when the dots are placed (a rebuild is also when the strip can
   *  have changed: a zoom or a resize re-laid the panel) and writes only on
   *  change, like setRailVar. */
  function applyNavRailInset() {
    if (!navRail) return;
    var reserved = messagesEl.offsetWidth - messagesEl.clientWidth;
    if (!(reserved > 0)) return;
    var inset = reserved + NAV_RAIL_GAP_PX;
    if (navRail.style.right !== inset + 'px') {
      navRail.style.right = inset + 'px';
    }
  }

  /** Give every dot its place, once, from a single reading of the transcript.
   *
   *  This used to run again on every scroll, and that was the whole of the
   *  "dots jumping" complaint. A dot's place was a fraction of
   *  messagesEl.scrollHeight, and the transcript lays its rows out lazily
   *  (content-visibility: auto — see estimateMessageHeight): the height that
   *  divisor reports is the sum of the estimates for the rows nobody has
   *  painted yet, and it grows as the reader reveals them. So the denominator
   *  itself moved while the reader did nothing — measured in a browser, a
   *  thirty-turn transcript went from 10115px to 12724px (+26%) just by
   *  scrolling to the end, which walked the third dot from 6.6% to 5.2% and
   *  squeezed its spacing from 3.1% to 2.4%. And one click was worse than any
   *  scroll: jumping revealed a screenful of never-painted rows at once, the
   *  height rose 18% in a frame, and 29 of 30 dots changed position — the rail
   *  visibly rearranged itself under the pointer that had just clicked it.
   *
   *  So the reading is taken once, when the dots are built, and the dots keep
   *  it. The rail is its own control (its own strip beside the transcript, see
   *  #message-nav) and does not claim to line up with the scrollbar's track,
   *  which is the only way a fixed reading can be honest: the scale is "where
   *  this turn sits in the conversation as the rail was drawn", and it stays
   *  that until the rail is rebuilt — on a new turn, a switched conversation,
   *  a removed row.
   *
   *  The reading is mapped into the rail's own [inset, 100 - inset] track
   *  rather than being clamped to it: the clamp this replaces stacked the
   *  first and last dots on top of each other (a 100-turn rail held three of
   *  them at 2% and 98%), and a pile of dots is not a scale.
   *
   *  One pass over the layout, writing nothing until every row has been read:
   *  interleaving reads and writes would force a layout per dot. */
  function placeNavDots() {
    var total = messagesEl.scrollHeight;
    if (!total || navDots.length === 0) return false;
    var centres = [];
    for (var i = 0; i < navDots.length; i++) {
      var msg = navDots[i].msg;
      centres.push(msg.offsetTop + msg.offsetHeight / 2);
    }
    var span = 100 - 2 * NAV_TRACK_INSET;
    for (var j = 0; j < navDots.length; j++) {
      var raw = (centres[j] / total) * 100;
      var pct = NAV_TRACK_INSET + (raw / 100) * span;
      pct = Math.round(Math.min(100 - NAV_TRACK_INSET, Math.max(NAV_TRACK_INSET, pct)) * 10) / 10;
      navDots[j].el.style.top = pct + '%';
    }
    sizeNavDots(span);
    applyNavRailInset();
    return true;
  }

  /** How big a dot's mark and its hit box are on a rail holding this many.
   *
   *  Six pixels is a comfortable mark on a rail with a dozen turns and a smear
   *  of ink on one with a hundred and twenty: measured on a 557px rail, 120
   *  turns sit 4.5px apart, so full-size marks touch and the rail stops reading
   *  as separate turns. The mark shrinks to the gap it is given — a dense rail
   *  reads as a fine scale, which is what it is — and the mark is never wider
   *  than that gap, because two turns sharing a mark means neither can be
   *  picked. (At 200 turns on this rail the mark is 2px.)
   *
   *  The hit box is a separate number and goes the other way: it is the whole
   *  slot, so the boxes tile the rail without gaps or overlaps and a click
   *  anywhere on it picks the nearest turn. Shrinking the mark without this
   *  would have left a 200-turn rail with 2px targets. */
  function sizeNavDots(span) {
    var height = navRail.offsetHeight || 0;
    var size = NAV_DOT_MAX_PX;
    var hit = NAV_HIT_MAX_PX;
    if (height > 0 && navDots.length > 1) {
      var gapPx = (span / 100) * height / (navDots.length - 1);
      size = Math.max(NAV_DOT_MIN_PX, Math.min(NAV_DOT_MAX_PX, gapPx * NAV_DOT_GAP_SHARE));
      hit = Math.min(NAV_HIT_MAX_PX, Math.max(gapPx, 1));
    }
    setRailVar('--nav-dot-size', Math.round(size * 10) / 10 + 'px');
    setRailVar('--nav-dot-hit', Math.round(hit * 10) / 10 + 'px');
  }

  /** Write one of the rail's own measurements, and only when it changed: this
   *  runs while the rail is being built, and a write per scrolled frame would
   *  cost a style recalc for a value that is usually the same. */
  function setRailVar(name, value) {
    if (navRail.style.getPropertyValue(name) !== value) {
      navRail.style.setProperty(name, value);
    }
  }

  /** Light the dot of the turn the reader is inside, and only that one.
   *
   *  "Inside" is the question the Ctrl+Up/Down jumps ask — the last prompt at
   *  or above the top edge — so the lit dot is the one a keyboard step would
   *  jump back to. (The pinned prompt bar asks it of turns rather than bubbles:
   *  a steer is a second bubble in the same turn, and the bar names that turn.)
   *  The rail used to ask something else entirely — nearest the viewport centre
   *  — which in the middle of a long answer lights the *next* turn's dot while
   *  the bar still names this one.
   *
   *  This is the only thing that runs while the reader scrolls: the dots' places
   *  were settled when they were built, so a scroll moves the mark and nothing
   *  else. Reading three hundred offsetTops on every scroll only to conclude
   *  they had not changed was the other half of the cost. */
  function syncNavRail() {
    if (!navRail || navDots.length === 0) return;
    // The reading edge, not the container's top edge: the bar floats over the
    // top and a jump lands a row below it (see readingMarginPx).
    var edge = messagesEl.scrollTop + readingMarginPx();
    var activeIdx = 0;
    for (var j = 0; j < navDots.length; j++) {
      var msg = navDots[j].msg;
      // A row can be gone (undo, retry) while its dot is still here; a
      // detached row measures at the origin, which would read as "above the
      // top edge" and hand the mark to a turn that is no longer on screen.
      if (!msg || msg.isConnected === false) continue;
      // 1px of slack: a landed row sits exactly on the edge, and rounding in a
      // scrolled layout can leave it a fraction above.
      if (msg.offsetTop <= edge + 1) activeIdx = j;
      else break;
    }
    setActiveDot(activeIdx);
  }

  /** Rebuild the navigation dots to match current user messages. */
  function updateNavDots() {
    if (!navRail) return;

    var userMsgs = messagesEl.querySelectorAll('.message.user');
    if (userMsgs.length === 0) {
      // No user messages: clear dots (rail hidden via :empty CSS)
      clearNavDots();
      return;
    }

    if (!messagesEl.scrollHeight) {
      // Layout not ready yet (the panel is still being shown). Retry on a
      // frame — a bounded number of them, because a transcript that never
      // gets laid out would otherwise keep this loop spinning; the next
      // scroll or resize asks again.
      if (_navBuildWaits++ < NAV_BUILD_WAIT_LIMIT) requestAnimationFrame(updateNavDots);
      return;
    }
    _navBuildWaits = 0;

    // The same turns as the dots were built for: their places were settled
    // then, and re-reading the layout here is exactly what used to move them.
    // An answer arriving — every streaming delta adds one — changes no dot's
    // place, so a rebuild is not owed, and only the mark is refreshed.
    var signature = navSignatureOf(userMsgs);
    if (signature === _navSignature && navDots.length === userMsgs.length) {
      syncNavRail();
      return;
    }

    // Clear existing dots
    clearNavDots();

    for (var i = 0; i < userMsgs.length; i++) {
      var msg = userMsgs[i];
      var dot = document.createElement('div');
      dot.className = 'msg-nav-dot';
      // Placed by placeNavDots below, and never moved again until the rail is
      // rebuilt — see the note there for why a live reading cannot hold still.
      dot.style.top = '0%';
      dot.setAttribute('data-msg-id', msg.id);
      dot.setAttribute('data-preview', navDotTooltip(msg));
      dot.setAttribute('data-index', String(i));

      dot.addEventListener('click', function(e) {
        e.stopPropagation();
        var targetId = this.getAttribute('data-msg-id');
        if (targetId) scrollToMessage(document.getElementById(targetId));
      });

      navRail.appendChild(dot);
      navDots.push({ el: dot, msg: msg });
    }

    _navSignature = signature;
    placeNavDots();
    syncNavRail();
  }

  /** Which turns the dots were built for: their ids, in order.
   *
   *  A row's identity is what a dot points at, so this is the whole of what a
   *  rebuild depends on. A new bubble — a steer, a retried turn, a whole
   *  conversation loaded — changes it; an answer being written does not. */
  function navSignatureOf(rows) {
    var parts = [];
    for (var i = 0; i < rows.length; i++) parts.push(rows[i].id);
    return parts.join('|');
  }

  /** Where a row's top should land, in the transcript's own coordinates.
   *
   *  The reading margin (see readingMarginPx) — the 20px slack plus the pinned
   *  prompt bar when it covers that corner — so a jump never lands a row
   *  underneath it, and so the dot it lights is the one that was asked for. */
  function scrollTargetFor(el) {
    var gap = readingMarginPx();
    return Math.max(
      0,
      el.getBoundingClientRect().top - messagesEl.getBoundingClientRect().top + messagesEl.scrollTop - gap
    );
  }

  /** The jump in flight, so a newer one can take over from it. */
  var _jumpTarget = null;

  /** Let go of the jump in flight.
   *
   *  A wheel or a touch gesture is the reader taking over: the settle loop is
   *  still waiting for the transcript to stop moving, and once their gesture
   *  ends it would "correct" them back to the row they deliberately left. A
   *  newer jump replaces the target by itself, so only the reader's own
   *  scrolling needs this. */
  function abandonJump() {
    _jumpTarget = null;
  }

  messagesEl.addEventListener('wheel', abandonJump, { passive: true });
  messagesEl.addEventListener('touchstart', abandonJump, { passive: true });

  // ── Showing the rail ──
  //
  // The rail is an overlay over the conversation, and an overlay that is always
  // on is something the reader has to read around. It appears as the pointer
  // comes near the right edge — the side the transcript's scrollbar is on — and
  // goes again once the pointer has left that edge for a moment. Deliberately
  // pointer-only: nothing here changes what is on screen unless the reader is
  // reaching for it.
  //
  // The listener sits on the wrapper, not on the transcript, because a dot is
  // the wrapper's other child: moving onto a dot leaves #messages, and a hide
  // armed there would take the dots away from under the cursor that was aiming
  // at one. And the edge is measured from the wrapper, whose right edge is the
  // scrollbar's — the transcript's own box ends inside it.
  var navHostEl = document.getElementById('messages-wrapper');
  /** How close to the right edge counts as reaching for the rail: the 15px
   *  scrollbar, the 12px rail 22px in, and room to aim. */
  var NAV_REVEAL_EDGE_PX = 64;
  /** How long the rail stays after the pointer has left the edge. Long enough
   *  for a diagonal move onto a dot, short enough that it is gone by the time
   *  the reader is reading again. */
  var NAV_HIDE_DELAY_MS = 260;
  var _navHideTimer = null;
  /** The right edge, cached: this is asked on every pointer move, and the edge
   *  only changes when the panel is resized (which drops the cache). */
  var _navEdgeRight = null;

  function navEdgeRight() {
    if (_navEdgeRight === null) {
      var host = navHostEl || messagesEl;
      var rect = host.getBoundingClientRect();
      _navEdgeRight = (typeof rect.right === 'number' && !isNaN(rect.right))
        ? rect.right
        : (rect.left || 0) + (host.clientWidth || host.offsetWidth || 0);
    }
    return _navEdgeRight;
  }

  function showNavRail() {
    if (!navRail) return;
    if (_navHideTimer) { clearTimeout(_navHideTimer); _navHideTimer = null; }
    if (!navRail.classList.contains('is-visible')) navRail.classList.add('is-visible');
  }

  function hideNavRail() {
    if (!navRail || _navHideTimer || !navRail.classList.contains('is-visible')) return;
    _navHideTimer = setTimeout(function() {
      _navHideTimer = null;
      navRail.classList.remove('is-visible');
    }, NAV_HIDE_DELAY_MS);
  }

  if (navHostEl) {
    navHostEl.addEventListener('pointermove', function(e) {
      if (!e || typeof e.clientX !== 'number') return;
      if (e.clientX >= navEdgeRight() - NAV_REVEAL_EDGE_PX) showNavRail();
      else hideNavRail();
    });
    navHostEl.addEventListener('pointerleave', hideNavRail);
  }

  // ── The transcript's right-click menu ──
  //
  // Three scrolling commands, where the pointer already is. What right-clicking
  // the transcript used to offer was the webview's default menu — Cut/Copy/
  // Paste over a panel that holds no editable field, so half of it could not do
  // anything. These three can.
  //
  // The menu is built on demand rather than kept in the template: it exists
  // only between the right-click and the next thing the reader does, so there is
  // nothing to keep in sync with the transcript behind it.
  var _tmenuEl = null;
  /** Where the right-click pointed, captured when the menu opens — the entries
   *  are acted on later, and the pointer will have moved. frac is set for a
   *  point on the scrollbar's track (a place in the whole conversation) and
   *  null for a point on the words (a content offset). */
  var _tmenuTarget = { y: 0, frac: null };

  function closeTranscriptMenu() {
    if (!_tmenuEl) return;
    if (_tmenuEl.parentNode) _tmenuEl.parentNode.removeChild(_tmenuEl);
    _tmenuEl = null;
  }

  /** Where a right-click on the transcript names.
   *
   *  Two readings, because the gesture means two things depending on where it
   *  lands. On the scrollbar the reader is pointing at a place on the track, so
   *  the answer is that fraction of the conversation — and it stays a fraction,
   *  so a transcript that settles taller afterwards is still scrolled to the
   *  place the pointer named rather than to a fixed offset that is no longer
   *  that place. On the words themselves the answer is the offset of what is
   *  under the pointer, which is where a jump would put it. */
  function transcriptTargetAt(e) {
    var rect = messagesEl.getBoundingClientRect();
    var max = Math.max(0, messagesEl.scrollHeight - messagesEl.clientHeight);
    var clientWidth = messagesEl.clientWidth || 0;
    // The scrollbar occupies the strip clientWidth leaves out.
    var onScrollbar = rect.width > 0 && clientWidth > 0 &&
      e.clientX >= (rect.left || 0) + clientWidth - 1;
    if (onScrollbar) {
      var height = messagesEl.clientHeight || 1;
      var frac = (e.clientY - rect.top) / height;
      frac = Math.min(1, Math.max(0, frac));
      return { y: Math.round(frac * max), frac: frac };
    }
    return {
      y: Math.round(messagesEl.scrollTop + (e.clientY - rect.top)),
      frac: null,
    };
  }

  /** Put that point at the top of the view.
   *
   *  Applied again for the frames the transcript takes to settle: the rows a
   *  long scroll uncovers are laid out lazily, so the range the point lives in
   *  grows *after* it has been applied, and a single assignment lands short — or,
   *  for a fraction, lands on a place that is no longer the one the pointer
   *  named. Bounded, because a transcript that never settles must not own a
   *  frame loop. */
  function scrollTranscriptTo(target) {
    abandonJump();
    var rounds = 0;
    var lastMax = -1;
    var steady = 0;
    /** Frames of a settled reading before this lets go. One is not enough: the
     *  browser lays the rows a long scroll uncovered out on the frame *after*
     *  the scroll, so a range that looks final on the frame it was measured can
     *  still grow on the next one — which is how a click a quarter down the
     *  track came to rest at 22.9% of the transcript it settled into. */
    var STEADY_FRAMES = 3;
    var MAX_ROUNDS = 60;
    function step() {
      var max = Math.max(0, messagesEl.scrollHeight - messagesEl.clientHeight);
      var y = target.frac === null || target.frac === undefined
        ? target.y
        : target.frac * max;
      var want = Math.max(0, Math.min(max, Math.round(y)));
      var onTarget = true;
      if (Math.abs(want - messagesEl.scrollTop) > 1) {
        // A jumped-to place is the reader's choice, so the stream must not pull
        // them off it (see the note in smartScrollToBottom). Landing at the end
        // hands follow back on its own: the scroll recomputes the flag.
        userScrolledUp = want < max;
        messagesEl.scrollTo({ top: want, behavior: 'auto' });
        onTarget = false;
      }
      if (max === lastMax && onTarget) steady++;
      else steady = 0;
      lastMax = max;
      rounds++;
      if (rounds < MAX_ROUNDS && steady < STEADY_FRAMES) {
        requestAnimationFrame(step);
      } else {
        syncNavRail();
      }
    }
    step();
  }

  /** Show the menu at the pointer, inside the panel.
   *
   *  focusFirst is for a menu opened from the keyboard: it has no pointer to be
   *  near, and nothing else would put the reader inside it, so the first entry
   *  takes focus and Escape/Enter work as a menu should. */
  function openTranscriptMenu(x, y, target, focusFirst) {
    closeTranscriptMenu();
    _tmenuTarget = target;

    var menu = document.createElement('div');
    menu.id = 'transcript-menu';
    menu.setAttribute('role', 'menu');

    var entries = [
      { action: 'here', label: __i18n.transcriptScrollHere },
      { action: 'top', label: __i18n.transcriptScrollTop },
      { action: 'bottom', label: __i18n.transcriptScrollBottom },
    ];
    for (var i = 0; i < entries.length; i++) {
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'transcript-menu-item';
      item.setAttribute('role', 'menuitem');
      item.setAttribute('data-action', entries[i].action);
      item.textContent = entries[i].label;
      menu.appendChild(item);
    }

    menu.addEventListener('click', function(ev) {
      var item = ev && ev.target;
      var action = item && item.getAttribute ? item.getAttribute('data-action') : null;
      if (!action) return;
      ev.stopPropagation();
      closeTranscriptMenu();
      if (action === 'top') scrollTranscriptTo({ y: 0, frac: null });
      else if (action === 'bottom') scrollToBottomForced();
      else scrollTranscriptTo(_tmenuTarget);
    });

    // Placed after it is in the document, so its own size is known: a menu
    // opened near the bottom edge would otherwise hang out of the panel.
    var host = navHostEl || messagesEl;
    var hostRect = host.getBoundingClientRect();
    document.body.appendChild(menu);
    var menuRect = menu.getBoundingClientRect();
    var left = x;
    var top = y;
    if (menuRect.width && left + menuRect.width > hostRect.right - 4) {
      left = Math.max(hostRect.left + 4, x - menuRect.width);
    }
    if (menuRect.height && top + menuRect.height > hostRect.bottom - 4) {
      top = Math.max(hostRect.top + 4, y - menuRect.height);
    }
    menu.style.left = Math.round(left) + 'px';
    menu.style.top = Math.round(top) + 'px';
    _tmenuEl = menu;
    if (focusFirst && menu.firstChild && menu.firstChild.focus) menu.firstChild.focus();
  }

  messagesEl.addEventListener('contextmenu', function(e) {
    if (!e) return;
    closeTranscriptMenu();
    if (!messagesEl.scrollHeight) return;
    // Text the reader has selected is what the default menu is genuinely for —
    // Copy is the only way to take it — so a right-click on a selection is left
    // to the host. Everywhere else the default menu's Cut/Paste cannot do
    // anything in a transcript that holds no editable field.
    var sel = window.getSelection ? window.getSelection() : null;
    if (sel && String(sel) && String(sel).trim()) return;
    e.preventDefault();
    if (typeof e.clientX !== 'number' || typeof e.clientY !== 'number') return;

    // A menu opened from the keyboard — Shift+F10, or the context-menu key —
    // carries no pointer position: both coordinates are 0, which cannot be a
    // press inside the transcript. Anchored there the menu opened in the
    // window's corner, outside the panel, and "Scroll here" read the 0 as the
    // top of the conversation. Anchor it to the visible top-left instead, and
    // let "here" mean "where I already am".
    var keyboard = !e.clientX && !e.clientY;
    var rect = messagesEl.getBoundingClientRect();
    var x = keyboard ? (rect.left || 0) + 12 : e.clientX;
    var y = keyboard ? rect.top + readingMarginPx() : e.clientY;
    var target = keyboard
      ? { y: Math.round(messagesEl.scrollTop), frac: null }
      : transcriptTargetAt(e);
    openTranscriptMenu(x, y, target, keyboard);
  });

  // Anything the reader does next puts it away: a press elsewhere, the escape
  // key, a scroll, or the panel changing size under it.
  document.addEventListener('mousedown', function(e) {
    if (!_tmenuEl) return;
    if (e && e.target && _tmenuEl.contains && _tmenuEl.contains(e.target)) return;
    closeTranscriptMenu();
  }, true);
  document.addEventListener('keydown', function(e) {
    if (!_tmenuEl) return;
    if (e && (e.key === 'Escape' || e.key === 'Esc')) {
      closeTranscriptMenu();
      if (e.preventDefault) e.preventDefault();
    }
  }, true);

  /** Flash highlight and scroll a message into view. */
  function scrollToMessage(el) {
    if (!el) return;

    var target = scrollTargetFor(el);
    var distance = Math.abs(target - messagesEl.scrollTop);
    // A far row has never been laid out, and every row a long scroll passes is
    // measured as it is painted — so a smooth scroll set in motion now aims at
    // an offset the transcript no longer has by the time it stops, and comes
    // to rest short of (or past) the row it meant to show. Far jumps land at
    // once and are then corrected; short ones are between rows that are
    // already painted, so those can still animate.
    var far = messagesEl.clientHeight > 0 && distance > messagesEl.clientHeight * 1.5;
    messagesEl.scrollTo({ top: target, behavior: far ? 'auto' : 'smooth' });
    settleJump(el, far);

    // Flash highlight
    el.classList.remove('jump-flash');
    void el.offsetWidth; // force reflow
    el.classList.add('jump-flash');
    setTimeout(function() { el.classList.remove('jump-flash'); }, 850);
  }

  /** Re-aim a jump until the transcript stops moving under it.
   *
   *  Scrolling to a row changes which rows are painted, and a painted row
   *  trades its estimated height for the real one — moving everything below
   *  it, the row just scrolled to included. So landing is not a one-shot: this
   *  re-aims whenever the row has drifted, and only lets go once the reading
   *  has been the same twice running. Bounded, because a transcript whose
   *  estimates keep changing must not keep a frame loop alive.
   *
   *  "The same twice" is the whole point. A single frame can agree with the
   *  target while the rows the jump uncovered have not been painted yet — the
   *  browser lays them out on the *next* frame, which then moves the row by
   *  however much those estimates were wrong by, and a loop that released on
   *  that first agreeing frame left the row hundreds of pixels off screen.
   *  That is what a dot that "sometimes lands somewhere else" was: the click
   *  was honored, the measurement was simply taken one frame too early. So
   *  both the scroll offset and the row's place in the transcript have to be
   *  unchanged from the previous frame before this stops.
   *
   *  Correcting is only safe once the scroll has stopped: a smooth scroll is
   *  still travelling, and snapping it would cut the animation short and land
   *  somewhere nobody asked for. An instant jump — and every correction made
   *  here, which is instant by construction — has already arrived, so it is
   *  corrected on the next frame.
   *
   *  A long jump can need many corrections: each one is exact for the geometry
   *  it measured, and the next frame reveals more of the transcript, so the
   *  count is "however many screens the browser takes to settle" rather than a
   *  handful. The loop is bounded by frames, which covers that and the
   *  transcript that never settles alike. */
  function settleJump(el, instant) {
    _jumpTarget = el;
    var lastTop = null;
    var lastWant = null;
    var still = 0;
    var rounds = 0;
    /** Re-aims made on the bar's account. Two, not more: the bar's height
     *  decides whether the row has cleared it, and a row straddling that edge
     *  could otherwise be pushed down and measured back up for ever. */
    var barAims = 0;
    /** Whether the scroll in flight has come to rest. A smooth scroll has to
     *  be waited out; anything this loop sets itself is already there. */
    var atRest = !!instant;
    var STILL_FRAMES = 2;
    var MAX_BAR_AIMS = 2;
    var MAX_ROUNDS = 180;

    function finish() {
      _jumpTarget = null;
      syncNavRail();
    }

    function aim() {
      messagesEl.scrollTo({ top: lastWant, behavior: 'auto' });
      still = 0;
      atRest = true;
      // The next reading is a fresh one: the correction moved the view, and
      // what it moved to is what has to be measured again.
      lastTop = null;
      lastWant = null;
      if (rounds > MAX_ROUNDS) { finish(); return; }
      requestAnimationFrame(tick);
    }

    function tick() {
      if (_jumpTarget !== el) return; // a newer jump took over
      // The row can be gone by now: undo or retry removes it while a jump it
      // never knew about is still settling. A detached row measures at the
      // origin, and correcting toward that would send the reader to the top of
      // the conversation.
      var rect = el.getBoundingClientRect();
      if (rect.top === 0 && rect.height === 0) {
        // Nothing left to land on, so there is no jump in flight any more —
        // and leaving the target set would keep smartScrollToBottom out of the
        // way of a turn that is still streaming.
        _jumpTarget = null;
        syncNavRail();
        return;
      }

      rounds++;
      var top = messagesEl.scrollTop;
      var want = scrollTargetFor(el);
      // Two readings of "it has not moved": the view, and the row's place in
      // the transcript. The second is what catches a layout change happening
      // under a view that is standing perfectly still.
      if (top === lastTop) atRest = true;
      var steady = top === lastTop && want === lastWant;
      lastTop = top;
      lastWant = want;

      var drifted = Math.abs(want - top) > 2;
      if (drifted && !atRest) still = 0;
      else if (steady && !drifted) still++;
      else still = 0;

      if (drifted && atRest) {
        aim();
        return;
      }

      if (!drifted && still >= STILL_FRAMES) {
        // The bar floats over the top edge, and it is what the row has to
        // clear. It can have appeared *because* of this jump, and its own
        // update runs on a frame of its own — so it is brought up to date
        // here, before the landing is called final, and the row is re-aimed
        // if it is now sitting under it.
        updateTurnContext();
        var finalWant = scrollTargetFor(el);
        if (barAims < MAX_BAR_AIMS &&
            Math.abs(finalWant - messagesEl.scrollTop) > 2) {
          barAims++;
          lastWant = finalWant;
          aim();
          return;
        }
        finish();
        return;
      }

      if (rounds > MAX_ROUNDS) { finish(); return; }
      requestAnimationFrame(tick);
    }

    requestAnimationFrame(tick);
  }

  /** Jump to the previous or next user message. */
  function jumpToUserMessage(direction) {
    var userMsgs = messagesEl.querySelectorAll('.message.user');
    if (userMsgs.length === 0) return;

    // Find the index of the user message closest to (at or just above)
    // the viewport top. If scrolled past all messages, use the last one.
    var scrollTop = messagesEl.scrollTop;
    // -1 means "above the first prompt", which is a real place to be: a
    // compaction note, a system line, or the transcript's own top padding can
    // sit above it. Defaulting to the last prompt instead made Ctrl+Up jump
    // *forward* to the first one and Ctrl+Down do nothing at all — and it
    // disagreed with the rail, which lights the first dot there.
    var currentIdx = -1;
    // The same reading edge the rail lights its dot from (see readingMarginPx):
    // a landed row sits below the prompt bar, and counting it as "below the top
    // edge" made one keyboard step re-jump to the row already in view.
    var edge = scrollTop + readingMarginPx();
    for (var i = 0; i < userMsgs.length; i++) {
      if (userMsgs[i].offsetTop > edge + 1) break;
      currentIdx = i;
    }

    var targetIdx;
    if (direction === 'prev') {
      targetIdx = currentIdx - 1;
      if (targetIdx < 0) return;
    } else {
      targetIdx = currentIdx + 1;
      if (targetIdx >= userMsgs.length) return;
    }

    scrollToMessage(userMsgs[targetIdx]);
  }

  /** Force a rebuild of navigation dots (called after messages change). */
  var _scheduledNavUpdate = false;
  function scheduleNavUpdate() {
    // Debounce: update after layout settles on the next animation frame
    if (_scheduledNavUpdate) return;
    _scheduledNavUpdate = true;
    requestAnimationFrame(function() {
      updateNavDots();
      // The rows were just laid out (a message was added, or removed), so the
      // prompt above the top edge may be a different one now.
      updateTurnContext();
      _scheduledNavUpdate = false;
    });
  }

  // ── Expose for event handler module ──
  window.__wvMessages = {
    addMessage: addMessage,
    removeMessage: removeMessage,
    renderWelcome: renderWelcome,
    renderLoading: renderLoading,
    clearLoading: clearLoading,
    renderToolCall: renderToolCall,
    applyToolOutcome: applyToolOutcome,
    renderToolInput: renderToolInput,
    renderFileChangeCard: renderFileChangeCard,
    revealFileChangeCard: revealFileChangeCard,
    smartScrollToBottom: smartScrollToBottom,
    scrollToBottom: scrollToBottomForced,
    beginTranscriptBatch: beginTranscriptBatch,
    endTranscriptBatch: endTranscriptBatch,
    isStreaming: function() { return isStreaming; },
    setStreaming: function(v) { isStreaming = v; },
    getStreamingTimeout: function() { return streamingTimeout; },
    setStreamingTimeout: function(v) { streamingTimeout = v; },
    getUserScrolledUp: function() { return userScrolledUp; },
    setUserScrolledUp: function(v) { userScrolledUp = v; },
    updateNavDots: updateNavDots,
    clearNavDots: clearNavDots,
    updateTurnContext: updateTurnContext,
    clearTurnContext: clearTurnContext,
    jumpToUserMessage: jumpToUserMessage,
    scrollToMessage: scrollToMessage,
    createThinkingBlock: createThinkingBlock,
    updateThinkingBlock: updateThinkingBlock,
    markClippedBlocks: markClippedBlocks,
    watchClippedBlocks: watchClippedBlocks,
    resetClipState: resetClipState,
    renderPlanApproveButton: renderPlanApproveButton,
    renderTurnForkAction: renderTurnForkAction,
    clearPendingTurnFork: clearPendingTurnFork,
    renderCompactionSummary: renderCompactionSummary,
    renderTurnMeta: renderTurnMeta,
  };

  renderWelcome();
  })();`;
}

/**
 * Runtime tests for the sidebar module: the thread rail's fetch status, the
 * panel's own open state, and the Activity sections' folds — the layout choices
 * the reader makes and expects to find again.
 *
 * The rail is driven by `GET /v1/threads/summary`, which costs roughly a
 * quarter-second per thread on the runtime, so "still loading" and "you have no
 * threads" used to look identical — an empty rail. These tests drive the real
 * IIFE in a DOM stand-in: an empty rail says it is loading, a failed fetch says
 * so and offers a retry, and a published list replaces both.
 *
 * Executing the whole IIFE is deliberate. A runtime error anywhere in the
 * webview script block stops the entire block (see AGENTS.md), so a passing run
 * here is also the guard that this module still initialises at all.
 */
import { describe, expect, it, vi } from "vitest";
import vm from "node:vm";

// The extension half of this seam is imported below, and it reaches for
// `vscode` on the way in.
vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: vi.fn(() => ({
      get: (_key: string, fallback?: unknown) => fallback,
      update: vi.fn(async () => undefined),
    })),
    workspaceFolders: undefined,
  },
  commands: { executeCommand: vi.fn() },
  window: {},
  env: { language: "en" },
  Uri: {
    file: (fsPath: string) => ({ fsPath }),
    parse: (value: string) => ({ toString: () => value }),
  },
  ConfigurationTarget: { Global: "global" },
}));

import { ACTIVITY_SECTION_KEYS, SKILL_GROUP_KEYS, getSidebarScript } from "./webview-js-sidebar";
import { getUtilitiesScript } from "./webview-js-utilities";
import { makeTr } from "./webview-test-helpers";

class FakeClassList {
  private values = new Set<string>();

  add(name: string): void {
    this.values.add(name);
  }

  remove(name: string): void {
    this.values.delete(name);
  }

  contains(name: string): boolean {
    return this.values.has(name);
  }

  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.values.has(name) : force;
    if (next) this.values.add(name);
    else this.values.delete(name);
    return next;
  }
}

/** `.a.b`, optionally followed by an attribute test, or a comma-separated list
 *  of those; anything else answers nothing. The rail turns out to mix the two
 *  ('.thread-item[data-thread-id="x"]'), so a stand-in that only understood
 *  classes would answer null and silently skip the branch under test. */
function matchesSelector(element: FakeElement, selector?: string): boolean {
  if (!selector) return false;
  const attributes = /\[([^\]="[\]]+)="([^"]*)"\]/g;
  return selector.split(",").some((raw) => {
    const part = raw.trim();
    const wanted: Array<[string, string]> = [];
    for (const match of part.matchAll(attributes)) wanted.push([match[1], match[2]]);
    const classes = part
      .replace(attributes, "")
      .replace(/^\./, "")
      .split(".")
      .filter(Boolean);
    if (classes.length === 0 && wanted.length === 0) return false;
    const elementClasses = element.className.split(/\s+/).filter(Boolean);
    if (!classes.every((name) => elementClasses.includes(name))) return false;
    return wanted.every(([name, value]) => element.getAttribute(name) === value);
  });
}

class FakeElement {
  public className = "";
  public classList = new FakeClassList();
  public textContent = "";
  public title = "";
  public style: Record<string, string> = {};
  public parentElement: FakeElement | null = null;
  public children: FakeElement[] = [];
  public type = "";
  public tagName = "DIV";
  public rows = 0;
  /** The measured height the add-note field grows from. Zero until a real
   *  layout has run, which is what the real thing reports too. */
  public scrollHeight = 0;
  /** What the layout reports for the box. A hidden panel reports 0. */
  public offsetHeight = 0;
  public checked = false;
  /** The Skills panel's filter reads this back; the type needs it declared. */
  public value = "";
  public disabled = false;
  private html = "";
  private listeners = new Map<string, (event: unknown) => void>();
  private attributes = new Map<string, string>();

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  get innerHTML(): string {
    return this.html;
  }

  set innerHTML(value: string) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this.html = value;
  }

  addEventListener(name: string, handler: (event: unknown) => void): void {
    this.listeners.set(name, handler);
  }

  /** The DOM property form the panel mixes with `addEventListener` (a card's
   *  toggle, a heading's fold, the overlays' mouse and key handlers). A real
   *  event runs both, so `dispatch` does too. */
  public onclick: ((event: unknown) => void) | null = null;
  public onmousedown: ((event: unknown) => void) | null = null;
  public onmouseup: ((event: unknown) => void) | null = null;
  public onkeydown: ((event: unknown) => void) | null = null;

  /** The DOM's own convenience click, which the panels use for Enter-key
   *  submits (`btn.click()`). It runs the same handlers a pointer click does. */
  click(): void {
    this.dispatch("click", {});
  }

  dispatch(name: string, event: unknown = {}): void {
    this.listeners.get(name)?.(event);
    const property = (this as any)["on" + name];
    if (typeof property === "function") property(event);
  }

  appendChild(child: FakeElement): void {
    this.detach(child);
    child.parentElement = this;
    this.children.push(child);
  }

  /** Nearest ancestor matching the selector, self included — the Changes panel
   *  folds a turn by finding the group header a click landed inside. */
  closest(selector: string): FakeElement | null {
    if (matchesSelector(this, selector)) return this;
    return this.parentElement ? this.parentElement.closest(selector) : null;
  }

  remove(): void {
    if (this.parentElement) this.parentElement.detach(this);
    this.parentElement = null;
  }

  /** Focus and scrolling are called through rather than asserted here. The real
   *  element answers both, so a stand-in without them turns "the dialog opened"
   *  into a thrown TypeError far from the thing under test. */
  focus(): void {}
  scrollIntoView(): void {}
  setSelectionRange(): void {}

  querySelectorAll(selector?: string): FakeElement[] {
    // Descendant-scoped, like the real thing: the rail's own row removal looks
    // for a row inside the card inside the item, and a stand-in that only
    // matched children would answer null and leave the row standing.
    const found: FakeElement[] = [];
    const walk = (parent: FakeElement): void => {
      for (const child of parent.children) {
        if (matchesSelector(child, selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  querySelector(selector?: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  private detach(child: FakeElement): void {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentElement = null;
  }
}

function createHarness(options?: { storage?: Record<string, string> | null }) {
  const elements = new Map<string, FakeElement>();
  const getEl = (id: string): FakeElement => {
    let element = elements.get(id);
    if (!element) {
      element = new FakeElement();
      elements.set(id, element);
    }
    return element;
  };

  const postMessages: Array<Record<string, unknown>> = [];
  const documentListeners = new Map<string, (event: unknown) => void>();
  // The Activity section picker keeps the reader's choice in the webview's own
  // store, so the stand-in has to be there before the IIFE reads it.
  const storageValues = new Map<string, string>(
    Object.entries(options?.storage ?? {}),
  );
  const storage = {
    getItem: (key: string): string | null => storageValues.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      storageValues.set(key, String(value));
    },
    removeItem: (key: string): void => {
      storageValues.delete(key);
    },
  };
  // The Changes panel's Locate action scrolls the stream itself rather than
  // calling back into the extension, so it reaches the messages module here.
  const revealCalls: Array<Record<string, unknown>> = [];
  // A row click announces the wait before it asks for the conversation, so the
  // transcript says "loading" instead of sitting on the previous one.
  const loadingCalls: string[] = [];
  const windowObj: Record<string, any> = {
    __wvI18n: makeTr(),
    __wvEscapeHtml: (value: unknown) => String(value ?? ""),
    __wvFormatRelativeTime: () => "now",
    __wvVscode: { postMessage: (msg: Record<string, unknown>) => postMessages.push(msg) },
    // The diff store the change rows key their Diff action by, shared with the
    // message cards in the real webview.
    __wvDiffStore: new Map<string, string>(),
    __wvDiffIdCounter: { value: 0 },
    __wvMessages: {
      revealFileChangeCard: (ref: Record<string, unknown>) => {
        revealCalls.push(ref);
        return true;
      },
      renderLoading: (text?: string) => {
        loadingCalls.push(text ?? "");
      },
    },
    addEventListener: () => {},
    localStorage: storage,
  };
  // A host that denies the store outright: the access itself throws, the way a
  // blocked-storage profile does. Every reader in the webview is written to
  // survive it, so the stand-in has to be able to be that host.
  if (options && options.storage === null) {
    Object.defineProperty(windowObj, "localStorage", {
      get() {
        throw new Error("storage denied");
      },
    });
  }
  const documentObj = {
    getElementById: (id: string) => getEl(id),
    createElement: (tag?: string) => {
      const element = new FakeElement();
      if (tag) element.tagName = tag.toUpperCase();
      return element;
    },
    // The inline attention card labels its remember box with a text node; a
    // bare element carrying the text stands in well enough for a child count
    // and a click to be asserted.
    createTextNode: (text: string) => {
      const node = new FakeElement();
      node.textContent = text;
      return node;
    },
    querySelectorAll: () => [] as FakeElement[],
    // Kept rather than dropped: the panel's Escape shortcut is only reachable
    // through a document listener, and "closing it is remembered" has to be
    // assertable on that path as well as on the ✕ and the 📋 toggle, which
    // register on their own elements.
    addEventListener: (name: string, handler: (event: unknown) => void) => {
      documentListeners.set(name, handler);
    },
  };

  const resizeObservers: Array<{ target: FakeElement; fire: () => void }> = [];
  class FakeResizeObserver {
    private readonly callback: () => void;
    constructor(callback: () => void) {
      this.callback = callback;
    }
    observe(target: FakeElement): void {
      resizeObservers.push({ target, fire: () => this.callback() });
    }
    disconnect(): void {}
  }

  const context = vm.createContext({
    window: windowObj,
    document: documentObj,
    setTimeout: () => 0,
    clearTimeout: () => {},
    console,
    ResizeObserver: FakeResizeObserver,
  });
  // The real utilities module runs first, as it does in the template: the
  // sidebar captures its backdrop guard, and that guard is the mechanism under
  // test — a stand-in here could drift from the one that ships. The three
  // helpers the rest of this file asserts against are then put back as this
  // harness's own stubs, which is what the other tests are written to.
  vm.runInContext(getUtilitiesScript(makeTr()), context);
  windowObj.__wvEscapeHtml = (value: unknown) => String(value ?? "");
  windowObj.__wvI18n = makeTr();
  windowObj.__wvFormatRelativeTime = () => "now";
  vm.runInContext(getSidebarScript(makeTr()), context);

  const rail = getEl("tab-threads-list");
  return {
    rail,
    /** Every "a conversation is loading" announcement the rail made. */
    loadingCalls,
    sessionRail: getEl("tab-sessions"),
    archiveToggle: getEl("archive-filter-toggle"),
    chip: getEl("agent-panel-toggle"),
    panel: getEl("threads-panel"),
    panelCloseBtn: getEl("sidebar-close-btn"),
    panelToggle: getEl("btn-threads"),
    /** A key on the document, the way the panel's Escape shortcut arrives. */
    pressKey: (key: string): void => {
      documentListeners.get("keydown")?.({ key, target: null });
    },
    sidebarSection: getEl("sidebar-threads"),
    agentsPanel: getEl("tab-agents"),
    changesPanel: getEl("tab-changes"),
    skillPanel: getEl("tab-skills"),
    memoryPanel: getEl("tab-memory"),
    memosPanel: getEl("tab-memos"),
    automationsPanel: getEl("tab-automations"),
    automationCreateOverlay: getEl("automation-create-overlay"),
    mcpPanel: getEl("tab-mcp"),
    taskPanel: getEl("tab-tasks"),
    mcpAddOverlay: getEl("mcp-add-overlay"),
    mcpImportsOverlay: getEl("mcp-imports-overlay"),
    taskCreateOverlay: getEl("task-create-overlay"),
    activityPicker: getEl("activity-sections-picker"),
    activityToggle: getEl("activity-sections-toggle"),
    activityEmpty: getEl("activity-sections-empty"),
    sections: {
      work: getEl("sidebar-work"),
      changes: getEl("sidebar-changes"),
      memory: getEl("sidebar-memory"),
      memos: getEl("sidebar-memos"),
      automations: getEl("sidebar-automations"),
      fleet: getEl("sidebar-fleet"),
      tasks: getEl("sidebar-tasks"),
      agents: getEl("sidebar-agents"),
      skills: getEl("sidebar-skills"),
      mcp: getEl("sidebar-mcp"),
    },
    /** The header each of those sections is folded by, as the document's own
     *  ids address it. */
    sectionHeaders: {
      work: getEl("work-section-toggle"),
      changes: getEl("changes-section-toggle"),
      memory: getEl("memory-section-toggle"),
      memos: getEl("memos-section-toggle"),
      automations: getEl("automations-section-toggle"),
      fleet: getEl("fleet-section-toggle"),
      tasks: getEl("tasks-section-toggle"),
      agents: getEl("agents-section-toggle"),
      skills: getEl("skills-section-toggle"),
      mcp: getEl("mcp-section-toggle"),
    },
    storage,
    /** Fire the resize callback the note box registered, as a drag would. */
    fireResize: (): void => {
      for (const observer of resizeObservers) observer.fire();
    },
    postMessages,
    revealCalls,
    diffStore: windowObj.__wvDiffStore as Map<string, string>,
    /** The stand-in window, for the capability flags the panels read live. */
    window: windowObj,
    sidebar: windowObj.__wvSidebar as Record<string, any>,
  };
}

/** Rows the rail currently holds, in order. */
function railChildren(rail: FakeElement): FakeElement[] {
  return rail.children;
}

/** Every saved-session row in the order the rail paints it, each tagged with
 *  the depth it sits at, so one list asserts nesting and order together:
 *  `["0:parent", "1:child"]` is a branch drawn under its source. */
function sessionRailOrder(rail: FakeElement): string[] {
  const found: string[] = [];
  const walk = (container: FakeElement, depth: number): void => {
    for (const child of container.children) {
      if (child.className.startsWith("thread-item")) {
        found.push(`${depth}:${child.getAttribute("data-session-id")}`);
      } else if (child.className === "session-forks") {
        walk(child, depth + 1);
      }
    }
  };
  walk(rail, 0);
  return found;
}

function rowsMatching(rail: FakeElement, prefix: string): FakeElement[] {
  return railChildren(rail).filter((c) => c.className.startsWith(prefix));
}

function threadSummary(id: string) {
  return {
    id,
    title: `Thread ${id}`,
    preview: "",
    model: "deepseek-v4-pro",
    mode: "agent",
    archived: false,
    updated_at: "2026-09-17T00:00:00Z",
    latest_turn_id: null,
    latest_turn_status: null,
    pending_attention_count: 0,
  };
}

describe("thread rail fetch status", () => {
  it("initialises the whole sidebar module and exports the status renderer", () => {
    const { sidebar } = createHarness();
    // A throw anywhere in the IIFE would have left this undefined.
    expect(typeof sidebar.renderThreadListStatus).toBe("function");
    expect(typeof sidebar.renderThreads).toBe("function");
  });

  it("says it is loading instead of presenting an empty rail as the answer", () => {
    const { rail, sidebar } = createHarness();
    // What the rail shows when a previous fetch found nothing.
    const empty = new FakeElement();
    empty.className = "work-empty";
    rail.appendChild(empty);

    sidebar.renderThreadListStatus("loading");

    const rows = rowsMatching(rail, "thread-list-status");
    expect(rows).toHaveLength(1);
    expect(rows[0].className).toContain("loading");
    expect(rows[0].children.map((c) => c.textContent).join(" ")).toContain("Loading threads");
    // "No conversations yet" is a guess while a fetch is in flight.
    expect(railChildren(rail).some((c) => c.className === "work-empty")).toBe(false);
  });

  it("reports a failed fetch and posts a retry when its button is clicked", () => {
    const { rail, postMessages, sidebar } = createHarness();

    sidebar.renderThreadListStatus("loading");
    sidebar.renderThreadListStatus("failed");

    // Only one status row survives.
    const rows = rowsMatching(rail, "thread-list-status");
    expect(rows).toHaveLength(1);
    expect(rows[0].className).toContain("failed");

    const retry = rows[0].children.find((c) => c.className === "thread-list-retry")!;
    expect(retry).toBeTruthy();
    retry.dispatch("click", { stopPropagation: () => undefined });

    expect(postMessages).toContainEqual({ type: "retryThreadList" });
  });

  it("replaces the status row with the published list", () => {
    const { rail, sidebar } = createHarness();
    sidebar.setThreads([threadSummary("thread-a")]);

    sidebar.renderThreadListStatus("loading");
    sidebar.renderThreads();

    expect(rowsMatching(rail, "thread-list-status")).toHaveLength(0);
    expect(rowsMatching(rail, "thread-item")).toHaveLength(1);
  });

  it("leaves a populated rail alone while it refreshes", () => {
    const { rail, sidebar } = createHarness();
    sidebar.setThreads([threadSummary("thread-a")]);
    sidebar.renderThreads();

    sidebar.renderThreadListStatus("loading");

    // The list is already the answer; a spinner under it on every panel open
    // would be noise rather than information.
    expect(rowsMatching(rail, "thread-list-status")).toHaveLength(0);
    expect(rowsMatching(rail, "thread-item")).toHaveLength(1);
  });

  it("still reports a failure over a populated rail, since that list may be stale", () => {
    const { rail, sidebar } = createHarness();
    sidebar.setThreads([threadSummary("thread-a")]);
    sidebar.renderThreads();

    sidebar.renderThreadListStatus("failed");

    expect(rowsMatching(rail, "thread-list-status")).toHaveLength(1);
    expect(rowsMatching(rail, "thread-item")).toHaveLength(1);
  });

  it("clears the status row when the fetch resolved without a failed flag", () => {
    const { rail, sidebar } = createHarness();
    sidebar.renderThreadListStatus("loading");

    sidebar.renderThreadListStatus(null);

    expect(rowsMatching(rail, "thread-list-status")).toHaveLength(0);
  });
});

// ── Agent run time ──

/** Local YYYY-MM-DD HH:MM:SS, the same reading the card renders for an epoch-ms
 *  instant. */
function stampOf(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => (n < 10 ? "0" : "") + n;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function agentRun(overrides: Record<string, unknown> = {}) {
  return {
    spec: { worker_id: "worker-1", run_id: "run-1", objective: "Do the thing", role: "implement", model: "m" },
    status: "running",
    created_at_ms: 0,
    updated_at_ms: 0,
    started_at_ms: null as number | null,
    completed_at_ms: null as number | null,
    latest_message: null,
    result_summary: null,
    error: null,
    steps_taken: 3,
    usage: null,
    artifacts: [],
    events: [],
    ...overrides,
  };
}

/** The rendered HTML of the single card in the agents panel. */
function agentCardHtml(sidebar: Record<string, any>, panel: FakeElement): string {
  sidebar.renderAgents(sidebar.getAgentRuns());
  expect(panel.children).toHaveLength(1);
  return panel.children[0].innerHTML;
}

describe("agent cards show when each agent ran", () => {
  it("shows the start timestamp and elapsed time for a running agent", () => {
    const { sidebar, agentsPanel } = createHarness();
    const startedAt = Date.now() - 125_000;
    sidebar.setAgentRuns([
      agentRun({ status: "running_tool", started_at_ms: startedAt, created_at_ms: startedAt - 10_000 }),
    ]);
    const html = agentCardHtml(sidebar, agentsPanel);

    expect(html).toContain(`Started ${stampOf(startedAt)}`);
    // Elapsed is measured against the render instant, so only its shape is fixed.
    expect(html).toMatch(/Elapsed \d+s|Elapsed \d+m\d+s|Elapsed \d+h\d+m/);
    expect(html).toContain("agent-runtime");
  });

  it("shows the total duration once an agent has settled", () => {
    const { sidebar, agentsPanel } = createHarness();
    const startedAt = Date.now() - 600_000;
    sidebar.setAgentRuns([
      agentRun({ status: "completed", started_at_ms: startedAt, completed_at_ms: startedAt + 192_000 }),
    ]);
    const html = agentCardHtml(sidebar, agentsPanel);

    expect(html).toContain(`Started ${stampOf(startedAt)}`);
    expect(html).toContain("Duration 3m12s");
  });

  it("dates a run that started on an earlier day", () => {
    const { sidebar, agentsPanel } = createHarness();
    // 30h back: a bare clock reading would not say which day the agent ran.
    const startedAt = Date.now() - 30 * 60 * 60 * 1000;
    const startedDay = stampOf(startedAt).split(" ")[0];
    expect(startedDay).not.toBe(stampOf(Date.now()).split(" ")[0]);
    sidebar.setAgentRuns([
      agentRun({ status: "completed", started_at_ms: startedAt, completed_at_ms: startedAt + 60_000 }),
    ]);
    const html = agentCardHtml(sidebar, agentsPanel);

    expect(html).toContain(`Started ${stampOf(startedAt)}`);
    expect(html).toContain(startedDay);
  });

  it("falls back to the creation timestamp for an agent that has not started", () => {
    const { sidebar, agentsPanel } = createHarness();
    const createdAt = Date.now() - 30_000;
    sidebar.setAgentRuns([agentRun({ status: "queued", created_at_ms: createdAt })]);
    const html = agentCardHtml(sidebar, agentsPanel);

    expect(html).toContain(`Created ${stampOf(createdAt)}`);
    expect(html).not.toContain("Started");
  });

  it("omits the run-time line when the record carries no time at all", () => {
    const { sidebar, agentsPanel } = createHarness();
    sidebar.setAgentRuns([agentRun({ status: "queued" })]);
    const html = agentCardHtml(sidebar, agentsPanel);

    expect(html).not.toContain("agent-runtime");
  });

  it("hands the clicked card's own record back to the host", () => {
    // The card outlives the runtime's ledger entry for a finished run, so the
    // detail has to be openable from what the card was drawn from.
    const { sidebar, agentsPanel, postMessages } = createHarness();
    const run = agentRun({ status: "completed" });
    sidebar.setAgentRuns([run]);
    sidebar.renderAgents(sidebar.getAgentRuns());

    agentsPanel.children[0].dispatch("click", { target: { tagName: "DIV" } });

    expect(postMessages).toContainEqual({
      type: "showAgentSessions",
      runId: "run-1",
      run,
    });
  });
});

// ── Toolbar Agent chip ──
//
// The chip is the one place that says another thread is waiting on the user.
// "Agent · 1" read as an agent count, and its tooltip was a fixed list of the
// panel's three tabs, so a yellow chip never explained itself. These tests pin
// both halves of the fix: the chip says what it counts and names the thread it
// expands, and the click expands it in the panel rather than switching threads
// out from under the conversation the user is in the middle of.

function waitingThread(id: string, updatedAt: string, pending = 1, title?: string) {
  return {
    ...threadSummary(id),
    title: title || `Thread ${id}`,
    updated_at: updatedAt,
    pending_attention_count: pending,
  };
}

function chipHint(chip: FakeElement): string {
  return chip.getAttribute("data-tooltip") || "";
}

describe("a clicked conversation announces its own load", () => {
  it("says the thread is loading before it asks for it", () => {
    const { loadingCalls, postMessages, rail, sidebar } = createHarness();
    sidebar.setThreads([threadSummary("thread-a")]);
    sidebar.renderThreads();

    threadRow(rail, "thread-a").dispatch("click");

    // The host has to read the thread and replay it before a row can be drawn,
    // which is seconds on a large conversation. Saying so on the click is what
    // keeps the previous conversation from looking like the answer.
    expect(loadingCalls.length).toBe(1);
    expect(postMessages).toContainEqual({ type: "loadThread", threadId: "thread-a" });
  });

  it("says a saved session is loading before it asks for it", () => {
    const { loadingCalls, postMessages, sessionRail, sidebar } = createHarness();
    sidebar.setSessions([savedSession("sess-1")]);
    sidebar.renderSessions();

    sessionRail.querySelector('[data-session-id="sess-1"]')!.dispatch("click");

    expect(loadingCalls.length).toBe(1);
    expect(postMessages).toContainEqual({ type: "loadSession", sessionId: "sess-1" });
  });

  it("says nothing for a row action that opens no conversation", () => {
    const { loadingCalls, postMessages, sessionRail, sidebar } = createHarness();
    sidebar.setSessions([savedSession("sess-1")]);
    sidebar.renderSessions();

    // Deleting a row is not a load; announcing one would put a spinner over a
    // conversation nobody asked for.
    sessionRail.querySelector('[data-session-id="sess-1"]')!
      .querySelector(".session-delete-btn")!
      .dispatch("click", { stopPropagation: () => {} });

    expect(loadingCalls.length).toBe(0);
    expect(postMessages).toContainEqual({
      type: "deleteSession",
      sessionId: "sess-1",
      sessionTitle: "Session sess-1",
    });
  });
});

describe("toolbar Agent chip", () => {
  it("says what it counts and names the thread the click expands", () => {
    const { chip, sidebar } = createHarness();
    sidebar.setThreads([
      waitingThread("thread-a", "2026-09-17T00:00:00Z", 1, "Fix the login timeout"),
    ]);
    sidebar.renderThreads();

    // The suffix carries its noun: the number is a work queue, not agents.
    expect(chip.textContent).toBe("Agent \u00b7 1 waiting");
    expect(chip.classList.contains("has-attention")).toBe(true);
    expect(chipHint(chip)).toContain("Fix the login timeout");
  });

  it("expands the waiting thread in the panel instead of leaving the conversation", () => {
    const { chip, panel, postMessages, sidebar, sidebarSection } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z")]);
    sidebar.renderThreads();

    // The user is already in the panel, on another tab: the click has to bring
    // them to this one rather than toggle the panel shut under them.
    panel.classList.add("open");
    sidebar.switchSidebarTab("sessions");

    chip.dispatch("click");

    // The request is answered where it already has a card — the panel, on the
    // tab that holds it. Going to the thread would take the conversation the
    // user is in the middle of away from them; the card itself still offers it.
    expect(postMessages).toContainEqual({ type: "showThreadAttention", threadId: "thread-a" });
    expect(postMessages.some((m) => m.type === "loadThread")).toBe(false);
    expect(panel.classList.contains("open")).toBe(true);
    expect(sidebarSection.getAttribute("data-active-tab")).toBe("threads");
  });

  it("expands the longest-waiting thread when several wait", () => {
    const { chip, postMessages, sidebar } = createHarness();
    sidebar.setThreads([
      waitingThread("thread-new", "2026-09-18T00:00:00Z"),
      waitingThread("thread-old", "2026-09-16T00:00:00Z"),
    ]);
    sidebar.renderThreads();

    expect(chipHint(chip)).toContain("2");
    expect(chipHint(chip)).toContain("Thread thread-old");

    chip.dispatch("click");

    expect(postMessages).toContainEqual({ type: "showThreadAttention", threadId: "thread-old" });
  });

  it("counts one thread's two pending items as two", () => {
    const { chip, sidebar } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z", 2)]);
    sidebar.renderThreads();

    // One thread, two things waiting; the chip counts the things, and the
    // tooltip still names the single destination.
    expect(chip.textContent).toBe("Agent \u00b7 2 waiting");
    expect(chipHint(chip)).toContain("Thread thread-a");
  });

  it("drops the thread already on screen from the count", () => {
    const { chip, sidebar } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z")]);
    sidebar.setActiveThreadId("thread-a");
    sidebar.renderThreads();

    // Its cards render inline where the user already is: not "elsewhere".
    expect(chip.textContent).toBe("Agent");
    expect(chip.classList.contains("has-attention")).toBe(false);
    expect(chipHint(chip)).not.toContain("Thread thread-a");
  });

  it("stays the panel's entry point when nothing is waiting", () => {
    const { chip, postMessages, sidebar } = createHarness();
    sidebar.setThreads([threadSummary("thread-a")]);
    sidebar.renderThreads();

    chip.dispatch("click");

    // Nothing to expand: the click opens the panel rather than doing nothing.
    expect(postMessages.some((m) => m.type === "showThreadAttention")).toBe(false);
    expect(postMessages.some((m) => m.type === "refreshSidebar")).toBe(true);
  });

  it("answers Enter the way a pointer click does", () => {
    const { chip, postMessages, sidebar } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z")]);
    sidebar.renderThreads();

    chip.dispatch("keydown", { key: "Enter", preventDefault: () => undefined });

    expect(postMessages).toContainEqual({ type: "showThreadAttention", threadId: "thread-a" });
  });
});

// ── The sidebar panel's own state ──
//
// Whether the sidebar is open is a layout choice, not something to re-decide
// on every window: reopening with the sidebar flipped — one the reader left
// open coming back shut, every time — made the choice look like it had never
// counted. It is kept in the webview's store beside the width, and every way
// of opening or closing the panel writes it through the one mutator, so what
// is stored cannot drift from what is on screen.

describe("sidebar panel open state", () => {
  it("reopens a sidebar that was left open", () => {
    const { panel } = createHarness({ storage: { "codewhale:sidebarOpen": "true" } });

    expect(panel.classList.contains("open")).toBe(true);
  });

  it("leaves the panel shut when no choice is on record", () => {
    // A first run has nothing stored, so the panel's own default stands.
    const { panel } = createHarness();

    expect(panel.classList.contains("open")).toBe(false);
  });

  it("leaves the panel shut when the last choice was to close it", () => {
    const { panel } = createHarness({ storage: { "codewhale:sidebarOpen": "false" } });

    expect(panel.classList.contains("open")).toBe(false);
  });

  it("reads only the two values it writes as a choice", () => {
    // A hand-edited store, or a shape another build wrote, is not a choice to
    // honour: the default stands instead of the junk reading as "closed".
    const { panel } = createHarness({ storage: { "codewhale:sidebarOpen": "1" } });

    expect(panel.classList.contains("open")).toBe(false);
  });

  it("writes the choice down when the ✕ closes the panel", () => {
    const { panel, panelCloseBtn, storage } = createHarness({
      storage: { "codewhale:sidebarOpen": "true" },
    });

    panelCloseBtn.dispatch("click");

    expect(panel.classList.contains("open")).toBe(false);
    expect(storage.getItem("codewhale:sidebarOpen")).toBe("false");
  });

  it("writes the choice down when the 📋 toggle opens the panel", () => {
    const { panel, panelToggle, storage } = createHarness();

    panelToggle.dispatch("click");

    expect(panel.classList.contains("open")).toBe(true);
    expect(storage.getItem("codewhale:sidebarOpen")).toBe("true");
  });

  it("writes the choice down when Escape closes the panel", () => {
    const { panel, panelToggle, pressKey, storage } = createHarness();

    // Opened here rather than restored from the store, so this test fails only
    // for its own reason: a panel that is not open is not Escape's business.
    panelToggle.dispatch("click");
    expect(panel.classList.contains("open")).toBe(true);

    pressKey("Escape");

    expect(panel.classList.contains("open")).toBe(false);
    expect(storage.getItem("codewhale:sidebarOpen")).toBe("false");
  });

  it("records nothing when Escape reaches a panel that is already shut", () => {
    // Escape is a shortcut for the ✕, not a second way to write "closed": a
    // sidebar the reader has never opened must not end up on record as one
    // they chose to close.
    const { panel, pressKey, storage } = createHarness();

    pressKey("Escape");

    expect(panel.classList.contains("open")).toBe(false);
    expect(storage.getItem("codewhale:sidebarOpen")).toBe(null);
  });

  it("writes the choice down when the chip opens the panel on a waiting thread", () => {
    const { chip, panel, sidebar, storage } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z")]);
    sidebar.renderThreads();

    chip.dispatch("click");

    expect(panel.classList.contains("open")).toBe(true);
    expect(storage.getItem("codewhale:sidebarOpen")).toBe("true");
  });

  it("still works, and simply forgets, when the host denies the store", () => {
    // A locked-down host: reading the store throws. The module has to survive
    // it — a throw in this block takes the whole webview down (see AGENTS.md) —
    // so the layout falls back to its defaults for the session, and the two
    // choices still hold for as long as the panel lives.
    const { panel, panelToggle, sidebar } = createHarness({ storage: null });

    expect(panel.classList.contains("open")).toBe(false);

    panelToggle.dispatch("click");
    expect(panel.classList.contains("open")).toBe(true);

    sidebar.setActivitySectionCollapsed("changes", true);
    expect(sidebar.getCollapsedActivitySections()).toEqual(["changes"]);
  });
});

// ── Activity section folding ──
//
// A fold is a layout choice the reader made, and it used to last only until
// the window was reloaded — every section they had folded shut came back open.
// It is kept the same way as the sections they hid, in its own key so the two
// choices cannot overwrite each other.

describe("Activity section folding", () => {
  it("folds the sections that were folded last time", () => {
    const { sections } = createHarness({
      storage: { "codewhale:collapsedSections": '["changes"]' },
    });

    expect(sections.changes.classList.contains("collapsed")).toBe(true);
    expect(sections.work.classList.contains("collapsed")).toBe(false);
  });

  it("leaves every section open when nothing is on record", () => {
    const { sections } = createHarness();

    expect(sections.work.classList.contains("collapsed")).toBe(false);
    expect(sections.agents.classList.contains("collapsed")).toBe(false);
  });

  it("folds a section from its header and writes the key down", () => {
    const { sectionHeaders, sections, storage } = createHarness();

    sectionHeaders.changes.dispatch("click");

    expect(sections.changes.classList.contains("collapsed")).toBe(true);
    expect(storage.getItem("codewhale:collapsedSections")).toBe('["changes"]');
  });

  it("binds a header to every Activity section, not just some of them", () => {
    // The binding walks the roster and skips a header it cannot find, so a
    // section whose header id drifted would fail silently — as a fold that
    // does nothing. Each one is folded from its own header here.
    for (const key of ACTIVITY_SECTION_KEYS) {
      const { sectionHeaders, sections, sidebar } = createHarness();

      sectionHeaders[key].dispatch("click");

      expect(sections[key].classList.contains("collapsed")).toBe(true);
      expect(sidebar.getCollapsedActivitySections()).toEqual([key]);
    }
  });

  it("reopens it on the next click and clears the key", () => {
    const { sectionHeaders, sections, storage } = createHarness({
      storage: { "codewhale:collapsedSections": '["changes"]' },
    });

    sectionHeaders.changes.dispatch("click");

    expect(sections.changes.classList.contains("collapsed")).toBe(false);
    expect(storage.getItem("codewhale:collapsedSections")).toBe("[]");
  });

  it("asks for a fresh agent list when the Agents section is opened", () => {
    // A folded section keeps the list it painted last time, and the runtime
    // drops a finished run after about an hour: opening it must re-ask rather
    // than show a card that can no longer be opened.
    const { sectionHeaders, postMessages } = createHarness();

    const refreshRequests = () =>
      postMessages.filter((message) => message.type === "refreshAgentRuns");

    sectionHeaders.agents.dispatch("click");
    expect(refreshRequests()).toEqual([]);

    sectionHeaders.agents.dispatch("click");
    expect(refreshRequests()).toHaveLength(1);
  });

  it("does not re-ask for agents when another section is opened", () => {
    const { sectionHeaders, postMessages } = createHarness();

    sectionHeaders.tasks.dispatch("click");
    sectionHeaders.tasks.dispatch("click");

    expect(postMessages.filter((message) => message.type === "refreshAgentRuns")).toEqual([]);
  });

  it("keeps each section's fold to itself", () => {
    const { sectionHeaders, sections, storage } = createHarness();

    sectionHeaders.tasks.dispatch("click");
    sectionHeaders.fleet.dispatch("click");

    expect(sections.tasks.classList.contains("collapsed")).toBe(true);
    expect(sections.fleet.classList.contains("collapsed")).toBe(true);
    expect(sections.work.classList.contains("collapsed")).toBe(false);
    // Which keys are folded is the choice; the order they are written in is
    // the order they were clicked, and a reload normalises it anyway.
    const written = JSON.parse(storage.getItem("codewhale:collapsedSections")!) as string[];
    expect(written.sort()).toEqual(["fleet", "tasks"]);
  });

  it("drops keys this build does not know instead of carrying them", () => {
    // A section another build had, or a hand-edited store: keeping the unknown
    // key would write it back on the next fold and outlive the section itself.
    const { sectionHeaders, sidebar, storage } = createHarness({
      storage: { "codewhale:collapsedSections": '["changes","objectives"]' },
    });

    expect(sidebar.getCollapsedActivitySections()).toEqual(["changes"]);

    sectionHeaders.changes.dispatch("click");

    expect(storage.getItem("codewhale:collapsedSections")).toBe("[]");
  });

  it("ignores a stored value it cannot read", () => {
    // The loader's guard is not decoration: a throw in this script block takes
    // the whole webview down (see AGENTS.md), so an unreadable store has to
    // leave every section as it was.
    const { sections } = createHarness({
      storage: { "codewhale:collapsedSections": "{ not json" },
    });

    expect(sections.changes.classList.contains("collapsed")).toBe(false);
    expect(sections.work.classList.contains("collapsed")).toBe(false);
  });

  it("ignores a stored value of the wrong shape", () => {
    const { sections } = createHarness({
      storage: { "codewhale:collapsedSections": '{"changes":true}' },
    });

    expect(sections.changes.classList.contains("collapsed")).toBe(false);
  });

  it("writes nothing when the fold asked for is the one already in place", () => {
    const { sidebar, storage } = createHarness({
      storage: { "codewhale:collapsedSections": '["changes"]' },
    });
    // The guard is only worth having if it really is no write: count the ones
    // that reach the store rather than trusting the value to look unchanged.
    const writes: string[] = [];
    const setItem = storage.setItem.bind(storage);
    storage.setItem = (key: string, value: string) => {
      writes.push(`${key}=${value}`);
      setItem(key, value);
    };

    sidebar.setActivitySectionCollapsed("changes", true);

    expect(writes).toEqual([]);
    expect(sidebar.getCollapsedActivitySections()).toEqual(["changes"]);
  });

  it("ignores a key that is not an Activity section", () => {
    // The mutator is reachable from the event handler module, so the roster
    // check is what keeps an unknown key out of the store and out of a
    // selector built from it.
    const { sidebar, storage } = createHarness();

    sidebar.setActivitySectionCollapsed("objectives", true);

    expect(sidebar.getCollapsedActivitySections()).toEqual([]);
    expect(storage.getItem("codewhale:collapsedSections")).toBe(null);
  });
});

// ── Inline thread attention ──
//
// The card is where a background thread's approval is answered without
// switching, and it is what the chip's click opens. It lives as the payload
// rather than as whatever DOM is on screen: the rail is rebuilt out of every
// thread list, and a card that existed only in the DOM would vanish under the
// pointer of someone about to click Allow.

function railItem(rail: FakeElement, threadId: string): FakeElement | null {
  return rail.querySelector(`.thread-item[data-thread-id="${threadId}"]`);
}

function attentionCard(rail: FakeElement, threadId: string): FakeElement | null {
  return railItem(rail, threadId)?.querySelector(".thread-attention") ?? null;
}

function attentionButton(card: FakeElement, kind: string): FakeElement {
  const row = card.querySelector(".thread-attention-buttons")!;
  return row.children.find((child) => child.className === `thread-attention-btn ${kind}`)!;
}

function pendingApproval(id: string) {
  return { id, tool_name: "shell", description: "run the tests" };
}

/** A `request_user_input` request holding `questionCount` questions, each with
 *  two options — the shape the bar draws one block per question for. */
function pendingInput(id: string, questionCount: number, multi = false) {
  return {
    id,
    request: {
      questions: Array.from({ length: questionCount }, (_, q) => ({
        id: `q${q}`,
        header: `Question ${q + 1}`,
        question: `Pick one for question ${q + 1}`,
        multi_select: multi,
        options: [
          { label: `option-${q}-a`, description: "first" },
          { label: `option-${q}-b`, description: "second" },
        ],
      })),
    },
  };
}

describe("inline thread attention", () => {
  it("keeps the expanded card on its row across a rail rebuild", () => {
    const { postMessages, rail, sidebar } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z")]);
    sidebar.renderThreads();

    sidebar.showThreadAttention({
      threadId: "thread-a",
      approvals: [pendingApproval("approval-1")],
      inputs: [],
    });
    expect(attentionCard(rail, "thread-a")).toBeTruthy();

    // A thread list arriving mid-answer rebuilds every row, which is exactly
    // when the card used to disappear.
    sidebar.renderThreads();

    const card = attentionCard(rail, "thread-a");
    expect(card).toBeTruthy();
    attentionButton(card!, "allow").dispatch("click", { stopPropagation: () => undefined });
    expect(postMessages).toContainEqual({
      type: "approvalDecision",
      approvalId: "approval-1",
      decision: "allow",
      remember: false,
    });
  });

  it("keeps a ticked remember box across the rebuild that follows it", () => {
    // The rail is rebuilt on every thread-list publish — and while a thread is
    // waiting, the discovery sweep publishes one roughly every 30 seconds. A
    // rebuild replaces the whole card, so a tick the user set before clicking
    // Allow would otherwise be silently cleared, and the grant lost.
    const { postMessages, rail, sidebar } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z")]);
    sidebar.renderThreads();
    sidebar.showThreadAttention({
      threadId: "thread-a",
      approvals: [pendingApproval("approval-1")],
      inputs: [],
    });

    const box = attentionCard(rail, "thread-a")!.querySelector(".remember-check")!;
    box.checked = true;
    box.dispatch("change");

    // A thread list arrives mid-answer, as the sweep sends it.
    sidebar.renderThreads();

    const card = attentionCard(rail, "thread-a")!;
    expect(card.querySelector(".remember-check")!.checked).toBe(true);
    attentionButton(card, "allow").dispatch("click", { stopPropagation: () => undefined });
    expect(postMessages).toContainEqual({
      type: "approvalDecision",
      approvalId: "approval-1",
      decision: "allow",
      remember: true,
      // The conversation box keeps the grant in this thread, which is the
      // scope every runtime before `remember_scope` understood.
      rememberScope: "thread",
    });
  });

  it("sends a repository-wide grant when the second box is ticked", () => {
    // The other scope the runtime added: a standing rule for this repository,
    // so a later call there stops asking in every conversation. It rides the
    // same answer, with the scope naming the wider promise.
    const { postMessages, rail, sidebar } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z")]);
    sidebar.renderThreads();
    sidebar.showThreadAttention({
      threadId: "thread-a",
      approvals: [pendingApproval("approval-1")],
      inputs: [],
    });

    const first = attentionCard(rail, "thread-a")!;
    const repoBox = first.querySelector(".remember-repo-check")!;
    repoBox.checked = true;
    repoBox.dispatch("change");

    // Same rebuild the sweep causes: the wider tick has to survive it too.
    sidebar.renderThreads();
    const card = attentionCard(rail, "thread-a")!;
    expect(card.querySelector(".remember-repo-check")!.checked).toBe(true);

    attentionButton(card, "allow").dispatch("click", { stopPropagation: () => undefined });
    expect(postMessages).toContainEqual({
      type: "approvalDecision",
      approvalId: "approval-1",
      decision: "allow",
      // The repository box stands in for the conversation one rather than
      // requiring both to be ticked.
      remember: true,
      rememberScope: "workspace",
    });
  });

  it("retires an answered row and does not put it back on the next rebuild", () => {
    const { rail, sidebar } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z")]);
    sidebar.renderThreads();
    sidebar.showThreadAttention({
      threadId: "thread-a",
      approvals: [pendingApproval("approval-1")],
      inputs: [],
    });

    sidebar.removeThreadAttentionApproval("approval-1");
    expect(attentionCard(rail, "thread-a")).toBeNull();

    sidebar.renderThreads();
    expect(attentionCard(rail, "thread-a")).toBeNull();
  });

  it("leaves the other rows standing when one is answered", () => {
    const { rail, sidebar } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z")]);
    sidebar.renderThreads();
    sidebar.showThreadAttention({
      threadId: "thread-a",
      approvals: [pendingApproval("approval-1"), pendingApproval("approval-2")],
      inputs: [],
    });

    sidebar.removeThreadAttentionApproval("approval-1");

    const card = attentionCard(rail, "thread-a");
    expect(card).toBeTruthy();
    expect(card!.querySelectorAll(".thread-attention-approval")).toHaveLength(1);
    sidebar.renderThreads();
    expect(attentionCard(rail, "thread-a")!.querySelectorAll(".thread-attention-approval")).toHaveLength(1);
  });

  it("keeps one card expanded at a time", () => {
    const { rail, sidebar } = createHarness();
    sidebar.setThreads([
      waitingThread("thread-a", "2026-09-17T00:00:00Z"),
      waitingThread("thread-b", "2026-09-17T00:00:00Z"),
    ]);
    sidebar.renderThreads();

    sidebar.showThreadAttention({
      threadId: "thread-a",
      approvals: [pendingApproval("approval-a")],
      inputs: [],
    });
    sidebar.showThreadAttention({
      threadId: "thread-b",
      approvals: [pendingApproval("approval-b")],
      inputs: [],
    });

    // The payload names one card, so the rail shows one: two expanded cards
    // would be a state the next rebuild could not put back.
    expect(attentionCard(rail, "thread-a")).toBeNull();
    expect(attentionCard(rail, "thread-b")).toBeTruthy();
  });

  it("opens the thread when the rail cannot hold the card", () => {
    const { postMessages, sidebar } = createHarness();
    // Another workspace, or past the summary limit: the thread is not in the
    // rail at all, so opening it is the only way left to reach the approval.
    sidebar.setThreads([threadSummary("thread-someone-else")]);
    sidebar.renderThreads();

    sidebar.showThreadAttention({
      threadId: "thread-elsewhere",
      approvals: [pendingApproval("approval-1")],
      inputs: [],
    });

    expect(postMessages).toContainEqual({ type: "loadThread", threadId: "thread-elsewhere" });
  });

  it("says how many questions a request holds and numbers them", () => {
    const { rail, sidebar } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z")]);
    sidebar.renderThreads();
    sidebar.showThreadAttention({
      threadId: "thread-a",
      approvals: [],
      inputs: [pendingInput("input-1", 2)],
    });

    const card = attentionCard(rail, "thread-a")!;
    // Without the count, two questions under one heading read as one question
    // with a pile of buttons.
    expect(card.querySelector(".thread-attention-qcount")?.textContent).toBe(
      makeTr().userInputQuestionsCount.replace("{count}", "2"),
    );
    const questions = card.querySelectorAll(".thread-attention-question");
    expect(questions).toHaveLength(2);
    expect(questions[0].innerHTML).toContain('class="thread-attention-qidx">1<');
    expect(questions[1].innerHTML).toContain('class="thread-attention-qidx">2<');
  });

  it("keeps a pick visible, and says it once", () => {
    const { postMessages, rail, sidebar } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z")]);
    sidebar.renderThreads();
    sidebar.showThreadAttention({
      threadId: "thread-a",
      approvals: [],
      inputs: [pendingInput("input-1", 2)],
    });

    const first = attentionCard(rail, "thread-a")!
      .querySelectorAll(".thread-attention-question")[0];
    const buttons = first.querySelectorAll(".thread-attention-btn");
    const [chosen, other] = buttons;
    chosen.dispatch("click", { stopPropagation: () => undefined });

    // The row stays — the second question is unanswered — so the pick has to
    // show, or the click reads as dropped.
    expect(chosen.classList.contains("is-selected")).toBe(true);
    expect(other.classList.contains("is-dimmed")).toBe(true);
    expect(chosen.textContent).toBe("\u2713 " + chosen.getAttribute("data-option-label"));
    expect(first.classList.contains("is-answered")).toBe(true);

    // Same option again: the row already moved; a second answer would reach
    // the runtime as a duplicate reply to the same question.
    chosen.dispatch("click", { stopPropagation: () => undefined });
    expect(postMessages.filter((m) => m.type === "userInputSelect")).toHaveLength(1);

    // A different option takes the pick over.
    other.dispatch("click", { stopPropagation: () => undefined });
    const selects = postMessages.filter((m) => m.type === "userInputSelect");
    expect(selects).toHaveLength(2);
    expect(selects[1].optionLabel).toBe("option-0-b");
    expect(other.classList.contains("is-selected")).toBe(true);
    expect(chosen.classList.contains("is-selected")).toBe(false);
    expect(chosen.textContent).toBe("option-0-a");
  });

  it("keeps that pick across the rebuild the thread list causes", () => {
    const { rail, sidebar } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z")]);
    sidebar.renderThreads();
    sidebar.showThreadAttention({
      threadId: "thread-a",
      approvals: [],
      inputs: [pendingInput("input-1", 2)],
    });

    const before = attentionCard(rail, "thread-a")!
      .querySelectorAll(".thread-attention-question")[1]
      .querySelectorAll(".thread-attention-btn")[0];
    before.dispatch("click", { stopPropagation: () => undefined });

    // The discovery sweep publishes a thread list while a thread waits, and a
    // rebuild replaces the card. A pick it forgets is a pick the user will
    // click again.
    sidebar.renderThreads();

    const after = attentionCard(rail, "thread-a")!
      .querySelectorAll(".thread-attention-question")[1];
    const rebuilt = after.querySelectorAll(".thread-attention-btn")[0];
    expect(after.classList.contains("is-answered")).toBe(true);
    expect(rebuilt.classList.contains("is-selected")).toBe(true);
    expect(rebuilt.textContent).toBe("\u2713 option-1-a");
  });

  it("ticks a multi-select question and sends only what was confirmed", () => {
    const { postMessages, rail, sidebar } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z")]);
    sidebar.renderThreads();
    sidebar.showThreadAttention({
      threadId: "thread-a",
      approvals: [],
      inputs: [pendingInput("input-1", 1, true)],
    });

    const question = attentionCard(rail, "thread-a")!.querySelector(".thread-attention-question")!;
    const buttons = question.querySelectorAll(".thread-attention-btn");
    const confirm = buttons.find((btn) => btn.className.includes("confirm"))!;
    const [first, second] = buttons;

    // Both ticks are recorded; neither click is an answer yet.
    first.dispatch("click", { stopPropagation: () => undefined });
    second.dispatch("click", { stopPropagation: () => undefined });
    expect(postMessages.filter((m) => m.type === "userInputSelect")).toHaveLength(0);
    expect(postMessages.filter((m) => m.type === "userInputConfirm")).toHaveLength(0);
    expect(first.classList.contains("is-selected")).toBe(true);
    expect(second.classList.contains("is-selected")).toBe(true);
    expect(confirm.textContent).toBe(makeTr().userInputConfirmSelect.replace("{count}", "2"));

    // Untick and re-tick: the set follows the ticks, not the clicks.
    second.dispatch("click", { stopPropagation: () => undefined });
    second.dispatch("click", { stopPropagation: () => undefined });

    confirm.dispatch("click", { stopPropagation: () => undefined });
    const sent = postMessages.filter((m) => m.type === "userInputConfirm");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      type: "userInputConfirm",
      inputId: "input-1",
      questionId: "q0",
      labels: ["option-0-a", "option-0-b"],
    });
    expect(question.classList.contains("is-answered")).toBe(true);
    expect(sent[0].labels).toHaveLength(2);
  });

  it("keeps ticks and a confirmed set across a rebuild", () => {
    const { rail, sidebar } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z")]);
    sidebar.renderThreads();
    sidebar.showThreadAttention({
      threadId: "thread-a",
      approvals: [],
      inputs: [pendingInput("input-1", 1, true)],
    });

    let question = attentionCard(rail, "thread-a")!.querySelector(".thread-attention-question")!;
    question.querySelectorAll(".thread-attention-btn")[0].dispatch("click", { stopPropagation: () => undefined });

    // A tick that a repaint forgets is a tick the user will make twice.
    sidebar.renderThreads();
    question = attentionCard(rail, "thread-a")!.querySelector(".thread-attention-question")!;
    let buttons = question.querySelectorAll(".thread-attention-btn");
    expect(buttons[0].classList.contains("is-selected")).toBe(true);
    expect(question.classList.contains("is-answered")).toBe(false);

    buttons.find((btn) => btn.className.includes("confirm"))!
      .dispatch("click", { stopPropagation: () => undefined });

    // Once confirmed the set is closed: the next rebuild must not offer the
    // ticks again, or the same question could be sent twice.
    sidebar.renderThreads();
    question = attentionCard(rail, "thread-a")!.querySelector(".thread-attention-question")!;
    buttons = question.querySelectorAll(".thread-attention-btn");
    expect(question.classList.contains("is-answered")).toBe(true);
    expect(buttons[0].classList.contains("is-selected")).toBe(true);
    expect(buttons[1].classList.contains("is-dimmed")).toBe(true);
  });

  it("stops expanding a thread once it is the one on screen", () => {
    const { rail, sidebar } = createHarness();
    sidebar.setThreads([waitingThread("thread-a", "2026-09-17T00:00:00Z")]);
    sidebar.renderThreads();
    sidebar.showThreadAttention({
      threadId: "thread-a",
      approvals: [pendingApproval("approval-1")],
      inputs: [],
    });

    // The user took the card's own offer and opened the thread: its request is
    // answered in the conversation now, and one request has one place to answer
    // it — not two.
    sidebar.setActiveThreadId("thread-a");
    sidebar.renderThreads();
    expect(attentionCard(rail, "thread-a")).toBeNull();
  });
});

// ── Changes panel ──

/** One recorded change, shaped as `refreshChangesPanel` publishes it. */
function recordedChange(overrides: Record<string, unknown> = {}) {
  return {
    filePath: "src/a.ts",
    changeType: "modified",
    addedLines: 3,
    removedLines: 1,
    diff: "--- a\n+++ b\n",
    changeIndex: 0,
    callId: "call-1",
    ...overrides,
  };
}

/** The panel's list element — the header section is its first child. */
function changeList(panel: FakeElement): FakeElement {
  return panel.children[1];
}

/** The Locate buttons as `renderChanges` actually wrote them.
 *
 *  Reading them back out of the rendered markup, instead of hand-writing the
 *  attributes, is what lets this test fail: a renderer that stops emitting an
 *  attribute hands the click handler an element without it, and the assertions
 *  below see the same miss the user would. Hand-building the button would test
 *  the handler against a row the panel never produces — and would stay green
 *  while Locate became a silent no-op. */
function locateButtons(renderedListHtml: string): FakeElement[] {
  const tags = renderedListHtml.match(/<button[^>]*change-goto-card[^>]*>/g) ?? [];
  return tags.map((tag) => {
    const button = new FakeElement();
    button.classList.add("change-goto-card");
    for (const [, name, value] of tag.matchAll(/([\w-]+)="([^"]*)"/g)) {
      button.setAttribute(name, value);
    }
    return button;
  });
}

/** The Diff buttons as `renderChanges` actually wrote them, for the same
 *  reason `locateButtons` reads them back: hand-building one would test the
 *  handler against a row the panel never draws. */
function diffButtons(renderedListHtml: string): FakeElement[] {
  const tags = renderedListHtml.match(/<button[^>]*change-view-diff[^>]*>/g) ?? [];
  return tags.map((tag) => {
    const button = new FakeElement();
    button.classList.add("change-view-diff");
    for (const [, name, value] of tag.matchAll(/([\w-]+)="([^"]*)"/g)) {
      button.setAttribute(name, value);
    }
    return button;
  });
}

describe("Changes panel", () => {
  it("reports the change count and the distinct file count", () => {
    const { changesPanel, sidebar } = createHarness();
    // Three rows over two files: the header must not present the rows as files.
    sidebar.setChangesState([
      recordedChange({ filePath: "src/a.ts", changeIndex: 0 }),
      recordedChange({ filePath: "src/a.ts", changeIndex: 1, callId: "call-2" }),
      recordedChange({ filePath: "src/b.ts", changeType: "created", callId: "call-3" }),
    ]);
    sidebar.renderChanges();

    const header = changesPanel.children[0].innerHTML;
    expect(header).toContain("3 change(s)");
    expect(header).toContain("2 file(s)");
  });

  it("counts one file once, however the runtime spelled its path", () => {
    const { changesPanel, sidebar } = createHarness();
    sidebar.setChangesState([
      recordedChange({ filePath: "src/a.ts", changeIndex: 0 }),
      recordedChange({ filePath: "src\\a.ts", changeIndex: 1, callId: "call-2" }),
    ]);
    sidebar.renderChanges();

    const header = changesPanel.children[0].innerHTML;
    expect(header).toContain("2 change(s)");
    expect(header).toContain("1 file(s)");
  });

  it("gives every row a Locate button carrying that row's own change", () => {
    const { changesPanel, sidebar } = createHarness();
    sidebar.setChangesState([
      recordedChange({ filePath: "src/a.ts", changeIndex: 0, callId: "call-1" }),
      recordedChange({ filePath: "src/a.ts", changeIndex: 1, callId: "call-2" }),
    ]);
    sidebar.renderChanges();

    const buttons = locateButtons(changeList(changesPanel).innerHTML);
    expect(buttons).toHaveLength(2);
    // The second row must not carry the first row's identity: one file changing
    // twice is the case the whole lookup exists for.
    expect(buttons[0].getAttribute("data-file-path")).toBe("src/a.ts");
    expect(buttons[0].getAttribute("data-change-index")).toBe("0");
    expect(buttons[0].getAttribute("data-call-id")).toBe("call-1");
    expect(buttons[1].getAttribute("data-change-index")).toBe("1");
    expect(buttons[1].getAttribute("data-call-id")).toBe("call-2");
  });

  it("scrolls the stream to that change's card when Locate is clicked", () => {
    const { changesPanel, revealCalls, sidebar } = createHarness();
    sidebar.setChangesState([
      recordedChange({ filePath: "src/a.ts", changeIndex: 0, callId: "call-1" }),
      recordedChange({ filePath: "src/a.ts", changeIndex: 1, callId: "call-2" }),
    ]);
    sidebar.renderChanges();

    const list = changeList(changesPanel);
    list.dispatch("click", { target: locateButtons(list.innerHTML)[1] });

    // The second change, not the file's first card: the row names the change it
    // came from and so must the scroll.
    expect(revealCalls).toEqual([{ filePath: "src/a.ts", callId: "call-2", changeIndex: 1 }]);
  });

  it("sends a row without a call id by path and index instead", () => {
    const { changesPanel, revealCalls, sidebar } = createHarness();
    sidebar.setChangesState([recordedChange({ callId: undefined, changeIndex: undefined })]);
    sidebar.renderChanges();

    const list = changeList(changesPanel);
    list.dispatch("click", { target: locateButtons(list.innerHTML)[0] });

    expect(revealCalls).toEqual([{ filePath: "src/a.ts", callId: undefined, changeIndex: undefined }]);
  });

  it("counts a file whose name collides with an object member", () => {
    const { changesPanel, sidebar } = createHarness();
    // `constructor` and `toString` read as already-seen on a `{}`, which would
    // under-report the count rather than crash.
    sidebar.setChangesState([
      recordedChange({ filePath: "constructor", changeIndex: 0 }),
      recordedChange({ filePath: "toString", changeIndex: 0, callId: "call-2" }),
      recordedChange({ filePath: "__proto__", changeIndex: 0, callId: "call-3" }),
    ]);
    sidebar.renderChanges();

    const header = changesPanel.children[0].innerHTML;
    expect(header).toContain("3 change(s)");
    expect(header).toContain("3 file(s)");
  });
});

// ── Changes panel grouped by turn ──

/** One turn's group as `renderChanges` drew it: header first, rows second. */
interface DrawnGroup {
  group: FakeElement;
  header: FakeElement;
  items: FakeElement;
}

/** The groups the panel currently holds, in order. */
function drawnGroups(panel: FakeElement): DrawnGroup[] {
  const list = panel.children[1];
  return list.children
    .filter((child) => child.className.includes("change-turn-group"))
    .map((group) => ({
      group,
      header: group.children[0],
      items: group.children[1],
    }));
}

describe("Changes panel grouped by turn", () => {
  it("draws one section per turn, in the order the turns ran", () => {
    const { changesPanel, sidebar } = createHarness();
    sidebar.setChangesState(
      [
        recordedChange({ filePath: "src/a.ts", turnIndex: 1, changeIndex: 0 }),
        recordedChange({ filePath: "src/b.ts", turnIndex: 2, changeIndex: 0, callId: "call-2" }),
        recordedChange({ filePath: "src/c.ts", turnIndex: 2, changeIndex: 0, callId: "call-3" }),
      ],
      [
        { index: 1, label: "first prompt" },
        { index: 2, label: "second prompt" },
      ],
    );
    sidebar.renderChanges();

    const groups = drawnGroups(changesPanel);
    expect(groups).toHaveLength(2);
    expect(groups[0].header.innerHTML).toContain("Turn 1");
    expect(groups[0].header.innerHTML).toContain("first prompt");
    expect(groups[1].header.innerHTML).toContain("Turn 2");
    expect(groups[1].header.innerHTML).toContain("second prompt");
    // Each turn owns its own rows, and the header counts only those.
    expect(groups[0].items.innerHTML).toContain("src/a.ts");
    expect(groups[0].items.innerHTML).not.toContain("src/b.ts");
    expect(groups[1].items.innerHTML).toContain("src/b.ts");
    expect(groups[1].items.innerHTML).toContain("src/c.ts");
    expect(groups[1].header.innerHTML).toContain("2 change(s)");
    // The header still reads the whole session.
    expect(changesPanel.children[0].innerHTML).toContain("3 change(s)");
  });

  it("skips a turn that recorded no changes, keeping the others' numbering", () => {
    const { changesPanel, sidebar } = createHarness();
    sidebar.setChangesState(
      [recordedChange({ filePath: "src/a.ts", turnIndex: 3, changeIndex: 0 })],
      [
        { index: 1, label: "no files touched" },
        { index: 2, label: "neither did this one" },
        { index: 3, label: "this one did" },
      ],
    );
    sidebar.renderChanges();

    const groups = drawnGroups(changesPanel);
    expect(groups).toHaveLength(1);
    // "Turn 3" still means the third turn of the conversation.
    expect(groups[0].header.innerHTML).toContain("Turn 3");
  });

  it("draws an empty group for a turn whose commands left nothing to list", () => {
    // A command's own changes are rows like any other record, so a turn that
    // lists nothing but ran commands keeps its group and nothing else: no note,
    // no explanation. The header's ordinal is what still ties it to the
    // conversation.
    const { changesPanel, sidebar } = createHarness();
    sidebar.setChangesState(
      [recordedChange({ filePath: "src/a.ts", turnIndex: 2, changeIndex: 0 })],
      [
        { index: 1, label: "ran a script", shellCommands: 3 },
        { index: 2, label: "used the file tools" },
      ],
    );
    sidebar.renderChanges();

    const groups = drawnGroups(changesPanel);
    expect(groups).toHaveLength(2);
    expect(groups[0].header.innerHTML).toContain("Turn 1");
    expect(groups[0].items.innerHTML).toBe("");
  });

  it("says nothing about itself, in the header or in a turn's rows", () => {
    // The panel used to carry a paragraph about what it could and could not
    // list. Each clause described a limitation that is gone, so there is no
    // wording left anywhere: the rows are the record.
    const { changesPanel, sidebar } = createHarness();
    sidebar.setChangesState(
      [recordedChange({ filePath: "src/a.ts", turnIndex: 3, changeIndex: 0 })],
      [
        { index: 1, label: "ran a script", shellCommands: 2 },
        { index: 2, label: "ran another", shellCommands: 1 },
        { index: 3, label: "used the file tools" },
      ],
    );
    sidebar.renderChanges();

    const panel = changesPanel.innerHTML;
    expect(panel).not.toContain('class="change-panel-hint"');
    expect(panel).not.toContain('class="change-turn-note"');
  });

  it("lists a command's own changes with nothing said beside them", () => {
    // Both provenances draw the same kind of row. A command count next to a
    // complete list was the stand-in for rows that were missing, and it is
    // gone.
    const { changesPanel, sidebar } = createHarness();
    sidebar.setChangesState(
      [
        recordedChange({
          filePath: "out/result.json",
          turnIndex: 1,
          changeIndex: 0,
          fromCommand: true,
        }),
      ],
      [{ index: 1, label: "ran a script", shellCommands: 2 }],
    );
    sidebar.renderChanges();

    const groups = drawnGroups(changesPanel);
    expect(groups).toHaveLength(1);
    expect(groups[0].items.innerHTML).toContain("out/result.json");
    expect(groups[0].items.innerHTML).not.toContain('class="change-turn-note"');
  });

  it("still draws the panel, not the empty state, for a scripted session", () => {
    // No records anywhere, and a turn that ran commands: an empty group is a
    // truer answer about this session than "no file changes".
    const { changesPanel, sidebar } = createHarness();
    sidebar.setChangesState(
      [],
      [{ index: 1, label: "edited files with a script", shellCommands: 1 }],
    );
    sidebar.renderChanges();

    expect(changesPanel.innerHTML).not.toContain("work-empty");
    expect(drawnGroups(changesPanel)).toHaveLength(1);
  });

  it("leaves a turn that neither changed nor scripted anything out", () => {
    const { changesPanel, sidebar } = createHarness();
    sidebar.setChangesState(
      [recordedChange({ filePath: "src/a.ts", turnIndex: 2, changeIndex: 0 })],
      [
        { index: 1, label: "nothing here" },
        { index: 2, label: "this one changed a file" },
      ],
    );
    sidebar.renderChanges();

    const groups = drawnGroups(changesPanel);
    expect(groups).toHaveLength(1);
    expect(groups[0].header.innerHTML).toContain("Turn 2");
  });

  it("tells an unlabelled turn apart without inventing words for it", () => {
    const { changesPanel, sidebar } = createHarness();
    // A turn the runtime started on its own: the client never saw the prompt.
    sidebar.setChangesState(
      [recordedChange({ turnIndex: 1, changeIndex: 0 })],
      [{ index: 1, label: "" }],
    );
    sidebar.renderChanges();

    const header = drawnGroups(changesPanel)[0].header;
    expect(header.innerHTML).toContain("Turn 1");
    expect(header.innerHTML).not.toContain('class="change-turn-preview"');
  });

  it("keeps every row's own identity inside its group", () => {
    const { changesPanel, sidebar } = createHarness();
    sidebar.setChangesState(
      [
        recordedChange({ filePath: "src/a.ts", turnIndex: 1, changeIndex: 0, callId: "call-1" }),
        recordedChange({ filePath: "src/a.ts", turnIndex: 2, changeIndex: 1, callId: "call-2" }),
      ],
      [
        { index: 1, label: "first" },
        { index: 2, label: "second" },
      ],
    );
    sidebar.renderChanges();

    const groups = drawnGroups(changesPanel);
    const first = locateButtons(groups[0].items.innerHTML);
    const second = locateButtons(groups[1].items.innerHTML);
    expect(first[0].getAttribute("data-call-id")).toBe("call-1");
    expect(first[0].getAttribute("data-change-index")).toBe("0");
    // The earlier turn's row must not adopt the later turn's diff: the whole
    // reason a change carries its own index.
    expect(second[0].getAttribute("data-call-id")).toBe("call-2");
    expect(second[0].getAttribute("data-change-index")).toBe("1");
  });

  it("folds a turn shut, and leaves it shut across a re-render", () => {
    const { changesPanel, sidebar } = createHarness();
    const turns = [
      { index: 1, label: "first" },
      { index: 2, label: "second" },
    ];
    const changes = [
      recordedChange({ filePath: "src/a.ts", turnIndex: 1, changeIndex: 0 }),
      recordedChange({ filePath: "src/b.ts", turnIndex: 2, changeIndex: 0, callId: "call-2" }),
    ];
    sidebar.setChangesState(changes, turns);
    sidebar.renderChanges();

    const first = drawnGroups(changesPanel)[0];
    // Through the list, like a real click: the handler is delegated there.
    changeList(changesPanel).dispatch("click", { target: first.header });
    expect(first.group.classList.contains("collapsed")).toBe(true);

    // The panel re-renders on every detected change; a folded section that
    // sprang back open each time would be unusable while a turn runs.
    sidebar.renderChanges();
    const redrawn = drawnGroups(changesPanel);
    expect(redrawn[0].group.classList.contains("collapsed")).toBe(true);
    expect(redrawn[1].group.classList.contains("collapsed")).toBe(false);

    // And clicking again unfolds it.
    changeList(changesPanel).dispatch("click", { target: redrawn[0].header });
    expect(redrawn[0].group.classList.contains("collapsed")).toBe(false);
  });

  it("forgets a fold whose turn is no longer listed", () => {
    const { changesPanel, sidebar } = createHarness();
    const turns = [
      { index: 1, label: "first" },
      { index: 2, label: "second" },
    ];
    const changes = [
      recordedChange({ filePath: "src/a.ts", turnIndex: 1, changeIndex: 0 }),
      recordedChange({ filePath: "src/b.ts", turnIndex: 2, changeIndex: 0, callId: "call-2" }),
    ];
    sidebar.setChangesState(changes, turns);
    sidebar.renderChanges();
    const second = drawnGroups(changesPanel)[1];
    changeList(changesPanel).dispatch("click", { target: second.header });
    expect(second.group.classList.contains("collapsed")).toBe(true);

    // The turn's only change is reverted, so its section goes away...
    sidebar.setChangesState([changes[0]], [turns[0]]);
    sidebar.renderChanges();
    expect(drawnGroups(changesPanel)).toHaveLength(1);

    // ...and when the turn comes back, it comes back open. A fold belongs to a
    // section on screen, and this one was off screen in between.
    sidebar.setChangesState(changes, turns);
    sidebar.renderChanges();
    expect(drawnGroups(changesPanel)[1].group.classList.contains("collapsed")).toBe(false);
  });

  it("stores one diff per change, however often the panel re-renders", () => {
    const { changesPanel, diffStore, sidebar } = createHarness();
    sidebar.setChangesState(
      [
        recordedChange({ filePath: "src/a.ts", turnIndex: 1, changeIndex: 0, callId: "call-1" }),
        recordedChange({ filePath: "src/b.ts", turnIndex: 1, changeIndex: 0, callId: "call-2" }),
      ],
      [{ index: 1, label: "first" }],
    );

    sidebar.renderChanges();
    sidebar.renderChanges();
    sidebar.renderChanges();

    // The panel now holds every turn of a session, so a key minted per render
    // would leave a full copy of the session's diffs behind on each one.
    expect(diffStore.size).toBe(2);
    expect(changesPanel.children.length).toBe(2);
  });

  it("opens each row's own diff, even when two rows share a call id", () => {
    const { changesPanel, postMessages, sidebar } = createHarness();
    // One call reporting changes to two files, both at index 0 — the payload
    // shape a key built from the call id alone would collapse, handing the
    // first row the second row's patch.
    sidebar.setChangesState(
      [
        recordedChange({
          filePath: "src/a.ts",
          turnIndex: 1,
          changeIndex: 0,
          callId: "call-1",
          diff: "diff --git a/src/a.ts",
        }),
        recordedChange({
          filePath: "src/z.ts",
          turnIndex: 1,
          changeIndex: 0,
          callId: "call-1",
          diff: "diff --git a/src/z.ts",
        }),
      ],
      [{ index: 1, label: "first" }],
    );
    sidebar.renderChanges();

    // Both rows are in the first turn's group; the Diff action is delegated
    // from the list, so the click is dispatched there like a real one.
    const buttons = diffButtons(drawnGroups(changesPanel)[0].items.innerHTML);
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      changeList(changesPanel).dispatch("click", { target: button });
    }

    const opened = postMessages.filter((m) => m.type === "openDiff");
    expect(opened.map((m) => m.diff)).toEqual([
      "diff --git a/src/a.ts",
      "diff --git a/src/z.ts",
    ]);
  });

  it("still draws one flat list when no turn grouping is published", () => {
    const { changesPanel, sidebar } = createHarness();
    // An older host, or a caller that only publishes the change list: the
    // rows must still be there, ungrouped.
    sidebar.setChangesState([recordedChange({ filePath: "src/a.ts", changeIndex: 0 })]);
    sidebar.renderChanges();

    const list = changesPanel.children[1];
    expect(list.innerHTML).toContain("src/a.ts");
    expect(drawnGroups(changesPanel)).toHaveLength(0);
  });
});

// ── The seam: the extension's payload, drawn by the panel ──

/** Two turns, each creating one file through the shape current TUI write tools
 *  persist (`metadata.mutation`). */
function twoTurnThreadDetail() {
  const mutation = (itemId: string, toolUseId: string, path: string) => ({
    id: itemId,
    kind: "tool_call",
    summary: `write: Successfully wrote 1 byte to ${path}`,
    detail: `Successfully wrote 1 byte to ${path}`,
    status: "completed",
    metadata: {
      tool_use_id: toolUseId,
      tool_name: "write",
      event: "file.mutation",
      mutation: {
        diff: [
          `diff --git a/${path} b/${path}`,
          "--- /dev/null",
          `+++ b/${path}`,
          "@@ -0,0 +1 @@",
          "+hello",
        ].join("\n"),
        files: [{ path, outcome: "created" }],
        renames: [],
      },
    },
  });
  return {
    latest_seq: 9,
    thread: { id: "thread-1", model: "deepseek-v4-pro" },
    turns: [
      {
        id: "turn-1",
        input_summary: "create the first file",
        created_at: "2026-09-18T10:00:00Z",
        ended_at: "2026-09-18T10:00:02Z",
        status: "completed",
        item_ids: ["u1", "t1", "a1"],
      },
      {
        id: "turn-2",
        input_summary: "now the second one",
        created_at: "2026-09-18T10:05:00Z",
        ended_at: "2026-09-18T10:05:02Z",
        status: "completed",
        item_ids: ["u2", "t2", "a2"],
      },
    ],
    items: [
      { id: "u1", kind: "user_message", summary: "create the first file", detail: "create the first file", status: "completed" },
      mutation("t1", "tool-1", "src/first.ts"),
      { id: "a1", kind: "agent_message", summary: "Done", detail: "Done", status: "completed", metadata: null },
      { id: "u2", kind: "user_message", summary: "now the second one", detail: "now the second one", status: "completed" },
      mutation("t2", "tool-2", "src/second.ts"),
      { id: "a2", kind: "agent_message", summary: "Done again", detail: "Done again", status: "completed", metadata: null },
    ],
  };
}

describe("Changes panel drawn from the extension's own payload", () => {
  it("shows a two-turn session as two groups, with each turn's changes under it", async () => {
    // The point of this test is the seam: the field names the provider
    // publishes and the ones the panel reads are separately spelled out, and
    // both halves are string-built code that no type checks across. Only a real
    // payload rendered by the real panel can catch a drift between them.
    const { ChatProvider } = await import("../../src/chat-provider");
    const api = {
      bindEngine: vi.fn(),
      getThreadDetail: vi.fn(async () => twoTurnThreadDetail()),
      listSnapshots: vi.fn(async () => []),
    };
    const provider = new ChatProvider({} as never, {} as never, api as never);
    const posted: Record<string, any>[] = [];
    provider.postMessage = (message: unknown) => {
      posted.push(message as Record<string, any>);
    };

    await (provider as unknown as { loadHistory(id?: string): Promise<number> }).loadHistory("thread-1");

    const payload = posted.filter((m) => m.type === "changesState").pop();
    expect(payload).toBeDefined();
    expect(payload?.changes).toHaveLength(2);

    const { changesPanel, sidebar } = createHarness();
    sidebar.setChangesState(payload?.changes, payload?.turns);
    sidebar.renderChanges();

    const groups = drawnGroups(changesPanel);
    expect(groups).toHaveLength(2);
    expect(groups[0].header.innerHTML).toContain("create the first file");
    expect(groups[0].items.innerHTML).toContain("src/first.ts");
    expect(groups[1].header.innerHTML).toContain("now the second one");
    expect(groups[1].items.innerHTML).toContain("src/second.ts");
    // Neither turn is hiding behind the other: this is the report that started
    // the change — the panel showed only the most recent turn.
    expect(changesPanel.children[0].innerHTML).toContain("2 change(s)");
    expect(changesPanel.children[0].innerHTML).toContain("2 file(s)");
  });
});

describe("Changes panel Diff availability", () => {
  /** A change whose size is known but whose patch could not be rebuilt: the
   *  runtime issued no diff for it and the file has moved on since. */
  function unpatchableChange(overrides: Record<string, unknown> = {}) {
    return recordedChange({
      diff: undefined,
      changeIndex: undefined,
      addedLines: 4,
      removedLines: 2,
      turnIndex: 1,
      ...overrides,
    });
  }

  it("tells the reader why a change it cannot show has no patch", () => {
    const { changesPanel, postMessages, sidebar } = createHarness();
    sidebar.setChangesState([unpatchableChange()], [{ index: 1, label: "first" }]);
    sidebar.renderChanges();

    const items = drawnGroups(changesPanel)[0].items;
    const [button] = diffButtons(items.innerHTML);
    expect(button).toBeTruthy();
    // The action is drawn, marked unavailable, and carries the reason — a row
    // showing +4 -2 with no Diff at all read as a missing button.
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("data-disabled")).toBe("true");
    expect(button.getAttribute("data-tooltip")).toContain("changed since this edit");
    // The counts stay: they describe the edit itself.
    expect(items.innerHTML).toContain("+4");
    expect(items.innerHTML).toContain("-2");

    // And pressing it asks the host for nothing — there is no patch to open.
    changeList(changesPanel).dispatch("click", { target: button });
    expect(postMessages.filter((message) => message.type === "openDiff")).toEqual([]);
  });

  it("still offers a real Diff, and still opens it, when the patch is there", () => {
    const { changesPanel, postMessages, sidebar } = createHarness();
    sidebar.setChangesState([recordedChange({ diff: "diff --git a/src/a.ts", turnIndex: 1 })], [
      { index: 1, label: "first" },
    ]);
    sidebar.renderChanges();

    const [button] = diffButtons(drawnGroups(changesPanel)[0].items.innerHTML);
    expect(button.getAttribute("aria-disabled")).toBeNull();
    changeList(changesPanel).dispatch("click", { target: button });
    expect(postMessages.filter((message) => message.type === "openDiff")).toHaveLength(1);
  });

  it("shows no Diff for a change with neither a patch nor counts to report", () => {
    const { changesPanel, sidebar } = createHarness();
    sidebar.setChangesState(
      [
        recordedChange({
          diff: undefined,
          changeIndex: undefined,
          addedLines: 0,
          removedLines: 0,
          turnIndex: 1,
        }),
      ],
      [{ index: 1, label: "first" }],
    );
    sidebar.renderChanges();

    expect(diffButtons(drawnGroups(changesPanel)[0].items.innerHTML)).toHaveLength(0);
  });
});

describe("Changes panel keeps every row visible", () => {
  it("falls back to the flat list when a change belongs to no published group", () => {
    const { changesPanel, sidebar } = createHarness();
    // A host that names turns but leaves one change unmarked. Grouping it
    // anyway would drop that row from the panel without saying so.
    sidebar.setChangesState(
      [
        recordedChange({ filePath: "src/a.ts", turnIndex: 1, changeIndex: 0 }),
        recordedChange({ filePath: "src/orphan.ts", changeIndex: 0, callId: "call-2" }),
      ],
      [{ index: 1, label: "first" }],
    );
    sidebar.renderChanges();

    const list = changesPanel.children[1];
    expect(list.innerHTML).toContain("src/a.ts");
    expect(list.innerHTML).toContain("src/orphan.ts");
  });

  it("falls back to the flat list when a change outlives its group", () => {
    const { changesPanel, sidebar } = createHarness();
    sidebar.setChangesState(
      [recordedChange({ filePath: "src/a.ts", turnIndex: 4, changeIndex: 0 })],
      [{ index: 1, label: "first" }],
    );
    sidebar.renderChanges();

    expect(changesPanel.children[1].innerHTML).toContain("src/a.ts");
  });
});

describe("Activity section visibility", () => {
  // The roster itself, not a copy: a section added to the panel is covered
  // by every one of these tests without a second list to keep in step.
  const ALL = ACTIVITY_SECTION_KEYS;

  it("shows every section until the reader hides one", () => {
    const { sections, activityEmpty } = createHarness();

    for (const key of ALL) {
      expect(sections[key].classList.contains("hidden")).toBe(false);
    }
    // The note that stands in for an empty Activity tab stays out of the way
    // while there is something on it.
    expect(activityEmpty.classList.contains("visible")).toBe(false);
  });

  it("hides a section, and writes the choice down for the next load", () => {
    const { sections, sidebar, storage } = createHarness();

    sidebar.setActivitySectionVisible("fleet", false);

    expect(sections.fleet.classList.contains("hidden")).toBe(true);
    expect(sections.work.classList.contains("hidden")).toBe(false);
    expect(sidebar.getHiddenActivitySections()).toEqual(["fleet"]);
    expect(storage.getItem("codewhale:activitySections")).toBe('["fleet"]');
  });

  it("brings a hidden section back and clears it from the store", () => {
    const { sections, sidebar, storage } = createHarness();

    sidebar.setActivitySectionVisible("fleet", false);
    sidebar.setActivitySectionVisible("fleet", true);

    expect(sections.fleet.classList.contains("hidden")).toBe(false);
    expect(storage.getItem("codewhale:activitySections")).toBe("[]");
  });

  it("paints the reader's earlier choice on the next load", () => {
    const { sections, activityEmpty } = createHarness({
      storage: { "codewhale:activitySections": '["tasks","agents"]' },
    });

    expect(sections.tasks.classList.contains("hidden")).toBe(true);
    expect(sections.agents.classList.contains("hidden")).toBe(true);
    expect(sections.work.classList.contains("hidden")).toBe(false);
    expect(activityEmpty.classList.contains("visible")).toBe(false);
  });

  it("says where the sections went once the last one is hidden", () => {
    const { sections, sidebar, activityEmpty } = createHarness();

    for (const key of ALL) sidebar.setActivitySectionVisible(key, false);

    for (const key of ALL) {
      expect(sections[key].classList.contains("hidden")).toBe(true);
    }
    // The picker is the way back and lives in the hint row, above the sections,
    // so hiding every section must not hide the control that restores them.
    expect(activityEmpty.classList.contains("visible")).toBe(true);
  });

  it("ignores a stored value it cannot read", () => {
    const { sections } = createHarness({
      storage: { "codewhale:activitySections": "{ not json" },
    });

    for (const key of ALL) {
      expect(sections[key].classList.contains("hidden")).toBe(false);
    }
  });

  it("ignores a stored section name this build does not know", () => {
    const { sections } = createHarness({
      storage: { "codewhale:activitySections": '["objectives","fleet"]' },
    });

    // A section shipped later starts visible rather than hidden by a preference
    // written before it existed.
    expect(sections.work.classList.contains("hidden")).toBe(false);
    expect(sections.fleet.classList.contains("hidden")).toBe(true);
  });

  it("opens the picker from the gear and hides from its checkbox", () => {
    const { activityToggle, activityPicker, sections } = createHarness();

    activityToggle.dispatch("click", { stopPropagation: () => {} });
    expect(activityPicker.classList.contains("open")).toBe(true);
    // Every section is listed, the hidden ones included — otherwise a hidden
    // section could never be found again.
    for (const key of ALL) {
      expect(activityPicker.innerHTML).toContain(`data-activity-section="${key}"`);
    }
    // Labelled with the same words as the section headers it governs: the
    // Changes section is "Changes", not the Changes panel's "File Changes".
    expect(activityPicker.innerHTML).toContain(">Changes<");
    expect(activityPicker.innerHTML).not.toContain("File Changes");

    activityPicker.dispatch("change", {
      target: {
        getAttribute: (name: string) =>
          name === "data-activity-section" ? "agents" : null,
        checked: false,
      },
    });

    expect(sections.agents.classList.contains("hidden")).toBe(true);
    // The rows are rebuilt from the store, not from the click that just landed.
    expect(activityPicker.innerHTML).toContain('data-activity-section="work" checked');
    expect(activityPicker.innerHTML).not.toContain('data-activity-section="agents" checked');

    activityToggle.dispatch("click", { stopPropagation: () => {} });
    expect(activityPicker.classList.contains("open")).toBe(false);
  });
});

/** One saved session as `GET /v1/sessions` hands it over. */
function savedSession(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title: `Session ${id}`,
    created_at: "2026-09-01T00:00:00Z",
    updated_at: "2026-09-17T00:00:00Z",
    message_count: 4,
    total_tokens: 0,
    model: "deepseek-v4-pro",
    workspace: "/w",
    mode: "agent",
    ...overrides,
  };
}

describe("session rail fork families", () => {
  it("draws a branch under the session it was cut from, not beside it", () => {
    const { sessionRail, sidebar } = createHarness();
    // The engine lists by recency, so a branch arrives ahead of its source:
    // painting that order is what left two identically-titled rows side by
    // side with nothing saying which came from which.
    sidebar.setSessions([
      savedSession("child", {
        parent_session_id: "parent",
        updated_at: "2026-09-18T00:00:00Z",
        forked_from_message_count: 6,
      }),
      savedSession("parent"),
    ]);

    sidebar.renderSessions();

    expect(sessionRailOrder(sessionRail)).toEqual(["0:parent", "1:child"]);
    const child = sessionRail.querySelector('[data-session-id="child"]')!;
    expect(child.className).toContain("session-fork-child");
    // The branch inherits the source's first user message, so the engine
    // derives the same title for both; the chevron is what tells them apart.
    expect(child.children[0].children.map((c) => c.textContent).join("")).toBe("↳Session child");
    const badge = child.querySelector(".session-fork-badge")!;
    expect(badge.textContent).toBe("Fork");
    // The badge names the source and how much of it the branch kept.
    expect(badge.title).toContain("Session parent");
    expect(badge.title).toContain("6");
    // The source carries no badge of its own: it is the row the chevron points
    // away from.
    expect(
      sessionRail.querySelector('[data-session-id="parent"]')!.querySelector(".session-fork-badge"),
    ).toBeNull();
  });

  it("sorts a family where its newest member sorts", () => {
    const { sessionRail, sidebar } = createHarness();
    sidebar.setSessions([
      savedSession("parent", { updated_at: "2026-09-17T00:00:00Z" }),
      savedSession("other", { updated_at: "2026-09-18T00:00:00Z" }),
      savedSession("child", { parent_session_id: "parent", updated_at: "2026-09-19T00:00:00Z" }),
    ]);

    sidebar.renderSessions();

    // The branch is the newest row in the store, so the family it belongs to
    // is what moves to the top — with the source leading it, not the branch.
    expect(sessionRailOrder(sessionRail)).toEqual(["0:parent", "1:child", "0:other"]);
  });

  it("keeps a branch whose source is not in the list, and says so", () => {
    const { sessionRail, sidebar } = createHarness();
    sidebar.setSessions([savedSession("child", { parent_session_id: "parent-abcdef123" })]);

    sidebar.renderSessions();

    // A search query, the workspace toggle or a deletion can leave the source
    // out of the list; none of them is a reason to drop the row itself.
    expect(sessionRailOrder(sessionRail)).toEqual(["0:child"]);
    const child = sessionRail.querySelector('[data-session-id="child"]')!;
    expect(child.className).not.toContain("session-fork-child");
    expect(child.querySelector(".session-fork-origin")!.textContent).toContain("parent-a");
    expect(child.querySelector(".session-fork-badge")).toBeTruthy();
  });

  it("draws a branch of a branch one level deeper", () => {
    const { sessionRail, sidebar } = createHarness();
    sidebar.setSessions([
      savedSession("grandchild", { parent_session_id: "child" }),
      savedSession("child", { parent_session_id: "parent" }),
      savedSession("parent"),
    ]);

    sidebar.renderSessions();

    expect(sessionRailOrder(sessionRail)).toEqual(["0:parent", "1:child", "2:grandchild"]);
  });

  it("leaves a session with nothing to nest exactly as it was", () => {
    const { sessionRail, sidebar } = createHarness();
    sidebar.setSessions([savedSession("plain")]);

    sidebar.renderSessions();

    expect(sessionRailOrder(sessionRail)).toEqual(["0:plain"]);
    expect(sessionRail.children).toHaveLength(1);
    expect(sessionRail.querySelector(".session-forks")).toBeNull();
    expect(sessionRail.querySelector(".session-fork-badge")).toBeNull();
    expect(sessionRail.querySelector(".session-fork-origin")).toBeNull();
  });

  it("keeps both rows on the rail when the recorded lineage loops", () => {
    const { sessionRail, sidebar } = createHarness();
    // A corrupted pair naming each other as its source must not attach every
    // row to another one and leave the rail with no root to draw.
    sidebar.setSessions([
      savedSession("a", { parent_session_id: "b" }),
      savedSession("b", { parent_session_id: "a" }),
    ]);

    sidebar.renderSessions();

    const drawn = sessionRailOrder(sessionRail).map((entry) => entry.split(":")[1]);
    expect(drawn.sort()).toEqual(["a", "b"]);
  });

  it("draws ids that collide with Object.prototype instead of swallowing them", () => {
    const { sessionRail, sidebar } = createHarness();
    // Session ids are the engine's, but nothing guarantees they are safe as
    // plain object keys: a map built with `{}` swallows the write for an id of
    // "__proto__" and the row disappears from the rail.
    sidebar.setSessions([
      savedSession("__proto__"),
      savedSession("constructor", { parent_session_id: "__proto__" }),
    ]);

    sidebar.renderSessions();

    expect(sessionRailOrder(sessionRail)).toEqual(["0:__proto__", "1:constructor"]);
  });

  it("re-renders a family without duplicating its rows or its group", () => {
    const { sessionRail, sidebar } = createHarness();
    sidebar.setSessions([
      savedSession("parent"),
      savedSession("child", { parent_session_id: "parent" }),
      savedSession("other"),
    ]);

    // Every session-list message repaints the rail, so this is the normal path
    // rather than an edge case — and the nested group is new state that has to
    // be cleared with the rows.
    sidebar.renderSessions();
    sidebar.renderSessions();

    expect(sessionRailOrder(sessionRail)).toEqual(["0:parent", "1:child", "0:other"]);
    expect(sessionRail.querySelectorAll(".session-forks")).toHaveLength(1);
  });

  it("still loads and deletes a row drawn as a branch", () => {
    const { sessionRail, sidebar, postMessages } = createHarness();
    sidebar.setSessions([
      savedSession("parent"),
      savedSession("child", { parent_session_id: "parent" }),
    ]);
    sidebar.renderSessions();

    const child = sessionRail.querySelector('[data-session-id="child"]')!;
    child.dispatch("click", { stopPropagation: () => {} });
    expect(postMessages).toContainEqual({ type: "loadSession", sessionId: "child" });

    const del = child.querySelector(".session-delete-btn")!;
    del.dispatch("click", { stopPropagation: () => {} });
    expect(postMessages).toContainEqual({
      type: "deleteSession",
      sessionId: "child",
      sessionTitle: "Session child",
    });
  });
});

/** One thread row, found the way a reader finds it: by the thread it names. */
function threadRow(rail: FakeElement, id: string): FakeElement {
  return rail.querySelector(`.thread-item[data-thread-id="${id}"]`)!;
}
/** A session the retention window archived, as the engine lists it once
 *  `include_archived` asks for it: the flag is present only when true. */
function archivedSession(id: string, overrides: Record<string, unknown> = {}) {
  return savedSession(id, { archived: true, ...overrides });
}

describe("session rail archive filter", () => {
  it("marks archived rows so retired history is not read as the current set", () => {
    const { sessionRail, sidebar } = createHarness();
    sidebar.setSessions([savedSession("live"), archivedSession("old")]);
    sidebar.setShowArchivedSessions(true);

    sidebar.renderSessions();

    // Both rows are listed — that is what the toggle bought — so the badge is
    // the only thing saying which of them the engine has retired.
    expect(sessionRailOrder(sessionRail)).toEqual(["0:live", "0:old"]);
    const old = sessionRail.querySelector('[data-session-id="old"]')!;
    expect(old.className).toContain("session-archived");
    expect(old.querySelector(".session-archived-badge")!.textContent).toBe("Archived");
    // The badge says what archiving cost: nothing beyond the filter.
    expect(old.querySelector(".session-archived-badge")!.title).toContain("continues");

    const live = sessionRail.querySelector('[data-session-id="live"]')!;
    expect(live.className).not.toContain("session-archived");
    expect(live.querySelector(".session-archived-badge")).toBeNull();
  });

  it("names the archive toggle by the action it performs, and shows its state", () => {
    const { archiveToggle, sidebar } = createHarness();
    sidebar.setShowArchivedSessions(false);

    sidebar.renderSessions();

    // An empty rail is the symptom this control exists for, so the control
    // says what it would do rather than naming a filter the reader cannot see.
    expect(archiveToggle.title).toBe("Show archived sessions");
    expect(archiveToggle.getAttribute("aria-pressed")).toBe("false");
    expect(archiveToggle.style.opacity).toBe("0.5");

    sidebar.setShowArchivedSessions(true);
    sidebar.renderSessions();

    expect(archiveToggle.title).toBe("Hide archived sessions");
    expect(archiveToggle.getAttribute("aria-pressed")).toBe("true");
    expect(archiveToggle.style.opacity).toBe("1");
  });

  it("carries the search query with the toggle, so the box and the list agree", () => {
    const { archiveToggle, sidebar, postMessages } = createHarness();
    sidebar.setSessionSearchQuery("deploy");

    archiveToggle.dispatch("click", { stopPropagation: () => {} });

    // The extension re-runs *this* query with the other archive filter; a bare
    // refresh would answer with the whole store while the box still read
    // "deploy", and the two would disagree until the next keystroke.
    expect(postMessages).toContainEqual({ type: "toggleArchivedSessions", query: "deploy" });
  });

  it("answers Enter and Space on the toggle, being a button the reader can reach", () => {
    const { archiveToggle, sidebar, postMessages } = createHarness();
    sidebar.setSessionSearchQuery("deploy");
    // role="button" is a promise to the keyboard: a span that only answers a
    // click is half an affordance, and the agent chip in the same panel makes
    // the same bargain.
    const prevented: boolean[] = [];
    const key = (k: string) => archiveToggle.dispatch("keydown", {
      key: k,
      preventDefault: () => prevented.push(true),
    });

    key("Enter");
    key(" ");
    key("a");

    expect(postMessages.filter((m) => m.type === "toggleArchivedSessions")).toEqual([
      { type: "toggleArchivedSessions", query: "deploy" },
      { type: "toggleArchivedSessions", query: "deploy" },
    ]);
    // A key it does not answer must not swallow the event: other handlers, and
    // the browser's own defaults, still get it.
    expect(prevented).toHaveLength(2);
  });

  it("keeps an archived row usable: it still opens, and still nests as a branch", () => {
    const { sessionRail, sidebar, postMessages } = createHarness();
    // Archiving is a listing filter, never a read restriction — the engine
    // answers `GET /v1/sessions/{id}` and resumes the thread the same way. A
    // row that opened differently would be the bug, so the row is clicked
    // here rather than only inspected.
    sidebar.setSessions([
      archivedSession("source"),
      archivedSession("branch", { parent_session_id: "source" }),
    ]);
    sidebar.setShowArchivedSessions(true);

    sidebar.renderSessions();

    // The two markers compose: a branch of an archived source is both.
    expect(sessionRailOrder(sessionRail)).toEqual(["0:source", "1:branch"]);
    const branch = sessionRail.querySelector('[data-session-id="branch"]')!;
    expect(branch.className).toContain("session-fork-child");
    expect(branch.className).toContain("session-archived");

    branch.dispatch("click", { stopPropagation: () => {} });
    expect(postMessages).toContainEqual({ type: "loadSession", sessionId: "branch" });
  });
});

describe("thread rail branch lineage", () => {
  it("says inline which conversation a live thread was branched from", () => {
    const { rail, sidebar } = createHarness();
    sidebar.setSessions([
      savedSession("sess-source", { title: "Tidy the login flow" }),
      savedSession("sess-branch", {
        title: "Tidy the login flow",
        parent_session_id: "sess-source",
        forked_from_message_count: 6,
      }),
    ]);
    sidebar.setThreads([{ ...threadSummary("thr-branch"), session_id: "sess-branch" }]);

    sidebar.renderThreads();

    const line = threadRow(rail, "thr-branch").querySelector(".thread-fork-origin")!;
    expect(line.textContent).toBe("Branched from “Tidy the login flow”");
    // How much the source held at the cut is the detail, not the headline.
    expect(line.title).toContain("6");
  });

  it("names the source by its live thread when the rail holds it", () => {
    const { rail, sidebar } = createHarness();
    sidebar.setSessions([
      savedSession("sess-source", { title: "Saved words" }),
      savedSession("sess-branch", { parent_session_id: "sess-source" }),
    ]);
    sidebar.setThreads([
      { ...threadSummary("thr-branch"), session_id: "sess-branch" },
      { ...threadSummary("thr-source"), title: "Live words", session_id: "sess-source" },
    ]);

    sidebar.renderThreads();

    // The row a reader can click is the one that should be named.
    const branch = threadRow(rail, "thr-branch");
    expect(branch.querySelector(".thread-fork-origin")!.textContent).toBe(
      "Branched from “Live words”",
    );
    // The source is a conversation in its own right, not a branch of anything.
    expect(threadRow(rail, "thr-source").querySelector(".thread-fork-origin")).toBeNull();
  });

  it("falls back to the id when the source is in neither listing", () => {
    const { rail, sidebar } = createHarness();
    sidebar.setSessions([
      savedSession("sess-branch", { parent_session_id: "sess-gone-9f8e7d6c" }),
    ]);
    sidebar.setThreads([{ ...threadSummary("thr-branch"), session_id: "sess-branch" }]);

    sidebar.renderThreads();

    const line = threadRow(rail, "thr-branch").querySelector(".thread-fork-origin")!;
    expect(line.textContent).toContain("sess-gon");
    expect(line.textContent).toContain("not in this list");
  });

  it("marks nothing it cannot name", () => {
    const { rail, sidebar } = createHarness();
    sidebar.setSessions([savedSession("sess-plain")]);
    sidebar.setThreads([
      { ...threadSummary("thr-plain"), session_id: "sess-plain" },
      threadSummary("thr-unbound"),
      // An id that names a member of Object.prototype must not be answered by
      // Object's own, which is how a row grows a "Branched from undefined".
      threadSummary("constructor"),
    ]);

    sidebar.renderThreads();

    // A thread that was never branched from anything has no line, and neither
    // has one whose session this client cannot see: a mark that names no
    // source is a claim the rail cannot back.
    expect(threadRow(rail, "thr-plain").querySelector(".thread-fork-origin")).toBeNull();
    expect(threadRow(rail, "thr-unbound").querySelector(".thread-fork-origin")).toBeNull();
    expect(threadRow(rail, "constructor").querySelector(".thread-fork-origin")).toBeNull();
  });

  it("still opens the thread the line is drawn under", () => {
    const { rail, sidebar, postMessages } = createHarness();
    sidebar.setSessions([
      savedSession("sess-source", { title: "Tidy the login flow" }),
      savedSession("sess-branch", { parent_session_id: "sess-source" }),
    ]);
    sidebar.setThreads([{ ...threadSummary("thr-branch"), session_id: "sess-branch" }]);
    sidebar.renderThreads();

    threadRow(rail, "thr-branch").dispatch("click", { stopPropagation: () => {} });

    expect(postMessages).toContainEqual({ type: "loadThread", threadId: "thr-branch" });
  });
});

/** One inventory row as the engine reports it, plus the scope the extension
 *  annotates it with (see utils/skill-scope). */
function skillRowFixture(overrides: Record<string, unknown>) {
  return {
    name: "x",
    description: "",
    path: null,
    enabled: true,
    is_bundled: false,
    invocation: "model+user",
    aliases: [],
    scope: "global",
    ...overrides,
  };
}

/** The group headings the Skills panel is showing, in the order it paints them.
 *  The heading is a fold control now, so its text lives in the label child. */
function groupTitles(panel: FakeElement): string[] {
  return panel
    .querySelectorAll(".skill-group-title")
    .map((head) => head.querySelector(".skill-group-label")?.textContent ?? head.textContent);
}

/** The group keys whose headings the panel is drawing as folded. */
function foldedGroupKeys(panel: FakeElement): string[] {
  return panel
    .querySelectorAll(".skill-group-title.collapsed")
    .map((head) => head.getAttribute("data-skill-group") ?? "");
}

/** The `/name` every painted skill card shows, folded groups included. */
function listedSkillNames(panel: FakeElement): string[] {
  return panel
    .querySelectorAll(".skill-card")
    .map((card) => card.querySelector(".task-title")?.textContent ?? "");
}

/** Membership by the class *attribute*, which is what selector matching in this
 *  stand-in reads. `FakeElement` keeps `classList` as a separate list, and the
 *  panel's group elements are built with `className` — a check that went
 *  through `classList` would be answering about a different value than the
 *  selectors do. */
function hasClass(element: FakeElement, name: string): boolean {
  return element.className.split(/\s+/).filter(Boolean).includes(name);
}

/** The `/name` each *visible* skill card shows. A folded group keeps its cards
 *  in the DOM — the class is what hides them — so visibility is read from the
 *  body rather than from the row's absence. */
function shownSkillNames(panel: FakeElement): string[] {
  return panel
    .querySelectorAll(".skill-group-body")
    .filter((body) => !hasClass(body, "collapsed"))
    .flatMap((body) =>
      body
        .querySelectorAll(".skill-card")
        .map((card) => card.querySelector(".task-title")?.textContent ?? ""),
    );
}

describe("skills panel grouping and search", () => {
  it("groups by project, global, then the engine's bundled set", () => {
    const { sidebar, skillPanel } = createHarness();

    sidebar.renderSkills({
      skills: [
        skillRowFixture({ name: "project-one", scope: "project" }),
        skillRowFixture({ name: "global-one", scope: "global" }),
        skillRowFixture({ name: "bundled-one", is_bundled: true, scope: "global" }),
      ],
    });

    // Built-in is checked before scope, so a bundled copy that lives in the
    // global dir is reported as built-in and never as a user install.
    expect(groupTitles(skillPanel)).toEqual([
      "Project (1)",
      "Global (1)",
      "Built-in (1)",
    ]);
  });

  it("leaves out a group it has no rows for", () => {
    const { sidebar, skillPanel } = createHarness();

    sidebar.renderSkills({ skills: [skillRowFixture({ name: "only" })] });

    expect(groupTitles(skillPanel)).toEqual(["Global (1)"]);
  });

  it("filters rows by name and description as the reader types", () => {
    const { sidebar, skillPanel, postMessages } = createHarness();
    sidebar.renderSkills({
      skills: [
        skillRowFixture({ name: "alpha", description: "writes docs", scope: "project" }),
        skillRowFixture({ name: "beta", description: "runs the test suite", scope: "global" }),
      ],
    });

    const input = skillPanel.querySelector(".skill-search-input")!;
    postMessages.length = 0;
    input.value = "SUITE";
    input.dispatch("input");

    // The filter lives in the webview: it never leaves for the extension.
    expect(postMessages).toEqual([]);
    expect(listedSkillNames(skillPanel)).toEqual(["/beta"]);
    expect(groupTitles(skillPanel)).toEqual(["Global (1)"]);
  });

  it("says so when nothing matches instead of showing an empty list", () => {
    const { sidebar, skillPanel } = createHarness();
    sidebar.renderSkills({ skills: [skillRowFixture({ name: "alpha" })] });

    const input = skillPanel.querySelector(".skill-search-input")!;
    input.value = "nothing-like-this";
    input.dispatch("input");

    expect(listedSkillNames(skillPanel)).toEqual([]);
    expect(skillPanel.querySelectorAll(".work-empty").length).toBe(1);
  });

  it("keeps the typed filter across a refresh from the engine", () => {
    const { sidebar, skillPanel } = createHarness();
    sidebar.renderSkills({
      skills: [
        skillRowFixture({ name: "alpha" }),
        skillRowFixture({ name: "beta" }),
      ],
    });

    const input = skillPanel.querySelector(".skill-search-input")!;
    input.value = "alpha";
    input.dispatch("input");

    // A skill toggle re-reads the list and repaints the panel; the reader's
    // filter has to survive that, so it is kept outside the painted DOM.
    sidebar.renderSkills({
      skills: [
        skillRowFixture({ name: "alpha" }),
        skillRowFixture({ name: "beta" }),
      ],
    });

    expect(skillPanel.querySelector(".skill-search-input")!.value).toBe("alpha");
    expect(listedSkillNames(skillPanel)).toEqual(["/alpha"]);
  });

  it("keeps the no-skills state, without a search box, for an empty inventory", () => {
    const { sidebar, skillPanel } = createHarness();

    sidebar.renderSkills({ skills: [] });

    expect(skillPanel.querySelector(".skill-search-input")).toBeNull();
    expect(skillPanel.querySelectorAll(".work-empty").length).toBe(1);
  });
});

/** The three groups, one skill each, so every heading is drawn. */
function threeGroups() {
  return [
    skillRowFixture({ name: "project-one", scope: "project" }),
    skillRowFixture({ name: "global-one", scope: "global" }),
    skillRowFixture({ name: "bundled-one", is_bundled: true, scope: "global" }),
  ];
}

describe("skills panel install action", () => {
  it("keeps the install action in the toolbar, above the fields it commits", () => {
    const { sidebar, skillPanel, window: win } = createHarness();
    win.__wvApiCapabilities = { skillDetail: true, skillLifecycle: true };

    sidebar.renderSkills({ skills: [skillRowFixture({ name: "alpha" })] });

    // The same toolbar the MCP panel carries: add first and accent-filled,
    // then the quiet refresh — above the form, not inside it.
    const toolbar = skillPanel.querySelector(".task-toolbar")!;
    expect(toolbar.children.map((child) => child.className)).toEqual([
      "task-icon-btn primary",
      "task-icon-btn",
    ]);
    expect(toolbar.children[0].textContent).toBe("+");
    expect(toolbar.children[0].title).toBe("Install");

    const installRow = skillPanel.querySelector(".skill-install-row")!;
    expect(installRow.children.map((child) => child.className)).toEqual([
      "skill-install-input",
      "skill-install-scope",
    ]);
  });

  it("submits the source and scope the reader typed", () => {
    const { sidebar, skillPanel, postMessages, window: win } = createHarness();
    win.__wvApiCapabilities = { skillDetail: true, skillLifecycle: true };
    sidebar.renderSkills({ skills: [] });

    const source = skillPanel.querySelector(".skill-install-input")!;
    const scope = skillPanel.querySelector(".skill-install-scope")!;
    source.value = " github:owner/repo ";
    scope.value = "project";

    postMessages.length = 0;
    skillPanel.querySelector(".task-toolbar")!.children[0].dispatch("click");

    expect(postMessages).toEqual([
      { type: "installSkill", source: "github:owner/repo", scope: "project" },
    ]);
    expect(source.value).toBe("");
  });

  it("greys the install action when the engine has no lifecycle routes", () => {
    const { sidebar, skillPanel, window: win } = createHarness();
    win.__wvApiCapabilities = { skillDetail: true, skillLifecycle: false };

    sidebar.renderSkills({ skills: [] });

    // Disabled rather than absent, exactly like the MCP panel's add: the
    // control keeps its place and its tooltip says what it would do.
    const addBtn = skillPanel.querySelector(".task-toolbar")!.children[0];
    expect(addBtn.disabled).toBe(true);
    expect(skillPanel.querySelector(".skill-install-row")).toBeNull();
  });
});

describe("skills panel group folding", () => {
  it("starts every group open, with nothing stored", () => {
    const { sidebar, skillPanel } = createHarness();

    sidebar.renderSkills({ skills: threeGroups() });

    expect(foldedGroupKeys(skillPanel)).toEqual([]);
    expect(shownSkillNames(skillPanel)).toEqual([
      "/project-one",
      "/global-one",
      "/bundled-one",
    ]);
  });

  it("draws exactly the roster's groups and nothing else", () => {
    const { sidebar, skillPanel } = createHarness();
    sidebar.renderSkills({ skills: threeGroups() });

    // The fold is validated against the roster, so a group drawn under a key
    // that is not in it would fold silently into nothing. Asserting the two
    // lists against each other is what makes that a test failure instead.
    expect(
      skillPanel
        .querySelectorAll(".skill-group-title")
        .map((head) => head.getAttribute("data-skill-group")),
    ).toEqual([...SKILL_GROUP_KEYS]);
  });

  it("folds a group from its heading and writes only the folded keys", () => {
    const { sidebar, skillPanel, storage } = createHarness();
    sidebar.renderSkills({ skills: threeGroups() });

    skillPanel
      .querySelector('[data-skill-group="global"]')!
      .dispatch("click", { stopPropagation: () => {} });

    expect(foldedGroupKeys(skillPanel)).toEqual(["global"]);
    expect(shownSkillNames(skillPanel)).toEqual(["/project-one", "/bundled-one"]);
    // Only the folded key is stored, so a group added later opens by default
    // instead of being folded by a preference that never knew about it.
    expect(storage.getItem("codewhale:skillsCollapsedGroups")).toBe('["global"]');
  });

  it("unfolds a group the heading was clicked on again", () => {
    const { sidebar, skillPanel, storage } = createHarness();
    sidebar.renderSkills({ skills: threeGroups() });

    skillPanel.querySelector('[data-skill-group="global"]')!.dispatch("click", {});
    skillPanel.querySelector('[data-skill-group="global"]')!.dispatch("click", {});

    expect(foldedGroupKeys(skillPanel)).toEqual([]);
    expect(storage.getItem("codewhale:skillsCollapsedGroups")).toBe("[]");
  });

  it("comes back folded in a window that reads the same store", () => {
    const first = createHarness();
    first.sidebar.renderSkills({ skills: threeGroups() });
    first.skillPanel.querySelector('[data-skill-group="project"]')!.dispatch("click", {});
    const stored = first.storage.getItem("codewhale:skillsCollapsedGroups");
    expect(stored).toBe('["project"]');

    // A reload is a fresh IIFE over the same store, with no repaint in
    // between: the fold arrives from the first paint, not from a second one.
    const second = createHarness({ storage: { "codewhale:skillsCollapsedGroups": stored! } });
    second.sidebar.renderSkills({ skills: threeGroups() });

    expect(foldedGroupKeys(second.skillPanel)).toEqual(["project"]);
    expect(shownSkillNames(second.skillPanel)).toEqual(["/global-one", "/bundled-one"]);
  });

  it("keeps the fold across a refresh of the inventory", () => {
    const { sidebar, skillPanel } = createHarness();
    sidebar.renderSkills({ skills: threeGroups() });
    skillPanel.querySelector('[data-skill-group="builtin"]')!.dispatch("click", {});

    // Toggling a skill re-reads the list from the engine and rebuilds the
    // panel; the reader's fold is theirs and has to survive that.
    sidebar.renderSkills({
      skills: [...threeGroups(), skillRowFixture({ name: "new-one", scope: "project" })],
    });

    expect(foldedGroupKeys(skillPanel)).toEqual(["builtin"]);
    expect(groupTitles(skillPanel)).toEqual([
      "Project (2)",
      "Global (1)",
      "Built-in (1)",
    ]);
  });

  it("ignores a stored key this build no longer draws", () => {
    // Another build's store, or a hand-edited one: an unknown name must not
    // fold a heading here. Loading filters it out of what the panel holds, so
    // the first write after that drops it from the store as well.
    const { sidebar, skillPanel, storage } = createHarness({
      storage: { "codewhale:skillsCollapsedGroups": '["project","retired-group"]' },
    });

    sidebar.renderSkills({ skills: threeGroups() });
    expect(foldedGroupKeys(skillPanel)).toEqual(["project"]);

    skillPanel.querySelector('[data-skill-group="global"]')!.dispatch("click", {});
    expect(storage.getItem("codewhale:skillsCollapsedGroups")).toBe(
      '["project","global"]',
    );
  });

  it("survives a host that denies the store outright", () => {
    const { sidebar, skillPanel } = createHarness({ storage: null });
    sidebar.renderSkills({ skills: threeGroups() });

    expect(() =>
      skillPanel.querySelector('[data-skill-group="global"]')!.dispatch("click", {}),
    ).not.toThrow();
    expect(foldedGroupKeys(skillPanel)).toEqual(["global"]);
  });

  it("still counts a folded group's matches under a search", () => {
    const { sidebar, skillPanel } = createHarness();
    sidebar.renderSkills({ skills: threeGroups() });
    skillPanel.querySelector('[data-skill-group="global"]')!.dispatch("click", {});

    const input = skillPanel.querySelector(".skill-search-input")!;
    input.value = "global-one";
    input.dispatch("input");

    // The fold is honoured — it is the reader's explicit, remembered choice —
    // so the count is what tells them the search matched something they folded
    // away. The match count, not the inventory count.
    expect(groupTitles(skillPanel)).toEqual(["Global (1)"]);
    expect(foldedGroupKeys(skillPanel)).toEqual(["global"]);
  });
});

// ── MCP panel ──

function mcpRowFixture(overrides: Record<string, unknown> = {}) {
  return {
    name: "github",
    origin: "global",
    writable: true,
    auth_required: false,
    enabled: true,
    required: false,
    command: null,
    url: "https://api.githubcopilot.com/mcp/",
    connected: false,
    enabled_tools: [],
    disabled_tools: [],
    ...overrides,
  };
}

/** The group headings the panel paints, in order. */
function mcpGroupTitles(panel: FakeElement): string[] {
  return panel.querySelectorAll(".mcp-group-title").map((head) => head.textContent);
}

/** The server names the panel paints, in order. */
function mcpRowNames(panel: FakeElement): string[] {
  return panel
    .querySelectorAll(".mcp-card")
    .map((card) => card.querySelector(".task-title")?.textContent ?? "");
}

describe("MCP panel", () => {
  it("says the engine cannot manage servers instead of drawing an empty list", () => {
    const { sidebar, mcpPanel } = createHarness();

    sidebar.renderMcp({ servers: [], revision: "", supported: false });

    expect(mcpPanel.querySelector(".skill-capability-note")?.textContent).toContain(
      "no MCP management routes",
    );
    // An empty list would read as "you have no servers", which is a different
    // and unverified claim about an engine that cannot be asked.
    expect(mcpRowNames(mcpPanel)).toEqual([]);
  });

  it("does not claim 'none configured' before the first answer lands", () => {
    const { sidebar, mcpPanel } = createHarness();

    sidebar.renderMcp();

    expect(mcpPanel.querySelectorAll(".work-empty")).toEqual([]);
    expect(mcpPanel.querySelectorAll(".task-icon-btn").length).toBe(3);
  });

  it("groups servers by the config layer that owns them", () => {
    const { sidebar, mcpPanel } = createHarness();

    sidebar.renderMcp({
      servers: [
        mcpRowFixture({ name: "global-one", origin: "global" }),
        mcpRowFixture({ name: "project-one", origin: "project" }),
        mcpRowFixture({ name: "plugin-one", origin: "plugin" }),
        mcpRowFixture({ name: "mystery", origin: "unknown" }),
      ],
      revision: "mcp-v1-abc",
      supported: true,
    });

    expect(mcpGroupTitles(mcpPanel)).toEqual([
      "Project (1)",
      "Global (1)",
      "Plugin (1)",
      "Other (1)",
    ]);
    expect(mcpRowNames(mcpPanel)).toEqual([
      "project-one",
      "global-one",
      "plugin-one",
      "mystery",
    ]);
  });

  it("greys the controls another layer owns rather than hiding them", () => {
    // A row that vanished would read as a bug; one whose switch quietly
    // rewrote the global file would be worse. The entry stays, the reason is
    // on the control.
    const { sidebar, mcpPanel } = createHarness();

    sidebar.renderMcp({
      servers: [mcpRowFixture({ name: "project-one", origin: "project", writable: false })],
      revision: "mcp-v1-abc",
      supported: true,
    });

    const card = mcpPanel.querySelector(".mcp-card")!;
    expect(
      card.querySelector('[aria-label="Disable"]')!.classList.contains("is-unavailable"),
    ).toBe(true);
    expect(
      card.querySelector('[aria-label="Remove"]')!.classList.contains("is-unavailable"),
    ).toBe(true);
    // Connect is not a config edit, so it stays live.
    expect(
      card
        .querySelector('[aria-label="Connect and list tools"]')!
        .classList.contains("is-unavailable"),
    ).toBe(false);
  });

  it("reads a server's tools when its row is expanded", () => {
    const { sidebar, mcpPanel, postMessages } = createHarness();
    sidebar.renderMcp({
      servers: [mcpRowFixture()],
      revision: "mcp-v1-abc",
      supported: true,
    });
    postMessages.length = 0;

    mcpPanel
      .querySelector(".mcp-card")!
      .querySelector('[aria-label="Connect and list tools"]')!
      .dispatch("click", { stopPropagation() {} });

    expect(postMessages).toEqual([{ type: "showMcpTools", name: "github" }]);
    // The read is in flight: the row says so rather than claiming no tools.
    expect(mcpPanel.querySelector(".mcp-tools-note")?.textContent).toBe("\u2026");

    sidebar.renderMcpTools(
      "github",
      [
        {
          server: "github",
          name: "search_code",
          prefixed_name: "mcp__github__search_code",
          description: "Search code",
        },
      ],
      [{ server: "github", connected: true, auth_required: false }],
    );

    expect(mcpPanel.querySelector(".mcp-tools-title")?.textContent).toBe("Tools (1)");
    expect(mcpPanel.querySelector(".mcp-tool-name")?.textContent).toBe("search_code");
  });

  it("says why an empty tool list is empty", () => {
    // A server that never answered and one with no tools both list nothing;
    // without the connection line they are indistinguishable.
    const { sidebar, mcpPanel } = createHarness();
    sidebar.renderMcp({ servers: [mcpRowFixture()], revision: "r", supported: true });
    mcpPanel
      .querySelector('[aria-label="Connect and list tools"]')!
      .dispatch("click", { stopPropagation() {} });

    sidebar.renderMcpTools("github", [], [
      { server: "github", connected: false, auth_required: false, error: "spawn ENOENT" },
    ]);

    expect(mcpPanel.querySelector(".mcp-tools-error")?.textContent).toBe("spawn ENOENT");
    // And the spinner it was showing is gone: a failure is an answer, not a
    // reason to keep saying "reading".
    expect(mcpPanel.querySelector(".mcp-tools-note")).toBeNull();
  });

  it("names the login command when a server needs authentication", () => {
    const { sidebar, mcpPanel } = createHarness();
    sidebar.renderMcp({ servers: [mcpRowFixture()], revision: "r", supported: true });
    mcpPanel
      .querySelector('[aria-label="Connect and list tools"]')!
      .dispatch("click", { stopPropagation() {} });

    sidebar.renderMcpTools("github", [], [
      { server: "github", connected: false, auth_required: true },
    ]);

    expect(mcpPanel.querySelector(".mcp-tools-error")?.textContent).toContain(
      "codewhale mcp login github",
    );
  });

  it("asks the host to re-read the list", () => {
    const { sidebar, mcpPanel, postMessages } = createHarness();
    sidebar.renderMcp({ servers: [mcpRowFixture()], revision: "r", supported: true });
    postMessages.length = 0;

    mcpPanel.querySelector('[aria-label="Refresh"]')!.dispatch("click", {});

    expect(postMessages).toEqual([{ type: "refreshMcpList" }]);
  });

  it("flags a server that needs authentication or is required", () => {
    const { sidebar, mcpPanel } = createHarness();
    sidebar.renderMcp({
      servers: [mcpRowFixture({ auth_required: true, required: true })],
      revision: "r",
      supported: true,
    });

    expect(mcpPanel.querySelector(".task-title")?.textContent).toBe("github");
    expect(
      mcpPanel.querySelectorAll(".mcp-badge-warn").map((badge) => badge.textContent),
    ).toEqual(["Needs authentication", "Required"]);
  });
});

// ── MCP add dialog paste ──
// The dialog's fields live inside an innerHTML string in this DOM stand-in, so
// the tests drive the parser the Fill action runs rather than the click — the
// parser is the whole of the paste behaviour anyway, and it is exported on
// `__wvSidebar` for exactly that. Each shape here is one that real configs
// circulate in: Claude's `mcpServers` block, a single-key wrapper, a bare
// entry.
describe("MCP add dialog paste", () => {
  it("parses the three shared JSON shapes", () => {
    const { sidebar } = createHarness();

    const wrapped = sidebar.parseMcpPaste(
      '{"mcpServers":{"devtools":{"command":"npx","args":["-y","chrome-devtools-mcp"],"env":{"API_KEY":"sk-1"}}}}',
    );
    expect(wrapped.error).toBeUndefined();
    expect(wrapped).toMatchObject({ name: "devtools", transport: "stdio", command: "npx", url: "" });
    expect(wrapped.args).toEqual(["-y", "chrome-devtools-mcp"]);
    expect(wrapped.env).toEqual({ API_KEY: "sk-1" });

    const keyed = sidebar.parseMcpPaste('{"devtools":{"url":"https://x/mcp"}}');
    expect(keyed).toMatchObject({ name: "devtools", transport: "http", command: "", url: "https://x/mcp" });

    const bare = sidebar.parseMcpPaste('{"command":"container-use","args":["stdio"]}');
    expect(bare).toMatchObject({ name: "", transport: "stdio", command: "container-use" });
  });

  it("marks an SSE entry and takes the first of several servers", () => {
    const { sidebar } = createHarness();

    const sse = sidebar.parseMcpPaste('{"legacy":{"url":"https://y/sse","type":"sse"}}');
    expect(sse.transport).toBe("sse");

    const many = sidebar.parseMcpPaste(
      '{"mcpServers":{"first":{"url":"https://a"},"second":{"url":"https://b"}}}',
    );
    expect(many.name).toBe("first");
    expect(many.url).toBe("https://a");
  });

  it("rejects text that names no server, saying which way it failed", () => {
    const { sidebar } = createHarness();

    expect(sidebar.parseMcpPaste("not json").error).toBe("parse");
    expect(sidebar.parseMcpPaste("[]").error).toBe("shape");
    expect(sidebar.parseMcpPaste('{"a":1}').error).toBe("shape");
    expect(sidebar.parseMcpPaste('{"mcpServers":{}}').error).toBe("shape");
  });

  it("reads KEY=value lines, skipping comments and lines without a key", () => {
    const { sidebar } = createHarness();

    expect(
      sidebar.parseMcpEnvText("API_KEY=sk-1\n# comment\n\nB=has=equals\nnoteq\n=v"),
    ).toEqual({ API_KEY: "sk-1", B: "has=equals" });
  });
});

// ── Modal backdrop dismissal ──
// A press inside a dialog that comes up over the backdrop reports the overlay
// as the click's target: a click is dispatched on the nearest common ancestor of
// where the press began and where it was released, so a press that leaves the
// panel before coming up — a slipped drag, a text selection pulled past the
// field, a release outside the window — reads as a backdrop click unless the
// press is consulted too. These drive that through the real guard.
describe("modal backdrop dismissal", () => {
  it("keeps the MCP add form when the press slips off the panel", () => {
    const { sidebar, mcpPanel, mcpAddOverlay } = createHarness();
    sidebar.renderMcp({ servers: [], revision: "r", supported: true });
    mcpPanel.querySelector(".task-icon-btn.primary")!.dispatch("click", {});
    expect(mcpAddOverlay.style.display).toBe("flex");

    // Press on the panel (any element other than the overlay), release on the
    // backdrop. The click still reports the overlay as its target.
    mcpAddOverlay.dispatch("mousedown", { target: {} });
    mcpAddOverlay.dispatch("click", { target: mcpAddOverlay });

    expect(mcpAddOverlay.style.display).toBe("flex");
  });

  it("still closes the MCP add form on a real backdrop click", () => {
    const { sidebar, mcpPanel, mcpAddOverlay } = createHarness();
    sidebar.renderMcp({ servers: [], revision: "r", supported: true });
    mcpPanel.querySelector(".task-icon-btn.primary")!.dispatch("click", {});

    mcpAddOverlay.dispatch("mousedown", { target: mcpAddOverlay });
    mcpAddOverlay.dispatch("click", { target: mcpAddOverlay });

    expect(mcpAddOverlay.style.display).toBe("none");
  });

  it("does not carry one gesture's press into the next dialog", () => {
    // Arming is per open, so a backdrop press from an earlier dialog cannot
    // licence the next one's dismissal.
    const { sidebar, mcpPanel, mcpAddOverlay } = createHarness();
    sidebar.renderMcp({ servers: [], revision: "r", supported: true });
    mcpPanel.querySelector(".task-icon-btn.primary")!.dispatch("click", {});
    mcpAddOverlay.dispatch("mousedown", { target: mcpAddOverlay });
    mcpAddOverlay.dispatch("click", { target: mcpAddOverlay });
    expect(mcpAddOverlay.style.display).toBe("none");

    mcpPanel.querySelector(".task-icon-btn.primary")!.dispatch("click", {});
    mcpAddOverlay.dispatch("click", { target: mcpAddOverlay });

    expect(mcpAddOverlay.style.display).toBe("flex");
  });

  it("keeps the task draft dialog when the press slips off the panel", () => {
    // Same defect, same mechanism, a different dialog: the task draft is typed
    // text too, so a press that slips off the panel must not throw it away.
    const { sidebar, taskPanel, taskCreateOverlay } = createHarness();
    sidebar.renderTasks([]);
    taskPanel.querySelector(".task-icon-btn.primary")!.dispatch("click", {});
    expect(taskCreateOverlay.style.display).toBe("flex");

    taskCreateOverlay.dispatch("mousedown", { target: {} });
    taskCreateOverlay.dispatch("click", { target: taskCreateOverlay });
    expect(taskCreateOverlay.style.display).toBe("flex");

    taskCreateOverlay.dispatch("mousedown", { target: taskCreateOverlay });
    taskCreateOverlay.dispatch("click", { target: taskCreateOverlay });
    expect(taskCreateOverlay.style.display).toBe("none");
  });
});

/** One row as the host publishes it (`chat-provider/memory.ts`). */
function memoryRowFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "3f2a1b9c-0000-4000-8000-000000000000",
    shortId: "3f2a1b9c",
    // Two different counters on purpose: approve/reject/forget write against
    // the entry's revision, pin/exclude against the preference row's.
    revision: 2,
    preferencesRevision: 3,
    status: "active",
    title: "Prefers pnpm",
    body: "The user wants pnpm, not npm.",
    kind: "fact",
    scope: "global",
    pinned: false,
    suppressed: false,
    freshness: "current",
    inContext: false,
    updatedAt: 100,
    ...overrides,
  };
}

function memoryCards(panel: FakeElement): FakeElement[] {
  return panel.querySelectorAll(".memory-card");
}

function memoryButton(card: FakeElement, label: string): FakeElement | null {
  return card.querySelectorAll(".task-action-btn").find((btn) => btn.title === label) ?? null;
}

function memoryTitles(panel: FakeElement): string[] {
  return memoryCards(panel).map((card) => card.querySelector(".task-title")!.textContent);
}

describe("memory panel", () => {
  it("draws one card per entry, with the decision first and its state named", () => {
    const { sidebar, memoryPanel } = createHarness();

    sidebar.renderMemory({
      entries: [
        memoryRowFixture({ id: "b", shortId: "bbbbbbbb", title: "Released 0.10.1", status: "active", updatedAt: 200 }),
        memoryRowFixture({ id: "a", shortId: "aaaaaaaa", title: "Try the flaky test", status: "candidate", scope: "session", updatedAt: 100 }),
      ],
      canReview: true,
      canForget: true,
    });

    // A candidate is the only row that needs the reader, so it is drawn first
    // even though its engine timestamp is older.
    expect(memoryTitles(memoryPanel)).toEqual(["Try the flaky test", "Released 0.10.1"]);
    const [candidate, active] = memoryCards(memoryPanel);
    expect(candidate.querySelector(".memory-status-badge")!.textContent).toBe("Candidate");
    expect(active.querySelector(".memory-status-badge")!.textContent).toBe("Active");
    // Session scope is named as such: the note applies to this conversation,
    // not to every conversation in the repository.
    expect(candidate.querySelectorAll(".skill-badge")[0].textContent).toBe("This conversation");
    expect(active.querySelectorAll(".skill-badge")[0].textContent).toBe("Global");
  });

  it("sends the revision the row displayed when a candidate is approved", () => {
    const { sidebar, memoryPanel, postMessages } = createHarness();
    sidebar.renderMemory({ entries: [memoryRowFixture({ status: "candidate", revision: 7 })], canReview: true });

    postMessages.length = 0;
    memoryButton(memoryCards(memoryPanel)[0], "Approve")!.dispatch("click", {
      stopPropagation: () => undefined,
    });

    expect(postMessages).toEqual([
      {
        type: "memoryLensAction",
        action: "approve",
        id: "3f2a1b9c-0000-4000-8000-000000000000",
        revision: 7,
      },
    ]);
  });

  it("offers approve only on a candidate, since the engine refuses it elsewhere", () => {
    const { sidebar, memoryPanel } = createHarness();
    sidebar.renderMemory({ entries: [memoryRowFixture({ status: "active" })], canReview: true, canForget: true });

    const card = memoryCards(memoryPanel)[0];
    expect(memoryButton(card, "Approve")).toBeNull();
    expect(memoryButton(card, "Reject")).toBeNull();
    expect(memoryButton(card, "Forget")).not.toBeNull();
  });

  it("draws no review controls when the runtime grants no review", () => {
    // The capabilities are the engine's answer about this caller, not a guess:
    // showing the buttons anyway would promise a write that comes back denied.
    const { sidebar, memoryPanel } = createHarness();
    sidebar.renderMemory({
      entries: [memoryRowFixture({ status: "candidate" })],
      canReview: false,
      canForget: false,
    });

    const card = memoryCards(memoryPanel)[0];
    expect(memoryButton(card, "Approve")).toBeNull();
    expect(memoryButton(card, "Pin")).toBeNull();
    expect(memoryButton(card, "Forget")).toBeNull();
  });

  it("sends both preference flags, because the engine takes the pair", () => {
    const { sidebar, memoryPanel, postMessages } = createHarness();
    sidebar.renderMemory({ entries: [memoryRowFixture({ pinned: false, suppressed: true })], canReview: true });

    postMessages.length = 0;
    memoryButton(memoryCards(memoryPanel)[0], "Pin")!.dispatch("click", {
      stopPropagation: () => undefined,
    });

    // The preference row's revision (3), not the entry's (2): the engine
    // compares it against the prefs it holds, and refuses anything else with
    // revision_conflict — which is what an entry nobody pinned yet would do if
    // the panel sent the memory revision.
    expect(postMessages).toEqual([
      {
        type: "memoryLensAction",
        action: "preferences",
        id: "3f2a1b9c-0000-4000-8000-000000000000",
        revision: 3,
        pinned: true,
        suppressed: true,
      },
    ]);
  });

  it("lists only what awaits review under the pending filter", () => {
    const { sidebar, memoryPanel } = createHarness();
    sidebar.renderMemory({
      entries: [
        memoryRowFixture({ title: "candidate one", status: "candidate" }),
        memoryRowFixture({ title: "active one", status: "active" }),
      ],
      canReview: true,
    });

    const chips = memoryPanel.querySelectorAll(".memory-filter-chip");
    expect(chips.map((chip) => chip.textContent)).toEqual(["All (2)", "Pending (1)"]);

    chips[1].dispatch("click");
    expect(memoryTitles(memoryPanel)).toEqual(["candidate one"]);

    memoryPanel.querySelectorAll(".memory-filter-chip")[0].dispatch("click");
    expect(memoryTitles(memoryPanel)).toHaveLength(2);
  });

  it("filters rows in the webview by title and body", () => {
    const { sidebar, memoryPanel, postMessages } = createHarness();
    sidebar.renderMemory({
      entries: [
        memoryRowFixture({ title: "Prefers pnpm", body: "The user wants pnpm, not npm." }),
        memoryRowFixture({ title: "Runs rust tests", body: "cargo nextest through dev-test.sh" }),
      ],
      canReview: true,
    });

    postMessages.length = 0;
    const input = memoryPanel.querySelector(".skill-search-input")!;
    input.value = "NEXTEST";
    input.dispatch("input");

    // The filter never leaves the webview.
    expect(postMessages).toEqual([]);
    expect(memoryTitles(memoryPanel)).toEqual(["Runs rust tests"]);
  });

  it("adds a note with the scope the reader picked", () => {
    const { sidebar, memoryPanel, postMessages } = createHarness();
    sidebar.renderMemory({ entries: [], canReview: true });

    postMessages.length = 0;
    const addRow = memoryPanel.querySelector(".memory-add-row")!;
    const input = addRow.querySelector(".memory-add-input")!;
    const scope = memoryPanel.querySelector(".memory-add-scope")!;
    input.value = "  Prefers pnpm  ";
    scope.value = "workspace";
    memoryPanel.querySelector(".task-toolbar")!.children[1].dispatch("click"); 

    expect(postMessages).toEqual([
      { type: "rememberMemory", text: "Prefers pnpm", scope: "workspace" },
    ]);
  });

  it("puts the scope and the actions in one toolbar row, above the field", () => {
    const { sidebar, memoryPanel } = createHarness();
    sidebar.renderMemory({ entries: [], canReview: true });

    // The scope leads the row and the actions follow it — the same toolbar the
    // MCP panel carries, with the add action accent-filled and the refresh
    // quiet. `margin-right: auto` on the scope is what parts the two groups.
    const toolbar = memoryPanel.querySelector(".task-toolbar")!;
    expect(toolbar.children.map((child) => child.className)).toEqual([
      "skill-install-scope memory-add-scope",
      "task-icon-btn primary",
      "task-icon-btn",
    ]);
    expect(toolbar.children[1].textContent).toBe("+");
    expect(toolbar.children[1].title).toBe("Remember");

    // Nothing shares the field's row with it.
    const addRow = memoryPanel.querySelector(".memory-add-row")!;
    expect(addRow.children.map((child) => child.className)).toEqual([
      "memory-add-input",
    ]);
    // A textarea, one line tall to start: a note is prose and wraps, so an
    // input element would hide everything past the first line as it is typed.
    const field = addRow.querySelector(".memory-add-input")!;
    expect(field.tagName).toBe("TEXTAREA");
    expect(field.rows).toBe(1);
  });

  it("greys the add action when the engine has no store to write to", () => {
    const { sidebar, memoryPanel } = createHarness();
    sidebar.renderMemory({
      entries: [],
      canReview: false,
      canForget: false,
      problem: { kind: "unsupported", message: "no routes" },
    });

    // Present but disabled, the way the MCP panel greys its add when the
    // engine has no management routes. The scope goes with it: a dropdown that
    // governs no note reads as an option that was silently ignored.
    expect(memoryPanel.querySelector(".task-toolbar")!.children[1].disabled).toBe(true);
    expect(memoryPanel.querySelector(".memory-add-scope")!.disabled).toBe(true);
  });

  it("puts the caret in the note when there is nothing to remember", () => {
    const { sidebar, memoryPanel, postMessages } = createHarness();
    sidebar.renderMemory({ entries: [], canReview: true });
    const field = memoryPanel.querySelector(".memory-add-input")!;

    const focus = vi.spyOn(field, "focus");
    postMessages.length = 0;
    memoryPanel.querySelector(".task-toolbar")!.children[1].dispatch("click"); 

    // An empty note is not an error worth a message.
    expect(postMessages).toEqual([]);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("does not grow by itself: the height is the reader's to set", () => {
    const { sidebar, memoryPanel } = createHarness();
    sidebar.renderMemory({ entries: [], canReview: true });
    const field = memoryPanel.querySelector(".memory-add-input")!;

    // A long note typed into a box nobody dragged leaves the height alone. The
    // panel cannot know how tall the note will be, and a handler that wrote the
    // height on every keystroke would erase the one the reader just dragged.
    field.scrollHeight = 120;
    field.value = "a\nnote\nseveral\nlines\nlong";
    field.dispatch("input");

    // No inline height at all, so the stylesheet's one-line floor holds.
    expect(field.style.height).toBeUndefined();
  });

  it("keeps the height the reader dragged", () => {
    const { sidebar, memoryPanel, storage, fireResize } = createHarness();
    sidebar.renderMemory({ entries: [], canReview: true });
    const field = memoryPanel.querySelector(".memory-add-input")!;

    // The native grip fires no event of its own; the size change is the signal.
    field.offsetHeight = 96;
    fireResize();

    expect(storage.getItem("codewhale:memoryNoteHeight")).toBe("96");
  });

  it("brings that height back on the next paint", () => {
    // The panel is rebuilt on every refresh and every finished turn, so a
    // height that only lived in the DOM would snap back to one line.
    const { sidebar, memoryPanel } = createHarness({
      storage: { "codewhale:memoryNoteHeight": "96" },
    });
    sidebar.renderMemory({ entries: [], canReview: true });

    expect(memoryPanel.querySelector(".memory-add-input")!.style.height).toBe("96px");
  });

  it("ignores a stored height this panel could not have written", () => {
    const { sidebar, memoryPanel } = createHarness({
      storage: { "codewhale:memoryNoteHeight": "tall" },
    });
    sidebar.renderMemory({ entries: [], canReview: true });

    // No inline height, so the stylesheet's one-line floor holds.
    expect(memoryPanel.querySelector(".memory-add-input")!.style.height).toBeUndefined();
  });

  it("does not store the zero a hidden panel measures", () => {
    const { sidebar, memoryPanel, storage, fireResize } = createHarness();
    sidebar.renderMemory({ entries: [], canReview: true });
    const field = memoryPanel.querySelector(".memory-add-input")!;

    field.offsetHeight = 0;
    fireResize();

    // Pinning the field to nothing would be worse than forgetting the drag.
    expect(storage.getItem("codewhale:memoryNoteHeight")).toBeNull();
  });

  it("leaves Enter to insert a newline and submits on Cmd/Ctrl+Enter", () => {
    const { sidebar, memoryPanel, postMessages } = createHarness();
    sidebar.renderMemory({ entries: [], canReview: true });
    const addRow = memoryPanel.querySelector(".memory-add-row")!;
    const field = addRow.querySelector(".memory-add-input")!;
    const scope = memoryPanel.querySelector(".memory-add-scope")!;
    field.value = "first line";
    // A real select reports its first option; the stand-in has no option
    // selection model, so the value the panel reads is set here.
    scope.value = "global";

    postMessages.length = 0;
    const prevented: string[] = [];
    field.dispatch("keydown", { key: "Enter", preventDefault: () => prevented.push("enter") });
    // A plain Enter belongs to the note: a body the engine stores as written
    // must be able to hold more than one line.
    expect(postMessages).toEqual([]);
    expect(prevented).toEqual([]);

    field.dispatch("keydown", {
      key: "Enter",
      metaKey: true,
      preventDefault: () => prevented.push("meta"),
    });
    expect(postMessages).toEqual([
      { type: "rememberMemory", text: "first line", scope: "global" },
    ]);
  });

  it("clears the sent note but keeps the height the reader chose", () => {
    const { sidebar, memoryPanel } = createHarness({
      storage: { "codewhale:memoryNoteHeight": "96" },
    });
    sidebar.renderMemory({ entries: [], canReview: true });
    const field = memoryPanel.querySelector(".memory-add-input")!;

    field.value = "a long note";
    field.dispatch("input");
    memoryPanel.querySelector(".task-toolbar")!.children[1].dispatch("click");

    expect(field.value).toBe("");
    // The height is a layout choice, not a property of what was in the box:
    // sending the note must not undo it.
    expect(field.style.height).toBe("96px");
  });

  it("keeps the note being typed across a repaint", () => {
    const { sidebar, memoryPanel } = createHarness();
    sidebar.renderMemory({ entries: [], canReview: true });
    const field = memoryPanel.querySelector(".memory-add-input")!;

    field.value = "half a thought";
    field.dispatch("input");

    // Every refresh and every finished turn rebuilds this panel; the sentence
    // being written is not something a background refresh should eat.
    sidebar.renderMemory({ entries: [], canReview: true });
    expect(memoryPanel.querySelector(".memory-add-input")!.value).toBe("half a thought");
  });

  it("says the engine has no memory routes instead of drawing controls", () => {
    const { sidebar, memoryPanel } = createHarness();
    sidebar.renderMemory({
      entries: [],
      canReview: false,
      canForget: false,
      problem: { kind: "unsupported", message: "no routes" },
    });

    expect(memoryPanel.querySelector(".memory-add-row")).toBeNull();
    expect(memoryCards(memoryPanel)).toEqual([]);
    expect(memoryPanel.querySelectorAll(".skill-capability-note")[0].textContent).toContain(
      "This engine has no memory routes.",
    );
    // The add and the refresh both stay: the engine can be updated, or memory
    // re-enabled, while this window is open — the add is simply disabled until
    // there is somewhere to write.
    expect(memoryPanel.querySelectorAll(".task-icon-btn")).toHaveLength(2);
  });

  it("keeps the rows it had when a refresh fails", () => {
    const { sidebar, memoryPanel } = createHarness();
    sidebar.renderMemory({ entries: [memoryRowFixture()], canReview: true, canForget: true });
    sidebar.renderMemory({
      entries: [memoryRowFixture()],
      canReview: true,
      canForget: true,
      problem: { kind: "failed", message: "Could not read memory: socket closed" },
    });

    // A failed read is not an empty store: the list stays, with the reason
    // stated above it.
    expect(memoryCards(memoryPanel)).toHaveLength(1);
    expect(memoryPanel.querySelectorAll(".skill-capability-note")[0].textContent).toContain(
      "Could not read memory: socket closed",
    );
  });

  it("marks pinned and excluded entries in the row itself", () => {
    const { sidebar, memoryPanel } = createHarness();
    sidebar.renderMemory({
      entries: [memoryRowFixture({ pinned: true, suppressed: true, inContext: false })],
      canReview: true,
    });

    const meta = memoryCards(memoryPanel)[0].querySelector(".memory-meta")!;
    expect(meta.querySelector(".memory-freshness")!.textContent).toBe("Freshness: current");
    // Pin is a glyph with the word in its tooltip; exclusion is spelled out,
    // because "still stored, never given" is not something a pin can convey.
    const flags = meta.querySelectorAll(".memory-flag");
    expect(flags.map((flag) => flag.title)).toContain("Pinned");
    expect(meta.querySelector(".memory-flag.is-excluded")!.textContent).toBe("Excluded");
  });

  it("says a first-page list is not the whole store", () => {
    const { sidebar, memoryPanel } = createHarness();
    sidebar.renderMemory({ entries: [memoryRowFixture()], truncated: true });

    expect(memoryPanel.querySelectorAll(".skill-capability-note")[0].textContent).toContain(
      "More entries exist.",
    );
  });
});

describe("Memos panel", () => {
  function memoGroup(overrides: Record<string, unknown> = {}) {
    return {
      kind: "thread",
      id: "thread-1",
      title: "Release 0.10.4",
      count: 1,
      items: [{ id: "q-1", text: "run the suite", ts: 100, attachments: 0 }],
      ...overrides,
    };
  }

  it("lists every conversation's memos under the conversation that holds them", () => {
    const { sidebar, memosPanel } = createHarness();

    sidebar.renderMemos({
      groups: [
        memoGroup({
          count: 2,
          items: [
            { id: "q-1", text: "run the suite", ts: 200, attachments: 1 },
            { id: "q-2", text: "then tag it\nand push", ts: 100, attachments: 0 },
          ],
        }),
        memoGroup({
          kind: "draft",
          id: ":draft",
          title: "Draft",
          items: [{ id: "q-3", text: "a note for a new chat", ts: 50, attachments: 0 }],
        }),
      ],
    });

    // The host's order is the panel's order: it sorts conversations by their
    // newest memo, and the panel does not second-guess that.
    expect(
      memosPanel.querySelectorAll(".memo-group-name").map((el) => el.textContent),
    ).toEqual(["Release 0.10.4", "Draft"]);
    expect(
      memosPanel.querySelectorAll(".memo-row-text").map((el) => el.textContent),
    ).toEqual(["run the suite", "then tag it", "a note for a new chat"]);
    // A memo is one line in the list; the tooltip carries it whole.
    const rows = memosPanel.querySelectorAll(".memo-row");
    expect(rows[1].title).toContain("then tag it\nand push");
    // Attachments ride with the memo and are counted, not re-read here.
    expect(rows[0].querySelector(".memo-row-meta")!.textContent).toBe("📎 1");
  });

  it("opens the conversation a memo is parked in — it never runs it from the list", () => {
    const { sidebar, memosPanel, postMessages, loadingCalls } = createHarness();
    sidebar.renderMemos({ groups: [memoGroup({ id: "thread-42" })] });

    postMessages.length = 0;
    memosPanel.querySelectorAll(".memo-group")[0].dispatch("click");

    expect(postMessages).toEqual([{ type: "loadThread", threadId: "thread-42" }]);
    // The transcript says it is loading before the host answers, the way the
    // rail's own rows do.
    expect(loadingCalls.length).toBe(1);
  });

  it("sends the reader to a new chat for the draft bucket, where those memos wait", () => {
    const { sidebar, memosPanel, postMessages } = createHarness();
    sidebar.renderMemos({ groups: [memoGroup({ kind: "draft", id: ":draft", title: "Draft" })] });

    postMessages.length = 0;
    memosPanel.querySelectorAll(".memo-group")[0].dispatch("click");

    expect(postMessages).toEqual([{ type: "newThread" }]);
  });

  it("makes each conversation one click target, not one per line", () => {
    // The name and the memos under it open the same conversation, so a second
    // button inside the group would only ask the reader which one is real.
    const { sidebar, memosPanel } = createHarness();
    sidebar.renderMemos({
      groups: [
        memoGroup({
          count: 2,
          items: [
            { id: "q-1", text: "run the suite", ts: 200, attachments: 0 },
            { id: "q-2", text: "then tag it", ts: 100, attachments: 0 },
          ],
        }),
        memoGroup({ kind: "draft", id: ":draft", title: "Draft" }),
      ],
    });

    const groups = memosPanel.querySelectorAll(".memo-group");
    expect(groups.map((el) => el.tagName)).toEqual(["BUTTON", "BUTTON"]);
    // Nothing nested inside a group is a control of its own: the rows are
    // contents, and a click on one bubbles to the group in a real document.
    for (const group of groups) {
      expect(group.children.filter((child) => child.tagName === "BUTTON")).toEqual([]);
      expect(group.children.every((child) => child.tagName === "SPAN")).toBe(true);
    }
    // Hovering the memo line therefore means hovering the conversation.
    expect(memosPanel.querySelectorAll(".memo-row").length).toBe(3);
  });

  it("asks the host to re-read the disk from the toolbar", () => {
    const { sidebar, memosPanel, postMessages } = createHarness();
    sidebar.renderMemos({ groups: [] });

    postMessages.length = 0;
    memosPanel.querySelector(".task-toolbar")!.children[0].dispatch("click");

    expect(postMessages).toEqual([{ type: "refreshMemosPanel" }]);
  });

  it("says no conversation has a parked memo, rather than drawing an empty list", () => {
    const { sidebar, memosPanel } = createHarness();
    sidebar.renderMemos({ groups: [] });

    expect(memosPanel.querySelectorAll(".work-empty").length).toBe(1);
    expect(memosPanel.querySelector(".work-empty-text")!.textContent).toBe(
      "No parked memos in any conversation.",
    );
  });
});

describe("Automations panel", () => {
  /** The memos panel's group shape, since a schedule can take its prompt from
   *  one of these. */
  function memoGroup(overrides: Record<string, unknown> = {}) {
    return {
      kind: "thread",
      id: "thread-1",
      title: "Release 0.10.4",
      count: 1,
      items: [{ id: "q-1", text: "run the suite", ts: 100, attachments: 0 }],
      ...overrides,
    };
  }

  function automation(overrides: Record<string, unknown> = {}) {
    return {
      id: "auto-1",
      name: "Nightly sweep",
      prompt: "run the suite",
      rrule: "FREQ=CRON;EXPR=0 2 * * *",
      status: "active",
      next_run_at: "2026-11-20T02:00:00Z",
      last_run_at: null,
      ...overrides,
    };
  }

  it("paints one card per schedule, with its state and next run", () => {
    const { sidebar, automationsPanel } = createHarness();

    sidebar.renderAutomations({
      automations: [
        automation(),
        automation({ id: "auto-2", name: "Paused one", status: "paused", next_run_at: null }),
      ],
    });

    const cards = automationsPanel.querySelectorAll(".automation-card");
    expect(cards).toHaveLength(2);
    expect(
      automationsPanel.querySelectorAll(".automation-name").map((el) => el.textContent),
    ).toEqual(["Nightly sweep", "Paused one"]);
    // Paused is a state of the row, not a second label.
    expect(cards[1].className.split(/\s+/)).toContain("is-paused");
    expect(cards[0].className.split(/\s+/)).not.toContain("is-paused");
    expect(cards[1].querySelector(".automation-meta")!.textContent).toContain("Not scheduled");
  });

  it("forwards each row action to the host", () => {
    const { sidebar, automationsPanel, postMessages } = createHarness();
    sidebar.renderAutomations({ automations: [automation()] });

    postMessages.length = 0;
    const buttons = automationsPanel
      .querySelectorAll(".automation-card")[0]
      .querySelectorAll(".task-action-btn");
    // Run now, pause (the row is active), edit, delete — in that order.
    buttons[0].dispatch("click");
    buttons[1].dispatch("click");
    buttons[3].dispatch("click");

    expect(postMessages).toEqual([
      { type: "automationAction", action: "run", id: "auto-1" },
      { type: "automationAction", action: "pause", id: "auto-1" },
      { type: "automationAction", action: "delete", id: "auto-1" },
    ]);
  });

  it("opens the form on the row's own schedule, not a fresh draft", () => {
    const { sidebar, automationsPanel, automationCreateOverlay } = createHarness();
    sidebar.renderAutomations({
      automations: [
        automation({
          revision: 4,
          allow_shell: true,
          rrule: "FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=7;BYMINUTE=15",
        }),
      ],
    });

    // The edit action is the third button on the row.
    automationsPanel
      .querySelectorAll(".automation-card")[0]
      .querySelectorAll(".task-action-btn")[2]
      .dispatch("click");

    expect(automationCreateOverlay.querySelector(".automation-name-input")!.value).toBe(
      "Nightly sweep",
    );
    expect(automationCreateOverlay.querySelector(".automation-prompt-input")!.value).toBe(
      "run the suite",
    );
    // The expression is read back into the form's own words: weekly, these two
    // days, this clock.
    const preset = automationCreateOverlay.querySelector(".automation-preset-select")!;
    expect(preset.value).toBe("weekly");
    expect(automationCreateOverlay.querySelector(".automation-time-input")!.value).toBe("07:15");
    const dayButtons = automationCreateOverlay.querySelectorAll(".automation-day-btn");
    expect(
      dayButtons.filter((btn) => btn.className.split(/\s+/).includes("is-active")).map(
        (btn) => btn.getAttribute("data-day"),
      ),
    ).toEqual(["MO", "WE"]);
    // The permission is part of the record, so the box shows what it holds.
    expect(
      automationCreateOverlay.querySelector(".automation-allow-shell-input")!.checked,
    ).toBe(true);
    // The title and the submit label say this is an edit.
    expect(
      automationCreateOverlay.querySelector(".automation-create-title")!.textContent,
    ).toBe("Edit automation");
  });

  it("saves the edit against the revision it read", () => {
    const { sidebar, automationsPanel, automationCreateOverlay, postMessages } = createHarness();
    sidebar.renderAutomations({
      automations: [automation({ revision: 4, rrule: "FREQ=CRON;EXPR=0 2 * * *" })],
    });
    automationsPanel
      .querySelectorAll(".automation-card")[0]
      .querySelectorAll(".task-action-btn")[2]
      .dispatch("click");

    const nameInput = automationCreateOverlay.querySelector(".automation-name-input")!;
    nameInput.value = "Nightly, renamed";
    nameInput.dispatch("input");

    postMessages.length = 0;
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    expect(postMessages).toEqual([
      {
        type: "updateAutomation",
        id: "auto-1",
        revision: 4,
        name: "Nightly, renamed",
        prompt: "run the suite",
        // A daily cron comes back as the daily preset, so the rrule is the one
        // the form builds rather than the bytes it read.
        rrule: "FREQ=CRON;EXPR=0 2 * * *",
        allowShell: false,
      },
    ]);
  });

  it("keeps an expression the form cannot express, rather than rewriting it", () => {
    const { sidebar, automationsPanel, automationCreateOverlay, postMessages } = createHarness();
    sidebar.renderAutomations({
      automations: [automation({ revision: 1, rrule: "FREQ=CRON;EXPR=*/17 * * * *" })],
    });
    automationsPanel
      .querySelectorAll(".automation-card")[0]
      .querySelectorAll(".task-action-btn")[2]
      .dispatch("click");

    // No preset matches, so the form shows the custom field with the text intact.
    const preset = automationCreateOverlay.querySelector(".automation-preset-select")!;
    expect(preset.value).toBe("custom");
    expect(automationCreateOverlay.querySelector(".automation-rrule-input")!.value).toBe(
      "FREQ=CRON;EXPR=*/17 * * * *",
    );

    postMessages.length = 0;
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    expect(postMessages[0].rrule).toBe("FREQ=CRON;EXPR=*/17 * * * *");
  });

  it("keeps an hourly schedule's minute instead of resetting it to the hour", () => {
    // Editing used to rewrite every hourly record as minute zero, which moves
    // when it runs. The minute is part of the record and comes back with it.
    const { sidebar, automationsPanel, automationCreateOverlay, postMessages } = createHarness();
    sidebar.renderAutomations({
      automations: [automation({ revision: 3, rrule: "FREQ=HOURLY;INTERVAL=1;BYMINUTE=30" })],
    });
    automationsPanel
      .querySelectorAll(".automation-card")[0]
      .querySelectorAll(".task-action-btn")[2]
      .dispatch("click");

    expect(automationCreateOverlay.querySelector(".automation-preset-select")!.value).toBe(
      "hourly",
    );
    expect(automationCreateOverlay.querySelector(".automation-minute-input")!.value).toBe("30");

    postMessages.length = 0;
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    expect(postMessages[0].rrule).toBe("FREQ=HOURLY;INTERVAL=1;BYMINUTE=30");
  });

  it("leaves an hourly record it cannot reproduce in the custom field", () => {
    // Every three hours is not the hourly preset, and claiming it would reset
    // the interval to one hour on save.
    const { sidebar, automationsPanel, automationCreateOverlay, postMessages } = createHarness();
    sidebar.renderAutomations({
      automations: [automation({ revision: 1, rrule: "FREQ=HOURLY;INTERVAL=3;BYMINUTE=10" })],
    });
    automationsPanel
      .querySelectorAll(".automation-card")[0]
      .querySelectorAll(".task-action-btn")[2]
      .dispatch("click");

    expect(automationCreateOverlay.querySelector(".automation-preset-select")!.value).toBe(
      "custom",
    );

    postMessages.length = 0;
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    expect(postMessages[0].rrule).toBe("FREQ=HOURLY;INTERVAL=3;BYMINUTE=10");
  });

  it("leaves a one-off with seconds in the custom field", () => {
    // The form has no seconds, so adopting the one-off preset would drop them.
    const { sidebar, automationsPanel, automationCreateOverlay, postMessages } = createHarness();
    sidebar.renderAutomations({
      automations: [automation({ revision: 1, rrule: "FREQ=ONCE;AT=2026-12-01T09:00:30" })],
    });
    automationsPanel
      .querySelectorAll(".automation-card")[0]
      .querySelectorAll(".task-action-btn")[2]
      .dispatch("click");

    expect(automationCreateOverlay.querySelector(".automation-preset-select")!.value).toBe(
      "custom",
    );

    postMessages.length = 0;
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    expect(postMessages[0].rrule).toBe("FREQ=ONCE;AT=2026-12-01T09:00:30");
  });

  it("saves an old one-off whose moment has passed", () => {
    // Editing is not creating: a finished one-off is edited for its name or
    // text, and refusing that because its date is in the past would trap it.
    const { sidebar, automationsPanel, automationCreateOverlay, postMessages } = createHarness();
    sidebar.renderAutomations({
      automations: [automation({ revision: 2, rrule: "FREQ=ONCE;AT=2020-01-01T09:00" })],
    });
    automationsPanel
      .querySelectorAll(".automation-card")[0]
      .querySelectorAll(".task-action-btn")[2]
      .dispatch("click");

    postMessages.length = 0;
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    expect(postMessages).toHaveLength(1);
    expect(postMessages[0].rrule).toBe("FREQ=ONCE;AT=2020-01-01T09:00");
  });

  it("asks the host to re-read the schedules from the toolbar", () => {
    const { sidebar, automationsPanel, postMessages } = createHarness();
    sidebar.renderAutomations({ automations: [] });

    postMessages.length = 0;
    // The create button sits first; the refresh is the one after it.
    automationsPanel.querySelector(".task-toolbar")!.children[1].dispatch("click");

    expect(postMessages).toEqual([{ type: "refreshAutomations" }]);
  });

  it("says a failed read failed instead of claiming there are no schedules", () => {
    const { sidebar, automationsPanel } = createHarness();

    sidebar.renderAutomations({
      automations: [],
      problem: "Could not read automations.",
    });

    expect(automationsPanel.querySelector(".work-empty-text")!.textContent).toBe(
      "Could not read automations.",
    );
    expect(automationsPanel.querySelectorAll(".work-empty").length).toBe(1);
  });

  it("takes the prompt from a parked memo, leaving the memo itself alone", () => {
    const { sidebar, automationCreateOverlay, postMessages } = createHarness();
    sidebar.renderMemos({
      groups: [
        memoGroup({
          items: [{ id: "q-1", text: "run the suite\nand push", ts: 100, attachments: 0 }],
        }),
      ],
    });

    sidebar.openAutomationCreateDialog();
    automationCreateOverlay.querySelectorAll(".automation-source-btn")[1].dispatch("click");

    const rows = automationCreateOverlay.querySelectorAll(".automation-memo-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].querySelector(".automation-memo-text")!.textContent).toBe("run the suite");

    rows[0].dispatch("click");

    // One click copies the memo whole — the second line included — into the
    // prompt box; picking is not running, so nothing has been sent yet.
    const prompt = automationCreateOverlay.querySelector(".automation-prompt-input")!;
    expect(prompt.value).toBe("run the suite\nand push");
    expect(
      automationCreateOverlay.querySelectorAll(".automation-memo-row.is-selected"),
    ).toHaveLength(1);

    const nameInput = automationCreateOverlay.querySelector(".automation-name-input")!;
    nameInput.value = "Nightly";
    nameInput.dispatch("input");

    postMessages.length = 0;
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    expect(postMessages).toEqual([
      {
        type: "createAutomation",
        name: "Nightly",
        prompt: "run the suite\nand push",
        // Default schedule: daily at 09:00, as a standard five-field cron.
        rrule: "FREQ=CRON;EXPR=0 9 * * *",
        // Executing is a choice the form makes explicitly, and it starts off.
        allowShell: false,
      },
    ]);
    // Still open: the host has not answered yet, and only its answer may close
    // a form holding what the reader typed.
    expect(automationCreateOverlay.style.display).toBe("flex");
    expect(
      automationCreateOverlay.querySelector(".automation-create-submit")!.disabled,
    ).toBe(true);
  });

  it("closes the form when the engine accepts the schedule", () => {
    const { sidebar, automationCreateOverlay } = createHarness();
    sidebar.openAutomationCreateDialog();

    sidebar.settleAutomationSave(true);

    expect(automationCreateOverlay.style.display).toBe("none");
  });

  it("keeps the form and shows why the engine refused", () => {
    const { sidebar, automationCreateOverlay } = createHarness();
    sidebar.openAutomationCreateDialog();

    sidebar.settleAutomationSave(false, "Unsupported RRULE FREQ 'DAILY'");

    expect(automationCreateOverlay.style.display).toBe("flex");
    expect(
      automationCreateOverlay.querySelector(".automation-form-problem")!.textContent,
    ).toBe("Unsupported RRULE FREQ 'DAILY'");
    // The button is live again, so the reader can fix the schedule and retry.
    expect(
      automationCreateOverlay.querySelector(".automation-create-submit")!.disabled,
    ).toBe(false);
  });

  it("builds a weekly rrule from the picked days", () => {
    const { sidebar, automationCreateOverlay, postMessages } = createHarness();
    sidebar.openAutomationCreateDialog();

    const preset = automationCreateOverlay.querySelector(".automation-preset-select")!;
    preset.value = "weekly";
    preset.dispatch("change");

    // Wednesday is added to Monday, which starts picked.
    automationCreateOverlay.querySelectorAll(".automation-day-btn")[2].dispatch("click");

    const nameInput = automationCreateOverlay.querySelector(".automation-name-input")!;
    nameInput.value = "Weekly report";
    nameInput.dispatch("input");
    const prompt = automationCreateOverlay.querySelector(".automation-prompt-input")!;
    prompt.value = "summarize the week";
    prompt.dispatch("input");

    postMessages.length = 0;
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    expect(postMessages).toEqual([
      {
        type: "createAutomation",
        name: "Weekly report",
        prompt: "summarize the week",
        rrule: "FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=9;BYMINUTE=0",
        allowShell: false,
      },
    ]);
  });

  it("picks up a memo parked while the form is open", () => {
    const { sidebar, automationCreateOverlay } = createHarness();
    sidebar.renderMemos({ groups: [] });
    sidebar.openAutomationCreateDialog();
    automationCreateOverlay.querySelectorAll(".automation-source-btn")[1].dispatch("click");
    expect(automationCreateOverlay.querySelectorAll(".automation-memo-row")).toHaveLength(0);

    // The host pushes the queue after every mutation; the picker follows that
    // snapshot instead of keeping the empty list it opened with.
    sidebar.renderMemos({ groups: [memoGroup()] });

    expect(automationCreateOverlay.querySelectorAll(".automation-memo-row")).toHaveLength(1);
  });

  it("carries the execute switch when the reader turns it on", () => {
    const { sidebar, automationCreateOverlay, postMessages } = createHarness();
    sidebar.openAutomationCreateDialog();

    const nameInput = automationCreateOverlay.querySelector(".automation-name-input")!;
    nameInput.value = "Nightly";
    nameInput.dispatch("input");
    const prompt = automationCreateOverlay.querySelector(".automation-prompt-input")!;
    prompt.value = "run the suite";
    prompt.dispatch("input");
    const allowShell = automationCreateOverlay.querySelector(".automation-allow-shell-input")!;
    allowShell.checked = true;
    allowShell.dispatch("change");

    postMessages.length = 0;
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    expect(postMessages[0].allowShell).toBe(true);
  });

  it("refuses to create from an empty form, and says what it is waiting for", () => {
    const { sidebar, automationCreateOverlay, postMessages } = createHarness();
    sidebar.openAutomationCreateDialog();

    postMessages.length = 0;
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    expect(postMessages).toEqual([]);
    // Still open, so the reader can see what is missing.
    expect(automationCreateOverlay.style.display).toBe("flex");
    // A Create that does nothing reads as a broken button. The form names the
    // two fields it still needs instead of silently refusing.
    const problem = automationCreateOverlay.querySelector(".automation-form-problem")!;
    // The separator follows the language: an English sentence does not borrow
    // the Chinese list comma.
    expect(problem.textContent).toBe("Still needed: a name, the content");
    expect(problem.style.display).toBe("block");
  });

  it("offers no time box for an hourly schedule, which has no hour to pick", () => {
    const { sidebar, automationCreateOverlay, postMessages } = createHarness();
    sidebar.openAutomationCreateDialog();

    const preset = automationCreateOverlay.querySelector(".automation-preset-select")!;
    preset.value = "hourly";
    preset.dispatch("change");

    // An hour-of-day would be ignored by an every-hour schedule, so offering
    // one would be a control that does nothing.
    expect(automationCreateOverlay.querySelector(".automation-time-input")).toBe(null);

    const nameInput = automationCreateOverlay.querySelector(".automation-name-input")!;
    nameInput.value = "Hourly";
    nameInput.dispatch("input");
    const prompt = automationCreateOverlay.querySelector(".automation-prompt-input")!;
    prompt.value = "poll the queue";
    prompt.dispatch("input");

    postMessages.length = 0;
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    expect(postMessages[0].rrule).toBe("FREQ=HOURLY;INTERVAL=1;BYMINUTE=0");
  });

  it("orders the picked days from Monday, not in click order", () => {
    const { sidebar, automationCreateOverlay, postMessages } = createHarness();
    sidebar.openAutomationCreateDialog();

    const preset = automationCreateOverlay.querySelector(".automation-preset-select")!;
    preset.value = "weekly";
    preset.dispatch("change");
    // Sunday, then Tuesday. Monday is picked by default; the expression should
    // still read MO,TU,SU rather than in the order the buttons were clicked.
    const days = automationCreateOverlay.querySelectorAll(".automation-day-btn");
    days[6].dispatch("click");
    days[1].dispatch("click");

    const nameInput = automationCreateOverlay.querySelector(".automation-name-input")!;
    nameInput.value = "Twice";
    nameInput.dispatch("input");
    const prompt = automationCreateOverlay.querySelector(".automation-prompt-input")!;
    prompt.value = "check";
    prompt.dispatch("input");

    postMessages.length = 0;
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    expect(postMessages[0].rrule).toBe("FREQ=WEEKLY;BYDAY=MO,TU,SU;BYHOUR=9;BYMINUTE=0");
  });

  it("does not resurrect a form the reader closed while a create was in flight", () => {
    const { sidebar, automationCreateOverlay } = createHarness();
    sidebar.openAutomationCreateDialog();
    const nameInput = automationCreateOverlay.querySelector(".automation-name-input")!;
    nameInput.value = "Nightly";
    nameInput.dispatch("input");
    const prompt = automationCreateOverlay.querySelector(".automation-prompt-input")!;
    prompt.value = "run the suite";
    prompt.dispatch("input");
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    // Dismissed before the host answers: the form is gone and stays gone.
    automationCreateOverlay.querySelector(".automation-create-cancel")!.dispatch("click");

    expect(automationCreateOverlay.style.display).toBe("none");
    // A late answer settles nothing that is still open.
    sidebar.settleAutomationSave(false, "too late");
    expect(automationCreateOverlay.style.display).toBe("none");
  });

  it("clears the refusal as soon as the reader answers it", () => {
    const { sidebar, automationCreateOverlay } = createHarness();
    sidebar.openAutomationCreateDialog();
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    const nameInput = automationCreateOverlay.querySelector(".automation-name-input")!;
    nameInput.value = "Nightly";
    nameInput.dispatch("input");

    const problem = automationCreateOverlay.querySelector(".automation-form-problem")!;
    expect(problem.textContent).toBe("");
    expect(problem.style.display).toBe("none");
  });

  it("creates a one-off with the date the box already shows", () => {
    // The date box is pre-filled with tomorrow and its value only reaches the
    // draft through an input event. Submitting without touching it must still
    // carry that day, rather than failing on a field that looks filled in.
    const { sidebar, automationCreateOverlay, postMessages } = createHarness();
    sidebar.openAutomationCreateDialog();

    const preset = automationCreateOverlay.querySelector(".automation-preset-select")!;
    preset.value = "once";
    preset.dispatch("change");

    const dateInput = automationCreateOverlay.querySelector(".automation-date-input")!;
    expect(dateInput.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const nameInput = automationCreateOverlay.querySelector(".automation-name-input")!;
    nameInput.value = "One shot";
    nameInput.dispatch("input");
    const prompt = automationCreateOverlay.querySelector(".automation-prompt-input")!;
    prompt.value = "check the release notes";
    prompt.dispatch("input");

    postMessages.length = 0;
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    expect(postMessages).toHaveLength(1);
    expect(postMessages[0].type).toBe("createAutomation");
    expect(String(postMessages[0].rrule)).toBe(
      `FREQ=ONCE;AT=${dateInput.value}T09:00`,
    );
  });

  it("carries a memo's attachments into the content as readable paths", () => {
    const { sidebar, automationCreateOverlay, postMessages } = createHarness();
    sidebar.renderMemos({
      groups: [
        memoGroup({
          items: [
            {
              id: "q-1",
              text: "check these\nand report",
              ts: 100,
              attachments: 2,
              // What the host writes for a pick: text, then one line per
              // attachment in the same form a send uses.
              pickPrompt:
                "check these\nand report\n@/w/src/a.ts\n[Attached image: /w/shot.png]",
            },
          ],
        }),
      ],
    });
    sidebar.openAutomationCreateDialog();

    // The row says how many ride along, so the reader is not surprised later.
    const row = automationCreateOverlay.querySelectorAll(".automation-memo-row")[0];
    expect(row.querySelector(".automation-memo-clip")!.textContent).toBe("📎 2");

    row.dispatch("click");

    // Text first, then the same lines a send would write: a file as a mention
    // the run can read, an image as a path it can open.
    const prompt = automationCreateOverlay.querySelector(".automation-prompt-input")!;
    expect(prompt.value).toBe(
      "check these\nand report\n@/w/src/a.ts\n[Attached image: /w/shot.png]",
    );

    postMessages.length = 0;
    automationCreateOverlay.querySelector(".automation-create-submit")!.dispatch("click");

    expect(postMessages[0].prompt).toBe(
      "check these\nand report\n@/w/src/a.ts\n[Attached image: /w/shot.png]",
    );
  });

  it("takes a memo with no attachments as its text alone", () => {
    const { sidebar, automationCreateOverlay } = createHarness();
    sidebar.renderMemos({ groups: [memoGroup()] });
    sidebar.openAutomationCreateDialog();

    const row = automationCreateOverlay.querySelectorAll(".automation-memo-row")[0];
    // No badge and no trailing newline: nothing to say about attachments.
    expect(row.querySelector(".automation-memo-clip")).toBe(null);

    row.dispatch("click");

    expect(automationCreateOverlay.querySelector(".automation-prompt-input")!.value).toBe(
      "run the suite",
    );
  });

  it("names an unnamed schedule from the memo it takes", () => {
    const { sidebar, automationCreateOverlay } = createHarness();
    sidebar.renderMemos({ groups: [memoGroup()] });
    sidebar.openAutomationCreateDialog();

    automationCreateOverlay.querySelectorAll(".automation-memo-row")[0].dispatch("click");

    // The name field is filled from the memo's first line, so Create is not
    // refused for a field the reader never saw as empty.
    const nameInput = automationCreateOverlay.querySelector(".automation-name-input")!;
    expect(nameInput.value).toBe("run the suite");
  });
});

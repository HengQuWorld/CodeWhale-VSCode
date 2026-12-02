/**
 * Runtime test for the Changes panel's Locate action.
 *
 * The sidebar lists one row per recorded change and can scroll the stream back
 * to the card that change came from. Both sides name the change the same way
 * (the engine's call id, or the file path plus the change's index in that
 * file's history), and the lookup is a DOM walk — which a string assertion on
 * the generated script cannot check. This drives the real IIFE in a DOM
 * stand-in, the same way the sidebar and event-handler suites do.
 *
 * Executing the whole IIFE is deliberate: a runtime error anywhere in the
 * webview script block stops the entire block (see AGENTS.md), so a passing run
 * here is also the guard that this module still initialises at all.
 */
import { describe, expect, it } from "vitest";
import vm from "node:vm";
import { getMessagesScript } from "./webview-js-messages";
import { getUtilitiesScript } from "./webview-js-utilities";
import { makeTr } from "./webview-test-helpers";

/** `className` is the source of truth, as it is in a browser: the scripts
 *  under test set one and query the other, so a set that drifted from the
 *  string would hide exactly the wiring these tests exist to check. */
class FakeClassList {
  constructor(private readonly owner: FakeElement) {}

  private values(): string[] {
    return this.owner.className.split(/\s+/).filter(Boolean);
  }

  private write(values: string[]): void {
    this.owner.className = values.join(" ");
  }

  contains(name: string): boolean {
    return this.values().includes(name);
  }

  add(name: string): void {
    if (!this.contains(name)) this.write([...this.values(), name]);
  }

  remove(name: string): void {
    this.write(this.values().filter((value) => value !== name));
  }

  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.contains(name) : force;
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

/** `.a.b`, optionally followed by one `[attr="value"]` pair; anything else
 *  answers nothing. That covers every selector the messages module asks for on
 *  the conversation element. */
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

/** Read a custom property off a stand-in element's style. The stand-in's
 *  `style` is declared as a plain record so property assignment reads like a
 *  browser's, and only its custom-property half needs the cast. */
function cssVar(el: FakeElement, name: string): string {
  const style = el.style as unknown as { getPropertyValue(prop: string): string };
  return String(style.getPropertyValue(name));
}

/** A `style` stand-in with both faces a browser's CSSStyleDeclaration
 *  offers: plain property assignment (`el.style.top = '10%'`), which the
 *  messages script uses for the dots' places and the rows' intrinsic sizes, and
 *  custom properties (`setProperty('--nav-dot-size', ...)`), which the rail
 *  uses to size its dots to the room between them. */
function makeStyle(): Record<string, string> {
  const values = new Map<string, string>();
  const style = new Proxy({} as Record<string, string>, {
    get(_target, prop: string) {
      if (prop === "getPropertyValue") return (name: string) => values.get(name) ?? "";
      if (prop === "setProperty") {
        return (name: string, value: string) => {
          values.set(name, String(value));
        };
      }
      if (prop === "removeProperty") {
        return (name: string) => {
          values.delete(name);
        };
      }
      return values.get(prop) ?? "";
    },
    set(_target, prop: string, value: unknown) {
      values.set(prop, String(value));
      return true;
    },
  });
  return style;
}

class FakeElement {
  public className = "";
  public id = "";
  public tagName = "";
  /** How many times the module asked this element to take focus. */
  public focusCalls = 0;
  public classList = new FakeClassList(this);
  public textContent = "";
  public value = "";
  /** What the confirm button's own state hangs on; a real element reflects it
   *  to the `disabled` attribute, which the click handler's guard reads. */
  public disabled = false;
  public style: Record<string, string> = makeStyle();
  public dataset: Record<string, string> = {};
  /** Every value assigned to scrollTop, oldest first. The settle is about
   *  *when* the view is pinned (once per rebuild, then again per painted
   *  frame), which the final value alone cannot show. */
  public scrollTopWrites: number[] = [];
  private scrollTopValue = 0;
  get scrollTop(): number {
    return this.scrollTopValue;
  }
  set scrollTop(value: number) {
    // A real element cannot scroll past its content, and the module's pin leans
    // on exactly that: an assignment that would land past the end moves
    // nothing and emits no scroll event. Without the clamp here, a stand-in
    // would report a move the browser never made — and the listener's record of
    // its own pins could never be exercised at all.
    this.scrollTopValue = this.scrollHeight > 0
      ? Math.min(value, Math.max(0, this.scrollHeight - this.clientHeight))
      : value;
    this.scrollTopWrites.push(this.scrollTopValue);
  }
  public scrollHeight = 0;
  public clientHeight = 0;
  /** What the browser reflects the `hidden` attribute to; the pinned prompt
   *  bar is shown and hidden through it. */
  public hidden = false;
  public offsetWidth = 0;
  public offsetHeight = 0;
  public offsetTop = 0;
  /** Viewport top the scroll maths reads; 0 for the container itself. */
  public rectTop = 0;
  /** Viewport right edge the rail's reveal measures from; 0 unless a test sets
   *  it, which is what the transcript's scrollbar side is. */
  public rectRight = 0;
  /** Viewport left edge, for the menu's "is this over the scrollbar" reading. */
  public rectLeft = 0;
  /** Width without the scrollbar: the transcript menu tells a right-click on the
   *  bar from one on the words by whether it landed past this. */
  public clientWidth = 0;
  public parentElement: FakeElement | null = null;
  public children: FakeElement[] = [];
  public scrollCalls: Array<Record<string, unknown>> = [];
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
    // `addMessage` builds a bubble as an HTML string and then looks pieces of
    // it up by class (`el.querySelector('.message-body')`). Hand the string a
    // flat stand-in per `class`/`id` attribute so those lookups resolve;
    // nested markup is flattened, which is all the elements this module
    // queries by class need.
    for (const match of value.matchAll(/class="([^"]+)"|id="([^"]+)"/g)) {
      const element = new FakeElement();
      if (match[1]) element.className = match[1];
      if (match[2]) element.id = match[2];
      element.parentElement = this;
      this.children.push(element);
    }
  }

  addEventListener(name: string, handler: (event: unknown) => void): void {
    this.listeners.set(name, handler);
  }

  dispatch(name: string, event: unknown = {}): void {
    this.listeners.get(name)?.(event);
  }

  appendChild(child: FakeElement): FakeElement {
    this.detach(child);
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  /** The rail's clearing walks its children one at a time — it cannot assign
   *  innerHTML there, the rail is the element doing the clearing — so the
   *  stand-in has to offer both ends of that walk. */
  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  /** A settled card inserts its note beside the header, so the stand-in needs
   *  the same pair of positional reads a real node offers there. A stand-in
   *  without them would append and a test of where the note lands would pass
   *  without ever looking. */
  get nextSibling(): FakeElement | null {
    const parent = this.parentElement;
    if (!parent) return null;
    const index = parent.children.indexOf(this);
    return index >= 0 ? parent.children[index + 1] ?? null : null;
  }

  insertBefore(child: FakeElement, before: FakeElement | null): FakeElement {
    this.detach(child);
    child.parentElement = this;
    const index = before ? this.children.indexOf(before) : -1;
    if (index >= 0) this.children.splice(index, 0, child);
    else this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    this.detach(child);
    return child;
  }

  remove(): void {
    if (this.parentElement) this.parentElement.detach(this);
    this.parentElement = null;
  }

  closest(selector?: string): FakeElement | null {
    let node: FakeElement | null = this.parentElement;
    while (node) {
      if (matchesSelector(node, selector)) return node;
      node = node.parentElement;
    }
    return null;
  }

  getBoundingClientRect(): {
    top: number;
    left?: number;
    height: number;
    right?: number;
    width?: number;
  } {
    return {
      top: this.rectTop,
      left: this.rectLeft,
      height: this.offsetHeight,
      right: this.rectRight,
      width: this.offsetWidth,
    };
  }

  /** The transcript menu is removed through `parentNode`, the way a browser
   *  node is; the stand-in otherwise speaks in `parentElement`. */
  get parentNode(): FakeElement | null {
    return this.parentElement;
  }

  /** Whether a node sits inside this one — the menu asks before treating a
   *  press as "outside" and closing itself on the click that chose an entry. */
  contains(node: FakeElement | null): boolean {
    let current: FakeElement | null = node;
    while (current) {
      if (current === this) return true;
      current = current.parentElement;
    }
    return false;
  }

  scrollTo(options: Record<string, unknown>): void {
    this.scrollCalls.push(options);
    this.scrollTop = Number(options.top ?? this.scrollTop);
  }

  focus(): void {
    this.focusCalls++;
  }

  querySelectorAll(selector?: string): FakeElement[] {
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

function createHarness(options: { frames?: Array<() => void>; timers?: Array<() => void> } = {}) {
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
  const windowObj: Record<string, any> = {
    __wvI18n: makeTr(),
    __wvEscapeHtml: (value: unknown) => String(value ?? ""),
    __wvVscode: { postMessage: (msg: Record<string, unknown>) => postMessages.push(msg) },
    __wvDiffStore: new Map<string, string>(),
    __wvDiffIdCounter: { value: 0 },
    __wvApiCapabilities: {},
    addEventListener: () => {},
    // No selection unless a test makes one: with text selected the transcript
    // leaves its right-click to the host's own menu.
    getSelection: () => "",
  };

  // Every element the script creates, so a lookup by id (`msg-<id>` for a
  // message it drew, the way `renderPlanApproveButton` and
  // `renderTurnForkAction` find their host) resolves to the element that is
  // actually in the tree instead of a fresh detached one.
  const created: FakeElement[] = [];
  /** The document's own listeners: the transcript menu closes on a press
   *  elsewhere and on Escape, and both are document-level. */
  const docListeners = new Map<string, Array<(event: unknown) => void>>();
  const bodyEl = new FakeElement();
  const documentObj = {
    body: bodyEl,
    // A later element with an id wins: the menu is built and torn down per
    // right-click, and a lookup must find the one on screen, not the first one
    // ever created.
    getElementById: (id: string) =>
      [...created].reverse().find((el) => el.id === id) ?? getEl(id),
    createElement: () => {
      const element = new FakeElement();
      created.push(element);
      return element;
    },
    querySelectorAll: () => [] as FakeElement[],
    addEventListener: (name: string, handler: (event: unknown) => void) => {
      const list = docListeners.get(name) ?? [];
      list.push(handler);
      docListeners.set(name, list);
    },
  };
  const dispatchDoc = (name: string, event: unknown = {}): void => {
    for (const handler of docListeners.get(name) ?? []) handler(event);
  };

  // Timer callbacks are dropped unless a test asks to run them; the rail's
  // scroll throttle is one of those, and a test that wants it collects it.
  // clearTimeout has to bite, though: a delayed hide that was called off must
  // not fire when the collected queue is run, which is the whole point of
  // calling it off.
  let timerSeq = 0;
  const timerKills = new Map<number, () => void>();
  const context = vm.createContext({
    window: windowObj,
    document: documentObj,
    setTimeout: (callback: () => void) => {
      timerSeq += 1;
      const id = timerSeq;
      let alive = true;
      timerKills.set(id, () => { alive = false; });
      options.timers?.push(() => { if (alive) callback(); });
      return id;
    },
    clearTimeout: (id?: number) => {
      if (typeof id !== "number") return;
      const kill = timerKills.get(id);
      if (kill) kill();
    },
    // `addMessage` schedules its nav-dot refresh on a frame, and a jump onto a
    // row that was never painted re-anchors on the next one. Tests that wait for
    // a frame collect the callbacks; the rest only need the stand-in to exist.
    requestAnimationFrame: (callback: () => void) => {
      options.frames?.push(callback);
      return 0;
    },
    console,
  });
  // The utilities module runs first, as it does in the template: the messages
  // module formats a turn's length with the shared elapsed formatter, and a
  // stand-in here could drift from the one that ships. The helpers the rest of
  // this file asserts against are then put back as this harness's own stubs.
  vm.runInContext(getUtilitiesScript(makeTr()), context);
  windowObj.__wvEscapeHtml = (value: unknown) => String(value ?? "");
  windowObj.__wvI18n = makeTr();
  vm.runInContext(getMessagesScript(makeTr()), context);

  const messagesEl = getEl("messages");
  const messages = windowObj.__wvMessages as Record<string, any>;

  /** A change card as `renderFileChangeCard` tags one. */
  const addCard = (attrs: { path: string; index?: number | string; callId?: string }): FakeElement => {
    const card = new FakeElement();
    card.className = "file-change-card";
    card.setAttribute("data-fc-path", attrs.path);
    card.setAttribute("data-fc-index", attrs.index === undefined ? "" : String(attrs.index));
    card.setAttribute("data-fc-call-id", attrs.callId ?? "");
    messagesEl.appendChild(card);
    return card;
  };

  return { messages, messagesEl, addCard, getEl, window: windowObj, postMessages, document: documentObj, dispatchDoc, bodyEl };
}

describe("revealFileChangeCard", () => {
  it("initialises the module and exposes the reveal action", () => {
    const { messages } = createHarness();
    // A throw anywhere in the IIFE would have left this undefined.
    expect(typeof messages.revealFileChangeCard).toBe("function");
    expect(typeof messages.renderFileChangeCard).toBe("function");
  });

  it("returns markup the sidebar's Locate action can resolve", () => {
    const { messages } = createHarness();
    // The half the DOM stand-in cannot check: the card this module actually
    // renders has to carry the attributes revealFileChangeCard matches on.
    const html = messages.renderFileChangeCard({
      filePath: "src/a.ts",
      changeType: "modified",
      addedLines: 1,
      removedLines: 1,
      diff: "--- a\n+++ b\n",
      changeIndex: 2,
      callId: "call-7",
      toolName: "edit",
    });

    expect(html).toContain('class="file-change-card" data-fc-path="src/a.ts"');
    expect(html).toContain('data-fc-index="2"');
    expect(html).toContain('data-fc-call-id="call-7"');
  });

  it("marks a change a command made, so the badge cannot read as its edit", () => {
    const { messages } = createHarness();
    // The record is the difference between the restore points around one
    // call, not an edit that call's tool made. The card says so, and carries
    // the class the live redraw replaces it by.
    const html = messages.renderFileChangeCard({
      filePath: "out/result.json",
      changeType: "created",
      addedLines: 3,
      removedLines: 0,
      diff: "--- a\n+++ b\n",
      changeIndex: 0,
      callId: "call_shell",
      toolName: "exec_shell",
      fromCommand: true,
    });

    expect(html).toContain('class="file-change-card is-from-call"');
    expect(html).toContain('class="fc-source"');
    expect(html).toContain('data-fc-call-id="call_shell"');
    // The engine's patch is what puts a Diff button on the card at all: a
    // command's first paint carries paths and no patch, so the button only
    // appears once the call-change route has answered.
    expect(html).toContain('class="fc-view-diff"');
  });

  it("leaves a command's card without a Diff action until a patch exists", () => {
    const { messages } = createHarness();
    const html = messages.renderFileChangeCard({
      filePath: "out/result.json",
      changeType: "modified",
      addedLines: 0,
      removedLines: 0,
      callId: "call_shell",
      toolName: "exec_shell",
      fromCommand: true,
    });

    // Paths only — the first paint. Nothing to open, so no button that would
    // open an empty diff.
    expect(html).toContain('class="file-change-card is-from-call"');
    expect(html).not.toContain('class="fc-view-diff"');
  });

  it("draws one card per path a command changed", () => {
    const { messages } = createHarness();
    // A file tool reports one change, so it gets one card; a command's span
    // can name any number of paths, and a single card could only show one.
    const html = messages.renderToolCall("msg-1", {
      name: "exec_shell",
      input: { command: "python gen.py" },
      status: "complete",
      callId: "call_shell",
      fileChanges: [
        {
          filePath: "out/result.json",
          changeType: "created",
          addedLines: 3,
          removedLines: 0,
          callId: "call_shell",
          fromCommand: true,
        },
        {
          filePath: "build/log.txt",
          changeType: "modified",
          addedLines: 1,
          removedLines: 1,
          callId: "call_shell",
          fromCommand: true,
        },
      ],
    }, 0);

    expect(html.split('class="file-change-card is-from-call"')).toHaveLength(3);
    expect(html).toContain("out/result.json");
    expect(html).toContain("build/log.txt");
  });

  it("leaves the identity empty on a recording that carries neither", () => {
    const { messages } = createHarness();
    // An older recording: no call id, no index. The card must still tag the
    // path, which is the fallback the lookup falls back to.
    const html = messages.renderFileChangeCard({
      filePath: "old.ts",
      changeType: "modified",
      addedLines: 1,
      removedLines: 1,
      diff: "--- a\n+++ b\n",
      toolName: "edit",
    });

    expect(html).toContain('data-fc-path="old.ts"');
    expect(html).toContain('data-fc-index=""');
    expect(html).toContain('data-fc-call-id=""');
  });

  it("lands on the change whose call id the row carries", () => {
    const { messages, addCard } = createHarness();
    const first = addCard({ path: "src/a.ts", index: 0, callId: "call-1" });
    const second = addCard({ path: "src/a.ts", index: 1, callId: "call-2" });
    const other = addCard({ path: "src/b.ts", index: 0, callId: "call-3" });

    const found = messages.revealFileChangeCard({
      filePath: "src/a.ts",
      callId: "call-2",
      changeIndex: 1,
    });

    expect(found).toBe(true);
    // One file changing twice must not send the reader to the wrong card.
    expect(second.classList.contains("jump-flash")).toBe(true);
    expect(first.classList.contains("jump-flash")).toBe(false);
    expect(other.classList.contains("jump-flash")).toBe(false);
  });

  it("scrolls the conversation to the card it found", () => {
    const { messages, messagesEl, addCard } = createHarness();
    const card = addCard({ path: "src/a.ts", index: 0, callId: "call-1" });
    card.rectTop = 240;

    messages.revealFileChangeCard({ filePath: "src/a.ts", callId: "call-1", changeIndex: 0 });

    expect(messagesEl.scrollCalls).toHaveLength(1);
    expect(messagesEl.scrollCalls[0].behavior).toBe("smooth");
    expect(messagesEl.scrollTop).toBeGreaterThan(0);
  });

  it("falls back to the path and index when the recording has no call id", () => {
    const { messages, addCard } = createHarness();
    const first = addCard({ path: "src/a.ts", index: 0 });
    const second = addCard({ path: "src/a.ts", index: 1 });

    const found = messages.revealFileChangeCard({ filePath: "src/a.ts", changeIndex: 1 });

    expect(found).toBe(true);
    expect(second.classList.contains("jump-flash")).toBe(true);
    expect(first.classList.contains("jump-flash")).toBe(false);
  });

  it("prefers the later card when two turns share a path and index", () => {
    const { messages, addCard } = createHarness();
    // A recording old enough to carry no call id: an earlier turn left a card
    // with the same path and index, and the panel lists the current turn's
    // change. The stream is in chronological order, so the current turn's card
    // is the one appended last.
    const older = addCard({ path: "src/a.ts", index: 0 });
    const current = addCard({ path: "src/a.ts", index: 0 });

    expect(messages.revealFileChangeCard({ filePath: "src/a.ts", changeIndex: 0 })).toBe(true);
    expect(current.classList.contains("jump-flash")).toBe(true);
    expect(older.classList.contains("jump-flash")).toBe(false);
  });

  it("falls back to the file when neither identity is known", () => {
    const { messages, addCard } = createHarness();
    const first = addCard({ path: "src/a.ts", index: 0 });
    addCard({ path: "src/b.ts", index: 0 });

    // A row with no index at all: landing on the file beats landing nowhere.
    expect(messages.revealFileChangeCard({ filePath: "src/a.ts" })).toBe(true);
    expect(first.classList.contains("jump-flash")).toBe(true);
  });

  it("reports a miss instead of scrolling to an unrelated card", () => {
    const { messages, messagesEl, addCard } = createHarness();
    const card = addCard({ path: "src/a.ts", index: 0, callId: "call-1" });

    expect(messages.revealFileChangeCard({ filePath: "src/gone.ts", callId: "call-9" })).toBe(false);
    expect(messages.revealFileChangeCard(null)).toBe(false);
    expect(card.classList.contains("jump-flash")).toBe(false);
    expect(messagesEl.scrollCalls).toHaveLength(0);
  });
});

describe("lazy row layout", () => {
  it("reserves space for a row before the browser has painted it", () => {
    const { messages, messagesEl } = createHarness();
    messages.addMessage({ id: "m1", role: "assistant", content: "a short answer" });
    messages.addMessage({
      id: "m2",
      role: "assistant",
      content: "x".repeat(9000),
    });

    const row = (id: string) => messagesEl.children.find((el) => el.id === id)!;
    const short = String(row("msg-m1").style.containIntrinsicSize);
    const long = String(row("msg-m2").style.containIntrinsicSize);

    // The sheet skips layout for a row outside the viewport, so the row has to
    // name the space it takes until it is painted once.
    expect(short).toMatch(/^auto \d+px$/);
    expect(long).toMatch(/^auto \d+px$/);
    expect(Number(long.replace(/\D+/g, ""))).toBeGreaterThan(
      Number(short.replace(/\D+/g, "")),
    );
  });

  it("reserves space for a compaction note the same way", () => {
    const { messages, messagesEl } = createHarness();
    messages.addMessage({
      id: "n1",
      role: "system",
      content: "a compaction note",
      compactionSummary: "x".repeat(6000),
    });

    // The sheet's rule covers #messages > .system-message too, so a note
    // row has to name its space as well — without this it sits at the
    // sheet's 220px fallback wherever it is never painted.
    const note = String(
      messagesEl.children.find((el) => el.id === "msg-n1")!.style
        .containIntrinsicSize,
    );
    expect(note).toMatch(/^auto \d+px$/);
    expect(Number(note.replace(/\D+/g, ""))).toBeGreaterThan(220);
  });

  it("lands a far jump, then re-aims it once the rows around it are painted", () => {
    const frames: Array<() => void> = [];
    const { messages, messagesEl } = createHarness({ frames });
    messages.addMessage({ id: "m1", role: "user", content: "go" });
    messages.addMessage({ id: "m2", role: "assistant", content: "x".repeat(9000) });
    const row = messagesEl.children.find((el) => el.id === "msg-m2")!;
    messagesEl.clientHeight = 600;

    // A row's viewport position is its place in the transcript minus the
    // scroll — that is what the DOM reports, and it is what lets a correction
    // converge instead of chasing the scroll it just caused.
    let rowTop = 4000;
    row.getBoundingClientRect = () => ({ top: rowTop - messagesEl.scrollTop, height: 40 });

    // The row is several viewports down, where it sits at its estimated height.
    messages.scrollToMessage(row);
    expect(messagesEl.scrollCalls).toHaveLength(1);
    // A smooth scroll would travel through rows that are still estimated and
    // come to rest wherever the layout had drifted to by then.
    expect(messagesEl.scrollCalls[0].behavior).toBe("auto");
    const first = messagesEl.scrollCalls[0].top as number;

    // Painting it reveals a taller row than the estimate, which moved it.
    rowTop = 4600;
    frames.splice(0).forEach((callback) => callback());

    expect(messagesEl.scrollCalls).toHaveLength(2);
    expect(messagesEl.scrollCalls[1].top as number).toBeGreaterThan(first);
    expect(messagesEl.scrollCalls[1].behavior).toBe("auto");
  });
});

describe("transcript focus", () => {
  /** A press inside a row: the module walks from the event's target up to
   *  #messages, so the target only has to hang off a real row. */
  const pressIn = (messages: Record<string, any>, messagesEl: FakeElement, target: FakeElement) => {
    messages.addMessage({ id: "m1", role: "assistant", content: "an answer" });
    const row = messagesEl.children.find((el) => el.id === "msg-m1")!;
    target.parentElement = row;
    messagesEl.dispatch("mousedown", { target });
  };

  it("takes focus when a press lands on plain text", () => {
    // The transcript has to hold focus after the press: VS Code 1.143 restores
    // the last focused element (the composer) before replaying a host copy, and
    // that focus move collapses the selection the copy was meant to take.
    const { messages, messagesEl } = createHarness();
    pressIn(messages, messagesEl, new FakeElement());
    expect(messagesEl.focusCalls).toBe(1);
  });

  it("leaves a button to take its own focus", () => {
    const { messages, messagesEl } = createHarness();
    const btn = new FakeElement();
    btn.tagName = "BUTTON";
    pressIn(messages, messagesEl, btn);
    expect(messagesEl.focusCalls).toBe(0);
  });

  it("leaves a focusable tool block to take its own focus", () => {
    // The blocks are `tabindex="0"` so a keyboard reader can scroll them; a
    // press in one must keep landing there, not on the transcript.
    const { messages, messagesEl } = createHarness();
    const block = new FakeElement();
    block.setAttribute("tabindex", "0");
    pressIn(messages, messagesEl, block);
    expect(messagesEl.focusCalls).toBe(0);
  });
});

describe("addMessage system notes", () => {
  it("draws a system message as a note, not a chat turn", () => {
    const { messages, messagesEl } = createHarness();

    messages.addMessage({
      id: "note-turn_compact",
      role: "system",
      content: "Compaction complete: 12 → 5 messages",
      status: "complete",
      timestamp: 1,
    });

    // The same markup the live 'info' message produces, so a reloaded
    // transcript shows the line the user already saw.
    const note = messagesEl.children[messagesEl.children.length - 1];
    expect(note.className).toBe("system-message");
    expect(note.innerHTML).toContain('class="msg-label note"');
    expect(note.innerHTML).toContain("Compaction complete: 12 → 5 messages");
    // A chat turn is tagged `message <role>`; a note must not be, or the
    // transcript would show a "system" speaker bubble instead of a note.
    expect(note.className.startsWith("message ")).toBe(false);
  });

  it("hangs a compaction summary off its note, collapsed", () => {
    const { messages, messagesEl } = createHarness();

    messages.addMessage({
      id: "note-turn_c",
      role: "system",
      content: "Compaction complete: 96 → 9 messages",
      status: "complete",
      timestamp: 1,
      compactionSummary: "The user asked for X.",
    });

    // A details element, so the expand costs no script and no state to keep in
    // sync; the body is the model's own handoff record and can be very long.
    const note = messagesEl.children[messagesEl.children.length - 1];
    expect(note.innerHTML).toContain('<details class="compaction-summary">');
    expect(note.innerHTML).toContain("Compaction summary");
    expect(note.innerHTML).toContain("The user asked for X.");
  });

  it("renders no summary block when the note carries none", () => {
    const { messages, messagesEl } = createHarness();

    messages.addMessage({
      id: "note-plain",
      role: "system",
      content: "Compaction complete: 96 → 9 messages",
      status: "complete",
      timestamp: 1,
    });

    const note = messagesEl.children[messagesEl.children.length - 1];
    expect(note.innerHTML).not.toContain("details");
  });

  it("draws a failed turn's reason as the error banner the live view used", () => {
    // The runtime records why a turn failed as an `error` item, and
    // `loadHistory` rebuilds that record as a system message carrying status
    // 'error'. It is not a note: the live view reported the same text as an
    // error banner when the turn ended, and a reload that softened it into a
    // muted line would lose the report the reload exists to keep.
    const { messages, messagesEl } = createHarness();

    messages.addMessage({
      id: "error-item_1",
      role: "system",
      content: "HTTP 429 from upstream: quota exhausted",
      status: "error",
      timestamp: 1,
    });

    const banner = messagesEl.children[messagesEl.children.length - 1];
    expect(banner.className).toBe("error-banner");
    expect(banner.innerHTML).toContain('class="msg-label error"');
    expect(banner.innerHTML).toContain("HTTP 429 from upstream: quota exhausted");
    expect(banner.className.startsWith("message ")).toBe(false);
  });
});

describe("branch from a turn", () => {
  /** The message that closes a turn, as `loadHistory` builds one. */
  const answerBubble = (overrides: Record<string, unknown> = {}) => ({
    id: "assistant-turn_1",
    role: "assistant",
    content: "the answer",
    status: "complete",
    timestamp: 2,
    branchTurnId: "turn_1",
    ...overrides,
  });

  /** A transcript holding one turn, drawn from history. */
  const drawTurn = (
    harness: ReturnType<typeof createHarness>,
    overrides: Record<string, unknown> = {},
  ) => {
    harness.messages.addMessage(
      { id: "user-turn_1", role: "user", content: "the question", status: "complete", timestamp: 1 },
      true,
    );
    harness.messages.addMessage(answerBubble(overrides), true);
  };

  it("offers the action under the answer that closes a turn, and posts the turn id", () => {
    const harness = createHarness();
    const { messagesEl, window } = harness;
    window.__wvApiCapabilities.forkFromTurn = true;
    const posted: Array<Record<string, unknown>> = [];
    window.__wvVscode.postMessage = (msg: Record<string, unknown>) => posted.push(msg);

    drawTurn(harness);

    const buttons = messagesEl.querySelectorAll(".turn-fork-btn");
    expect(buttons).toHaveLength(1);
    // The anchor is the engine's own turn id: nothing here counts turns or
    // positions, because the rendered transcript is not the turn list the
    // engine cuts.
    expect(buttons[0].getAttribute("data-turn-id")).toBe("turn_1");
    // The row belongs to the answer, not the question above it.
    expect(buttons[0].closest(".message")?.className).toContain("assistant");

    messagesEl.dispatch("click", { target: buttons[0] });
    expect(posted).toEqual([{ type: "forkFromTurn", turnId: "turn_1" }]);
  });

  it("keeps the action off the question and off a turn that has no anchor", () => {
    const harness = createHarness();
    const { messagesEl, window } = harness;
    window.__wvApiCapabilities.forkFromTurn = true;

    drawTurn(harness, { branchTurnId: undefined });

    // A viewed saved session is drawn from stored messages, not from turns, so
    // it carries no anchor to send; the question never carries one either.
    expect(messagesEl.querySelectorAll(".turn-fork-btn")).toHaveLength(0);
  });

  it("renders no dead control on an engine without the route", () => {
    const harness = createHarness();
    const { messagesEl, window } = harness;
    window.__wvApiCapabilities.forkFromTurn = false;

    // The older engines fork the last turn only, so the button's promise
    // ("continue from here") cannot be kept: it is not drawn at all rather than
    // disabled on every message.
    drawTurn(harness);

    expect(messagesEl.querySelectorAll(".turn-fork-btn")).toHaveLength(0);
  });

  it("gives a turn that just finished the row a reloaded one would carry", () => {
    const harness = createHarness();
    const { messages, messagesEl, window } = harness;
    window.__wvApiCapabilities.forkFromTurn = true;

    messages.addMessage(
      {
        id: "assistant-live",
        role: "assistant",
        content: "an answer sent in this session",
        status: "complete",
        timestamp: 3,
      },
      true,
    );
    // The turn id only exists once the turn is over, so the row arrives with
    // the finalize message rather than with the bubble.
    expect(messagesEl.querySelectorAll(".turn-fork-btn")).toHaveLength(0);

    messages.renderTurnForkAction("assistant-live", "turn_live");

    const buttons = messagesEl.querySelectorAll(".turn-fork-btn");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute("data-turn-id")).toBe("turn_live");
  });

  it("marks the row that was clicked while the fork is being created", () => {
    const harness = createHarness();
    const { messagesEl, window } = harness;
    window.__wvApiCapabilities.forkFromTurn = true;
    const tr = makeTr();
    const posted: Array<Record<string, unknown>> = [];
    window.__wvVscode.postMessage = (msg: Record<string, unknown>) => posted.push(msg);

    drawTurn(harness);
    const btn = messagesEl.querySelectorAll(".turn-fork-btn")[0];
    messagesEl.dispatch("click", { target: btn });

    // The wait has nothing else to show where the click happened, so the row
    // says it is working and cannot be clicked a second time.
    expect(btn.classList.contains("is-pending")).toBe(true);
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    expect(btn.getAttribute("title")).toBe(tr.forkRunning);
    expect(posted).toHaveLength(1);

    messagesEl.dispatch("click", { target: btn });
    expect(posted).toHaveLength(1);
  });

  it("releases every pending row when the fork settles", () => {
    const harness = createHarness();
    const { messages, messagesEl, window } = harness;
    window.__wvApiCapabilities.forkFromTurn = true;
    const tr = makeTr();

    drawTurn(harness);
    const btn = messagesEl.querySelectorAll(".turn-fork-btn")[0];
    messagesEl.dispatch("click", { target: btn });

    messages.clearPendingTurnFork();

    // A failed fork leaves the transcript exactly as it was: the row is a
    // branch point again, with nothing claiming a wait that ended.
    expect(btn.classList.contains("is-pending")).toBe(false);
    expect(btn.getAttribute("aria-disabled")).toBe("false");
    expect(btn.getAttribute("title")).toBe(tr.forkFromTurnTooltip);

    const posted: Array<Record<string, unknown>> = [];
    window.__wvVscode.postMessage = (msg: Record<string, unknown>) => posted.push(msg);
    messagesEl.dispatch("click", { target: btn });
    expect(posted).toEqual([{ type: "forkFromTurn", turnId: "turn_1" }]);
  });

  it("does not stack a second row on a bubble that already has one", () => {
    const harness = createHarness();
    const { messages, messagesEl, window } = harness;
    window.__wvApiCapabilities.forkFromTurn = true;

    drawTurn(harness);
    messages.renderTurnForkAction("assistant-turn_1", "turn_1");

    // A reload plus a late finalize must not offer the same branch point twice.
    expect(messagesEl.querySelectorAll(".turn-fork-btn")).toHaveLength(1);
  });
});

describe("message navigation rail", () => {
  /** Draw a user bubble the way the provider sends one, with its words where
   *  the rail reads them.
   *
   *  The DOM stand-in flattens a bubble's markup and keeps no text of its own,
   *  so the textContent the preview reads has to be placed by hand. */
  const drawUserBubble = (
    harness: ReturnType<typeof createHarness>,
    id: string,
    text: string,
    turnIndex?: number,
  ) => {
    harness.messages.addMessage(
      {
        id,
        role: "user",
        content: text,
        status: "complete",
        timestamp: 1,
        ...(turnIndex === undefined ? {} : { turnIndex }),
      },
      true,
    );
    const bubble = harness.messagesEl
      .querySelectorAll(".message.user")
      .find((el) => el.id === "msg-" + id)!;
    bubble.querySelector(".message-body")!.textContent = text;
    return bubble;
  };

  /** The rail the script is drawing into, with a container that reports a
   *  height: the dots are placed proportionally, so a zero height would mean
   *  "layout is not ready" and draw nothing. */
  const railOf = (harness: ReturnType<typeof createHarness>) => {
    harness.messagesEl.scrollHeight = 1000;
    return harness.getEl("message-nav");
  };

  it("names each dot's turn the way the Changes panel numbers turns", () => {
    const harness = createHarness();
    const rail = railOf(harness);

    drawUserBubble(harness, "user-1", "run the tests", 1);
    // A steer is a second bubble inside the turn above it, not a turn of its
    // own, so it wears that turn's number rather than the next one.
    drawUserBubble(harness, "user-2", "focus on vitest", 1);
    drawUserBubble(harness, "user-3", "now the docs", 2);
    harness.messages.updateNavDots();

    expect(rail.children).toHaveLength(3);
    expect(rail.children.map((dot) => dot.getAttribute("data-preview"))).toEqual([
      "Turn 1 \u00B7 run the tests",
      "Turn 1 \u00B7 focus on vitest",
      "Turn 2 \u00B7 now the docs",
    ]);
  });

  it("shows the words alone for a bubble the provider could not place", () => {
    const harness = createHarness();
    const rail = railOf(harness);

    // No turnIndex: an older payload, or a message that belongs to no group.
    // A number counted out of the user messages here would be a different
    // count wearing the panel's label.
    drawUserBubble(harness, "user-1", "no turn recorded");
    harness.messages.updateNavDots();

    expect(rail.children[0].getAttribute("data-preview")).toBe("no turn recorded");
  });

  it("names the turn alone when the bubble carries no words", () => {
    const harness = createHarness();
    const rail = railOf(harness);

    // An attachment-only send has no text to preview, and "Turn 4 · " with
    // nothing after the separator reads as a tooltip that lost its words.
    drawUserBubble(harness, "user-1", "", 4);
    harness.messages.updateNavDots();

    expect(rail.children[0].getAttribute("data-preview")).toBe("Turn 4");
  });

  it("keeps the mark on the turn the reader is inside across a rebuild", () => {
    const harness = createHarness();
    const rail = railOf(harness);

    const first = drawUserBubble(harness, "user-1", "the first question", 1);
    // The rail reads the rows' places in the transcript. A stand-in whose rows
    // all report 0 would claim every one of them sits at the top edge.
    first.offsetTop = 80;
    first.offsetHeight = 40;
    // Drawing a bubble pins the view to the bottom (smartScrollToBottom); this
    // is about a reader who has not moved from the top of the transcript.
    harness.messagesEl.scrollTop = 0;
    harness.messages.updateNavDots();
    expect(rail.children[0].classList.contains("active")).toBe(true);

    // Every addMessage() asks for a rail rebuild on the next frame, and this
    // is the frame it asked for (the stand-in's frames do not run on their
    // own). The marker used to be carried over from the draw before, so it
    // matched the dot about to be marked and the highlight was silently
    // dropped — it only came back once a scroll moved the nearest message.
    const second = drawUserBubble(harness, "user-2", "and the second one", 2);
    second.offsetTop = 600;
    second.offsetHeight = 40;
    // That draw pinned the view to the bottom again; put the reader back
    // partway down. The second prompt is still below the top edge, so the
    // first turn is the one the rail should name.
    harness.messagesEl.scrollTop = 500;
    harness.messages.updateNavDots();

    expect(rail.children).toHaveLength(2);
    expect(rail.children[0].classList.contains("active")).toBe(true);
    expect(rail.children[1].classList.contains("active")).toBe(false);
  });

  it("hugs a reserved scrollbar strip by measuring it, not by guessing it", () => {
    const harness = createHarness();
    const rail = railOf(harness);

    // A classic native bar reserves the rightmost 15px of the transcript.
    harness.messagesEl.offsetWidth = 500;
    harness.messagesEl.clientWidth = 485;

    drawUserBubble(harness, "user-1", "the question", 1);
    harness.messages.updateNavDots();

    // The strip, plus the breathing gap, written live onto the rail — not a
    // constant, so a host that reserves a different width is still hugged.
    expect(rail.style.right).toBe("17px");
  });

  it("leaves the overlay-mode default in place when nothing is reserved", () => {
    const harness = createHarness();
    const rail = railOf(harness);

    // An overlay bar reserves no strip — its thumb paints over the content
    // while scrolling — so the sheet's own default (thumb width plus gap) is
    // the right answer and the script has nothing to add.
    harness.messagesEl.offsetWidth = 500;
    harness.messagesEl.clientWidth = 500;

    drawUserBubble(harness, "user-1", "the question", 1);
    harness.messages.updateNavDots();

    expect(rail.style.right).toBe("");
  });

  it("keeps every dot where it was placed when the transcript grows under it", () => {
    // The dots used to be re-placed on every scroll, each place a fraction of
    // messagesEl.scrollHeight — and that divisor grows as the reader reveals
    // rows the browser had skipped (content-visibility: auto). Measured in a
    // browser, a thirty-turn transcript gained 26% of its height just by
    // scrolling to the end, which walked dots along a rail the reader was not
    // touching. A place is now settled once, when the dots are built, and a
    // scroll moves the mark and nothing else.
    const timers: Array<() => void> = [];
    const harness = createHarness({ timers });
    const rail = railOf(harness);
    harness.messagesEl.clientHeight = 500;

    const first = drawUserBubble(harness, "user-1", "one", 1);
    const second = drawUserBubble(harness, "user-2", "two", 2);
    // Both rows still hold their places at the estimate the browser was given
    // (estimateMessageHeight), because neither has been painted yet.
    first.offsetTop = 80;
    first.offsetHeight = 40;
    second.offsetTop = 400;
    second.offsetHeight = 40;
    harness.messages.updateNavDots();

    // Centres 100 and 420 of a 1000px transcript, mapped into the rail's own
    // [1.5%, 98.5%] track rather than clamped onto its ends.
    expect(rail.children[0].style.top).toBe("11.2%");
    expect(rail.children[1].style.top).toBe("42.2%");

    // Scrolling paints the second row: its real height replaced the estimate,
    // pushed it down, and the transcript grew with it.
    harness.messagesEl.scrollHeight = 2000;
    second.offsetTop = 900;
    harness.messagesEl.scrollTop = 400;
    harness.messagesEl.dispatch("scroll");
    timers.splice(0).forEach((callback) => callback());

    expect(rail.children[0].style.top).toBe("11.2%");
    expect(rail.children[1].style.top).toBe("42.2%");
    // 400 is still above the second prompt at 900, so the mark has not moved.
    expect(rail.children[0].classList.contains("active")).toBe(true);

    harness.messagesEl.scrollTop = 950;
    harness.messagesEl.dispatch("scroll");
    timers.splice(0).forEach((callback) => callback());

    expect(rail.children[1].classList.contains("active")).toBe(true);
    expect(rail.children[0].classList.contains("active")).toBe(false);
    // The mark moved; the places still did not.
    expect(rail.children[0].style.top).toBe("11.2%");
    expect(rail.children[1].style.top).toBe("42.2%");
  });

  it("leaves the dots alone while an answer is being written", () => {
    // Every streaming delta is an addMessage, and each one used to rebuild the
    // rail: the dots were taken down and put back with freshly measured
    // places, several times a second, for rows that had not changed. The places
    // depend on the user bubbles alone, so an answer arriving owes no rebuild.
    const frames: Array<() => void> = [];
    const harness = createHarness({ frames });
    const rail = railOf(harness);

    const first = drawUserBubble(harness, "user-1", "one", 1);
    first.offsetTop = 100;
    first.offsetHeight = 40;
    harness.messages.updateNavDots();
    const placed = rail.children[0].style.top;
    const dot = rail.children[0];

    for (let i = 0; i < 5; i++) {
      harness.messages.addMessage({
        id: "a" + i,
        role: "assistant",
        content: "a delta " + i,
        status: "streaming",
        timestamp: 1,
      });
      frames.splice(0).forEach((callback) => callback());
    }

    expect(rail.children).toHaveLength(1);
    // The same dot, not a replacement: a rebuild would have made a new one.
    expect(rail.children[0]).toBe(dot);
    expect(rail.children[0].style.top).toBe(placed);
  });

  it("keeps the rail out of the conversation until the pointer reaches the edge", () => {
    // The rail is an overlay across the transcript, and one that is always on is
    // something the reader has to read around. It appears as the pointer comes
    // near the right edge — the side the scrollbar is on — and goes again a
    // moment after the pointer leaves that edge.
    const timers: Array<() => void> = [];
    const harness = createHarness({ timers });
    const rail = railOf(harness);
    const host = harness.getEl("messages-wrapper");
    host.rectRight = 600;

    const row = drawUserBubble(harness, "user-1", "one", 1);
    row.offsetTop = 100;
    row.offsetHeight = 40;
    harness.messages.updateNavDots();

    // Hidden until reached for.
    expect(rail.classList.contains("is-visible")).toBe(false);

    // A pointer in the middle of the conversation is reading, not navigating.
    host.dispatch("pointermove", { clientX: 200 });
    expect(rail.classList.contains("is-visible")).toBe(false);

    // 600 - 64 = 536; the scrollbar and the rail are both past that.
    host.dispatch("pointermove", { clientX: 580 });
    expect(rail.classList.contains("is-visible")).toBe(true);

    // Leaving the edge does not blink it away under a diagonal reach, so the
    // hide is delayed — and cancelled if the pointer comes back.
    host.dispatch("pointermove", { clientX: 200 });
    expect(rail.classList.contains("is-visible")).toBe(true);
    host.dispatch("pointermove", { clientX: 590 });
    timers.splice(0).forEach((callback) => callback());
    expect(rail.classList.contains("is-visible")).toBe(true);

    host.dispatch("pointermove", { clientX: 100 });
    timers.splice(0).forEach((callback) => callback());
    expect(rail.classList.contains("is-visible")).toBe(false);
  });

  it("keeps the rail up when the pointer moves onto a dot", () => {
    // A dot is a sibling of the transcript, not part of it. Watching the
    // transcript alone meant that reaching for a dot left it, and the hide that
    // put the rail away took the dots out from under the cursor aiming at one.
    const timers: Array<() => void> = [];
    const harness = createHarness({ timers });
    const rail = railOf(harness);
    const host = harness.getEl("messages-wrapper");
    host.rectRight = 600;

    const row = drawUserBubble(harness, "user-1", "one", 1);
    row.offsetTop = 100;
    row.offsetHeight = 40;
    harness.messages.updateNavDots();
    host.dispatch("pointermove", { clientX: 575 });
    expect(rail.classList.contains("is-visible")).toBe(true);

    // The pointer crosses from the transcript onto the dot: the transcript
    // itself is left behind, but the wrapper is not.
    harness.messagesEl.dispatch("pointerleave", {});
    timers.splice(0).forEach((callback) => callback());
    expect(rail.classList.contains("is-visible")).toBe(true);

    // Leaving the panel altogether does put it away.
    host.dispatch("pointerleave", {});
    timers.splice(0).forEach((callback) => callback());
    expect(rail.classList.contains("is-visible")).toBe(false);
  });

  it("keeps the first and last dots inside the track instead of stacking them", () => {
    // The place used to be clamped to [2%, 98%], which pinned every dot near
    // either end to the same two rows: a hundred-turn rail held three dots on
    // one spot. The reading is mapped into the track now, so a crowded rail is
    // still a scale.
    const harness = createHarness();
    const rail = railOf(harness);

    const rows = [];
    for (let i = 0; i < 12; i++) {
      const row = drawUserBubble(harness, "user-" + i, "q" + i, i + 1);
      row.offsetTop = i * 20;
      row.offsetHeight = 20;
      rows.push(row);
    }
    harness.messages.updateNavDots();

    const places = rail.children.map((dot) => parseFloat(dot.style.top as string));
    expect(places).toHaveLength(12);
    expect(new Set(places).size).toBe(12);
    expect(Math.min(...places)).toBeGreaterThanOrEqual(1.5);
    expect(Math.max(...places)).toBeLessThanOrEqual(98.5);
    // Still in order, top to bottom.
    expect([...places].sort((a, b) => a - b)).toEqual(places);
  });

  it("shrinks the dots to fit the room between them", () => {    // 120 turns on a 569px rail sit 4.5px apart, and a 6px dot there is not a
    // dot: the marks touch and the rail reads as one bar. Measured in a
    // browser, the crowded rail's smallest gap was 3.9px against 6px marks.
    const harness = createHarness();
    const rail = railOf(harness);
    rail.offsetHeight = 569;

    const build = (count: number): string => {
      harness.messagesEl.innerHTML = "";
      harness.messages.clearNavDots();
      for (let i = 0; i < count; i++) {
        const row = drawUserBubble(harness, "user-" + i, "q" + i, i + 1);
        row.offsetTop = i * 10;
        row.offsetHeight = 10;
      }
      harness.messages.updateNavDots();
      return cssVar(rail, "--nav-dot-size");
    };

    // Roomy: the full mark.
    expect(build(12)).toBe("6px");
    // Crowded: smaller than the gap it is given, and still drawn.
    const crowded = parseFloat(build(120));
    const gapPx = (97 / 100) * 569 / 119;
    expect(crowded).toBeLessThan(6);
    expect(crowded).toBeGreaterThanOrEqual(1);
    expect(crowded).toBeLessThan(gapPx);
    // Very crowded: the mark never grows past the room between marks, or two
    // turns would share one dot.
    const dense = parseFloat(build(200));
    const denseGapPx = (97 / 100) * 569 / 199;
    expect(dense).toBeLessThan(denseGapPx);
  });

  it("gives every dot a hit box as tall as its slot", () => {
    // Shrinking the mark to keep a crowded rail readable left 2px targets on a
    // 200-turn one. The hit box is separate now: the whole slot, so the boxes
    // tile the strip — no gaps to click through, no two turns sharing a box —
    // and any point on the rail picks the nearest turn.
    const harness = createHarness();
    const rail = railOf(harness);
    rail.offsetHeight = 569;

    const build = (count: number): { mark: number; hit: number } => {
      harness.messagesEl.innerHTML = "";
      harness.messages.clearNavDots();
      for (let i = 0; i < count; i++) {
        const row = drawUserBubble(harness, "user-" + i, "q" + i, i + 1);
        row.offsetTop = i * 10;
        row.offsetHeight = 10;
      }
      harness.messages.updateNavDots();
      return {
        mark: parseFloat(cssVar(rail, "--nav-dot-size")),
        hit: parseFloat(cssVar(rail, "--nav-dot-hit")),
      };
    };

    // A dense rail: the boxes meet exactly, and are taller than the mark, so
    // the whole strip is clickable however thin the marks get.
    const dense = build(200);
    const denseGap = (97 / 100) * 569 / 199;
    expect(dense.hit).toBeCloseTo(denseGap, 0);
    expect(dense.hit).toBeGreaterThan(dense.mark);

    // A dozen turns: generous, but capped so one dot is not a third of the rail.
    const roomy = build(12);
    expect(roomy.mark).toBe(6);
    expect(roomy.hit).toBe(18);
    expect(roomy.hit).toBeLessThan((97 / 100) * 569 / 11);
  });

  it("empties the rail when the transcript it mirrors is replaced", () => {
    const harness = createHarness();
    const rail = railOf(harness);
    drawUserBubble(harness, "user-1", "the old conversation", 1);
    harness.messages.updateNavDots();
    expect(rail.children).toHaveLength(1);

    // What a new session does: the container is emptied and the fresh one has
    // no messages yet, so the dots have to be taken down with it — the rail's
    // CSS only hides an empty rail, it cannot notice the messages underneath
    // are gone.
    harness.messagesEl.innerHTML = "";
    harness.messages.clearNavDots();

    expect(rail.children).toHaveLength(0);
  });

  it("empties the rail itself when a rebuilt transcript has no user messages", () => {
    const harness = createHarness();
    const rail = railOf(harness);
    drawUserBubble(harness, "user-1", "the old conversation", 1);
    harness.messages.updateNavDots();

    // A rebuild that draws nothing (a load of a thread with no turns) reaches
    // no addMessage, so the rebuild has to clear the rail on its own.
    harness.messagesEl.innerHTML = "";
    harness.messages.updateNavDots();

    expect(rail.children).toHaveLength(0);
  });

  it("takes the dot of a removed row with it", () => {
    // undo and retry delete a message from the transcript. A dot left behind
    // points at an id nothing holds: clicking it resolves to null and does
    // nothing at all, which is what an undo looked like — a dead rail.
    const frames: Array<() => void> = [];
    const harness = createHarness({ frames });
    const rail = railOf(harness);
    drawUserBubble(harness, "user-1", "the first question", 1);
    drawUserBubble(harness, "user-2", "the second one", 2);
    harness.messages.updateNavDots();
    expect(rail.children).toHaveLength(2);

    harness.messages.removeMessage("user-2");
    frames.splice(0).forEach((callback) => callback());

    expect(rail.children).toHaveLength(1);
    expect(rail.children[0].getAttribute("data-msg-id")).toBe("msg-user-1");
  });

  it("steps forward from above the first prompt instead of going nowhere", () => {
    // A compaction note, a system line, or the transcript's own top padding
    // puts the reader above the first prompt. "Current" is then before the
    // first turn, which is why the rail lights dot 0 there — and the keyboard
    // has to agree: one step back is nothing, one step forward is the first
    // prompt. It used to default to the *last* prompt, so Ctrl+Up jumped
    // forward and Ctrl+Down was dead.
    const harness = createHarness();
    const { messages, messagesEl } = harness;
    const first = drawUserBubble(harness, "user-1", "the first question", 1);
    first.offsetTop = 100;
    first.rectTop = 100;
    first.offsetHeight = 40;
    const second = drawUserBubble(harness, "user-2", "the second one", 2);
    second.offsetTop = 600;
    second.rectTop = 600;
    second.offsetHeight = 40;
    messagesEl.scrollHeight = 2000;
    // Drawing a bubble pins the view to the bottom; this is a reader at the top.
    messagesEl.scrollTop = 0;

    messages.jumpToUserMessage("prev");
    expect(messagesEl.scrollCalls).toHaveLength(0);

    messages.jumpToUserMessage("next");
    expect(messagesEl.scrollCalls).toHaveLength(1);
    expect(messagesEl.scrollCalls[0].top).toBe(80);
  });

  it("lights the dot that was clicked, not the one before it", () => {
    // A jump lands its row below the prompt bar, so the bar is part of the
    // margin the row clears. The rule that decides which dot is lit asked for
    // the 20px slack alone, so the row it had just landed on read as still
    // below the top edge — and every click lit the previous dot. Measured in a
    // browser on a forty-turn transcript: off by one on all six dots tried.
    const frames: Array<() => void> = [];
    const harness = createHarness({ frames });
    const { messages, messagesEl } = harness;
    const rail = railOf(harness);
    messagesEl.clientHeight = 600;
    messagesEl.scrollHeight = 6000;

    const bar = harness.getEl("turn-context");
    bar.offsetHeight = 56;

    const first = drawUserBubble(harness, "user-1", "the first question", 1);
    first.offsetTop = 100;
    first.offsetHeight = 40;
    first.getBoundingClientRect = () => ({ top: 100 - messagesEl.scrollTop, height: 40 });
    const second = drawUserBubble(harness, "user-2", "the second one", 2);
    second.offsetTop = 3000;
    second.offsetHeight = 40;
    second.getBoundingClientRect = () => ({ top: 3000 - messagesEl.scrollTop, height: 40 });

    messagesEl.scrollTop = 0;
    messages.updateNavDots();
    expect(rail.children[0].classList.contains("active")).toBe(true);

    messages.scrollToMessage(second);
    runFrames(frames);

    // Landed 76px down (20 slack + the 56px bar it uncovered), and lit.
    expect(messagesEl.scrollTop).toBe(2924);
    expect(bar.hidden).toBe(false);
    expect(rail.children[1].classList.contains("active")).toBe(true);
    expect(rail.children[0].classList.contains("active")).toBe(false);
  });

  it("counts the landed row as current for a keyboard step", () => {
    // The same reading edge answers "which turn am I in" for Ctrl/Cmd+Up/Down.
    // Counting the landed row as below the top edge made one step forward
    // re-aim at the row already on screen, so the keyboard looked dead until
    // it had been pressed twice.
    const frames: Array<() => void> = [];
    const harness = createHarness({ frames });
    const { messages, messagesEl } = harness;
    messagesEl.clientHeight = 600;
    messagesEl.scrollHeight = 6000;
    harness.getEl("turn-context").offsetHeight = 56;

    const rows = [
      drawUserBubble(harness, "user-1", "one", 1),
      drawUserBubble(harness, "user-2", "two", 2),
      drawUserBubble(harness, "user-3", "three", 3),
    ];
    rows.forEach((row, i) => {
      row.offsetTop = 1000 + i * 1500;
      row.offsetHeight = 40;
      row.getBoundingClientRect = () => ({ top: row.offsetTop - messagesEl.scrollTop, height: 40 });
    });

    messages.scrollToMessage(rows[1]);
    runFrames(frames);
    expect(messagesEl.scrollTop).toBe(2424);

    messages.jumpToUserMessage("next");
    runFrames(frames);

    // The third prompt, not the second one over again.
    expect(messagesEl.scrollTop).toBe(3924);
  });

  it("leaves the reader alone once they scroll away from a jump", () => {
    // A jump keeps re-aiming until the transcript stops moving, because the
    // rows it passes are being measured for the first time. The reader's own
    // gesture ends that: correcting after it would drag them back to the row
    // they deliberately left.
    const frames: Array<() => void> = [];
    const { messages, messagesEl } = createHarness({ frames });
    messages.addMessage({ id: "m1", role: "user", content: "first", timestamp: 1 });
    const row = messagesEl.children.find((el) => el.id === "msg-m1")!;
    messagesEl.clientHeight = 600;
    messagesEl.scrollHeight = 6000;
    // A row's viewport position is its place in the transcript minus the
    // scroll, the way the DOM reports it.
    row.getBoundingClientRect = () => ({ top: 100 - messagesEl.scrollTop, height: 40 });

    messages.scrollToMessage(row);
    expect(messagesEl.scrollCalls).toHaveLength(1);

    messagesEl.scrollTop = 1300;
    messagesEl.dispatch("wheel", {});
    frames.splice(0).forEach((callback) => callback());

    expect(messagesEl.scrollCalls).toHaveLength(1);
    expect(messagesEl.scrollTop).toBe(1300);
  });

  /** Run the frames the module has queued, in order, until it stops asking for
   *  more. The settle schedules one frame per tick, so the queue drains by
   *  itself once it lets go. */
  const runFrames = (frames: Array<() => void>, limit = 60) => {
    let ran = 0;
    while (frames.length > 0 && ran++ < limit) frames.shift()!();
    return ran;
  };

  it("re-aims a jump whose row moves on the frame after it lands", () => {
    // The browser lays out the rows a jump uncovered on the frame *after* the
    // landing, and a row that was sitting at its estimate can then be pushed
    // hundreds of pixels away. The settle used to let go on the first frame
    // that agreed with the aim — which is that landing frame — so the row came
    // to rest wherever the new layout put it. Clicking a dot and being taken
    // somewhere else entirely is exactly this.
    const frames: Array<() => void> = [];
    const { messages, messagesEl } = createHarness({ frames });
    messagesEl.clientHeight = 600;
    messagesEl.scrollHeight = 8000;
    messages.addMessage({ id: "m1", role: "user", content: "go", timestamp: 1 });
    const row = messagesEl.children.find((el) => el.id === "msg-m1")!;
    // A row's viewport position is its place in the transcript minus the
    // scroll; its place here is what the lazy layout is about to change.
    let rowTop = 4000;
    row.getBoundingClientRect = () => ({ top: rowTop - messagesEl.scrollTop, height: 120 });
    runFrames(frames);

    messages.scrollToMessage(row);
    // Far enough to land immediately, on the reading margin the rail's
    // highlight and the keyboard jumps share.
    expect(messagesEl.scrollTop).toBe(3980);

    // The landing frame agrees with the aim. Then the rows above are painted,
    // trade their estimates for real heights, and push this row 300px down.
    runFrames(frames, 1);
    expect(messagesEl.scrollTop).toBe(3980);
    rowTop = 4300;
    messagesEl.scrollHeight = 8300;
    runFrames(frames);

    expect(messagesEl.scrollCalls.length).toBeGreaterThan(1);
    expect(messagesEl.scrollTop).toBe(4280);
    expect(row.getBoundingClientRect().top).toBe(20);
  });

  it("lands a jump clear of the prompt bar the jump itself uncovers", () => {
    // The bar floats over the top edge, so it is part of the margin a jump
    // aims for — and it appears *because* of the jump: reading the top of the
    // conversation shows the first prompt, so no bar; landing past it does.
    // Its own update runs on a frame of its own, so a settle that let go
    // before that frame left the row it was asked to show sitting underneath
    // the bar.
    const frames: Array<() => void> = [];
    const harness = createHarness({ frames });
    const { messages, messagesEl } = harness;
    messagesEl.clientHeight = 600;
    messagesEl.scrollHeight = 8000;
    const bar = harness.getEl("turn-context");
    bar.offsetHeight = 60;

    // The first prompt starts 400px into the transcript, so it is on screen
    // (and the bar hidden) while the reader is at the top.
    const first = drawUserBubble(harness, "user-1", "the first question", 1);
    first.getBoundingClientRect = () => ({ top: 400 - messagesEl.scrollTop, height: 40 });
    const target = drawUserBubble(harness, "user-2", "the second one", 2);
    target.getBoundingClientRect = () => ({ top: 4000 - messagesEl.scrollTop, height: 120 });
    runFrames(frames);
    messagesEl.scrollTop = 0;
    bar.hidden = true;

    messages.scrollToMessage(target);
    runFrames(frames);

    // The 20px reading margin plus the 60px bar the jump uncovered.
    expect(bar.hidden).toBe(false);
    expect(messagesEl.scrollTop).toBe(3920);
    expect(target.getBoundingClientRect().top).toBe(80);
  });

  it("holds the landing while a streaming turn keeps pinning the end", () => {
    // A live turn pins the view to its own end as rows stream in. A reader who
    // just picked an earlier turn off the rail did not ask to be dragged back,
    // and a delta arriving in the frames the landing takes used to do exactly
    // that: measured in a browser, the row came to rest 15599px above the top
    // of the view. The pin stands down for as long as a jump is in flight, and
    // only for as long as that.
    const frames: Array<() => void> = [];
    const harness = createHarness({ frames });
    const { messages, messagesEl } = harness;
    messagesEl.clientHeight = 600;
    messagesEl.scrollHeight = 6000;
    const row = drawUserBubble(harness, "user-1", "the question", 1);
    row.getBoundingClientRect = () => ({ top: 3000 - messagesEl.scrollTop, height: 40 });
    messagesEl.scrollTop = messagesEl.scrollHeight;
    runFrames(frames);

    messages.scrollToMessage(row);
    expect(messagesEl.scrollTop).toBe(2980);

    // The delta lands mid-landing: the row must stay where it was put.
    messages.addMessage({
      id: "a1",
      role: "assistant",
      content: "streaming",
      status: "streaming",
      timestamp: 1,
    });
    expect(messagesEl.scrollTop).toBe(2980);
    runFrames(frames);
    expect(messagesEl.scrollTop).toBe(2980);

    // And the stand-down is over: the jump let go, so nothing is left holding
    // auto-follow off for the rest of the session.
    messages.addMessage({ id: "a2", role: "assistant", content: "done", timestamp: 2 });
    expect(messagesEl.scrollTop).toBe(messagesEl.scrollHeight - messagesEl.clientHeight);
  });
});

/**
 * The card actions in the conversation: Diff, Open, Revert.
 *
 * These are the buttons a change card carries in the stream, and they are
 * routed by one delegated click listener on the conversation element. That
 * listener is the only place the routing exists — an earlier panel's own copies
 * of the Diff and Open branches were left behind for months after their
 * renderer was deleted, unreachable and unexercised — so the survivors are
 * pinned here, against buttons read back out of the markup the module actually
 * renders.
 */
describe("change-card actions", () => {
  /** The buttons `renderFileChangeCard` wrote, class by class. Read out of the
   *  markup rather than hand-built: a renderer that stops emitting an attribute
   *  must fail here, because the click handler reads exactly those attributes. */
  function buttonsIn(renderedHtml: string, className: string): FakeElement[] {
    const tags = renderedHtml.match(new RegExp(`<button[^>]*${className}[^>]*>`, "g")) ?? [];
    return tags.map((tag) => {
      const button = new FakeElement();
      button.className = className;
      for (const [, name, value] of tag.matchAll(/([\w-]+)="([^"]*)"/g)) {
        button.setAttribute(name, value);
      }
      return button;
    });
  }

  const change = {
    filePath: "src/a.ts",
    changeType: "modified" as const,
    addedLines: 1,
    removedLines: 1,
    diff: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n",
    changeIndex: 3,
    callId: "call-7",
    toolName: "edit",
  };

  it("opens the diff the card is holding, keyed by the card's own key", () => {
    const harness = createHarness();
    const html = harness.messages.renderFileChangeCard(change);
    const [button] = buttonsIn(html, "fc-view-diff");
    expect(button).toBeTruthy();

    harness.messagesEl.dispatch("click", { target: button });

    const opened = harness.postMessages.filter((message) => message.type === "openDiff");
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ filePath: "src/a.ts", changeIndex: 3 });
    // The patch travels from the card's own key in the shared store. A card
    // that minted a key nothing wrote would arrive as a bare path, and the host
    // could only open the file — the failure this routing exists to avoid.
    expect(opened[0].diff).toBe(change.diff);
  });

  it("leaves the diff store holding one entry per card, however often it draws", () => {
    const harness = createHarness();
    const store = harness.window.__wvDiffStore as Map<string, string>;
    harness.messages.renderFileChangeCard(change);
    harness.messages.renderFileChangeCard(change);
    // Keys are minted per draw, so two draws are two entries — the point is
    // that each card reads back its own patch, not that the map is small.
    expect(store.size).toBe(2);
    const second = buttonsIn(harness.messages.renderFileChangeCard(change), "fc-view-diff")[0];
    harness.messagesEl.dispatch("click", { target: second });
    const opened = harness.postMessages.filter((message) => message.type === "openDiff");
    expect(opened[0].diff).toBe(change.diff);
  });

  it("opens the file itself from Open, and asks for no diff", () => {
    const harness = createHarness();
    const [button] = buttonsIn(harness.messages.renderFileChangeCard(change), "fc-open-file");
    expect(button).toBeTruthy();

    harness.messagesEl.dispatch("click", { target: button });

    expect(harness.postMessages.filter((message) => message.type === "openFile")).toEqual([
      { type: "openFile", filePath: "src/a.ts" },
    ]);
    expect(harness.postMessages.filter((message) => message.type === "openDiff")).toEqual([]);
  });

  it("reverts the change the card names, not merely the file", () => {
    const harness = createHarness();
    // Revert is offered only where the engine supports it, so the card draws
    // the live button — which is the one whose routing this asserts.
    harness.window.__wvApiCapabilities.revertFileChange = true;
    const [button] = buttonsIn(harness.messages.renderFileChangeCard(change), "fc-revert");
    expect(button).toBeTruthy();
    expect(button.getAttribute("aria-disabled")).toBeNull();

    harness.messagesEl.dispatch("click", { target: button });

    const reverted = harness.postMessages.filter((message) => message.type === "revertFileChange");
    expect(reverted).toHaveLength(1);
    // One file can change several times: the call id is what keeps a revert on
    // the change the reader is looking at.
    expect(reverted[0]).toMatchObject({
      filePath: "src/a.ts",
      changeType: "modified",
      callId: "call-7",
    });
    expect(reverted[0].diff).toBe(change.diff);
  });

  it("asks for nothing when the engine offers no single-file revert", () => {
    const harness = createHarness();
    // Capability off: the card still shows Revert, marked unavailable, and a
    // press on it must reach no host call at all.
    const [button] = buttonsIn(harness.messages.renderFileChangeCard(change), "fc-revert");
    expect(button).toBeTruthy();
    expect(button.getAttribute("aria-disabled")).toBe("true");

    harness.messagesEl.dispatch("click", { target: button });

    expect(harness.postMessages).toEqual([]);
  });

  it("does nothing for a click on a class no card carries", () => {
    // The shape the deleted `work-fc-*` branches used to answer: a click on
    // something that is not a card action must post nothing at all.
    const harness = createHarness();
    const stray = new FakeElement();
    stray.className = "work-fc-view-diff";
    stray.setAttribute("data-file-path", "src/a.ts");

    harness.messagesEl.dispatch("click", { target: stray });

    expect(harness.postMessages).toEqual([]);
  });
});

describe("addMessage steer badges", () => {
  it("labels guidance the runtime dropped as not delivered", () => {
    // A steer the engine discarded before the model read it is still an item
    // in the store. Rendering it with the delivered badge promised something
    // the runtime says did not happen, so the row carries its own label and
    // the bubble steps out of the accent fill.
    const { messages, messagesEl } = createHarness();

    messages.addMessage({
      id: "user-steer-dropped",
      role: "user",
      content: "also the docs",
      status: "complete",
      timestamp: 1,
      steered: true,
      undelivered: true,
    });

    const bubble = messagesEl.children[messagesEl.children.length - 1];
    expect(bubble.className).toBe("message user steered undelivered");
    expect(bubble.innerHTML).toContain("steer-badge undelivered");
    expect(bubble.innerHTML).toContain("not delivered");
    expect(bubble.innerHTML).not.toContain('class="steer-badge" title');
    // The bubble is still a real user turn with a body to draw the words into,
    // not a note: the text itself is asserted where the rebuild produces it.
    expect(bubble.querySelector(".message-body")).toBeTruthy();
  });

  it("keeps the delivered badge on guidance the engine accepted", () => {
    const { messages, messagesEl } = createHarness();

    messages.addMessage({
      id: "user-steer-kept",
      role: "user",
      content: "focus on vitest",
      status: "complete",
      timestamp: 1,
      steered: true,
    });

    const bubble = messagesEl.children[messagesEl.children.length - 1];
    expect(bubble.className).toBe("message user steered");
    expect(bubble.innerHTML).toContain('class="steer-badge"');
    expect(bubble.innerHTML).not.toContain("undelivered");
  });
});

describe("renderTurnMeta", () => {
  /** The quiet line under an answer that closes a turn, read off the bubble
   *  the module actually built. */
  function metaFor(msg: Record<string, unknown>): FakeElement | null {
    const { messages, messagesEl } = createHarness();
    messages.addMessage({ role: "assistant", content: "an answer", status: "complete", timestamp: 1, ...msg });
    const bubble = messagesEl.children[messagesEl.children.length - 1];
    return bubble.querySelector(".usage-info");
  }

  it("states the turn's own length beside what it spent", () => {
    const meta = metaFor({
      id: "m1",
      usage: { input_tokens: 1200, output_tokens: 340 },
      durationMs: 192000,
    });

    expect(meta).not.toBeNull();
    expect(meta?.textContent).toContain("\u23F1 3m12s");
    expect(meta?.textContent).toContain("\u21911200 \u2193340");
    expect(meta?.getAttribute("title")).toBe("How long this turn took");
  });

  it("keeps the token chip alone when the engine timed no turn", () => {
    // An adopted turn the runtime never measured, or one older than the field.
    const meta = metaFor({ id: "m2", usage: { input_tokens: 10, output_tokens: 2 } });

    expect(meta?.textContent).toBe("\u219110 \u21932");
    expect(meta?.getAttribute("title")).toBeNull();
  });

  it("draws nothing at all when there is neither a length nor usage", () => {
    expect(metaFor({ id: "m3" })).toBeNull();
  });

  it("does not draw a negative or unparseable length", () => {
    expect(metaFor({ id: "m4", durationMs: -5, usage: { input_tokens: 1, output_tokens: 1 } })?.textContent)
      .toBe("\u21911 \u21931");
  });

  it("closes the line with when the turn finished", () => {
    // A date and a clock time, not just a length: this is what places the
    // answer on the conversation's timeline.
    const meta = metaFor({
      id: "m5",
      durationMs: 192000,
      completedAt: new Date(2026, 11, 2, 14, 3).getTime(),
      usage: { input_tokens: 1200, output_tokens: 340 },
    });

    expect(meta?.textContent).toContain("\u2713 finished Dec 2, 2026, 2:03 PM");
    expect(meta?.getAttribute("title")).toBe("When this turn finished");
  });

  it("draws the completion stamp even when the engine timed no turn", () => {
    const meta = metaFor({ id: "m6", completedAt: new Date(2026, 11, 2, 9, 5).getTime() });

    expect(meta?.textContent).toBe("\u2713 finished Dec 2, 2026, 9:05 AM");
  });
});

describe("pinned turn prompt", () => {
  /** The bar names the prompt of the turn the reader is inside once that
   *  prompt has scrolled above the transcript's top edge. The harness has no
   *  layout, so a row's vertical extent is set by hand (rectTop/offsetHeight). */
  function staged() {
    const frames: Array<() => void> = [];
    const harness = createHarness({ frames });
    const { messages, messagesEl, getEl } = harness;
    const bar = getEl("turn-context");
    const barText = getEl("turn-context-text");
    const barTurn = getEl("turn-context-turn");

    // The shipped markup carries `hidden`; the stand-in starts from nothing,
    // so say what the template says.
    bar.hidden = true;

    // A laid-out transcript: updateNavDots re-schedules itself for as long as
    // the container still has no scroll height (it is waiting for layout), so
    // leaving this at 0 would turn every frame drain into an endless loop
    // rather than a test result.
    messagesEl.scrollHeight = 4000;
    messagesEl.clientHeight = 600;

    const runFrames = (): void => {
      // Bounded: a frame that schedules another frame is normal, a frame that
      // schedules itself forever is the defect this bound reports.
      for (let i = 0; frames.length > 0; i++) {
        if (i > 50) throw new Error("animation frames never settled");
        frames.shift()!();
      }
    };

    const addUser = (
      id: string,
      top: number,
      height: number,
      opts: { text?: string; turnIndex?: number; steered?: boolean } = {},
    ): FakeElement => {
      messages.addMessage({
        id,
        role: "user",
        content: opts.text ?? "",
        steered: opts.steered,
        turnIndex: opts.turnIndex,
        status: "complete",
        timestamp: 1,
      });
      const el = messagesEl.children[messagesEl.children.length - 1];
      el.rectTop = top;
      el.offsetHeight = height;
      if (opts.text) {
        const body = el.querySelector(".message-body");
        if (body) body.textContent = opts.text;
      }
      return el;
    };

    const scroll = (): void => {
      // Drain whatever the addMessage calls above queued (the nav rail's own
      // refresh) before the scroll under test asks for a pin.
      runFrames();
      messagesEl.dispatch("scroll");
      runFrames();
    };

    return { ...harness, frames, runFrames, bar, barText, barTurn, addUser, scroll };
  }

  it("stays hidden while the prompt it would name is still on screen", () => {
    const h = staged();
    // The bubble's bottom (8 + 40) is below the container's top (0).
    h.addUser("m1", 8, 40, { text: "first question", turnIndex: 1 });

    h.scroll();

    expect(h.bar.hidden).toBe(true);
  });

  it("names the turn whose prompt has scrolled above the top edge", () => {
    const h = staged();
    h.addUser("m1", -100, 40, { text: "Refactor the parser", turnIndex: 3 });

    h.scroll();

    expect(h.bar.hidden).toBe(false);
    expect(h.barText.textContent).toBe("Refactor the parser");
    // The Changes panel numbers turns the same way, so the reader can carry
    // the number across.
    expect(h.barTurn.textContent).toBe("Turn 3");
  });

  it("keeps naming the turn's opening prompt once a steer has passed", () => {
    const h = staged();
    h.addUser("m1", -200, 40, { text: "opening question", turnIndex: 2 });
    h.addUser("m2", -100, 40, { text: "and also check the tests", steered: true, turnIndex: 2 });

    h.scroll();

    // The steer is a second bubble inside the same turn; the turn is still the
    // one the opening prompt began.
    expect(h.barText.textContent).toBe("opening question");
    expect(h.barTurn.textContent).toBe("Turn 2");
  });

  it("leaves the number off when the transcript carries no turn ordinal", () => {
    const h = staged();
    // A viewed saved session is drawn from stored messages, not from turns.
    h.addUser("m1", -100, 40, { text: "no turn number here" });

    h.scroll();

    expect(h.barText.textContent).toBe("no turn number here");
    expect(h.barTurn.textContent).toBe("");
  });

  it("says so when the prompt carried no text at all", () => {
    const h = staged();
    // An attachment-only send: nothing to preview, and a blank bar would look
    // like a rendering fault.
    h.addUser("m1", -100, 40);

    h.scroll();

    expect(h.bar.hidden).toBe(false);
    expect(h.barText.textContent).toBe("This prompt has no text");
  });

  it("jumps back to the prompt it names when clicked", () => {
    const h = staged();
    h.addUser("m1", -100, 40, { text: "where did it go", turnIndex: 1 });
    h.messagesEl.scrollTop = 400;

    h.scroll();
    h.bar.dispatch("click");

    // Same scroll-a-row-to-the-top move the navigation rail makes: the row's
    // viewport offset plus the current scroll, less the 20px reading margin.
    expect(h.messagesEl.scrollCalls[0]).toEqual({ top: 280, behavior: "smooth" });
  });

  it("lands a jump below the bar instead of underneath it", () => {
    const h = staged();
    // The bar floats over the transcript, so a row scrolled to the very top
    // would be covered by it; the jump asks how tall it is and stops short.
    h.bar.offsetHeight = 44;
    h.addUser("m1", -100, 40, { text: "where did it go", turnIndex: 1 });
    h.messagesEl.scrollTop = 400;

    h.scroll();
    h.bar.dispatch("click");

    expect(h.messagesEl.scrollCalls[0]).toEqual({ top: 236, behavior: "smooth" });
  });

  it("drops the pin when the transcript is replaced", () => {
    const h = staged();
    h.addUser("m1", -100, 40, { text: "old question", turnIndex: 1 });
    h.scroll();
    expect(h.bar.hidden).toBe(false);

    h.messages.clearTurnContext();

    expect(h.bar.hidden).toBe(true);
  });

  it("lets go of a prompt that was removed from the transcript", () => {
    const h = staged();
    h.addUser("m1", -100, 40, { text: "withdrawn question", turnIndex: 1 });
    h.scroll();
    expect(h.bar.hidden).toBe(false);

    // The bar names a row that is about to go away; a pin left pointing at it
    // would jump nowhere.
    h.messages.removeMessage("m1");
    h.runFrames();

    expect(h.bar.hidden).toBe(true);
  });

  it("says nothing about a transcript that has not been laid out", () => {
    const h = staged();
    h.addUser("m1", 0, 0, { text: "unmeasured", turnIndex: 1 });
    // A hidden view measures every row at the origin, which would otherwise
    // read as "the first prompt is already above the top".
    h.messagesEl.clientHeight = 0;

    h.scroll();

    expect(h.bar.hidden).toBe(true);
  });
});

/**
 * A card whose call did not succeed says how it ended, and why. The row used
 * to print one word — "error" — for a tool that broke, a call the reader
 * stopped, and a shell that ran out of time, and said nothing at all when the
 * call never answered.
 */
describe("tool card outcome", () => {
  it("names an interruption as one, not as a tool failure", () => {
    const { messages } = createHarness();
    const html = messages.renderToolCall("msg-1", {
      name: "Bash",
      displayName: "Bash",
      input: { command: "make test", description: "Full regression", timeout: 1500 },
      status: "error",
      terminalState: "interrupted",
    }, 0);

    // The header's own word, not merely the word somewhere in the markup.
    expect(html).toContain("\u2717 interrupted");
    expect(html).toContain('class="tool-call is-error"');
    // The call never answered, so there is nothing to draw as its output.
    expect(html).not.toContain('class="tool-output"');
  });

  it("shows the exit code and duration the engine recorded", () => {
    const { messages } = createHarness();
    const html = messages.renderToolCall("msg-1", {
      name: "exec_shell",
      input: { command: "npm test" },
      status: "error",
      terminalState: "failed",
      exitCode: 2,
      durationMs: 12_000,
    }, 0);

    expect(html).toContain('class="tool-note"');
    expect(html).toContain("exit 2");
    expect(html).toContain("12s");
  });

  it("says a timed-out command timed out", () => {
    const { messages } = createHarness();
    const html = messages.renderToolCall("msg-1", {
      name: "exec_shell",
      input: { command: "sleep 999" },
      status: "error",
      shellStatus: "TimedOut",
      durationMs: 120_000,
    }, 0);
    expect(html).toContain("timed out");
    expect(html).toContain("2m00s");
  });

  it("draws the reason a call that never answered left behind", () => {
    const { messages } = createHarness();
    const html = messages.renderToolCall("msg-1", {
      name: "Bash",
      input: { command: "make" },
      status: "error",
      terminalState: "failed",
      failureReason: "engine process exited while the call was running",
    }, 0);
    expect(html).toContain('class="tool-failure-reason"');
    expect(html).toContain("engine process exited while the call was running");
  });

  it("invents no exit chip for a failed call the engine recorded none for", () => {
    const { messages } = createHarness();
    const html = messages.renderToolCall("msg-1", {
      name: "Bash",
      input: { command: "rm -rf /" },
      status: "error",
      terminalState: "failed",
    }, 0);
    expect(html).not.toContain("exit 0");
    expect(html).not.toContain('class="tool-outcome"');
  });

  it("leaves a successful call with no note at all", () => {
    const { messages } = createHarness();
    const html = messages.renderToolCall("msg-1", {
      name: "read_file",
      input: { path: "src/a.ts" },
      status: "complete",
      output: "hello",
    }, 0);
    expect(html).not.toContain('class="tool-note"');
    expect(html).not.toContain("is-error");
  });
});

/**
 * A live card is drawn while its call runs and re-settled when it ends. The
 * re-settle has to rewrite the header word and grow the note in place — the
 * row a reader is already looking at cannot be replaced, and an update that
 * only re-lettered the status is what left a stopped call saying "error".
 */
describe("applyToolOutcome", () => {
  function cardWithStatus() {
    const { messages, messagesEl } = createHarness();
    const card = new FakeElement();
    card.className = "tool-call";
    const name = new FakeElement();
    name.className = "tool-name";
    const status = new FakeElement();
    status.className = "tool-status status-muted";
    const command = new FakeElement();
    command.className = "tool-input-command";
    card.appendChild(name);
    card.appendChild(status);
    card.appendChild(command);
    messagesEl.appendChild(card);
    return { messages, card, status, command };
  }

  it("names the ending, tints the card, and puts the note above the command", () => {
    const { messages, card, status, command } = cardWithStatus();

    messages.applyToolOutcome(card, {
      status: "error",
      terminalState: "interrupted",
      failureReason: "interrupted by the user",
    });

    expect(status.textContent).toBe("\u2717 interrupted");
    expect(card.classList.contains("is-error")).toBe(true);
    // Directly under the header, above the command the note does not describe.
    const note = card.children[2];
    expect(note.className).toBe("tool-note");
    expect(note.innerHTML).toContain("interrupted by the user");
    expect(card.children[3]).toBe(command);
  });

  it("rewrites one note as the facts change instead of stacking another", () => {
    const { messages, card } = cardWithStatus();

    messages.applyToolOutcome(card, {
      status: "error",
      terminalState: "failed",
      failureReason: "first reason",
    });
    messages.applyToolOutcome(card, {
      status: "error",
      terminalState: "failed",
      failureReason: "second reason",
      exitCode: 2,
      durationMs: 12_000,
    });

    const notes = card.children.filter((child) => child.className === "tool-note");
    expect(notes).toHaveLength(1);
    expect(notes[0].innerHTML).toContain("second reason");
    expect(notes[0].innerHTML).not.toContain("first reason");
    expect(notes[0].innerHTML).toContain("exit 2");
    expect(notes[0].innerHTML).toContain("12s");
  });

  it("clears the note when a later update has nothing to say", () => {
    const { messages, card } = cardWithStatus();

    messages.applyToolOutcome(card, {
      status: "error",
      terminalState: "failed",
      failureReason: "transient",
    });
    expect(card.children.some((child) => child.className === "tool-note")).toBe(true);

    messages.applyToolOutcome(card, { status: "running" });
    expect(card.children.some((child) => child.className === "tool-note")).toBe(false);
    expect(card.classList.contains("is-error")).toBe(false);
  });
});

describe("renderToolInput for a background-task poll", () => {
  it("draws the command the task is running, above the task id it names", () => {
    // The poll's arguments are a task id and a timeout: without the command
    // the card says that something runs and nothing about what, which is the
    // state the host resolves `taskCommand` out of.
    const { messages } = createHarness();
    const html = messages.renderToolInput({
      name: "task_shell_wait",
      input: { task_id: "shell_1", timeout_ms: 900000, wait: true },
      taskCommand: "cargo build --workspace",
    });

    expect(html).toContain("$ cargo build --workspace");
    expect(html).toContain("shell_1");
    expect(html.indexOf("$ cargo build --workspace")).toBeLessThan(html.indexOf("task_id"));
  });

  it("keeps the call's own command first when it has one", () => {
    const { messages } = createHarness();
    const html = messages.renderToolInput({
      name: "exec_shell",
      input: { command: "npm test" },
      taskCommand: "npm test",
    });

    expect(html).toContain("$ npm test");
    // The same command must not be drawn twice, once as the argument and once
    // as the resolved task command.
    expect(html.split("$ npm test").length - 1).toBe(1);
  });

  it("draws nothing for a call with no arguments and no command", () => {
    const { messages } = createHarness();
    expect(messages.renderToolInput({ name: "task_shell_wait", input: {} })).toBe("");
  });
});

/**
 * The bar a `request_user_input` request draws is answerable only while the
 * click shows. It ships one bar for *all* the questions in a request, so with
 * two questions the first answer leaves the bar on screen; the picked option
 * has to look picked, and the running count has to say how many are left.
 */
describe("user-input option selection", () => {
  /** The bar's markup, built the way the event-handler module builds it —
   *  question blocks, options, one check span per button, a progress chip.
   *  The stand-in here does not parse innerHTML, so the tree is assembled by
   *  hand; the classes and attributes are the contract between the modules. */
  function buildBar(questionCount: number, multi: boolean | boolean[] = false) {
    const { messagesEl, postMessages } = createHarness();
    const isMulti = (index: number) => (Array.isArray(multi) ? !!multi[index] : !!multi);
    const bar = new FakeElement();
    bar.className = "user-input-bar";
    bar.setAttribute("data-input-id", "in-1");
    messagesEl.appendChild(bar);

    const progress = new FakeElement();
    progress.className = "user-input-progress";
    progress.textContent = '0/2 answered';
    bar.appendChild(progress);

    const questions: Array<{
      group: FakeElement;
      status: FakeElement;
      buttons: FakeElement[];
      confirm: FakeElement | null;
    }> = [];

    for (let q = 0; q < questionCount; q++) {
      const group = new FakeElement();
      group.className = "user-input-question";
      if (isMulti(q)) {
        group.classList.add("is-multi");
        group.setAttribute("data-multi", "1");
      }
      bar.appendChild(group);

      const head = new FakeElement();
      head.className = "user-input-qhead";
      group.appendChild(head);

      const status = new FakeElement();
      status.className = "user-input-qstatus";
      head.appendChild(status);

      const options = new FakeElement();
      options.className = "user-input-options";
      group.appendChild(options);

      const buttons: FakeElement[] = [];
      for (let o = 0; o < 2; o++) {
        const button = new FakeElement();
        button.className = "btn-user-input-option";
        button.setAttribute("data-input-id", "in-1");
        button.setAttribute("data-question-id", "q" + q);
        button.setAttribute("data-option-idx", String(o));
        button.setAttribute("data-option-label", "option-" + q + "-" + o);
        const check = new FakeElement();
        check.className = "user-input-check";
        button.appendChild(check);
        options.appendChild(button);
        buttons.push(button);
      }

      // The confirm control only multi-select questions get.
      let confirm: FakeElement | null = null;
      if (isMulti(q)) {
        const row = new FakeElement();
        row.className = "user-input-multi-row";
        group.appendChild(row);
        confirm = new FakeElement();
        confirm.className = "btn-user-input-confirm";
        confirm.setAttribute("data-input-id", "in-1");
        confirm.setAttribute("data-question-id", "q" + q);
        confirm.textContent = "Confirm 0";
        row.appendChild(confirm);
      }
      questions.push({ group, status, buttons, confirm });
    }

    const click = (el: FakeElement) => messagesEl.dispatch("click", { target: el });
    return { questions, progress, postMessages, click };
  }

  const selects = (posted: Array<Record<string, unknown>>) =>
    posted.filter((m) => m.type === "userInputSelect");
  const confirms = (posted: Array<Record<string, unknown>>) =>
    posted.filter((m) => m.type === "userInputConfirm");

  it("marks the picked option, dims the rest, and counts it", () => {
    const tr = makeTr();
    const { questions, progress, postMessages, click } = buildBar(2);
    const [first] = questions;

    click(first.buttons[0]);

    expect(first.buttons[0].classList.contains("is-selected")).toBe(true);
    expect(first.buttons[0].getAttribute("aria-pressed")).toBe("true");
    expect(first.buttons[0].querySelector(".user-input-check")?.textContent).toBe("\u2713 ");
    // The question did not take the other option, but it is still pickable —
    // the answer is only sent once the whole bar is answered.
    expect(first.buttons[1].classList.contains("is-dimmed")).toBe(true);
    expect(first.buttons[1].getAttribute("aria-pressed")).toBe("false");
    expect(first.group.classList.contains("is-answered")).toBe(true);
    expect(first.status.textContent).toBe(tr.userInputSelected);
    expect(progress.textContent).toBe("1/2 answered");
    expect(selects(postMessages)).toHaveLength(1);
  });

  it("says each answer once, and lets a question change its mind", () => {
    const { questions, progress, postMessages, click } = buildBar(2);
    const [first, second] = questions;

    click(first.buttons[0]);
    // Same option again: the bar already moved; a second answer would reach
    // the runtime as a duplicate reply to the same question.
    click(first.buttons[0]);
    expect(selects(postMessages)).toHaveLength(1);

    // A different option in the same question replaces the pick, and the count
    // still says one question answered.
    click(first.buttons[1]);
    const posted = selects(postMessages);
    expect(posted).toHaveLength(2);
    expect(posted[1].optionLabel).toBe("option-0-1");
    expect(first.buttons[0].classList.contains("is-selected")).toBe(false);
    expect(first.buttons[0].querySelector(".user-input-check")?.textContent).toBe("");
    expect(first.buttons[1].classList.contains("is-selected")).toBe(true);
    expect(progress.textContent).toBe("1/2 answered");

    // The second question completes the bar.
    click(second.buttons[0]);
    expect(progress.textContent).toBe("2/2 answered");
    expect(progress.classList.contains("is-complete")).toBe(true);
  });

  it("ticks a multi-select question without answering it", () => {
    const { questions, postMessages, click } = buildBar(1, true);
    const [only] = questions;

    click(only.buttons[0]);
    click(only.buttons[1]);

    // Two ticks, nothing sent: the click only records intent, and the answer
    // is whatever the confirm button names.
    expect(selects(postMessages)).toHaveLength(0);
    expect(confirms(postMessages)).toHaveLength(0);
    expect(only.buttons[0].classList.contains("is-selected")).toBe(true);
    expect(only.buttons[1].classList.contains("is-selected")).toBe(true);
    expect(only.group.classList.contains("is-answered")).toBe(false);
    expect(only.confirm?.disabled).toBe(false);
    expect(only.confirm?.textContent).toBe("Confirm 2");
  });

  it("untick leaves nothing to confirm", () => {
    const { questions, click } = buildBar(1, true);
    const [only] = questions;

    click(only.buttons[0]);
    click(only.buttons[0]);

    expect(only.buttons[0].classList.contains("is-selected")).toBe(false);
    expect(only.confirm?.disabled).toBe(true);
    expect(only.confirm?.textContent).toBe("Confirm 0");
  });

  it("sends the ticked set on confirm, and closes the question", () => {
    const tr = makeTr();
    const { questions, postMessages, click } = buildBar(1, true);
    const [only] = questions;

    click(only.buttons[1]);
    click(only.buttons[0]);
    click(only.confirm!);

    const sent = confirms(postMessages);
    expect(sent).toHaveLength(1);
    // DOM order, not click order: the answer set is the options the person
    // ticked, and their order on screen is the one the runtime reads back.
    expect(sent[0]).toEqual({
      type: "userInputConfirm",
      inputId: "in-1",
      questionId: "q0",
      labels: ["option-0-0", "option-0-1"],
    });
    expect(only.group.classList.contains("is-answered")).toBe(true);
    expect(only.status.textContent).toBe(tr.userInputSelected);
    expect(only.confirm?.textContent).toBe("confirmed");

    // Locked afterwards: a tick now would contradict what was already sent.
    click(only.buttons[0]);
    expect(confirms(postMessages)).toHaveLength(1);
    expect(only.buttons[0].classList.contains("is-selected")).toBe(true);
  });

  it("counts a mixed bar once per question, multi only after confirm", () => {
    const { questions, progress, click } = buildBar(2, [false, true]);
    const [single, multi] = questions;

    click(single.buttons[0]);
    expect(progress.textContent).toBe("1/2 answered");

    // Ticks alone leave the question open, so the bar still says 1/2.
    click(multi.buttons[0]);
    expect(progress.textContent).toBe("1/2 answered");

    click(multi.confirm!);
    expect(progress.textContent).toBe("2/2 answered");
  });
});

/**
 * Where a rebuilt conversation comes to rest.
 *
 * The transcript draws with `content-visibility: auto`, so the height the
 * container reports while a rebuild is still synchronous is the sum of the
 * per-row estimates the script seeded (`estimateMessageHeight`) rather than the
 * height the rows will really take. A single `scrollTop = scrollHeight`
 * therefore lands on an *estimated* end, and the rows near it grow past that
 * estimate the first time the browser paints them — leaving the view short of
 * the real end by however much they grew.
 */
describe("pinning a rebuilt transcript to its end", () => {
  function seeded(scrollHeight: number, clientHeight = 0) {
    const frames: Array<() => void> = [];
    const harness = createHarness({ frames });
    harness.messagesEl.scrollHeight = scrollHeight;
    harness.messagesEl.clientHeight = clientHeight;
    harness.messagesEl.scrollTopWrites.length = 0;
    const runFrames = () => {
      frames.splice(0).forEach((callback) => callback());
    };
    return { ...harness, frames, runFrames };
  }

  it("does not scroll while a batch is being drawn", () => {
    const h = seeded(5000);

    h.messages.beginTranscriptBatch();
    h.messages.addMessage({ id: "u1", role: "user", content: "one", timestamp: 1 });
    h.messages.addMessage({ id: "a1", role: "assistant", content: "two", timestamp: 2 });

    // Each of those appends used to pin, at an estimate rather than at the row.
    expect(h.messagesEl.scrollTopWrites).toEqual([]);

    h.messages.endTranscriptBatch();
    expect(h.messagesEl.scrollTop).toBe(5000);
  });

  it("follows the rows the browser paints after the rebuild", () => {
    const h = seeded(1000);

    h.messages.scrollToBottom();
    expect(h.messagesEl.scrollTopWrites).toEqual([1000]);

    // The rows the browser had skipped are laid out for real, and the sheet is
    // taller than the estimate the pin landed on.
    h.messagesEl.scrollHeight = 1400;
    h.runFrames();
    expect(h.messagesEl.scrollTopWrites).toEqual([1000, 1400]);

    // Settled: the frame after that finds nothing left to correct.
    h.runFrames();
    expect(h.messagesEl.scrollTopWrites).toHaveLength(2);
  });

  it("stops correcting once the reader scrolls somewhere else", () => {
    const h = seeded(1000);

    h.messages.scrollToBottom();
    h.messagesEl.scrollTop = 200;
    h.messagesEl.dispatch("scroll");
    expect(h.messages.getUserScrolledUp()).toBe(true);

    h.messagesEl.scrollHeight = 1400;
    h.runFrames();

    // Still where the reader put it: a pin that keeps correcting is a
    // transcript that cannot be read.
    expect(h.messagesEl.scrollTop).toBe(200);
  });

  it("reads its own pin as its own, not as the reader leaving", () => {
    const h = seeded(1000);

    h.messages.scrollToBottom();
    // By the time the pin's own scroll event arrives, the lazy rows have been
    // painted and the container is taller than the place the pin landed. Read
    // as a gesture, that gap switched auto-follow off for the rest of the
    // session — which is why a live turn stopped following the stream.
    h.messagesEl.scrollHeight = 1400;
    h.messagesEl.dispatch("scroll");

    expect(h.messages.getUserScrolledUp()).toBe(false);
  });

  it("does not eat the reader's scroll for a pin that moved nothing", () => {
    const h = seeded(1000, 500);
    // Already at the end: the assignment below lands where the view already
    // is, so the browser emits no scroll event for the listener to match.
    h.messagesEl.scrollTop = 500;
    h.messages.scrollToBottom();

    // The transcript then grows underneath that pin, and the reader drags back
    // to the place it landed — a place that is now short of the end. A target
    // kept from a pin that never moved the view reads this as the module's own
    // scroll, leaves auto-follow armed, and the next delta yanks them down.
    h.messagesEl.scrollHeight = 2000;
    h.messagesEl.scrollTop = 500;
    h.messagesEl.dispatch("scroll");

    expect(h.messages.getUserScrolledUp()).toBe(true);
  });

  it("brings a newly loaded conversation to its end even for a reader who had scrolled up", () => {
    const h = seeded(2000);
    h.messages.setUserScrolledUp(true);

    h.messages.beginTranscriptBatch();
    h.messages.addMessage({ id: "u1", role: "user", content: "one", timestamp: 1 });
    h.messages.endTranscriptBatch();

    // The rows the reader had scrolled to belonged to the previous
    // conversation; this one has no position of its own for them to keep.
    expect(h.messagesEl.scrollTop).toBe(2000);
    expect(h.messages.getUserScrolledUp()).toBe(false);
  });
});

describe("conversation loading screen", () => {
  it("names the wait once it lasts longer than a blink", () => {
    const timers: Array<() => void> = [];
    const h = createHarness({ timers });

    // A short conversation arrives inside the delay, so nothing is painted for
    // it — a spinner that flashed for a frame on every switch reads as a
    // glitch, not as progress.
    h.messages.renderLoading();
    expect(h.messagesEl.querySelector(".conversation-loading")).toBeNull();

    timers.forEach((paint) => paint());

    const screen = h.messagesEl.querySelector(".conversation-loading");
    expect(screen).not.toBeNull();
    expect(screen!.querySelector(".conversation-loading-text")!.textContent)
      .toBe("Loading conversation…");
    expect(screen!.querySelector(".conversation-loading-spinner")).not.toBeNull();
    // The welcome page describes an idle empty view; a load in flight is the
    // opposite claim, so the two never share the transcript.
    expect(h.messagesEl.querySelector(".welcome-screen")).toBeNull();
  });

  it("shows which conversation the host is opening", () => {
    const timers: Array<() => void> = [];
    const h = createHarness({ timers });

    h.messages.renderLoading("Opening “Big thread”");
    timers.forEach((paint) => paint());

    expect(
      h.messagesEl.querySelector(".conversation-loading-text")!.textContent,
    ).toBe("Opening “Big thread”");
  });

  it("cancels the paint when the conversation arrives first", () => {
    const timers: Array<() => void> = [];
    const h = createHarness({ timers });

    h.messages.renderLoading();
    // The transcript was drawn (clearTranscript runs clearLoading) before the
    // delay elapsed: the queued paint must not put a spinner back over rows
    // that are already on screen.
    h.messages.clearLoading();
    timers.forEach((paint) => paint());

    expect(h.messagesEl.querySelector(".conversation-loading")).toBeNull();
  });

  it("brings the wait into view even for a reader who had scrolled up", () => {
    const timers: Array<() => void> = [];
    const h = createHarness({ timers });
    h.messagesEl.scrollHeight = 2000;
    h.messagesEl.clientHeight = 500;
    h.messages.setUserScrolledUp(true);

    h.messages.renderLoading();
    timers.forEach((paint) => paint());

    // The row was appended under a long transcript the reader had scrolled
    // back through; left where it was, the spinner would be past the fold and
    // the click would still look unanswered.
    expect(h.messagesEl.scrollTop).toBe(1500);
    expect(h.messages.getUserScrolledUp()).toBe(false);
  });

  it("gives the view back to the welcome page when the wait is over", () => {
    const timers: Array<() => void> = [];
    const h = createHarness({ timers });

    h.messages.renderLoading();
    timers.forEach((paint) => paint());
    expect(h.messagesEl.querySelector(".conversation-loading")).not.toBeNull();

    h.messages.clearLoading();
    h.messages.renderWelcome();

    expect(h.messagesEl.querySelector(".conversation-loading")).toBeNull();
    expect(h.messagesEl.querySelector(".welcome-screen")).not.toBeNull();
  });
});

/**
 * The transcript's right-click menu.
 *
 * What right-clicking the transcript used to offer was the webview's default
 * menu — Cut/Copy/Paste over a panel with no editable field. It offers three
 * scrolling commands now: to the point you right-clicked, to the top, to the
 * bottom.
 */
describe("transcript right-click menu", () => {
  /** A transcript with a real scroll range, as the browser would report it. */
  const transcript = (frames?: Array<() => void>) => {
    const harness = createHarness(frames ? { frames } : {});
    const { messagesEl } = harness;
    messagesEl.clientHeight = 600;
    messagesEl.scrollHeight = 6000;
    messagesEl.offsetWidth = 500;
    // getBoundingClientRect().right is the panel's edge; clientWidth leaves out
    // the 15px scrollbar, which is how the menu tells a right-click on the bar
    // from one on the words.
    messagesEl.rectRight = 500;
    messagesEl.rectLeft = 0;
    messagesEl.clientWidth = 485;
    return harness;
  };

  const menuOf = (harness: ReturnType<typeof createHarness>) =>
    harness.bodyEl.children.find((el) => el.id === "transcript-menu") ?? null;

  /** Choose an entry the way a press does: the event arrives at the menu (that
   *  is where the listener is) with the entry as its target. The stand-in has no
   *  bubbling, so the target is handed over rather than walked to. */
  const choose = (harness: ReturnType<typeof createHarness>, index: number) => {
    const menu = menuOf(harness)!;
    menu.dispatch("click", { target: menu.children[index], stopPropagation() {} });
  };

  const rightClick = (harness: ReturnType<typeof createHarness>, x: number, y: number) => {
    const event = {
      clientX: x,
      clientY: y,
      prevented: false,
      preventDefault() {
        this.prevented = true;
      },
    };
    harness.messagesEl.dispatch("contextmenu", event);
    return event;
  };

  it("offers the three scrolling commands instead of the host's menu", () => {
    const harness = transcript();
    const event = rightClick(harness, 100, 300);

    const menu = menuOf(harness)!;
    expect(menu).not.toBeNull();
    expect(menu.children.map((item) => item.textContent)).toEqual([
      "Scroll here",
      "To the top",
      "To the bottom",
    ]);
    // The webview's own menu must not come up on top of it.
    expect(event.prevented).toBe(true);
  });

  it("leaves a right-click on a selection to the host", () => {
    // Copying what you selected is the one thing the default menu is for, and
    // there is no other way to do it. The three commands are for everywhere
    // else — a transcript with no editable field, where Cut and Paste cannot
    // do anything.
    const harness = transcript();
    harness.window.getSelection = () => "the words I selected";
    const event = rightClick(harness, 100, 300);

    expect(event.prevented).toBe(false);
    expect(menuOf(harness)).toBeNull();
  });

  it("scrolls to the top", () => {
    const frames: Array<() => void> = [];
    const harness = transcript(frames);
    harness.messagesEl.scrollTop = 3000;
    rightClick(harness, 100, 300);

    choose(harness, 1);
    frames.splice(0).forEach((cb) => cb());

    expect(harness.messagesEl.scrollTop).toBe(0);
    // And the menu is gone: the click that chose an entry is also the click
    // that dismisses it.
    expect(menuOf(harness)).toBeNull();
  });

  it("scrolls to the real end, not the estimated one", () => {
    // The bottom is not scrollHeight - clientHeight here: rows below the fold
    // are laid out lazily, so the container grows as the end comes into view.
    // The pin the rest of the module uses is what "to the bottom" has to reuse.
    const frames: Array<() => void> = [];
    const harness = transcript(frames);
    harness.messagesEl.scrollTop = 0;
    rightClick(harness, 100, 300);

    choose(harness, 2);
    frames.splice(0).forEach((cb) => cb());

    expect(harness.messagesEl.scrollTop).toBe(5400);
    expect(harness.messages.getUserScrolledUp()).toBe(false);
  });

  it("reads a right-click on the scrollbar as a place on the track", () => {
    // On the bar the reader is pointing at a place in the whole conversation, so
    // the point is that fraction of the range — the same mapping the thumb uses.
    const frames: Array<() => void> = [];
    const harness = transcript(frames);
    // 15px scrollbar: 485..500. A click a quarter down the track.
    const event = rightClick(harness, 492, 150);
    expect(event.prevented).toBe(true);
    choose(harness, 0);
    frames.splice(0).forEach((cb) => cb());

    // 150/600 of a 5400px range.
    expect(harness.messagesEl.scrollTop).toBe(1350);
    // And the stream must not drag the reader off the place they picked.
    expect(harness.messages.getUserScrolledUp()).toBe(true);
  });

  it("keeps the pointer's place on the track as the transcript settles", () => {
    // The range a fraction names grows while the rows a jump uncovers are laid
    // out, so applying it once lands on a place that is no longer the one the
    // pointer named. Measured in a browser: a click a quarter down the track
    // came to rest at 22.9% of the settled transcript. The fraction is applied
    // again as the range grows, so the thumb stays where it was put.
    const frames: Array<() => void> = [];
    const harness = transcript(frames);
    rightClick(harness, 492, 150);
    choose(harness, 0);
    expect(harness.messagesEl.scrollTop).toBe(1350);

    // The scroll lands, the rows it uncovered are painted, the transcript grows.
    harness.messagesEl.scrollHeight = 8000;
    frames.splice(0).forEach((cb) => cb());

    // A quarter of the range it actually has now, not of the estimate.
    expect(harness.messagesEl.scrollTop).toBe(1850);
  });

  it("reads a right-click on the words as that row's own offset", () => {
    // Off the bar, the reader is pointing at a message: the point is where that
    // message sits in the transcript, not a fraction of the viewport.
    const frames: Array<() => void> = [];
    const harness = transcript(frames);
    harness.messagesEl.scrollTop = 2000;
    rightClick(harness, 100, 300);
    choose(harness, 0);
    frames.splice(0).forEach((cb) => cb());

    expect(harness.messagesEl.scrollTop).toBe(2300);
  });

  it("closes on escape and on a press elsewhere", () => {
    const harness = transcript();
    rightClick(harness, 100, 300);
    expect(menuOf(harness)).not.toBeNull();
    harness.dispatchDoc("keydown", { key: "Escape", preventDefault() {} });
    expect(menuOf(harness)).toBeNull();

    rightClick(harness, 100, 300);
    expect(menuOf(harness)).not.toBeNull();
    harness.dispatchDoc("mousedown", { target: harness.getEl("input") });
    expect(menuOf(harness)).toBeNull();
  });

  it("stays open for a press inside it", () => {
    // The press that chooses an entry lands inside the menu; treating it as
    // "outside" would close the menu before the click could be read.
    const harness = transcript();
    rightClick(harness, 100, 300);
    const menu = menuOf(harness)!;
    harness.dispatchDoc("mousedown", { target: menu.children[1] });
    expect(menuOf(harness)).not.toBeNull();
  });

  it("closes when the transcript scrolls out from under it", () => {
    const harness = transcript();
    rightClick(harness, 100, 300);
    expect(menuOf(harness)).not.toBeNull();
    harness.messagesEl.dispatch("scroll", {});
    expect(menuOf(harness)).toBeNull();
  });

  it("anchors a keyboard-invoked menu inside the panel", () => {
    // Shift+F10 and the context-menu key raise a contextmenu event with both
    // coordinates at 0 — no pointer was involved. Anchored there the menu
    // opened in the window's corner, outside the panel, and "Scroll here" read
    // the 0 as the top of the conversation.
    const frames: Array<() => void> = [];
    const harness = transcript(frames);
    harness.messagesEl.scrollTop = 2500;
    harness.messagesEl.rectLeft = 40;
    rightClick(harness, 0, 0);

    const menu = menuOf(harness)!;
    expect(menu).not.toBeNull();
    // Just inside the transcript's visible top-left corner.
    expect(menu.style.left).toBe("52px");
    expect(menu.style.top).toBe("20px");
    // And the first entry has focus, or a keyboard reader cannot reach any.
    expect(menu.children[0].focusCalls).toBe(1);

    choose(harness, 0);
    frames.splice(0).forEach((cb) => cb());
    // "Here" with no pointer means where the reader already is.
    expect(harness.messagesEl.scrollTop).toBe(2500);
  });

  it("replaces itself rather than stacking on a second right-click", () => {
    const harness = transcript();
    rightClick(harness, 100, 300);
    rightClick(harness, 120, 320);
    expect(harness.bodyEl.children.filter((el) => el.id === "transcript-menu")).toHaveLength(1);
  });
});

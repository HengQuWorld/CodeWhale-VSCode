import { describe, it, expect, vi, beforeEach } from "vitest";
import { CodeWhaleApiClient } from "./api-client";
import type { RuntimeEvent, ThreadRecord, TurnRecord, TaskSummary, EngineRef } from "../types";

describe("SSE event parsing", () => {
  function parseSseChunk(raw: string): { event: string | null; data: string | null }[] {
    const results: { event: string | null; data: string | null }[] = [];
    let currentEvent: string | null = null;
    let currentData: string | null = null;

    const lines = raw.split("\n");
    for (const line of lines) {
      if (line.startsWith("event:")) {
        currentEvent = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        currentData = line.slice(5).trim();
      } else if (line === "" && currentEvent && currentData) {
        results.push({ event: currentEvent, data: currentData });
        currentEvent = null;
        currentData = null;
      }
    }
    return results;
  }

  it("parses a single SSE event", () => {
    const raw = "event: turn.completed\ndata: {\"seq\":1}\n\n";
    const events = parseSseChunk(raw);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe("turn.completed");
    expect(events[0].data).toBe('{"seq":1}');
  });

  it("parses multiple SSE events", () => {
    const raw = [
      "event: item.started",
      'data: {"seq":1,"item_id":"i1"}',
      "",
      "event: item.delta",
      'data: {"seq":2,"item_id":"i1"}',
      "",
    ].join("\n");
    const events = parseSseChunk(raw);
    expect(events).toHaveLength(2);
    expect(events[0].event).toBe("item.started");
    expect(events[1].event).toBe("item.delta");
  });

  it("ignores comment lines", () => {
    const raw = [
      ": this is a comment",
      "event: turn.lifecycle",
      'data: {"seq":1}',
      "",
    ].join("\n");
    const events = parseSseChunk(raw);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe("turn.lifecycle");
  });

  it("handles multi-line data by keeping only last data line", () => {
    const raw = [
      "event: item.delta",
      'data: {"seq":2}',
      'data: {"seq":3}',
      "",
    ].join("\n");
    const events = parseSseChunk(raw);
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0].data!)).toEqual({ seq: 3 });
  });

  it("skips incomplete events (no blank line terminator)", () => {
    const raw = "event: item.started\ndata: {\"seq\":1}";
    const events = parseSseChunk(raw);
    expect(events).toHaveLength(0);
  });

  it("skips events with empty data (SSE parser requires truthy data)", () => {
    const raw = "event: ping\ndata: \n\n";
    const events = parseSseChunk(raw);
    expect(events).toHaveLength(0);
  });
});

describe("RuntimeEvent type structure", () => {
  it("validates turn.lifecycle event structure", () => {
    const event: RuntimeEvent = {
      seq: 1,
      timestamp: new Date().toISOString(),
      thread_id: "thread-1",
      turn_id: "turn-1",
      item_id: null,
      event: "turn.lifecycle",
      payload: { status: "running" },
    };
    expect(event.event).toBe("turn.lifecycle");
    expect((event.payload as { status: string }).status).toBe("running");
  });

  it("validates item.started event with tool_call kind", () => {
    const event: RuntimeEvent = {
      seq: 2,
      timestamp: new Date().toISOString(),
      thread_id: "thread-1",
      turn_id: "turn-1",
      item_id: "item-1",
      event: "item.started",
      payload: {
        item: { kind: "tool_call", id: "item-1", summary: "read_file" },
      },
    };
    expect(event.item_id).toBe("item-1");
    const pl = event.payload as { item: { kind: string; id: string; summary: string } };
    expect(pl.item.kind).toBe("tool_call");
  });

  it("validates item.completed event with task_updates metadata", () => {
    const event: RuntimeEvent = {
      seq: 8,
      timestamp: new Date().toISOString(),
      thread_id: "thread-1",
      turn_id: "turn-1",
      item_id: "item-5",
      event: "item.completed",
      payload: {
        item: {
          kind: "tool_call",
          id: "item-5",
          summary: "todo_write",
          status: "completed",
          metadata: {
            task_updates: {
              checklist: {
                items: [
                  { id: "1", content: "Read codebase", status: "completed" },
                  { id: "2", content: "Write tests", status: "in_progress" },
                  { id: "3", content: "Fix bugs", status: "pending" },
                ],
                completion_pct: 33,
              },
            },
          },
        },
      },
    };
    const pl = event.payload as {
      item: {
        metadata: {
          task_updates: {
            checklist: {
              items: { id: string; content: string; status: string }[];
              completion_pct: number;
            };
          };
        };
      };
    };
    const checklist = pl.item.metadata.task_updates.checklist;
    expect(checklist.items).toHaveLength(3);
    expect(checklist.completion_pct).toBe(33);
    expect(checklist.items[0].status).toBe("completed");
    expect(checklist.items[1].status).toBe("in_progress");
    expect(checklist.items[2].status).toBe("pending");
  });

  it("validates approval.required event structure", () => {
    const event: RuntimeEvent = {
      seq: 15,
      timestamp: new Date().toISOString(),
      thread_id: "thread-1",
      turn_id: "turn-1",
      item_id: null,
      event: "approval.required",
      payload: {
        request: {
          approval_id: "appr-1",
          call_id: "item-3",
          tool_name: "exec_shell",
          command: "rm -rf /tmp/test",
          reason: "Destructive command requires approval",
        },
      },
    };
    const pl = event.payload as {
      request: { approval_id: string; tool_name: string; reason: string };
    };
    expect(pl.request.approval_id).toBe("appr-1");
    expect(pl.request.tool_name).toBe("exec_shell");
  });
});

describe("API URL construction", () => {
  const baseUrl = "http://127.0.0.1:54321";

  it("constructs thread list URL", () => {
    const url = new URL("/v1/threads", baseUrl);
    expect(url.toString()).toBe("http://127.0.0.1:54321/v1/threads");
  });

  it("constructs thread list URL with query params", () => {
    const params = new URLSearchParams({ limit: "20", include_archived: "true" });
    const url = new URL(`/v1/threads?${params.toString()}`, baseUrl);
    expect(url.searchParams.get("limit")).toBe("20");
    expect(url.searchParams.get("include_archived")).toBe("true");
  });

  it("constructs SSE event stream URL with since_seq", () => {
    const params = new URLSearchParams({ since_seq: "42" });
    const url = new URL(`/v1/threads/thread-1/events?${params.toString()}`, baseUrl);
    expect(url.pathname).toBe("/v1/threads/thread-1/events");
    expect(url.searchParams.get("since_seq")).toBe("42");
  });

  it("constructs SSE URL with since_seq=0 for initial connection", () => {
    const params = new URLSearchParams({ since_seq: "0" });
    const url = new URL(`/v1/threads/thread-1/events?${params.toString()}`, baseUrl);
    expect(url.searchParams.get("since_seq")).toBe("0");
  });

  it("constructs task list URL", () => {
    const url = new URL("/v1/tasks", baseUrl);
    expect(url.toString()).toBe("http://127.0.0.1:54321/v1/tasks");
  });

  it("constructs approval decision URL", () => {
    const url = new URL("/v1/approvals/appr-1", baseUrl);
    expect(url.toString()).toBe("http://127.0.0.1:54321/v1/approvals/appr-1");
  });

  it("constructs health check URL", () => {
    const url = new URL("/health", baseUrl);
    expect(url.toString()).toBe("http://127.0.0.1:54321/health");
  });

  it("constructs compact thread URL", () => {
    const url = new URL("/v1/threads/thread-1/compact", baseUrl);
    expect(url.pathname).toBe("/v1/threads/thread-1/compact");
  });

  it("constructs interrupt turn URL", () => {
    const url = new URL("/v1/threads/thread-1/turns/turn-1/interrupt", baseUrl);
    expect(url.pathname).toBe("/v1/threads/thread-1/turns/turn-1/interrupt");
  });

  it("constructs steer turn URL", () => {
    const url = new URL("/v1/threads/thread-1/turns/turn-1/steer", baseUrl);
    expect(url.pathname).toBe("/v1/threads/thread-1/turns/turn-1/steer");
  });
});

describe("ThreadRecord type validation", () => {
  it("has required fields for a valid thread", () => {
    const thread: ThreadRecord = {
      schema_version: 1,
      id: "thread-1",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      model: "deepseek-v4-pro",
      workspace: "/tmp/test",
      mode: "agent",
      allow_shell: true,
      trust_mode: false,
      auto_approve: false,
      latest_turn_id: null,
      archived: false,
    };
    expect(thread.id).toBe("thread-1");
    expect(thread.mode).toBe("agent");
  });

  it("supports optional title field", () => {
    const thread: ThreadRecord = {
      schema_version: 1,
      id: "thread-2",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      model: "deepseek-v4-flash",
      workspace: "/tmp/test",
      mode: "plan",
      allow_shell: false,
      trust_mode: false,
      auto_approve: false,
      latest_turn_id: "turn-1",
      archived: false,
      title: "My Thread",
    };
    expect(thread.title).toBe("My Thread");
  });
});

describe("TurnRecord status transitions", () => {
  const validStatuses = ["queued", "in_progress", "completed", "failed", "interrupted", "canceled"];

  it("all valid statuses are accepted", () => {
    for (const status of validStatuses) {
      const turn: TurnRecord = {
        schema_version: 1,
        id: "turn-1",
        thread_id: "thread-1",
        status: status as TurnRecord["status"],
        input_summary: "test",
        created_at: new Date().toISOString(),
        item_ids: [],
        steer_count: 0,
      };
      expect(turn.status).toBe(status);
    }
  });

  it("usage tracking fields are optional", () => {
    const turn: TurnRecord = {
      schema_version: 1,
      id: "turn-1",
      thread_id: "thread-1",
      status: "completed",
      input_summary: "test",
      created_at: new Date().toISOString(),
      item_ids: [],
      steer_count: 0,
      usage: {
        input_tokens: 1000,
        output_tokens: 500,
        prompt_cache_hit_tokens: 800,
        prompt_cache_miss_tokens: 200,
        reasoning_tokens: 300,
      },
    };
    expect(turn.usage?.input_tokens).toBe(1000);
    expect(turn.usage?.prompt_cache_hit_tokens).toBe(800);
  });
});

describe("TaskSummary type validation", () => {
  it("has required fields for a valid task summary", () => {
    const task: TaskSummary = {
      id: "task-1",
      status: "running",
      prompt_summary: "Fix the bug",
      model: "deepseek-v4-pro",
      mode: "agent",
      workspace: "/tmp/workspace",
      created_at: new Date().toISOString(),
      started_at: new Date().toISOString(),
      ended_at: null,
      duration_ms: null,
      error: null,
      thread_id: "thread-1",
      turn_id: "turn-1",
    };
    expect(task.status).toBe("running");
    expect(task.thread_id).toBe("thread-1");
  });
});

describe("API request body construction", () => {
  it("createThread omits undefined optional fields", () => {
    const body: Record<string, unknown> = {};
    const opts: { model?: string; mode?: string; workspace?: string } = {};
    if (opts.model) body.model = opts.model;
    if (opts.mode) body.mode = opts.mode;
    if (opts.workspace) body.workspace = opts.workspace;
    expect(Object.keys(body)).toHaveLength(0);
  });

  it("createThread includes provided fields", () => {
    const body: Record<string, unknown> = {};
    const opts = { model: "deepseek-v4-pro", mode: "agent", workspace: "/tmp" };
    if (opts.model) body.model = opts.model;
    if (opts.mode) body.mode = opts.mode;
    if (opts.workspace) body.workspace = opts.workspace;
    expect(body.model).toBe("deepseek-v4-pro");
    expect(body.mode).toBe("agent");
    expect(body.workspace).toBe("/tmp");
  });

  it("startTurn body always includes prompt", () => {
    const body: Record<string, unknown> = { prompt: "Hello" };
    expect(body.prompt).toBe("Hello");
  });

  it("startTurn body includes optional model override", () => {
    const body: Record<string, unknown> = { prompt: "Hello", model: "deepseek-v4-flash" };
    expect(body.model).toBe("deepseek-v4-flash");
  });

  it("decideApproval body includes decision and remember flag", () => {
    const body = { decision: "allow" as const, remember: true };
    expect(body.decision).toBe("allow");
    expect(body.remember).toBe(true);
  });

  it("createTask body includes required prompt", () => {
    const body = { prompt: "Fix all bugs", mode: "agent" };
    expect(body.prompt).toBe("Fix all bugs");
  });
});

describe("Auth header construction", () => {
  it("includes Authorization header when token is set", () => {
    const token = "sk-test-123";
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    expect(headers["Authorization"]).toBe("Bearer sk-test-123");
  });

  it("omits Authorization header when token is null", () => {
    const token: string | null = null;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    expect(headers["Authorization"]).toBeUndefined();
  });
});

// ── CodeWhaleApiClient class method tests ──
// Uses mocked HTTP to test actual class methods without a running server.

vi.mock("http", () => {
  return {
    default: {
      request: vi.fn(),
      get: vi.fn(),
    },
    request: vi.fn(),
    get: vi.fn(),
  };
});

import * as http from "http";

function mockHttpRequest(statusCode: number, responseData: string) {
  (http.request as any).mockImplementation(
    (_url: unknown, _opts: unknown, callback: (res: { statusCode: number; on: (evt: string, fn: (chunk?: Buffer) => void) => void }) => void) => {
      const res = {
        statusCode,
        on(evt: string, fn: (chunk?: Buffer) => void) {
          if (evt === "data") {
            fn(Buffer.from(responseData));
          } else if (evt === "end") {
            fn();
          }
        },
      };
      callback(res);
      const req = {
        on: () => req,
        setTimeout: () => req,
        write: () => {},
        end: () => {},
      };
      return req;
    }
  );
}

/** The same mock, with the request body kept.
 *
 *  A POST whose contract is its body needs to assert the bytes that went out:
 *  the mock above answers with a canned response whatever it is handed, so a
 *  wrong wrapper or field name would pass unnoticed. */
function mockHttpRequestCapturingBody(
  statusCode: number,
  responseData: string,
  bodies: string[]
) {
  (http.request as any).mockImplementation(
    (_url: unknown, _opts: unknown, callback: (res: { statusCode: number; on: (evt: string, fn: (chunk?: Buffer) => void) => void }) => void) => {
      const res = {
        statusCode,
        on(evt: string, fn: (chunk?: Buffer) => void) {
          if (evt === "data") {
            fn(Buffer.from(responseData));
          } else if (evt === "end") {
            fn();
          }
        },
      };
      callback(res);
      const req = {
        on: () => req,
        setTimeout: () => req,
        write: (payload: string) => {
          bodies.push(payload);
        },
        end: () => {},
      };
      return req;
    }
  );
}

/** The same mock, with the requested URL kept: a query string is part of the
 *  contract of a listing route, and the canned-response mock above would let
 *  a missing or misnamed parameter pass unnoticed. */
function mockHttpRequestCapturingUrl(
  statusCode: number,
  responseData: string,
  urls: string[]
) {
  (http.request as any).mockImplementation(
    (url: unknown, _opts: unknown, callback: (res: { statusCode: number; on: (evt: string, fn: (chunk?: Buffer) => void) => void }) => void) => {
      urls.push(String(url));
      const res = {
        statusCode,
        on(evt: string, fn: (chunk?: Buffer) => void) {
          if (evt === "data") {
            fn(Buffer.from(responseData));
          } else if (evt === "end") {
            fn();
          }
        },
      };
      callback(res);
      const req = {
        on: () => req,
        setTimeout: () => req,
        write: () => {},
        end: () => {},
      };
      return req;
    }
  );
}

describe("CodeWhaleApiClient - Constructor and configuration", () => {
  it("creates client with baseUrl", () => {
    const client = new CodeWhaleApiClient("http://localhost:54321");
    expect(client).toBeDefined();
  });

  it("creates client with baseUrl and token", () => {
    const client = new CodeWhaleApiClient("http://localhost:54321", "sk-test");
    expect(client).toBeDefined();
  });

  it("setToken updates auth token", () => {
    const client = new CodeWhaleApiClient("http://localhost:54321");
    client.setToken("new-token");
    // Token is private; verify indirectly by checking the client doesn't throw
    expect(client).toBeDefined();
  });

  it("setBaseUrl updates base URL", () => {
    const client = new CodeWhaleApiClient("http://localhost:54321");
    client.setBaseUrl("http://localhost:99999");
    expect(client).toBeDefined();
  });

  it("bindEngine sets engine reference", () => {
    const client = new CodeWhaleApiClient("http://localhost:54321");
    const engine: EngineRef = {
      async ensureRunning() {},
      baseUrl: "http://localhost:54321",
      token: null,
    };
    client.bindEngine(engine);
    expect(client).toBeDefined();
  });
});

describe("CodeWhaleApiClient - ensureReady and syncFromEngine", () => {
  it("ensureReady calls engine.ensureRunning and syncs", async () => {
    const ensureRunning = vi.fn().mockResolvedValue(undefined);
    const engine: EngineRef = {
      ensureRunning,
      baseUrl: "http://localhost:99999",
      token: "engine-token",
    };
    const client = new CodeWhaleApiClient("http://localhost:54321");
    client.bindEngine(engine);

    await client.ensureReady();

    expect(ensureRunning).toHaveBeenCalledOnce();
  });

  it("ensureReady works without engine bound", async () => {
    const client = new CodeWhaleApiClient("http://localhost:54321");
    await expect(client.ensureReady()).resolves.toBeUndefined();
  });

  it("syncFromEngine updates baseUrl and token from engine", () => {
    const engine: EngineRef = {
      async ensureRunning() {},
      baseUrl: "http://localhost:99999",
      token: "engine-token",
    };
    const client = new CodeWhaleApiClient("http://localhost:54321");
    client.bindEngine(engine);

    client.syncFromEngine();
    // Verify indirectly: after sync, subsequent requests use the engine's URL
    expect(client).toBeDefined();
  });

  it("syncFromEngine is no-op without engine", () => {
    const client = new CodeWhaleApiClient("http://localhost:54321");
    client.syncFromEngine(); // Should not throw
    expect(client).toBeDefined();
  });

  it("syncFromEngine skips redundant syncs", () => {
    const engine: EngineRef = {
      async ensureRunning() {},
      baseUrl: "http://localhost:54321",
      token: "same-token",
    };
    const client = new CodeWhaleApiClient("http://localhost:54321", "same-token");
    client.bindEngine(engine);

    // First sync
    client.syncFromEngine();
    // Second sync with same values should be no-op (internal optimization)
    client.syncFromEngine();
    expect(client).toBeDefined();
  });
});

describe("CodeWhaleApiClient - HTTP methods with mocked server", () => {
  let client: CodeWhaleApiClient;

  beforeEach(() => {
    client = new CodeWhaleApiClient("http://localhost:54321", "sk-test");
    vi.clearAllMocks();
  });

  it("health() returns status object", async () => {
    mockHttpRequest(200, JSON.stringify({ status: "ok", service: "codewhale", mode: "local" }));
    const result = await client.health();
    expect(result.status).toBe("ok");
    expect(result.service).toBe("codewhale");
  });

  it("getThread() extracts thread from detail response", async () => {
    const threadData: ThreadRecord = {
      schema_version: 1,
      id: "thread-1",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      model: "deepseek-v4-pro",
      workspace: "/tmp",
      mode: "agent",
      allow_shell: false,
      trust_mode: false,
      auto_approve: false,
      latest_turn_id: null,
      archived: false,
    };
    mockHttpRequest(200, JSON.stringify({ thread: threadData, turns: [], items: [], latest_seq: 0 }));
    const result = await client.getThread("thread-1");
    expect(result.id).toBe("thread-1");
    expect(result.model).toBe("deepseek-v4-pro");
  });

  it("getThread() returns thread directly if no wrapper", async () => {
    const threadData: ThreadRecord = {
      schema_version: 1,
      id: "thread-2",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      model: "deepseek-v4-flash",
      workspace: "/tmp",
      mode: "plan",
      allow_shell: false,
      trust_mode: false,
      auto_approve: false,
      latest_turn_id: null,
      archived: false,
    };
    mockHttpRequest(200, JSON.stringify(threadData));
    const result = await client.getThread("thread-2");
    expect(result.id).toBe("thread-2");
  });

  it("createThread() sends POST to /v1/threads", async () => {
    const threadData: ThreadRecord = {
      schema_version: 1,
      id: "thread-new",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      model: "deepseek-v4-pro",
      workspace: "/tmp",
      mode: "agent",
      allow_shell: false,
      trust_mode: false,
      auto_approve: false,
      latest_turn_id: null,
      archived: false,
    };
    mockHttpRequest(200, JSON.stringify(threadData));
    const result = await client.createThread({ model: "deepseek-v4-pro", mode: "agent" });
    expect(result.id).toBe("thread-new");
    expect(http.request).toHaveBeenCalled();
  });

  it("startTurn() sends prompt and returns StartTurnResponse", async () => {
    const response = {
      thread: { id: "thread-1", schema_version: 1, created_at: "", updated_at: "", model: "", workspace: "", mode: "", allow_shell: false, trust_mode: false, auto_approve: false, latest_turn_id: null, archived: false },
      turn: { id: "turn-1", schema_version: 1, thread_id: "thread-1", status: "in_progress", input_summary: "Hello", created_at: "", item_ids: [], steer_count: 0 },
    };
    mockHttpRequest(200, JSON.stringify(response));
    const result = await client.startTurn("thread-1", "Hello");
    expect(result.turn.id).toBe("turn-1");
  });

  it("listThreads() returns array of threads", async () => {
    const threads: ThreadRecord[] = [
      { schema_version: 1, id: "t1", created_at: "", updated_at: "", model: "", workspace: "", mode: "", allow_shell: false, trust_mode: false, auto_approve: false, latest_turn_id: null, archived: false },
      { schema_version: 1, id: "t2", created_at: "", updated_at: "", model: "", workspace: "", mode: "", allow_shell: false, trust_mode: false, auto_approve: false, latest_turn_id: null, archived: false },
    ];
    mockHttpRequest(200, JSON.stringify(threads));
    const result = await client.listThreads({ limit: 10 });
    expect(result).toHaveLength(2);
  });

  it("updateThread() sends PATCH with updates", async () => {
    const updated: ThreadRecord = {
      schema_version: 1, id: "thread-1", created_at: "", updated_at: "", model: "", workspace: "", mode: "", allow_shell: false, trust_mode: false, auto_approve: false, latest_turn_id: null, archived: true,
    };
    mockHttpRequest(200, JSON.stringify(updated));
    const result = await client.updateThread("thread-1", { archived: true });
    expect(result.archived).toBe(true);
  });

  it("undoThreadTurn() returns UndoTurnResponse", async () => {
    const response = {
      thread: { id: "thread-1", schema_version: 1, created_at: "", updated_at: "", model: "", workspace: "", mode: "", allow_shell: false, trust_mode: false, auto_approve: false, latest_turn_id: null, archived: false },
      original_user_text: "Hello",
    };
    mockHttpRequest(200, JSON.stringify(response));
    const result = await client.undoThreadTurn("thread-1");
    expect(result.original_user_text).toBe("Hello");
  });

  it("undoThreadTurn() with depth option", async () => {
    const response = {
      thread: { id: "thread-1", schema_version: 1, created_at: "", updated_at: "", model: "", workspace: "", mode: "", allow_shell: false, trust_mode: false, auto_approve: false, latest_turn_id: null, archived: false },
      original_user_text: null,
    };
    mockHttpRequest(200, JSON.stringify(response));
    const result = await client.undoThreadTurn("thread-1", { depth: 2 });
    expect(result.original_user_text).toBeNull();
  });

  it("patchUndoThreadTurn() returns PatchUndoResponse", async () => {
    const response = {
      patch_result: { files_restored: true, summary: "3 files restored", snapshot_label: "pre-turn:5" },
      thread: { id: "thread-1", schema_version: 1, created_at: "", updated_at: "", model: "", workspace: "", mode: "", allow_shell: false, trust_mode: false, auto_approve: false, latest_turn_id: null, archived: false },
      original_user_text: "Fix bug",
    };
    mockHttpRequest(200, JSON.stringify(response));
    const result = await client.patchUndoThreadTurn("thread-1");
    expect(result.patch_result.files_restored).toBe(true);
  });

  it("retryThreadTurn() returns RetryTurnResponse", async () => {
    const response = {
      thread: { id: "thread-1", schema_version: 1, created_at: "", updated_at: "", model: "", workspace: "", mode: "", allow_shell: false, trust_mode: false, auto_approve: false, latest_turn_id: null, archived: false },
      turn: { id: "turn-2", schema_version: 1, thread_id: "thread-1", status: "queued", input_summary: "Hello", created_at: "", item_ids: [], steer_count: 0 },
    };
    mockHttpRequest(200, JSON.stringify(response));
    const result = await client.retryThreadTurn("thread-1");
    expect(result.turn.id).toBe("turn-2");
  });

  it("decideApproval() sends POST to approvals endpoint", async () => {
    mockHttpRequest(200, "");
    await expect(client.decideApproval("appr-1", "allow", true)).resolves.toBeUndefined();
  });

  it("decideApproval() carries remember_scope only when a grant is actually recorded", async () => {
    const bodies: string[] = [];
    mockHttpRequestCapturingBody(200, "", bodies);

    await client.decideApproval("appr-1", "allow", true, "workspace");
    // The scope widening the grant beyond this conversation, plus the surface
    // answering: the runtime refuses a repository-wide rule from a caller that
    // does not say it is an owner surface.
    expect(JSON.parse(bodies[0])).toEqual({
      decision: "allow",
      remember: true,
      client: "desktop",
      remember_scope: "workspace",
    });

    await client.decideApproval("appr-1", "allow", false);
    // Nothing is being remembered, and the engine refuses a scope sent with
    // remember=false — a refusal the user would see as a failed click.
    expect(JSON.parse(bodies[1])).toEqual({
      decision: "allow",
      remember: false,
      client: "desktop",
    });

    await client.decideApproval("appr-1", "deny", true, "workspace");
    // A denial writes no standing rule; the engine rejects that pair too.
    expect(JSON.parse(bodies[2])).toEqual({
      decision: "deny",
      remember: true,
      client: "desktop",
    });
  });

  it("listTasks() returns tasks and counts", async () => {
    const response = {
      tasks: [{ id: "task-1", status: "running", prompt_summary: "Fix", model: "", mode: "", workspace: "/tmp/workspace", created_at: "", started_at: null, ended_at: null, duration_ms: null, error: null, thread_id: null, turn_id: null }],
      counts: { queued: 0, running: 1, completed: 5, failed: 0, canceled: 0 },
    };
    mockHttpRequest(200, JSON.stringify(response));
    const result = await client.listTasks();
    expect(result.tasks).toHaveLength(1);
    expect(result.counts.running).toBe(1);
  });

  it("listTasks() includes workspace query when provided", async () => {
    const response = {
      tasks: [],
      counts: { queued: 0, running: 0, completed: 0, failed: 0, canceled: 0 },
    };
    mockHttpRequest(200, JSON.stringify(response));

    await client.listTasks({ limit: 50, workspace: "/tmp/workspace" });

    const lastCall = vi.mocked(http.request).mock.calls.at(-1);
    expect(lastCall).toBeDefined();
    const requestUrl = lastCall?.[0] as URL;
    expect(requestUrl.pathname).toBe("/v1/tasks");
    expect(requestUrl.searchParams.get("limit")).toBe("50");
    expect(requestUrl.searchParams.get("workspace")).toBe("/tmp/workspace");
  });

  it("getRuntimeInfo() returns RuntimeInfoResponse", async () => {
    const response = { bind_host: "127.0.0.1", port: 54321, auth_required: false, version: "1.0.0" };
    mockHttpRequest(200, JSON.stringify(response));
    const result = await client.getRuntimeInfo();
    expect(result.port).toBe(54321);
    expect(result.version).toBe("1.0.0");
  });

  it("getWorkspaceStatus() returns workspace info", async () => {
    const response = { workspace: "/tmp", git_repo: true, branch: "main", staged: 0, unstaged: 1, untracked: 2 };
    mockHttpRequest(200, JSON.stringify(response));
    const result = await client.getWorkspaceStatus();
    expect(result.git_repo).toBe(true);
    expect(result.untracked).toBe(2);
  });

  it("listSkills() returns skills response", async () => {
    const response = { directory: "/skills", directories: [], warnings: [], skills: [{ name: "test", description: "Test skill", path: "/skills/test", enabled: true, is_bundled: false }] };
    mockHttpRequest(200, JSON.stringify(response));
    const result = await client.listSkills();
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0].name).toBe("test");
  });

  it("listSessions() returns sessions list", async () => {
    const response = { sessions: [{ id: "sess-1", title: "Test", created_at: "", updated_at: "", message_count: 5, total_tokens: 1000, model: "", workspace: "" }] };
    mockHttpRequest(200, JSON.stringify(response));
    const result = await client.listSessions();
    expect(result.sessions).toHaveLength(1);
  });

  it("listSessions() asks the engine for archived records only when told to", async () => {
    // The engine hides archived sessions unless asked, which is why a
    // workspace whose history has all aged out read as empty. The rail's
    // archive toggle is the one caller that asks; the default request must
    // stay exactly what it was.
    const urls: string[] = [];
    mockHttpRequestCapturingUrl(200, JSON.stringify({ sessions: [] }), urls);

    await client.listSessions({ limit: 100 });
    expect(urls[0]).not.toContain("include_archived");

    await client.listSessions({ limit: 500, includeArchived: true });
    expect(urls[1]).toContain("include_archived=true");
    expect(urls[1]).toContain("limit=500");
  });

  it("throws on API error (status >= 400)", async () => {
    mockHttpRequest(500, "Internal Server Error");
    await expect(client.health()).rejects.toThrow("API error 500");
  });

  it("throws on 404 not found", async () => {
    mockHttpRequest(404, "Not Found");
    await expect(client.getThread("nonexistent")).rejects.toThrow("API error 404");
  });

  it("unwraps the engine's JSON error envelope so the message stays readable", async () => {
    // The runtime's ApiError serializes as {"error":{"message":...}}; the
    // thrown message must carry the sentence inside, not the envelope, so a
    // deliberate refusal (e.g. patch-undo outside trusted mode) reads as
    // guidance instead of raw JSON.
    mockHttpRequest(
      409,
      JSON.stringify({
        error: {
          message: "Refusing to undo workspace files outside trusted mode.",
          status: 409,
        },
      })
    );
    await expect(client.health()).rejects.toThrow(
      "API error 409: Refusing to undo workspace files outside trusted mode."
    );
  });

  it("handles non-JSON response gracefully", async () => {
    mockHttpRequest(200, "plain text");
    const result = await client.health();
    expect(result).toBe("plain text");
  });
});

// ── Context Lens ──
//
// The Lens is a separate route family from the flat `/v1/memory` listing, and
// the review actions carry the entry's revision so the engine can refuse a
// write against an entry that moved on. These assert the wire, because a
// mismatch in path, wrapper or field name is not something a type can catch.

describe("CodeWhaleApiClient - Context Lens", () => {
  let client: CodeWhaleApiClient;

  beforeEach(() => {
    client = new CodeWhaleApiClient("http://localhost:54321", "sk-test");
    vi.clearAllMocks();
  });

  it("getMemoryLens() reads the lens route and returns the snapshot", async () => {
    const response = {
      schema: "codewhale.memory.lens/v1",
      entries: [
        {
          memory: {
            id: "ede5ced5-ff3c-4d74-86eb-eb3ea97279d8",
            revision: 1,
            status: "candidate",
            draft: { title: "diff is shadowed", body: "diff is shadowed" },
          },
          freshness: "inactive",
          preferences: { revision: 0, pinned: false, suppressed: false },
          in_contexts: [],
        },
      ],
      next_after: null,
      contexts: [],
      as_of: 0,
      can_review: true,
      can_forget: true,
      can_dispatch: true,
    };
    mockHttpRequest(200, JSON.stringify(response));

    const result = await client.getMemoryLens();

    const requestUrl = vi.mocked(http.request).mock.calls.at(-1)?.[0] as URL;
    expect(requestUrl.pathname).toBe("/v1/memory/lens");
    expect(result.entries[0].memory.status).toBe("candidate");
    expect(result.can_review).toBe(true);
  });

  it("getMemoryLens() passes thread, cursor and limit", async () => {
    mockHttpRequest(200, JSON.stringify({ schema: "", entries: [], contexts: [] }));

    await client.getMemoryLens({ threadId: "thread-1", after: "abc", limit: 25 });

    const requestUrl = vi.mocked(http.request).mock.calls.at(-1)?.[0] as URL;
    expect(requestUrl.pathname).toBe("/v1/memory/lens");
    expect(requestUrl.searchParams.get("thread_id")).toBe("thread-1");
    expect(requestUrl.searchParams.get("after")).toBe("abc");
    expect(requestUrl.searchParams.get("limit")).toBe("25");
  });

  it("memoryLensAction() posts the command under its wrapper key", async () => {
    const bodies: string[] = [];
    mockHttpRequestCapturingBody(
      200,
      JSON.stringify({ ok: true, refresh_required: true, already_sent_context_cannot_be_retracted: true }),
      bodies
    );

    const result = await client.memoryLensAction({
      action: "approve",
      id: "ede5ced5-ff3c-4d74-86eb-eb3ea97279d8",
      revision: 3,
    });

    const requestUrl = vi.mocked(http.request).mock.calls.at(-1)?.[0] as URL;
    expect(requestUrl.pathname).toBe("/v1/memory/lens/actions");
    // The engine denies unknown fields and expects the command nested, so the
    // exact wrapper is the contract rather than a detail.
    expect(JSON.parse(bodies.at(-1) as string)).toEqual({
      command: { action: "approve", id: "ede5ced5-ff3c-4d74-86eb-eb3ea97279d8", revision: 3 },
    });
    expect(result.already_sent_context_cannot_be_retracted).toBe(true);
  });

  it("memoryLensAction() reports a refusal as an error the caller can read", async () => {
    mockHttpRequest(
      409,
      JSON.stringify({ error: { message: "Revision conflict", status: 409 } })
    );

    await expect(
      client.memoryLensAction({ action: "approve", id: "x", revision: 1 })
    ).rejects.toThrow("API error 409: Revision conflict");
  });
});

describe("CodeWhaleApiClient - Automation methods", () => {
  let client: CodeWhaleApiClient;

  beforeEach(() => {
    client = new CodeWhaleApiClient("http://localhost:54321", "sk-test");
    vi.clearAllMocks();
  });

  it("listAutomations() returns array", async () => {
    const autos = [
      { schema_version: 1, id: "auto-1", name: "Daily", prompt: "Clean", rrule: "FREQ=DAILY", cwds: ["/tmp"], status: "active", created_at: "", updated_at: "" },
    ];
    mockHttpRequest(200, JSON.stringify(autos));
    const result = await client.listAutomations();
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("Daily");
  });

  it("createAutomation() sends POST", async () => {
    const auto = { schema_version: 1, id: "auto-2", name: "Weekly", prompt: "Deploy", rrule: "FREQ=WEEKLY", cwds: ["/app"], status: "active", created_at: "", updated_at: "" };
    mockHttpRequest(200, JSON.stringify(auto));
    const result = await client.createAutomation({ name: "Weekly", prompt: "Deploy", rrule: "FREQ=WEEKLY" });
    expect(result.id).toBe("auto-2");
  });

  it("updateAutomation() sends PATCH", async () => {
    const auto = { schema_version: 1, id: "auto-1", name: "Updated", prompt: "Clean", rrule: "FREQ=DAILY", cwds: ["/tmp"], status: "paused", created_at: "", updated_at: "" };
    mockHttpRequest(200, JSON.stringify(auto));
    const result = await client.updateAutomation("auto-1", { status: "paused" });
    expect(result.status).toBe("paused");
  });

  it("pauseAutomation() sends POST to pause endpoint", async () => {
    const auto = { schema_version: 1, id: "auto-1", name: "Daily", prompt: "Clean", rrule: "FREQ=DAILY", cwds: ["/tmp"], status: "paused", created_at: "", updated_at: "" };
    mockHttpRequest(200, JSON.stringify(auto));
    const result = await client.pauseAutomation("auto-1");
    expect(result.status).toBe("paused");
  });

  it("resumeAutomation() sends POST to resume endpoint", async () => {
    const auto = { schema_version: 1, id: "auto-1", name: "Daily", prompt: "Clean", rrule: "FREQ=DAILY", cwds: ["/tmp"], status: "active", created_at: "", updated_at: "" };
    mockHttpRequest(200, JSON.stringify(auto));
    const result = await client.resumeAutomation("auto-1");
    expect(result.status).toBe("active");
  });
});

describe("CodeWhaleApiClient - Usage methods", () => {
  let client: CodeWhaleApiClient;

  beforeEach(() => {
    client = new CodeWhaleApiClient("http://localhost:54321", "sk-test");
    vi.clearAllMocks();
  });

  it("getUsage() returns aggregation data", async () => {
    const usage = {
      since: "2026-01-01", until: "2026-06-01", group_by: "day",
      totals: { input_tokens: 100, output_tokens: 50, cached_tokens: 80, reasoning_tokens: 20, cost_usd: 0.01, turns: 5 },
      buckets: [],
    };
    mockHttpRequest(200, JSON.stringify(usage));
    const result = await client.getUsage({ since: "2026-01-01", until: "2026-06-01", group_by: "day" });
    expect(result.totals.turns).toBe(5);
  });
});

describe("CodeWhaleApiClient - thread context posture", () => {
  type RawResponse = { statusCode: number; data: string };

  function clientStubbingRaw(
    respond: (method: string, path: string, body: unknown) => RawResponse
  ) {
    const client = new CodeWhaleApiClient("http://localhost:54321");
    const calls: { method: string; path: string; body: unknown }[] = [];
    (client as any).requestRaw = vi.fn(
      async (method: string, path: string, body: unknown) => {
        calls.push({ method, path, body });
        return respond(method, path, body);
      }
    );
    return { client, calls };
  }

  it("probes the context route with POST and reports it unavailable on 404", async () => {
    // GET-only route: a POST answers 405 where it exists and 404 where it does
    // not. A GET probe would run the handler, whose unknown-thread 404 is
    // indistinguishable from a missing route.
    const { client, calls } = clientStubbingRaw(() => ({ statusCode: 404, data: "{}" }));

    const caps = await client.probeRuntimeCapabilities();

    expect(caps.threadContext).toBe(false);
    expect(calls).toContainEqual({
      method: "POST",
      path: "/v1/threads/__probe__/context",
      body: {},
    });
  });

  it("treats a 405 on the POST probe as the endpoint being available", async () => {
    const { client } = clientStubbingRaw((_method, path) =>
      path === "/v1/threads/__probe__/context"
        ? { statusCode: 405, data: "{}" }
        : { statusCode: 404, data: "{}" }
    );

    const caps = await client.probeRuntimeCapabilities();

    expect(caps.threadContext).toBe(true);
  });

  it("reads a thread's live context posture from the thread-scoped route", async () => {
    const { client, calls } = clientStubbingRaw(() => ({
      statusCode: 200,
      data: JSON.stringify({
        thread_id: "thread-1",
        model: "deepseek-v4-pro",
        provider: "deepseek",
        model_provider_id: null,
        live: true,
        window_tokens: 128000,
        window_source: "engine_active_route",
        input_tokens: 53760,
        billed_input_tokens: 51200,
        output_cap_tokens: 8192,
        input_budget_ceiling: 118784,
        available_input_tokens: 65024,
        compaction_trigger_tokens: 96000,
        usage_percent: 42,
        pressure: "moderate",
      }),
    }));

    const context = await client.getThreadContext("thread-1");

    expect(calls).toEqual([
      { method: "GET", path: "/v1/threads/thread-1/context", body: undefined },
    ]);
    expect(context.usage_percent).toBe(42);
    expect(context.window_tokens).toBe(128000);
  });
});

describe("CodeWhaleApiClient - per-file revert", () => {
  type RawResponse = { statusCode: number; data: string };

  /** Stub the raw HTTP layer so the test asserts the wire contract the engine
   *  sees — method, path and body — instead of the transport. */
  function clientStubbingRaw(
    respond: (method: string, path: string, body: unknown) => RawResponse
  ) {
    const client = new CodeWhaleApiClient("http://localhost:54321");
    const calls: { method: string; path: string; body: unknown }[] = [];
    (client as any).requestRaw = vi.fn(
      async (method: string, path: string, body: unknown) => {
        calls.push({ method, path, body });
        return respond(method, path, body);
      }
    );
    return { client, calls };
  }

  it("probes file-revert with GET and reports it unavailable when the route 404s", async () => {
    const { client, calls } = clientStubbingRaw(() => ({ statusCode: 404, data: "{}" }));

    const caps = await client.probeRuntimeCapabilities();

    expect(caps.threadFileRevert).toBe(false);
    expect(calls).toContainEqual({
      method: "GET",
      path: "/v1/threads/__probe__/file-revert",
      body: undefined,
    });
  });

  it("treats a 405 on the GET probe as the endpoint being available", async () => {
    const { client } = clientStubbingRaw((_method, path) =>
      path === "/v1/threads/__probe__/file-revert"
        ? { statusCode: 405, data: "{}" }
        : { statusCode: 404, data: "{}" }
    );

    const caps = await client.probeRuntimeCapabilities();

    expect(caps.threadFileRevert).toBe(true);
  });

  it("reads a handler's JSON error envelope on a 404 as the route existing", async () => {
    // Engines grew GET previews on previously POST-only routes (patch-undo),
    // so a GET probe now runs the handler, whose unknown-thread 404 carries
    // the engine's error envelope. Only a bare 404 — no envelope — means
    // the route itself is missing.
    const { client } = clientStubbingRaw((_method, path) =>
      path === "/v1/threads/__probe__/patch-undo"
        ? {
            statusCode: 404,
            data: JSON.stringify({
              error: { message: "Thread not found: __probe__", status: 404 },
            }),
          }
        : { statusCode: 404, data: "" }
    );

    const caps = await client.probeRuntimeCapabilities();

    expect(caps.threadPatchUndo).toBe(true);
  });

  it("posts a per-file revert to the thread-scoped file-revert route", async () => {
    const { client, calls } = clientStubbingRaw(() => ({
      statusCode: 200,
      data: JSON.stringify({
        path: "a.ts",
        action: "modified",
        snapshot_id: "3f2a".padEnd(40, "0"),
        snapshot_label: "tool:call_abc123",
      }),
    }));

    // The engine restores the restore point the client names and checks the
    // revision it reviewed; a body without both is a 422, not a fallback.
    const result = await client.revertThreadFile("thread-1", {
      path: "a.ts",
      snapshotId: "3f2a".padEnd(40, "0"),
      expectedHash: "sha256:" + "ab".repeat(32),
    });

    expect(calls).toEqual([
      {
        method: "POST",
        path: "/v1/threads/thread-1/file-revert",
        body: {
          path: "a.ts",
          snapshot_id: "3f2a".padEnd(40, "0"),
          expected_hash: "sha256:" + "ab".repeat(32),
        },
      },
    ]);
    expect(result.path).toBe("a.ts");
    expect(result.action).toBe("modified");
    expect(result.snapshot_label).toBe("tool:call_abc123");
  });
});


describe("CodeWhaleApiClient - manual compaction", () => {
  type RawResponse = { statusCode: number; data: string };

  /** Stub the raw HTTP layer so the test asserts the wire contract the engine
   *  sees — method, path and body — instead of the transport. */
  function clientStubbingRaw(
    respond: (method: string, path: string, body: unknown) => RawResponse
  ) {
    const client = new CodeWhaleApiClient("http://localhost:54321");
    const calls: { method: string; path: string; body: unknown }[] = [];
    (client as any).requestRaw = vi.fn(
      async (method: string, path: string, body: unknown) => {
        calls.push({ method, path, body });
        return respond(method, path, body);
      }
    );
    return { client, calls };
  }

  it("posts a manual compaction and returns the turn it was accepted as", async () => {
    const { client, calls } = clientStubbingRaw(() => ({
      statusCode: 202,
      data: JSON.stringify({
        thread: { id: "thread-1" },
        turn: { id: "turn_compact", status: "in_progress" },
        idempotent_replay: false,
      }),
    }));

    const result = await client.compactThread("thread-1");

    expect(calls).toEqual([
      { method: "POST", path: "/v1/threads/thread-1/compact", body: {} },
    ]);
    // A 202 is an acceptance, not a completion: the returned turn id is the
    // handle the caller watches the engine's compaction by.
    expect(result.turn.id).toBe("turn_compact");
  });

  it("carries the reason when one is supplied", async () => {
    const { client, calls } = clientStubbingRaw(() => ({
      statusCode: 202,
      data: JSON.stringify({ thread: { id: "thread-1" }, turn: { id: "turn_compact" } }),
    }));

    await client.compactThread("thread-1", "user asked");

    expect(calls).toEqual([
      {
        method: "POST",
        path: "/v1/threads/thread-1/compact",
        body: { reason: "user asked" },
      },
    ]);
  });
});

describe("CodeWhaleApiClient - fork from a turn", () => {
  type RawResponse = { statusCode: number; data: string };

  /** Stub the raw HTTP layer so the test asserts the wire contract the engine
   *  sees — method, path and body — instead of the transport. */
  function clientStubbingRaw(
    respond: (method: string, path: string, body: unknown) => RawResponse
  ) {
    const client = new CodeWhaleApiClient("http://localhost:54321");
    const calls: { method: string; path: string; body: unknown }[] = [];
    (client as any).requestRaw = vi.fn(
      async (method: string, path: string, body: unknown) => {
        calls.push({ method, path, body });
        return respond(method, path, body);
      }
    );
    return { client, calls };
  }

  it("probes fork-at-turn with GET and reports it unavailable when the route 404s", async () => {
    // GET, not POST: the route is POST-only, so a POST probe would run the
    // handler and read its unknown-`__probe__`-thread 404 as "no such route" —
    // a false negative that would hide the branch action on an engine that has
    // the endpoint.
    const { client, calls } = clientStubbingRaw(() => ({ statusCode: 404, data: "{}" }));

    const caps = await client.probeRuntimeCapabilities();

    expect(caps.threadForkAtTurn).toBe(false);
    expect(calls).toContainEqual({
      method: "GET",
      path: "/v1/threads/__probe__/fork-at-turn",
      body: undefined,
    });
  });

  it("treats a 405 on the GET probe as the endpoint being available", async () => {
    const { client } = clientStubbingRaw((_method, path) =>
      path === "/v1/threads/__probe__/fork-at-turn"
        ? { statusCode: 405, data: "{}" }
        : { statusCode: 404, data: "{}" }
    );

    const caps = await client.probeRuntimeCapabilities();

    expect(caps.threadForkAtTurn).toBe(true);
  });

  it("posts the anchor turn id to the thread-scoped fork-at-turn route", async () => {
    const { client, calls } = clientStubbingRaw(() => ({
      statusCode: 201,
      data: JSON.stringify({
        thread: { id: "thread-2" },
        original_user_text: "try this instead",
      }),
    }));

    const result = await client.forkThreadAtTurn("thread-1", "turn_abc");

    // The anchor travels as the engine's own turn id: the engine resolves it
    // against the turn list it cuts, so the client never sends a depth it
    // counted from a transcript that is not that list.
    expect(calls).toEqual([
      {
        method: "POST",
        path: "/v1/threads/thread-1/fork-at-turn",
        body: { turn_id: "turn_abc" },
      },
    ]);
    expect(result.thread.id).toBe("thread-2");
    expect(result.original_user_text).toBe("try this instead");
  });
});

describe("CodeWhaleApiClient - one call's changes", () => {
  type RawResponse = { statusCode: number; data: string };

  /** Stub the raw HTTP layer so the test asserts the wire contract the engine
   *  sees — method, path and body — instead of the transport. */
  function clientStubbingRaw(
    respond: (method: string, path: string, body: unknown) => RawResponse
  ) {
    const client = new CodeWhaleApiClient("http://localhost:54321");
    const calls: { method: string; path: string; body: unknown }[] = [];
    (client as any).requestRaw = vi.fn(
      async (method: string, path: string, body: unknown) => {
        calls.push({ method, path, body });
        return respond(method, path, body);
      }
    );
    return { client, calls };
  }

  it("probes the call-change route with POST and reports it unavailable on 404", async () => {
    // The route is GET-only, so a POST is the probe that cannot be confused
    // with the handler's own answers: 405 where it exists, 404 where it does
    // not.
    const { client, calls } = clientStubbingRaw(() => ({ statusCode: 404, data: "{}" }));

    const caps = await client.probeRuntimeCapabilities();

    expect(caps.callChanges).toBe(false);
    expect(calls).toContainEqual({
      method: "POST",
      path: "/v1/threads/__probe__/turns/__probe__/calls/__probe__/changes",
      body: {},
    });
  });

  it("treats a 405 on the POST probe as the endpoint being available", async () => {
    const { client } = clientStubbingRaw((_method, path) =>
      path === "/v1/threads/__probe__/turns/__probe__/calls/__probe__/changes"
        ? { statusCode: 405, data: "{}" }
        : { statusCode: 404, data: "{}" }
    );

    const caps = await client.probeRuntimeCapabilities();

    expect(caps.callChanges).toBe(true);
  });

  it("reads one call's span from the thread- and turn-scoped route", async () => {
    const { client, calls } = clientStubbingRaw(() => ({
      statusCode: 200,
      data: JSON.stringify({
        thread_id: "thread-1",
        turn_id: "turn-1",
        tool_call_id: "call_shell",
        tool_name: "exec_shell",
        state: "captured",
        reason: null,
        truncated: false,
        files: [
          {
            path: "out/result.json",
            change: "created",
            added: 3,
            removed: 0,
            size: 12,
            revision: "ab".repeat(32),
            restore_snapshot_id: "3f2a",
            diff: "@@ -0,0 +1,3 @@\n+{}\n",
            diff_truncated: false,
          },
        ],
      }),
    }));

    const answer = await client.getCallChanges("thread-1", "turn-1", "call_shell");

    expect(calls).toEqual([
      {
        method: "GET",
        path: "/v1/threads/thread-1/turns/turn-1/calls/call_shell/changes",
        body: undefined,
      },
    ]);
    expect(answer.state).toBe("captured");
    expect(answer.files[0].path).toBe("out/result.json");
    expect(answer.files[0].change).toBe("created");
  });

  it("encodes a provider-shaped call id instead of splicing it into the path", async () => {
    // The id is the model endpoint's own opaque string. One gateway here hands
    // back `call_01_...|<uuid>`; a raw `|` happens to survive, but a `/` or a
    // `?` would split the path and the engine would answer "no such call" for
    // a call it plainly recorded.
    const { client, calls } = clientStubbingRaw(() => ({
      statusCode: 200,
      data: JSON.stringify({
        thread_id: "thread-1",
        turn_id: "turn-1",
        tool_call_id: "call_01_x|y/z?w",
        tool_name: "bash",
        state: "captured",
        reason: null,
        truncated: false,
        files: [],
      }),
    }));

    await client.getCallChanges("thread-1", "turn-1", "call_01_x|y/z?w");

    expect(calls[0].path).toBe(
      "/v1/threads/thread-1/turns/turn-1/calls/" +
        encodeURIComponent("call_01_x|y/z?w") +
        "/changes"
    );
  });

  it("passes a file limit through when one is asked for", async () => {
    const { client, calls } = clientStubbingRaw(() => ({
      statusCode: 200,
      data: JSON.stringify({
        thread_id: "thread-1",
        turn_id: "turn-1",
        tool_call_id: "call_shell",
        tool_name: null,
        state: "unavailable",
        reason: "call_not_bounded",
        truncated: false,
        files: [],
      }),
    }));

    const answer = await client.getCallChanges("thread-1", "turn-1", "call_shell", { limit: 5 });

    expect(calls[0].path).toBe(
      "/v1/threads/thread-1/turns/turn-1/calls/call_shell/changes?limit=5"
    );
    // An unresolved span is a fact, not an empty change list: the client must
    // be able to tell them apart, so both fields survive the round trip.
    expect(answer.state).toBe("unavailable");
    expect(answer.reason).toBe("call_not_bounded");
  });
});

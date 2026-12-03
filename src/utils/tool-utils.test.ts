import { describe, expect, it } from "vitest";
import {
  detectFileChange,
  friendlyToolName,
  toolDetailIsArguments,
  toolOutcomeFacts,
  toolCardStatusFromItemStatus,
  toolTerminalState,
} from "./tool-utils";
import {
  extractDiffForTool,
  extractMutationFromMetadata,
  formatWriteInputAsDiff,
  parseDiffStats,
} from "./diff-utils";

const UPDATED_DIFF = [
  "diff --git a/src/app.ts b/src/app.ts",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1 +1 @@",
  "-old line",
  "+new line",
].join("\n");

function mutationMetadata(overrides?: {
  diff?: string;
  files?: Array<{ path: string; outcome?: string }>;
  renames?: Array<{ from: string; to: string }>;
  event?: string;
}) {
  return {
    event: overrides?.event ?? "file.mutation",
    mutation: {
      diff: overrides?.diff ?? UPDATED_DIFF,
      files: overrides?.files ?? [{ path: "src/app.ts", outcome: "updated" }],
      renames: overrides?.renames ?? [],
    },
  };
}

describe("extractMutationFromMetadata", () => {
  it("extracts the mutation payload from file.mutation metadata", () => {
    const mutation = extractMutationFromMetadata(mutationMetadata());
    expect(mutation).toBeDefined();
    expect(mutation?.diff).toBe(UPDATED_DIFF);
    expect(mutation?.files).toEqual([{ path: "src/app.ts", outcome: "updated" }]);
    expect(mutation?.renames).toEqual([]);
  });

  it("accepts apply_patch.preflight events", () => {
    const mutation = extractMutationFromMetadata(
      mutationMetadata({ event: "apply_patch.preflight", files: [{ path: "a.txt", outcome: "created" }] }),
    );
    expect(mutation?.files[0]?.outcome).toBe("created");
  });

  it("returns undefined for unrelated or missing metadata", () => {
    expect(extractMutationFromMetadata(undefined)).toBeUndefined();
    expect(extractMutationFromMetadata({ event: "tool.started" })).toBeUndefined();
    expect(extractMutationFromMetadata({ event: "file.mutation", mutation: {} })).toBeUndefined();
  });
});

describe("detectFileChange", () => {
  it("builds a card from metadata.mutation regardless of tool name", () => {
    // New TUI contract tool `write`: the output has no diff — the diff and
    // outcome only exist in the mutation metadata.
    const fc = detectFileChange({
      toolName: "write",
      input: { path: "src/app.ts", content: "new" },
      output: "Successfully wrote 3 bytes to src/app.ts",
      metadata: mutationMetadata(),
    });
    expect(fc).toMatchObject({
      filePath: "src/app.ts",
      changeType: "modified",
      addedLines: 1,
      removedLines: 1,
      toolName: "write",
    });
    expect(fc?.diff).toBe(UPDATED_DIFF);
  });

  it("covers the unified File action tool via mutation metadata only", () => {
    // `File` is not in FILE_CHANGE_TOOLS — only the metadata signal finds it.
    const fc = detectFileChange({
      toolName: "File",
      input: { action: "write", path: "docs/x.md", content: "# x" },
      output: "Successfully wrote 3 bytes to docs/x.md",
      metadata: mutationMetadata({ files: [{ path: "docs/x.md", outcome: "created" }] }),
    });
    expect(fc?.filePath).toBe("docs/x.md");
    expect(fc?.changeType).toBe("created");
  });

  it("maps created/deleted outcomes and prefers them over name heuristics", () => {
    expect(
      detectFileChange({
        toolName: "write",
        input: {},
        metadata: mutationMetadata({ files: [{ path: "a.ts", outcome: "deleted" }] }),
      })?.changeType,
    ).toBe("deleted");
  });

  it("resolves the rename destination as the card path", () => {
    const fc = detectFileChange({
      toolName: "apply_patch",
      input: {},
      metadata: mutationMetadata({
        files: [],
        renames: [{ from: "old_name.rs", to: "new_name.rs" }],
      }),
    });
    expect(fc?.filePath).toBe("new_name.rs");
  });

  it("falls back to the legacy output-embedded diff for write_file", () => {
    const fc = detectFileChange({
      toolName: "write_file",
      input: { path: "src/app.ts" },
      output: `Wrote 10 bytes to src/app.ts\n${UPDATED_DIFF}`,
    });
    expect(fc?.diff).toBe(UPDATED_DIFF);
    expect(fc?.changeType).toBe("modified");
    expect(fc?.addedLines).toBe(1);
  });

  it("synthesizes a creation diff for write inputs without an output diff", () => {
    const fc = detectFileChange({
      toolName: "write",
      input: { path: "src/new.ts", content: "hello\nworld" },
      output: "Successfully wrote 12 bytes to src/new.ts",
    });
    expect(fc?.diff).toContain("--- /dev/null");
    expect(fc?.diff).toContain("+hello");
    expect(fc?.addedLines).toBe(2);
    expect(fc?.changeType).toBe("created");
  });

  it("counts edit stats from the edits array when no diff is available", () => {
    const fc = detectFileChange({
      toolName: "edit",
      input: { path: "src/app.ts", edits: [{ oldText: "a\nb", newText: "x\ny\nz" }] },
      output: "Successfully replaced 1 block(s) in src/app.ts.",
    });
    expect(fc?.diff).toBeUndefined();
    expect(fc?.addedLines).toBe(3);
    expect(fc?.removedLines).toBe(2);
    expect(fc?.changeType).toBe("modified");
  });

  it("counts only the lines an edit changed, not the block it quoted", () => {
    // The model anchors its edit by quoting a few untouched lines around it.
    // Those lines are in neither the old nor the new content for a reason to
    // do with matching, not with the change — counting them would report the
    // same edit as a bigger one here than the engine reports for it in a live
    // thread, which is what makes the two views disagree.
    const fc = detectFileChange({
      toolName: "edit",
      input: {
        path: "src/app.ts",
        edits: [{ oldText: "two\nthree\nfour", newText: "two\nTHREE\nfour" }],
      },
      output: "Successfully replaced 1 block(s) in src/app.ts.",
    });
    expect(fc?.diff).toBeUndefined();
    expect(fc?.addedLines).toBe(1);
    expect(fc?.removedLines).toBe(1);
  });

  it("counts a block whose lines all changed in full", () => {
    // Nothing is shared, so the whole replacement is the change — the reading
    // the engine's own diff gives it too.
    const fc = detectFileChange({
      toolName: "edit",
      input: { path: "src/app.ts", edits: [{ oldText: "a\nb", newText: "x\ny\nz" }] },
      output: "Successfully replaced 1 block(s) in src/app.ts.",
    });
    expect(fc?.addedLines).toBe(3);
    expect(fc?.removedLines).toBe(2);
  });

  it("returns undefined for non-file tools without mutation metadata", () => {
    expect(
      detectFileChange({ toolName: "read", input: { path: "a.txt" }, output: "contents" }),
    ).toBeUndefined();
  });

  it("honors the legacy flat change_type metadata on file_change items", () => {
    const fc = detectFileChange({
      toolName: "edit_file",
      input: { file_path: "src/app.ts" },
      output: "",
      metadata: { file_path: "src/app.ts", change_type: "deleted" },
    });
    expect(fc?.changeType).toBe("deleted");
  });

  it("carries the engine's tool-call id, which names the change's restore point", () => {
    // The engine snapshots the workspace as `tool:<call_id>` before a
    // file-modifying call; file-revert restores exactly that snapshot, so the
    // change record has to keep the id.
    const fc = detectFileChange({
      toolName: "write",
      input: { path: "src/app.ts" },
      metadata: { ...mutationMetadata(), tool_use_id: "call_abc123" },
    });
    expect(fc?.callId).toBe("call_abc123");
  });

  it("carries the call id on the legacy detection path too", () => {
    const fc = detectFileChange({
      toolName: "write_file",
      input: { path: "src/app.ts" },
      output: `Wrote 10 bytes to src/app.ts\n${UPDATED_DIFF}`,
      metadata: { tool_use_id: "call_legacy" },
    });
    expect(fc?.callId).toBe("call_legacy");
  });

  it("leaves the call id unset when the runtime published no identity", () => {
    const fc = detectFileChange({
      toolName: "write",
      input: { path: "src/app.ts" },
      metadata: mutationMetadata(),
    });
    expect(fc?.callId).toBeUndefined();
  });
});

describe("apply_patch input aliases", () => {
  it("reads the replace array like the deprecated changes alias", () => {
    const fromReplace = extractDiffForTool(
      "apply_patch",
      { replace: [{ path: "a.txt", content: "hi" }] },
      "applied",
    );
    const fromChanges = extractDiffForTool(
      "apply_patch",
      { changes: [{ path: "a.txt", content: "hi" }] },
      "applied",
    );
    expect(fromReplace).toBe(fromChanges);
    expect(fromReplace).toContain("a.txt");
  });
});

describe("parseDiffStats", () => {
  it("counts removed and added lines in a replacement diff", () => {
    const diff = [
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1,3 +1,3 @@",
      " alpha",
      "-beta",
      "+BETA",
      " gamma",
    ].join("\n");
    expect(parseDiffStats(diff)).toEqual({ added: 1, removed: 1 });
  });

  it("counts a pure deletion without any added lines", () => {
    const diff = [
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1,4 +1,3 @@",
      " a",
      "-b",
      " c",
      " d",
    ].join("\n");
    expect(parseDiffStats(diff)).toEqual({ added: 0, removed: 1 });
  });

  it("does not miscount code lines starting with -- or ++ as file headers", () => {
    const diff = [
      "--- a/x.ts",
      "+++ b/x.ts",
      "@@ -1,2 +1,2 @@",
      "---i",
      "++i",
    ].join("\n");
    expect(parseDiffStats(diff)).toEqual({ added: 1, removed: 1 });
  });

  it("counts a synthesized /dev/null creation diff as added only", () => {
    const diff = [
      "diff --git a/y.ts b/y.ts",
      "--- /dev/null",
      "+++ b/y.ts",
      "@@ -0,0 +1,1 @@",
      "+hello",
    ].join("\n");
    expect(parseDiffStats(diff)).toEqual({ added: 1, removed: 0 });
  });
});

describe("formatWriteInputAsDiff", () => {
  it("renders a creation-style diff with the full content", () => {
    const diff = formatWriteInputAsDiff("src/new.ts", "a\nb\nc\n");
    expect(diff).toBe(
      [
        "diff --git a/src/new.ts b/src/new.ts",
        "--- /dev/null",
        "+++ b/src/new.ts",
        "@@ -0,0 +1,3 @@",
        "+a",
        "+b",
        "+c",
        "",
      ].join("\n"),
    );
  });
});

describe("friendlyToolName", () => {
  it("reads an MCP call as server / tool, both halves spaced", () => {
    // The doubled underscores separate the parts; each part's own underscores
    // are word separators inside it. Replacing only the doubled ones left the
    // tool half reading `search_code` beside a spaced server name.
    expect(friendlyToolName("mcp__github__search_code")).toBe("github / search code");
    expect(friendlyToolName("mcp__chrome-devtools__new_page")).toBe(
      "chrome-devtools / new page",
    );
  });

  it("keeps a curated name for the tools it knows", () => {
    // A wrong friendly name would be worse than the raw one, so the map wins.
    expect(friendlyToolName("exec_shell")).toBe("Run command");
  });

  it("names the tools the engine actually registers", () => {
    // The engine's shell tool is `bash` and its file readers are `read`,
    // `grep_files` and `read_media`; the older `exec_shell*` / `read_file`
    // spellings survive only as aliases and in restored transcripts. Without
    // these rows a live turn's rows read "Bash" and "Read", which is the tool
    // name rather than what it did.
    expect(friendlyToolName("bash")).toBe("Run command");
    expect(friendlyToolName("read")).toBe("Read file");
    expect(friendlyToolName("edit_file")).toBe("Edit file");
    expect(friendlyToolName("grep_files")).toBe("Search files");
    expect(friendlyToolName("read_media")).toBe("Read image");
    expect(friendlyToolName("tool_search")).toBe("Search tools");
    expect(friendlyToolName("present")).toBe("Present files");
  });

  it("spaces and title-cases anything else", () => {
    expect(friendlyToolName("some_unknown_tool")).toBe("Some Unknown Tool");
  });
});

describe("toolTerminalState", () => {
  it("names the ending the engine recorded", () => {
    expect(toolTerminalState("interrupted")).toBe("interrupted");
    expect(toolTerminalState("canceled")).toBe("canceled");
    expect(toolTerminalState("failed")).toBe("failed");
  });

  it("leaves anything else to the caller's default", () => {
    // A completed (or absent) status is not an ending the row should name: an
    // invented "failed" here would relabel a call that simply succeeded.
    expect(toolTerminalState("completed")).toBeUndefined();
    expect(toolTerminalState(undefined)).toBeUndefined();
  });
});

describe("toolCardStatusFromItemStatus", () => {
  it("keeps a live call live instead of calling it a failure", () => {
    // The engine settles an item only when its turn ends, so these two mean
    // the call has not ended — nothing about it broke.
    expect(toolCardStatusFromItemStatus("in_progress")).toBe("running");
    expect(toolCardStatusFromItemStatus("queued")).toBe("pending");
  });

  it("maps the settled endings the way the engine names them", () => {
    expect(toolCardStatusFromItemStatus("completed")).toBe("complete");
    expect(toolCardStatusFromItemStatus("failed")).toBe("error");
    expect(toolCardStatusFromItemStatus("interrupted")).toBe("error");
    expect(toolCardStatusFromItemStatus("canceled")).toBe("error");
    // No recorded status is still an ending the caller cannot vouch for, and
    // it keeps the pre-fix behaviour rather than inventing a run.
    expect(toolCardStatusFromItemStatus(undefined)).toBe("error");
  });
});

describe("toolOutcomeFacts", () => {
  it("passes through the engine's own numbers", () => {
    expect(
      toolOutcomeFacts({ status: "TimedOut", exit_code: 124, duration_ms: 1500 }),
    ).toEqual({ shellStatus: "TimedOut", exitCode: 124, durationMs: 1500 });
  });

  it("invents nothing for a call the engine recorded no process facts for", () => {
    // A validation refusal or a blocked command has no exit code at all, and a
    // card that printed "exit 0" would claim the command ran and succeeded.
    expect(toolOutcomeFacts({ is_error: true })).toEqual({});
    expect(toolOutcomeFacts(null)).toEqual({});
  });

  it("drops a duration that is not a number", () => {
    expect(toolOutcomeFacts({ duration_ms: "fast" as unknown as number })).toEqual({});
  });
});

describe("toolDetailIsArguments", () => {
  const args = JSON.stringify({ command: "make test" });

  it("recognises the arguments a settled item kept in detail", () => {
    expect(toolDetailIsArguments(args, { tool_input: args })).toBe(true);
  });

  it("keeps a real result, even one that happens to be the arguments", () => {
    expect(toolDetailIsArguments(args, { actual_output: args })).toBe(false);
    expect(toolDetailIsArguments(args, null)).toBe(false);
    expect(toolDetailIsArguments("", { tool_input: args })).toBe(false);
  });
});

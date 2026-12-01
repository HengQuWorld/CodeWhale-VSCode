import { describe, expect, it } from "vitest";

import { engineStartupTimeoutError } from "./engine";

/**
 * A launch that runs out of budget has two different causes, and only one of
 * them is the user's to act on. "Engine failed to start within timeout" named
 * neither: it read the same whether the store was still warming (retry works)
 * or whether a listener had been announced but never answered (another process
 * holds the port). The engine's own last line, when it said anything, used to
 * be dropped on the floor entirely.
 */
describe("startup timeout reporting", () => {
  it("names a slow cold start when no listener was ever announced", () => {
    const error = engineStartupTimeoutError(60_000);
    expect(error.message).toContain("within 60s");
    expect(error.message).toContain("never announced a listener");
    expect(error.message).toContain("Open the conversation again");
  });

  it("names the port when a listener was announced but never answered", () => {
    const error = engineStartupTimeoutError(60_000, 50382);
    expect(error.message).toContain("announced port 50382");
    expect(error.message).toContain("health check");
    expect(error.message).not.toContain("never announced a listener");
  });

  it("carries the engine's own last line instead of hiding it", () => {
    const error = engineStartupTimeoutError(60_000, undefined, "warning: config profile deprecated");
    expect(error.message).toContain("warning: config profile deprecated");
  });

  it("rounds the wait it actually spent", () => {
    expect(engineStartupTimeoutError(10_500).message).toContain("within 11s");
  });
});

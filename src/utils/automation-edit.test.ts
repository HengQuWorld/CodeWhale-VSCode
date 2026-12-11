import { describe, expect, it } from "vitest";
import { automationPermissionPatch } from "./automation-edit";

describe("automationPermissionPatch", () => {
  it("sends nothing when the switch did not move", () => {
    // The panel resends the whole form on every save. A record that already
    // carries `allow_shell` has nothing to gain from having it restated, and a
    // stale snapshot must not rewrite a permission nobody touched.
    expect(automationPermissionPatch(true, { allow_shell: true })).toEqual({});
    expect(automationPermissionPatch(false, { allow_shell: false })).toEqual({});
  });

  it("treats an absent or null stored bit as off", () => {
    // Legacy records carry no permission bits at all; the engine's defaults
    // are all false, so a ticked box is a real change and an unticked one is
    // not.
    expect(automationPermissionPatch(false, {})).toEqual({});
    expect(automationPermissionPatch(false, { allow_shell: null })).toEqual({});
    expect(automationPermissionPatch(true, { allow_shell: null })).toEqual({
      allow_shell: true,
      auto_approve: true,
    });
  });

  it("turns both bits down together when the switch is unticked", () => {
    // Narrowing is what an edit is allowed to do; the create form sets the
    // pair together, so clearing one clears the other.
    expect(automationPermissionPatch(false, { allow_shell: true })).toEqual({
      allow_shell: false,
      auto_approve: false,
    });
  });

  it("turns both bits up together when the switch is ticked", () => {
    // The engine accepts this, exactly as it accepts the same pair on create.
    expect(automationPermissionPatch(true, { allow_shell: false })).toEqual({
      allow_shell: true,
      auto_approve: true,
    });
  });

  it("sends nothing without a snapshot to compare against", () => {
    // No snapshot means the panel cannot tell a change from a restatement;
    // guessing "off" would write a value the reader never chose.
    expect(automationPermissionPatch(true, undefined)).toEqual({});
    expect(automationPermissionPatch(false, undefined)).toEqual({});
  });
});

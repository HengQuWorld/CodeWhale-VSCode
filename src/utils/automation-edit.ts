/**
 * What an edit to a saved automation says about permissions.
 *
 * The panel's form is the record's editor, so it holds every editable field at
 * once. Sending all of them back is still the right shape for the text fields —
 * the form is the source of truth for those — but the permission switch is
 * different: it mirrors a bit the record already carries, and an edit that only
 * moved the time has no business restating it.
 *
 * So the host compares the switch against the snapshot it is editing and sends
 * a permission field only when the switch actually moved. That keeps the write
 * to what the reader changed, and it keeps a stale snapshot from rewriting a
 * permission nobody touched.
 */

/** The subset of a listed record this decision reads. */
export interface AutomationPermissionSnapshot {
  allow_shell?: unknown;
}

export interface AutomationPermissionPatch {
  allow_shell?: boolean;
  auto_approve?: boolean;
}

/**
 * The permission fields an edit should send, if any.
 *
 * - Unchanged switch: nothing. The record keeps the value it already has.
 * - Turned off: both bits go down together, mirroring the create form, where
 *   one switch sets `allow_shell` and `auto_approve` as a pair.
 * - Turned on: the same pair goes up. The engine accepts it, exactly as it
 *   accepts the same pair on the create form.
 * - No snapshot to compare against: nothing. Guessing "off" would write a value
 *   the reader never chose.
 */
export function automationPermissionPatch(
  allowShell: boolean,
  record: AutomationPermissionSnapshot | undefined
): AutomationPermissionPatch {
  if (!record) return {};
  const current = record.allow_shell === true;
  if (allowShell === current) return {};
  return allowShell
    ? { allow_shell: true, auto_approve: true }
    : { allow_shell: false, auto_approve: false };
}

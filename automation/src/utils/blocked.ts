/**
 * Owner rule 2026-12-14: a QA case is never skipped. When a case cannot run because an earlier case failed (shared state
 * missing), or the data / session / mailbox it needs is missing, it FAILS with the reason, so a red run points at the
 * root cause instead of hiding the dependants as "skipped". Drop-in replacement for `test.skip(condition, reason)`.
 */
export function failIf(condition: unknown, reason: string): void {
  if (condition) throw new Error(`Not run (counts as failed): ${reason.replace(/^Blocked: /, '')}`);
}

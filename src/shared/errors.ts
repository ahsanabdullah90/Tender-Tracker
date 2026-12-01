/**
 * Uniform reporting for errors a caller deliberately recovers from.
 *
 * Use it instead of an empty `catch {}` whenever the failure is unexpected but must not stop
 * the surrounding work (a startup migration step, a best-effort side effect, a telemetry
 * update). It writes one `console.warn` line, which the session logger captures into
 * `data/logs/`, so the failure stays visible without crashing the operation.
 *
 * Errors that are *expected* (for example `new URL()` on operator input) should instead use
 * `catch { /* reason *\/ }` with a short comment, so the linter's `no-empty` rule documents why.
 */
export function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function reportIgnoredError(context: string, err: unknown): void {
  console.warn(`[${context}] Recovered from error: ${describeError(err)}`);
}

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

/**
 * Typed view of a caught value. Node, undici, better-sqlite3 and Playwright errors carry
 * extra fields (`code`, `statusCode`, `cause`); this exposes them without `any`.
 */
export type ErrorLike = Error & {
  code?: string;
  errno?: number;
  status?: number;
  statusCode?: number;
  cause?: unknown;
};

/**
 * Narrows a `catch` binding to {@link ErrorLike}. Objects are returned as-is (identity is
 * preserved, so `throw err` re-throws the original); primitives are wrapped in an `Error`.
 */
export function asErrorLike(caught: unknown): ErrorLike {
  if (caught instanceof Error) return caught as ErrorLike;
  if (caught && typeof caught === 'object') {
    const obj = caught as Partial<ErrorLike>;
    if (typeof obj.message !== 'string') {
      Object.defineProperty(obj, 'message', { value: describeError(caught), configurable: true, writable: true });
    }
    return obj as ErrorLike;
  }
  return new Error(describeError(caught)) as ErrorLike;
}

/**
 * Read-only field view of an unknown thrown value. Unlike {@link asErrorLike} it never wraps or
 * mutates: a non-object yields `{}`. Use it in predicates that classify errors by code/status.
 */
export function errorFields(err: unknown): Partial<ErrorLike> {
  return err && typeof err === 'object' ? (err as Partial<ErrorLike>) : {};
}

/** An `Error` carrying the HTTP status of a failed upstream response. */
export function httpStatusError(message: string, statusCode: number): ErrorLike {
  return Object.assign(new Error(message), { statusCode });
}

export function reportIgnoredError(context: string, err: unknown): void {
  console.warn(`[${context}] Recovered from error: ${describeError(err)}`);
}

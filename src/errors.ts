/**
 * The one error type the library throws, so callers can branch on `code`
 * instead of matching message text.
 */

/** What kind of problem an error reports. */
export type ErrorCode =
  | "aborted"
  | "font"
  | "image"
  | "layout"
  | "render"
  | "runtime"
  | "theme";

/** Every error SaurioPDF throws on purpose. */
export class SaurioError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SaurioError";
    this.code = code;
  }
}

/** The message of anything that was thrown, `Error` or not. */
export function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

const CODES: ReadonlySet<string> = new Set<ErrorCode>([
  "aborted",
  "font",
  "image",
  "layout",
  "render",
  "runtime",
  "theme",
]);

/**
 * The code of anything that was thrown. The core tags its errors with a
 * `code`, so an image it rejects stays an image error on this side.
 */
export function codeOf(cause: unknown, fallback: ErrorCode): ErrorCode {
  const code = (cause as { readonly code?: unknown } | null)?.code;
  return typeof code === "string" && CODES.has(code) ? (code as ErrorCode) : fallback;
}

/**
 * Anything that was thrown, as the error the library promises its callers:
 * a `SaurioError` as it is, and anything else (a callback's `TypeError`,
 * say) wrapped in one that keeps it as `cause`.
 */
export function asSaurioError(cause: unknown, fallback: ErrorCode): SaurioError {
  if (cause instanceof SaurioError) return cause;
  return new SaurioError(codeOf(cause, fallback), messageOf(cause), { cause });
}

// ─── Checking numbers ────────────────────────────────────────────────────────

/**
 * Numbers arrive from callers untyped at runtime, and one `NaN` spreads
 * through every sum that touches it: heights stop comparing, and pagination
 * can't tell that it's done. So each number is checked where it enters.
 */
function invalid(code: ErrorCode, name: string, value: unknown, wanted: string): SaurioError {
  return new SaurioError(code, `Invalid ${name}: ${String(value)}. Expected ${wanted}.`);
}

/** `value`, which must be a finite number. */
export function finite(name: string, value: number, code: ErrorCode = "layout"): number {
  if (!Number.isFinite(value)) throw invalid(code, name, value, "a finite number");
  return value;
}

/** `value`, which must be a finite number, zero or more. */
export function nonNegative(name: string, value: number, code: ErrorCode = "layout"): number {
  if (!Number.isFinite(value) || value < 0) {
    throw invalid(code, name, value, "a number, zero or more");
  }
  return value;
}

/** `value`, which must be a finite number above zero. */
export function positive(name: string, value: number, code: ErrorCode = "layout"): number {
  if (!Number.isFinite(value) || value <= 0) throw invalid(code, name, value, "a number above zero");
  return value;
}

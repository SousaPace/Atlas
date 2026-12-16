/**
 * Business-rule violation. `message` is shown to the operator as-is, so it must be a clear,
 * actionable sentence in Spanish. Technical details go in `details` (logged, not shown).
 */
export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: DomainErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.details = details;
  }
}

export type DomainErrorCode =
  | "FORBIDDEN"
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "STALE_STATE"
  | "LOAD_ON_HOLD"
  | "LOAD_BLOCKED"
  | "LOAD_CLOSED"
  | "LOAD_TRASHED"
  | "INVALID_STATE"
  | "SEAL_MISSING"
  | "SEAL_DUPLICATE"
  | "SEAL_NOT_REQUIRED"
  | "LOAD_MISPLACED" // BR-55: reported "not here"; an admin must relocate it
  | "LOCATION_UNCONFIRMED" // BR-55: confirm where the load is before counting
  | "DUPLICATE_ACTION_CONFLICT";

export function isDomainError(e: unknown): e is DomainError {
  return e instanceof DomainError;
}

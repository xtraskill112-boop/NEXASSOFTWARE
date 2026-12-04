/** An error the API returns to the app as { error: { code, message, issues? } } with an HTTP status. */
export type ErrorCode =
  | "unauthenticated"
  | "permission-denied"
  | "failed-precondition"
  | "invalid-argument"
  | "not-found"
  | "resource-exhausted"
  | "unavailable"
  | "internal";

const STATUS: Record<ErrorCode, number> = {
  unauthenticated: 401,
  "permission-denied": 403,
  "failed-precondition": 412,
  "invalid-argument": 400,
  "not-found": 404,
  "resource-exhausted": 429,
  unavailable: 503,
  internal: 500,
};

export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: { issues?: { path: string; message: string }[] },
  ) {
    super(message);
    this.name = "ApiError";
  }
  get status(): number {
    return STATUS[this.code];
  }
}

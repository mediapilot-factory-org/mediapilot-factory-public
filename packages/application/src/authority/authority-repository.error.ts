export const authorityRepositoryErrorCodes = Object.freeze([
  "AUTHORITY_VERSION_CONFLICT",
  "AUTHORITY_VERSION_NOT_FOUND",
  "AUTHORITY_VERSION_RECONCILIATION_REQUIRED",
  "CURRENT_AUTHORITY_VERSION_CONFLICT",
] as const);

export type AuthorityRepositoryErrorCode =
  (typeof authorityRepositoryErrorCodes)[number];

export class AuthorityRepositoryError extends Error {
  public constructor(
    public readonly code: AuthorityRepositoryErrorCode,
    message: string,
    public readonly details?: Readonly<Record<string, unknown>>,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = "AuthorityRepositoryError";
  }
}

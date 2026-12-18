import {
  AuthorityRepositoryError,
} from "@mediapilot/application";
import {
  DomainError,
  requirePublishedStrategyVersionV1,
  requirePublishedTemplateVersionAuthorityV1,
  rehydrateStrategyVersionV1,
  rehydrateTemplateVersionAuthorityV1,
  type StrategyVersionV1,
  type TemplateVersionAuthorityV1,
} from "@mediapilot/domain";
import {
  Pool,
  type PoolClient,
  type QueryResultRow,
} from "pg";

export type PostgresAuthorityDatabase = Pool | PoolClient;

export interface AuthorityVersionRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly channel_profile_id: string;
  readonly version_number: number;
  readonly status: "DRAFT" | "PUBLISHED" | "RETIRED";
  readonly schema_version: string;
  readonly content_hash: string;
  readonly snapshot: unknown;
  readonly created_at: Date;
  readonly created_by: string;
  readonly published_at: Date | null;
  readonly published_by: string | null;
}

export interface LockedChannelProfileRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly version: number;
  readonly current_strategy_version_id: string | null;
  readonly current_template_version_id: string | null;
}

export const authorityVersionColumns = `
  id,
  workspace_id,
  channel_profile_id,
  version_number,
  status,
  schema_version,
  content_hash,
  snapshot,
  created_at,
  created_by,
  published_at,
  published_by
`;

const canonicalUuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const sha256Pattern = /^[0-9a-f]{64}$/u;

export function conflict(
  message: string,
  details?: Readonly<Record<string, unknown>>,
  cause?: unknown,
): never {
  throw new AuthorityRepositoryError(
    "AUTHORITY_VERSION_CONFLICT",
    message,
    details,
    cause,
  );
}

export function notFound(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  throw new AuthorityRepositoryError(
    "AUTHORITY_VERSION_NOT_FOUND",
    message,
    details,
  );
}

export function reconciliation(
  message: string,
  details?: Readonly<Record<string, unknown>>,
  cause?: unknown,
): never {
  throw new AuthorityRepositoryError(
    "AUTHORITY_VERSION_RECONCILIATION_REQUIRED",
    message,
    details,
    cause,
  );
}

export function currentVersionConflict(
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  throw new AuthorityRepositoryError(
    "CURRENT_AUTHORITY_VERSION_CONFLICT",
    message,
    details,
  );
}

export function isKnownAuthorityError(error: unknown): boolean {
  return error instanceof AuthorityRepositoryError || error instanceof DomainError;
}

export function isUniqueViolation(error: unknown): boolean {
  if (error === null || typeof error !== "object") {
    return false;
  }
  return (error as Readonly<{ code?: unknown }>).code === "23505";
}

export function translateUnexpected(
  error: unknown,
  message: string,
  details?: Readonly<Record<string, unknown>>,
): never {
  if (isKnownAuthorityError(error)) {
    throw error;
  }
  return reconciliation(message, details, error);
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original persistence failure.
  }
}

/**
 * Owns a transaction only when given a Pool. A supplied PoolClient must
 * already be inside a transaction; its caller retains ownership of BEGIN,
 * COMMIT, ROLLBACK, and release. This helper deliberately does none of those
 * operations for a PoolClient.
 */
export async function inAuthorityTransaction<T>(
  database: PostgresAuthorityDatabase,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (!(database instanceof Pool)) {
    return operation(database);
  }

  const client = await database.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await rollback(client);
    throw error;
  } finally {
    client.release();
  }
}

export async function lockChannelProfile(
  client: PoolClient,
  input: Readonly<{
    workspaceId: string;
    channelProfileId: string;
  }>,
): Promise<LockedChannelProfileRow> {
  const result = await client.query<LockedChannelProfileRow>(
    `
      SELECT
        id,
        workspace_id,
        version,
        current_strategy_version_id,
        current_template_version_id
      FROM channel_profiles
      WHERE workspace_id = $1
        AND id = $2
      FOR UPDATE
    `,
    [input.workspaceId, input.channelProfileId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return notFound(
      "The Channel Profile was not found in the requested Workspace.",
      input,
    );
  }
  return row;
}

export async function lockPublishedStrategyVersion(
  client: PoolClient,
  input: Readonly<{
    workspaceId: string;
    channelProfileId: string;
    strategyVersionId: string;
  }>,
): Promise<StrategyVersionV1> {
  const result = await client.query<AuthorityVersionRow>(
    `
      SELECT ${authorityVersionColumns}
      FROM strategy_versions
      WHERE workspace_id = $1
        AND channel_profile_id = $2
        AND id = $3
      FOR UPDATE
    `,
    [input.workspaceId, input.channelProfileId, input.strategyVersionId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return notFound(
      "The current StrategyVersion was not found in the Story scope.",
      input,
    );
  }
  return requirePublishedStrategyVersionV1(mapStrategyVersionRow(row));
}

export async function lockPublishedTemplateVersion(
  client: PoolClient,
  input: Readonly<{
    workspaceId: string;
    channelProfileId: string;
    templateVersionId: string;
  }>,
): Promise<TemplateVersionAuthorityV1> {
  const result = await client.query<AuthorityVersionRow>(
    `
      SELECT ${authorityVersionColumns}
      FROM template_versions
      WHERE workspace_id = $1
        AND channel_profile_id = $2
        AND id = $3
      FOR UPDATE
    `,
    [input.workspaceId, input.channelProfileId, input.templateVersionId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return notFound(
      "The current TemplateVersion authority was not found in the Story scope.",
      input,
    );
  }
  return requirePublishedTemplateVersionAuthorityV1(
    mapTemplateVersionRow(row),
  );
}

function timestamp(value: Date, field: string): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    return reconciliation(`Persisted ${field} is not a valid timestamp.`);
  }
  return value.toISOString();
}

function nullableTimestamp(
  value: Date | null,
  field: string,
): string | null {
  return value === null ? null : timestamp(value, field);
}

function assertCommonColumns(
  row: AuthorityVersionRow,
  version: Readonly<{
    schemaVersion: string;
    workspaceId: string;
    channelProfileId: string;
    versionNumber: number;
    status: "DRAFT" | "PUBLISHED" | "RETIRED";
    contentHash: string;
    createdAt: string;
    createdBy: string;
    publishedAt: string | null;
    publishedBy: string | null;
  }>,
  id: string,
  kind: string,
): void {
  if (
    row.id !== id ||
    row.workspace_id !== version.workspaceId ||
    row.channel_profile_id !== version.channelProfileId ||
    row.version_number !== version.versionNumber ||
    row.status !== version.status ||
    row.schema_version !== version.schemaVersion ||
    row.content_hash !== version.contentHash ||
    timestamp(row.created_at, `${kind} created_at`) !== version.createdAt ||
    row.created_by !== version.createdBy ||
    nullableTimestamp(row.published_at, `${kind} published_at`) !==
      version.publishedAt ||
    row.published_by !== version.publishedBy
  ) {
    return reconciliation(
      `Persisted ${kind} columns do not match its canonical snapshot.`,
      { authorityVersionId: row.id },
    );
  }
}

export function mapStrategyVersionRow(
  row: AuthorityVersionRow,
): StrategyVersionV1 {
  let version: StrategyVersionV1;
  try {
    version = rehydrateStrategyVersionV1(row.snapshot);
  } catch (error) {
    return reconciliation(
      "Persisted StrategyVersion failed Domain rehydration.",
      { strategyVersionId: row.id },
      error,
    );
  }
  assertCommonColumns(
    row,
    version,
    version.strategyVersionId,
    "StrategyVersion",
  );
  return version;
}

export function mapTemplateVersionRow(
  row: AuthorityVersionRow,
): TemplateVersionAuthorityV1 {
  let version: TemplateVersionAuthorityV1;
  try {
    version = rehydrateTemplateVersionAuthorityV1(row.snapshot);
  } catch (error) {
    return reconciliation(
      "Persisted TemplateVersion authority failed Domain rehydration.",
      { templateVersionId: row.id },
      error,
    );
  }
  assertCommonColumns(
    row,
    version,
    version.templateVersionId,
    "TemplateVersion authority",
  );
  return version;
}

export function sameCanonicalSnapshot(
  left: StrategyVersionV1 | TemplateVersionAuthorityV1,
  right: StrategyVersionV1 | TemplateVersionAuthorityV1,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function sameStrategyImmutableContent(
  left: StrategyVersionV1,
  right: StrategyVersionV1,
): boolean {
  return (
    left.schemaVersion === right.schemaVersion &&
    left.strategyVersionId === right.strategyVersionId &&
    left.workspaceId === right.workspaceId &&
    left.channelProfileId === right.channelProfileId &&
    left.versionNumber === right.versionNumber &&
    left.contentHash === right.contentHash &&
    left.createdAt === right.createdAt &&
    left.createdBy === right.createdBy &&
    JSON.stringify(left.content) === JSON.stringify(right.content)
  );
}

function templateImmutableContent(
  version: TemplateVersionAuthorityV1,
): string {
  const {
    status: _status,
    publishedAt: _publishedAt,
    publishedBy: _publishedBy,
    ...content
  } = version.content;
  return JSON.stringify(content);
}

export function sameTemplateImmutableContent(
  left: TemplateVersionAuthorityV1,
  right: TemplateVersionAuthorityV1,
): boolean {
  return (
    left.schemaVersion === right.schemaVersion &&
    left.templateVersionId === right.templateVersionId &&
    left.workspaceId === right.workspaceId &&
    left.channelProfileId === right.channelProfileId &&
    left.versionNumber === right.versionNumber &&
    left.contentHash === right.contentHash &&
    left.createdAt === right.createdAt &&
    left.createdBy === right.createdBy &&
    templateImmutableContent(left) === templateImmutableContent(right)
  );
}

export function assertCanonicalUuid(value: unknown, field: string): void {
  if (typeof value !== "string" || !canonicalUuidPattern.test(value)) {
    return notFound(`The requested ${field} was not found.`);
  }
}

export function assertAuthorityReference(
  reference: unknown,
  field: string,
  idField: "strategyVersionId" | "templateVersionId",
): void {
  if (
    reference === null ||
    typeof reference !== "object" ||
    Array.isArray(reference) ||
    Object.getPrototypeOf(reference) !== Object.prototype
  ) {
    return notFound(`The requested ${field} was not found.`);
  }
  const expectedKeys = [idField, "versionNumber", "contentHash"].sort();
  const ownKeys = Reflect.ownKeys(reference);
  if (
    ownKeys.some((key) => typeof key !== "string") ||
    ownKeys.length !== expectedKeys.length
  ) {
    return notFound(`The requested ${field} was not found.`);
  }
  const actualKeys = (ownKeys as string[]).sort();
  if (actualKeys.some((key, index) => key !== expectedKeys[index])) {
    return notFound(`The requested ${field} was not found.`);
  }
  for (const key of actualKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(reference, key);
    if (
      descriptor === undefined ||
      descriptor.enumerable !== true ||
      !("value" in descriptor)
    ) {
      return notFound(`The requested ${field} was not found.`);
    }
  }
  const candidate = reference as Readonly<Record<string, unknown>>;
  const authorityVersionId = candidate[idField];
  if (
    typeof authorityVersionId !== "string" ||
    !canonicalUuidPattern.test(authorityVersionId) ||
    !Number.isSafeInteger(candidate.versionNumber) ||
    (candidate.versionNumber as number) < 1 ||
    typeof candidate.contentHash !== "string" ||
    !sha256Pattern.test(candidate.contentHash)
  ) {
    return notFound(`The requested ${field} was not found.`);
  }
}

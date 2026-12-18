import { createHash, randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

const recoveryLockName = "mediapilot_factory_api_credential_recovery_v1";
const recoveryActorId = "mediapilot.api-credential-recovery.v1";
const recoveryAction = "API_CREDENTIAL_RECOVERED";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const databaseNamePattern = /^[A-Za-z0-9_.-]{1,128}$/u;
const bearerPattern = /^[A-Za-z0-9_-]{43,128}$/u;

export type ApiCredentialRecoveryErrorCode =
  | "CREDENTIAL_RECOVERY_DATABASE_MISMATCH"
  | "CREDENTIAL_RECOVERY_DIVERGENCE"
  | "CREDENTIAL_RECOVERY_INPUT_INVALID"
  | "CREDENTIAL_RECOVERY_OWNER_REQUIRED"
  | "CREDENTIAL_RECOVERY_TARGET_NOT_FOUND";

export class ApiCredentialRecoveryError extends Error {
  public constructor(
    public readonly code: ApiCredentialRecoveryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ApiCredentialRecoveryError";
  }
}

export interface ApiCredentialRecoveryInput {
  readonly expectedDatabaseName: string;
  readonly occurredAt: string;
  readonly workspaceId: string;
  readonly ownerUserId: string;
  readonly currentCredentialId: string;
  readonly replacementCredential: Readonly<{
    id: string;
    label: string;
    expiresAt: string | null;
    rawBearerToken: string;
  }>;
  readonly reason: string;
  readonly correlationId: string;
}

export interface ApiCredentialRecoveryResult {
  readonly status: "RECOVERED" | "ALREADY_RECOVERED";
  readonly workspaceId: string;
  readonly ownerUserId: string;
  readonly previousCredentialId: string;
  readonly replacementCredentialId: string;
  readonly correlationId: string;
}

interface AuthorityRow extends QueryResultRow {
  workspace_status: string;
  user_status: string;
  role: string;
  credential_status: string;
}

interface CredentialRow extends QueryResultRow {
  id: string;
  user_id: string;
  token_hash: string;
  label: string;
  status: string;
  expires_at: Date | null;
}

function invalid(message: string): never {
  throw new ApiCredentialRecoveryError("CREDENTIAL_RECOVERY_INPUT_INVALID", message);
}

function requireUuid(value: string, name: string): string {
  const canonical = value.toLowerCase();
  if (value !== canonical || !uuidPattern.test(canonical)) invalid(`${name} must be a canonical UUID.`);
  return canonical;
}

function requireText(value: string, name: string, maximum: number): string {
  if (
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > maximum ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    invalid(`${name} must be canonical bounded text.`);
  }
  return value;
}

function requireInstant(value: string, name: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) {
    invalid(`${name} must be canonical UTC ISO 8601.`);
  }
  return value;
}

function validate(input: ApiCredentialRecoveryInput): ApiCredentialRecoveryInput {
  if (!databaseNamePattern.test(input.expectedDatabaseName)) invalid("expectedDatabaseName is invalid.");
  requireUuid(input.workspaceId, "workspaceId");
  requireUuid(input.ownerUserId, "ownerUserId");
  requireUuid(input.currentCredentialId, "currentCredentialId");
  requireUuid(input.replacementCredential.id, "replacementCredential.id");
  requireUuid(input.correlationId, "correlationId");
  if (input.currentCredentialId === input.replacementCredential.id) {
    invalid("Replacement credential identity must differ from current credential identity.");
  }
  requireText(input.replacementCredential.label, "replacementCredential.label", 128);
  requireText(input.reason, "reason", 1024);
  requireInstant(input.occurredAt, "occurredAt");
  if (input.replacementCredential.expiresAt !== null) {
    requireInstant(input.replacementCredential.expiresAt, "replacementCredential.expiresAt");
    if (Date.parse(input.replacementCredential.expiresAt) <= Date.parse(input.occurredAt)) {
      invalid("replacementCredential.expiresAt must follow occurredAt.");
    }
  }
  const token = input.replacementCredential.rawBearerToken;
  if (!bearerPattern.test(token) || Buffer.byteLength(token, "utf8") < 43 || new Set(token).size < 10) {
    invalid("Replacement Bearer material must be a high-entropy canonical base64url secret of at least 256 bits.");
  }
  return input;
}

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function result(input: ApiCredentialRecoveryInput, status: ApiCredentialRecoveryResult["status"]): ApiCredentialRecoveryResult {
  return Object.freeze({
    status,
    workspaceId: input.workspaceId,
    ownerUserId: input.ownerUserId,
    previousCredentialId: input.currentCredentialId,
    replacementCredentialId: input.replacementCredential.id,
    correlationId: input.correlationId,
  });
}

async function assertDatabase(client: PoolClient, expected: string): Promise<void> {
  const current = await client.query<{ name: string }>("SELECT current_database() AS name");
  if (current.rows[0]?.name !== expected) {
    throw new ApiCredentialRecoveryError(
      "CREDENTIAL_RECOVERY_DATABASE_MISMATCH",
      "Connected database does not match the explicit credential recovery target.",
    );
  }
}

async function readAuthority(client: PoolClient, input: ApiCredentialRecoveryInput): Promise<AuthorityRow> {
  const authority = await client.query<AuthorityRow>(
    `
      SELECT workspace.status AS workspace_status, actor.status AS user_status,
             membership.role, credential.status AS credential_status
      FROM workspaces AS workspace
      JOIN workspace_memberships AS membership
        ON membership.workspace_id = workspace.id AND membership.user_id = $2
      JOIN users AS actor ON actor.id = membership.user_id
      JOIN api_credentials AS credential
        ON credential.id = $3 AND credential.user_id = actor.id
      WHERE workspace.id = $1
      FOR UPDATE OF workspace, membership, actor, credential
    `,
    [input.workspaceId, input.ownerUserId, input.currentCredentialId],
  );
  if (authority.rowCount !== 1 || authority.rows[0] === undefined) {
    throw new ApiCredentialRecoveryError(
      "CREDENTIAL_RECOVERY_TARGET_NOT_FOUND",
      "Credential recovery target authority was not found.",
    );
  }
  const row = authority.rows[0];
  if (row.workspace_status !== "ACTIVE" || row.user_status !== "ACTIVE" || row.role !== "OWNER") {
    throw new ApiCredentialRecoveryError(
      "CREDENTIAL_RECOVERY_OWNER_REQUIRED",
      "Credential recovery requires an ACTIVE workspace, ACTIVE user and OWNER membership.",
    );
  }
  return row;
}

async function exactReplay(
  client: PoolClient,
  input: ApiCredentialRecoveryInput,
  previousStatus: string,
  tokenHash: string,
): Promise<boolean> {
  const replacement = await client.query<CredentialRow>(
    `SELECT id::text, user_id::text, token_hash, label, status, expires_at
       FROM api_credentials WHERE id = $1`,
    [input.replacementCredential.id],
  );
  if (replacement.rowCount === 0) return false;
  if (replacement.rowCount !== 1 || replacement.rows[0] === undefined) {
    throw new ApiCredentialRecoveryError("CREDENTIAL_RECOVERY_DIVERGENCE", "Replacement credential identity is ambiguous.");
  }
  const row = replacement.rows[0];
  const exact =
    row.user_id === input.ownerUserId &&
    row.token_hash === tokenHash &&
    row.label === input.replacementCredential.label &&
    row.status === "ACTIVE" &&
    iso(row.expires_at) === input.replacementCredential.expiresAt &&
    previousStatus === "REVOKED";
  if (!exact) {
    throw new ApiCredentialRecoveryError(
      "CREDENTIAL_RECOVERY_DIVERGENCE",
      "Replacement credential exists but does not match the requested immutable recovery state.",
    );
  }
  const audit = await client.query<{ id: string }>(
    `SELECT id::text FROM audit_logs
      WHERE workspace_id = $1 AND action = $2 AND resource_type = 'API_CREDENTIAL'
        AND resource_id = $3 AND correlation_id = $4`,
    [input.workspaceId, recoveryAction, input.replacementCredential.id, input.correlationId],
  );
  if (audit.rowCount !== 1) {
    throw new ApiCredentialRecoveryError(
      "CREDENTIAL_RECOVERY_DIVERGENCE",
      "Replacement credential exists without the exact immutable recovery audit evidence.",
    );
  }
  return true;
}

async function performRecovery(
  client: PoolClient,
  input: ApiCredentialRecoveryInput,
  previousStatus: string,
  tokenHash: string,
): Promise<void> {
  const collision = await client.query<{ id: string }>(
    "SELECT id::text FROM api_credentials WHERE token_hash = $1",
    [tokenHash],
  );
  if (collision.rowCount !== 0) {
    throw new ApiCredentialRecoveryError(
      "CREDENTIAL_RECOVERY_DIVERGENCE",
      "Replacement Bearer is already bound to another credential identity.",
    );
  }

  await client.query(
    "UPDATE api_credentials SET status = 'REVOKED' WHERE id = $1 AND status <> 'REVOKED'",
    [input.currentCredentialId],
  );
  await client.query(
    `INSERT INTO api_credentials
       (id, user_id, token_hash, label, status, expires_at, created_at, last_used_at)
     VALUES ($1, $2, $3, $4, 'ACTIVE', $5, $6, NULL)`,
    [
      input.replacementCredential.id,
      input.ownerUserId,
      tokenHash,
      input.replacementCredential.label,
      input.replacementCredential.expiresAt,
      input.occurredAt,
    ],
  );

  const beforeSummary = {
    schemaVersion: "api-credential-recovery.v1",
    credentialId: input.currentCredentialId,
    status: previousStatus,
  };
  const afterSummary = {
    schemaVersion: "api-credential-recovery.v1",
    previousCredentialId: input.currentCredentialId,
    previousCredentialStatus: "REVOKED",
    replacementCredentialId: input.replacementCredential.id,
    replacementCredentialLabel: input.replacementCredential.label,
    replacementCredentialExpiresAt: input.replacementCredential.expiresAt,
    reason: input.reason,
  };
  await client.query(
    `INSERT INTO audit_logs
       (id, workspace_id, actor_type, actor_id, action, resource_type, resource_id,
        correlation_id, before_summary, after_summary, ip_hash, created_at)
     VALUES ($1, $2, 'SYSTEM', $3, $4, 'API_CREDENTIAL', $5,
             $6, $7::jsonb, $8::jsonb, NULL, $9)`,
    [
      randomUUID(),
      input.workspaceId,
      recoveryActorId,
      recoveryAction,
      input.replacementCredential.id,
      input.correlationId,
      JSON.stringify(beforeSummary),
      JSON.stringify(afterSummary),
      input.occurredAt,
    ],
  );
}

export async function recoverApiCredential(
  pool: Pool,
  rawInput: ApiCredentialRecoveryInput,
): Promise<ApiCredentialRecoveryResult> {
  const input = validate(rawInput);
  const tokenHash = createHash("sha256").update(input.replacementCredential.rawBearerToken, "utf8").digest("hex");
  const maximumAttempts = 3;
  for (let attempt = 1; ; attempt += 1) {
    const client = await pool.connect();
    let rollbackFailed = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [recoveryLockName]);
      await assertDatabase(client, input.expectedDatabaseName);
      const authority = await readAuthority(client, input);

      if (await exactReplay(client, input, authority.credential_status, tokenHash)) {
        await client.query("COMMIT");
        return result(input, "ALREADY_RECOVERED");
      }
      if (authority.credential_status !== "ACTIVE") {
        throw new ApiCredentialRecoveryError(
          "CREDENTIAL_RECOVERY_DIVERGENCE",
          "Current credential is not ACTIVE and the request is not an exact recovery replay.",
        );
      }

      await performRecovery(client, input, authority.credential_status, tokenHash);
      await client.query("COMMIT");
      return result(input, "RECOVERED");
    } catch (cause) {
      try {
        await client.query("ROLLBACK");
      } catch {
        rollbackFailed = true;
      }
      // A new snapshot is safe only after a known serialization failure and rollback.
      // Transport failures, including an uncertain COMMIT, must never be replayed here.
      const serializationFailure = cause instanceof Error && "code" in cause && cause.code === "40001";
      if (!serializationFailure || rollbackFailed || attempt >= maximumAttempts) throw cause;
    } finally {
      client.release(rollbackFailed);
    }
  }
}

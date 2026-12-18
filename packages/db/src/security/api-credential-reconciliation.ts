import { createHash, randomUUID } from "node:crypto";

import type { Pool, QueryResultRow } from "pg";

import {
  readExistingApiCredentialSecret,
  ensureApiCredentialSecret,
  type ApiCredentialSecretMaterial,
} from "./api-credential-secret-file.js";
import {
  ApiCredentialRecoveryError,
  recoverApiCredential,
  type ApiCredentialRecoveryInput,
  type ApiCredentialRecoveryResult,
} from "./api-credential-recovery.js";

export type ReconciliationAuthority = Readonly<{
  credentialId: string;
  userId: string;
  workspaceId: string;
  tokenHash: string;
  status: "ACTIVE";
  expiresAt: Date | null;
}>;

export type ApiCredentialReconciliationErrorCode =
  | "CREDENTIAL_RECONCILIATION_AUTHORITY_NOT_FOUND"
  | "CREDENTIAL_RECONCILIATION_AUTHORITY_AMBIGUOUS"
  | "CREDENTIAL_RECONCILIATION_OWNER_INVALID"
  | "CREDENTIAL_RECONCILIATION_DATABASE_MISMATCH"
  | "CREDENTIAL_RECONCILIATION_SECRET_UNSAFE"
  | "CREDENTIAL_RECONCILIATION_RECOVERY_REJECTED";

export class ApiCredentialReconciliationError extends Error {
  public constructor(public readonly code: ApiCredentialReconciliationErrorCode, message: string) {
    super(message);
    this.name = "ApiCredentialReconciliationError";
  }
}

export type ReconciliationAuthorityInput = Readonly<{
  expectedDatabaseName: string;
  workspaceId: string;
  ownerUserId: string;
}>;

export type ApiCredentialReconciliationOutcome =
  | "CREDENTIAL_OK"
  | "CREDENTIAL_RECOVERED"
  | "CREDENTIAL_BOOTSTRAPPED_FROM_MISSING_SECRET";

export type ApiCredentialReconciliationResult = Readonly<{
  outcome: ApiCredentialReconciliationOutcome;
  credentialId: string;
  previousCredentialId: string | null;
  workspaceId: string;
  ownerUserId: string;
  correlationId: string | null;
}>;

export type ReconcileApiCredentialInput = ReconciliationAuthorityInput & Readonly<{
  canonicalSecretPath: string;
  replacementLabel: string;
  reason: string;
  occurredAt: Date;
}>;

export type ApiCredentialReconciliationTestDependencies = Readonly<{
  readExisting: (path: string) => Promise<ApiCredentialSecretMaterial | null>;
  ensure: (path: string) => Promise<ApiCredentialSecretMaterial>;
  recover: (pool: Pool, input: ApiCredentialRecoveryInput) => Promise<ApiCredentialRecoveryResult>;
}>;

export type ApiCredentialReconciliationTestHarness = Readonly<{
  reconcile: (
    pool: Pool,
    input: ReconcileApiCredentialInput,
  ) => Promise<ApiCredentialReconciliationResult>;
}>;

interface AuthorityRow extends QueryResultRow {
  credential_id: string;
  user_id: string;
  workspace_id: string;
  token_hash: string;
  status: "ACTIVE";
  expires_at: Date | null;
}

export async function discoverReconciliationAuthority(
  pool: Pick<Pool, "query">,
  input: ReconciliationAuthorityInput,
): Promise<ReconciliationAuthority> {
  const database = await pool.query<{ name: string }>("SELECT current_database() AS name");
  if (database.rows[0]?.name !== input.expectedDatabaseName) {
    throw new ApiCredentialReconciliationError(
      "CREDENTIAL_RECONCILIATION_DATABASE_MISMATCH",
      "Connected database does not match the explicit credential reconciliation target.",
    );
  }

  const owner = await pool.query(
    `SELECT 1
       FROM workspaces AS workspace
       JOIN users AS actor ON actor.id = $2
       JOIN workspace_memberships AS membership
         ON membership.workspace_id = workspace.id AND membership.user_id = actor.id
      WHERE workspace.id = $1
        AND workspace.status = 'ACTIVE'
        AND actor.status = 'ACTIVE'
        AND membership.role = 'OWNER'`,
    [input.workspaceId, input.ownerUserId],
  );
  if (owner.rowCount !== 1) {
    throw new ApiCredentialReconciliationError(
      "CREDENTIAL_RECONCILIATION_OWNER_INVALID",
      "Credential reconciliation requires an ACTIVE workspace, ACTIVE user and OWNER membership.",
    );
  }

  const credentials = await pool.query<AuthorityRow>(
    `SELECT id::text AS credential_id, user_id::text, $1::text AS workspace_id,
            token_hash, status, expires_at
       FROM api_credentials
      WHERE user_id = $2
        AND status = 'ACTIVE'
        AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`,
    [input.workspaceId, input.ownerUserId],
  );
  if (credentials.rowCount === 0) {
    throw new ApiCredentialReconciliationError(
      "CREDENTIAL_RECONCILIATION_AUTHORITY_NOT_FOUND",
      "No usable ACTIVE credential authority was found.",
    );
  }
  if (credentials.rowCount !== 1 || credentials.rows[0] === undefined) {
    throw new ApiCredentialReconciliationError(
      "CREDENTIAL_RECONCILIATION_AUTHORITY_AMBIGUOUS",
      "Multiple usable ACTIVE credential authorities were found.",
    );
  }
  const row = credentials.rows[0];
  return Object.freeze({
    credentialId: row.credential_id,
    userId: row.user_id,
    workspaceId: row.workspace_id,
    tokenHash: row.token_hash,
    status: "ACTIVE" as const,
    expiresAt: row.expires_at,
  });
}

function reconcileError(
  code: Extract<
    ApiCredentialReconciliationErrorCode,
    "CREDENTIAL_RECONCILIATION_SECRET_UNSAFE" | "CREDENTIAL_RECONCILIATION_RECOVERY_REJECTED"
  >,
  message: string,
): ApiCredentialReconciliationError {
  return new ApiCredentialReconciliationError(code, message);
}

function tokenHash(rawBearerToken: string): string {
  return createHash("sha256").update(rawBearerToken, "utf8").digest("hex");
}

function ok(authority: ReconciliationAuthority): ApiCredentialReconciliationResult {
  return Object.freeze({
    outcome: "CREDENTIAL_OK" as const,
    credentialId: authority.credentialId,
    previousCredentialId: null,
    workspaceId: authority.workspaceId,
    ownerUserId: authority.userId,
    correlationId: null,
  });
}

function recovered(
  authority: ReconciliationAuthority,
  credentialId: string,
  correlationId: string,
  generated: boolean,
): ApiCredentialReconciliationResult {
  return Object.freeze({
    outcome: generated
      ? "CREDENTIAL_BOOTSTRAPPED_FROM_MISSING_SECRET"
      : "CREDENTIAL_RECOVERED",
    credentialId,
    previousCredentialId: authority.credentialId,
    workspaceId: authority.workspaceId,
    ownerUserId: authority.userId,
    correlationId,
  });
}

const productionDependencies: ApiCredentialReconciliationTestDependencies = Object.freeze({
  readExisting: readExistingApiCredentialSecret,
  ensure: ensureApiCredentialSecret,
  recover: recoverApiCredential,
});

async function readExistingSecret(
  path: string,
  dependencies: ApiCredentialReconciliationTestDependencies,
): Promise<ApiCredentialSecretMaterial | null> {
  try {
    return await dependencies.readExisting(path);
  } catch {
    throw reconcileError(
      "CREDENTIAL_RECONCILIATION_SECRET_UNSAFE",
      "Canonical API credential secret file is unsafe or unreadable.",
    );
  }
}

async function ensureSecret(
  path: string,
  dependencies: ApiCredentialReconciliationTestDependencies,
): Promise<ApiCredentialSecretMaterial> {
  try {
    return await dependencies.ensure(path);
  } catch {
    throw reconcileError(
      "CREDENTIAL_RECONCILIATION_SECRET_UNSAFE",
      "Canonical API credential secret file cannot be created safely.",
    );
  }
}

async function resolveConcurrentRecovery(
  pool: Pool,
  input: ReconcileApiCredentialInput,
  dependencies: ApiCredentialReconciliationTestDependencies,
): Promise<ApiCredentialReconciliationResult> {
  const authority = await discoverReconciliationAuthority(pool, input);
  const secret = await readExistingSecret(input.canonicalSecretPath, dependencies);
  if (secret !== null && tokenHash(secret.rawBearerToken) === authority.tokenHash) {
    return ok(authority);
  }
  throw reconcileError(
    "CREDENTIAL_RECONCILIATION_RECOVERY_REJECTED",
    "Credential recovery diverged from the reconciled authority.",
  );
}

async function reconcile(
  pool: Pool,
  input: ReconcileApiCredentialInput,
  dependencies: ApiCredentialReconciliationTestDependencies,
): Promise<ApiCredentialReconciliationResult> {
  const authority = await discoverReconciliationAuthority(pool, input);
  const existing = await readExistingSecret(input.canonicalSecretPath, dependencies);
  if (existing !== null && tokenHash(existing.rawBearerToken) === authority.tokenHash) {
    return ok(authority);
  }

  const secret = existing ?? (await ensureSecret(input.canonicalSecretPath, dependencies));
  const correlationId = randomUUID();
  try {
    const recovery = await dependencies.recover(pool, {
      expectedDatabaseName: input.expectedDatabaseName,
      occurredAt: input.occurredAt.toISOString(),
      workspaceId: input.workspaceId,
      ownerUserId: input.ownerUserId,
      currentCredentialId: authority.credentialId,
      replacementCredential: {
        id: randomUUID(),
        label: input.replacementLabel,
        rawBearerToken: secret.rawBearerToken,
        expiresAt: null,
      },
      reason: input.reason,
      correlationId,
    });
    if (recovery.status !== "RECOVERED" && recovery.status !== "ALREADY_RECOVERED") {
      throw reconcileError(
        "CREDENTIAL_RECONCILIATION_RECOVERY_REJECTED",
        "Credential recovery returned an unexpected reconciliation result.",
      );
    }
    return recovered(authority, recovery.replacementCredentialId, correlationId, secret.generated);
  } catch (cause) {
    if (
      cause instanceof ApiCredentialRecoveryError &&
      cause.code === "CREDENTIAL_RECOVERY_DIVERGENCE"
    ) {
      return resolveConcurrentRecovery(pool, input, dependencies);
    }
    if (cause instanceof ApiCredentialRecoveryError) {
      throw reconcileError(
        "CREDENTIAL_RECONCILIATION_RECOVERY_REJECTED",
        "Credential recovery rejected the reconciliation request.",
      );
    }
    throw cause;
  }
}

export async function reconcileApiCredential(
  pool: Pool,
  input: ReconcileApiCredentialInput,
): Promise<ApiCredentialReconciliationResult> {
  return reconcile(pool, input, productionDependencies);
}

export function createApiCredentialReconciliationTestHarness(
  dependencies: ApiCredentialReconciliationTestDependencies,
): ApiCredentialReconciliationTestHarness {
  return Object.freeze({
    reconcile: (pool, input) => reconcile(pool, input, dependencies),
  });
}

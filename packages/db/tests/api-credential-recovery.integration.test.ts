import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { Client, type Pool } from "pg";

import {
  PostgresApiActorRepository,
  bootstrapInitialProductionAuthority,
  createDatabasePool,
  type InitialProductionAuthorityBootstrapInput,
} from "../src/index.js";
import {
  ApiCredentialRecoveryError,
  recoverApiCredential,
  type ApiCredentialRecoveryInput,
} from "../src/security/api-credential-recovery.js";
import { runMigrations } from "../src/migrations/migration-runner.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1") {
  throw new Error("API credential recovery integration requires the disposable test database.");
}
const connectionString = databaseUrl;
const sourceDatabaseName = new URL(connectionString).pathname.slice(1);
if (!sourceDatabaseName.endsWith("_test")) {
  throw new Error("API credential recovery integration requires a database name ending in _test.");
}

const dedicatedDatabase = "mediapilot_api_credential_recovery_test";
const workspaceId = "86000000-0000-4000-8000-000000000001";
const ownerUserId = "86000000-0000-4000-8000-000000000002";
const currentCredentialId = "86000000-0000-4000-8000-000000000006";
const replacementCredentialId = "86000000-0000-4000-8000-000000000007";
const correlationId = "86000000-0000-4000-8000-000000000008";
const originalToken = createHash("sha256").update("api-credential-recovery-original-test-bearer").digest("base64url");
const replacementToken = createHash("sha256").update("api-credential-recovery-replacement-test-bearer").digest("base64url");

function databaseUrlFor(name: string): string {
  if (!/^[a-z0-9_]+$/u.test(name)) throw new Error(`Unsafe database name: ${name}`);
  const value = new URL(connectionString);
  value.pathname = `/${name}`;
  return value.toString();
}

async function withAdminClient<T>(operation: (client: Client) => Promise<T>): Promise<T> {
  const url = new URL(connectionString);
  url.pathname = "/postgres";
  const client = new Client({ connectionString: url.toString() });
  try {
    await client.connect();
    return await operation(client);
  } finally {
    await client.end();
  }
}

async function resetDatabase(): Promise<void> {
  await withAdminClient(async (client) => {
    await client.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
      [dedicatedDatabase],
    );
    await client.query(`DROP DATABASE IF EXISTS "${dedicatedDatabase}"`);
    await client.query(`CREATE DATABASE "${dedicatedDatabase}"`);
  });
}

function bootstrapInput(): InitialProductionAuthorityBootstrapInput {
  return {
    expectedDatabaseName: dedicatedDatabase,
    occurredAt: "2026-01-15T08:00:00.000Z",
    workspace: { id: workspaceId, name: "Credential Recovery Workspace", slug: "credential-recovery-workspace", defaultTimezone: "Europe/Paris" },
    user: { id: ownerUserId, email: "credential-owner@example.test", displayName: "Credential Owner" },
    channel: {
      id: "86000000-0000-4000-8000-000000000003",
      name: "Credential Recovery Channel",
      slug: "credential-recovery-channel",
      niche: "Verified explainers",
      language: "fr-FR",
      country: "FR",
      timezone: "Europe/Paris",
      automationLevel: 0,
    },
    strategy: {
      id: "86000000-0000-4000-8000-000000000004",
      versionNumber: 1,
      content: {
        editorialLanguage: "fr-FR",
        targetAudience: "Adultes recherchant une information vérifiée.",
        editorialPromise: "Expliquer clairement sans spéculation.",
        contentPillars: ["Faits vérifiés", "Contexte utile"],
        editorialStyle: "Clair, sobre et précis.",
        editorialConstraints: ["Distinguer les faits des hypothèses."],
      },
    },
    template: {
      id: "86000000-0000-4000-8000-000000000005",
      versionNumber: 1,
      content: {
        templateVersion: "1.0.0",
        canvas: { width: 1920, height: 1080, aspectRatio: "16:9" },
        duration: { formatClass: "STANDARD", minimumDesiredMs: 510_000, targetMs: 555_000, maximumDesiredMs: 600_000, audioMasterAuthoritative: true },
        maximumConcurrentAssets: 8,
        zones: [
          { name: "INTRO", layoutId: "layout-intro", typographyId: "type-intro", minimumDurationMs: 5_000, maximumDurationMs: 30_000 },
          { name: "BODY", layoutId: "layout-body", typographyId: "type-body", minimumDurationMs: 500_000, maximumDurationMs: 570_000 },
          { name: "OUTRO", layoutId: "layout-outro", typographyId: "type-outro", minimumDurationMs: 5_000, maximumDurationMs: 30_000 },
        ],
      },
    },
    credential: { id: currentCredentialId, label: "S10BIS-019 acceptance operator", expiresAt: null, rawBearerToken: originalToken },
  };
}

function recoveryInput(): ApiCredentialRecoveryInput {
  return {
    expectedDatabaseName: dedicatedDatabase,
    occurredAt: "2026-01-15T08:05:00.000Z",
    workspaceId,
    ownerUserId,
    currentCredentialId,
    replacementCredential: {
      id: replacementCredentialId,
      label: "S10BIS-019 acceptance operator v2",
      expiresAt: null,
      rawBearerToken: replacementToken,
    },
    reason: "Recover lost operator credential through supported authority path",
    correlationId,
  };
}

function isRecoveryError(cause: unknown, code: string): boolean {
  return cause instanceof ApiCredentialRecoveryError && cause.code === code;
}

async function withRecoveryPool(operation: (pool: Pool) => Promise<void>): Promise<void> {
  let pool: Pool | undefined;
  try {
    await resetDatabase();
    const url = databaseUrlFor(dedicatedDatabase);
    await runMigrations({ connectionString: url, direction: "up" });
    pool = createDatabasePool({ connectionString: url, maxConnections: 4 });
    await bootstrapInitialProductionAuthority(pool, bootstrapInput());
    await operation(pool);
  } finally {
    if (pool) await pool.end();
    await withAdminClient(async (client) => {
      await client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [dedicatedDatabase]);
      await client.query(`DROP DATABASE IF EXISTS "${dedicatedDatabase}"`);
    });
  }
}

async function failRecoveryAudits(pool: Pool, failures: number, sqlState: "40001" | "P0001" = "40001"): Promise<void> {
  assert.ok(Number.isSafeInteger(failures) && failures >= 0);
  await pool.query(`
    CREATE SEQUENCE recovery_serialization_attempts;
    CREATE FUNCTION fail_recovery_audit_for_retry_test() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      -- nextval survives rollback, unlike every credential/audit write in this transaction.
      IF nextval('recovery_serialization_attempts') <= ${failures} THEN
        RAISE EXCEPTION USING ERRCODE = '${sqlState}', MESSAGE = 'synthetic recovery audit failure';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER fail_recovery_audit_for_retry_test BEFORE INSERT ON audit_logs
      FOR EACH ROW WHEN (NEW.action = 'API_CREDENTIAL_RECOVERED')
      EXECUTE FUNCTION fail_recovery_audit_for_retry_test();
  `);
}

async function recoveryState(pool: Pool) {
  const credentials = await pool.query<{ id: string; status: string }>(
    "SELECT id::text, status FROM api_credentials WHERE user_id = $1 ORDER BY id", [ownerUserId],
  );
  const audits = await pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM audit_logs WHERE action = 'API_CREDENTIAL_RECOVERED'",
  );
  const attempts = await pool.query<{ last_value: string }>("SELECT last_value::text FROM recovery_serialization_attempts");
  return { credentials: credentials.rows, audits: Number(audits.rows[0]?.count), attempts: Number(attempts.rows[0]?.last_value) };
}

test("credential recovery retries a whole serialized transaction at most three times with one durable audit", async () => {
  await withRecoveryPool(async (pool) => {
    await failRecoveryAudits(pool, 2);
    const recovered = await recoverApiCredential(pool, recoveryInput());
    assert.equal(recovered.status, "RECOVERED");
    assert.equal(recovered.correlationId, correlationId);
    assert.deepEqual(await recoveryState(pool), {
      credentials: [{ id: currentCredentialId, status: "REVOKED" }, { id: replacementCredentialId, status: "ACTIVE" }],
      audits: 1,
      attempts: 3,
    });
    assert.equal((await recoverApiCredential(pool, recoveryInput())).status, "ALREADY_RECOVERED");
    assert.equal((await recoveryState(pool)).attempts, 3);
  });
});

test("credential recovery stops after three serialization failures and rolls back every mutation", async () => {
  await withRecoveryPool(async (pool) => {
    await failRecoveryAudits(pool, 10);
    await assert.rejects(recoverApiCredential(pool, recoveryInput()), (cause: unknown) =>
      cause instanceof Error && "code" in cause && cause.code === "40001",
    );
    assert.equal(pool.idleCount, pool.totalCount);
    assert.deepEqual(await recoveryState(pool), {
      credentials: [{ id: currentCredentialId, status: "ACTIVE" }], audits: 0, attempts: 3,
    });
  });
});

test("credential recovery never retries a different PostgreSQL error", async () => {
  await withRecoveryPool(async (pool) => {
    await failRecoveryAudits(pool, 10, "P0001");
    await assert.rejects(recoverApiCredential(pool, recoveryInput()), (cause: unknown) =>
      cause instanceof Error && "code" in cause && cause.code === "P0001",
    );
    assert.deepEqual(await recoveryState(pool), {
      credentials: [{ id: currentCredentialId, status: "ACTIVE" }], audits: 0, attempts: 1,
    });
  });
});

test("credential recovery does not replay an uncertain committed result", async () => {
  await withRecoveryPool(async (pool) => {
    let connections = 0;
    const lostAcknowledgment = Object.assign(new Error("synthetic lost COMMIT acknowledgment"), { code: "ECONNRESET" });
    const transport = new Proxy(pool, {
      get(target, property) {
        if (property === "connect") return async () => {
          connections += 1;
          const client = await target.connect();
          return new Proxy(client, {
            get(connection, member) {
              if (member === "query") return async (text: string, values?: unknown[]) => {
                const response = await connection.query(text, values);
                // PostgreSQL really commits; only the acknowledgment is lost at this boundary.
                if (text === "COMMIT") throw lostAcknowledgment;
                return response;
              };
              const value = Reflect.get(connection, member);
              return typeof value === "function" ? value.bind(connection) : value;
            },
          });
        };
        return Reflect.get(target, property);
      },
    });
    await assert.rejects(recoverApiCredential(transport, recoveryInput()), (cause: unknown) => cause === lostAcknowledgment);
    assert.equal(connections, 1);
    // Only an explicit exact replay reconciles the outcome; it must not write a second audit.
    assert.equal((await recoverApiCredential(pool, recoveryInput())).status, "ALREADY_RECOVERED");
    const audit = await pool.query<{ count: string }>("SELECT count(*)::text AS count FROM audit_logs WHERE action = 'API_CREDENTIAL_RECOVERED'");
    assert.equal(audit.rows[0]?.count, "1");
  });
});

test("credential recovery never retries after rollback failure and discards the connection", async () => {
  await withRecoveryPool(async (pool) => {
    await failRecoveryAudits(pool, 10);
    let connections = 0;
    let discarded = false;
    const transport = new Proxy(pool, {
      get(target, property) {
        if (property === "connect") return async () => {
          connections += 1;
          const client = await target.connect();
          return new Proxy(client, {
            get(connection, member) {
              if (member === "query") return async (text: string, values?: unknown[]) => {
                if (text === "ROLLBACK") throw new Error("synthetic rollback transport failure");
                return connection.query(text, values);
              };
              if (member === "release") return (destroy?: boolean | Error) => {
                discarded = Boolean(destroy);
                connection.release(destroy);
              };
              const value = Reflect.get(connection, member);
              return typeof value === "function" ? value.bind(connection) : value;
            },
          });
        };
        return Reflect.get(target, property);
      },
    });
    await assert.rejects(recoverApiCredential(transport, recoveryInput()), (cause: unknown) =>
      cause instanceof Error && "code" in cause && cause.code === "40001",
    );
    assert.equal(connections, 1);
    assert.equal(discarded, true);
    assert.deepEqual(await recoveryState(pool), {
      credentials: [{ id: currentCredentialId, status: "ACTIVE" }], audits: 0, attempts: 1,
    });
  });
});

test("API credential recovery is owner-bounded, atomic, idempotent and never returns secret material", async () => {
  let pool: Pool | undefined;
  try {
    await resetDatabase();
    const url = databaseUrlFor(dedicatedDatabase);
    await runMigrations({ connectionString: url, direction: "up" });
    pool = createDatabasePool({ connectionString: url, maxConnections: 4 });
    await bootstrapInitialProductionAuthority(pool, bootstrapInput());

    await assert.rejects(
      recoverApiCredential(pool, { ...recoveryInput(), expectedDatabaseName: "wrong_database" }),
      (cause: unknown) => isRecoveryError(cause, "CREDENTIAL_RECOVERY_DATABASE_MISMATCH"),
    );

    const backupOwnerUserId = "86000000-0000-4000-8000-000000000011";
    await pool.query(
      "INSERT INTO users (id, email, display_name, status) VALUES ($1, 'credential-backup-owner@example.test', 'Credential Backup Owner', 'ACTIVE')",
      [backupOwnerUserId],
    );
    await pool.query(
      "INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'OWNER')",
      [workspaceId, backupOwnerUserId],
    );
    await pool.query("UPDATE workspace_memberships SET role = 'EDITOR' WHERE workspace_id = $1 AND user_id = $2", [workspaceId, ownerUserId]);
    await assert.rejects(
      recoverApiCredential(pool, recoveryInput()),
      (cause: unknown) => isRecoveryError(cause, "CREDENTIAL_RECOVERY_OWNER_REQUIRED"),
    );
    await pool.query("UPDATE workspace_memberships SET role = 'OWNER' WHERE workspace_id = $1 AND user_id = $2", [workspaceId, ownerUserId]);

    await pool.query(`
      CREATE FUNCTION reject_api_credential_recovery_audit_for_test()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'audit rejected for credential recovery atomicity test';
      END;
      $$;
      CREATE TRIGGER reject_api_credential_recovery_audit_for_test
      BEFORE INSERT ON audit_logs
      FOR EACH ROW WHEN (NEW.action = 'API_CREDENTIAL_RECOVERED')
      EXECUTE FUNCTION reject_api_credential_recovery_audit_for_test();
    `);
    await assert.rejects(
      recoverApiCredential(pool, recoveryInput()),
      /audit rejected for credential recovery atomicity test/,
    );
    const rolledBackCredentials = await pool.query<{ id: string; status: string }>(
      "SELECT id::text, status FROM api_credentials WHERE user_id = $1 ORDER BY id",
      [ownerUserId],
    );
    assert.deepEqual(rolledBackCredentials.rows, [
      { id: currentCredentialId, status: "ACTIVE" },
    ]);
    await pool.query(`
      DROP TRIGGER reject_api_credential_recovery_audit_for_test ON audit_logs;
      DROP FUNCTION reject_api_credential_recovery_audit_for_test();
    `);

    const concurrentResults = await Promise.all([
      recoverApiCredential(pool, recoveryInput()),
      recoverApiCredential(pool, recoveryInput()),
    ]);
    assert.deepEqual(
      concurrentResults.map((entry) => entry.status).sort(),
      ["ALREADY_RECOVERED", "RECOVERED"],
    );
    const result = concurrentResults.find((entry) => entry.status === "RECOVERED");
    assert.ok(result);
    assert.deepEqual(result, {
      status: "RECOVERED",
      workspaceId,
      ownerUserId,
      previousCredentialId: currentCredentialId,
      replacementCredentialId,
      correlationId,
    });
    assert.ok(!JSON.stringify(result).includes(replacementToken));

    const actorRepository = new PostgresApiActorRepository(pool);
    const originalHash = createHash("sha256").update(originalToken, "utf8").digest("hex");
    const replacementHash = createHash("sha256").update(replacementToken, "utf8").digest("hex");
    assert.equal(await actorRepository.authenticateTokenHash(originalHash, new Date("2026-01-15T08:06:00.000Z")), null);
    assert.deepEqual(
      await actorRepository.authenticateTokenHash(replacementHash, new Date("2026-01-15T08:06:00.000Z")),
      { credentialId: replacementCredentialId, userId: ownerUserId },
    );

    const credentials = await pool.query<{ id: string; status: string }>(
      "SELECT id::text, status FROM api_credentials WHERE user_id = $1 ORDER BY id",
      [ownerUserId],
    );
    assert.deepEqual(credentials.rows, [
      { id: currentCredentialId, status: "REVOKED" },
      { id: replacementCredentialId, status: "ACTIVE" },
    ]);

    const audits = await pool.query<{ action: string; before_summary: unknown; after_summary: unknown }>(
      "SELECT action, before_summary, after_summary FROM audit_logs WHERE action = 'API_CREDENTIAL_RECOVERED'",
    );
    assert.equal(audits.rowCount, 1);
    assert.equal(audits.rows[0]?.action, "API_CREDENTIAL_RECOVERED");
    assert.ok(!JSON.stringify(audits.rows[0]).includes(replacementToken));
    assert.ok(!JSON.stringify(audits.rows[0]).includes(replacementHash));

    const replay = await recoverApiCredential(pool, recoveryInput());
    assert.equal(replay.status, "ALREADY_RECOVERED");
    assert.equal(replay.correlationId, correlationId);

    const divergentInput = recoveryInput();
    await assert.rejects(
      recoverApiCredential(pool, {
        ...divergentInput,
        replacementCredential: {
          ...divergentInput.replacementCredential,
          id: "86000000-0000-4000-8000-000000000009",
          rawBearerToken: `${replacementToken.slice(1)}${replacementToken[0]}`,
        },
        correlationId: "86000000-0000-4000-8000-000000000010",
      }),
      (cause: unknown) => isRecoveryError(cause, "CREDENTIAL_RECOVERY_DIVERGENCE"),
    );
    const activeCredentials = await pool.query<{ id: string }>(
      "SELECT id::text FROM api_credentials WHERE user_id = $1 AND status = 'ACTIVE' ORDER BY id",
      [ownerUserId],
    );
    assert.deepEqual(activeCredentials.rows, [{ id: replacementCredentialId }]);
    const auditCount = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM audit_logs WHERE action = 'API_CREDENTIAL_RECOVERED'",
    );
    assert.equal(auditCount.rows[0]?.count, "1");
  } finally {
    if (pool) await pool.end();
    await withAdminClient(async (client) => {
      await client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [dedicatedDatabase]);
      await client.query(`DROP DATABASE IF EXISTS "${dedicatedDatabase}"`);
    });
  }
});

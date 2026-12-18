import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import { Client, type Pool } from "pg";

import {
  bootstrapInitialProductionAuthority,
  createDatabasePool,
  type InitialProductionAuthorityBootstrapInput,
} from "../src/index.js";
import {
  ApiCredentialReconciliationError,
  createApiCredentialReconciliationTestHarness,
  discoverReconciliationAuthority,
} from "../src/security/api-credential-reconciliation.js";
import { recoverApiCredential } from "../src/security/api-credential-recovery.js";
import { createApiCredentialSecretFileTestHarness } from "../src/security/api-credential-secret-file.js";
import { runMigrations } from "../src/migrations/migration-runner.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1") {
  throw new Error("API credential reconciliation integration requires the disposable test database.");
}
const connectionString = databaseUrl;
const sourceDatabaseName = new URL(connectionString).pathname.slice(1);
if (!sourceDatabaseName.endsWith("_test")) {
  throw new Error("API credential reconciliation integration requires a database name ending in _test.");
}

const dedicatedDatabase = "mediapilot_api_credential_reconciliation_test";
const workspaceId = "87000000-0000-4000-8000-000000000001";
const ownerUserId = "87000000-0000-4000-8000-000000000002";
const currentCredentialId = "87000000-0000-4000-8000-000000000006";
const originalToken = createHash("sha256")
  .update("api-credential-reconciliation-original-test-bearer")
  .digest("base64url");
const expectedTokenHash = createHash("sha256").update(originalToken, "utf8").digest("hex");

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
    occurredAt: "2026-09-14T08:00:00.000Z",
    workspace: {
      id: workspaceId,
      name: "Credential Reconciliation Workspace",
      slug: "credential-reconciliation-workspace",
      defaultTimezone: "Europe/Paris",
    },
    user: {
      id: ownerUserId,
      email: "credential-reconciliation-owner@example.test",
      displayName: "Credential Reconciliation Owner",
    },
    channel: {
      id: "87000000-0000-4000-8000-000000000003",
      name: "Credential Reconciliation Channel",
      slug: "credential-reconciliation-channel",
      niche: "Verified explainers",
      language: "fr-FR",
      country: "FR",
      timezone: "Europe/Paris",
      automationLevel: 0,
    },
    strategy: {
      id: "87000000-0000-4000-8000-000000000004",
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
      id: "87000000-0000-4000-8000-000000000005",
      versionNumber: 1,
      content: {
        templateVersion: "1.0.0",
        canvas: { width: 1920, height: 1080, aspectRatio: "16:9" },
        duration: {
          formatClass: "STANDARD",
          minimumDesiredMs: 510_000,
          targetMs: 555_000,
          maximumDesiredMs: 600_000,
          audioMasterAuthoritative: true,
        },
        maximumConcurrentAssets: 8,
        zones: [
          {
            name: "INTRO",
            layoutId: "layout-intro",
            typographyId: "type-intro",
            minimumDurationMs: 5_000,
            maximumDurationMs: 30_000,
          },
          {
            name: "BODY",
            layoutId: "layout-body",
            typographyId: "type-body",
            minimumDurationMs: 500_000,
            maximumDurationMs: 570_000,
          },
          {
            name: "OUTRO",
            layoutId: "layout-outro",
            typographyId: "type-outro",
            minimumDurationMs: 5_000,
            maximumDurationMs: 30_000,
          },
        ],
      },
    },
    credential: {
      id: currentCredentialId,
      label: "Credential reconciliation current authority",
      expiresAt: null,
      rawBearerToken: originalToken,
    },
  };
}

async function seededPool(): Promise<Pool> {
  await resetDatabase();
  const url = databaseUrlFor(dedicatedDatabase);
  await runMigrations({ connectionString: url, direction: "up" });
  const pool = createDatabasePool({ connectionString: url, maxConnections: 4 });
  await bootstrapInitialProductionAuthority(pool, bootstrapInput());
  return pool;
}

function isReconciliationError(cause: unknown, code: string): boolean {
  return cause instanceof ApiCredentialReconciliationError && cause.code === code;
}

function reconciliationFileTest(
  name: string,
  fn: () => Promise<void>,
): void {
  test(name, fn);
}

function reconciliationSymlinkTest(name: string, fn: () => Promise<void>): void {
  test(name, { skip: process.platform === "win32" }, fn);
}

const testSecretFiles = createApiCredentialSecretFileTestHarness({
  isTrustedParent: () => true,
});

const testReconciler = createApiCredentialReconciliationTestHarness({
  readExisting: testSecretFiles.readExisting,
  ensure: testSecretFiles.ensure,
  recover: recoverApiCredential,
});

async function withTemporarySecretPath(
  operation: (path: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "mediapilot-reconciliation-"));
  try {
    await chmod(directory, 0o700);
    await operation(join(directory, "core-api-bearer"));
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}

function syntheticBearer(label: string): string {
  return createHash("sha256").update(label, "utf8").digest("base64url");
}

function reconciliationInput(canonicalSecretPath: string) {
  return {
    expectedDatabaseName: dedicatedDatabase,
    workspaceId,
    ownerUserId,
    canonicalSecretPath,
    replacementLabel: "Credential reconciliation replacement",
    reason: "Synthetic credential reconciliation integration test",
    occurredAt: new Date("2026-09-14T09:00:00.000Z"),
  };
}

async function credentialState(pool: Pool): Promise<Readonly<{
  credentials: ReadonlyArray<Readonly<{ id: string; status: string; tokenHash: string }>>;
  recoveryAudits: number;
}>> {
  const credentials = await pool.query<{ id: string; status: string; token_hash: string }>(
    "SELECT id::text, status, token_hash FROM api_credentials ORDER BY created_at, id",
  );
  const audits = await pool.query<{ count: string }>(
    `SELECT count(*)::text FROM audit_logs
      WHERE workspace_id = $1 AND action = 'API_CREDENTIAL_RECOVERED'`,
    [workspaceId],
  );
  return {
    credentials: credentials.rows.map((row) => ({
      id: row.id,
      status: row.status,
      tokenHash: row.token_hash,
    })),
    recoveryAudits: Number(audits.rows[0]?.count ?? "0"),
  };
}

test("discovers the exact single ACTIVE credential authority", async () => {
  const pool = await seededPool();
  try {
    const authority = await discoverReconciliationAuthority(pool, {
      expectedDatabaseName: dedicatedDatabase,
      workspaceId,
      ownerUserId,
    });
    assert.deepEqual(authority, {
      credentialId: currentCredentialId,
      userId: ownerUserId,
      workspaceId,
      tokenHash: expectedTokenHash,
      status: "ACTIVE",
      expiresAt: null,
    });
  } finally {
    await pool.end();
  }
});

test("fails closed when no usable ACTIVE credential exists", async () => {
  const pool = await seededPool();
  try {
    await pool.query("UPDATE api_credentials SET status = 'REVOKED' WHERE id = $1", [currentCredentialId]);
    await assert.rejects(
      discoverReconciliationAuthority(pool, {
        expectedDatabaseName: dedicatedDatabase,
        workspaceId,
        ownerUserId,
      }),
      (cause: unknown) => isReconciliationError(cause, "CREDENTIAL_RECONCILIATION_AUTHORITY_NOT_FOUND"),
    );
  } finally {
    await pool.end();
  }
});

test("fails closed when multiple usable ACTIVE credentials exist", async () => {
  const pool = await seededPool();
  try {
    await pool.query(
      `INSERT INTO api_credentials
         (id, user_id, token_hash, label, status, expires_at, created_at, last_used_at)
       VALUES ($1, $2, $3, 'Credential reconciliation duplicate authority', 'ACTIVE', NULL, now(), NULL)`,
      [
        "87000000-0000-4000-8000-000000000007",
        ownerUserId,
        createHash("sha256").update("duplicate-authority-test-token", "utf8").digest("hex"),
      ],
    );
    await assert.rejects(
      discoverReconciliationAuthority(pool, {
        expectedDatabaseName: dedicatedDatabase,
        workspaceId,
        ownerUserId,
      }),
      (cause: unknown) => isReconciliationError(cause, "CREDENTIAL_RECONCILIATION_AUTHORITY_AMBIGUOUS"),
    );
  } finally {
    await pool.end();
  }
});

test("requires an ACTIVE OWNER identity", async () => {
  const pool = await seededPool();
  try {
    const backupOwnerUserId = "87000000-0000-4000-8000-000000000008";
    await pool.query(
      "INSERT INTO users (id, email, display_name, status) VALUES ($1, 'credential-reconciliation-backup@example.test', 'Credential Reconciliation Backup', 'ACTIVE')",
      [backupOwnerUserId],
    );
    await pool.query(
      "INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1, $2, 'OWNER')",
      [workspaceId, backupOwnerUserId],
    );
    await pool.query(
      "UPDATE workspace_memberships SET role = 'EDITOR' WHERE workspace_id = $1 AND user_id = $2",
      [workspaceId, ownerUserId],
    );
    await assert.rejects(
      discoverReconciliationAuthority(pool, {
        expectedDatabaseName: dedicatedDatabase,
        workspaceId,
        ownerUserId,
      }),
      (cause: unknown) => isReconciliationError(cause, "CREDENTIAL_RECONCILIATION_OWNER_INVALID"),
    );
  } finally {
    await pool.end();
  }
});

test("rejects the wrong database identity", async () => {
  const pool = await seededPool();
  try {
    await assert.rejects(
      discoverReconciliationAuthority(pool, {
        expectedDatabaseName: "wrong_database",
        workspaceId,
        ownerUserId,
      }),
      (cause: unknown) => isReconciliationError(cause, "CREDENTIAL_RECONCILIATION_DATABASE_MISMATCH"),
    );
  } finally {
    await pool.end();
  }
});

reconciliationFileTest("returns CREDENTIAL_OK without writes when the safe file matches the sole ACTIVE authority", async () => {
  await withTemporarySecretPath(async (path) => {
    const pool = await seededPool();
    try {
      await writeFile(path, originalToken, { mode: 0o600 });
      await chmod(path, 0o600);
      const before = await credentialState(pool);

      const result = await testReconciler.reconcile(pool, reconciliationInput(path));

      assert.deepEqual(result, {
        outcome: "CREDENTIAL_OK",
        credentialId: currentCredentialId,
        previousCredentialId: null,
        workspaceId,
        ownerUserId,
        correlationId: null,
      });
      assert.deepEqual(await credentialState(pool), before);
    } finally {
      await pool.end();
    }
  });
});

reconciliationFileTest("recovers exactly once from a safe existing file that differs from the ACTIVE authority", async () => {
  await withTemporarySecretPath(async (path) => {
    const pool = await seededPool();
    try {
      const replacementBearer = syntheticBearer("reconciliation-existing-file-mismatch");
      const replacementHash = createHash("sha256").update(replacementBearer, "utf8").digest("hex");
      await writeFile(path, replacementBearer, { mode: 0o600 });
      await chmod(path, 0o600);

      const result = await testReconciler.reconcile(pool, reconciliationInput(path));
      const state = await credentialState(pool);

      assert.equal(result.outcome, "CREDENTIAL_RECOVERED");
      assert.equal(result.previousCredentialId, currentCredentialId);
      assert.ok(result.correlationId !== null);
      assert.equal(state.credentials.filter((credential) => credential.status === "ACTIVE").length, 1);
      assert.deepEqual(
        state.credentials.map((credential) => ({ id: credential.id, status: credential.status })),
        [
          { id: currentCredentialId, status: "REVOKED" },
          { id: result.credentialId, status: "ACTIVE" },
        ],
      );
      assert.equal(state.credentials[1]?.tokenHash, replacementHash);
      assert.equal(state.recoveryAudits, 1);
    } finally {
      await pool.end();
    }
  });
});

reconciliationFileTest("generates an absent secret before recovering the governed authority", async () => {
  await withTemporarySecretPath(async (path) => {
    const pool = await seededPool();
    try {
      const result = await testReconciler.reconcile(pool, reconciliationInput(path));
      const metadata = await lstat(path);
      const state = await credentialState(pool);

      assert.equal(result.outcome, "CREDENTIAL_BOOTSTRAPPED_FROM_MISSING_SECRET");
      assert.equal(result.previousCredentialId, currentCredentialId);
      assert.equal(metadata.isSymbolicLink(), false);
      assert.equal(metadata.isFile(), true);
      if (process.platform !== "win32") assert.equal(metadata.mode & 0o7777, 0o600);
      assert.equal(state.credentials.filter((credential) => credential.status === "ACTIVE").length, 1);
      assert.equal(state.recoveryAudits, 1);
    } finally {
      await pool.end();
    }
  });
});

reconciliationFileTest("fails closed before file generation when no usable ACTIVE authority exists", async () => {
  await withTemporarySecretPath(async (path) => {
    const pool = await seededPool();
    try {
      await pool.query("UPDATE api_credentials SET status = 'REVOKED' WHERE id = $1", [currentCredentialId]);
      const before = await credentialState(pool);

      await assert.rejects(
        testReconciler.reconcile(pool, reconciliationInput(path)),
        (cause: unknown) => isReconciliationError(cause, "CREDENTIAL_RECONCILIATION_AUTHORITY_NOT_FOUND"),
      );
      await assert.rejects(lstat(path), (cause: unknown) =>
        cause instanceof Error && "code" in cause && cause.code === "ENOENT",
      );
      assert.deepEqual(await credentialState(pool), before);
    } finally {
      await pool.end();
    }
  });
});

reconciliationFileTest("fails closed before file generation when ACTIVE authority is ambiguous", async () => {
  await withTemporarySecretPath(async (path) => {
    const pool = await seededPool();
    try {
      await pool.query(
        `INSERT INTO api_credentials
           (id, user_id, token_hash, label, status, expires_at, created_at, last_used_at)
         VALUES ($1, $2, $3, 'Credential reconciliation duplicate authority', 'ACTIVE', NULL, now(), NULL)`,
        [
          "87000000-0000-4000-8000-000000000009",
          ownerUserId,
          createHash("sha256").update("reconciliation-ambiguous-authority", "utf8").digest("hex"),
        ],
      );
      const before = await credentialState(pool);

      await assert.rejects(
        testReconciler.reconcile(pool, reconciliationInput(path)),
        (cause: unknown) => isReconciliationError(cause, "CREDENTIAL_RECONCILIATION_AUTHORITY_AMBIGUOUS"),
      );
      await assert.rejects(lstat(path), (cause: unknown) =>
        cause instanceof Error && "code" in cause && cause.code === "ENOENT",
      );
      assert.deepEqual(await credentialState(pool), before);
    } finally {
      await pool.end();
    }
  });
});

reconciliationSymlinkTest("fails closed without database writes for an unsafe secret path", async () => {
  await withTemporarySecretPath(async (path) => {
    const pool = await seededPool();
    try {
      const target = `${path}.target`;
      await writeFile(target, originalToken, { mode: 0o600 });
      await chmod(target, 0o600);
      await symlink(target, path);
      const before = await credentialState(pool);

      await assert.rejects(
        testReconciler.reconcile(pool, reconciliationInput(path)),
        (cause: unknown) => isReconciliationError(cause, "CREDENTIAL_RECONCILIATION_SECRET_UNSAFE"),
      );
      assert.deepEqual(await credentialState(pool), before);
    } finally {
      await pool.end();
    }
  });
});

reconciliationFileTest("does not create a file when PostgreSQL is unavailable before authority discovery", async () => {
  await withTemporarySecretPath(async (path) => {
    const pool = await seededPool();
    await pool.end();

    await assert.rejects(testReconciler.reconcile(pool, reconciliationInput(path)));
    await assert.rejects(lstat(path), (cause: unknown) =>
      cause instanceof Error && "code" in cause && cause.code === "ENOENT",
    );
  });
});

reconciliationFileTest("concurrent identical reconciliations converge to one replacement and one recovery audit", async () => {
  await withTemporarySecretPath(async (path) => {
    const pool = await seededPool();
    try {
      const replacementBearer = syntheticBearer("reconciliation-concurrent-mismatch");
      await writeFile(path, replacementBearer, { mode: 0o600 });
      await chmod(path, 0o600);

      const blocker = await pool.connect();
      let results: Awaited<ReturnType<typeof testReconciler.reconcile>>[];
      try {
        await blocker.query("SELECT pg_advisory_lock(hashtext($1))", [
          "mediapilot_factory_api_credential_recovery_v1",
        ]);
        const pending = Promise.allSettled([
          testReconciler.reconcile(pool, reconciliationInput(path)),
          testReconciler.reconcile(pool, reconciliationInput(path)),
        ]);
        try {
          // Both SERIALIZABLE snapshots must exist before either recovery writes.
          const deadline = Date.now() + 10_000;
          while (true) {
            const waiting = await blocker.query<{ count: number }>(`
              SELECT count(*)::int AS count FROM pg_locks
              WHERE locktype = 'advisory' AND NOT granted
                AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
            `);
            if (waiting.rows[0]?.count === 2) break;
            assert.ok(Date.now() < deadline, "Both recoveries must wait on the held advisory lock.");
            await delay(10);
          }
        } finally {
          await blocker.query("SELECT pg_advisory_unlock(hashtext($1))", [
            "mediapilot_factory_api_credential_recovery_v1",
          ]);
        }
        results = (await pending).map((entry) => {
          if (entry.status === "rejected") throw entry.reason;
          return entry.value;
        });
      } finally {
        blocker.release();
      }
      const state = await credentialState(pool);

      assert.deepEqual(
        results.map((result) => result.outcome).sort(),
        ["CREDENTIAL_OK", "CREDENTIAL_RECOVERED"],
      );
      assert.equal(state.credentials.filter((credential) => credential.status === "ACTIVE").length, 1);
      assert.equal(state.credentials.length, 2);
      assert.equal(state.recoveryAudits, 1);
    } finally {
      await pool.end();
    }
  });
});

reconciliationFileTest("reuses an existing file after a rolled-back governed recovery", async () => {
  await withTemporarySecretPath(async (path) => {
    const pool = await seededPool();
    try {
      const replacementBearer = syntheticBearer("reconciliation-retry-after-rollback");
      await writeFile(path, replacementBearer, { mode: 0o600 });
      await chmod(path, 0o600);
      await pool.query(`
        CREATE OR REPLACE FUNCTION reject_reconciliation_audit_for_test()
        RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.action = 'API_CREDENTIAL_RECOVERED' THEN
            RAISE EXCEPTION 'synthetic reconciliation audit rejection';
          END IF;
          RETURN NEW;
        END;
        $$;
        CREATE TRIGGER reject_reconciliation_audit_for_test
          BEFORE INSERT ON audit_logs
          FOR EACH ROW EXECUTE FUNCTION reject_reconciliation_audit_for_test();
      `);

      await assert.rejects(testReconciler.reconcile(pool, reconciliationInput(path)), /synthetic reconciliation audit rejection/);
      await pool.query("DROP TRIGGER reject_reconciliation_audit_for_test ON audit_logs");
      await pool.query("DROP FUNCTION reject_reconciliation_audit_for_test()");

      const result = await testReconciler.reconcile(pool, reconciliationInput(path));
      const state = await credentialState(pool);

      assert.equal(result.outcome, "CREDENTIAL_RECOVERED");
      assert.equal(state.credentials.filter((credential) => credential.status === "ACTIVE").length, 1);
      assert.equal(state.recoveryAudits, 1);
    } finally {
      await pool.end();
    }
  });
});

reconciliationFileTest("returns CREDENTIAL_OK after a committed recovery result is lost", async () => {
  await withTemporarySecretPath(async (path) => {
    const pool = await seededPool();
    try {
      const replacementBearer = syntheticBearer("reconciliation-lost-committed-result");
      await writeFile(path, replacementBearer, { mode: 0o600 });
      await chmod(path, 0o600);

      const recovered = await testReconciler.reconcile(pool, reconciliationInput(path));
      const replay = await testReconciler.reconcile(pool, reconciliationInput(path));
      const state = await credentialState(pool);

      assert.equal(recovered.outcome, "CREDENTIAL_RECOVERED");
      assert.deepEqual(replay, {
        outcome: "CREDENTIAL_OK",
        credentialId: recovered.credentialId,
        previousCredentialId: null,
        workspaceId,
        ownerUserId,
        correlationId: null,
      });
      assert.equal(state.credentials.length, 2);
      assert.equal(state.recoveryAudits, 1);
    } finally {
      await pool.end();
    }
  });
});

reconciliationFileTest("maps the governed ALREADY_RECOVERED result without another recovery", async () => {
  await withTemporarySecretPath(async (path) => {
    const pool = await seededPool();
    try {
      const replacementBearer = syntheticBearer("reconciliation-known-already-recovered");
      await writeFile(path, replacementBearer, { mode: 0o600 });
      await chmod(path, 0o600);
      let recoveryCalls = 0;
      const replayReconciler = createApiCredentialReconciliationTestHarness({
        readExisting: testSecretFiles.readExisting,
        ensure: testSecretFiles.ensure,
        recover: async (_pool, input) => {
          recoveryCalls += 1;
          return {
            status: "ALREADY_RECOVERED" as const,
            workspaceId: input.workspaceId,
            ownerUserId: input.ownerUserId,
            previousCredentialId: input.currentCredentialId,
            replacementCredentialId: input.replacementCredential.id,
            correlationId: input.correlationId,
          };
        },
      });

      const result = await replayReconciler.reconcile(pool, reconciliationInput(path));

      assert.equal(recoveryCalls, 1);
      assert.equal(result.outcome, "CREDENTIAL_RECOVERED");
      assert.equal(result.previousCredentialId, currentCredentialId);
      assert.equal(result.correlationId === null, false);
    } finally {
      await pool.end();
    }
  });
});

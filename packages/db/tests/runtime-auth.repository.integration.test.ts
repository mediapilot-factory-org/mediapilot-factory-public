import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  PostgresApiActorRepository,
  createDatabasePool,
} from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1") {
  throw new Error("Runtime authentication integration requires the disposable test database.");
}

const pool = createDatabasePool({ connectionString: databaseUrl, maxConnections: 4 });
const repository = new PostgresApiActorRepository(pool);
const token = "runtime-auth-integration-token-01234567890123456789";
const tokenHash = createHash("sha256").update(token, "utf8").digest("hex");
const credentialId = "99000000-0000-4000-8000-000000000001";

test.before(async () => {
  await runMigrations({ connectionString: databaseUrl, direction: "up" });
  await seedPilotProfile({ connectionString: databaseUrl });
});

test.beforeEach(async () => {
  await pool.query("DELETE FROM api_credentials WHERE id = $1", [credentialId]);
  await pool.query(
    `
      INSERT INTO api_credentials (id, user_id, token_hash, label)
      VALUES ($1, $2, $3, 'runtime integration operator')
    `,
    [credentialId, PILOT_FIXTURES.owner.id, tokenHash],
  );
});

test.after(async () => {
  await pool.query("DELETE FROM api_credentials WHERE id = $1", [credentialId]);
  await pool.end();
});

test("durable credential authentication binds the active actor and Workspace/Channel roles", async () => {
  const actor = await repository.authenticateTokenHash(
    tokenHash,
    new Date("2026-08-25T12:00:00.000Z"),
  );
  assert.deepEqual(actor, {
    credentialId,
    userId: PILOT_FIXTURES.owner.id,
  });
  assert.equal(
    await repository.findWorkspaceRole({
      actorId: PILOT_FIXTURES.owner.id,
      workspaceId: PILOT_FIXTURES.workspace.id,
    }),
    "OWNER",
  );
  assert.equal(
    await repository.findChannelRole({
      actorId: PILOT_FIXTURES.owner.id,
      workspaceId: PILOT_FIXTURES.workspace.id,
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
    }),
    "OWNER",
  );
  assert.equal(
    await repository.findChannelRole({
      actorId: PILOT_FIXTURES.owner.id,
      workspaceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      channelProfileId: PILOT_FIXTURES.channelProfile.id,
    }),
    null,
  );
});

test("revoked credentials fail closed and cannot be reactivated", async () => {
  await pool.query(
    "UPDATE api_credentials SET status = 'REVOKED' WHERE id = $1",
    [credentialId],
  );
  assert.equal(
    await repository.authenticateTokenHash(tokenHash, new Date()),
    null,
  );
  await assert.rejects(
    pool.query(
      "UPDATE api_credentials SET status = 'ACTIVE' WHERE id = $1",
      [credentialId],
    ),
    /cannot be reactivated/,
  );
});

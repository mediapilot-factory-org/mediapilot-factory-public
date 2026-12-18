import assert from "node:assert/strict";
import test from "node:test";

import {
  YoutubeRefreshTokenCipher,
  YoutubeRefreshTokenCryptoError,
} from "@mediapilot/application";

import {
  PostgresYoutubeRefreshTokenRepository,
  createDatabasePool,
} from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1") {
  throw new Error("YouTube refresh-token integration requires the disposable test database.");
}

const pool = createDatabasePool({ connectionString: databaseUrl, maxConnections: 4 });
const repository = new PostgresYoutubeRefreshTokenRepository(pool);
const connectionId = "7a000000-0000-4000-8000-000000000001";
const correlationId = "7a000000-0000-4000-8000-000000000002";
const token = "synthetic-refresh-token-persistence-sentinel";
const keyV1 = Buffer.alloc(32, 11).toString("base64url");
const keyV2 = Buffer.alloc(32, 22).toString("base64url");

test.before(async () => {
  await runMigrations({ connectionString: databaseUrl, direction: "up" });
  await seedPilotProfile({ connectionString: databaseUrl });
});

test.beforeEach(async () => {
  await pool.query(
    "DELETE FROM audit_logs WHERE resource_type = 'PLATFORM_CONNECTION' AND resource_id = $1",
    [connectionId],
  );
  await pool.query("DELETE FROM platform_connections WHERE id = $1", [connectionId]);
  await pool.query(
    `
      INSERT INTO platform_connections (
        id, workspace_id, channel_profile_id, platform,
        external_channel_id, access_token_ciphertext,
        scopes, status
      ) VALUES (
        $1, $2, $3, 'YOUTUBE',
        'synthetic-channel-id', $4,
        $5::jsonb, 'ACTIVE'
      )
    `,
    [
      connectionId,
      PILOT_FIXTURES.workspace.id,
      PILOT_FIXTURES.channelProfile.id,
      Buffer.from("synthetic-access-token-ciphertext", "utf8"),
      JSON.stringify(["https://www.googleapis.com/auth/youtube.readonly"]),
    ],
  );
});

test.after(async () => {
  await pool.query(
    "DELETE FROM audit_logs WHERE resource_type = 'PLATFORM_CONNECTION' AND resource_id = $1",
    [connectionId],
  );
  await pool.query("DELETE FROM platform_connections WHERE id = $1", [connectionId]);
  await pool.end();
});

test("stores only encrypted refresh-token material and audit metadata", async () => {
  const cipher = new YoutubeRefreshTokenCipher({
    activeKeyVersion: "v1",
    keys: { v1: keyV1 },
  });
  const encrypted = cipher.encrypt(token);
  await repository.store({
    workspaceId: PILOT_FIXTURES.workspace.id,
    connectionId,
    actorId: PILOT_FIXTURES.owner.id,
    correlationId,
    encrypted,
  });

  const raw = await pool.query<{
    ciphertext_text: string;
    key_version: string;
    audit_action: string;
    audit_after: { keyVersion: string; refreshTokenPresent: boolean };
  }>(
    `
      SELECT
        encode(connection.refresh_token_ciphertext, 'escape') AS ciphertext_text,
        connection.refresh_token_key_version AS key_version,
        audit.action AS audit_action,
        audit.after_summary AS audit_after
      FROM platform_connections connection
      JOIN audit_logs audit
        ON audit.resource_type = 'PLATFORM_CONNECTION'
       AND audit.resource_id = connection.id::text
      WHERE connection.id = $1
    `,
    [connectionId],
  );

  assert.equal(raw.rowCount, 1);
  assert.equal(raw.rows[0]?.key_version, "v1");
  assert.equal(raw.rows[0]?.audit_action, "YOUTUBE_REFRESH_TOKEN_STORED");
  assert.deepEqual(raw.rows[0]?.audit_after, {
    keyVersion: "v1",
    refreshTokenPresent: true,
  });
  assert.equal(raw.rows[0]?.ciphertext_text.includes(token), false);

  const stored = await repository.find({
    workspaceId: PILOT_FIXTURES.workspace.id,
    connectionId,
  });
  assert.ok(stored);
  assert.equal(cipher.decrypt(stored), token);
});

test("rotates ciphertext to a new active key while retaining the refresh token", async () => {
  const v1 = new YoutubeRefreshTokenCipher({
    activeKeyVersion: "v1",
    keys: { v1: keyV1 },
  });
  await repository.store({
    workspaceId: PILOT_FIXTURES.workspace.id,
    connectionId,
    actorId: PILOT_FIXTURES.owner.id,
    correlationId,
    encrypted: v1.encrypt(token),
  });

  const keyring = new YoutubeRefreshTokenCipher({
    activeKeyVersion: "v2",
    keys: { v1: keyV1, v2: keyV2 },
  });
  const existing = await repository.find({
    workspaceId: PILOT_FIXTURES.workspace.id,
    connectionId,
  });
  assert.ok(existing);
  const rotated = keyring.rotate(existing);
  await repository.store({
    workspaceId: PILOT_FIXTURES.workspace.id,
    connectionId,
    actorId: PILOT_FIXTURES.owner.id,
    correlationId,
    encrypted: rotated,
  });

  const finalEnvelope = await repository.find({
    workspaceId: PILOT_FIXTURES.workspace.id,
    connectionId,
  });
  assert.ok(finalEnvelope);
  assert.equal(finalEnvelope.keyVersion, "v2");
  assert.equal(keyring.decrypt(finalEnvelope), token);

  const audit = await pool.query<{ action: string }>(
    `
      SELECT action
      FROM audit_logs
      WHERE resource_type = 'PLATFORM_CONNECTION'
        AND resource_id = $1
      ORDER BY created_at
    `,
    [connectionId],
  );
  assert.deepEqual(
    audit.rows.map((row) => row.action),
    ["YOUTUBE_REFRESH_TOKEN_STORED", "YOUTUBE_REFRESH_TOKEN_REENCRYPTED"],
  );

  const v2Only = new YoutubeRefreshTokenCipher({
    activeKeyVersion: "v2",
    keys: { v2: keyV2 },
  });
  assert.throws(
    () => v2Only.decrypt(existing),
    (error: unknown) =>
      error instanceof YoutubeRefreshTokenCryptoError &&
      error.code === "YOUTUBE_REFRESH_TOKEN_KEY_UNAVAILABLE",
  );
});

test("rejects cross-workspace storage and never writes an audit row", async () => {
  const cipher = new YoutubeRefreshTokenCipher({
    activeKeyVersion: "v1",
    keys: { v1: keyV1 },
  });
  await assert.rejects(
    repository.store({
      workspaceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      connectionId,
      actorId: PILOT_FIXTURES.owner.id,
      correlationId,
      encrypted: cipher.encrypt(token),
    }),
    /was not found/,
  );
  const audit = await pool.query<{ count: string }>(
    `
      SELECT count(*)::text AS count
      FROM audit_logs
      WHERE resource_type = 'PLATFORM_CONNECTION'
        AND resource_id = $1
    `,
    [connectionId],
  );
  assert.equal(audit.rows[0]?.count, "0");
});

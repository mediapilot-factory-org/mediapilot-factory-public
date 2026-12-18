import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

const migrations = join(import.meta.dirname, "..", "migrations");
const name = "0044_youtube_resumable_upload_sessions";

test("0044 is the only YouTube resumable session migration and is reversible", async () => {
  const files = (await readdir(migrations)).filter((file) => file.includes("youtube_resumable_upload_sessions"));
  assert.deepEqual(files.sort(), [`${name}.down.sql`, `${name}.up.sql`]);

  const down = await readFile(join(migrations, `${name}.down.sql`), "utf8");
  assert.match(down, /DROP TABLE IF EXISTS youtube_resumable_upload_sessions/u);
  assert.match(down, /DROP FUNCTION IF EXISTS enforce_youtube_resumable_upload_session/u);
});

test("0044 defines the exact bounded checkpoint authority", async () => {
  const sql = await readFile(join(migrations, `${name}.up.sql`), "utf8");

  for (const column of [
    "id uuid NOT NULL",
    "step_run_id uuid NOT NULL",
    "workspace_id uuid NOT NULL",
    "production_run_id uuid NOT NULL",
    "artifact_id uuid NOT NULL",
    "platform_connection_id uuid NOT NULL",
    "object_key text NOT NULL",
    "artifact_sha256 text NOT NULL",
    "total_bytes bigint NOT NULL",
    "session_uri_ciphertext bytea",
    "session_uri_key_version text",
    "session_uri_iv bytea",
    "session_uri_auth_tag bytea",
    "next_byte_offset bigint NOT NULL DEFAULT 0",
    "status text NOT NULL",
    "external_video_id text",
    "created_at timestamptz NOT NULL",
    "updated_at timestamptz NOT NULL",
    "terminal_at timestamptz",
    "version bigint NOT NULL",
  ]) {
    assert.equal(sql.includes(column), true, `missing ${column}`);
  }

  assert.match(sql, /UNIQUE \(step_run_id\)/u);
  assert.match(sql, /status IN \(\s*'RESERVED',\s*'ACTIVE',\s*'RESULT_UNKNOWN',\s*'COMPLETED',\s*'EXPIRED',\s*'FAILED'\s*\)/u);
  assert.match(sql, /next_byte_offset >= 0/u);
  assert.match(sql, /next_byte_offset <= total_bytes/u);
  assert.match(sql, /artifact_sha256 ~ '\^\[0-9a-f\]\{64\}\$'/u);
  assert.match(sql, /session_uri_ciphertext IS NULL[\s\S]*session_uri_auth_tag IS NULL/u);
  assert.match(sql, /octet_length\(session_uri_iv\) = 12/u);
  assert.match(sql, /octet_length\(session_uri_auth_tag\) = 16/u);
  assert.match(sql, /status IN \('COMPLETED', 'EXPIRED', 'FAILED'\)[\s\S]*terminal_at IS NOT NULL/u);
  assert.match(sql, /status = 'COMPLETED'[\s\S]*next_byte_offset = total_bytes/u);
  assert.match(sql, /final-media-video-v1/u);
  assert.match(sql, /step\.step_key = 'platform\.upload'/u);
  assert.match(sql, /connection\.channel_profile_id = production\.channel_profile_id/u);

  assert.doesNotMatch(sql, /publication_attempt/iu);
  assert.doesNotMatch(sql, /ttl|expires_at/iu);
  assert.doesNotMatch(sql, /idempotency/iu);
});

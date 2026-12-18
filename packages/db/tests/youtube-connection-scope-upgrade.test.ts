import assert from "node:assert/strict";
import test from "node:test";
import type { Pool } from "pg";
import { YoutubeAccessTokenCipher } from "@mediapilot/application";
import { PostgresYoutubeConnectionRepository } from "../src/youtube/postgres-youtube-connection.repository.js";

const readonlyScope = "https://www.googleapis.com/auth/youtube.readonly";
const uploadScope = "https://www.googleapis.com/auth/youtube.upload";
const metadataScope = "https://www.googleapis.com/auth/youtube.force-ssl";
const connectionId = "44444444-4444-4444-8444-444444444444";
const capabilityId = "55555555-5555-4555-8555-555555555555";
const input = {
  workspaceId: "11111111-1111-4111-8111-111111111111", channelProfileId: "22222222-2222-4222-8222-222222222222", actorId: "33333333-3333-4333-8333-333333333333",
  externalChannelId: "UCyeALrKVuzlN_O-sPZV6HjQ", encryptedAccessToken: new YoutubeAccessTokenCipher({ activeKeyVersion: "v1", keys: { v1: Buffer.alloc(32, 61).toString("base64url") } }).encrypt("synthetic-new-access-token"),
  scopes: [readonlyScope, uploadScope, metadataScope] as const, verifiedAt: new Date("2099-01-01T00:00:00Z"), tokenExpiresAt: new Date("2099-01-01T01:00:00Z"),
};
function setup(overrides: Record<string, unknown> = {}, provisioned = false) {
  const calls: { sql: string; values: unknown[] }[] = [];
  const row = { id: connectionId, capability_id: capabilityId, channel_profile_id: input.channelProfileId, external_channel_id: input.externalChannelId, scopes: [uploadScope, readonlyScope], status: "ACTIVE", last_verified_at: input.verifiedAt, access_token_key_version: "v1", ...overrides };
  const repository = new PostgresYoutubeConnectionRepository({ async connect() { return {
    async query(sql: string, values: unknown[] = []) {
      calls.push({ sql, values });
      if (sql.includes("jsonb_typeof(to_jsonb(profile)->'provisioning_settings')")) {
        assert.deepEqual(values, [input.workspaceId, input.channelProfileId]);
        return { rowCount: provisioned ? 1 : 0, rows: provisioned ? [{ exists: 1 }] : [] };
      }
      if (sql.includes("SELECT") && sql.includes("platform_connections")) return { rowCount: 1, rows: [row] };
      return { rowCount: 1, rows: [] };
    }, release() {},
  }; } } as unknown as Pool);
  return { repository, calls };
}
test("upgrades only a verified exact legacy connection in place while preserving its capability identity", async () => {
  const { repository, calls } = setup();
  assert.deepEqual(await repository.createVerified(input), { connectionId, capabilityId });
  assert.ok(calls.some(({ sql }) => sql.includes("FOR UPDATE")));
  assert.ok(calls.some(({ sql }) => sql.includes("UPDATE platform_connections")));
  assert.equal(calls.some(({ sql }) => sql.includes("INSERT INTO platform_connections")), false);
  assert.equal(calls.some(({ sql }) => sql.includes("INSERT INTO channel_capabilities")), false);
  assert.equal(calls.at(-1)?.sql, "COMMIT");
  assert.equal(JSON.stringify(calls).includes("synthetic-new-access-token"), false);
});
test("rejects mismatched channels, inactive and unverified connections, incompatible and arbitrary scopes", async () => {
  for (const overrides of [ { external_channel_id: "UCaaaaaaaaaaaaaaaaaaaaaa" }, { channel_profile_id: input.actorId }, { status: "REVOKED" }, { last_verified_at: null }, { access_token_key_version: null }, { capability_id: null }, { scopes: [...input.scopes,"extra"] }, { scopes: [readonlyScope, uploadScope, "extra"] }, { scopes: [readonlyScope, readonlyScope] } ]) {
    const { repository, calls } = setup(overrides);
    await assert.rejects(repository.createVerified(input));
    assert.equal(calls.some(({ sql }) => sql.includes("UPDATE platform_connections") || sql.includes("INSERT INTO platform_connections")), false);
    assert.equal(calls.at(-1)?.sql, "ROLLBACK");
  }
});

test("reauthenticates a verified three-scope connection without replacing its identity", async () => {
  const { repository, calls } = setup({ scopes: input.scopes, last_verified_at:new Date(input.verifiedAt.getTime()-1000) });
  assert.deepEqual(await repository.createVerified(input), { connectionId, capabilityId });
  assert.equal(calls.some(({ sql }) => sql.includes("INSERT INTO platform_connections")), false);
});

test("the legacy reconnect path cannot update a profile provisioned through the cockpit", async () => {
  const { repository, calls } = setup({}, true);
  await assert.rejects(repository.createVerified(input));
  assert.equal(calls.some(({ sql }) => sql.includes("UPDATE platform_connections") || sql.includes("INSERT INTO platform_connections")), false);
  assert.equal(calls.at(-1)?.sql, "ROLLBACK");
});

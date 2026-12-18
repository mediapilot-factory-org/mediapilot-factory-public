import assert from "node:assert/strict";
import test from "node:test";

import {
  YoutubeAccessTokenCipher,
  YoutubeRefreshTokenCipher,
} from "@mediapilot/application";

import {
  PostgresYoutubeConnectionRepository,
  PostgresYoutubeAccessTokenEnvelopeReader,
  createDatabasePool,
} from "../src/index.js";
import { runMigrations } from "../src/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../src/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../src/seed/seed-pilot-profile.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.MEDIAPILOT_DB_TESTS !== "1") {
  throw new Error("YouTube connection integration requires the disposable test database.");
}

const pool = createDatabasePool({ connectionString: databaseUrl, maxConnections: 4 });
const repository = new PostgresYoutubeConnectionRepository(pool);
const key = Buffer.alloc(32, 61).toString("base64url");
const keyRing = { activeKeyVersion: "v1", keys: { v1: key } } as const;
const accessCipher = new YoutubeAccessTokenCipher(keyRing);
const refreshCipher = new YoutubeRefreshTokenCipher(keyRing);
const accessToken = "synthetic-access-token-persistence-sentinel";
const refreshToken = "synthetic-refresh-token-persistence-sentinel";
const expectedChannelId = "UCyeALrKVuzlN_O-sPZV6HjQ";
const scopes = [
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.force-ssl",
] as const;
const verifiedAt = new Date("2026-10-05T10:00:00.000Z");
const expiresAt = new Date("2026-10-05T11:00:00.000Z");

test.before(async () => {
  await runMigrations({ connectionString: databaseUrl, direction: "up" });
  await seedPilotProfile({ connectionString: databaseUrl });
});

test.beforeEach(async () => {
  await pool.query(
    "DELETE FROM audit_logs WHERE resource_type = 'PLATFORM_CONNECTION'",
  );
  await pool.query("DELETE FROM channel_capabilities");
  await pool.query("DELETE FROM platform_connections");
});

test.after(async () => {
  await pool.query(
    "DELETE FROM audit_logs WHERE resource_type = 'PLATFORM_CONNECTION'",
  );
  await pool.query("DELETE FROM channel_capabilities");
  await pool.query("DELETE FROM platform_connections");
  await pool.end();
});

function input(refresh = true) {
  return {
    workspaceId: PILOT_FIXTURES.workspace.id,
    channelProfileId: PILOT_FIXTURES.channelProfile.id,
    actorId: PILOT_FIXTURES.owner.id,
    externalChannelId: expectedChannelId,
    encryptedAccessToken: accessCipher.encrypt(accessToken),
    ...(refresh ? { encryptedRefreshToken: refreshCipher.encrypt(refreshToken) } : {}),
    scopes,
    tokenExpiresAt: expiresAt,
    verifiedAt,
  };
}

test("atomically creates a verified connection, conservative capabilities and sanitized audit", async () => {
  const created = await repository.createVerified(input());
  const result = await pool.query<{
    external_channel_id: string;
    access_token_ciphertext: Buffer;
    access_token_key_version: string;
    access_token_iv: Buffer;
    access_token_auth_tag: Buffer;
    refresh_token_ciphertext: Buffer | null;
    refresh_token_key_version: string | null;
    scopes: string[];
    token_expires_at: Date;
    status: string;
    last_verified_at: Date;
    can_upload: boolean;
    can_set_thumbnail: boolean;
    can_schedule_public: boolean;
    daily_quota_snapshot: unknown;
    raw_metadata: unknown;
    verified_at: Date;
    action: string;
    after_summary: Record<string, unknown>;
  }>(
    `
      SELECT
        connection.external_channel_id,
        connection.access_token_ciphertext,
        connection.access_token_key_version,
        connection.access_token_iv,
        connection.access_token_auth_tag,
        connection.refresh_token_ciphertext,
        connection.refresh_token_key_version,
        connection.scopes,
        connection.token_expires_at,
        connection.status,
        connection.last_verified_at,
        capability.can_upload,
        capability.can_set_thumbnail,
        capability.can_schedule_public,
        capability.daily_quota_snapshot,
        capability.raw_metadata,
        capability.verified_at,
        audit.action,
        audit.after_summary
      FROM platform_connections connection
      JOIN channel_capabilities capability
        ON capability.platform_connection_id = connection.id
      JOIN audit_logs audit
        ON audit.resource_type = 'PLATFORM_CONNECTION'
       AND audit.resource_id = connection.id::text
      WHERE connection.id = $1
    `,
    [created.connectionId],
  );

  assert.equal(result.rowCount, 1);
  const row = result.rows[0]!;
  assert.equal(row.external_channel_id, expectedChannelId);
  assert.equal(row.access_token_key_version, "v1");
  assert.equal(row.access_token_iv.length, 12);
  assert.equal(row.access_token_auth_tag.length, 16);
  assert.equal(row.refresh_token_key_version, "v1");
  assert.deepEqual(row.scopes, scopes);
  assert.equal(row.token_expires_at.toISOString(), expiresAt.toISOString());
  assert.equal(row.last_verified_at.toISOString(), verifiedAt.toISOString());
  assert.equal(row.status, "ACTIVE");
  assert.equal(row.can_upload, false);
  assert.equal(row.can_set_thumbnail, false);
  assert.equal(row.can_schedule_public, false);
  assert.equal(row.daily_quota_snapshot, null);
  assert.equal(row.raw_metadata, null);
  assert.equal(row.verified_at.toISOString(), verifiedAt.toISOString());
  assert.equal(row.action, "YOUTUBE_CHANNEL_CONNECTION_VERIFIED");
  assert.deepEqual(row.after_summary, {
    accessTokenKeyVersion: "v1",
    externalChannelId: expectedChannelId,
    refreshTokenKeyVersion: "v1",
    refreshTokenPresent: true,
    scopes,
    status: "ACTIVE",
    tokenExpiresAt: expiresAt.toISOString(),
  });
  const serialized = JSON.stringify({
    access: row.access_token_ciphertext.toString("base64url"),
    refresh: row.refresh_token_ciphertext?.toString("base64url"),
    audit: row.after_summary,
  });
  assert.equal(serialized.includes(accessToken), false);
  assert.equal(serialized.includes(refreshToken), false);
});

test("persists an absent optional refresh token as a complete null envelope", async () => {
  const created = await repository.createVerified(input(false));
  const row = await pool.query<{
    refresh_token_ciphertext: Buffer | null;
    refresh_token_key_version: string | null;
    refresh_token_iv: Buffer | null;
    refresh_token_auth_tag: Buffer | null;
  }>(
    `
      SELECT refresh_token_ciphertext, refresh_token_key_version,
        refresh_token_iv, refresh_token_auth_tag
      FROM platform_connections
      WHERE id = $1
    `,
    [created.connectionId],
  );
  assert.deepEqual(row.rows[0], {
    refresh_token_ciphertext: null,
    refresh_token_key_version: null,
    refresh_token_iv: null,
    refresh_token_auth_tag: null,
  });
});

test("reauthorization upgrades the exact legacy connection without replacing FK or losing an omitted refresh token", async () => {
  const created = await repository.createVerified(input());
  await pool.query("UPDATE platform_connections SET scopes=$2::jsonb WHERE id=$1", [created.connectionId, JSON.stringify(scopes.slice(0, 2))]);
  const previous = await pool.query<{ refresh_token_ciphertext: Buffer; refresh_token_iv: Buffer; refresh_token_auth_tag: Buffer }>("SELECT refresh_token_ciphertext,refresh_token_iv,refresh_token_auth_tag FROM platform_connections WHERE id=$1", [created.connectionId]);
  const upgraded = await repository.createVerified(input(false));
  assert.deepEqual(upgraded, created);
  const after = await pool.query<{ scopes: string[]; refresh_token_ciphertext: Buffer; refresh_token_iv: Buffer; refresh_token_auth_tag: Buffer }>("SELECT scopes,refresh_token_ciphertext,refresh_token_iv,refresh_token_auth_tag FROM platform_connections WHERE id=$1", [created.connectionId]);
  assert.deepEqual(after.rows[0]?.scopes, scopes);
  assert.deepEqual(after.rows[0]?.refresh_token_ciphertext, previous.rows[0]?.refresh_token_ciphertext);
  assert.deepEqual(after.rows[0]?.refresh_token_iv, previous.rows[0]?.refresh_token_iv);
  assert.deepEqual(after.rows[0]?.refresh_token_auth_tag, previous.rows[0]?.refresh_token_auth_tag);
  const capabilities = await pool.query<{ id: string; can_set_thumbnail: boolean }>("SELECT id,can_set_thumbnail FROM channel_capabilities WHERE platform_connection_id=$1", [created.connectionId]);
  assert.equal(capabilities.rowCount, 1);
  assert.equal(capabilities.rows[0]?.id, created.capabilityId);
  assert.equal(capabilities.rows[0]?.can_set_thumbnail, false);
  const audit = await pool.query<{ action: string; before_summary: { scopes: string[] }; after_summary: { scopes: string[] } }>("SELECT action,before_summary,after_summary FROM audit_logs WHERE resource_id=$1 AND action='YOUTUBE_CHANNEL_METADATA_SCOPE_UPGRADED'", [created.connectionId]);
  assert.equal(audit.rowCount, 1);
  assert.deepEqual(audit.rows[0]?.before_summary.scopes, scopes.slice(0, 2));
  assert.deepEqual(audit.rows[0]?.after_summary.scopes, scopes);
});

test("preserves a historical 0042-shaped row while rejecting partial access metadata", async () => {
  const historicalId = "7b000000-0000-4000-8000-000000000001";
  await pool.query(
    `
      INSERT INTO platform_connections (
        id, workspace_id, channel_profile_id, platform,
        external_channel_id, access_token_ciphertext, scopes, status
      ) VALUES ($1, $2, $3, 'YOUTUBE', 'historical-channel', $4, $5::jsonb, 'ACTIVE')
    `,
    [
      historicalId,
      PILOT_FIXTURES.workspace.id,
      PILOT_FIXTURES.channelProfile.id,
      Buffer.from("historical-encrypted-access", "utf8"),
      JSON.stringify(scopes),
    ],
  );
  const preserved = await pool.query<{ access_token_key_version: string | null }>(
    "SELECT access_token_key_version FROM platform_connections WHERE id = $1",
    [historicalId],
  );
  assert.equal(preserved.rows[0]?.access_token_key_version, null);
  await assert.rejects(
    pool.query(
      "UPDATE platform_connections SET access_token_key_version = 'v1' WHERE id = $1",
      [historicalId],
    ),
  );
});

test("rolls back connection, capability and audit on conflicts or workspace mismatch", async () => {
  await repository.createVerified(input());
  await assert.rejects(repository.createVerified(input()));
  await assert.rejects(repository.createVerified({
    ...input(),
    workspaceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  }));

  const counts = await pool.query<{
    connections: string;
    capabilities: string;
    audits: string;
  }>(
    `
      SELECT
        (SELECT count(*) FROM platform_connections)::text AS connections,
        (SELECT count(*) FROM channel_capabilities)::text AS capabilities,
        (SELECT count(*) FROM audit_logs
          WHERE resource_type = 'PLATFORM_CONNECTION')::text AS audits
    `,
  );
  assert.deepEqual(counts.rows[0], {
    connections: "1",
    capabilities: "1",
    audits: "1",
  });
});

test("three-scope reauthentication preserves connection, capability and omitted refresh envelope",async()=>{
 const first=await repository.createVerified(input());
 const before=(await pool.query("SELECT * FROM platform_connections WHERE id=$1",[first.connectionId])).rows[0]!;
 const next={...input(false),verifiedAt:new Date(verifiedAt.getTime()+1000),tokenExpiresAt:new Date(expiresAt.getTime()+1000)};
 assert.deepEqual(await repository.createVerified(next),first);
 assert.deepEqual(await repository.createVerified(next),first); // Exact encrypted replay is a no-op.
 const after=(await pool.query("SELECT * FROM platform_connections WHERE id=$1",[first.connectionId])).rows[0]!;
 for(const name of ["id","workspace_id","channel_profile_id","external_channel_id","refresh_token_ciphertext","refresh_token_iv","refresh_token_auth_tag"])
  assert.deepEqual(after[name],before[name]);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM channel_capabilities WHERE platform_connection_id=$1",[first.connectionId])).rows[0]!.n,1);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM audit_logs WHERE resource_id=$1",[first.connectionId])).rows[0]!.n,2);
});
test("combined upgrade requires a new refresh credential and never manufactures Analytics authority",async()=>{
 const first=await repository.createVerified(input());
 const combined=[...scopes,"https://www.googleapis.com/auth/yt-analytics.readonly"];
 const next={...input(false),scopes:combined,verifiedAt:new Date(verifiedAt.getTime()+1000),tokenExpiresAt:new Date(expiresAt.getTime()+1000)};
 await assert.rejects(repository.createVerified(next));
 assert.deepEqual((await pool.query("SELECT scopes FROM platform_connections WHERE id=$1",[first.connectionId])).rows[0]!.scopes,scopes);
 assert.deepEqual(await repository.createVerified({...next,encryptedRefreshToken:refreshCipher.encrypt("synthetic-combined-refresh")}),first);
 const reader=new PostgresYoutubeAccessTokenEnvelopeReader(pool,false,["https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly"]);
 assert.ok(await reader.findActive({workspaceId:next.workspaceId,platformConnectionId:first.connectionId,occurredAt:next.verifiedAt}));
});
test("concurrent initial callbacks and later stale callbacks cannot create a second connection",async()=>{
 const next=input(),results=await Promise.allSettled([repository.createVerified(next),repository.createVerified(next)]);
 assert.equal(results.filter(r=>r.status==="fulfilled").length,2);
 const connection=(results[0] as PromiseFulfilledResult<{connectionId:string;capabilityId:string}>).value;
 assert.deepEqual((results[1] as PromiseFulfilledResult<unknown>).value,connection);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM platform_connections")).rows[0]!.n,1);
 const reauth={...input(),authorizationStartedAt:new Date(verifiedAt.getTime()+1000),
   verifiedAt:new Date(verifiedAt.getTime()+2000),tokenExpiresAt:new Date(expiresAt.getTime()+2000)};
 await repository.createVerified(reauth);
 await assert.rejects(repository.createVerified({...input(),authorizationStartedAt:verifiedAt,
   verifiedAt:new Date(verifiedAt.getTime()+3000),tokenExpiresAt:new Date(expiresAt.getTime()+3000)}));
});
test("expired credentials become durably EXPIRED; explicit concurrent refresh runs once and preserves refresh ciphertext",async()=>{
 const created=await repository.createVerified(input());
 const reader=new PostgresYoutubeAccessTokenEnvelopeReader(pool);
 assert.equal(await reader.findActive({workspaceId:PILOT_FIXTURES.workspace.id,platformConnectionId:created.connectionId,occurredAt:expiresAt}),null);
 assert.equal((await pool.query("SELECT status FROM platform_connections WHERE id=$1",[created.connectionId])).rows[0]!.status,"EXPIRED");
 const before=(await pool.query("SELECT refresh_token_ciphertext FROM platform_connections WHERE id=$1",[created.connectionId])).rows[0]!.refresh_token_ciphertext;
 const command={workspaceId:PILOT_FIXTURES.workspace.id,channelProfileId:PILOT_FIXTURES.channelProfile.id,
   platformConnectionId:created.connectionId,actorId:PILOT_FIXTURES.owner.id,
   correlationId:"95000000-0000-4000-8000-000000000099",occurredAt:expiresAt};
 let calls=0;
 const renew=async()=>{calls++;await new Promise(r=>setTimeout(r,20));return {kind:"REFRESHED" as const,
  encryptedAccessToken:accessCipher.encrypt("synthetic-renewed-access"),
  tokenExpiresAt:new Date(expiresAt.getTime()+3600000),verifiedAt:expiresAt};};
 const result=await Promise.all([repository.renewVerified(command,renew),repository.renewVerified(command,renew)]);
 assert.equal(calls,1);assert.equal(result.filter(r=>r.refreshed).length,1);
 assert.ok(result.every(r=>r.oauthState==="READY"));
 assert.deepEqual((await pool.query("SELECT refresh_token_ciphertext FROM platform_connections WHERE id=$1",[created.connectionId])).rows[0]!.refresh_token_ciphertext,before);
});
test("invalid_grant and 401 fence business reads; stale failures cannot overwrite a newer grant",async()=>{
 const created=await repository.createVerified(input());
 const reader=new PostgresYoutubeAccessTokenEnvelopeReader(pool);
 const access=await reader.findActive({workspaceId:PILOT_FIXTURES.workspace.id,platformConnectionId:created.connectionId,occurredAt:verifiedAt});
 assert.ok(access);
 const newInput={...input(),verifiedAt:new Date(verifiedAt.getTime()+1000),tokenExpiresAt:new Date(expiresAt.getTime()+1000)};
 await repository.createVerified(newInput);
 await reader.markReauthRequired({workspaceId:PILOT_FIXTURES.workspace.id,platformConnectionId:created.connectionId,
  encryptedAccessToken:access.encryptedAccessToken,occurredAt:newInput.verifiedAt});
 assert.equal((await pool.query("SELECT status FROM platform_connections WHERE id=$1",[created.connectionId])).rows[0]!.status,"ACTIVE");
 const current=await reader.findActive({workspaceId:PILOT_FIXTURES.workspace.id,platformConnectionId:created.connectionId,occurredAt:newInput.verifiedAt});
 assert.ok(current);
 await reader.markReauthRequired({workspaceId:PILOT_FIXTURES.workspace.id,platformConnectionId:created.connectionId,
  encryptedAccessToken:current.encryptedAccessToken,occurredAt:newInput.verifiedAt});
 assert.equal((await pool.query("SELECT status FROM platform_connections WHERE id=$1",[created.connectionId])).rows[0]!.status,"REVOKED");
 assert.equal(await reader.findActive({workspaceId:PILOT_FIXTURES.workspace.id,platformConnectionId:created.connectionId,occurredAt:newInput.verifiedAt}),null);
 await assert.rejects(repository.createVerified({...input(false),verifiedAt:new Date(verifiedAt.getTime()+2000),
  tokenExpiresAt:new Date(expiresAt.getTime()+2000)}));
 assert.deepEqual(await repository.createVerified({...input(),verifiedAt:new Date(verifiedAt.getTime()+3000),
  tokenExpiresAt:new Date(expiresAt.getTime()+3000)}),created);
 assert.equal((await pool.query("SELECT status FROM platform_connections WHERE id=$1",[created.connectionId])).rows[0]!.status,"ACTIVE");
});
test("refresh refusals persist reauth state once, reject foreign scope and preserve historical records",async()=>{
 const created=await repository.createVerified(input()), command={workspaceId:PILOT_FIXTURES.workspace.id,
  channelProfileId:PILOT_FIXTURES.channelProfile.id,platformConnectionId:created.connectionId,
  actorId:PILOT_FIXTURES.owner.id,correlationId:"95000000-0000-4000-8000-000000000099",occurredAt:expiresAt};
 let calls=0;
 const deny=async()=>{calls++;return {kind:"REAUTH_REQUIRED" as const,status:"REVOKED" as const};};
 await assert.rejects(repository.renewVerified({...command,workspaceId:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"},deny));
 await assert.rejects(repository.renewVerified({...command,channelProfileId:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"},deny));
 assert.equal(calls,0);
 assert.deepEqual(await repository.renewVerified(command,deny),{status:"REVOKED",oauthState:"NEEDS_REAUTH",refreshed:false});
 assert.deepEqual(await repository.renewVerified(command,deny),{status:"REVOKED",oauthState:"NEEDS_REAUTH",refreshed:false});
 assert.equal(calls,1);
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM platform_connections WHERE id=$1",[created.connectionId])).rows[0]!.n,1);
 const logs=JSON.stringify((await pool.query("SELECT before_summary,after_summary FROM audit_logs WHERE resource_id=$1",[created.connectionId])).rows);
 assert.doesNotMatch(logs,/synthetic-access|synthetic-refresh|ciphertext|auth_tag/);
});

test("missing refresh credential remains durably EXPIRED without provider calls",async()=>{
 const created=await repository.createVerified(input(false));let calls=0;
 const result=await repository.renewVerified({workspaceId:PILOT_FIXTURES.workspace.id,channelProfileId:PILOT_FIXTURES.channelProfile.id,
  platformConnectionId:created.connectionId,actorId:PILOT_FIXTURES.owner.id,correlationId:"95000000-0000-4000-8000-000000000099",occurredAt:expiresAt},
  async()=>{calls++;throw Error("must not call provider");});
 assert.deepEqual(result,{status:"EXPIRED",oauthState:"NEEDS_REAUTH",refreshed:false});
 assert.equal(calls,0);
 assert.equal((await pool.query("SELECT status FROM platform_connections WHERE id=$1",[created.connectionId])).rows[0]!.status,"EXPIRED");
});
test("successful refresh stores a returned replacement refresh token under the same connection",async()=>{
 const created=await repository.createVerified(input());
 const result=await repository.renewVerified({workspaceId:PILOT_FIXTURES.workspace.id,channelProfileId:PILOT_FIXTURES.channelProfile.id,
  platformConnectionId:created.connectionId,actorId:PILOT_FIXTURES.owner.id,correlationId:"95000000-0000-4000-8000-000000000099",occurredAt:expiresAt},
  async()=>({kind:"REFRESHED",encryptedAccessToken:accessCipher.encrypt("synthetic-replacement-access"),
   encryptedRefreshToken:refreshCipher.encrypt("synthetic-replacement-refresh"),verifiedAt:expiresAt,
   tokenExpiresAt:new Date(expiresAt.getTime()+3600000)}));
 assert.equal(result.refreshed,true);
 const row=(await pool.query("SELECT refresh_token_ciphertext,refresh_token_key_version,refresh_token_iv,refresh_token_auth_tag FROM platform_connections WHERE id=$1",[created.connectionId])).rows[0]!;
 assert.equal(refreshCipher.decrypt({schemaVersion:"youtube-refresh-token-envelope.v1",keyVersion:row.refresh_token_key_version,
  ciphertext:row.refresh_token_ciphertext.toString("base64url"),iv:row.refresh_token_iv.toString("base64url"),authTag:row.refresh_token_auth_tag.toString("base64url")}),"synthetic-replacement-refresh");
});

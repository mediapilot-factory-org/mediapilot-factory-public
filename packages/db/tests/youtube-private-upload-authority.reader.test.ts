import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type { Pool } from "pg";

import { PostgresYoutubeAccessTokenEnvelopeReader } from "../src/youtube/postgres-youtube-private-upload-authority.reader.js";

const readonlyScope = "https://www.googleapis.com/auth/youtube.readonly";
const uploadScope = "https://www.googleapis.com/auth/youtube.upload";
const metadataScope = "https://www.googleapis.com/auth/youtube.force-ssl";
const now = new Date("2099-10-07T12:00:00.000Z");

function reader(row: Record<string, unknown> | null, requireMetadataScope = false) {
  return new PostgresYoutubeAccessTokenEnvelopeReader({
    async query() {
      return row === null
        ? { rowCount: 0, rows: [] }
        : { rowCount: 1, rows: [row] };
    },
  } as unknown as Pool, requireMetadataScope);
}

function validRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "95000000-0000-4000-8000-000000000004",
    access_token_ciphertext: Buffer.from("encrypted-access-token-sentinel"),
    access_token_key_version: "v1",
    access_token_iv: Buffer.alloc(12, 1),
    access_token_auth_tag: Buffer.alloc(16, 2),
    scopes: [readonlyScope, uploadScope],
    token_expires_at: new Date("2099-10-07T13:00:00.000Z"),
    ...overrides,
  };
}

test("reads only a complete unexpired access-token envelope with both exact scopes", async () => {
  const result = await reader(validRow({ scopes: [uploadScope, readonlyScope] })).findActive({
    workspaceId: "95000000-0000-4000-8000-000000000001",
    platformConnectionId: "95000000-0000-4000-8000-000000000004",
    occurredAt: now,
  });

  assert.ok(result);
  assert.equal(result.encryptedAccessToken.keyVersion, "v1");
  assert.equal(JSON.stringify(result).includes("encrypted-access-token-sentinel"), false);
});

test("fails closed for absent, under-scoped, expired, or malformed token authority", async () => {
  for (const row of [
    null,
    validRow({ scopes: [readonlyScope] }),
    validRow({ scopes: [readonlyScope, uploadScope, "extra"] }),
    validRow({ token_expires_at: now }),
    validRow({ access_token_iv: Buffer.alloc(11) }),
    validRow({ access_token_key_version: "bad key version" }),
  ]) {
    assert.equal(await reader(row).findActive({
      workspaceId: "95000000-0000-4000-8000-000000000001",
      platformConnectionId: "95000000-0000-4000-8000-000000000004",
      occurredAt: now,
    }), null);
  }
});

test("upload readers preserve legacy grants and accept only the exact metadata scope extension", async () => {
  for (const scopes of [[readonlyScope, uploadScope], [metadataScope, uploadScope, readonlyScope]]) {
    assert.ok(await reader(validRow({ scopes })).findActive({ workspaceId: "workspace", platformConnectionId: "connection", occurredAt: now }));
  }
  for (const scopes of [[readonlyScope, uploadScope, metadataScope, "extra"], [readonlyScope, uploadScope, uploadScope], [readonlyScope, metadataScope]]) {
    assert.equal(await reader(validRow({ scopes })).findActive({ workspaceId: "workspace", platformConnectionId: "connection", occurredAt: now }), null);
  }
});

test("metadata readers reject legacy grants before returning any credential envelope", async () => {
  const input = { workspaceId: "workspace", platformConnectionId: "connection", occurredAt: now };
  assert.equal(await reader(validRow(), true).findActive(input), null);
  assert.ok(await reader(validRow({ scopes: [readonlyScope, uploadScope, metadataScope] }), true).findActive(input));
});

test("QC authority query reuses the audited durable gate without inventing a new QC concept", async () => {
  const source = await readFile(
    new URL("../src/youtube/postgres-youtube-private-upload-authority.reader.ts", import.meta.url),
    "utf8",
  );

  for (const authority of [
    "story.status = 'APPROVED'",
    "artifact.artifact_type = 'VIDEO_MASTER'",
    "artifact.status = 'READY'",
    "artifact.metadata ->> 'storageArtifactId' = 'final-media-video-v1'",
    "evidence.final_media_object_key = artifact.object_key",
    "evidence.final_media_sha256 = artifact.sha256",
    "evidence.final_media_bytes = artifact.size_bytes",
    "decision.decision = 'APPROVE'",
    "decision.quality_control_report IS NOT NULL",
    "production.status = 'COMPLETED'",
  ]) {
    assert.equal(source.includes(authority), true, `missing authority: ${authority}`);
  }
  assert.match(source, /assertQualityControlReportMatchesProductionRunV1/u);
  assert.match(source, /report\.verdict === "FAIL"/u);
});

test("combined Analytics grant remains usable for upload and metadata without accepting extra privileges", async () => {
  const scopes = [readonlyScope, uploadScope, metadataScope, "https://www.googleapis.com/auth/yt-analytics.readonly"];
  const input = { workspaceId: "workspace", platformConnectionId: "connection", occurredAt: now };
  assert.ok(await reader(validRow({ scopes })).findActive(input));
  assert.ok(await reader(validRow({ scopes }), true).findActive(input));
  assert.equal(await reader(validRow({ scopes: [...scopes, "https://www.googleapis.com/auth/yt-analytics-monetary.readonly"] })).findActive(input), null);
});
test("Analytics reader rejects excessive grants even when required read scopes are present", async () => {
  const r = new PostgresYoutubeAccessTokenEnvelopeReader({
    async query() { return {rowCount:1, rows:[validRow({scopes:[readonlyScope, uploadScope, metadataScope,
      "https://www.googleapis.com/auth/yt-analytics.readonly", "https://www.googleapis.com/auth/youtube"]})]}; },
  } as unknown as Pool, false, [readonlyScope, "https://www.googleapis.com/auth/yt-analytics.readonly"]);
  assert.equal(await r.findActive({workspaceId:"workspace", platformConnectionId:"connection", occurredAt:now}), null);
});

test("Data-only connections do not acquire Analytics and Analytics-only grants do not acquire upload",async()=>{
 const input={workspaceId:"workspace",platformConnectionId:"connection",occurredAt:now};
 for(const scopes of [[readonlyScope,uploadScope,metadataScope],[readonlyScope,"https://www.googleapis.com/auth/yt-analytics.readonly"]]){
  const analytics=new PostgresYoutubeAccessTokenEnvelopeReader({async query(){return {rowCount:1,rows:[validRow({scopes})]};}} as unknown as Pool,
   false,[readonlyScope,"https://www.googleapis.com/auth/yt-analytics.readonly"]);
  assert.equal((await analytics.findActive(input))!==null,scopes.includes("https://www.googleapis.com/auth/yt-analytics.readonly"));
 }
 assert.equal(await reader(validRow({scopes:[readonlyScope,"https://www.googleapis.com/auth/yt-analytics.readonly"]})).findActive(input),null);
});

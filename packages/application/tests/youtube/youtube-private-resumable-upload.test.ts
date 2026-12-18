import { youtubeUploadMetadataHash } from "../../src/youtube/youtube-approved-upload.js";
import {withSyntheticDisclosure} from "../../../domain/tests/synthetic-disclosure-fixture.js";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import { YoutubeAccessTokenCipher } from "../../src/youtube/youtube-access-token.js";
import {
  YOUTUBE_UPLOAD_CHUNK_BYTES,
  YoutubePrivateResumableUpload,
  YoutubeResumableUploadProviderError,
  type YoutubeResumableUploadProvider,
} from "../../src/youtube/youtube-private-resumable-upload.js";
import type { YoutubePrivateUploadAuthority } from "../../src/youtube/youtube-private-upload-authority.js";
import { YoutubeResumableSessionUriCipher } from "../../src/youtube/youtube-resumable-session-uri.js";
import type {
  ReserveYoutubeResumableUploadSessionInput,
  YoutubeResumableUploadSession,
  YoutubeResumableUploadSessionRepository,
} from "../../src/youtube/youtube-resumable-upload-session.js";

const ids = Object.freeze({
  workspace: "95000000-0000-4000-8000-000000000001",
  production: "95000000-0000-4000-8000-000000000002",
  artifact: "95000000-0000-4000-8000-000000000003",
  connection: "95000000-0000-4000-8000-000000000004",
  step: "95000000-0000-4000-8000-000000000005",
  session: "95000000-0000-4000-8000-000000000006",
});
const totalBytes = YOUTUBE_UPLOAD_CHUNK_BYTES + 1234;
const occurredAt = new Date("2099-10-07T12:00:00.000Z");
const keyRing = {
  activeKeyVersion: "v1",
  keys: { v1: Buffer.alloc(32, 97).toString("base64url") },
} as const;
const accessCipher = new YoutubeAccessTokenCipher(keyRing);
const sessionCipher = new YoutubeResumableSessionUriCipher(keyRing);
const accessToken = "synthetic-access-token-sentinel";
const sessionUri = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=session-secret";

const authority: YoutubePrivateUploadAuthority = Object.freeze(withSyntheticDisclosure({
  workspaceId: ids.workspace,
  productionRunId: ids.production,
  artifactId: ids.artifact,
  platformConnectionId: ids.connection,
  storyTitle: "Titre approuvé",
  uploadMetadata:{schemaVersion:"youtube-approved-upload.v2" as const,approvalId:"95000000-0000-4000-8000-000000000099",contentHash:"b".repeat(64),title:"Titre approuvé",description:"Description approuvée",privacyStatus:"private" as const},
  objectKey: "workspaces/w/production/p/final-media.mp4",
  artifactSha256: "a".repeat(64),
  totalBytes,
}));

function session(status: YoutubeResumableUploadSession["status"]): YoutubeResumableUploadSession {
  const active = status === "ACTIVE" || status === "RESULT_UNKNOWN";
  const terminal = status === "COMPLETED" || status === "EXPIRED" || status === "FAILED";
  return Object.freeze({
    id: ids.session,
    stepRunId: ids.step,
    workspaceId: ids.workspace,
    productionRunId: ids.production,
    artifactId: ids.artifact,
    platformConnectionId: ids.connection,
    objectKey: authority.objectKey,
    artifactSha256: authority.artifactSha256,
    totalBytes,
    encryptedSessionUri: active ? sessionCipher.encrypt(sessionUri) : null,
    nextByteOffset: status === "COMPLETED" ? totalBytes : 0,
    status,
    externalVideoId: status === "COMPLETED" ? "abc123_DEF-" : null,
    createdAt: occurredAt,
    updatedAt: occurredAt,
    terminalAt: terminal ? occurredAt : null,
    version: 1,
  });
}

class MemorySessions implements YoutubeResumableUploadSessionRepository {
  public value: YoutubeResumableUploadSession | null;
  public readonly events: string[];

  public constructor(value: YoutubeResumableUploadSession | null, events: string[]) {
    this.value = value;
    this.events = events;
  }

  public async reserve(input: ReserveYoutubeResumableUploadSessionInput) {
    this.events.push("reserve");
    if (this.value !== null) return { outcome: "EXISTING" as const, session: this.value };
    this.value = Object.freeze({
      ...session("RESERVED"),
      stepRunId: input.stepRunId,
      workspaceId: input.workspaceId,
      productionRunId: input.productionRunId,
      artifactId: input.artifactId,
      platformConnectionId: input.platformConnectionId,
      objectKey: input.objectKey,
      artifactSha256: input.artifactSha256,
      totalBytes: input.totalBytes,
      uploadMetadataHash: input.uploadMetadataHash ?? null,
      createdAt: input.occurredAt,
      updatedAt: input.occurredAt,
    });
    return { outcome: "CREATED" as const, session: this.value };
  }

  public async findByStepRun() { return this.value; }

  public async activate(input: Parameters<YoutubeResumableUploadSessionRepository["activate"]>[0]) {
    this.events.push("activate");
    assert.notEqual(input.encryptedSessionUri.ciphertext, sessionUri);
    assert.equal(JSON.stringify(input.encryptedSessionUri).includes(sessionUri), false);
    return this.change({ status: "ACTIVE", encryptedSessionUri: input.encryptedSessionUri }, input.occurredAt);
  }

  public async confirmOffset(input: Parameters<YoutubeResumableUploadSessionRepository["confirmOffset"]>[0]) {
    return this.change({ nextByteOffset: input.nextByteOffset }, input.occurredAt);
  }

  public async markResultUnknown(input: Parameters<YoutubeResumableUploadSessionRepository["markResultUnknown"]>[0]) {
    this.events.push("unknown");
    return this.change({ status: "RESULT_UNKNOWN" }, input.occurredAt);
  }

  public async complete(input: Parameters<YoutubeResumableUploadSessionRepository["complete"]>[0]) {
    return this.change({
      status: "COMPLETED",
      encryptedSessionUri: null,
      nextByteOffset: totalBytes,
      externalVideoId: input.externalVideoId,
      terminalAt: input.occurredAt,
    }, input.occurredAt);
  }

  public async expire(input: Parameters<YoutubeResumableUploadSessionRepository["expire"]>[0]) {
    this.events.push("expire");
    return this.change({ status: "EXPIRED", encryptedSessionUri: null, terminalAt: input.occurredAt }, input.occurredAt);
  }

  public async fail(input: Parameters<YoutubeResumableUploadSessionRepository["fail"]>[0]) {
    this.events.push("fail");
    return this.change({ status: "FAILED", encryptedSessionUri: null, terminalAt: input.occurredAt }, input.occurredAt);
  }

  private change(values: Partial<YoutubeResumableUploadSession>, at: Date): YoutubeResumableUploadSession {
    assert.ok(this.value);
    this.value = Object.freeze({ ...this.value, ...values, updatedAt: at, version: this.value.version + 1 });
    return this.value;
  }
}

function harness(input: Readonly<{
  existing?: YoutubeResumableUploadSession | null;
  authority?: YoutubePrivateUploadAuthority | null;
  provider?: YoutubeResumableUploadProvider;
}> = {}) {
  const events: string[] = [];
  const ranges: Array<readonly [number, number]> = [];
  let cleaned = 0;
  const sessions = new MemorySessions(input.existing ?? null, events);
  const provider = input.provider ?? {
    async initialize(request) {
      events.push("init");
      assert.equal(request.title, authority.storyTitle);
      assert.equal(request.privacyStatus, "private");
      assert.equal(request.containsSyntheticMedia,false);
      assert.equal(request.accessToken, accessToken);
      return { kind: "ACTIVE" as const, sessionUri };
    },
    async probe() {
      events.push("probe");
      return { kind: "INCOMPLETE" as const, nextByteOffset: 0 };
    },
    async uploadChunk(request) {
      events.push("chunk");
      return request.endByte + 1 === totalBytes
        ? { kind: "COMPLETED" as const, videoId: "abc123_DEF-" }
        : { kind: "INCOMPLETE" as const, nextByteOffset: request.endByte + 1 };
    },
  } satisfies YoutubeResumableUploadProvider;
  const upload = new YoutubePrivateResumableUpload(
    { async findForUpload() { return input.authority === undefined ? authority : input.authority; } },
    { async markReauthRequired(input) { assert.equal(input.workspaceId,ids.workspace); assert.equal(input.platformConnectionId,ids.connection);
        assert.equal(accessCipher.decrypt(input.encryptedAccessToken),accessToken);events.push("reauth-required"); },
      async findActive() { return Object.freeze({ platformConnectionId: ids.connection, encryptedAccessToken: accessCipher.encrypt(accessToken), tokenExpiresAt: new Date("2099-10-07T13:00:00.000Z") }); } },
    accessCipher,
    sessionCipher,
    sessions,
    provider,
    {
      async materialize(expected) {
        events.push("materialize");
        assert.equal(expected.objectKey, authority.objectKey);
        return Object.freeze({
          sizeBytes: authority.totalBytes,
          sha256: authority.artifactSha256,
          openRange(startByte: number, endByte: number) {
            ranges.push([startByte, endByte]);
            return Readable.from([Buffer.from("synthetic-stream-fragment")]);
          },
          async cleanup() { cleaned += 1; },
        });
      },
    },
    { now: () => occurredAt, sleep: async () => undefined },
  );
  return { upload, sessions, events, ranges, cleaned: () => cleaned };
}

const command = Object.freeze({
  stepRunId: ids.step,
  workspaceId: ids.workspace,
  productionRunId: ids.production,
  platformConnectionId: ids.connection,
  signal: new AbortController().signal,
});

test("denies missing QC authority before reservation or provider access", async (context) => {
  for (const missingCondition of [
    "evidence absent",
    "quality report FAIL",
    "artifact non READY",
    "decision non APPROVE",
  ]) {
    await context.test(missingCondition, async () => {
      const target = harness({ authority: null });
      await assert.rejects(target.upload.execute(command), (error: unknown) =>
        error instanceof Error && "code" in error && error.code === "YOUTUBE_UPLOAD_QC_AUTHORITY_INVALID");
      assert.deepEqual(target.events, []);
    });
  }
});

test("reserves before one private initialization and streams fixed aligned chunks", async () => {
  const target = harness();
  const result = await target.upload.execute(command);

  assert.deepEqual(result, { status: "COMPLETED", videoId: "abc123_DEF-" });
  assert.deepEqual(target.events, ["reserve", "init", "activate", "materialize", "chunk", "chunk"]);
  assert.deepEqual(target.ranges, [
    [0, YOUTUBE_UPLOAD_CHUNK_BYTES - 1],
    [YOUTUBE_UPLOAD_CHUNK_BYTES, totalBytes - 1],
  ]);
  assert.equal(target.cleaned(), 1);
  assert.equal(target.sessions.value?.status, "COMPLETED");
  assert.equal(target.sessions.value?.encryptedSessionUri, null);
});

test("never initializes an existing RESERVED row and makes ambiguity durable", async () => {
  const target = harness({ existing: session("RESERVED") });
  await assert.rejects(target.upload.execute(command), (error: unknown) =>
    error instanceof Error && "code" in error && error.code === "YOUTUBE_UPLOAD_RESULT_UNKNOWN");
  assert.deepEqual(target.events, ["reserve", "unknown"]);
  assert.equal(target.sessions.value?.status, "RESULT_UNKNOWN");
});

test("marks an ambiguous initialization RESULT_UNKNOWN without a second POST", async () => {
  let initCalls = 0;
  const target = harness({ provider: {
    async initialize() {
      initCalls += 1;
      throw new YoutubeResumableUploadProviderError({
        code: "YOUTUBE_UPLOAD_RESULT_UNKNOWN",
        message: "YouTube upload result is unknown.",
        retryable: false,
        resultUnknown: true,
      });
    },
    async probe() { throw new Error("unexpected probe"); },
    async uploadChunk() { throw new Error("unexpected chunk"); },
  } });

  await assert.rejects(target.upload.execute(command), (error: unknown) =>
    error instanceof Error && "code" in error && error.code === "YOUTUBE_UPLOAD_RESULT_UNKNOWN");
  assert.equal(initCalls, 1);
  assert.equal(target.sessions.value?.status, "RESULT_UNKNOWN");
  assert.equal(target.sessions.value?.encryptedSessionUri, null);
});

test("probes an ACTIVE replay and resumes the same session from the confirmed offset", async () => {
  const calls: string[] = [];
  const target = harness({ existing: session("ACTIVE"), provider: {
    async initialize() { throw new Error("must not initialize"); },
    async probe(request) {
      calls.push(request.sessionUri);
      return { kind: "INCOMPLETE", nextByteOffset: YOUTUBE_UPLOAD_CHUNK_BYTES } as const;
    },
    async uploadChunk(request) {
      calls.push(request.sessionUri);
      assert.equal(request.startByte, YOUTUBE_UPLOAD_CHUNK_BYTES);
      return { kind: "COMPLETED", videoId: "abc123_DEF-" } as const;
    },
  } });

  const result = await target.upload.execute(command);
  assert.deepEqual(result, { status: "COMPLETED", videoId: "abc123_DEF-" });
  assert.deepEqual(calls, [sessionUri, sessionUri]);
  assert.deepEqual(target.ranges, [[YOUTUBE_UPLOAD_CHUNK_BYTES, totalBytes - 1]]);
});

test("expires 404/410 sessions, clears the URI, and does not reinitialize", async () => {
  const target = harness({ existing: session("ACTIVE"), provider: {
    async initialize() { throw new Error("must not initialize"); },
    async probe() { return { kind: "EXPIRED" } as const; },
    async uploadChunk() { throw new Error("must not upload"); },
  } });

  await assert.rejects(target.upload.execute(command), (error: unknown) =>
    error instanceof Error && "code" in error && error.code === "YOUTUBE_UPLOAD_SESSION_EXPIRED");
  assert.equal(target.sessions.value?.status, "EXPIRED");
  assert.equal(target.sessions.value?.encryptedSessionUri, null);
});

test("probes before retrying an ambiguous ACTIVE chunk and keeps retries bounded", async () => {
  let probes = 0;
  let chunks = 0;
  const target = harness({ existing: session("ACTIVE"), provider: {
    async initialize() { throw new Error("must not initialize"); },
    async probe() {
      probes += 1;
      return { kind: "INCOMPLETE", nextByteOffset: 0 } as const;
    },
    async uploadChunk() {
      chunks += 1;
      if (chunks === 1) throw new YoutubeResumableUploadProviderError({
        code: "YOUTUBE_UPLOAD_TRANSIENT",
        message: "YouTube upload transport is temporarily unavailable.",
        retryable: true,
        resultUnknown: true,
      });
      return { kind: "COMPLETED", videoId: "abc123_DEF-" } as const;
    },
  } });

  assert.deepEqual(await target.upload.execute(command), { status: "COMPLETED", videoId: "abc123_DEF-" });
  assert.equal(probes, 2);
  assert.equal(chunks, 2);
});

test("keeps an ACTIVE URI for reauthentication and final-result ambiguity", async () => {
  const reauth = harness({ existing: session("ACTIVE"), provider: {
    async initialize() { throw new Error("must not initialize"); },
    async probe() { throw new YoutubeResumableUploadProviderError({ code: "YOUTUBE_OAUTH_REAUTH_REQUIRED", message: "YouTube OAuth reauthentication is required.", retryable: false, resultUnknown: false }); },
    async uploadChunk() { throw new Error("must not upload"); },
  } });
  await assert.rejects(reauth.upload.execute(command), (error: unknown) => error instanceof Error && "code" in error && error.code === "YOUTUBE_OAUTH_REAUTH_REQUIRED");
  assert.equal(reauth.events.filter(e=>e==="reauth-required").length,1);
  assert.equal(reauth.sessions.value?.status, "ACTIVE");
  assert.ok(reauth.sessions.value?.encryptedSessionUri);

  const ambiguous = harness({ provider: {
    async initialize() { return { kind: "ACTIVE", sessionUri } as const; },
    async probe() { return { kind: "INCOMPLETE", nextByteOffset: 0 } as const; },
    async uploadChunk() { throw new YoutubeResumableUploadProviderError({ code: "YOUTUBE_UPLOAD_RESULT_UNKNOWN", message: "YouTube upload result is unknown.", retryable: false, resultUnknown: true }); },
  } });
  await assert.rejects(ambiguous.upload.execute(command), (error: unknown) => error instanceof Error && "code" in error && error.code === "YOUTUBE_UPLOAD_RESULT_UNKNOWN");
  assert.equal(ambiguous.sessions.value?.status, "RESULT_UNKNOWN");
  assert.ok(ambiguous.sessions.value?.encryptedSessionUri);
});

test("clears an ACTIVE URI when a certain provider failure becomes terminal", async () => {
  const target = harness({ existing: session("ACTIVE"), provider: {
    async initialize() { throw new Error("must not initialize"); },
    async probe() {
      throw new YoutubeResumableUploadProviderError({
        code: "YOUTUBE_UPLOAD_FAILED",
        message: "YouTube upload failed.",
        retryable: false,
        resultUnknown: false,
      });
    },
    async uploadChunk() { throw new Error("must not upload"); },
  } });

  await assert.rejects(target.upload.execute(command), (error: unknown) =>
    error instanceof Error && "code" in error && error.code === "YOUTUBE_UPLOAD_FAILED");
  assert.equal(target.sessions.value?.status, "FAILED");
  assert.equal(target.sessions.value?.encryptedSessionUri, null);
});

test("S11-005 reconciles a retained RESULT_UNKNOWN URI before resuming", async () => {
  const calls: string[] = [];
  const target = harness({ existing: session("RESULT_UNKNOWN"), provider: {
    async initialize() { calls.push("init"); throw new Error("must not initialize"); },
    async probe() { calls.push("probe"); return { kind: "INCOMPLETE", nextByteOffset: YOUTUBE_UPLOAD_CHUNK_BYTES } as const; },
    async uploadChunk(request) {
      calls.push("chunk");
      assert.equal(request.startByte, YOUTUBE_UPLOAD_CHUNK_BYTES);
      return { kind: "COMPLETED", videoId: "abc123_DEF-" } as const;
    },
  } });
  assert.deepEqual(await target.upload.reconcile(command), { status: "COMPLETED", videoId: "abc123_DEF-" });
  assert.deepEqual(calls, ["probe", "chunk"]);
});

test("S11-005 confirms a crash after final upload by probing without another chunk", async () => {
  const target = harness({ existing: session("RESULT_UNKNOWN"), provider: {
    async initialize() { throw new Error("must not initialize"); },
    async probe() { return { kind: "COMPLETED", videoId: "abc123_DEF-" } as const; },
    async uploadChunk() { throw new Error("must not upload"); },
  } });
  assert.deepEqual(await target.upload.reconcile(command), { status: "COMPLETED", videoId: "abc123_DEF-" });
  assert.equal(target.sessions.value?.status, "COMPLETED");
});

test("S11-005 keeps a missing URI blocked without any external call", async () => {
  const target = harness({ existing: { ...session("RESULT_UNKNOWN"), encryptedSessionUri: null } });
  await assert.rejects(target.upload.reconcile(command), (e: unknown) =>
    e instanceof Error && "code" in e && e.code === "YOUTUBE_UPLOAD_RESULT_UNKNOWN");
  assert.deepEqual(target.events, ["reserve"]);
});

test("S11-005 rejects an incoherent reconciliation offset and preserves uncertainty", async () => {
  const target = harness({ existing: session("RESULT_UNKNOWN"), provider: {
    async initialize() { throw new Error("must not initialize"); },
    async probe() { return { kind: "INCOMPLETE", nextByteOffset: totalBytes + 1 } as const; },
    async uploadChunk() { throw new Error("must not upload"); },
  } });
  await assert.rejects(target.upload.reconcile(command));
  assert.equal(target.sessions.value?.status, "RESULT_UNKNOWN");
});

test("S11-005 probes legacy transport without replaying unproven channel content", async () => {
  const target = harness({ existing: session("RESULT_UNKNOWN"), provider: {
    async initialize() { throw new Error("must not initialize"); },
    async probe() { return {kind:"INCOMPLETE",nextByteOffset:0} as const; },
    async uploadChunk() { assert.fail("unproven legacy channel must never receive content"); },
  } });
  await assert.rejects(target.upload.reconcile({...command, probeOnly:true}));
  assert.equal(target.sessions.value?.status, "RESULT_UNKNOWN");
});

test("forbidden/quota 403 remains blocked without invalidating a valid connection",async()=>{
 const h=harness({existing:session("ACTIVE"),provider:{
  async initialize(){throw Error("must not initialize");},
  async probe(){throw new YoutubeResumableUploadProviderError({code:"YOUTUBE_OAUTH_REAUTH_REQUIRED",message:"Forbidden.",retryable:false,resultUnknown:false,credentialRejected:false});},
  async uploadChunk(){throw Error("must not upload");}}});
 await assert.rejects(h.upload.execute(command),{code:"YOUTUBE_OAUTH_REAUTH_REQUIRED"});
 assert.equal(h.events.includes("reauth-required"),false);assert.equal(h.sessions.value?.status,"ACTIVE");
});

for(const stage of ["initialize","chunk"] as const)for(const credentialRejected of [true,false])
test("only rejected credentials are fenced during "+stage+": "+credentialRejected,async()=>{
 const reject=()=>{throw new YoutubeResumableUploadProviderError({code:"YOUTUBE_OAUTH_REAUTH_REQUIRED",
  message:"Authorization unavailable.",retryable:false,resultUnknown:false,credentialRejected});};
 const h=harness({existing:stage==="chunk"?session("ACTIVE"):null,provider:{
  async initialize(){return reject();},async probe(){return {kind:"INCOMPLETE",nextByteOffset:0};},async uploadChunk(){return reject();}}});
 await assert.rejects(h.upload.execute(command),{code:"YOUTUBE_OAUTH_REAUTH_REQUIRED"});
 assert.equal(h.events.filter(e=>e==="reauth-required").length,credentialRejected?1:0);
 assert.equal(h.events.includes("init"),false);
});

test("G05 denies a new initialization with no approved metadata",async()=>{
  const without={...authority}; delete (without as {uploadMetadata?:unknown}).uploadMetadata;
  const h=harness({authority:without});
  await assert.rejects(h.upload.execute(command),{code:"YOUTUBE_METADATA_APPROVAL_INVALID"});
  assert.equal(h.events.includes("init"),false);assert.equal(h.sessions.value,null);
});
test("G05 transport sends only approved title description and visibility",async()=>{
  for(const privacyStatus of ["private","unlisted","public"] as const){
    const selected={...authority,uploadMetadata:{...authority.uploadMetadata!,title:"Titre utilisateur",description:"Description choisie 🎬",privacyStatus}};
    let initializations=0;
    const h=harness({authority:selected,provider:{
      async initialize(input){initializations++;assert.equal(input.title,selected.uploadMetadata.title);assert.equal(input.description,selected.uploadMetadata.description);assert.equal(input.privacyStatus,privacyStatus);return {kind:"ACTIVE" as const,sessionUri};},
      async probe(){return {kind:"INCOMPLETE" as const,nextByteOffset:0};},
      async uploadChunk(){return {kind:"COMPLETED" as const,videoId:"abc123_DEF-"};},
    }});
    await h.upload.execute(command);assert.equal(initializations,1);
    assert.equal(h.sessions.value?.uploadMetadataHash,youtubeUploadMetadataHash(selected.uploadMetadata));
    await h.upload.execute(command);assert.equal(initializations,1);
  }
});
test("G05 metadata changed after reservation conflicts without another initial POST",async()=>{
  const oldHash=youtubeUploadMetadataHash(authority.uploadMetadata!);
  const existing={...session("ACTIVE"),uploadMetadataHash:oldHash};
  const changed={...authority,uploadMetadata:{...authority.uploadMetadata!,contentHash:"c".repeat(64)}};
  const h=harness({existing,authority:changed});
  await assert.rejects(h.upload.execute(command),{code:"YOUTUBE_METADATA_APPROVAL_CONFLICT"});
  assert.equal(h.events.includes("init"),false);assert.equal(h.events.includes("probe"),false);
});
test("G05 old unbound RESERVED transport is never initialized again",async()=>{
  const without={...authority};delete (without as {uploadMetadata?:unknown}).uploadMetadata;
  const h=harness({existing:session("RESERVED"),authority:without});
  await assert.rejects(h.upload.execute(command),{code:"YOUTUBE_UPLOAD_RESULT_UNKNOWN"});
  assert.equal(h.events.includes("init"),false);
});

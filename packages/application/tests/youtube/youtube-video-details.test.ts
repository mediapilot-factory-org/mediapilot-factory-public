import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { YoutubeVideoDetails } from "../../src/youtube/youtube-video-details.js";
import { YoutubeAccessTokenCipher } from "../../src/youtube/youtube-access-token.js";
import { StepExecutionError } from "../../src/workflow/step-retry-policy.js";
import type { YoutubeRemoteVideoDetails, YoutubeVideoDetailsAuthority, YoutubeVideoDetailsPhase, YoutubeVideoDetailsRepository, YoutubeVideoDetailsStore } from "../../src/youtube/youtube-video-details.contracts.js";
import { detailsAuthority, detailsNow, testPng } from "./youtube-video-details.fixture.js";
import { thumbnailRequest } from "../../../domain/tests/thumbnail-fixture.js";

function harness(options: { authority?: (value: YoutubeVideoDetailsAuthority) => YoutubeVideoDetailsAuthority | null; missingToken?: boolean; tokenExpired?: boolean; mediaFailure?: boolean; badPng?: boolean; remote?: Partial<YoutubeRemoteVideoDetails>; metadataTimeout?: boolean; thumbnailTimeout?: boolean; hold?: Promise<void>; phase?: YoutubeVideoDetailsPhase; driftAt?: number; noThumbnailReadback?: boolean; categoryDrift?: boolean; imageMismatch?: boolean; reauth?:"read"|"metadata"|"thumbnail" } = {}) {
  const authority = detailsAuthority();
  let phase: YoutubeVideoDetailsPhase | null = options.phase ?? null;
  let locked = false;
  let reads = 0;
  const events: string[] = [];
  let video: YoutubeRemoteVideoDetails = { videoId: authority.videoId, channelId: authority.externalChannelId, privacyStatus: "private", containsSyntheticMedia:false, etag: "etag", snippet: { title: "Initial title", description: "", tags: [], categoryId: "28", defaultLanguage: "fr" }, thumbnailUrls: [], ...options.remote };
  const repository: YoutubeVideoDetailsRepository = {
    async reserve(input) { events.push("reserve"); phase ??= "RESERVED"; return { phase, operationKey: input.operationKey }; },
    async transition(input) { assert.equal(phase, input.from); events.push(input.to); phase = input.to; },
  };
  const store: YoutubeVideoDetailsStore = { async withExclusive(_a, operation) {
    if (locked) throw new StepExecutionError({ code: "YOUTUBE_PUBLICATION_BUSY", classification: "TRANSIENT", message: "Busy." });
    locked = true; try { return await operation(repository, new AbortController().signal); } finally { locked = false; }
  } };
  const cipher = new YoutubeAccessTokenCipher({ activeKeyVersion: "v1", keys: { v1: Buffer.alloc(32, 71).toString("base64url") } });
  const engine = new YoutubeVideoDetails({ async findForDetails() {
    reads++;
    if (options.driftAt !== undefined && reads >= options.driftAt) return { ...authority, scriptOutputHash: "c".repeat(64) };
    return options.authority ? options.authority(authority) : authority;
  } }, store, { async markReauthRequired(input) {assert.equal(input.workspaceId,authority.workspaceId);assert.equal(cipher.decrypt(input.encryptedAccessToken),"synthetic-access");events.push("reauth-required");}, async findActive() { return options.missingToken ? null : { platformConnectionId: "connection", encryptedAccessToken: cipher.encrypt("synthetic-access"), tokenExpiresAt: new Date(detailsNow.getTime() + (options.tokenExpired ? -1 : 60000)) }; } }, cipher,
  { async materialize() { events.push("media"); if (options.mediaFailure) throw new Error("missing storage"); const bytes = options.badPng ? new Uint8Array(2_097_153) : testPng; return { bytes, sha256: createHash("sha256").update(bytes).digest("hex"), sourceSha256: authority.thumbnail.variant.svgSha256, renderer: "synthetic-pinned.v1" }; } },
  { async read() { events.push("read"); if(options.reauth==="read")throw new StepExecutionError({code:"YOUTUBE_OAUTH_REAUTH_REQUIRED",classification:"PERMANENT",message:"Reauthenticate."}); return video; }, async updateMetadata(input) {
    assert.equal(phase, "METADATA_DISPATCHED"); events.push("metadata"); if(options.reauth==="metadata")throw new StepExecutionError({code:"YOUTUBE_OAUTH_REAUTH_REQUIRED",classification:"PERMANENT",message:"Reauthenticate."}); await options.hold;
    video = { ...video, snippet: { ...video.snippet, ...input.metadata, categoryId: input.metadata.categoryId ?? video.snippet.categoryId } };
    if (options.categoryDrift) video = { ...video, snippet: { ...video.snippet, categoryId: "22" } };
    if (options.metadataTimeout) throw new Error("sensitive provider body");
  }, async setThumbnail() { assert.equal(phase, "THUMBNAIL_DISPATCHED"); events.push("thumbnail");
    if(options.reauth==="thumbnail")throw new StepExecutionError({code:"YOUTUBE_OAUTH_REAUTH_REQUIRED",classification:"PERMANENT",message:"Reauthenticate."});
    if (!options.noThumbnailReadback) video = { ...video, thumbnailUrls: ["https://i.ytimg.com/vi/abc123_DEF-/custom.jpg"] };
    if (options.thumbnailTimeout) throw new Error("secret unknown");
    return { urls: ["https://i.ytimg.com/vi/abc123_DEF-/custom.jpg"] };
  }, async verifyThumbnail(input) { events.push("verify-thumbnail"); assert.deepEqual(input.png, testPng); if (options.imageMismatch) throw new StepExecutionError({ code: "YOUTUBE_THUMBNAIL_VERIFICATION_FAILED", classification: "PERMANENT", message: "Image does not match." }); } }, () => detailsNow);
  const command = { workspaceId: authority.workspaceId, productionRunId: authority.productionRunId, platformConnectionId: authority.platformConnectionId, signal: new AbortController().signal };
  return { engine, command, events, phase: () => phase };
}
test("applies and independently verifies metadata and selected thumbnail while private, then replays without mutations", async () => {
  const h = harness();
  assert.deepEqual(await h.engine.execute(h.command), { status: "COMPLETED", videoId: "abc123_DEF-" });
  assert.equal(h.phase(), "CONFIRMED");
  assert.ok(h.events.includes("verify-thumbnail"));
  assert.ok(h.events.indexOf("METADATA_DISPATCHED") < h.events.indexOf("metadata"));
  assert.ok(h.events.indexOf("THUMBNAIL_DISPATCHED") < h.events.indexOf("thumbnail"));
  await h.engine.execute(h.command);
  assert.equal(h.events.filter(e => e === "metadata").length, 1);
  assert.equal(h.events.filter(e => e === "thumbnail").length, 1);
});
for (const [name, options] of Object.entries({
  "authority missing": { authority: () => null }, "script mismatch": { authority: (a: YoutubeVideoDetailsAuthority) => ({ ...a, scriptVersionId: "another" }) },
  "wrong workspace": { authority: (a: YoutubeVideoDetailsAuthority) => ({ ...a, workspaceId: "wrong" }) },
  "metadata tampered": { authority: (a: YoutubeVideoDetailsAuthority) => ({ ...a, approval: { ...a.approval, metadata: { ...a.approval.metadata, title: "Silently replaced" } } }) },
  "rights composition only": { authority: (a: YoutubeVideoDetailsAuthority) => ({ ...a, thumbnail: { ...a.thumbnail, publicationRights: thumbnailRequest().visual.rightsDecision } }) },
  "wrong selection": { authority: (a: YoutubeVideoDetailsAuthority) => ({ ...a, thumbnail: { ...a.thumbnail, selection: { ...a.thumbnail.selection, selectedSvgSha256: "d".repeat(64) } } }) },
  "insufficient grant": { missingToken: true }, "expired token": { tokenExpired: true }, "thumbnail absent": { mediaFailure: true }, "thumbnail oversized": { badPng: true },
  "wrong remote channel": { remote: { channelId: "UC" + "b".repeat(22) } },
  "non-private": { remote: { privacyStatus: "public" as "private" } }, "wrong video": { remote: { videoId: "xxx123_DEF-" } },
  "unlisted": { remote: { privacyStatus: "unlisted" as "private" } },
})) test(`fails before both mutations: ${name}`, async () => {
  const h = harness(options); await assert.rejects(h.engine.execute(h.command));
  assert.equal(h.events.includes("metadata"), false); assert.equal(h.events.includes("thumbnail"), false);
});
for (const name of ["metadataTimeout", "thumbnailTimeout", "noThumbnailReadback", "imageMismatch"] as const) test(`persists uncertainty and blocks all mutation replays: ${name}`, async () => {
  const h = harness({ [name]: true }); await assert.rejects(h.engine.execute(h.command), error => error instanceof StepExecutionError && !error.message.includes("secret"));
  assert.equal(h.phase(), "BLOCKED"); const count = h.events.filter(e => e === "metadata" || e === "thumbnail").length;
  await assert.rejects(h.engine.execute(h.command)); assert.equal(h.events.filter(e => e === "metadata" || e === "thumbnail").length, count);
});
for (const phase of ["METADATA_DISPATCHED", "THUMBNAIL_DISPATCHED", "BLOCKED"] as const) test(`restart never repeats previously dispatched mutation: ${phase}`, async () => {
  const h = harness({ phase }); await assert.rejects(h.engine.execute(h.command));
  assert.equal(h.events.includes("metadata"), false); assert.equal(h.events.includes("thumbnail"), false);
});
test("parallel execution cannot dispatch twice", async () => {
  let release!: () => void; const hold = new Promise<void>(resolve => { release = resolve; });
  const h = harness({ hold }); const first = h.engine.execute(h.command);
  while (!h.events.includes("metadata")) await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(h.engine.execute(h.command), /Busy/u); release(); await first;
  assert.equal(h.events.filter(e => e === "metadata").length, 1);
});
test("authority drift blocks following mutation", async () => {
  const h = harness({ driftAt: 3 }); await assert.rejects(h.engine.execute(h.command));
  assert.equal(h.events.includes("thumbnail"), false);
});
test("remote verification rejects replacement of an unowned required category", async () => {
  const h = harness({ categoryDrift: true }); await assert.rejects(h.engine.execute(h.command));
  assert.equal(h.phase(), "BLOCKED"); assert.equal(h.events.includes("thumbnail"), false);
});

for(const operation of ["read","metadata","thumbnail"] as const)test("401 fences credential and blocks details replay: "+operation,async()=>{
 const h=harness({reauth:operation});await assert.rejects(h.engine.execute(h.command),{code:"YOUTUBE_OAUTH_REAUTH_REQUIRED"});
 assert.equal(h.events.filter(e=>e==="reauth-required").length,1);assert.equal(h.phase(),"BLOCKED");
 const count=h.events.filter(e=>["metadata","thumbnail"].includes(e)).length;
 await assert.rejects(h.engine.execute(h.command));
 assert.equal(h.events.filter(e=>["metadata","thumbnail"].includes(e)).length,count);
});

for(const containsSyntheticMedia of [true,null])test("G04 metadata and thumbnail reject divergent/unknown disclosure before mutation: "+containsSyntheticMedia,async()=>{
 const h=harness({remote:{containsSyntheticMedia}});
 await assert.rejects(h.engine.execute(h.command));
 assert.equal(h.events.includes("metadata"),false);assert.equal(h.events.includes("thumbnail"),false);
});

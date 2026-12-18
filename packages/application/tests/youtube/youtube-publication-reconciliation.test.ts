import type { YoutubeApprovedUploadV2, YoutubeUploadPrivacyStatus } from "../../src/youtube/youtube-approved-upload.js";
import {withSyntheticDisclosure} from "../../../domain/tests/synthetic-disclosure-fixture.js";
import assert from "node:assert/strict";
import test from "node:test";
import { YoutubeAccessTokenCipher } from "../../src/youtube/youtube-access-token.js";
import { StepExecutionError } from "../../src/workflow/step-retry-policy.js";
import {
  YoutubePublicationReconciliation,
  publicationUploadKey,
  type PublicationAttempt,
  type PublicationAttemptRepository,
  type PublicationAttemptStore,
  type YoutubePublicationAuthority,
} from "../../src/youtube/youtube-publication-reconciliation.js";

const authority: YoutubePublicationAuthority = withSyntheticDisclosure({
  workspaceId: "95000000-0000-4000-8000-000000000001",
  productionRunId: "95000000-0000-4000-8000-000000000002",
  artifactId: "95000000-0000-4000-8000-000000000003",
  platformConnectionId: "95000000-0000-4000-8000-000000000004",
  storyId: "95000000-0000-4000-8000-000000000005",
  channelProfileId: "95000000-0000-4000-8000-000000000006",
  externalChannelId: "UC" + "a".repeat(22),
  storyTitle: "Approved synthetic story",
  objectKey: "workspaces/synthetic/final.mp4",
  artifactSha256: "a".repeat(64),
  totalBytes: 1024,
});
const command = {
  stepRunId: "95000000-0000-4000-8000-000000000007",
  workspaceId: authority.workspaceId,
  productionRunId: authority.productionRunId,
  platformConnectionId: authority.platformConnectionId,
  signal: new AbortController().signal,
};
const cipher = new YoutubeAccessTokenCipher({ activeKeyVersion: "v1", keys: { v1: Buffer.alloc(32, 87).toString("base64url") } });
const videoId = "abc123_DEF-";
function harness(options: {
  uploadMetadata?:YoutubeApprovedUploadV2;wrongMetadata?:boolean;
  studioAttestation?:boolean;proofPrivacy?:YoutubeUploadPrivacyStatus;
  authorityChange?:(a:YoutubePublicationAuthority)=>YoutubePublicationAuthority;proofDisclosure?:boolean|null; confirmFailure?:boolean; denied?: boolean; existing?: Partial<PublicationAttempt>; uploadFailure?: boolean;
  missingDisclosure?:boolean; badProof?: boolean; verifyFailure?: boolean; reauth?:boolean; hold?: Promise<void>; reassigned?: boolean;
} = {}) {
  const selectedAuthority:YoutubePublicationAuthority=options.uploadMetadata ? {...authority,uploadMetadata:options.uploadMetadata} : authority;
  const events: string[] = [];
  let authorityReads=0;
  let value: PublicationAttempt | null = options.existing ? {
    id: "attempt", publicationId: "publication", stepRunId: command.stepRunId,
    status: "UNKNOWN", externalVideoId: null, transportScopeVerified:true, idempotencyKey: publicationUploadKey(selectedAuthority),
    ...options.existing,
  } : null;
  const repository: PublicationAttemptRepository = {
    async reserve(input) {
      events.push("reserve");
      if (value) return { outcome: "EXISTING", attempt: value };
      value = { id: "attempt", publicationId: "publication", stepRunId: input.stepRunId,
        idempotencyKey: input.idempotencyKey, status: "STARTED", externalVideoId: null, transportScopeVerified:true };
      return { outcome: "CREATED", attempt: value };
    },
    async recordUploaded(input) {
      events.push("uploaded");
      value = { ...value!, status: "UPLOADED", externalVideoId: input.videoId };
    },
    async recordUnknown() { events.push("unknown"); value = { ...value!, status: "UNKNOWN" }; return "UNKNOWN"; },
    async confirm(input) {
      if (options.studioAttestation) {
        assert.equal("containsSyntheticMedia" in input, false);
        assert.equal(Reflect.get(input,"apiContainsSyntheticMedia"), null);
      } else if (Reflect.get(input,"apiContainsSyntheticMedia") === null) {
        throw new Error("Durable OWNER Studio attestation missing");
      }
      if(options.confirmFailure)throw Error("Simulated commit failure"); events.push("confirmed"); value = { ...value!, status: "CONFIRMED",syntheticDisclosureHash:input.syntheticDisclosure.contentHash }; },
  };
  let locked = false;
  const store: PublicationAttemptStore = {
    async withExclusive(_authority, operation) {
      if (locked) throw new StepExecutionError({ code: "YOUTUBE_PUBLICATION_BUSY", classification: "TRANSIENT", message: "Publication is busy." });
      locked = true;
      try { return await operation(repository, new AbortController().signal); } finally { locked = false; }
    },
  };
  const operation = new YoutubePublicationReconciliation(
    { async findForPublication() {
      authorityReads+=1;
      if(options.missingDisclosure){
        const without={...selectedAuthority};
        delete (without as unknown as {syntheticDisclosure?:unknown}).syntheticDisclosure;
        return without;
      }
      if(options.authorityChange)return options.authorityChange(selectedAuthority);
      return options.denied ? null : options.reassigned && authorityReads>1
        ? {...selectedAuthority,externalChannelId:"UC"+"z".repeat(22)} : selectedAuthority;
    } },
    store,
    {
      async execute(input) {
        await input.beforeProviderCall?.();
        events.push("upload");
        if (options.hold) await options.hold;
        if (options.uploadFailure) throw new Error("sensitive provider response sentinel");
        return { status: "COMPLETED", videoId } as const;
      },
      async reconcile(input) {
        assert.equal(input.probeOnly, options.existing?.transportScopeVerified === false);
        await input.beforeProviderCall?.();
        events.push("reconcile");
        if (options.uploadFailure) throw new Error("sensitive provider response sentinel");
        return { status: "COMPLETED", videoId } as const;
      },
    },
    { async markReauthRequired(input) {assert.equal(input.workspaceId,selectedAuthority.workspaceId); assert.equal(cipher.decrypt(input.encryptedAccessToken),"synthetic-token");events.push("reauth-required");}, async findActive(input) {
      assert.equal(input.expectedExternalChannelId, selectedAuthority.externalChannelId);
      return { platformConnectionId: selectedAuthority.platformConnectionId,
        encryptedAccessToken: cipher.encrypt("synthetic-token"), tokenExpiresAt: new Date("2099-01-01") };
    } },
    cipher,
    { async verify(input) {
      events.push("verify");
      assert.equal(input.videoId, videoId);
      if(options.reauth)throw new StepExecutionError({code:"YOUTUBE_OAUTH_REAUTH_REQUIRED",classification:"PERMANENT",message:"Reauthentication required."});
      if (options.verifyFailure) throw new Error("sensitive provider response sentinel");
      return { videoId, channelId: options.badProof ? "wrong" : selectedAuthority.externalChannelId, privacyStatus:options.proofPrivacy??selectedAuthority.uploadMetadata?.privacyStatus??"private",
        ...(selectedAuthority.uploadMetadata===undefined?{}:{title:options.wrongMetadata?"Changed title":selectedAuthority.uploadMetadata.title,description:selectedAuthority.uploadMetadata.description}),
        containsSyntheticMedia:options.proofDisclosure===undefined?false:options.proofDisclosure } as const;
    } },
  );
  return { operation, events, current: () => value };
}
test("confirmed upload persists ID before verification and confirmed replay has zero external calls", async () => {
  const h = harness();
  assert.deepEqual(await h.operation.execute(command), { status: "COMPLETED", videoId });
  assert.deepEqual(h.events, ["reserve", "upload", "uploaded", "verify", "confirmed"]);
  h.events.length = 0;
  assert.deepEqual(await h.operation.execute(command), { status: "COMPLETED", videoId });
  assert.deepEqual(h.events, ["reserve"]);
});
test("network uncertainty is durable, redacted and reconciled before replay", async () => {
  const h = harness({ uploadFailure: true });
  await assert.rejects(h.operation.execute(command), (e: unknown) =>
    e instanceof StepExecutionError && e.code === "YOUTUBE_UPLOAD_RESULT_UNKNOWN" &&
    !e.message.includes("sentinel"));
  assert.equal(h.current()?.status, "UNKNOWN");
  await assert.rejects(h.operation.execute(command));
  assert.equal(h.events.filter(e => e === "upload").length, 1);
  assert.equal(h.events.filter(e => e === "reconcile").length, 1);
});
test("restart after crash reconciles STARTED rather than initializing another upload", async () => {
  const h = harness({ existing: { status: "STARTED" } });
  await h.operation.execute(command);
  assert.equal(h.events.includes("upload"), false);
  assert.equal(h.events.includes("reconcile"), true);
});
test("RESULT_UNKNOWN retries only reconciliation and never videos.insert", async () => {
  const h = harness({ existing: { status: "UNKNOWN" } });
  await h.operation.execute(command);
  assert.equal(h.events.includes("upload"), false);
});
test("crash after durable external ID repeats lookup without replaying transport", async () => {
  const h = harness({ existing: { status: "UPLOADED", externalVideoId: videoId } });
  await h.operation.execute(command);
  assert.deepEqual(h.events, ["reserve", "verify", "confirmed"]);
});
test("two concurrent identical commands execute only one upload", async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const h = harness({ hold });
  const first = h.operation.execute(command);
  while (!h.events.includes("upload")) await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(h.operation.execute(command), (e: unknown) =>
    e instanceof StepExecutionError && e.code === "YOUTUBE_PUBLICATION_BUSY");
  release();
  await first;
  assert.equal(h.events.filter(e => e === "upload").length, 1);
});
test("wrong workspace or channel authority is denied before reservation", async () => {
  const h = harness({ denied: true });
  await assert.rejects(h.operation.execute({ ...command, workspaceId: "wrong" }));
  assert.deepEqual(h.events, []);
});
test("incoherent YouTube channel proof blocks confirmation durably", async () => {
  const h = harness({ badProof: true });
  await assert.rejects(h.operation.execute(command));
  assert.equal(h.current()?.status, "UNKNOWN");
  assert.equal(h.events.includes("confirmed"), false);
  await assert.rejects(h.operation.execute(command));
  assert.equal(h.events.filter(e => e === "upload").length, 1);
});
test("impossible external lookup preserves ID and uncertainty", async () => {
  const h = harness({ verifyFailure: true });
  await assert.rejects(h.operation.execute(command));
  assert.equal(h.current()?.externalVideoId, videoId);
  assert.equal(h.current()?.status, "UNKNOWN");
  await assert.rejects(h.operation.execute(command));
  assert.equal(h.events.filter(e => e === "upload").length, 1);
});
test("stable upload key scopes exact workspace, channel and artifact identity", () => {
  const key = publicationUploadKey(authority);
  assert.match(key, /^youtube-upload[.]v1:[0-9a-f]{64}$/);
  assert.equal(key, publicationUploadKey({ ...authority }));
  assert.notEqual(key, publicationUploadKey({ ...authority, workspaceId: "other" }));
  assert.notEqual(key, publicationUploadKey({ ...authority, externalChannelId: "UC" + "b".repeat(22) }));
  assert.notEqual(key, publicationUploadKey({ ...authority, artifactSha256: "b".repeat(64) }));
});

test("certain failed initialization remains distinct from UNKNOWN on replay", async () => {
  const h = harness({existing:{status:"FAILED"}});
  await assert.rejects(h.operation.execute(command),(e:unknown)=>
    e instanceof StepExecutionError && e.code==="YOUTUBE_UPLOAD_FAILED");
  assert.deepEqual(h.events,["reserve"]);
});

test("legacy unknown transport requests a probe-only reconciliation",async()=>{
  const h=harness({existing:{status:"UNKNOWN",transportScopeVerified:false}});
  await h.operation.execute(command);
  assert.equal(h.events.includes("upload"),false);
  assert.equal(h.events.includes("reconcile"),true);
});

test("connection reassignment after reservation blocks before provider mutation",async()=>{
  const h=harness({reassigned:true});
  await assert.rejects(h.operation.execute(command));
  assert.equal(h.events.includes("upload"),false);
  assert.equal(h.events.includes("verify"),false);
  assert.equal(h.current()?.status,"UNKNOWN");
});

test("401 during private readback fences the exact credential and preserves upload evidence without reinitialization",async()=>{
 const h=harness({reauth:true});await assert.rejects(h.operation.execute(command),{code:"YOUTUBE_OAUTH_REAUTH_REQUIRED"});
 assert.equal(h.events.filter(e=>e==="reauth-required").length,1);
 assert.equal(h.current()?.status,"UNKNOWN");assert.equal(h.current()?.externalVideoId,videoId);
 await assert.rejects(h.operation.execute(command));
 assert.equal(h.events.filter(e=>e==="upload").length,1);
});

test("G04 absent human disclosure authority blocks before reservation or any external effect",async()=>{
 const h=harness({missingDisclosure:true});
 await assert.rejects(h.operation.execute(command),(error:unknown)=>
  error instanceof StepExecutionError&&error.code==="YOUTUBE_SYNTHETIC_DISCLOSURE_REQUIRED");
 assert.deepEqual(h.events,[]);
});

test("G04 invalid, unresolved, expired and different media authority block before reservation",async()=>{
 const base=withSyntheticDisclosure(authority);
 const mutations:Array<(a:YoutubePublicationAuthority)=>YoutubePublicationAuthority>=[
  a=>({...a,syntheticDisclosure:{...base.syntheticDisclosure,decision:"UNKNOWN"} as unknown as typeof base.syntheticDisclosure}),
  a=>({...a,syntheticDisclosure:withSyntheticDisclosure(a,"REVIEW").syntheticDisclosure}),
  a=>({...a,syntheticDisclosure:withSyntheticDisclosure(a,"REQUIRED","2026-10-02T00:00:00.000Z").syntheticDisclosure}),
  a=>({...a,syntheticDisclosure:{...base.syntheticDisclosure,containsSyntheticMedia:true}}),
  a=>({...a,channelProfileId:"another"}),a=>({...a,artifactSha256:"b".repeat(64)}),
  a=>({...a,finalMediaIdentity:"different-media"}),a=>({...a,productionReviewDecisionId:"different-review"}),
 ];
 for(const authorityChange of mutations){
  const h=harness({authorityChange});
  await assert.rejects(h.operation.execute(command),{code:"YOUTUBE_SYNTHETIC_DISCLOSURE_REQUIRED"});
  assert.deepEqual(h.events,[]);
 }
});
for(const proofDisclosure of [true,null])test("G04 inconsistent/partial disclosure blocks confirmation, preserving ID and avoiding reinsert: "+proofDisclosure,async()=>{
 const h=harness({proofDisclosure});
 await assert.rejects(h.operation.execute(command));
 assert.equal(h.current()?.externalVideoId,videoId);
 assert.equal(h.current()?.status,"UNKNOWN");
 await assert.rejects(h.operation.execute(command));
 assert.equal(h.events.filter(e=>e==="upload").length,1);
 assert.equal(h.events.includes("confirmed"),false);
});
test("G04 REQUIRED is independently verified and receipt-bound replay has zero external calls",async()=>{
 const h=harness({authorityChange:a=>withSyntheticDisclosure(a,"REQUIRED"),proofDisclosure:true});
 await h.operation.execute(command);h.events.length=0;await h.operation.execute(command);
 assert.deepEqual(h.events,["reserve"]);
});
test("G04 legacy CONFIRMED without exact disclosure receipt performs readback only",async()=>{
 const h=harness({existing:{status:"CONFIRMED",externalVideoId:videoId}});
 await h.operation.execute(command);assert.deepEqual(h.events,["reserve","verify","confirmed"]);
 h.events.length=0;await h.operation.execute(command);assert.deepEqual(h.events,["reserve"]);
});
test("G04 failed legacy readback cannot rewrite immutable terminal attempt or reinsert",async()=>{
 const h=harness({existing:{status:"CONFIRMED",externalVideoId:videoId},verifyFailure:true});
 await assert.rejects(h.operation.execute(command));assert.equal(h.current()?.status,"CONFIRMED");
 assert.deepEqual(h.events,["reserve","verify"]);
});
test("G04 failure after successful readback never treats HTTP 200 as a committed proof",async()=>{
 const h=harness({confirmFailure:true});await assert.rejects(h.operation.execute(command));
 assert.equal(h.current()?.status,"UNKNOWN");assert.equal(h.current()?.externalVideoId,videoId);
 await assert.rejects(h.operation.execute(command));
 assert.equal(h.events.filter(e=>e==="upload").length,1);
 assert.equal(h.events.filter(e=>e==="verify").length,2);
});

const approvedUpload:YoutubeApprovedUploadV2={
  schemaVersion:"youtube-approved-upload.v2",approvalId:"95000000-0000-4000-8000-000000000099",contentHash:"c".repeat(64),
  title:"Titre utilisateur",description:"Description validée",privacyStatus:"private",
};
test("G05 reconciles exact v2 metadata and all explicit privacy choices using the existing engine",async()=>{
  for(const privacyStatus of ["private","unlisted","public"] as const){
    const h=harness({uploadMetadata:{...approvedUpload,privacyStatus}});
    await h.operation.execute(command);
    assert.deepEqual(h.events,["reserve","upload","uploaded","verify","confirmed"]);
    h.events.length=0;await h.operation.execute(command);assert.deepEqual(h.events,["reserve"]);
    assert.equal(publicationUploadKey({...authority,uploadMetadata:{...approvedUpload,privacyStatus}}),publicationUploadKey(authority));
  }
});
test("G05 wrong metadata or privacy readback stays UNKNOWN without a second upload",async()=>{
  for(const options of [{wrongMetadata:true},{proofPrivacy:"public" as const}]){
    const h=harness({uploadMetadata:approvedUpload,...options});
    await assert.rejects(h.operation.execute(command),{code:"YOUTUBE_PUBLICATION_VERIFICATION_FAILED"});
    await assert.rejects(h.operation.execute(command),{code:"YOUTUBE_PUBLICATION_VERIFICATION_FAILED"});
    assert.equal(h.current()?.status,"UNKNOWN");
    assert.equal(h.events.filter(e=>e==="upload").length,1);
    assert.equal(h.events.includes("confirmed"),false);
  }
});

test("G04 reconciles a completed private v2 video with an applicable OWNER Studio attestation",async()=>{
  const h=harness({uploadMetadata:approvedUpload,proofDisclosure:null,studioAttestation:true,
    authorityChange:a=>withSyntheticDisclosure(a,"REQUIRED"),existing:{externalVideoId:videoId}});
  assert.deepEqual(await h.operation.execute(command),{status:"COMPLETED",videoId});
  assert.deepEqual(h.events,["reserve","verify","confirmed"]);
});
test("G04 explicit provider contradiction or incorrect metadata cannot reach Studio attestation",async()=>{
  for(const mismatch of [{proofDisclosure:false},{proofDisclosure:null,wrongMetadata:true}]){
    const h=harness({uploadMetadata:approvedUpload,studioAttestation:true,...mismatch,
      authorityChange:a=>withSyntheticDisclosure(a,"REQUIRED"),existing:{externalVideoId:videoId}});
    await assert.rejects(h.operation.execute(command),{code:"YOUTUBE_PUBLICATION_VERIFICATION_FAILED"});
    assert.deepEqual(h.events,["reserve","verify","unknown"]);
  }
});

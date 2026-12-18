import { createThumbnailPresentationProfileV1 } from "@mediapilot/domain";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { assertThumbnailCandidateFreezeV1, rehydrateThumbnailCandidateSetV1 } from "../../src/index.js";
import { hashThumbnailAuthorityV1 } from "@mediapilot/domain";
import { ReadProductionReviewEvidenceV1, SubmitProductionReview, ReviewProductionStepHandler, type HumanProductionReviewAuthority, type ProductionReviewDecisionV1, type ProductionReviewDecisionRepository } from "../../src/index.js";
import { qcProductionRun, editorialGateReport, rightsGateReport, technicalGateReport } from "../../../domain/tests/quality-control-fixture.js";
import test from "node:test";
import { canonicalThumbnailAuthorityV1, createAssetGcObjectV1, createThumbnailExecutionFreezeV1, evaluateAssetGcCandidateV1, officialThumbnailTemplateV1, thumbnailTemplateV1_0_0, type ThumbnailPresentationProfileV1 } from "@mediapilot/domain";
import { ProductionObjectStorageThumbnailAssetReader, ProductionObjectStorageThumbnailRenderer, ProductionThumbnailStepHandler, ProvisionThumbnailAuthorityV1, ThumbnailAuthorityError, ThumbnailExecutionAuthorityV1, sameThumbnailProfileInputsV1, type ThumbnailCandidateSetV1, type ThumbnailProductionAuthorityReader, type StepHandlerInput } from "../../src/index.js";
import { setup, parentRequest, workspaceId, channelProfileId, ingestionId, provisioningId, correlationId, useContext } from "./thumbnail-authority-fixture.js";

export async function thumbnailSetup(validUntil: string | null = null) {
  const state = await setup();
  const parent = parentRequest();
  await state.provision.execute({ ...parent, rightsDeclaration: { ...parent.rightsDeclaration, perpetual: validUntil === null, validUntil } });
  const originalDecisions = state.catalog.version!.rightsDecisions;
  let presentation: ThumbnailPresentationProfileV1 | null = null;
  const profiles = {
    async findExactlyOne() { return presentation; },
    async provision(value: ThumbnailPresentationProfileV1) {
      if (presentation && !sameThumbnailProfileInputsV1(value, presentation)) throw new ThumbnailAuthorityError("THUMBNAIL_INTEGRITY_CONFLICT", "profile collision");
      presentation ??= value; return presentation;
    },
  };
  let at = "2026-08-31T09:30:00.000Z";
  const command = { schemaVersion: "thumbnail-provisioning-request.v1" as const, workspaceId, channelProfileId, assetVersionId: state.catalog.version!.assetVersionId, provisioningId: "66666666-6666-4666-8666-666666666666", actorId: "owner", correlationId, parentDirectImageProvision: { ingestionId, provisioningId }, presentation: { profileId: "thumbnail-1", profileVersion: "1", foreground: "#ffffff", background: "#102030" }, authorization: { usePurpose: "THUMBNAIL_COMPOSITION" as const, accepted: true as const, justification: "Owner authorizes this image for the channel thumbnail." } };
  const now = () => new Date(at);
  const provision = new ProvisionThumbnailAuthorityV1(state.storage, state.registry, state.catalog, profiles, useContext, now);
  const scope = { workspaceId, channelProfileId, productionRunId: "production-thumbnail", workflowRunId: "workflow-thumbnail", stepRunId: "step-thumbnail", storyId: "story-thumbnail" };
  let title = "A VERIFIED STORY";
  let mutableReads = 0;
  const reader: ThumbnailProductionAuthorityReader = {
    async findRuntimeForThumbnail() { return scope; },
    async findForThumbnail() {
      mutableReads += 1;
      const version = state.catalog.version!;
      return { ...scope, approvedStoryTitle: title, presentation: presentation!, template: officialThumbnailTemplateV1, useContext, resolvedAssets: { stepRunId: "resolve-step", contentHash: "a".repeat(64), selectionAuthorityId: "scene-v1-000001", position: 1 }, asset: { assetId: version.asset.id, assetVersionId: version.assetVersionId, assetSha256: version.asset.metadata.sha256, objectKey: version.asset.metadata.objectKey, mimeType: "image/png", sizeBytes: version.asset.metadata.sizeBytes, rightsDecision: version.rightsDecisions.find((d) => d.usePurpose === "THUMBNAIL_COMPOSITION")! } };
    },
  };
  let candidate: ThumbnailCandidateSetV1 | null = null;
  let failDb = false;
  let lostDbResponse = false;
  const candidates = { async find() { return candidate; }, async persist(value: ThumbnailCandidateSetV1) {
    if (failDb) throw new Error("DB unavailable");
    if (candidate) assert.deepEqual(candidate, value); else candidate = value;
    if (lostDbResponse) throw new Error("unknown commit");
    return candidate;
  } };
  const renderer = new ProductionObjectStorageThumbnailRenderer(state.storage);
  const freezes = new ThumbnailExecutionAuthorityV1(state.storage, state.registry);
  const handler = new ProductionThumbnailStepHandler(reader, candidates, renderer, new ProductionObjectStorageThumbnailAssetReader(state.storage), freezes, now);
  const job: StepHandlerInput = { stepRun: { id: scope.stepRunId, workflowRunId: scope.workflowRunId, stepKey: "media.thumbnail", status: "RUNNING", attemptCount: 1, maxAttempts: 1, manualRetryCount: 0, manualRetry: false, leaseOwner: "worker", leaseExpiresAt: new Date("2026-08-31T12:00:00Z"), inputRef: null, version: 1, jobAttemptId: "attempt" }, signal: new AbortController().signal };
  return { ...state, originalDecisions, profiles, provision, command, scope, reader, candidates, renderer, freezes, handler, job, now,
    setAt(value: string) { at = value; }, setTitle(value: string) { title = value; }, setFailDb(value: boolean) { failDb = value; }, setLostDb(value: boolean) { lostDbResponse = value; }, get mutableReads() { return mutableReads; }, get candidate() { return candidate; },
    svgKeys() { return [...state.storage.objects.keys()].filter((key) => key.endsWith("thumbnail.svg")); },
  };
}

test("019C provisions real B1/B2-derived legal authority; immutable profile and semantic slot converge", async () => {
  const s = await thumbnailSetup();
  const results = await Promise.all([s.provision.execute(s.command), s.provision.execute({ ...s.command, provisioningId: "77777777-7777-4777-8777-777777777777" })]);
  assert.equal(results[0]!.evidenceSha256, results[1]!.evidenceSha256);
  assert.equal(s.catalog.version!.rightsDecisions.length, 3);
  assert.deepEqual(s.catalog.version!.rightsDecisions.slice(0, 2), s.originalDecisions);
  const right = s.catalog.version!.rightsDecisions[2]!;
  assert.equal(right.usePurpose, "THUMBNAIL_COMPOSITION"); assert.equal(right.decision, "ALLOW");
  assert.ok(right.humanDecisionRef);
  const time = (await s.profiles.findExactlyOne())!.publishedAt;
  s.setAt("2027-01-01T10:00:00.000Z");
  assert.equal((await s.provision.execute(s.command)).evidenceSha256, results[0]!.evidenceSha256);
  assert.equal((await s.profiles.findExactlyOne())!.publishedAt, time);
  for (const command of [{ ...s.command, actorId: "different-owner" }, { ...s.command, authorization: { ...s.command.authorization, justification: "Different legal intent" } }, { ...s.command, presentation: { ...s.command.presentation, foreground: "#eeeeee" } }]) await assert.rejects(s.provision.execute(command), { code: "THUMBNAIL_INTEGRITY_CONFLICT" });
});

test("019C policy-A legal write repairs GC/catalog after policy-B deployment without new policy/time", async () => {
  const s = await thumbnailSetup("2026-08-31T10:00:00.000Z");
  s.registry.failKindOnce = "RIGHTS_EVIDENCE";
  await assert.rejects(s.provision.execute(s.command), { code: "THUMBNAIL_RECONCILIATION_REQUIRED" });
  assert.equal(s.catalog.version!.rightsDecisions.length, 2);
  s.setAt("2027-01-01T00:00:00.000Z");
  const deployed = new ProvisionThumbnailAuthorityV1(s.storage, s.registry, s.catalog, s.profiles, { ...useContext, territory: "US" }, () => { throw new Error("No new legal clock on replay"); }, () => { throw new Error("Policy B must not replace A"); });
  const result = await deployed.execute(s.command);
  assert.equal(result.outcome, "REPLAYED");
  assert.equal(s.catalog.version!.rightsDecisions[2]!.evaluatedAt, "2026-08-31T09:30:00.000Z");
  assert.equal(s.catalog.version!.rightsDecisions[2]!.validUntil, "2026-08-31T10:00:00.000Z");
});

for (const completed of [1, 2]) test(`019C partial ${completed}/3: freeze wins, only missing objects written, then response-loss replay`, async () => {
  const s = await thumbnailSetup(); await s.provision.execute(s.command);
  const put = s.storage.putIfAbsent.bind(s.storage); let writes = 0; let stop = true;
  s.storage.putIfAbsent = async (request) => { if (request.objectKey.endsWith("thumbnail.svg")) { if (stop && writes === completed) throw new Error("crash before next effect"); writes++; } return put(request); };
  await assert.rejects(s.handler.execute(s.job), { code: "THUMBNAIL_RECONCILIATION_REQUIRED", classification: "TRANSIENT" });
  assert.equal(s.svgKeys().length, completed); assert.equal(s.candidate, null);
  s.setTitle("A LATER STORY TITLE"); stop = false;
  const result = await s.handler.execute(s.job);
  assert.equal(writes, 3); assert.equal(s.mutableReads, 1); assert.equal(s.candidate!.title, "A VERIFIED STORY");
  assert.deepEqual(await s.handler.execute(s.job), result); assert.equal(writes, 3);
  const retained = [...s.registry.objects.values()].filter((item) => item.objectId.startsWith("thumbnail-freeze-"));
  assert.equal(retained.length, 1);
  assert.equal(retained[0]!.kind, "RIGHTS_EVIDENCE"); assert.equal(retained[0]!.reproducible, false);
  // Even a future terminal projection stays protected after all active references end.
  const terminalProjection = createAssetGcObjectV1({ ...retained[0]!, status: "TERMINAL", terminalAt: "2027-01-01T00:00:00.000Z" });
  const retention = evaluateAssetGcCandidateV1({ object: terminalProjection, protection: { databaseComplete: true, usageLedgerReferences: 0, publicationReferences: 0, activeReferences: 0, retainedChildReferences: 0, rightsEvidenceReferences: 0, activeHolds: 0, uncertainEffect: false } }, "2099-01-01T00:00:00.000Z");
  assert.equal(retention.decision, "PROTECTED"); assert.ok(retention.reasons.some((reason) => reason.code === "GC_RIGHTS_EVIDENCE_PROTECTED"));
});

test("019C actual-use expiry boundary refuses new SVG; historical complete replay remains valid", async () => {
  const expiry = "2026-08-31T10:00:00.000Z";
  const s = await thumbnailSetup(expiry); await s.provision.execute(s.command);
  const authority = (await s.reader.findForThumbnail({ ...s.scope, at: s.now().toISOString() }))!;
  await s.freezes.record(authority, s.now().toISOString());
  s.setAt(expiry);
  await assert.rejects(s.handler.execute(s.job), { classification: "PERMANENT" }); assert.equal(s.svgKeys().length, 0);
  s.setAt("2026-08-31T09:59:59.999Z"); const result = await s.handler.execute(s.job);
  s.setAt(expiry); assert.deepEqual(await s.handler.execute(s.job), result);
  const key = s.svgKeys()[0]!; s.storage.objects.delete(key);
  await assert.rejects(s.handler.execute(s.job), { code: "THUMBNAIL_RECONCILIATION_REQUIRED" }); assert.equal(s.storage.objects.has(key), false);
});

test("019C partial replay cannot create remaining variants after expiry", async () => {
  const s = await thumbnailSetup("2026-08-31T10:00:00.000Z"); await s.provision.execute(s.command);
  const put = s.storage.putIfAbsent.bind(s.storage);
  s.storage.putIfAbsent = async (request) => { const receipt = await put(request); if (request.objectKey.endsWith("thumbnail.svg")) s.setAt("2026-08-31T10:00:00.000Z"); return receipt; };
  await assert.rejects(s.handler.execute(s.job), { classification: "PERMANENT" }); assert.equal(s.svgKeys().length, 1);
  await assert.rejects(s.handler.execute(s.job), { classification: "PERMANENT" }); assert.equal(s.svgKeys().length, 1);
});

test("019C all SVG + failed DB / unknown commit / duplicate concurrent execution converge", async () => {
  const s = await thumbnailSetup(); await s.provision.execute(s.command);
  s.setFailDb(true); await assert.rejects(s.handler.execute(s.job), { code: "THUMBNAIL_RECONCILIATION_REQUIRED" });
  assert.equal(s.svgKeys().length, 3);
  const original = [...s.storage.objects]; s.setFailDb(false); s.setLostDb(true);
  const [first, second] = await Promise.all([s.handler.execute(s.job), s.handler.execute(s.job)]);
  assert.deepEqual(first, second); assert.deepEqual([...s.storage.objects], original);
  const key = s.svgKeys()[0]!; const object = s.storage.objects.get(key)!;
  s.storage.objects.set(key, { ...object, bytes: Buffer.from("corrupted") });
  await assert.rejects(s.handler.execute(s.job), { code: "THUMBNAIL_INTEGRITY_CONFLICT", classification: "PERMANENT" });
  assert.equal(s.storage.objects.get(key)!.bytes.toString(), "corrupted");
});

test("019C unknown S3 after write reconciles physical winner, invalid parent has no thumbnail effects", async () => {
  const s = await thumbnailSetup(); s.storage.failAfterWriteFor = "thumbnail-authorizations";
  await s.provision.execute(s.command); s.storage.failAfterWriteFor = "thumbnail.svg";
  await s.handler.execute(s.job); assert.equal(s.svgKeys().length, 3);
  const invalid = await thumbnailSetup();
  invalid.registry.objects.delete(`${workspaceId}:direct-image-inspection-${ingestionId}`);
  await assert.rejects(invalid.provision.execute(invalid.command), { code: "THUMBNAIL_INTEGRITY_CONFLICT" });
  assert.equal(await invalid.profiles.findExactlyOne(), null);
  assert.equal([...invalid.storage.objects.keys()].some((key) => key.includes("thumbnail")), false);
});

test("019C retained freeze cannot be regenerated after physical deletion", async () => {
  const s = await thumbnailSetup(); await s.provision.execute(s.command); await s.handler.execute(s.job);
  const key = [...s.storage.objects.keys()].find((key) => key.includes("thumbnail-executions"))!;
  s.storage.objects.delete(key);
  await assert.rejects(s.handler.execute(s.job), { code: "THUMBNAIL_INTEGRITY_CONFLICT" });
  assert.equal(s.storage.objects.has(key), false);
});

test("019C GC-success/catalog-failure and catalog-success/lost-response reconcile the exact winner", async () => {
  const s = await thumbnailSetup(); s.catalog.failOnce = true;
  await assert.rejects(s.provision.execute(s.command), { code: "THUMBNAIL_RECONCILIATION_REQUIRED" });
  const gcBefore = [...s.registry.objects]; const objectsBefore = [...s.storage.objects];
  assert.ok(gcBefore.some(([, value]) => value.objectKey.includes("thumbnail-authorizations")));
  const record = s.catalog.recordKnownVersion.bind(s.catalog);
  s.catalog.recordKnownVersion = async (value) => { await record(value); throw new Error("Lost successful catalog commit response"); };
  const result = await s.provision.execute(s.command);
  assert.equal(result.outcome, "REPLAYED"); assert.equal(s.catalog.version!.rightsDecisions.length, 3);
  assert.deepEqual([...s.registry.objects], gcBefore); assert.deepEqual([...s.storage.objects], objectsBefore);
  assert.equal((await s.provision.execute(s.command)).rightsDecisionHash, result.rightsDecisionHash);
});

test("019C concurrent divergent semantic authorizations cannot create two ALLOWs", async () => {
  const s = await thumbnailSetup();
  const outcomes = await Promise.allSettled([s.provision.execute(s.command), s.provision.execute({ ...s.command, provisioningId: "77777777-7777-4777-8777-777777777777", authorization: { ...s.command.authorization, justification: "A different legal intent" } })]);
  assert.equal(outcomes.filter((item) => item.status === "fulfilled").length, 1);
  const rejected = outcomes.find((item) => item.status === "rejected") as PromiseRejectedResult;
  assert.equal(rejected.reason.code, "THUMBNAIL_INTEGRITY_CONFLICT");
  assert.equal(s.catalog.version!.rightsDecisions.filter((item) => item.usePurpose === "THUMBNAIL_COMPOSITION").length, 1);
  assert.equal([...s.storage.objects.keys()].filter((key) => key.includes("thumbnail-authorizations")).length, 1);
});

test("019C absent/corrupt B2 and opaque reads fail before profile or legal effects", async () => {
  for (const mode of ["absent", "corrupt", "uncertain"] as const) {
    const s = await thumbnailSetup();
    const b2 = [...s.storage.objects].find(([, value]) => value.object.metadata["generation-key"]?.startsWith("rights-evidence-"))!;
    assert.ok(b2);
    if (mode === "absent") s.storage.objects.delete(b2[0]);
    if (mode === "corrupt") s.storage.objects.set(b2[0], { ...b2[1], bytes: Buffer.from("corrupt parent evidence") });
    if (mode === "uncertain") { const head = s.storage.head.bind(s.storage); s.storage.head = async (key) => { if (key === b2[0]) throw new Error("Opaque provider read failure"); return head(key); }; }
    await assert.rejects(s.provision.execute(s.command), { code: mode === "absent" ? "THUMBNAIL_AUTHORITY_ABSENT" : mode === "corrupt" ? "THUMBNAIL_INTEGRITY_CONFLICT" : "THUMBNAIL_RECONCILIATION_REQUIRED" });
    assert.equal(await s.profiles.findExactlyOne(), null); assert.equal(s.catalog.version!.rightsDecisions.length, 2);
    assert.equal([...s.storage.objects.keys()].some((key) => key.includes("thumbnail")), false);
  }
});

test("019C source reader stops beyond 5 MB and rejects cross-workspace keys", async () => {
  const s = await thumbnailSetup(); const input = { workspaceId, assetId: s.catalog.version!.asset.id, assetVersionId: s.command.assetVersionId, objectKey: s.catalog.version!.asset.metadata.objectKey };
  let stream: Readable | undefined;
  s.storage.download = async () => { stream = Readable.from([Buffer.alloc(5_000_000), Buffer.alloc(1)]); return stream; };
  const reader = new ProductionObjectStorageThumbnailAssetReader(s.storage);
  await assert.rejects(reader.read(input), { code: "THUMBNAIL_INVALID" }); assert.equal(stream!.destroyed, true);
  await assert.rejects(reader.read({ ...input, workspaceId: "foreign" }), { code: "THUMBNAIL_INVALID" });
});

test("019C self-consistent catalog hashes cannot extend the durable human rights ceiling", async () => {
  const s = await thumbnailSetup("2026-08-31T10:00:00.000Z"); await s.provision.execute(s.command);
  const inputs = (await s.reader.findForThumbnail({ ...s.scope, at: s.now().toISOString() }))!;
  const asset = inputs.asset!;
  const { decisionHash: _hash, ...rights } = asset.rightsDecision;
  const forged = { ...rights, validUntil: null };
  await assert.rejects(s.freezes.record({ ...inputs, asset: { ...asset, rightsDecision: { ...forged, decisionHash: hashThumbnailAuthorityV1(forged) } } }, s.now().toISOString()), { code: "THUMBNAIL_INTEGRITY_CONFLICT" });
  assert.equal([...s.storage.objects.keys()].some((key) => key.includes("thumbnail-executions")), false);
});

test("019C candidate rehydration validates every receipt and freezes all presentation/scope identities", async () => {
  const s = await thumbnailSetup(); await s.provision.execute(s.command); await s.handler.execute(s.job);
  const candidate = s.candidate!; const freeze = (await s.freezes.find(s.scope))!;
  for (const field of ["workspaceId", "channelProfileId", "productionRunId", "workflowRunId", "stepRunId", "storyId", "title", "presentationProfileId", "presentationProfileHash", "templateHash"] as const) {
    assert.throws(() => assertThumbnailCandidateFreezeV1({ ...candidate, [field]: "divergent" }, freeze.inputs), { code: "THUMBNAIL_INTEGRITY_CONFLICT" });
  }
  for (const field of ["objectKey", "sha256", "bytes"] as const) {
    assert.throws(() => rehydrateThumbnailCandidateSetV1({ ...candidate, variants: candidate.variants.map((item, index) => index ? item : { ...item, [field]: field === "bytes" ? item.bytes + 1 : "divergent" }) }), { code: "THUMBNAIL_INTEGRITY_CONFLICT" });
  }
  assert.throws(() => rehydrateThumbnailCandidateSetV1({ ...candidate, variants: [...candidate.variants].reverse() }), { code: "THUMBNAIL_INTEGRITY_CONFLICT" });
  assert.throws(() => rehydrateThumbnailCandidateSetV1({ ...candidate, injectedAuthority: true }), { code: "THUMBNAIL_INTEGRITY_CONFLICT" });
});

async function reviewSetupV2() {
  const s = await thumbnailSetup(); await s.provision.execute(s.command); await s.handler.execute(s.job);
  const qualityControlInput = { schemaVersion: "create-quality-control-report.v1" as const, productionRun: { ...qcProductionRun, ...s.scope }, rights: [rightsGateReport()], editorial: editorialGateReport(), technical: technicalGateReport() };
  const authority: HumanProductionReviewAuthority = { ...s.scope, finalMediaIdentity: "final-media", candidates: s.candidate!, qualityControlInput, qualityEvidence: { schemaVersion: "pre-thumbnail-quality-evidence.v1", ...s.scope, stepRunId: "quality-step", evidenceId: "pre-qc", evidenceHash: "a".repeat(64), finalMediaIdentity: "final-media", finalMediaObjectKey: `workspaces/${workspaceId}/final.mp4`, finalMediaSha256: "b".repeat(64), finalMediaBytes: 12, finalMediaManifestHash: "c".repeat(64), qualityReport: {}, qualityControlInput, qualityControlInputHash: hashThumbnailAuthorityV1(qualityControlInput) } };
  let decision: ProductionReviewDecisionV1 | null = null; let queued = 0; let terminal: "COMPLETED" | "REJECTED" | null = null;
  const decisions: ProductionReviewDecisionRepository = {
    async find() { return decision; },
    async recordAndQueue(value) {
      assert.equal(decision, null); decision = value; queued++;
      return { decision: value, job: { contractVersion: 1, jobType: "review.production", stepKey: "review.production", workspaceId, workflowRunId: s.scope.workflowRunId, stepRunId: "review-step", resourceId: s.scope.storyId, attemptNumber: 1, correlationId: value.correlationId, idempotencyKey: "review", jobId: "job" } };
    },
    async terminalize(input) { terminal = input.decision.decision === "REJECT" ? "REJECTED" : "COMPLETED"; if (terminal === "REJECTED") assert.equal(input.qcReport, null); return terminal; },
  };
  const authorities = { async findForHumanDecision() { return authority; }, async findForStep() { return authority; }, async findReviewerRole() { return "REVIEWER" as const; }, async findReviewReadScope() { return s.scope; }, async findForReviewRead() { return authority; } };
  const read = new ReadProductionReviewEvidenceV1(authorities, decisions, s.freezes, s.renderer);
  const submit = new SubmitProductionReview(authorities, decisions, read);
  const worker = new ReviewProductionStepHandler(authorities, decisions, read);
  const input = { workspaceId, productionRunId: s.scope.productionRunId, reviewerId: "reviewer", reason: "Human rejection of unusable production", correlationId, createId: () => "decision-v2" };
  const approve = { ...input, decision: "APPROVE" as const, selectedVariantId: "thumbnail-a" as const, selectionExplanation: "Explicit human selection of exact candidate a" };
  const job = { ...s.job, stepRun: { ...s.job.stepRun, id: "review-step", stepKey: "review.production" } };
  const key = s.candidate!.variants[1]!.objectKey;
  return { s, decisions, authorities, read, submit, worker, input, approve, job, key, get decision() { return decision; }, get queued() { return queued; }, get terminal() { return terminal; },
    damage(mode: "missing" | "corrupt") { const original = s.storage.objects.get(key)!; if (mode === "missing") s.storage.objects.delete(key); else s.storage.objects.set(key, { ...original, bytes: Buffer.from("physically corrupt thumbnail-b") }); },
  };
}

for (const mode of ["missing", "corrupt"] as const) for (const timing of ["before submission", "before worker"] as const) test(`019C V2 ${mode} thumbnail ${timing}: REJECT remains terminal, degraded metadata remains readable`, async () => {
  const r = await reviewSetupV2();
  assert.equal((await r.read.metadata(r.s.scope)).thumbnail.physicalIntegrity, "VERIFIED");
  if (timing === "before submission") {
    r.damage(mode);
    await assert.rejects(r.submit.execute(r.approve), { code: mode === "missing" ? "THUMBNAIL_RECONCILIATION_REQUIRED" : "THUMBNAIL_INTEGRITY_CONFLICT" });
    assert.equal(r.decision, null); assert.equal(r.queued, 0);
  }
  await assert.rejects(r.submit.execute({ ...r.input, decision: "REJECT", selectedVariantId: "thumbnail-b" }));
  assert.equal(r.queued, 0);
  const submitted = await r.submit.execute({ ...r.input, decision: "REJECT" });
  assert.equal(submitted.decision.thumbnailSelection, null); assert.equal(r.queued, 1);
  if (timing === "before worker") r.damage(mode);
  const metadata = await r.read.metadata(r.s.scope);
  assert.equal(metadata.thumbnail.physicalIntegrity, "DEGRADED");
  assert.equal(metadata.thumbnail.variants[1]!.physicalIntegrity.status, mode === "missing" ? "MISSING" : "CORRUPT");
  assert.equal(metadata.decision!.decisionId, submitted.decision.decisionId); assert.equal(metadata.decision!.outcome, "REJECT");
  await assert.rejects(r.read.bytes(r.s.scope, "thumbnail-b"), { code: mode === "missing" ? "THUMBNAIL_RECONCILIATION_REQUIRED" : "THUMBNAIL_INTEGRITY_CONFLICT" });
  const objects = [...r.s.storage.objects];
  // Even a total storage outage must not be consulted to terminalize valid REJECT.
  r.s.storage.head = async () => { throw new Error("REJECT must not consult current physical storage"); };
  r.s.storage.download = async () => { throw new Error("REJECT must not read current physical bytes"); };
  const result = await r.worker.execute(r.job);
  assert.equal((result.outputRef as { decision: string }).decision, "REJECT"); assert.equal(r.terminal, "REJECTED");
  assert.deepEqual(await r.worker.execute(r.job), result); assert.equal(r.queued, 1);
  assert.deepEqual([...r.s.storage.objects], objects);
});

for (const mode of ["missing", "corrupt"] as const) test(`019C V2 APPROVE worker cannot bypass later ${mode} physical candidate`, async () => {
  const r = await reviewSetupV2(); const submitted = await r.submit.execute(r.approve);
  assert.equal(submitted.decision.decision, "APPROVE"); assert.equal(submitted.decision.thumbnailSelection!.selectedVariantId, "thumbnail-a");
  r.damage(mode);
  await assert.rejects(r.worker.execute(r.job), { code: mode === "missing" ? "THUMBNAIL_RECONCILIATION_REQUIRED" : "THUMBNAIL_INTEGRITY_CONFLICT" });
  assert.equal(r.terminal, null);
});

test("019C V2 omitted physical verifier is never an APPROVE bypass", async () => {
  const r = await reviewSetupV2();
  await assert.rejects(new SubmitProductionReview(r.authorities, r.decisions).execute(r.approve), { code: "THUMBNAIL_AUTHORITY_ABSENT" });
  assert.equal(r.queued, 0); assert.equal(r.decision, null);
  await r.submit.execute(r.approve);
  await assert.rejects(new ReviewProductionStepHandler(r.authorities, r.decisions).execute(r.job), { code: "THUMBNAIL_AUTHORITY_ABSENT" });
  assert.equal(r.terminal, null);
});

test("S10BIS-019 long approved Story title is projected into the published thumbnail limit", async () => {
  const s = await thumbnailSetup();
  await s.provision.execute(s.command);
  s.setTitle("Pourquoi le ciel est bleu et les couchers de soleil rouges ?");

  const result = await s.handler.execute(s.job);

  assert.equal((result.outputRef.variants as readonly unknown[]).length, 3);
  assert.ok(Array.from(s.candidate!.title).length <= officialThumbnailTemplateV1.typography.maximumTextLength);
  assert.ok(s.candidate!.title.startsWith("Pourquoi le ciel est bleu"));
});

test("S10BIS-019 template-only snapshot renders candidates without reading asset bytes", async () => {
  const s = await thumbnailSetup();
  await s.provision.execute(s.command);
  const presentation = (await s.profiles.findExactlyOne())!;
  let candidate: ThumbnailCandidateSetV1 | null = null;
  let assetReads = 0;
  const reader: ThumbnailProductionAuthorityReader = {
    async findRuntimeForThumbnail() { return s.scope; },
    async findForThumbnail() {
      return { ...s.scope, approvedStoryTitle: "A TEMPLATE ONLY STORY", presentation, template: officialThumbnailTemplateV1, useContext, resolvedAssets: { stepRunId: "resolve-template-only", contentHash: "c".repeat(64), selectionAuthorityId: "scene-v1-000001", position: 1 }, asset: null };
    },
  };
  const candidates = {
    async find() { return candidate; },
    async persist(value: ThumbnailCandidateSetV1) { candidate = value; return value; },
  };
  const freezes = new ThumbnailExecutionAuthorityV1(s.storage, s.registry);
  const handler = new ProductionThumbnailStepHandler(reader, candidates, s.renderer, { async read() { assetReads += 1; throw new Error("template-only must not read an asset"); } }, freezes, s.now);
  const result = await handler.execute(s.job);
  assert.equal(assetReads, 0);
  assert.equal((result.outputRef.variants as readonly unknown[]).length, 3);
  const persisted = candidate as ThumbnailCandidateSetV1 | null;
  if (!persisted) throw new Error("template-only candidate was not persisted");
  assert.ok(persisted.variants.every((item) => item.variant.provenance.usePurpose === "TEMPLATE_ONLY" && !item.variant.svg.includes("<image ")));
  const freeze = await freezes.find(s.scope);
  assert.equal(freeze!.inputs.asset, null);
  const retained = [...s.registry.objects.values()].find((item) => item.objectId.startsWith("thumbnail-freeze-"))!;
  assert.equal(retained.assetId, null);
  assert.equal(retained.assetVersionId, null);
});


test("explicit v2 provisioning preserves v1 and never resolves a scope-wide profile instead", async () => {
  const s = await thumbnailSetup();
  const v1 = createThumbnailPresentationProfileV1({ ...s.command.presentation, workspaceId, channelProfileId, status: "PUBLISHED", rightsUseContext: useContext, titleSource: "APPROVED_STORY_TITLE", publishedAt: "2026-08-31T09:15:00.000Z" });
  const retained = JSON.stringify(v1);
  const versions = new Map<string, ThumbnailPresentationProfileV1>([["1", v1]]);
  const profiles = {
    async findExactlyOne(input: { workspaceId: string; channelProfileId: string; profileId?: string; profileVersion?: string }) {
      if (input.workspaceId !== workspaceId || input.channelProfileId !== channelProfileId) return null;
      if (input.profileId !== undefined && input.profileVersion !== undefined) return versions.get(input.profileVersion) ?? null;
      return v1;
    },
    async provision(candidate: ThumbnailPresentationProfileV1) { versions.set(candidate.profileVersion, candidate); return candidate; },
  };
  const command = { ...s.command, presentation: { ...s.command.presentation, profileVersion: "2" } };
  const provision = new ProvisionThumbnailAuthorityV1(s.storage, s.registry, s.catalog, profiles, useContext, s.now);
  const first = await provision.execute(command);
  assert.equal(first.outcome, "RECORDED");
  assert.equal(first.presentationProfileHash, versions.get("2")!.contentHash);
  assert.equal(JSON.stringify(versions.get("1")), retained);
  assert.notEqual(first.presentationProfileHash, v1.contentHash);
  assert.equal((await provision.execute(command)).evidenceSha256, first.evidenceSha256);
  assert.equal(s.catalog.version!.rightsDecisions.length, 3);
});

test("a historical thumbnail freeze ignores a subsequently available profile version", async () => {
 const s=await thumbnailSetup();
 await s.provision.execute(s.command);
 await s.handler.execute(s.job);
 const retained=JSON.stringify(s.candidate);
 const initial=(await s.profiles.findExactlyOne())!;
 const v2=createThumbnailPresentationProfileV1({...initial,profileVersion:"2",foreground:"#eeeeee",publishedAt:"2026-08-31T09:31:00.000Z"});
 const oldReader=s.reader.findForThumbnail.bind(s.reader);
 s.reader.findForThumbnail=async(input)=>{const source=await oldReader(input);return source?{...source,presentation:v2}:null;};
 s.setAt("2026-08-31T09:32:00.000Z");
 await s.handler.execute(s.job);
 assert.equal(JSON.stringify(s.candidate),retained);
 assert.equal(s.candidate!.presentationProfileHash,initial.contentHash);
 assert.equal(s.mutableReads,1);
});

test("historical template freeze and candidate replay remain exact after the contrast revision",async()=>{
  const s=await thumbnailSetup();
  await s.provision.execute(s.command);
  const current=s.reader.findForThumbnail.bind(s.reader);
  s.reader.findForThumbnail=async(input)=>{const source=await current(input);return source?{...source,template:thumbnailTemplateV1_0_0}:null;};
  await s.handler.execute(s.job);
  const candidate=s.candidate!;
  const freeze=(await s.freezes.find(s.scope))!;
  const retainedCandidate=JSON.stringify(candidate);
  const retainedFreeze=JSON.stringify(freeze);
  const objects=[...s.storage.objects];
  assert.equal(candidate.templateHash,"4fac4aff8961f61675c2043fea27a00fe44b0d0714db2f76d963340cda2075f6");
  assert.deepEqual(rehydrateThumbnailCandidateSetV1(candidate),candidate);
  assert.doesNotThrow(()=>assertThumbnailCandidateFreezeV1(candidate,freeze.inputs));
  assert.throws(()=>assertThumbnailCandidateFreezeV1(candidate,{...freeze.inputs,template:officialThumbnailTemplateV1}),{code:"THUMBNAIL_INTEGRITY_CONFLICT"});
  assert.throws(()=>assertThumbnailCandidateFreezeV1({...candidate,templateHash:officialThumbnailTemplateV1.contentHash},{...freeze.inputs,template:officialThumbnailTemplateV1}),{code:"THUMBNAIL_INTEGRITY_CONFLICT"});
  s.reader.findForThumbnail=current;
  s.setAt("2026-08-31T09:32:00.000Z");
  await s.handler.execute(s.job);
  assert.equal(JSON.stringify(s.candidate),retainedCandidate);
  assert.equal(JSON.stringify(await s.freezes.find(s.scope)),retainedFreeze);
  assert.deepEqual([...s.storage.objects],objects);
  assert.equal(s.mutableReads,1);
});

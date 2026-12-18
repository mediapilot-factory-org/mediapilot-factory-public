import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { createThumbnailExecutionFreezeV1, createThumbnailPresentationProfileV1, officialThumbnailTemplateV1 } from "@mediapilot/domain";
import { MemoryStorage } from "./thumbnail-authority-fixture.js";
import { thumbnailAssetBytes, thumbnailRequest, thumbnailUseContext, thumbnailWorkspaceId, thumbnailChannelProfileId } from "../../../domain/tests/thumbnail-fixture.js";
import { editorialGateReport, qcProductionRun, rightsGateReport, technicalGateReport } from "../../../domain/tests/quality-control-fixture.js";
import {
  ProductionThumbnailStepHandler,
  ProductionObjectStorageThumbnailRenderer,
  ReviewProductionStepHandler,
  SubmitProductionReview,
  S11_PRIVATE_WORKFLOW_DEFINITION_ID, S11_UPLOAD_WORKFLOW_DEFINITION_ID_V2,
  thumbnailObjectKeyV1,
  type HumanProductionReviewAuthority,
  type ProductionReviewAuthorityReader,
  type ProductionReviewDecisionRepository,
  type ThumbnailCandidateSetRepository,
  type ThumbnailProductionAuthorityReader,
} from "../../src/index.js";

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const request = thumbnailRequest();
const profile = createThumbnailPresentationProfileV1({ profileId: "presentation-v1", profileVersion: "1", workspaceId: thumbnailWorkspaceId, channelProfileId: thumbnailChannelProfileId, status: "PUBLISHED", foreground: "#ffffff", background: "#102030", rightsUseContext: thumbnailUseContext, titleSource: "APPROVED_STORY_TITLE", publishedAt: "2026-08-25T10:00:00.000Z" });
let set: import("../../src/index.js").ThumbnailCandidateSetV1 | null = null;
const candidateRepository: ThumbnailCandidateSetRepository = { async find() { return set; }, async persist(value) { if (set !== null) assert.deepEqual(value, set); set = value; return set; } };
const thumbnailStorage = new MemoryStorage();
const renderer = new ProductionObjectStorageThumbnailRenderer(thumbnailStorage);
const physicalVerifier = { async verifyAuthority(authority: HumanProductionReviewAuthority) { for (const item of authority.candidates.variants) await renderer.verify(item.variant, authority.candidates); } };

const scope = { workspaceId: thumbnailWorkspaceId, channelProfileId: thumbnailChannelProfileId, productionRunId: qcProductionRun.productionRunId, workflowRunId: "workflow-review", stepRunId: "thumbnail-step", storyId: qcProductionRun.storyId };
const thumbnailAuthorities: ThumbnailProductionAuthorityReader = { async findRuntimeForThumbnail() { return scope; }, async findForThumbnail() { return { ...scope, approvedStoryTitle: request.title, presentation: profile, template: officialThumbnailTemplateV1, useContext: thumbnailUseContext, resolvedAssets: { stepRunId: "resolved", contentHash: "a".repeat(64), selectionAuthorityId: "scene-v1-000001", position: 1 }, asset: { assetId: request.visual.assetId, assetVersionId: request.visual.assetVersionId, assetSha256: request.visual.assetSha256, objectKey: request.visual.objectKey, mimeType: request.visual.mimeType, sizeBytes: thumbnailAssetBytes.byteLength, rightsDecision: request.visual.rightsDecision } }; } };

test("thumbnail step freezes exactly three candidates without a winner", async () => {
  set = null;
  let freeze: ReturnType<typeof createThumbnailExecutionFreezeV1> | null = null;
  const handler = new ProductionThumbnailStepHandler(thumbnailAuthorities, candidateRepository, renderer, { async read() { return Uint8Array.from(thumbnailAssetBytes); } }, { async find() { return freeze; }, async record(inputs, at) { freeze ??= createThumbnailExecutionFreezeV1(inputs, at); return freeze; } }, () => new Date("2026-08-25T10:00:00.000Z"));
  const result = await handler.execute({ stepRun: { id: "thumbnail-step", workflowRunId: "workflow-review", stepKey: "media.thumbnail", status: "RUNNING", attemptCount: 1, maxAttempts: 1, manualRetryCount: 0, manualRetry: false, leaseOwner: "worker", leaseExpiresAt: new Date("2026-08-25T11:00:00.000Z"), inputRef: null, version: 1, jobAttemptId: "attempt" }, signal: new AbortController().signal });
  const persisted = set as import("../../src/index.js").ThumbnailCandidateSetV1 | null;
  assert.equal(persisted?.variants.length, 3);
  assert.deepEqual(persisted?.variants.map((item) => item.variant.variantId), ["thumbnail-a", "thumbnail-b", "thumbnail-c"]);
  assert.equal((result.outputRef as { schemaVersion: string }).schemaVersion, "thumbnail-candidate-set-ref.v1");
});

test("human approval queues review only after an explicit selection; rejection never creates one", async () => {
  const frozenCandidates = set as import("../../src/index.js").ThumbnailCandidateSetV1 | null;
  assert.ok(frozenCandidates);
  const qualityControlInput = { schemaVersion: "create-quality-control-report.v1" as const, productionRun: qcProductionRun, rights: [rightsGateReport()], editorial: editorialGateReport(), technical: technicalGateReport() };
  const quality = { schemaVersion: "pre-thumbnail-quality-evidence.v1" as const, evidenceId: "pre-qc", evidenceHash: "a".repeat(64), workspaceId: thumbnailWorkspaceId, productionRunId: qcProductionRun.productionRunId, workflowRunId: "workflow-review", stepRunId: "quality-step", finalMediaIdentity: "final-media", finalMediaObjectKey: "workspaces/x/final.mp4", finalMediaSha256: "b".repeat(64), finalMediaBytes: 12, finalMediaManifestHash: "c".repeat(64), qualityReport: {}, qualityControlInput, qualityControlInputHash: "d".repeat(64) };
  const authority: HumanProductionReviewAuthority = { workspaceId: thumbnailWorkspaceId, storyId: qcProductionRun.storyId, productionRunId: qcProductionRun.productionRunId, workflowRunId: "workflow-review", finalMediaIdentity: "final-media", qualityEvidence: quality, candidates: frozenCandidates, qualityControlInput };
  let decision: import("../../src/index.js").ProductionReviewDecisionV1 | null = null;
  const decisions: ProductionReviewDecisionRepository = {
    async recordAndQueue(value) { decision = value; return { decision: value, job: { contractVersion: 1, jobType: "review.production", stepKey: "review.production", workspaceId: value.workspaceId, workflowRunId: value.workflowRunId, stepRunId: "review-step", resourceId: value.storyId, attemptNumber: 1, correlationId: value.correlationId, idempotencyKey: "review", jobId: "job" } }; },
    async find() { return decision; },
    async terminalize(input) { return input.decision.decision === "APPROVE" ? "COMPLETED" : "REJECTED"; },
  };
  const authorities: ProductionReviewAuthorityReader = { async findForHumanDecision() { return authority; }, async findForStep() { return authority; }, async findReviewerRole() { return "REVIEWER"; } };
  const submitted = await new SubmitProductionReview(authorities, decisions, physicalVerifier).execute({ workspaceId: thumbnailWorkspaceId, productionRunId: qcProductionRun.productionRunId, reviewerId: "reviewer", decision: "APPROVE", reason: "Human review complete.", correlationId: "correlation", selectedVariantId: "thumbnail-b", selectionExplanation: "The reviewer explicitly selected the centered variant.", createId: () => "decision-1" });
  assert.equal(submitted.decision.thumbnailSelection?.selectedVariantId, "thumbnail-b");
  assert.equal(submitted.job.stepKey, "review.production");
  const command={workspaceId:thumbnailWorkspaceId,productionRunId:qcProductionRun.productionRunId,reviewerId:"reviewer",
    decision:"APPROVE" as const,reason:"Explicit human review",correlationId:"correlation",selectedVariantId:"thumbnail-b" as const,
    selectionExplanation:"Exact approved thumbnail",createId:()=>"disclosure-review"};
  for (const workflowDefinitionId of [S11_PRIVATE_WORKFLOW_DEFINITION_ID,S11_UPLOAD_WORKFLOW_DEFINITION_ID_V2]) {
    const s11Authority = {...authority,workflowDefinitionId};
    const s11Authorities: ProductionReviewAuthorityReader = {
      ...authorities,async findForHumanDecision(){return s11Authority;},async findForStep(){return s11Authority;},
    };
    let writes=0,terminalizations=0,verifications=0;
    const guardedDecisions: ProductionReviewDecisionRepository = {
      ...decisions,
      async recordAndQueue(value){writes++;return decisions.recordAndQueue(value);},
      async find(){return submitted.decision;},
      async terminalize(input){terminalizations++;return decisions.terminalize(input);},
    };
    const guardedVerifier={async verifyAuthority(value:HumanProductionReviewAuthority){verifications++;await physicalVerifier.verifyAuthority(value);}};
    await assert.rejects(new SubmitProductionReview(s11Authorities,guardedDecisions,guardedVerifier).execute(command),
      {code:"SYNTHETIC_DISCLOSURE_INVALID"});
    assert.equal(writes,0);assert.equal(verifications,0);
    await assert.rejects(new ReviewProductionStepHandler(s11Authorities,guardedDecisions,guardedVerifier).execute({
      stepRun:{id:"review-step",workflowRunId:"workflow-review",stepKey:"review.production",status:"RUNNING",
        attemptCount:1,maxAttempts:1,manualRetryCount:0,manualRetry:false,leaseOwner:"worker",
        leaseExpiresAt:new Date("2026-08-25T11:00:00.000Z"),inputRef:null,version:1,jobAttemptId:"attempt"},
      signal:new AbortController().signal,
    }),{code:"PRODUCTION_REVIEW_DECISION_INVALID"});
    assert.equal(terminalizations,0);assert.equal(verifications,0);
  }
  const syntheticDisclosure={decision:"REQUIRED",reasons:["Realistic altered event"],mediaTypes:["VIDEO"],provider:null,model:null,validUntil:null};
  for(const bad of [{...syntheticDisclosure,decision:"REVIEW"},{...syntheticDisclosure,decision:"UNKNOWN"},{...syntheticDisclosure,decidedBy:"forged"},
    {...syntheticDisclosure,ruleVersion:"caller-invented"}]){
   const before:import("../../src/index.js").ProductionReviewDecisionV1|null=decision;await assert.rejects(new SubmitProductionReview(authorities,decisions,physicalVerifier).execute({...command,syntheticDisclosure:bad}));
   assert.equal(decision,before);
  }
  const disclosed=await new SubmitProductionReview(authorities,decisions,physicalVerifier,()=>new Date("2026-10-18T12:00:00.000Z"))
    .execute({...command,syntheticDisclosure});
  const d=disclosed.decision.syntheticDisclosure!;
  assert.equal(d.decidedBy,"reviewer");assert.equal(d.productionReviewDecisionId,"disclosure-review");
  assert.equal(d.workspaceId,thumbnailWorkspaceId);assert.equal(d.channelProfileId,thumbnailChannelProfileId);
  assert.equal(d.finalMediaSha256,quality.finalMediaSha256);assert.equal(d.finalMediaIdentity,authority.finalMediaIdentity);
  assert.equal(d.decidedAt,"2026-10-18T12:00:00.000Z");assert.equal(d.containsSyntheticMedia,true);
  // Restore the earlier legacy review to retain the PRE-S11 worker compatibility assertion below.
  decision=submitted.decision;

  const result = await new ReviewProductionStepHandler(authorities, decisions, physicalVerifier).execute({ stepRun: { id: "review-step", workflowRunId: "workflow-review", stepKey: "review.production", status: "RUNNING", attemptCount: 1, maxAttempts: 1, manualRetryCount: 0, manualRetry: false, leaseOwner: "worker", leaseExpiresAt: new Date("2026-08-25T11:00:00.000Z"), inputRef: null, version: 1, jobAttemptId: "attempt" }, signal: new AbortController().signal });
  assert.equal((result.outputRef as { decision: string }).decision, "APPROVE");
  await assert.rejects(() => new SubmitProductionReview(authorities, decisions).execute({ workspaceId: thumbnailWorkspaceId, productionRunId: qcProductionRun.productionRunId, reviewerId: "reviewer", decision: "REJECT", reason: "Not acceptable.", correlationId: "correlation", selectedVariantId: "thumbnail-a", createId: () => "decision-2" }));
});

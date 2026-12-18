import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  approvedVarietyPolicyV1,
  createAsset,
  createAssetUsageLedgerEntryV1,
  createDirectAssetAcquisitionReceiptV1,
  createDirectImageAssetIdV1,
  createDirectImageInspectionReportV1,
  createDirectUserUploadHumanDecisionIdV1,
  createDirectUserUploadProvenanceV1,
  createDirectUserUploadRightsPolicyV1,
  createRenderPlanFreezeV1,
  createRenderPlanV1,
  createVarietyReviewSetV1,
  createEditorialReviewDecision,
  directImageOriginalObjectKeyV1,
  evaluateAssetRightsV1,
  evaluateDirectImageAssetIngestionV1,
  evaluateVarietyV1,
  publishRightsPolicyV1,
  recordHumanRightsDecisionV1,
  rightsHumanReviewCategories,
  validateRightsSourceProfileV1,
  validateRenderPlanFreezeV1,
  type Asset,
  type AssetIngestionDecisionV1,
  type RightsEvidenceV1,
  type RightsDecisionV1,
  type EditorialReviewDecision,
} from "@mediapilot/domain";

import type {
  ApprovedStoryAuthorityResolver,
} from "../../src/editorial/editorial-script-review-step-handlers.js";
import type {
  AssetCatalogVersionV1,
  AssetResolutionSnapshotRepository,
  ProductionApprovedScriptAuthority,
  ProductionTTSProviderRunEvidence,
} from "../../src/media-production/production-media-authorities.js";
import type {
  ResolvedAssetsOutputV1,
} from "../../src/media-production/resolved-assets-output.js";
import {
  assetCatalogMaximumVersionsV1,
  createResolvedAssetsOutputV1,
  resolvedAssetsMaxSnapshotBytesV1,
} from "../../src/media-production/resolved-assets-output.js";
import {
  ProductionGenerateVoiceStepHandler,
  ProductionResolveAssetsStepHandler,
  productionGenerateVoiceStepKey,
  productionResolveAssetsStepKey,
} from "../../src/media-production/production-media-step-handlers.js";
import type {
  GenerateAudioMasterResult,
} from "../../src/audio-master/generate-audio-master.js";
import type {
  StepHandlerInput,
} from "../../src/workflow/execute-step-job.js";
import {
  StepExecutionError,
} from "../../src/workflow/step-retry-policy.js";
import {
  ProductionObjectStorageByteAdapter,
} from "../../src/object-storage/production-object-storage-byte-adapter.js";
import { parseApprovedStoryboardV1 } from "../../src/media-production/approved-storyboard.js";

const workspaceId = "92000000-0000-4000-8000-000000000001";
const productionRunId = "92000000-0000-4000-8000-000000000002";
const workflowRunId = "92000000-0000-4000-8000-000000000003";
const storyId = "92000000-0000-4000-8000-000000000004";
const scriptVersionId = "92000000-0000-4000-8000-000000000005";
const channelProfileId = "92000000-0000-4000-8000-000000000006";
const correlationId = "correlation-s10bis-012";
const evaluatedAt = "2026-08-23T12:00:00.000Z";
const rightsUseContext = Object.freeze({
  platform: "YOUTUBE",
  territory: "EU",
  transformations: Object.freeze([] as string[]),
  attributionApplied: true,
});

function stepInput(
  stepKey: string,
  overrides: Partial<StepHandlerInput["stepRun"]> = {},
): StepHandlerInput {
  return {
    stepRun: {
      id: "step-run-012",
      workflowRunId,
      stepKey,
      status: "RUNNING",
      attemptCount: 1,
      maxAttempts: stepKey === productionGenerateVoiceStepKey ? 1 : 3,
      manualRetryCount: 0,
      manualRetry: false,
      leaseOwner: "worker-012",
      leaseExpiresAt: new Date("2026-08-23T12:01:00.000Z"),
      inputRef: {
        productionRunId,
        workspaceId,
        storyId,
        correlationId,
        frozenStrategyVersionId: "strategy-1",
        frozenTemplateVersionId: "template-1",
      },
      version: 1,
      jobAttemptId: "job-attempt-012",
      ...overrides,
    },
    signal: new AbortController().signal,
  };
}

function script(): ProductionApprovedScriptAuthority {
  return Object.freeze({
    id: scriptVersionId,
    storyId,
    storyVersion: 3,
    factsVersion: 2,
    outputHash: "a".repeat(64),
    providerRunId: "script-provider-run",
    approvedBy: "reviewer",
    approvedAt: new Date("2026-08-23T11:00:00.000Z"),
    units: Object.freeze([
      Object.freeze({
        id: "script-unit-1",
        position: 1,
        visualIntent: "Ville durable",
        factIds: Object.freeze(["entity-ville"]),
      }),
    ]),
  });
}

function authorities(
  resolveForStep?: ApprovedStoryAuthorityResolver["resolveForStep"],
): ApprovedStoryAuthorityResolver {
  return {
    resolve: async () => {
      throw new Error("not used");
    },
    resolveForStep: resolveForStep ?? (async () => ({
      runtime: {
        workflowRunId,
        productionRunId,
        workspaceId,
        storyId,
        correlationId,
        strategyVersionId: "strategy-1",
        templateVersionId: "template-1",
      },
      approved: {
        story: { channelProfileId },
        strategy: {},
        template: {},
      },
    } as Awaited<ReturnType<ApprovedStoryAuthorityResolver["resolveForStep"]>>)),
  };
}

function audioResult(
  disposition: "CREATED" | "REUSED" = "CREATED",
): GenerateAudioMasterResult {
  return {
    artifactId: "audio-artifact-1",
    generationId: "audio-generation-1",
    generationKey: "generation-key-1",
    objectKey: `workspaces/${workspaceId}/audio/master.wav`,
    manifestSha256: "b".repeat(64),
    audioSha256: "c".repeat(64),
    durationMs: 360_000,
    audioDurationMs: 360_000,
    timingId: "timing-1",
    timingHash: "d".repeat(64),
    provenance: "PROVIDER_MARKS",
    audioQualityAssessmentId: "assessment-1",
    audioQualityAssessmentHash: "e".repeat(64),
    audioQualityPolicyHash: "f".repeat(64),
    audioQualityDecision: "PASS",
    requiresReview: false,
    sizeBytes: 44_100,
    disposition,
  };
}

function providerRun(
  overrides: Partial<ProductionTTSProviderRunEvidence> = {},
): ProductionTTSProviderRunEvidence {
  return {
    id: "tts-provider-run-1",
    workspaceId,
    productionRunId,
    generationId: "audio-generation-1",
    generationStatus: "READY",
    winnerProviderRunId: "tts-provider-run-1",
    providerName: "GOOGLE",
    operation: productionGenerateVoiceStepKey,
    status: "SUCCEEDED",
    errorClassification: null,
    correlationId,
    scriptVersionId,
    attemptNumber: 1,
    maxAttempts: 1,
    ssmlHash: "1".repeat(64),
    voiceConfigVersion: "voice-v1",
    voiceConfigHash: "2".repeat(64),
    ...overrides,
  };
}

function voiceHandler(input: Readonly<{
  lineage: () => readonly ProductionTTSProviderRunEvidence[];
  generate: (value: unknown) => Promise<GenerateAudioMasterResult>;
  resolver?: ApprovedStoryAuthorityResolver;
}>): ProductionGenerateVoiceStepHandler {
  return new ProductionGenerateVoiceStepHandler(
    input.resolver ?? authorities(),
    { findForWorkflow: async () => script() },
    { findForVoice: async () => input.lineage() },
    { execute: input.generate },
    "GOOGLE",
    {
      maxInputCharacters: 100_000,
      maxAudioBytes: 10_000_000,
      timeoutMs: 10_000,
      leaseDurationMs: 30_000,
    },
  );
}

test("production voice enforces D6 exactly before durable or provider work", async () => {
  for (const override of [
    { maxAttempts: 2 },
    { attemptCount: 2 },
    { manualRetry: true, manualRetryCount: 1 },
  ]) {
    let generated = 0;
    const handler = voiceHandler({
      lineage: () => [],
      generate: async () => {
        generated += 1;
        return audioResult();
      },
    });
    await assert.rejects(
      handler.execute(stepInput(productionGenerateVoiceStepKey, override)),
      (error: unknown) =>
        error instanceof StepExecutionError &&
        error.code === "VOICE_D6_ATTEMPT_AUTHORITY_INVALID",
    );
    assert.equal(generated, 0);
  }
});

test("input_ref divergence fails closed before audio/provider execution", async () => {
  let generated = 0;
  const resolver = authorities(async (input) => {
    if (input.stepRun.inputRef?.["workspaceId"] !== workspaceId) {
      throw new StepExecutionError({
        classification: "PERMANENT",
        code: "EDITORIAL_RUNTIME_INPUT_REF_DIVERGENCE",
        message: "input_ref diverges from PostgreSQL runtime authority",
      });
    }
    throw new Error("unexpected exact input");
  });
  const handler = voiceHandler({
    resolver,
    lineage: () => [],
    generate: async () => {
      generated += 1;
      return audioResult();
    },
  });
  await assert.rejects(
    handler.execute(stepInput(productionGenerateVoiceStepKey, {
      inputRef: {
        productionRunId,
        workspaceId: "divergent-workspace",
        storyId,
        correlationId,
        frozenStrategyVersionId: "strategy-1",
        frozenTemplateVersionId: "template-1",
      },
    })),
    (error: unknown) =>
      error instanceof StepExecutionError &&
      error.code === "EDITORIAL_RUNTIME_INPUT_REF_DIVERGENCE",
  );
  assert.equal(generated, 0);
});

test("the scoped voice dispatch guard runs before the Google recorder and AudioMaster", async () => {
  const handler = new ProductionGenerateVoiceStepHandler(
    authorities(),
    { async findForWorkflow() { assert.fail("Voice dispatch guard must run before reading the script"); } },
    { async findForVoice() { assert.fail("Blocked voice reached ProviderRun lineage"); } },
    { async execute() { assert.fail("Blocked voice reached AudioMaster"); } },
    "GOOGLE",
    { maxInputCharacters: 100_000, maxAudioBytes: 10_000_000, timeoutMs: 10_000, leaseDurationMs: 30_000 },
    async (scope) => {
      assert.equal(scope.workspaceId, workspaceId);
      assert.equal(scope.productionRunId, productionRunId);
      throw new StepExecutionError({ classification: "PERMANENT", code: "PRODUCTION_PIPER_ADMISSION_REQUIRED", message: "Local voice is not admitted on this production." });
    },
  );
  await assert.rejects(() => handler.execute(stepInput(productionGenerateVoiceStepKey)),
    { code: "PRODUCTION_PIPER_ADMISSION_REQUIRED" });
});

test("Piper reuses a prepared winner only with the exact D6 job proof", async () => {
  const step = stepInput(productionGenerateVoiceStepKey);
  for (const proof of [undefined, "piper-prepared-artifact"]) {
    let runs = 0;
    let generated = 0;
    const handler = new ProductionGenerateVoiceStepHandler(authorities(), { findForWorkflow: async () => script() }, {
      async findForVoice(query) {
        if (runs++ === 0) {
          assert.equal(query.replayJobAttemptId, step.stepRun.jobAttemptId);
          return [providerRun({ providerName: "piper-siwis", generationStatus: "CREATING",
            ...(proof === undefined ? {} : { reconciledPiperArtifactId: proof }) })];
        }
        return [providerRun({ providerName: "piper-siwis" })];
      },
    }, { async execute(input) {
      generated += 1;
      assert.equal(input.reconcilePreparedArtifactId, proof);
      return audioResult();
    } }, "piper-siwis", { maxInputCharacters: 40_000, maxAudioBytes: 10_000_000, timeoutMs: 10_000, leaseDurationMs: 30_000 });
    if (proof === undefined) await assert.rejects(handler.execute(step), { code: "VOICE_PROVIDER_RECONCILIATION_REQUIRED" });
    else assert.equal((await handler.execute(step)).outputRef["providerRunId"], "tts-provider-run-1");
    assert.equal(generated, proof === undefined ? 0 : 1);
  }
});

test("Supertonic resumes a raw checkpoint only for the exact authorized prior receipt", async () => {
  const step = stepInput(productionGenerateVoiceStepKey);
  for (const [proof, artifact] of [[undefined,undefined], ["another-provider-run",undefined],
    ["tts-provider-run-1",undefined], ["tts-provider-run-1","supertonic-prepared-artifact"]] as const) {
    let runs = 0;
    let consumed = 0;
    const handler = new ProductionGenerateVoiceStepHandler(authorities(), { findForWorkflow: async () => script() }, {
      async findForVoice(query) {
        if (runs++ === 0) {
          assert.equal(query.replayJobAttemptId, step.stepRun.jobAttemptId);
          return [providerRun({ providerName:"supertonic-f1",generationStatus:"CREATING",
            ...(artifact === undefined ? {} : { reconciledNativeArtifactId:artifact }),
            ...(proof === undefined ? {} : { reconciledSupertonicReceiptId:proof }) })];
        }
        return [providerRun({ providerName:"supertonic-f1" })];
      },
    }, { async execute(input) {
      ++consumed;
      assert.equal(input.reconcileNativeVoiceCheckpointId, "tts-provider-run-1");
      assert.equal(input.reconcilePreparedArtifactId, artifact);
      return audioResult();
    } }, "supertonic-f1", { maxInputCharacters:40_000,maxAudioBytes:10_000_000,timeoutMs:10_000,leaseDurationMs:30_000 });
    if (proof === "tts-provider-run-1") assert.equal((await handler.execute(step)).outputRef["providerRunId"], proof);
    else await assert.rejects(handler.execute(step), { code:"VOICE_PROVIDER_RECONCILIATION_REQUIRED" });
    assert.equal(consumed,proof === "tts-provider-run-1" ? 1 : 0);
  }
});

test("voice passes maxAttempts=1 literally and returns exact durable ProviderRun evidence", async () => {
  let reads = 0;
  let generatedInput: Record<string, unknown> | null = null;
  const handler = voiceHandler({
    lineage: () => reads++ === 0 ? [] : [providerRun()],
    generate: async (value) => {
      generatedInput = value as Record<string, unknown>;
      return audioResult();
    },
  });
  const result = await handler.execute(stepInput(productionGenerateVoiceStepKey));
  assert.notEqual(generatedInput, null);
  const limits = (generatedInput as unknown as Record<string, unknown>)["limits"] as
    Record<string, unknown>;
  assert.equal(
    limits["maxAttempts"],
    1,
  );
  assert.equal(result.outputRef["providerRunId"], "tts-provider-run-1");
  assert.equal(result.outputRef["artifactSha256"], "c".repeat(64));
  assert.equal(result.outputRef["sizeBytes"], 44_100);
});

test("a READY winner is reused while UNKNOWN evidence causes zero blind replay", async () => {
  let reuseCalls = 0;
  const reuse = voiceHandler({
    lineage: () => [providerRun()],
    generate: async () => {
      reuseCalls += 1;
      return audioResult("REUSED");
    },
  });
  const reused = await reuse.execute(stepInput(productionGenerateVoiceStepKey));
  assert.equal(reuseCalls, 1);
  assert.equal(reused.outputRef["disposition"], "REUSED");

  let unknownCalls = 0;
  const unknown = voiceHandler({
    lineage: () => [providerRun({
      status: "UNKNOWN",
      generationStatus: "INVALID",
      winnerProviderRunId: null,
      errorClassification: "UNKNOWN_RESULT",
    })],
    generate: async () => {
      unknownCalls += 1;
      return audioResult();
    },
  });
  await assert.rejects(
    unknown.execute(stepInput(productionGenerateVoiceStepKey)),
    (error: unknown) =>
      error instanceof StepExecutionError &&
      error.code === "VOICE_PROVIDER_RECONCILIATION_REQUIRED" &&
      error.details?.["recoveryPolicy"] === "RECONCILE_BEFORE_REPLAY",
  );
  assert.equal(unknownCalls, 0);
});

test("STARTED and orphan SUCCEEDED evidence require REC-002 reconciliation with zero replay", async () => {
  for (const existing of [
    providerRun({
      status: "STARTED",
      generationStatus: "CREATING",
      winnerProviderRunId: null,
    }),
    providerRun({
      status: "SUCCEEDED",
      generationStatus: "CREATING",
      winnerProviderRunId: null,
    }),
  ]) {
    let generated = 0;
    const handler = voiceHandler({
      lineage: () => [existing],
      generate: async () => {
        generated += 1;
        return audioResult();
      },
    });
    await assert.rejects(
      handler.execute(stepInput(productionGenerateVoiceStepKey)),
      (error: unknown) =>
        error instanceof StepExecutionError &&
        error.code === "VOICE_PROVIDER_RECONCILIATION_REQUIRED" &&
        error.details?.["recoveryPolicy"] === "RECONCILE_BEFORE_REPLAY",
    );
    assert.equal(generated, 0);
  }
});

test("the explicitly reconciled irrecoverable third provider success permits only final attempt 4", async () => {
  let reads = 0;
  let generatedInput: Record<string, unknown> | null = null;
  const unknown = (
    attemptNumber: 1 | 2,
    overrides: Partial<ProductionTTSProviderRunEvidence> = {},
  ) => providerRun({
    id: `tts-provider-run-${attemptNumber}`,
    generationStatus: "CREATING",
    winnerProviderRunId: "tts-provider-run-3",
    status: "UNKNOWN",
    errorClassification: "UNKNOWN_RESULT",
    attemptNumber,
    maxAttempts: attemptNumber,
    ...overrides,
  });
  const irrecoverable = providerRun({
    id: "tts-provider-run-3",
    generationStatus: "CREATING",
    winnerProviderRunId: "tts-provider-run-3",
    status: "SUCCEEDED",
    attemptNumber: 3,
    maxAttempts: 3,
  });
  const winner = providerRun({
    id: "tts-provider-run-4",
    generationStatus: "READY",
    winnerProviderRunId: "tts-provider-run-4",
    status: "SUCCEEDED",
    attemptNumber: 4,
    maxAttempts: 4,
  });
  const finalizedUnknown = (attemptNumber: 1 | 2) => unknown(attemptNumber, {
    generationStatus: "READY",
    winnerProviderRunId: "tts-provider-run-4",
  });
  const handler = voiceHandler({
    lineage: () => reads++ === 0
      ? [unknown(1), unknown(2), irrecoverable]
      : [finalizedUnknown(1), finalizedUnknown(2), providerRun({
        ...irrecoverable,
        generationStatus: "READY",
        winnerProviderRunId: "tts-provider-run-4",
      }), winner],
    generate: async (value) => {
      generatedInput = value as Record<string, unknown>;
      return audioResult();
    },
  });

  const result = await handler.execute(stepInput(
    productionGenerateVoiceStepKey,
    { attemptCount: 4, reconciledReplayCount: 3 },
  ));

  assert.equal(
    ((generatedInput?.["limits"] as unknown as Record<string, unknown> | undefined)?.["maxAttempts"]),
    4,
  );
  assert.equal(result.outputRef["providerRunId"], "tts-provider-run-4");
});

test("attempt 4 rejects an irrecoverable success missing its durable generation pointer", async () => {
  let generated = 0;
  const unknown = (attemptNumber: 1 | 2) => providerRun({
    id: `tts-provider-run-${attemptNumber}`,
    generationStatus: "CREATING",
    winnerProviderRunId: "tts-provider-run-3",
    status: "UNKNOWN",
    errorClassification: "UNKNOWN_RESULT",
    attemptNumber,
    maxAttempts: attemptNumber,
  });
  const handler = voiceHandler({
    lineage: () => [unknown(1), unknown(2), providerRun({
      id: "tts-provider-run-3",
      generationStatus: "CREATING",
      winnerProviderRunId: null,
      status: "SUCCEEDED",
      attemptNumber: 3,
      maxAttempts: 3,
    })],
    generate: async () => {
      generated += 1;
      return audioResult();
    },
  });
  await assert.rejects(
    handler.execute(stepInput(productionGenerateVoiceStepKey, {
      attemptCount: 4,
      reconciledReplayCount: 3,
    })),
    (error: unknown) => error instanceof StepExecutionError &&
      error.code === "VOICE_PROVIDER_RECONCILIATION_REQUIRED",
  );
  assert.equal(generated, 0);
});

function knownAsset(id: string): Asset {
  return createAsset({
    id,
    workspaceId,
    assetType: "IMAGE",
    title: `Asset ${id}`,
    metadata: {
      objectKey: `workspaces/${workspaceId}/assets/${id}.png`,
      mimeType: "image/png",
      sizeBytes: 1_024,
      sha256: createHash("sha256").update(id).digest("hex"),
      dimensions: { width: 1_920, height: 1_080 },
      durationMs: null,
    },
    provenance: {
      source: { status: "KNOWN", value: "Approved library" },
      sourceUrl: { status: "KNOWN", value: "https://assets.example.test/item" },
      sourceIdentifier: { status: "KNOWN", value: id },
      occurredAt: { status: "KNOWN", value: new Date("2026-08-22T10:00:00.000Z") },
      author: { status: "KNOWN", value: "Asset author" },
    },
    createdAt: new Date("2026-08-22T11:00:00.000Z"),
  });
}

function rights(
  asset: Asset,
  assetVersionId: string,
  decision: "ALLOW" | "REVIEW" | "BLOCK" = "ALLOW",
  validUntil: string | null = null,
  decisionAt = "2026-08-22T12:00:00.000Z",
  usePurpose: "SEARCH" | "RENDER_PLAN_FREEZE" | "PUBLICATION" = "SEARCH",
  targetChannelProfileId = channelProfileId,
  useContext = rightsUseContext,
): RightsDecisionV1 {
  const profile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1",
    profileId: `profile-${asset.id}`,
    profileVersion: "1.0.0",
    workspaceId,
    scope: "WORKSPACE",
    channelProfileId: null,
    sourceCategory: "LICENSED_LIBRARY",
    status: "VALIDATED",
    defaultDecision: decision,
    requiredEvidenceKinds: ["LICENSE_MANIFEST"],
    requiredProvenanceFields: ["source"],
    restrictions: [],
    validatedBy: "rights-owner",
    validatedAt: "2026-08-20T08:00:00.000Z",
    validFrom: "2026-08-20T08:00:00.000Z",
    validUntil,
  });
  const policy = publishRightsPolicyV1({
    schemaVersion: "rights-policy.v1",
    policyId: `policy-${asset.id}`,
    policyVersion: "1.0.0",
    workspaceId,
    status: "PUBLISHED",
    sourceProfiles: [profile],
    decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"],
    humanReviewCategories: rightsHumanReviewCategories,
    publishedBy: "rights-owner",
    publishedAt: "2026-08-20T09:00:00.000Z",
  });
  return evaluateAssetRightsV1({
    decisionId: `rights-${assetVersionId}-${decision.toLowerCase()}${
      usePurpose === "SEARCH" ? "" : `-${usePurpose.toLowerCase()}`
    }`,
    assetVersionId,
    asset,
    sourceCategory: "LICENSED_LIBRARY",
    policy,
    workspaceSourceProfileId: profile.profileId,
    channelSourceProfileId: null,
    evidence: [{
      evidenceId: `evidence-${assetVersionId}-${usePurpose.toLowerCase()}`,
      assetVersionId,
      evidenceKind: "LICENSE_MANIFEST",
      contentHash: "9".repeat(64),
      evidenceObjectKey: `workspaces/${workspaceId}/rights/${assetVersionId}`,
      status: "VERIFIED",
      verifiedAt: "2026-08-20T08:00:00.000Z",
      validFrom: "2026-08-20T08:00:00.000Z",
      validUntil,
    }],
    humanDecision: null,
    parentDecisions: [],
    context: {
      workspaceId,
      channelProfileId: targetChannelProfileId,
      usePurpose,
      useContext,
      evaluatedAt: decisionAt,
    },
  });
}

function ingestion(
  asset: Asset,
  assetVersionId: string,
  approved = true,
): AssetIngestionDecisionV1 {
  if (asset.assetType === "VIDEO_CLIP") throw new Error("Archive video fixtures require a direct video ingestion decision.");
  return {
    schemaVersion: "asset-ingestion-decision.v1",
    ingestionId: `ingestion-${assetVersionId}`,
    assetVersionId,
    workspaceId,
    assetType: asset.assetType,
    status: approved ? "APPROVED" : "QUARANTINED",
    usable: approved,
    reasons: [],
    sha256: asset.metadata.sha256,
    sizeBytes: asset.metadata.sizeBytes,
    detectedMimeType: asset.metadata.mimeType,
    quarantineObjectKey: `workspaces/${workspaceId}/quarantine/${assetVersionId}`,
    destinationObjectKey: approved ? asset.metadata.objectKey : null,
    binaryIdentity: asset.metadata.sha256,
    policyRef: { policyId: "ingestion", policyVersion: "1.0.0", policyHash: "3".repeat(64) },
    sourceProfileRef: { profileId: "source", profileVersion: "1.0.0", profileHash: "4".repeat(64) },
    sourceEvidence: {
      scheme: "https",
      host: "assets.example.test",
      port: 443,
      pathHash: "6".repeat(64),
    },
    redirectEvidence: [],
    inspectorVersion: "inspector@1.0.0",
    rightsDecisionId: approved ? `rights-${assetVersionId}-allow` : null,
    evaluatedAt,
    decisionHash: "5".repeat(64),
  };
}

function catalogVersion(
  id: string,
  overrides: Partial<AssetCatalogVersionV1> = {},
): AssetCatalogVersionV1 {
  const asset = knownAsset(id);
  const assetVersionId = `version-${id}`;
  return {
    assetVersionId,
    asset,
    tags: ["durable", "ville"],
    entities: ["entity-ville"],
    provenanceComplete: true,
    ingestionDecision: ingestion(asset, assetVersionId),
    rightsDecisions: [
      rights(asset, assetVersionId),
      rights(
        asset,
        assetVersionId,
        "ALLOW",
        null,
        "2026-08-22T12:00:00.000Z",
        "RENDER_PLAN_FREEZE",
      ),
    ],
    derivative: null,
    ...overrides,
  };
}

function directUserUploadCatalogVersion(validUntil: string | null = null): AssetCatalogVersionV1 {
  const ingestionId = "direct-resolve-assets-ingestion";
  const assetVersionId = "direct-resolve-assets-version";
  const directEvaluatedAt = "2026-08-31T12:00:00.000Z";
  const quarantineObject = {
    objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/image`,
    sha256: createHash("sha256").update("direct-resolve-assets-bytes").digest("hex"),
    sizeBytes: 27,
  };
  const receipt = createDirectAssetAcquisitionReceiptV1({
    schemaVersion: "direct-asset-acquisition-receipt.v1",
    ingestionId,
    workspaceId,
    assetVersionId,
    assetType: "IMAGE",
    acquisitionKind: "USER_UPLOAD",
    actor: { type: "USER", id: "authenticated-owner" },
    quarantineObject,
    createdAt: "2026-08-22T10:00:00.000Z",
    completedAt: "2026-08-22T10:01:00.000Z",
  });
  const report = createDirectImageInspectionReportV1({
    schemaVersion: "direct-image-inspection-report.v1",
    ingestionId,
    workspaceId,
    assetVersionId,
    quarantineObject,
    status: "PASSED",
    detectedMimeType: "image/png",
    parserStatus: "VALID",
    dimensions: { width: 1_920, height: 1_080 },
    flags: {
      activeContentDetected: false,
      archiveDetected: false,
      encryptedContentDetected: false,
      polyglotDetected: false,
      trailingDataDetected: false,
    },
    malware: { status: "CLEAN", engineVersion: "clamav-1", signaturesVersion: "sig-1" },
    reasons: [],
    inspectorVersion: "direct-image-inspector-v1",
    inspectedAt: "2026-08-22T10:02:00.000Z",
  });
  const assetId = createDirectImageAssetIdV1({
    workspaceId,
    ingestionId,
    assetVersionId,
    receiptContentHash: receipt.contentHash,
  });
  const originalObjectKey = directImageOriginalObjectKeyV1({ workspaceId, assetId, assetVersionId });
  const asset = createAsset({
    id: assetId,
    workspaceId,
    assetType: "IMAGE",
    title: "Verified direct city image",
    metadata: {
      objectKey: originalObjectKey,
      mimeType: "image/png",
      sizeBytes: quarantineObject.sizeBytes,
      sha256: quarantineObject.sha256,
      dimensions: report.dimensions,
      durationMs: null,
    },
    provenance: createDirectUserUploadProvenanceV1({
      ingestionId,
      receiptContentHash: receipt.contentHash,
      completedAt: receipt.completedAt,
      author: "Real creator",
    }),
    createdAt: new Date(receipt.completedAt),
  });
  const evidenceId = "direct-resolve-assets-rights-evidence";
  const { policy, sourceProfile } = createDirectUserUploadRightsPolicyV1(workspaceId);
  const evidence: RightsEvidenceV1 = {
    evidenceId,
    assetVersionId,
    evidenceKind: "USER_UPLOAD_RIGHTS_DECLARATION_V1",
    contentHash: "8".repeat(64),
    evidenceObjectKey: `workspaces/${workspaceId}/assets/${assetId}/${assetVersionId}/rights-evidence/${evidenceId}.json`,
    status: "VERIFIED",
    verifiedAt: directEvaluatedAt,
    validFrom: directEvaluatedAt,
    validUntil,
  };
  const finalRights = (usePurpose: "SEARCH" | "RENDER_PLAN_FREEZE") => {
    const human = recordHumanRightsDecisionV1({
      schemaVersion: "human-rights-decision.v1",
      decisionId: createDirectUserUploadHumanDecisionIdV1(evidenceId, usePurpose),
      decisionVersion: "1.0.0",
      assetVersionId,
      workspaceId,
      channelProfileId,
      usePurpose,
      useContext: rightsUseContext,
      decision: "ALLOW",
      evidenceIds: [evidenceId],
      restrictions: [],
      decidedBy: "authenticated-owner",
      decidedAt: directEvaluatedAt,
      validFrom: directEvaluatedAt,
      validUntil,
    });
    return evaluateAssetRightsV1({
      decisionId: `direct-resolve-assets-${usePurpose.toLowerCase()}`,
      assetVersionId,
      asset,
      sourceCategory: "USER_UPLOAD",
      policy,
      workspaceSourceProfileId: sourceProfile.profileId,
      channelSourceProfileId: null,
      evidence: [evidence],
      humanDecision: human,
      parentDecisions: [],
      context: { workspaceId, channelProfileId, usePurpose, useContext: rightsUseContext, evaluatedAt: directEvaluatedAt },
    });
  };
  const search = finalRights("SEARCH");
  const freeze = finalRights("RENDER_PLAN_FREEZE");
  const ingestionDecision = evaluateDirectImageAssetIngestionV1({
    receipt,
    acquisitionReceiptObject: {
      objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/acquisition-receipt.v1.json`,
      sha256: "a".repeat(64),
      sizeBytes: 1_024,
      contentHash: receipt.contentHash,
    },
    report,
    inspectionReportObject: {
      objectKey: `workspaces/${workspaceId}/quarantine/${ingestionId}/inspection-report.v1.json`,
      sha256: "b".repeat(64),
      sizeBytes: 1_024,
      contentHash: report.contentHash,
    },
    asset,
    assetVersionId,
    destinationObjectKey: originalObjectKey,
    provenanceComplete: true,
    rightsDecision: search,
    rightsContext: { channelProfileId, useContext: rightsUseContext, evaluatedAt: directEvaluatedAt },
  });
  assert.equal(ingestionDecision.status, "APPROVED");
  assert.equal(search.decidedByType, "HUMAN");
  assert.equal(freeze.decidedByType, "HUMAN");
  return {
    assetVersionId,
    asset,
    tags: ["durable", "ville"],
    entities: ["entity-ville"],
    provenanceComplete: true,
    ingestionDecision,
    rightsDecisions: [search, freeze],
    derivative: null,
  };
}

async function resolveAssets(
  versions: readonly AssetCatalogVersionV1[],
  snapshots: AssetResolutionSnapshotRepository = memorySnapshots(),
  resolvedAt = evaluatedAt,
  approvedScript = script(),
  context = rightsUseContext,
): Promise<Record<string, unknown>> {
  const handler = new ProductionResolveAssetsStepHandler(
    authorities(),
    { findForWorkflow: async () => approvedScript },
    { listKnownVersions: async () => versions },
    snapshots,
    { rightsUseContext: context, maximumCatalogVersions: 20 },
    () => new Date(resolvedAt),
  );
  const result = await handler.execute(stepInput(productionResolveAssetsStepKey));
  return result.outputRef;
}

function memorySnapshots(): AssetResolutionSnapshotRepository {
  let durable: ResolvedAssetsOutputV1 | null = null;
  return {
    findByStepRun: async () => durable,
    record: async (candidate) => {
      durable ??= candidate;
      return durable;
    },
  };
}

function twoImageStoryboard(first: AssetCatalogVersionV1, second: AssetCatalogVersionV1) {
  const narration = "The approved narration stays exact.";
  const source = JSON.stringify({
    assets: [first, second].map(({ asset }) => ({ id: asset.id, imageSHA256: asset.metadata.sha256 })),
    units: [{
      narration, startMs: 0, endMs: 2_000, layout: "SUCCESSIVE_SHOTS", manufactureDisclaimer: null,
      shots: [first, second].map(({ asset }, index) => ({
        assetId: asset.id, imageSHA256: asset.metadata.sha256,
        startMs: index * 1_000, endMs: (index + 1) * 1_000, durationMs: 1_000,
        cropNormalizedXYWH: [0, 0, 1, 1], scaleLabel: null,
      })),
    }],
  });
  return {
    ...script(),
    units: script().units.map((unit) => ({ ...unit, text: narration })),
    storyboard: parseApprovedStoryboardV1(source, createHash("sha256").update(source).digest("hex")),
  };
}

test("the exact approved storyboard resolves every shot independently of unrelated catalog labels", async () => {
  const first = catalogVersion("storyboard-first", { tags: ["unrelated"], entities: ["unrelated"] });
  const second = catalogVersion("storyboard-second", { tags: [], entities: [] });
  const source = twoImageStoryboard(first, second);
  const result = await resolveAssets([first, second], memorySnapshots(), evaluatedAt, source) as unknown as ResolvedAssetsOutputV1;
  assert.equal(result.selections[0]?.outcome, "ASSET");
  assert.equal(result.selections[0]?.asset?.assetVersionId, first.assetVersionId);
  assert.equal(result.storyboard?.storyboardHash, source.storyboard.storyboardHash);
  assert.deepEqual(result.storyboard?.units[0]?.shots.map((shot) => shot.asset.assetVersionId),
    [first.assetVersionId, second.assetVersionId]);
  assert.equal(result.storyboard?.units[0]?.scene.shots[1]?.usageSlot, "shot-2");
});

test("a missing or unauthorized secondary storyboard image blocks resolution without a template fallback", async () => {
  const first = catalogVersion("storyboard-required-first");
  const second = catalogVersion("storyboard-required-second");
  const source = twoImageStoryboard(first, second);
  for (const candidates of [[first], [first, { ...second, rightsDecisions: [] }]]) {
    const snapshots = memorySnapshots();
    await assert.rejects(resolveAssets(candidates, snapshots, evaluatedAt, source),
      (error: unknown) => error instanceof StepExecutionError && error.code === "ASSET_STORYBOARD_IMAGE_UNAVAILABLE");
    assert.equal(await snapshots.findByStepRun({ stepRunId: "unused" }), null);
  }
  await assert.rejects(resolveAssets([first, second], memorySnapshots(), evaluatedAt, {
    ...source, units: source.units.map((unit) => ({ ...unit, text: unit.text + " changed" })),
  }), (error: unknown) => error instanceof StepExecutionError && error.code === "ASSET_STORYBOARD_SCRIPT_MISMATCH");
});

test("the reviewed synthetic storyboard resolves all 72 units, 126 plans and 133 asset usages", async () => {
  const raw = readFileSync(new URL(
    "../../../../docs/fixtures/storyboard/storyboard.v2.json",
    import.meta.url,
  ), "utf8").replaceAll("\r\n", "\n");
  const storyboard = parseApprovedStoryboardV1(raw, "efbb51a34b1b8299036289dac8b2d064f6320315af585fa939e98e8bd5cb1c9a");
  const doc = JSON.parse(raw) as {
    assets: { id: string; imageSHA256: string }[];
    units: { startMs: number; endMs: number }[];
  };
  const context = { ...rightsUseContext, transformations: ["CROP", "PAN_ZOOM", "RESIZE"] };
  const candidates = doc.assets.map((declared) => {
    const base = knownAsset("offline-fixture-" + declared.id);
    const asset = createAsset({ ...base, metadata: { ...base.metadata, sha256: declared.imageSHA256 } });
    const version = catalogVersion(asset.id);
    return {
      ...version, asset, tags: ["unrelated"], entities: ["unrelated"],
      ingestionDecision: ingestion(asset, version.assetVersionId),
      rightsDecisions: (["SEARCH", "RENDER_PLAN_FREEZE"] as const).map((purpose) =>
        rights(asset, version.assetVersionId, "ALLOW", null, evaluatedAt, purpose, channelProfileId, context)),
    };
  });
  const source: ProductionApprovedScriptAuthority = {
    ...script(), storyboard,
    units: storyboard.units.map((unit, index) => ({
      id: "offline-unit-" + (index + 1), position: index + 1,
      visualIntent: "Documentary image", factIds: [], text: unit.narration,
    })),
  };
  const result = await resolveAssets(candidates, memorySnapshots(), evaluatedAt, source, context) as unknown as ResolvedAssetsOutputV1;
  assert.equal(result.selections.length, 72);
  assert.ok(result.selections.every((selection) => selection.outcome === "ASSET"));
  assert.equal(result.storyboard?.units.flatMap((unit) => unit.shots).length, 133);
  assert.equal(new Set(result.storyboard?.units.flatMap((unit) => unit.shots.map((shot) => shot.asset.assetSha256))).size, 10);
  assert.equal(result.storyboard?.units.reduce((sum, { scene }) =>
    sum + (scene.layout === "PANELS_SIMULTANEOUS" ? 1 : scene.shots.length), 0), 126);

  const resolved = result.storyboard!;
  const timingUnits = source.units.map((unit, index) => ({
    scriptUnitId: unit.id,
    position: unit.position,
    startMs: doc.units[index]!.startMs,
    endMs: doc.units[index]!.endMs,
  }));
  const durationMs = timingUnits.at(-1)!.endMs;
  const scenes = resolved.units.map((unit, index) => ({
    sceneId: result.selections[index]!.association.selectionAuthorityId,
    position: index + 1,
    startMs: timingUnits[index]!.startMs,
    endMs: timingUnits[index]!.endMs,
    durationMs: timingUnits[index]!.endMs - timingUnits[index]!.startMs,
    narrativeUnitIds: [source.units[index]!.id],
    layoutId: null,
    assets: unit.shots.map(({ asset }, shotIndex) => ({
      usageSlot: unit.scene.shots[shotIndex]!.usageSlot,
      assetVersionId: asset.assetVersionId,
      assetSha256: asset.assetSha256,
      rightsDecisionId: asset.rightsDecisionId,
      rightsDecisionHash: asset.rightsDecisionHash,
    })),
    storyboard: unit.scene,
  }));
  const plan = createRenderPlanV1({
    renderPlanId: "offline-art-deco-complete-storyboard",
    workspaceId, channelProfileId, productionRunId, versionNumber: 1,
    status: "VALIDATED", scriptVersionId, scriptContentHash: source.outputHash,
    audioMaster: { generationId: "offline-audio", artifactId: "offline-audio-artifact", artifactSha256: "6".repeat(64), durationMs },
    narrativeTiming: {
      timingId: "offline-timing", timingHash: "7".repeat(64), scriptVersionId,
      generationId: "offline-audio", artifactId: "offline-audio-artifact", durationMs, units: timingUnits,
    },
    templateVersion: { templateVersionId: "offline-template", templateVersion: "1.0.1", contentHash: "8".repeat(64) },
    varietyPolicy: {
      policyVersion: approvedVarietyPolicyV1.policyVersion,
      policyHash: approvedVarietyPolicyV1.contentHash,
      thresholds: approvedVarietyPolicyV1.thresholds,
    },
    scenes, createdAt: evaluatedAt, validatedAt: evaluatedAt, frozenAt: null, supersededAt: null,
  });
  const sceneSelections = result.selections.map((selection) => ({
    sceneId: selection.association.selectionAuthorityId,
    outcome: selection.outcome,
    reasonCode: selection.reasonCode,
    asset: selection.asset,
  }));
  const candidateById = new Map(candidates.map((candidate) => [candidate.assetVersionId, candidate]));
  const assets = scenes.flatMap((scene) => scene.assets.map((asset) => {
    const candidate = candidateById.get(asset.assetVersionId)!;
    return {
      sceneId: scene.sceneId, usageSlot: asset.usageSlot,
      assetId: candidate.asset.id, assetVersionId: asset.assetVersionId, assetSha256: asset.assetSha256,
      rightsDecision: candidate.rightsDecisions.find((decision) => decision.usePurpose === "RENDER_PLAN_FREEZE")!,
      derivative: null,
    };
  }));
  const varietyReport = evaluateVarietyV1({
    policy: approvedVarietyPolicyV1, renderPlan: plan, sceneSelections, historicalRenderPlans: [],
  });
  assert.equal(varietyReport.decision, "BLOCK");
  assert.equal(varietyReport.evaluatedScenes.length, 133);
  assert.throws(() => createRenderPlanFreezeV1({
    sourceRenderPlan: plan, varietyReport, sceneSelections, historicalRenderPlans: [], assets, storyId, frozenAt: evaluatedAt,
  }), /BLOCK/u);

  // Synthetic decisions exist only inside this test and cover this exact report.
  // They do not stand in for the real dossier's seventeen editorial decisions.
  const set = createVarietyReviewSetV1({
    id: "97000000-0000-4000-8000-000000000001",
    dossierHash: "9".repeat(64), storyboardHash: storyboard.storyboardHash, storyId, renderPlan: plan, varietyReport,
  });
  let history: readonly EditorialReviewDecision[] = [];
  for (const [index, proposal] of set.proposals.entries()) {
    history = [...history, createEditorialReviewDecision(set, history, {
      commandId: "97000000-0000-4000-8000-" + String(index + 100).padStart(12, "0"),
      proposalId: proposal.id, dossierHash: set.dossierHash, storyboardHash: set.storyboardHash,
      expectedHead: history.at(-1)?.hash ?? null,
      decision: "ACCEPT", reason: "OFFLINE SYNTHETIC TEST ONLY — exact pedagogical finding coverage.",
    }, "97000000-0000-4000-8000-000000000002", evaluatedAt)];
  }
  const freeze = createRenderPlanFreezeV1({
    sourceRenderPlan: plan, varietyReport, sceneSelections, historicalRenderPlans: [], assets, storyId,
    frozenAt: evaluatedAt, varietyReview: { set, history },
  });
  assert.equal(freeze.varietyReport.decision, "BLOCK");
  assert.equal(freeze.assets.length, 133);
  assert.equal(freeze.expectedUsageLedgerEntries.length, 133);
  assert.equal(validateRenderPlanFreezeV1({
    freeze, persistedUsageLedgerEntries: freeze.expectedUsageLedgerEntries.map(createAssetUsageLedgerEntryV1),
  }).verdict, "PASS");
});

test("unknown, un-ingested, and unapproved assets cannot leave TEMPLATE_ONLY", async () => {
  const known = catalogVersion("known");
  const cases: readonly (readonly AssetCatalogVersionV1[])[] = [
    [],
    [{ ...known, ingestionDecision: null }],
    [{
      ...known,
      ingestionDecision: ingestion(known.asset, known.assetVersionId, false),
    }],
  ];
  for (const versions of cases) {
    const output = await resolveAssets(versions);
    const selection = (output["selections"] as readonly Record<string, unknown>[])[0]!;
    assert.equal(selection["outcome"], "TEMPLATE_ONLY");
    assert.equal(selection["reasonCode"], "NO_ELIGIBLE_ASSET");
    assert.equal(selection["asset"], null);
  }
});

test("missing, non-ALLOW, and stale RightsDecision evidence is rejected", async () => {
  const base = catalogVersion("rights-cases");
  const review = rights(base.asset, base.assetVersionId, "REVIEW");
  const stale = rights(
    base.asset,
    base.assetVersionId,
    "ALLOW",
    "2026-08-22T23:00:00.000Z",
  );
  for (const rightsDecisions of [[], [review], [stale]]) {
    const output = await resolveAssets([{ ...base, rightsDecisions }]);
    const selection = (output["selections"] as readonly Record<string, unknown>[])[0]!;
    assert.equal(selection["outcome"], "TEMPLATE_ONLY");
    assert.equal(selection["asset"], null);
  }
});

test("a historical ALLOW cannot override the latest exact REVIEW decision", async () => {
  const base = catalogVersion("latest-rights");
  const historicalAllow = rights(
    base.asset,
    base.assetVersionId,
    "ALLOW",
    null,
    "2026-08-21T12:00:00.000Z",
  );
  const latestReview = rights(
    base.asset,
    base.assetVersionId,
    "REVIEW",
    null,
    "2026-08-22T12:00:00.000Z",
  );
  const output = await resolveAssets([{
    ...base,
    rightsDecisions: [historicalAllow, latestReview],
  }]);
  const selection = (output["selections"] as readonly Record<string, unknown>[])[0]!;
  assert.equal(selection["outcome"], "TEMPLATE_ONLY");
  assert.equal(selection["asset"], null);
});

test("eligible asset selection is deterministic and sufficient for RenderPlanAssetRefV1", async () => {
  const laterId = catalogVersion("z-asset");
  const earlierId = catalogVersion("a-asset");
  const first = await resolveAssets([laterId, earlierId]);
  const second = await resolveAssets([earlierId, laterId]);
  assert.deepEqual(first, second);
  const selection = (first["selections"] as readonly Record<string, unknown>[])[0]!;
  const evidence = selection["asset"] as Record<string, unknown>;
  assert.equal(evidence["assetVersionId"], "version-a-asset");
  assert.match(String(evidence["assetSha256"]), /^[0-9a-f]{64}$/u);
  assert.equal(
    evidence["rightsDecisionId"],
    "rights-version-a-asset-allow-render_plan_freeze",
  );
  assert.match(String(evidence["rightsDecisionHash"]), /^[0-9a-f]{64}$/u);
  assert.equal((selection["association"] as Record<string, unknown>)["usageSlot"], "primary");
  assert.match(String(first["contentHash"]), /^[0-9a-f]{64}$/u);
});

test("real media.resolve_assets selects a provisioned direct USER_UPLOAD AssetVersion", async () => {
  const direct = directUserUploadCatalogVersion();
  const output = await resolveAssets(
    [direct],
    memorySnapshots(),
    "2026-08-31T12:00:00.000Z",
  ) as unknown as ResolvedAssetsOutputV1;
  const selection = output.selections[0]!;
  assert.equal(selection.outcome, "ASSET");
  assert.equal(selection.asset?.assetVersionId, direct.assetVersionId);
  assert.equal(selection.asset?.assetSha256, direct.asset.metadata.sha256);
  assert.equal(
    selection.searchAuthority?.rightsDecisionId,
    direct.rightsDecisions.find((decision) => decision.usePurpose === "SEARCH")?.decisionId,
  );
  assert.equal(
    selection.asset?.rightsDecisionId,
    direct.rightsDecisions.find((decision) => decision.usePurpose === "RENDER_PLAN_FREEZE")?.decisionId,
  );
});

test("real media.resolve_assets refuses partial or expired direct human Rights authority", async () => {
  const direct = directUserUploadCatalogVersion();
  for (const candidate of [
    { ...direct, rightsDecisions: direct.rightsDecisions.filter((decision) => decision.usePurpose === "SEARCH") },
    { ...direct, rightsDecisions: direct.rightsDecisions.filter((decision) => decision.usePurpose === "RENDER_PLAN_FREEZE") },
    directUserUploadCatalogVersion("2026-08-31T12:30:00.000Z"),
  ]) {
    const output = await resolveAssets([candidate], memorySnapshots(), "2026-08-31T13:00:00.000Z") as unknown as ResolvedAssetsOutputV1;
    assert.equal(output.selections[0]!.outcome, "TEMPLATE_ONLY");
    assert.equal(output.selections[0]!.asset, null);
  }
});

test("unrelated rights scopes cannot shadow or authorize exact SEARCH and RENDER_PLAN_FREEZE", async () => {
  const base = catalogVersion("scoped-rights");
  const searchAllow = rights(base.asset, base.assetVersionId);
  const freezeAllow = rights(
    base.asset,
    base.assetVersionId,
    "ALLOW",
    null,
    "2026-08-22T12:00:00.000Z",
    "RENDER_PLAN_FREEZE",
  );
  const unrelated = [
    rights(
      base.asset,
      base.assetVersionId,
      "BLOCK",
      null,
      "2026-08-22T12:59:00.000Z",
      "PUBLICATION",
    ),
    rights(
      base.asset,
      base.assetVersionId,
      "BLOCK",
      null,
      "2026-08-22T12:58:00.000Z",
      "SEARCH",
      "92000000-0000-4000-8000-000000000099",
    ),
    rights(
      base.asset,
      base.assetVersionId,
      "BLOCK",
      null,
      "2026-08-22T12:57:00.000Z",
      "RENDER_PLAN_FREEZE",
      channelProfileId,
      { ...rightsUseContext, transformations: ["CROP"] },
    ),
  ];
  const output = await resolveAssets([{
    ...base,
    rightsDecisions: [searchAllow, freezeAllow, ...unrelated],
  }]) as unknown as ResolvedAssetsOutputV1;
  const selected = output.selections[0]!;
  assert.equal(selected.outcome, "ASSET");
  assert.equal(
    selected.searchAuthority?.rightsDecisionId,
    searchAllow.decisionId,
  );
  assert.equal(selected.asset?.rightsDecisionId, freezeAllow.decisionId);

  const exactReview = rights(
    base.asset,
    base.assetVersionId,
    "REVIEW",
    null,
    "2026-08-22T12:30:00.000Z",
    "RENDER_PLAN_FREEZE",
  );
  const rejected = await resolveAssets([{
    ...base,
    rightsDecisions: [searchAllow, freezeAllow, exactReview, ...unrelated],
  }]) as unknown as ResolvedAssetsOutputV1;
  assert.equal(rejected.selections[0]?.outcome, "TEMPLATE_ONLY");

  const ambiguousReview = rights(
    base.asset,
    base.assetVersionId,
    "REVIEW",
    null,
    freezeAllow.evaluatedAt,
    "RENDER_PLAN_FREEZE",
  );
  const ambiguous = await resolveAssets([{
    ...base,
    rightsDecisions: [searchAllow, freezeAllow, ambiguousReview],
  }]) as unknown as ResolvedAssetsOutputV1;
  assert.equal(ambiguous.selections[0]?.outcome, "TEMPLATE_ONLY");
});

test("resolve_assets snapshot survives crash replay, clock advance, and new catalog evidence", async () => {
  const snapshots = memorySnapshots();
  let versions: readonly AssetCatalogVersionV1[] = [
    catalogVersion("z-initial"),
  ];
  let catalogReads = 0;
  let clockReads = 0;
  let clock = new Date(evaluatedAt);
  const handler = new ProductionResolveAssetsStepHandler(
    authorities(),
    { findForWorkflow: async () => script() },
    {
      listKnownVersions: async () => {
        catalogReads += 1;
        return versions;
      },
    },
    snapshots,
    { rightsUseContext, maximumCatalogVersions: 20 },
    () => {
      clockReads += 1;
      return clock;
    },
  );
  const first = await handler.execute(
    stepInput(productionResolveAssetsStepKey),
  );
  versions = [catalogVersion("a-new"), ...versions];
  clock = new Date("2026-08-24T12:00:00.000Z");

  // Simulate process loss after the snapshot commit but before StepRun completion.
  const replay = await handler.execute(
    stepInput(productionResolveAssetsStepKey),
  );
  assert.deepEqual(replay.outputRef, first.outputRef);
  assert.equal(catalogReads, 1);
  assert.equal(clockReads, 1);
  assert.equal(
    ((replay.outputRef["selections"] as readonly ResolvedAssetsOutputV1["selections"][number][])[0]?.asset?.assetVersionId),
    "version-z-initial",
  );
});

test("resolve_assets enforces hard catalog, rights-history, and snapshot-size bounds", async () => {
  let catalogCalled = false;
  const invalidPolicy = new ProductionResolveAssetsStepHandler(
    authorities(),
    { findForWorkflow: async () => script() },
    {
      listKnownVersions: async () => {
        catalogCalled = true;
        return [];
      },
    },
    memorySnapshots(),
    {
      rightsUseContext,
      maximumCatalogVersions: assetCatalogMaximumVersionsV1 + 1,
    },
  );
  await assert.rejects(
    invalidPolicy.execute(stepInput(productionResolveAssetsStepKey)),
    (error: unknown) =>
      error instanceof StepExecutionError &&
      error.code === "ASSET_RESOLUTION_POLICY_INVALID",
  );
  assert.equal(catalogCalled, false);

  const base = catalogVersion("rights-bound");
  const excessiveExactHistory = [
    rights(base.asset, base.assetVersionId),
    rights(base.asset, base.assetVersionId, "ALLOW", null, "2026-08-22T11:00:00.000Z", "RENDER_PLAN_FREEZE"),
    rights(base.asset, base.assetVersionId, "REVIEW", null, "2026-08-22T12:00:00.000Z", "RENDER_PLAN_FREEZE"),
    rights(base.asset, base.assetVersionId, "BLOCK", null, "2026-08-22T13:00:00.000Z", "RENDER_PLAN_FREEZE"),
  ];
  await assert.rejects(
    resolveAssets([{ ...base, rightsDecisions: excessiveExactHistory }]),
    (error: unknown) =>
      error instanceof StepExecutionError &&
      error.code === "ASSET_RIGHTS_HISTORY_BOUND_EXCEEDED",
  );

  assert.equal(resolvedAssetsMaxSnapshotBytesV1, 524_288);
  const longText = "x".repeat(256);
  const oversizedSelections = Array.from({ length: 1_000 }, (_, index) => ({
    association: {
      kind: "SCRIPT_UNIT" as const,
      scriptUnitId: longText,
      position: index + 1,
      selectionAuthorityId: `scene-v1-${String(index + 1).padStart(6, "0")}`,
      usageSlot: "primary" as const,
      visualIntentHash: "1".repeat(64),
    },
    outcome: "ASSET" as const,
    reasonCode: null,
    searchAuthority: {
      rightsDecisionId: longText,
      rightsDecisionHash: "2".repeat(64),
    },
    asset: {
      assetId: longText,
      assetVersionId: longText,
      assetSha256: "3".repeat(64),
      rightsDecisionId: longText,
      rightsDecisionHash: "4".repeat(64),
      derivativeParent: null,
    },
  }));
  assert.throws(
    () => createResolvedAssetsOutputV1({
      stepRunId: "step-bound",
      workflowRunId: "workflow-bound",
      workspaceId,
      productionRunId,
      channelProfileId,
      scriptVersionId,
      scriptOutputHash: "5".repeat(64),
      evaluatedAt,
      rightsUseContext,
      selections: oversizedSelections,
    }),
    /524288-byte/,
  );
});

test("resolve_assets output freezes existing render-plan.v1 and creates RENDER_PLAN ledger evidence", async () => {
  const version = catalogVersion("freeze-consumable");
  const output = await resolveAssets([version]) as unknown as ResolvedAssetsOutputV1;
  const resolvedSelection = output.selections[0]!;
  assert.equal(resolvedSelection.outcome, "ASSET");
  const selectedAsset = resolvedSelection.asset!;
  const freezeRights = version.rightsDecisions.find(
    (decision) =>
      decision.decisionId === selectedAsset.rightsDecisionId,
  )!;
  assert.equal(freezeRights.usePurpose, "RENDER_PLAN_FREEZE");
  const sceneId = resolvedSelection.association.selectionAuthorityId;
  const sceneSelections = [{
    sceneId,
    outcome: "ASSET" as const,
    reasonCode: null,
    asset: selectedAsset,
  }];
  const sourceRenderPlan = createRenderPlanV1({
    renderPlanId: "render-plan-resolved-assets",
    workspaceId,
    channelProfileId,
    productionRunId,
    versionNumber: 1,
    status: "VALIDATED",
    scriptVersionId,
    scriptContentHash: script().outputHash,
    audioMaster: {
      generationId: "generation-resolved-assets",
      artifactId: "artifact-resolved-assets",
      artifactSha256: "6".repeat(64),
      durationMs: 1_000,
    },
    narrativeTiming: {
      timingId: "timing-resolved-assets",
      timingHash: "7".repeat(64),
      scriptVersionId,
      generationId: "generation-resolved-assets",
      artifactId: "artifact-resolved-assets",
      durationMs: 1_000,
      units: [{
        scriptUnitId: "script-unit-1",
        position: 1,
        startMs: 0,
        endMs: 1_000,
      }],
    },
    templateVersion: {
      templateVersionId: "template-1",
      templateVersion: "1.0.0",
      contentHash: "8".repeat(64),
    },
    varietyPolicy: {
      policyVersion: approvedVarietyPolicyV1.policyVersion,
      policyHash: approvedVarietyPolicyV1.contentHash,
      thresholds: approvedVarietyPolicyV1.thresholds,
    },
    scenes: [{
      sceneId,
      position: 1,
      startMs: 0,
      endMs: 1_000,
      durationMs: 1_000,
      narrativeUnitIds: ["script-unit-1"],
      layoutId: null,
      assets: [{
        usageSlot: "primary",
        assetVersionId: selectedAsset.assetVersionId,
        assetSha256: selectedAsset.assetSha256,
        rightsDecisionId: selectedAsset.rightsDecisionId,
        rightsDecisionHash: selectedAsset.rightsDecisionHash,
      }],
    }],
    createdAt: "2026-08-23T11:50:00.000Z",
    validatedAt: "2026-08-23T11:59:00.000Z",
    frozenAt: null,
    supersededAt: null,
  });
  const varietyReport = evaluateVarietyV1({
    policy: approvedVarietyPolicyV1,
    renderPlan: sourceRenderPlan,
    sceneSelections,
    historicalRenderPlans: [],
  });
  const freeze = createRenderPlanFreezeV1({
    sourceRenderPlan,
    varietyReport,
    sceneSelections,
    historicalRenderPlans: [],
    assets: [{
      sceneId,
      usageSlot: "primary",
      assetId: selectedAsset.assetId,
      assetVersionId: selectedAsset.assetVersionId,
      assetSha256: selectedAsset.assetSha256,
      rightsDecision: freezeRights,
      derivative: null,
    }],
    storyId,
    frozenAt: evaluatedAt,
  });
  const persistedUsageLedgerEntries = freeze.expectedUsageLedgerEntries.map(
    (entry) => createAssetUsageLedgerEntryV1(entry),
  );
  assert.equal(persistedUsageLedgerEntries.length, 1);
  assert.equal(persistedUsageLedgerEntries[0]?.usageKind, "RENDER_PLAN");
  assert.equal(
    persistedUsageLedgerEntries[0]?.rightsDecision.usePurpose,
    "RENDER_PLAN_FREEZE",
  );
  assert.equal(
    validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries }).verdict,
    "PASS",
  );
});

test("AudioMaster bytes cross the production object-storage port with exact size and hash", async () => {
  const bytes = Buffer.from("durable-audio-bytes", "utf8");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  let persisted = Buffer.alloc(0);
  const adapter = new ProductionObjectStorageByteAdapter({
    head: async () => ({ exists: false }),
    putIfAbsent: async (request) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request.body) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      persisted = Buffer.concat(chunks);
      assert.equal(request.sizeBytes, bytes.byteLength);
      assert.equal(request.sha256, sha256);
      assert.equal(
        createHash("sha256").update(persisted).digest("hex"),
        request.sha256,
      );
      return {
        outcome: "CREATED",
        object: {
          objectKey: request.objectKey,
          mimeType: request.mimeType,
          sizeBytes: request.sizeBytes,
          sha256: request.sha256,
          metadata: request.metadata,
          etag: "etag-1",
        },
      };
    },
  });
  const result = await adapter.putIfAbsent({
    objectKey: `workspaces/${workspaceId}/audio/master.wav`,
    bytes,
    mimeType: "audio/wav",
    sha256,
    metadata: {
      "artifact-id": "artifact-1",
      "generation-key": "generation-key-1",
      sha256,
    },
  });
  assert.equal(result.outcome, "CREATED");
  assert.deepEqual(persisted, bytes);
});

test("reconciled voice attempt 2 consumes one prior UNKNOWN and yields one new winner", async () => {
  let reads = 0;
  let generatedInput: Record<string, unknown> | null = null;
  const priorUnknown = providerRun({
    status: "UNKNOWN",
    generationStatus: "CREATING",
    winnerProviderRunId: null,
    errorClassification: "UNKNOWN_RESULT",
  });
  const replayWinner = providerRun({
    id: "tts-provider-run-2",
    status: "SUCCEEDED",
    generationStatus: "READY",
    winnerProviderRunId: "tts-provider-run-2",
    attemptNumber: 2,
    maxAttempts: 2,
  });
  const handler = voiceHandler({
    lineage: () => reads++ === 0
      ? [priorUnknown]
      : [
          { ...priorUnknown, generationStatus: "READY", winnerProviderRunId: replayWinner.id },
          replayWinner,
        ],
    generate: async (value) => {
      generatedInput = value as Record<string, unknown>;
      return audioResult();
    },
  });
  const result = await handler.execute(stepInput(productionGenerateVoiceStepKey, {
    attemptCount: 2,
    reconciledReplayCount: 1,
  }));
  assert.notEqual(generatedInput, null);
  assert.equal(generatedInput!["attemptNumber"], 2);
  const limits = generatedInput!["limits"] as Record<string, unknown>;
  assert.equal(limits["maxAttempts"], 2);
  assert.equal(result.outputRef["providerRunId"], replayWinner.id);
  assert.equal(result.outputRef["disposition"], "CREATED");
});

test("reconciled voice attempt 2 rejects any lineage other than one preserved UNKNOWN", async () => {
  let generated = 0;
  const handler = voiceHandler({
    lineage: () => [providerRun()],
    generate: async () => {
      generated += 1;
      return audioResult();
    },
  });
  await assert.rejects(
    handler.execute(stepInput(productionGenerateVoiceStepKey, {
      attemptCount: 2,
      reconciledReplayCount: 1,
    })),
    (error: unknown) =>
      error instanceof StepExecutionError &&
      error.code === "VOICE_PROVIDER_RECONCILIATION_REQUIRED",
  );
  assert.equal(generated, 0);
});


test("reconciled voice attempt 3 preserves two UNKNOWN attempts and yields one final winner", async () => {
  let reads = 0;
  let generatedInput: Record<string, unknown> | null = null;
  const prior1 = providerRun({
    status: "UNKNOWN",
    generationStatus: "CREATING",
    winnerProviderRunId: null,
    errorClassification: "UNKNOWN_RESULT",
  });
  const prior2 = providerRun({
    id: "tts-provider-run-2",
    status: "UNKNOWN",
    generationStatus: "CREATING",
    winnerProviderRunId: null,
    errorClassification: "UNKNOWN_RESULT",
    attemptNumber: 2,
    maxAttempts: 2,
  });
  const winner3 = providerRun({
    id: "tts-provider-run-3",
    status: "SUCCEEDED",
    generationStatus: "READY",
    winnerProviderRunId: "tts-provider-run-3",
    attemptNumber: 3,
    maxAttempts: 3,
  });
  const handler = voiceHandler({
    lineage: () => reads++ === 0
      ? [prior1, prior2]
      : [
          { ...prior1, generationStatus: "READY", winnerProviderRunId: winner3.id },
          { ...prior2, generationStatus: "READY", winnerProviderRunId: winner3.id },
          winner3,
        ],
    generate: async (value) => {
      generatedInput = value as Record<string, unknown>;
      return audioResult();
    },
  });

  const result = await handler.execute(stepInput(productionGenerateVoiceStepKey, {
    attemptCount: 3,
    reconciledReplayCount: 2,
  }));

  assert.notEqual(generatedInput, null);
  assert.equal(generatedInput!["attemptNumber"], 3);
  const limits = generatedInput!["limits"] as Record<string, unknown>;
  assert.equal(limits["maxAttempts"], 3);
  assert.equal(result.outputRef["providerRunId"], winner3.id);
});

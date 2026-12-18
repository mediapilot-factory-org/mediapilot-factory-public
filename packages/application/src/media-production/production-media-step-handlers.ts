import { createHash } from "node:crypto";

import {
  archiveVideoAdmissionAllowsUseV1,
  DomainError,
  selectSceneAssetV1,
  type ArchiveVideoIntervalV1,
  type AssetSearchCandidateV1,
  type AssetSearchQueryV1,
  type RightsDecisionV1,
  type RightsUsePurpose,
  type RightsUseContextV1,
} from "@mediapilot/domain";

import type {
  ApprovedStoryAuthorityResolver,
} from "../editorial/editorial-script-review-step-handlers.js";
import {
  canonicalizeJsonValue,
} from "../prompt/prompt-content-hash.js";
import type {
  StepHandler,
  StepHandlerInput,
  StepHandlerResult,
} from "../workflow/execute-step-job.js";
import {
  StepExecutionError,
} from "../workflow/step-retry-policy.js";
import {
  GenerateAudioMaster,
  GenerateAudioMasterError,
  type GenerateAudioMasterLimits,
  type GenerateAudioMasterResult,
} from "../audio-master/generate-audio-master.js";
import type {
  AssetCatalogReader,
  AssetCatalogVersionV1,
  AssetResolutionSnapshotRepository,
  ProductionApprovedScriptAuthority,
  ProductionApprovedScriptAuthorityReader,
  ProductionTTSProviderRunEvidence,
  ProductionTTSProviderRunReader,
} from "./production-media-authorities.js";
import {
  assetCatalogMaximumVersionsV1,
  assetCatalogRightsDecisionsPerScopeV1,
  createResolvedAssetsOutputV1,
  rehydrateResolvedAssetsOutputV1,
  type ResolvedAssetsOutputV1,
  type ResolvedStoryboardShotV1,
  type ResolvedStoryboardUnitV1,
} from "./resolved-assets-output.js";

export const productionGenerateVoiceStepKey =
  "media.generate_voice";
export const productionResolveAssetsStepKey =
  "media.resolve_assets";
export const productionVoiceMaxAttempts = 1;
export const productionVoiceRecoveryPolicy =
  "RECONCILE_BEFORE_REPLAY";
// REC-002 reconciliation is intentionally not implemented here; S10BIS-015
// owns the operator/reconciler transition that can authorize later recovery.

export type ProductionGenerateVoiceLimits = Readonly<
  Omit<GenerateAudioMasterLimits, "maxAttempts">
>;

export interface ResolveAssetsProductionPolicy {
  readonly rightsUseContext: RightsUseContextV1;
  readonly maximumCatalogVersions: number;
}

function permanent(code: string, message: string): never {
  throw new StepExecutionError({
    classification: "PERMANENT",
    code,
    message,
  });
}

function assertStep(
  input: StepHandlerInput,
  expectedStepKey: string,
): void {
  if (input.stepRun.stepKey !== expectedStepKey) {
    return permanent(
      "MEDIA_PRODUCTION_STEP_KEY_MISMATCH",
      "Media production handler received an incompatible step key.",
    );
  }
  if (input.signal.aborted) {
    throw new StepExecutionError({
      classification: "TRANSIENT",
      code: "MEDIA_PRODUCTION_STEP_ABORTED",
      message: "Media production step was aborted before execution.",
    });
  }
}

function mapFailure(error: unknown): never {
  if (error instanceof StepExecutionError) throw error;
  if (error instanceof GenerateAudioMasterError) {
    throw new StepExecutionError({
      classification:
        error.retryable ? "TRANSIENT" : "PERMANENT",
      code: error.code,
      message: error.message,
      ...(error.retryAfterMs === undefined
        ? {}
        : { retryAfterMs: error.retryAfterMs }),
      ...(error.reconcileBeforeReplay
        ? {
            details: Object.freeze({
              recoveryPolicy: productionVoiceRecoveryPolicy,
            }),
          }
        : {}),
    });
  }
  if (error instanceof DomainError) {
    throw new StepExecutionError({
      classification: "PERMANENT",
      code: error.code,
      message: error.message,
    });
  }
  throw new StepExecutionError({
    classification: "PERMANENT",
    code: "MEDIA_PRODUCTION_UNEXPECTED_ERROR",
    message:
      "Media production failed with an unexpected error.",
  });
}

async function exactApprovedScript(
  reader: ProductionApprovedScriptAuthorityReader,
  input: Readonly<{
    workflowRunId: string;
    storyId: string;
    correlationId: string;
  }>,
): Promise<ProductionApprovedScriptAuthority> {
  const script = await reader.findForWorkflow(input);
  if (
    script === null ||
    script.storyId !== input.storyId ||
    script.providerRunId === "" ||
    script.approvedBy === "" ||
    !Number.isFinite(script.approvedAt.getTime()) ||
    !/^[0-9a-f]{64}$/u.test(script.outputHash) ||
    script.units.length < 1 ||
    script.units.some(
      (unit, index) => unit.position !== index + 1,
    )
  ) {
    return permanent(
      "MEDIA_APPROVED_SCRIPT_AUTHORITY_UNAVAILABLE",
      "The exact approved ScriptVersion authority is unavailable.",
    );
  }
  if (script.storyboard !== undefined && (
    script.storyboard.units.length !== script.units.length ||
    script.storyboard.units.some((unit, index) => unit.narration !== script.units[index]?.text)
  )) {
    return permanent(
      "ASSET_STORYBOARD_SCRIPT_MISMATCH",
      "The reviewed storyboard does not match the ordered approved ScriptVersion text.",
    );
  }
  return script;
}

interface VoiceAttemptAuthority {
  readonly attemptNumber: number;
  readonly maxAttempts: number;
  readonly reconciledReplay: boolean;
  readonly reconciledReplayCount: number;
}

function requireD6(input: StepHandlerInput): VoiceAttemptAuthority {
  const reconciledReplayCount = input.stepRun.reconciledReplayCount ?? 0;
  const authorizedAttempt =
    reconciledReplayCount >= 0 &&
    reconciledReplayCount <= 3 &&
    input.stepRun.attemptCount ===
      productionVoiceMaxAttempts + reconciledReplayCount;
  if (
    input.stepRun.maxAttempts !== productionVoiceMaxAttempts ||
    !authorizedAttempt ||
    input.stepRun.manualRetry ||
    input.stepRun.manualRetryCount !== 0
  ) {
    return permanent(
      "VOICE_D6_ATTEMPT_AUTHORITY_INVALID",
      "PRE-S11 voice generation permits D6 attempt 1, two UNKNOWN_RESULT recoveries, and one irrecoverable-success recovery.",
    );
  }
  return Object.freeze({
    attemptNumber: input.stepRun.attemptCount,
    maxAttempts: productionVoiceMaxAttempts + reconciledReplayCount,
    reconciledReplay: reconciledReplayCount > 0,
    reconciledReplayCount,
  });
}

function assertVoiceLineage(
  runs: readonly ProductionTTSProviderRunEvidence[],
  expected: Readonly<{
    workspaceId: string;
    productionRunId: string;
    correlationId: string;
    scriptVersionId: string;
    providerName: string;
    maximumAuthorizedAttemptNumber: number;
  }>,
): void {
  const ids = new Set<string>();
  for (const run of runs) {
    if (
      ids.has(run.id) ||
      run.workspaceId !== expected.workspaceId ||
      run.productionRunId !== expected.productionRunId ||
      run.correlationId !== expected.correlationId ||
      run.scriptVersionId !== expected.scriptVersionId ||
      run.providerName !== expected.providerName ||
      run.operation !== productionGenerateVoiceStepKey ||
      run.attemptNumber < 1 ||
      run.attemptNumber > expected.maximumAuthorizedAttemptNumber ||
      run.maxAttempts !== run.attemptNumber ||
      !/^[0-9a-f]{64}$/u.test(run.ssmlHash) ||
      !/^[0-9a-f]{64}$/u.test(run.voiceConfigHash)
    ) {
      return permanent(
        "VOICE_PROVIDER_RUN_EVIDENCE_INVALID",
        "The durable TTS ProviderRun lineage is incompatible with the voice authority.",
      );
    }
    ids.add(run.id);
  }
}

function reconciliationRequired(message: string): never {
  throw new StepExecutionError({
    classification: "PERMANENT",
    code: "VOICE_PROVIDER_RECONCILIATION_REQUIRED",
    message,
    details: Object.freeze({
      recoveryPolicy: productionVoiceRecoveryPolicy,
    }),
  });
}

function assertReplaySafe(
  runs: readonly ProductionTTSProviderRunEvidence[],
  authority: VoiceAttemptAuthority,
  hasReconciledLocalCheckpoint: boolean,
): void {
  if (authority.reconciledReplay) {
    if (runs.length !== authority.reconciledReplayCount) {
      return reconciliationRequired(
        "A reconciled voice replay requires the exact preserved UNKNOWN ProviderRun lineage.",
      );
    }
    const unknownAttempts = authority.reconciledReplayCount === 3 ? 2 : authority.reconciledReplayCount;
    for (let attemptNumber = 1; attemptNumber <= unknownAttempts; attemptNumber += 1) {
      const prior = runs.find(
        (run) => run.attemptNumber === attemptNumber,
      );
      if (
        prior === undefined ||
        prior.maxAttempts !== attemptNumber ||
        prior.status !== "UNKNOWN" ||
        prior.errorClassification !== "UNKNOWN_RESULT" ||
        prior.generationStatus !== "CREATING" ||
        prior.winnerProviderRunId !== (authority.reconciledReplayCount === 3
          ? runs.find((run) => run.attemptNumber === 3)?.id
          : null) ||
        (authority.reconciledReplayCount === 3 &&
          prior.generationId !== runs.find((run) => run.attemptNumber === 3)?.generationId)
      ) {
        return reconciliationRequired(
          "A reconciled voice replay requires the exact preserved UNKNOWN ProviderRun lineage.",
        );
      }
    }
    if (authority.reconciledReplayCount === 3) {
      const irrecoverable = runs.find((run) => run.attemptNumber === 3);
      if (
        irrecoverable === undefined ||
        irrecoverable.maxAttempts !== 3 ||
        irrecoverable.status !== "SUCCEEDED" ||
        irrecoverable.generationStatus !== "CREATING" ||
        irrecoverable.winnerProviderRunId !== irrecoverable.id ||
        runs.some(
          (run) => run.attemptNumber < 3 &&
            run.winnerProviderRunId !== irrecoverable.id,
        )
      ) {
        return reconciliationRequired(
          "The final reconciled voice recovery requires the preserved successful but irrecoverable ProviderRun.",
        );
      }
    }
    return;
  }
  if (runs.length === 0) return;
  if (
    runs.some(
      (run) => run.status === "STARTED" || run.status === "UNKNOWN",
    )
  ) {
    return reconciliationRequired(
      "An uncertain TTS ProviderRun requires reconciliation before voice replay.",
    );
  }
  if (runs.length !== 1 || runs[0]?.status !== "SUCCEEDED") {
    return reconciliationRequired(
      "D6 forbids replay after an existing non-successful TTS ProviderRun.",
    );
  }
  const run = runs[0];
  if (
    (run.generationStatus !== "READY" && !(run.generationStatus === "CREATING" && hasReconciledLocalCheckpoint)) ||
    run.winnerProviderRunId !== run.id
  ) {
    return reconciliationRequired(
      "A successful TTS ProviderRun is not attached to a READY AudioMaster and must be reconciled.",
    );
  }
}

function finalVoiceWinner(
  runs: readonly ProductionTTSProviderRunEvidence[],
  result: GenerateAudioMasterResult,
  authority: VoiceAttemptAuthority,
): ProductionTTSProviderRunEvidence {
  if (!authority.reconciledReplay) {
    const run = runs[0];
    if (
      runs.length !== 1 ||
      run === undefined ||
      run.status !== "SUCCEEDED" ||
      run.generationId !== result.generationId ||
      run.generationStatus !== "READY" ||
      run.winnerProviderRunId !== run.id
    ) {
      return reconciliationRequired(
        "Voice generation did not produce one exact successful durable TTS ProviderRun.",
      );
    }
    return run;
  }

  const winner = runs.find(
    (run) => run.attemptNumber === authority.attemptNumber,
  );
  if (
    runs.length !== authority.attemptNumber ||
    winner === undefined ||
    winner.status !== "SUCCEEDED" ||
    winner.generationId !== result.generationId ||
    winner.generationStatus !== "READY" ||
    winner.winnerProviderRunId !== winner.id
  ) {
    return reconciliationRequired(
      "Reconciled voice generation did not produce the exact final durable winner.",
    );
  }

  const unknownAttempts = authority.reconciledReplayCount === 3 ? 2 : authority.attemptNumber - 1;
  for (let attemptNumber = 1; attemptNumber <= unknownAttempts; attemptNumber += 1) {
    const prior = runs.find(
      (run) => run.attemptNumber === attemptNumber,
    );
    if (
      prior === undefined ||
      prior.status !== "UNKNOWN" ||
      prior.errorClassification !== "UNKNOWN_RESULT" ||
      prior.generationId !== result.generationId ||
      prior.generationStatus !== "READY" ||
      prior.winnerProviderRunId !== winner.id
    ) {
      return reconciliationRequired(
        "Reconciled voice generation did not preserve the UNKNOWN ProviderRun lineage.",
      );
    }
  }

  if (authority.reconciledReplayCount === 3) {
    const irrecoverable = runs.find((run) => run.attemptNumber === 3);
    if (
      irrecoverable === undefined ||
      irrecoverable.status !== "SUCCEEDED" ||
      irrecoverable.generationId !== result.generationId ||
      irrecoverable.generationStatus !== "READY" ||
      irrecoverable.winnerProviderRunId !== winner.id
    ) {
      return reconciliationRequired(
        "Final reconciled voice generation did not preserve the irrecoverable successful ProviderRun.",
      );
    }
  }

  return winner;
}

function voiceOutput(
  result: GenerateAudioMasterResult,
  providerRunId: string,
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    schemaVersion: "audio-master-ref.v1",
    generationId: result.generationId,
    artifactId: result.artifactId,
    artifactSha256: result.audioSha256,
    durationMs: result.durationMs,
    objectKey: result.objectKey,
    sizeBytes: result.sizeBytes,
    manifestSha256: result.manifestSha256,
    providerRunId,
    timingId: result.timingId,
    timingHash: result.timingHash,
    timingProvenance: result.provenance,
    audioQualityAssessmentId:
      result.audioQualityAssessmentId,
    audioQualityAssessmentHash:
      result.audioQualityAssessmentHash,
    audioQualityPolicyHash:
      result.audioQualityPolicyHash,
    audioQualityDecision: result.audioQualityDecision,
    audioQualityRequiresReview: result.requiresReview,
    disposition: result.disposition,
  });
}

export class ProductionGenerateVoiceStepHandler
  implements StepHandler {
  public readonly stepKey = productionGenerateVoiceStepKey;
  public readonly recoveryPolicy = productionVoiceRecoveryPolicy;

  public constructor(
    private readonly authorities:
      ApprovedStoryAuthorityResolver,
    private readonly scripts:
      ProductionApprovedScriptAuthorityReader,
    private readonly providerRuns:
      ProductionTTSProviderRunReader,
    private readonly generateAudioMaster:
      Pick<GenerateAudioMaster, "execute">,
    private readonly expectedTtsProviderName: string,
    private readonly limits:
      ProductionGenerateVoiceLimits,
    private readonly selectVoiceDispatch?: (scope: Readonly<{
      workspaceId: string;
      channelProfileId: string;
      productionRunId: string;
    }>) => Promise<void | Readonly<{
      generateAudioMaster: Pick<GenerateAudioMaster, "execute">;
      providerName: string;
      limits?: ProductionGenerateVoiceLimits;
    }>>,
  ) {}

  public async execute(
    input: StepHandlerInput,
  ): Promise<StepHandlerResult> {
    assertStep(input, this.stepKey);
    const attemptAuthority = requireD6(input);
    try {
      const resolved = await this.authorities.resolveForStep(input);
      const selected = await this.selectVoiceDispatch?.({
        workspaceId: resolved.runtime.workspaceId,
        channelProfileId: resolved.approved.story.channelProfileId,
        productionRunId: resolved.runtime.productionRunId,
      });
      const providerName = selected?.providerName ?? this.expectedTtsProviderName;
      const script = await exactApprovedScript(this.scripts, {
        workflowRunId: resolved.runtime.workflowRunId,
        storyId: resolved.runtime.storyId,
        correlationId: resolved.runtime.correlationId,
      });
      const lineageInput = {
        workspaceId: resolved.runtime.workspaceId,
        productionRunId: resolved.runtime.productionRunId,
        correlationId: resolved.runtime.correlationId,
        scriptVersionId: script.id,
      };
      const prior = await this.providerRuns.findForVoice(
        providerName === "piper-siwis" || providerName === "supertonic-f1"
          ? { ...lineageInput, replayJobAttemptId: input.stepRun.jobAttemptId }
          : lineageInput,
      );
      assertVoiceLineage(prior, {
        ...lineageInput,
        providerName,
        maximumAuthorizedAttemptNumber: attemptAuthority.attemptNumber,
      });
      const priorRun = prior.length === 1 ? prior[0] : undefined;
      const reconciledLocalArtifactId = priorRun?.providerName === "piper-siwis" ? priorRun.reconciledPiperArtifactId
        : priorRun?.providerName === "supertonic-f1" ? priorRun.reconciledNativeArtifactId : undefined;
      const reconciledSupertonicReceiptId = priorRun?.providerName === "supertonic-f1"
        && priorRun.reconciledSupertonicReceiptId === priorRun.id
        ? priorRun.id : undefined;
      assertReplaySafe(prior, attemptAuthority, reconciledLocalArtifactId !== undefined || reconciledSupertonicReceiptId !== undefined);

      const result = await (selected?.generateAudioMaster ?? this.generateAudioMaster).execute({
        workspaceId: resolved.runtime.workspaceId,
        productionRunId: resolved.runtime.productionRunId,
        workflowRunId: resolved.runtime.workflowRunId,
        stepRunId: input.stepRun.id,
        scriptVersionId: script.id,
        correlationId: resolved.runtime.correlationId,
        attemptNumber: attemptAuthority.attemptNumber,
        leaseOwner: input.stepRun.leaseOwner,
        ...(resolved.runtime.previousKickoffReceiptId === undefined ? {} : {scopeGenerationToProduction:true}),
        ...(reconciledLocalArtifactId === undefined ? {} : { reconcilePreparedArtifactId: reconciledLocalArtifactId }),
        ...(reconciledSupertonicReceiptId === undefined ? {} : { reconcileNativeVoiceCheckpointId: reconciledSupertonicReceiptId }),
        limits: Object.freeze({
          ...(selected?.limits ?? this.limits),
          maxAttempts: attemptAuthority.maxAttempts,
        }),
      });

      const finalRuns = await this.providerRuns.findForVoice(lineageInput);
      assertVoiceLineage(finalRuns, {
        ...lineageInput,
        providerName,
        maximumAuthorizedAttemptNumber: attemptAuthority.attemptNumber,
      });
      const winner = finalVoiceWinner(finalRuns, result, attemptAuthority);
      return Object.freeze({
        outputRef: voiceOutput(result, winner.id),
      });
    } catch (error) {
      return mapFailure(error);
    }
  }
}

function visualIntentTags(value: string): readonly string[] {
  const normalized = value
    .normalize("NFKC")
    .toLocaleLowerCase("fr-FR");
  const tokens = normalized.match(/[\p{L}\p{N}]{2,128}/gu) ?? [];
  const unique = [...new Set(tokens)].sort();
  if (unique.length > 0) return Object.freeze(unique.slice(0, 32));
  return Object.freeze([
    `visual-${createHash("sha256").update(normalized, "utf8").digest("hex")}`,
  ]);
}

function exactSearchCandidates(
  versions: readonly AssetCatalogVersionV1[],
  scope: Readonly<{
    workspaceId: string;
    channelProfileId: string;
    rightsUseContext: RightsUseContextV1;
  }>,
): readonly AssetSearchCandidateV1[] {
  const latestExact = (
    version: AssetCatalogVersionV1,
    usePurpose: RightsUsePurpose,
  ): RightsDecisionV1 | null => {
    const scoped = version.rightsDecisions.filter(
      (decision) =>
        decision.workspaceId === scope.workspaceId &&
        decision.assetId === version.asset.id &&
        decision.assetVersionId === version.assetVersionId &&
        decision.assetSha256 === version.asset.metadata.sha256 &&
        decision.channelProfileId === scope.channelProfileId &&
        decision.usePurpose === usePurpose &&
        canonicalizeJsonValue(decision.useContext) ===
          canonicalizeJsonValue(scope.rightsUseContext),
    ).sort(
      (left, right) =>
        right.evaluatedAt.localeCompare(left.evaluatedAt) ||
        left.decisionId.localeCompare(right.decisionId),
    );
    if (scoped.length > assetCatalogRightsDecisionsPerScopeV1) {
      return permanent(
        "ASSET_RIGHTS_HISTORY_BOUND_EXCEEDED",
        "Asset rights evidence exceeds the bounded exact-scope reader contract.",
      );
    }
    if (scoped[1]?.evaluatedAt === scoped[0]?.evaluatedAt) return null;
    return scoped[0] ?? null;
  };
  return Object.freeze(
    versions.flatMap((version): AssetSearchCandidateV1[] => {
      const ingestion = version.ingestionDecision;
      if (
        ingestion === null ||
        ingestion.assetVersionId !== version.assetVersionId ||
        ingestion.workspaceId !== version.asset.workspaceId ||
        ingestion.assetType !== version.asset.assetType ||
        ingestion.status !== "APPROVED" ||
        !ingestion.usable ||
        ingestion.sha256 !== version.asset.metadata.sha256 ||
        ingestion.sizeBytes !== version.asset.metadata.sizeBytes ||
        ingestion.detectedMimeType !== version.asset.metadata.mimeType ||
        ingestion.destinationObjectKey !==
          version.asset.metadata.objectKey
      ) {
        return [];
      }
      const searchDecision = latestExact(version, "SEARCH");
      const renderPlanFreezeDecision = latestExact(
        version,
        "RENDER_PLAN_FREEZE",
      );
      return [Object.freeze({
        asset: version.asset,
        assetVersionId: version.assetVersionId,
        tags: version.tags,
        entities: version.entities,
        provenanceComplete: version.provenanceComplete,
        ingestionDecision: ingestion,
        rightsDecision: searchDecision,
        renderPlanFreezeRightsDecision: renderPlanFreezeDecision,
        derivative: version.derivative,
      })];
    }),
  );
}

function assertSnapshotScope(
  snapshot: ResolvedAssetsOutputV1,
  expected: Readonly<{
    stepRunId: string;
    workflowRunId: string;
    workspaceId: string;
    productionRunId: string;
    channelProfileId: string;
    scriptVersionId: string;
    scriptOutputHash: string;
    rightsUseContext: RightsUseContextV1;
  }>,
  storyboardHash?: string,
): ResolvedAssetsOutputV1 {
  const exact = rehydrateResolvedAssetsOutputV1(snapshot);
  if (
    exact.stepRunId !== expected.stepRunId ||
    exact.workflowRunId !== expected.workflowRunId ||
    exact.workspaceId !== expected.workspaceId ||
    exact.productionRunId !== expected.productionRunId ||
    exact.channelProfileId !== expected.channelProfileId ||
    exact.scriptVersionId !== expected.scriptVersionId ||
    exact.scriptOutputHash !== expected.scriptOutputHash ||
    exact.storyboard?.storyboardHash !== storyboardHash ||
    canonicalizeJsonValue(exact.rightsUseContext) !==
      canonicalizeJsonValue(expected.rightsUseContext)
  ) {
    return permanent(
      "ASSET_RESOLUTION_SNAPSHOT_SCOPE_DIVERGENCE",
      "The immutable asset resolution snapshot diverges from durable runtime authority.",
    );
  }
  return exact;
}

function resolveStoryboardShot(
  sceneId: string,
  digest: string,
  candidates: readonly AssetSearchCandidateV1[],
  scope: Pick<AssetSearchQueryV1, "workspaceId" | "channelProfileId" | "rightsUseContext" | "evaluatedAt">,
  videoInterval?: ArchiveVideoIntervalV1,
): ResolvedStoryboardShotV1 & Readonly<{ attribution: string }> {
  const matches = candidates.filter((candidate) => candidate.asset.metadata.sha256 === digest);
  const candidate = matches[0];
  if (matches.length !== 1 || candidate === undefined || candidate.asset.assetType !== (videoInterval === undefined ? "IMAGE" : "VIDEO_CLIP") ||
      candidate.derivative !== null || candidate.asset.provenance.author.status !== "KNOWN" ||
      typeof candidate.asset.provenance.author.value !== "string" ||
      candidate.asset.provenance.author.value.length > 512 ||
      candidate.asset.provenance.author.value.trim() === "") {
    return permanent(
      "ASSET_STORYBOARD_IMAGE_UNAVAILABLE",
      "An expected storyboard shot lacks one exact approved original with the required attribution.",
    );
  }
  if (videoInterval !== undefined && (!archiveVideoAdmissionAllowsUseV1(candidate.ingestionDecision, candidate.rightsDecision, videoInterval) ||
      !archiveVideoAdmissionAllowsUseV1(candidate.ingestionDecision, candidate.renderPlanFreezeRightsDecision, videoInterval))) {
    return permanent("ASSET_STORYBOARD_VIDEO_RIGHTS_INVALID", "The exact rights for the archive video do not authorize the storyboard interval.");
  }
  const selected = selectSceneAssetV1({
    sceneId,
    candidates: [candidate],
    query: {
      ...scope,
      assetSha256: digest,
      tags: [],
      entities: [],
      freshness: { occurredAtFrom: null, occurredAtUntil: null },
      pageSize: 1,
    },
  });
  if (selected.asset === null || candidate.rightsDecision === null) {
    return permanent(
      "ASSET_STORYBOARD_IMAGE_UNAVAILABLE",
      "An expected storyboard shot lacks exact SEARCH and RENDER_PLAN_FREEZE authority.",
    );
  }
  return Object.freeze({
    asset: selected.asset,
    attribution: candidate.asset.provenance.author.value,
    searchAuthority: Object.freeze({
      rightsDecisionId: candidate.rightsDecision.decisionId,
      rightsDecisionHash: candidate.rightsDecision.decisionHash,
    }),
  });
}

export class ProductionResolveAssetsStepHandler
  implements StepHandler {
  public readonly stepKey = productionResolveAssetsStepKey;

  public constructor(
    private readonly authorities:
      ApprovedStoryAuthorityResolver,
    private readonly scripts:
      ProductionApprovedScriptAuthorityReader,
    private readonly catalog: AssetCatalogReader,
    private readonly snapshots: AssetResolutionSnapshotRepository,
    private readonly policy: ResolveAssetsProductionPolicy,
    private readonly now: () => Date = () => new Date(),
  ) {}

  public async execute(
    input: StepHandlerInput,
  ): Promise<StepHandlerResult> {
    assertStep(input, this.stepKey);
    try {
      if (
        !Number.isSafeInteger(this.policy.maximumCatalogVersions) ||
        this.policy.maximumCatalogVersions < 1 ||
        this.policy.maximumCatalogVersions > assetCatalogMaximumVersionsV1
      ) {
        return permanent(
          "ASSET_RESOLUTION_POLICY_INVALID",
          "Asset resolution requires a positive catalog bound.",
        );
      }
      const resolved = await this.authorities.resolveForStep(input);
      const script = await exactApprovedScript(this.scripts, {
        workflowRunId: resolved.runtime.workflowRunId,
        storyId: resolved.runtime.storyId,
        correlationId: resolved.runtime.correlationId,
      });
      const snapshotScope = {
        stepRunId: input.stepRun.id,
        workflowRunId: resolved.runtime.workflowRunId,
        workspaceId: resolved.runtime.workspaceId,
        productionRunId: resolved.runtime.productionRunId,
        channelProfileId: resolved.approved.story.channelProfileId,
        scriptVersionId: script.id,
        scriptOutputHash: script.outputHash,
        rightsUseContext: this.policy.rightsUseContext,
      };
      const priorSnapshot = await this.snapshots.findByStepRun({
        stepRunId: input.stepRun.id,
      });
      if (priorSnapshot !== null) {
        // Crash replay of the same StepRun never re-evaluates wall-clock or
        // newly appended catalog evidence. Any operator-authorized
        // re-evaluation requires a distinct future durable authority.
        return Object.freeze({
          outputRef: Object.freeze({
            ...assertSnapshotScope(priorSnapshot, snapshotScope, script.storyboard?.storyboardHash),
          }),
        });
      }
      const evaluatedAtDate = this.now();
      if (!Number.isFinite(evaluatedAtDate.getTime())) {
        return permanent(
          "ASSET_RESOLUTION_CLOCK_INVALID",
          "Asset resolution clock returned an invalid instant.",
        );
      }
      const evaluatedAt = evaluatedAtDate.toISOString();
      const versions = await this.catalog.listKnownVersions({
        workspaceId: resolved.runtime.workspaceId,
        channelProfileId: resolved.approved.story.channelProfileId,
        rightsUseContext: this.policy.rightsUseContext,
        maximumVersions:
          this.policy.maximumCatalogVersions + 1,
        maximumRightsDecisionsPerScope:
          assetCatalogRightsDecisionsPerScopeV1,
      });
      if (versions.length > this.policy.maximumCatalogVersions) {
        return permanent(
          "ASSET_RESOLUTION_CATALOG_BOUND_EXCEEDED",
          "The known Asset catalog exceeds the configured deterministic bound.",
        );
      }
      const versionIds = versions.map((version) => version.assetVersionId);
      if (new Set(versionIds).size !== versionIds.length) {
        return permanent(
          "ASSET_RESOLUTION_CATALOG_IDENTITY_AMBIGUOUS",
          "The known Asset catalog contains duplicate AssetVersion identities.",
        );
      }
      const queryScope = {
        workspaceId: resolved.runtime.workspaceId,
        channelProfileId: resolved.approved.story.channelProfileId,
        rightsUseContext: this.policy.rightsUseContext,
        evaluatedAt,
      };
      const candidates = exactSearchCandidates(versions, queryScope);
      const candidateByVersion = new Map(
        candidates.map((candidate) => [candidate.assetVersionId, candidate]),
      );
      const storyboardUnits: ResolvedStoryboardUnitV1[] = [];
      const storyboardShots = new Map<string, ResolvedStoryboardShotV1 & Readonly<{ attribution: string }>>();
      const selections = script.units.map((unit, index) => {
        const selectionAuthorityId =
          `scene-v1-${String(unit.position).padStart(6, "0")}`;
        const association = Object.freeze({
          kind: "SCRIPT_UNIT" as const,
          scriptUnitId: unit.id,
          position: unit.position,
          selectionAuthorityId,
          usageSlot: "primary",
          visualIntentHash: createHash("sha256")
            .update(unit.visualIntent, "utf8")
            .digest("hex"),
        });
        if (script.storyboard !== undefined) {
          const storyboardUnit = script.storyboard.units[index]!;
          if (storyboardUnit.scene.photoTransition === "FADE_THROUGH_BLACK" &&
              !this.policy.rightsUseContext.transformations.includes("FADE_THROUGH_BLACK")) {
            return permanent("ASSET_STORYBOARD_FADE_NOT_ALLOWED", "The storyboard requires a photo transition outside the authorized use context.");
          }
          if (!this.policy.rightsUseContext.transformations.includes("CROP") &&
              storyboardUnit.scene.shots.some(({ motion, cropNormalizedXYWH: [x, y, width, height] }) =>
                motion !== undefined || x !== 0 || y !== 0 || width !== 1 || height !== 1)) {
            return permanent("ASSET_STORYBOARD_CROP_NOT_ALLOWED", "The storyboard requires a crop outside the authorized use context.");
          }
          const shots = storyboardUnit.assetSha256s.map((digest, shotIndex) => {
            const interval = storyboardUnit.scene.shots[shotIndex]!.videoInterval;
            const key = interval === undefined ? digest : `${digest}:${interval.startMs}:${interval.endMs}`;
            let shot = storyboardShots.get(key);
            if (shot === undefined) {
              shot = resolveStoryboardShot(selectionAuthorityId, digest, candidates, queryScope, interval);
              storyboardShots.set(key, shot);
            }
            return shot;
          });
          storyboardUnits.push(Object.freeze({
            scene: Object.freeze({
              ...storyboardUnit.scene,
              shots: Object.freeze(storyboardUnit.scene.shots.map((shot, shotIndex) =>
                Object.freeze({ ...shot, attribution: shots[shotIndex]!.attribution }))),
            }),
            shots: Object.freeze(shots.map(({ asset, searchAuthority }) => Object.freeze({ asset, searchAuthority }))),
          }));
          return Object.freeze({
            association,
            outcome: "ASSET" as const,
            reasonCode: null,
            asset: shots[0]!.asset,
            searchAuthority: shots[0]!.searchAuthority,
          });
        }
        const selection = selectSceneAssetV1({
          sceneId: selectionAuthorityId,
          candidates: candidates.filter(({ asset }) => asset.assetType !== "VIDEO_CLIP"),
          query: {
            ...queryScope,
            tags: visualIntentTags(unit.visualIntent),
            entities: unit.factIds,
            freshness: {
              occurredAtFrom: null,
              occurredAtUntil: null,
            },
            pageSize: 1,
          },
        });
        if (selection.asset === null) {
          return Object.freeze({
            association,
            outcome: selection.outcome,
            reasonCode: selection.reasonCode,
            searchAuthority: null,
            asset: null,
          });
        }
        const selectedCandidate = candidateByVersion.get(
          selection.asset.assetVersionId,
        );
        const searchAuthority = selectedCandidate?.rightsDecision;
        const freezeAuthority =
          selectedCandidate?.renderPlanFreezeRightsDecision;
        if (
          searchAuthority === null ||
          searchAuthority === undefined ||
          freezeAuthority === null ||
          freezeAuthority === undefined ||
          selection.asset.rightsDecisionId !== freezeAuthority.decisionId ||
          selection.asset.rightsDecisionHash !== freezeAuthority.decisionHash
        ) {
          return permanent(
            "ASSET_RESOLUTION_SELECTION_AUTHORITY_DIVERGENCE",
            "Selected Asset evidence diverges from its exact SEARCH or RENDER_PLAN_FREEZE authority.",
          );
        }
        return Object.freeze({
          association,
          outcome: "ASSET" as const,
          reasonCode: null,
          searchAuthority: Object.freeze({
            rightsDecisionId: searchAuthority.decisionId,
            rightsDecisionHash: searchAuthority.decisionHash,
          }),
          asset: Object.freeze({
            ...selection.asset,
          }),
        });
      });
      const candidateSnapshot = createResolvedAssetsOutputV1({
        ...snapshotScope,
        evaluatedAt,
        selections: Object.freeze(selections),
        ...(script.storyboard === undefined ? {} : {
          storyboard: Object.freeze({
            storyboardHash: script.storyboard.storyboardHash,
            units: Object.freeze(storyboardUnits),
          }),
        }),
      });
      const durableSnapshot = assertSnapshotScope(
        await this.snapshots.record(candidateSnapshot),
        snapshotScope,
        script.storyboard?.storyboardHash,
      );
      return Object.freeze({
        outputRef: Object.freeze({
          ...durableSnapshot,
        }),
      });
    } catch (error) {
      return mapFailure(error);
    }
  }
}

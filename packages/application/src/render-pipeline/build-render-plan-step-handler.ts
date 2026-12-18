import { buildRenderPlanSourceV1 } from "./build-render-plan-source.js";

import {
  DomainError,
  approvedVarietyPolicyV1,
  computeNarrativeTimingContentHashV1,
  createNarrativeTiming,
  createRenderPlanFreezeV1,
  evaluateVarietyV1,
  type RenderPlanFreezeV1,
} from "@mediapilot/domain";

import type { RenderPlanFreezeRepository } from "../render-plan/freeze-render-plan.js";
import type { ValidateRenderPlan } from "../render-plan/validate-render-plan.js";
import type { StepHandler, StepHandlerInput, StepHandlerResult } from "../workflow/execute-step-job.js";
import { StepExecutionError } from "../workflow/step-retry-policy.js";
import type {
  RenderPipelineAuthorityReader,
  RenderPipelineRuntimeAuthority,
} from "./render-pipeline-authority.js";

export const buildRenderPlanStepKey = "render.build_plan";

function permanent(code: string, message: string, cause?: unknown): never {
  throw new StepExecutionError({
    classification: "PERMANENT",
    code,
    message,
    ...(cause === undefined ? {} : { details: { cause: cause instanceof Error ? cause.message : String(cause) } }),
  });
}

function requiredCopy(input: StepHandlerInput, field: string): string {
  const value = input.stepRun.inputRef?.[field];
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim() || value.length > 1_024) {
    return permanent("RENDER_PIPELINE_INPUT_INVALID", `Render pipeline input ${field} is invalid.`);
  }
  return value;
}

export function assertRenderPipelineStepAuthority(
  input: StepHandlerInput,
  runtime: RenderPipelineRuntimeAuthority,
  expectedStepKey: "render.build_plan" | "render.video",
): void {
  if (input.stepRun.stepKey !== expectedStepKey || runtime.stepKey !== expectedStepKey) {
    return permanent("RENDER_PIPELINE_STEP_KEY_MISMATCH", "Render pipeline handler received an incompatible step authority.");
  }
  if (input.signal.aborted) {
    throw new StepExecutionError({ classification: "TRANSIENT", code: "RENDER_PIPELINE_ABORTED", message: "Render pipeline execution was aborted." });
  }
  const copies = {
    workspaceId: requiredCopy(input, "workspaceId"),
    productionRunId: requiredCopy(input, "productionRunId"),
    storyId: requiredCopy(input, "storyId"),
    correlationId: requiredCopy(input, "correlationId"),
    frozenStrategyVersionId: requiredCopy(input, "frozenStrategyVersionId"),
    frozenTemplateVersionId: requiredCopy(input, "frozenTemplateVersionId"),
  };
  if (
    runtime.workflowRunId !== input.stepRun.workflowRunId ||
    runtime.stepRunId !== input.stepRun.id ||
    runtime.workspaceId !== copies.workspaceId ||
    runtime.productionRunId !== copies.productionRunId ||
    runtime.storyId !== copies.storyId ||
    runtime.correlationId !== copies.correlationId ||
    runtime.frozenStrategyVersionId !== copies.frozenStrategyVersionId ||
    runtime.frozenTemplateVersionId !== copies.frozenTemplateVersionId ||
    runtime.workflowStatus !== "RUNNING" ||
    runtime.productionStatus !== "RUNNING"
  ) {
    return permanent("RENDER_PIPELINE_INPUT_AUTHORITY_MISMATCH", "Render pipeline input copies diverge from durable WorkflowRun/ProductionRun authority.");
  }
}


export function validateExactRenderPlanAuthority(authority: Readonly<{
  readonly runtime: RenderPipelineRuntimeAuthority;
  readonly freeze?: RenderPlanFreezeV1;
  readonly script: import("./render-pipeline-authority.js").ApprovedRenderScriptAuthority;
  readonly audioMaster: import("./render-pipeline-authority.js").ReadyRenderAudioMasterAuthority;
  readonly narrativeTiming: import("@mediapilot/domain").NarrativeTiming;
  readonly template: import("@mediapilot/domain").TemplateVersionV1;
  readonly resolvedAssets?: import("./render-pipeline-authority.js").ResolvedRenderPlanAssetAuthority;
}>): void {
  const { runtime, script, audioMaster, narrativeTiming, template, resolvedAssets } = authority;
  let canonicalTiming;
  try {
    canonicalTiming = createNarrativeTiming(narrativeTiming);
  } catch (error) {
    return permanent("RENDER_PLAN_NARRATIVE_TIMING_MISMATCH", "NarrativeTiming evidence is not canonical READY authority.", error);
  }
  if (
    script.status !== "APPROVED" || script.workspaceId !== runtime.workspaceId || script.storyId !== runtime.storyId ||
    !/^[0-9a-f]{64}$/u.test(script.outputHash) || script.units.length !== canonicalTiming.units.length ||
    script.units.some((unit, index) => unit.id !== canonicalTiming.units[index]?.scriptUnitId || unit.position !== index + 1)
  ) {
    return permanent("RENDER_PLAN_SCRIPT_NOT_APPROVED", "The exact approved ScriptVersion does not match NarrativeTiming authority.");
  }
  if (
    audioMaster.status !== "READY" || audioMaster.workspaceId !== runtime.workspaceId ||
    audioMaster.productionRunId !== runtime.productionRunId || audioMaster.workflowRunId !== runtime.workflowRunId ||
    audioMaster.scriptVersionId !== script.id || audioMaster.generationId !== canonicalTiming.generationId ||
    audioMaster.artifactId !== canonicalTiming.artifactId || audioMaster.durationMs !== canonicalTiming.audioDurationMs ||
    !/^[0-9a-f]{64}$/u.test(audioMaster.artifactSha256)
  ) {
    return permanent("RENDER_PLAN_AUDIO_MASTER_MISMATCH", "AudioMaster evidence does not exactly match the durable runtime, ScriptVersion, and NarrativeTiming.");
  }
  if (
    canonicalTiming.status !== "READY" || canonicalTiming.workspaceId !== runtime.workspaceId ||
    canonicalTiming.scriptVersionId !== script.id || canonicalTiming.timingHash !== narrativeTiming.timingHash ||
    canonicalTiming.timingHash !== computeNarrativeTimingContentHashV1(canonicalTiming)
  ) {
    return permanent("RENDER_PLAN_NARRATIVE_TIMING_MISMATCH", "NarrativeTiming evidence is not exact READY authority.");
  }
  if (
    template.templateVersionId !== runtime.frozenTemplateVersionId || template.workspaceId !== runtime.workspaceId ||
    template.channelProfileId !== runtime.channelProfileId || !["PUBLISHED", "RETIRED"].includes(template.status) ||
    template.publishedAt === null || template.publishedBy === null
  ) {
    return permanent("RENDER_PLAN_TEMPLATE_MISMATCH", "The exact frozen TemplateVersion authority is unavailable or mismatched.");
  }
  if (authority.freeze !== undefined) {
    const plan = authority.freeze.frozenRenderPlan;
    if (
      authority.freeze.workspaceId !== runtime.workspaceId || authority.freeze.productionRunId !== runtime.productionRunId ||
      authority.freeze.storyId !== runtime.storyId || authority.freeze.channelProfileId !== runtime.channelProfileId ||
      plan.scriptVersionId !== script.id || plan.scriptContentHash !== script.outputHash ||
      plan.audioMaster.generationId !== audioMaster.generationId || plan.audioMaster.artifactId !== audioMaster.artifactId ||
      plan.audioMaster.artifactSha256 !== audioMaster.artifactSha256 || plan.audioMaster.durationMs !== audioMaster.durationMs ||
      plan.narrativeTiming.timingId !== canonicalTiming.timingId || plan.narrativeTiming.timingHash !== canonicalTiming.timingHash ||
      plan.narrativeTiming.generationId !== canonicalTiming.generationId || plan.narrativeTiming.artifactId !== canonicalTiming.artifactId ||
      plan.narrativeTiming.durationMs !== canonicalTiming.audioDurationMs ||
      plan.templateVersion.templateVersionId !== template.templateVersionId || plan.templateVersion.templateVersion !== template.templateVersion ||
      plan.templateVersion.contentHash !== template.contentHash
    ) {
      return permanent("RENDER_PLAN_FROZEN_AUTHORITY_MISMATCH", "The durable RenderPlan freeze diverges from its exact ProductionRun authority graph.");
    }
  }
  if (resolvedAssets === undefined) return;
  const resolvedAt = new Date(resolvedAssets.resolvedAt);
  if (Number.isNaN(resolvedAt.getTime()) || resolvedAt.toISOString() !== resolvedAssets.resolvedAt || resolvedAssets.scenes.length !== resolvedAssets.sceneSelections.length) {
    return permanent("RENDER_PLAN_ASSET_AUTHORITY_MISMATCH", "Resolved scene/asset authority is incomplete or non-canonical.");
  }
}

function output(freeze: RenderPlanFreezeV1, validationReportContentHash: string, outcome: "FROZEN" | "REPLAYED"): StepHandlerResult {
  return Object.freeze({
    outputRef: Object.freeze({
      schemaVersion: "render-plan-step-result.v1",
      renderPlanId: freeze.renderPlanId,
      sourceRenderPlanContentHash: freeze.sourceRenderPlanContentHash,
      frozenRenderPlanContentHash: freeze.frozenRenderPlanContentHash,
      freezeIdentity: freeze.freezeIdentity,
      freezeContentHash: freeze.freezeContentHash,
      validationReportContentHash,
      outcome,
    }),
  });
}

export class BuildRenderPlanStepHandler implements StepHandler {
  public readonly stepKey = buildRenderPlanStepKey;

  public constructor(
    private readonly authorities: RenderPipelineAuthorityReader,
    private readonly freezes: RenderPlanFreezeRepository,
    private readonly validateRenderPlan: Pick<ValidateRenderPlan, "execute">,
  ) {}

  public async execute(input: StepHandlerInput): Promise<StepHandlerResult> {
    try {
      const authority = await this.authorities.findForBuildStep({ workflowRunId: input.stepRun.workflowRunId, stepRunId: input.stepRun.id });
      if (authority === null) return permanent("RENDER_PLAN_AUTHORITY_NOT_FOUND", "Durable build-plan authority was not found.");
      assertRenderPipelineStepAuthority(input, authority.runtime, this.stepKey);

      if (authority.outcome === "FROZEN") {
        validateExactRenderPlanAuthority(authority);
        const report = await this.validateRenderPlan.execute({ workspaceId: authority.runtime.workspaceId, renderPlanId: authority.freeze.renderPlanId });
        if (report.verdict !== "PASS" || report.freezeIdentity !== authority.freeze.freezeIdentity || report.freezeContentHash !== authority.freeze.freezeContentHash) {
          return permanent("RENDER_PLAN_VALIDATION_FAILED", "The existing durable RenderPlan freeze is not authorized by its exact PASS report.");
        }
        return output(authority.freeze, report.contentHash, "REPLAYED");
      }

      validateExactRenderPlanAuthority(authority);
      const instant = authority.resolvedAssets.resolvedAt;
      const sourceRenderPlan = buildRenderPlanSourceV1(authority);
      const varietyReport = evaluateVarietyV1({
        policy: approvedVarietyPolicyV1,
        renderPlan: sourceRenderPlan,
        sceneSelections: authority.resolvedAssets.sceneSelections,
        historicalRenderPlans: authority.historicalRenderPlans,
      });
      const persisted = await this.freezes.freeze(createRenderPlanFreezeV1({
        sourceRenderPlan,
        varietyReport,
        ...(authority.varietyReview===undefined?{}:{varietyReview:authority.varietyReview}),
        sceneSelections: authority.resolvedAssets.sceneSelections,
        historicalRenderPlans: authority.historicalRenderPlans,
        assets: authority.resolvedAssets.assets,
        storyId: authority.runtime.storyId,
        frozenAt: authority.freezeAt??instant,
      }));
      const report = await this.validateRenderPlan.execute({ workspaceId: authority.runtime.workspaceId, renderPlanId: persisted.freeze.renderPlanId });
      if (report.verdict !== "PASS" || report.freezeIdentity !== persisted.freeze.freezeIdentity || report.freezeContentHash !== persisted.freeze.freezeContentHash) {
        return permanent("RENDER_PLAN_VALIDATION_FAILED", "The persisted RenderPlan freeze did not produce its exact PASS authorization.");
      }
      return output(persisted.freeze, report.contentHash, persisted.outcome);
    } catch (error) {
      if (error instanceof StepExecutionError) throw error;
      if (error instanceof DomainError) return permanent(error.code, error.message, error);
      return permanent("RENDER_PLAN_BUILD_FAILED", "RenderPlan construction failed closed.", error);
    }
  }
}

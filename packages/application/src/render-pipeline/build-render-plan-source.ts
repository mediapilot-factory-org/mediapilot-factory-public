import { createHash } from "node:crypto";
import { approvedVarietyPolicyV1, createRenderPlanV1, type RenderPlanV1 } from "@mediapilot/domain";
import type { RenderPlanBuildAuthority, RenderPipelineRuntimeAuthority } from "./render-pipeline-authority.js";
export type ReadyRenderPlanBuildAuthority = Extract<RenderPlanBuildAuthority, { outcome: "READY_TO_BUILD" }>;
function renderPlanId(runtime: RenderPipelineRuntimeAuthority): string {
  const digest = createHash("sha256")
    .update("mediapilot-factory:render-plan-v1\0", "utf8")
    .update(runtime.workspaceId, "utf8")
    .update("\0", "utf8")
    .update(runtime.productionRunId, "utf8")
    .digest("hex");
  return `render-plan-v1:${digest}`;
}

export function buildRenderPlanSourceV1(authority: ReadyRenderPlanBuildAuthority): RenderPlanV1 {
  const instant = authority.resolvedAssets.resolvedAt;
  return createRenderPlanV1({
    renderPlanId: renderPlanId(authority.runtime),
    workspaceId: authority.runtime.workspaceId,
    channelProfileId: authority.runtime.channelProfileId,
    productionRunId: authority.runtime.productionRunId,
    versionNumber: 1,
    status: "VALIDATED",
    scriptVersionId: authority.script.id,
    scriptContentHash: authority.script.outputHash,
    audioMaster: {
      generationId: authority.audioMaster.generationId,
      artifactId: authority.audioMaster.artifactId,
      artifactSha256: authority.audioMaster.artifactSha256,
      durationMs: authority.audioMaster.durationMs,
    },
    narrativeTiming: {
      timingId: authority.narrativeTiming.timingId,
      timingHash: authority.narrativeTiming.timingHash,
      scriptVersionId: authority.narrativeTiming.scriptVersionId,
      generationId: authority.narrativeTiming.generationId,
      artifactId: authority.narrativeTiming.artifactId,
      durationMs: authority.narrativeTiming.audioDurationMs,
      units: authority.narrativeTiming.units.map((unit) => ({ scriptUnitId: unit.scriptUnitId, position: unit.position, startMs: unit.startMs, endMs: unit.endMs })),
    },
    templateVersion: {
      templateVersionId: authority.template.templateVersionId,
      templateVersion: authority.template.templateVersion,
      contentHash: authority.template.contentHash,
    },
    varietyPolicy: {
      policyVersion: approvedVarietyPolicyV1.policyVersion,
      policyHash: approvedVarietyPolicyV1.contentHash,
      thresholds: approvedVarietyPolicyV1.thresholds,
    },
    scenes: authority.resolvedAssets.scenes,
    createdAt: instant,
    validatedAt: instant,
    frozenAt: null,
    supersededAt: null,
  });
}

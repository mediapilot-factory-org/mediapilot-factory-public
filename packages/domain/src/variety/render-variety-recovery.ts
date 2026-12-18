import { DomainError } from "../errors.js";
import type { SceneAssetSelectionV1 } from "../asset/scene-asset-selection.js";
import { createRenderPlanV1, type RenderPlanV1 } from "../render-plan/render-plan.js";
import { approvedVarietyPolicyV1, evaluateVarietyV1, type VarietyComparableRenderPlanV1,
  type VarietyReportV1 } from "./variety-policy.js";

export interface RenderVarietyProjectionV1 {
  readonly renderPlan: RenderPlanV1;
  readonly sceneSelections: readonly SceneAssetSelectionV1[];
  readonly downgradedSceneIds: readonly string[];
  readonly originalReport: VarietyReportV1;
  readonly derivedReport: VarietyReportV1;
}

const duplicateReasons = new Set([
  "EXACT_VISUAL_NEARBY", "VISUAL_FAMILY_NEARBY",
  "EXACT_VISUAL_PLAN_LIMIT", "VISUAL_FAMILY_PLAN_LIMIT",
]);
function invalid(message: string): never {
  throw new DomainError("RENDER_VARIETY_RECOVERY_INVALID", message);
}
function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Pure proposal only. Callers must persist/verify operator authority before using it. */
export function projectRenderVarietyRecoveryV1(input: Readonly<{
  sourceRenderPlan: RenderPlanV1;
  sceneSelections: readonly SceneAssetSelectionV1[];
  historicalRenderPlans: readonly VarietyComparableRenderPlanV1[];
}>): RenderVarietyProjectionV1 {
  const { schemaVersion, contentHash: _sourceHash, ...sourceInput } = input.sourceRenderPlan;
  if (schemaVersion !== "render-plan.v1") invalid("Recovery source schema is invalid.");
  let renderPlan = createRenderPlanV1(sourceInput);
  if (renderPlan.contentHash !== input.sourceRenderPlan.contentHash || renderPlan.status !== "VALIDATED") {
    invalid("Recovery requires an exact VALIDATED source contentHash.");
  }
  if (renderPlan.scenes.some((scene) => scene.storyboard !== undefined)) {
    invalid("Required storyboard shots cannot be removed by variety recovery.");
  }
  let sceneSelections = structuredClone(input.sceneSelections);
  const evaluate = () => evaluateVarietyV1({ policy: approvedVarietyPolicyV1,
    renderPlan, sceneSelections, historicalRenderPlans: input.historicalRenderPlans });
  const originalReport = evaluate();
  if (originalReport.decision !== "BLOCK") invalid("Recovery requires a BLOCK VarietyReport.");
  let derivedReport = originalReport;
  const removed = new Set<string>();
  while (derivedReport.decision === "BLOCK") {
    const blocks = derivedReport.findings.filter((finding) => finding.severity === "BLOCK");
    if (blocks.some((finding) => !duplicateReasons.has(finding.reasonCode))) {
      invalid("Recovery cannot remove an unrelated Variety failure.");
    }
    const first = blocks[0];
    const selection = sceneSelections.find((entry) => entry.sceneId === first?.sceneId);
    if (!first || !selection || selection.outcome !== "ASSET" || removed.has(selection.sceneId)) {
      invalid("Recovery duplicate evidence does not identify one removable asset occurrence.");
    }
    const scene = renderPlan.scenes.find((entry) => entry.sceneId === selection.sceneId);
    if (scene === undefined || scene.assets.length !== 1 || selection.asset === null ||
      scene.assets[0]?.assetVersionId !== selection.asset.assetVersionId ||
      scene.assets[0]?.assetSha256 !== selection.asset.assetSha256 ||
      scene.assets[0]?.rightsDecisionId !== selection.asset.rightsDecisionId ||
      scene.assets[0]?.rightsDecisionHash !== selection.asset.rightsDecisionHash) {
      invalid("Recovery requires exactly one single selected asset in the offending scene.");
    }
    if (renderPlan.scenes.find((scene) => scene.sceneId === selection.sceneId)?.assets.length !== 1) {
      invalid("Recovery may remove only a single selected asset, not unrelated secondary assets.");
    }
    // The original selection and blocking reports remain in the durable authority.
    // This fallback means excluded by Variety, never a fabricated missing source.
    removed.add(selection.sceneId);
    sceneSelections = sceneSelections.map((entry): SceneAssetSelectionV1 =>
      entry.sceneId === selection.sceneId
        ? { sceneId: entry.sceneId, outcome: "TEMPLATE_ONLY", reasonCode: "NO_ELIGIBLE_ASSET", asset: null }
        : entry);
    const { schemaVersion: _schema, contentHash: _hash, ...currentInput } = renderPlan;
    renderPlan = createRenderPlanV1({ ...currentInput,
      scenes: renderPlan.scenes.map((scene) => scene.sceneId === selection.sceneId
        ? { ...scene, assets: [] } : scene) });
    derivedReport = evaluate();
  }
  return freeze({ renderPlan, sceneSelections,
    downgradedSceneIds: input.sourceRenderPlan.scenes.filter((scene) => removed.has(scene.sceneId)).map((scene) => scene.sceneId),
    originalReport, derivedReport });
}

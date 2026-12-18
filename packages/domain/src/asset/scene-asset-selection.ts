import { DomainError } from "../errors.js";
import { assertRightsDecisionAllowsUse } from "../rights/rights-policy.js";
import { searchAssetsV1, type AssetSearchCandidateV1, type AssetSearchQueryV1 } from "./asset-search.js";

export const sceneAssetSelectionOutcomes = ["ASSET", "TEMPLATE_ONLY"] as const;
export type SceneAssetSelectionOutcome = (typeof sceneAssetSelectionOutcomes)[number];

export interface SceneAssetSelectionV1 {
  readonly sceneId: string;
  readonly outcome: SceneAssetSelectionOutcome;
  readonly reasonCode: "NO_ELIGIBLE_ASSET" | null;
  readonly asset: Readonly<{
    readonly assetId: string;
    readonly assetVersionId: string;
    readonly assetSha256: string;
    readonly rightsDecisionId: string;
    readonly rightsDecisionHash: string;
    readonly derivativeParent: Readonly<{
      readonly parentAssetId: string;
      readonly parentAssetVersionId: string;
      readonly parentAssetSha256: string;
    }> | null;
  }> | null;
}

export function selectSceneAssetV1(input: Readonly<{ sceneId: string; candidates: readonly AssetSearchCandidateV1[]; query: AssetSearchQueryV1 }>): SceneAssetSelectionV1 {
  if (typeof input.sceneId !== "string" || !/^scene-v1-[0-9]{6}$/u.test(input.sceneId)) {
    throw new DomainError("SCENE_ASSET_SELECTION_INVALID", "sceneId must be a canonical ScenePlan v1 identifier.");
  }
  const freezeEligible = input.candidates.filter((candidate) => {
    const decision = candidate.renderPlanFreezeRightsDecision;
    if (
      decision === null ||
      decision.assetId !== candidate.asset.id ||
      decision.assetVersionId !== candidate.assetVersionId ||
      decision.assetSha256 !== candidate.asset.metadata.sha256
    ) {
      return false;
    }
    try {
      assertRightsDecisionAllowsUse({
        decision,
        assetVersionId: candidate.assetVersionId,
        workspaceId: input.query.workspaceId,
        channelProfileId: input.query.channelProfileId,
        usePurpose: "RENDER_PLAN_FREEZE",
        useContext: input.query.rightsUseContext,
        at: input.query.evaluatedAt,
      });
      return true;
    } catch (error) {
      if (
        error instanceof DomainError &&
        error.code === "RIGHTS_NOT_ELIGIBLE"
      ) {
        return false;
      }
      throw error;
    }
  });
  const page = searchAssetsV1(freezeEligible, input.query);
  const selected = page.items[0];
  if (selected === undefined) return Object.freeze({ sceneId: input.sceneId, outcome: "TEMPLATE_ONLY", reasonCode: "NO_ELIGIBLE_ASSET", asset: null });
  const freezeDecision = selected.renderPlanFreezeRightsDecision;
  if (
    selected.rightsDecision.decision !== "ALLOW" ||
    freezeDecision === null ||
    freezeDecision.decision !== "ALLOW"
  ) {
    throw new DomainError("SCENE_ASSET_SELECTION_INVALID", "Selected Asset requires exact SEARCH and RENDER_PLAN_FREEZE ALLOW RightsDecisions.");
  }
  return Object.freeze({
    sceneId: input.sceneId,
    outcome: "ASSET",
    reasonCode: null,
    asset: Object.freeze({
      assetId: selected.asset.id,
      assetVersionId: selected.assetVersionId,
      assetSha256: selected.asset.metadata.sha256,
      rightsDecisionId: freezeDecision.decisionId,
      rightsDecisionHash: freezeDecision.decisionHash,
      derivativeParent: selected.derivativeParent,
    }),
  });
}

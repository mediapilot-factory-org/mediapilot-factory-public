import { DomainError } from "../errors.js";
import {
  evaluatePolicyV1,
  publishPolicyVersionV1,
  type CanonicalJsonValue,
  type PolicyEvaluationReportV1,
  type PolicyRuleEvaluationV1,
  type PolicyRuleEvaluatorContextV1,
  type PolicyRuleEvaluatorV1,
} from "../policy-engine/policy-engine.js";
import {
  assertRightsDecisionAllowsUse,
  rehydrateRightsDecisionV1,
  type RightsDecisionV1,
  type RightsUseContextV1,
  type RightsUsePurpose,
} from "./rights-policy.js";

export const rightsAutomationEligibilityPolicyV1 = publishPolicyVersionV1({
  schemaVersion: "policy-version.v1",
  policyId: "mediapilot.rights-automation-eligibility",
  policyVersion: "1.0.0",
  status: "PUBLISHED",
  rules: [
    {
      ruleId: "rights.automation-eligibility",
      ruleVersion: "1.0.0",
      impact: "BLOCKING",
      config: {
        rightsDecisionSchemaVersion: "rights-decision.v1",
      },
    },
  ],
});

export interface EvaluateRightsAutomationGateV1Input {
  readonly decision: RightsDecisionV1 | null;
  readonly assetVersionId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string | null;
  readonly usePurpose: RightsUsePurpose;
  readonly useContext: RightsUseContextV1;
  readonly at: string;
}

export const rightsNoAssetUsePolicyV1 = publishPolicyVersionV1({
  schemaVersion: "policy-version.v1",
  policyId: "mediapilot.rights-automation-eligibility",
  policyVersion: "1.1.0",
  status: "PUBLISHED",
  rules: [
    {
      ruleId: "rights.no-asset-use",
      ruleVersion: "1.0.0",
      impact: "BLOCKING",
      config: {
        sourceAuthority: "render-plan-freeze.v1",
      },
    },
  ],
});

export interface EvaluateNoAssetRightsAutomationGateV1Input {
  readonly workspaceId: string;
  readonly channelProfileId: string | null;
  readonly productionRunId: string;
  readonly renderPlanId: string;
  readonly freezeIdentity: string;
  readonly freezeContentHash: string;
  readonly at: string;
}

function boundedText(value: string, field: string): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > 256
  ) {
    throw new DomainError(
      "RIGHTS_DECISION_INVALID",
      `${field} must be canonical bounded text.`,
    );
  }
  return value;
}

function hashText(value: string, field: string): string {
  if (!/^[0-9a-f]{64}$/u.test(value)) {
    throw new DomainError(
      "RIGHTS_DECISION_INVALID",
      `${field} must be a lowercase SHA-256.`,
    );
  }
  return value;
}

function canonicalInstant(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) {
    throw new DomainError(
      "RIGHTS_DECISION_INVALID",
      "No-asset Rights evaluation instant must be canonical UTC.",
    );
  }
  return value;
}

const rightsNoAssetUseEvaluatorV1: PolicyRuleEvaluatorV1<
  EvaluateNoAssetRightsAutomationGateV1Input
> = Object.freeze({
  ruleId: "rights.no-asset-use",
  ruleVersion: "1.0.0",
  evaluate: ({ input }: Readonly<
    PolicyRuleEvaluatorContextV1<EvaluateNoAssetRightsAutomationGateV1Input>
  >): PolicyRuleEvaluationV1 => ({
    outcome: "PASS",
    explanationCode: "RIGHTS_NO_ASSET_USE",
    explanation:
      "The immutable RenderPlan uses no external asset, so no AssetVersion RightsDecision is required.",
    correctiveAction: null,
    evidence: {
      requestedUse: {
        workspaceId: input.workspaceId,
        channelProfileId: input.channelProfileId,
        usePurpose: "RENDER_PLAN_FREEZE",
        assetVersionId: null,
        noAssetUse: true,
        at: input.at,
      },
      renderPlanFreeze: {
        productionRunId: input.productionRunId,
        renderPlanId: input.renderPlanId,
        freezeIdentity: input.freezeIdentity,
        freezeContentHash: input.freezeContentHash,
      },
    },
  }),
});

export function evaluateNoAssetRightsAutomationGateV1(
  input: EvaluateNoAssetRightsAutomationGateV1Input,
): PolicyEvaluationReportV1 {
  const normalized = Object.freeze({
    workspaceId: boundedText(input.workspaceId, "workspaceId"),
    channelProfileId: input.channelProfileId === null
      ? null
      : boundedText(input.channelProfileId, "channelProfileId"),
    productionRunId: boundedText(input.productionRunId, "productionRunId"),
    renderPlanId: boundedText(input.renderPlanId, "renderPlanId"),
    freezeIdentity: hashText(input.freezeIdentity, "freezeIdentity"),
    freezeContentHash: hashText(input.freezeContentHash, "freezeContentHash"),
    at: canonicalInstant(input.at),
  });
  return evaluatePolicyV1({
    policy: rightsNoAssetUsePolicyV1,
    input: normalized,
    evaluators: [rightsNoAssetUseEvaluatorV1],
  });
}

function evidence(
  input: EvaluateRightsAutomationGateV1Input,
  decision: RightsDecisionV1 | null,
): CanonicalJsonValue {
  return {
    requestedUse: {
      assetVersionId: input.assetVersionId,
      workspaceId: input.workspaceId,
      channelProfileId: input.channelProfileId,
      usePurpose: input.usePurpose,
      useContext: {
        platform: input.useContext.platform,
        territory: input.useContext.territory,
        transformations: input.useContext.transformations,
        attributionApplied: input.useContext.attributionApplied,
      },
      at: input.at,
    },
    rightsDecision: decision === null
      ? null
      : {
          decisionId: decision.decisionId,
          decisionHash: decision.decisionHash,
          decision: decision.decision,
          assetVersionId: decision.assetVersionId,
          workspaceId: decision.workspaceId,
          channelProfileId: decision.channelProfileId,
          usePurpose: decision.usePurpose,
          useContext: {
            platform: decision.useContext.platform,
            territory: decision.useContext.territory,
            transformations: decision.useContext.transformations,
            attributionApplied: decision.useContext.attributionApplied,
          },
          validFrom: decision.validFrom,
          validUntil: decision.validUntil,
        },
    rightsPolicy: decision === null
      ? null
      : {
          policyId: decision.policyId,
          policyVersion: decision.policyVersion,
          policyHash: decision.policyHash,
        },
    reasonCodes: decision?.reasons.map((reason) => reason.code) ?? [],
  };
}

function failedEvaluation(
  input: EvaluateRightsAutomationGateV1Input,
  decision: RightsDecisionV1 | null,
): PolicyRuleEvaluationV1 {
  return {
    outcome: "FAIL",
    explanationCode: "RIGHTS_NOT_PROVEN_ALLOWED",
    explanation:
      "No currently valid ALLOW RightsDecision covers the exact requested asset use.",
    correctiveAction:
      "Provide a valid ALLOW RightsDecision for the exact requested use and evaluate again.",
    evidence: evidence(input, decision),
  };
}

const rightsAutomationEligibilityEvaluatorV1: PolicyRuleEvaluatorV1<
  EvaluateRightsAutomationGateV1Input
> = Object.freeze({
  ruleId: "rights.automation-eligibility",
  ruleVersion: "1.0.0",
  evaluate: ({ input }: Readonly<
    PolicyRuleEvaluatorContextV1<EvaluateRightsAutomationGateV1Input>
  >): PolicyRuleEvaluationV1 => {
    if (input.decision === null) {
      return failedEvaluation(input, null);
    }

    const decision = rehydrateRightsDecisionV1(input.decision);
    try {
      assertRightsDecisionAllowsUse({
        decision,
        assetVersionId: input.assetVersionId,
        workspaceId: input.workspaceId,
        channelProfileId: input.channelProfileId,
        usePurpose: input.usePurpose,
        useContext: input.useContext,
        at: input.at,
      });
    } catch (error) {
      if (
        error instanceof DomainError &&
        error.code === "RIGHTS_NOT_ELIGIBLE"
      ) {
        return failedEvaluation(input, decision);
      }
      throw error;
    }

    return {
      outcome: "PASS",
      explanationCode: "RIGHTS_AUTOMATION_ELIGIBLE",
      explanation:
        "A currently valid ALLOW RightsDecision covers the exact requested asset use.",
      correctiveAction: null,
      evidence: evidence(input, decision),
    };
  },
});

export function evaluateRightsAutomationGateV1(
  input: EvaluateRightsAutomationGateV1Input,
): PolicyEvaluationReportV1 {
  return evaluatePolicyV1({
    policy: rightsAutomationEligibilityPolicyV1,
    input,
    evaluators: [rightsAutomationEligibilityEvaluatorV1],
  });
}

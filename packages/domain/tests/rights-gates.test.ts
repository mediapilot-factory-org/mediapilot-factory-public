import assert from "node:assert/strict";
import test from "node:test";

import {
  createAsset,
  DomainError,
  evaluateAssetRightsV1,
  evaluateNoAssetRightsAutomationGateV1,
  evaluateRightsAutomationGateV1,
  publishPolicyVersionV1,
  publishRightsPolicyV1,
  rightsAutomationEligibilityPolicyV1,
  rightsHumanReviewCategories,
  rightsNoAssetUsePolicyV1,
  validateRightsSourceProfileV1,
  type Asset,
  type EvaluateRightsAutomationGateV1Input,
  type RightsDecisionV1,
  type RightsDecisionValue,
  type RightsEvidenceV1,
  type RightsPolicyV1,
  type RightsUseContextV1,
} from "../src/index.js";

const workspaceId = "71000000-0000-4000-8000-000000000001";
const channelProfileId = "71000000-0000-4000-8000-000000000002";
const assetVersionId = "71000000-0000-4000-8000-000000000003";
const evaluatedAt = "2026-08-03T10:00:00.000Z";
const useContext: RightsUseContextV1 = {
  platform: "WEB_VIDEO",
  territory: "EU",
  transformations: [],
  attributionApplied: true,
};

function asset(): Asset {
  return createAsset({
    id: "71000000-0000-4000-8000-000000000004",
    workspaceId,
    assetType: "IMAGE",
    title: "licensed-image",
    metadata: {
      objectKey: `workspaces/${workspaceId}/assets/original`,
      mimeType: "image/png",
      sizeBytes: 48_044,
      sha256: "a".repeat(64),
      dimensions: { width: 1_920, height: 1_080 },
      durationMs: null,
    },
    provenance: {
      source: { status: "KNOWN", value: "Validated library item" },
      sourceUrl: {
        status: "KNOWN",
        value: "https://assets.example.test/library/item",
      },
      sourceIdentifier: { status: "KNOWN", value: "item-123" },
      occurredAt: {
        status: "KNOWN",
        value: new Date("2026-08-01T10:00:00.000Z"),
      },
      author: { status: "KNOWN", value: "Example creator" },
    },
    createdAt: new Date("2026-08-02T10:00:00.000Z"),
  });
}

function rightsPolicy(decision: RightsDecisionValue): RightsPolicyV1 {
  const profile = validateRightsSourceProfileV1({
    schemaVersion: "rights-source-profile.v1",
    profileId: `profile-workspace-${decision.toLowerCase()}`,
    profileVersion: "1.0.0",
    workspaceId,
    scope: "WORKSPACE",
    channelProfileId: null,
    sourceCategory: "LICENSED_LIBRARY",
    status: "VALIDATED",
    defaultDecision: decision,
    requiredEvidenceKinds: decision === "BLOCK" ? [] : ["LICENSE_MANIFEST"],
    requiredProvenanceFields: [
      "source",
      "sourceIdentifier",
      "occurredAt",
      "author",
    ],
    restrictions: [],
    validatedBy: "rights-owner",
    validatedAt: "2026-08-01T08:00:00.000Z",
    validFrom: "2026-08-01T09:00:00.000Z",
    validUntil: null,
  });
  return publishRightsPolicyV1({
    schemaVersion: "rights-policy.v1",
    policyId: "rights-policy-mvp",
    policyVersion: "1.0.0",
    workspaceId,
    status: "PUBLISHED",
    sourceProfiles: [profile],
    decisionPriority: [
      "EXPLICIT_BLOCK",
      "HUMAN_ASSET_VERSION",
      "CHANNEL",
      "WORKSPACE",
    ],
    humanReviewCategories: rightsHumanReviewCategories,
    publishedBy: "rights-owner",
    publishedAt: "2026-08-02T18:00:00.000Z",
  });
}

function rightsEvidence(validUntil: string | null = null): RightsEvidenceV1 {
  return {
    evidenceId: "evidence-license-manifest",
    assetVersionId,
    evidenceKind: "LICENSE_MANIFEST",
    contentHash: "b".repeat(64),
    evidenceObjectKey: `workspaces/${workspaceId}/rights/evidence-license-manifest`,
    status: "VERIFIED",
    verifiedAt: "2026-08-01T08:00:00.000Z",
    validFrom: "2026-08-01T09:00:00.000Z",
    validUntil,
  };
}

function decision(
  value: RightsDecisionValue,
  evidenceValidUntil: string | null = null,
  decisionId = `rights-decision-${value.toLowerCase()}`,
  usePurpose: EvaluateRightsAutomationGateV1Input["usePurpose"] = "RENDER_PLAN_FREEZE",
): RightsDecisionV1 {
  const policy = rightsPolicy(value);
  return evaluateAssetRightsV1({
    decisionId,
    assetVersionId,
    asset: asset(),
    sourceCategory: "LICENSED_LIBRARY",
    policy,
    workspaceSourceProfileId: policy.sourceProfiles[0]!.profileId,
    channelSourceProfileId: null,
    evidence: value === "BLOCK" ? [] : [rightsEvidence(evidenceValidUntil)],
    humanDecision: null,
    parentDecisions: [],
    context: {
      workspaceId,
      channelProfileId,
      usePurpose,
      useContext,
      evaluatedAt,
    },
  });
}

function gateInput(
  rightsDecision: RightsDecisionV1 | null,
  overrides: Partial<EvaluateRightsAutomationGateV1Input> = {},
): EvaluateRightsAutomationGateV1Input {
  return {
    decision: rightsDecision,
    assetVersionId,
    workspaceId,
    channelProfileId,
    usePurpose: "RENDER_PLAN_FREEZE",
    useContext,
    at: evaluatedAt,
    ...overrides,
  };
}

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function assertNotProvenAllowed(
  report: ReturnType<typeof evaluateRightsAutomationGateV1>,
): void {
  assert.equal(report.verdict, "FAIL");
  assert.notEqual(report.verdict, "PASS");
  assert.notEqual(report.verdict, "WARNING");
  assert.equal(report.ruleResults[0]!.impact, "BLOCKING");
  assert.equal(report.ruleResults[0]!.outcome, "FAIL");
  assert.equal(
    report.ruleResults[0]!.explanationCode,
    "RIGHTS_NOT_PROVEN_ALLOWED",
  );
  assert.equal(
    report.ruleResults[0]!.explanation,
    "No currently valid ALLOW RightsDecision covers the exact requested asset use.",
  );
  assert.notEqual(
    report.ruleResults[0]!.explanationCode,
    "RIGHTS_REVIEW_REQUIRED",
  );
  assert.notEqual(
    report.ruleResults[0]!.explanationCode,
    "RIGHTS_AUTOMATION_BLOCKED",
  );
}

test("publishes one immutable blocking rights automation rule", () => {
  assert.equal(
    rightsAutomationEligibilityPolicyV1.schemaVersion,
    "policy-version.v1",
  );
  assert.equal(
    rightsAutomationEligibilityPolicyV1.policyId,
    "mediapilot.rights-automation-eligibility",
  );
  assert.equal(rightsAutomationEligibilityPolicyV1.policyVersion, "1.0.0");
  assert.equal(rightsAutomationEligibilityPolicyV1.status, "PUBLISHED");
  assert.match(
    rightsAutomationEligibilityPolicyV1.contentHash,
    /^[0-9a-f]{64}$/u,
  );
  assert.deepEqual(rightsAutomationEligibilityPolicyV1.rules.map((rule) => ({
    ruleId: rule.ruleId,
    ruleVersion: rule.ruleVersion,
    impact: rule.impact,
  })), [{
    ruleId: "rights.automation-eligibility",
    ruleVersion: "1.0.0",
    impact: "BLOCKING",
  }]);
  assert.equal(Object.isFrozen(rightsAutomationEligibilityPolicyV1), true);
  assert.equal(
    Object.isFrozen(rightsAutomationEligibilityPolicyV1.rules),
    true,
  );
  assert.equal(
    Object.isFrozen(rightsAutomationEligibilityPolicyV1.rules[0]),
    true,
  );
  assert.equal(
    Reflect.set(
      rightsAutomationEligibilityPolicyV1.rules[0]!,
      "impact",
      "WARNING",
    ),
    false,
  );
});

test("maps an immutable no-asset RenderPlan freeze to a scoped RIGHTS PASS", () => {
  const input = {
    workspaceId,
    channelProfileId,
    productionRunId: "71000000-0000-4000-8000-000000000005",
    renderPlanId: "render-plan-v1:" + "c".repeat(64),
    freezeIdentity: "d".repeat(64),
    freezeContentHash: "e".repeat(64),
    at: evaluatedAt,
  };
  const first = evaluateNoAssetRightsAutomationGateV1(input);
  const second = evaluateNoAssetRightsAutomationGateV1(input);

  assert.equal(rightsNoAssetUsePolicyV1.policyId, rightsAutomationEligibilityPolicyV1.policyId);
  assert.equal(rightsNoAssetUsePolicyV1.policyVersion, "1.1.0");
  assert.equal(first.verdict, "PASS");
  assert.equal(first.reportHash, second.reportHash);
  assert.equal(first.ruleResults.length, 1);
  assert.deepEqual(first.ruleResults[0], {
    ruleId: "rights.no-asset-use",
    ruleVersion: "1.0.0",
    impact: "BLOCKING",
    outcome: "PASS",
    explanationCode: "RIGHTS_NO_ASSET_USE",
    explanation:
      "The immutable RenderPlan uses no external asset, so no AssetVersion RightsDecision is required.",
    correctiveAction: null,
    evidence: {
      requestedUse: {
        workspaceId,
        channelProfileId,
        usePurpose: "RENDER_PLAN_FREEZE",
        assetVersionId: null,
        noAssetUse: true,
        at: evaluatedAt,
      },
      renderPlanFreeze: {
        productionRunId: input.productionRunId,
        renderPlanId: input.renderPlanId,
        freezeIdentity: input.freezeIdentity,
        freezeContentHash: input.freezeContentHash,
      },
    },
  });
});

test("maps an exact active ALLOW to PASS with strong S7 references", () => {
  const rightsDecision = decision("ALLOW");
  const report = evaluateRightsAutomationGateV1(gateInput(rightsDecision));

  assert.equal(report.verdict, "PASS");
  assert.equal(report.ruleResults.length, 1);
  assert.deepEqual(report.ruleResults[0], {
    ruleId: "rights.automation-eligibility",
    ruleVersion: "1.0.0",
    impact: "BLOCKING",
    outcome: "PASS",
    explanationCode: "RIGHTS_AUTOMATION_ELIGIBLE",
    explanation:
      "A currently valid ALLOW RightsDecision covers the exact requested asset use.",
    correctiveAction: null,
    evidence: {
      reasonCodes: rightsDecision.reasons.map((reason) => reason.code),
      requestedUse: {
        assetVersionId,
        workspaceId,
        channelProfileId,
        usePurpose: "RENDER_PLAN_FREEZE",
        useContext,
        at: evaluatedAt,
      },
      rightsDecision: {
        decisionId: rightsDecision.decisionId,
        decisionHash: rightsDecision.decisionHash,
        decision: "ALLOW",
        assetVersionId,
        workspaceId,
        channelProfileId,
        usePurpose: "RENDER_PLAN_FREEZE",
        useContext,
        validFrom: rightsDecision.validFrom,
        validUntil: rightsDecision.validUntil,
      },
      rightsPolicy: {
        policyId: rightsDecision.policyId,
        policyVersion: rightsDecision.policyVersion,
        policyHash: rightsDecision.policyHash,
      },
    },
  });
});

test("accepts THUMBNAIL_COMPOSITION only for its exact independent purpose", () => {
  const thumbnailDecision = decision(
    "ALLOW",
    null,
    "rights-decision-thumbnail-composition",
    "THUMBNAIL_COMPOSITION",
  );
  const permitted = evaluateRightsAutomationGateV1(gateInput(thumbnailDecision, {
    usePurpose: "THUMBNAIL_COMPOSITION",
  }));
  assert.equal(permitted.verdict, "PASS");

  const publication = evaluateRightsAutomationGateV1(gateInput(thumbnailDecision, {
    usePurpose: "PUBLICATION",
  }));
  assertNotProvenAllowed(publication);
});

test("maps REVIEW to a blocking rule FAIL and report FAIL, never WARNING", () => {
  const report = evaluateRightsAutomationGateV1(gateInput(decision("REVIEW")));

  assertNotProvenAllowed(report);
});

test("maps BLOCK to a blocking FAIL and retains S7 reason codes", () => {
  const rightsDecision = decision("BLOCK");
  const report = evaluateRightsAutomationGateV1(gateInput(rightsDecision));
  const evidence = report.ruleResults[0]!.evidence as {
    readonly reasonCodes: readonly string[];
  };

  assertNotProvenAllowed(report);
  assert.deepEqual(
    evidence.reasonCodes,
    rightsDecision.reasons.map((reason) => reason.code),
  );
});

test("does not claim an out-of-scope REVIEW applies to another AssetVersion", () => {
  const rightsDecision = decision("REVIEW");
  const report = evaluateRightsAutomationGateV1(gateInput(rightsDecision, {
    assetVersionId: "different-asset-version",
  }));
  const gateEvidence = report.ruleResults[0]!.evidence as {
    readonly requestedUse: { readonly assetVersionId: string };
    readonly rightsDecision: {
      readonly assetVersionId: string;
      readonly decision: string;
    };
  };

  assertNotProvenAllowed(report);
  assert.equal(
    gateEvidence.requestedUse.assetVersionId,
    "different-asset-version",
  );
  assert.equal(gateEvidence.rightsDecision.assetVersionId, assetVersionId);
  assert.equal(gateEvidence.rightsDecision.decision, "REVIEW");
});

test("does not claim an out-of-scope BLOCK applies to another Workspace", () => {
  const rightsDecision = decision("BLOCK");
  const report = evaluateRightsAutomationGateV1(gateInput(rightsDecision, {
    workspaceId: "different-workspace",
  }));
  const gateEvidence = report.ruleResults[0]!.evidence as {
    readonly requestedUse: { readonly workspaceId: string };
    readonly rightsDecision: {
      readonly workspaceId: string;
      readonly decision: string;
    };
  };

  assertNotProvenAllowed(report);
  assert.equal(
    gateEvidence.requestedUse.workspaceId,
    "different-workspace",
  );
  assert.equal(gateEvidence.rightsDecision.workspaceId, workspaceId);
  assert.equal(gateEvidence.rightsDecision.decision, "BLOCK");
});

test("does not claim REVIEW applies when the requested useContext diverges", () => {
  const rightsDecision = decision("REVIEW");
  const report = evaluateRightsAutomationGateV1(gateInput(rightsDecision, {
    useContext: { ...useContext, territory: "US" },
  }));
  const gateEvidence = report.ruleResults[0]!.evidence as {
    readonly requestedUse: {
      readonly useContext: { readonly territory: string };
    };
    readonly rightsDecision: {
      readonly useContext: { readonly territory: string };
    };
  };

  assertNotProvenAllowed(report);
  assert.equal(gateEvidence.requestedUse.useContext.territory, "US");
  assert.equal(gateEvidence.rightsDecision.useContext.territory, "EU");
});

test("does not claim an expired REVIEW applies at the injected instant", () => {
  const rightsDecision = decision("REVIEW", "2026-08-04T10:00:00.000Z");
  const report = evaluateRightsAutomationGateV1(gateInput(rightsDecision, {
    at: "2026-08-05T10:00:00.000Z",
  }));

  assert.equal(rightsDecision.validUntil, "2026-08-04T10:00:00.000Z");
  assertNotProvenAllowed(report);
});

test("fails closed for every exact-use mismatch", () => {
  const rightsDecision = decision("ALLOW");
  const mismatches: readonly Partial<EvaluateRightsAutomationGateV1Input>[] = [
    { assetVersionId: "different-asset-version" },
    { workspaceId: "different-workspace" },
    { channelProfileId: "different-channel" },
    { usePurpose: "PUBLICATION" },
    { useContext: { ...useContext, territory: "US" } },
  ];

  for (const mismatch of mismatches) {
    const report = evaluateRightsAutomationGateV1(
      gateInput(rightsDecision, mismatch),
    );
    assert.equal(report.verdict, "FAIL");
    assert.equal(report.ruleResults[0]!.outcome, "FAIL");
    assert.equal(report.ruleResults[0]!.explanationCode, "RIGHTS_NOT_PROVEN_ALLOWED");
  }
});

test("fails closed when the ALLOW proof is expired at the injected instant", () => {
  const rightsDecision = decision("ALLOW", "2026-08-04T10:00:00.000Z");
  const report = evaluateRightsAutomationGateV1(gateInput(rightsDecision, {
    at: "2026-08-05T10:00:00.000Z",
  }));

  assert.equal(report.verdict, "FAIL");
  assert.equal(report.ruleResults[0]!.explanationCode, "RIGHTS_NOT_PROVEN_ALLOWED");
});

test("represents absent proof or an unknown asset explicitly and never synthesizes ALLOW", () => {
  const report = evaluateRightsAutomationGateV1(gateInput(null));
  const evidence = report.ruleResults[0]!.evidence as {
    readonly rightsDecision: null;
    readonly rightsPolicy: null;
  };

  assert.equal(report.verdict, "FAIL");
  assert.equal(report.ruleResults[0]!.explanationCode, "RIGHTS_NOT_PROVEN_ALLOWED");
  assert.equal(evidence.rightsDecision, null);
  assert.equal(evidence.rightsPolicy, null);
});

test("interrupts evaluation for forged, corrupt, or invalid RightsDecision proof", () => {
  const forged = json(decision("ALLOW")) as RightsDecisionV1 & { decisionHash: string };
  forged.decisionHash = "0".repeat(64);
  const corrupt = json(decision("ALLOW")) as RightsDecisionV1 & {
    decision: RightsDecisionValue;
  };
  corrupt.decision = "BLOCK";
  const invalid = json(decision("ALLOW")) as RightsDecisionV1 & {
    unexpected: boolean;
  };
  invalid.unexpected = true;

  for (const proof of [forged, corrupt, invalid]) {
    assert.throws(
      () => evaluateRightsAutomationGateV1(gateInput(proof)),
      (error: unknown) =>
        error instanceof DomainError && error.code === "RIGHTS_DECISION_INVALID",
    );
  }
});

test("interrupts evaluation for an invalid injected instant", () => {
  assert.throws(
    () => evaluateRightsAutomationGateV1(gateInput(decision("ALLOW"), {
      at: "not-an-instant",
    })),
    (error: unknown) =>
      error instanceof DomainError && error.code === "RIGHTS_DECISION_INVALID",
  );
});

test("is deterministic and includes the declared proof in reportHash", () => {
  const firstDecision = decision("ALLOW");
  const sameInput = gateInput(firstDecision);
  const first = evaluateRightsAutomationGateV1(sameInput);
  const second = evaluateRightsAutomationGateV1(sameInput);
  const differentProof = decision(
    "ALLOW",
    null,
    "rights-decision-allow-second",
  );
  const third = evaluateRightsAutomationGateV1(gateInput(differentProof));

  assert.equal(first.reportHash, second.reportHash);
  assert.notEqual(firstDecision.decisionHash, differentProof.decisionHash);
  assert.notEqual(first.reportHash, third.reportHash);
});

test("deep-freezes gate evidence and keeps a v1 report unchanged when a v2 policy is published", () => {
  const report = evaluateRightsAutomationGateV1(gateInput(decision("ALLOW")));
  const snapshot = json(report);
  const evidence = report.ruleResults[0]!.evidence as {
    readonly requestedUse: {
      readonly useContext: { readonly transformations: readonly string[] };
    };
    readonly rightsDecision: {
      readonly useContext: { readonly transformations: readonly string[] };
    };
    readonly reasonCodes: readonly string[];
  };

  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(evidence), true);
  assert.equal(
    Object.isFrozen(evidence.requestedUse.useContext.transformations),
    true,
  );
  assert.equal(
    Object.isFrozen(evidence.rightsDecision.useContext.transformations),
    true,
  );
  assert.equal(Object.isFrozen(evidence.reasonCodes), true);
  assert.equal(Reflect.set(evidence.rightsDecision, "decision", "BLOCK"), false);

  const futurePolicy = publishPolicyVersionV1({
    schemaVersion: "policy-version.v1",
    policyId: rightsAutomationEligibilityPolicyV1.policyId,
    policyVersion: "2.0.0",
    status: "PUBLISHED",
    rules: [{
      ruleId: "rights.automation-eligibility",
      ruleVersion: "2.0.0",
      impact: "BLOCKING",
      config: { rightsDecisionSchemaVersion: "rights-decision.v1" },
    }],
  });

  assert.notEqual(
    futurePolicy.contentHash,
    rightsAutomationEligibilityPolicyV1.contentHash,
  );
  assert.deepEqual(report, snapshot);
});

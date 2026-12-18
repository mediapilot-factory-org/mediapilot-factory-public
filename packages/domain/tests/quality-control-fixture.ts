import {
  composeThumbnailVariantsV1,
  createEditorialQualityMeasurementV1,
  createEditorialSourceReadinessV1,
  createTechnicalGateObservationsV1,
  editorialQualityDimensionDefinitionsV1,
  evaluateEditorialQualityGateV1,
  evaluateRightsAutomationGateV1,
  evaluateTechnicalGatesV1,
  officialThumbnailSelectionPolicyV1,
  officialThumbnailTemplateV1,
  type ThumbnailTemplateV1,
  selectThumbnailV1,
  type CreateQualityControlReportV1Input,
  type EditorialQualityHardFailureCodeV1,
  type ProductionRunQualityControlBindingV1,
} from "../src/index.js";
import {
  thumbnailChannelProfileId,
  thumbnailRequest,
  thumbnailWorkspaceId,
} from "./thumbnail-fixture.js";

export const qcProductionRun = Object.freeze({
  productionRunId: "production-run-s10-007",
  workspaceId: thumbnailWorkspaceId,
  channelProfileId: thumbnailChannelProfileId,
  storyId: "story-runtime-001",
  formatType: "YOUTUBE_LONG" as const,
  strategyVersionId: "strategy-version-s10-007",
  templateVersionId: "template-version-s10-007",
});

function dimensionsFor(score: number) {
  let remaining = score;
  return editorialQualityDimensionDefinitionsV1.map((definition) => {
    const dimensionScore = Math.min(definition.weight, remaining);
    remaining -= dimensionScore;
    return { key: definition.key, score: dimensionScore, notes: [`${definition.key} was measured by Golden.`] };
  });
}

export function rightsGateReport(outcome: "PASS" | "FAIL" = "PASS") {
  const request = thumbnailRequest();
  return evaluateRightsAutomationGateV1({
    decision: outcome === "PASS" ? request.visual.rightsDecision : null,
    assetVersionId: request.visual.assetVersionId,
    workspaceId: request.workspaceId,
    channelProfileId: request.channelProfileId,
    usePurpose: "THUMBNAIL_COMPOSITION",
    useContext: request.visual.useContext,
    at: request.visual.evaluatedAt,
  });
}

export function editorialGateReport(outcome: "PASS" | "WARNING" | "FAIL" = "PASS") {
  const blocked = outcome === "FAIL";
  const sourceReadiness = createEditorialSourceReadinessV1({
    schemaVersion: "editorial-source-readiness.v1",
    subject: { storyId: qcProductionRun.storyId },
    authority: { evaluatorId: "mediapilot.golden-evaluator", evaluatorVersion: 1, preflightSchemaVersion: 1 },
    execution: blocked ? "BLOCK" : "GENERATE",
    reasonCode: blocked ? "INSUFFICIENT_VERIFIED_FACTS" : null,
    verifiedFactIds: blocked ? ["fact-001"] : ["fact-001", "fact-002"],
  });
  const score = outcome === "WARNING" ? 80 : 100;
  const measurement = blocked ? null : createEditorialQualityMeasurementV1({
    schemaVersion: "editorial-quality-measurement.v1",
    subject: { scriptVersionId: "script-version-s10-007" },
    authority: { evaluatorId: "mediapilot.golden-evaluator", evaluatorVersion: 1, policyId: "mediapilot-editorial-score-v1", policySchemaVersion: 1 },
    score,
    dimensions: dimensionsFor(score),
    hardFailures: [] as EditorialQualityHardFailureCodeV1[],
    reviewReasons: [],
  });
  return evaluateEditorialQualityGateV1({ sourceReadiness, measurement });
}

export function technicalGateReport(outcome: "PASS" | "WARNING" | "FAIL" = "PASS") {
  const observations = createTechnicalGateObservationsV1({
    schemaVersion: "technical-gate-observations.v1",
    workspaceId: qcProductionRun.workspaceId,
    audio: outcome === "FAIL"
      ? { evidenceStatus: "VALID", entirelySilent: true, decision: "PASS", assessmentHash: "a".repeat(64) }
      : { evidenceStatus: "VALID", entirelySilent: false, decision: "PASS", assessmentHash: "a".repeat(64) },
    video: { evidenceStatus: "VALID", verdict: "PASS", qualityReportHash: "b".repeat(64) },
    duration: { evidenceStatus: "VALID", durationMs: outcome === "WARNING" ? 600_001 : 555_000 },
    file: { evidenceStatus: "VALID", declaredSha256: "c".repeat(64), declaredBytes: 100, observedSha256: "c".repeat(64), observedBytes: 100 },
  });
  return evaluateTechnicalGatesV1(observations);
}

export function thumbnailSelection(template: ThumbnailTemplateV1 = officialThumbnailTemplateV1) {
  const request = { ...thumbnailRequest(), template };
  return selectThumbnailV1({
    schemaVersion: "thumbnail-selection-request.v1",
    workspaceId: request.workspaceId,
    channelProfileId: request.channelProfileId,
    candidates: composeThumbnailVariantsV1(request),
    selectedVariantId: "thumbnail-b",
    reasonCode: "HUMAN_VALIDATED",
    explanation: "Validated by the editor against the published thumbnail brief.",
    policy: officialThumbnailSelectionPolicyV1,
  });
}

export function qualityControlInput(overrides: Partial<Omit<CreateQualityControlReportV1Input, "schemaVersion">> = {}): CreateQualityControlReportV1Input {
  return {
    schemaVersion: "create-quality-control-report.v1",
    productionRun: qcProductionRun,
    rights: [rightsGateReport()],
    editorial: editorialGateReport(),
    technical: technicalGateReport(),
    thumbnailSelection: thumbnailSelection(),
    ...overrides,
  };
}

export function differentProductionRun(): ProductionRunQualityControlBindingV1 {
  return Object.freeze({ ...qcProductionRun, productionRunId: "production-run-s10-007-other" });
}

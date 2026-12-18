import type {
  EditorialQualityMeasurementV1,
  EditorialSourceReadinessV1,
  PolicyEvaluationReportV1,
} from "@mediapilot/domain";

export type QualityPolicyGate = "RIGHTS" | "EDITORIAL" | "TECHNICAL";
export type QualityPolicySourceType =
  | "ASSET_RIGHTS_LEDGER"
  | "RENDER_PLAN_NO_ASSET_EVIDENCE"
  | "GOLDEN_EDITORIAL_EVALUATION"
  | "FINAL_MEDIA_TECHNICAL_EVIDENCE";

export interface RecordQualityPolicyEvaluationEvidenceInput {
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly gate: QualityPolicyGate;
  readonly report: PolicyEvaluationReportV1;
  readonly sourceType: QualityPolicySourceType;
  readonly sourceEvidenceId: string;
  readonly sourceEvidenceHash: string;
}

export interface QualityPolicyEvaluationEvidenceWriter {
  record(input: RecordQualityPolicyEvaluationEvidenceInput): Promise<void>;
}

export interface RecordEditorialGoldenEvaluationInput {
  readonly workspaceId: string;
  readonly storyId: string;
  readonly scriptVersionId: string;
  readonly sourceReadiness: EditorialSourceReadinessV1;
  readonly measurement: EditorialQualityMeasurementV1;
}

export interface EditorialGoldenEvaluationEvidence {
  readonly sourceEvidenceId: string;
  readonly sourceEvidenceHash: string;
  readonly report: PolicyEvaluationReportV1;
}

/** Internal producer port. It accepts Golden source evidence, never a policy report. */
export interface EditorialGoldenEvaluationWriter {
  record(
    input: RecordEditorialGoldenEvaluationInput,
  ): Promise<EditorialGoldenEvaluationEvidence>;
}

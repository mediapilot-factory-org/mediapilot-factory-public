import {
  createQualityControlOverrideV1,
  evaluateQualityControlOverrideAuthorizationV1,
  evaluateQualityControlPlanningAuthorizationV1,
  type CreateQualityControlOverrideV1Input,
  type EvaluateQualityControlOverrideAuthorizationV1Input,
  type EvaluateQualityControlPlanningAuthorizationV1Input,
  type PolicyEvaluationReportV1,
  type QualityControlOverrideV1,
  type QualityControlPlanningAuthorizationV1,
} from "@mediapilot/domain";

/** Evaluates only the exact explicit permission; Workspace roles imply no override right. */
export class EvaluateQualityControlOverrideAuthorization {
  public execute(
    input: EvaluateQualityControlOverrideAuthorizationV1Input,
  ): PolicyEvaluationReportV1 {
    return evaluateQualityControlOverrideAuthorizationV1(input);
  }
}

/** Records a separate immutable exception decision without changing the QC report. */
export class CreateQualityControlOverride {
  public execute(
    input: CreateQualityControlOverrideV1Input,
  ): QualityControlOverrideV1 {
    return createQualityControlOverrideV1(input);
  }
}

/** Produces a contract for a future consumer; it does not schedule or publish. */
export class EvaluateQualityControlPlanningAuthorization {
  public execute(
    input: EvaluateQualityControlPlanningAuthorizationV1Input,
  ): QualityControlPlanningAuthorizationV1 {
    return evaluateQualityControlPlanningAuthorizationV1(input);
  }
}

export type CreateQualityControlOverrideInputV1 =
  CreateQualityControlOverrideV1Input;
export type EvaluateQualityControlOverrideAuthorizationInputV1 =
  EvaluateQualityControlOverrideAuthorizationV1Input;
export type EvaluateQualityControlPlanningAuthorizationInputV1 =
  EvaluateQualityControlPlanningAuthorizationV1Input;

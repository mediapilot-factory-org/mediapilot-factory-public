import {
  createQualityControlReportV1,
  type CreateQualityControlReportV1Input,
  type QualityControlReportV1,
} from "@mediapilot/domain";

/** Composes already-published S10 gate authorities without re-running their business rules. */
export class CreateQualityControlReport {
  public execute(input: CreateQualityControlReportV1Input): QualityControlReportV1 {
    return createQualityControlReportV1(input);
  }
}

export type CreateQualityControlReportInputV1 = CreateQualityControlReportV1Input;

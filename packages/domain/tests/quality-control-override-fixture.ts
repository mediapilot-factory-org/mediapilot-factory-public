import {
  createQualityControlOverrideV1,
  createQualityControlReportV1,
  evaluateQualityControlOverrideAuthorizationV1,
  officialThumbnailTemplateV1,
  type ThumbnailTemplateV1,
  type CreateQualityControlOverrideV1Input,
  type PolicyEvaluationReportV1,
  type ProductionRunQualityControlBindingV1,
  type QualityControlOverrideV1,
  type QualityControlReportV1,
} from "../src/index.js";
import {
  qcProductionRun,
  qualityControlInput,
  rightsGateReport,
  technicalGateReport,
  thumbnailSelection,
} from "./quality-control-fixture.js";

export const overrideOperatorId = "operator-s10-008";
export const overrideDecisionAt = "2026-08-14T12:00:00.000Z";
export const overrideJustification =
  "The technical master exception was reviewed against the retained QC findings and explicitly accepted for this one production run.";

export function failQualityControlReport(template: ThumbnailTemplateV1 = officialThumbnailTemplateV1): QualityControlReportV1 {
  return createQualityControlReportV1(
    qualityControlInput({ technical: technicalGateReport("FAIL"), thumbnailSelection: thumbnailSelection(template) }),
  );
}

export function otherFailQualityControlReport(): QualityControlReportV1 {
  return createQualityControlReportV1(
    qualityControlInput({ rights: [rightsGateReport("FAIL")] }),
  );
}

export function passQualityControlReport(): QualityControlReportV1 {
  return createQualityControlReportV1(qualityControlInput());
}

export function warningQualityControlReport(): QualityControlReportV1 {
  return createQualityControlReportV1(
    qualityControlInput({ technical: technicalGateReport("WARNING") }),
  );
}

export function overrideAuthorization(
  report: QualityControlReportV1 = failQualityControlReport(),
  options: Readonly<{
    readonly productionRun?: ProductionRunQualityControlBindingV1;
    readonly operatorId?: string;
    readonly evaluatedAt?: string;
    readonly explicitPermissions?: readonly string[];
  }> = {},
): PolicyEvaluationReportV1 {
  return evaluateQualityControlOverrideAuthorizationV1({
    schemaVersion: "evaluate-quality-control-override-authorization.v1",
    productionRun: options.productionRun ?? report.productionRun,
    qcReport: report,
    operatorId: options.operatorId ?? overrideOperatorId,
    evaluatedAt: options.evaluatedAt ?? overrideDecisionAt,
    explicitPermissions:
      options.explicitPermissions ?? ["QUALITY_CONTROL_OVERRIDE_CREATE"],
  });
}

export function controlledOverrideInput(
  options: Readonly<{
    readonly report?: QualityControlReportV1;
    readonly productionRun?: ProductionRunQualityControlBindingV1;
    readonly operatorId?: string;
    readonly authorizationEvidence?: PolicyEvaluationReportV1;
    readonly explicitPermissions?: readonly string[];
    readonly justification?: string;
    readonly decidedAt?: string;
  }> = {},
): CreateQualityControlOverrideV1Input {
  const report = options.report ?? failQualityControlReport();
  const productionRun = options.productionRun ?? report.productionRun;
  const operatorId = options.operatorId ?? overrideOperatorId;
  const decidedAt = options.decidedAt ?? overrideDecisionAt;
  const authorizationEvidence =
    options.authorizationEvidence ??
    overrideAuthorization(report, {
      productionRun,
      operatorId,
      evaluatedAt: decidedAt,
      ...(options.explicitPermissions === undefined
        ? {}
        : { explicitPermissions: options.explicitPermissions }),
    });
  return {
    schemaVersion: "create-quality-control-override.v1",
    productionRun,
    qcReport: report,
    operatorId,
    authorizationEvidence,
    justification: options.justification ?? overrideJustification,
    decidedAt,
  };
}

export function validControlledOverride(): QualityControlOverrideV1 {
  return createQualityControlOverrideV1(controlledOverrideInput());
}

export { qcProductionRun };

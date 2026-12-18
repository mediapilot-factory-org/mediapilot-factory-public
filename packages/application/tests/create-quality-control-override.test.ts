import assert from "node:assert/strict";
import test from "node:test";

import { DomainError } from "@mediapilot/domain";
import {
  controlledOverrideInput,
  failQualityControlReport,
  overrideDecisionAt,
  overrideOperatorId,
  passQualityControlReport,
} from "../../domain/tests/quality-control-override-fixture.js";
import {
  CreateQualityControlOverride,
  EvaluateQualityControlOverrideAuthorization,
  EvaluateQualityControlPlanningAuthorization,
} from "../src/index.js";

test("application records the explicit permission evidence and exposes only a planning contract", () => {
  const report = failQualityControlReport();
  const authorization = new EvaluateQualityControlOverrideAuthorization().execute({
    schemaVersion: "evaluate-quality-control-override-authorization.v1",
    productionRun: report.productionRun,
    qcReport: report,
    operatorId: overrideOperatorId,
    evaluatedAt: overrideDecisionAt,
    explicitPermissions: ["QUALITY_CONTROL_OVERRIDE_CREATE"],
  });
  const override = new CreateQualityControlOverride().execute(
    controlledOverrideInput({ report, authorizationEvidence: authorization }),
  );
  const planning = new EvaluateQualityControlPlanningAuthorization().execute({
    schemaVersion: "evaluate-quality-control-planning-authorization.v1",
    productionRun: report.productionRun,
    qcReport: report,
    override,
  });
  assert.equal(override.authorizationEvidence.reportHash, authorization.reportHash);
  assert.equal(planning.decision, "PLANIFIABLE");
  assert.equal(planning.basis, "VALID_CONTROLLED_OVERRIDE");
});

test("application refuses roles and missing permission instead of granting an implicit override", () => {
  const report = failQualityControlReport();
  const evaluator = new EvaluateQualityControlOverrideAuthorization();
  const creator = new CreateQualityControlOverride();
  for (const explicitPermissions of [[], ["OWNER"], ["OPERATOR"]]) {
    const authorization = evaluator.execute({
      schemaVersion: "evaluate-quality-control-override-authorization.v1",
      productionRun: report.productionRun,
      qcReport: report,
      operatorId: overrideOperatorId,
      evaluatedAt: overrideDecisionAt,
      explicitPermissions,
    });
    assert.equal(authorization.verdict, "FAIL");
    assert.throws(
      () => creator.execute(controlledOverrideInput({ report, authorizationEvidence: authorization })),
      (error: unknown) =>
        error instanceof DomainError &&
        error.code === "QUALITY_CONTROL_OVERRIDE_INVALID",
    );
  }
});

test("application keeps QC PASS planifiable without manufacturing an override", () => {
  const report = passQualityControlReport();
  const planning = new EvaluateQualityControlPlanningAuthorization().execute({
    schemaVersion: "evaluate-quality-control-planning-authorization.v1",
    productionRun: report.productionRun,
    qcReport: report,
    override: null,
  });
  assert.equal(planning.decision, "PLANIFIABLE");
  assert.equal(planning.basis, "QC_PASS");
  assert.equal(planning.overrideId, null);
});

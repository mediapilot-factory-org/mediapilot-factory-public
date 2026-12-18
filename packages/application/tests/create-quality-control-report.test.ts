import assert from "node:assert/strict";
import test from "node:test";

import {
  assertQualityControlReportMatchesProductionRunV1,
  DomainError,
} from "@mediapilot/domain";
import {
  differentProductionRun,
  qcProductionRun,
  qualityControlInput,
  rightsGateReport,
} from "../../domain/tests/quality-control-fixture.js";
import { CreateQualityControlReport } from "../src/index.js";

test("application composes published S10 authorities into the ProductionRun-bound QC report", () => {
  const report = new CreateQualityControlReport().execute(qualityControlInput());
  assert.equal(report.verdict, "PASS");
  assert.equal(report.productionRun.productionRunId, qcProductionRun.productionRunId);
  assert.deepEqual(assertQualityControlReportMatchesProductionRunV1(report, qcProductionRun), report);
});

test("application remains fail-closed and the resulting authority cannot be consumed for another ProductionRun", () => {
  const report = new CreateQualityControlReport().execute(qualityControlInput({ rights: [rightsGateReport("FAIL")] }));
  assert.equal(report.verdict, "FAIL");
  assert.equal(report.findings[0]!.causeCode, "RIGHTS_NOT_PROVEN_ALLOWED");
  assert.throws(
    () => assertQualityControlReportMatchesProductionRunV1(report, differentProductionRun()),
    (error: unknown) => error instanceof DomainError && error.code === "QUALITY_CONTROL_REPORT_INVALID",
  );
});

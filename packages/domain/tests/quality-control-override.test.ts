import assert from "node:assert/strict";
import test from "node:test";

import {
  createQualityControlOverrideV1,
  DomainError,
  evaluateQualityControlOverrideAuthorizationV1,
  evaluateQualityControlPlanningAuthorizationV1,
  officialQualityControlOverrideAuthorizationPolicyV1,
  rehydrateQualityControlOverrideV1,
} from "../src/index.js";
import { differentProductionRun } from "./quality-control-fixture.js";
import {
  controlledOverrideInput,
  failQualityControlReport,
  otherFailQualityControlReport,
  overrideAuthorization,
  overrideDecisionAt,
  overrideJustification,
  overrideOperatorId,
  passQualityControlReport,
  validControlledOverride,
  warningQualityControlReport,
} from "./quality-control-override-fixture.js";

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function assertOverrideInvalid(operation: () => unknown): void {
  assert.throws(
    operation,
    (error: unknown) =>
      error instanceof DomainError &&
      (error.code === "QUALITY_CONTROL_OVERRIDE_INVALID" ||
        error.code === "QUALITY_CONTROL_REPORT_INVALID"),
  );
}

test("creates one deterministic immutable override authority for an authentic QC FAIL", () => {
  const report = failQualityControlReport();
  const first = createQualityControlOverrideV1(controlledOverrideInput({ report }));
  const second = createQualityControlOverrideV1(
    json(controlledOverrideInput({ report })),
  );
  assert.deepEqual(first, second);
  assert.equal(first.decision, "AUTHORIZE_EXCEPTION");
  assert.equal(first.originalQcVerdict, "FAIL");
  assert.equal(first.qcReportId, report.reportId);
  assert.equal(first.qcReportHash, report.reportHash);
  assert.equal(first.operatorId, overrideOperatorId);
  assert.equal(first.justification, overrideJustification);
  assert.match(first.overrideHash, /^[0-9a-f]{64}$/u);
  assert.equal(first.overrideId, `quality-control-override.v1:${first.overrideHash}`);
  assert.equal(first.authorizationEvidence.verdict, "PASS");
  assert.equal(
    first.authorizationEvidence.policyContentHash,
    officialQualityControlOverrideAuthorizationPolicyV1.contentHash,
  );
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.productionRun), true);
  assert.equal(Object.isFrozen(first.authorizationEvidence), true);
  assert.equal(Object.isFrozen(first.audit), true);
  assert.deepEqual(rehydrateQualityControlOverrideV1(json(first), report), first);
});

test("permission is exact, explicit, fail-closed, and never implied by a Workspace role", () => {
  const report = failQualityControlReport();
  for (const explicitPermissions of [[], ["OWNER"], ["OPERATOR"]] as const) {
    const authorization = overrideAuthorization(report, { explicitPermissions });
    assert.equal(authorization.verdict, "FAIL");
    assert.equal(authorization.ruleResults[0]!.outcome, "FAIL");
    assert.equal(
      authorization.ruleResults[0]!.explanationCode,
      "QUALITY_CONTROL_OVERRIDE_PERMISSION_REQUIRED",
    );
    assertOverrideInvalid(() =>
      createQualityControlOverrideV1(
        controlledOverrideInput({ report, authorizationEvidence: authorization }),
      ),
    );
  }

  assertOverrideInvalid(() =>
    evaluateQualityControlOverrideAuthorizationV1({
      schemaVersion: "evaluate-quality-control-override-authorization.v1",
      productionRun: report.productionRun,
      qcReport: report,
      operatorId: overrideOperatorId,
      evaluatedAt: overrideDecisionAt,
      explicitPermissions: ["*"],
    }),
  );
});

test("refuses an absent, blank, non-canonical, controlled, or oversized justification", () => {
  const missing = json(controlledOverrideInput()) as unknown as Record<string, unknown>;
  delete missing.justification;
  assertOverrideInvalid(() => createQualityControlOverrideV1(missing as never));

  for (const justification of [
    "",
    "   ",
    " not-canonical",
    "not-canonical ",
    "line one\nline two",
    `bounded-${"x".repeat(2_041)}`,
  ]) {
    assertOverrideInvalid(() =>
      createQualityControlOverrideV1(
        controlledOverrideInput({ justification }),
      ),
    );
  }
});

test("binds permission evidence to the same operator, instant, ProductionRun, reportId, and reportHash", () => {
  const report = failQualityControlReport();
  const evidence = overrideAuthorization(report);

  assertOverrideInvalid(() =>
    createQualityControlOverrideV1(
      controlledOverrideInput({
        report,
        operatorId: "operator-other",
        authorizationEvidence: evidence,
      }),
    ),
  );
  assertOverrideInvalid(() =>
    createQualityControlOverrideV1(
      controlledOverrideInput({
        report,
        decidedAt: "2026-08-14T12:00:01.000Z",
        authorizationEvidence: evidence,
      }),
    ),
  );
  assertOverrideInvalid(() =>
    createQualityControlOverrideV1({
      ...controlledOverrideInput({ report }),
      productionRun: differentProductionRun(),
    }),
  );

  const otherReport = otherFailQualityControlReport();
  assertOverrideInvalid(() =>
    createQualityControlOverrideV1(
      controlledOverrideInput({
        report,
        authorizationEvidence: overrideAuthorization(otherReport),
      }),
    ),
  );

  const wrongHash = json(evidence) as unknown as {
    reportHash: string;
  };
  wrongHash.reportHash = "0".repeat(64);
  assertOverrideInvalid(() =>
    createQualityControlOverrideV1(
      controlledOverrideInput({
        report,
        authorizationEvidence: wrongHash as never,
      }),
    ),
  );
});

test("only an authentic QC FAIL is eligible; PASS, WARNING, and falsified QC are refused", () => {
  for (const report of [passQualityControlReport(), warningQualityControlReport()]) {
    assertOverrideInvalid(() =>
      createQualityControlOverrideV1(controlledOverrideInput({ report })),
    );
  }

  const report = json(failQualityControlReport()) as { reportHash: string };
  report.reportHash = "0".repeat(64);
  assertOverrideInvalid(() =>
    createQualityControlOverrideV1({
      ...controlledOverrideInput(),
      qcReport: report,
    }),
  );
});

test("rehydration refuses tampering of every operator, scope, evidence, and identity field", () => {
  const report = failQualityControlReport();
  const override = validControlledOverride();
  const mutations: Array<(candidate: any) => void> = [
    (candidate) => { candidate.justification = "A different justification."; },
    (candidate) => { candidate.operatorId = "operator-other"; },
    (candidate) => { candidate.authorizationEvidence.ruleResults[0].evidence.granted = false; },
    (candidate) => { candidate.authorizationEvidence.ruleResults[0].evidence.permission = "OWNER"; },
    (candidate) => { candidate.qcReportId = "quality-control-report.v1:forged"; },
    (candidate) => { candidate.qcReportHash = "0".repeat(64); },
    (candidate) => { candidate.productionRun.productionRunId = "production-run-other"; },
    (candidate) => { candidate.overrideId = "quality-control-override.v1:forged"; },
    (candidate) => { candidate.overrideHash = "0".repeat(64); },
  ];
  for (const mutate of mutations) {
    const candidate = json(override);
    mutate(candidate);
    assertOverrideInvalid(() =>
      rehydrateQualityControlOverrideV1(candidate, report),
    );
  }
});

test("override creation preserves the original QC history byte-for-byte as a separate authority", () => {
  const report = failQualityControlReport();
  const snapshot = JSON.stringify(report);
  const override = createQualityControlOverrideV1(controlledOverrideInput({ report }));
  assert.equal(JSON.stringify(report), snapshot);
  assert.equal(report.verdict, "FAIL");
  assert.ok(report.findings.length > 0);
  assert.equal(override.qcReportHash, report.reportHash);
  assert.equal(
    Object.hasOwn(
      override.authorizationEvidence.ruleResults[0]!.evidence as object,
      "qcReport",
    ),
    false,
  );
});

test("planning authorization allows only QC PASS or the same QC FAIL with a valid controlled override", () => {
  const pass = passQualityControlReport();
  const passDecision = evaluateQualityControlPlanningAuthorizationV1({
    schemaVersion: "evaluate-quality-control-planning-authorization.v1",
    productionRun: pass.productionRun,
    qcReport: pass,
    override: null,
  });
  assert.equal(passDecision.decision, "PLANIFIABLE");
  assert.equal(passDecision.basis, "QC_PASS");

  const warning = warningQualityControlReport();
  const warningDecision = evaluateQualityControlPlanningAuthorizationV1({
    schemaVersion: "evaluate-quality-control-planning-authorization.v1",
    productionRun: warning.productionRun,
    qcReport: warning,
    override: null,
  });
  assert.equal(warningDecision.decision, "NOT_PLANIFIABLE");
  assert.equal(warningDecision.basis, "QC_WARNING");

  const fail = failQualityControlReport();
  const refused = evaluateQualityControlPlanningAuthorizationV1({
    schemaVersion: "evaluate-quality-control-planning-authorization.v1",
    productionRun: fail.productionRun,
    qcReport: fail,
    override: null,
  });
  assert.equal(refused.decision, "NOT_PLANIFIABLE");
  assert.equal(refused.basis, "QC_FAIL_OVERRIDE_REQUIRED");

  const override = createQualityControlOverrideV1(controlledOverrideInput({ report: fail }));
  const accepted = evaluateQualityControlPlanningAuthorizationV1({
    schemaVersion: "evaluate-quality-control-planning-authorization.v1",
    productionRun: fail.productionRun,
    qcReport: fail,
    override,
  });
  assert.equal(accepted.decision, "PLANIFIABLE");
  assert.equal(accepted.basis, "VALID_CONTROLLED_OVERRIDE");
  assert.equal(accepted.overrideId, override.overrideId);
  assert.equal(accepted.overrideHash, override.overrideHash);
  assert.match(accepted.authorizationHash, /^[0-9a-f]{64}$/u);
  assert.equal(Object.isFrozen(accepted), true);

  assertOverrideInvalid(() =>
    evaluateQualityControlPlanningAuthorizationV1({
      schemaVersion: "evaluate-quality-control-planning-authorization.v1",
      productionRun: otherFailQualityControlReport().productionRun,
      qcReport: otherFailQualityControlReport(),
      override,
    }),
  );
});

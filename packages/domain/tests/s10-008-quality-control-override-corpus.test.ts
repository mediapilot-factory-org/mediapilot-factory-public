import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import {
  createQualityControlOverrideV1,
  DomainError,
  evaluateQualityControlPlanningAuthorizationV1,
  officialQualityControlOverrideAuthorizationPolicyV1,
  rehydrateQualityControlOverrideV1,
  thumbnailTemplateV1_0_0,
  type QualityControlOverrideV1,
  type QualityControlReportV1,
} from "../src/index.js";
import { differentProductionRun } from "./quality-control-fixture.js";
import {
  controlledOverrideInput,
  failQualityControlReport,
  overrideAuthorization,
  passQualityControlReport,
  warningQualityControlReport,
} from "./quality-control-override-fixture.js";

const root = resolve(import.meta.dirname, "../../../docs/evidence/s10-008");
const s10ReportPath = resolve(
  import.meta.dirname,
  "../../../docs/evidence/s10-007/qc-report-fail.v1.json",
);

interface CorpusV1 {
  readonly schemaVersion: "s10-008-controlled-override-corpus.v1";
  readonly permissionContract: Readonly<{
    readonly permission: "QUALITY_CONTROL_OVERRIDE_CREATE";
    readonly policyId: string;
    readonly policyVersion: string;
    readonly policyHash: string;
    readonly implicitRoleGrant: "FORBIDDEN";
    readonly wildcardGrant: "FORBIDDEN";
  }>;
  readonly scope: Readonly<{
    readonly productionRun: QualityControlReportV1["productionRun"];
    readonly qcReportId: string;
    readonly qcReportHash: string;
    readonly originalQcVerdict: "FAIL";
    readonly reusableAcrossRunsOrReports: false;
  }>;
  readonly validOverride: Readonly<{
    readonly file: string;
    readonly overrideId: string;
    readonly overrideHash: string;
    readonly operatorId: string;
    readonly authorizationReportHash: string;
    readonly justification: string;
    readonly decision: "AUTHORIZE_EXCEPTION";
  }>;
  readonly cases: readonly Readonly<{
    readonly id: string;
    readonly expected: "PASS" | "REFUSED";
    readonly actual: string;
  }>[];
  readonly planningContract: Readonly<{
    readonly qcPass: "PLANIFIABLE";
    readonly qcWarning: "NOT_PLANIFIABLE";
    readonly qcFailWithoutOverride: "NOT_PLANIFIABLE";
    readonly qcFailWithValidOverride: "PLANIFIABLE";
  }>;
  readonly audit: Readonly<{
    readonly qcReportFile: string;
    readonly originalFindingCodes: readonly string[];
    readonly originalPolicyHistory: readonly unknown[];
    readonly originalQcPreserved: true;
    readonly overrideRehydrated: true;
  }>;
}

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function errorCode(operation: () => unknown): string {
  try {
    operation();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  assert.fail("Expected operation to be refused.");
}

test("S10-008 corpus is exact, hashed, auditable, and deterministically replayable", async () => {
  const inventory = [
    "README.md",
    "SHA256SUMS",
    "controlled-override-corpus.v1.json",
    "override-audit-valid.v1.json",
    "override-refusal-without-justification.v1.json",
  ];
  assert.deepEqual((await readdir(root)).sort(), inventory);
  for (const line of (await readFile(resolve(root, "SHA256SUMS"), "utf8"))
    .trim()
    .split(/\r?\n/u)) {
    const [digest, name] = line.split("  ");
    assert.equal(
      createHash("sha256")
        .update(await readFile(resolve(root, name!.trim())))
        .digest("hex"),
      digest,
    );
  }

  const corpus = JSON.parse(
    await readFile(resolve(root, "controlled-override-corpus.v1.json"), "utf8"),
  ) as CorpusV1;
  assert.equal(corpus.schemaVersion, "s10-008-controlled-override-corpus.v1");
  assert.deepEqual(corpus.permissionContract, {
    permission: "QUALITY_CONTROL_OVERRIDE_CREATE",
    policyId: officialQualityControlOverrideAuthorizationPolicyV1.policyId,
    policyVersion: officialQualityControlOverrideAuthorizationPolicyV1.policyVersion,
    policyHash: officialQualityControlOverrideAuthorizationPolicyV1.contentHash,
    implicitRoleGrant: "FORBIDDEN",
    wildcardGrant: "FORBIDDEN",
  });

  const qcReference = JSON.parse(
    await readFile(s10ReportPath, "utf8"),
  ) as QualityControlReportV1;
  const expectedQc = failQualityControlReport(thumbnailTemplateV1_0_0);
  assert.deepEqual(qcReference, json(expectedQc));
  const qcSnapshot = JSON.stringify(qcReference);
  assert.deepEqual(corpus.scope, {
    productionRun: expectedQc.productionRun,
    qcReportId: expectedQc.reportId,
    qcReportHash: expectedQc.reportHash,
    originalQcVerdict: "FAIL",
    reusableAcrossRunsOrReports: false,
  });

  const storedOverride = JSON.parse(
    await readFile(resolve(root, corpus.validOverride.file), "utf8"),
  ) as QualityControlOverrideV1;
  const replayedOverride = rehydrateQualityControlOverrideV1(
    storedOverride,
    qcReference,
  );
  const generatedOverride = createQualityControlOverrideV1(
    controlledOverrideInput({ report: expectedQc }),
  );
  assert.deepEqual(replayedOverride, generatedOverride);
  assert.equal(replayedOverride.overrideId, corpus.validOverride.overrideId);
  assert.equal(replayedOverride.overrideHash, corpus.validOverride.overrideHash);
  assert.equal(
    replayedOverride.authorizationEvidence.reportHash,
    corpus.validOverride.authorizationReportHash,
  );
  assert.equal(JSON.stringify(qcReference), qcSnapshot);

  const missing = json(controlledOverrideInput({ report: expectedQc })) as unknown as Record<
    string,
    unknown
  >;
  delete missing.justification;
  const unauthorizedEvidence = overrideAuthorization(expectedQc, {
    explicitPermissions: [],
  });
  const pass = passQualityControlReport();
  const warning = warningQualityControlReport();
  const forgedQc = json(expectedQc) as { reportHash: string };
  forgedQc.reportHash = "0".repeat(64);
  const tampered = json(storedOverride) as { justification: string };
  tampered.justification = "A substituted justification.";
  const actualCases = new Map<string, string>([
    ["VALID_OVERRIDE", "PASS"],
    ["WITHOUT_JUSTIFICATION", errorCode(() => createQualityControlOverrideV1(missing as never))],
    [
      "UNAUTHORIZED_OPERATOR",
      errorCode(() =>
        createQualityControlOverrideV1(
          controlledOverrideInput({ report: expectedQc, authorizationEvidence: unauthorizedEvidence }),
        ),
      ),
    ],
    ["QC_PASS", errorCode(() => createQualityControlOverrideV1(controlledOverrideInput({ report: pass })))],
    ["QC_WARNING", errorCode(() => createQualityControlOverrideV1(controlledOverrideInput({ report: warning })))],
    [
      "DIFFERENT_PRODUCTION_RUN",
      errorCode(() =>
        createQualityControlOverrideV1({
          ...controlledOverrideInput({ report: expectedQc }),
          productionRun: differentProductionRun(),
        }),
      ),
    ],
    [
      "FORGED_QC_HASH",
      errorCode(() =>
        createQualityControlOverrideV1({
          ...controlledOverrideInput({ report: expectedQc }),
          qcReport: forgedQc,
        }),
      ),
    ],
    [
      "TAMPERED_OVERRIDE",
      errorCode(() => rehydrateQualityControlOverrideV1(tampered, expectedQc)),
    ],
  ]);
  assert.deepEqual(
    corpus.cases.map((entry) => [entry.id, entry.actual]),
    corpus.cases.map((entry) => [entry.id, actualCases.get(entry.id)]),
  );

  const planningPass = evaluateQualityControlPlanningAuthorizationV1({
    schemaVersion: "evaluate-quality-control-planning-authorization.v1",
    productionRun: pass.productionRun,
    qcReport: pass,
    override: null,
  });
  const planningWarning = evaluateQualityControlPlanningAuthorizationV1({
    schemaVersion: "evaluate-quality-control-planning-authorization.v1",
    productionRun: warning.productionRun,
    qcReport: warning,
    override: null,
  });
  const planningFailWithoutOverride = evaluateQualityControlPlanningAuthorizationV1({
    schemaVersion: "evaluate-quality-control-planning-authorization.v1",
    productionRun: expectedQc.productionRun,
    qcReport: expectedQc,
    override: null,
  });
  const planningFailWithValidOverride = evaluateQualityControlPlanningAuthorizationV1({
    schemaVersion: "evaluate-quality-control-planning-authorization.v1",
    productionRun: expectedQc.productionRun,
    qcReport: expectedQc,
    override: generatedOverride,
  });
  assert.deepEqual(corpus.planningContract, {
    qcPass: planningPass.decision,
    qcWarning: planningWarning.decision,
    qcFailWithoutOverride: planningFailWithoutOverride.decision,
    qcFailWithValidOverride: planningFailWithValidOverride.decision,
  });
  assert.deepEqual(corpus.audit.originalFindingCodes, expectedQc.findings.map((finding) => finding.causeCode));
  assert.equal(corpus.audit.originalQcPreserved, true);
  assert.equal(corpus.audit.overrideRehydrated, true);
});

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  createQualityControlOverrideV1,
  DomainError,
  evaluateQualityControlPlanningAuthorizationV1,
  officialQualityControlOverrideAuthorizationPolicyV1,
  rehydrateQualityControlOverrideV1,
  thumbnailTemplateV1_0_0,
} from "../packages/domain/src/index.js";
import { differentProductionRun } from "../packages/domain/tests/quality-control-fixture.js";
import {
  controlledOverrideInput,
  failQualityControlReport,
  overrideAuthorization,
  overrideDecisionAt,
  overrideJustification,
  overrideOperatorId,
  passQualityControlReport,
  warningQualityControlReport,
} from "../packages/domain/tests/quality-control-override-fixture.js";

const root = resolve(import.meta.dirname, "../docs/evidence/s10-008");

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function refusal(operation: () => unknown): Readonly<{ code: string; message: string }> {
  try {
    operation();
  } catch (error) {
    if (error instanceof DomainError) {
      return { code: error.code, message: error.message };
    }
    throw error;
  }
  throw new Error("Expected the controlled override operation to be refused.");
}

const qcFail = failQualityControlReport(thumbnailTemplateV1_0_0);
const qcSnapshot = JSON.stringify(qcFail);
const authorization = overrideAuthorization(qcFail);
const override = createQualityControlOverrideV1(
  controlledOverrideInput({ report: qcFail, authorizationEvidence: authorization }),
);
const rehydrated = rehydrateQualityControlOverrideV1(json(override), qcFail);
if (JSON.stringify(qcFail) !== qcSnapshot) {
  throw new Error("S10-008 generation mutated the authoritative QC report.");
}

const missingJustificationInput = json(
  controlledOverrideInput({ report: qcFail, authorizationEvidence: authorization }),
) as unknown as Record<string, unknown>;
delete missingJustificationInput.justification;
const missingJustification = refusal(() =>
  createQualityControlOverrideV1(missingJustificationInput as never),
);

const unauthorizedEvidence = overrideAuthorization(qcFail, {
  explicitPermissions: [],
});
const unauthorized = refusal(() =>
  createQualityControlOverrideV1(
    controlledOverrideInput({
      report: qcFail,
      authorizationEvidence: unauthorizedEvidence,
    }),
  ),
);

const pass = passQualityControlReport();
const passRefusal = refusal(() =>
  createQualityControlOverrideV1(controlledOverrideInput({ report: pass })),
);
const warning = warningQualityControlReport();
const warningRefusal = refusal(() =>
  createQualityControlOverrideV1(controlledOverrideInput({ report: warning })),
);
const differentRunRefusal = refusal(() =>
  createQualityControlOverrideV1({
    ...controlledOverrideInput({ report: qcFail }),
    productionRun: differentProductionRun(),
  }),
);
const forgedQc = json(qcFail) as { reportHash: string };
forgedQc.reportHash = "0".repeat(64);
const forgedQcRefusal = refusal(() =>
  createQualityControlOverrideV1({
    ...controlledOverrideInput({ report: qcFail }),
    qcReport: forgedQc,
  }),
);
const tamperedOverride = json(override) as { justification: string };
tamperedOverride.justification = "A substituted justification.";
const tamperingRefusal = refusal(() =>
  rehydrateQualityControlOverrideV1(tamperedOverride, qcFail),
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
  productionRun: qcFail.productionRun,
  qcReport: qcFail,
  override: null,
});
const planningFailWithOverride = evaluateQualityControlPlanningAuthorizationV1({
  schemaVersion: "evaluate-quality-control-planning-authorization.v1",
  productionRun: qcFail.productionRun,
  qcReport: qcFail,
  override,
});

const policyHistory = [
  ...qcFail.gates.rights.policyReports,
  ...qcFail.gates.editorial.policyReports,
  ...qcFail.gates.technical.policyReports,
  ...(qcFail.gates.thumbnail.selection === null
    ? []
    : [qcFail.gates.thumbnail.selection.policyReport]),
].map((report) => ({
  policyId: report.policyId,
  policyVersion: report.policyVersion,
  policyHash: report.policyContentHash,
  sourceReportHash: report.reportHash,
}));

const corpus = {
  schemaVersion: "s10-008-controlled-override-corpus.v1",
  permissionContract: {
    permission: "QUALITY_CONTROL_OVERRIDE_CREATE",
    policyId: officialQualityControlOverrideAuthorizationPolicyV1.policyId,
    policyVersion: officialQualityControlOverrideAuthorizationPolicyV1.policyVersion,
    policyHash: officialQualityControlOverrideAuthorizationPolicyV1.contentHash,
    implicitRoleGrant: "FORBIDDEN",
    wildcardGrant: "FORBIDDEN",
  },
  scope: {
    productionRun: qcFail.productionRun,
    qcReportId: qcFail.reportId,
    qcReportHash: qcFail.reportHash,
    originalQcVerdict: qcFail.verdict,
    reusableAcrossRunsOrReports: false,
  },
  validOverride: {
    file: "override-audit-valid.v1.json",
    overrideId: override.overrideId,
    overrideHash: override.overrideHash,
    operatorId: override.operatorId,
    authorizationReportHash: authorization.reportHash,
    justification: override.justification,
    decision: override.decision,
  },
  cases: [
    { id: "VALID_OVERRIDE", expected: "PASS", actual: "PASS" },
    { id: "WITHOUT_JUSTIFICATION", expected: "REFUSED", actual: missingJustification.code },
    { id: "UNAUTHORIZED_OPERATOR", expected: "REFUSED", actual: unauthorized.code },
    { id: "QC_PASS", expected: "REFUSED", actual: passRefusal.code },
    { id: "QC_WARNING", expected: "REFUSED", actual: warningRefusal.code },
    { id: "DIFFERENT_PRODUCTION_RUN", expected: "REFUSED", actual: differentRunRefusal.code },
    { id: "FORGED_QC_HASH", expected: "REFUSED", actual: forgedQcRefusal.code },
    { id: "TAMPERED_OVERRIDE", expected: "REFUSED", actual: tamperingRefusal.code },
  ],
  planningContract: {
    qcPass: planningPass.decision,
    qcWarning: planningWarning.decision,
    qcFailWithoutOverride: planningFailWithoutOverride.decision,
    qcFailWithValidOverride: planningFailWithOverride.decision,
  },
  audit: {
    qcReportFile: "docs/evidence/s10-007/qc-report-fail.v1.json",
    originalFindingCodes: qcFail.findings.map((finding) => finding.causeCode),
    originalPolicyHistory: policyHistory,
    originalQcPreserved: JSON.stringify(qcFail) === qcSnapshot,
    overrideRehydrated: rehydrated.overrideHash === override.overrideHash,
  },
};

const refusalEvidence = {
  schemaVersion: "quality-control-override-refusal.v1",
  caseId: "WITHOUT_JUSTIFICATION",
  productionRunId: qcFail.productionRun.productionRunId,
  qcReportId: qcFail.reportId,
  qcReportHash: qcFail.reportHash,
  operatorId: overrideOperatorId,
  authorizationReportHash: authorization.reportHash,
  evaluatedAt: overrideDecisionAt,
  justificationPresent: false,
  expected: "REFUSED",
  actual: missingJustification,
};

const readme = `# S10-008 controlled-override corpus

This bounded corpus proves that a QC override is a separate immutable decision,
never a QC mutation. The reference override is bound to one complete ProductionRun,
one QC report id and hash, one operator, one canonical justification, and a PASS
report from the published S10-001 authorization policy.

The only accepted permission is \`QUALITY_CONTROL_OVERRIDE_CREATE\`. Workspace
roles, wildcards, global grants, and
fallback authorization do not imply it. The authorization report captures the
exact operator, scope, QC identity, permission, and decision instant.

The QC report remains in
\`docs/evidence/s10-007/qc-report-fail.v1.json\`; S10-008 references its immutable
id/hash instead of duplicating or rewriting it. Rehydration requires that separate
authority and revalidates its complete S10-007 history.

Replay with:

\`\`\`bash
pnpm --filter @mediapilot/domain evidence:s10-008
\`\`\`

Regenerate the committed references only when intentionally updating S10-008:

\`\`\`bash
pnpm --filter @mediapilot/domain evidence:s10-008:generate
\`\`\`
`;

const files = new Map<string, string>([
  ["README.md", readme],
  ["controlled-override-corpus.v1.json", `${JSON.stringify(corpus, null, 2)}\n`],
  ["override-audit-valid.v1.json", `${JSON.stringify(override, null, 2)}\n`],
  [
    "override-refusal-without-justification.v1.json",
    `${JSON.stringify(refusalEvidence, null, 2)}\n`,
  ],
]);

await mkdir(root, { recursive: true });
for (const [name, content] of files) {
  await writeFile(resolve(root, name), content, "utf8");
}
const sums = [...files.entries()]
  .map(
    ([name, content]) =>
      `${createHash("sha256").update(content, "utf8").digest("hex")}  ${name}`,
  )
  .join("\n");
await writeFile(resolve(root, "SHA256SUMS"), `${sums}\n`, "utf8");

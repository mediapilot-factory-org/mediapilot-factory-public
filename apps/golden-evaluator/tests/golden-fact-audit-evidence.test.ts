import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  ScriptOutputV1,
} from "@mediapilot/domain";

import {
  auditScriptOutput,
  buildGoldenFactAuditEvidenceV1,
  goldenFactAuditEvidenceLimit,
  type GoldenFactIdentityScopeV1,
} from "../src/index.js";

function unknownUuid(index: number): string {
  return `00000000-0000-4000-8000-${index
    .toString(16)
    .padStart(12, "0")}`;
}

test("bounds runtime unauthorized fact evidence without narrations", () => {
  const itemCount =
    goldenFactAuditEvidenceLimit + 3;
  const output: ScriptOutputV1 = {
    titleCandidate: "Audit borné",
    hook: "Hook non conservé.",
    sections: Array.from(
      { length: itemCount },
      (_, index) => ({
        heading: `Section ${index}`,
        narration:
          `NARRATION_SENSITIVE_${index}`,
        factIds: [unknownUuid(index + 1)],
        visualIntent: "Visuel.",
      }),
    ),
    conclusion: "Conclusion non conservée.",
    metadata: {
      wordCount: 900,
      estimatedDurationSeconds: 420,
    },
    warnings: [],
  };
  const scope: GoldenFactIdentityScopeV1 =
    Object.freeze({
      caseId: "GC-001",
      identitySpace: "RUNTIME",
      allowedFactIds: Object.freeze([
        "1a0d65af-4b0b-86fa-bf0d-9efbdff307cd",
      ]),
      rejectedFactIds: Object.freeze([]),
      logicalToRuntimeFactIds:
        Object.freeze([]),
    });
  const audit = auditScriptOutput({
    output,
    allowedFactIds: scope.allowedFactIds,
    rejectedFactIds:
      scope.rejectedFactIds,
  });
  const evidence =
    buildGoldenFactAuditEvidenceV1(
      scope,
      audit,
    );

  assert.equal(
    evidence.factIdentitySpace,
    "RUNTIME",
  );
  assert.equal(
    evidence.unauthorizedFactIds.length,
    goldenFactAuditEvidenceLimit,
  );
  assert.equal(
    evidence.affectedSectionIndexes.length,
    goldenFactAuditEvidenceLimit,
  );
  assert.equal(
    evidence.unauthorizedFactIdsTruncated,
    true,
  );
  assert.equal(
    evidence.affectedSectionIndexesTruncated,
    true,
  );
  assert.doesNotMatch(
    JSON.stringify(evidence),
    /NARRATION_SENSITIVE/u,
  );
});

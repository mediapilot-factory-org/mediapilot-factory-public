import assert from "node:assert/strict";
import test from "node:test";

import {
  assertQualityControlReportMatchesProductionRunV1,
  createQualityControlReportV1,
  DomainError,
  editorialQualityGatePolicyV1,
  publishPolicyVersionV1,
  rehydrateQualityControlReportV1,
} from "../src/index.js";
import {
  differentProductionRun,
  editorialGateReport,
  qcProductionRun,
  qualityControlInput,
  rightsGateReport,
  technicalGateReport,
  thumbnailSelection,
} from "./quality-control-fixture.js";

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function assertQcInvalid(operation: () => unknown): void {
  assert.throws(operation, (error: unknown) => error instanceof DomainError && error.code === "QUALITY_CONTROL_REPORT_INVALID");
}

test("creates one deterministic immutable PASS authority from all required S10 gate proofs", () => {
  const first = createQualityControlReportV1(qualityControlInput());
  const second = createQualityControlReportV1(json(qualityControlInput()));
  assert.deepEqual(first, second);
  assert.equal(first.verdict, "PASS");
  assert.deepEqual(first.findings, []);
  assert.match(first.reportHash, /^[0-9a-f]{64}$/u);
  assert.equal(first.reportId, `quality-control-report.v1:${first.reportHash}`);
  assert.equal(first.productionRun.productionRunId, qcProductionRun.productionRunId);
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.gates), true);
  assert.equal(Object.isFrozen(first.gates.rights.policyReports[0]), true);
  assert.deepEqual(rehydrateQualityControlReportV1(json(first)), first);
});

test("aggregates blocking rights, editorial, technical, and thumbnail failures with exact structured causes", () => {
  const cases = [
    {
      input: qualityControlInput({ rights: [rightsGateReport("FAIL")] }),
      gate: "RIGHTS",
      ruleId: "rights.automation-eligibility",
      causeCode: "RIGHTS_NOT_PROVEN_ALLOWED",
    },
    {
      input: qualityControlInput({ editorial: editorialGateReport("FAIL") }),
      gate: "EDITORIAL",
      ruleId: "editorial.minimum-quality",
      causeCode: "EDITORIAL_INSUFFICIENT_VERIFIED_SOURCES",
    },
    {
      input: qualityControlInput({ technical: technicalGateReport("FAIL") }),
      gate: "TECHNICAL",
      ruleId: "technical.audio-evidence",
      causeCode: "TECHNICAL_AUDIO_SILENT",
    },
    {
      input: qualityControlInput({ thumbnailSelection: null }),
      gate: "THUMBNAIL",
      ruleId: "qc.required-thumbnail-result",
      causeCode: "QC_REQUIRED_THUMBNAIL_RESULT_MISSING",
    },
  ] as const;
  for (const entry of cases) {
    const report = createQualityControlReportV1(entry.input);
    assert.equal(report.verdict, "FAIL");
    const finding = report.findings.find((candidate) => candidate.gate === entry.gate && candidate.causeCode === entry.causeCode);
    assert.ok(finding);
    assert.equal(finding.ruleId, entry.ruleId);
    assert.equal(finding.result, "FAIL");
    assert.equal(finding.impact, "BLOCKING");
    assert.notEqual(finding.cause, "");
    assert.notEqual(finding.correctiveAction, "");
    if (entry.gate !== "THUMBNAIL") {
      assert.notEqual(finding.policyId, null);
      assert.notEqual(finding.policyVersion, null);
      assert.match(finding.policyHash!, /^[0-9a-f]{64}$/u);
      assert.match(finding.sourceReportHash!, /^[0-9a-f]{64}$/u);
    }
  }
});

test("preserves authoritative WARNING results and never lets a warning mask a fail", () => {
  const editorialWarning = createQualityControlReportV1(qualityControlInput({ editorial: editorialGateReport("WARNING") }));
  assert.equal(editorialWarning.verdict, "WARNING");
  assert.deepEqual(editorialWarning.findings.map((finding) => [finding.gate, finding.impact, finding.causeCode]), [["EDITORIAL", "WARNING", "EDITORIAL_REVIEW_SCORE_RANGE"]]);

  const technicalWarning = createQualityControlReportV1(qualityControlInput({ technical: technicalGateReport("WARNING") }));
  assert.equal(technicalWarning.verdict, "WARNING");
  assert.deepEqual(technicalWarning.findings.map((finding) => [finding.gate, finding.impact, finding.causeCode]), [["TECHNICAL", "WARNING", "TECHNICAL_DURATION_REVIEW_REQUIRED"]]);

  const failAndWarning = createQualityControlReportV1(qualityControlInput({ rights: [rightsGateReport("FAIL")], editorial: editorialGateReport("WARNING") }));
  assert.equal(failAndWarning.verdict, "FAIL");
  assert.deepEqual(failAndWarning.findings.map((finding) => finding.impact), ["BLOCKING", "WARNING"]);
});

test("fails closed for every missing required result and for invalid or duplicate upstream proof", () => {
  const missing = [
    qualityControlInput({ rights: null }),
    qualityControlInput({ rights: [] }),
    qualityControlInput({ editorial: null }),
    qualityControlInput({ technical: null }),
    qualityControlInput({ thumbnailSelection: null }),
  ];
  for (const input of missing) {
    const report = createQualityControlReportV1(input);
    assert.equal(report.verdict, "FAIL");
    assert.ok(report.findings.some((finding) => finding.causeCode.endsWith("_RESULT_MISSING")));
  }

  const tamperedSelection = json(thumbnailSelection()) as { selectionHash: string };
  tamperedSelection.selectionHash = "0".repeat(64);
  const invalidThumbnail = createQualityControlReportV1(qualityControlInput({ thumbnailSelection: tamperedSelection }));
  assert.equal(invalidThumbnail.verdict, "FAIL");
  assert.equal(invalidThumbnail.gates.thumbnail.evidenceStatus, "INVALID");
  assert.equal(invalidThumbnail.findings.at(-1)?.causeCode, "QC_THUMBNAIL_RESULT_INVALID");

  const rights = rightsGateReport();
  const duplicateRights = createQualityControlReportV1(qualityControlInput({ rights: [rights, rights] }));
  assert.equal(duplicateRights.verdict, "FAIL");
  assert.equal(duplicateRights.gates.rights.evidenceStatus, "INVALID");
});

test("binds the report to the complete immutable ProductionRun scope and rejects cross-run replay", () => {
  const report = createQualityControlReportV1(qualityControlInput());
  assert.deepEqual(assertQualityControlReportMatchesProductionRunV1(report, qcProductionRun), report);
  assert.deepEqual(report.productionRun, qcProductionRun);
  assertQcInvalid(() => assertQualityControlReportMatchesProductionRunV1(report, differentProductionRun()));

  const mismatchedScope = { ...qcProductionRun, workspaceId: "workspace-other" };
  const scoped = createQualityControlReportV1(qualityControlInput({ productionRun: mismatchedScope }));
  assert.equal(scoped.verdict, "FAIL");
  assert.equal(scoped.gates.rights.evidenceStatus, "INVALID");
  assert.equal(scoped.gates.technical.evidenceStatus, "INVALID");
  assert.equal(scoped.gates.thumbnail.evidenceStatus, "INVALID");
});

test("retains historical policy versions and hashes instead of replacing them with a later publication", () => {
  const report = createQualityControlReportV1(qualityControlInput());
  const editorial = report.gates.editorial.policyReports[0]!;
  const snapshot = json(report);
  const future = publishPolicyVersionV1({
    schemaVersion: "policy-version.v1",
    policyId: editorialQualityGatePolicyV1.policyId,
    policyVersion: "2.0.0",
    status: "PUBLISHED",
    rules: editorialQualityGatePolicyV1.rules.map((rule) => ({ ...rule, ruleVersion: "2.0.0" })),
  });
  assert.notEqual(future.contentHash, editorial.policyContentHash);
  const replay = rehydrateQualityControlReportV1(json(report));
  assert.deepEqual(json(replay), snapshot);
  assert.equal(replay.gates.editorial.policyReports[0]!.policyVersion, editorial.policyVersion);
  assert.equal(replay.gates.editorial.policyReports[0]!.policyContentHash, editorial.policyContentHash);
});

test("rejects tampered persisted reports even when derived fields or the outer hash are targeted", () => {
  const report = createQualityControlReportV1(qualityControlInput());
  const verdict = json(report) as { verdict: string };
  verdict.verdict = "FAIL";
  assertQcInvalid(() => rehydrateQualityControlReportV1(verdict));

  const policy = json(report) as unknown as { gates: { editorial: { policyReports: Array<{ reportHash: string }> } } };
  policy.gates.editorial.policyReports[0]!.reportHash = "0".repeat(64);
  assertQcInvalid(() => rehydrateQualityControlReportV1(policy));

  const identity = json(report) as { reportId: string; reportHash: string };
  identity.reportId = `quality-control-report.v1:${"f".repeat(64)}`;
  identity.reportHash = "f".repeat(64);
  assertQcInvalid(() => rehydrateQualityControlReportV1(identity));
});

test("rejects accessor, symbol, sparse, cyclic, and foreign report inputs without invoking getters", () => {
  const report = json(createQualityControlReportV1(qualityControlInput())) as unknown as Record<string, unknown>;
  let reads = 0;
  Object.defineProperty(report, "reportHash", { enumerable: true, get() { reads += 1; return "0".repeat(64); } });
  assertQcInvalid(() => rehydrateQualityControlReportV1(report));
  assert.equal(reads, 0);

  const symbol = json(createQualityControlReportV1(qualityControlInput()));
  Object.defineProperty(symbol, Symbol("x"), { enumerable: true, value: true });
  assertQcInvalid(() => rehydrateQualityControlReportV1(symbol));

  const sparse = json(qualityControlInput()) as unknown as { rights: unknown[] };
  sparse.rights = new Array(1);
  assertQcInvalid(() => createQualityControlReportV1(sparse as never));

  const cyclic = json(qualityControlInput()) as unknown as Record<string, unknown>;
  cyclic.cycle = cyclic;
  assertQcInvalid(() => createQualityControlReportV1(cyclic as never));

  const foreign = Object.assign(Object.create({ inherited: true }), json(qualityControlInput()));
  assertQcInvalid(() => createQualityControlReportV1(foreign));
});

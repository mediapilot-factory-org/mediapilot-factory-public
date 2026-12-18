import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import {
  assertQualityControlReportMatchesProductionRunV1,
  DomainError,
  rehydrateQualityControlReportV1,
  type QualityControlReportV1,
} from "../src/index.js";
import { differentProductionRun, qcProductionRun } from "./quality-control-fixture.js";
import { qualityControlCorpusCasesV1 } from "./s10-007-quality-control-corpus-fixture.js";

const root = resolve(import.meta.dirname, "../../../docs/evidence/s10-007");

interface CorpusManifestV1 {
  readonly schemaVersion: "s10-007-quality-control-corpus.v1";
  readonly productionRun: typeof qcProductionRun;
  readonly aggregation: Readonly<{ readonly ruleVersion: "1.0.0"; readonly precedence: readonly ["FAIL", "WARNING", "PASS"]; readonly missingOrInvalidRequiredGate: "FAIL" }>;
  readonly cases: readonly Readonly<{ readonly id: string; readonly expectedVerdict: "PASS" | "WARNING" | "FAIL"; readonly expectedFindingCodes: readonly string[]; readonly reportId: string; readonly reportHash: string; readonly reportFile: string | null }>[];
  readonly productionRunBinding: Readonly<{ readonly sourceProductionRunId: string; readonly differentProductionRunId: string; readonly expected: "REJECT" }>;
  readonly retainedPolicies: Readonly<Record<string, Readonly<{ readonly policyId: string; readonly policyVersion: string; readonly policyHash: string; readonly sourceReportHash: string }>>>;
}

test("S10-007 corpus is hashed, exactly inventoried, and replays PASS, FAIL, WARNING, binding, and policy history", async () => {
  const inventory = ["README.md", "SHA256SUMS", "qc-report-fail.v1.json", "qc-report-pass.v1.json", "qc-report-warning.v1.json", "quality-control-corpus.v1.json"];
  assert.deepEqual((await readdir(root)).sort(), inventory);
  for (const line of (await readFile(resolve(root, "SHA256SUMS"), "utf8")).trim().split(/\r?\n/u)) {
    const [digest, name] = line.split("  ");
    assert.equal(createHash("sha256").update(await readFile(resolve(root, name!.trim()))).digest("hex"), digest);
  }

  const manifest = JSON.parse(await readFile(resolve(root, "quality-control-corpus.v1.json"), "utf8")) as CorpusManifestV1;
  assert.equal(manifest.schemaVersion, "s10-007-quality-control-corpus.v1");
  assert.deepEqual(manifest.productionRun, qcProductionRun);
  assert.deepEqual(manifest.aggregation, { ruleVersion: "1.0.0", precedence: ["FAIL", "WARNING", "PASS"], missingOrInvalidRequiredGate: "FAIL" });

  const cases = qualityControlCorpusCasesV1();
  assert.deepEqual(manifest.cases.map((entry) => entry.id), cases.map((entry) => entry.id));
  for (const entry of cases) {
    const recorded = manifest.cases.find((candidate) => candidate.id === entry.id)!;
    assert.equal(entry.report.verdict, recorded.expectedVerdict, entry.id);
    assert.deepEqual(entry.report.findings.map((finding) => finding.causeCode), recorded.expectedFindingCodes, entry.id);
    assert.equal(entry.report.reportId, recorded.reportId, entry.id);
    assert.equal(entry.report.reportHash, recorded.reportHash, entry.id);
    if (entry.reportFile !== null) {
      const reference = JSON.parse(await readFile(resolve(root, entry.reportFile), "utf8")) as QualityControlReportV1;
      assert.deepEqual(JSON.parse(JSON.stringify(rehydrateQualityControlReportV1(reference))), JSON.parse(JSON.stringify(entry.report)), entry.id);
    }
  }

  const pass = cases.find((entry) => entry.id === "PASS")!.report;
  assert.deepEqual(assertQualityControlReportMatchesProductionRunV1(pass, qcProductionRun), pass);
  assert.throws(() => assertQualityControlReportMatchesProductionRunV1(pass, differentProductionRun()), (error: unknown) => error instanceof DomainError && error.code === "QUALITY_CONTROL_REPORT_INVALID");
  assert.equal(manifest.productionRunBinding.sourceProductionRunId, qcProductionRun.productionRunId);
  assert.equal(manifest.productionRunBinding.differentProductionRunId, differentProductionRun().productionRunId);
  assert.equal(manifest.productionRunBinding.expected, "REJECT");

  const retained = {
    rights: pass.gates.rights.policyReports[0]!,
    editorial: pass.gates.editorial.policyReports[0]!,
    technical: pass.gates.technical.policyReports[0]!,
    thumbnail: pass.gates.thumbnail.selection!.policyReport,
  };
  for (const [gate, authority] of Object.entries(retained)) {
    assert.deepEqual(manifest.retainedPolicies[gate], { policyId: authority.policyId, policyVersion: authority.policyVersion, policyHash: authority.policyContentHash, sourceReportHash: authority.reportHash });
  }
});

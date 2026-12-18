import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { qcProductionRun } from "../packages/domain/tests/quality-control-fixture.js";
import { qualityControlCorpusCasesV1 } from "../packages/domain/tests/s10-007-quality-control-corpus-fixture.js";

const root = resolve(import.meta.dirname, "../docs/evidence/s10-007");
const cases = qualityControlCorpusCasesV1();
const pass = cases.find((entry) => entry.id === "PASS")!;

const readme = `# S10-007 quality-control report corpus

This bounded corpus replays the authoritative S10 aggregation of rights,
editorial, technical, and thumbnail-selection results for one exact immutable
ProductionRun scope. The reports retain the complete upstream policy reports or
thumbnail proof, including policy versions, policy hashes, rule versions,
explanations, corrective actions, and source report hashes.

The global rule is fail-closed and deterministic: any missing or invalid required
gate, or any gate verdict FAIL, produces FAIL; otherwise any WARNING produces
WARNING; otherwise the result is PASS. A WARNING can therefore never mask a FAIL.

Replay with:

\`\`\`bash
pnpm --filter @mediapilot/domain evidence:s10-007
\`\`\`

Regenerate the committed references only when intentionally updating the S10-007
contract:

\`\`\`bash
pnpm --filter @mediapilot/domain evidence:s10-007:generate
\`\`\`
`;

const retainedPolicies = Object.fromEntries([
  ["rights", pass.report.gates.rights.policyReports[0]],
  ["editorial", pass.report.gates.editorial.policyReports[0]],
  ["technical", pass.report.gates.technical.policyReports[0]],
  ["thumbnail", pass.report.gates.thumbnail.selection?.policyReport],
].map(([gate, report]) => [gate, {
  policyId: report!.policyId,
  policyVersion: report!.policyVersion,
  policyHash: report!.policyContentHash,
  sourceReportHash: report!.reportHash,
}]));

const manifest = {
  schemaVersion: "s10-007-quality-control-corpus.v1",
  productionRun: qcProductionRun,
  aggregation: {
    ruleVersion: "1.0.0",
    precedence: ["FAIL", "WARNING", "PASS"],
    missingOrInvalidRequiredGate: "FAIL",
  },
  cases: cases.map((entry) => ({
    id: entry.id,
    expectedVerdict: entry.report.verdict,
    expectedFindingCodes: entry.report.findings.map((finding) => finding.causeCode),
    reportId: entry.report.reportId,
    reportHash: entry.report.reportHash,
    reportFile: entry.reportFile,
  })),
  productionRunBinding: {
    sourceProductionRunId: qcProductionRun.productionRunId,
    differentProductionRunId: "production-run-s10-007-other",
    expected: "REJECT",
  },
  retainedPolicies,
};

const referenceReports = Object.fromEntries(cases.filter((entry) => entry.reportFile !== null).map((entry) => [entry.reportFile!, entry.report]));
const files = new Map<string, string>([
  ["README.md", readme],
  ["quality-control-corpus.v1.json", `${JSON.stringify(manifest, null, 2)}\n`],
  ...Object.entries(referenceReports).map(([name, report]) => [name, `${JSON.stringify(report, null, 2)}\n`] as const),
]);

await mkdir(root, { recursive: true });
for (const [name, content] of files) await writeFile(resolve(root, name), content, "utf8");
const sums = [...files.entries()].map(([name, content]) => `${createHash("sha256").update(content, "utf8").digest("hex")}  ${name}`).join("\n");
await writeFile(resolve(root, "SHA256SUMS"), `${sums}\n`, "utf8");

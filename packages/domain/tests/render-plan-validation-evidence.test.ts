import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DomainError,
  rehydrateRenderPlanFreezeV1,
  rehydrateRenderPlanValidationReportV1,
  validateRenderPlanFreezeV1,
} from "../src/index.js";

const evidenceDirectory = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../docs/evidence/s8-007",
);

type ManifestScenario = Readonly<{
  scenarioId: string;
  freezeFile: string;
  reportFile: string;
  expectedVerdict: "PASS" | "FAIL";
  freezeIdentity: string;
  freezeContentHash: string;
  validationReportContentHash: string;
  expectedWarnings: number;
  expectedErrors: number;
  expectedFindingCodes: readonly string[];
}>;

type Manifest = Readonly<{
  schemaVersion: string;
  scenarios: readonly ManifestScenario[];
}>;

function sha256(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

test("S8-007 official evidence files rehydrate, validate, and match their SHA256 manifest", async () => {
  const expectedFiles = [
    "01-multi-slot-pass.freeze.json",
    "01-multi-slot-pass.report.json",
    "02-template-only-pass.freeze.json",
    "02-template-only-pass.report.json",
    "03-invalid-fail.freeze.json",
    "03-invalid-fail.report.json",
    "README.md",
    "manifest.json",
  ];
  const actualFiles = (await readdir(evidenceDirectory))
    .filter((name) => name !== "SHA256SUMS")
    .sort();
  assert.deepEqual(actualFiles, expectedFiles);

  const sums = await readFile(join(evidenceDirectory, "SHA256SUMS"), "utf8");
  const checksums = new Map(
    sums
      .trim()
      .split("\n")
      .map((line) => {
        const match = /^(?<hash>[a-f0-9]{64})  (?<file>[^\\/]+)$/u.exec(line);
        assert.ok(match?.groups?.hash !== undefined && match.groups.file !== undefined);
        return [match.groups.file, match.groups.hash] as const;
      }),
  );
  assert.deepEqual([...checksums.keys()].sort(), expectedFiles);
  for (const file of expectedFiles) {
    assert.equal(
      checksums.get(file),
      sha256(await readFile(join(evidenceDirectory, file))),
      `SHA256SUMS must protect ${file}`,
    );
  }

  const manifest = JSON.parse(
    await readFile(join(evidenceDirectory, "manifest.json"), "utf8"),
  ) as Manifest;
  assert.equal(manifest.schemaVersion, "s8-007-render-plan-validation-evidence.v1");
  assert.deepEqual(
    manifest.scenarios.map((scenario) => scenario.scenarioId),
    ["01-multi-slot-pass", "02-template-only-pass", "03-invalid-fail"],
  );

  for (const scenario of manifest.scenarios) {
    const rawFreeze = JSON.parse(
      await readFile(join(evidenceDirectory, scenario.freezeFile), "utf8"),
    );
    const rawReport = JSON.parse(
      await readFile(join(evidenceDirectory, scenario.reportFile), "utf8"),
    );
    const published = rehydrateRenderPlanValidationReportV1(rawReport);

    if (scenario.expectedVerdict === "PASS") {
      const freeze = rehydrateRenderPlanFreezeV1(rawFreeze);
      const actual = validateRenderPlanFreezeV1({
        freeze,
        persistedUsageLedgerEntries: freeze.expectedUsageLedgerEntries,
      });
      assert.deepEqual(actual, published);
    } else {
      assert.throws(
        () => rehydrateRenderPlanFreezeV1(rawFreeze),
        (error: unknown) => error instanceof DomainError,
      );
      const actual = validateRenderPlanFreezeV1({
        freeze: rawFreeze,
        persistedUsageLedgerEntries: [],
      });
      assert.deepEqual(actual, published);
    }

    assert.equal(published.verdict, scenario.expectedVerdict);
    assert.equal(published.freezeIdentity, scenario.freezeIdentity);
    assert.equal(published.freezeContentHash, scenario.freezeContentHash);
    assert.equal(published.contentHash, scenario.validationReportContentHash);
    assert.equal(published.summary.warnings, scenario.expectedWarnings);
    assert.equal(published.summary.errors, scenario.expectedErrors);
    assert.deepEqual(
      published.findings.map((finding) => finding.code),
      scenario.expectedFindingCodes,
    );
  }
});

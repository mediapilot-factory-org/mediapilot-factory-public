import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { resolve } from "node:path";

import { evaluateTechnicalGatesV1, rehydrateTechnicalGateObservationsV1 } from "../src/index.js";

const root = resolve(import.meta.dirname, "../../../docs/evidence/s10-004");
type CorpusCase = Readonly<{ readonly id: string; readonly expectedVerdict: "PASS" | "WARNING" | "FAIL"; readonly expectedFailCodes: readonly string[]; readonly observations: unknown }>;

test("S10-004 corpus is exact, hashed, strictly rehydratable, and deterministically replayable", async () => {
  assert.deepEqual((await readdir(root)).sort(), ["README.md", "SHA256SUMS", "technical-gates-corpus.v1.json"]);
  const sums = await readFile(resolve(root, "SHA256SUMS"), "utf8");
  for (const line of sums.trim().split("\n")) { const [digest, name] = line.split("  "); assert.equal(createHash("sha256").update(await readFile(resolve(root, name!))).digest("hex"), digest); }
  const corpus = JSON.parse(await readFile(resolve(root, "technical-gates-corpus.v1.json"), "utf8")) as { schemaVersion: string; cases: readonly CorpusCase[] };
  assert.equal(corpus.schemaVersion, "s10-004-technical-gates-corpus.v1"); assert.deepEqual(corpus.cases.map((entry) => entry.id), ["PASS", "SILENT_AUDIO", "CORRUPT_FILE", "MISSING_PROOF", "DURATION_REVIEW", "MULTIPLE_VIOLATIONS"]);
  for (const entry of corpus.cases) {
    const observations = rehydrateTechnicalGateObservationsV1(entry.observations); const report = evaluateTechnicalGatesV1(observations);
    assert.equal(report.verdict, entry.expectedVerdict, entry.id);
    assert.deepEqual(report.ruleResults.filter((result) => result.outcome === "FAIL").map((result) => result.explanationCode), entry.expectedFailCodes, entry.id);
  }
});

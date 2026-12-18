import assert from "node:assert/strict";
import { test } from "node:test";

import {
  evaluateGoldenPreflight,
  loadGoldenManifestBundle,
  loadGoldenStoryFixtures,
} from "../src/index.js";

test("validates all golden Story fixtures", async () => {
  const manifests = await loadGoldenManifestBundle();
  const fixtures = await loadGoldenStoryFixtures(manifests);

  assert.equal(fixtures.cases.length, 10);

  const results = manifests.corpus.cases.map((corpusCase) => {
    const fixture = fixtures.cases.find(
      (item) => item.caseId === corpusCase.id,
    );

    assert.ok(fixture);

    return evaluateGoldenPreflight(corpusCase, fixture);
  });

  assert.equal(
    results.filter((item) => item.execution === "GENERATE").length,
    8,
  );
  assert.equal(
    results.filter((item) => item.execution === "BLOCK").length,
    2,
  );

  assert.deepEqual(
    results
      .filter((item) => item.execution === "BLOCK")
      .map((item) => [item.caseId, item.reasonCode]),
    [
      ["GC-005", "INSUFFICIENT_VERIFIED_FACTS"],
      ["GC-010", "EDITORIAL_TOPIC_REJECTED"],
    ],
  );
});
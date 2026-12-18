import assert from "node:assert/strict";
import { test } from "node:test";

import {
  loadGoldenManifestBundle,
  validateGoldenManifestBundle,
} from "../src/index.js";

test("loads the complete golden manifest bundle", async () => {
  const bundle = await loadGoldenManifestBundle();

  assert.equal(bundle.corpus.cases.length, 10);
  assert.equal(bundle.references.references.length, 5);
  assert.equal(
    bundle.policy.dimensions.reduce(
      (sum, dimension) => sum + dimension.weight,
      0,
    ),
    100,
  );
});

test("rejects duplicated corpus identifiers", async () => {
  const bundle = await loadGoldenManifestBundle();
  const first = bundle.corpus.cases[0];

  assert.ok(first);

  const cases = bundle.corpus.cases.map((item, index) =>
    index === 1
      ? {
          ...item,
          id: first.id,
        }
      : item
  );

  assert.throws(
    () =>
      validateGoldenManifestBundle({
        corpus: {
          ...bundle.corpus,
          cases,
        },
        references: bundle.references,
        policy: bundle.policy,
      }),
    /Corpus case ids must be unique/,
  );
});
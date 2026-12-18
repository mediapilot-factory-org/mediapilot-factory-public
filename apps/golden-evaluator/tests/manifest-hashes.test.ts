import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { canonicalJsonSha256 } from "../src/index.js";

const manifests = [
  [
    "golden-corpus.v1.json",
    "88ebbb155e72ae3eb36e26fb937b09a12123ea4e9075b4f57fd6121162e73890",
  ],
  [
    "editorial-reference-profiles.v1.json",
    "c511b6cf962071deb3ff24e941f5b1dc9b995bee71eef63c783de5266099a516",
  ],
  [
    "editorial-score-policy.v1.json",
    "8cc56c1d948b90a1c575de9287fd9ef757e3f34ce0b94e96b12559e8656ced2c",
  ],
] as const;

for (const [fileName, expectedHash] of manifests) {
  test(`locks the canonical hash of ${fileName}`, async () => {
    const content = await readFile(
      new URL(`../data/${fileName}`, import.meta.url),
      "utf8",
    );

    assert.equal(
      canonicalJsonSha256(JSON.parse(content)),
      expectedHash,
    );
  });
}
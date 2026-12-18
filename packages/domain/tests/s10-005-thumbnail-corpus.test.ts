import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { resolve } from "node:path";

import { composeThumbnailVariantsV1, DomainError, thumbnailTemplateV1_0_0 } from "../src/index.js";

const root = resolve(import.meta.dirname, "../../../docs/evidence/s10-005");
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type CorpusCase = Readonly<{ readonly id: string; readonly expected: "PASS" | "FAIL"; readonly expectedErrorCode?: string; readonly inputOverride: Record<string, Json> }>;
type Corpus = Readonly<{ readonly templateHash: string; readonly baseInput: Record<string, Json>; readonly cases: readonly CorpusCase[]; readonly nominalVariants: readonly Record<string, Json>[] }>;
function inputFor(base: Record<string, Json>, override: Record<string, Json>): Record<string, Json> { const baseVisual = base.visual as Record<string, Json>; const overrideVisual = override.visual as Record<string, Json> | undefined; return { ...base, ...override, visual: { ...baseVisual, ...overrideVisual } }; }

test("S10-005 corpus is hashed and replays every PASS/FAIL input with its exact expected result", async () => {
  assert.deepEqual((await readdir(root)).sort(), ["README.md", "SHA256SUMS", "thumbnail-a.svg", "thumbnail-b.svg", "thumbnail-c.svg", "thumbnail-corpus.v1.json"]);
  for (const line of (await readFile(resolve(root, "SHA256SUMS"), "utf8")).trim().split(/\r?\n/u)) { const [digest, name] = line.split("  "); assert.equal(createHash("sha256").update(await readFile(resolve(root, name!.trim()))).digest("hex"), digest); }
  const corpus = JSON.parse(await readFile(resolve(root, "thumbnail-corpus.v1.json"), "utf8")) as Corpus;
  assert.equal(corpus.templateHash, thumbnailTemplateV1_0_0.contentHash);
  assert.deepEqual(corpus.cases.map((entry) => entry.id), ["NOMINAL", "TEXT_TOO_LONG", "WIDE_GLYPHS", "LOW_CONTRAST", "INVALID_RIGHTS", "ASSET_BYTES_HASH_MISMATCH"]);
  for (const entry of corpus.cases) {
    const request = inputFor(corpus.baseInput, entry.inputOverride);
    if (entry.expected === "PASS") {
      const variants = composeThumbnailVariantsV1(request);
      assert.equal(variants.length, 3);
      assert.deepEqual(variants.map((variant) => {
        if (variant.provenance.usePurpose !== "THUMBNAIL_COMPOSITION") throw new Error("S10-005 nominal corpus must remain asset-backed.");
        return { variantId: variant.variantId, variantIdentity: variant.variantIdentity, contentHash: variant.contentHash, svgSha256: variant.svgSha256, svgBytes: variant.svgBytes, provenance: { assetVersionId: variant.provenance.assetVersionId, assetSha256: variant.provenance.assetSha256, rightsDecisionHash: variant.provenance.rightsDecisionHash } };
      }), corpus.nominalVariants);
      for (const variant of variants) assert.equal((await readFile(resolve(root, `${variant.variantId}.svg`), "utf8")).trim(), variant.svg);
    } else assert.throws(() => composeThumbnailVariantsV1(request), (error: unknown) => error instanceof DomainError && error.code === entry.expectedErrorCode);
  }
});

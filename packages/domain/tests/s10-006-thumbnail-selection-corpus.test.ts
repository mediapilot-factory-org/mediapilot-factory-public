import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { resolve } from "node:path";

import {
  composeThumbnailVariantsV1,
  DomainError,
  officialThumbnailSelectionPolicyV1,
  selectThumbnailV1,
  thumbnailTemplateV1_0_0,
} from "../src/index.js";
import { thumbnailRequest } from "./thumbnail-fixture.js";

const root = resolve(import.meta.dirname, "../../../docs/evidence/s10-006");
type CorpusCase = Readonly<{ readonly id: string; readonly expected: "PASS" | "FAIL"; readonly expectedErrorCode?: string }>;
type Corpus = Readonly<{
  readonly policy: Readonly<{ readonly policyId: string; readonly policyVersion: string; readonly policyHash: string }>;
  readonly candidates: readonly Readonly<{ readonly variantId: string; readonly variantIdentity: string; readonly svgSha256: string; readonly svgBytes: number; readonly contentHash: string }>[];
  readonly nominal: Readonly<{ readonly selectedVariantId: "thumbnail-b"; readonly reasonCode: "HUMAN_VALIDATED"; readonly explanation: string; readonly candidateSetHash: string; readonly selectionHash: string }>;
  readonly cases: readonly CorpusCase[];
}>;

function selectionInput(candidates = composeThumbnailVariantsV1({...thumbnailRequest(),template:thumbnailTemplateV1_0_0}), policy = officialThumbnailSelectionPolicyV1, selectedVariantId: string = "thumbnail-b") {
  return { schemaVersion: "thumbnail-selection-request.v1" as const, workspaceId: "workspace-thumbnail", channelProfileId: "channel-thumbnail", candidates, selectedVariantId, reasonCode: "HUMAN_VALIDATED" as const, explanation: "Validated by the editor against the published thumbnail brief.", policy };
}

test("S10-006 corpus is hashed and replays its authoritative PASS and fail-closed selection cases", async () => {
  assert.deepEqual((await readdir(root)).sort(), ["README.md", "SHA256SUMS", "thumbnail-selection-corpus.v1.json"]);
  for (const line of (await readFile(resolve(root, "SHA256SUMS"), "utf8")).trim().split(/\r?\n/u)) { const [digest, name] = line.split("  "); assert.equal(createHash("sha256").update(await readFile(resolve(root, name!.trim()))).digest("hex"), digest); }
  const corpus = JSON.parse(await readFile(resolve(root, "thumbnail-selection-corpus.v1.json"), "utf8")) as Corpus;
  assert.deepEqual(corpus.policy, { policyId: officialThumbnailSelectionPolicyV1.policyId, policyVersion: officialThumbnailSelectionPolicyV1.policyVersion, policyHash: officialThumbnailSelectionPolicyV1.contentHash });
  assert.deepEqual(corpus.cases.map((entry) => entry.id), ["NOMINAL", "REORDERED_CANDIDATES", "MISSING_VARIANT", "DUPLICATE_VARIANT", "FORGED_VARIANT_HASH", "UNKNOWN_SELECTED_VARIANT", "POLICY_TAMPER"]);
  const candidates = composeThumbnailVariantsV1({...thumbnailRequest(),template:thumbnailTemplateV1_0_0});
  assert.deepEqual(candidates.map((candidate) => ({ variantId: candidate.variantId, variantIdentity: candidate.variantIdentity, svgSha256: candidate.svgSha256, svgBytes: candidate.svgBytes, contentHash: candidate.contentHash })), corpus.candidates);
  const nominal = selectThumbnailV1(selectionInput(candidates));
  assert.equal(nominal.candidateSetHash, corpus.nominal.candidateSetHash);
  assert.equal(nominal.selectionHash, corpus.nominal.selectionHash);
  const inputs: Readonly<Record<string, unknown>> = {
    NOMINAL: selectionInput(candidates),
    REORDERED_CANDIDATES: selectionInput([...candidates].reverse()),
    MISSING_VARIANT: selectionInput(candidates.slice(0, 2)),
    DUPLICATE_VARIANT: selectionInput([candidates[0]!, candidates[0]!, candidates[2]!]),
    FORGED_VARIANT_HASH: selectionInput(candidates.map((candidate, index) => index === 1 ? { ...candidate, svgSha256: "0".repeat(64) } : candidate)),
    UNKNOWN_SELECTED_VARIANT: selectionInput(candidates, officialThumbnailSelectionPolicyV1, "thumbnail-z"),
    POLICY_TAMPER: selectionInput(candidates, { ...officialThumbnailSelectionPolicyV1, contentHash: "0".repeat(64) }),
  };
  for (const entry of corpus.cases) {
    if (entry.expected === "PASS") {
      const selection = selectThumbnailV1(inputs[entry.id]);
      assert.equal(selection.selectionHash, corpus.nominal.selectionHash);
    } else assert.throws(() => selectThumbnailV1(inputs[entry.id]), (error: unknown) => error instanceof DomainError && error.code === entry.expectedErrorCode);
  }
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  composeThumbnailVariantsV1,
  DomainError,
  officialThumbnailSelectionPolicyV1,
  publishPolicyVersionV1,
  rehydrateThumbnailSelectionV1,
  selectThumbnailV1,
} from "../src/index.js";
import { thumbnailRequest } from "./thumbnail-fixture.js";

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
const compare = (left: string, right: string): -1 | 0 | 1 => left < right ? -1 : left > right ? 1 : 0;
const canonical = (value: Json): string => value === null || typeof value === "string" || typeof value === "boolean" ? JSON.stringify(value) : typeof value === "number" ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : `{${Object.keys(value as { readonly [key: string]: Json }).sort(compare).map((key) => `${JSON.stringify(key)}:${canonical((value as { readonly [key: string]: Json })[key]!)}`).join(",")}}`;
function recalculateSelectionHash(value: Record<string, unknown>): string {
  const { selectionHash: _selectionHash, ...payload } = value;
  return createHash("sha256").update(canonical(payload as Json), "utf8").digest("hex");
}
function recalculatePolicyReportHash(value: Record<string, unknown>): string {
  const { reportHash: _reportHash, ...payload } = value;
  return createHash("sha256").update(canonical(payload as Json), "utf8").digest("hex");
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: "thumbnail-selection-request.v1" as const,
    workspaceId: "workspace-thumbnail",
    channelProfileId: "channel-thumbnail",
    candidates: composeThumbnailVariantsV1(thumbnailRequest()),
    selectedVariantId: "thumbnail-b" as const,
    reasonCode: "HUMAN_VALIDATED" as const,
    explanation: "Validated by the editor against the published thumbnail brief.",
    policy: officialThumbnailSelectionPolicyV1,
    ...overrides,
  };
}

test("accepts exactly the three authoritative S10-005 candidates and canonicalizes their order", () => {
  const nominal = selectThumbnailV1(input());
  const reordered = selectThumbnailV1(input({ candidates: [...input().candidates].reverse() }));
  assert.deepEqual(nominal.candidates.map((candidate) => candidate.variantId), ["thumbnail-a", "thumbnail-b", "thumbnail-c"]);
  assert.equal(nominal.candidateSetHash, reordered.candidateSetHash);
  assert.equal(nominal.selectionHash, reordered.selectionHash);
  assert.equal(nominal.selectedVariantId, "thumbnail-b");
  assert.equal(nominal.selectedVariantIdentity, nominal.candidates[1]!.variantIdentity);
  assert.equal(nominal.selectedSvgSha256, nominal.candidates[1]!.svgSha256);
  assert.equal(nominal.reasonCode, "HUMAN_VALIDATED");
  assert.equal(nominal.policyReport.ruleResults[0]!.ruleId, "thumbnail.explicit-selection");
  assert.equal(nominal.policyReport.ruleResults[0]!.outcome, "PASS");
});

test("fails closed for an incomplete, duplicate, forged, or unknown selected variant", () => {
  const valid = input();
  const invalids = [
    { ...valid, candidates: valid.candidates.slice(0, 2) },
    { ...valid, candidates: [valid.candidates[0]!, valid.candidates[0]!, valid.candidates[2]!] },
    { ...valid, candidates: valid.candidates.map((candidate, index) => index === 1 ? { ...candidate, svgSha256: "0".repeat(64) } : candidate) },
    { ...valid, candidates: valid.candidates.map((candidate, index) => index === 1 ? { ...candidate, svgBytes: candidate.svgBytes + 1 } : candidate) },
    { ...valid, candidates: valid.candidates.map((candidate, index) => index === 1 ? { ...candidate, variantIdentity: `thumbnail.v1:${"0".repeat(64)}` } : candidate) },
    { ...valid, selectedVariantId: "thumbnail-z" },
    (() => { const { selectedVariantId: _selectedVariantId, ...withoutChoice } = valid; return withoutChoice; })(),
  ];
  for (const invalid of invalids) assert.throws(() => selectThumbnailV1(invalid), (error: unknown) => error instanceof DomainError && error.code === "THUMBNAIL_SELECTION_INVALID" || error instanceof DomainError && error.code === "THUMBNAIL_TEMPLATE_INVALID");
});

test("rejects divergent AssetVersion or Rights provenance and never selects the corrupt candidate", () => {
  const valid = input();
  const corrupted = valid.candidates.map((candidate, index) => index === 2 ? { ...candidate, provenance: { ...candidate.provenance, assetVersionId: "different-asset-version" } } : candidate);
  assert.throws(() => selectThumbnailV1({ ...valid, candidates: corrupted }), (error: unknown) => error instanceof DomainError && error.code === "THUMBNAIL_TEMPLATE_INVALID");
});

test("accepts only the exact published S10-006 selection policy authority", () => {
  const tampered = { ...officialThumbnailSelectionPolicyV1, contentHash: "0".repeat(64) };
  assert.throws(() => selectThumbnailV1(input({ policy: tampered })), (error: unknown) => error instanceof DomainError && error.code === "POLICY_ENGINE_POLICY_INVALID");
  const policyV2 = publishPolicyVersionV1({ schemaVersion: "policy-version.v1", policyId: officialThumbnailSelectionPolicyV1.policyId, policyVersion: "1.0.1", status: "PUBLISHED", rules: officialThumbnailSelectionPolicyV1.rules.map((rule) => ({ ruleId: rule.ruleId, ruleVersion: rule.ruleVersion, impact: rule.impact, config: rule.config })) });
  assert.throws(() => selectThumbnailV1(input({ policy: policyV2 })), (error: unknown) => error instanceof DomainError && error.code === "THUMBNAIL_SELECTION_INVALID");
});

test("requires an explicit bounded choice and emits an immutable descriptor-safe proof consumable without rule re-evaluation", () => {
  const selection = selectThumbnailV1(input());
  assert.ok(Object.isFrozen(selection));
  assert.ok(Object.isFrozen(selection.candidates));
  assert.ok(Object.isFrozen(selection.policyReport));
  const replay = rehydrateThumbnailSelectionV1(JSON.parse(JSON.stringify(selection)));
  assert.equal(replay.selectionHash, selection.selectionHash);
  assert.equal(replay.candidateSetHash, selection.candidateSetHash);
  assert.equal(replay.policyReport.reportHash, selection.policyReport.reportHash);
  const changedChoice = selectThumbnailV1(input({ selectedVariantId: "thumbnail-c" }));
  assert.notEqual(selection.selectionHash, changedChoice.selectionHash);
  let accessed = 0;
  const accessor = { ...selection } as Record<string, unknown>;
  Object.defineProperty(accessor, "selectionHash", { enumerable: true, get: () => { accessed += 1; return selection.selectionHash; } });
  assert.throws(() => rehydrateThumbnailSelectionV1(accessor), (error: unknown) => error instanceof DomainError && error.code === "THUMBNAIL_SELECTION_INVALID");
  assert.equal(accessed, 0);
});

test("rejects every falsified policy report field even when the enclosing selection hash is recalculated", () => {
  const selection = selectThumbnailV1(input());
  const tamper = [
    (report: Record<string, unknown>) => { ((report.ruleResults as Record<string, unknown>[])[0]!).outcome = "FAIL"; },
    (report: Record<string, unknown>) => { ((report.ruleResults as Record<string, unknown>[])[0]!).ruleId = "thumbnail.other-selection"; },
    (report: Record<string, unknown>) => { ((((report.ruleResults as Record<string, unknown>[])[0]!).evidence as Record<string, unknown>).selectedVariantIdentity) = `thumbnail.v1:${"0".repeat(64)}`; },
    (report: Record<string, unknown>) => { report.reportHash = "0".repeat(64); },
  ];
  for (const mutate of tamper) {
    const forged = JSON.parse(JSON.stringify(selection)) as Record<string, unknown>;
    mutate(forged.policyReport as Record<string, unknown>);
    forged.selectionHash = recalculateSelectionHash(forged);
    assert.throws(() => rehydrateThumbnailSelectionV1(forged), (error: unknown) => error instanceof DomainError && error.code === "THUMBNAIL_SELECTION_INVALID");
  }
});

test("rejects a self-consistent forged policy version or hash that is not the published authority", () => {
  const selection = selectThumbnailV1(input());
  const fakePolicyHash = "f".repeat(64);
  const forgedVersion = JSON.parse(JSON.stringify(selection)) as Record<string, unknown>;
  forgedVersion.policyVersion = "9.9.9";
  forgedVersion.policyHash = fakePolicyHash;
  const versionReport = forgedVersion.policyReport as Record<string, unknown>;
  versionReport.policyVersion = "9.9.9";
  versionReport.policyContentHash = fakePolicyHash;
  versionReport.reportHash = recalculatePolicyReportHash(versionReport);
  forgedVersion.selectionHash = recalculateSelectionHash(forgedVersion);
  assert.throws(() => rehydrateThumbnailSelectionV1(forgedVersion), (error: unknown) => error instanceof DomainError && error.code === "THUMBNAIL_SELECTION_INVALID");
  const forgedHash = JSON.parse(JSON.stringify(selection)) as Record<string, unknown>;
  forgedHash.policyHash = fakePolicyHash;
  const hashReport = forgedHash.policyReport as Record<string, unknown>;
  hashReport.policyContentHash = fakePolicyHash;
  hashReport.reportHash = recalculatePolicyReportHash(hashReport);
  forgedHash.selectionHash = recalculateSelectionHash(forgedHash);
  assert.throws(() => rehydrateThumbnailSelectionV1(forgedHash), (error: unknown) => error instanceof DomainError && error.code === "THUMBNAIL_SELECTION_INVALID");
});

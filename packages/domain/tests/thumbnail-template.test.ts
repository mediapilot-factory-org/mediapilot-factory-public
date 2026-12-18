import assert from "node:assert/strict";
import test from "node:test";

import { composeThumbnailVariantsV1, DomainError, officialSubtitleRenderPolicyV1, officialThumbnailTemplateV1, rehydrateThumbnailTemplateV1, thumbnailTemplateV1_0_0 } from "../src/index.js";
import { thumbnailAssetBytes, thumbnailRequest } from "./thumbnail-fixture.js";

test("produces exactly three deterministic variants containing the verified visual bytes", () => {
  const first = composeThumbnailVariantsV1(thumbnailRequest()); const replay = composeThumbnailVariantsV1(thumbnailRequest());
  assert.deepEqual(first.map((item) => item.variantId), ["thumbnail-a", "thumbnail-b", "thumbnail-c"]);
  assert.deepEqual(first.map((item) => item.contentHash), replay.map((item) => item.contentHash));
  assert.equal(new Set(first.map((item) => item.variantIdentity)).size, 3);
  assert.ok(first.every((item) => item.svg.includes("data:image/png;base64,") && item.svg.includes("UNE HISTOIRE CLAIRE") && item.svgSha256.length === 64 && item.svgBytes === Buffer.byteLength(item.svg, "utf8") && item.provenance.usePurpose === "THUMBNAIL_COMPOSITION"));
  const changed = composeThumbnailVariantsV1(thumbnailRequest({ assetId: "asset-thumbnail-other", bytes: Uint8Array.from([...thumbnailAssetBytes, 0]) }));
  assert.notEqual(first[0]!.svg, changed[0]!.svg);
  assert.notEqual(first[0]!.svgSha256, changed[0]!.svgSha256);
});

test("produces deterministic template-only variants without synthetic asset authority", () => {
  const request = thumbnailRequest();
  const visual = { mode: "TEMPLATE_ONLY" as const, useContext: request.visual.useContext };
  const first = composeThumbnailVariantsV1({ ...request, visual });
  const replay = composeThumbnailVariantsV1({ ...request, visual });
  assert.deepEqual(first.map((item) => item.contentHash), replay.map((item) => item.contentHash));
  assert.equal(first.length, 3);
  assert.ok(first.every((item) => item.provenance.usePurpose === "TEMPLATE_ONLY" && item.svg.includes("UNE HISTOIRE CLAIRE") && !item.svg.includes("<image ")));
});

test("uses the real rehydrated RightsDecision exact thumbnail scope and fails closed", () => {
  const request = thumbnailRequest();
  assert.doesNotThrow(() => composeThumbnailVariantsV1(request));
  assert.throws(() => composeThumbnailVariantsV1({ ...request, visual: { ...request.visual, rightsDecision: { decision: "ALLOW" } } }), (error: unknown) => error instanceof DomainError && error.code === "RIGHTS_DECISION_INVALID");
  for (const decision of ["REVIEW", "BLOCK"] as const) assert.throws(() => composeThumbnailVariantsV1(thumbnailRequest({ decision })), (error: unknown) => error instanceof DomainError && error.code === "RIGHTS_NOT_ELIGIBLE");
  assert.throws(() => composeThumbnailVariantsV1(thumbnailRequest({ evaluatedAt: "2027-01-01T00:00:00.000Z", validUntil: "2026-08-04T10:00:00.000Z" })), (error: unknown) => error instanceof DomainError && error.code === "RIGHTS_NOT_ELIGIBLE");
  assert.throws(() => composeThumbnailVariantsV1({ ...request, visual: { ...request.visual, assetSha256: "a".repeat(64) } }), (error: unknown) => error instanceof DomainError && error.code === "THUMBNAIL_TEMPLATE_INVALID");
  assert.throws(() => composeThumbnailVariantsV1({ ...request, workspaceId: "other-workspace" }), (error: unknown) => error instanceof DomainError && error.code === "THUMBNAIL_TEMPLATE_INVALID");
});

test("measures pinned DejaVu Sans Book glyph bounds and rejects wide text inside the code-point cap", () => {
  const request = thumbnailRequest();
  assert.equal(officialThumbnailTemplateV1.typography.fontFamily, officialSubtitleRenderPolicyV1.typography.fontFamily);
  assert.equal(officialThumbnailTemplateV1.typography.fontFileSha256, officialSubtitleRenderPolicyV1.typography.fontFileSha256);
  assert.throws(() => composeThumbnailVariantsV1({ ...request, title: "x".repeat(49) }), (error: unknown) => error instanceof DomainError && error.code === "THUMBNAIL_TEMPLATE_INVALID");
  assert.throws(() => composeThumbnailVariantsV1({ ...request, title: "W".repeat(17) }), (error: unknown) => error instanceof DomainError && error.code === "THUMBNAIL_TEMPLATE_INVALID");
  assert.throws(() => composeThumbnailVariantsV1({ ...request, foreground: "#111111", background: "#121212" }), (error: unknown) => error instanceof DomainError && error.code === "THUMBNAIL_TEMPLATE_INVALID");
});

test("rehydration is descriptor-safe and rejects accessors without invoking them", () => {
  let accessed = 0; const value = { ...officialThumbnailTemplateV1 } as Record<string, unknown>;
  Object.defineProperty(value, "contentHash", { enumerable: true, get: () => { accessed += 1; return officialThumbnailTemplateV1.contentHash; } });
  assert.throws(() => rehydrateThumbnailTemplateV1(value), (error: unknown) => error instanceof DomainError && error.code === "THUMBNAIL_TEMPLATE_INVALID"); assert.equal(accessed, 0);
});

test("contrast revision preserves the exact historical template, photo, text, font and placements",()=>{
  assert.equal(thumbnailTemplateV1_0_0.contentHash,"4fac4aff8961f61675c2043fea27a00fe44b0d0714db2f76d963340cda2075f6");
  assert.equal(officialThumbnailTemplateV1.templateId,thumbnailTemplateV1_0_0.templateId);
  assert.equal(officialThumbnailTemplateV1.templateVersion,"1.0.1");
  assert.notEqual(officialThumbnailTemplateV1.contentHash,thumbnailTemplateV1_0_0.contentHash);
  assert.deepEqual(officialThumbnailTemplateV1.typography,thumbnailTemplateV1_0_0.typography);
  assert.deepEqual(rehydrateThumbnailTemplateV1(JSON.parse(JSON.stringify(thumbnailTemplateV1_0_0))),thumbnailTemplateV1_0_0);
  const request=thumbnailRequest();
  const legacy=composeThumbnailVariantsV1({...request,template:thumbnailTemplateV1_0_0});
  const current=composeThumbnailVariantsV1(request);
  for(const [i,item] of current.entries()){
    const band='<rect x="64" y="'+[80,308,536][i]+'" width="1152" height="104" fill="#111827"/>';
    assert.ok(item.svg.includes(band));
    assert.equal(item.svg.replace(band,""),legacy[i]!.svg);
    assert.notEqual(item.variantIdentity,legacy[i]!.variantIdentity);
    assert.deepEqual(item.provenance,legacy[i]!.provenance);
  }
});

test("contrast revision checks its actual backing and rejects unpublished or tampered templates",()=>{
  const request=thumbnailRequest();
  assert.throws(()=>composeThumbnailVariantsV1({...request,foreground:"#111827",background:"#ffffff"}),{code:"THUMBNAIL_TEMPLATE_INVALID"});
  assert.doesNotThrow(()=>composeThumbnailVariantsV1({...request,template:thumbnailTemplateV1_0_0,foreground:"#111827",background:"#ffffff"}));
  for(const template of [
    {...officialThumbnailTemplateV1,templateVersion:"1.0.2"},
    {...officialThumbnailTemplateV1,titleBackdrop:{fill:"#ffffff",verticalPaddingPx:16}},
    {...officialThumbnailTemplateV1,contentHash:thumbnailTemplateV1_0_0.contentHash},
    {...thumbnailTemplateV1_0_0,titleBackdrop:{fill:"#111827",verticalPaddingPx:16}},
  ])assert.throws(()=>rehydrateThumbnailTemplateV1(template),{code:"THUMBNAIL_TEMPLATE_INVALID"});
});

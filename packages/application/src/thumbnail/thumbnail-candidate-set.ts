import { canonicalThumbnailAuthorityV1, composeThumbnailVariantsV1, publishedThumbnailTemplatesV1, projectThumbnailTitleV1, rehydrateThumbnailVariantV1, type ThumbnailExecutionInputsV1 } from "@mediapilot/domain";
import { thumbnailObjectKeyV1 } from "./generate-thumbnail-variants.js";
import type { ThumbnailCandidateSetV1 } from "./production-thumbnail-step-handler.js";
import { thumbnailFailure } from "./thumbnail-evidence-storage.js";

export function rehydrateThumbnailCandidateSetV1(value: unknown): ThumbnailCandidateSetV1 {
  try {
    const raw = JSON.parse(canonicalThumbnailAuthorityV1(value)) as ThumbnailCandidateSetV1;
    const keys = ["schemaVersion", "workspaceId", "channelProfileId", "productionRunId", "workflowRunId", "stepRunId", "storyId", "title", "presentationProfileId", "presentationProfileHash", "templateHash", "variants"];
    if (!raw || typeof raw !== "object" || Object.keys(raw).sort().join("|") !== keys.sort().join("|") || raw.schemaVersion !== "thumbnail-candidate-set.v1" || !publishedThumbnailTemplatesV1.some((template) => template.contentHash === raw.templateHash) || !/^[0-9a-f]{64}$/u.test(raw.presentationProfileHash)) throw new Error("Invalid candidate envelope");
    for (const id of [raw.workspaceId, raw.channelProfileId, raw.productionRunId, raw.workflowRunId, raw.stepRunId, raw.storyId, raw.presentationProfileId, raw.title]) if (typeof id !== "string" || !id.length || id.trim() !== id || id.length > 256 || /[\u0000-\u001f\u007f]/u.test(id)) throw new Error("Invalid candidate text");
    if (!Array.isArray(raw.variants) || raw.variants.length !== 3) throw new Error("Invalid candidate cardinality");
    const variants = raw.variants.map((item, index) => {
      if (!item || Object.keys(item).sort().join("|") !== "bytes|objectKey|sha256|variant") throw new Error("Invalid receipt shape");
      const variant = rehydrateThumbnailVariantV1(item.variant);
      const provenanceValid = variant.provenance.usePurpose === "TEMPLATE_ONLY"
        ? variant.provenance.mode === "TEMPLATE_ONLY"
        : variant.provenance.assetBytesSha256 === variant.provenance.assetSha256 && variant.provenance.objectKey.startsWith(`workspaces/${raw.workspaceId}/assets/${variant.provenance.assetId}/`);
      if (variant.variantId !== ["thumbnail-a", "thumbnail-b", "thumbnail-c"][index] || item.objectKey !== thumbnailObjectKeyV1(raw.workspaceId, raw.channelProfileId, variant) || item.sha256 !== variant.svgSha256 || item.bytes !== variant.svgBytes || !provenanceValid) throw new Error("Invalid receipt identity");
      return Object.freeze({ variant, objectKey: item.objectKey, sha256: item.sha256, bytes: item.bytes });
    });
    if (variants.some((item) => canonicalThumbnailAuthorityV1(item.variant.provenance) !== canonicalThumbnailAuthorityV1(variants[0]!.variant.provenance)) || new Set(variants.map((item) => item.variant.variantIdentity)).size !== 3) throw new Error("Invalid shared provenance");
    return Object.freeze({ ...raw, variants: Object.freeze(variants) });
  } catch { return thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Persisted thumbnail candidate authority is invalid."); }
}

export function assertThumbnailCandidateFreezeV1(value: ThumbnailCandidateSetV1, authority: ThumbnailExecutionInputsV1): void {
  const candidate = rehydrateThumbnailCandidateSetV1(value);
  for (const key of ["workspaceId", "channelProfileId", "productionRunId", "workflowRunId", "stepRunId", "storyId"] as const) if (candidate[key] !== authority[key]) thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail candidate scope differs from its execution freeze.");
  if (candidate.title !== projectThumbnailTitleV1(authority.approvedStoryTitle, authority.template) || candidate.presentationProfileId !== authority.presentation.profileId || candidate.presentationProfileHash !== authority.presentation.contentHash || candidate.templateHash !== authority.template.contentHash) thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail candidate inputs differ from the immutable execution freeze.");

  let expected;
  if (authority.asset === null) {
    if (candidate.variants.some(({ variant }) => variant.provenance.usePurpose !== "TEMPLATE_ONLY" || canonicalThumbnailAuthorityV1(variant.provenance.useContext) !== canonicalThumbnailAuthorityV1(authority.useContext))) thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Template-only thumbnail provenance differs from the immutable execution freeze.");
    expected = composeThumbnailVariantsV1({ schemaVersion: "thumbnail-request.v1", workspaceId: authority.workspaceId, channelProfileId: authority.channelProfileId, template: authority.template, title: projectThumbnailTitleV1(authority.approvedStoryTitle, authority.template), foreground: authority.presentation.foreground, background: authority.presentation.background, visual: { mode: "TEMPLATE_ONLY", useContext: authority.useContext } });
  } else {
    if (candidate.variants.some(({ variant }) => {
      const p = variant.provenance;
      if (p.usePurpose !== "THUMBNAIL_COMPOSITION") return true;
      return p.assetId !== authority.asset!.assetId || p.assetVersionId !== authority.asset!.assetVersionId || p.assetSha256 !== authority.asset!.assetSha256 || p.objectKey !== authority.asset!.objectKey || p.mimeType !== authority.asset!.mimeType || p.rightsDecisionId !== authority.asset!.rightsDecision.decisionId || p.rightsDecisionHash !== authority.asset!.rightsDecision.decisionHash || canonicalThumbnailAuthorityV1(p.useContext) !== canonicalThumbnailAuthorityV1(authority.useContext);
    })) thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Thumbnail candidate inputs differ from the immutable execution freeze.");
    // Derive the official SVG from the embedded raster, whose SHA is verified by
    // Domain composition. A self-consistent but forged SVG/hash is not authority.
    const embedded = candidate.variants[0]!.variant.svg.match(/href="data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)"/u)?.[1];
    if (!embedded || Buffer.from(embedded, "base64").byteLength !== authority.asset.sizeBytes) thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Candidate raster bytes differ from frozen source.");
    expected = composeThumbnailVariantsV1({ schemaVersion: "thumbnail-request.v1", workspaceId: authority.workspaceId, channelProfileId: authority.channelProfileId, template: authority.template, title: projectThumbnailTitleV1(authority.approvedStoryTitle, authority.template), foreground: authority.presentation.foreground, background: authority.presentation.background, visual: { assetId: authority.asset.assetId, assetVersionId: authority.asset.assetVersionId, assetSha256: authority.asset.assetSha256, objectKey: authority.asset.objectKey, mimeType: authority.asset.mimeType, assetBytesBase64: embedded, rightsDecision: authority.asset.rightsDecision, useContext: authority.useContext, evaluatedAt: authority.asset.rightsDecision.evaluatedAt } });
  }
  if (canonicalThumbnailAuthorityV1(expected) !== canonicalThumbnailAuthorityV1(candidate.variants.map((item) => item.variant))) thumbnailFailure("THUMBNAIL_INTEGRITY_CONFLICT", "Candidate SVGs are not the exact official frozen composition.");
}

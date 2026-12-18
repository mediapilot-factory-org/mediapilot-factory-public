import { assertRightsDecisionAllowsUse, normalizeRightsUseContextV1, rehydrateRightsDecisionV1, type RightsDecisionV1, type RightsUseContextV1 } from "../rights/rights-policy.js";
import { rehydrateThumbnailPresentationProfileV1, type ThumbnailPresentationProfileV1 } from "./thumbnail-presentation-profile.js";
import { rehydrateThumbnailTemplateV1, type ThumbnailTemplateV1 } from "./thumbnail-template.js";
import { freezeThumbnailData, hashThumbnailAuthorityV1, invalidThumbnailAuthority, thumbnailInstant, thumbnailKey, thumbnailRecord, thumbnailSame, thumbnailSha, thumbnailText } from "./thumbnail-authority-json.js";

export interface ThumbnailRuntimeScopeV1 {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly productionRunId: string;
  readonly workflowRunId: string;
  readonly stepRunId: string;
  readonly storyId: string;
}
export interface ThumbnailExecutionInputsV1 extends ThumbnailRuntimeScopeV1 {
  readonly approvedStoryTitle: string;
  readonly resolvedAssets: Readonly<{ stepRunId: string; contentHash: string; selectionAuthorityId: string; position: number }>;
  readonly presentation: ThumbnailPresentationProfileV1;
  readonly useContext: RightsUseContextV1;
  readonly template: ThumbnailTemplateV1;
  readonly asset: Readonly<{ assetId: string; assetVersionId: string; assetSha256: string; objectKey: string; mimeType: "image/png" | "image/jpeg" | "image/webp"; sizeBytes: number; rightsDecision: RightsDecisionV1 }> | null;
}
export interface ThumbnailExecutionFreezeV1 {
  readonly schemaVersion: "thumbnail-execution-freeze.v1";
  readonly freezeId: string;
  readonly inputs: ThumbnailExecutionInputsV1;
  readonly frozenAt: string;
  readonly contentHash: string;
}

export function thumbnailExecutionFreezeIdV1(scope: ThumbnailRuntimeScopeV1): string {
  return `thumbnail-freeze-v1-${hashThumbnailAuthorityV1({ workspaceId: thumbnailText(scope.workspaceId), channelProfileId: thumbnailText(scope.channelProfileId), productionRunId: thumbnailText(scope.productionRunId), workflowRunId: thumbnailText(scope.workflowRunId), stepRunId: thumbnailText(scope.stepRunId), storyId: thumbnailText(scope.storyId) })}`;
}
export function thumbnailExecutionFreezeKeyV1(scope: ThumbnailRuntimeScopeV1): string {
  return thumbnailKey(`workspaces/${scope.workspaceId}/channels/${scope.channelProfileId}/thumbnail-executions/v1/${thumbnailExecutionFreezeIdV1(scope)}.json`);
}
export function assertThumbnailUseAtV1(inputs: ThumbnailExecutionInputsV1, at: string): void {
  if (inputs.asset === null) return;
  assertRightsDecisionAllowsUse({ decision: inputs.asset.rightsDecision, assetVersionId: inputs.asset.assetVersionId, workspaceId: inputs.workspaceId, channelProfileId: inputs.channelProfileId, usePurpose: "THUMBNAIL_COMPOSITION", useContext: inputs.useContext, at: thumbnailInstant(at) });
}
export function rehydrateThumbnailExecutionInputsV1(value: unknown): ThumbnailExecutionInputsV1 {
  const raw = thumbnailRecord(value, ["workspaceId", "channelProfileId", "productionRunId", "workflowRunId", "stepRunId", "storyId", "approvedStoryTitle", "resolvedAssets", "presentation", "useContext", "template", "asset"]);
  const input = raw as unknown as ThumbnailExecutionInputsV1;
  for (const id of [input.workspaceId, input.channelProfileId, input.productionRunId, input.workflowRunId, input.stepRunId, input.storyId]) thumbnailText(id);
  thumbnailText(input.approvedStoryTitle, 256);
  const presentation = rehydrateThumbnailPresentationProfileV1(input.presentation);
  const template = rehydrateThumbnailTemplateV1(input.template);
  const useContext = normalizeRightsUseContextV1(input.useContext);
  thumbnailRecord(input.resolvedAssets, ["stepRunId", "contentHash", "selectionAuthorityId", "position"]);
  thumbnailText(input.resolvedAssets.stepRunId); thumbnailSha(input.resolvedAssets.contentHash); thumbnailText(input.resolvedAssets.selectionAuthorityId);
  if (!Number.isSafeInteger(input.resolvedAssets.position) || input.resolvedAssets.position < 1) invalidThumbnailAuthority("Frozen selection position is invalid.");
  if (presentation.workspaceId !== input.workspaceId || presentation.channelProfileId !== input.channelProfileId || !thumbnailSame(presentation.rightsUseContext, useContext) || !thumbnailSame(useContext, input.useContext)) invalidThumbnailAuthority("Frozen thumbnail authorities diverge.");
  if (input.asset === null) return freezeThumbnailData({ ...input, presentation, template, useContext, asset: null });
  thumbnailRecord(input.asset, ["assetId", "assetVersionId", "assetSha256", "objectKey", "mimeType", "sizeBytes", "rightsDecision"]);
  const asset = input.asset;
  thumbnailText(asset.assetId); thumbnailText(asset.assetVersionId); thumbnailSha(asset.assetSha256); thumbnailKey(asset.objectKey);
  if (!Number.isSafeInteger(asset.sizeBytes) || asset.sizeBytes < 1 || asset.sizeBytes > 5_000_000 || !["image/png", "image/jpeg", "image/webp"].includes(asset.mimeType) || !asset.objectKey.startsWith(`workspaces/${input.workspaceId}/assets/${asset.assetId}/`)) invalidThumbnailAuthority("Frozen source identity or byte bound is invalid.");
  const rightsDecision = rehydrateRightsDecisionV1(asset.rightsDecision);
  if (rightsDecision.assetId !== asset.assetId || rightsDecision.assetVersionId !== asset.assetVersionId || rightsDecision.assetSha256 !== asset.assetSha256) invalidThumbnailAuthority("Frozen thumbnail asset authority diverges.");
  const normalized = { ...input, presentation, template, useContext, asset: { ...asset, rightsDecision } };
  // Historical eligibility is integrity, not permission to create a new object today.
  assertThumbnailUseAtV1(normalized, rightsDecision.evaluatedAt);
  return freezeThumbnailData(normalized);
}
export function createThumbnailExecutionFreezeV1(inputs: ThumbnailExecutionInputsV1, frozenAt: string): ThumbnailExecutionFreezeV1 {
  const normalized = rehydrateThumbnailExecutionInputsV1(inputs);
  const time = thumbnailInstant(frozenAt);
  if (normalized.presentation.publishedAt > time) invalidThumbnailAuthority("Thumbnail freeze predates its published presentation.");
  assertThumbnailUseAtV1(normalized, time);
  const payload = { schemaVersion: "thumbnail-execution-freeze.v1" as const, freezeId: thumbnailExecutionFreezeIdV1(normalized), inputs: normalized, frozenAt: time };
  return freezeThumbnailData({ ...payload, contentHash: hashThumbnailAuthorityV1(payload) });
}
export function rehydrateThumbnailExecutionFreezeV1(value: unknown): ThumbnailExecutionFreezeV1 {
  const raw = thumbnailRecord(value, ["schemaVersion", "freezeId", "inputs", "frozenAt", "contentHash"]);
  const expected = createThumbnailExecutionFreezeV1(raw.inputs as ThumbnailExecutionInputsV1, raw.frozenAt as string);
  if (raw.schemaVersion !== expected.schemaVersion || raw.freezeId !== expected.freezeId || raw.contentHash !== expected.contentHash || !thumbnailSame(raw, expected)) invalidThumbnailAuthority("Thumbnail execution freeze hash/schema is invalid.");
  return expected;
}

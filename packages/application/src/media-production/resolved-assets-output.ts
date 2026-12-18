import { createHash } from "node:crypto";

import { normalizeRenderPlanStoryboardSceneV1, type RenderPlanStoryboardSceneV1 } from "@mediapilot/domain";

export const resolvedAssetsMaxSnapshotBytesV1 = 524_288;
export const assetCatalogMaximumVersionsV1 = 100;
export const assetCatalogRightsDecisionsPerScopeV1 = 2;

export interface ResolvedAssetAssociationV1 {
  readonly kind: "SCRIPT_UNIT";
  readonly scriptUnitId: string;
  readonly position: number;
  readonly selectionAuthorityId: string;
  readonly usageSlot: "primary";
  readonly visualIntentHash: string;
}

export interface ResolvedAssetRightsRefV1 {
  readonly rightsDecisionId: string;
  readonly rightsDecisionHash: string;
}

export interface ResolvedAssetRefV1 extends ResolvedAssetRightsRefV1 {
  readonly assetId: string;
  readonly assetVersionId: string;
  readonly assetSha256: string;
  readonly derivativeParent: Readonly<{
    readonly parentAssetId: string;
    readonly parentAssetVersionId: string;
    readonly parentAssetSha256: string;
  }> | null;
}

export interface ResolvedAssetSelectionV1 {
  readonly association: ResolvedAssetAssociationV1;
  readonly outcome: "ASSET" | "TEMPLATE_ONLY";
  readonly reasonCode: "NO_ELIGIBLE_ASSET" | null;
  /** SEARCH evidence used for deterministic eligibility and ranking. */
  readonly searchAuthority: ResolvedAssetRightsRefV1 | null;
  /** Asset ref carries the separately validated RENDER_PLAN_FREEZE evidence. */
  readonly asset: ResolvedAssetRefV1 | null;
}

export interface ResolvedStoryboardShotV1 {
  readonly asset: ResolvedAssetRefV1;
  readonly searchAuthority: ResolvedAssetRightsRefV1;
}

export interface ResolvedStoryboardUnitV1 {
  readonly scene: RenderPlanStoryboardSceneV1;
  readonly shots: readonly ResolvedStoryboardShotV1[];
}

export interface ResolvedStoryboardV1 {
  readonly storyboardHash: string;
  readonly units: readonly ResolvedStoryboardUnitV1[];
}

export interface ResolvedAssetsOutputV1 {
  readonly schemaVersion: "resolved-assets.v1";
  readonly stepRunId: string;
  readonly workflowRunId: string;
  readonly workspaceId: string;
  readonly productionRunId: string;
  readonly channelProfileId: string;
  readonly scriptVersionId: string;
  readonly scriptOutputHash: string;
  readonly evaluatedAt: string;
  readonly rightsUseContext: Readonly<{
    readonly platform: string;
    readonly territory: string;
    readonly transformations: readonly string[];
    readonly attributionApplied: boolean;
  }>;
  readonly selections: readonly ResolvedAssetSelectionV1[];
  readonly storyboard?: ResolvedStoryboardV1;
  readonly contentHash: string;
}

export type CreateResolvedAssetsOutputV1Input = Omit<
  ResolvedAssetsOutputV1,
  "schemaVersion" | "contentHash"
>;

type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

function invalid(message: string): never {
  throw new Error(`ResolvedAssets output is invalid: ${message}`);
}

function record(
  value: unknown,
  expected: readonly string[],
  field: string,
): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return invalid(`${field} must be a plain object.`);
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (
    Object.values(descriptors).some(
      (descriptor) => "get" in descriptor || "set" in descriptor,
    )
  ) {
    return invalid(`${field} must not contain accessors.`);
  }
  const actual = Object.keys(value).sort();
  const required = [...expected].sort();
  if (
    actual.length !== required.length ||
    actual.some((key, index) => key !== required[index])
  ) {
    return invalid(`${field} contains unknown or missing properties.`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value !== value.trim() ||
    value.length > 256
  ) {
    return invalid(`${field} must be canonical bounded text.`);
  }
  return value;
}

function sha256(value: unknown, field: string): string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value)
    ? value
    : invalid(`${field} must be a lowercase SHA-256.`);
}

function instant(value: unknown, field: string): string {
  if (typeof value !== "string") return invalid(`${field} must be UTC.`);
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value
    ? invalid(`${field} must be canonical UTC.`)
    : value;
}

function positive(value: unknown, field: string): number {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
    ? value
    : invalid(`${field} must be a positive safe integer.`);
}

function rightsUseContext(value: unknown): ResolvedAssetsOutputV1["rightsUseContext"] {
  const input = record(value, [
    "platform",
    "territory",
    "transformations",
    "attributionApplied",
  ], "rightsUseContext");
  if (
    !Array.isArray(input.transformations) ||
    input.transformations.length > 32 ||
    typeof input.attributionApplied !== "boolean"
  ) {
    return invalid("rightsUseContext is invalid.");
  }
  const transformations = input.transformations
    .map((item) => text(item, "rightsUseContext transformation"))
    .sort();
  if (new Set(transformations).size !== transformations.length) {
    return invalid("rightsUseContext transformations must be unique.");
  }
  return freeze({
    platform: text(input.platform, "rightsUseContext platform"),
    territory: text(input.territory, "rightsUseContext territory"),
    transformations: freeze(transformations),
    attributionApplied: input.attributionApplied,
  });
}

function canonical(value: CanonicalValue): string {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? JSON.stringify(value)
      : invalid("canonical numbers must be finite.");
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  return `{${Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
    .join(",")}}`;
}

function hash(value: CanonicalValue): string {
  return createHash("sha256")
    .update(canonical(value), "utf8")
    .digest("hex");
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function rightsRef(
  value: unknown,
  field: string,
): ResolvedAssetRightsRefV1 {
  const input = record(
    value,
    ["rightsDecisionId", "rightsDecisionHash"],
    field,
  );
  return freeze({
    rightsDecisionId: text(input.rightsDecisionId, `${field} id`),
    rightsDecisionHash: sha256(input.rightsDecisionHash, `${field} hash`),
  });
}

function assetRef(value: unknown): ResolvedAssetRefV1 {
  const input = record(value, [
    "assetId",
    "assetVersionId",
    "assetSha256",
    "rightsDecisionId",
    "rightsDecisionHash",
    "derivativeParent",
  ], "asset");
  let derivativeParent: ResolvedAssetRefV1["derivativeParent"] = null;
  if (input.derivativeParent !== null) {
    const parent = record(input.derivativeParent, [
      "parentAssetId",
      "parentAssetVersionId",
      "parentAssetSha256",
    ], "derivativeParent");
    derivativeParent = freeze({
      parentAssetId: text(parent.parentAssetId, "parentAssetId"),
      parentAssetVersionId: text(
        parent.parentAssetVersionId,
        "parentAssetVersionId",
      ),
      parentAssetSha256: sha256(
        parent.parentAssetSha256,
        "parentAssetSha256",
      ),
    });
  }
  return freeze({
    assetId: text(input.assetId, "assetId"),
    assetVersionId: text(input.assetVersionId, "assetVersionId"),
    assetSha256: sha256(input.assetSha256, "assetSha256"),
    ...rightsRef({
      rightsDecisionId: input.rightsDecisionId,
      rightsDecisionHash: input.rightsDecisionHash,
    }, "render-plan rights authority"),
    derivativeParent,
  });
}

function selection(
  value: unknown,
  expectedPosition: number,
): ResolvedAssetSelectionV1 {
  const input = record(value, [
    "association",
    "outcome",
    "reasonCode",
    "searchAuthority",
    "asset",
  ], "selection");
  const associationInput = record(input.association, [
    "kind",
    "scriptUnitId",
    "position",
    "selectionAuthorityId",
    "usageSlot",
    "visualIntentHash",
  ], "association");
  const position = positive(associationInput.position, "position");
  const selectionAuthorityId = text(
    associationInput.selectionAuthorityId,
    "selectionAuthorityId",
  );
  if (
    associationInput.kind !== "SCRIPT_UNIT" ||
    associationInput.usageSlot !== "primary" ||
    position !== expectedPosition ||
    selectionAuthorityId !==
      `scene-v1-${String(position).padStart(6, "0")}`
  ) {
    return invalid("association does not match its canonical ScriptUnit position.");
  }
  const association = freeze({
    kind: "SCRIPT_UNIT" as const,
    scriptUnitId: text(associationInput.scriptUnitId, "scriptUnitId"),
    position,
    selectionAuthorityId,
    usageSlot: "primary" as const,
    visualIntentHash: sha256(
      associationInput.visualIntentHash,
      "visualIntentHash",
    ),
  });
  if (input.outcome === "TEMPLATE_ONLY") {
    if (
      input.reasonCode !== "NO_ELIGIBLE_ASSET" ||
      input.searchAuthority !== null ||
      input.asset !== null
    ) {
      return invalid("TEMPLATE_ONLY selection evidence is inconsistent.");
    }
    return freeze({
      association,
      outcome: "TEMPLATE_ONLY" as const,
      reasonCode: "NO_ELIGIBLE_ASSET" as const,
      searchAuthority: null,
      asset: null,
    });
  }
  if (
    input.outcome !== "ASSET" ||
    input.reasonCode !== null ||
    input.searchAuthority === null ||
    input.asset === null
  ) {
    return invalid("ASSET selection evidence is inconsistent.");
  }
  return freeze({
    association,
    outcome: "ASSET" as const,
    reasonCode: null,
    searchAuthority: rightsRef(
      input.searchAuthority,
      "search rights authority",
    ),
    asset: assetRef(input.asset),
  });
}

function resolvedStoryboard(value: unknown, selections: readonly ResolvedAssetSelectionV1[]): ResolvedStoryboardV1 {
  const raw = record(value, ["storyboardHash", "units"], "resolved storyboard");
  if (!Array.isArray(raw.units) || raw.units.length !== selections.length ||
      Object.keys(raw.units).length !== raw.units.length) {
    return invalid("resolved storyboard must cover every selected unit.");
  }
  const units = raw.units.map((value: unknown, index: number): ResolvedStoryboardUnitV1 => {
    const unit = record(value, ["scene", "shots"], "resolved storyboard unit");
    const scene = normalizeRenderPlanStoryboardSceneV1(unit.scene);
    if (!Array.isArray(unit.shots) || unit.shots.length !== scene.shots.length ||
        Object.keys(unit.shots).length !== unit.shots.length) {
      return invalid("resolved storyboard must cover every reviewed shot.");
    }
    const shots = unit.shots.map((value: unknown): ResolvedStoryboardShotV1 => {
      const shot = record(value, ["asset", "searchAuthority"], "resolved storyboard shot");
      const asset = assetRef(shot.asset);
      if (asset.derivativeParent !== null) return invalid("storyboard shots require exact original assets.");
      return freeze({ asset, searchAuthority: rightsRef(shot.searchAuthority, "storyboard search authority") });
    });
    const primary = selections[index];
    if (primary?.outcome !== "ASSET" ||
        JSON.stringify(primary.asset) !== JSON.stringify(shots[0]?.asset) ||
        JSON.stringify(primary.searchAuthority) !== JSON.stringify(shots[0]?.searchAuthority)) {
      return invalid("a storyboard unit must retain its first shot as the primary selection.");
    }
    return freeze({ scene, shots: freeze(shots) });
  });
  return freeze({ storyboardHash: sha256(raw.storyboardHash, "storyboardHash"), units: freeze(units) });
}

export function createResolvedAssetsOutputV1(
  input: CreateResolvedAssetsOutputV1Input,
): ResolvedAssetsOutputV1 {
  if (
    !Array.isArray(input.selections) ||
    input.selections.length < 1 ||
    input.selections.length > 1_000 ||
    Object.keys(input.selections).length !== input.selections.length
  ) {
    return invalid("selections must be a bounded non-sparse array.");
  }
  const selections = freeze(input.selections.map((item, index) => selection(item, index + 1)));
  const normalized = {
    schemaVersion: "resolved-assets.v1" as const,
    stepRunId: text(input.stepRunId, "stepRunId"),
    workflowRunId: text(input.workflowRunId, "workflowRunId"),
    workspaceId: text(input.workspaceId, "workspaceId"),
    productionRunId: text(input.productionRunId, "productionRunId"),
    channelProfileId: text(input.channelProfileId, "channelProfileId"),
    scriptVersionId: text(input.scriptVersionId, "scriptVersionId"),
    scriptOutputHash: sha256(input.scriptOutputHash, "scriptOutputHash"),
    evaluatedAt: instant(input.evaluatedAt, "evaluatedAt"),
    rightsUseContext: rightsUseContext(input.rightsUseContext),
    selections,
    ...(input.storyboard === undefined ? {} : { storyboard: resolvedStoryboard(input.storyboard, selections) }),
  };
  const output = {
    ...normalized,
    contentHash: hash(normalized as unknown as CanonicalValue),
  };
  if (
    Buffer.byteLength(canonical(output as unknown as CanonicalValue), "utf8") >
    resolvedAssetsMaxSnapshotBytesV1
  ) {
    return invalid("snapshot exceeds the 524288-byte durable bound.");
  }
  return freeze(output);
}

export function rehydrateResolvedAssetsOutputV1(
  value: unknown,
): ResolvedAssetsOutputV1 {
  const hasStoryboard = value !== null && typeof value === "object" && Object.hasOwn(value, "storyboard");
  const input = record(value, [
    "schemaVersion",
    "stepRunId",
    "workflowRunId",
    "workspaceId",
    "productionRunId",
    "channelProfileId",
    "scriptVersionId",
    "scriptOutputHash",
    "evaluatedAt",
    "rightsUseContext",
    "selections",
    ...(hasStoryboard ? ["storyboard"] : []),
    "contentHash",
  ], "snapshot");
  if (input.schemaVersion !== "resolved-assets.v1") {
    return invalid("schemaVersion is unsupported.");
  }
  const normalized = createResolvedAssetsOutputV1({
    stepRunId: input.stepRunId as string,
    workflowRunId: input.workflowRunId as string,
    workspaceId: input.workspaceId as string,
    productionRunId: input.productionRunId as string,
    channelProfileId: input.channelProfileId as string,
    scriptVersionId: input.scriptVersionId as string,
    scriptOutputHash: input.scriptOutputHash as string,
    evaluatedAt: input.evaluatedAt as string,
    rightsUseContext:
      input.rightsUseContext as ResolvedAssetsOutputV1["rightsUseContext"],
    selections: input.selections as readonly ResolvedAssetSelectionV1[],
    ...(hasStoryboard ? { storyboard: input.storyboard as ResolvedStoryboardV1 } : {}),
  });
  if (normalized.contentHash !== input.contentHash) {
    return invalid("contentHash does not match the immutable snapshot.");
  }
  return normalized;
}

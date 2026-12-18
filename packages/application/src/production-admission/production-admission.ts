import { createHash } from "node:crypto";
import type { Readable } from "node:stream";

import {
  assertRightsDecisionAllowsUse,
  type RightsUseContextV1,
  type RightsUsePurpose,
} from "@mediapilot/domain";

import type {
  AssetCatalogReader,
  AssetCatalogVersionV1,
  ListAssetCatalogVersionsInput,
} from "../media-production/production-media-authorities.js";
import type {
  ObjectStorageHeadResult,
} from "../object-storage/object-storage.js";
import {
  productionThumbnailSourceMaximumBytesV1,
} from "../thumbnail/production-thumbnail-storage.js";

export const productionAdmissionReasonCodes = Object.freeze([
  "ADMISSION_CONTEXT_MISSING",
  "ADMISSION_CHANNEL_NOT_ACTIVE",
  "ADMISSION_FROZEN_AUTHORITIES_NOT_CURRENT",
  "ADMISSION_FROZEN_AUTHORITY_NOT_PUBLISHED",
  "ADMISSION_WORKFLOW_NOT_PUBLISHED",
  "ADMISSION_SCRIPT_PROMPT_NOT_PUBLISHED",
  "ADMISSION_PRESENTATION_PROFILE_MISSING",
  "ADMISSION_PRESENTATION_PROFILE_AMBIGUOUS",
  "ADMISSION_PRESENTATION_PROFILE_SCOPE_MISMATCH",
  "ADMISSION_TEMPLATE_ONLY_NOT_ALLOWED",
  "ADMISSION_ELIGIBLE_IMAGE_MISSING",
  "ADMISSION_IMAGE_TOO_LARGE",
  "ADMISSION_IMAGE_INGESTION_INVALID",
  "ADMISSION_ASSET_RIGHT_MISSING",
  "ADMISSION_ASSET_RIGHT_AMBIGUOUS",
  "ADMISSION_ASSET_RIGHT_INVALID",
  "ADMISSION_ASSET_RIGHT_EXPIRED",
  "ADMISSION_ASSET_RIGHT_NOT_YET_VALID",
  "ADMISSION_IMAGE_STORAGE_UNREADABLE",
  "ADMISSION_IMAGE_STORAGE_IDENTITY_MISMATCH",
  "ADMISSION_READINESS_UNKNOWN",
  "ADMISSION_READINESS_NOT_READY",
  "ADMISSION_REPOSITORY_EVIDENCE_INVALID",
] as const);

export type ProductionAdmissionReasonCode =
  (typeof productionAdmissionReasonCodes)[number];

export interface ProductionAdmissionReason {
  readonly code: ProductionAdmissionReasonCode;
  readonly subject: string;
}

export interface ProductionAdmissionPresentationProfile {
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly status: string;
  readonly rightsUseContext: RightsUseContextV1;
}

export interface ProductionAdmissionAuthoritySnapshot {
  readonly kickoffReceiptId: string;
  readonly workspaceId: string;
  readonly channelProfileId: string;
  readonly strategyVersionId: string;
  readonly templateVersionId: string;
  readonly channelStatus: string;
  readonly currentStrategyVersionId: string | null;
  readonly currentTemplateVersionId: string | null;
  readonly strategyStatus: string | null;
  readonly templateStatus: string | null;
  readonly exactPublishedWorkflowCount: number;
  readonly exactPublishedScriptPromptCount: number;
  readonly presentationProfiles:
    readonly ProductionAdmissionPresentationProfile[];
}

export interface ProductionAdmissionAuthorityQuery {
  readonly kickoffReceiptId: string;
  readonly workflow: Readonly<{
    readonly definitionId: string;
    readonly key: string;
    readonly version: number;
    readonly contentHash: string;
    readonly graph: unknown;
  }>;
  readonly scriptPrompt: Readonly<{
    readonly key: string;
    readonly version: number;
  }>;
}

export interface ProductionAdmissionAuthorityReader {
  load(
    input: ProductionAdmissionAuthorityQuery,
  ): Promise<ProductionAdmissionAuthoritySnapshot | null>;
}

export interface ProductionAdmissionAssetCatalog
  extends AssetCatalogReader {
  findExactProvisionedVersion(input: Readonly<{
    readonly workspaceId: string;
    readonly channelProfileId: string;
    readonly assetVersionId: string;
    readonly useContext:
      ListAssetCatalogVersionsInput["rightsUseContext"];
  }>): Promise<AssetCatalogVersionV1 | null>;
}

export interface ProductionAdmissionObjectReader {
  head(objectKey: string): Promise<ObjectStorageHeadResult>;
  download(objectKey: string): Promise<Readable>;
}

export interface ProductionAdmissionReadinessSnapshot {
  readonly ready: boolean;
  readonly dependencies: readonly Readonly<{
    readonly name: string;
    readonly ready: boolean;
  }>[];
}

export interface ProductionAdmissionReadiness {
  inspect(): Promise<ProductionAdmissionReadinessSnapshot>;
}

export interface ProductionAdmissionPolicy {
  readonly rightsUseContext: RightsUseContextV1;
  readonly maximumCatalogVersions: number;
  readonly requiredReadinessDependencies: readonly string[];
  readonly workflow: ProductionAdmissionAuthorityQuery["workflow"];
  readonly scriptPrompt: ProductionAdmissionAuthorityQuery["scriptPrompt"];
}

export interface ProductionAdmissionInput {
  readonly kickoffReceiptId: string;
}

export type ProductionAdmissionDecision =
  | Readonly<{
      readonly decision: "ALLOW";
      readonly workspaceId: string;
      readonly channelProfileId: string;
      readonly admittedAssetVersionId: string;
      readonly evaluatedAt: string;
      readonly reasons: readonly [];
    }>
  | Readonly<{
      readonly decision: "BLOCK";
      readonly workspaceId: string | null;
      readonly channelProfileId: string | null;
      readonly admittedAssetVersionId: null;
      readonly evaluatedAt: string;
      readonly reasons: readonly ProductionAdmissionReason[];
    }>;

export interface ProductionAdmissionGate {
  assert(input: ProductionAdmissionInput): Promise<void>;
}

export class ProductionAdmissionError extends Error {
  public readonly code = "PRODUCTION_ADMISSION_FAILED" as const;
  public readonly details: Readonly<{
    reasons: readonly ProductionAdmissionReason[];
  }>;

  public constructor(decision: Extract<ProductionAdmissionDecision, { decision: "BLOCK" }>) {
    super("Production admission failed closed.");
    this.name = "ProductionAdmissionError";
    this.details = Object.freeze({ reasons: decision.reasons });
  }
}

const requiredRights = Object.freeze([
  "SEARCH",
  "RENDER_PLAN_FREEZE",
  "THUMBNAIL_COMPOSITION",
] as const satisfies readonly RightsUsePurpose[]);
const maximumReasons = 32;

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value as Readonly<Record<string, unknown>>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
    .join(",")}}`;
}

function reason(
  code: ProductionAdmissionReasonCode,
  subject: string,
): ProductionAdmissionReason {
  const bounded = /^[A-Za-z0-9._:-]{1,128}$/u.test(subject)
    ? subject
    : "redacted";
  return Object.freeze({ code, subject: bounded });
}

function addReasons(
  target: ProductionAdmissionReason[],
  additions: readonly ProductionAdmissionReason[],
): void {
  for (const addition of additions) {
    if (target.length >= maximumReasons) return;
    if (!target.some((item) =>
      item.code === addition.code && item.subject === addition.subject
    )) target.push(addition);
  }
}

function validInstant(value: string): number | null {
  const instant = Date.parse(value);
  return Number.isFinite(instant) && new Date(instant).toISOString() === value
    ? instant
    : null;
}

function validIngestion(version: AssetCatalogVersionV1): boolean {
  const ingestion = version.ingestionDecision;
  return ingestion !== null &&
    ingestion.assetVersionId === version.assetVersionId &&
    ingestion.workspaceId === version.asset.workspaceId &&
    ingestion.assetType === "IMAGE" &&
    ingestion.status === "APPROVED" &&
    ingestion.usable &&
    ingestion.sha256 === version.asset.metadata.sha256 &&
    ingestion.sizeBytes === version.asset.metadata.sizeBytes &&
    ingestion.detectedMimeType === version.asset.metadata.mimeType &&
    ingestion.destinationObjectKey === version.asset.metadata.objectKey;
}

function rightsReasons(
  version: AssetCatalogVersionV1,
  snapshot: ProductionAdmissionAuthoritySnapshot,
  policy: ProductionAdmissionPolicy,
  evaluatedAt: string,
): readonly ProductionAdmissionReason[] {
  const failures: ProductionAdmissionReason[] = [];
  const evaluationMs = Date.parse(evaluatedAt);
  for (const purpose of requiredRights) {
    const matchingPurpose = version.rightsDecisions.filter(
      (decision) => decision.usePurpose === purpose,
    );
    if (matchingPurpose.length === 0) {
      failures.push(reason("ADMISSION_ASSET_RIGHT_MISSING", purpose));
      continue;
    }
    if (matchingPurpose.length !== 1) {
      failures.push(reason("ADMISSION_ASSET_RIGHT_AMBIGUOUS", purpose));
      continue;
    }
    const decision = matchingPurpose[0]!;
    if (
      decision.assetId !== version.asset.id ||
      decision.assetVersionId !== version.assetVersionId ||
      decision.assetSha256 !== version.asset.metadata.sha256 ||
      decision.workspaceId !== snapshot.workspaceId ||
      decision.channelProfileId !== snapshot.channelProfileId ||
      canonical(decision.useContext) !== canonical(policy.rightsUseContext)
    ) {
      failures.push(reason("ADMISSION_ASSET_RIGHT_INVALID", purpose));
      continue;
    }
    const validFrom = validInstant(decision.validFrom);
    const validUntil = decision.validUntil === null
      ? null
      : validInstant(decision.validUntil);
    if (validFrom === null || (decision.validUntil !== null && validUntil === null)) {
      failures.push(reason("ADMISSION_ASSET_RIGHT_INVALID", purpose));
      continue;
    }
    if (evaluationMs < validFrom) {
      failures.push(reason("ADMISSION_ASSET_RIGHT_NOT_YET_VALID", purpose));
      continue;
    }
    if (validUntil !== null && evaluationMs >= validUntil) {
      failures.push(reason("ADMISSION_ASSET_RIGHT_EXPIRED", purpose));
      continue;
    }
    try {
      assertRightsDecisionAllowsUse({
        decision,
        assetVersionId: version.assetVersionId,
        workspaceId: snapshot.workspaceId,
        channelProfileId: snapshot.channelProfileId,
        usePurpose: purpose,
        useContext: policy.rightsUseContext,
        at: evaluatedAt,
      });
    } catch {
      failures.push(reason("ADMISSION_ASSET_RIGHT_INVALID", purpose));
    }
  }
  return failures;
}

async function storageReasons(
  storage: ProductionAdmissionObjectReader,
  version: AssetCatalogVersionV1,
): Promise<readonly ProductionAdmissionReason[]> {
  const expected = version.asset.metadata;
  let headed: ObjectStorageHeadResult;
  try {
    headed = await storage.head(expected.objectKey);
  } catch {
    return [reason("ADMISSION_IMAGE_STORAGE_UNREADABLE", version.assetVersionId)];
  }
  if (!headed.exists) {
    return [reason("ADMISSION_IMAGE_STORAGE_UNREADABLE", version.assetVersionId)];
  }
  const object = headed.object;
  if (
    object.objectKey !== expected.objectKey ||
    object.mimeType !== expected.mimeType ||
    object.sizeBytes !== expected.sizeBytes ||
    object.sha256 !== expected.sha256 ||
    object.metadata["artifact-id"] !== version.assetVersionId ||
    object.metadata["generation-key"] !== `original-${version.assetVersionId}` ||
    object.metadata.sha256 !== expected.sha256
  ) return [reason("ADMISSION_IMAGE_STORAGE_IDENTITY_MISMATCH", version.assetVersionId)];

  let stream: Readable;
  try {
    stream = await storage.download(expected.objectKey);
  } catch {
    return [reason("ADMISSION_IMAGE_STORAGE_UNREADABLE", version.assetVersionId)];
  }
  const digest = createHash("sha256");
  let size = 0;
  try {
    for await (const chunk of stream) {
      const chunkBytes = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk as Uint8Array);
      size += chunkBytes.byteLength;
      if (size > expected.sizeBytes) {
        return [reason("ADMISSION_IMAGE_STORAGE_IDENTITY_MISMATCH", version.assetVersionId)];
      }
      digest.update(chunkBytes);
    }
  } catch {
    return [reason("ADMISSION_IMAGE_STORAGE_UNREADABLE", version.assetVersionId)];
  }
  if (size !== expected.sizeBytes || digest.digest("hex") !== expected.sha256) {
    return [reason("ADMISSION_IMAGE_STORAGE_IDENTITY_MISMATCH", version.assetVersionId)];
  }
  return [];
}

export class ProductionAdmission implements ProductionAdmissionGate {
  public constructor(
    private readonly authorities: ProductionAdmissionAuthorityReader,
    private readonly catalog: ProductionAdmissionAssetCatalog,
    private readonly storage: ProductionAdmissionObjectReader,
    private readonly readiness: ProductionAdmissionReadiness,
    private readonly policy: ProductionAdmissionPolicy,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (
      !Number.isSafeInteger(policy.maximumCatalogVersions) ||
      policy.maximumCatalogVersions < 1 ||
      policy.maximumCatalogVersions > 100 ||
      policy.requiredReadinessDependencies.length < 1 ||
      new Set(policy.requiredReadinessDependencies).size !==
        policy.requiredReadinessDependencies.length
    ) throw new Error("Production admission policy is invalid.");
  }

  public async assert(input: ProductionAdmissionInput): Promise<void> {
    const decision = await this.evaluate(input);
    if (decision.decision === "BLOCK") throw new ProductionAdmissionError(decision);
  }

  public async evaluate(
    input: ProductionAdmissionInput,
  ): Promise<ProductionAdmissionDecision> {
    const evaluatedAtDate = this.now();
    if (!Number.isFinite(evaluatedAtDate.getTime())) {
      throw new Error("Production admission clock is invalid.");
    }
    const evaluatedAt = evaluatedAtDate.toISOString();
    let latestEvaluatedAt = evaluatedAt;
    const kickoffReceiptId = input.kickoffReceiptId.trim();
    let snapshot: ProductionAdmissionAuthoritySnapshot | null;
    try {
      snapshot = await this.authorities.load({
        kickoffReceiptId,
        workflow: this.policy.workflow,
        scriptPrompt: this.policy.scriptPrompt,
      });
    } catch {
      return this.block(null, evaluatedAt, [
        reason("ADMISSION_REPOSITORY_EVIDENCE_INVALID", "authorities"),
      ]);
    }
    if (snapshot === null) {
      return this.block(null, evaluatedAt, [
        reason("ADMISSION_CONTEXT_MISSING", "kickoff-receipt"),
      ]);
    }
    const failures: ProductionAdmissionReason[] = [];
    if (
      snapshot.kickoffReceiptId !== kickoffReceiptId ||
      snapshot.workspaceId.trim() === "" ||
      snapshot.channelProfileId.trim() === ""
    ) addReasons(failures, [reason("ADMISSION_REPOSITORY_EVIDENCE_INVALID", "kickoff-scope")]);
    if (snapshot.channelStatus !== "ACTIVE") {
      addReasons(failures, [reason("ADMISSION_CHANNEL_NOT_ACTIVE", "channel")]);
    }
    if (
      snapshot.currentStrategyVersionId !== snapshot.strategyVersionId ||
      snapshot.currentTemplateVersionId !== snapshot.templateVersionId
    ) addReasons(failures, [reason("ADMISSION_FROZEN_AUTHORITIES_NOT_CURRENT", "channel")]);
    if (
      snapshot.strategyStatus !== "PUBLISHED" ||
      snapshot.templateStatus !== "PUBLISHED"
    ) addReasons(failures, [reason("ADMISSION_FROZEN_AUTHORITY_NOT_PUBLISHED", "strategy-template")]);
    if (snapshot.exactPublishedWorkflowCount !== 1) {
      addReasons(failures, [reason("ADMISSION_WORKFLOW_NOT_PUBLISHED", "pre-s11-v2")]);
    }
    if (snapshot.exactPublishedScriptPromptCount !== 1) {
      addReasons(failures, [reason("ADMISSION_SCRIPT_PROMPT_NOT_PUBLISHED", "script-v6")]);
    }
    if (snapshot.presentationProfiles.length === 0) {
      addReasons(failures, [reason("ADMISSION_PRESENTATION_PROFILE_MISSING", "thumbnail")]);
    } else if (snapshot.presentationProfiles.length !== 1) {
      addReasons(failures, [reason("ADMISSION_PRESENTATION_PROFILE_AMBIGUOUS", "thumbnail")]);
    } else {
      const profile = snapshot.presentationProfiles[0]!;
      if (
        profile.workspaceId !== snapshot.workspaceId ||
        profile.channelProfileId !== snapshot.channelProfileId ||
        profile.status !== "PUBLISHED" ||
        canonical(profile.rightsUseContext) !== canonical(this.policy.rightsUseContext)
      ) addReasons(failures, [reason("ADMISSION_PRESENTATION_PROFILE_SCOPE_MISMATCH", "thumbnail")]);
    }

    try {
      const readiness = await this.readiness.inspect();
      if (
        typeof readiness.ready !== "boolean" ||
        !Array.isArray(readiness.dependencies)
      ) throw new Error("invalid readiness snapshot");
      const byName = new Map<string, boolean>();
      let malformed = false;
      for (const dependency of readiness.dependencies) {
        if (
          typeof dependency.name !== "string" ||
          !/^[A-Za-z0-9._:-]{1,128}$/u.test(dependency.name) ||
          typeof dependency.ready !== "boolean" ||
          byName.has(dependency.name)
        ) malformed = true;
        else byName.set(dependency.name, dependency.ready);
      }
      if (malformed) throw new Error("invalid readiness dependencies");
      for (const dependency of this.policy.requiredReadinessDependencies) {
        const state = byName.get(dependency);
        if (state === undefined) {
          addReasons(failures, [reason("ADMISSION_READINESS_UNKNOWN", dependency)]);
        } else if (!state) {
          addReasons(failures, [reason("ADMISSION_READINESS_NOT_READY", dependency)]);
        }
      }
      if (!readiness.ready && !failures.some((item) =>
        item.code === "ADMISSION_READINESS_NOT_READY" ||
        item.code === "ADMISSION_READINESS_UNKNOWN"
      )) addReasons(failures, [reason("ADMISSION_READINESS_NOT_READY", "runtime")]);
    } catch {
      addReasons(failures, [reason("ADMISSION_READINESS_UNKNOWN", "runtime")]);
    }
    if (failures.length > 0) return this.block(snapshot, evaluatedAt, failures);

    let versions: readonly AssetCatalogVersionV1[];
    try {
      versions = await this.catalog.listKnownVersions({
        workspaceId: snapshot.workspaceId,
        channelProfileId: snapshot.channelProfileId,
        rightsUseContext: this.policy.rightsUseContext,
        maximumVersions: this.policy.maximumCatalogVersions + 1,
        maximumRightsDecisionsPerScope: 2,
      });
    } catch {
      return this.block(snapshot, evaluatedAt, [
        reason("ADMISSION_REPOSITORY_EVIDENCE_INVALID", "asset-catalog"),
      ]);
    }
    if (versions.length === 0) {
      return this.block(snapshot, evaluatedAt, [
        reason("ADMISSION_TEMPLATE_ONLY_NOT_ALLOWED", "asset-resolution"),
      ]);
    }
    if (
      versions.length > this.policy.maximumCatalogVersions ||
      new Set(versions.map((version) => version.assetVersionId)).size !== versions.length
    ) return this.block(snapshot, evaluatedAt, [
      reason("ADMISSION_REPOSITORY_EVIDENCE_INVALID", "asset-catalog"),
    ]);

    const images = versions.filter((version) => version.asset.assetType === "IMAGE");
    if (images.length === 0) return this.block(snapshot, evaluatedAt, [
      reason("ADMISSION_ELIGIBLE_IMAGE_MISSING", "asset-catalog"),
    ]);
    const candidateFailures: ProductionAdmissionReason[] = [];
    for (const listed of images) {
      let version: AssetCatalogVersionV1 | null;
      try {
        version = await this.catalog.findExactProvisionedVersion({
          workspaceId: snapshot.workspaceId,
          channelProfileId: snapshot.channelProfileId,
          assetVersionId: listed.assetVersionId,
          useContext: this.policy.rightsUseContext,
        });
      } catch {
        addReasons(candidateFailures, [reason("ADMISSION_REPOSITORY_EVIDENCE_INVALID", listed.assetVersionId)]);
        continue;
      }
      if (
        version === null ||
        version.assetVersionId !== listed.assetVersionId ||
        version.asset.id !== listed.asset.id ||
        version.asset.workspaceId !== snapshot.workspaceId ||
        version.asset.metadata.sha256 !== listed.asset.metadata.sha256 ||
        !version.provenanceComplete ||
        !version.asset.metadata.objectKey.startsWith(
          `workspaces/${snapshot.workspaceId}/assets/${version.asset.id}/`,
        ) ||
        !["image/png", "image/jpeg", "image/webp"].includes(version.asset.metadata.mimeType) ||
        version.asset.metadata.dimensions === null
      ) {
        addReasons(candidateFailures, [reason("ADMISSION_ELIGIBLE_IMAGE_MISSING", listed.assetVersionId)]);
        continue;
      }
      if (version.asset.metadata.sizeBytes > productionThumbnailSourceMaximumBytesV1) {
        addReasons(candidateFailures, [reason("ADMISSION_IMAGE_TOO_LARGE", listed.assetVersionId)]);
        continue;
      }
      if (!validIngestion(version)) {
        addReasons(candidateFailures, [reason("ADMISSION_IMAGE_INGESTION_INVALID", listed.assetVersionId)]);
        continue;
      }
      const legalFailures = rightsReasons(version, snapshot, this.policy, evaluatedAt);
      if (legalFailures.length > 0) {
        addReasons(candidateFailures, legalFailures);
        continue;
      }
      const physicalFailures = await storageReasons(this.storage, version);
      if (physicalFailures.length > 0) {
        addReasons(candidateFailures, physicalFailures);
        continue;
      }
      const finalEvaluationDate = this.now();
      if (!Number.isFinite(finalEvaluationDate.getTime())) {
        return this.block(snapshot, evaluatedAt, [
          reason("ADMISSION_REPOSITORY_EVIDENCE_INVALID", "clock"),
        ]);
      }
      const finalEvaluatedAt = finalEvaluationDate.toISOString();
      latestEvaluatedAt = finalEvaluatedAt;
      const finalLegalFailures = rightsReasons(
        version,
        snapshot,
        this.policy,
        finalEvaluatedAt,
      );
      if (finalLegalFailures.length > 0) {
        addReasons(candidateFailures, finalLegalFailures);
        continue;
      }
      return Object.freeze({
        decision: "ALLOW",
        workspaceId: snapshot.workspaceId,
        channelProfileId: snapshot.channelProfileId,
        admittedAssetVersionId: version.assetVersionId,
        evaluatedAt: finalEvaluatedAt,
        reasons: Object.freeze([]) as readonly [],
      });
    }
    return this.block(snapshot, latestEvaluatedAt, candidateFailures.length > 0
      ? candidateFailures
      : [reason("ADMISSION_ELIGIBLE_IMAGE_MISSING", "asset-catalog")]);
  }

  private block(
    snapshot: ProductionAdmissionAuthoritySnapshot | null,
    evaluatedAt: string,
    reasons: readonly ProductionAdmissionReason[],
  ): Extract<ProductionAdmissionDecision, { decision: "BLOCK" }> {
    return Object.freeze({
      decision: "BLOCK",
      workspaceId: snapshot?.workspaceId ?? null,
      channelProfileId: snapshot?.channelProfileId ?? null,
      admittedAssetVersionId: null,
      evaluatedAt,
      reasons: Object.freeze(reasons.slice(0, maximumReasons)),
    });
  }
}

import {
  assetRetentionPolicyV1,
  createAssetGcDryRunV1,
  type AssetGcCandidateV1,
  type AssetGcDryRunV1,
  type AssetGcObjectSnapshotV1,
  type AssetGcObjectV1,
  type AssetGcReasonCode,
  type AssetRetentionPolicyV1,
} from "@mediapilot/domain";

export const assetGcErrorCodes = Object.freeze([
  "ASSET_GC_APPLY_DISABLED",
  "ASSET_GC_RUN_NOT_FOUND",
  "ASSET_GC_RUN_MISMATCH",
  "ASSET_GC_RECONCILIATION_REQUIRED",
  "ASSET_GC_INTEGRITY_CONFLICT",
] as const);

export type AssetGcErrorCode = (typeof assetGcErrorCodes)[number];

export class AssetGcError extends Error {
  public constructor(public readonly code: AssetGcErrorCode, message: string) {
    super(message);
    this.name = "AssetGcError";
  }
}

export interface ListAssetGcSnapshotsInput {
  readonly workspaceId: string;
  readonly cutoffAt: string;
  readonly limit: 100;
}

export interface PrepareAssetGcCandidateInput {
  readonly workspaceId: string;
  readonly runId: string;
  readonly reportHash: string;
  readonly candidate: AssetGcCandidateV1;
  readonly policy: AssetRetentionPolicyV1;
  readonly occurredAt: string;
}

export type PrepareAssetGcCandidateResult =
  | Readonly<{ outcome: "PREPARED"; object: AssetGcObjectV1 }>
  | Readonly<{ outcome: "SKIPPED"; reason: string }>
  | Readonly<{ outcome: "ALREADY_DELETED"; objectId: string }>
  | Readonly<{ outcome: "INTEGRITY_CONFLICT"; reason: string }>;

export interface FinalizeAssetGcCandidateInput {
  readonly workspaceId: string;
  readonly runId: string;
  readonly candidateIdentity: string;
  readonly objectId: string;
  readonly occurredAt: string;
  readonly reconciled: boolean;
}

export interface MarkAssetGcCandidateInput {
  readonly workspaceId: string;
  readonly runId: string;
  readonly candidateIdentity: string;
  readonly objectId: string;
  readonly occurredAt: string;
  readonly reason: string;
}

export interface AssetGcRepository {
  listSnapshots(input: ListAssetGcSnapshotsInput): Promise<readonly AssetGcObjectSnapshotV1[]>;
  readSection7Snapshots?(input: ListAssetGcSnapshotsInput): Promise<AssetGcSection7Snapshots>;
  recordDryRun(report: AssetGcDryRunV1): Promise<"RECORDED" | "REPLAYED">;
  getDryRun(input: Readonly<{ workspaceId: string; runId: string }>): Promise<AssetGcDryRunV1 | null>;
  prepareCandidate(input: PrepareAssetGcCandidateInput): Promise<PrepareAssetGcCandidateResult>;
  finalizeDeleted(input: FinalizeAssetGcCandidateInput): Promise<void>;
  markReconciliationRequired(input: MarkAssetGcCandidateInput): Promise<void>;
  markIntegrityConflict(input: MarkAssetGcCandidateInput): Promise<void>;
  completeApply(input: Readonly<{
    workspaceId: string;
    runId: string;
    occurredAt: string;
    outcome: "COMPLETED" | "STOPPED_INTEGRITY_CONFLICT" | "RECONCILIATION_REQUIRED";
  }>): Promise<void>;
}

export type AssetGcStorageHeadResult =
  | Readonly<{ status: "FOUND"; sha256: string; sizeBytes: number }>
  | Readonly<{ status: "NOT_FOUND" }>
  | Readonly<{ status: "UNKNOWN" }>;

export type AssetGcStorageDeleteResult =
  | Readonly<{ status: "DELETED" }>
  | Readonly<{ status: "NOT_FOUND" }>
  | Readonly<{ status: "UNKNOWN" }>;

export interface AssetGcObjectStore {
  headExact(input: Readonly<{
    workspaceId: string;
    objectKey: string;
  }>): Promise<AssetGcStorageHeadResult>;
  deleteExact(input: Readonly<{
    workspaceId: string;
    objectKey: string;
    expectedSha256: string;
    expectedSizeBytes: number;
  }>): Promise<AssetGcStorageDeleteResult>;
}

export interface AssetGarbageCollectorOptions {
  readonly policy?: AssetRetentionPolicyV1;
  readonly applyEnabled?: boolean;
}

export interface ApplyAssetGcInput {
  readonly workspaceId: string;
  readonly runId: string;
  readonly reportHash: string;
  readonly activation: "S7_008_EXPLICIT_APPLY";
  readonly occurredAt: string;
}

export interface ApplyAssetGcResult {
  readonly outcome: "COMPLETED" | "STOPPED_INTEGRITY_CONFLICT" | "RECONCILIATION_REQUIRED";
  readonly deleted: number;
  readonly reconciled: number;
  readonly skipped: number;
  readonly stoppedAtCandidateIdentity: string | null;
}

export type AssetGcSection7Facts =
  | Readonly<{ category: "PRODUCTION_RETOUCH_MEDIA"; verifiedPublicationAt: string | null }>
  | Readonly<{ category: "RETAINED_IMAGE"; lastUsedAt: string | null }>
  | Readonly<{ category: "NEVER_RETAINED_MEDIA"; confirmedNeverRetainedAt: string }>
  | Readonly<{ category: "CHANNEL_IDENTITY" | "LIGHTWEIGHT_EVIDENCE" }>;

export interface AssetGcSection7Evidence {
  readonly objectId: string;
  readonly objectContentHash: string;
  readonly facts: AssetGcSection7Facts;
}

export interface AssetGcSection7Master {
  readonly workspaceId: string;
  readonly objectId: string;
  readonly objectContentHash: string;
  readonly registeredAt: string;
  readonly protectionReason: AssetGcReasonCode | null;
}

export interface AssetGcSection7Snapshots {
  readonly snapshots: readonly AssetGcObjectSnapshotV1[];
  readonly masters: readonly AssetGcSection7Master[];
  readonly evidence: readonly AssetGcSection7Evidence[];
}

export interface PreviewAssetGcSection7Input {
  readonly workspaceId: string;
  readonly cutoffAt: string;
  /** Explicit simulation overrides. Omit to use only durable Core evidence. */
  readonly evidence?: readonly AssetGcSection7Evidence[];
}

export interface AssetGcSection7Candidate {
  readonly objectId: string;
  readonly objectContentHash: string;
  readonly disposition: "DEADLINE_REACHED" | "PROTECTED" | "REVIEW";
  readonly earliestReviewAt: string | null;
  readonly reasonCode: AssetGcReasonCode
    | "GC_SECTION7_DEADLINE_REACHED"
    | "GC_SECTION7_EVIDENCE_INCOMPLETE"
    | "GC_SECTION7_PUBLICATION_UNVERIFIED"
    | "GC_SECTION7_DURABLE_MEDIA";
}

export interface AssetGcSection7Preview {
  readonly schemaVersion: "asset-gc-section-7-preview.v1";
  readonly mode: "PREVIEW_ONLY";
  readonly workspaceId: string;
  readonly cutoffAt: string;
  readonly candidates: readonly AssetGcSection7Candidate[];
}

function canonicalInstant(value: string, field: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || date.toISOString() !== value) {
    throw new AssetGcError("ASSET_GC_RUN_MISMATCH", `${field} must be canonical UTC.`);
  }
  return value;
}

const section7DayMs = 86_400_000;

function section7RetentionDecision(
  object: Readonly<{ contentHash: string; registeredAt: string }>,
  cutoffAt: string,
  evidence: AssetGcSection7Evidence | undefined,
): Pick<AssetGcSection7Candidate, "disposition" | "reasonCode" | "earliestReviewAt"> {
  const unknown = {
    disposition: "REVIEW",
    earliestReviewAt: null,
    reasonCode: "GC_SECTION7_EVIDENCE_INCOMPLETE",
  } as const;
  if (evidence?.objectContentHash !== object.contentHash || object.registeredAt > cutoffAt) return unknown;
  const facts = evidence.facts;
  if (facts.category === "CHANNEL_IDENTITY" || facts.category === "LIGHTWEIGHT_EVIDENCE") {
    return { disposition: "PROTECTED", earliestReviewAt: null, reasonCode: "GC_SECTION7_DURABLE_MEDIA" };
  }
  if (facts.category === "PRODUCTION_RETOUCH_MEDIA" && facts.verifiedPublicationAt === null) {
    return { disposition: "PROTECTED", earliestReviewAt: null, reasonCode: "GC_SECTION7_PUBLICATION_UNVERIFIED" };
  }
  if (facts.category === "NEVER_RETAINED_MEDIA" && facts.confirmedNeverRetainedAt !== cutoffAt) return unknown;

  let anchor: string | null;
  let days = 7;
  switch (facts.category) {
    case "PRODUCTION_RETOUCH_MEDIA":
      anchor = facts.verifiedPublicationAt;
      break;
    case "RETAINED_IMAGE":
      anchor = facts.lastUsedAt;
      days = 90;
      break;
    case "NEVER_RETAINED_MEDIA":
      anchor = object.registeredAt;
      break;
    default:
      return unknown;
  }
  if (typeof anchor !== "string" || anchor < object.registeredAt || anchor > cutoffAt) return unknown;
  const timestamp = Date.parse(anchor);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== anchor) return unknown;
  const earliestReviewAt = new Date(timestamp + days * section7DayMs).toISOString();
  if (cutoffAt < earliestReviewAt) {
    return { disposition: "PROTECTED", earliestReviewAt, reasonCode: "GC_RETENTION_NOT_REACHED" };
  }
  return { disposition: "DEADLINE_REACHED", earliestReviewAt, reasonCode: "GC_SECTION7_DEADLINE_REACHED" };
}

export class AssetGarbageCollector {
  private readonly policy: AssetRetentionPolicyV1;
  private readonly applyEnabled: boolean;

  public constructor(
    private readonly repository: AssetGcRepository,
    private readonly objectStore: AssetGcObjectStore,
    options: AssetGarbageCollectorOptions = {},
  ) {
    this.policy = options.policy ?? assetRetentionPolicyV1;
    this.applyEnabled = options.applyEnabled ?? this.policy.applyEnabledByDefault;
  }

  public async dryRun(input: Readonly<{ workspaceId: string; cutoffAt: string }>): Promise<AssetGcDryRunV1> {
    const snapshots = await this.repository.listSnapshots({
      workspaceId: input.workspaceId,
      cutoffAt: input.cutoffAt,
      limit: this.policy.maxCandidatesPerBatch,
    });
    const report = createAssetGcDryRunV1({
      workspaceId: input.workspaceId,
      cutoffAt: input.cutoffAt,
      snapshots,
      policy: this.policy,
    });
    await this.repository.recordDryRun(report);
    return report;
  }

  /**
   * Section 7 deadlines beside the existing GC safeguards. A preview is never
   * persisted as a V1 dry run and carries no identifiers accepted by APPLY.
   */
  public async previewSection7Retention(input: PreviewAssetGcSection7Input): Promise<AssetGcSection7Preview> {
    const cutoffAt = canonicalInstant(input.cutoffAt, "Asset GC section 7 cutoffAt");
    const request = { workspaceId: input.workspaceId, cutoffAt, limit: this.policy.maxCandidatesPerBatch };
    let source: AssetGcSection7Snapshots;
    if (input.evidence !== undefined) {
      source = { snapshots: await this.repository.listSnapshots(request), masters: [], evidence: input.evidence };
    } else {
      if (this.repository.readSection7Snapshots === undefined) {
        throw new AssetGcError("ASSET_GC_RUN_MISMATCH", "Section 7 requires a durable evidence reader.");
      }
      source = await this.repository.readSection7Snapshots(request);
    }
    const { snapshots, masters } = source;
    if (source.evidence.length > request.limit || snapshots.length + masters.length > request.limit) {
      throw new AssetGcError("ASSET_GC_RUN_MISMATCH", "Section 7 exceeds the GC batch size.");
    }
    const evidence = new Map(source.evidence.map((entry) => [entry.objectId, entry]));
    if (evidence.size !== source.evidence.length) {
      throw new AssetGcError("ASSET_GC_RUN_MISMATCH", "Section 7 evidence must be unique per object.");
    }
    const guardReport = createAssetGcDryRunV1({
      workspaceId: input.workspaceId,
      cutoffAt,
      snapshots,
      policy: this.policy,
    });
    const objects = new Map(snapshots.map(({ object }) => [object.objectId, object]));
    const candidates = guardReport.candidates.map((candidate): AssetGcSection7Candidate => {
      const object = objects.get(candidate.objectId);
      if (object === undefined) throw new AssetGcError("ASSET_GC_RUN_MISMATCH", "Section 7 snapshot is missing.");
      const retention = section7RetentionDecision(object, cutoffAt, evidence.get(object.objectId));
      const guard = candidate.reasons[0]?.code;
      // These V1 decisions only describe the legacy time windows and original review rule.
      const legacyTimingOnly = guard === "GC_RETENTION_NOT_REACHED" || guard === "GC_ORIGINAL_REVIEW_ONLY";
      return Object.freeze({
        objectId: object.objectId,
        objectContentHash: object.contentHash,
        ...retention,
        ...(candidate.decision !== "ELIGIBLE" && guard !== undefined && !legacyTimingOnly
          ? { disposition: "PROTECTED" as const, reasonCode: guard }
          : {}),
      });
    });
    for (const master of masters) {
      if (master.workspaceId !== guardReport.workspaceId || objects.has(master.objectId)) {
        throw new AssetGcError("ASSET_GC_RUN_MISMATCH", "Section 7 objects must be unique and Workspace-scoped.");
      }
      const { objectId, objectContentHash, registeredAt, protectionReason } = master;
      const retention = section7RetentionDecision({ contentHash: objectContentHash, registeredAt }, cutoffAt, evidence.get(objectId));
      candidates.push(Object.freeze({
        objectId,
        objectContentHash,
        ...retention,
        ...(protectionReason === null ? {} : { disposition: "PROTECTED" as const, reasonCode: protectionReason }),
      }));
    }
    if (new Set(candidates.map(({ objectId }) => objectId)).size !== candidates.length) {
      throw new AssetGcError("ASSET_GC_RUN_MISMATCH", "Section 7 objects must be unique and Workspace-scoped.");
    }
    candidates.sort((left, right) => left.objectId.localeCompare(right.objectId));
    return Object.freeze({
      schemaVersion: "asset-gc-section-7-preview.v1",
      mode: "PREVIEW_ONLY",
      workspaceId: guardReport.workspaceId,
      cutoffAt,
      candidates: Object.freeze(candidates),
    });
  }

  public async apply(input: ApplyAssetGcInput): Promise<ApplyAssetGcResult> {
    if (!this.applyEnabled || input.activation !== "S7_008_EXPLICIT_APPLY") {
      throw new AssetGcError("ASSET_GC_APPLY_DISABLED", "Asset GC APPLY is disabled unless explicitly activated.");
    }
    const occurredAt = canonicalInstant(input.occurredAt, "Asset GC apply occurredAt");
    const report = await this.repository.getDryRun({ workspaceId: input.workspaceId, runId: input.runId });
    if (report === null) throw new AssetGcError("ASSET_GC_RUN_NOT_FOUND", "The approved Asset GC dry-run does not exist.");
    if (
      report.workspaceId !== input.workspaceId ||
      report.runId !== input.runId ||
      report.reportHash !== input.reportHash ||
      report.policyHash !== this.policy.contentHash
    ) throw new AssetGcError("ASSET_GC_RUN_MISMATCH", "Asset GC APPLY must match the exact dry-run and policy hash.");

    let deleted = 0;
    let reconciled = 0;
    let skipped = 0;
    for (const candidate of report.candidates) {
      if (candidate.decision !== "ELIGIBLE") continue;
      const prepared = await this.repository.prepareCandidate({
        workspaceId: input.workspaceId,
        runId: report.runId,
        reportHash: report.reportHash,
        candidate,
        policy: this.policy,
        occurredAt,
      });
      if (prepared.outcome === "SKIPPED" || prepared.outcome === "ALREADY_DELETED") {
        skipped += 1;
        continue;
      }
      if (prepared.outcome === "INTEGRITY_CONFLICT") {
        await this.repository.completeApply({ workspaceId: input.workspaceId, runId: report.runId, occurredAt, outcome: "STOPPED_INTEGRITY_CONFLICT" });
        return Object.freeze({ outcome: "STOPPED_INTEGRITY_CONFLICT", deleted, reconciled, skipped, stoppedAtCandidateIdentity: candidate.candidateIdentity });
      }
      const object = prepared.object;
      const head = await this.objectStore.headExact({ workspaceId: input.workspaceId, objectKey: object.objectKey });
      if (head.status === "UNKNOWN") {
        await this.repository.markReconciliationRequired({ workspaceId: input.workspaceId, runId: report.runId, candidateIdentity: candidate.candidateIdentity, objectId: object.objectId, occurredAt, reason: "Object identity could not be reconciled before deletion." });
        await this.repository.completeApply({ workspaceId: input.workspaceId, runId: report.runId, occurredAt, outcome: "RECONCILIATION_REQUIRED" });
        return Object.freeze({ outcome: "RECONCILIATION_REQUIRED", deleted, reconciled, skipped, stoppedAtCandidateIdentity: candidate.candidateIdentity });
      }
      if (head.status === "NOT_FOUND") {
        await this.repository.finalizeDeleted({ workspaceId: input.workspaceId, runId: report.runId, candidateIdentity: candidate.candidateIdentity, objectId: object.objectId, occurredAt, reconciled: true });
        reconciled += 1;
        continue;
      }
      if (head.sha256 !== object.sha256 || head.sizeBytes !== object.sizeBytes) {
        await this.repository.markIntegrityConflict({ workspaceId: input.workspaceId, runId: report.runId, candidateIdentity: candidate.candidateIdentity, objectId: object.objectId, occurredAt, reason: "Object Storage identity differs from the prepared tombstone." });
        await this.repository.completeApply({ workspaceId: input.workspaceId, runId: report.runId, occurredAt, outcome: "STOPPED_INTEGRITY_CONFLICT" });
        return Object.freeze({ outcome: "STOPPED_INTEGRITY_CONFLICT", deleted, reconciled, skipped, stoppedAtCandidateIdentity: candidate.candidateIdentity });
      }
      const removal = await this.objectStore.deleteExact({
        workspaceId: input.workspaceId,
        objectKey: object.objectKey,
        expectedSha256: object.sha256,
        expectedSizeBytes: object.sizeBytes,
      });
      if (removal.status === "UNKNOWN") {
        await this.repository.markReconciliationRequired({ workspaceId: input.workspaceId, runId: report.runId, candidateIdentity: candidate.candidateIdentity, objectId: object.objectId, occurredAt, reason: "Object deletion returned an uncertain result and must be reconciled before retry." });
        await this.repository.completeApply({ workspaceId: input.workspaceId, runId: report.runId, occurredAt, outcome: "RECONCILIATION_REQUIRED" });
        return Object.freeze({ outcome: "RECONCILIATION_REQUIRED", deleted, reconciled, skipped, stoppedAtCandidateIdentity: candidate.candidateIdentity });
      }
      const wasReconciled = removal.status === "NOT_FOUND";
      await this.repository.finalizeDeleted({ workspaceId: input.workspaceId, runId: report.runId, candidateIdentity: candidate.candidateIdentity, objectId: object.objectId, occurredAt, reconciled: wasReconciled });
      if (wasReconciled) reconciled += 1;
      else deleted += 1;
    }
    await this.repository.completeApply({ workspaceId: input.workspaceId, runId: report.runId, occurredAt, outcome: "COMPLETED" });
    return Object.freeze({ outcome: "COMPLETED", deleted, reconciled, skipped, stoppedAtCandidateIdentity: null });
  }
}

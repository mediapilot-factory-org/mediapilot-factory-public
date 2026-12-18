import {
  createRenderScratchGcDryRunV1,
  hashRenderScratchJsonV1,
  rehydrateRenderScratchGcDryRunV1,
  renderScratchRetentionPolicyV1,
  type RenderScratchGcDryRunV1,
  type RenderScratchItemSnapshotV1,
  type RenderScratchRetentionPolicyV1,
} from "@mediapilot/domain";

export const renderScratchGcErrorCodes = Object.freeze([
  "RENDER_SCRATCH_GC_APPLY_DISABLED", "RENDER_SCRATCH_GC_REPORT_MISMATCH", "RENDER_SCRATCH_GC_REPORT_EXPIRED",
  "RENDER_SCRATCH_GC_ALREADY_RUNNING",
] as const);
export type RenderScratchGcErrorCode = (typeof renderScratchGcErrorCodes)[number];

export class RenderScratchGcError extends Error {
  public constructor(public readonly code: RenderScratchGcErrorCode, message: string) { super(message); this.name = "RenderScratchGcError"; }
}

export interface RenderScratchClock { now(): Date; }
export interface RenderScratchSnapshotPageV1 {
  readonly snapshots: readonly RenderScratchItemSnapshotV1[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
}
export interface RenderScratchAuthority {
  listSnapshots(input: Readonly<{ workspaceId: string; rootId: string; limit: number; cursor: string | null; evaluatedAt: string }>): Promise<RenderScratchSnapshotPageV1>;
  revalidateSnapshot(input: Readonly<{ workspaceId: string; rootId: string; itemId: string; expectedSnapshotHash: string; observedAt: string }>): Promise<RenderScratchItemSnapshotV1 | null>;
  acquireGlobalCleanupLease(input: Readonly<{ runId: string; workspaceId: string; expiresAt: string }>): Promise<string | null>;
  releaseGlobalCleanupLease(input: Readonly<{ runId: string; leaseToken: string }>): Promise<void>;
}

export interface RenderScratchFileIdentityProof { readonly token: string; }
export type RenderScratchInspectResult =
  | Readonly<{ status: "MATCH"; identityProof: RenderScratchFileIdentityProof }>
  | Readonly<{ status: "NOT_FOUND" }>
  | Readonly<{ status: "IDENTITY_MISMATCH" | "UNSAFE" | "LOCKED" | "PERMISSION_DENIED" | "TIME_LIMIT" | "UNKNOWN"; detail: string }>;
export type RenderScratchDeleteResult =
  | Readonly<{ status: "DELETED" | "NOT_FOUND" }>
  | Readonly<{ status: "IDENTITY_MISMATCH" | "UNSAFE" | "LOCKED" | "PERMISSION_DENIED" | "TIME_LIMIT" | "UNKNOWN"; detail: string }>;

export interface RenderScratchFileStore {
  inspectExact(input: Readonly<{ snapshot: RenderScratchItemSnapshotV1; deadlineAt: string }>): Promise<RenderScratchInspectResult>;
  deleteExact(input: Readonly<{ snapshot: RenderScratchItemSnapshotV1; identityProof: RenderScratchFileIdentityProof; deadlineAt: string }>): Promise<RenderScratchDeleteResult>;
}

export type RenderScratchApplyItemStatus = "DELETED" | "RECONCILED_ABSENT" | "KEPT_CHANGED" | "KEPT_UNSAFE" | "KEPT_LOCKED" | "KEPT_PERMISSION_DENIED" | "KEPT_UNCERTAIN" | "KEPT_TIME_LIMIT";
export interface RenderScratchApplyItemV1 {
  readonly candidateIdentity: string;
  readonly itemId: string;
  readonly status: RenderScratchApplyItemStatus;
  readonly sizeBytesFreed: number;
  readonly detail: string;
}
export interface RenderScratchApplyReportV1 {
  readonly schemaVersion: "render-scratch-gc-apply.v1";
  readonly runId: string;
  readonly dryRunReportHash: string;
  readonly workspaceId: string;
  readonly rootId: string;
  readonly mode: "APPLY";
  readonly startedAt: string;
  readonly completedAt: string;
  readonly outcome: "COMPLETED" | "COMPLETED_WITH_KEEPS";
  readonly results: readonly RenderScratchApplyItemV1[];
  readonly metrics: Readonly<{ inspected: number; deleted: number; reconciledAbsent: number; kept: number; errors: number; uncertain: number; unsafe: number; freedBytes: number; durationMs: number }>;
  readonly reportHash: string;
}

export interface RenderScratchGarbageCollectorOptions {
  readonly policy?: RenderScratchRetentionPolicyV1;
  readonly applyEnabled?: boolean;
}

function canonicalInstant(date: Date): string {
  const timestamp = date.getTime();
  if (!Number.isFinite(timestamp)) throw new RenderScratchGcError("RENDER_SCRATCH_GC_REPORT_MISMATCH", "Clock returned an invalid instant.");
  return date.toISOString();
}

function keepStatus(status: string): RenderScratchApplyItemStatus {
  if (status === "TIME_LIMIT") return "KEPT_TIME_LIMIT";
  if (status === "UNSAFE") return "KEPT_UNSAFE";
  if (status === "LOCKED") return "KEPT_LOCKED";
  if (status === "PERMISSION_DENIED") return "KEPT_PERMISSION_DENIED";
  return status === "IDENTITY_MISMATCH" ? "KEPT_CHANGED" : "KEPT_UNCERTAIN";
}

export class RenderScratchGarbageCollector {
  private readonly policy: RenderScratchRetentionPolicyV1;
  private readonly applyEnabled: boolean;

  public constructor(private readonly authority: RenderScratchAuthority, private readonly fileStore: RenderScratchFileStore, private readonly clock: RenderScratchClock, options: RenderScratchGarbageCollectorOptions = {}) {
    this.policy = options.policy ?? renderScratchRetentionPolicyV1;
    this.applyEnabled = options.applyEnabled ?? this.policy.applyEnabledByDefault;
  }

  public async dryRun(input: Readonly<{ workspaceId: string; rootId: string; diskPressure?: "NORMAL" | "HIGH" | "CRITICAL" }>): Promise<RenderScratchGcDryRunV1> {
    const evaluatedAt = canonicalInstant(this.clock.now());
    const page = await this.authority.listSnapshots({ workspaceId: input.workspaceId, rootId: input.rootId, limit: this.policy.maxEntriesPerRun, cursor: null, evaluatedAt });
    return createRenderScratchGcDryRunV1({ workspaceId: input.workspaceId, rootId: input.rootId, evaluatedAt, diskPressure: input.diskPressure ?? "NORMAL", snapshots: page.snapshots, continuation: { inputCursor: null, nextCursor: page.nextCursor, hasMore: page.hasMore }, policy: this.policy });
  }

  public async dryRunContinuation(input: Readonly<{ workspaceId: string; rootId: string; cursor: string; diskPressure?: "NORMAL" | "HIGH" | "CRITICAL" }>): Promise<RenderScratchGcDryRunV1> {
    const evaluatedAt = canonicalInstant(this.clock.now());
    const page = await this.authority.listSnapshots({ workspaceId: input.workspaceId, rootId: input.rootId, limit: this.policy.maxEntriesPerRun, cursor: input.cursor, evaluatedAt });
    return createRenderScratchGcDryRunV1({ workspaceId: input.workspaceId, rootId: input.rootId, evaluatedAt, diskPressure: input.diskPressure ?? "NORMAL", snapshots: page.snapshots, continuation: { inputCursor: input.cursor, nextCursor: page.nextCursor, hasMore: page.hasMore }, policy: this.policy });
  }

  public async apply(input: Readonly<{ report: unknown; expectedReportHash: string; activation: "S9_008_EXPLICIT_APPLY" }>): Promise<RenderScratchApplyReportV1> {
    if (!this.applyEnabled || input.activation !== "S9_008_EXPLICIT_APPLY") throw new RenderScratchGcError("RENDER_SCRATCH_GC_APPLY_DISABLED", "Scratch GC APPLY requires the explicit S9-008 activation gate.");
    const report = rehydrateRenderScratchGcDryRunV1(input.report, this.policy);
    if (report.reportHash !== input.expectedReportHash || report.policyHash !== this.policy.contentHash) throw new RenderScratchGcError("RENDER_SCRATCH_GC_REPORT_MISMATCH", "APPLY must match the exact dry-run and published policy hash.");
    const startedAt = canonicalInstant(this.clock.now());
    if (startedAt > report.expiresAt) throw new RenderScratchGcError("RENDER_SCRATCH_GC_REPORT_EXPIRED", "Scratch dry-run expired before APPLY.");
    const leaseExpiresAt = new Date(new Date(startedAt).getTime() + this.policy.maxRunDurationMs).toISOString();
    const leaseToken = await this.authority.acquireGlobalCleanupLease({ runId: report.runId, workspaceId: report.workspaceId, expiresAt: leaseExpiresAt });
    if (leaseToken === null) throw new RenderScratchGcError("RENDER_SCRATCH_GC_ALREADY_RUNNING", "Only one scratch cleanup run may execute globally.");
    const results: RenderScratchApplyItemV1[] = [];
    let inspected = 0;
    const deadlineReached = (): boolean => new Date(canonicalInstant(this.clock.now())).getTime() >= new Date(leaseExpiresAt).getTime();
    const timeLimitResult = (candidate: RenderScratchGcDryRunV1["candidates"][number], detail: string): RenderScratchApplyItemV1 => ({ candidateIdentity: candidate.candidateIdentity, itemId: candidate.snapshot.itemId, status: "KEPT_TIME_LIMIT", sizeBytesFreed: 0, detail });
    try {
      for (const candidate of report.candidates) {
        if (candidate.decision !== "DELETE") continue;
        const observedAt = canonicalInstant(this.clock.now());
        if (deadlineReached()) {
          results.push(timeLimitResult(candidate, "The bounded cleanup deadline elapsed before this item."));
          continue;
        }
        const current = await this.authority.revalidateSnapshot({ workspaceId: report.workspaceId, rootId: report.rootId, itemId: candidate.snapshot.itemId, expectedSnapshotHash: candidate.snapshotHash, observedAt });
        if (deadlineReached()) {
          results.push(timeLimitResult(candidate, "The bounded cleanup deadline elapsed during authoritative revalidation."));
          continue;
        }
        if (current === null || hashRenderScratchJsonV1(current) !== candidate.snapshotHash) {
          results.push({ candidateIdentity: candidate.candidateIdentity, itemId: candidate.snapshot.itemId, status: "KEPT_CHANGED", sizeBytesFreed: 0, detail: "Authoritative evidence changed after the dry-run." });
          continue;
        }
        const reevaluatedAt = canonicalInstant(this.clock.now());
        const reevaluation = createRenderScratchGcDryRunV1({ workspaceId: report.workspaceId, rootId: report.rootId, evaluatedAt: reevaluatedAt, diskPressure: report.diskPressure, snapshots: [current], policy: this.policy }).candidates[0];
        if (reevaluation?.decision !== "DELETE") {
          results.push({ candidateIdentity: candidate.candidateIdentity, itemId: candidate.snapshot.itemId, status: "KEPT_CHANGED", sizeBytesFreed: 0, detail: `Revalidation denied deletion: ${reevaluation?.reasonCode ?? "KEEP_UNCERTAIN"}.` });
          continue;
        }
        inspected += 1;
        const inspection = await this.fileStore.inspectExact({ snapshot: current, deadlineAt: leaseExpiresAt });
        if (inspection.status === "NOT_FOUND") {
          results.push({ candidateIdentity: candidate.candidateIdentity, itemId: candidate.snapshot.itemId, status: "RECONCILED_ABSENT", sizeBytesFreed: 0, detail: "The exact file was already absent." });
          continue;
        }
        if (inspection.status !== "MATCH") {
          results.push({ candidateIdentity: candidate.candidateIdentity, itemId: candidate.snapshot.itemId, status: keepStatus(inspection.status), sizeBytesFreed: 0, detail: inspection.detail });
          continue;
        }
        if (deadlineReached()) {
          results.push(timeLimitResult(candidate, "The bounded cleanup deadline elapsed during filesystem identity inspection."));
          continue;
        }
        const finalObservedAt = canonicalInstant(this.clock.now());
        const finalAuthority = await this.authority.revalidateSnapshot({ workspaceId: report.workspaceId, rootId: report.rootId, itemId: candidate.snapshot.itemId, expectedSnapshotHash: candidate.snapshotHash, observedAt: finalObservedAt });
        if (deadlineReached()) {
          results.push(timeLimitResult(candidate, "The bounded cleanup deadline elapsed during final authoritative revalidation."));
          continue;
        }
        if (finalAuthority === null || hashRenderScratchJsonV1(finalAuthority) !== candidate.snapshotHash) {
          results.push({ candidateIdentity: candidate.candidateIdentity, itemId: candidate.snapshot.itemId, status: "KEPT_CHANGED", sizeBytesFreed: 0, detail: "Authoritative evidence changed after filesystem inspection." });
          continue;
        }
        const finalReevaluation = createRenderScratchGcDryRunV1({ workspaceId: report.workspaceId, rootId: report.rootId, evaluatedAt: canonicalInstant(this.clock.now()), diskPressure: report.diskPressure, snapshots: [finalAuthority], policy: this.policy }).candidates[0];
        if (finalReevaluation?.decision !== "DELETE") {
          results.push({ candidateIdentity: candidate.candidateIdentity, itemId: candidate.snapshot.itemId, status: "KEPT_CHANGED", sizeBytesFreed: 0, detail: `Final revalidation denied deletion: ${finalReevaluation?.reasonCode ?? "KEEP_UNCERTAIN"}.` });
          continue;
        }
        if (deadlineReached()) {
          results.push(timeLimitResult(candidate, "The bounded cleanup deadline elapsed before the destructive filesystem operation."));
          continue;
        }
        const removal = await this.fileStore.deleteExact({ snapshot: finalAuthority, identityProof: inspection.identityProof, deadlineAt: leaseExpiresAt });
        if (removal.status === "DELETED") {
          results.push({ candidateIdentity: candidate.candidateIdentity, itemId: candidate.snapshot.itemId, status: "DELETED", sizeBytesFreed: current.sizeBytes, detail: "The exact revalidated file was unlinked." });
          continue;
        }
        if (removal.status === "NOT_FOUND") {
          results.push({ candidateIdentity: candidate.candidateIdentity, itemId: candidate.snapshot.itemId, status: "RECONCILED_ABSENT", sizeBytesFreed: 0, detail: "Concurrent cleanup already removed the exact file." });
          continue;
        }
        if (removal.status !== "UNKNOWN") {
          results.push({ candidateIdentity: candidate.candidateIdentity, itemId: candidate.snapshot.itemId, status: keepStatus(removal.status), sizeBytesFreed: 0, detail: "detail" in removal ? removal.detail : "Deletion was refused before any effect." });
          continue;
        }
        const after = await this.fileStore.inspectExact({ snapshot: finalAuthority, deadlineAt: leaseExpiresAt });
        if (after.status === "NOT_FOUND") {
          results.push({ candidateIdentity: candidate.candidateIdentity, itemId: candidate.snapshot.itemId, status: "RECONCILED_ABSENT", sizeBytesFreed: current.sizeBytes, detail: "An uncertain unlink was reconciled as absent before retry." });
        } else {
          results.push({ candidateIdentity: candidate.candidateIdentity, itemId: candidate.snapshot.itemId, status: "KEPT_UNCERTAIN", sizeBytesFreed: 0, detail: removal.detail });
        }
      }
    } finally {
      await this.authority.releaseGlobalCleanupLease({ runId: report.runId, leaseToken });
    }
    const completedAt = canonicalInstant(this.clock.now());
    const metrics = Object.freeze({
      inspected,
      deleted: results.filter((item) => item.status === "DELETED").length,
      reconciledAbsent: results.filter((item) => item.status === "RECONCILED_ABSENT").length,
      kept: results.filter((item) => item.status.startsWith("KEPT_")).length,
      errors: results.filter((item) => ["KEPT_LOCKED", "KEPT_PERMISSION_DENIED", "KEPT_UNCERTAIN", "KEPT_UNSAFE"].includes(item.status)).length,
      uncertain: results.filter((item) => item.status === "KEPT_UNCERTAIN").length,
      unsafe: results.filter((item) => item.status === "KEPT_UNSAFE").length,
      freedBytes: results.reduce((sum, item) => sum + item.sizeBytesFreed, 0),
      durationMs: new Date(completedAt).getTime() - new Date(startedAt).getTime(),
    });
    const payload = { schemaVersion: "render-scratch-gc-apply.v1" as const, runId: report.runId, dryRunReportHash: report.reportHash, workspaceId: report.workspaceId, rootId: report.rootId, mode: "APPLY" as const, startedAt, completedAt, outcome: metrics.kept === 0 ? "COMPLETED" as const : "COMPLETED_WITH_KEEPS" as const, results: Object.freeze(results), metrics };
    return Object.freeze({ ...payload, reportHash: hashRenderScratchJsonV1(payload) });
  }
}

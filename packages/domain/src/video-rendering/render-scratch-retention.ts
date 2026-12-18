import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";

export const renderScratchCategories = Object.freeze([
  "ATTEMPT_INPUT_COPY", "ATTEMPT_OUTPUT_TEMP", "PROCESS_LOG", "UPLOAD_STAGING",
  "SEGMENT_CACHE", "SEGMENT_READY", "VIDEO_MASTER", "AUDIO_MASTER", "AUDIO_MIX",
  "SUBTITLE_BURN", "ARTIFACT_MANIFEST", "DURABLE_MANIFEST", "AUDIT_EVIDENCE", "RIGHTS_EVIDENCE",
] as const);
export type RenderScratchCategory = (typeof renderScratchCategories)[number];

export const renderScratchGcReasonCodes = Object.freeze([
  "DELETE_ELIGIBLE", "KEEP_ACTIVE", "KEEP_RECENT", "KEEP_REFERENCED", "KEEP_UNCERTAIN",
  "KEEP_UNSAFE_PATH", "KEEP_PROTECTED_CATEGORY", "KEEP_RETRY_REQUIRED", "KEEP_PROMOTION_INCOMPLETE",
  "KEEP_MANIFEST_MISSING", "KEEP_MANIFEST_INCONSISTENT", "KEEP_WORKSPACE_MISMATCH", "KEEP_HOLD",
  "KEEP_BATCH_LIMIT",
] as const);
export type RenderScratchGcReasonCode = (typeof renderScratchGcReasonCodes)[number];

export interface RenderScratchRetentionPolicyV1 {
  readonly schemaVersion: "render-scratch-retention-policy.v1";
  readonly policyId: "render-scratch-mvp";
  readonly policyVersion: "1.0.1";
  readonly status: "PUBLISHED";
  readonly retentionMs: 172_800_000;
  readonly boundary: "TERMINAL_AT_PLUS_RETENTION_INCLUSIVE";
  readonly recentLeaseGraceMs: 3_600_000;
  readonly reportValidityMs: 300_000;
  readonly maxEntriesPerRun: 100;
  readonly maxBytesPerRun: 1_073_741_824;
  readonly maxRunDurationMs: 30_000;
  readonly maxRunDurationBoundary: "NO_DESTRUCTIVE_EFFECT_AT_OR_AFTER_DEADLINE";
  readonly entryLimitBehavior: "CURSOR_PAGINATED";
  readonly maxConcurrentRunsGlobally: 1;
  readonly dryRunDefault: true;
  readonly applyEnabledByDefault: false;
  readonly diskPressureRelaxesEligibility: false;
  readonly diskPressureBehavior: "NO_ELIGIBILITY_RELAXATION";
  readonly uncertainBehavior: "KEEP";
  readonly retryAndReconciliationBehavior: "KEEP_UNTIL_AUTHORITATIVELY_CLEARED";
  readonly allowedRootIds: readonly ["render-scratch-primary"];
  readonly deletableCategories: readonly ["ATTEMPT_INPUT_COPY", "ATTEMPT_OUTPUT_TEMP", "PROCESS_LOG", "UPLOAD_STAGING"];
  readonly protectedCategories: readonly ["SEGMENT_CACHE", "SEGMENT_READY", "VIDEO_MASTER", "AUDIO_MASTER", "AUDIO_MIX", "SUBTITLE_BURN", "ARTIFACT_MANIFEST", "DURABLE_MANIFEST", "AUDIT_EVIDENCE", "RIGHTS_EVIDENCE"];
  readonly publishedAt: string;
  readonly publishedBy: string;
  readonly contentHash: string;
}

export type RenderScratchTriState = "NO" | "YES" | "UNKNOWN";
export type RenderScratchManifestStatus = "CONSISTENT" | "MISSING" | "INCONSISTENT" | "UNKNOWN";
export type RenderScratchPromotionStatus = "COMPLETE" | "NOT_REQUIRED" | "IN_PROGRESS" | "INCOMPLETE" | "UNKNOWN";

export interface RenderScratchItemSnapshotV1 {
  readonly schemaVersion: "render-scratch-item-snapshot.v1";
  readonly itemId: string;
  readonly workspaceId: string;
  readonly rootId: string;
  readonly relativePath: string;
  readonly category: RenderScratchCategory;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  readonly terminalAt: string | null;
  readonly authorityComplete: boolean;
  readonly workspaceMatches: boolean;
  readonly runKnown: boolean;
  readonly jobKnown: boolean;
  readonly stepKnown: boolean;
  readonly terminalStateConfirmed: boolean;
  readonly activeLeaseUntil: string | null;
  readonly redisSignal: "ACTIVE" | "INACTIVE" | "ABSENT" | "UNKNOWN";
  readonly processActive: RenderScratchTriState;
  readonly writeActive: RenderScratchTriState;
  readonly uploadActive: RenderScratchTriState;
  readonly finalizationActive: RenderScratchTriState;
  readonly promotionStatus: RenderScratchPromotionStatus;
  readonly manifestStatus: RenderScratchManifestStatus;
  readonly retryRequired: boolean;
  readonly reconciliationRequired: boolean;
  readonly activeReferences: number;
  readonly activeHold: boolean;
  readonly pathSafety: "SAFE" | "UNSAFE" | "UNKNOWN";
}

export interface RenderScratchGcCandidateV1 {
  readonly schemaVersion: "render-scratch-gc-candidate.v1";
  readonly candidateIdentity: string;
  readonly snapshot: RenderScratchItemSnapshotV1;
  readonly snapshotHash: string;
  readonly decision: "DELETE" | "KEEP";
  readonly reasonCode: RenderScratchGcReasonCode;
  readonly earliestDeleteAt: string | null;
  readonly evaluatedAt: string;
  readonly contentHash: string;
}

export interface RenderScratchGcDryRunV1 {
  readonly schemaVersion: "render-scratch-gc-dry-run.v1";
  readonly runId: string;
  readonly workspaceId: string;
  readonly rootId: string;
  readonly mode: "DRY_RUN";
  readonly diskPressure: "NORMAL" | "HIGH" | "CRITICAL";
  readonly policyId: string;
  readonly policyVersion: string;
  readonly policyHash: string;
  readonly evaluatedAt: string;
  readonly expiresAt: string;
  readonly candidates: readonly RenderScratchGcCandidateV1[];
  readonly counts: Readonly<{ DELETE: number; KEEP: number }>;
  readonly eligibleBytes: number;
  readonly limitsReached: Readonly<{ entries: boolean; bytes: boolean }>;
  readonly continuation: Readonly<{ inputCursor: string | null; nextCursor: string | null; hasMore: boolean }>;
  readonly reportHash: string;
}

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
const SHA256 = /^[0-9a-f]{64}$/u;
const DELETABLE = new Set<RenderScratchCategory>(["ATTEMPT_INPUT_COPY", "ATTEMPT_OUTPUT_TEMP", "PROCESS_LOG", "UPLOAD_STAGING"]);

function fail(message: string): never { throw new DomainError("RENDER_SCRATCH_RETENTION_INVALID", message); }
function compare(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }
function assertSafeJson(value: unknown, field: string, state = { nodes: 0 }, depth = 0): void {
  state.nodes += 1;
  if (state.nodes > 10_000 || depth > 64) return fail(`${field} exceeds the safe JSON structural bound.`);
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return fail(`${field} contains a non-finite number.`);
    return;
  }
  if (typeof value !== "object") return fail(`${field} is not safe JSON data.`);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) return fail(`${field} has a foreign prototype.`);
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string")) return fail(`${field} contains symbol properties.`);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const dataKeys = Array.isArray(value) ? (keys as string[]).filter((key) => key !== "length") : keys as string[];
  for (const key of dataKeys) {
    const descriptor = descriptors[key];
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) return fail(`${field}.${key} must be an enumerable data property.`);
    assertSafeJson(descriptor.value, `${field}.${key}`, state, depth + 1);
  }
  if (Array.isArray(value) && (keys.length !== value.length + 1 || keys.some((key, index) => index < value.length ? key !== String(index) : key !== "length"))) return fail(`${field} arrays must be dense and exact.`);
}
function exactObject(value: unknown, expected: readonly string[], field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return fail(`${field} must be an exact-shape object.`);
  const actual = Object.keys(value).sort(compare);
  const wanted = [...expected].sort(compare);
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) return fail(`${field} contains missing or foreign properties.`);
  return value as Record<string, unknown>;
}
function canonical(value: Json): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}
export function hashRenderScratchJsonV1(value: unknown): string {
  assertSafeJson(value, "RenderScratch JSON");
  return createHash("sha256").update(canonical(value as Json), "utf8").digest("hex");
}
function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function text(value: unknown, field: string, max = 256): string {
  return typeof value === "string" && value.length > 0 && value.length <= max && value.trim() === value
    ? value : fail(`${field} must be bounded canonical text.`);
}
function instant(value: unknown, field: string): string {
  if (typeof value !== "string") return fail(`${field} must be canonical UTC.`);
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value ? value : fail(`${field} must be canonical UTC.`);
}
function optionalInstant(value: unknown, field: string): string | null { return value === null ? null : instant(value, field); }
function cursor(value: unknown, field: string): string {
  const normalized = text(value, field, 256);
  return /^[A-Za-z0-9._~-]+$/u.test(normalized) ? normalized : fail(`${field} must be an opaque non-sensitive cursor.`);
}
function integer(value: unknown, field: string): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : fail(`${field} must be a non-negative safe integer.`);
}
function validateRelativePath(value: unknown): string {
  const path = text(value, "relativePath", 1_024);
  if (path.includes("\\") || path.includes(":") || path.startsWith("/") || path.startsWith("//")) return fail("relativePath must not be absolute or UNC.");
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return fail("relativePath contains an unsafe component.");
  return path;
}

const policyWithoutHash = {
  schemaVersion: "render-scratch-retention-policy.v1" as const,
  policyId: "render-scratch-mvp" as const,
  policyVersion: "1.0.1" as const,
  status: "PUBLISHED" as const,
  retentionMs: 172_800_000 as const,
  boundary: "TERMINAL_AT_PLUS_RETENTION_INCLUSIVE" as const,
  recentLeaseGraceMs: 3_600_000 as const,
  reportValidityMs: 300_000 as const,
  maxEntriesPerRun: 100 as const,
  maxBytesPerRun: 1_073_741_824 as const,
  maxRunDurationMs: 30_000 as const,
  maxRunDurationBoundary: "NO_DESTRUCTIVE_EFFECT_AT_OR_AFTER_DEADLINE" as const,
  entryLimitBehavior: "CURSOR_PAGINATED" as const,
  maxConcurrentRunsGlobally: 1 as const,
  dryRunDefault: true as const,
  applyEnabledByDefault: false as const,
  diskPressureRelaxesEligibility: false as const,
  diskPressureBehavior: "NO_ELIGIBILITY_RELAXATION" as const,
  uncertainBehavior: "KEEP" as const,
  retryAndReconciliationBehavior: "KEEP_UNTIL_AUTHORITATIVELY_CLEARED" as const,
  allowedRootIds: ["render-scratch-primary"] as const,
  deletableCategories: ["ATTEMPT_INPUT_COPY", "ATTEMPT_OUTPUT_TEMP", "PROCESS_LOG", "UPLOAD_STAGING"] as const,
  protectedCategories: ["SEGMENT_CACHE", "SEGMENT_READY", "VIDEO_MASTER", "AUDIO_MASTER", "AUDIO_MIX", "SUBTITLE_BURN", "ARTIFACT_MANIFEST", "DURABLE_MANIFEST", "AUDIT_EVIDENCE", "RIGHTS_EVIDENCE"] as const,
  publishedAt: "2026-08-09T00:00:00.000Z",
  publishedBy: "public-project-maintainer",
};
export const renderScratchRetentionPolicyV1: RenderScratchRetentionPolicyV1 = freeze({
  ...policyWithoutHash,
  contentHash: hashRenderScratchJsonV1(policyWithoutHash),
});

export function assertRenderScratchRetentionPolicyV1(policy: RenderScratchRetentionPolicyV1): RenderScratchRetentionPolicyV1 {
  assertSafeJson(policy, "RenderScratchRetentionPolicyV1");
  if (policy.contentHash !== renderScratchRetentionPolicyV1.contentHash || canonical(policy as unknown as Json) !== canonical(renderScratchRetentionPolicyV1 as unknown as Json)) {
    return fail("Scratch retention policy differs from the published policy.");
  }
  return policy;
}

const snapshotKeys = Object.freeze([
  "schemaVersion", "itemId", "workspaceId", "rootId", "relativePath", "category", "sha256", "sizeBytes", "mtimeMs", "terminalAt",
  "authorityComplete", "workspaceMatches", "runKnown", "jobKnown", "stepKnown", "terminalStateConfirmed", "activeLeaseUntil", "redisSignal",
  "processActive", "writeActive", "uploadActive", "finalizationActive", "promotionStatus", "manifestStatus", "retryRequired",
  "reconciliationRequired", "activeReferences", "activeHold", "pathSafety",
] as const);

export function normalizeRenderScratchItemSnapshotV1(value: unknown): RenderScratchItemSnapshotV1 {
  assertSafeJson(value, "RenderScratchItemSnapshotV1");
  const input = exactObject(value, snapshotKeys, "RenderScratchItemSnapshotV1") as unknown as RenderScratchItemSnapshotV1;
  if (input.schemaVersion !== "render-scratch-item-snapshot.v1" || !renderScratchCategories.includes(input.category)) return fail("Scratch snapshot schema or category is invalid.");
  if (!SHA256.test(input.sha256)) return fail("Scratch snapshot sha256 is invalid.");
  const tri = [input.processActive, input.writeActive, input.uploadActive, input.finalizationActive];
  if (tri.some((value) => !["NO", "YES", "UNKNOWN"].includes(value))) return fail("Scratch activity evidence is invalid.");
  if (!["COMPLETE", "NOT_REQUIRED", "IN_PROGRESS", "INCOMPLETE", "UNKNOWN"].includes(input.promotionStatus)) return fail("Scratch promotion evidence is invalid.");
  if (!["CONSISTENT", "MISSING", "INCONSISTENT", "UNKNOWN"].includes(input.manifestStatus)) return fail("Scratch manifest evidence is invalid.");
  if (!["SAFE", "UNSAFE", "UNKNOWN"].includes(input.pathSafety)) return fail("Scratch path safety is invalid.");
  if (!["ACTIVE", "INACTIVE", "ABSENT", "UNKNOWN"].includes(input.redisSignal)) return fail("Scratch Redis signal is invalid.");
  for (const key of ["authorityComplete", "workspaceMatches", "runKnown", "jobKnown", "stepKnown", "terminalStateConfirmed", "retryRequired", "reconciliationRequired", "activeHold"] as const) {
    if (typeof input[key] !== "boolean") return fail(`${key} must be boolean.`);
  }
  return freeze({
    schemaVersion: input.schemaVersion,
    itemId: text(input.itemId, "itemId"),
    workspaceId: text(input.workspaceId, "workspaceId"),
    rootId: text(input.rootId, "rootId"),
    relativePath: validateRelativePath(input.relativePath),
    category: input.category,
    sha256: input.sha256,
    sizeBytes: integer(input.sizeBytes, "sizeBytes"),
    mtimeMs: integer(input.mtimeMs, "mtimeMs"),
    terminalAt: optionalInstant(input.terminalAt, "terminalAt"),
    authorityComplete: input.authorityComplete,
    workspaceMatches: input.workspaceMatches,
    runKnown: input.runKnown,
    jobKnown: input.jobKnown,
    stepKnown: input.stepKnown,
    terminalStateConfirmed: input.terminalStateConfirmed,
    activeLeaseUntil: optionalInstant(input.activeLeaseUntil, "activeLeaseUntil"),
    redisSignal: input.redisSignal,
    processActive: input.processActive,
    writeActive: input.writeActive,
    uploadActive: input.uploadActive,
    finalizationActive: input.finalizationActive,
    promotionStatus: input.promotionStatus,
    manifestStatus: input.manifestStatus,
    retryRequired: input.retryRequired,
    reconciliationRequired: input.reconciliationRequired,
    activeReferences: integer(input.activeReferences, "activeReferences"),
    activeHold: input.activeHold,
    pathSafety: input.pathSafety,
  });
}

function decide(snapshot: RenderScratchItemSnapshotV1, workspaceId: string, rootId: string, evaluatedAt: string, policy: RenderScratchRetentionPolicyV1): readonly [RenderScratchGcReasonCode, string | null] {
  if (snapshot.workspaceId !== workspaceId || snapshot.rootId !== rootId || !snapshot.workspaceMatches || snapshot.relativePath.split("/")[0] !== workspaceId) return ["KEEP_WORKSPACE_MISMATCH", null];
  if (snapshot.pathSafety !== "SAFE") return ["KEEP_UNSAFE_PATH", null];
  if (!DELETABLE.has(snapshot.category)) return ["KEEP_PROTECTED_CATEGORY", null];
  if (snapshot.redisSignal === "ACTIVE") return ["KEEP_ACTIVE", null];
  if ([snapshot.processActive, snapshot.writeActive, snapshot.uploadActive, snapshot.finalizationActive].some((value) => value === "YES")) return ["KEEP_ACTIVE", null];
  if ([snapshot.processActive, snapshot.writeActive, snapshot.uploadActive, snapshot.finalizationActive].some((value) => value === "UNKNOWN")) return ["KEEP_UNCERTAIN", null];
  if (!snapshot.authorityComplete || !snapshot.runKnown || !snapshot.jobKnown || !snapshot.stepKnown || !snapshot.terminalStateConfirmed || snapshot.terminalAt === null) return ["KEEP_UNCERTAIN", null];
  if (snapshot.activeHold) return ["KEEP_HOLD", null];
  if (snapshot.activeReferences > 0) return ["KEEP_REFERENCED", null];
  if (snapshot.retryRequired || snapshot.reconciliationRequired) return ["KEEP_RETRY_REQUIRED", null];
  if (snapshot.manifestStatus === "MISSING") return ["KEEP_MANIFEST_MISSING", null];
  if (snapshot.manifestStatus === "INCONSISTENT") return ["KEEP_MANIFEST_INCONSISTENT", null];
  if (snapshot.manifestStatus === "UNKNOWN") return ["KEEP_UNCERTAIN", null];
  if (snapshot.promotionStatus === "IN_PROGRESS" || snapshot.promotionStatus === "INCOMPLETE") return ["KEEP_PROMOTION_INCOMPLETE", null];
  if (snapshot.promotionStatus === "UNKNOWN") return ["KEEP_UNCERTAIN", null];
  const now = new Date(evaluatedAt).getTime();
  if (snapshot.activeLeaseUntil !== null && new Date(snapshot.activeLeaseUntil).getTime() + policy.recentLeaseGraceMs > now) return ["KEEP_ACTIVE", null];
  const earliest = new Date(new Date(snapshot.terminalAt).getTime() + policy.retentionMs).toISOString();
  return now < new Date(earliest).getTime() ? ["KEEP_RECENT", earliest] : ["DELETE_ELIGIBLE", earliest];
}

function candidate(snapshotInput: RenderScratchItemSnapshotV1, workspaceId: string, rootId: string, evaluatedAt: string, policy: RenderScratchRetentionPolicyV1): RenderScratchGcCandidateV1 {
  const snapshot = normalizeRenderScratchItemSnapshotV1(snapshotInput);
  const snapshotHash = hashRenderScratchJsonV1(snapshot);
  const [reasonCode, earliestDeleteAt] = decide(snapshot, workspaceId, rootId, evaluatedAt, policy);
  const base = { schemaVersion: "render-scratch-gc-candidate.v1" as const, snapshot, snapshotHash, decision: reasonCode === "DELETE_ELIGIBLE" ? "DELETE" as const : "KEEP" as const, reasonCode, earliestDeleteAt, evaluatedAt };
  const contentHash = hashRenderScratchJsonV1(base);
  return freeze({ ...base, candidateIdentity: `render-scratch-candidate.v1:${contentHash}`, contentHash });
}

function batchLimited(current: RenderScratchGcCandidateV1): RenderScratchGcCandidateV1 {
  const base = { schemaVersion: current.schemaVersion, snapshot: current.snapshot, snapshotHash: current.snapshotHash, decision: "KEEP" as const, reasonCode: "KEEP_BATCH_LIMIT" as const, earliestDeleteAt: current.earliestDeleteAt, evaluatedAt: current.evaluatedAt };
  const contentHash = hashRenderScratchJsonV1(base);
  return freeze({ ...base, candidateIdentity: `render-scratch-candidate.v1:${contentHash}`, contentHash });
}

export function createRenderScratchGcDryRunV1(input: Readonly<{ workspaceId: string; rootId: string; evaluatedAt: string; diskPressure: "NORMAL" | "HIGH" | "CRITICAL"; snapshots: readonly RenderScratchItemSnapshotV1[]; continuation?: Readonly<{ inputCursor: string | null; nextCursor: string | null; hasMore: boolean }>; policy?: RenderScratchRetentionPolicyV1 }>): RenderScratchGcDryRunV1 {
  const policy = assertRenderScratchRetentionPolicyV1(input.policy ?? renderScratchRetentionPolicyV1);
  const workspaceId = text(input.workspaceId, "workspaceId");
  const rootId = text(input.rootId, "rootId");
  if (!policy.allowedRootIds.includes(rootId as "render-scratch-primary")) return fail("Scratch root is not allowlisted by policy.");
  const evaluatedAt = instant(input.evaluatedAt, "evaluatedAt");
  if (!["NORMAL", "HIGH", "CRITICAL"].includes(input.diskPressure)) return fail("Scratch disk pressure is invalid.");
  if (!Array.isArray(input.snapshots)) return fail("Scratch snapshots must be an array.");
  if (input.snapshots.length > policy.maxEntriesPerRun) return fail("Scratch snapshot page exceeds the published entry bound.");
  const rawContinuation = input.continuation ?? { inputCursor: null, nextCursor: null, hasMore: false };
  assertSafeJson(rawContinuation, "RenderScratchGcContinuationV1");
  const continuationObject = exactObject(rawContinuation, ["inputCursor", "nextCursor", "hasMore"], "RenderScratchGcContinuationV1");
  const inputCursor = continuationObject.inputCursor === null ? null : cursor(continuationObject.inputCursor, "continuation.inputCursor");
  const nextCursor = continuationObject.nextCursor === null ? null : cursor(continuationObject.nextCursor, "continuation.nextCursor");
  const hasMore = continuationObject.hasMore;
  if (typeof hasMore !== "boolean" || hasMore !== (nextCursor !== null)) return fail("Scratch continuation hasMore and nextCursor are inconsistent.");
  if (hasMore && nextCursor === inputCursor) return fail("Scratch continuation must make forward progress.");
  const continuation = freeze({ inputCursor, nextCursor, hasMore });
  const ids = new Set<string>();
  const ordered = input.snapshots.map((snapshot) => {
    if (ids.has(snapshot.itemId)) return fail("Scratch item identities must be unique.");
    ids.add(snapshot.itemId);
    return candidate(snapshot, workspaceId, rootId, evaluatedAt, policy);
  }).sort((a, b) => (a.earliestDeleteAt ?? "9999").localeCompare(b.earliestDeleteAt ?? "9999") || a.snapshot.relativePath.localeCompare(b.snapshot.relativePath));
  let bytes = 0;
  let byteLimit = false;
  const candidates = freeze(ordered.map((current) => {
    if (current.decision !== "DELETE") return current;
    if (bytes + current.snapshot.sizeBytes > policy.maxBytesPerRun) {
      byteLimit = true;
      return batchLimited(current);
    }
    bytes += current.snapshot.sizeBytes; return current;
  }));
  const counts = freeze({ DELETE: candidates.filter((value) => value.decision === "DELETE").length, KEEP: candidates.filter((value) => value.decision === "KEEP").length });
  const payload = { schemaVersion: "render-scratch-gc-dry-run.v1" as const, workspaceId, rootId, mode: "DRY_RUN" as const, diskPressure: input.diskPressure, policyId: policy.policyId, policyVersion: policy.policyVersion, policyHash: policy.contentHash, evaluatedAt, expiresAt: new Date(new Date(evaluatedAt).getTime() + policy.reportValidityMs).toISOString(), candidates, counts, eligibleBytes: bytes, limitsReached: freeze({ entries: hasMore, bytes: byteLimit }), continuation };
  const reportHash = hashRenderScratchJsonV1(payload);
  return freeze({ ...payload, runId: `render-scratch-gc-run.v1:${reportHash}`, reportHash });
}

export function rehydrateRenderScratchGcDryRunV1(value: unknown, policy = renderScratchRetentionPolicyV1): RenderScratchGcDryRunV1 {
  assertSafeJson(value, "RenderScratchGcDryRunV1");
  const rawObject = exactObject(value, ["schemaVersion", "runId", "workspaceId", "rootId", "mode", "diskPressure", "policyId", "policyVersion", "policyHash", "evaluatedAt", "expiresAt", "candidates", "counts", "eligibleBytes", "limitsReached", "continuation", "reportHash"], "RenderScratchGcDryRunV1");
  if (!Array.isArray(rawObject.candidates)) return fail("Scratch dry-run candidates must be an array.");
  for (const [index, candidateValue] of rawObject.candidates.entries()) {
    const candidateObject = exactObject(candidateValue, ["schemaVersion", "candidateIdentity", "snapshot", "snapshotHash", "decision", "reasonCode", "earliestDeleteAt", "evaluatedAt", "contentHash"], `RenderScratchGcDryRunV1.candidates[${index}]`);
    normalizeRenderScratchItemSnapshotV1(candidateObject.snapshot);
  }
  exactObject(rawObject.counts, ["DELETE", "KEEP"], "RenderScratchGcDryRunV1.counts");
  exactObject(rawObject.limitsReached, ["entries", "bytes"], "RenderScratchGcDryRunV1.limitsReached");
  const continuation = exactObject(rawObject.continuation, ["inputCursor", "nextCursor", "hasMore"], "RenderScratchGcDryRunV1.continuation") as unknown as RenderScratchGcDryRunV1["continuation"];
  const raw = rawObject as unknown as RenderScratchGcDryRunV1;
  const rebuilt = createRenderScratchGcDryRunV1({ workspaceId: raw.workspaceId, rootId: raw.rootId, evaluatedAt: raw.evaluatedAt, diskPressure: raw.diskPressure, snapshots: raw.candidates.map((item) => item.snapshot), continuation, policy });
  if (canonical(rebuilt as unknown as Json) !== canonical(raw as unknown as Json)) return fail("Scratch dry-run report or hash is invalid.");
  return rebuilt;
}

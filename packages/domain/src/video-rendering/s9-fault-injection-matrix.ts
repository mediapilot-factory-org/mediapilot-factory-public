import { createHash } from "node:crypto";

import { DomainError } from "../errors.js";

export const s9FaultScenarioIdsV1 = Object.freeze(Array.from({ length: 16 }, (_, index) => `S9-009-${String(index + 1).padStart(3, "0")}`)) as readonly S9FaultScenarioIdV1[];
export type S9FaultScenarioIdV1 = `S9-009-${string}`;
export type S9FaultErrorClassificationV1 = "TRANSIENT" | "PERMANENT" | "RECONCILIATION_REQUIRED" | "TIMEOUT" | "CANCELLED" | "CORRUPT" | "NONE";

export interface S9FaultInjectionScenarioV1 {
  readonly scenarioId: S9FaultScenarioIdV1;
  readonly boundary: string;
  readonly faultType: string;
  readonly injectionMoment: string;
  readonly stateBefore: string;
  readonly potentialEffect: string;
  readonly observedAfterFault: string;
  readonly reconciliationStrategy: string;
  readonly expectedRetry: string;
  readonly expectedTerminalResult: string;
  readonly identityAssertions: readonly string[];
  readonly duplicationAssertions: readonly string[];
  readonly errorClassification: S9FaultErrorClassificationV1;
  readonly proofFile: string;
}

export interface S9FaultInjectionMatrixV1 {
  readonly schemaVersion: "s9-fault-injection-matrix.v1";
  readonly matrixVersion: "1.0.0";
  readonly scenarios: readonly S9FaultInjectionScenarioV1[];
  readonly contentHash: string;
}

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
const classifications = new Set<S9FaultErrorClassificationV1>(["TRANSIENT", "PERMANENT", "RECONCILIATION_REQUIRED", "TIMEOUT", "CANCELLED", "CORRUPT", "NONE"]);
const identity = Object.freeze(["idempotencyKeyBefore == idempotencyKeyAfter", "identityBefore == identityAfter", "contentHashBefore == contentHashAfter", "objectStorageKeyBefore == objectStorageKeyAfter"]);
const noDuplicate = Object.freeze(["durableCountForIdentity == 1", "overwriteCount == 0"]);

function fail(message: string): never { throw new DomainError("S9_FAULT_INJECTION_MATRIX_INVALID", message); }
function compare(left: string, right: string): -1 | 0 | 1 { return left < right ? -1 : left > right ? 1 : 0; }
function canonical(value: Json): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : fail("Matrix numbers must be finite.");
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([a], [b]) => compare(a, b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}
function hash(value: Json): string { return createHash("sha256").update(canonical(value), "utf8").digest("hex"); }
function text(value: unknown, field: string): string { if (typeof value !== "string" || value.length === 0 || value.length > 512 || value !== value.trim() || /[\u0000-\u001f\u007f]/u.test(value)) fail(`${field} must be canonical bounded text.`); return value; }
function list(value: unknown, field: string): readonly string[] { if (!Array.isArray(value) || value.length === 0 || value.length > 16) fail(`${field} must be a bounded non-empty list.`); return Object.freeze(value.map((item, index) => text(item, `${field}[${index}]`))); }
function exact(value: unknown, fields: readonly string[], field: string): Record<string, unknown> { if (value === null || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) fail(`${field} must be a plain object.`); const actual = Object.keys(value).sort(compare); const expected = [...fields].sort(compare); if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) fail(`${field} properties are invalid.`); return value as Record<string, unknown>; }
function freeze<T>(value: T): T { if (value !== null && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; }

type Definition = Omit<S9FaultInjectionScenarioV1, "scenarioId" | "identityAssertions" | "duplicationAssertions"> & Readonly<{ identityAssertions?: readonly string[]; duplicationAssertions?: readonly string[] }>;
function definition(boundary: string, faultType: string, injectionMoment: string, stateBefore: string, potentialEffect: string, observedAfterFault: string, reconciliationStrategy: string, expectedRetry: string, expectedTerminalResult: string, errorClassification: S9FaultErrorClassificationV1, proofFile: string, overrides: Pick<Definition, "identityAssertions" | "duplicationAssertions"> = {}): Definition {
  return freeze({ boundary, faultType, injectionMoment, stateBefore, potentialEffect, observedAfterFault, reconciliationStrategy, expectedRetry, expectedTerminalResult, identityAssertions: overrides.identityAssertions ?? identity, duplicationAssertions: overrides.duplicationAssertions ?? noDuplicate, errorClassification, proofFile });
}

const definitions: readonly Definition[] = Object.freeze([
  definition("SegmentRenderer/FFmpeg", "PROCESS_KILL", "while FFmpeg is actively rendering a segment", "attempt RUNNING; no READY cache entry", "partial scratch output", "PROCESS_FAILED; no READY segment or cache pair", "inspect immutable cache before retry", "rerender with the same request identity", "one verified READY segment pair", "TRANSIENT", "segment-kill.proof.json"),
  definition("media promotion/business acknowledgement", "CRASH_AFTER_PROMOTION", "after durable promotion before business acknowledgement", "exact media and identity known", "durable exists while caller observes failure", "business state non-terminal; durable HEAD exact", "HEAD then GET/checksum before write", "reuse exact durable and finalize once", "one terminal authority and one durable", "RECONCILIATION_REQUIRED", "promotion-crash.proof.json"),
  definition("ObjectStorage.putIfAbsent acknowledgement", "UNKNOWN_ACK_OBJECT_PRESENT", "after object creation before acknowledgement", "expected key absent", "exact object written once", "caller UNKNOWN; HEAD/GET exact", "verify metadata, size, checksum, generation and bytes", "reuse without another put", "writes == 1 and durable count == 1", "RECONCILIATION_REQUIRED", "uncertain-storage-exact.proof.json"),
  definition("ObjectStorage.putIfAbsent acknowledgement", "UNKNOWN_ACK_OBJECT_ABSENT", "before any durable effect", "expected key absent", "none", "caller UNKNOWN; authoritative HEAD absent", "remain reconciliation-required until absence is proved", "one controlled put with unchanged identity", "one exact durable", "RECONCILIATION_REQUIRED", "uncertain-storage-absent.proof.json"),
  definition("immutable Object Storage key", "DIVERGENT_EXISTING_OBJECT", "during pre-write HEAD/GET reconciliation", "expected identity and key known", "foreign bytes occupy normative key", "checksum, bytes or manifest diverges", "fail closed without overwrite or delete", "no automatic destructive retry", "stable permanent divergence", "PERMANENT", "divergent-object.proof.json"),
  definition("Segment Cache read", "CORRUPT_CACHE_BYTES", "after HEAD during exact GET verification", "cache key present", "corrupt bytes could masquerade as hit", "checksum/manifest/media verification rejects hit", "never promote; rerender only under immutable contract", "clean render with same cache identity", "one clean verified cache pair", "CORRUPT", "corrupt-segment.proof.json"),
  definition("VideoMaster/FFmpeg concat", "PROCESS_KILL", "while concat is active", "verified segments; no master pair", "partial master scratch", "no validated VideoMaster", "inspect immutable master pair before retry", "concat or exact reuse with same identity", "one master pair", "TRANSIENT", "video-master-retry.proof.json", { duplicationAssertions: Object.freeze([...noDuplicate, "duplicateMasters == 0"]) }),
  definition("AudioMix/FFmpeg", "PROCESS_INTERRUPTION", "during mix or immediately before promotion", "same audio authorities, policies and runtime", "partial WAV or exact uncertain promotion", "no divergent READY AudioMix", "HEAD/GET exact pair before retry", "mix or reuse with same identity", "one AudioMix pair", "TRANSIENT", "audio-mix-retry.proof.json"),
  definition("SubtitleBurn/FFmpeg", "PROCESS_INTERRUPTION", "during ASS burn or uncertain promotion", "same master, script, timing, template and font", "partial MP4 or exact uncertain pair", "no divergent READY SubtitleBurn", "HEAD/GET exact pair before retry", "burn or reuse with same identity", "one SubtitleBurn pair", "TRANSIENT", "subtitle-burn-retry.proof.json"),
  definition("ffprobe Quality Inspector", "TIMEOUT_INVALID_OR_FAILED_OUTPUT", "while inspecting immutable media", "media exact; QC unknown", "no media mutation", "no PASS report exists", "retry same media, policy and runtime", "produce one coherent report", "PASS or FAIL only from complete observations", "TIMEOUT", "ffprobe-timeout.proof.json", { identityAssertions: Object.freeze(["mediaSha256Before == mediaSha256After", "policyHashBefore == policyHashAfter", "runtimeHashBefore == runtimeHashAfter"]), duplicationAssertions: Object.freeze(["mediaMutationCount == 0"]) }),
  definition("ArtifactManifest promotion", "CRASH_AFTER_PROMOTION", "after exact manifest put before acknowledgement", "complete immutable authority graph", "one exact manifest exists", "caller UNKNOWN; exact manifest rehydratable", "HEAD/GET/canonical rehydration", "reuse without render or mux", "one Artifact Manifest", "RECONCILIATION_REQUIRED", "artifact-manifest-retry.proof.json", { identityAssertions: Object.freeze(["bundleIdentityBefore == bundleIdentityAfter", "contentHashBefore == contentHashAfter", "objectStorageKeyBefore == objectStorageKeyAfter"]) }),
  definition("scratch write", "ENOSPC", "at a controlled attempt-output write boundary", "identity fixed; no READY durable", "partial attempt scratch only", "stable failure; no READY result", "retain authority-required scratch; prove no durable", "same identity after capacity recovery", "one exact durable", "TRANSIENT", "enospc.proof.json"),
  definition("same-identity retry synchronization", "CONCURRENT_RETRIES", "two retries overlap at a deterministic barrier and one acknowledgement is lost", "same idempotency key; no durable", "two producers may compute; one immutable put wins with an acknowledgement possibly UNKNOWN", "at most one explicitly acknowledged CREATED; every uncertain or losing producer is REUSED", "single-flight, host lock, putIfAbsent comparison and exact HEAD/GET", "uncertain and losing producers REUSED or clean failure", "one terminal identity and one durable", "NONE", "concurrent-retry.proof.json", { duplicationAssertions: Object.freeze([...noDuplicate, "createdClaims <= 1", "duplicateMasters == 0"]) }),
  definition("process scratch lifecycle", "PROCESS_INTERRUPTED_SCRATCH_REQUIRED", "after scratch becomes recovery-relevant", "attempt active or reconciliation-required", "scratch contains retry evidence", "authority marks retry/reconciliation required", "GC KEEP; reuse or replace under same identity", "terminal completion then ordinary retention", "clean terminal state", "CANCELLED", "scratch-recovery.proof.json"),
  definition("S9-008 Scratch GC", "GC_DURING_RECOVERY", "while retry/write/promotion/reconciliation is incomplete", "scratch non-terminal or protected", "unsafe cleanup could destroy evidence", "policy returns KEEP", "require complete terminal authority", "recovery proceeds with scratch intact", "no recovery scratch deleted", "NONE", "gc-recovery.proof.json", { identityAssertions: Object.freeze(["scratchIdentityBefore == scratchIdentityAfter"]), duplicationAssertions: Object.freeze(["recoveryScratchDeleteCount == 0"]) }),
  definition("complete S9 authority graph", "FINAL_REPLAY", "after all targeted recoveries", "same frozen plan and upstream authorities", "retry contamination or duplicates", "all stages exact or reconciliation-required until proved", "replay and compare measured authorities", "verified reuse across complete graph", "duplicateDurableArtifacts == 0 and duplicateMasters == 0", "NONE", "recovery-report.json", { identityAssertions: Object.freeze([...identity, "authorityGraphBefore == authorityGraphAfter"]), duplicationAssertions: Object.freeze(["duplicateDurableArtifacts == 0", "duplicateMasters == 0"]) }),
]);

export function createS9FaultInjectionMatrixV1(): S9FaultInjectionMatrixV1 {
  const scenarios = definitions.map((item, index) => freeze({ scenarioId: s9FaultScenarioIdsV1[index]!, ...item, identityAssertions: item.identityAssertions ?? identity, duplicationAssertions: item.duplicationAssertions ?? noDuplicate }));
  const payload = freeze({ schemaVersion: "s9-fault-injection-matrix.v1" as const, matrixVersion: "1.0.0" as const, scenarios: freeze(scenarios) });
  return freeze({ ...payload, contentHash: hash(payload as unknown as Json) });
}

export function rehydrateS9FaultInjectionMatrixV1(value: unknown): S9FaultInjectionMatrixV1 {
  const root = exact(value, ["schemaVersion", "matrixVersion", "scenarios", "contentHash"], "matrix");
  if (root.schemaVersion !== "s9-fault-injection-matrix.v1" || root.matrixVersion !== "1.0.0" || !Array.isArray(root.scenarios) || root.scenarios.length !== 16) fail("Matrix header or scenario count is invalid.");
  const fields = ["scenarioId", "boundary", "faultType", "injectionMoment", "stateBefore", "potentialEffect", "observedAfterFault", "reconciliationStrategy", "expectedRetry", "expectedTerminalResult", "identityAssertions", "duplicationAssertions", "errorClassification", "proofFile"] as const;
  const scenarios = root.scenarios.map((candidate, index) => { const item = exact(candidate, fields, `scenarios[${index}]`); const scenarioId = s9FaultScenarioIdsV1[index]!; if (item.scenarioId !== scenarioId || !classifications.has(item.errorClassification as S9FaultErrorClassificationV1) || typeof item.proofFile !== "string" || !/^[a-z0-9-]+(?:\.proof)?\.json$/u.test(item.proofFile)) fail(`scenarios[${index}] is invalid.`); return freeze({ scenarioId, boundary: text(item.boundary, "boundary"), faultType: text(item.faultType, "faultType"), injectionMoment: text(item.injectionMoment, "injectionMoment"), stateBefore: text(item.stateBefore, "stateBefore"), potentialEffect: text(item.potentialEffect, "potentialEffect"), observedAfterFault: text(item.observedAfterFault, "observedAfterFault"), reconciliationStrategy: text(item.reconciliationStrategy, "reconciliationStrategy"), expectedRetry: text(item.expectedRetry, "expectedRetry"), expectedTerminalResult: text(item.expectedTerminalResult, "expectedTerminalResult"), identityAssertions: list(item.identityAssertions, "identityAssertions"), duplicationAssertions: list(item.duplicationAssertions, "duplicationAssertions"), errorClassification: item.errorClassification as S9FaultErrorClassificationV1, proofFile: item.proofFile }); });
  const payload = freeze({ schemaVersion: "s9-fault-injection-matrix.v1" as const, matrixVersion: "1.0.0" as const, scenarios: freeze(scenarios) }); const normalized = freeze({ ...payload, contentHash: hash(payload as unknown as Json) });
  if (root.contentHash !== normalized.contentHash || canonical(value as Json) !== canonical(normalized as unknown as Json)) fail("Matrix contentHash or canonical content diverges."); return normalized;
}

export const s9FaultInjectionMatrixV1 = createS9FaultInjectionMatrixV1();

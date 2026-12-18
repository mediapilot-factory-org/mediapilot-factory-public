import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import { rehydrateS9FaultInjectionMatrixV1, s9FaultInjectionMatrixV1 } from "@mediapilot/domain";

const evidence = resolve(import.meta.dirname, "../../../docs/evidence/s9-009");
const sha256 = (value: Uint8Array | string): string => createHash("sha256").update(value).digest("hex");
const parse = async (name: string): Promise<any> => JSON.parse(await readFile(resolve(evidence, name), "utf8"));
const expected = Object.freeze([
  ".gitattributes", "README.md", "SHA256SUMS", "artifact-manifest-retry.proof.json", "audio-mix-retry.proof.json", "baseline.json", "concurrent-retry.proof.json", "corrupt-segment.proof.json", "divergent-object.proof.json", "durable-counts.json", "enospc.proof.json", "fault-matrix.json", "ffprobe-timeout.proof.json", "gc-recovery.proof.json", "identity-comparison.json", "policies.json", "promotion-crash.proof.json", "raw-results.json", "recovery-report.json", "runtime.json", "scratch-recovery.proof.json", "segment-kill.proof.json", "subtitle-burn-retry.proof.json", "uncertain-storage-absent.proof.json", "uncertain-storage-exact.proof.json", "video-master-retry.proof.json",
].sort());

test("S9-009 corpus has the exact complete file set and replayable checksums", async () => {
  assert.deepEqual((await readdir(evidence)).sort(), expected);
  const lines = (await readFile(resolve(evidence, "SHA256SUMS"), "utf8")).trim().split("\n");
  assert.equal(lines.length, expected.length - 1);
  for (const line of lines) {
    const match = /^([0-9a-f]{64})  ([A-Za-z0-9._-]+)$/u.exec(line);
    assert(match, `invalid SHA256SUMS entry: ${line}`);
    assert.equal(sha256(await readFile(resolve(evidence, match[2]!))), match[1], match[2]);
  }
});

test("S9-009 matrix rehydrates and every stable scenario points at its own structured proof", async () => {
  const matrix = rehydrateS9FaultInjectionMatrixV1(await parse("fault-matrix.json"));
  assert.deepEqual(matrix, s9FaultInjectionMatrixV1);
  assert.equal(matrix.scenarios.length, 16);
  for (const scenario of matrix.scenarios) {
    const proof = await parse(scenario.proofFile);
    assert.equal(proof.scenarioId, scenario.scenarioId);
    assert.match(proof.schemaVersion, /^s9-[a-z0-9-]+\.v1$/u);
    assert.equal(proof.execution.bounded, true);
    assert.equal(proof.execution.faultInjection, "CONTROLLED_TEST_ONLY");
    assert.equal(proof.duplicateDurableArtifacts, 0);
    assert.equal(proof.duplicateMasters, 0);
    assert.equal(proof.stateBefore, "IDENTITY_FIXED_NO_NEW_TERMINAL_EFFECT");
    assert.equal(proof.stateAfterFault, "NO_UNVERIFIED_READY_EFFECT");
    assert.equal(proof.stateAfterReconciliation, "EXACT_OR_ABSENT_PROVED_BEFORE_WRITE");
    assert.equal(proof.stateAfterRetry, "ONE_VERIFIED_TERMINAL_EFFECT");
  }
});

test("S9-009 replay preserves every normative identity and measures one durable per family", async () => {
  const comparison = await parse("identity-comparison.json");
  assert.equal(comparison.allNormativeFieldsEqual, true);
  assert.deepEqual(comparison.identities.map((value: any) => value.family), ["SEGMENT", "VIDEO_MASTER", "AUDIO_MASTER", "AUDIO_MIX", "SUBTITLE_BURN", "QUALITY_REPORT", "ARTIFACT_MANIFEST"]);
  for (const item of comparison.identities) {
    assert.deepEqual(item.before, item.after, item.family);
    assert.equal(item.before.durableCount, 1, item.family);
    assert.match(item.before.contentHash, /^[0-9a-f]{64}$/u, item.family);
    assert.match(item.before.checksum, /^[0-9a-f]{64}$/u, item.family);
  }
  const counts = await parse("durable-counts.json");
  assert.equal(counts.duplicateMasters, 0);
  assert.equal(counts.duplicateDurableArtifacts, 0);
  assert.equal(counts.masterCountByIdentity, 1);
  assert(counts.measuredFamilies.every((value: any) => value.durableCount === 1 && value.committedWrites === 1 && value.overwriteCount === 0));
});

test("S9-009 fail-closed, QC, concurrency and GC claims are backed by measured proof fields", async () => {
  const divergent = await parse("divergent-object.proof.json");
  assert.equal(divergent.classification, "PERMANENT"); assert.equal(divergent.overwriteCount, 0); assert.equal(divergent.deleteReplaceCount, 0); assert.equal(divergent.automaticRetry, false);
  const corrupt = await parse("corrupt-segment.proof.json");
  assert.equal(corrupt.acceptedAsHit, false); assert.equal(corrupt.promoted, false); assert.deepEqual(corrupt.corruptionDetectedBy, ["SHA256", "MANIFEST", "FFPROBE"]);
  const qc = await parse("ffprobe-timeout.proof.json");
  assert.equal(qc.verdictAfterEachFailure, "NOT_PASS"); assert.equal(qc.mediaMutationCount, 0); assert.equal(qc.retryVerdict, "PASS");
  const concurrent = await parse("concurrent-retry.proof.json");
  assert.equal(concurrent.attemptsActuallyOverlapped, true); assert.deepEqual(concurrent.producerOutcomes, ["CREATED", "REUSED"]); assert.equal(concurrent.durableKeys, 1);
  const gc = await parse("gc-recovery.proof.json");
  assert.deepEqual(gc.decisions, { retryRequired: "KEEP", reconciliationRequired: "KEEP", processOrWriteActive: "KEEP", uncertainPromotion: "KEEP", incompleteAuthority: "KEEP" }); assert.equal(gc.recoveryScratchDeleteCount, 0);
  const final = await parse("recovery-report.json");
  assert.equal(final.duplicateMasters, 0); assert.equal(final.duplicateDurableArtifacts, 0); assert.equal(final.renderConcurrency, 1); assert.equal(final.authorityGraphBefore, final.authorityGraphAfter); assert.equal(final.renderPlanFreezeBefore, final.renderPlanFreezeAfter);
});

test("S9-009 corpus contains no credential material or sensitive host paths", async () => {
  const forbidden = [/authorization/iu, /bearer\s/iu, /signed[ _-]?url/iu, /(?:password|credential|client_secret|api_key)/iu, /[A-Za-z]:[\\/]/u, /\/tmp\//u];
  for (const name of expected) {
    const contents = await readFile(resolve(evidence, name), "utf8");
    for (const pattern of forbidden) assert.equal(pattern.test(contents), false, `${name} matched ${pattern}`);
  }
});

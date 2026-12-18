import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";

import { hashRenderScratchJsonV1, rehydrateRenderScratchGcDryRunV1, renderScratchRetentionPolicyV1 } from "../src/index.js";

const root = new URL("../../../docs/evidence/s9-008/", import.meta.url);
const expected = [".gitattributes", "README.md", "SHA256SUMS", "apply.report.json", "batch-continuation.proof.json", "crash-rerun.proof.json", "deadline.proof.json", "deletion.proof.json", "disk-pressure.proof.json", "dry-run.report.json", "eligible.proof.json", "inventory.initial.json", "link-safety.proof.json", "policy.json", "protected.after.json", "toctou-race.proof.json", "unsafe-path.proof.json"];

test("S9-008 corpus is exact, replayable, hashed, sanitized, and fail-closed", async () => {
  assert.deepEqual((await readdir(root)).sort(), expected);
  const sums = await readFile(new URL("SHA256SUMS", root), "utf8");
  for (const line of sums.trim().split(/\r?\n/u)) {
    const [digest, name] = line.split("  ");
    assert.equal(createHash("sha256").update(await readFile(new URL(name!, root))).digest("hex"), digest);
  }
  const policy = JSON.parse(await readFile(new URL("policy.json", root), "utf8"));
  assert.deepEqual(policy, renderScratchRetentionPolicyV1); assert.equal(policy.policyVersion, "1.0.1"); assert.equal(policy.retentionMs, 172_800_000); assert.equal(policy.diskPressureRelaxesEligibility, false); assert.equal(policy.maxRunDurationBoundary, "NO_DESTRUCTIVE_EFFECT_AT_OR_AFTER_DEADLINE");
  const dryRun = rehydrateRenderScratchGcDryRunV1(JSON.parse(await readFile(new URL("dry-run.report.json", root), "utf8")));
  assert.equal(dryRun.mode, "DRY_RUN"); assert.equal(dryRun.counts.DELETE, 1); assert.equal(dryRun.counts.KEEP, 4);
  assert.equal(dryRun.candidates.find((item) => item.snapshot.itemId === "eligible-at-48h")?.reasonCode, "DELETE_ELIGIBLE");
  assert.equal(dryRun.candidates.find((item) => item.snapshot.itemId === "active-write")?.reasonCode, "KEEP_ACTIVE");
  assert.equal(dryRun.candidates.find((item) => item.snapshot.itemId === "recent-lease")?.reasonCode, "KEEP_ACTIVE");
  assert.equal(dryRun.candidates.find((item) => item.snapshot.itemId === "missing-authority")?.reasonCode, "KEEP_UNCERTAIN");
  assert.equal(dryRun.candidates.find((item) => item.snapshot.itemId === "segment-cache")?.reasonCode, "KEEP_PROTECTED_CATEGORY");
  const apply = JSON.parse(await readFile(new URL("apply.report.json", root), "utf8")); const { reportHash, ...applyPayload } = apply;
  assert.equal(hashRenderScratchJsonV1(applyPayload), reportHash); assert.equal(apply.metrics.deleted, 1); assert.equal(apply.metrics.kept, 0);
  const rerun = JSON.parse(await readFile(new URL("crash-rerun.proof.json", root), "utf8")); assert.equal(rerun.injectedCrashAfterDeletionEffect, "INJECTED_CRASH_AFTER_FIRST_EXACT_DELETION"); assert.equal(rerun.deletionEffectsAfterCrash, 1); assert.equal(rerun.afterCrash.first.status, "NOT_FOUND"); assert.equal(rerun.afterCrash.second.status, "MATCH"); assert.equal(rerun.rerun.metrics.reconciledAbsent, 1); assert.equal(rerun.rerun.metrics.deleted, 1); assert.equal(rerun.totalUniqueDeletionEffects, 2); assert.equal(rerun.afterRerun.first.status, "NOT_FOUND"); assert.equal(rerun.afterRerun.second.status, "NOT_FOUND");
  const protectedAfter = JSON.parse(await readFile(new URL("protected.after.json", root), "utf8")); assert.equal(protectedAfter.active.status, "MATCH"); assert.equal(protectedAfter.recentLease.status, "MATCH"); assert.equal(protectedAfter.recentLeaseDecision.reasonCode, "KEEP_ACTIVE"); assert.equal(protectedAfter.missingAuthority.status, "MATCH"); assert.equal(protectedAfter.missingAuthorityDecision.reasonCode, "KEEP_UNCERTAIN"); assert.equal(protectedAfter.segmentCache.status, "MATCH");
  const race = JSON.parse(await readFile(new URL("toctou-race.proof.json", root), "utf8")); assert.equal(race.sameSize, true); assert.equal(race.sameMtime, true); assert.equal(race.differentSha256, true); assert.equal(race.deleteResult.status, "IDENTITY_MISMATCH"); assert.equal(race.replacementAfter.exists, true);
  const link = JSON.parse(await readFile(new URL("link-safety.proof.json", root), "utf8")); assert.equal(link.creation, "SUPPORTED"); assert.equal(link.result.status, "UNSAFE");
  const batch = JSON.parse(await readFile(new URL("batch-continuation.proof.json", root), "utf8")); const firstBatch = rehydrateRenderScratchGcDryRunV1(batch.firstBatch); const secondBatch = rehydrateRenderScratchGcDryRunV1(batch.secondBatch); assert.equal(batch.inventoryEntries, 101); assert.equal(firstBatch.candidates.length, 100); assert.equal(firstBatch.limitsReached.entries, true); assert.equal(secondBatch.candidates.length, 1); assert.equal(batch.progressedItemId, "batch-100");
  const deadline = JSON.parse(await readFile(new URL("deadline.proof.json", root), "utf8")); assert.equal(deadline.deleteCalls, 0); assert.equal(deadline.report.results[0].status, "KEPT_TIME_LIMIT");
  const unsafe = JSON.parse(await readFile(new URL("unsafe-path.proof.json", root), "utf8")); assert.equal(unsafe.result.status, "UNSAFE");
  const pressure = JSON.parse(await readFile(new URL("disk-pressure.proof.json", root), "utf8")); assert.equal(pressure.decision.reasonCode, "KEEP_UNCERTAIN");
  for (const name of expected.filter((value) => value.endsWith(".json"))) {
    const text = await readFile(new URL(name, root), "utf8"); assert.doesNotMatch(text, /[A-Z]:\\|\/tmp\/|AppData|Users\\|token|password|secret/ui);
  }
});

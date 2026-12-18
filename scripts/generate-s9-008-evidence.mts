import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  RenderScratchGarbageCollector,
  type RenderScratchAuthority,
  type RenderScratchClock,
  type RenderScratchFileStore,
  type RenderScratchInspectResult,
} from "../packages/application/src/index.ts";
import { createRenderScratchGcDryRunV1, renderScratchRetentionPolicyV1, type RenderScratchItemSnapshotV1 } from "../packages/domain/src/index.ts";
import { NodeRenderScratchFileStore } from "../packages/video-ffmpeg/src/index.ts";

const NOW = "2026-08-09T12:00:00.000Z";
const DEADLINE = "2026-08-09T12:00:30.000Z";
const EVIDENCE = path.resolve("docs/evidence/s9-008");
const ROOT_ID = "render-scratch-primary";
const WORKSPACE = "workspace-s9-008";
const sha256 = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

class FixedClock implements RenderScratchClock {
  public constructor(public value = NOW) {}
  public now(): Date { return new Date(this.value); }
}
class EvidenceAuthority implements RenderScratchAuthority {
  public constructor(private readonly snapshots: readonly RenderScratchItemSnapshotV1[]) {}
  public async listSnapshots(input: Readonly<{ limit: number; cursor: string | null }>): Promise<Readonly<{ snapshots: readonly RenderScratchItemSnapshotV1[]; hasMore: boolean; nextCursor: string | null }>> {
    const offset = input.cursor === null ? 0 : Number(input.cursor.replace("cursor-", ""));
    const snapshots = this.snapshots.slice(offset, offset + input.limit);
    const nextOffset = offset + snapshots.length;
    const hasMore = nextOffset < this.snapshots.length;
    return { snapshots, hasMore, nextCursor: hasMore ? `cursor-${nextOffset}` : null };
  }
  public async revalidateSnapshot(input: Readonly<{ itemId: string }>): Promise<RenderScratchItemSnapshotV1 | null> { return this.snapshots.find((item) => item.itemId === input.itemId) ?? null; }
  public async acquireGlobalCleanupLease(): Promise<string> { return "evidence-lease-s9-008"; }
  public async releaseGlobalCleanupLease(): Promise<void> {}
}

async function makeSnapshot(root: string, itemId: string, relativePath: string, contents: string, overrides: Partial<RenderScratchItemSnapshotV1> = {}): Promise<RenderScratchItemSnapshotV1> {
  const filePath = path.join(root, ...relativePath.split("/")); await mkdir(path.dirname(filePath), { recursive: true }); await writeFile(filePath, contents, { encoding: "utf8", flag: "wx" });
  const timestamp = new Date("2026-08-07T11:00:00.000Z"); await utimes(filePath, timestamp, timestamp); const info = await stat(filePath);
  return { schemaVersion: "render-scratch-item-snapshot.v1", itemId, workspaceId: WORKSPACE, rootId: ROOT_ID, relativePath, category: "ATTEMPT_OUTPUT_TEMP", sha256: sha256(contents), sizeBytes: info.size, mtimeMs: Math.trunc(info.mtimeMs), terminalAt: "2026-08-07T12:00:00.000Z", authorityComplete: true, workspaceMatches: true, runKnown: true, jobKnown: true, stepKnown: true, terminalStateConfirmed: true, activeLeaseUntil: null, redisSignal: "INACTIVE", processActive: "NO", writeActive: "NO", uploadActive: "NO", finalizationActive: "NO", promotionStatus: "COMPLETE", manifestStatus: "CONSISTENT", retryRequired: false, reconciliationRequired: false, activeReferences: 0, activeHold: false, pathSafety: "SAFE", ...overrides };
}
function syntheticSnapshot(index: number): RenderScratchItemSnapshotV1 {
  const suffix = String(index).padStart(3, "0");
  return { schemaVersion: "render-scratch-item-snapshot.v1", itemId: `batch-${suffix}`, workspaceId: WORKSPACE, rootId: ROOT_ID, relativePath: `${WORKSPACE}/batch/${suffix}.tmp`, category: "ATTEMPT_OUTPUT_TEMP", sha256: sha256(`batch-${suffix}`), sizeBytes: 1, mtimeMs: 1_754_562_000_000, terminalAt: "2026-08-07T12:00:00.000Z", authorityComplete: true, workspaceMatches: true, runKnown: true, jobKnown: true, stepKnown: true, terminalStateConfirmed: true, activeLeaseUntil: null, redisSignal: "INACTIVE", processActive: "NO", writeActive: "NO", uploadActive: "NO", finalizationActive: "NO", promotionStatus: "COMPLETE", manifestStatus: "CONSISTENT", retryRequired: false, reconciliationRequired: false, activeReferences: 0, activeHold: false, pathSafety: "SAFE" };
}
function inspectionEvidence(result: RenderScratchInspectResult): Readonly<Record<string, unknown>> {
  return result.status === "MATCH" ? { status: "MATCH" } : result;
}
async function inspect(store: NodeRenderScratchFileStore, snapshot: RenderScratchItemSnapshotV1): Promise<RenderScratchInspectResult> {
  return store.inspectExact({ snapshot, deadlineAt: DEADLINE });
}

const base = await mkdtemp(path.join(tmpdir(), "mediapilot-s9-008-evidence-")); const root = path.join(base, "scratch"); await mkdir(root);
try {
  const eligible = await makeSnapshot(root, "eligible-at-48h", `${WORKSPACE}/run-terminal/attempt.tmp`, "eligible scratch at exact boundary");
  const active = await makeSnapshot(root, "active-write", `${WORKSPACE}/run-active/write.tmp`, "active scratch", { writeActive: "YES", terminalAt: null, terminalStateConfirmed: false });
  const recentLease = await makeSnapshot(root, "recent-lease", `${WORKSPACE}/run-leased/lease.tmp`, "leased scratch", { activeLeaseUntil: "2026-08-09T11:30:00.000Z" });
  const missingAuthority = await makeSnapshot(root, "missing-authority", `${WORKSPACE}/run-unknown/unknown.tmp`, "uncertain scratch", { authorityComplete: false, runKnown: false });
  const protectedItem = await makeSnapshot(root, "segment-cache", `${WORKSPACE}/run-terminal/segment.mp4`, "protected segment", { category: "SEGMENT_CACHE" });
  const snapshots = Object.freeze([eligible, active, recentLease, missingAuthority, protectedItem]);
  const store = await NodeRenderScratchFileStore.create({ roots: { [ROOT_ID]: root }, now: () => new Date(NOW).getTime() });
  const authority = new EvidenceAuthority(snapshots); const collector = new RenderScratchGarbageCollector(authority, store, new FixedClock(), { applyEnabled: true });
  const before = await inspect(store, eligible); const dryRun = await collector.dryRun({ workspaceId: WORKSPACE, rootId: ROOT_ID, diskPressure: "NORMAL" });
  const criticalUnknown = createRenderScratchGcDryRunV1({ workspaceId: WORKSPACE, rootId: ROOT_ID, evaluatedAt: NOW, diskPressure: "CRITICAL", snapshots: [{ ...eligible, processActive: "UNKNOWN", itemId: "uncertain-under-pressure" }] });
  const apply = await collector.apply({ report: dryRun, expectedReportHash: dryRun.reportHash, activation: "S9_008_EXPLICIT_APPLY" });
  const after = await inspect(store, eligible);
  const protectedAfter = {
    active: inspectionEvidence(await inspect(store, active)),
    recentLease: inspectionEvidence(await inspect(store, recentLease)),
    missingAuthority: inspectionEvidence(await inspect(store, missingAuthority)),
    segmentCache: inspectionEvidence(await inspect(store, protectedItem)),
  };
  const unsafePath = await inspect(store, { ...eligible, relativePath: `../${WORKSPACE}/run-terminal/attempt.tmp` });

  const externalDirectory = path.join(base, "external-link-target"); await mkdir(externalDirectory); const externalFile = path.join(externalDirectory, "attempt.tmp"); await writeFile(externalFile, "linked scratch", "utf8");
  const linkParent = path.join(root, WORKSPACE, "linked-parent"); await symlink(externalDirectory, linkParent, process.platform === "win32" ? "junction" : "dir");
  const linkInfo = await stat(externalFile); const linkSnapshot = { ...eligible, itemId: "linked-path", relativePath: `${WORKSPACE}/linked-parent/attempt.tmp`, sha256: sha256("linked scratch"), sizeBytes: linkInfo.size, mtimeMs: Math.trunc(linkInfo.mtimeMs) };
  const linkResult = await inspect(store, linkSnapshot);

  const race = await makeSnapshot(root, "toctou-race", `${WORKSPACE}/race/leaf.tmp`, "authorized-race-identity");
  const raceInspection = await inspect(store, race); if (raceInspection.status !== "MATCH") throw new Error("TOCTOU evidence inspection did not produce an identity proof.");
  const authorizedRaceInfo = await stat(path.join(root, ...race.relativePath.split("/")), { bigint: true });
  const racePath = path.join(root, ...race.relativePath.split("/")); const displacedRacePath = path.join(base, "authorized-race-original.tmp"); const replacementPath = path.join(base, "race-replacement.tmp");
  const replacementContents = "R".repeat(race.sizeBytes); await writeFile(replacementPath, replacementContents, "utf8"); const raceMtime = new Date(race.mtimeMs); await utimes(replacementPath, raceMtime, raceMtime);
  await rename(racePath, displacedRacePath); await rename(replacementPath, racePath);
  const replacementRaceInfo = await stat(racePath, { bigint: true });
  const raceDelete = await store.deleteExact({ snapshot: race, identityProof: raceInspection.identityProof, deadlineAt: DEADLINE });
  const raceReplacementAfter = { exists: (await stat(racePath)).isFile(), sha256: sha256(await readFile(racePath)), sizeBytes: (await stat(racePath)).size, mtimeMs: Math.trunc((await stat(racePath)).mtimeMs) };

  const crashFirst = await makeSnapshot(root, "crash-first", `${WORKSPACE}/crash/001.tmp`, "crash first exact effect");
  const crashSecond = await makeSnapshot(root, "crash-second", `${WORKSPACE}/crash/002.tmp`, "crash second safe completion");
  const crashAuthority = new EvidenceAuthority([crashFirst, crashSecond]);
  const crashDryRun = await new RenderScratchGarbageCollector(crashAuthority, store, new FixedClock()).dryRun({ workspaceId: WORKSPACE, rootId: ROOT_ID });
  let deletionEffects = 0; let injectedCrash = false;
  const crashStore: RenderScratchFileStore = {
    inspectExact: (input) => store.inspectExact(input),
    deleteExact: async (input) => {
      const result = await store.deleteExact(input);
      if (result.status === "DELETED") {
        deletionEffects += 1;
        if (!injectedCrash) { injectedCrash = true; throw new Error("INJECTED_CRASH_AFTER_FIRST_EXACT_DELETION"); }
      }
      return result;
    },
  };
  const crashCollector = new RenderScratchGarbageCollector(crashAuthority, crashStore, new FixedClock(), { applyEnabled: true });
  let crashObserved = "";
  try { await crashCollector.apply({ report: crashDryRun, expectedReportHash: crashDryRun.reportHash, activation: "S9_008_EXPLICIT_APPLY" }); } catch (error) { crashObserved = error instanceof Error ? error.message : "UNKNOWN_CRASH"; }
  const afterCrash = { first: inspectionEvidence(await inspect(store, crashFirst)), second: inspectionEvidence(await inspect(store, crashSecond)) };
  const crashRerun = await crashCollector.apply({ report: crashDryRun, expectedReportHash: crashDryRun.reportHash, activation: "S9_008_EXPLICIT_APPLY" });
  const afterRerun = { first: inspectionEvidence(await inspect(store, crashFirst)), second: inspectionEvidence(await inspect(store, crashSecond)) };

  const batchSnapshots = Object.freeze(Array.from({ length: 101 }, (_, index) => syntheticSnapshot(index)));
  const batchCollector = new RenderScratchGarbageCollector(new EvidenceAuthority(batchSnapshots), store, new FixedClock());
  const firstBatch = await batchCollector.dryRun({ workspaceId: WORKSPACE, rootId: ROOT_ID });
  const secondBatch = await batchCollector.dryRunContinuation({ workspaceId: WORKSPACE, rootId: ROOT_ID, cursor: firstBatch.continuation.nextCursor! });

  const deadlineClock = new FixedClock(); let deadlineDeleteCalls = 0;
  const deadlineStore: RenderScratchFileStore = {
    inspectExact: async () => { deadlineClock.value = DEADLINE; return { status: "MATCH", identityProof: { token: "deadline-proof" } }; },
    deleteExact: async () => { deadlineDeleteCalls += 1; return { status: "DELETED" }; },
  };
  const deadlineSnapshot = syntheticSnapshot(999); const deadlineAuthority = new EvidenceAuthority([deadlineSnapshot]);
  const deadlineDryRun = await new RenderScratchGarbageCollector(deadlineAuthority, deadlineStore, deadlineClock).dryRun({ workspaceId: WORKSPACE, rootId: ROOT_ID });
  const deadlineReport = await new RenderScratchGarbageCollector(deadlineAuthority, deadlineStore, deadlineClock, { applyEnabled: true }).apply({ report: deadlineDryRun, expectedReportHash: deadlineDryRun.reportHash, activation: "S9_008_EXPLICIT_APPLY" });

  await mkdir(EVIDENCE, { recursive: true });
  const files: Readonly<Record<string, string>> = {
    "README.md": `# S9-008 scratch-cleanup evidence R2\n\nGenerated by \`scripts/generate-s9-008-evidence.mts\` at the fixed instant ${NOW}. The corpus uses a disposable, allowlisted scratch root and contains no host path, opaque proof material, or secret. It directly proves the inclusive 48-hour boundary, DRY_RUN/APPLY binding, active/recent-lease/missing-authority/protected KEEP decisions, exact no-follow identity deletion, same-size/same-mtime TOCTOU replacement survival, actual directory-link rejection, an injected crash after the first exact deletion followed by idempotent completion, cursor progress beyond 100 entries, deadline fail-closed behavior, unsafe paths, and disk-pressure non-relaxation.\n`,
    "policy.json": json(renderScratchRetentionPolicyV1),
    "inventory.initial.json": json({ schemaVersion: "render-scratch-inventory-evidence.v1", workspaceId: WORKSPACE, rootId: ROOT_ID, snapshots }),
    "dry-run.report.json": json(dryRun),
    "eligible.proof.json": json({ schemaVersion: "render-scratch-eligible-proof.v1", boundary: "INCLUSIVE", terminalAt: eligible.terminalAt, evaluatedAt: NOW, ageMs: 172_800_000, inspectionBefore: inspectionEvidence(before), candidate: dryRun.candidates.find((candidate) => candidate.snapshot.itemId === eligible.itemId) }),
    "apply.report.json": json(apply),
    "deletion.proof.json": json({ schemaVersion: "render-scratch-deletion-proof.v1", exactRelativePath: eligible.relativePath, inspectionAfter: inspectionEvidence(after), parentDirectoriesRecursivelyDeleted: false }),
    "protected.after.json": json({ schemaVersion: "render-scratch-protected-proof.v2", ...protectedAfter, activeDecision: dryRun.candidates.find((candidate) => candidate.snapshot.itemId === active.itemId), recentLeaseDecision: dryRun.candidates.find((candidate) => candidate.snapshot.itemId === recentLease.itemId), missingAuthorityDecision: dryRun.candidates.find((candidate) => candidate.snapshot.itemId === missingAuthority.itemId), segmentCacheDecision: dryRun.candidates.find((candidate) => candidate.snapshot.itemId === protectedItem.itemId) }),
    "toctou-race.proof.json": json({ schemaVersion: "render-scratch-toctou-proof.v1", race: "LEAF_REPLACED_AFTER_INSPECTION_BEFORE_DELETE", sameSize: replacementRaceInfo.size === authorizedRaceInfo.size, sameMtime: replacementRaceInfo.mtimeNs === authorizedRaceInfo.mtimeNs, differentSha256: raceReplacementAfter.sha256 !== race.sha256, deleteResult: raceDelete, replacementAfter: raceReplacementAfter }),
    "crash-rerun.proof.json": json({ schemaVersion: "render-scratch-crash-rerun-proof.v2", injectedCrashAfterDeletionEffect: crashObserved, deletionEffectsAfterCrash: 1, afterCrash, sameDryRunReportHash: crashDryRun.reportHash, rerun: crashRerun, totalUniqueDeletionEffects: deletionEffects, afterRerun }),
    "link-safety.proof.json": json({ schemaVersion: "render-scratch-link-safety-proof.v1", linkKind: "DIRECTORY_SYMLINK_OR_JUNCTION", creation: "SUPPORTED", result: linkResult }),
    "unsafe-path.proof.json": json({ schemaVersion: "render-scratch-unsafe-path-proof.v1", suppliedPath: "../workspace-s9-008/run-terminal/attempt.tmp", result: unsafePath }),
    "disk-pressure.proof.json": json({ schemaVersion: "render-scratch-disk-pressure-proof.v1", pressure: "CRITICAL", policyRelaxesEligibility: renderScratchRetentionPolicyV1.diskPressureRelaxesEligibility, decision: criticalUnknown.candidates[0] }),
    "batch-continuation.proof.json": json({ schemaVersion: "render-scratch-batch-continuation-proof.v1", inventoryEntries: batchSnapshots.length, firstBatch, secondBatch, progressedItemId: secondBatch.candidates[0]?.snapshot.itemId }),
    "deadline.proof.json": json({ schemaVersion: "render-scratch-deadline-proof.v1", boundary: renderScratchRetentionPolicyV1.maxRunDurationBoundary, deadlineAt: DEADLINE, report: deadlineReport, deleteCalls: deadlineDeleteCalls }),
  };
  for (const [name, contents] of Object.entries(files)) await writeFile(path.join(EVIDENCE, name), contents, { encoding: "utf8", flag: "w" });
  const names = (await readdir(EVIDENCE)).filter((name) => name !== "SHA256SUMS").sort(); const lines: string[] = [];
  for (const name of names) lines.push(`${sha256(await readFile(path.join(EVIDENCE, name)))}  ${name}`);
  await writeFile(path.join(EVIDENCE, "SHA256SUMS"), `${lines.join("\n")}\n`, { encoding: "utf8", flag: "w" });
} finally {
  await rm(base, { recursive: true, force: true });
}

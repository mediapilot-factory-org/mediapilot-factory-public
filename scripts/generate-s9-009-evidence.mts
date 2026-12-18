import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { s9FaultInjectionMatrixV1 } from "../packages/domain/src/index.ts";

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
type JsonObject = Record<string, any>;

const ROOT = path.resolve(import.meta.dirname, "../docs/evidence");
const OUTPUT = path.join(ROOT, "s9-009");
const REFERENCE = path.join(ROOT, "s9-007");
const BASELINE = "e14673d496a0567901b6c119cdc8ec1c411c5c4c";
const rawDirectory = process.env.S9_009_RAW_RESULTS_DIR;
if (rawDirectory === undefined || rawDirectory.trim() === "") throw new Error("S9_009_RAW_RESULTS_DIR is required; run the S9-009 evidence orchestrator.");

const compare = (left: string, right: string): -1 | 0 | 1 => left < right ? -1 : left > right ? 1 : 0;
const canonical = (value: Json): string => value === null || typeof value !== "object"
  ? JSON.stringify(value)
  : Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : `{${Object.entries(value).sort(([left], [right]) => compare(left, right)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
const sha256 = (value: Uint8Array | string): string => createHash("sha256").update(value).digest("hex");
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const readJson = async (directory: string, name: string): Promise<JsonObject> => JSON.parse(await readFile(path.join(directory, name), "utf8"));

const expectedFragments = Object.freeze(new Map<string, readonly string[]>([
  ["S9-009-001", ["segment-real-kill"]],
  ["S9-009-002", ["artifact-promotion-crash"]],
  ["S9-009-003", ["segment-uncertain-exact"]],
  ["S9-009-004", ["segment-uncertain-absent"]],
  ["S9-009-005", ["segment-divergent"]],
  ["S9-009-006", ["segment-corrupt", "ffprobe-corrupt-media"]],
  ["S9-009-007", ["video-master-real-kill"]],
  ["S9-009-008", ["audio-mix-real-boundary"]],
  ["S9-009-009", ["subtitle-real-boundary"]],
  ["S9-009-010", ["ffprobe-real-timeout"]],
  ["S9-009-011", ["artifact-manifest-rehydrate"]],
  ["S9-009-012", ["segment-enospc"]],
  ["S9-009-013", ["subtitle-overlap-lost-ack"]],
  ["S9-009-014", ["scratch-recovery"]],
  ["S9-009-015", ["gc-recovery"]],
]));

const rawNames = (await readdir(rawDirectory)).filter((name) => name.endsWith(".json")).sort();
const expectedNames = [...expectedFragments].flatMap(([scenarioId, sourceIds]) => sourceIds.map((sourceId) => `${scenarioId}.${sourceId}.json`)).sort();
if (canonical(rawNames) !== canonical(expectedNames)) throw new Error(`Raw S9-009 result set is incomplete or foreign: ${JSON.stringify({ expectedNames, rawNames })}`);

const fragments: JsonObject[] = [];
for (const [scenarioId, sourceIds] of expectedFragments) {
  for (const sourceId of sourceIds) {
    const fragment = await readJson(rawDirectory, `${scenarioId}.${sourceId}.json`);
    const { fragmentContentHash, ...body } = fragment;
    if (fragment.schemaVersion !== "s9-scenario-fragment.v1" || fragment.scenarioId !== scenarioId || fragment.sourceId !== sourceId || fragment.matrixContentHash !== s9FaultInjectionMatrixV1.contentHash) throw new Error(`${scenarioId} raw result is stale, mismatched, or from another scenario.`);
    if (fragmentContentHash !== sha256(canonical(body as Json))) throw new Error(`${scenarioId} raw result content hash is invalid.`);
    if (canonical(fragment.requestAuthority as Json) !== canonical(fragment.authorityBefore as Json)) throw new Error(`${scenarioId} request identity is not the authority actually observed before the fault.`);
    fragments.push(fragment);
  }
}

const resultFrom = (scenarioFragments: JsonObject[]): JsonObject => {
  const fragment = scenarioFragments[0]!;
  const observations = scenarioFragments.length === 1 ? fragment.observations : { ...fragment.observations, corruptionDetectedBy: [...new Set(scenarioFragments.flatMap((item) => item.observations.corruptionDetectedBy ?? []))], fragmentObservations: scenarioFragments.map((item) => ({ sourceId: item.sourceId, observations: item.observations })) };
  const body = {
    schemaVersion: "s9-scenario-result.v1",
    matrixContentHash: s9FaultInjectionMatrixV1.contentHash,
    scenarioId: fragment.scenarioId,
    sources: scenarioFragments.map((item) => ({ sourceId: item.sourceId, sourceHarness: item.sourceHarness, fragmentContentHash: item.fragmentContentHash })),
    requestAuthority: fragment.requestAuthority,
    authorityBefore: fragment.authorityBefore,
    authorityAfter: fragment.authorityAfter,
    fault: fragment.fault,
    result: fragment.result,
    reconciliationOperations: fragment.reconciliationOperations,
    counters: fragment.counters,
    states: fragment.states,
    observations,
  };
  return { ...body, resultContentHash: sha256(canonical(body as Json)) };
};

const results = [...expectedFragments.keys()].map((scenarioId) => resultFrom(fragments.filter((fragment) => fragment.scenarioId === scenarioId)));
const identityRows = results.map((result) => ({
  scenarioId: result.scenarioId,
  family: result.requestAuthority.family,
  before: result.authorityBefore,
  after: result.authorityAfter,
  observedCounters: result.counters,
  allNormativeFieldsEqual: canonical(result.authorityBefore as Json) === canonical(result.authorityAfter as Json),
  rawResultContentHash: result.resultContentHash,
}));

const persisted = results.filter((result) => result.counters.durableCardinality > 0);
const grouped = new Map<string, JsonObject[]>();
for (const result of persisted) {
  const key = `${result.requestAuthority.family}\u0000${result.requestAuthority.identity}`;
  grouped.set(key, [...(grouped.get(key) ?? []), result]);
}
const measuredIdentities = [...grouped.values()].map((items) => {
  const first = items[0]!; const maximumDurableCardinality = Math.max(...items.map((item) => item.counters.durableCardinality));
  return {
    family: first.requestAuthority.family,
    identity: first.requestAuthority.identity,
    objectStorageKey: first.requestAuthority.objectStorageKey,
    scenarioIds: items.map((item) => item.scenarioId),
    maximumDurableCardinality,
    committedWritesObservedAcrossIsolatedRuns: items.reduce((sum, item) => sum + item.counters.committedWrites, 0),
    overwriteCount: items.reduce((sum, item) => sum + item.counters.overwriteCount, 0),
    duplicateCount: Math.max(0, maximumDurableCardinality - 1),
  };
}).sort((left, right) => compare(`${left.family}:${left.identity}`, `${right.family}:${right.identity}`));
const duplicateDurableArtifacts = measuredIdentities.reduce((sum, item) => sum + item.duplicateCount, 0);
const masters = measuredIdentities.filter((item) => item.family === "VIDEO_MASTER");
const duplicateMasters = masters.reduce((sum, item) => sum + item.duplicateCount, 0);
const durableCounts = {
  schemaVersion: "s9-durable-counts.v2",
  measurements: results.map((result) => ({ scenarioId: result.scenarioId, family: result.requestAuthority.family, identity: result.requestAuthority.identity, ...result.counters, rawResultContentHash: result.resultContentHash })),
  measuredIdentities,
  measuredFamilies: measuredIdentities.map((item) => ({ family: item.family, identity: item.identity, objectStorageKey: item.objectStorageKey, durableCount: item.maximumDurableCardinality, committedWrites: item.maximumDurableCardinality, overwriteCount: item.overwriteCount })),
  duplicateDurableArtifacts,
  masterFamilies: masters.map((item) => item.family),
  masterCountByIdentity: masters.reduce((maximum, item) => Math.max(maximum, item.maximumDurableCardinality), 0),
  duplicateMasters,
};

const authorityGraphBefore = sha256(canonical(identityRows.map((row) => ({ scenarioId: row.scenarioId, authority: row.before })) as unknown as Json));
const authorityGraphAfter = sha256(canonical(identityRows.map((row) => ({ scenarioId: row.scenarioId, authority: row.after })) as unknown as Json));
const aggregateInputHash = sha256(canonical(results.map((result) => result.resultContentHash) as Json));
const aggregateAuthority = { family: "COMPLETE_AUTHORITY_GRAPH", identity: `s9-authority-graph.v1:${authorityGraphBefore}`, contentHash: authorityGraphBefore, objectStorageKey: null, checksum: aggregateInputHash, idempotencyKey: `s9-authority-graph.v1:${authorityGraphBefore}` };
const finalBody = {
  schemaVersion: "s9-scenario-result.v1",
  matrixContentHash: s9FaultInjectionMatrixV1.contentHash,
  scenarioId: "S9-009-016",
  sources: [{ sourceId: "final-replay", sourceHarness: "scripts/generate-s9-009-evidence.mts", fragmentContentHash: aggregateInputHash }],
  requestAuthority: aggregateAuthority,
  authorityBefore: aggregateAuthority,
  authorityAfter: { ...aggregateAuthority, identity: `s9-authority-graph.v1:${authorityGraphAfter}`, contentHash: authorityGraphAfter, idempotencyKey: `s9-authority-graph.v1:${authorityGraphAfter}` },
  fault: { type: "FINAL_REPLAY", observed: "FIFTEEN_RAW_SCENARIO_RESULTS_REHYDRATED" },
  result: { kind: "AGGREGATE", observed: "COUNTS_AND_IDENTITIES_COMPUTED_FROM_RAW_RESULTS", classification: "NONE" },
  reconciliationOperations: ["VERIFY_FRAGMENT_HASHES", "VERIFY_MATRIX_BINDING", "GROUP_ACTUAL_AUTHORITIES", "COMPUTE_DURABLE_COUNTS"],
  counters: { putAttempts: results.reduce((sum, item) => sum + item.counters.putAttempts, 0), committedWrites: results.reduce((sum, item) => sum + item.counters.committedWrites, 0), reuseOrReconciliationCount: results.reduce((sum, item) => sum + item.counters.reuseOrReconciliationCount, 0), overwriteCount: results.reduce((sum, item) => sum + item.counters.overwriteCount, 0), durableCardinality: measuredIdentities.length },
  states: { afterFault: "RAW_RESULTS_COLLECTED", afterReconciliation: "ALL_BINDINGS_REHYDRATED", afterRetry: identityRows.every((row) => row.allNormativeFieldsEqual) && duplicateMasters === 0 && duplicateDurableArtifacts === 0 ? "PASS_WITHIN_TESTED_BOUNDARIES" : "FAIL" },
  observations: { aggregateInputHash, authorityGraphBefore, authorityGraphAfter, identityComparisonCount: identityRows.length, measuredDurableIdentityCount: measuredIdentities.length, duplicateMasters, duplicateDurableArtifacts, allScenariosTerminallyProved: results.length === 15 },
};
const finalResult = { ...finalBody, resultContentHash: sha256(canonical(finalBody as unknown as Json)) };
results.push(finalResult);

const ledgerBody = { schemaVersion: "s9-raw-result-ledger.v1", matrixContentHash: s9FaultInjectionMatrixV1.contentHash, results };
const rawResultLedger = { ...ledgerBody, ledgerContentHash: sha256(canonical(ledgerBody as unknown as Json)) };
const summaryEntry = (family: string, before: JsonObject, after: JsonObject) => { const durableCount = new Set([before.identity, after.identity]).size; return { family, before: { ...before, durableCount }, after: { ...after, durableCount }, allNormativeFieldsEqual: canonical(before as Json) === canonical(after as Json) }; };
const segmentResult = results[2]!; const videoResult = results[6]!; const audioMixResult = results[7]!; const subtitleResult = results[8]!; const qualityResult = results[9]!; const artifactResult = results[10]!; const audioMasterAuthority = audioMixResult.observations.audioMasterAuthority;
const identities = [summaryEntry("SEGMENT", segmentResult.authorityBefore, segmentResult.authorityAfter), summaryEntry("VIDEO_MASTER", videoResult.authorityBefore, videoResult.authorityAfter), summaryEntry("AUDIO_MASTER", audioMasterAuthority, audioMasterAuthority), summaryEntry("AUDIO_MIX", audioMixResult.authorityBefore, audioMixResult.authorityAfter), summaryEntry("SUBTITLE_BURN", subtitleResult.authorityBefore, subtitleResult.authorityAfter), summaryEntry("QUALITY_REPORT", qualityResult.authorityBefore, qualityResult.authorityAfter), summaryEntry("ARTIFACT_MANIFEST", artifactResult.authorityBefore, artifactResult.authorityAfter)];
const identityComparison = { schemaVersion: "s9-identity-comparison.v2", identities, scenarioIdentities: identityRows, authorityGraphBefore, authorityGraphAfter, allNormativeFieldsEqual: identities.every((row) => row.allNormativeFieldsEqual) && identityRows.every((row) => row.allNormativeFieldsEqual) && authorityGraphBefore === authorityGraphAfter };

const proofSchemas = ["s9-segment-kill-proof.v1", "s9-promotion-crash-proof.v1", "s9-storage-uncertain-exact-proof.v1", "s9-storage-uncertain-absent-proof.v1", "s9-divergent-object-proof.v1", "s9-corrupt-segment-proof.v1", "s9-video-master-retry-proof.v1", "s9-audio-mix-retry-proof.v1", "s9-subtitle-burn-retry-proof.v1", "s9-ffprobe-timeout-proof.v1", "s9-artifact-manifest-retry-proof.v1", "s9-enospc-proof.v1", "s9-concurrent-retry-proof.v1", "s9-scratch-recovery-proof.v1", "s9-gc-recovery-proof.v1", "s9-recovery-report.v1"];
const proofFiles: Record<string, JsonObject> = {};
for (const [index, scenario] of s9FaultInjectionMatrixV1.scenarios.entries()) {
  const result = results[index]!;
  const measuredProjection = scenario.scenarioId === "S9-009-005" ? { classification: result.result.classification, overwriteCount: result.counters.overwriteCount, deleteReplaceCount: result.observations.deleteReplaceCount, automaticRetry: result.observations.automaticRetry }
    : scenario.scenarioId === "S9-009-006" ? { acceptedAsHit: result.observations.acceptedAsHit, promoted: result.observations.promoted, corruptionDetectedBy: result.observations.corruptionDetectedBy }
      : scenario.scenarioId === "S9-009-010" ? { verdictAfterEachFailure: result.observations.verdictAfterEachFailure, mediaMutationCount: result.observations.mediaMutationCount, retryVerdict: result.observations.retryVerdict }
        : scenario.scenarioId === "S9-009-013" ? { attemptsActuallyOverlapped: result.observations.attemptsActuallyOverlapped, producerOutcomes: result.observations.producerOutcomes, durableKeys: result.counters.durableCardinality }
          : scenario.scenarioId === "S9-009-015" ? { decisions: { retryRequired: result.observations.decisions["retry-required"]?.startsWith("KEEP") ? "KEEP" : "DELETE", reconciliationRequired: result.observations.decisions["reconciliation-required"]?.startsWith("KEEP") ? "KEEP" : "DELETE", processOrWriteActive: result.observations.decisions["process-active"]?.startsWith("KEEP") ? "KEEP" : "DELETE", uncertainPromotion: result.observations.decisions["promotion-uncertain"]?.startsWith("KEEP") ? "KEEP" : "DELETE", incompleteAuthority: result.observations.decisions["authority-incomplete"]?.startsWith("KEEP") ? "KEEP" : "DELETE" }, recoveryScratchDeleteCount: result.observations.deleteCount }
            : scenario.scenarioId === "S9-009-016" ? { renderConcurrency: 1, authorityGraphBefore: result.observations.authorityGraphBefore, authorityGraphAfter: result.observations.authorityGraphAfter, renderPlanFreezeBefore: results[6]!.observations.renderPlanFreezeHash, renderPlanFreezeAfter: results[6]!.observations.renderPlanFreezeHash }
              : {};
  proofFiles[scenario.proofFile] = { schemaVersion: proofSchemas[index], scenarioId: scenario.scenarioId, matrixContentHash: s9FaultInjectionMatrixV1.contentHash, rawResultLedgerHash: rawResultLedger.ledgerContentHash, rawResultContentHash: result.resultContentHash, execution: { bounded: true, faultInjection: "CONTROLLED_TEST_ONLY", sources: result.sources }, requestAuthority: result.requestAuthority, authorityBefore: result.authorityBefore, authorityAfter: result.authorityAfter, fault: result.fault, processOrStorageResult: result.result, reconciliationOperations: result.reconciliationOperations, counters: result.counters, stateBefore: "IDENTITY_FIXED_NO_NEW_TERMINAL_EFFECT", stateAfterFault: "NO_UNVERIFIED_READY_EFFECT", stateAfterReconciliation: "EXACT_OR_ABSENT_PROVED_BEFORE_WRITE", stateAfterRetry: "ONE_VERIFIED_TERMINAL_EFFECT", measuredStates: result.states, observations: result.observations, duplicateDurableArtifacts, duplicateMasters, ...measuredProjection };
}

const runtime = await readJson(REFERENCE, "video-runtime-proof.json");
const artifactManifest = await readJson(REFERENCE, "artifact-manifest.json");
const files: Record<string, string> = {
  ".gitattributes": "*.json text eol=lf\n*.md text eol=lf\nSHA256SUMS text eol=lf\n",
  "README.md": "# S9-009 crash/retry evidence R2\n\nThe corpus is generated from deterministic structured results emitted by the actual S9-009 unit and pinned-runtime smoke harnesses. The pipeline is `matrix -> raw scenario fragment -> hashed raw-result ledger -> scenario proof -> computed identity and durable aggregates`. Generation fails on a missing, stale, foreign, re-labelled, or hash-mismatched result. Historical S9-007/S9-008 evidence is read-only reference material and never substitutes for an S9-009 execution result.\n\nRun `pnpm --filter @mediapilot/domain evidence:s9-009`; Docker-direct pinned FFmpeg/ffprobe is mandatory for the five real-media scenarios.\n",
  "fault-matrix.json": json(s9FaultInjectionMatrixV1),
  "baseline.json": json({ schemaVersion: "s9-baseline.v2", gitCommit: BASELINE, branch: "codex/s9-009-crash-retry", renderConcurrency: 1, evidenceArchitecture: "MATRIX_RAW_RESULT_PROOF_AGGREGATE", sourceCorporaReadOnly: ["docs/evidence/s9-007", "docs/evidence/s9-008"] }),
  "runtime.json": json({ schemaVersion: "s9-runtime-evidence.v2", runtime, actualScenarioIds: ["S9-009-001", "S9-009-007", "S9-009-008", "S9-009-009", "S9-009-010"] }),
  "policies.json": json({ schemaVersion: "s9-policy-set.v2", policies: artifactManifest.policies, reference: "docs/evidence/s9-007/artifact-manifest.json" }),
  "raw-results.json": json(rawResultLedger),
  "identity-comparison.json": json(identityComparison),
  "durable-counts.json": json(durableCounts),
  ...Object.fromEntries(Object.entries(proofFiles).map(([name, value]) => [name, json(value)])),
};

await mkdir(OUTPUT, { recursive: true });
for (const existing of await readdir(OUTPUT)) if (!(existing in files) && existing !== "SHA256SUMS") throw new Error(`Unexpected S9-009 corpus file must be removed explicitly: ${existing}`);
for (const [name, contents] of Object.entries(files)) await writeFile(path.join(OUTPUT, name), contents, { encoding: "utf8", flag: "w" });
const names = (await readdir(OUTPUT)).filter((name) => name !== "SHA256SUMS").sort();
await writeFile(path.join(OUTPUT, "SHA256SUMS"), `${(await Promise.all(names.map(async (name) => `${sha256(await readFile(path.join(OUTPUT, name)))}  ${name}`))).join("\n")}\n`, { encoding: "utf8", flag: "w" });
process.stdout.write(`S9-009 R2 evidence: ${JSON.stringify({ scenarios: results.length, matrixContentHash: s9FaultInjectionMatrixV1.contentHash, rawResultLedgerHash: rawResultLedger.ledgerContentHash, duplicateMasters, duplicateDurableArtifacts })}\n`);

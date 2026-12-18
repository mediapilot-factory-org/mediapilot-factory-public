import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import test from "node:test";

import {
  rehydrateSegmentManifestV1,
  rehydrateSegmentRenderRequestV1,
  rehydrateVideoMasterManifestV1,
} from "@mediapilot/application";
import {
  rehydrateFfprobeQualityReportV1,
  rehydrateRenderPlanFreezeV1,
  rehydrateRenderPlanValidationReportV1,
  rehydrateVideoMasterIdentityV1,
  validateRenderPlanFreezeV1,
} from "@mediapilot/domain";

import { officialVideoFfmpegRuntimeProofV1, officialVideoFfmpegRuntimeReportV1 } from "./src/index.js";
import { resolveS9ExitRuntimeSelection, s9ExitRuntimeRootDirectories } from "../../scripts/s9-exit-runtime-selection.js";

type RecordValue = Record<string, unknown>;
const root = resolve(import.meta.dirname, "../.."); const evidence = resolve(root, "docs/evidence/s9-exit"); const s8 = resolve(root, "docs/evidence/s8-007");
const sha = (value: Uint8Array | string): string => createHash("sha256").update(value).digest("hex");
const historicalTextExtensions = new Set([".ass", ".gitattributes", ".json", ".md", ".txt"]);
const canonicalHistoricalBytes = (path: string, content: Uint8Array): Uint8Array => basename(path) !== "SHA256SUMS" && !historicalTextExtensions.has(extname(path).toLowerCase()) ? content : new TextEncoder().encode(new TextDecoder("utf-8", { fatal: true }).decode(content).replace(/\r\n/gu, "\n"));
const bytes = async (name: string): Promise<Uint8Array> => new Uint8Array(await readFile(resolve(evidence, name)));
const json = async (name: string): Promise<RecordValue> => JSON.parse(await readFile(resolve(evidence, name), "utf8")) as RecordValue;
const record = (value: unknown, field: string): RecordValue => { assert(value !== null && typeof value === "object" && !Array.isArray(value), field); return value as RecordValue; };
const array = (value: unknown, field: string): unknown[] => { assert(Array.isArray(value), field); return value; };

test("S9-EXIT corpus has the exact replayable file set", async () => {
  const expected = ["README.md", "baseline.json", "determinism-report.json", "historical-corpus-integrity.json", "runtime.json", "s8-corpus-authority.json", "s9-exit-reference.png", "SHA256SUMS", "s9-001-static-run.json", "s9-001-static-master.mp4", "s9-001-movement-run.json", "s9-001-movement-master.mp4", "third-plan.ffprobe.json", "third-plan.freeze.json", "third-plan.validation-report.json", "third-plan-run-a.json", "third-plan-run-a.mp4", "third-plan-run-b.json", "third-plan-run-b.mp4", "three-rendered-plans.json"].sort();
  assert.deepEqual((await readdir(evidence)).sort(), expected);
  const lines = (await readFile(resolve(evidence, "SHA256SUMS"), "utf8")).trim().split("\n"); const sums = new Map<string, string>();
  for (const line of lines) { const match = /^(?<hash>[0-9a-f]{64})  (?<name>[A-Za-z0-9][A-Za-z0-9._-]*)$/u.exec(line); assert(match?.groups); assert(!sums.has(match.groups.name!)); sums.set(match.groups.name!, match.groups.hash!); }
  assert.deepEqual([...sums.keys()].sort(), expected.filter((name) => name !== "SHA256SUMS"));
  for (const [name, expectedHash] of sums) assert.equal(sha(await bytes(name)), expectedHash, name);
});

test("S9-EXIT retains exactly two historical S8 PASS authorities and the original FAIL", async () => {
  const authority = await json("s8-corpus-authority.json"); const cases = array(authority.cases, "authority cases").map((value) => record(value, "authority case"));
  assert.equal(authority.historicalPassCount, 2); assert.deepEqual(cases.map((item) => item.caseId), ["01-multi-slot-pass", "02-template-only-pass", "03-invalid-fail"]); assert.deepEqual(cases.map((item) => item.verdict), ["PASS", "PASS", "FAIL"]);
  for (const item of cases) {
    const caseId = item.caseId as string; const freezeBytes = new Uint8Array(await readFile(resolve(s8, `${caseId}.freeze.json`))); const reportBytes = new Uint8Array(await readFile(resolve(s8, `${caseId}.report.json`))); const rawFreeze = JSON.parse(new TextDecoder().decode(freezeBytes)); const report = rehydrateRenderPlanValidationReportV1(JSON.parse(new TextDecoder().decode(reportBytes)));
    assert.equal(sha(freezeBytes), item.freezeFileSha256); assert.equal(sha(reportBytes), item.reportFileSha256); assert.equal(report.contentHash, item.validationReportContentHash); assert.equal(report.verdict, item.verdict);
    if (caseId === "03-invalid-fail") assert.deepEqual(validateRenderPlanFreezeV1({ freeze: rawFreeze, persistedUsageLedgerEntries: [] }), report);
    else { const freeze = rehydrateRenderPlanFreezeV1(rawFreeze); assert.deepEqual(validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: freeze.expectedUsageLedgerEntries }), report); }
  }
  const invalid = cases[2]!; assert.equal(invalid.reportFileSha256, "13b511552eec996d087f20d3a6da56930a34b4d2f751997c4c0d031bef7461f4"); assert.equal(invalid.validationReportContentHash, "9951e2a9c72e398e0894ce44cac65cd90dc499fa5040edace25ca0b952ce79e1");
});

test("third plan rehydrates as a distinct constructor-produced PASS with mixed scenes", async () => {
  const freeze = rehydrateRenderPlanFreezeV1(await json("third-plan.freeze.json")); const report = rehydrateRenderPlanValidationReportV1(await json("third-plan.validation-report.json"));
  assert.equal(report.verdict, "PASS"); assert.deepEqual(validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: freeze.expectedUsageLedgerEntries }), report); assert.equal(freeze.renderPlanId, "s9-exit-third-plan");
  assert.deepEqual([freeze.workspaceId, freeze.channelProfileId, freeze.storyId, freeze.productionRunId], ["s9-exit-third-workspace", "s9-exit-third-channel", "s9-exit-third-story", "s9-exit-third-production-run"]); assert.equal(freeze.frozenRenderPlan.scenes.length, 3);
  assert.deepEqual(freeze.sceneSelections.map((item) => item.outcome), ["TEMPLATE_ONLY", "ASSET", "TEMPLATE_ONLY"]);
});

async function rehydrateRun(runFile: string, masterFile: string) {
  const run = await json(runFile); const media = await bytes(masterFile); assert.equal(run.mediaSha256, sha(media)); assert.equal(run.mediaBytes, media.byteLength); assert.equal(run.freshScratch, true); assert.equal(run.cacheBypassed, true); assert.equal(run.actuallyRendered, true); assert.equal(run.runtimeReportHash, officialVideoFfmpegRuntimeProofV1.reportHash);
  const segments = array(run.segments, "run segments").map((value) => record(value, "run segment")); const requests = []; const manifests = [];
  for (const segment of segments) { const request = rehydrateSegmentRenderRequestV1(segment.request); const manifest = rehydrateSegmentManifestV1(segment.manifest); assert.equal(request.renderIdentity, manifest.renderIdentity); requests.push(request); manifests.push(manifest); }
  assert(manifests.every((item) => item.media.frameCount === 30));
  const identity = rehydrateVideoMasterIdentityV1(run.masterIdentity); const master = rehydrateVideoMasterManifestV1(run.masterManifest, { identity, sha256: sha(media), sizeBytes: media.byteLength }); const quality = rehydrateFfprobeQualityReportV1(run.qualityReport); assert.equal(master.outputSha256, sha(media)); assert.equal(quality.mediaSha256, sha(media)); assert.equal(quality.verdict, "PASS");
  return { run, media, requests, manifests, identity, master, quality };
}

test("exactly three distinct RenderPlans have complete measured 1080p masters", async () => {
  const proof = await json("three-rendered-plans.json"); const entries = array(proof.entries, "rendered plans").map((value) => record(value, "rendered plan")); assert.equal(proof.renderedPlanCount, 3); assert.equal(entries.length, 3);
  assert.deepEqual(entries.map((entry) => entry.renderPlanId), ["s9-001-static-plan", "s9-001-movement-plan", "s9-exit-third-plan"]); assert.deepEqual(entries.map((entry) => entry.origin), ["S9_001_HISTORICAL", "S9_001_HISTORICAL", "S9_EXIT_S8_CONTRACT_DERIVED"]);
  for (const field of ["renderPlanId", "freezeIdentity", "masterIdentity"] as const) assert.equal(new Set(entries.map((entry) => entry[field])).size, 3, field);
  const expectedKinds = [["ASSET", "TEMPLATE_ONLY"], ["TEMPLATE_ONLY", "ASSET"], ["TEMPLATE_ONLY", "ASSET", "TEMPLATE_ONLY"]];
  for (const [index, entry] of entries.entries()) {
    assert.equal(entry.actuallyRendered, true); assert.equal(entry.validationReportVerdict, "PASS"); assert.equal(entry.verdict, "PASS");
    const freezeBytes = new Uint8Array(await readFile(resolve(root, entry.freezeFile as string))); const reportBytes = new Uint8Array(await readFile(resolve(root, entry.reportFile as string))); const freeze = rehydrateRenderPlanFreezeV1(JSON.parse(new TextDecoder().decode(freezeBytes))); const report = rehydrateRenderPlanValidationReportV1(JSON.parse(new TextDecoder().decode(reportBytes)));
    assert.equal(sha(freezeBytes), entry.freezeFileSha256); assert.equal(sha(reportBytes), entry.reportFileSha256); assert.equal(freeze.renderPlanId, entry.renderPlanId); assert.equal(freeze.freezeIdentity, entry.freezeIdentity); assert.equal(report.contentHash, entry.validationReportContentHash); assert.deepEqual(validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: freeze.expectedUsageLedgerEntries }), report);
    const rendered = await rehydrateRun(entry.runEvidenceFile as string, entry.masterFile as string); assert.equal(rendered.run.renderPlanId, entry.renderPlanId); assert.equal(rendered.identity.identity, entry.masterIdentity); assert.equal(rendered.master.contentHash, entry.masterManifestContentHash); assert.equal(sha(rendered.media), entry.mediaSha256); assert.deepEqual(rendered.requests.map((item) => item.source.kind), expectedKinds[index]);
    assert.equal(rendered.master.media.width, 1920); assert.equal(rendered.master.media.height, 1080); assert.equal(rendered.master.media.codecName, "h264"); assert.equal(rendered.master.media.profile, "High"); assert.equal(rendered.master.media.pixelFormat, "yuv420p"); assert.equal(rendered.master.media.frameRate, "30/1"); assert.equal(rendered.master.media.timeBase, "1/90000"); assert.equal(rendered.master.media.timeline.presentationContinuous, true); assert(rendered.master.media.timeline.boundaries.every((item) => item.verdict === "PASS" && item.deviationTicks === 0)); assert.equal(rendered.quality.verdict, "PASS"); assert.equal(rendered.quality.observations.container, "mp4"); assert.deepEqual(rendered.quality.observations, entry.ffprobeObservations);
  }
});

test("Run A and Run B independently render every scene and are strictly reproducible", async () => {
  const a = await rehydrateRun("third-plan-run-a.json", "third-plan-run-a.mp4"); const b = await rehydrateRun("third-plan-run-b.json", "third-plan-run-b.mp4"); const determinism = await json("determinism-report.json"); const equality = record(determinism.equality, "determinism equality"); assert.equal(determinism.verdict, "PASS"); assert(Object.values(equality).every((value) => value === true));
  assert.deepEqual(a.requests.map((item) => item.source.kind), ["TEMPLATE_ONLY", "ASSET", "TEMPLATE_ONLY"]); assert.deepEqual(b.requests.map((item) => item.source.kind), ["TEMPLATE_ONLY", "ASSET", "TEMPLATE_ONLY"]);
  assert.deepEqual(a.requests, b.requests); assert.deepEqual(a.manifests, b.manifests); assert.deepEqual(a.identity, b.identity); assert.deepEqual(a.master, b.master); assert.deepEqual(a.quality.observations, b.quality.observations); assert.equal(Buffer.compare(Buffer.from(a.media), Buffer.from(b.media)), 0); assert.equal(sha(a.media), "9bf65c879a39d7d5255fbe0029e6c7b49bfdf9075e1f635b17c95045608671bf");
  assert.equal(a.master.media.codecName, "h264"); assert.equal(a.master.media.profile, "High"); assert.equal(a.master.media.pixelFormat, "yuv420p"); assert.equal(a.master.media.width, 1920); assert.equal(a.master.media.height, 1080); assert.equal(a.master.media.frameRate, "30/1"); assert.equal(a.master.media.timeBase, "1/90000"); assert.equal(a.master.media.durationMs, 3_000); assert.equal(a.master.media.frameCount, 90); assert.equal(a.master.media.audioStreamCount, 0); assert.equal(a.master.media.timeline.presentationContinuous, true); assert(a.master.media.timeline.boundaries.every((item) => item.verdict === "PASS" && item.deviationTicks === 0));
  assert.deepEqual(a.quality.observations, { schemaVersion: "ffprobe-media-observations.v1", container: "mp4", durationMs: 3_000, videoStreamCount: 1, audioStreamCount: 0, subtitleStreamCount: 0, video: { codec: "h264", profile: "High", pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000" } });
});

test("runtime and every historical corpus inventory remain exact and sanitized", async () => {
  const windowsRuntime = resolveS9ExitRuntimeSelection("win32", {}); const linuxRuntime = resolveS9ExitRuntimeSelection("linux", { MEDIAPILOT_VIDEO_FFMPEG_PATH: "/repo/scripts/video-ffmpeg-runtime.sh", MEDIAPILOT_VIDEO_FFPROBE_PATH: "/repo/scripts/video-ffprobe-runtime.sh" });
  assert.deepEqual(windowsRuntime, { mode: "DOCKER_DIRECT", ffmpegPath: "ffmpeg", ffprobePath: "ffprobe" }); assert.deepEqual(s9ExitRuntimeRootDirectories(windowsRuntime), []);
  assert.deepEqual(linuxRuntime, { mode: "PINNED_WRAPPERS", ffmpegPath: "/repo/scripts/video-ffmpeg-runtime.sh", ffprobePath: "/repo/scripts/video-ffprobe-runtime.sh" }); assert.deepEqual(s9ExitRuntimeRootDirectories(linuxRuntime), ["input", "output"]);
  assert.throws(() => resolveS9ExitRuntimeSelection("linux", {}), /MEDIAPILOT_VIDEO_FFMPEG_PATH must be an absolute path/u);
  assert.throws(() => resolveS9ExitRuntimeSelection("linux", { MEDIAPILOT_VIDEO_FFMPEG_PATH: "scripts/video-ffmpeg-runtime.sh", MEDIAPILOT_VIDEO_FFPROBE_PATH: "/repo/scripts/video-ffprobe-runtime.sh" }), /MEDIAPILOT_VIDEO_FFMPEG_PATH must be an absolute path/u);
  assert.deepEqual(await json("runtime.json"), officialVideoFfmpegRuntimeReportV1); assert.equal(officialVideoFfmpegRuntimeReportV1.runtimeVersion, "mediapilot.video-ffmpeg.8.1-ubuntu2404-amd64.v1"); assert.equal(officialVideoFfmpegRuntimeReportV1.imageReference, "docker.io/jrottenberg/ffmpeg:8.1.2-ubuntu2404@sha256:57d8a4e1faad52686fb295d84c3e5f2e109404c5161bc26c1ff7557b49de0ee1"); assert.equal(officialVideoFfmpegRuntimeReportV1.contentHash, "555aafed4f9353f2b264d8c602da4ee8255fcb3429255093fff7e373f2d71d30");
  const integrity = await json("historical-corpus-integrity.json"); assert.equal(integrity.historicalS8MutationCount, 0); assert.equal(integrity.historicalS9MutationCount, 0); assert.equal(integrity.totalHistoricalMutationCount, 0); assert.deepEqual(integrity.before, integrity.after);
  for (const snapshotValue of array(integrity.after, "historical snapshots")) { const snapshot = record(snapshotValue, "historical snapshot"); assert.equal(snapshot.byteCanonicalization, "TEXT_CRLF_TO_LF_V1"); for (const fileValue of array(snapshot.files, "snapshot files")) { const file = record(fileValue, "snapshot file"); const path = resolve(root, file.path as string); const content = canonicalHistoricalBytes(path, new Uint8Array(await readFile(path))); assert.equal(content.byteLength, file.sizeBytes, file.path as string); assert.equal(sha(content), file.sha256, file.path as string); } }
  for (const name of (await readdir(evidence)).filter((value) => !value.endsWith(".mp4") && !value.endsWith(".png"))) { const content = await readFile(resolve(evidence, name), "utf8"); assert(!/(?:[A-Za-z]:\\|\/home\/|\/Users\/|api[_-]?key|authorization:\s*bearer|BEGIN [A-Z ]*PRIVATE KEY)/iu.test(content), name); }
});

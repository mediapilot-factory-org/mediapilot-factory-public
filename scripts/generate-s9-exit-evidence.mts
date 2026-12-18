import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { deflateSync } from "node:zlib";

import {
  approvedVarietyPolicyV1,
  createAsset,
  createFfprobeQualityPolicyV1,
  createRenderPlanFreezeV1,
  createRenderPlanV1,
  evaluateAssetRightsV1,
  evaluateVarietyV1,
  publishRightsPolicyV1,
  rehydrateRenderPlanFreezeV1,
  rehydrateRenderPlanValidationReportV1,
  rightsHumanReviewCategories,
  validateRenderPlanFreezeV1,
  validateRightsSourceProfileV1,
  type Asset,
} from "../packages/domain/dist/index.js";
import {
  ConcatenateVideoMaster,
  InspectMediaQuality,
  RenderSegment,
  createSegmentRenderRequestV1,
  type VideoConcatSegmentV1,
} from "../packages/application/dist/index.js";
import {
  FfmpegQualityInspector,
  FfmpegSegmentRenderer,
  FfmpegVideoConcatenator,
  NodeVideoProcessRunner,
  PinnedVideoFfmpegDockerRunner,
  officialVideoFfmpegRuntimeProofV1,
  officialVideoFfmpegRuntimeReportV1,
  videoFfmpegDockerContainerNamePrefixes,
  videoFfmpegOciImage,
} from "../packages/video-ffmpeg/dist/index.js";
import { S9003MemoryStore } from "../packages/video-ffmpeg/s9-003-fixture.ts";
import { resolveS9ExitRuntimeSelection, s9ExitRuntimeRootDirectories } from "./s9-exit-runtime-selection.js";

type Canonical = null | boolean | number | string | readonly Canonical[] | { readonly [key: string]: Canonical };
type Snapshot = Readonly<{ readonly directory: string; readonly byteCanonicalization: "TEXT_CRLF_TO_LF_V1"; readonly contentHash: string; readonly files: readonly Readonly<{ readonly path: string; readonly sizeBytes: number; readonly sha256: string }>[] }>;
type RenderFixture = Readonly<{
  readonly origin: "S9_001_HISTORICAL" | "S9_EXIT_S8_CONTRACT_DERIVED";
  readonly freeze: ReturnType<typeof rehydrateRenderPlanFreezeV1>;
  readonly report: ReturnType<typeof rehydrateRenderPlanValidationReportV1>;
  readonly assetBytes: Uint8Array;
  readonly assetFileName: string;
  readonly freezeFile: string;
  readonly reportFile: string;
  readonly freezeFileSha256: string;
  readonly reportFileSha256: string;
}>;
const root = resolve(import.meta.dirname, "..");
const output = resolve(root, "docs/evidence/s9-exit");
const runtimeSelection = resolveS9ExitRuntimeSelection(process.platform, process.env);
const historicalDirectories = ["docs/evidence/s8-007", ...Array.from({ length: 9 }, (_, index) => `docs/evidence/s9-${String(index + 1).padStart(3, "0")}`)] as const;
const compare = (left: string, right: string): -1 | 0 | 1 => left < right ? -1 : left > right ? 1 : 0;
const canonical = (value: Canonical): string => value === null || typeof value !== "object" ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : `{${Object.entries(value).sort(([left], [right]) => compare(left, right)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
const sha = (value: Uint8Array | string): string => createHash("sha256").update(value).digest("hex");
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const slash = (value: string): string => value.split(sep).join("/");
const historicalTextExtensions = new Set([".ass", ".gitattributes", ".json", ".md", ".txt"]);
function canonicalHistoricalBytes(path: string, bytes: Uint8Array): Uint8Array {
  if (basename(path) !== "SHA256SUMS" && !historicalTextExtensions.has(extname(path).toLowerCase())) return bytes;
  return new TextEncoder().encode(new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r\n/gu, "\n"));
}
async function put(name: string, value: string | Uint8Array): Promise<void> { await writeFile(resolve(output, name), value); }

async function listFiles(directory: string): Promise<readonly string[]> {
  const values: string[] = [];
  async function visit(current: string): Promise<void> {
    for (const entry of (await readdir(current, { withFileTypes: true })).sort((left, right) => compare(left.name, right.name))) {
      const path = resolve(current, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) values.push(path);
      else throw new Error(`Historical evidence contains a non-regular entry: ${path}`);
    }
  }
  await visit(directory);
  return values;
}

async function snapshotDirectory(directory: string): Promise<Snapshot> {
  const absolute = resolve(root, directory);
  const files = [];
  for (const path of await listFiles(absolute)) {
    const bytes = canonicalHistoricalBytes(path, new Uint8Array(await readFile(path)));
    files.push({ path: slash(relative(root, path)), sizeBytes: bytes.byteLength, sha256: sha(bytes) });
  }
  return { directory, byteCanonicalization: "TEXT_CRLF_TO_LF_V1", contentHash: sha(canonical(files as unknown as Canonical)), files };
}

async function historicalSnapshot(): Promise<readonly Snapshot[]> {
  const snapshots: Snapshot[] = [];
  for (const directory of historicalDirectories) snapshots.push(await snapshotDirectory(directory));
  return snapshots;
}

function mutationCount(before: readonly Snapshot[], after: readonly Snapshot[], prefix: string): number {
  const beforeFiles = new Map(before.filter((item) => item.directory.startsWith(prefix)).flatMap((item) => item.files.map((file) => [file.path, `${file.sizeBytes}:${file.sha256}`] as const)));
  const afterFiles = new Map(after.filter((item) => item.directory.startsWith(prefix)).flatMap((item) => item.files.map((file) => [file.path, `${file.sizeBytes}:${file.sha256}`] as const)));
  return new Set([...beforeFiles.keys(), ...afterFiles.keys()]).size - [...beforeFiles.keys()].filter((path) => beforeFiles.get(path) === afterFiles.get(path)).length;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffff_ffff;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb8_8320 : 0); }
  return (crc ^ 0xffff_ffff) >>> 0;
}

function pngChunk(kind: string, data: Uint8Array): Buffer {
  const type = Buffer.from(kind, "ascii"); const outputBytes = Buffer.alloc(12 + data.byteLength);
  outputBytes.writeUInt32BE(data.byteLength, 0); type.copy(outputBytes, 4); Buffer.from(data).copy(outputBytes, 8); outputBytes.writeUInt32BE(crc32(Buffer.concat([type, Buffer.from(data)])), 8 + data.byteLength); return outputBytes;
}

function referencePng(): Uint8Array {
  const width = 384; const height = 216; const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) { const row = y * (1 + width * 3); raw[row] = 0; for (let x = 0; x < width; x += 1) { const offset = row + 1 + x * 3; raw[offset] = (x * 7 + y * 3) % 256; raw[offset + 1] = (x * 2 + y * 11) % 256; raw[offset + 2] = ((Math.floor(x / 24) + Math.floor(y / 18)) % 2) * 140 + 70; } }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8);
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", header), pngChunk("IDAT", deflateSync(raw, { level: 9 })), pngChunk("IEND", new Uint8Array())]));
}

function rights(asset: Asset, assetVersionId: string, workspaceId: string, channelProfileId: string) {
  const prefix = "s9-exit-third";
  const profile = validateRightsSourceProfileV1({ schemaVersion: "rights-source-profile.v1", profileId: `${prefix}-rights-profile`, profileVersion: "1.0.0", workspaceId, scope: "WORKSPACE", channelProfileId: null, sourceCategory: "LICENSED_LIBRARY", status: "VALIDATED", defaultDecision: "ALLOW", requiredEvidenceKinds: ["LICENSE_MANIFEST"], requiredProvenanceFields: ["source"], restrictions: [], validatedBy: "s9-exit-owner", validatedAt: "2026-08-10T15:00:00.000Z", validFrom: "2026-08-10T15:00:00.000Z", validUntil: null });
  const policy = publishRightsPolicyV1({ schemaVersion: "rights-policy.v1", policyId: `${prefix}-rights-policy`, policyVersion: "1.0.0", workspaceId, status: "PUBLISHED", sourceProfiles: [profile], decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"], humanReviewCategories: rightsHumanReviewCategories, publishedBy: "s9-exit-owner", publishedAt: "2026-08-10T15:00:01.000Z" });
  return evaluateAssetRightsV1({ decisionId: `${prefix}-rights-decision`, assetVersionId, asset, sourceCategory: "LICENSED_LIBRARY", policy, workspaceSourceProfileId: profile.profileId, channelSourceProfileId: null, evidence: [{ evidenceId: `${prefix}-license-evidence`, assetVersionId, evidenceKind: "LICENSE_MANIFEST", contentHash: sha("s9-exit-third-local-license-evidence-v1"), evidenceObjectKey: `workspaces/${workspaceId}/rights/${prefix}/license.json`, status: "VERIFIED", verifiedAt: "2026-08-10T15:00:00.000Z", validFrom: "2026-08-10T15:00:00.000Z", validUntil: null }], humanDecision: null, parentDecisions: [], context: { workspaceId, channelProfileId, usePurpose: "RENDER_PLAN_FREEZE", useContext: { platform: "YOUTUBE", territory: "EU", transformations: [], attributionApplied: true }, evaluatedAt: "2026-08-10T15:00:03.000Z" } });
}

function createThirdPlan(assetBytes: Uint8Array): RenderFixture {
  const prefix = "s9-exit-third"; const positions = [1, 2, 3] as const;
  const workspaceId = `${prefix}-workspace`; const channelProfileId = `${prefix}-channel`; const assetVersionId = `${prefix}-asset-v1`; const assetSha256 = sha(assetBytes);
  const asset = createAsset({ id: `${prefix}-asset`, workspaceId, assetType: "IMAGE", title: "S9 exit deterministic evidence asset", metadata: { objectKey: `workspaces/${workspaceId}/assets/${prefix}.png`, mimeType: "image/png", sizeBytes: assetBytes.byteLength, sha256: assetSha256, dimensions: { width: 384, height: 216 }, durationMs: null }, provenance: { source: { status: "KNOWN", value: "MediaPilot deterministic S9 exit fixture" }, sourceUrl: { status: "NOT_APPLICABLE", value: null }, sourceIdentifier: { status: "KNOWN", value: `${prefix}-local-png` }, occurredAt: { status: "KNOWN", value: new Date("2026-08-10T15:00:00.000Z") }, author: { status: "KNOWN", value: "MediaPilot" } }, createdAt: new Date("2026-08-10T15:00:00.000Z") });
  const decision = rights(asset, assetVersionId, workspaceId, channelProfileId);
  const scenes = positions.map((position) => ({ sceneId: `${prefix}-scene-${position}`, position, startMs: (position - 1) * 1_000, endMs: position * 1_000, durationMs: 1_000, narrativeUnitIds: [`${prefix}-unit-${position}`], layoutId: null, assets: position === 2 ? [{ usageSlot: "primary", assetVersionId, assetSha256, rightsDecisionId: decision.decisionId, rightsDecisionHash: decision.decisionHash }] : [] }));
  const sourceRenderPlan = createRenderPlanV1({ renderPlanId: `${prefix}-plan`, workspaceId, channelProfileId, productionRunId: `${prefix}-production-run`, versionNumber: 1, status: "VALIDATED", scriptVersionId: `${prefix}-script-version`, scriptContentHash: sha("s9-exit-third-script-content-v1"), audioMaster: { generationId: `${prefix}-audio-generation`, artifactId: `${prefix}-audio-artifact`, artifactSha256: sha("s9-exit-third-audio-authority-v1"), durationMs: 3_000 }, narrativeTiming: { timingId: `${prefix}-narrative-timing`, timingHash: sha("s9-exit-third-narrative-timing-v1"), scriptVersionId: `${prefix}-script-version`, generationId: `${prefix}-audio-generation`, artifactId: `${prefix}-audio-artifact`, durationMs: 3_000, units: positions.map((position) => ({ scriptUnitId: `${prefix}-unit-${position}`, position, startMs: (position - 1) * 1_000, endMs: position * 1_000 })) }, templateVersion: { templateVersionId: `${prefix}-template-version`, templateVersion: "1.0.0", contentHash: sha("s9-exit-third-template-content-v1") }, varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds }, scenes, createdAt: "2026-08-10T15:00:04.000Z", validatedAt: "2026-08-10T15:00:05.000Z", frozenAt: null, supersededAt: null });
  const sceneSelections = scenes.map((scene) => scene.position === 2 ? { sceneId: scene.sceneId, outcome: "ASSET" as const, reasonCode: null, asset: { assetId: asset.id, assetVersionId, assetSha256, rightsDecisionId: decision.decisionId, rightsDecisionHash: decision.decisionHash, derivativeParent: null } } : { sceneId: scene.sceneId, outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null });
  const varietyReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections, historicalRenderPlans: [] });
  const freeze = createRenderPlanFreezeV1({ sourceRenderPlan, varietyReport, sceneSelections, historicalRenderPlans: [], assets: [{ sceneId: `${prefix}-scene-2`, usageSlot: "primary", assetId: asset.id, assetVersionId, assetSha256, rightsDecision: decision, derivative: null }], storyId: `${prefix}-story`, frozenAt: "2026-08-10T15:00:06.000Z" });
  const report = validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: freeze.expectedUsageLedgerEntries });
  if (report.verdict !== "PASS") throw new Error("The S9-EXIT third RenderPlan did not validate as PASS.");
  return { origin: "S9_EXIT_S8_CONTRACT_DERIVED", freeze, report, assetBytes, assetFileName: "s9-exit-reference.png", freezeFile: "docs/evidence/s9-exit/third-plan.freeze.json", reportFile: "docs/evidence/s9-exit/third-plan.validation-report.json", freezeFileSha256: sha(json(freeze)), reportFileSha256: sha(json(report)) };
}

async function loadS9001Fixture(name: "asset-static" | "asset-movement", expectedRenderPlanId: "s9-001-static-plan" | "s9-001-movement-plan"): Promise<RenderFixture> {
  const directory = resolve(root, "docs/evidence/s9-001");
  const freezePath = resolve(directory, `${name}.freeze.json`); const reportPath = resolve(directory, `${name}.validation-report.json`); const assetPath = resolve(directory, "reference.png");
  const freezeBytes = new Uint8Array(await readFile(freezePath)); const reportBytes = new Uint8Array(await readFile(reportPath)); const assetBytes = new Uint8Array(await readFile(assetPath));
  const freeze = rehydrateRenderPlanFreezeV1(JSON.parse(new TextDecoder().decode(freezeBytes))); const report = rehydrateRenderPlanValidationReportV1(JSON.parse(new TextDecoder().decode(reportBytes)));
  if (freeze.renderPlanId !== expectedRenderPlanId || report.renderPlanId !== expectedRenderPlanId || report.verdict !== "PASS" || !same(validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: freeze.expectedUsageLedgerEntries }), report)) throw new Error(`${expectedRenderPlanId} is no longer the exact historical PASS authority.`);
  return { origin: "S9_001_HISTORICAL", freeze, report, assetBytes, assetFileName: "reference.png", freezeFile: `docs/evidence/s9-001/${name}.freeze.json`, reportFile: `docs/evidence/s9-001/${name}.validation-report.json`, freezeFileSha256: sha(freezeBytes), reportFileSha256: sha(reportBytes) };
}

async function executeRun(runLabel: string, fixture: RenderFixture) {
  const scratch = await mkdtemp(join(tmpdir(), `mpf-s9-exit-${fixture.freeze.renderPlanId}-${runLabel.toLowerCase()}-`));
  process.stderr.write(`[S9-EXIT] rendering ${fixture.freeze.renderPlanId} run ${runLabel}\n`);
  try {
    for (const directory of s9ExitRuntimeRootDirectories(runtimeSelection)) await mkdir(join(scratch, directory), { mode: 0o700 });
    const runner = runtimeSelection.mode === "DOCKER_DIRECT"
      ? new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: videoFfmpegDockerContainerNamePrefixes.evidence })
      : new NodeVideoProcessRunner();
    const renderSegment = new RenderSegment(new FfmpegSegmentRenderer({ ffmpegPath: runtimeSelection.ffmpegPath, ffprobePath: runtimeSelection.ffprobePath, runner, temporaryRoot: scratch }));
    const segments: VideoConcatSegmentV1[] = [];
    for (const scene of fixture.freeze.frozenRenderPlan.scenes) {
      const selection = fixture.freeze.sceneSelections.find((candidate) => candidate.sceneId === scene.sceneId);
      if (selection === undefined) throw new Error(`${fixture.freeze.renderPlanId} scene ${scene.sceneId} has no frozen selection.`);
      const assetInput = selection.outcome === "ASSET" ? { asset: { fileName: fixture.assetFileName, mediaType: "image/png" as const, bytes: fixture.assetBytes } } : {};
      const request = createSegmentRenderRequestV1({ freeze: fixture.freeze, validationReport: fixture.report, sceneId: scene.sceneId, runtime: officialVideoFfmpegRuntimeProofV1, ...assetInput }).request;
      const rendered = await renderSegment.execute({ freeze: fixture.freeze, validationReport: fixture.report, sceneId: scene.sceneId, runtime: officialVideoFfmpegRuntimeProofV1, ...assetInput });
      if (rendered.result.renderIdentity !== request.renderIdentity) throw new Error(`Run ${runLabel} rendered a foreign segment identity.`);
      segments.push(Object.freeze({ request, result: rendered.result, bytes: rendered.bytes }));
    }
    const store = new S9003MemoryStore();
    const concatenator = new FfmpegVideoConcatenator({ ffmpegPath: runtimeSelection.ffmpegPath, ffprobePath: runtimeSelection.ffprobePath, runner, temporaryRoot: scratch });
    const master = await new ConcatenateVideoMaster(concatenator, store).execute({ freeze: fixture.freeze, validationReport: fixture.report, segments: [...segments].reverse(), runtimeReportHash: officialVideoFfmpegRuntimeProofV1.reportHash });
    const storedMaster = await store.get(master.mediaObjectKey);
    const masterBytes = storedMaster.bytes;
    const expectedDurationMs = fixture.freeze.frozenRenderPlan.audioMaster.durationMs; const expectedFrameCount = expectedDurationMs * 30 / 1_000;
    const qualityPolicyId = fixture.freeze.renderPlanId === "s9-exit-third-plan" ? "s9-exit-third-master-quality.v1" : `${fixture.freeze.renderPlanId}-master-quality.v1`;
    const qualityPolicy = createFfprobeQualityPolicyV1({ schemaVersion: "ffprobe-quality-policy.v1", policyId: qualityPolicyId, policyVersion: "1", allowedContainers: ["mp4"], videoStreamCount: { minimum: 1, maximum: 1 }, video: { codecs: ["h264"], profiles: ["High"], pixelFormats: ["yuv420p"], width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000" }, audioStreamCount: { minimum: 0, maximum: 0 }, subtitleStreamCount: { minimum: 0, maximum: 0 }, duration: { expectedMs: expectedDurationMs, toleranceMs: 0 } });
    const qualityReport = await new InspectMediaQuality(new FfmpegQualityInspector({ ffmpegPath: runtimeSelection.ffmpegPath, ffprobePath: runtimeSelection.ffprobePath, runner, temporaryRoot: scratch })).execute({ workspaceId: fixture.freeze.workspaceId, bytes: masterBytes, mediaSha256: master.manifest.outputSha256, runtime: officialVideoFfmpegRuntimeProofV1, policy: qualityPolicy });
    if (qualityReport.verdict !== "PASS" || master.manifest.media.width !== 1920 || master.manifest.media.height !== 1080 || master.manifest.media.frameCount !== expectedFrameCount || master.manifest.media.durationMs !== expectedDurationMs) throw new Error(`Run ${runLabel} did not produce the required measured 1080p master.`);
    process.stderr.write(`[S9-EXIT] completed ${fixture.freeze.renderPlanId} run ${runLabel}\n`);
    return { runLabel, origin: fixture.origin, freshScratch: true, cacheBypassed: true, actuallyRendered: true, freezeFile: fixture.freezeFile, reportFile: fixture.reportFile, freezeFileSha256: fixture.freezeFileSha256, reportFileSha256: fixture.reportFileSha256, renderPlanId: fixture.freeze.renderPlanId, sourceRenderPlanContentHash: fixture.freeze.sourceRenderPlanContentHash, frozenRenderPlanContentHash: fixture.freeze.frozenRenderPlanContentHash, freezeIdentity: fixture.freeze.freezeIdentity, freezeContentHash: fixture.freeze.freezeContentHash, validationReportVerdict: fixture.report.verdict, validationReportContentHash: fixture.report.contentHash, runtimeReportHash: officialVideoFfmpegRuntimeProofV1.reportHash, segments: segments.map((segment) => ({ request: segment.request, manifest: segment.result.manifest })), masterIdentity: master.masterIdentity, masterManifest: master.manifest, mediaSha256: sha(masterBytes), mediaBytes: masterBytes.byteLength, qualityReport, storage: { putAttempts: store.putAttempts, committedWrites: store.committedWrites, reuseCount: store.reuseCount, overwriteCount: store.overwrites, durableCardinality: store.objects.size }, bytes: masterBytes };
  } catch (error) {
    process.stderr.write(`[S9-EXIT] failed ${fixture.freeze.renderPlanId} run ${runLabel}: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    throw error;
  } finally { await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}

function publicRun(run: Awaited<ReturnType<typeof executeRun>>) { const { bytes: _bytes, ...value } = run; return value; }
function same(left: unknown, right: unknown): boolean { return canonical(left as Canonical) === canonical(right as Canonical); }

const before = await historicalSnapshot();
const resolvedOutput = resolve(output);
if (resolvedOutput !== resolve(root, "docs/evidence/s9-exit")) throw new Error("Unexpected S9-EXIT evidence output path.");
await rm(resolvedOutput, { recursive: true, force: true }); await mkdir(resolvedOutput, { recursive: true });

const assetBytes = referencePng(); const fixture = createThirdPlan(assetBytes);
const staticFixture = await loadS9001Fixture("asset-static", "s9-001-static-plan"); const movementFixture = await loadS9001Fixture("asset-movement", "s9-001-movement-plan");
const staticRun = await executeRun("S9_001_STATIC", staticFixture); const movementRun = await executeRun("S9_001_MOVEMENT", movementFixture);
const runA = await executeRun("A", fixture); const runB = await executeRun("B", fixture);
const equality = {
  renderPlanId: runA.renderPlanId === runB.renderPlanId,
  sourceRenderPlanContentHash: runA.sourceRenderPlanContentHash === runB.sourceRenderPlanContentHash,
  frozenRenderPlanContentHash: runA.frozenRenderPlanContentHash === runB.frozenRenderPlanContentHash,
  freezeIdentity: runA.freezeIdentity === runB.freezeIdentity,
  freezeContentHash: runA.freezeContentHash === runB.freezeContentHash,
  validationReportContentHash: runA.validationReportContentHash === runB.validationReportContentHash,
  segmentRenderIdentities: same(runA.segments.map((item) => item.request.renderIdentity), runB.segments.map((item) => item.request.renderIdentity)),
  segmentManifestContentHashes: same(runA.segments.map((item) => item.manifest.contentHash), runB.segments.map((item) => item.manifest.contentHash)),
  videoMasterIdentity: same(runA.masterIdentity, runB.masterIdentity),
  videoMasterManifestContentHash: runA.masterManifest.contentHash === runB.masterManifest.contentHash,
  mediaSha256: runA.mediaSha256 === runB.mediaSha256,
  mediaBytes: runA.mediaBytes === runB.mediaBytes,
  mediaByteEquality: Buffer.compare(Buffer.from(runA.bytes), Buffer.from(runB.bytes)) === 0,
  ffprobeObservations: same(runA.qualityReport.observations, runB.qualityReport.observations),
  runtimeReportHash: runA.runtimeReportHash === runB.runtimeReportHash,
};
if (!Object.values(equality).every(Boolean)) throw new Error("Independent S9-EXIT renders are not strictly deterministic.");

const s8Root = resolve(root, "docs/evidence/s8-007");
async function historicalCase(caseId: "01-multi-slot-pass" | "02-template-only-pass" | "03-invalid-fail") {
  const freezeBytes = new Uint8Array(await readFile(resolve(s8Root, `${caseId}.freeze.json`))); const reportBytes = new Uint8Array(await readFile(resolve(s8Root, `${caseId}.report.json`)));
  const rawFreeze = JSON.parse(new TextDecoder().decode(freezeBytes)); const report = rehydrateRenderPlanValidationReportV1(JSON.parse(new TextDecoder().decode(reportBytes)));
  if (caseId !== "03-invalid-fail") { const freeze = rehydrateRenderPlanFreezeV1(rawFreeze); if (!same(validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: freeze.expectedUsageLedgerEntries }), report)) throw new Error(`${caseId} no longer revalidates.`); }
  else if (report.verdict !== "FAIL" || !same(validateRenderPlanFreezeV1({ freeze: rawFreeze, persistedUsageLedgerEntries: [] }), report)) throw new Error("03-invalid-fail no longer remains the exact historical FAIL.");
  return { caseId, freezeFile: `docs/evidence/s8-007/${caseId}.freeze.json`, reportFile: `docs/evidence/s8-007/${caseId}.report.json`, freezeFileSha256: sha(freezeBytes), reportFileSha256: sha(reportBytes), renderPlanId: report.renderPlanId, sourceRenderPlanContentHash: report.sourceRenderPlanContentHash, freezeIdentity: report.freezeIdentity, freezeContentHash: report.freezeContentHash, validationReportContentHash: report.contentHash, verdict: report.verdict };
}
const s8Multi = await historicalCase("01-multi-slot-pass"); const s8Template = await historicalCase("02-template-only-pass"); const s8Invalid = await historicalCase("03-invalid-fail");
const after = await historicalSnapshot(); const historicalS8MutationCount = mutationCount(before, after, "docs/evidence/s8-007"); const historicalS9MutationCount = mutationCount(before, after, "docs/evidence/s9-");
if (historicalS8MutationCount !== 0 || historicalS9MutationCount !== 0) throw new Error("A historical S8/S9 corpus changed during S9-EXIT generation.");

function renderedPlanEntry(run: Awaited<ReturnType<typeof executeRun>>, runEvidenceFile: string, masterFile: string, replay: null | Readonly<{ readonly runEvidenceFile: string; readonly masterFile: string; readonly mediaSha256: string; readonly masterIdentity: string; readonly masterManifestContentHash: string }>) {
  return { origin: run.origin, actuallyRendered: run.actuallyRendered, renderPlanId: run.renderPlanId, freezeFile: run.freezeFile, freezeFileSha256: run.freezeFileSha256, sourceRenderPlanContentHash: run.sourceRenderPlanContentHash, frozenRenderPlanContentHash: run.frozenRenderPlanContentHash, freezeIdentity: run.freezeIdentity, freezeContentHash: run.freezeContentHash, reportFile: run.reportFile, reportFileSha256: run.reportFileSha256, validationReportVerdict: run.validationReportVerdict, validationReportContentHash: run.validationReportContentHash, runEvidenceFile, masterFile, segmentCount: run.segments.length, segmentRenderIdentities: run.segments.map((item) => item.request.renderIdentity), segmentManifestContentHashes: run.segments.map((item) => item.manifest.contentHash), masterIdentity: run.masterIdentity.identity, masterManifestContentHash: run.masterManifest.contentHash, mediaSha256: run.mediaSha256, mediaBytes: run.mediaBytes, masterMedia: run.masterManifest.media, ffprobeObservations: run.qualityReport.observations, qualityReportContentHash: run.qualityReport.contentHash, runtimeReportHash: run.runtimeReportHash, verdict: run.qualityReport.verdict, replay };
}
const threeRenderedPlans = { schemaVersion: "s9-exit-three-rendered-plans.v1", renderedPlanCount: 3, entries: [renderedPlanEntry(staticRun, "s9-001-static-run.json", "s9-001-static-master.mp4", null), renderedPlanEntry(movementRun, "s9-001-movement-run.json", "s9-001-movement-master.mp4", null), renderedPlanEntry(runA, "third-plan-run-a.json", "third-plan-run-a.mp4", { runEvidenceFile: "third-plan-run-b.json", masterFile: "third-plan-run-b.mp4", mediaSha256: runB.mediaSha256, masterIdentity: runB.masterIdentity.identity, masterManifestContentHash: runB.masterManifest.contentHash })] };
if (!same(threeRenderedPlans.entries.map((entry) => entry.renderPlanId), ["s9-001-static-plan", "s9-001-movement-plan", "s9-exit-third-plan"])) throw new Error("The rendered-plan table does not contain the exact three required RenderPlans.");
if (new Set(threeRenderedPlans.entries.map((entry) => entry.renderPlanId)).size !== 3 || new Set(threeRenderedPlans.entries.map((entry) => entry.freezeIdentity)).size !== 3 || new Set(threeRenderedPlans.entries.map((entry) => entry.masterIdentity)).size !== 3) throw new Error("The rendered-plan proof is not distinct across plan, freeze and master identities.");
if (!threeRenderedPlans.entries.every((entry) => entry.actuallyRendered && entry.validationReportVerdict === "PASS" && entry.verdict === "PASS" && entry.ffprobeObservations.container === "mp4" && entry.masterMedia.width === 1920 && entry.masterMedia.height === 1080)) throw new Error("A rendered-plan proof is a reference-only or non-compliant master.");

await put("README.md", `# S9-EXIT three rendered RenderPlan proof\n\nThe historical S8 authority audit remains separate in \`s8-corpus-authority.json\`: two immutable PASS cases and the exact original FAIL. The actual exit proof is \`three-rendered-plans.json\`, containing the exact S9-001 static and movement freezes plus the S9-EXIT third freeze. Every scene of all three plans is freshly rendered through \`RenderSegment -> FfmpegSegmentRenderer\`, every complete master is assembled through \`ConcatenateVideoMaster -> FfmpegVideoConcatenator\`, and every master receives real pinned-runtime ffprobe quality inspection. The third plan additionally retains independent Run A and Run B byte equality. No historical corpus is rewritten.\n`);
await put("baseline.json", json({ schemaVersion: "s9-exit-baseline.v1", baselineCommit: "278f1894c7f015bdebc7ee27c10ff0539acd88f2", branch: "codex/s9-exit-three-renderplans", ticket: 116, epic: 97, globalRenderConcurrency: 1, evidenceOnly: true }));
await put("runtime.json", json(officialVideoFfmpegRuntimeReportV1));
await put("s9-exit-reference.png", assetBytes);
await put("s8-corpus-authority.json", json({ schemaVersion: "s9-exit-s8-corpus-authority.v1", corpus: "docs/evidence/s8-007", corpusContentHash: before.find((item) => item.directory === "docs/evidence/s8-007")!.contentHash, historicalPassCount: 2, cases: [s8Multi, s8Template, s8Invalid] }));
await put("third-plan.freeze.json", json(fixture.freeze)); await put("third-plan.validation-report.json", json(fixture.report));
await put("s9-001-static-run.json", json(publicRun(staticRun))); await put("s9-001-static-master.mp4", staticRun.bytes);
await put("s9-001-movement-run.json", json(publicRun(movementRun))); await put("s9-001-movement-master.mp4", movementRun.bytes);
await put("third-plan-run-a.json", json(publicRun(runA))); await put("third-plan-run-a.mp4", runA.bytes);
await put("third-plan-run-b.json", json(publicRun(runB))); await put("third-plan-run-b.mp4", runB.bytes);
await put("third-plan.ffprobe.json", json({ schemaVersion: "s9-exit-third-plan-ffprobe.v1", runA: { mediaSha256: runA.mediaSha256, masterMedia: runA.masterManifest.media, qualityReport: runA.qualityReport }, runB: { mediaSha256: runB.mediaSha256, masterMedia: runB.masterManifest.media, qualityReport: runB.qualityReport } }));
await put("three-rendered-plans.json", json(threeRenderedPlans));
await put("determinism-report.json", json({ schemaVersion: "s9-exit-determinism-report.v1", runA: { mediaSha256: runA.mediaSha256, mediaBytes: runA.mediaBytes, masterIdentity: runA.masterIdentity.identity, masterManifestContentHash: runA.masterManifest.contentHash }, runB: { mediaSha256: runB.mediaSha256, mediaBytes: runB.mediaBytes, masterIdentity: runB.masterIdentity.identity, masterManifestContentHash: runB.masterManifest.contentHash }, equality, verdict: "PASS", runtimeImage: videoFfmpegOciImage }));
await put("historical-corpus-integrity.json", json({ schemaVersion: "s9-exit-historical-corpus-integrity.v1", before, after, historicalS8MutationCount, historicalS9MutationCount, totalHistoricalMutationCount: historicalS8MutationCount + historicalS9MutationCount }));

const names = (await readdir(output)).filter((name) => name !== "SHA256SUMS").sort(compare); const sums: string[] = [];
for (const name of names) sums.push(`${sha(new Uint8Array(await readFile(resolve(output, name))))}  ${name}`);
await put("SHA256SUMS", `${sums.join("\n")}\n`);
process.stdout.write(`${json({ files: names.length + 1, renderedPlanIds: threeRenderedPlans.entries.map((entry) => entry.renderPlanId), renderedMasterSha256: threeRenderedPlans.entries.map((entry) => entry.mediaSha256), thirdRunAMediaSha256: runA.mediaSha256, thirdRunBMediaSha256: runB.mediaSha256, historicalS8MutationCount, historicalS9MutationCount })}`);

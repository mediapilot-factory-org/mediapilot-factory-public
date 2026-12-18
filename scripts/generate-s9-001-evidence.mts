import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";

import {
  approvedVarietyPolicyV1,
  createAsset,
  createRenderPlanFreezeV1,
  createRenderPlanV1,
  evaluateAssetRightsV1,
  evaluateVarietyV1,
  officialSegmentRenderPolicyV1,
  officialVideoRenderProfileV1,
  publishRightsPolicyV1,
  rightsHumanReviewCategories,
  validateRenderPlanFreezeV1,
  validateRightsSourceProfileV1,
  type Asset,
} from "../packages/domain/dist/index.js";
import { RenderSegment } from "../packages/application/dist/index.js";
import {
  FfmpegSegmentRenderer,
  NodeVideoProcessRunner,
  PinnedVideoFfmpegDockerRunner,
  officialVideoFfmpegRuntimeProofV1,
  officialVideoFfmpegRuntimeReportV1,
  normalizeVideoFfmpegRuntimeProofOutput,
  videoFfmpegRuntimeProofOutputs,
  videoFfmpegOciImage,
  videoFfmpegDockerContainerNamePrefixes,
  type VideoProcessRunner,
} from "../packages/video-ffmpeg/dist/index.js";

const root = resolve(import.meta.dirname, "..");
const outputDirectory = resolve(root, "docs/evidence/s9-001");
function crc32(bytes: Uint8Array): number {
  let crc = 0xffff_ffff;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb8_8320 : 0); }
  return (crc ^ 0xffff_ffff) >>> 0;
}
function pngChunk(kind: string, data: Uint8Array): Buffer {
  const type = Buffer.from(kind, "ascii"); const output = Buffer.alloc(12 + data.byteLength);
  output.writeUInt32BE(data.byteLength, 0); type.copy(output, 4); Buffer.from(data).copy(output, 8); output.writeUInt32BE(crc32(Buffer.concat([type, Buffer.from(data)])), 8 + data.byteLength); return output;
}
function referencePng(): Uint8Array {
  const width = 320; const height = 180; const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) { const row = y * (1 + width * 3); raw[row] = 0; for (let x = 0; x < width; x += 1) { const offset = row + 1 + x * 3; raw[offset] = Math.round(x * 255 / (width - 1)); raw[offset + 1] = Math.round(y * 255 / (height - 1)); raw[offset + 2] = ((Math.floor(x / 20) + Math.floor(y / 20)) % 2) * 180 + 40; } }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8);
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", header), pngChunk("IDAT", deflateSync(raw, { level: 9 })), pngChunk("IEND", new Uint8Array())]));
}
const png = referencePng();
const pngHash = createHash("sha256").update(png).digest("hex");

function rights(asset: Asset, assetVersionId: string, prefix: string, workspaceId: string, channelProfileId: string) {
  const profile = validateRightsSourceProfileV1({ schemaVersion: "rights-source-profile.v1", profileId: `${prefix}-profile`, profileVersion: "1.0.0", workspaceId, scope: "WORKSPACE", channelProfileId: null, sourceCategory: "LICENSED_LIBRARY", status: "VALIDATED", defaultDecision: "ALLOW", requiredEvidenceKinds: ["LICENSE_MANIFEST"], requiredProvenanceFields: ["source"], restrictions: [], validatedBy: "owner", validatedAt: "2026-08-05T10:00:00.000Z", validFrom: "2026-08-05T10:00:00.000Z", validUntil: null });
  const policy = publishRightsPolicyV1({ schemaVersion: "rights-policy.v1", policyId: `${prefix}-policy`, policyVersion: "1.0.0", workspaceId, status: "PUBLISHED", sourceProfiles: [profile], decisionPriority: ["EXPLICIT_BLOCK", "HUMAN_ASSET_VERSION", "CHANNEL", "WORKSPACE"], humanReviewCategories: rightsHumanReviewCategories, publishedBy: "owner", publishedAt: "2026-08-05T10:00:00.000Z" });
  return evaluateAssetRightsV1({ decisionId: `${prefix}-decision`, assetVersionId, asset, sourceCategory: "LICENSED_LIBRARY", policy, workspaceSourceProfileId: profile.profileId, channelSourceProfileId: null, evidence: [{ evidenceId: `${prefix}-license`, assetVersionId, evidenceKind: "LICENSE_MANIFEST", contentHash: "9".repeat(64), evidenceObjectKey: `workspaces/${workspaceId}/rights/${prefix}`, status: "VERIFIED", verifiedAt: "2026-08-05T10:00:00.000Z", validFrom: "2026-08-05T10:00:00.000Z", validUntil: null }], humanDecision: null, parentDecisions: [], context: { workspaceId, channelProfileId, usePurpose: "RENDER_PLAN_FREEZE", useContext: { platform: "YOUTUBE", territory: "EU", transformations: [], attributionApplied: true }, evaluatedAt: "2026-08-05T10:00:01.000Z" } });
}

function fixture(assetPosition: 1 | 2, prefix: string) {
  const workspaceId = `${prefix}-workspace`; const channelProfileId = `${prefix}-channel`; const assetVersionId = `${prefix}-asset-v1`;
  const asset = createAsset({ id: `${prefix}-asset`, workspaceId, assetType: "IMAGE", title: `${prefix} evidence asset`, metadata: { objectKey: `workspaces/${workspaceId}/assets/${prefix}.png`, mimeType: "image/png", sizeBytes: png.byteLength, sha256: pngHash, dimensions: { width: 320, height: 180 }, durationMs: null }, provenance: { source: { status: "KNOWN", value: "MediaPilot generated evidence fixture" }, sourceUrl: { status: "NOT_APPLICABLE", value: null }, sourceIdentifier: { status: "KNOWN", value: prefix }, occurredAt: { status: "KNOWN", value: new Date("2026-08-05T10:00:00.000Z") }, author: { status: "KNOWN", value: "MediaPilot" } }, createdAt: new Date("2026-08-05T10:00:00.000Z") });
  const decision = rights(asset, assetVersionId, prefix, workspaceId, channelProfileId);
  const scenes = [1, 2].map((position) => ({ sceneId: `${prefix}-scene-${position}`, position, startMs: (position - 1) * 1_000, endMs: position * 1_000, durationMs: 1_000, narrativeUnitIds: [`${prefix}-unit-${position}`], layoutId: null, assets: position === assetPosition ? [{ usageSlot: "primary", assetVersionId, assetSha256: pngHash, rightsDecisionId: decision.decisionId, rightsDecisionHash: decision.decisionHash }] : [] }));
  const sourceRenderPlan = createRenderPlanV1({ renderPlanId: `${prefix}-plan`, workspaceId, channelProfileId, productionRunId: `${prefix}-run`, versionNumber: 1, status: "VALIDATED", scriptVersionId: `${prefix}-script`, scriptContentHash: "1".repeat(64), audioMaster: { generationId: `${prefix}-audio`, artifactId: `${prefix}-audio-artifact`, artifactSha256: "2".repeat(64), durationMs: 2_000 }, narrativeTiming: { timingId: `${prefix}-timing`, timingHash: "3".repeat(64), scriptVersionId: `${prefix}-script`, generationId: `${prefix}-audio`, artifactId: `${prefix}-audio-artifact`, durationMs: 2_000, units: [1, 2].map((position) => ({ scriptUnitId: `${prefix}-unit-${position}`, position, startMs: (position - 1) * 1_000, endMs: position * 1_000 })) }, templateVersion: { templateVersionId: `${prefix}-template`, templateVersion: "1.0.0", contentHash: "4".repeat(64) }, varietyPolicy: { policyVersion: approvedVarietyPolicyV1.policyVersion, policyHash: approvedVarietyPolicyV1.contentHash, thresholds: approvedVarietyPolicyV1.thresholds }, scenes, createdAt: "2026-08-05T10:00:00.000Z", validatedAt: "2026-08-05T10:00:01.000Z", frozenAt: null, supersededAt: null });
  const selections = scenes.map((scene) => scene.position === assetPosition ? { sceneId: scene.sceneId, outcome: "ASSET" as const, reasonCode: null, asset: { assetId: asset.id, assetVersionId, assetSha256: pngHash, rightsDecisionId: decision.decisionId, rightsDecisionHash: decision.decisionHash, derivativeParent: null } } : { sceneId: scene.sceneId, outcome: "TEMPLATE_ONLY" as const, reasonCode: "NO_ELIGIBLE_ASSET" as const, asset: null });
  const varietyReport = evaluateVarietyV1({ policy: approvedVarietyPolicyV1, renderPlan: sourceRenderPlan, sceneSelections: selections, historicalRenderPlans: [] });
  const freeze = createRenderPlanFreezeV1({ sourceRenderPlan, varietyReport, sceneSelections: selections, historicalRenderPlans: [], assets: [{ sceneId: `${prefix}-scene-${assetPosition}`, usageSlot: "primary", assetId: asset.id, assetVersionId, assetSha256: pngHash, rightsDecision: decision, derivative: null }], storyId: `${prefix}-story`, frozenAt: "2026-08-05T10:00:02.000Z" });
  const report = validateRenderPlanFreezeV1({ freeze, persistedUsageLedgerEntries: freeze.expectedUsageLedgerEntries });
  if (report.verdict !== "PASS") throw new Error(`${prefix} evidence fixture did not validate.`);
  return { freeze, report };
}

function json(value: unknown): string { return `${JSON.stringify(value, null, 2)}\n`; }
async function put(name: string, value: string | Uint8Array): Promise<void> { await writeFile(resolve(outputDirectory, name), value); }

await mkdir(outputDirectory, { recursive: true });
const direct = process.env.MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT === "1";
const ffmpegExecutable = direct ? "ffmpeg" : process.env.MEDIAPILOT_VIDEO_FFMPEG_PATH ?? "";
const ffprobeExecutable = direct ? "ffprobe" : process.env.MEDIAPILOT_VIDEO_FFPROBE_PATH ?? "";
const runtimeRunner: VideoProcessRunner = direct
  ? new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: videoFfmpegDockerContainerNamePrefixes.evidence })
  : new NodeVideoProcessRunner();
const proofWorkspace = await mkdtemp(join(tmpdir(), "mpf-s9-001-runtime-proof-"));
try {
  await mkdir(join(proofWorkspace, "input")); await mkdir(join(proofWorkspace, "output"));
  for (const proof of videoFfmpegRuntimeProofOutputs) {
    const executable = proof.executable === "ffmpeg" ? ffmpegExecutable : ffprobeExecutable;
    const execution = await runtimeRunner.run({ executable, arguments: proof.arguments, cwd: proofWorkspace, timeoutMs: 120_000, maximumCapturedOutputBytes: 65_536 });
    if (execution.exitCode !== 0) throw new Error(`Runtime proof command failed: ${proof.name}`);
    await put(`runtime-proof-${proof.name}.txt`, normalizeVideoFfmpegRuntimeProofOutput(execution.stdout));
  }
} finally { await rm(proofWorkspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
const renderer = new FfmpegSegmentRenderer({ ffmpegPath: ffmpegExecutable, ffprobePath: ffprobeExecutable, runner: runtimeRunner });
const staticFixture = fixture(1, "s9-001-static"); const movementFixture = fixture(2, "s9-001-movement");
const staticRendered = await new RenderSegment(renderer).execute({ freeze: staticFixture.freeze, validationReport: staticFixture.report, sceneId: "s9-001-static-scene-1", runtime: officialVideoFfmpegRuntimeProofV1, asset: { fileName: "reference.png", mediaType: "image/png", bytes: png } });
const movementRendered = await new RenderSegment(renderer).execute({ freeze: movementFixture.freeze, validationReport: movementFixture.report, sceneId: "s9-001-movement-scene-2", runtime: officialVideoFfmpegRuntimeProofV1, asset: { fileName: "reference.png", mediaType: "image/png", bytes: png } });
const templateRendered = await new RenderSegment(renderer).execute({ freeze: staticFixture.freeze, validationReport: staticFixture.report, sceneId: "s9-001-static-scene-2", runtime: officialVideoFfmpegRuntimeProofV1 });

await put("runtime-policy.json", json(officialVideoFfmpegRuntimeReportV1)); await put("video-render-profile.json", json(officialVideoRenderProfileV1)); await put("segment-render-policy.json", json(officialSegmentRenderPolicyV1));
await put("reference.png", png);
for (const [name, rendered] of [["asset-static", staticRendered], ["asset-movement", movementRendered], ["template-only", templateRendered]] as const) {
  await put(`${name}.mp4`, rendered.bytes); await put(`${name}.manifest.json`, json(rendered.result.manifest)); await put(`${name}.ffprobe.json`, json({ schemaVersion: "segment-ffprobe-evidence.v1", renderIdentity: rendered.result.renderIdentity, media: rendered.result.manifest.media, runtimeReportHash: rendered.result.manifest.runtimeReportHash }));
}
await put("asset-static.freeze.json", json(staticFixture.freeze)); await put("asset-static.validation-report.json", json(staticFixture.report)); await put("asset-movement.freeze.json", json(movementFixture.freeze)); await put("asset-movement.validation-report.json", json(movementFixture.report));
await put("README.md", `# S9-001 official segment evidence\n\nGenerated only with \`${videoFfmpegOciImage}\` on \`linux/amd64\`. The three MP4 files are silent 1920x1080 CFR 30 H.264 High/4.0 segments. Their normalized ffprobe reports and canonical manifests are retained beside the exact S8 PASS freezes/reports used by Application.\n\nThe six \`runtime-proof-*.txt\` files are the normalized complete version/build and capability outputs attested before rendering; their exact byte lengths and SHA-256 fingerprints are published in \`runtime-policy.json\`. Runtime input and output are separate mounts: \`/input\` is read-only and \`/output\` is the only bind mount writable by FFmpeg. Concurrent Node renderer processes sharing the host lock path are serialized to one active render.\n\nEvery Docker launch has a controlled unique name. Docker-direct evidence containers use the explicit \`mpf-s9-001-evidence-*\` prefix; the shared pinned runner retains \`--rm\`, force-removes the exact name in a bounded \`finally\`, and verifies its absence after success, failure, timeout, or cancellation. Smoke execution uses the same runner, while the official FFmpeg and ffprobe wrappers delegate to one shared shell runtime with the same naming, isolation, and cleanup invariants.\n\nReproduce on Linux CI:\n\n\`\`\`bash\nMEDIAPILOT_VIDEO_FFMPEG_PATH="$PWD/scripts/video-ffmpeg-runtime.sh" \\\nMEDIAPILOT_VIDEO_FFPROBE_PATH="$PWD/scripts/video-ffprobe-runtime.sh" \\\npnpm --filter @mediapilot/video-ffmpeg exec tsx ../../scripts/generate-s9-001-evidence.mts\n\`\`\`\n\nOn Windows with Docker Desktop, set \`MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT=1\`. No network is available inside the rendering container; CPU, memory and host-wide concurrency remain bounded by the published policy.\n`);
const names = (await readdir(outputDirectory)).filter((name) => name !== "SHA256SUMS").sort();
const sums: string[] = [];
for (const name of names) { const bytes = await import("node:fs/promises").then(({ readFile }) => readFile(resolve(outputDirectory, name))); sums.push(`${createHash("sha256").update(bytes).digest("hex")}  ${name}`); }
await put("SHA256SUMS", `${sums.join("\n")}\n`);

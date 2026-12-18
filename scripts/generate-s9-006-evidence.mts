import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createFfprobeQualityPolicyV1, createFfprobeQualityReportV1 } from "../packages/domain/src/index.ts";
import { deriveSubtitleBurnQualityPolicyV1, InspectMediaQuality } from "../packages/application/src/index.ts";
import { FfmpegQualityInspector, PinnedVideoFfmpegDockerRunner, officialVideoFfmpegRuntimeProofV1, officialVideoFfmpegRuntimeReportV1 } from "../packages/video-ffmpeg/src/index.ts";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const evidence = resolve(repository, "docs/evidence/s9-006");
const source = resolve(repository, "docs/evidence/s9-005");
if (process.env.MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT !== "1") throw new Error("S9-006 evidence requires the digest-pinned Docker-direct runtime; host fallback is forbidden.");
const sha = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");
const writeJson = async (name: string, value: unknown): Promise<void> => await writeFile(resolve(evidence, name), `${JSON.stringify(value, null, 2)}\n`, "utf8");

await rm(evidence, { recursive: true, force: true });
await mkdir(evidence, { recursive: true });
const media = new Uint8Array(await readFile(resolve(source, "output.mp4")));
const manifest = JSON.parse(await readFile(resolve(source, "subtitle-burn.manifest.json"), "utf8"));
const mediaSha256 = sha(media);
if (manifest.outputSha256 !== mediaSha256 || manifest.outputBytes !== media.byteLength) throw new Error("S9-005 source media does not match its authoritative subtitle-burn manifest.");
const scratch = resolve(repository, ".tmp-s9-006-evidence");
await mkdir(scratch, { recursive: true });
try {
  const inspector = new FfmpegQualityInspector({ ffmpegPath: "ffmpeg", ffprobePath: "ffprobe", runner: new PinnedVideoFfmpegDockerRunner({ containerNamePrefix: "mpf-s9-006-quality-" }), temporaryRoot: scratch });
  const policy = deriveSubtitleBurnQualityPolicyV1(manifest);
  const nominal = await new InspectMediaQuality(inspector).execute({ workspaceId: manifest.identity.workspaceId, bytes: media, mediaSha256, runtime: officialVideoFfmpegRuntimeProofV1, policy, authority: { kind: "SUBTITLE_BURN", manifest } });
  if (nominal.verdict !== "PASS") throw new Error("The real S9-006 nominal corpus must pass every gate.");
  const observations = await inspector.inspect({ bytes: media, mediaSha256, runtime: officialVideoFfmpegRuntimeProofV1 });
  if (JSON.stringify(observations) !== JSON.stringify(nominal.observations)) throw new Error("Use-case observations diverge from direct real ffprobe observations.");
  const { contentHash: _policyContentHash, ...policyInput } = policy;
  const failPolicy = createFfprobeQualityPolicyV1({ ...policyInput, policyId: "mediapilot.s9-006-real-media-requires-audio.v1", videoStreamCount: { minimum: 1, maximum: 1 }, audioStreamCount: { minimum: 1, maximum: 1 }, duration: { expectedMs: manifest.media.durationMs, toleranceMs: 0 } });
  const failure = createFfprobeQualityReportV1({ workspaceId: manifest.identity.workspaceId, mediaSha256, mediaBytes: media.byteLength, runtimeReportHash: officialVideoFfmpegRuntimeProofV1.reportHash, policy: failPolicy, observations });
  if (failure.verdict !== "FAIL" || failure.gates.find((gate) => gate.gateKey === "AUDIO_STREAM_COUNT")?.verdict !== "FAIL") throw new Error("The real S9-006 fail corpus must be justified by its observed silent media.");
  await writeFile(resolve(evidence, "media.mp4"), media);
  await writeJson("subtitle-burn.manifest.json", manifest);
  await writeJson("nominal.policy.json", policy);
  await writeJson("nominal.media-reference.json", { schemaVersion: "s9-006-media-reference.v1", media: "media.mp4", bytes: media.byteLength, sha256: mediaSha256, sourceManifest: "subtitle-burn.manifest.json", sourceManifestContentHash: manifest.contentHash, sourceIdentity: manifest.identity.identity });
  await writeJson("nominal.observations.json", observations);
  await writeJson("nominal.report.json", nominal);
  await writeJson("fail.policy.json", failPolicy);
  await writeJson("fail.media-reference.json", { schemaVersion: "s9-006-media-reference.v1", media: "media.mp4", bytes: media.byteLength, sha256: mediaSha256, justification: "The real inspected subtitle-burn output is silent (audioStreamCount=0), while this explicit fail policy requires exactly one audio stream." });
  await writeJson("fail.observations.json", observations);
  await writeJson("fail.report.json", failure);
  await writeJson("runtime-reference.json", { schemaVersion: "s9-006-runtime-reference.v1", runtime: officialVideoFfmpegRuntimeProofV1, report: officialVideoFfmpegRuntimeReportV1 });
  await writeFile(resolve(evidence, "README.md"), "# S9-006 real ffprobe quality-gate evidence\n\n`media.mp4` is the deterministic S9-005 subtitle-burn output, copied with its authoritative `subtitle-burn.manifest.json`. The generator verifies the manifest identity, SHA-256, byte size, workspace and runtime proof, then runs `FfmpegQualityInspector` through the digest-pinned FFmpeg 8.1 Docker runtime. Its real normalized observations feed both reports. The nominal policy is derived from the rehydrated subtitle-burn manifest and passes. The FAIL case inspects the same real, silent media under an explicit policy that requires one audio stream; its `AUDIO_STREAM_COUNT` gate therefore fails without synthetic observations. `SHA256SUMS` covers every other corpus file.\n\nRebuild with Docker Desktop:\n\n```powershell\n$env:MEDIAPILOT_VIDEO_USE_DOCKER_DIRECT='1'\n.\\packages\\video-ffmpeg\\node_modules\\.bin\\tsx.cmd scripts/generate-s9-006-evidence.mts\n```\n", "utf8");
  const files = (await readdir(evidence)).filter((name) => name !== "SHA256SUMS").sort();
  await writeFile(resolve(evidence, "SHA256SUMS"), `${(await Promise.all(files.map(async (name) => `${sha(new Uint8Array(await readFile(resolve(evidence, name))))}  ${name}`))).join("\n")}\n`, "utf8");
  process.stdout.write(`S9-006 evidence: ${JSON.stringify({ files: files.length, mediaSha256, mediaBytes: media.byteLength, nominal: nominal.contentHash, fail: failure.contentHash })}\n`);
} finally { await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }

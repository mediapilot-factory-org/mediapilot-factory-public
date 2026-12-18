import { createHash } from "node:crypto";

import type { VideoFfmpegRuntimeProofV1 } from "@mediapilot/application";

type Canonical = null | boolean | number | string | readonly Canonical[] | { readonly [key: string]: Canonical };

function canonical(value: Canonical): string {
  if (value === null || typeof value === "boolean" || typeof value === "string" || typeof value === "number") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}
function hash(value: Canonical): string { return createHash("sha256").update(canonical(value), "utf8").digest("hex"); }
function freeze<T>(value: T): T { if (value !== null && typeof value === "object") { for (const child of Object.values(value)) freeze(child); Object.freeze(value); } return value; }

export const videoFfmpegOciImageTag = "docker.io/jrottenberg/ffmpeg:8.1.2-ubuntu2404";
export const videoFfmpegOciAmd64Digest = "sha256:57d8a4e1faad52686fb295d84c3e5f2e109404c5161bc26c1ff7557b49de0ee1";
export const videoFfmpegOciImage = `${videoFfmpegOciImageTag}@${videoFfmpegOciAmd64Digest}`;
export const videoFfmpegRuntimeCapabilities = freeze([
  "encoder:libx264", "filter:crop", "filter:format", "filter:scale", "filter:zoompan", "format:lavfi", "protocol:file",
] as const);

export const videoFfmpegRuntimeProofOutputs = freeze([
  { name: "ffmpeg-version", executable: "ffmpeg", arguments: ["-version"], normalizedOutputBytes: 1_562, normalizedOutputSha256: "bb858efbbc9875221015303b564dea0f9fdb735763f04d7f1d02e80cc2eb32f2" },
  { name: "ffprobe-version", executable: "ffprobe", arguments: ["-version"], normalizedOutputBytes: 1_537, normalizedOutputSha256: "ca87c5fbe31a896d59fae08b6dfbc4e97c00be92b2c90c44a7d29f422ee4fd68" },
  { name: "ffmpeg-encoders", executable: "ffmpeg", arguments: ["-hide_banner", "-encoders"], normalizedOutputBytes: 4_850, normalizedOutputSha256: "f4bb7c3711630af4212cb22ef887adb96a5e2d8120612be1b8c390c5b594619b" },
  { name: "ffmpeg-filters", executable: "ffmpeg", arguments: ["-hide_banner", "-filters"], normalizedOutputBytes: 20_150, normalizedOutputSha256: "afa63e3d072f4230b4a9bbaf21a99fe01ffc24d9cd8344e5b7e08819ac219317" },
  { name: "ffmpeg-formats", executable: "ffmpeg", arguments: ["-hide_banner", "-formats"], normalizedOutputBytes: 4_741, normalizedOutputSha256: "971a20cb570a0dc7ce2e379487697581843c4893cfe9a0047a82bfc23dcd59af" },
  { name: "ffmpeg-protocols", executable: "ffmpeg", arguments: ["-hide_banner", "-protocols"], normalizedOutputBytes: 608, normalizedOutputSha256: "b0d6c302eec145a87d3a3954f72285e422383b0cedf913bbf18f6b568af9cfeb" },
] as const);

export function normalizeVideoFfmpegRuntimeProofOutput(output: string): string {
  return `${output.replace(/\r\n?/gu, "\n").replace(/[ \t]+$/gmu, "").trimEnd()}\n`;
}

export function verifyVideoFfmpegRuntimeProofOutput(name: string, output: string): void {
  const expected = videoFfmpegRuntimeProofOutputs.find((candidate) => candidate.name === name);
  if (expected === undefined) throw new Error(`Unknown FFmpeg runtime proof output: ${name}`);
  const normalized = normalizeVideoFfmpegRuntimeProofOutput(output);
  if (Buffer.byteLength(normalized, "utf8") !== expected.normalizedOutputBytes || createHash("sha256").update(normalized, "utf8").digest("hex") !== expected.normalizedOutputSha256) {
    throw new Error(`FFmpeg runtime proof output does not match the published OCI build: ${name}`);
  }
}

const reportPayload = freeze({
  schemaVersion: "video-ffmpeg-runtime-report.v1" as const,
  runtimeVersion: "mediapilot.video-ffmpeg.8.1-ubuntu2404-amd64.v1",
  ffmpegVersion: "8.1",
  ffprobeVersion: "8.1",
  imageReference: videoFfmpegOciImage,
  imageTag: videoFfmpegOciImageTag,
  imageDigest: videoFfmpegOciAmd64Digest,
  platform: "linux" as const,
  architecture: "amd64" as const,
  capabilities: videoFfmpegRuntimeCapabilities,
  capabilitiesHash: hash(videoFfmpegRuntimeCapabilities as unknown as Canonical),
  proofCommands: freeze(videoFfmpegRuntimeProofOutputs.map((proof) => `${proof.executable} ${proof.arguments.join(" ")}`)),
  proofOutputFingerprints: videoFfmpegRuntimeProofOutputs,
});

export const officialVideoFfmpegRuntimeReportV1 = freeze({ ...reportPayload, contentHash: hash(reportPayload as unknown as Canonical) });

export const officialVideoFfmpegRuntimeProofV1: VideoFfmpegRuntimeProofV1 = freeze({
  schemaVersion: "video-ffmpeg-runtime-proof.v1",
  runtimeVersion: reportPayload.runtimeVersion,
  ffmpegVersion: reportPayload.ffmpegVersion,
  ffprobeVersion: reportPayload.ffprobeVersion,
  imageReference: reportPayload.imageReference,
  imageDigest: videoFfmpegOciAmd64Digest.slice("sha256:".length),
  platform: "linux",
  architecture: "amd64",
  capabilities: videoFfmpegRuntimeCapabilities,
  capabilitiesHash: reportPayload.capabilitiesHash,
  reportHash: officialVideoFfmpegRuntimeReportV1.contentHash,
});

import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { createSegmentCacheIdentityV1 } from "../packages/domain/dist/index.js";

const root = resolve(import.meta.dirname, "..");
const outputDirectory = resolve(root, "docs/evidence/s9-002");
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
function canonical(value) {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
}
const hash = (value) => value.repeat(64).slice(0, 64);
const input = {
  workspaceId: "evidence-workspace", channelProfileId: "evidence-channel", freezeIdentity: "render-plan-freeze.v1:evidence", freezeContentHash: hash("a"), renderIdentity: `segment-render.v1:${hash("b")}`, validationReportContentHash: hash("c"),
  renderPlan: { id: "evidence-plan", version: 1, sourceContentHash: hash("d"), frozenContentHash: hash("e") }, scene: { id: "evidence-scene", position: 1, startMs: 0, endMs: 1_000 },
  source: { kind: "TEMPLATE_ONLY", reasonCode: "NO_ELIGIBLE_ASSET" }, template: { versionId: "evidence-template", version: "1.0.0", contentHash: hash("f") },
  renderProfile: { version: "video-render-profile.v1", contentHash: hash("1"), width: 1920, height: 1080, frameRate: "30/1", codec: "h264", codecProfile: "high", codecLevel: "4.0", pixelFormat: "yuv420p" },
  renderPolicy: { version: "segment-render-policy.v1", contentHash: hash("2"), varietyVersion: "variety-policy.v1", varietyHash: hash("3"), varietyReportContentHash: hash("4") },
  runtime: { version: "video-ffmpeg-runtime-proof.v1", ffmpegVersion: "8.1.2", ffprobeVersion: "8.1.2", imageDigest: hash("5"), reportHash: hash("6"), capabilitiesHash: hash("7") },
};
const artifacts = {
  "canonical-identity.json": { schemaVersion: "s9-002-canonical-identity-proof.v1", input, output: createSegmentCacheIdentityV1(input) },
  "cache-scenarios.json": {
    schemaVersion: "s9-002-cache-scenarios.v1",
    cases: [
      { id: "miss", expected: { cacheOutcome: "CREATED", rendererCalls: 1 }, proofTest: "cache miss promotes an immutable pair and a second call is a fully verified hit" },
      { id: "hit", expected: { cacheOutcome: "REUSED", rendererCallsAfterHit: 0 }, proofTest: "cache miss promotes an immutable pair and a second call is a fully verified hit" },
      { id: "media-only-recovery", expected: { cacheOutcome: "REUSED", rendererCalls: 1, nextRetryRendererCalls: 0 }, proofTest: "media-only and manifest-only recovery complete once and the next retry is a renderer-free hit" },
      { id: "manifest-only-recovery", expected: { cacheOutcome: "REUSED", rendererCalls: 1, nextRetryRendererCalls: 0 }, proofTest: "media-only and manifest-only recovery complete once and the next retry is a renderer-free hit" },
      { id: "two-producer-concurrency", expected: { storageOutcomes: ["CREATED", "ALREADY_EXISTS"], authoritativeResult: "CANONICAL_WINNER", overwriteCount: 0 }, proofTest: "two cache instances race through a real CREATED/ALREADY_EXISTS outcome without overwrite" },
      { id: "divergent-producer", expected: { code: "SEGMENT_CACHE_OBJECT_DIVERGENT", classification: "PERMANENT", overwriteCount: 0 }, proofTest: "a divergent producer under the same key fails permanently and cannot overwrite the winner" },
      { id: "uncertain-write-reconciled", expected: { cacheOutcome: "REUSED", rendererCalls: 1 }, proofTest: "uncertain promotion is reconciled by HEAD and an absent outcome requires safe retry" },
    ],
  },
  "manifest-adversarial.json": {
    schemaVersion: "s9-002-manifest-adversarial.v1", expected: { code: "SEGMENT_CACHE_OBJECT_DIVERGENT", classification: "PERMANENT" },
    mutations: ["requestContentHash", "media.frameCount", "media.durationMs", "media.width", "runtimeReportHash", "mediaBytes"],
    proofTest: "canonical self-hashed manifest attacks and forged media bytes fail permanently",
  },
};

for (const [name, value] of Object.entries(artifacts)) await writeFile(resolve(outputDirectory, name), `${canonical(value)}\n`);
const names = (await readdir(outputDirectory)).filter((name) => name !== "SHA256SUMS").sort();
const sums = [];
for (const name of names) sums.push(`${sha256(await readFile(resolve(outputDirectory, name)))}  ${name}`);
await writeFile(resolve(outputDirectory, "SHA256SUMS"), `${sums.join("\n")}\n`);

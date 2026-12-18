import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import { rehydrateSegmentManifestV1 } from "@mediapilot/application";
import { rehydrateSegmentRenderPolicyV1, rehydrateVideoRenderProfileV1 } from "@mediapilot/domain";
import { normalizeVideoFfmpegRuntimeProofOutput, officialVideoFfmpegRuntimeReportV1, verifyVideoFfmpegRuntimeProofOutput, videoFfmpegRuntimeProofOutputs } from "./src/index.js";

const directory = resolve(import.meta.dirname, "../../docs/evidence/s9-001");
const scriptsDirectory = resolve(import.meta.dirname, "../../scripts");

test("official video and font wrappers share the named cleanup runtime", async () => {
  const common = await readFile(resolve(scriptsDirectory, "video-runtime-docker.sh"), "utf8");
  for (const invariant of [
    'docker rm -f "$CONTAINER_NAME"',
    "trap cleanup EXIT TERM INT HUP",
    'docker run --rm --name "$CONTAINER_NAME"',
    "--network none --read-only",
    "target=/input,readonly",
    "target=/output",
  ]) assert(common.includes(invariant), invariant);
  for (const entrypoint of ["ffmpeg", "ffprobe"] as const) {
    const wrapper = await readFile(resolve(scriptsDirectory, `video-${entrypoint}-runtime.sh`), "utf8");
    assert(wrapper.includes(`video-runtime-docker.sh\" ${entrypoint} \"$@\"`));
  }
  for (const [name, entrypoint] of [["font-checksum", "sha256sum"], ["fontconfig", "fc-match"]] as const) {
    const wrapper = await readFile(resolve(scriptsDirectory, `video-${name}-runtime.sh`), "utf8");
    assert(wrapper.includes(`video-runtime-docker.sh" ${entrypoint} "$@"`));
  }
});

test("rehydrates every committed S9-001 contract and verifies the complete SHA256SUMS", async () => {
  const lines = (await readFile(resolve(directory, "SHA256SUMS"), "utf8")).trim().split("\n");
  const expected = new Map<string, string>();
  for (const line of lines) {
    const match = /^(?<hash>[0-9a-f]{64})  (?<name>[A-Za-z0-9][A-Za-z0-9._-]*)$/u.exec(line);
    assert(match?.groups); assert(!expected.has(match.groups.name!)); expected.set(match.groups.name!, match.groups.hash!);
  }
  const actualNames = (await readdir(directory)).filter((name) => name !== "SHA256SUMS").sort();
  assert.deepEqual([...expected.keys()].sort(), actualNames);
  for (const [name, hash] of expected) assert.equal(createHash("sha256").update(await readFile(resolve(directory, name))).digest("hex"), hash, name);

  rehydrateVideoRenderProfileV1(JSON.parse(await readFile(resolve(directory, "video-render-profile.json"), "utf8")));
  rehydrateSegmentRenderPolicyV1(JSON.parse(await readFile(resolve(directory, "segment-render-policy.json"), "utf8")));
  assert.deepEqual(JSON.parse(await readFile(resolve(directory, "runtime-policy.json"), "utf8")), officialVideoFfmpegRuntimeReportV1);
  for (const proof of videoFfmpegRuntimeProofOutputs) {
    const output = await readFile(resolve(directory, `runtime-proof-${proof.name}.txt`), "utf8");
    assert.equal(output, normalizeVideoFfmpegRuntimeProofOutput(output)); verifyVideoFfmpegRuntimeProofOutput(proof.name, output);
  }
  for (const name of ["asset-static", "asset-movement", "template-only"]) {
    const manifest = rehydrateSegmentManifestV1(JSON.parse(await readFile(resolve(directory, `${name}.manifest.json`), "utf8")));
    assert.equal(createHash("sha256").update(await readFile(resolve(directory, `${name}.mp4`))).digest("hex"), manifest.outputSha256);
    assert.equal(manifest.media.audioStreamCount, 0); assert.equal(manifest.media.width, 1920); assert.equal(manifest.media.height, 1080);
  }
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { resolve } from "node:path";

import { createAudioMixIdentityV1 } from "@mediapilot/domain";

import { EvaluateTechnicalMasterGates } from "../src/index.js";
import { prepareAudioMixManifestV1 } from "../src/video-rendering/audio-mixing.js";

const evidence = (...parts: string[]) => resolve(import.meta.dirname, "../../../docs/evidence", ...parts);

test("missing S6/S9 proof produces a complete blocking technical gate report without invoking a media engine", () => {
  const result = new EvaluateTechnicalMasterGates().execute({ workspaceId: "workspace-s10-004", audioMix: null, master: null, qualityReport: null });
  assert.equal(result.verdict, "FAIL");
  assert.deepEqual(result.ruleResults.filter((gate) => gate.impact === "BLOCKING").map((gate) => [gate.ruleId, gate.outcome]), [["technical.audio-evidence", "FAIL"], ["technical.video", "FAIL"], ["technical.duration-evidence", "FAIL"], ["technical.file", "FAIL"]]);
});

test("same-workspace AudioMix from another RenderPlan cannot authorize a SubtitleBurn master", async () => {
  const [audioIdentityRaw, audioManifestRaw, audioBytes, master, masterBytes, qualityReport] = await Promise.all([
    readFile(evidence("s9-004", "narration-only.identity.json"), "utf8").then(JSON.parse),
    readFile(evidence("s9-004", "narration-only.manifest.json"), "utf8").then(JSON.parse),
    readFile(evidence("s9-004", "narration-only.wav")).then((value) => new Uint8Array(value)),
    readFile(evidence("s9-005", "subtitle-burn.manifest.json"), "utf8").then(JSON.parse),
    readFile(evidence("s9-005", "output.mp4")).then((value) => new Uint8Array(value)),
    readFile(evidence("s9-006", "nominal.report.json"), "utf8").then(JSON.parse),
  ]);
  const { schemaVersion: _schemaVersion, identity: _identity, ...raw } = audioIdentityRaw;
  const alternative = createAudioMixIdentityV1({
    ...raw,
    workspaceId: master.identity.workspaceId,
    channelProfileId: master.identity.channelProfileId,
    renderPlanId: "s10-004-different-render-plan",
    renderPlanEvidence: { ...raw.renderPlanEvidence, freezeIdentity: "s10-004-different-freeze" },
    videoMaster: { identity: master.identity.videoMasterIdentity, manifestContentHash: master.identity.videoMasterManifestHash, outputSha256: master.identity.videoMasterSha256, outputBytes: master.identity.videoMasterBytes, durationMs: master.identity.videoMasterDurationMs, runtimeReportHash: master.identity.runtimeReportHash },
    narration: { ...raw.narration, durationMs: master.identity.videoMasterDurationMs },
    targetDurationMs: master.identity.videoMasterDurationMs,
  });
  const audioManifest = prepareAudioMixManifestV1(alternative, { bytes: audioBytes, quality: audioManifestRaw.media.quality, ducking: audioManifestRaw.media.ducking });
  const result = new EvaluateTechnicalMasterGates().execute({ workspaceId: master.identity.workspaceId, audioMix: { manifest: audioManifest, bytes: audioBytes }, master: { manifest: master, bytes: masterBytes }, qualityReport });
  assert.equal(result.verdict, "FAIL");
  assert.deepEqual(result.ruleResults.filter((gate) => gate.outcome === "FAIL" && gate.impact === "BLOCKING").map((gate) => gate.explanationCode), ["TECHNICAL_AUDIO_EVIDENCE_INVALID"]);
});

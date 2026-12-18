import { createHash } from "node:crypto";

import { createTechnicalGateObservationsV1, evaluateTechnicalGatesV1, rehydrateAudioMixIdentityV1, rehydrateFfprobeQualityReportV1, type AudioMixIdentityV1, type PolicyEvaluationReportV1 } from "@mediapilot/domain";

import { rehydrateAudioMixManifestV1 } from "../video-rendering/audio-mixing.js";
import { deriveSubtitleBurnQualityPolicyV1 } from "../video-rendering/ffprobe-quality-gates.js";
import { rehydrateSubtitleBurnManifestV1, type SubtitleBurnIdentityV1 } from "../video-rendering/subtitle-burning.js";

export interface EvaluateTechnicalMasterGatesInput {
  readonly workspaceId: string;
  readonly audioMix: Readonly<{ readonly manifest: unknown; readonly bytes: Uint8Array }> | null;
  readonly master: Readonly<{ readonly manifest: unknown; readonly bytes: Uint8Array }> | null;
  readonly qualityReport: unknown | null;
}

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
type AudioObservation = { evidenceStatus: "VALID" | "MISSING" | "INVALID"; entirelySilent: boolean | null; decision: "PASS" | "WARNING" | "FAIL" | null; assessmentHash: string | null };
type VideoObservation = { evidenceStatus: "VALID" | "MISSING" | "INVALID"; verdict: "PASS" | "FAIL" | null; qualityReportHash: string | null };
type DurationObservation = { evidenceStatus: "VALID" | "MISSING" | "INVALID"; durationMs: number | null };
type FileObservation = { evidenceStatus: "VALID" | "MISSING" | "INVALID"; declaredSha256: string | null; declaredBytes: number | null; observedSha256: string | null; observedBytes: number | null };

function dataProperty(value: unknown, property: string): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) throw new Error("Manifest has a foreign shape.");
  const descriptor = Object.getOwnPropertyDescriptor(value, property);
  if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) throw new Error("Manifest property is not an enumerable data property.");
  return descriptor.value;
}

function sameAuthorityGraph(audio: AudioMixIdentityV1, master: SubtitleBurnIdentityV1): boolean {
  return audio.workspaceId === master.workspaceId
    && audio.channelProfileId === master.channelProfileId
    && audio.renderPlanId === master.renderPlanId
    && audio.renderPlanEvidence.freezeIdentity === master.renderPlanFreezeIdentity
    && audio.renderPlanEvidence.freezeContentHash === master.renderPlanFreezeHash
    && audio.renderPlanEvidence.validationReportContentHash === master.validationReportHash
    && audio.videoMaster.identity === master.videoMasterIdentity
    && audio.videoMaster.manifestContentHash === master.videoMasterManifestHash
    && audio.videoMaster.outputSha256 === master.videoMasterSha256
    && audio.videoMaster.outputBytes === master.videoMasterBytes
    && audio.videoMaster.durationMs === master.videoMasterDurationMs;
}

/** S10-004 composes existing S6 and S9 proof only; it never invokes or repairs media tooling. */
export class EvaluateTechnicalMasterGates {
  public execute(input: EvaluateTechnicalMasterGatesInput): PolicyEvaluationReportV1 {
    let audio: AudioObservation = { evidenceStatus: "MISSING", entirelySilent: null, decision: null, assessmentHash: null };
    let audioIdentity: AudioMixIdentityV1 | null = null;
    if (input.audioMix !== null) try {
      const identity = rehydrateAudioMixIdentityV1(dataProperty(input.audioMix.manifest, "identityContent"));
      const manifest = rehydrateAudioMixManifestV1(input.audioMix.manifest, { identity, bytes: input.audioMix.bytes });
      if (manifest.identityContent.workspaceId !== input.workspaceId) throw new Error("Audio workspace diverges.");
      audioIdentity = manifest.identityContent;
      audio = { evidenceStatus: "VALID" as const, entirelySilent: manifest.media.quality.outputMeasurements.entirelySilent, decision: manifest.media.quality.decision, assessmentHash: manifest.media.quality.assessmentHash };
    } catch { audio = { evidenceStatus: "INVALID" as const, entirelySilent: null, decision: null, assessmentHash: null }; }

    let video: VideoObservation = { evidenceStatus: "MISSING", verdict: null, qualityReportHash: null };
    let duration: DurationObservation = { evidenceStatus: "MISSING", durationMs: null };
    let file: FileObservation = { evidenceStatus: "MISSING", declaredSha256: null, declaredBytes: null, observedSha256: null, observedBytes: null };
    let masterIdentity: SubtitleBurnIdentityV1 | null = null;
    if (input.master !== null) try {
      const master = rehydrateSubtitleBurnManifestV1(input.master.manifest);
      masterIdentity = master.identity;
      file = { evidenceStatus: "VALID" as const, declaredSha256: master.outputSha256, declaredBytes: master.outputBytes, observedSha256: sha(input.master.bytes), observedBytes: input.master.bytes.byteLength };
      if (input.qualityReport === null) { video = { evidenceStatus: "MISSING" as const, verdict: null, qualityReportHash: null }; duration = { evidenceStatus: "MISSING" as const, durationMs: null }; }
      else {
        const quality = rehydrateFfprobeQualityReportV1(input.qualityReport); const policy = deriveSubtitleBurnQualityPolicyV1(master);
        if (master.identity.workspaceId !== input.workspaceId || quality.workspaceId !== input.workspaceId || quality.policy.contentHash !== policy.contentHash || quality.mediaSha256 !== master.outputSha256 || quality.mediaBytes !== master.outputBytes || quality.runtimeReportHash !== master.identity.runtimeReportHash || quality.observations.durationMs !== master.media.durationMs) throw new Error("Video proof graph diverges.");
        video = { evidenceStatus: "VALID" as const, verdict: quality.verdict, qualityReportHash: quality.contentHash };
        duration = { evidenceStatus: "VALID" as const, durationMs: master.media.durationMs };
      }
    } catch { video = { evidenceStatus: "INVALID" as const, verdict: null, qualityReportHash: null }; duration = { evidenceStatus: "INVALID" as const, durationMs: null }; file = { evidenceStatus: "INVALID" as const, declaredSha256: null, declaredBytes: null, observedSha256: null, observedBytes: null }; }
    if (audioIdentity !== null && masterIdentity !== null && !sameAuthorityGraph(audioIdentity, masterIdentity)) audio = { evidenceStatus: "INVALID" as const, entirelySilent: null, decision: null, assessmentHash: null };
    return evaluateTechnicalGatesV1(createTechnicalGateObservationsV1({ schemaVersion: "technical-gate-observations.v1", workspaceId: input.workspaceId, audio, video, duration, file }));
  }
}

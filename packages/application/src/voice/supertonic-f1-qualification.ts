import { officialFrenchMvpVoiceConfigV1 } from "./official-french-voice-config-v1.js";
import { publishVoiceConfigRevision } from "./voice-config-version.js";

export const supertonicF1QualificationV1 = Object.freeze({
  schemaVersion: "supertonic-f1-qualification.v1",
  profileKey: "supertonic-f1-fr-v1",
  use: "COMMERCIAL_NARRATION",
  voiceConfigVersion: "voice-config-fr-supertonic-f1-v1",
} as const);

export type SupertonicF1QualificationV1 = typeof supertonicF1QualificationV1;

export const supertonicF1ModelV1 = Object.freeze({
  engineVersion: "2.0.3",
  weightsRelease: "3cadd1ee6394adea1bd021217a0e650ede09a323",
  archiveSha256: "82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427",
  voice: "F1",
  speakerId: 0,
  language: "fr",
  speed: 1,
  steps: 5,
  nativeSampleRateHertz: 44_100,
  threads: 2,
} as const);

const { status: _baseStatus, contentHash: _baseHash, ...baseFrenchVoicePolicy } = officialFrenchMvpVoiceConfigV1;

export const supertonicF1AudioMasterVoiceConfigV1 = publishVoiceConfigRevision(officialFrenchMvpVoiceConfigV1, {
  ...baseFrenchVoicePolicy,
  version: supertonicF1QualificationV1.voiceConfigVersion,
  profileKey: supertonicF1QualificationV1.profileKey,
  publishedBy: "system:mediapilot-factory:supertonic-f1",
  publishedAt: "2026-12-04T00:00:00.000Z",
});

export function isSupertonicF1QualificationV1(value: unknown): value is SupertonicF1QualificationV1 {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(supertonicF1QualificationV1);
  const candidate = value as Readonly<Record<string, unknown>>;
  return Object.keys(candidate).length === entries.length && entries.every(([key, expected]) =>
    Object.hasOwn(candidate, key) && candidate[key] === expected,
  );
}

import { officialFrenchMvpVoiceConfigV1 } from "./official-french-voice-config-v1.js";
import { publishVoiceConfigRevision } from "./voice-config-version.js";

export const piperSiwisQualificationV1 = Object.freeze({
  schemaVersion: "piper-siwis-qualification.v1",
  profileKey: "piper-siwis-fr-v1",
  use: "INTERNAL_QUALIFICATION",
  voiceConfigVersion: "voice-config-fr-siwis-qualification-v1",
} as const);

export type PiperSiwisQualificationV1 = typeof piperSiwisQualificationV1;

export const piperSiwisModelV1 = Object.freeze({
  engineVersion: "1.8.0",
  modelName: "fr_FR-siwis-medium",
  modelRevision: "670c4b326e8dfbdbbe6c14a9c5f56d4bb93dcd05",
  modelSha256: "b1d946fd68d0347155fa59bce0a018924abbef3c1561181db45ca463d83963ef",
  configurationSha256: "3b3efdbcdcae930c40d8255527170ec5c87bf05e510b67f53d75fd028df40f43",
  modelCardSha256: "f75d76ec577b5e7a49a7462883d31ef65383022387818a9a0b75bdaf90b9010c",
  nativeSampleRateHertz: 22_050,
  lengthScale: 1.0,
});

const { status: _baseStatus, contentHash: _baseHash, ...baseFrenchVoicePolicy } = officialFrenchMvpVoiceConfigV1;

/** Publishes a code-level rendering configuration. The OWNER grant conveys internal use per production. */
export const piperSiwisAudioMasterVoiceConfigV1 = publishVoiceConfigRevision(officialFrenchMvpVoiceConfigV1, {
  ...baseFrenchVoicePolicy,
  version: piperSiwisQualificationV1.voiceConfigVersion,
  profileKey: piperSiwisQualificationV1.profileKey,
  publishedBy: "system:mediapilot-factory:piper-qualification",
  publishedAt: "2026-12-03T00:00:00.000Z",
});

export function isPiperSiwisQualificationV1(value: unknown): value is PiperSiwisQualificationV1 {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(piperSiwisQualificationV1);
  const candidate = value as Readonly<Record<string, unknown>>;
  return Object.keys(candidate).length === entries.length && entries.every(([key, expected]) =>
    Object.hasOwn(candidate, key) && candidate[key] === expected,
  );
}

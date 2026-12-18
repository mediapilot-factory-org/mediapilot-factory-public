import {
  publishVoiceConfigVersion,
} from "./voice-config-version.js";

export const officialFrenchMvpVoiceConfigVersion =
  "voice-config-fr-mvp-v1";

export const officialFrenchMvpVoiceProfileKey =
  "french-mvp-v1";

export const officialFrenchMvpVoiceConfigV1 =
  publishVoiceConfigVersion({
    version: officialFrenchMvpVoiceConfigVersion,
    profileKey: officialFrenchMvpVoiceProfileKey,
    languageCode: "fr-FR",
    speakingRate: 1,
    pitchSemitones: 0,
    volumeGainDb: 0,
    audioEncoding: "WAV_PCM_S16LE",
    sampleRateHertz: 24_000,
    ssmlPolicy: {
      version: "ssml-policy-fr-v1",
      allowedElements: [
        "speak",
        "mark",
        "break",
      ],
      allowedAttributes: {
        speak: [],
        mark: ["name"],
        break: ["time"],
      },
      allowExternalSsml: false,
      maximumBreakMs: 1_000,
    },
    pausePolicy: {
      version: "pause-policy-fr-v1",
      shortMs: 250,
      standardMs: 350,
      transitionMs: 400,
      conclusionMs: 450,
      maximumMs: 1_000,
    },
    pronunciationDictionary: {
      version: "pronunciation-fr-v1",
      entries: [
        {
          category: "ACRONYM",
          term: "API",
          spokenForm: "a pé i",
        },
        {
          category: "ACRONYM",
          term: "GPU",
          spokenForm: "gé pé u",
        },
        {
          category: "ACRONYM",
          term: "IA",
          spokenForm: "i a",
        },
        {
          category: "ACRONYM",
          term: "SSML",
          spokenForm: "ès ès èm èl",
        },
        {
          category: "ACRONYM",
          term: "TTS",
          spokenForm: "té té ès",
        },
        {
          category: "PROVIDER_PLATFORM",
          term: "Google",
          spokenForm: "Google",
        },
        {
          category: "PROVIDER_PLATFORM",
          term: "NVIDIA",
          spokenForm: "Nvidia",
        },
        {
          category: "PROVIDER_PLATFORM",
          term: "OpenAI",
          spokenForm: "Open A I",
        },
        {
          category: "PROVIDER_PLATFORM",
          term: "UNESCO",
          spokenForm: "Unesco",
        },
        {
          category: "PROVIDER_PLATFORM",
          term: "YouTube",
          spokenForm: "YouTube",
        },
        {
          category: "PROPER_NAME",
          term: "Nguyễn",
          spokenForm: "Nguyen",
        },
        {
          category: "PROPER_NAME",
          term: "O'Connor",
          spokenForm: "O Connor",
        },
      ],
    },
    provenance: {
      sourceTicket: "S6-002",
      sourceIssueNumber: 50,
      sourceBaseline:
        "1b72cb0d8358d921ed831f8ebda858674b253d3f",
      protocolVersion: "s6-002-comparison-v2",
      decisionRecordedAt:
        "2026-07-28T14:06:06.000Z",
      evidencePaths: [
        "docs/reports/S6-002-french-voice-evidence.v1.json",
        "docs/reports/S6-002-french-voice-selection.md",
      ],
    },
    publishedBy: "human:public-project-maintainer",
    publishedAt: "2026-07-28T15:05:38.383Z",
  });
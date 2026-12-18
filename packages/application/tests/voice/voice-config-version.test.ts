import assert from "node:assert/strict";
import test from "node:test";

import {
  officialFrenchMvpVoiceConfigV1,
  officialFrenchMvpVoiceConfigVersion,
  officialFrenchMvpVoiceProfileKey,
} from "../../src/voice/official-french-voice-config-v1.js";

import {
  VoiceConfigVersionError,
  canonicalizeVoiceConfigVersionPayload,
  computeVoiceConfigVersionHash,
  parsePublishedVoiceConfigVersion,
  publishVoiceConfigRevision,
  publishVoiceConfigVersion,
  rehydratePublishedVoiceConfigVersion,
  serializePublishedVoiceConfigVersion,
  toVoiceSynthesisConfig,
  type PublishVoiceConfigVersionInput,
  type PublishedVoiceConfigVersion,
} from "../../src/voice/voice-config-version.js";

function validInput(): PublishVoiceConfigVersionInput {
  return {
    version: "voice-config-test-v1",
    profileKey: "french-test-v1",
    languageCode: "fr-FR",
    speakingRate: 1,
    pitchSemitones: 0,
    volumeGainDb: 0,
    audioEncoding: "WAV_PCM_S16LE",
    sampleRateHertz: 24_000,
    ssmlPolicy: {
      version: "ssml-policy-test-v1",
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
      version: "pause-policy-test-v1",
      shortMs: 250,
      standardMs: 350,
      transitionMs: 400,
      conclusionMs: 450,
      maximumMs: 1_000,
    },
    pronunciationDictionary: {
      version: "pronunciation-test-v1",
      entries: [
        {
          category: "ACRONYM",
          term: "TTS",
          spokenForm: "té té ès",
        },
        {
          category: "TECHNICAL_TERM",
          term: "MediaPilot",
          spokenForm: "Média Pilote",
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
        "docs/reports/S6-002-french-voice-selection.md",
        "docs/reports/S6-002-french-voice-evidence.v1.json",
      ],
    },
    publishedBy: "human:test-operator",
    publishedAt: "2026-07-28T15:00:00.000Z",
  };
}

function expectCode(
  action: () => unknown,
  code: VoiceConfigVersionError["code"],
): void {
  assert.throws(
    action,
    (error: unknown) =>
      error instanceof VoiceConfigVersionError &&
      error.code === code,
  );
}

test(
  "the official French MVP configuration is published with the S6-002 parameters",
  () => {
    assert.equal(
      officialFrenchMvpVoiceConfigV1.status,
      "PUBLISHED",
    );

    assert.equal(
      officialFrenchMvpVoiceConfigV1.version,
      officialFrenchMvpVoiceConfigVersion,
    );

    assert.equal(
      officialFrenchMvpVoiceConfigV1.profileKey,
      officialFrenchMvpVoiceProfileKey,
    );

    assert.equal(
      officialFrenchMvpVoiceConfigV1.languageCode,
      "fr-FR",
    );

    assert.equal(
      officialFrenchMvpVoiceConfigV1.speakingRate,
      1,
    );

    assert.equal(
      officialFrenchMvpVoiceConfigV1.pitchSemitones,
      0,
    );

    assert.equal(
      officialFrenchMvpVoiceConfigV1.volumeGainDb,
      0,
    );

    assert.equal(
      officialFrenchMvpVoiceConfigV1.audioEncoding,
      "WAV_PCM_S16LE",
    );

    assert.equal(
      officialFrenchMvpVoiceConfigV1.sampleRateHertz,
      24_000,
    );

    assert.match(
      officialFrenchMvpVoiceConfigV1.contentHash,
      /^[0-9a-f]{64}$/u,
    );
  },
);

test(
  "the Application authority does not expose the concrete Google voice identity",
  () => {
    const serialized =
      serializePublishedVoiceConfigVersion(
        officialFrenchMvpVoiceConfigV1,
      );

    assert.equal(
      serialized.includes("fr-FR-Neural2-F"),
      false,
    );

    assert.equal(
      serialized.includes("fr-FR-Polyglot-1"),
      false,
    );

    assert.equal(
      serialized.includes("voiceName"),
      false,
    );
  },
);

test(
  "publication strips foreign properties and defensively copies collections",
  () => {
    const source = validInput();

    const mutableElements = [
      ...source.ssmlPolicy.allowedElements,
    ];

    const mutableEntries = source
      .pronunciationDictionary
      .entries
      .map((entry) => ({
        ...entry,
        providerPhoneme: "forbidden",
      }));

    const published =
      publishVoiceConfigVersion({
        ...source,
        googleVoiceName: "forbidden",
        ssmlPolicy: {
          ...source.ssmlPolicy,
          allowedElements: mutableElements,
        },
        pronunciationDictionary: {
          ...source.pronunciationDictionary,
          entries: mutableEntries,
        },
      } as PublishVoiceConfigVersionInput);

    mutableElements[0] = "forbidden";
    mutableEntries[0]!.term = "Changed";

    assert.equal(
      "googleVoiceName" in published,
      false,
    );

    assert.equal(
      "providerPhoneme" in
        published.pronunciationDictionary.entries[0]!,
      false,
    );

    assert.deepEqual(
      published.ssmlPolicy.allowedElements,
      ["speak", "mark", "break"],
    );

    assert.notEqual(
      published.pronunciationDictionary.entries[0]!
        .term,
      "Changed",
    );
  },
);

test(
  "the published authority is deeply frozen",
  () => {
    const published =
      publishVoiceConfigVersion(validInput());

    assert.equal(Object.isFrozen(published), true);
    assert.equal(
      Object.isFrozen(published.ssmlPolicy),
      true,
    );
    assert.equal(
      Object.isFrozen(
        published.ssmlPolicy.allowedElements,
      ),
      true,
    );
    assert.equal(
      Object.isFrozen(
        published.ssmlPolicy.allowedAttributes,
      ),
      true,
    );
    assert.equal(
      Object.isFrozen(published.pausePolicy),
      true,
    );
    assert.equal(
      Object.isFrozen(
        published.pronunciationDictionary,
      ),
      true,
    );
    assert.equal(
      Object.isFrozen(
        published.pronunciationDictionary.entries,
      ),
      true,
    );
    assert.equal(
      Object.isFrozen(
        published.pronunciationDictionary.entries[0],
      ),
      true,
    );
    assert.equal(
      Object.isFrozen(published.provenance),
      true,
    );
    assert.equal(
      Object.isFrozen(
        published.provenance.evidencePaths,
      ),
      true,
    );

    assert.equal(
      Reflect.set(
        published as unknown as
          Record<string, unknown>,
        "speakingRate",
        2,
      ),
      false,
    );
  },
);

test(
  "publication validates identity, language, audio and timestamps",
  () => {
    const cases: readonly [
      Partial<PublishVoiceConfigVersionInput>,
      RegExp,
    ][] = [
      [
        { version: " " },
        /version must not be blank/u,
      ],
      [
        { profileKey: "French Profile" },
        /lowercase kebab-case/u,
      ],
      [
        { languageCode: "fr_fr" },
        /normalized language code/u,
      ],
      [
        { speakingRate: 0 },
        /speakingRate must be between/u,
      ],
      [
        { pitchSemitones: 21 },
        /pitchSemitones must be between/u,
      ],
      [
        { volumeGainDb: 17 },
        /volumeGainDb must be between/u,
      ],
      [
        {
          audioEncoding:
            "PCM" as
              PublishVoiceConfigVersionInput[
                "audioEncoding"
              ],
        },
        /supported internal audio encoding/u,
      ],
      [
        { sampleRateHertz: 0 },
        /positive integer/u,
      ],
      [
        {
          publishedAt:
            "2026-07-28T14:00:00.000Z",
        },
        /cannot precede/u,
      ],
      [
        { publishedAt: "not-a-date" },
        /canonical UTC timestamp/u,
      ],
    ];

    for (const [override, expected] of cases) {
      assert.throws(
        () =>
          publishVoiceConfigVersion({
            ...validInput(),
            ...override,
          }),
        expected,
      );
    }
  },
);

test(
  "SSML policy is closed and allowlisted",
  () => {
    assert.throws(
      () =>
        publishVoiceConfigVersion({
          ...validInput(),
          ssmlPolicy: {
            ...validInput().ssmlPolicy,
            allowExternalSsml: true,
          },
        }),
      /allowExternalSsml must be false/u,
    );

    assert.throws(
      () =>
        publishVoiceConfigVersion({
          ...validInput(),
          ssmlPolicy: {
            ...validInput().ssmlPolicy,
            allowedElements: [
              "speak",
              "mark",
              "break",
              "audio",
            ],
          },
        }),
      /must contain exactly/u,
    );

    assert.throws(
      () =>
        publishVoiceConfigVersion({
          ...validInput(),
          ssmlPolicy: {
            ...validInput().ssmlPolicy,
            allowedAttributes: {
              speak: [],
              mark: ["name"],
              break: ["time", "strength"],
            },
          },
        }),
      /must contain exactly/u,
    );
  },
);

test(
  "pause policy rejects invalid or incoherent durations",
  () => {
    assert.throws(
      () =>
        publishVoiceConfigVersion({
          ...validInput(),
          pausePolicy: {
            ...validInput().pausePolicy,
            shortMs: 0,
          },
        }),
      /positive integer/u,
    );

    assert.throws(
      () =>
        publishVoiceConfigVersion({
          ...validInput(),
          pausePolicy: {
            ...validInput().pausePolicy,
            standardMs: 250,
          },
        }),
      /strictly ordered/u,
    );

    assert.throws(
      () =>
        publishVoiceConfigVersion({
          ...validInput(),
          ssmlPolicy: {
            ...validInput().ssmlPolicy,
            maximumBreakMs: 2_000,
          },
        }),
      /must match/u,
    );
  },
);

test(
  "pronunciation dictionary rejects duplicates and sensitive material",
  () => {
    assert.throws(
      () =>
        publishVoiceConfigVersion({
          ...validInput(),
          pronunciationDictionary: {
            ...validInput().pronunciationDictionary,
            entries: [
              {
                category: "ACRONYM",
                term: "TTS",
                spokenForm: "té té ès",
              },
              {
                category: "ACRONYM",
                term: "tts",
                spokenForm: "duplicate",
              },
            ],
          },
        }),
      /duplicate terms/u,
    );

    assert.throws(
      () =>
        publishVoiceConfigVersion({
          ...validInput(),
          pronunciationDictionary: {
            ...validInput().pronunciationDictionary,
            entries: [
              {
                category: "TECHNICAL_TERM",
                term: "Authorization",
                spokenForm: "Bearer secret-value",
              },
            ],
          },
        }),
      /sensitive material/u,
    );

    assert.throws(
      () =>
        publishVoiceConfigVersion({
          ...validInput(),
          pronunciationDictionary: {
            ...validInput().pronunciationDictionary,
            entries: [
              {
                category: "TECHNICAL_TERM",
                term: "invalid\u0000term",
                spokenForm: "invalid",
              },
            ],
          },
        }),
      /control characters/u,
    );
  },
);

test(
  "canonicalization and SHA-256 are stable across source ordering",
  () => {
    const first =
      publishVoiceConfigVersion(validInput());

    const source = validInput();

    const second =
      publishVoiceConfigVersion({
        ...source,
        ssmlPolicy: {
          ...source.ssmlPolicy,
          allowedElements: [
            "break",
            "speak",
            "mark",
          ],
          allowedAttributes: {
            break: ["time"],
            speak: [],
            mark: ["name"],
          },
        },
        pronunciationDictionary: {
          ...source.pronunciationDictionary,
          entries: [
            ...source.pronunciationDictionary.entries,
          ].reverse(),
        },
        provenance: {
          ...source.provenance,
          evidencePaths: [
            ...source.provenance.evidencePaths,
          ].reverse(),
        },
      });

    assert.equal(
      first.contentHash,
      second.contentHash,
    );

    assert.equal(
      serializePublishedVoiceConfigVersion(first),
      serializePublishedVoiceConfigVersion(second),
    );

    assert.equal(
      canonicalizeVoiceConfigVersionPayload(first),
      canonicalizeVoiceConfigVersionPayload(second),
    );

    assert.equal(
      computeVoiceConfigVersionHash(first),
      first.contentHash,
    );
  },
);

test(
  "different published content produces a different hash",
  () => {
    const first =
      publishVoiceConfigVersion(validInput());

    const second =
      publishVoiceConfigVersion({
        ...validInput(),
        speakingRate: 1.05,
      });

    assert.notEqual(
      first.contentHash,
      second.contentHash,
    );
  },
);

test(
  "canonical JSON round-trip preserves the published authority",
  () => {
    const published =
      publishVoiceConfigVersion(validInput());

    const serialized =
      serializePublishedVoiceConfigVersion(
        published,
      );

    const restored =
      parsePublishedVoiceConfigVersion(serialized);

    assert.deepEqual(restored, published);
    assert.equal(
      restored.contentHash,
      published.contentHash,
    );
    assert.equal(Object.isFrozen(restored), true);
  },
);

test(
  "rehydration rejects a modified payload with a stale hash",
  () => {
    const published =
      publishVoiceConfigVersion(validInput());

    expectCode(
      () =>
        rehydratePublishedVoiceConfigVersion({
          ...published,
          speakingRate: 1.1,
        }),
      "VOICE_CONFIG_HASH_MISMATCH",
    );
  },
);

test(
  "a published version cannot be published again",
  () => {
    const published =
      publishVoiceConfigVersion(validInput());

    expectCode(
      () =>
        publishVoiceConfigVersion(
          published as unknown as
            PublishVoiceConfigVersionInput,
        ),
      "VOICE_CONFIG_ALREADY_PUBLISHED",
    );
  },
);

test(
  "a correction requires a new version identity",
  () => {
    const published =
      publishVoiceConfigVersion(validInput());

    expectCode(
      () =>
        publishVoiceConfigRevision(
          published,
          {
            ...validInput(),
            speakingRate: 1.1,
            publishedAt:
              "2026-07-28T16:00:00.000Z",
          },
        ),
      "VOICE_CONFIG_VERSION_REUSE",
    );

    const revised =
      publishVoiceConfigRevision(
        published,
        {
          ...validInput(),
          version: "voice-config-test-v2",
          speakingRate: 1.1,
          publishedAt:
            "2026-07-28T16:00:00.000Z",
        },
      );

    assert.equal(
      revised.version,
      "voice-config-test-v2",
    );
  },
);

test(
  "the authority creates the existing provider-neutral synthesis configuration",
  () => {
    const synthesisConfig =
      toVoiceSynthesisConfig(
        officialFrenchMvpVoiceConfigV1,
      );

    assert.deepEqual(synthesisConfig, {
      version: "voice-config-fr-mvp-v1",
      profileKey: "french-mvp-v1",
      languageCode: "fr-FR",
      speakingRate: 1,
      pitchSemitones: 0,
      volumeGainDb: 0,
      audioEncoding: "WAV_PCM_S16LE",
      sampleRateHertz: 24_000,
    });

    assert.equal(
      Object.isFrozen(synthesisConfig),
      true,
    );
  },
);

test(
  "invalid publication status and invalid JSON are rejected",
  () => {
    assert.throws(
      () =>
        publishVoiceConfigVersion({
          ...validInput(),
          status: "DRAFT",
        } as PublishVoiceConfigVersionInput),
      /status is assigned by publication/u,
    );

    assert.throws(
      () =>
        parsePublishedVoiceConfigVersion(
          "{not-json}",
        ),
      /valid JSON/u,
    );

    assert.throws(
      () =>
        rehydratePublishedVoiceConfigVersion({
          ...publishVoiceConfigVersion(
            validInput(),
          ),
          status: "DRAFT",
        }),
      /status must be PUBLISHED/u,
    );
  },
);
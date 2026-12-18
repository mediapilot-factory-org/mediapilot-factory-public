import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  AudioMasterError,
  buildAudioMasterSsml,
  createApprovedScriptForAudio,
  officialFrenchMvpVoiceConfigV1,
  publishVoiceConfigVersion,
} from "../../src/index.js";
import type {
  ApprovedScriptForAudio,
  ApprovedScriptUnitForAudio,
  PublishedVoiceConfigVersion,
} from "../../src/index.js";

function createUnits(): readonly ApprovedScriptUnitForAudio[] {
  return Object.freeze([
    Object.freeze({
      id: "11111111-1111-4111-8111-111111111111",
      position: 1,
      unitType: "HOOK",
      text: "Bienvenue dans l'API & l'IA.",
    }),
    Object.freeze({
      id: "22222222-2222-4222-8222-222222222222",
      position: 2,
      unitType: "FACT",
      text: "Le symbole <test> reste du texte.",
    }),
    Object.freeze({
      id: "33333333-3333-4333-8333-333333333333",
      position: 3,
      unitType: "EXPLANATION",
      text: "YouTube utilise une API.",
    }),
    Object.freeze({
      id: "44444444-4444-4444-8444-444444444444",
      position: 4,
      unitType: "OUTRO",
      text: 'Merci "à tous".',
    }),
  ]);
}

function createScriptVersion(
  overrides: Partial<ApprovedScriptForAudio> = {},
): ApprovedScriptForAudio {
  const units = overrides.units ?? createUnits();

  return Object.freeze({
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    workspaceId:
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    language: "fr-FR",
    outputHash: "1".repeat(64),
    scriptText:
      units.map((unit) => unit.text).join("\n\n"),
    estimatedDurationMs: 555_000,
    units,
    ...overrides,
  });
}

function assertInputError(
  operation: () => unknown,
  expectedCode: AudioMasterError["code"],
): void {
  assert.throws(
    operation,
    (error: unknown) =>
      error instanceof AudioMasterError &&
      error.code === expectedCode,
  );
}

test(
  "builds canonical safe SSML and deterministic generation identity",
  () => {
    const prepared = buildAudioMasterSsml({
      scriptVersion: createScriptVersion(),
      voiceConfig:
        officialFrenchMvpVoiceConfigV1,
      maxInputCharacters: 5_000,
    });

    const expectedSsml =
      "<speak>" +
      `<mark name="${prepared.units[0]!.markName}"/>` +
      "Bienvenue dans l&apos;a pé i &amp; l&apos;i a." +
      '<break time="400ms"/>' +
      `<mark name="${prepared.units[1]!.markName}"/>` +
      "Le symbole &lt;test&gt; reste du texte." +
      '<break time="350ms"/>' +
      `<mark name="${prepared.units[2]!.markName}"/>` +
      "YouTube utilise une a pé i." +
      '<break time="450ms"/>' +
      `<mark name="${prepared.units[3]!.markName}"/>` +
      "Merci &quot;à tous&quot;." +
      "</speak>";

    assert.equal(
      prepared.builderVersion,
      "audio-master-ssml-v2",
    );

    assert.equal(
      prepared.inputKind,
      "SSML",
    );

    assert.equal(
      prepared.ssml,
      expectedSsml,
    );

    assert.equal(
      prepared.ssmlHash,
      createHash("sha256")
        .update(expectedSsml, "utf8")
        .digest("hex"),
    );

    assert.equal(
      prepared.inputCharacters,
      [...expectedSsml].length,
    );

    assert.match(
      prepared.generationKey,
      /^amg-v1-[0-9a-f]{64}$/u,
    );

    assert.equal(
      prepared.voiceConfigVersion,
      "voice-config-fr-mvp-v1",
    );

    assert.equal(
      prepared.voiceProfileKey,
      "french-mvp-v1",
    );

    assert.equal(
      prepared.unitCount,
      4,
    );

    assert.equal(
      Object.isFrozen(prepared),
      true,
    );

    assert.equal(
      Object.hasOwn(prepared, "provider"),
      false,
    );

    assert.equal(
      JSON.stringify(prepared).includes(
        "fr-FR-Neural2-F",
      ),
      false,
    );
  },
);

test(
  "produces the same SSML and identity from reordered persisted rows",
  () => {
    const canonical = createScriptVersion();

    const reordered = Object.freeze({
      ...canonical,
      units: Object.freeze([
        ...canonical.units,
      ].reverse()),
    });

    const first = buildAudioMasterSsml({
      scriptVersion: canonical,
      voiceConfig:
        officialFrenchMvpVoiceConfigV1,
      maxInputCharacters: 5_000,
    });

    const second = buildAudioMasterSsml({
      scriptVersion:
        createApprovedScriptForAudio(reordered),
      voiceConfig:
        officialFrenchMvpVoiceConfigV1,
      maxInputCharacters: 5_000,
    });

    assert.equal(
      second.ssml,
      first.ssml,
    );

    assert.equal(
      second.ssmlHash,
      first.ssmlHash,
    );

    assert.equal(
      second.generationKey,
      first.generationKey,
    );
  },
);

test(
  "escapes external SSML instead of executing it",
  () => {
    const base = createUnits();

    const units = Object.freeze([
      Object.freeze({
        ...base[0]!,
        text: "<speak>pirate</speak>",
      }),
      ...base.slice(1),
    ]);

    const prepared = buildAudioMasterSsml({
      scriptVersion:
        createScriptVersion({ units }),
      voiceConfig:
        officialFrenchMvpVoiceConfigV1,
      maxInputCharacters: 5_000,
    });

    assert.equal(
      prepared.ssml.includes(
        "&lt;speak&gt;pirate&lt;/speak&gt;",
      ),
      true,
    );

    assert.equal(
      prepared.ssml.match(/<speak>/gu)?.length,
      1,
    );

    assert.equal(
      prepared.ssml.match(/<\/speak>/gu)?.length,
      1,
    );

    assert.equal(
      prepared.ssml.includes("<mark"),
      true,
    );
  },
);

test(
  "applies pronunciation substitutions once without recursion",
  () => {
    const config = publishVoiceConfigVersion({
      version: "voice-config-nonrecursive-v1",
      profileKey: "french-test-test",
      languageCode: "fr-FR",
      speakingRate: 1,
      pitchSemitones: 0,
      volumeGainDb: 0,
      audioEncoding: "WAV_PCM_S16LE",
      sampleRateHertz: 24_000,
      ssmlPolicy:
        officialFrenchMvpVoiceConfigV1.ssmlPolicy,
      pausePolicy:
        officialFrenchMvpVoiceConfigV1.pausePolicy,
      pronunciationDictionary: {
        version: "pronunciation-nonrecursive-v1",
        entries: [
          {
            category: "ACRONYM",
            term: "API",
            spokenForm: "TTS",
          },
          {
            category: "ACRONYM",
            term: "TTS",
            spokenForm: "récursif",
          },
        ],
      },
      provenance:
        officialFrenchMvpVoiceConfigV1.provenance,
      publishedBy: "human:test",
      publishedAt: "2026-07-29T09:00:00.000Z",
    });
    const base = createUnits();
    const units = Object.freeze([
      Object.freeze({
        ...base[0]!,
        text: "API.",
      }),
      ...base.slice(1),
    ]);

    const prepared = buildAudioMasterSsml({
      scriptVersion: createScriptVersion({ units }),
      voiceConfig: config,
      maxInputCharacters: 5_000,
    });

    assert.equal(
      prepared.ssml.includes('"/>TTS.'),
      true,
    );
    assert.equal(
      prepared.ssml.includes("récursif"),
      false,
    );
  },
);

test(
  "rejects canonical SSML exceeding the input contract",
  () => {
    assertInputError(
      () =>
        buildAudioMasterSsml({
          scriptVersion:
            createScriptVersion(),
          voiceConfig:
            officialFrenchMvpVoiceConfigV1,
          maxInputCharacters: 10,
        }),
      "AUDIO_MASTER_INPUT_TOO_LONG",
    );
  },
);

test(
  "rejects divergence between Script text and ordered units",
  () => {
    assertInputError(
      () =>
        buildAudioMasterSsml({
          scriptVersion:
            createScriptVersion({
              scriptText:
                "Contenu différent.",
            }),
          voiceConfig:
            officialFrenchMvpVoiceConfigV1,
          maxInputCharacters: 5_000,
        }),
      "AUDIO_MASTER_SCRIPT_DIVERGENCE",
    );
  },
);

test(
  "rejects a Script unit sequence without a leading HOOK",
  () => {
    const units = createUnits();

    const invalidUnits = Object.freeze([
      Object.freeze({
        ...units[0]!,
        unitType: "FACT" as const,
      }),
      ...units.slice(1),
    ]);

    assertInputError(
      () =>
        buildAudioMasterSsml({
          scriptVersion:
            createScriptVersion({
              units: invalidUnits,
            }),
          voiceConfig:
            officialFrenchMvpVoiceConfigV1,
          maxInputCharacters: 5_000,
        }),
      "AUDIO_MASTER_INPUT_INVALID",
    );
  },
);

test(
  "rejects a Script language incompatible with the VoiceConfigVersion",
  () => {
    assertInputError(
      () =>
        buildAudioMasterSsml({
          scriptVersion:
            createScriptVersion({
              language: "en-US",
            }),
          voiceConfig:
            officialFrenchMvpVoiceConfigV1,
          maxInputCharacters: 5_000,
        }),
      "AUDIO_MASTER_INPUT_INVALID",
    );
  },
);

test(
  "rejects a forged published VoiceConfigVersion before provider access",
  () => {
    const forgedVoiceConfig = Object.freeze({
      ...officialFrenchMvpVoiceConfigV1,
      contentHash: "0".repeat(64),
    }) as PublishedVoiceConfigVersion;

    assertInputError(
      () =>
        buildAudioMasterSsml({
          scriptVersion:
            createScriptVersion(),
          voiceConfig:
            forgedVoiceConfig,
          maxInputCharacters: 5_000,
        }),
      "AUDIO_MASTER_INPUT_INVALID",
    );
  },
);

test(
  "binds marks, SSML hash, and generation identity to ScriptVersion identity",
  () => {
    const first = buildAudioMasterSsml({
      scriptVersion: createScriptVersion(),
      voiceConfig:
        officialFrenchMvpVoiceConfigV1,
      maxInputCharacters: 5_000,
    });

    const second = buildAudioMasterSsml({
      scriptVersion:
        createScriptVersion({
          id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        }),
      voiceConfig:
        officialFrenchMvpVoiceConfigV1,
      maxInputCharacters: 5_000,
    });

    assert.notEqual(
      second.ssml,
      first.ssml,
    );

    assert.notEqual(
      second.ssmlHash,
      first.ssmlHash,
    );

    assert.notEqual(
      second.generationKey,
      first.generationKey,
    );
  },
);

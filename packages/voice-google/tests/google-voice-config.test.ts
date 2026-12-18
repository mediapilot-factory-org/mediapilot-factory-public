import assert from "node:assert/strict";
import test from "node:test";

import {
  createVoiceSynthesisRequest,
  officialFrenchMvpVoiceConfigV1,
  toVoiceSynthesisConfig,
  VoiceProviderError,
  type VoiceSynthesisRequest,
} from "@mediapilot/application";

import {
  GoogleVoiceProvider,
  officialFrenchBackupVoiceProfileKey,
  officialGoogleBackupVoiceName,
  officialGoogleMvpVoiceName,
  officialGoogleVoiceNameByProfileKey,
  type GoogleVoiceHttpTransport,
} from "../src/index.js";

function createRequest(
  profileKey =
    officialFrenchMvpVoiceConfigV1.profileKey,
): VoiceSynthesisRequest {
  const config = toVoiceSynthesisConfig(
    officialFrenchMvpVoiceConfigV1,
  );

  return createVoiceSynthesisRequest({
    input: {
      kind: "TEXT",
      content: "Bonjour depuis MediaPilot.",
    },
    config: {
      ...config,
      profileKey,
    },
    limits: {
      maxInputCharacters: 5_000,
      maxAudioBytes: 4 * 1024 * 1024,
      timeoutMs: 5_000,
      attemptNumber: 1,
      maxAttempts: 1,
    },
    trace: {
      operationName: "voice.config.verify",
      correlationId: "s6-003-test",
      inputHash: "b".repeat(64),
      scriptVersionId: "script-test-v1",
      voiceConfigVersion: config.version,
    },
  });
}

async function captureProviderError(
  action: () => Promise<unknown>,
): Promise<VoiceProviderError> {
  let captured: unknown;

  try {
    await action();
  }
  catch (error) {
    captured = error;
  }

  assert.ok(
    captured instanceof VoiceProviderError,
    "Expected VoiceProviderError",
  );

  return captured;
}

test(
  "the official Google mapping contains exactly the MVP and backup profiles",
  () => {
    assert.deepEqual(
      Object.keys(
        officialGoogleVoiceNameByProfileKey,
      ).sort(),
      [
        officialFrenchMvpVoiceConfigV1.profileKey,
        officialFrenchBackupVoiceProfileKey,
      ].sort(),
    );

    assert.equal(
      officialGoogleVoiceNameByProfileKey[
        officialFrenchMvpVoiceConfigV1.profileKey
      ],
      "fr-FR-Neural2-F",
    );

    assert.equal(
      officialGoogleVoiceNameByProfileKey[
        officialFrenchBackupVoiceProfileKey
      ],
      "fr-FR-Polyglot-1",
    );

    assert.equal(
      officialGoogleMvpVoiceName,
      "fr-FR-Neural2-F",
    );

    assert.equal(
      officialGoogleBackupVoiceName,
      "fr-FR-Polyglot-1",
    );

    assert.notEqual(
      officialGoogleMvpVoiceName,
      officialGoogleBackupVoiceName,
    );
  },
);

test(
  "the official Google mapping is immutable",
  () => {
    assert.equal(
      Object.isFrozen(
        officialGoogleVoiceNameByProfileKey,
      ),
      true,
    );

    const mutationAccepted = Reflect.set(
      officialGoogleVoiceNameByProfileKey as
        Record<string, string>,
      officialFrenchMvpVoiceConfigV1.profileKey,
      "fr-FR-Neural2-G",
    );

    assert.equal(mutationAccepted, false);

    assert.equal(
      officialGoogleVoiceNameByProfileKey[
        officialFrenchMvpVoiceConfigV1.profileKey
      ],
      "fr-FR-Neural2-F",
    );
  },
);

test(
  "the MVP profile resolves to the selected Google voice",
  async () => {
    let callCount = 0;
    let capturedVoiceName: string | undefined;

    const transport: GoogleVoiceHttpTransport =
      async (_input, init) => {
        callCount += 1;

        const payload = JSON.parse(
          init?.body as string,
        ) as Readonly<{
          readonly voice: Readonly<{
            readonly name: string;
          }>;
        }>;

        capturedVoiceName = payload.voice.name;

        return new Response(
          JSON.stringify({
            error: {
              message: "Expected test rejection",
            },
          }),
          {
            status: 400,
            headers: {
              "content-type": "application/json",
            },
          },
        );
      };

    const provider = new GoogleVoiceProvider({
      accessToken: "test-access-token",
      voiceNameByProfileKey:
        officialGoogleVoiceNameByProfileKey,
      transport,
    });

    const error = await captureProviderError(
      () => provider.synthesize(createRequest()),
    );

    assert.equal(callCount, 1);
    assert.equal(
      capturedVoiceName,
      "fr-FR-Neural2-F",
    );
    assert.equal(
      error.code,
      "GOOGLE_TTS_REQUEST_REJECTED",
    );
  },
);

test(
  "the backup profile resolves independently",
  async () => {
    let callCount = 0;
    let capturedVoiceName: string | undefined;

    const transport: GoogleVoiceHttpTransport =
      async (_input, init) => {
        callCount += 1;

        const payload = JSON.parse(
          init?.body as string,
        ) as Readonly<{
          readonly voice: Readonly<{
            readonly name: string;
          }>;
        }>;

        capturedVoiceName = payload.voice.name;

        return new Response(
          JSON.stringify({
            error: {
              message: "Expected test rejection",
            },
          }),
          {
            status: 400,
            headers: {
              "content-type": "application/json",
            },
          },
        );
      };

    const provider = new GoogleVoiceProvider({
      accessToken: "test-access-token",
      voiceNameByProfileKey:
        officialGoogleVoiceNameByProfileKey,
      transport,
    });

    const error = await captureProviderError(
      () =>
        provider.synthesize(
          createRequest(
            officialFrenchBackupVoiceProfileKey,
          ),
        ),
    );

    assert.equal(callCount, 1);
    assert.equal(
      capturedVoiceName,
      "fr-FR-Polyglot-1",
    );
    assert.equal(
      error.code,
      "GOOGLE_TTS_REQUEST_REJECTED",
    );
  },
);

test(
  "an unknown profile is rejected without fallback or transport",
  async () => {
    let callCount = 0;

    const provider = new GoogleVoiceProvider({
      accessToken: "test-access-token",
      voiceNameByProfileKey:
        officialGoogleVoiceNameByProfileKey,
      transport: async () => {
        callCount += 1;

        return new Response("unexpected", {
          status: 500,
        });
      },
    });

    const error = await captureProviderError(
      () =>
        provider.synthesize(
          createRequest("french-unknown-v1"),
        ),
    );

    assert.equal(callCount, 0);
    assert.equal(
      error.classification,
      "VALIDATION",
    );
    assert.equal(
      error.code,
      "GOOGLE_TTS_PROFILE_UNKNOWN",
    );
  },
);
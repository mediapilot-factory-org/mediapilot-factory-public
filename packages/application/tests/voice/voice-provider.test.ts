import assert from "node:assert/strict";
import test from "node:test";

import {
  VoiceProviderError,
  voiceProviderErrorClassifications,
  type VoiceProviderFailure,
  type VoiceProviderFailureDetailValue,
} from "../../src/voice/voice-provider-error.js";

import {
  createVoiceSynthesisRequest,
  createVoiceSynthesisResult,
  type CreateVoiceSynthesisRequestInput,
  type VoiceInputKind,
  type VoiceProvider,
  type VoiceSynthesisRequest,
} from "../../src/voice/voice-provider.js";

function validRequestInput():
CreateVoiceSynthesisRequestInput {
  return {
    input: {
      kind: "TEXT",
      content: "Bonjour depuis MediaPilot.",
    },
    config: {
      version: "voice-config-v1",
      profileKey: "narrator-fr-main",
      languageCode: "fr-FR",
      speakingRate: 1,
      pitchSemitones: 0,
      volumeGainDb: 0,
      audioEncoding: "WAV_PCM_S16LE",
      sampleRateHertz: 24_000,
    },
    limits: {
      maxInputCharacters: 5_000,
      maxAudioBytes: 10_000,
      timeoutMs: 30_000,
      attemptNumber: 1,
      maxAttempts: 2,
    },
    trace: {
      operationName: "media.generate_voice",
      correlationId: "correlation-1",
      inputHash: "input-hash-1",
      scriptVersionId: "script-version-1",
      voiceConfigVersion: "voice-config-v1",
    },
  };
}

function fakeResult(
  request: VoiceSynthesisRequest,
  provider = "fake-local",
) {
  return createVoiceSynthesisResult({
    request,
    audio: {
      bytes: new Uint8Array([1, 2, 3, 4]),
      encoding: request.config.audioEncoding,
      sampleRateHertz:
        request.config.sampleRateHertz,
      durationMs: 1_000,
    },
    timepoints: [
      {
        markName: "unit-1",
        timeMs: 0,
      },
      {
        markName: "unit-2",
        timeMs: 500,
      },
    ],
    usage: {
      inputCharacters: request.inputCharacters,
      billableCharacters:
        request.inputCharacters,
    },
    metadata: {
      provider,
      providerRequestId: "request-1",
    },
  });
}

class FakeVoiceProvider implements VoiceProvider {
  public async synthesize(
    request: VoiceSynthesisRequest,
  ) {
    return fakeResult(request);
  }
}

class AlternativeVoiceProvider
implements VoiceProvider {
  public async synthesize(
    request: VoiceSynthesisRequest,
  ) {
    return fakeResult(request, "alternative-local");
  }
}

test(
  "a fake provider satisfies the provider-neutral port",
  async () => {
    const request = createVoiceSynthesisRequest(
      validRequestInput(),
    );

    const provider: VoiceProvider =
      new FakeVoiceProvider();

    const result = await provider.synthesize(request);

    assert.equal(result.metadata.provider, "fake-local");
    assert.equal(
      result.audio.encoding,
      "WAV_PCM_S16LE",
    );
    assert.equal(result.audio.durationMs, 1_000);
    assert.equal(result.timepoints.length, 2);
    assert.equal(
      result.usage.inputCharacters,
      request.inputCharacters,
    );
  },
);

test(
  "a second implementation satisfies the same port",
  async () => {
    const provider: VoiceProvider =
      new AlternativeVoiceProvider();

    const result = await provider.synthesize(
      createVoiceSynthesisRequest(
        validRequestInput(),
      ),
    );

    assert.equal(
      result.metadata.provider,
      "alternative-local",
    );
  },
);

test(
  "the request counts Unicode code points before the provider call",
  () => {
    const base = validRequestInput();

    const request = createVoiceSynthesisRequest({
      ...base,
      input: {
        kind: "TEXT",
        content: "A😀é",
      },
    });

    assert.equal(request.inputCharacters, 3);
  },
);

test(
  "request factories normalize and freeze contracts",
  () => {
    const base = validRequestInput();

    const inputWithExtraProperties = {
      ...base.input,
      googlePayload: {
        voice: "forbidden",
      },
    };

    const configWithExtraProperties = {
      ...base.config,
      googleVoiceName: "forbidden",
    };

    const traceWithExtraProperties = {
      ...base.trace,
      authorization: "not-forwarded",
    };

    const request = createVoiceSynthesisRequest({
      ...base,
      input: inputWithExtraProperties,
      config: configWithExtraProperties,
      trace: traceWithExtraProperties,
    });

    assert.equal(
      "googlePayload" in request.input,
      false,
    );

    assert.equal(
      "googleVoiceName" in request.config,
      false,
    );

    assert.equal(
      "authorization" in request.trace,
      false,
    );

    assert.equal(Object.isFrozen(request), true);
    assert.equal(Object.isFrozen(request.input), true);
    assert.equal(Object.isFrozen(request.config), true);
    assert.equal(Object.isFrozen(request.limits), true);
    assert.equal(Object.isFrozen(request.trace), true);
  },
);

test(
  "result factories clone audio and normalize fields",
  () => {
    const sourceBytes = new Uint8Array([1, 2, 3]);
    const request = createVoiceSynthesisRequest(
      validRequestInput(),
    );

    const timepointsWithExtraProperties = [
      {
        markName: "unit-1",
        timeMs: 0,
        providerTimeSeconds: 0,
      },
    ];

    const usageWithExtraProperties = {
      inputCharacters: request.inputCharacters,
      billableCharacters: request.inputCharacters,
      totalTokens: 100,
    };

    const metadataWithExtraProperties = {
      provider: "fake-local",
      headers: {
        authorization: "not-forwarded",
      },
    };

    const result = createVoiceSynthesisResult({
      request,
      audio: {
        bytes: sourceBytes,
        encoding: request.config.audioEncoding,
        sampleRateHertz:
          request.config.sampleRateHertz,
        durationMs: 1_000,
      },
      timepoints: timepointsWithExtraProperties,
      usage: usageWithExtraProperties,
      metadata: metadataWithExtraProperties,
    });

    sourceBytes[0] = 99;

    assert.equal(result.audio.bytes[0], 1);
    assert.equal(
      "providerTimeSeconds" in result.timepoints[0]!,
      false,
    );
    assert.equal("totalTokens" in result.usage, false);
    assert.equal("headers" in result.metadata, false);
    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.audio), true);
    assert.equal(Object.isFrozen(result.timepoints), true);
    assert.equal(
      Object.isFrozen(result.timepoints[0]),
      true,
    );
    assert.equal(Object.isFrozen(result.usage), true);
    assert.equal(Object.isFrozen(result.metadata), true);
  },
);

test(
  "optional providerRequestId is omitted",
  () => {
    const request = createVoiceSynthesisRequest(
      validRequestInput(),
    );

    const result = createVoiceSynthesisResult({
      request,
      audio: {
        bytes: new Uint8Array([1]),
        encoding: request.config.audioEncoding,
        sampleRateHertz:
          request.config.sampleRateHertz,
        durationMs: 100,
      },
      usage: {
        inputCharacters: request.inputCharacters,
        billableCharacters:
          request.inputCharacters,
      },
      metadata: {
        provider: "fake-local",
      },
    });

    assert.equal(
      "providerRequestId" in result.metadata,
      false,
    );
    assert.deepEqual(result.timepoints, []);
  },
);

test(
  "request validation rejects invalid input",
  () => {
    assert.throws(
      () =>
        createVoiceSynthesisRequest({
          ...validRequestInput(),
          input: {
            kind: "TEXT",
            content: " ",
          },
        }),
      /input\.content must not be blank/,
    );

    assert.throws(
      () =>
        createVoiceSynthesisRequest({
          ...validRequestInput(),
          input: {
            kind: "AUDIO" as VoiceInputKind,
            content: "Bonjour",
          },
        }),
      /supported voice input kind/,
    );

    assert.throws(
      () =>
        createVoiceSynthesisRequest({
          ...validRequestInput(),
          input: {
            kind: "TEXT",
            content: "Texte trop long",
          },
          limits: {
            ...validRequestInput().limits,
            maxInputCharacters: 5,
          },
        }),
      /must not exceed limits\.maxInputCharacters/,
    );
  },
);

test(
  "request validation rejects invalid configuration",
  () => {
    const cases = [
      {
        config: {
          ...validRequestInput().config,
          languageCode: "fr_fr",
        },
        expected: /normalized language code/,
      },
      {
        config: {
          ...validRequestInput().config,
          speakingRate: 0,
        },
        expected: /speakingRate must be between/,
      },
      {
        config: {
          ...validRequestInput().config,
          pitchSemitones: 21,
        },
        expected: /pitchSemitones must be between/,
      },
      {
        config: {
          ...validRequestInput().config,
          volumeGainDb: 17,
        },
        expected: /volumeGainDb must be between/,
      },
      {
        config: {
          ...validRequestInput().config,
          audioEncoding:
            "PCM_S16LE" as unknown as
              CreateVoiceSynthesisRequestInput[
                "config"
              ]["audioEncoding"],
        },
        expected: /supported internal audio encoding/,
      },
      {
        config: {
          ...validRequestInput().config,
          sampleRateHertz: 1_000,
        },
        expected: /between 8000 and 192000/,
      },
    ];

    for (const currentCase of cases) {
      assert.throws(
        () =>
          createVoiceSynthesisRequest({
            ...validRequestInput(),
            config:
              currentCase.config as
                CreateVoiceSynthesisRequestInput["config"],
          }),
        currentCase.expected,
      );
    }
  },
);

test(
  "request validation rejects invalid limits",
  () => {
    for (const field of [
      "maxInputCharacters",
      "maxAudioBytes",
      "timeoutMs",
      "attemptNumber",
      "maxAttempts",
    ] as const) {
      assert.throws(
        () =>
          createVoiceSynthesisRequest({
            ...validRequestInput(),
            limits: {
              ...validRequestInput().limits,
              [field]: 0,
            },
          }),
        new RegExp(
          `limits\\.${field} must be a positive integer`,
        ),
      );
    }

    assert.throws(
      () =>
        createVoiceSynthesisRequest({
          ...validRequestInput(),
          limits: {
            ...validRequestInput().limits,
            attemptNumber: 3,
            maxAttempts: 2,
          },
        }),
      /attemptNumber must not exceed limits\.maxAttempts/,
    );
  },
);

test(
  "request validation rejects invalid trace",
  () => {
    for (const field of [
      "operationName",
      "correlationId",
      "inputHash",
      "scriptVersionId",
      "voiceConfigVersion",
    ] as const) {
      assert.throws(
        () =>
          createVoiceSynthesisRequest({
            ...validRequestInput(),
            trace: {
              ...validRequestInput().trace,
              [field]: " ",
            },
          }),
        new RegExp(
          `trace\\.${field} must not be blank`,
        ),
      );
    }

    assert.throws(
      () =>
        createVoiceSynthesisRequest({
          ...validRequestInput(),
          trace: {
            ...validRequestInput().trace,
            voiceConfigVersion: "other-version",
          },
        }),
      /must match config\.version/,
    );
  },
);

test(
  "result validation rejects invalid audio",
  () => {
    const base = validRequestInput();
    const request = createVoiceSynthesisRequest({
      ...base,
      limits: {
        ...base.limits,
        maxAudioBytes: 2,
      },
    });

    const usage = {
      inputCharacters: request.inputCharacters,
      billableCharacters: request.inputCharacters,
    };

    const metadata = {
      provider: "fake",
    };

    assert.throws(
      () =>
        createVoiceSynthesisResult({
          request,
          audio: {
            bytes: new Uint8Array(),
            encoding: request.config.audioEncoding,
            sampleRateHertz:
              request.config.sampleRateHertz,
            durationMs: 100,
          },
          usage,
          metadata,
        }),
      /audio\.bytes must not be empty/,
    );

    assert.throws(
      () =>
        createVoiceSynthesisResult({
          request,
          audio: {
            bytes: new Uint8Array([1, 2, 3]),
            encoding: request.config.audioEncoding,
            sampleRateHertz:
              request.config.sampleRateHertz,
            durationMs: 100,
          },
          usage,
          metadata,
        }),
      /must not exceed maxAudioBytes/,
    );

    assert.throws(
      () =>
        createVoiceSynthesisResult({
          request,
          audio: {
            bytes: new Uint8Array([1]),
            encoding: request.config.audioEncoding,
            sampleRateHertz:
              request.config.sampleRateHertz,
            durationMs: 0,
          },
          usage,
          metadata,
        }),
      /audio\.durationMs must be a positive integer/,
    );

    assert.throws(
      () =>
        createVoiceSynthesisResult({
          request,
          audio: {
            bytes: new Uint8Array([1]),
            encoding: "MP3",
            sampleRateHertz:
              request.config.sampleRateHertz,
            durationMs: 100,
          },
          usage,
          metadata,
        }),
      /audio\.encoding must match request\.config\.audioEncoding/,
    );

    assert.throws(
      () =>
        createVoiceSynthesisResult({
          request,
          audio: {
            bytes: new Uint8Array([1]),
            encoding: request.config.audioEncoding,
            sampleRateHertz: 16_000,
            durationMs: 100,
          },
          usage,
          metadata,
        }),
      /audio\.sampleRateHertz must match request\.config\.sampleRateHertz/,
    );
  },
);

test(
  "timepoints must be ordered, unique and bounded",
  () => {
    const request = createVoiceSynthesisRequest(
      validRequestInput(),
    );

    const base = {
      request,
      audio: {
        bytes: new Uint8Array([1]),
        encoding: request.config.audioEncoding,
        sampleRateHertz:
          request.config.sampleRateHertz,
        durationMs: 1_000,
      },
      usage: {
        inputCharacters: request.inputCharacters,
        billableCharacters:
          request.inputCharacters,
      },
      metadata: {
        provider: "fake",
      },
    };

    assert.throws(
      () =>
        createVoiceSynthesisResult({
          ...base,
          timepoints: [
            { markName: "second", timeMs: 500 },
            { markName: "first", timeMs: 100 },
          ],
        }),
      /must be ordered/,
    );

    assert.throws(
      () =>
        createVoiceSynthesisResult({
          ...base,
          timepoints: [
            { markName: "same", timeMs: 100 },
            { markName: "same", timeMs: 200 },
          ],
        }),
      /markName values must be unique/,
    );

    assert.throws(
      () =>
        createVoiceSynthesisResult({
          ...base,
          timepoints: [
            { markName: "late", timeMs: 1_001 },
          ],
        }),
      /must not exceed audio\.durationMs/,
    );
  },
);

test(
  "result validation rejects invalid usage and metadata",
  () => {
    const request = createVoiceSynthesisRequest(
      validRequestInput(),
    );

    const base = {
      request,
      audio: {
        bytes: new Uint8Array([1]),
        encoding: request.config.audioEncoding,
        sampleRateHertz:
          request.config.sampleRateHertz,
        durationMs: 100,
      },
      usage: {
        inputCharacters: request.inputCharacters,
        billableCharacters:
          request.inputCharacters,
      },
      metadata: {
        provider: "fake",
      },
    };

    assert.throws(
      () =>
        createVoiceSynthesisResult({
          ...base,
          usage: {
            ...base.usage,
            billableCharacters: -1,
          },
        }),
      /billableCharacters must be a non-negative integer/,
    );

    assert.throws(
      () =>
        createVoiceSynthesisResult({
          ...base,
          usage: {
            ...base.usage,
            inputCharacters:
              request.inputCharacters + 1,
          },
        }),
      /usage\.inputCharacters must match request\.inputCharacters/,
    );

    assert.throws(
      () =>
        createVoiceSynthesisResult({
          ...base,
          metadata: {
            provider: " ",
          },
        }),
      /metadata\.provider must not be blank/,
    );

    assert.throws(
      () =>
        createVoiceSynthesisResult({
          ...base,
          metadata: {
            provider: "fake",
            providerRequestId: "",
          },
        }),
      /providerRequestId must not be blank/,
    );
  },
);

test(
  "the official Voice error classifications are stable",
  () => {
    assert.deepEqual(
      voiceProviderErrorClassifications,
      [
        "TRANSIENT",
        "RATE_LIMIT",
        "AUTH",
        "VALIDATION",
        "PERMANENT",
        "UNKNOWN_RESULT",
      ],
    );
  },
);

for (
  const classification of
  voiceProviderErrorClassifications
) {
  test(
    `${classification} propagates through the provider boundary`,
    async () => {
      const provider: VoiceProvider = {
        async synthesize() {
          throw new VoiceProviderError({
            classification,
            code: `VOICE_${classification}`,
            message: `${classification} failure`,
          });
        },
      };

      await assert.rejects(
        provider.synthesize(
          createVoiceSynthesisRequest(
            validRequestInput(),
          ),
        ),
        (error: unknown) => {
          assert.ok(
            error instanceof VoiceProviderError,
          );
          assert.equal(
            error.classification,
            classification,
          );
          assert.equal(
            error.name,
            "VoiceProviderError",
          );
          return true;
        },
      );
    },
  );
}

test(
  "UNKNOWN_RESULT remains distinct from retryable errors",
  () => {
    const error = new VoiceProviderError({
      classification: "UNKNOWN_RESULT",
      code: "VOICE_PROVIDER_OUTCOME_UNKNOWN",
      message:
        "The provider outcome must be reconciled.",
      details: {
        reconciliationRequired: true,
      },
    });

    assert.equal(
      error.classification,
      "UNKNOWN_RESULT",
    );
    assert.equal(error.retryAfterMs, undefined);
    assert.deepEqual(error.details, {
      reconciliationRequired: true,
    });
  },
);

test(
  "provider errors reject raw external objects",
  () => {
    const details: Record<
      string,
      VoiceProviderFailureDetailValue
    > = {};

    Object.defineProperty(
      details,
      "rawProviderError",
      {
        value: new Error(
          "must not cross the boundary",
        ),
        enumerable: true,
      },
    );

    assert.throws(
      () =>
        new VoiceProviderError({
          classification: "TRANSIENT",
          code: "VOICE_PROVIDER_FAILURE",
          message: "Normalized provider failure.",
          details,
        }),
      /plain JSON-compatible values/,
    );
  },
);

test(
  "provider errors validate retry delay and fields",
  () => {
    const error = new VoiceProviderError({
      classification: "RATE_LIMIT",
      code: "VOICE_RATE_LIMITED",
      message: "Rate limited.",
      retryAfterMs: 2_500,
    });

    assert.ok(error instanceof Error);
    assert.equal(error.retryAfterMs, 2_500);

    for (const retryAfterMs of [
      -1,
      1.5,
      Number.NaN,
    ]) {
      assert.throws(
        () =>
          new VoiceProviderError({
            classification: "RATE_LIMIT",
            code: "VOICE_RATE_LIMITED",
            message: "Rate limited.",
            retryAfterMs,
          }),
        /retryAfterMs must be a non-negative integer/,
      );
    }

    assert.throws(
      () =>
        new VoiceProviderError({
          classification: "PERMANENT",
          code: " ",
          message: "Failure.",
        }),
      /failure\.code must not be blank/,
    );
  },
);

test(
  "runtime validation rejects unsupported classification",
  () => {
    const failure: VoiceProviderFailure = {
      classification: "PERMANENT",
      code: "VOICE_OTHER",
      message: "Unsupported classification.",
    };

    Object.defineProperty(
      failure,
      "classification",
      {
        value: "OTHER",
        enumerable: true,
      },
    );

    assert.throws(
      () => new VoiceProviderError(failure),
      /supported Voice provider error classification/,
    );
  },
);
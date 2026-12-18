import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { registerHooks } from "node:module";
import test from "node:test";

import {
  AudioMasterError,
  createVoiceSynthesisRequest,
  VoiceProviderError,
  type VoiceAudioEncoding,
  type VoiceSynthesisRequest,
} from "@mediapilot/application";

import {
  GoogleVoiceProvider,
  googleTextToSpeechEndpoint,
  googleVoiceProviderName,
  type GoogleVoiceHttpTransport,
} from "../src/index.js";

function createLinear16Wav(
  sampleRateHertz = 24_000,
  durationMs = 100,
): Uint8Array {
  const channelCount = 1;
  const bitsPerSample = 16;
  const blockAlign = channelCount * (bitsPerSample / 8);
  const byteRate = sampleRateHertz * blockAlign;
  const dataBytes = Math.max(
    blockAlign,
    Math.round((byteRate * durationMs) / 1_000),
  );
  const buffer = Buffer.alloc(44 + dataBytes);

  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(buffer.byteLength - 8, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channelCount, 22);
  buffer.writeUInt32LE(sampleRateHertz, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataBytes, 40);

  return new Uint8Array(buffer);
}

function createRequest(
  options: Readonly<{
    kind?: "TEXT" | "SSML";
    content?: string;
    profileKey?: string;
    audioEncoding?: VoiceAudioEncoding;
    sampleRateHertz?: number;
    timeoutMs?: number;
    maxAudioBytes?: number;
  }> = {},
): VoiceSynthesisRequest {
  const kind = options.kind ?? "SSML";
  const content = options.content ?? (
    kind === "SSML"
      ? '<speak>Bonjour.<mark name="unit-1"/>Essai.</speak>'
      : "Bonjour. Essai."
  );

  return createVoiceSynthesisRequest({
    input: { kind, content },
    config: {
      version: "s6-002-comparison-v1",
      profileKey:
        options.profileKey ?? "s6-002-standard-f",
      languageCode: "fr-FR",
      speakingRate: 1,
      pitchSemitones: 0,
      volumeGainDb: 0,
      audioEncoding:
        options.audioEncoding ?? "WAV_PCM_S16LE",
      sampleRateHertz:
        options.sampleRateHertz ?? 24_000,
    },
    limits: {
      maxInputCharacters: 5_000,
      maxAudioBytes:
        options.maxAudioBytes ?? 4 * 1024 * 1024,
      timeoutMs: options.timeoutMs ?? 5_000,
      attemptNumber: 1,
      maxAttempts: 1,
    },
    trace: {
      operationName: "voice.compare",
      correlationId: "s6-002-test",
      inputHash: "a".repeat(64),
      scriptVersionId: "s6-002-corpus-v1",
      voiceConfigVersion: "s6-002-comparison-v1",
    },
  });
}

function jsonResponse(
  value: unknown,
  status = 200,
  headers: Readonly<Record<string, string>> = {},
): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json",
      ...headers,
    },
  });
}

function successEnvelope(
  options: Readonly<{
    wav?: Uint8Array;
    timepoints?: unknown;
    audioConfig?: unknown;
  }> = {},
): Readonly<Record<string, unknown>> {
  const wav = options.wav ?? createLinear16Wav();

  return {
    audioContent: Buffer.from(wav).toString("base64"),
    ...(options.timepoints === undefined
      ? {
          timepoints: [
            { markName: "unit-1", timeSeconds: 0.05 },
          ],
        }
      : { timepoints: options.timepoints }),
    ...(options.audioConfig === undefined
      ? {
          audioConfig: {
            audioEncoding: "LINEAR16",
            sampleRateHertz: 24_000,
          },
        }
      : { audioConfig: options.audioConfig }),
  };
}

function createProvider(
  transport: GoogleVoiceHttpTransport,
  maximumResponseBytes?: number,
): GoogleVoiceProvider {
  return new GoogleVoiceProvider({
    accessToken: "test-access-token",
    quotaProjectId: "test-quota-project",
    voiceNameByProfileKey: {
      "s6-002-standard-f": "fr-FR-Standard-F",
      "s6-002-wavenet-f": "fr-FR-Wavenet-F",
      "s6-002-neural2-f": "fr-FR-Neural2-F",
    },
    ...(maximumResponseBytes === undefined
      ? {}
      : { maximumResponseBytes }),
    transport,
  });
}

async function loadCrossModuleAudioMasterFixture(): Promise<
  Readonly<{
    Provider: typeof GoogleVoiceProvider;
    ForeignAudioMasterError: typeof AudioMasterError;
    setFailure: (failure: unknown) => void;
  }>
> {
  const applicationModuleUrl = import.meta.resolve(
    "@mediapilot/application",
  );
  const foreignErrorModuleUrl = new URL(
    "./audio-master/audio-master-errors.js?google-voice-cross-module",
    applicationModuleUrl,
  ).href;
  const boundaryModuleSource = [
    `export * from ${JSON.stringify(applicationModuleUrl)};`,
    `import { AudioMasterError as ForeignAudioMasterError } from ${JSON.stringify(foreignErrorModuleUrl)};`,
    "export { ForeignAudioMasterError };",
    "let failure;",
    "export function setFailure(value) { failure = value; }",
    "export function inspectPcmS16leWav() { throw failure; }",
  ].join("\n");
  const boundaryModuleUrl =
    `data:text/javascript,${encodeURIComponent(boundaryModuleSource)}`;
  const providerModuleUrl = new URL(
    "../src/google-voice-provider.ts?cross-module-audio-master",
    import.meta.url,
  ).href;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        specifier === "@mediapilot/application" &&
        context.parentURL === providerModuleUrl
      ) {
        return {
          shortCircuit: true,
          url: boundaryModuleUrl,
        };
      }

      return nextResolve(specifier, context);
    },
  });

  try {
    const providerModule = await import(providerModuleUrl) as {
      readonly GoogleVoiceProvider:
        typeof GoogleVoiceProvider;
    };
    const boundaryModule = await import(boundaryModuleUrl) as {
      readonly ForeignAudioMasterError:
        typeof AudioMasterError;
      readonly setFailure: (failure: unknown) => void;
    };

    return Object.freeze({
      Provider: providerModule.GoogleVoiceProvider,
      ForeignAudioMasterError:
        boundaryModule.ForeignAudioMasterError,
      setFailure: boundaryModule.setFailure,
    });
  }
  finally {
    hooks.deregister();
  }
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
  "translates a provider-neutral SSML request and normalizes LINEAR16 audio",
  async () => {
    let capturedInput:
      | string
      | URL
      | Request
      | undefined;
    let capturedInit: RequestInit | undefined;
    let callCount = 0;

    const provider = createProvider(
      async (input, init) => {
        callCount += 1;
        capturedInput = input;
        capturedInit = init;
        return jsonResponse(successEnvelope());
      },
    );

    const request = createRequest();
    const result = await provider.synthesize(request);

    assert.equal(callCount, 1);
    assert.equal(capturedInput, googleTextToSpeechEndpoint);
    assert.equal(capturedInit?.method, "POST");

    const headers = new Headers(capturedInit?.headers);
    assert.equal(
      headers.get("authorization"),
      "Bearer test-access-token",
    );
    assert.equal(
      headers.get("x-goog-user-project"),
      "test-quota-project",
    );

    const payload = JSON.parse(
      capturedInit?.body as string,
    ) as Readonly<Record<string, unknown>>;

    assert.deepEqual(payload, {
      input: { ssml: request.input.content },
      voice: {
        languageCode: "fr-FR",
        name: "fr-FR-Standard-F",
      },
      audioConfig: {
        audioEncoding: "LINEAR16",
        speakingRate: 1,
        pitch: 0,
        volumeGainDb: 0,
        sampleRateHertz: 24_000,
      },
      enableTimePointing: ["SSML_MARK"],
    });
    assert.equal(
      JSON.stringify(payload).includes("test-access-token"),
      false,
    );

    assert.equal(result.audio.encoding, "WAV_PCM_S16LE");
    assert.equal(result.audio.sampleRateHertz, 24_000);
    assert.equal(result.audio.durationMs, 100);
    assert.deepEqual(result.timepoints, [
      { markName: "unit-1", timeMs: 50 },
    ]);
    assert.deepEqual(result.usage, {
      inputCharacters: request.inputCharacters,
      billableCharacters: request.inputCharacters,
    });
    assert.deepEqual(result.metadata, {
      provider: "GOOGLE",
    });
  },
);

test(
  "accepts production-scale canonical base64 audio without overflowing the JavaScript stack",
  async () => {
    const wav = createLinear16Wav(24_000, 180_000);
    const provider = createProvider(
      async () => jsonResponse(
        successEnvelope({ wav, timepoints: [] }),
      ),
      16 * 1024 * 1024,
    );

    const result = await provider.synthesize(
      createRequest({ maxAudioBytes: 12 * 1024 * 1024 }),
    );

    assert.equal(result.audio.bytes.byteLength, wav.byteLength);
    assert.equal(result.audio.durationMs, 180_000);
    assert.deepEqual(result.timepoints, []);
  },
);

test(
  "uses text input and omits SSML timepointing",
  async () => {
    let capturedPayload:
      | Readonly<Record<string, unknown>>
      | undefined;

    const provider = createProvider(
      async (_input, init) => {
        capturedPayload = JSON.parse(
          init?.body as string,
        ) as Readonly<Record<string, unknown>>;

        return jsonResponse(
          successEnvelope({ timepoints: [] }),
        );
      },
    );

    await provider.synthesize(
      createRequest({ kind: "TEXT" }),
    );

    assert.deepEqual(capturedPayload?.["input"], {
      text: "Bonjour. Essai.",
    });
    assert.equal(
      "enableTimePointing" in (capturedPayload ?? {}),
      false,
    );
  },
);

test("relays a bounded partial Google mark fixture without claiming completeness", async () => {
  const provider = createProvider(async () =>
    jsonResponse(
      successEnvelope({
        timepoints: [
          { markName: "unit-1", timeSeconds: 0.02 },
        ],
      }),
    ),
  );

  const result = await provider.synthesize(
    createRequest({
      content:
        '<speak><mark name="unit-1"/>Bonjour.<mark name="unit-2"/>Essai.</speak>',
    }),
  );

  assert.deepEqual(result.timepoints, [
    { markName: "unit-1", timeMs: 20 },
  ]);
});

test(
  "rejects unsafe configuration at construction",
  () => {
    assert.throws(
      () =>
        new GoogleVoiceProvider({
          accessToken: " token ",
          voiceNameByProfileKey: {
            test: "fr-FR-Standard-F",
          },
        }),
      /accessToken must not contain leading or trailing whitespace/u,
    );

    assert.throws(
      () =>
        new GoogleVoiceProvider({
          accessToken: "token",
          voiceNameByProfileKey: {},
        }),
      /voiceNameByProfileKey must not be empty/u,
    );

    assert.throws(
      () =>
        new GoogleVoiceProvider({
          accessToken: "token",
          voiceNameByProfileKey: {
            test: "fr-FR-Standard-F",
          },
          endpoint:
            "http://texttospeech.googleapis.com/v1beta1/text:synthesize",
        }),
      /endpoint must use HTTPS/u,
    );

    assert.throws(
      () =>
        new GoogleVoiceProvider({
          accessToken: "token",
          voiceNameByProfileKey: {
            test: "fr-FR-Standard-F",
          },
          endpoint:
            "https://example.com/v1beta1/text:synthesize",
        }),
      /endpoint host is not allowlisted/u,
    );
  },
);

test(
  "rejects local validation failures before transport",
  async (context) => {
    const cases = [
      {
        request: createRequest({ profileKey: "unknown" }),
        code: "GOOGLE_TTS_PROFILE_UNKNOWN",
      },
      {
        request: createRequest({
          content: "é".repeat(2_501),
        }),
        code: "GOOGLE_TTS_INPUT_TOO_LARGE",
      },
      {
        request: createRequest({
          audioEncoding: "MP3",
        }),
        code: "GOOGLE_TTS_AUDIO_ENCODING_UNSUPPORTED",
      },
      {
        request: createRequest({
          sampleRateHertz: 96_000,
        }),
        code: "GOOGLE_TTS_CONFIG_UNSUPPORTED",
      },
    ] as const;

    for (const scenario of cases) {
      await context.test(scenario.code, async () => {
        let callCount = 0;
        const provider = createProvider(async () => {
          callCount += 1;
          return jsonResponse(successEnvelope());
        });

        const error = await captureProviderError(
          () => provider.synthesize(scenario.request),
        );

        assert.equal(callCount, 0);
        assert.equal(error.classification, "VALIDATION");
        assert.equal(error.code, scenario.code);
      });
    }
  },
);

const httpCases = [
  { status: 401, classification: "AUTH", code: "GOOGLE_TTS_AUTH_FAILED" },
  { status: 403, classification: "AUTH", code: "GOOGLE_TTS_AUTH_FAILED" },
  { status: 400, classification: "VALIDATION", code: "GOOGLE_TTS_REQUEST_REJECTED" },
  { status: 422, classification: "VALIDATION", code: "GOOGLE_TTS_REQUEST_REJECTED" },
  { status: 429, classification: "RATE_LIMIT", code: "GOOGLE_TTS_RATE_LIMITED" },
  { status: 503, classification: "TRANSIENT", code: "GOOGLE_TTS_SERVICE_UNAVAILABLE" },
  { status: 404, classification: "PERMANENT", code: "GOOGLE_TTS_HTTP_ERROR" },
] as const;

for (const scenario of httpCases) {
  test(
    `maps HTTP ${scenario.status} to the stable taxonomy`,
    async () => {
      const provider = createProvider(async () =>
        jsonResponse(
          {
            error: {
              message: "RAW_PROVIDER_ERROR test-access-token",
            },
          },
          scenario.status,
          scenario.status === 429
            ? { "retry-after": "2" }
            : {},
        ),
      );

      const error = await captureProviderError(
        () => provider.synthesize(createRequest()),
      );

      assert.equal(
        error.classification,
        scenario.classification,
      );
      assert.equal(error.code, scenario.code);
      assert.doesNotMatch(
        `${error.message} ${JSON.stringify(error.details)}`,
        /RAW_PROVIDER_ERROR|test-access-token/u,
      );

      if (scenario.status === 429) {
        assert.equal(error.retryAfterMs, 2_000);
      }
    },
  );
}

test(
  "maps timeout and uncertain network failures without retrying",
  async (context) => {
    await context.test("timeout", async () => {
      let callCount = 0;
      const provider = createProvider(
        async () => {
          callCount += 1;
          return await new Promise<Response>(() => undefined);
        },
      );

      const error = await captureProviderError(
        () => provider.synthesize(
          createRequest({ timeoutMs: 5 }),
        ),
      );

      assert.equal(callCount, 1);
      assert.equal(error.classification, "UNKNOWN_RESULT");
      assert.equal(error.code, "GOOGLE_TTS_REQUEST_TIMEOUT");
    });

    await context.test("network", async () => {
      let callCount = 0;
      const provider = createProvider(async () => {
        callCount += 1;
        throw new Error("socket failed test-access-token");
      });

      const error = await captureProviderError(
        () => provider.synthesize(createRequest()),
      );

      assert.equal(callCount, 1);
      assert.equal(error.classification, "UNKNOWN_RESULT");
      assert.equal(error.code, "GOOGLE_TTS_NETWORK_ERROR");
      assert.doesNotMatch(error.message, /test-access-token/u);
    });
  },
);

test(
  "rejects malformed, oversized, or inconsistent successful responses",
  async (context) => {
    const scenarios: readonly Readonly<{
      name: string;
      response: () => Response;
      code: string;
      request?: VoiceSynthesisRequest;
    }>[] = [
      {
        name: "invalid json",
        response: () => new Response("{invalid", { status: 200 }),
        code: "GOOGLE_TTS_RESPONSE_JSON_INVALID",
      },
      {
        name: "missing audio",
        response: () => jsonResponse({}),
        code: "GOOGLE_TTS_AUDIO_MISSING",
      },
      {
        name: "invalid base64",
        response: () => jsonResponse({ audioContent: "***=" }),
        code: "GOOGLE_TTS_AUDIO_BASE64_INVALID",
      },
      {
        name: "invalid wav",
        response: () => jsonResponse({
          audioContent: Buffer.from("not-wav").toString("base64"),
        }),
        code: "GOOGLE_TTS_WAV_INVALID",
      },
      {
        name: "wrong sample rate",
        response: () => jsonResponse(
          successEnvelope({
            wav: createLinear16Wav(22_050),
            audioConfig: undefined,
          }),
        ),
        code: "GOOGLE_TTS_AUDIO_CONFIG_MISMATCH",
      },
      {
        name: "invalid timepoint",
        response: () => jsonResponse(
          successEnvelope({
            timepoints: [
              { markName: "unit-1", timeSeconds: 999 },
            ],
          }),
        ),
        code: "GOOGLE_TTS_TIMEPOINT_INVALID",
      },
      {
        name: "decoded audio limit",
        response: () => jsonResponse(successEnvelope()),
        code: "GOOGLE_TTS_AUDIO_TOO_LARGE",
        request: createRequest({ maxAudioBytes: 100 }),
      },
    ];

    for (const scenario of scenarios) {
      await context.test(scenario.name, async () => {
        const provider = createProvider(
          async () => scenario.response(),
        );
        const error = await captureProviderError(
          () => provider.synthesize(
            scenario.request ?? createRequest(),
          ),
        );

        assert.equal(error.classification, "UNKNOWN_RESULT");
        assert.equal(error.code, scenario.code);
      });
    }

    await context.test("response byte limit", async () => {
      const provider = createProvider(
        async () => new Response(
          "x".repeat(2_048),
          {
            status: 200,
            headers: { "content-length": "2048" },
          },
        ),
        1_024,
      );

      const error = await captureProviderError(
        () => provider.synthesize(createRequest()),
      );

      assert.equal(
        error.code,
        "GOOGLE_TTS_RESPONSE_TOO_LARGE",
      );
    });
  },
);

test(
  "recognizes a genuine cross-module AudioMaster WAV failure but rejects a forged near-match",
  async () => {
    const fixture =
      await loadCrossModuleAudioMasterFixture();

    assert.notEqual(
      fixture.ForeignAudioMasterError,
      AudioMasterError,
    );

    const provider = new fixture.Provider({
      accessToken: "test-access-token",
      voiceNameByProfileKey: {
        "s6-002-standard-f": "fr-FR-Standard-F",
      },
      transport: async () =>
        jsonResponse(successEnvelope()),
    });

    const recognizedCases = [
      {
        name: "invalid WAV",
        failure: new fixture.ForeignAudioMasterError(
          "AUDIO_MASTER_WAV_INVALID",
          "RAW_CROSS_MODULE_AUDIO test-access-token <speak>secret</speak>",
        ),
        code: "GOOGLE_TTS_WAV_INVALID",
        message:
          "Google Text-to-Speech returned an invalid LINEAR16 WAV file.",
        details: undefined,
      },
      {
        name: "encoding mismatch",
        failure: new fixture.ForeignAudioMasterError(
          "AUDIO_MASTER_WAV_ENCODING_MISMATCH",
          "WAV must use signed PCM 16-bit audio.",
        ),
        code: "GOOGLE_TTS_WAV_INVALID",
        message:
          "Google Text-to-Speech returned an invalid LINEAR16 WAV file.",
        details: undefined,
      },
      {
        name: "sample-rate mismatch",
        failure: new fixture.ForeignAudioMasterError(
          "AUDIO_MASTER_WAV_SAMPLE_RATE_MISMATCH",
          "WAV sample rate does not match the authority.",
          {
            expectedSampleRateHertz: 24_000,
            actualSampleRateHertz: 22_050,
          },
        ),
        code: "GOOGLE_TTS_AUDIO_CONFIG_MISMATCH",
        message:
          "The Google Text-to-Speech WAV sample rate differs from the request.",
        details: {
          requestedSampleRateHertz: 24_000,
          actualSampleRateHertz: 22_050,
        },
      },
      {
        name: "channel mismatch",
        failure: new fixture.ForeignAudioMasterError(
          "AUDIO_MASTER_WAV_CHANNEL_MISMATCH",
          "WAV channel count does not match the authority.",
          {
            expectedChannels: 1,
            actualChannels: 2,
          },
        ),
        code: "GOOGLE_TTS_AUDIO_CONFIG_MISMATCH",
        message:
          "The Google Text-to-Speech WAV channel count differs from the supported mono output.",
        details: {
          expectedChannels: 1,
          actualChannels: 2,
        },
      },
    ] as const;

    for (const scenario of recognizedCases) {
      assert.equal(
        scenario.failure instanceof AudioMasterError,
        false,
        scenario.name,
      );
      assert.equal(
        scenario.failure instanceof
          fixture.ForeignAudioMasterError,
        true,
        scenario.name,
      );
      fixture.setFailure(scenario.failure);

      const error = await captureProviderError(
        () => provider.synthesize(createRequest()),
      );

      assert.equal(
        error.classification,
        "UNKNOWN_RESULT",
        scenario.name,
      );
      assert.equal(error.code, scenario.code, scenario.name);
      assert.equal(
        error.message,
        scenario.message,
        scenario.name,
      );
      assert.deepEqual(
        error.details,
        scenario.details,
        scenario.name,
      );
      assert.doesNotMatch(
        error.message,
        /RAW_CROSS_MODULE_AUDIO|test-access-token|secret/u,
        scenario.name,
      );
    }

    const rejectedFailures: readonly Error[] = [
      Object.assign(new Error("RAW_FORGED_AUDIO"), {
        name: "AudioMasterError",
        code: "AUDIO_MASTER_WAV_INVALID",
        details: undefined,
      }),
      new fixture.ForeignAudioMasterError(
        "AUDIO_MASTER_WAV_SAMPLE_RATE_MISMATCH",
        "RAW_MALFORMED_AUDIO",
        { expectedSampleRateHertz: 24_000 },
      ),
      new fixture.ForeignAudioMasterError(
        "AUDIO_MASTER_WAV_CHANNEL_MISMATCH",
        "RAW_MISSING_DETAILS_AUDIO",
      ),
      new fixture.ForeignAudioMasterError(
        "AUDIO_MASTER_INPUT_INVALID",
        "RAW_NON_WAV_AUDIO",
      ),
      new fixture.ForeignAudioMasterError(
        "AUDIO_MASTER_WAV_INVALID",
        "x".repeat(257),
      ),
    ];

    for (const failure of rejectedFailures) {
      fixture.setFailure(failure);

      await assert.rejects(
        provider.synthesize(createRequest()),
        (error: unknown) => {
          assert.equal(error, failure);
          assert.equal(
            error instanceof VoiceProviderError,
            false,
          );
          return true;
        },
      );
    }
  },
);

test("readiness authenticates with voices.list and never synthesizes", async () => {
  let observed: Readonly<{ url: string; method: string | undefined; authorization: string | null }> | null = null;
  const provider = createProvider(async (input, init) => {
    observed = {
      url: String(input),
      method: init?.method,
      authorization: new Headers(init?.headers).get("authorization"),
    };
    return jsonResponse({
      voices: [
        { name: "fr-FR-Standard-F" },
        { name: "fr-FR-Wavenet-F" },
        { name: "fr-FR-Neural2-F" },
      ],
    });
  });
  await provider.checkReadiness(1_000);
  assert.deepEqual(observed, {
    url: "https://texttospeech.googleapis.com/v1beta1/voices?languageCode=fr-FR",
    method: "GET",
    authorization: "Bearer test-access-token",
  });
});

test("readiness rejects unusable Google authority and a missing configured voice", async () => {
  const unauthorized = createProvider(async () => jsonResponse({ error: {} }, 403));
  const authError = await captureProviderError(() => unauthorized.checkReadiness());
  assert.equal(authError.code, "GOOGLE_TTS_AUTH_FAILED");

  const incomplete = createProvider(async () => jsonResponse({
    voices: [{ name: "fr-FR-Standard-F" }],
  }));
  const voiceError = await captureProviderError(() => incomplete.checkReadiness());
  assert.equal(voiceError.code, "GOOGLE_TTS_READINESS_VOICE_UNAVAILABLE");
});

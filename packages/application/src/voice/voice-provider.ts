export const voiceInputKinds = Object.freeze([
  "TEXT",
  "SSML",
] as const);

export type VoiceInputKind =
  (typeof voiceInputKinds)[number];

export const voiceAudioEncodings = Object.freeze([
  "WAV_PCM_S16LE",
  "FLAC",
  "MP3",
  "OGG_OPUS",
] as const);

export type VoiceAudioEncoding =
  (typeof voiceAudioEncodings)[number];

export interface VoiceSynthesisInput {
  readonly kind: VoiceInputKind;
  readonly content: string;
}

export interface VoiceSynthesisConfig {
  readonly version: string;
  readonly profileKey: string;
  readonly languageCode: string;
  readonly speakingRate: number;
  readonly pitchSemitones: number;
  readonly volumeGainDb: number;
  readonly audioEncoding: VoiceAudioEncoding;
  readonly sampleRateHertz: number;
}

export interface VoiceSynthesisLimits {
  readonly maxInputCharacters: number;
  readonly maxAudioBytes: number;
  readonly timeoutMs: number;
  readonly attemptNumber: number;
  readonly maxAttempts: number;
}

export interface VoiceSynthesisTrace {
  readonly operationName: string;
  readonly correlationId: string;
  readonly inputHash: string;
  readonly scriptVersionId: string;
  readonly voiceConfigVersion: string;
  readonly productionRunId?: string;
}

export interface VoiceSynthesisRequest {
  readonly input: VoiceSynthesisInput;
  readonly inputCharacters: number;
  readonly config: VoiceSynthesisConfig;
  readonly limits: VoiceSynthesisLimits;
  readonly trace: VoiceSynthesisTrace;
}

export interface VoiceAudio {
  readonly bytes: Uint8Array;
  readonly encoding: VoiceAudioEncoding;
  readonly sampleRateHertz: number;
  readonly durationMs: number;
}

export interface VoiceTimepoint {
  readonly markName: string;
  readonly timeMs: number;
}

export interface VoiceCharacterUsage {
  readonly inputCharacters: number;
  readonly billableCharacters: number;
}

export interface VoiceProviderMetadata {
  readonly provider: string;
  readonly providerRequestId?: string;
}

export interface VoiceSynthesisResult {
  readonly audio: VoiceAudio;
  readonly timepoints: readonly VoiceTimepoint[];
  readonly usage: VoiceCharacterUsage;
  readonly metadata: VoiceProviderMetadata;
}

export interface VoiceProvider {
  synthesize(
    request: VoiceSynthesisRequest,
  ): Promise<VoiceSynthesisResult>;
}

export interface CreateVoiceSynthesisRequestInput {
  readonly input: VoiceSynthesisInput;
  readonly config: VoiceSynthesisConfig;
  readonly limits: VoiceSynthesisLimits;
  readonly trace: VoiceSynthesisTrace;
}

export interface CreateVoiceSynthesisResultInput {
  readonly request: VoiceSynthesisRequest;
  readonly audio: VoiceAudio;
  readonly timepoints?: readonly VoiceTimepoint[];
  readonly usage: VoiceCharacterUsage;
  readonly metadata: VoiceProviderMetadata;
}

function assertNonBlank(
  name: string,
  value: unknown,
): void {
  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new Error(`${name} must not be blank`);
  }
}

function assertPositiveInteger(
  name: string,
  value: number,
): void {
  if (
    !Number.isInteger(value) ||
    value < 1
  ) {
    throw new Error(
      `${name} must be a positive integer`,
    );
  }
}

function assertNonNegativeInteger(
  name: string,
  value: number,
): void {
  if (
    !Number.isInteger(value) ||
    value < 0
  ) {
    throw new Error(
      `${name} must be a non-negative integer`,
    );
  }
}

function countUnicodeCodePoints(
  value: string,
): number {
  let count = 0;

  for (const _character of value) {
    count += 1;
  }

  return count;
}

function assertNumberInRange(
  name: string,
  value: number,
  minimum: number,
  maximum: number,
): void {
  if (
    !Number.isFinite(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new Error(
      `${name} must be between ${minimum} and ${maximum}`,
    );
  }
}

function assertInputKind(
  value: VoiceInputKind,
): void {
  if (!voiceInputKinds.includes(value)) {
    throw new Error(
      "input.kind must be a supported voice input kind",
    );
  }
}

function assertAudioEncoding(
  name: string,
  value: VoiceAudioEncoding,
): void {
  if (!voiceAudioEncodings.includes(value)) {
    throw new Error(
      `${name} must be a supported internal audio encoding`,
    );
  }
}

function assertInput(input: VoiceSynthesisInput): void {
  assertInputKind(input.kind);
  assertNonBlank("input.content", input.content);
}

function assertConfig(
  config: VoiceSynthesisConfig,
): void {
  assertNonBlank("config.version", config.version);
  assertNonBlank("config.profileKey", config.profileKey);
  assertNonBlank(
    "config.languageCode",
    config.languageCode,
  );

  if (
    !/^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(
      config.languageCode,
    )
  ) {
    throw new Error(
      "config.languageCode must be a normalized language code",
    );
  }

  assertNumberInRange(
    "config.speakingRate",
    config.speakingRate,
    0.25,
    4,
  );

  assertNumberInRange(
    "config.pitchSemitones",
    config.pitchSemitones,
    -20,
    20,
  );

  assertNumberInRange(
    "config.volumeGainDb",
    config.volumeGainDb,
    -96,
    16,
  );

  assertAudioEncoding(
    "config.audioEncoding",
    config.audioEncoding,
  );

  assertPositiveInteger(
    "config.sampleRateHertz",
    config.sampleRateHertz,
  );

  if (
    config.sampleRateHertz < 8_000 ||
    config.sampleRateHertz > 192_000
  ) {
    throw new Error(
      "config.sampleRateHertz must be between 8000 and 192000",
    );
  }
}

function assertLimits(
  limits: VoiceSynthesisLimits,
): void {
  assertPositiveInteger(
    "limits.maxInputCharacters",
    limits.maxInputCharacters,
  );

  assertPositiveInteger(
    "limits.maxAudioBytes",
    limits.maxAudioBytes,
  );

  assertPositiveInteger(
    "limits.timeoutMs",
    limits.timeoutMs,
  );

  assertPositiveInteger(
    "limits.attemptNumber",
    limits.attemptNumber,
  );

  assertPositiveInteger(
    "limits.maxAttempts",
    limits.maxAttempts,
  );

  if (limits.attemptNumber > limits.maxAttempts) {
    throw new Error(
      "limits.attemptNumber must not exceed limits.maxAttempts",
    );
  }
}

function assertTrace(
  trace: VoiceSynthesisTrace,
): void {
  assertNonBlank(
    "trace.operationName",
    trace.operationName,
  );

  assertNonBlank(
    "trace.correlationId",
    trace.correlationId,
  );

  assertNonBlank("trace.inputHash", trace.inputHash);

  assertNonBlank(
    "trace.scriptVersionId",
    trace.scriptVersionId,
  );

  assertNonBlank(
    "trace.voiceConfigVersion",
    trace.voiceConfigVersion,
  );
  if (trace.productionRunId !== undefined) {
    assertNonBlank("trace.productionRunId",trace.productionRunId);
  }
}

function assertAudio(
  audio: VoiceAudio,
  maxAudioBytes: number,
): void {
  if (!(audio.bytes instanceof Uint8Array)) {
    throw new Error(
      "audio.bytes must be a Uint8Array",
    );
  }

  if (audio.bytes.byteLength < 1) {
    throw new Error(
      "audio.bytes must not be empty",
    );
  }

  assertPositiveInteger(
    "maxAudioBytes",
    maxAudioBytes,
  );

  if (audio.bytes.byteLength > maxAudioBytes) {
    throw new Error(
      "audio.bytes must not exceed maxAudioBytes",
    );
  }

  assertAudioEncoding(
    "audio.encoding",
    audio.encoding,
  );

  assertPositiveInteger(
    "audio.sampleRateHertz",
    audio.sampleRateHertz,
  );

  if (
    audio.sampleRateHertz < 8_000 ||
    audio.sampleRateHertz > 192_000
  ) {
    throw new Error(
      "audio.sampleRateHertz must be between 8000 and 192000",
    );
  }

  assertPositiveInteger(
    "audio.durationMs",
    audio.durationMs,
  );
}

function normalizeTimepoints(
  timepoints: readonly VoiceTimepoint[],
  durationMs: number,
): readonly VoiceTimepoint[] {
  const seenMarks = new Set<string>();
  let previousTimeMs = -1;

  const normalized = timepoints.map(
    (timepoint, index): VoiceTimepoint => {
      assertNonBlank(
        `timepoints[${index}].markName`,
        timepoint.markName,
      );

      assertNonNegativeInteger(
        `timepoints[${index}].timeMs`,
        timepoint.timeMs,
      );

      if (timepoint.timeMs > durationMs) {
        throw new Error(
          `timepoints[${index}].timeMs must not exceed audio.durationMs`,
        );
      }

      if (timepoint.timeMs < previousTimeMs) {
        throw new Error(
          "timepoints must be ordered by timeMs",
        );
      }

      if (seenMarks.has(timepoint.markName)) {
        throw new Error(
          "timepoints markName values must be unique",
        );
      }

      previousTimeMs = timepoint.timeMs;
      seenMarks.add(timepoint.markName);

      return Object.freeze({
        markName: timepoint.markName,
        timeMs: timepoint.timeMs,
      });
    },
  );

  return Object.freeze(normalized);
}

function assertUsage(
  usage: VoiceCharacterUsage,
): void {
  assertNonNegativeInteger(
    "usage.inputCharacters",
    usage.inputCharacters,
  );

  assertNonNegativeInteger(
    "usage.billableCharacters",
    usage.billableCharacters,
  );
}

function assertMetadata(
  metadata: VoiceProviderMetadata,
): void {
  assertNonBlank(
    "metadata.provider",
    metadata.provider,
  );

  if (metadata.providerRequestId !== undefined) {
    assertNonBlank(
      "metadata.providerRequestId",
      metadata.providerRequestId,
    );
  }
}

export function createVoiceSynthesisRequest(
  input: CreateVoiceSynthesisRequestInput,
): VoiceSynthesisRequest {
  assertInput(input.input);
  assertConfig(input.config);
  assertLimits(input.limits);
  assertTrace(input.trace);

  const inputCharacters = countUnicodeCodePoints(
    input.input.content,
  );

  if (
    inputCharacters >
    input.limits.maxInputCharacters
  ) {
    throw new Error(
      "input.content must not exceed limits.maxInputCharacters",
    );
  }

  if (
    input.trace.voiceConfigVersion !==
    input.config.version
  ) {
    throw new Error(
      "trace.voiceConfigVersion must match config.version",
    );
  }

  const normalizedInput: VoiceSynthesisInput =
    Object.freeze({
      kind: input.input.kind,
      content: input.input.content,
    });

  const config: VoiceSynthesisConfig = Object.freeze({
    version: input.config.version,
    profileKey: input.config.profileKey,
    languageCode: input.config.languageCode,
    speakingRate: input.config.speakingRate,
    pitchSemitones: input.config.pitchSemitones,
    volumeGainDb: input.config.volumeGainDb,
    audioEncoding: input.config.audioEncoding,
    sampleRateHertz: input.config.sampleRateHertz,
  });

  const limits: VoiceSynthesisLimits = Object.freeze({
    maxInputCharacters:
      input.limits.maxInputCharacters,
    maxAudioBytes: input.limits.maxAudioBytes,
    timeoutMs: input.limits.timeoutMs,
    attemptNumber: input.limits.attemptNumber,
    maxAttempts: input.limits.maxAttempts,
  });

  const trace: VoiceSynthesisTrace = Object.freeze({
    operationName: input.trace.operationName,
    correlationId: input.trace.correlationId,
    inputHash: input.trace.inputHash,
    scriptVersionId: input.trace.scriptVersionId,
    voiceConfigVersion:
      input.trace.voiceConfigVersion,
    ...(input.trace.productionRunId === undefined ? {} : {productionRunId:input.trace.productionRunId}),
  });

  return Object.freeze({
    input: normalizedInput,
    inputCharacters,
    config,
    limits,
    trace,
  });
}

export function createVoiceSynthesisResult(
  input: CreateVoiceSynthesisResultInput,
): VoiceSynthesisResult {
  const request = createVoiceSynthesisRequest(
    input.request,
  );

  assertAudio(
    input.audio,
    request.limits.maxAudioBytes,
  );
  assertUsage(input.usage);
  assertMetadata(input.metadata);

  if (
    input.audio.encoding !==
    request.config.audioEncoding
  ) {
    throw new Error(
      "audio.encoding must match request.config.audioEncoding",
    );
  }

  if (
    input.audio.sampleRateHertz !==
    request.config.sampleRateHertz
  ) {
    throw new Error(
      "audio.sampleRateHertz must match request.config.sampleRateHertz",
    );
  }

  if (
    input.usage.inputCharacters !==
    request.inputCharacters
  ) {
    throw new Error(
      "usage.inputCharacters must match request.inputCharacters",
    );
  }

  const audio: VoiceAudio = Object.freeze({
    bytes: new Uint8Array(input.audio.bytes),
    encoding: input.audio.encoding,
    sampleRateHertz: input.audio.sampleRateHertz,
    durationMs: input.audio.durationMs,
  });

  const timepoints = normalizeTimepoints(
    input.timepoints ?? [],
    audio.durationMs,
  );

  const usage: VoiceCharacterUsage = Object.freeze({
    inputCharacters: input.usage.inputCharacters,
    billableCharacters:
      input.usage.billableCharacters,
  });

  const metadata: VoiceProviderMetadata =
    Object.freeze({
      provider: input.metadata.provider,
      ...(input.metadata.providerRequestId !== undefined
        ? {
            providerRequestId:
              input.metadata.providerRequestId,
          }
        : {}),
    });

  return Object.freeze({
    audio,
    timepoints,
    usage,
    metadata,
  });
}

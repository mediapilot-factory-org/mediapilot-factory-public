import { Buffer } from "node:buffer";

import {
  AudioMasterError,
  createVoiceSynthesisRequest,
  createVoiceSynthesisResult,
  inspectPcmS16leWav,
  VoiceProviderError,
  type VoiceProvider,
  type VoiceProviderErrorClassification,
  type VoiceProviderFailureDetails,
  type VoiceSynthesisRequest,
  type VoiceSynthesisResult,
  type VoiceTimepoint,
} from "@mediapilot/application";

export const googleVoiceProviderName =
  "GOOGLE";

export const googleTextToSpeechEndpoint =
  "https://texttospeech.googleapis.com/v1beta1/text:synthesize";

export const googleMaximumInputBytes = 5_000;

const defaultMaximumResponseBytes = 16 * 1024 * 1024;
const maximumAllowedResponseBytes = 64 * 1024 * 1024;
const defaultAllowedEndpointHosts = Object.freeze([
  "texttospeech.googleapis.com",
]);

const audioMasterWavErrorCodes = Object.freeze([
  "AUDIO_MASTER_WAV_INVALID",
  "AUDIO_MASTER_WAV_ENCODING_MISMATCH",
  "AUDIO_MASTER_WAV_SAMPLE_RATE_MISMATCH",
  "AUDIO_MASTER_WAV_CHANNEL_MISMATCH",
] as const satisfies readonly AudioMasterError["code"][]);

const invalidOwnDataProperty = Symbol(
  "invalid-own-data-property",
);

type AudioMasterWavErrorCode =
  (typeof audioMasterWavErrorCodes)[number];

export type GoogleVoiceHttpTransport = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface GoogleVoiceProviderOptions {
  readonly accessToken: string;
  readonly quotaProjectId?: string;
  readonly voiceNameByProfileKey:
    Readonly<Record<string, string>>;
  readonly endpoint?: string;
  readonly maximumResponseBytes?: number;
  readonly allowedEndpointHosts?: readonly string[];
  readonly transport?: GoogleVoiceHttpTransport;
}

interface CanonicalGoogleVoiceProviderOptions {
  readonly accessToken: string;
  readonly quotaProjectId?: string;
  readonly voiceNameByProfileKey:
    Readonly<Record<string, string>>;
  readonly endpoint: string;
  readonly maximumResponseBytes: number;
  readonly transport: GoogleVoiceHttpTransport;
}

interface GoogleSynthesisPayload {
  readonly input: Readonly<{
    text?: string;
    ssml?: string;
  }>;
  readonly voice: Readonly<{
    languageCode: string;
    name: string;
  }>;
  readonly audioConfig: Readonly<{
    audioEncoding: "LINEAR16";
    speakingRate: number;
    pitch: number;
    volumeGainDb: number;
    sampleRateHertz: number;
  }>;
  readonly enableTimePointing?: readonly ["SSML_MARK"];
}

class GoogleTimeoutSignal extends Error {
  public constructor() {
    super("Google Text-to-Speech request timeout");
    this.name = "GoogleTimeoutSignal";
  }
}

function providerError(
  classification: VoiceProviderErrorClassification,
  code: string,
  message: string,
  details?: VoiceProviderFailureDetails,
  retryAfterMs?: number,
): VoiceProviderError {
  return new VoiceProviderError({
    classification,
    code,
    message,
    ...(details === undefined ? {} : { details }),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  });
}

function nonBlankBounded(
  name: string,
  value: unknown,
  maximumLength: number,
): string {
  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new Error(`${name} must not be blank`);
  }

  if (value !== value.trim()) {
    throw new Error(
      `${name} must not contain leading or trailing whitespace`,
    );
  }

  if (/[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error(
      `${name} must not contain control characters`,
    );
  }

  if (value.length > maximumLength) {
    throw new Error(
      `${name} must not exceed ${maximumLength} characters`,
    );
  }

  return value;
}

function canonicalAccessToken(value: unknown): string {
  return nonBlankBounded("accessToken", value, 8_192);
}

function canonicalQuotaProjectId(
  value: unknown,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  return nonBlankBounded(
    "quotaProjectId",
    value,
    253,
  );
}

function canonicalVoiceMapping(
  value: unknown,
): Readonly<Record<string, string>> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new Error(
      "voiceNameByProfileKey must be a plain object",
    );
  }

  const entries = Object.entries(value);

  if (entries.length === 0) {
    throw new Error(
      "voiceNameByProfileKey must not be empty",
    );
  }

  const normalizedEntries = entries.map(
    ([profileKey, voiceName], index): readonly [string, string] => [
      nonBlankBounded(
        `voiceNameByProfileKey key ${index}`,
        profileKey,
        128,
      ),
      nonBlankBounded(
        `voiceNameByProfileKey[${profileKey}]`,
        voiceName,
        253,
      ),
    ],
  );

  return Object.freeze(
    Object.fromEntries(normalizedEntries),
  );
}

function canonicalMaximumResponseBytes(
  value: unknown,
): number {
  const resolved = value ?? defaultMaximumResponseBytes;

  if (
    typeof resolved !== "number" ||
    !Number.isSafeInteger(resolved) ||
    resolved < 1_024 ||
    resolved > maximumAllowedResponseBytes
  ) {
    throw new Error(
      "maximumResponseBytes must be an integer between 1024 and 67108864",
    );
  }

  return resolved;
}

function canonicalAllowedHosts(
  value: readonly string[] | undefined,
): readonly string[] {
  const raw = value ?? defaultAllowedEndpointHosts;

  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(
      "allowedEndpointHosts must not be empty",
    );
  }

  const normalized = raw.map((host, index) =>
    nonBlankBounded(
      `allowedEndpointHosts[${index}]`,
      host,
      253,
    ).toLowerCase(),
  );

  if (new Set(normalized).size !== normalized.length) {
    throw new Error(
      "allowedEndpointHosts must contain unique hosts",
    );
  }

  return Object.freeze(normalized);
}

function canonicalEndpoint(
  value: unknown,
  allowedHosts: readonly string[],
): string {
  const raw = value ?? googleTextToSpeechEndpoint;

  if (typeof raw !== "string") {
    throw new Error("endpoint must be a string");
  }

  let endpoint: URL;

  try {
    endpoint = new URL(raw);
  }
  catch {
    throw new Error("endpoint must be an absolute URL");
  }

  if (endpoint.protocol !== "https:") {
    throw new Error("endpoint must use HTTPS");
  }

  if (
    endpoint.username !== "" ||
    endpoint.password !== ""
  ) {
    throw new Error(
      "endpoint must not contain credentials",
    );
  }

  if (endpoint.search !== "" || endpoint.hash !== "") {
    throw new Error(
      "endpoint must not contain a query or fragment",
    );
  }

  if (
    !allowedHosts.includes(
      endpoint.hostname.toLowerCase(),
    )
  ) {
    throw new Error(
      "endpoint host is not allowlisted",
    );
  }

  if (
    endpoint.pathname.replace(/\/+$/u, "") !==
    "/v1beta1/text:synthesize"
  ) {
    throw new Error(
      "endpoint path must be /v1beta1/text:synthesize",
    );
  }

  return endpoint.toString();
}

const defaultTransport: GoogleVoiceHttpTransport =
  async (input, init) => fetch(input, init);

function canonicalOptions(
  options: GoogleVoiceProviderOptions,
): CanonicalGoogleVoiceProviderOptions {
  if (
    options === null ||
    typeof options !== "object"
  ) {
    throw new Error(
      "GoogleVoiceProvider options are required",
    );
  }

  const allowedHosts = canonicalAllowedHosts(
    options.allowedEndpointHosts,
  );
  const quotaProjectId = canonicalQuotaProjectId(
    options.quotaProjectId,
  );

  return Object.freeze({
    accessToken: canonicalAccessToken(
      options.accessToken,
    ),
    ...(quotaProjectId === undefined
      ? {}
      : { quotaProjectId }),
    voiceNameByProfileKey: canonicalVoiceMapping(
      options.voiceNameByProfileKey,
    ),
    endpoint: canonicalEndpoint(
      options.endpoint,
      allowedHosts,
    ),
    maximumResponseBytes:
      canonicalMaximumResponseBytes(
        options.maximumResponseBytes,
      ),
    transport: options.transport ?? defaultTransport,
  });
}

function normalizeRequest(
  request: VoiceSynthesisRequest,
): VoiceSynthesisRequest {
  try {
    return createVoiceSynthesisRequest(request);
  }
  catch {
    throw providerError(
      "VALIDATION",
      "GOOGLE_TTS_REQUEST_INVALID",
      "The voice synthesis request is invalid.",
    );
  }
}

function validateGoogleRequest(
  request: VoiceSynthesisRequest,
  options: CanonicalGoogleVoiceProviderOptions,
): string {
  const inputBytes = Buffer.byteLength(
    request.input.content,
    "utf8",
  );

  if (inputBytes > googleMaximumInputBytes) {
    throw providerError(
      "VALIDATION",
      "GOOGLE_TTS_INPUT_TOO_LARGE",
      "The voice input exceeds the Google synchronous synthesis byte limit.",
      {
        inputBytes,
        maximumBytes: googleMaximumInputBytes,
      },
    );
  }

  if (request.config.languageCode !== "fr-FR") {
    throw providerError(
      "VALIDATION",
      "GOOGLE_TTS_CONFIG_UNSUPPORTED",
      "S6-002 supports only the fr-FR language code.",
      { field: "languageCode" },
    );
  }

  if (
    request.config.audioEncoding !==
    "WAV_PCM_S16LE"
  ) {
    throw providerError(
      "VALIDATION",
      "GOOGLE_TTS_AUDIO_ENCODING_UNSUPPORTED",
      "S6-002 supports only WAV_PCM_S16LE audio.",
    );
  }

  if (
    request.config.speakingRate < 0.25 ||
    request.config.speakingRate > 4 ||
    request.config.pitchSemitones < -20 ||
    request.config.pitchSemitones > 20 ||
    request.config.volumeGainDb < -96 ||
    request.config.volumeGainDb > 16 ||
    request.config.sampleRateHertz < 8_000 ||
    request.config.sampleRateHertz > 48_000
  ) {
    throw providerError(
      "VALIDATION",
      "GOOGLE_TTS_CONFIG_UNSUPPORTED",
      "The voice configuration is outside the Google adapter bounds.",
    );
  }

  const voiceName =
    options.voiceNameByProfileKey[
      request.config.profileKey
    ];

  if (voiceName === undefined) {
    throw providerError(
      "VALIDATION",
      "GOOGLE_TTS_PROFILE_UNKNOWN",
      "The internal voice profile is not mapped to a Google voice.",
      { profileKey: request.config.profileKey },
    );
  }

  return voiceName;
}

function createPayload(
  request: VoiceSynthesisRequest,
  voiceName: string,
): GoogleSynthesisPayload {
  const input = request.input.kind === "TEXT"
    ? Object.freeze({ text: request.input.content })
    : Object.freeze({ ssml: request.input.content });

  return Object.freeze({
    input,
    voice: Object.freeze({
      languageCode: request.config.languageCode,
      name: voiceName,
    }),
    audioConfig: Object.freeze({
      audioEncoding: "LINEAR16" as const,
      speakingRate: request.config.speakingRate,
      pitch: request.config.pitchSemitones,
      volumeGainDb: request.config.volumeGainDb,
      sampleRateHertz:
        request.config.sampleRateHertz,
    }),
    ...(request.input.kind === "SSML"
      ? {
          enableTimePointing:
            Object.freeze(["SSML_MARK"] as const),
        }
      : {}),
  });
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "AbortError"
  );
}

function ownDataProperty(
  value: object,
  key: string,
): unknown | typeof invalidOwnDataProperty {
  try {
    const descriptor =
      Object.getOwnPropertyDescriptor(value, key);

    if (
      descriptor === undefined ||
      !("value" in descriptor)
    ) {
      return invalidOwnDataProperty;
    }

    return descriptor.value;
  }
  catch {
    return invalidOwnDataProperty;
  }
}

function hasAudioMasterErrorPrototype(
  error: object,
): boolean {
  try {
    const prototype = Object.getPrototypeOf(error);

    if (prototype === AudioMasterError.prototype) {
      return true;
    }

    if (prototype === null) {
      return false;
    }

    if (
      Object.getPrototypeOf(prototype) !== Error.prototype
    ) {
      return false;
    }

    const constructor = ownDataProperty(
      prototype,
      "constructor",
    );

    return (
      typeof constructor === "function" &&
      ownDataProperty(constructor, "name") ===
        "AudioMasterError"
    );
  }
  catch {
    return false;
  }
}

function exactBoundedIntegerPair(
  value: unknown,
  expectedKey: string,
  actualKey: string,
  expectedValue: number,
  expectedMinimum: number,
  expectedMaximum: number,
  actualMaximum: number,
): readonly [number, number] | null {
  if (
    value === null ||
    typeof value !== "object"
  ) {
    return null;
  }

  try {
    const keys = Reflect.ownKeys(value);

    if (
      Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype ||
      keys.length !== 2 ||
      !keys.includes(expectedKey) ||
      !keys.includes(actualKey)
    ) {
      return null;
    }
  }
  catch {
    return null;
  }

  const expected = ownDataProperty(value, expectedKey);
  const actual = ownDataProperty(value, actualKey);

  if (
    expected !== expectedValue ||
    typeof expected !== "number" ||
    !Number.isSafeInteger(expected) ||
    expected < expectedMinimum ||
    expected > expectedMaximum ||
    typeof actual !== "number" ||
    !Number.isSafeInteger(actual) ||
    actual < 0 ||
    actual > actualMaximum ||
    actual === expected
  ) {
    return null;
  }

  return [expected, actual];
}

function boundedAudioMasterMessage(
  value: unknown,
): boolean {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 256 &&
    value === value.trim() &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function audioMasterWavProviderError(
  error: unknown,
  request: VoiceSynthesisRequest,
): VoiceProviderError | null {
  if (
    error === null ||
    typeof error !== "object" ||
    !hasAudioMasterErrorPrototype(error)
  ) {
    return null;
  }

  const name = ownDataProperty(error, "name");
  const code = ownDataProperty(error, "code");
  const message = ownDataProperty(error, "message");

  if (
    name !== "AudioMasterError" ||
    typeof code !== "string" ||
    !audioMasterWavErrorCodes.includes(
      code as AudioMasterWavErrorCode,
    ) ||
    !boundedAudioMasterMessage(message)
  ) {
    return null;
  }

  const details = ownDataProperty(error, "details");

  if (
    code === "AUDIO_MASTER_WAV_INVALID" ||
    code === "AUDIO_MASTER_WAV_ENCODING_MISMATCH"
  ) {
    if (details !== undefined) {
      return null;
    }

    return providerError(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_WAV_INVALID",
      "Google Text-to-Speech returned an invalid LINEAR16 WAV file.",
    );
  }

  if (
    code === "AUDIO_MASTER_WAV_SAMPLE_RATE_MISMATCH"
  ) {
    const sampleRates = exactBoundedIntegerPair(
      details,
      "expectedSampleRateHertz",
      "actualSampleRateHertz",
      request.config.sampleRateHertz,
      8_000,
      192_000,
      0xffff_ffff,
    );

    if (sampleRates === null) {
      return null;
    }

    const [
      expectedSampleRateHertz,
      actualSampleRateHertz,
    ] = sampleRates;

    return providerError(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_AUDIO_CONFIG_MISMATCH",
      "The Google Text-to-Speech WAV sample rate differs from the request.",
      {
        requestedSampleRateHertz:
          expectedSampleRateHertz,
        actualSampleRateHertz,
      },
    );
  }

  if (
    code !== "AUDIO_MASTER_WAV_CHANNEL_MISMATCH"
  ) {
    return null;
  }

  const channels = exactBoundedIntegerPair(
    details,
    "expectedChannels",
    "actualChannels",
    1,
    1,
    8,
    0xffff,
  );

  if (channels === null) {
    return null;
  }

  const [expectedChannels, actualChannels] = channels;

  return providerError(
    "UNKNOWN_RESULT",
    "GOOGLE_TTS_AUDIO_CONFIG_MISMATCH",
    "The Google Text-to-Speech WAV channel count differs from the supported mono output.",
    {
      expectedChannels,
      actualChannels,
    },
  );
}

async function executeTransport(
  transport: GoogleVoiceHttpTransport,
  endpoint: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  let timeoutHandle:
    | ReturnType<typeof setTimeout>
    | undefined;

  const timeoutPromise = new Promise<never>(
    (_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        controller.abort();
        reject(new GoogleTimeoutSignal());
      }, timeoutMs);
    },
  );

  try {
    return await Promise.race([
      transport(endpoint, {
        ...init,
        signal: controller.signal,
      }),
      timeoutPromise,
    ]);
  }
  catch (error) {
    if (
      error instanceof GoogleTimeoutSignal ||
      isAbortError(error)
    ) {
      throw providerError(
        "UNKNOWN_RESULT",
        "GOOGLE_TTS_REQUEST_TIMEOUT",
        "The Google Text-to-Speech request timed out and its external result is unknown.",
      );
    }

    if (error instanceof VoiceProviderError) {
      throw error;
    }

    throw providerError(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_NETWORK_ERROR",
      "The Google Text-to-Speech request failed before a reliable result was received.",
    );
  }
  finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }
}

async function readBoundedResponseText(
  response: Response,
  maximumBytes: number,
): Promise<string> {
  const contentLength = response.headers.get(
    "content-length",
  );

  if (contentLength !== null) {
    const parsed = Number.parseInt(contentLength, 10);

    if (
      Number.isSafeInteger(parsed) &&
      parsed > maximumBytes
    ) {
      throw providerError(
        "UNKNOWN_RESULT",
        "GOOGLE_TTS_RESPONSE_TOO_LARGE",
        "The Google Text-to-Speech response exceeded the configured byte limit.",
        { maximumBytes },
      );
    }
  }

  if (response.body === null) {
    return "";
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const item = await reader.read();

      if (item.done) {
        break;
      }

      totalBytes += item.value.byteLength;

      if (totalBytes > maximumBytes) {
        try {
          await reader.cancel();
        }
        catch {
          // The size violation remains authoritative.
        }

        throw providerError(
          "UNKNOWN_RESULT",
          "GOOGLE_TTS_RESPONSE_TOO_LARGE",
          "The Google Text-to-Speech response exceeded the configured byte limit.",
          { maximumBytes },
        );
      }

      chunks.push(item.value);
    }
  }
  catch (error) {
    if (error instanceof VoiceProviderError) {
      throw error;
    }

    throw providerError(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_RESPONSE_READ_FAILED",
      "The Google Text-to-Speech response body could not be read reliably.",
    );
  }
  finally {
    reader.releaseLock();
  }

  return Buffer.concat(
    chunks.map((chunk) => Buffer.from(chunk)),
    totalBytes,
  ).toString("utf8");
}

function readRetryAfterMs(
  headers: Headers,
): number | undefined {
  const value = headers.get("retry-after");

  if (value === null || value.trim() === "") {
    return undefined;
  }

  const seconds = Number(value);

  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(
      Math.ceil(seconds * 1_000),
      86_400_000,
    );
  }

  const date = Date.parse(value);

  if (Number.isNaN(date)) {
    return undefined;
  }

  return Math.min(
    Math.max(0, date - Date.now()),
    86_400_000,
  );
}

function throwHttpFailure(response: Response): never {
  const details = Object.freeze({
    httpStatus: response.status,
  });

  if (response.status === 401 || response.status === 403) {
    throw providerError(
      "AUTH",
      "GOOGLE_TTS_AUTH_FAILED",
      "Google Text-to-Speech rejected the request authentication.",
      details,
    );
  }

  if (response.status === 429) {
    throw providerError(
      "RATE_LIMIT",
      "GOOGLE_TTS_RATE_LIMITED",
      "Google Text-to-Speech rejected the request because a quota or rate limit was reached.",
      details,
      readRetryAfterMs(response.headers),
    );
  }

  if (response.status === 400 || response.status === 422) {
    throw providerError(
      "VALIDATION",
      "GOOGLE_TTS_REQUEST_REJECTED",
      "Google Text-to-Speech rejected the request parameters.",
      details,
    );
  }

  if (
    response.status === 408 ||
    response.status === 409 ||
    response.status === 425 ||
    response.status >= 500
  ) {
    throw providerError(
      "TRANSIENT",
      "GOOGLE_TTS_SERVICE_UNAVAILABLE",
      "Google Text-to-Speech returned a transient service failure.",
      details,
      readRetryAfterMs(response.headers),
    );
  }

  throw providerError(
    "PERMANENT",
    "GOOGLE_TTS_HTTP_ERROR",
    "Google Text-to-Speech rejected the request with a permanent HTTP failure.",
    details,
  );
}

function parseJsonRecord(
  body: string,
): Readonly<Record<string, unknown>> {
  if (body.trim() === "") {
    throw providerError(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_RESPONSE_SHAPE_INVALID",
      "Google Text-to-Speech returned an empty successful response.",
    );
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(body);
  }
  catch {
    throw providerError(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_RESPONSE_JSON_INVALID",
      "The Google Text-to-Speech response envelope was not valid JSON.",
    );
  }

  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed)
  ) {
    throw providerError(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_RESPONSE_SHAPE_INVALID",
      "The Google Text-to-Speech response envelope had an invalid shape.",
    );
  }

  return parsed as Readonly<Record<string, unknown>>;
}

function isBase64AlphabetCode(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    (code >= 0x30 && code <= 0x39) ||
    code === 0x2b ||
    code === 0x2f
  );
}

function hasCanonicalBase64Shape(value: string): boolean {
  if (value.length === 0 || value.length % 4 !== 0) {
    return false;
  }

  const padding = value.endsWith("==")
    ? 2
    : value.endsWith("=")
      ? 1
      : 0;
  const dataLength = value.length - padding;

  if (dataLength < 1) {
    return false;
  }

  for (let index = 0; index < dataLength; index += 1) {
    if (!isBase64AlphabetCode(value.charCodeAt(index))) {
      return false;
    }
  }

  for (let index = dataLength; index < value.length; index += 1) {
    if (value.charCodeAt(index) !== 0x3d) {
      return false;
    }
  }

  return true;
}

function decodeBase64Audio(value: unknown): Uint8Array {
  if (
    typeof value !== "string" ||
    value === ""
  ) {
    throw providerError(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_AUDIO_MISSING",
      "Google Text-to-Speech did not return audio content.",
    );
  }

  if (!hasCanonicalBase64Shape(value)) {
    throw providerError(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_AUDIO_BASE64_INVALID",
      "Google Text-to-Speech returned invalid base64 audio content.",
    );
  }

  const decoded = Buffer.from(value, "base64");

  if (
    decoded.byteLength === 0 ||
    decoded.toString("base64") !== value
  ) {
    throw providerError(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_AUDIO_BASE64_INVALID",
      "Google Text-to-Speech returned invalid base64 audio content.",
    );
  }

  return new Uint8Array(decoded);
}

function parseTimepoints(
  value: unknown,
): readonly VoiceTimepoint[] {
  if (value === undefined) {
    return Object.freeze([]);
  }

  if (!Array.isArray(value)) {
    throw providerError(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_TIMEPOINT_INVALID",
      "Google Text-to-Speech returned invalid timepoints.",
    );
  }

  return Object.freeze(
    value.map((raw, index): VoiceTimepoint => {
      if (
        raw === null ||
        typeof raw !== "object" ||
        Array.isArray(raw)
      ) {
        throw providerError(
          "UNKNOWN_RESULT",
          "GOOGLE_TTS_TIMEPOINT_INVALID",
          "Google Text-to-Speech returned an invalid timepoint entry.",
          { index },
        );
      }

      const record = raw as Readonly<
        Record<string, unknown>
      >;
      const markName = record["markName"];
      const timeSeconds = record["timeSeconds"];

      if (
        typeof markName !== "string" ||
        markName.trim() === "" ||
        markName !== markName.trim() ||
        markName.length > 128 ||
        typeof timeSeconds !== "number" ||
        !Number.isFinite(timeSeconds) ||
        timeSeconds < 0
      ) {
        throw providerError(
          "UNKNOWN_RESULT",
          "GOOGLE_TTS_TIMEPOINT_INVALID",
          "Google Text-to-Speech returned an invalid timepoint entry.",
          { index },
        );
      }

      return Object.freeze({
        markName,
        timeMs: Math.round(timeSeconds * 1_000),
      });
    }),
  );
}

function validateReturnedAudioConfig(
  value: unknown,
  request: VoiceSynthesisRequest,
): void {
  if (value === undefined) {
    return;
  }

  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    throw providerError(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_RESPONSE_SHAPE_INVALID",
      "Google Text-to-Speech returned an invalid audio configuration.",
    );
  }

  const record = value as Readonly<
    Record<string, unknown>
  >;

  if (
    record["audioEncoding"] !== "LINEAR16" ||
    (
      record["sampleRateHertz"] !== undefined &&
      record["sampleRateHertz"] !==
        request.config.sampleRateHertz
    )
  ) {
    throw providerError(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_AUDIO_CONFIG_MISMATCH",
      "Google Text-to-Speech returned audio configuration different from the request.",
    );
  }
}

function createResult(
  envelope: Readonly<Record<string, unknown>>,
  request: VoiceSynthesisRequest,
): VoiceSynthesisResult {
  validateReturnedAudioConfig(
    envelope["audioConfig"],
    request,
  );

  const audioBytes = decodeBase64Audio(
    envelope["audioContent"],
  );

  if (
    audioBytes.byteLength >
    request.limits.maxAudioBytes
  ) {
    throw providerError(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_AUDIO_TOO_LARGE",
      "The decoded Google Text-to-Speech audio exceeded the request byte limit.",
      {
        maximumBytes: request.limits.maxAudioBytes,
      },
    );
  }

  let inspection:
    ReturnType<typeof inspectPcmS16leWav>;

  try {
    inspection = inspectPcmS16leWav({
      bytes: audioBytes,
      expectedSampleRateHertz:
        request.config.sampleRateHertz,
      expectedChannels: 1,
    });
  }
  catch (error) {
    const failure = audioMasterWavProviderError(
      error,
      request,
    );

    if (failure !== null) {
      throw failure;
    }

    throw error;
  }

  const timepoints = parseTimepoints(
    envelope["timepoints"],
  );

  try {
    return createVoiceSynthesisResult({
      request,
      audio: {
        bytes: audioBytes,
        encoding: "WAV_PCM_S16LE",
        sampleRateHertz:
          inspection.sampleRateHertz,
        durationMs: inspection.durationMs,
      },
      timepoints,
      usage: {
        inputCharacters: request.inputCharacters,
        billableCharacters: request.inputCharacters,
      },
      metadata: {
        provider: googleVoiceProviderName,
      },
    });
  }
  catch (error) {
    if (error instanceof VoiceProviderError) {
      throw error;
    }

    throw providerError(
      "UNKNOWN_RESULT",
      "GOOGLE_TTS_TIMEPOINT_INVALID",
      "Google Text-to-Speech returned timepoints inconsistent with the audio.",
    );
  }
}

export class GoogleVoiceProvider implements VoiceProvider {
  private readonly options:
    CanonicalGoogleVoiceProviderOptions;

  public constructor(options: GoogleVoiceProviderOptions) {
    this.options = canonicalOptions(options);
  }

  /**
   * Authenticates the configured Google authority and verifies that every
   * production voice is visible. voices.list performs no synthesis.
   */
  public async checkReadiness(
    timeoutMs = 5_000,
  ): Promise<void> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
      throw new Error("Google TTS readiness timeout must be between 1 and 30000 milliseconds.");
    }
    const endpoint = new URL(this.options.endpoint);
    endpoint.pathname = "/v1beta1/voices";
    endpoint.search = "?languageCode=fr-FR";
    endpoint.hash = "";
    const response = await executeTransport(
      this.options.transport,
      endpoint.toString(),
      {
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${this.options.accessToken}`,
          ...(this.options.quotaProjectId === undefined
            ? {}
            : { "x-goog-user-project": this.options.quotaProjectId }),
        },
      },
      timeoutMs,
    );
    const body = await readBoundedResponseText(
      response,
      Math.min(this.options.maximumResponseBytes, 1_048_576),
    );
    if (!response.ok) throwHttpFailure(response);
    const root = parseJsonRecord(body);
    if (!Array.isArray(root["voices"])) {
      throw providerError(
        "PERMANENT",
        "GOOGLE_TTS_READINESS_RESPONSE_INVALID",
        "Google Text-to-Speech readiness returned no bounded voice authority.",
      );
    }
    const available = new Set(
      root["voices"].flatMap((voice) => {
        if (voice === null || typeof voice !== "object" || Array.isArray(voice)) return [];
        const name = (voice as Record<string, unknown>)["name"];
        return typeof name === "string" ? [name] : [];
      }),
    );
    const required = new Set(Object.values(this.options.voiceNameByProfileKey));
    if ([...required].some((name) => !available.has(name))) {
      throw providerError(
        "PERMANENT",
        "GOOGLE_TTS_READINESS_VOICE_UNAVAILABLE",
        "Google Text-to-Speech did not expose every configured production voice.",
      );
    }
  }

  public async synthesize(
    request: VoiceSynthesisRequest,
  ): Promise<VoiceSynthesisResult> {
    const normalizedRequest = normalizeRequest(request);
    const voiceName = validateGoogleRequest(
      normalizedRequest,
      this.options,
    );
    const payload = createPayload(
      normalizedRequest,
      voiceName,
    );

    const response = await executeTransport(
      this.options.transport,
      this.options.endpoint,
      {
        method: "POST",
        headers: {
          accept: "application/json",
          authorization:
            `Bearer ${this.options.accessToken}`,
          "content-type": "application/json",
          ...(this.options.quotaProjectId === undefined
            ? {}
            : {
                "x-goog-user-project":
                  this.options.quotaProjectId,
              }),
        },
        body: JSON.stringify(payload),
      },
      normalizedRequest.limits.timeoutMs,
    );

    const body = await readBoundedResponseText(
      response,
      this.options.maximumResponseBytes,
    );

    if (!response.ok) {
      return throwHttpFailure(response);
    }

    return createResult(
      parseJsonRecord(body),
      normalizedRequest,
    );
  }
}

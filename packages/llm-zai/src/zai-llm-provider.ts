import {
  Buffer,
} from "node:buffer";
import {
  createHash,
} from "node:crypto";

import {
  createLLMGenerationResult,
  LLMProviderError,
  type LLMGenerationRequest,
  type LLMGenerationResult,
  type LLMProvider,
} from "@mediapilot/application";

export const zaiProviderName = "Z.AI";
export const zaiLogicalModel = "GLM 5.2";
export const zaiApiModel = "glm-5.2";

export const zaiChatCompletionsEndpoint =
  "https://api.z.ai/api/paas/v4/chat/completions";

export const zaiMaximumOutputTokens = 131_072;

const defaultMaximumResponseBytes = 4 * 1024 * 1024;
const maximumAllowedResponseBytes = 16 * 1024 * 1024;

const defaultAllowedEndpointHosts =
  Object.freeze(["api.z.ai"]);

export type ZaiThinkingMode =
  | "enabled"
  | "disabled";

export type ZaiReasoningEffort =
  | "max"
  | "xhigh"
  | "high"
  | "medium"
  | "low"
  | "minimal"
  | "none";

export type ZaiHttpTransport = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface ZaiLLMProviderOptions {
  readonly apiKey: string;
  readonly thinkingMode: ZaiThinkingMode;
  readonly temperature: number;
  readonly reasoningEffort?: ZaiReasoningEffort;
  readonly endpoint?: string;
  readonly maximumResponseBytes?: number;
  readonly allowedEndpointHosts?: readonly string[];
  readonly transport?: ZaiHttpTransport;
}

interface CanonicalZaiLLMProviderOptions {
  readonly apiKey: string;
  readonly thinkingMode: ZaiThinkingMode;
  readonly temperature: number;
  readonly reasoningEffort?: ZaiReasoningEffort;
  readonly endpoint: string;
  readonly maximumResponseBytes: number;
  readonly transport: ZaiHttpTransport;
}

interface ZaiMessage {
  readonly role: "system" | "user";
  readonly content: string;
}

interface ZaiRequestPayload {
  readonly model: typeof zaiApiModel;
  readonly messages: readonly ZaiMessage[];
  readonly do_sample: true;
  readonly stream: false;
  readonly thinking: Readonly<{
    type: ZaiThinkingMode;
    clear_thinking: true;
  }>;
  readonly reasoning_effort?: ZaiReasoningEffort;
  readonly temperature: number;
  readonly max_tokens: number;
  readonly response_format: Readonly<{
    type: "json_object";
  }>;
  readonly request_id: string;
}

class ZaiTimeoutSignal extends Error {
  public constructor() {
    super("Z.AI request timeout");
    this.name = "ZaiTimeoutSignal";
  }
}

function providerError(
  classification:
    | "TRANSIENT"
    | "RATE_LIMIT"
    | "AUTH"
    | "VALIDATION"
    | "PERMANENT"
    | "UNKNOWN_RESULT",
  code: string,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
  retryAfterMs?: number,
): LLMProviderError {
  return new LLMProviderError({
    classification,
    code,
    message,
    ...(details === undefined
      ? {}
      : {
          details,
        }),
    ...(retryAfterMs === undefined
      ? {}
      : {
          retryAfterMs,
        }),
  });
}

function nonBlank(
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

  if (value.length > maximumLength) {
    throw new Error(
      `${name} must not exceed ${maximumLength} characters`,
    );
  }

  return value;
}

function canonicalApiKey(value: unknown): string {
  return nonBlank("apiKey", value, 4096);
}

function canonicalThinkingMode(
  value: unknown,
): ZaiThinkingMode {
  if (value !== "enabled" && value !== "disabled") {
    throw new Error(
      "thinkingMode must be enabled or disabled",
    );
  }

  return value;
}

function canonicalReasoningEffort(
  value: unknown,
  thinkingMode: ZaiThinkingMode,
): ZaiReasoningEffort | undefined {
  if (value === undefined) {
    return undefined;
  }

  const allowed: readonly ZaiReasoningEffort[] =
    Object.freeze([
      "max",
      "xhigh",
      "high",
      "medium",
      "low",
      "minimal",
      "none",
    ]);

  if (
    typeof value !== "string" ||
    !allowed.includes(value as ZaiReasoningEffort)
  ) {
    throw new Error(
      "reasoningEffort must be a supported Z.AI value",
    );
  }

  if (thinkingMode === "disabled") {
    throw new Error(
      "reasoningEffort must be omitted when thinkingMode is disabled",
    );
  }

  return value as ZaiReasoningEffort;
}

function canonicalTemperature(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1
  ) {
    throw new Error(
      "temperature must be a finite number between 0 and 1",
    );
  }

  return value;
}

function canonicalMaximumResponseBytes(
  value: unknown,
): number {
  const candidate =
    value ?? defaultMaximumResponseBytes;

  if (
    typeof candidate !== "number" ||
    !Number.isSafeInteger(candidate) ||
    candidate < 1024 ||
    candidate > maximumAllowedResponseBytes
  ) {
    throw new Error(
      "maximumResponseBytes must be an integer between 1024 and 16777216",
    );
  }

  return candidate;
}

function canonicalAllowedHosts(
  value: readonly string[] | undefined,
): readonly string[] {
  const hosts =
    value ?? defaultAllowedEndpointHosts;

  if (hosts.length === 0) {
    throw new Error(
      "allowedEndpointHosts must contain at least one host",
    );
  }

  return Object.freeze(
    hosts.map((host, index) =>
      nonBlank(
        `allowedEndpointHosts[${index}]`,
        host,
        253,
      ).toLowerCase(),
    ),
  );
}

function canonicalEndpoint(
  value: unknown,
  allowedHosts: readonly string[],
): string {
  const rawEndpoint =
    value ?? zaiChatCompletionsEndpoint;

  if (typeof rawEndpoint !== "string") {
    throw new Error("endpoint must be a string");
  }

  let endpoint: URL;

  try {
    endpoint = new URL(rawEndpoint);
  } catch {
    throw new Error("endpoint must be a valid URL");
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

  if (
    endpoint.search !== "" ||
    endpoint.hash !== ""
  ) {
    throw new Error(
      "endpoint must not contain a query or fragment",
    );
  }

  if (
    endpoint.pathname !==
    "/api/paas/v4/chat/completions"
  ) {
    throw new Error(
      "endpoint must target /api/paas/v4/chat/completions",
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

  return endpoint.toString();
}

const defaultTransport: ZaiHttpTransport = (
  input,
  init,
) => fetch(input, init);

function canonicalOptions(
  options: ZaiLLMProviderOptions,
): CanonicalZaiLLMProviderOptions {
  if (
    options === null ||
    typeof options !== "object"
  ) {
    throw new Error(
      "ZaiLLMProvider options are required",
    );
  }

  const thinkingMode =
    canonicalThinkingMode(options.thinkingMode);

  const allowedHosts =
    canonicalAllowedHosts(
      options.allowedEndpointHosts,
    );

  const reasoningEffort =
    canonicalReasoningEffort(
      options.reasoningEffort,
      thinkingMode,
    );

  return Object.freeze({
    apiKey: canonicalApiKey(options.apiKey),
    thinkingMode,
    temperature:
      canonicalTemperature(options.temperature),
    ...(reasoningEffort === undefined
      ? {}
      : {
          reasoningEffort,
        }),
    endpoint: canonicalEndpoint(
      options.endpoint,
      allowedHosts,
    ),
    maximumResponseBytes:
      canonicalMaximumResponseBytes(
        options.maximumResponseBytes,
      ),
    transport:
      options.transport ?? defaultTransport,
  });
}

function createProviderRequestId<TOutput>(
  request: LLMGenerationRequest<TOutput>,
): string {
  const digest = createHash("sha256")
    .update(request.trace.operationName)
    .update("\u0000")
    .update(request.trace.correlationId)
    .update("\u0000")
    .update(request.trace.inputHash)
    .update("\u0000")
    .update(request.trace.promptVersion)
    .update("\u0000")
    .update(String(request.limits.attemptNumber))
    .digest("hex");

  return `mpf_${digest.slice(0, 48)}`;
}

function createMessages<TOutput>(
  request: LLMGenerationRequest<TOutput>,
): readonly ZaiMessage[] {
  const messages: ZaiMessage[] = [
    {
      role: "system",
      content:
        request.prompt.systemInstruction,
    },
  ];

  if (
    request.prompt.developerInstruction !==
    undefined
  ) {
    messages.push({
      role: "system",
      content:
        request.prompt.developerInstruction,
    });
  }

  messages.push({
    role: "user",
    content: request.prompt.userInstruction,
  });

  return Object.freeze(messages);
}

function createRequestPayload<TOutput>(
  request: LLMGenerationRequest<TOutput>,
  options: CanonicalZaiLLMProviderOptions,
): ZaiRequestPayload {
  if (
    request.limits.maxOutputTokens >
    zaiMaximumOutputTokens
  ) {
    throw providerError(
      "VALIDATION",
      "ZAI_OUTPUT_TOKEN_LIMIT_EXCEEDED",
      "The requested output token limit exceeds the Z.AI GLM-5.2 maximum.",
      {
        requested:
          request.limits.maxOutputTokens,
        maximum: zaiMaximumOutputTokens,
      },
    );
  }

  return Object.freeze({
    model: zaiApiModel,
    messages: createMessages(request),
    do_sample: true,
    stream: false,
    thinking: Object.freeze({
      type: options.thinkingMode,
      clear_thinking: true,
    }),
    ...(options.reasoningEffort === undefined
      ? {}
      : {
          reasoning_effort:
            options.reasoningEffort,
        }),
    temperature: options.temperature,
    max_tokens:
      request.limits.maxOutputTokens,
    response_format: Object.freeze({
      type: "json_object",
    }),
    request_id:
      createProviderRequestId(request),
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

async function executeTransport(
  transport: ZaiHttpTransport,
  endpoint: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();

  const requestInit: RequestInit = {
    ...init,
    signal: controller.signal,
  };

  let timeoutHandle:
    | ReturnType<typeof setTimeout>
    | undefined;

  const timeoutPromise =
    new Promise<never>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        controller.abort();
        reject(new ZaiTimeoutSignal());
      }, timeoutMs);
    });

  try {
    return await Promise.race([
      transport(endpoint, requestInit),
      timeoutPromise,
    ]);
  } catch (error) {
    if (
      error instanceof ZaiTimeoutSignal ||
      isAbortError(error)
    ) {
      throw providerError(
        "UNKNOWN_RESULT",
        "ZAI_REQUEST_TIMEOUT",
        "The Z.AI request timed out and its external result is unknown.",
      );
    }

    if (error instanceof LLMProviderError) {
      throw error;
    }

    throw providerError(
      "UNKNOWN_RESULT",
      "ZAI_NETWORK_ERROR",
      "The Z.AI request failed before a reliable result was received.",
    );
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }
}

async function readBoundedResponseText(
  response: Response,
  maximumBytes: number,
): Promise<string> {
  const contentLength =
    response.headers.get("content-length");

  if (contentLength !== null) {
    const parsedLength =
      Number.parseInt(contentLength, 10);

    if (
      Number.isSafeInteger(parsedLength) &&
      parsedLength > maximumBytes
    ) {
      throw providerError(
        "UNKNOWN_RESULT",
        "ZAI_RESPONSE_TOO_LARGE",
        "The Z.AI response exceeded the configured byte limit.",
        {
          maximumBytes,
        },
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
      const result = await reader.read();

      if (result.done) {
        break;
      }

      if (result.value === undefined) {
        continue;
      }

      totalBytes += result.value.byteLength;

      if (totalBytes > maximumBytes) {
        try {
          await reader.cancel();
        } catch {
          // The size violation remains authoritative.
        }

        throw providerError(
          "UNKNOWN_RESULT",
          "ZAI_RESPONSE_TOO_LARGE",
          "The Z.AI response exceeded the configured byte limit.",
          {
            maximumBytes,
          },
        );
      }

      chunks.push(result.value);
    }
  } catch (error) {
    if (error instanceof LLMProviderError) {
      throw error;
    }

    throw providerError(
      "UNKNOWN_RESULT",
      "ZAI_RESPONSE_READ_FAILED",
      "The Z.AI response body could not be read reliably.",
    );
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(
    chunks.map((chunk) => Buffer.from(chunk)),
    totalBytes,
  ).toString("utf8");
}

function parseJsonRecord(
  value: string,
): Readonly<Record<string, unknown>> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(value);
  } catch {
    throw providerError(
      "UNKNOWN_RESULT",
      "ZAI_RESPONSE_JSON_INVALID",
      "The Z.AI response envelope was not valid JSON.",
    );
  }

  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed)
  ) {
    throw providerError(
      "UNKNOWN_RESULT",
      "ZAI_RESPONSE_SHAPE_INVALID",
      "The Z.AI response envelope had an invalid shape.",
    );
  }

  return parsed as Readonly<
    Record<string, unknown>
  >;
}

function parseOptionalJsonRecord(
  value: string,
): Readonly<Record<string, unknown>> | undefined {
  if (value.trim() === "") {
    return undefined;
  }

  try {
    const parsed: unknown = JSON.parse(value);

    if (
      parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed)
    ) {
      return parsed as Readonly<
        Record<string, unknown>
      >;
    }
  } catch {
    return undefined;
  }

  return undefined;
}

function readBusinessCode(
  record:
    | Readonly<Record<string, unknown>>
    | undefined,
): string | undefined {
  const value = record?.["code"];

  if (
    typeof value === "number" &&
    Number.isSafeInteger(value)
  ) {
    return String(value);
  }

  if (
    typeof value === "string" &&
    value.trim() !== "" &&
    value.length <= 64
  ) {
    return value;
  }

  return undefined;
}

function readRetryAfterMs(
  headers: Headers,
): number | undefined {
  const value = headers.get("retry-after");

  if (value === null || value.trim() === "") {
    return undefined;
  }

  const seconds = Number(value);

  if (
    Number.isFinite(seconds) &&
    seconds >= 0
  ) {
    return Math.min(
      Math.ceil(seconds * 1000),
      86_400_000,
    );
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return undefined;
  }

  return Math.min(
    Math.max(0, date.getTime() - Date.now()),
    86_400_000,
  );
}

function throwHttpFailure(
  response: Response,
  body: string,
): never {
  const businessCode =
    readBusinessCode(
      parseOptionalJsonRecord(body),
    );

  const details = {
    httpStatus: response.status,
    ...(businessCode === undefined
      ? {}
      : {
          businessCode,
        }),
  };

  if (
    response.status === 401 ||
    response.status === 403
  ) {
    throw providerError(
      "AUTH",
      "ZAI_AUTH_FAILED",
      "Z.AI rejected the request authentication.",
      details,
    );
  }

  if (response.status === 429) {
    throw providerError(
      "RATE_LIMIT",
      "ZAI_RATE_LIMITED",
      "Z.AI rejected the request because a rate or account limit was reached.",
      details,
      readRetryAfterMs(response.headers),
    );
  }

  if (
    response.status === 400 ||
    response.status === 422
  ) {
    throw providerError(
      "VALIDATION",
      "ZAI_REQUEST_REJECTED",
      "Z.AI rejected the request parameters.",
      details,
    );
  }

  if (
    response.status === 408 ||
    response.status === 425 ||
    response.status >= 500
  ) {
    throw providerError(
      "TRANSIENT",
      "ZAI_SERVICE_UNAVAILABLE",
      "Z.AI returned a transient service failure.",
      details,
    );
  }

  throw providerError(
    "PERMANENT",
    "ZAI_HTTP_ERROR",
    "Z.AI rejected the request with a permanent HTTP failure.",
    details,
  );
}

function recordValue(
  value: unknown,
  code: string,
  message: string,
): Readonly<Record<string, unknown>> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    throw providerError(
      "UNKNOWN_RESULT",
      code,
      message,
    );
  }

  return value as Readonly<
    Record<string, unknown>
  >;
}

function nonNegativeTokenCount(
  name: string,
  value: unknown,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw providerError(
      "UNKNOWN_RESULT",
      "ZAI_USAGE_INVALID",
      "The Z.AI response did not contain reliable token usage.",
      {
        field: name,
      },
    );
  }

  return value;
}

function boundedProviderRequestId(
  response: Readonly<Record<string, unknown>>,
): string | undefined {
  for (const key of ["request_id", "id"]) {
    const value = response[key];

    if (
      typeof value === "string" &&
      value.trim() !== "" &&
      value.length <= 128 &&
      !/[\u0000-\u001f\u007f]/.test(value)
    ) {
      return value;
    }
  }

  return undefined;
}

function throwFinishReasonFailure<TOutput>(
  finishReason: unknown,
  request: LLMGenerationRequest<TOutput>,
): never {
  if (finishReason === "length") {
    throw providerError(
      "VALIDATION",
      "LLM_OUTPUT_VALIDATION_FAILED",
      "The Z.AI output ended before the structured response was complete.",
      {
        schemaName: request.outputSchema.name,
        schemaVersion:
          request.outputSchema.version,
        finishReason: "length",
      },
    );
  }

  if (finishReason === "tool_calls") {
    throw providerError(
      "VALIDATION",
      "LLM_OUTPUT_VALIDATION_FAILED",
      "Z.AI returned an unexpected tool call instead of structured output.",
      {
        schemaName: request.outputSchema.name,
        schemaVersion:
          request.outputSchema.version,
        finishReason: "tool_calls",
      },
    );
  }

  if (
    finishReason ===
    "model_context_window_exceeded"
  ) {
    throw providerError(
      "VALIDATION",
      "ZAI_CONTEXT_WINDOW_EXCEEDED",
      "Z.AI rejected the request because its context window was exceeded.",
    );
  }

  if (finishReason === "sensitive") {
    throw providerError(
      "PERMANENT",
      "ZAI_CONTENT_REJECTED",
      "Z.AI rejected the generation under its content policy.",
    );
  }

  if (finishReason === "network_error") {
    throw providerError(
      "TRANSIENT",
      "ZAI_INFERENCE_NETWORK_ERROR",
      "Z.AI reported a transient inference network failure.",
    );
  }

  throw providerError(
    "UNKNOWN_RESULT",
    "ZAI_FINISH_REASON_UNKNOWN",
    "Z.AI returned an unsupported or missing finish reason.",
  );
}

function parseGeneratedJson<TOutput>(
  content: unknown,
  request: LLMGenerationRequest<TOutput>,
): unknown {
  if (
    typeof content !== "string" ||
    content.trim() === ""
  ) {
    throw providerError(
      "VALIDATION",
      "LLM_OUTPUT_VALIDATION_FAILED",
      "Z.AI did not return a non-empty structured output.",
      {
        schemaName: request.outputSchema.name,
        schemaVersion:
          request.outputSchema.version,
      },
    );
  }

  try {
    return JSON.parse(content);
  } catch {
    throw providerError(
      "VALIDATION",
      "LLM_OUTPUT_VALIDATION_FAILED",
      "Z.AI returned content that was not valid JSON.",
      {
        schemaName: request.outputSchema.name,
        schemaVersion:
          request.outputSchema.version,
      },
    );
  }
}

function createResult<TOutput>(
  envelope: Readonly<Record<string, unknown>>,
  request: LLMGenerationRequest<TOutput>,
): LLMGenerationResult<TOutput> {
  if (envelope["model"] !== zaiApiModel) {
    throw providerError(
      "UNKNOWN_RESULT",
      "ZAI_MODEL_MISMATCH",
      "Z.AI returned a model identity different from the requested GLM-5.2 model.",
    );
  }

  const choices = envelope["choices"];

  if (
    !Array.isArray(choices) ||
    choices.length === 0
  ) {
    throw providerError(
      "UNKNOWN_RESULT",
      "ZAI_CHOICES_MISSING",
      "The Z.AI response did not contain a model choice.",
    );
  }

  const choice = recordValue(
    choices[0],
    "ZAI_CHOICE_INVALID",
    "The Z.AI response choice had an invalid shape.",
  );

  const finishReason = choice["finish_reason"];

  if (finishReason !== "stop") {
    return throwFinishReasonFailure(
      finishReason,
      request,
    );
  }

  const message = recordValue(
    choice["message"],
    "ZAI_MESSAGE_INVALID",
    "The Z.AI response message had an invalid shape.",
  );

  const usage = recordValue(
    envelope["usage"],
    "ZAI_USAGE_MISSING",
    "The Z.AI response did not contain token usage.",
  );

  const rawOutput = parseGeneratedJson(
    message["content"],
    request,
  );

  const providerRequestId =
    boundedProviderRequestId(envelope);

  return createLLMGenerationResult({
    rawOutput,
    outputSchema: request.outputSchema,
    usage: {
      inputTokens:
        nonNegativeTokenCount(
          "prompt_tokens",
          usage["prompt_tokens"],
        ),
      outputTokens:
        nonNegativeTokenCount(
          "completion_tokens",
          usage["completion_tokens"],
        ),
    },
    metadata: {
      provider: zaiProviderName,
      model: zaiLogicalModel,
      ...(providerRequestId === undefined
        ? {}
        : {
            providerRequestId,
          }),
    },
  });
}

export class ZaiLLMProvider implements LLMProvider {
  private readonly options:
    CanonicalZaiLLMProviderOptions;

  public constructor(options: ZaiLLMProviderOptions) {
    this.options = canonicalOptions(options);
  }

  public async generate<TOutput>(
    request: LLMGenerationRequest<TOutput>,
  ): Promise<LLMGenerationResult<TOutput>> {
    const payload = createRequestPayload(
      request,
      this.options,
    );

    const response = await executeTransport(
      this.options.transport,
      this.options.endpoint,
      {
        method: "POST",
        headers: {
          accept: "application/json",
          "accept-language": "en-US,en",
          authorization:
            `Bearer ${this.options.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      },
      request.limits.timeoutMs,
    );

    const body = await readBoundedResponseText(
      response,
      this.options.maximumResponseBytes,
    );

    if (!response.ok) {
      return throwHttpFailure(response, body);
    }

    return createResult(
      parseJsonRecord(body),
      request,
    );
  }
}
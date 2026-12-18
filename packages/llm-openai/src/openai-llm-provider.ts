import {
  Buffer,
} from "node:buffer";

import {
  createLLMGenerationResult,
  LLMProviderError,
  type LLMGenerationRequest,
  type LLMGenerationResult,
  type LLMProvider,
  type LLMProviderFailureDetailValue,
} from "@mediapilot/application";

import {
  createOpenAIJsonSchemaName,
  deriveOpenAIJsonSchema,
} from "./openai-json-schema.js";

export const openAIProviderName = "OpenAI";
export const openAILogicalModel = "GPT-5.6 Luna";
export const openAIApiModel = "gpt-5.6-luna";

export const openAIResponsesEndpoint =
  "https://api.openai.com/v1/responses";

export const openAIMaximumOutputTokens = 128_000;

const defaultMaximumResponseBytes =
  4 * 1024 * 1024;

const maximumAllowedResponseBytes =
  16 * 1024 * 1024;

const defaultAllowedEndpointHosts =
  Object.freeze(["api.openai.com"]);

export type OpenAIReasoningEffort =
  | "none"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export type OpenAITextVerbosity =
  | "low"
  | "medium"
  | "high";

export type OpenAIHttpTransport = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface OpenAILLMProviderOptions {
  readonly apiKey: string;
  readonly reasoningEffort: OpenAIReasoningEffort;
  readonly textVerbosity: OpenAITextVerbosity;
  readonly endpoint?: string;
  readonly maximumResponseBytes?: number;
  readonly allowedEndpointHosts?: readonly string[];
  readonly transport?: OpenAIHttpTransport;
}

interface CanonicalOpenAILLMProviderOptions {
  readonly apiKey: string;
  readonly reasoningEffort: OpenAIReasoningEffort;
  readonly textVerbosity: OpenAITextVerbosity;
  readonly endpoint: string;
  readonly maximumResponseBytes: number;
  readonly transport: OpenAIHttpTransport;
}

interface OpenAIInputMessage {
  readonly role:
    | "system"
    | "developer"
    | "user";
  readonly content: string;
}

interface OpenAIRequestPayload {
  readonly model: typeof openAIApiModel;
  readonly input: readonly OpenAIInputMessage[];
  readonly store: false;
  readonly max_output_tokens: number;
  readonly reasoning: Readonly<{
    effort: OpenAIReasoningEffort;
  }>;
  readonly text: Readonly<{
    verbosity: OpenAITextVerbosity;
    format: Readonly<{
      type: "json_schema";
      name: string;
      strict: true;
      schema:
        Readonly<Record<string, unknown>>;
    }>;
  }>;
}

type ProviderClassification =
  | "TRANSIENT"
  | "RATE_LIMIT"
  | "AUTH"
  | "VALIDATION"
  | "PERMANENT"
  | "UNKNOWN_RESULT";

class OpenAITimeoutSignal extends Error {
  public constructor() {
    super("OpenAI request timeout");
    this.name = "OpenAITimeoutSignal";
  }
}

function providerError(
  classification: ProviderClassification,
  code: string,
  message: string,
  details?:
    Readonly<
      Record<
        string,
        LLMProviderFailureDetailValue
      >
    >,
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

function canonicalApiKey(
  value: string,
): string {
  if (
    typeof value !== "string" ||
    value.trim() === ""
  ) {
    throw new Error(
      "apiKey must not be blank",
    );
  }

  if (value !== value.trim()) {
    throw new Error(
      "apiKey must not contain leading or trailing whitespace",
    );
  }

  if (/[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error(
      "apiKey must not contain control characters",
    );
  }

  return value;
}

function canonicalReasoningEffort(
  value: OpenAIReasoningEffort,
): OpenAIReasoningEffort {
  const allowed:
    readonly OpenAIReasoningEffort[] = [
      "none",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ];

  if (!allowed.includes(value)) {
    throw new Error(
      "reasoningEffort is invalid",
    );
  }

  return value;
}

function canonicalTextVerbosity(
  value: OpenAITextVerbosity,
): OpenAITextVerbosity {
  const allowed:
    readonly OpenAITextVerbosity[] = [
      "low",
      "medium",
      "high",
    ];

  if (!allowed.includes(value)) {
    throw new Error(
      "textVerbosity is invalid",
    );
  }

  return value;
}

function canonicalMaximumResponseBytes(
  value: number | undefined,
): number {
  const resolved =
    value ?? defaultMaximumResponseBytes;

  if (
    !Number.isSafeInteger(resolved) ||
    resolved < 1 ||
    resolved > maximumAllowedResponseBytes
  ) {
    throw new Error(
      "maximumResponseBytes is outside the supported range",
    );
  }

  return resolved;
}

function canonicalAllowedHosts(
  value: readonly string[] | undefined,
): readonly string[] {
  const raw =
    value ?? defaultAllowedEndpointHosts;

  if (
    !Array.isArray(raw) ||
    raw.length === 0
  ) {
    throw new Error(
      "allowedEndpointHosts must not be empty",
    );
  }

  const normalized = raw.map(
    (host): string => {
      if (
        typeof host !== "string" ||
        host.trim() === ""
      ) {
        throw new Error(
          "allowedEndpointHosts contains an invalid host",
        );
      }

      return host.trim().toLowerCase();
    },
  );

  if (
    new Set(normalized).size !==
    normalized.length
  ) {
    throw new Error(
      "allowedEndpointHosts must be unique",
    );
  }

  return Object.freeze(normalized);
}

function canonicalEndpoint(
  value: string | undefined,
  allowedHosts: readonly string[],
): string {
  const raw =
    value ?? openAIResponsesEndpoint;

  let endpoint: URL;

  try {
    endpoint = new URL(raw);
  }
  catch {
    throw new Error(
      "endpoint must be an absolute URL",
    );
  }

  if (endpoint.protocol !== "https:") {
    throw new Error(
      "endpoint must use HTTPS",
    );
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

  const hostname =
    endpoint.hostname.toLowerCase();

  if (!allowedHosts.includes(hostname)) {
    throw new Error(
      "endpoint host is not allowlisted",
    );
  }

  const normalizedPath =
    endpoint.pathname.replace(/\/+$/u, "");

  if (normalizedPath !== "/v1/responses") {
    throw new Error(
      "endpoint path must be /v1/responses",
    );
  }

  return endpoint.toString();
}

const defaultTransport:
  OpenAIHttpTransport =
    async (input, init) =>
      fetch(input, init);

function canonicalOptions(
  options: OpenAILLMProviderOptions,
): CanonicalOpenAILLMProviderOptions {
  if (
    options === null ||
    typeof options !== "object"
  ) {
    throw new Error(
      "OpenAILLMProvider options are required",
    );
  }

  const allowedHosts =
    canonicalAllowedHosts(
      options.allowedEndpointHosts,
    );

  return Object.freeze({
    apiKey: canonicalApiKey(options.apiKey),
    reasoningEffort:
      canonicalReasoningEffort(
        options.reasoningEffort,
      ),
    textVerbosity:
      canonicalTextVerbosity(
        options.textVerbosity,
      ),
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

function createInput<TOutput>(
  request: LLMGenerationRequest<TOutput>,
): readonly OpenAIInputMessage[] {
  const messages: OpenAIInputMessage[] = [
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
      role: "developer",
      content:
        request.prompt.developerInstruction,
    });
  }

  messages.push({
    role: "user",
    content:
      request.prompt.userInstruction,
  });

  return Object.freeze(messages);
}

function createRequestPayload<TOutput>(
  request: LLMGenerationRequest<TOutput>,
  options:
    CanonicalOpenAILLMProviderOptions,
): OpenAIRequestPayload {
  if (
    request.limits.maxOutputTokens >
    openAIMaximumOutputTokens
  ) {
    throw providerError(
      "VALIDATION",
      "OPENAI_OUTPUT_TOKEN_LIMIT_EXCEEDED",
      "The requested output token limit exceeds the GPT-5.6 Luna maximum.",
      {
        requested:
          request.limits.maxOutputTokens,
        maximum:
          openAIMaximumOutputTokens,
      },
    );
  }

  const jsonSchema =
    request.outputSchema.jsonSchema;

  if (jsonSchema === undefined) {
    throw providerError(
      "VALIDATION",
      "OPENAI_JSON_SCHEMA_REQUIRED",
      "OpenAI Structured Outputs require a JSON Schema.",
    );
  }

  const schema =
    deriveOpenAIJsonSchema(jsonSchema);

  return Object.freeze({
    model: openAIApiModel,
    input: createInput(request),
    store: false,
    max_output_tokens:
      request.limits.maxOutputTokens,
    reasoning: Object.freeze({
      effort: options.reasoningEffort,
    }),
    text: Object.freeze({
      verbosity: options.textVerbosity,
      format: Object.freeze({
        type: "json_schema",
        name:
          createOpenAIJsonSchemaName(
            request.outputSchema,
          ),
        strict: true,
        schema,
      }),
    }),
  });
}

function isAbortError(
  error: unknown,
): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "AbortError"
  );
}

async function executeTransport(
  transport: OpenAIHttpTransport,
  endpoint: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller =
    new AbortController();

  const requestInit: RequestInit = {
    ...init,
    signal: controller.signal,
  };

  let timeoutHandle:
    | ReturnType<typeof setTimeout>
    | undefined;

  const timeoutPromise =
    new Promise<never>(
      (_resolve, reject) => {
        timeoutHandle = setTimeout(() => {
          controller.abort();
          reject(
            new OpenAITimeoutSignal(),
          );
        }, timeoutMs);
      },
    );

  try {
    return await Promise.race([
      transport(endpoint, requestInit),
      timeoutPromise,
    ]);
  }
  catch (error) {
    if (
      error instanceof
        OpenAITimeoutSignal ||
      isAbortError(error)
    ) {
      throw providerError(
        "UNKNOWN_RESULT",
        "OPENAI_REQUEST_TIMEOUT",
        "The OpenAI request timed out and its external result is unknown.",
      );
    }

    if (error instanceof LLMProviderError) {
      throw error;
    }

    throw providerError(
      "UNKNOWN_RESULT",
      "OPENAI_NETWORK_ERROR",
      "The OpenAI request failed before a reliable result was received.",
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
  const contentLength =
    response.headers.get(
      "content-length",
    );

  if (contentLength !== null) {
    const parsedLength =
      Number.parseInt(
        contentLength,
        10,
      );

    if (
      Number.isSafeInteger(
        parsedLength,
      ) &&
      parsedLength > maximumBytes
    ) {
      throw providerError(
        "UNKNOWN_RESULT",
        "OPENAI_RESPONSE_TOO_LARGE",
        "The OpenAI response exceeded the configured byte limit.",
        {
          maximumBytes,
        },
      );
    }
  }

  if (response.body === null) {
    return "";
  }

  const reader =
    response.body.getReader();

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const item = await reader.read();

      if (item.done) {
        break;
      }

      const chunk =
        Buffer.from(item.value);

      totalBytes += chunk.byteLength;

      if (totalBytes > maximumBytes) {
        await reader.cancel();

        throw providerError(
          "UNKNOWN_RESULT",
          "OPENAI_RESPONSE_TOO_LARGE",
          "The OpenAI response exceeded the configured byte limit.",
          {
            maximumBytes,
          },
        );
      }

      chunks.push(chunk);
    }
  }
  finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks)
    .toString("utf8");
}

function retryAfterMs(
  response: Response,
): number | undefined {
  const raw =
    response.headers.get(
      "retry-after",
    );

  if (raw === null) {
    return undefined;
  }

  const seconds = Number(raw);

  if (
    Number.isFinite(seconds) &&
    seconds >= 0
  ) {
    return Math.ceil(
      seconds * 1000,
    );
  }

  const date = Date.parse(raw);

  if (Number.isNaN(date)) {
    return undefined;
  }

  return Math.max(
    0,
    date - Date.now(),
  );
}

function throwHttpFailure(
  response: Response,
): never {
  const details = {
    httpStatus: response.status,
  };

  if (
    response.status === 401 ||
    response.status === 403
  ) {
    throw providerError(
      "AUTH",
      "OPENAI_AUTH_FAILED",
      "OpenAI rejected the API credentials.",
      details,
    );
  }

  if (response.status === 429) {
    throw providerError(
      "RATE_LIMIT",
      "OPENAI_RATE_LIMITED",
      "OpenAI rate-limited the request.",
      details,
      retryAfterMs(response),
    );
  }

  if (
    response.status === 400 ||
    response.status === 422
  ) {
    throw providerError(
      "VALIDATION",
      "OPENAI_REQUEST_REJECTED",
      "OpenAI rejected the request contract.",
      details,
    );
  }

  if (
    response.status === 408 ||
    response.status === 409 ||
    response.status >= 500
  ) {
    throw providerError(
      "TRANSIENT",
      "OPENAI_SERVICE_UNAVAILABLE",
      "OpenAI returned a transient HTTP failure.",
      details,
      retryAfterMs(response),
    );
  }

  throw providerError(
    "PERMANENT",
    "OPENAI_HTTP_ERROR",
    "OpenAI rejected the request with a permanent HTTP failure.",
    details,
  );
}

function isRecord(
  value: unknown,
): value is Readonly<
  Record<string, unknown>
> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function recordValue(
  value: unknown,
  code: string,
  message: string,
): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) {
    throw providerError(
      "UNKNOWN_RESULT",
      code,
      message,
    );
  }

  return value;
}

function parseJsonRecord(
  body: string,
): Readonly<Record<string, unknown>> {
  if (body.trim() === "") {
    throw providerError(
      "UNKNOWN_RESULT",
      "OPENAI_RESPONSE_EMPTY",
      "OpenAI returned an empty successful response.",
    );
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(body);
  }
  catch {
    throw providerError(
      "UNKNOWN_RESULT",
      "OPENAI_RESPONSE_INVALID_JSON",
      "OpenAI returned a successful response envelope that was not valid JSON.",
    );
  }

  return recordValue(
    parsed,
    "OPENAI_RESPONSE_INVALID",
    "The OpenAI response envelope had an invalid shape.",
  );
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
      "OPENAI_USAGE_INVALID",
      "The OpenAI response did not contain reliable token usage.",
      {
        field: name,
      },
    );
  }

  return value;
}

function boundedProviderRequestId(
  envelope:
    Readonly<Record<string, unknown>>,
): string | undefined {
  const value = envelope["id"];

  if (
    typeof value === "string" &&
    value.trim() !== "" &&
    value.length <= 128 &&
    !/[\u0000-\u001f\u007f]/u.test(
      value,
    )
  ) {
    return value;
  }

  return undefined;
}

function modelMatches(
  value: unknown,
): boolean {
  return (
    value === openAIApiModel ||
    (
      typeof value === "string" &&
      value.startsWith(
        `${openAIApiModel}-`,
      )
    )
  );
}

function throwIncompleteFailure<TOutput>(
  envelope:
    Readonly<Record<string, unknown>>,
  request: LLMGenerationRequest<TOutput>,
): never {
  const rawDetails =
    envelope["incomplete_details"];

  const reason =
    isRecord(rawDetails)
      ? rawDetails["reason"]
      : undefined;

  if (reason === "max_output_tokens") {
    throw providerError(
      "VALIDATION",
      "LLM_OUTPUT_VALIDATION_FAILED",
      "The OpenAI output ended before the structured response was complete.",
      {
        schemaName:
          request.outputSchema.name,
        schemaVersion:
          request.outputSchema.version,
        reason:
          "max_output_tokens",
      },
    );
  }

  if (reason === "content_filter") {
    throw providerError(
      "PERMANENT",
      "OPENAI_CONTENT_REJECTED",
      "OpenAI stopped the generation under its content policy.",
    );
  }

  throw providerError(
    "UNKNOWN_RESULT",
    "OPENAI_RESPONSE_INCOMPLETE",
    "OpenAI returned an incomplete response for an unsupported reason.",
  );
}

function parseGeneratedJson<TOutput>(
  text: string,
  request: LLMGenerationRequest<TOutput>,
): unknown {
  if (text.trim() === "") {
    throw providerError(
      "VALIDATION",
      "LLM_OUTPUT_VALIDATION_FAILED",
      "OpenAI did not return a non-empty structured output.",
      {
        schemaName:
          request.outputSchema.name,
        schemaVersion:
          request.outputSchema.version,
      },
    );
  }

  try {
    return JSON.parse(text);
  }
  catch {
    throw providerError(
      "VALIDATION",
      "LLM_OUTPUT_VALIDATION_FAILED",
      "OpenAI returned content that was not valid JSON.",
      {
        schemaName:
          request.outputSchema.name,
        schemaVersion:
          request.outputSchema.version,
      },
    );
  }
}

function extractGeneratedOutput<TOutput>(
  envelope:
    Readonly<Record<string, unknown>>,
  request: LLMGenerationRequest<TOutput>,
): unknown {
  const output = envelope["output"];

  if (!Array.isArray(output)) {
    throw providerError(
      "UNKNOWN_RESULT",
      "OPENAI_OUTPUT_MISSING",
      "The OpenAI response did not contain an output array.",
    );
  }

  const texts: string[] = [];

  for (const rawItem of output) {
    if (!isRecord(rawItem)) {
      continue;
    }

    if (
      rawItem["type"] !== "message"
    ) {
      continue;
    }

    const content = rawItem["content"];

    if (!Array.isArray(content)) {
      throw providerError(
        "UNKNOWN_RESULT",
        "OPENAI_MESSAGE_INVALID",
        "The OpenAI response message had an invalid content shape.",
      );
    }

    for (const rawContent of content) {
      if (!isRecord(rawContent)) {
        continue;
      }

      if (
        rawContent["type"] ===
        "refusal"
      ) {
        throw providerError(
          "PERMANENT",
          "OPENAI_CONTENT_REFUSED",
          "OpenAI refused to generate the requested output.",
        );
      }

      if (
        rawContent["type"] ===
          "output_text" &&
        typeof rawContent["text"] ===
          "string"
      ) {
        texts.push(
          rawContent["text"],
        );
      }
    }
  }

  if (texts.length === 0) {
    throw providerError(
      "UNKNOWN_RESULT",
      "OPENAI_OUTPUT_TEXT_MISSING",
      "The OpenAI response did not contain assistant output text.",
    );
  }

  return parseGeneratedJson(
    texts.join(""),
    request,
  );
}

function createResult<TOutput>(
  envelope:
    Readonly<Record<string, unknown>>,
  request: LLMGenerationRequest<TOutput>,
): LLMGenerationResult<TOutput> {
  if (
    !modelMatches(
      envelope["model"],
    )
  ) {
    throw providerError(
      "UNKNOWN_RESULT",
      "OPENAI_MODEL_MISMATCH",
      "OpenAI returned a model identity different from GPT-5.6 Luna.",
    );
  }

  const status =
    envelope["status"];

  if (status === "incomplete") {
    return throwIncompleteFailure(
      envelope,
      request,
    );
  }

  if (status === "failed") {
    throw providerError(
      "UNKNOWN_RESULT",
      "OPENAI_RESPONSE_FAILED",
      "OpenAI reported a failed response.",
    );
  }

  if (status === "cancelled") {
    throw providerError(
      "UNKNOWN_RESULT",
      "OPENAI_RESPONSE_CANCELLED",
      "OpenAI reported a cancelled response.",
    );
  }

  if (status !== "completed") {
    throw providerError(
      "UNKNOWN_RESULT",
      "OPENAI_RESPONSE_STATUS_UNSUPPORTED",
      "OpenAI returned an unsupported response status.",
    );
  }

  const usage = recordValue(
    envelope["usage"],
    "OPENAI_USAGE_MISSING",
    "The OpenAI response did not contain token usage.",
  );

  const rawOutput =
    extractGeneratedOutput(
      envelope,
      request,
    );

  const providerRequestId =
    boundedProviderRequestId(
      envelope,
    );

  return createLLMGenerationResult({
    rawOutput,
    outputSchema:
      request.outputSchema,
    usage: {
      inputTokens:
        nonNegativeTokenCount(
          "input_tokens",
          usage["input_tokens"],
        ),
      outputTokens:
        nonNegativeTokenCount(
          "output_tokens",
          usage["output_tokens"],
        ),
    },
    metadata: {
      provider:
        openAIProviderName,
      model:
        openAILogicalModel,
      ...(providerRequestId === undefined
        ? {}
        : {
            providerRequestId,
          }),
    },
  });
}

export class OpenAILLMProvider
  implements LLMProvider {
  private readonly options:
    CanonicalOpenAILLMProviderOptions;

  public constructor(
    options: OpenAILLMProviderOptions,
  ) {
    this.options =
      canonicalOptions(options);
  }

  /**
   * Authenticates the configured authority and proves access to the exact
   * production model without creating a Response or incurring generation.
   */
  public async checkReadiness(
    timeoutMs = 5_000,
  ): Promise<void> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
      throw new Error("OpenAI readiness timeout must be between 1 and 30000 milliseconds.");
    }
    const endpoint = new URL(this.options.endpoint);
    endpoint.pathname = `/v1/models/${encodeURIComponent(openAIApiModel)}`;
    endpoint.search = "";
    endpoint.hash = "";
    const response = await executeTransport(
      this.options.transport,
      endpoint.toString(),
      {
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${this.options.apiKey}`,
        },
      },
      timeoutMs,
    );
    const body = await readBoundedResponseText(
      response,
      Math.min(this.options.maximumResponseBytes, 65_536),
    );
    if (!response.ok) throwHttpFailure(response);
    const model = parseJsonRecord(body);
    if (model["object"] !== "model" || model["id"] !== openAIApiModel) {
      throw providerError(
        "PERMANENT",
        "OPENAI_READINESS_MODEL_MISMATCH",
        "OpenAI readiness did not attest the configured production model.",
      );
    }
  }

  public async generate<TOutput>(
    request: LLMGenerationRequest<TOutput>,
  ): Promise<
    LLMGenerationResult<TOutput>
  > {
    const payload =
      createRequestPayload(
        request,
        this.options,
      );

    const response =
      await executeTransport(
        this.options.transport,
        this.options.endpoint,
        {
          method: "POST",
          headers: {
            accept: "application/json",
            authorization:
              `Bearer ${this.options.apiKey}`,
            "content-type":
              "application/json",
          },
          body:
            JSON.stringify(payload),
        },
        request.limits.timeoutMs,
      );

    const body =
      await readBoundedResponseText(
        response,
        this.options
          .maximumResponseBytes,
      );

    if (!response.ok) {
      return throwHttpFailure(
        response,
      );
    }

    return createResult(
      parseJsonRecord(body),
      request,
    );
  }
}

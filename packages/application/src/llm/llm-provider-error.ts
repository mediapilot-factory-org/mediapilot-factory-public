export const llmProviderErrorClassifications =
  Object.freeze([
    "TRANSIENT",
    "RATE_LIMIT",
    "AUTH",
    "VALIDATION",
    "PERMANENT",
    "UNKNOWN_RESULT",
  ] as const);

export type LLMProviderErrorClassification =
  (typeof llmProviderErrorClassifications)[number];

export type LLMProviderFailureDetailValue =
  | string
  | number
  | boolean
  | null
  | readonly LLMProviderFailureDetailValue[]
  | Readonly<{
      [key: string]: LLMProviderFailureDetailValue;
    }>;

export type LLMProviderFailureDetails = Readonly<
  Record<string, LLMProviderFailureDetailValue>
>;

export interface LLMProviderFailure {
  readonly classification:
    LLMProviderErrorClassification;
  readonly code: string;
  readonly message: string;
  readonly details?: LLMProviderFailureDetails;
  readonly retryAfterMs?: number;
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

function assertClassification(
  classification: LLMProviderErrorClassification,
): void {
  if (
    !llmProviderErrorClassifications.includes(
      classification,
    )
  ) {
    throw new Error(
      "failure.classification must be a supported LLM provider error classification",
    );
  }
}

function normalizeDetailValue(
  value: unknown,
): LLMProviderFailureDetailValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(
        "failure.details must contain only finite numbers",
      );
    }

    return value;
  }

  if (Array.isArray(value)) {
    return Object.freeze(
      value.map((item: unknown) =>
        normalizeDetailValue(item),
      ),
    );
  }

  if (
    typeof value !== "object" ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new Error(
      "failure.details must contain only plain JSON-compatible values",
    );
  }

  const entries: Array<
    readonly [string, LLMProviderFailureDetailValue]
  > = Object.entries(value).map(
    ([key, child]): readonly [
      string,
      LLMProviderFailureDetailValue,
    ] => [key, normalizeDetailValue(child)],
  );

  return Object.freeze(Object.fromEntries(entries));
}

function normalizeDetails(
  details: LLMProviderFailureDetails,
): LLMProviderFailureDetails {
  if (
    typeof details !== "object" ||
    details === null ||
    Array.isArray(details) ||
    Object.getPrototypeOf(details) !== Object.prototype
  ) {
    throw new Error(
      "failure.details must be an object",
    );
  }

  const entries: Array<
    readonly [string, LLMProviderFailureDetailValue]
  > = Object.entries(details).map(
    ([key, value]): readonly [
      string,
      LLMProviderFailureDetailValue,
    ] => [key, normalizeDetailValue(value)],
  );

  return Object.freeze(Object.fromEntries(entries));
}

export class LLMProviderError extends Error {
  public readonly classification:
    LLMProviderErrorClassification;

  public readonly code: string;
  public readonly details?: LLMProviderFailureDetails;
  public readonly retryAfterMs?: number;

  public constructor(failure: LLMProviderFailure) {
    assertClassification(failure.classification);
    assertNonBlank("failure.code", failure.code);
    assertNonBlank("failure.message", failure.message);

    if (
      failure.retryAfterMs !== undefined &&
      (
        !Number.isInteger(failure.retryAfterMs) ||
        failure.retryAfterMs < 0
      )
    ) {
      throw new Error(
        "failure.retryAfterMs must be a non-negative integer",
      );
    }

    super(failure.message);
    Object.setPrototypeOf(this, new.target.prototype);

    this.name = "LLMProviderError";
    this.classification = failure.classification;
    this.code = failure.code;

    if (failure.details !== undefined) {
      this.details = normalizeDetails(failure.details);
    }

    if (failure.retryAfterMs !== undefined) {
      this.retryAfterMs = failure.retryAfterMs;
    }
  }
}

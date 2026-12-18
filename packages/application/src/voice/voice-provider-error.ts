export const voiceProviderErrorClassifications =
  Object.freeze([
    "TRANSIENT",
    "RATE_LIMIT",
    "AUTH",
    "VALIDATION",
    "PERMANENT",
    "UNKNOWN_RESULT",
  ] as const);

export type VoiceProviderErrorClassification =
  (typeof voiceProviderErrorClassifications)[number];

export type VoiceProviderFailureDetailValue =
  | string
  | number
  | boolean
  | null
  | readonly VoiceProviderFailureDetailValue[]
  | Readonly<{
      [key: string]: VoiceProviderFailureDetailValue;
    }>;

export type VoiceProviderFailureDetails = Readonly<
  Record<string, VoiceProviderFailureDetailValue>
>;

export interface VoiceProviderFailure {
  readonly classification:
    VoiceProviderErrorClassification;
  readonly code: string;
  readonly message: string;
  readonly details?: VoiceProviderFailureDetails;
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
  classification: VoiceProviderErrorClassification,
): void {
  if (
    !voiceProviderErrorClassifications.includes(
      classification,
    )
  ) {
    throw new Error(
      "failure.classification must be a supported Voice provider error classification",
    );
  }
}

function normalizeDetailValue(
  value: unknown,
): VoiceProviderFailureDetailValue {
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
    readonly [string, VoiceProviderFailureDetailValue]
  > = Object.entries(value).map(
    ([key, child]): readonly [
      string,
      VoiceProviderFailureDetailValue,
    ] => [key, normalizeDetailValue(child)],
  );

  return Object.freeze(Object.fromEntries(entries));
}

function normalizeDetails(
  details: VoiceProviderFailureDetails,
): VoiceProviderFailureDetails {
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
    readonly [string, VoiceProviderFailureDetailValue]
  > = Object.entries(details).map(
    ([key, value]): readonly [
      string,
      VoiceProviderFailureDetailValue,
    ] => [key, normalizeDetailValue(value)],
  );

  return Object.freeze(Object.fromEntries(entries));
}

export class VoiceProviderError extends Error {
  public readonly classification:
    VoiceProviderErrorClassification;

  public readonly code: string;
  public readonly details?: VoiceProviderFailureDetails;
  public readonly retryAfterMs?: number;

  public constructor(failure: VoiceProviderFailure) {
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

    this.name = "VoiceProviderError";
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
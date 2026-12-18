export const stepErrorClassifications = [
  "TRANSIENT",
  "PERMANENT",
] as const;

export type StepErrorClassification =
  (typeof stepErrorClassifications)[number];

export type StepFailureDetails = Readonly<
  Record<string, unknown>
>;

export interface StepFailure {
  classification: StepErrorClassification;
  code: string;
  message: string;
  details?: StepFailureDetails;
  retryAfterMs?: number;
}

export class StepExecutionError extends Error {
  public readonly classification:
    StepErrorClassification;

  public readonly code: string;
  public readonly details?: StepFailureDetails;
  public readonly retryAfterMs?: number;

  public constructor(failure: StepFailure) {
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
    this.name = "StepExecutionError";
    this.classification = failure.classification;
    this.code = failure.code;

    if (failure.details !== undefined) {
      this.details = failure.details;
    }

    if (failure.retryAfterMs !== undefined) {
      this.retryAfterMs = failure.retryAfterMs;
    }
  }
}

export interface DecideStepRetryInput {
  attemptNumber: number;
  maxAttempts: number;
  failure: StepFailure;
}

export type StepRetryDecision =
  | {
      outcome: "RETRY";
      delayMs: number;
    }
  | {
      outcome: "FAIL";
      reason: "PERMANENT" | "ATTEMPTS_EXHAUSTED";
    };

export interface StepRetryPolicyOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  random?: () => number;
}

const DEFAULT_BASE_DELAY_MS = 1_000;
const DEFAULT_MAX_DELAY_MS = 60_000;
const DEFAULT_JITTER_RATIO = 0.2;

function assertNonBlank(
  name: string,
  value: string,
): void {
  if (value.trim() === "") {
    throw new Error(`${name} must not be blank`);
  }
}

function assertPositiveInteger(
  name: string,
  value: number,
): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(
      `${name} must be a positive integer`,
    );
  }
}

function assertRatio(
  name: string,
  value: number,
): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(
      `${name} must be between zero and one`,
    );
  }
}

export function classifyStepExecutionError(
  error: unknown,
): StepFailure {
  if (error instanceof StepExecutionError) {
    return {
      classification: error.classification,
      code: error.code,
      message: error.message,
      ...(error.details !== undefined
        ? { details: error.details }
        : {}),
      ...(error.retryAfterMs !== undefined
        ? { retryAfterMs: error.retryAfterMs }
        : {}),
    };
  }

  return {
    classification: "PERMANENT",
    code: "MPF-WORKER-UNCLASSIFIED",
    message:
      error instanceof Error
        ? error.message
        : "The step handler failed with an unclassified value.",
  };
}

export class StepRetryPolicy {
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly jitterRatio: number;
  private readonly random: () => number;

  public constructor(
    options: StepRetryPolicyOptions = {},
  ) {
    this.baseDelayMs =
      options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
    this.maxDelayMs =
      options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
    this.jitterRatio =
      options.jitterRatio ?? DEFAULT_JITTER_RATIO;
    this.random = options.random ?? Math.random;

    assertPositiveInteger(
      "baseDelayMs",
      this.baseDelayMs,
    );
    assertPositiveInteger(
      "maxDelayMs",
      this.maxDelayMs,
    );
    assertRatio("jitterRatio", this.jitterRatio);

    if (this.baseDelayMs > this.maxDelayMs) {
      throw new Error(
        "baseDelayMs must not exceed maxDelayMs",
      );
    }
  }

  public decide(
    input: DecideStepRetryInput,
  ): StepRetryDecision {
    assertPositiveInteger(
      "attemptNumber",
      input.attemptNumber,
    );
    assertPositiveInteger(
      "maxAttempts",
      input.maxAttempts,
    );

    if (input.attemptNumber > input.maxAttempts) {
      throw new Error(
        "attemptNumber must not exceed maxAttempts",
      );
    }

    assertNonBlank("failure.code", input.failure.code);
    assertNonBlank("failure.message", input.failure.message);

    if (
      input.failure.retryAfterMs !== undefined &&
      (
        !Number.isInteger(input.failure.retryAfterMs) ||
        input.failure.retryAfterMs < 0
      )
    ) {
      throw new Error(
        "failure.retryAfterMs must be a non-negative integer",
      );
    }

    if (input.failure.classification === "PERMANENT") {
      return {
        outcome: "FAIL",
        reason: "PERMANENT",
      };
    }

    if (input.attemptNumber >= input.maxAttempts) {
      return {
        outcome: "FAIL",
        reason: "ATTEMPTS_EXHAUSTED",
      };
    }

    const exponent = Math.min(
      input.attemptNumber - 1,
      52,
    );
    const exponentialDelay = Math.min(
      this.maxDelayMs,
      this.baseDelayMs * (2 ** exponent),
    );
    const randomValue = this.random();

    if (
      !Number.isFinite(randomValue) ||
      randomValue < 0 ||
      randomValue >= 1
    ) {
      throw new Error(
        "random must return a number from zero inclusive to one exclusive",
      );
    }

    const minimumJitteredDelay =
      exponentialDelay * (1 - this.jitterRatio);
    const jitteredDelay = Math.round(
      minimumJitteredDelay +
        (
          exponentialDelay -
          minimumJitteredDelay
        ) * randomValue,
    );
    const requestedDelay =
      input.failure.retryAfterMs ?? 0;

    return {
      outcome: "RETRY",
      delayMs: Math.min(
        this.maxDelayMs,
        Math.max(jitteredDelay, requestedDelay),
      ),
    };
  }
}

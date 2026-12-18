import { createHash } from "node:crypto";

export const JOB_IDENTITY_V1_PREFIX = "mpj-v1-";

export interface JobIdentityV1Input {
  queueName: string;
  jobType: string;
  stepRunId: string;
  idempotencyKey: string;
  attemptNumber: number;
}

function assertNonBlank(
  name: string,
  value: string,
): void {
  if (value.trim() === "") {
    throw new Error(`${name} must not be blank`);
  }
}

function validateInput(
  input: JobIdentityV1Input,
): void {
  assertNonBlank("queueName", input.queueName);
  assertNonBlank("jobType", input.jobType);
  assertNonBlank("stepRunId", input.stepRunId);
  assertNonBlank(
    "idempotencyKey",
    input.idempotencyKey,
  );

  if (
    !Number.isSafeInteger(input.attemptNumber) ||
    input.attemptNumber < 1
  ) {
    throw new Error(
      "attemptNumber must be a positive safe integer",
    );
  }
}

function canonicalize(
  input: JobIdentityV1Input,
): string {
  validateInput(input);

  return JSON.stringify([
    input.queueName,
    input.jobType,
    input.stepRunId,
    input.idempotencyKey,
    input.attemptNumber,
  ]);
}

function derive(
  input: JobIdentityV1Input,
): string {
  return JOB_IDENTITY_V1_PREFIX +
    createHash("sha256")
      .update(canonicalize(input), "utf8")
      .digest("hex");
}

function matches(
  jobId: string,
  input: JobIdentityV1Input,
): boolean {
  try {
    return jobId === derive(input);
  } catch {
    return false;
  }
}

export const JobIdentityV1 = Object.freeze({
  canonicalize,
  derive,
  matches,
});

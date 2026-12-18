import assert from "node:assert/strict";
import test from "node:test";

import {
  GenerateAudioMasterError,
  GenerateAudioMasterStepHandler,
  StepExecutionError,
  generateAudioMasterRecoveryPolicy,
  generateAudioMasterStepKey,
  type ClaimedStepRun,
  type GenerateAudioMasterInput,
  type GenerateAudioMasterResult,
} from "../../src/index.js";

const ids = Object.freeze({
  workspaceId: "92000000-0000-4000-8000-000000000001",
  productionRunId:
    "92000000-0000-4000-8000-000000000002",
  workflowRunId:
    "92000000-0000-4000-8000-000000000003",
  stepRunId: "92000000-0000-4000-8000-000000000004",
  scriptVersionId:
    "92000000-0000-4000-8000-000000000005",
  correlationId:
    "92000000-0000-4000-8000-000000000006",
});

function claimedStepRun(
  overrides: Partial<ClaimedStepRun> = {},
): ClaimedStepRun {
  return {
    id: ids.stepRunId,
    workflowRunId: ids.workflowRunId,
    stepKey: generateAudioMasterStepKey,
    status: "RUNNING",
    attemptCount: 2,
    maxAttempts: 4,
    manualRetryCount: 0,
    manualRetry: false,
    leaseOwner: "worker-a",
    leaseExpiresAt: new Date("2030-01-01T00:00:30Z"),
    inputRef: {
      workspaceId: ids.workspaceId,
      productionRunId: ids.productionRunId,
      scriptVersionId: ids.scriptVersionId,
      correlationId: ids.correlationId,
    },
    version: 3,
    jobAttemptId:
      "92000000-0000-4000-8000-000000000007",
    ...overrides,
  };
}

const stableResult: GenerateAudioMasterResult =
  Object.freeze({
    artifactId: "artifact-id",
    generationId: "generation-id",
    generationKey: "generation-key",
    objectKey: "audio/object.wav",
    manifestSha256: "a".repeat(64),
    audioSha256: "b".repeat(64),
    durationMs: 101,
    audioDurationMs: 101,
    timingId: "timing-id",
    timingHash: "c".repeat(64),
    provenance: "SEGMENT_ESTIMATE",
    audioQualityAssessmentId: "assessment-id",
    audioQualityAssessmentHash: "d".repeat(64),
    audioQualityPolicyHash: "e".repeat(64),
    audioQualityDecision: "PASS",
    requiresReview: false,
    sizeBytes: 4_846,
    disposition: "CREATED",
  });

function handlerWith(
  execute: (
    input: GenerateAudioMasterInput,
  ) => Promise<GenerateAudioMasterResult>,
): GenerateAudioMasterStepHandler {
  return new GenerateAudioMasterStepHandler(
    { execute },
    {
      maxInputCharacters: 5_000,
      maxAudioBytes: 2_000_000,
      timeoutMs: 30_000,
      leaseDurationMs: 60_000,
    },
  );
}

test("maps the claimed media.generate_voice context to the use case and returns bounded output", async () => {
  let received: GenerateAudioMasterInput | undefined;
  const handler = handlerWith(async (input) => {
    received = input;
    return stableResult;
  });

  const result = await handler.execute({
    stepRun: claimedStepRun(),
    signal: new AbortController().signal,
  });

  assert.deepEqual(received, {
    workspaceId: ids.workspaceId,
    productionRunId: ids.productionRunId,
    workflowRunId: ids.workflowRunId,
    stepRunId: ids.stepRunId,
    scriptVersionId: ids.scriptVersionId,
    correlationId: ids.correlationId,
    attemptNumber: 2,
    leaseOwner: "worker-a",
    limits: {
      maxInputCharacters: 5_000,
      maxAudioBytes: 2_000_000,
      timeoutMs: 30_000,
      leaseDurationMs: 60_000,
      maxAttempts: 4,
    },
  });
  assert.deepEqual(result.outputRef, stableResult);
  assert.equal(
    Object.hasOwn(result.outputRef, "audioBytes"),
    false,
  );
  assert.equal(handler.stepKey, "media.generate_voice");
  assert.equal(
    handler.recoveryPolicy,
    "RECONCILE_BEFORE_REPLAY",
  );
});

test("rejects an incompatible step key or incomplete bounded input before invoking the use case", async () => {
  let calls = 0;
  const handler = handlerWith(async () => {
    calls += 1;
    return stableResult;
  });

  await assert.rejects(
    handler.execute({
      stepRun: claimedStepRun({ stepKey: "media.render" }),
      signal: new AbortController().signal,
    }),
    (error: unknown) =>
      error instanceof StepExecutionError &&
      error.code === "AUDIO_MASTER_STEP_KEY_MISMATCH" &&
      error.classification === "PERMANENT",
  );

  await assert.rejects(
    handler.execute({
      stepRun: claimedStepRun({
        inputRef: {
          workspaceId: ids.workspaceId,
        },
      }),
      signal: new AbortController().signal,
    }),
    (error: unknown) =>
      error instanceof StepExecutionError &&
      error.code === "AUDIO_MASTER_STEP_INPUT_INVALID",
  );
  assert.equal(calls, 0);
});

test("maps stable retry and reconciliation semantics without leaking provider data", async () => {
  const handler = handlerWith(async () => {
    throw new GenerateAudioMasterError({
      code: "AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT",
      message: "External result requires reconciliation.",
      retryable: false,
      reconcileBeforeReplay: true,
    });
  });

  await assert.rejects(
    handler.execute({
      stepRun: claimedStepRun(),
      signal: new AbortController().signal,
    }),
    (error: unknown) => {
      assert.ok(error instanceof StepExecutionError);
      assert.equal(
        error.code,
        "AUDIO_MASTER_PROVIDER_UNKNOWN_RESULT",
      );
      assert.equal(error.classification, "PERMANENT");
      assert.deepEqual(error.details, {
        recoveryPolicy:
          generateAudioMasterRecoveryPolicy,
      });
      assert.equal(
        JSON.stringify(error).includes("credential"),
        false,
      );
      return true;
    },
  );
});

test("preserves NARRATIVE_TIMING_INVALID as a permanent step error", async () => {
  const handler = handlerWith(async () => {
    throw new GenerateAudioMasterError({
      code: "NARRATIVE_TIMING_INVALID",
      message: "Prepared SSML diverges from the ScriptVersion.",
    });
  });

  await assert.rejects(
    handler.execute({
      stepRun: claimedStepRun(),
      signal: new AbortController().signal,
    }),
    (error: unknown) =>
      error instanceof StepExecutionError &&
      error.code === "NARRATIVE_TIMING_INVALID" &&
      error.classification === "PERMANENT",
  );
});

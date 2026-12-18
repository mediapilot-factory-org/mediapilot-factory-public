import assert from "node:assert/strict";
import test from "node:test";

import {
  STEP_JOB_CONTRACT_VERSION,
  assertStepJobV1,
  createStepJobV1,
  type StepJobV1,
} from "../src/index.js";

test(
  "StepJobV1 exposes the required versioned minimal fields",
  () => {
    const job: StepJobV1 = createStepJobV1({
      queueName: "editorial",
      jobType: "WorkflowStep.v1",
      stepKey: "editorial.generate_script",
      workspaceId: "workspace-1",
      workflowRunId: "workflow-run-1",
      stepRunId: "step-run-1",
      resourceId: "story-1",
      attemptNumber: 1,
      correlationId: "correlation-1",
      idempotencyKey: "script:story-1",
    });

    assert.deepEqual(Object.keys(job), [
      "contractVersion",
      "jobType",
      "stepKey",
      "workspaceId",
      "workflowRunId",
      "stepRunId",
      "resourceId",
      "attemptNumber",
      "correlationId",
      "idempotencyKey",
      "jobId",
    ]);
    assert.equal(job.contractVersion, 1);
    assert.match(job.jobId, /^mpj-v1-[a-f0-9]{64}$/);
  },
);

test(
  "StepJobV1 validation rejects malformed envelopes and forged identities",
  () => {
    const queueName = "mediapilot-steps";
    const stepJob = createStepJobV1({
      queueName,
      jobType: "editorial.generate_script",
      stepKey: "editorial.generate_script",
      workspaceId: "workspace-1",
      workflowRunId: "workflow-run-1",
      stepRunId: "step-run-1",
      resourceId: "resource-1",
      attemptNumber: 1,
      correlationId: "correlation-1",
      idempotencyKey: "step:step-run-1",
    });

    assert.deepEqual(
      assertStepJobV1(stepJob, queueName),
      stepJob,
    );

    assert.throws(
      () =>
        assertStepJobV1(
          { ...stepJob, unexpected: true },
          queueName,
        ),
      /exactly the versioned minimal fields/,
    );

    assert.throws(
      () =>
        assertStepJobV1(
          {
            ...stepJob,
            jobId: `mpj-v1-${"0".repeat(64)}`,
          },
          queueName,
        ),
      /does not match its deterministic identity/,
    );
  },
);

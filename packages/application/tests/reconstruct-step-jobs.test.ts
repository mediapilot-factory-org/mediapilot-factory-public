import assert from "node:assert/strict";
import test from "node:test";

import {
  ReconstructStepJobs,
  type PersistQueuedStepJobInput,
  type PersistQueuedStepJobResult,
  type ReconstructibleStepJob,
  type StepJobRecoveryPublisher,
  type StepJobRecoveryRepository,
} from "../src/index.js";

const now =
  new Date("2026-07-21T10:00:00.000Z");

const jobs: readonly ReconstructibleStepJob[] = [
  {
    jobAttemptId: "attempt-1",
    jobId: "job-1",
    queueName: "editorial",
    jobPayload: {
      contractVersion: 1,
      jobId: "job-1",
    },
    reason: "QUEUED_ATTEMPT",
  },
  {
    jobAttemptId: "attempt-2",
    jobId: "job-2",
    queueName: "render",
    jobPayload: {
      contractVersion: 1,
      jobId: "job-2",
    },
    reason: "EXPIRED_ACTIVE_ATTEMPT",
  },
];

test(
  "reconstruction publishes a bounded batch and reports failures",
  async () => {
    let receivedBatchSize = 0;
    let receivedNow: Date | null = null;

    const repository: StepJobRecoveryRepository = {
      async persistQueued(
        _input: PersistQueuedStepJobInput,
      ): Promise<PersistQueuedStepJobResult> {
        throw new Error("Not used by this test");
      },

      async listReconstructible(input) {
        receivedBatchSize = input.batchSize;
        receivedNow = input.now;
        return jobs;
      },
    };

    const published: string[] = [];

    const publisher: StepJobRecoveryPublisher = {
      async publish(job) {
        published.push(job.jobId);

        if (job.jobId === "job-2") {
          throw new Error("Redis unavailable");
        }
      },
    };

    const useCase =
      new ReconstructStepJobs(
        repository,
        publisher,
      );

    const result = await useCase.execute({
      batchSize: 25,
      now,
    });

    assert.equal(receivedBatchSize, 25);
    assert.equal(receivedNow, now);

    assert.deepEqual(published, [
      "job-1",
      "job-2",
    ]);

    assert.deepEqual(result, {
      selectedCount: 2,
      publishedCount: 1,
      deferredCount: 0,
      failedCount: 1,
    });
  },
);

test(
  "reconstruction leaves deferred work PostgreSQL-authoritative for a later poll",
  async () => {
    const repository: StepJobRecoveryRepository = {
      async persistQueued() {
        throw new Error("Not used by this test");
      },

      async listReconstructible() {
        return jobs;
      },
    };
    let pressured = true;
    const published: string[] = [];
    const publisher: StepJobRecoveryPublisher = {
      async publish(job) {
        if (pressured) {
          return "DEFERRED";
        }

        published.push(job.jobId);
        return "PUBLISHED";
      },
    };
    const useCase = new ReconstructStepJobs(
      repository,
      publisher,
    );

    assert.deepEqual(
      await useCase.execute({ batchSize: 1, now }),
      {
        selectedCount: 2,
        publishedCount: 0,
        deferredCount: 2,
        failedCount: 0,
      },
    );
    assert.deepEqual(published, []);

    pressured = false;

    assert.deepEqual(
      await useCase.execute({ batchSize: 1, now }),
      {
        selectedCount: 2,
        publishedCount: 2,
        deferredCount: 0,
        failedCount: 0,
      },
    );
    assert.deepEqual(
      published,
      ["job-1", "job-2"],
    );
  },
);

test(
  "reconstruction rejects an invalid batch size",
  async () => {
    const repository: StepJobRecoveryRepository = {
      async persistQueued() {
        throw new Error("Not used by this test");
      },

      async listReconstructible() {
        throw new Error(
          "Repository must not be called",
        );
      },
    };

    const publisher: StepJobRecoveryPublisher = {
      async publish() {
        throw new Error(
          "Publisher must not be called",
        );
      },
    };

    const useCase =
      new ReconstructStepJobs(
        repository,
        publisher,
      );

    await assert.rejects(
      useCase.execute({
        batchSize: 0,
        now,
      }),
      /batchSize must be a positive integer/,
    );
  },
);

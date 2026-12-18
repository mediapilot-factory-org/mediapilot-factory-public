import type {
  StepJobRecoveryPublisher,
} from "./step-job-recovery.publisher.js";
import type {
  StepJobRecoveryRepository,
} from "./step-job-recovery.repository.js";

export interface ReconstructStepJobsInput {
  batchSize: number;
  now: Date;
}

export interface ReconstructStepJobsResult {
  selectedCount: number;
  publishedCount: number;
  deferredCount: number;
  failedCount: number;
}

function validateInput(
  input: ReconstructStepJobsInput,
): void {
  if (
    !Number.isInteger(input.batchSize) ||
    input.batchSize < 1
  ) {
    throw new Error(
      "batchSize must be a positive integer",
    );
  }

  if (
    !(input.now instanceof Date) ||
    Number.isNaN(input.now.getTime())
  ) {
    throw new Error("now must be a valid Date");
  }
}

export class ReconstructStepJobs {
  public constructor(
    private readonly repository:
      StepJobRecoveryRepository,
    private readonly publisher:
      StepJobRecoveryPublisher,
  ) {}

  public async execute(
    input: ReconstructStepJobsInput,
  ): Promise<ReconstructStepJobsResult> {
    validateInput(input);

    const jobs =
      await this.repository.listReconstructible({
        batchSize: input.batchSize,
        now: input.now,
      });

    let publishedCount = 0;
    let deferredCount = 0;
    let failedCount = 0;

    for (
      const [index, job]
      of jobs.entries()
    ) {
      try {
        const publication =
          await this.publisher.publish(job);

        if (publication === "DEFERRED") {
          deferredCount +=
            jobs.length - index;
          break;
        }
        else {
          publishedCount += 1;
        }
      } catch {
        failedCount += 1;
      }
    }

    return {
      selectedCount: jobs.length,
      publishedCount,
      deferredCount,
      failedCount,
    };
  }
}

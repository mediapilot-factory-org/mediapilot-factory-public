import {
  OUTBOX_QUEUE_NAME,
  STORY_APPROVED_V1_JOB_NAME,
  type StoryApprovedV1Job,
} from "@mediapilot/contracts";
import {
  Worker,
  type ConnectionOptions,
} from "bullmq";

import type {
  StoryApprovedKickoffProcessor,
} from "../story-approved/story-approved-kickoff.processor.js";

export interface BullMqStoryApprovedConsumerOptions {
  readonly connection: ConnectionOptions;
  readonly concurrency?: number;
}

export class BullMqStoryApprovedConsumer {
  private readonly worker:
    Worker<StoryApprovedV1Job, void, string>;
  private started = false;
  private runFailure: unknown = null;

  public constructor(
    processor: StoryApprovedKickoffProcessor,
    options: BullMqStoryApprovedConsumerOptions,
  ) {
    this.worker =
      new Worker<StoryApprovedV1Job, void, string>(
        OUTBOX_QUEUE_NAME,
        async (job): Promise<void> => {
          if (
            job.opts.attempts !== undefined &&
            job.opts.attempts !== 1
          ) {
            throw new Error(
              "StoryApproved.v1 BullMQ jobs must use attempts=1.",
            );
          }

          if (job.name !== STORY_APPROVED_V1_JOB_NAME) {
            throw new Error(
              `Unsupported Outbox job name: ${job.name}`,
            );
          }

          await processor.process(job.name, job.data);
        },
        {
          connection: options.connection,
          concurrency: options.concurrency ?? 4,
          autorun: false,
        },
      );
  }

  public async start(): Promise<void> {
    if (this.started) return;
    const run = this.worker.run();
    void run.catch((error) => {
      this.runFailure = error;
    });
    await this.checkReadiness();
    this.started = true;
  }

  public async checkReadiness(): Promise<void> {
    await this.worker.waitUntilReady();
    if (this.runFailure !== null) {
      throw this.runFailure;
    }
  }

  public isStarted(): boolean {
    return this.started;
  }

  public async close(): Promise<void> {
    await this.worker.close();
    this.started = false;
  }
}

import {
  ExecuteStepJob,
  PRE_S11_STEP_QUEUE_NAME,
  type ExecuteStepJobInput,
  type ExecuteStepJobOptions,
  type ExecuteStepJobResult,
  type StepHandler,
  type StepWorkerRepository,
} from "@mediapilot/application";
import {
  assertStepJobV1,
  type StepJobV1,
} from "@mediapilot/contracts";
import {
  Worker,
  type ConnectionOptions,
  type JobsOptions,
} from "bullmq";

export interface StepJobHandlerRegistration {
  readonly jobType: string;
  readonly stepKey: string;
  readonly handler: StepHandler;
}

export class UnsupportedStepJobHandlerError extends Error {
  public readonly code =
    "STEP_JOB_HANDLER_UNSUPPORTED" as const;

  public constructor(
    jobType: string,
    stepKey: string,
  ) {
    super(
      `No production StepJob handler is registered for ${jobType}/${stepKey}.`,
    );
    this.name = "UnsupportedStepJobHandlerError";
  }
}

function assertNonBlank(
  name: string,
  value: string,
): void {
  if (value.trim() === "") {
    throw new Error(`${name} must not be blank.`);
  }
}

function handlerKey(
  jobType: string,
  stepKey: string,
): string {
  return `${jobType}\u0000${stepKey}`;
}

/**
 * Explicit registry boundary for production handlers.
 *
 * An absent registration is deliberately an error; this ticket must not
 * manufacture a no-op handler for the S10BIS-011 through S10BIS-014 work.
 */
export class StepJobHandlerRegistry {
  private readonly handlers =
    new Map<string, StepHandler>();

  public constructor(
    registrations: readonly StepJobHandlerRegistration[],
  ) {
    for (const registration of registrations) {
      assertNonBlank("jobType", registration.jobType);
      assertNonBlank("stepKey", registration.stepKey);

      const key = handlerKey(
        registration.jobType,
        registration.stepKey,
      );

      if (this.handlers.has(key)) {
        throw new Error(
          `A StepJob handler is already registered for ${registration.jobType}/${registration.stepKey}.`,
        );
      }

      this.handlers.set(key, registration.handler);
    }
  }

  public resolve(
    jobType: string,
    stepKey: string,
  ): StepHandler {
    const handler = this.handlers.get(
      handlerKey(jobType, stepKey),
    );

    if (!handler) {
      throw new UnsupportedStepJobHandlerError(
        jobType,
        stepKey,
      );
    }

    return handler;
  }
}

export interface StepJobExecutor {
  execute(
    input: ExecuteStepJobInput,
  ): Promise<ExecuteStepJobResult>;
}

export interface StepJobExecutorFactory {
  create(handler: StepHandler): StepJobExecutor;
}

/**
 * Keeps ExecuteStepJob as the single owner of claims, leases, heartbeats,
 * completion and PostgreSQL retry decisions.
 */
export class ExecuteStepJobFactory
  implements StepJobExecutorFactory {
  public constructor(
    private readonly repository: StepWorkerRepository,
    private readonly options: ExecuteStepJobOptions = {},
  ) {}

  public create(
    handler: StepHandler,
  ): ExecuteStepJob {
    return new ExecuteStepJob(
      this.repository,
      handler,
      this.options,
    );
  }
}

export interface BullMqPreS11StepJob {
  readonly name: string;
  readonly data: unknown;
  readonly id?: string;
  readonly timestamp?: number;
  readonly opts: Readonly<JobsOptions>;
  readonly queueName: string;
}

export interface BullMqPreS11StepWorkerHandle {
  close(): Promise<void>;
  run?(): Promise<void>;
  waitUntilReady?(): Promise<unknown>;
}

export type BullMqPreS11StepProcessor = (
  job: BullMqPreS11StepJob,
) => Promise<ExecuteStepJobResult>;

export interface BullMqPreS11StepWorkerFactory {
  create(
    queueName: string,
    processor: BullMqPreS11StepProcessor,
    options: {
      readonly connection: ConnectionOptions;
      readonly concurrency: number;
      readonly workerId: string;
    },
  ): BullMqPreS11StepWorkerHandle;
}

class DefaultBullMqPreS11StepWorkerFactory
  implements BullMqPreS11StepWorkerFactory {
  public create(
    queueName: string,
    processor: BullMqPreS11StepProcessor,
    options: {
      readonly connection: ConnectionOptions;
      readonly concurrency: number;
      readonly workerId: string;
    },
  ): Worker<StepJobV1, ExecuteStepJobResult, string> {
    return new Worker<
      StepJobV1,
      ExecuteStepJobResult,
      string
    >(
      queueName,
      async (job) => processor(job),
      {
        connection: options.connection,
        concurrency: options.concurrency,
        name: options.workerId,
        autorun: false,
      },
    );
  }
}

function validateTransport(
  job: BullMqPreS11StepJob,
): StepJobV1 {
  if (job.queueName !== PRE_S11_STEP_QUEUE_NAME) {
    throw new Error(
      `StepJob was received from unexpected queue ${job.queueName}.`,
    );
  }

  if (job.opts.attempts !== 1) {
    throw new Error(
      "StepJob BullMQ jobs must use explicit attempts=1.",
    );
  }

  const stepJob = assertStepJobV1(
    job.data,
    PRE_S11_STEP_QUEUE_NAME,
  );

  if (job.name !== stepJob.jobType) {
    throw new Error(
      "StepJob BullMQ job name must match payload jobType.",
    );
  }

  if (job.id !== stepJob.jobId) {
    throw new Error(
      "StepJob BullMQ job id must match payload jobId.",
    );
  }

  return stepJob;
}

export interface BullMqPreS11StepWorkerOptions {
  readonly connection: ConnectionOptions;
  readonly concurrency: number;
  readonly workerId: string;
  readonly workerFactory?: BullMqPreS11StepWorkerFactory;
  readonly now?: () => number;
  readonly onStarted?: (telemetry: Readonly<{
    queueLatencyMs?: number;
  }>) => void;
  readonly onResult?: (
    result: ExecuteStepJobResult,
    telemetry: Readonly<{ processingLatencyMs: number }>,
  ) => void;
  readonly onError?: (
    error: unknown,
    telemetry: Readonly<{ processingLatencyMs: number }>,
  ) => void;
  readonly onSettled?: () => void;
}

/**
 * The PRE-S11 transport adapter. It validates only transport invariants,
 * resolves an explicitly registered handler, and delegates every business
 * transition to ExecuteStepJob.
 */
export class BullMqPreS11StepWorker {
  private readonly worker: BullMqPreS11StepWorkerHandle;
  private readonly workerId: string;
  private readonly now: () => number;
  private readonly onStarted: BullMqPreS11StepWorkerOptions["onStarted"];
  private readonly onResult: BullMqPreS11StepWorkerOptions["onResult"];
  private readonly onError: BullMqPreS11StepWorkerOptions["onError"];
  private readonly onSettled: BullMqPreS11StepWorkerOptions["onSettled"];
  private started = false;
  private runFailure: unknown = null;

  public constructor(
    private readonly handlers: StepJobHandlerRegistry,
    private readonly executors: StepJobExecutorFactory,
    options: BullMqPreS11StepWorkerOptions,
  ) {
    assertNonBlank("workerId", options.workerId);

    if (
      !Number.isInteger(options.concurrency) ||
      options.concurrency < 1
    ) {
      throw new Error(
        "concurrency must be a positive integer.",
      );
    }

    this.workerId = options.workerId;
    this.now = options.now ?? Date.now;
    this.onStarted = options.onStarted;
    this.onResult = options.onResult;
    this.onError = options.onError;
    this.onSettled = options.onSettled;
    this.worker = (
      options.workerFactory ??
      new DefaultBullMqPreS11StepWorkerFactory()
    ).create(
      PRE_S11_STEP_QUEUE_NAME,
      async (job) => this.process(job),
      {
        connection: options.connection,
        concurrency: options.concurrency,
        workerId: options.workerId,
      },
    );
  }

  public async process(
    job: BullMqPreS11StepJob,
  ): Promise<ExecuteStepJobResult> {
    const stepJob = validateTransport(job);
    const handler = this.handlers.resolve(
      stepJob.jobType,
      stepJob.stepKey,
    );
    const startedAt = this.now();
    if (!Number.isFinite(startedAt)) {
      throw new Error("Worker clock must return a finite value.");
    }
    const queueLatencyMs = typeof job.timestamp === "number" &&
        Number.isFinite(job.timestamp)
      ? Math.max(0, startedAt - job.timestamp)
      : undefined;
    this.onStarted?.({
      ...(queueLatencyMs === undefined ? {} : { queueLatencyMs }),
    });

    try {
      const result = await this.executors.create(handler).execute({
        ...stepJob,
        queueName: PRE_S11_STEP_QUEUE_NAME,
        workerId: this.workerId,
      });
      this.onResult?.(result, {
        processingLatencyMs: Math.max(0, this.now() - startedAt),
      });
      return result;
    } catch (error) {
      this.onError?.(error, {
        processingLatencyMs: Math.max(0, this.now() - startedAt),
      });
      throw error;
    } finally {
      this.onSettled?.();
    }
  }

  public async close(): Promise<void> {
    await this.worker.close();
    this.started = false;
  }

  public async waitUntilReady(): Promise<void> {
    await this.worker.waitUntilReady?.();
  }

  public async start(): Promise<void> {
    if (this.started) return;
    const run = this.worker.run?.();
    if (run !== undefined) {
      void run.catch((error) => {
        this.runFailure = error;
        this.onError?.(error, { processingLatencyMs: 0 });
      });
    }
    await this.checkReadiness();
    this.started = true;
  }

  public async checkReadiness(): Promise<void> {
    await this.waitUntilReady();
    if (this.runFailure !== null) {
      throw this.runFailure;
    }
  }

  public isStarted(): boolean {
    return this.started;
  }
}

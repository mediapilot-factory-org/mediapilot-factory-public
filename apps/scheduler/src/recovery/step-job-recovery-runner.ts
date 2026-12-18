import type {
  ReconstructStepJobsInput,
  ReconstructStepJobsResult,
} from "@mediapilot/application";

export interface StepJobRecoveryExecutor {
  execute(
    input: ReconstructStepJobsInput,
  ): Promise<ReconstructStepJobsResult>;
}

export interface StepJobRecoveryRunnerOptions {
  batchSize: number;
  pollIntervalMs: number;

  now?: () => Date;

  sleep?: (
    durationMs: number,
    signal: AbortSignal,
  ) => Promise<void>;

  onResult?: (
    result: ReconstructStepJobsResult,
  ) => void;

  onError?: (
    error: unknown,
  ) => void;
}

function sleepUntilNextPoll(
  durationMs: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);

      signal.removeEventListener(
        "abort",
        finish,
      );

      resolve();
    };

    const timer =
      setTimeout(
        finish,
        durationMs,
      );

    signal.addEventListener(
      "abort",
      finish,
      {
        once: true,
      },
    );
  });
}

export class StepJobRecoveryRunner {
  private readonly now: () => Date;

  private readonly sleep: (
    durationMs: number,
    signal: AbortSignal,
  ) => Promise<void>;

  public constructor(
    private readonly executor:
      StepJobRecoveryExecutor,
    private readonly options:
      StepJobRecoveryRunnerOptions,
  ) {
    this.now =
      options.now ?? (() => new Date());

    this.sleep =
      options.sleep ??
      sleepUntilNextPoll;
  }

  public async run(
    signal: AbortSignal,
  ): Promise<void> {
    while (!signal.aborted) {
      try {
        const result =
          await this.executor.execute({
            batchSize:
              this.options.batchSize,
            now: this.now(),
          });

        this.options.onResult?.(
          result,
        );
      } catch (error) {
        this.options.onError?.(
          error,
        );
      }

      if (signal.aborted) {
        break;
      }

      await this.sleep(
        this.options.pollIntervalMs,
        signal,
      );
    }
  }
}

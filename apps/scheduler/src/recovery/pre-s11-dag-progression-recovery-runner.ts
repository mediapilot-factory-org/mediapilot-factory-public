import type {
  RecoverPreS11DagProgressionInput,
  RecoverPreS11DagProgressionResult,
} from "@mediapilot/application";

export interface PreS11DagProgressionRecoveryExecutor {
  execute(
    input: RecoverPreS11DagProgressionInput,
  ): Promise<RecoverPreS11DagProgressionResult>;
}

export interface PreS11DagProgressionRecoveryRunnerOptions {
  readonly batchSize: number;
  readonly pollIntervalMs: number;
  readonly onResult?: (
    result: RecoverPreS11DagProgressionResult,
  ) => void;
  readonly onError?: (error: unknown) => void;
  /** Optional, qualified Academy work shares this poll; no second loop.
   * Separate callbacks preserve production metrics and expose every failure. */
  readonly academy?: {
    readonly executor: PreS11DagProgressionRecoveryExecutor;
    readonly batchSize: number;
    readonly onResult: (result: RecoverPreS11DagProgressionResult) => void;
    readonly onError: (error: unknown) => void;
  };
  readonly sleep?: (
    durationMs: number,
    signal: AbortSignal,
  ) => Promise<void>;
}

function sleepWithSignal(
  durationMs: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, durationMs);

    signal.addEventListener("abort", finish, {
      once: true,
    });
  });
}

export class PreS11DagProgressionRecoveryRunner {
  private readonly sleep: (
    durationMs: number,
    signal: AbortSignal,
  ) => Promise<void>;

  public constructor(
    private readonly executor:
      PreS11DagProgressionRecoveryExecutor,
    private readonly options:
      PreS11DagProgressionRecoveryRunnerOptions,
  ) {
    this.sleep = options.sleep ?? sleepWithSignal;
  }

  public async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        const result = await this.executor.execute({
          batchSize: this.options.batchSize,
        });
        this.options.onResult?.(result);
      } catch (error) {
        this.options.onError?.(error);
      }

      const academy = this.options.academy;
      if (!signal.aborted && academy !== undefined) {
        try {
          const result = await academy.executor.execute({batchSize: academy.batchSize});
          academy.onResult(result);
        } catch (error) {
          academy.onError(error);
        }
      }

      if (!signal.aborted) {
        await this.sleep(
          this.options.pollIntervalMs,
          signal,
        );
      }
    }
  }
}

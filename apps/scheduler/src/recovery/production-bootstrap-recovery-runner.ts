import type {
  RecoverProductionBootstrapsInput,
  RecoverProductionBootstrapsResult,
} from "@mediapilot/application";

export interface ProductionBootstrapRecoveryExecutor {
  execute(
    input: RecoverProductionBootstrapsInput,
  ): Promise<RecoverProductionBootstrapsResult>;
}

export interface ProductionBootstrapRecoveryRunnerOptions {
  readonly batchSize: number;
  readonly pollIntervalMs: number;
  readonly onResult?: (
    result: RecoverProductionBootstrapsResult,
  ) => void;
  readonly onError?: (error: unknown) => void;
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

export class ProductionBootstrapRecoveryRunner {
  private readonly sleep: (
    durationMs: number,
    signal: AbortSignal,
  ) => Promise<void>;

  public constructor(
    private readonly executor:
      ProductionBootstrapRecoveryExecutor,
    private readonly options:
      ProductionBootstrapRecoveryRunnerOptions,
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

      if (!signal.aborted) {
        await this.sleep(
          this.options.pollIntervalMs,
          signal,
        );
      }
    }
  }
}

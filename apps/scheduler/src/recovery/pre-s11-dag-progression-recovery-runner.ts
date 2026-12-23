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
  readonly academyDispatch?: {
    readonly timeoutMs?: number;
    readonly execute: (signal: AbortSignal) => Promise<void>;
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
      PreS11DagProgressionRecoveryExecutor | undefined,
    private readonly options:
      PreS11DagProgressionRecoveryRunnerOptions,
  ) {
    this.sleep = options.sleep ?? sleepWithSignal;
  }

  public async run(signal: AbortSignal): Promise<void> {
    let dispatchPending: Promise<void> | undefined;
    while (!signal.aborted) {
      if (this.executor !== undefined) {
        try {
          const result = await this.executor.execute({
            batchSize: this.options.batchSize,
          });
          this.options.onResult?.(result);
        } catch (error) {
          this.options.onError?.(error);
        }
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

      const dispatch = this.options.academyDispatch;
      if (!signal.aborted && dispatch !== undefined && dispatchPending === undefined) {
        const timeoutMs = dispatch.timeoutMs ?? 5_000;
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
        const completed = new AbortController();
        dispatchPending = Promise.resolve().then(() => dispatch.execute(deadline)).catch(error => {
          if (!deadline.aborted) dispatch.onError(error);
        }).finally(() => {
          dispatchPending = undefined;
          completed.abort();
        });
        // A stalled controller cannot keep the shared production poll waiting.
        // Keep its call in flight so the next iteration cannot overlap it.
        await sleepWithSignal(timeoutMs, AbortSignal.any([deadline, completed.signal]));
        if (deadline.aborted && !signal.aborted) dispatch.onError(deadline.reason);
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

import type {
  RelayOutboxBatchInput,
  RelayOutboxBatchResult,
} from "@mediapilot/application";

export interface OutboxBatchExecutor {
  execute(
    input: RelayOutboxBatchInput,
  ): Promise<RelayOutboxBatchResult>;
}

export interface OutboxRelayRunnerOptions {
  relayId: string;
  batchSize: number;
  lockDurationMs: number;
  pollIntervalMs: number;
  sleep?: (
    durationMs: number,
    signal: AbortSignal,
  ) => Promise<void>;
  onResult?: (
    result: RelayOutboxBatchResult,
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

    const timer = setTimeout(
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

export class OutboxRelayRunner {
  private readonly sleep: (
    durationMs: number,
    signal: AbortSignal,
  ) => Promise<void>;

  public constructor(
    private readonly executor:
      OutboxBatchExecutor,
    private readonly options:
      OutboxRelayRunnerOptions,
  ) {
    this.sleep =
      options.sleep ?? sleepUntilNextPoll;
  }

  public async run(
    signal: AbortSignal,
  ): Promise<void> {
    while (!signal.aborted) {
      try {
        const result =
          await this.executor.execute({
            relayId:
              this.options.relayId,
            batchSize:
              this.options.batchSize,
            lockDurationMs:
              this.options.lockDurationMs,
          });

        this.options.onResult?.(result);
      } catch (error) {
        this.options.onError?.(error);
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

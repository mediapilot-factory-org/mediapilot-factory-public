export type StepJobAdmissionDeferralReason =
  | "DATABASE_POOL_PRESSURE"
  | "QUEUE_CAPACITY"
  | "TRANSPORT_UNAVAILABLE";

export type StepJobAdmissionExecution<T> =
  | Readonly<{
      outcome: "EXECUTED";
      value: T;
    }>
  | Readonly<{
      outcome: "DEFERRED";
      reason: "DATABASE_POOL_PRESSURE";
    }>;

export interface StepJobAdmissionCoordinator {
  execute<T>(
    queueName: string,
    operation: () => Promise<T>,
  ): Promise<StepJobAdmissionExecution<T>>;
}

export interface StepJobAdmissionDatabasePool {
  readonly totalCount: number;
  readonly idleCount: number;
  readonly waitingCount: number;
}

function assertNonBlank(
  name: string,
  value: string,
): void {
  if (value.trim() === "") {
    throw new Error(`${name} must not be blank`);
  }
}

/**
 * Applies the measured local database-pressure signal before the atomic Redis
 * reservation. It never checks out a PostgreSQL client, so no transaction or
 * advisory lock can be retained by a Redis outage.
 */
export class PostgresStepJobAdmissionCoordinator
  implements StepJobAdmissionCoordinator {
  public constructor(
    private readonly pool:
      StepJobAdmissionDatabasePool,
    private readonly poolMaximum: number,
  ) {
    if (
      !Number.isSafeInteger(poolMaximum) ||
      poolMaximum < 1
    ) {
      throw new Error(
        "poolMaximum must be a positive safe integer",
      );
    }
  }

  public async execute<T>(
    queueName: string,
    operation: () => Promise<T>,
  ): Promise<StepJobAdmissionExecution<T>> {
    assertNonBlank("queueName", queueName);

    if (
      this.pool.waitingCount > 0 ||
      (
        this.pool.totalCount >= this.poolMaximum &&
        this.pool.idleCount === 0
      )
    ) {
      return Object.freeze({
        outcome: "DEFERRED" as const,
        reason: "DATABASE_POOL_PRESSURE" as const,
      });
    }

    const value = await operation();
    return Object.freeze({
      outcome: "EXECUTED" as const,
      value,
    });
  }
}

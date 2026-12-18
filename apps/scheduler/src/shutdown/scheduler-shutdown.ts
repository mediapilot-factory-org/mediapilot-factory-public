export interface SchedulerCloseable {
  close(): Promise<void>;
}

export interface SchedulerPool {
  end(): Promise<void>;
}

function firstRejected(
  results: readonly PromiseSettledResult<unknown>[],
): PromiseRejectedResult | undefined {
  return results.find(
    (
      result,
    ): result is PromiseRejectedResult =>
      result.status === "rejected",
  );
}

/**
 * Closes every consumer/worker before releasing PostgreSQL. Pool shutdown is
 * still attempted after a close failure, then the first failure is surfaced.
 */
export async function closeSchedulerResources(
  closeables: readonly SchedulerCloseable[],
  pool: SchedulerPool,
): Promise<void> {
  const closeResults = await Promise.allSettled(
    closeables.map(
      async (closeable) => closeable.close(),
    ),
  );
  const poolResult = await Promise.allSettled([
    pool.end(),
  ]);
  const failure =
    firstRejected(closeResults) ??
    firstRejected(poolResult);

  if (failure) {
    throw failure.reason;
  }
}

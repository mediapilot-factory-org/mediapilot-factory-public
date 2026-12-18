import type {
  RedisOptions,
} from "bullmq";

export function parseRedisConnection(
  value: string,
): RedisOptions {
  const url = new URL(value);

  if (
    url.protocol !== "redis:" &&
    url.protocol !== "rediss:"
  ) {
    throw new Error(
      "REDIS_URL must use redis:// or rediss://",
    );
  }

  const port =
    url.port === ""
      ? url.protocol === "rediss:"
        ? 6380
        : 6379
      : Number(url.port);

  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65_535
  ) {
    throw new Error(
      "REDIS_URL contains an invalid port",
    );
  }

  const databaseText =
    url.pathname.replace(/^\//, "");

  const database =
    databaseText === ""
      ? 0
      : Number(databaseText);

  if (
    !Number.isInteger(database) ||
    database < 0
  ) {
    throw new Error(
      "REDIS_URL contains an invalid database",
    );
  }

  return {
    host: url.hostname,
    port,
    db: database,
    ...(url.username !== ""
      ? {
          username:
            decodeURIComponent(url.username),
        }
      : {}),
    ...(url.password !== ""
      ? {
          password:
            decodeURIComponent(url.password),
        }
      : {}),
    ...(url.protocol === "rediss:"
      ? {
          tls: {},
        }
      : {}),
  };
}

/**
 * Telemetry owns these connections. Offline commands are rejected instead of
 * queued, one command is time-bounded by the sampling interval, and a single
 * reconnect attempt is scheduled per interval.
 */
export function createTelemetryRedisConnection(
  connection: RedisOptions,
  pollIntervalMs: number,
): RedisOptions {
  if (
    !Number.isSafeInteger(pollIntervalMs) ||
    pollIntervalMs < 1
  ) {
    throw new Error(
      "pollIntervalMs must be a positive safe integer",
    );
  }

  return {
    ...connection,
    connectTimeout: pollIntervalMs,
    commandTimeout: pollIntervalMs,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    retryStrategy: () => pollIntervalMs,
  };
}

/**
 * Recovery publication uses the existing recovery poll as its command bound.
 * A failed Queue is discarded, so offline commands and reconnect loops cannot
 * accumulate between recovery batches.
 */
export function createStepJobPublisherRedisConnection(
  connection: RedisOptions,
  recoveryPollIntervalMs: number,
): RedisOptions {
  return {
    ...createTelemetryRedisConnection(
      connection,
      recoveryPollIntervalMs,
    ),
    // The recovery runner owns retry cadence. A failed Queue is discarded;
    // keeping an internal reconnect loop would make Queue initialization wait
    // beyond one recovery interval and retain pending commands.
    retryStrategy: () => null,
  };
}

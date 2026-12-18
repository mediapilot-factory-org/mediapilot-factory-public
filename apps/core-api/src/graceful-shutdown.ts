import type { FastifyInstance } from "fastify";

type ShutdownSignal = "SIGTERM" | "SIGINT";

interface SignalSource {
  on(signal: ShutdownSignal, listener: () => void): unknown;
}

/**
 * Stop admitting requests and close existing connections before releasing
 * PostgreSQL through the server's registered Fastify onClose hook.
 * Never force the process to exit while a request is still in flight.
 */
export function registerCoreShutdown(
  app: Pick<FastifyInstance, "log"> & { close(): Promise<unknown> },
  signals: SignalSource = process,
): void {
  let stopping = false;

  const shutdown = (signal: ShutdownSignal): void => {
    if (stopping) return;
    stopping = true;
    app.log.info({ signal }, "Core graceful shutdown requested");
    void Promise.resolve().then(() => app.close()).catch((error: unknown) => {
      app.log.error({ signal, err: error }, "Core graceful shutdown failed");
      process.exitCode = 1;
    });
  };

  signals.on("SIGTERM", () => shutdown("SIGTERM"));
  signals.on("SIGINT", () => shutdown("SIGINT"));
}

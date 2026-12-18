import type { FastifyInstance } from "fastify";
import { ApiAccess, ApiAccessError } from "../../security/api-access.js";
import { sendApiAccessError } from "../../security/api-error.js";

export interface CoreReadinessCheck {
  readonly name: string;
  check(): Promise<void>;
}

export function readRuntimeRevision(
  environment: NodeJS.ProcessEnv = process.env,
): string | null {
  const value =
    environment.MEDIAPILOT_RUNTIME_REVISION ??
    environment.SOURCE_COMMIT;
  return typeof value === "string" && /^[0-9a-f]{40}$/u.test(value)
    ? value
    : null;
}

function serviceInformation() {
  return Object.freeze({
    service: "mediapilot-core-api",
    version: "0.1.0",
    revision: readRuntimeRevision(),
  });
}

export function registerHealthRoutes(
  app: FastifyInstance,
  dependencies: readonly CoreReadinessCheck[] = [],
  access?: ApiAccess,
): void {
  if (new Set(dependencies.map((dependency) => dependency.name)).size !== dependencies.length) {
    throw new Error("Core readiness dependency names must be unique.");
  }
  app.get("/health", async () => ({
    status: "ok",
    ...serviceInformation(),
  }));

  app.get("/health/live", async () => ({
    status: "ok",
    ...serviceInformation(),
  }));

  app.get("/health/ready", async (_request, reply) => {
    const checks: Record<string, string> = { core: "ok" };
    let ready = true;
    for (const dependency of dependencies) {
      try {
        await dependency.check();
        checks[dependency.name] = "ok";
      } catch (error) {
        ready = false;
        checks[dependency.name] = error instanceof Error
          ? error.message
          : "dependency unavailable";
      }
    }
    return reply.status(ready ? 200 : 503).send({
      status: ready ? "ready" : "not_ready",
      ...serviceInformation(),
      checks,
    });
  });

  if (access !== undefined) {
    app.get("/health/authenticated", async (request, reply) => {
      reply
        .header("Cache-Control", "private, no-store")
        .header("Vary", "Authorization")
        .header("X-Content-Type-Options", "nosniff");
      try {
        await access.authenticate(request.headers.authorization);
        return reply.send({ status: "authenticated" });
      } catch (error) {
        if (error instanceof ApiAccessError) {
          return sendApiAccessError(reply, error);
        }
        throw error;
      }
    });
  }
}

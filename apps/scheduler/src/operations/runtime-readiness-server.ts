import { createServer, type Server } from "node:http";

import type { RuntimeMetrics } from "./runtime-metrics.js";

export interface RuntimeDependencyCheck {
  readonly name: string;
  check(): Promise<void>;
}

export interface RuntimeReadinessSnapshot {
  readonly ready: boolean;
  readonly dependencies: readonly Readonly<{
    name: string;
    ready: boolean;
    incident: string | null;
  }>[];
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
    service: "mediapilot-scheduler",
    version: "0.1.0",
    revision: readRuntimeRevision(),
  });
}

export class RuntimeReadiness {
  public constructor(private readonly checks: readonly RuntimeDependencyCheck[]) {
    if (checks.length < 1 || new Set(checks.map((check) => check.name)).size !== checks.length) {
      throw new Error("Runtime readiness requires unique mandatory dependency checks.");
    }
  }

  public async inspect(): Promise<RuntimeReadinessSnapshot> {
    const dependencies = await Promise.all(this.checks.map(async (dependency) => {
      try {
        await dependency.check();
        return Object.freeze({ name: dependency.name, ready: true, incident: null });
      } catch (error) {
        return Object.freeze({
          name: dependency.name,
          ready: false,
          incident: error instanceof Error ? error.message : "Dependency check failed",
        });
      }
    }));
    return Object.freeze({
      ready: dependencies.every((dependency) => dependency.ready),
      dependencies: Object.freeze(dependencies),
    });
  }
}

export class RuntimeReadinessServer {
  private readonly server: Server;
  private listening = false;

  public constructor(
    readiness: RuntimeReadiness,
    metrics: RuntimeMetrics,
    port: number,
    scope?: "ACADEMY_TEST",
  ) {
    this.server = createServer(async (request, response) => {
      if (request.method === "GET" && request.url === "/health") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({
          status: "alive",
          ...serviceInformation(),
        }));
        return;
      }
      if (request.method === "GET" && request.url === "/metrics") {
        response.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
        response.end(metrics.render());
        return;
      }
      if (request.method === "GET" && scope === "ACADEMY_TEST" && request.url === "/ready/production") {
        response.writeHead(503, { "content-type": "application/json" });
        response.end(JSON.stringify({ ready: false, scope: "PRODUCTION", ...serviceInformation() }));
        return;
      }
      if (request.method === "GET" && (request.url === "/ready" ||
          (scope === "ACADEMY_TEST" && request.url === "/ready/academy"))) {
        const snapshot = await readiness.inspect();
        if (!snapshot.ready) metrics.recordReadinessFailure();
        response.writeHead(snapshot.ready ? 200 : 503, {
          "content-type": "application/json",
        });
        response.end(JSON.stringify({
          ...snapshot,
          ...(scope === undefined ? {} : { scope }),
          ...serviceInformation(),
        }));
        return;
      }
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "not_found" }));
    });
    this.port = port;
  }

  private readonly port: number;

  public async listen(): Promise<void> {
    if (this.listening) return;
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        this.server.off("listening", onListening);
        reject(error);
      };
      const onListening = (): void => {
        this.server.off("error", onError);
        this.listening = true;
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(this.port, "0.0.0.0");
    });
  }

  public async close(): Promise<void> {
    if (!this.listening) return;
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => error ? reject(error) : resolve());
    });
    this.listening = false;
  }
}

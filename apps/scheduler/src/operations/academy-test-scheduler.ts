import { RedisConnection } from "bullmq";
import { randomBytes, verify } from "node:crypto";
import {
  academyRuntimeMigrationNames,
  assertAcademyRuntimeMigrationLedger,
  createDatabasePool,
} from "@mediapilot/db";
import { loadAcademyRuntimeConfig, parseSchedulerBooleanEnvironmentFlag } from "../config.js";
import { createTelemetryRedisConnection, parseRedisConnection } from "../bullmq/redis-connection.js";
import {
  loadAcademyDispatchModule, type AcademyAttestorReadinessChallenge, type AcademyDispatchModule,
} from "../recovery/academy-codex-dispatch-module.js";
import { PreS11DagProgressionRecoveryRunner } from "../recovery/pre-s11-dag-progression-recovery-runner.js";
import { RuntimeActivationGate, RuntimeActivationState } from "./runtime-activation-gate.js";
import { RuntimeMetrics } from "./runtime-metrics.js";
import { RuntimeReadiness, RuntimeReadinessServer, type RuntimeDependencyCheck } from "./runtime-readiness-server.js";

function isTestDatabaseName(name: string): boolean {
  return /(?:^|[_-])test(?:$|[_-])/iu.test(name) && !/(?:^|[_-])(?:live|prod|production)(?:$|[_-])/iu.test(name);
}

export function readSchedulerScope(env: NodeJS.ProcessEnv): "PRODUCTION" | "ACADEMY_TEST" {
  const scope = env.MEDIAPILOT_SCHEDULER_SCOPE ?? "PRODUCTION";
  if (scope !== "PRODUCTION" && scope !== "ACADEMY_TEST") {
    throw new Error("SCHEDULER_SCOPE_INVALID");
  }
  return scope;
}

export function loadAcademyTestSchedulerConfig(env: NodeJS.ProcessEnv) {
  const academyRuntime = loadAcademyRuntimeConfig(env);
  const dispatchEnabled = parseSchedulerBooleanEnvironmentFlag(
    "MEDIAPILOT_ACADEMY_AUTONOMOUS_DISPATCH_ENABLED", env.MEDIAPILOT_ACADEMY_AUTONOMOUS_DISPATCH_ENABLED,
  );
  const modulePath = env.MEDIAPILOT_ACADEMY_DISPATCH_MODULE_PATH;
  if (!academyRuntime || !dispatchEnabled || !modulePath) {
    throw new Error("ACADEMY_TEST_DISPATCH_CONFIGURATION_REQUIRED");
  }
  for (const flag of ["MEDIAPILOT_S11_PRIVATE_WORKFLOW_ENABLED", "MEDIAPILOT_S12_PRIVATE_TEST_ENABLED",
    "MEDIAPILOT_DIRECT_IMAGE_INSPECTION_ENABLED", "MEDIAPILOT_DIRECT_VIDEO_INSPECTION_ENABLED"]) {
    if (parseSchedulerBooleanEnvironmentFlag(flag, env[flag])) throw new Error("ACADEMY_TEST_PRODUCTION_CONFLICT");
  }
  const databaseUrl = env.DATABASE_URL;
  const redisUrl = env.REDIS_URL;
  const database = env.MEDIAPILOT_ACADEMY_TEST_DATABASE;
  if (!databaseUrl || !redisUrl || !database || !isTestDatabaseName(database)) {
    throw new Error("ACADEMY_TEST_DATABASE_CONFIGURATION_REQUIRED");
  }
  let url: URL;
  try { url = new URL(databaseUrl); }
  catch { throw new Error("ACADEMY_TEST_DATABASE_CONFIGURATION_REQUIRED"); }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || url.pathname !== `/${database}`) {
    throw new Error("ACADEMY_TEST_DATABASE_MISMATCH");
  }
  const port = Number(env.MEDIAPILOT_READINESS_PORT ?? "3001");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("ACADEMY_TEST_READINESS_PORT_INVALID");
  return { academyRuntime, databaseUrl, database, redisConnection: parseRedisConnection(redisUrl), modulePath, port };
}

type AcademyPool = ReturnType<typeof createDatabasePool>;

export async function assertAcademyTestDatabase(pool: Pick<AcademyPool, "query">, expected: string): Promise<void> {
  if (!isTestDatabaseName(expected)) throw new Error("ACADEMY_TEST_DATABASE_MISMATCH");
  const identity = await pool.query<{ database: string }>("SELECT current_database() AS database");
  if (identity.rows[0]?.database !== expected) throw new Error("ACADEMY_TEST_DATABASE_MISMATCH");
  const ledger = await pool.query<{ name: string; checksum: string }>(
    "SELECT name,checksum FROM schema_migrations WHERE name=ANY($1::text[])", [academyRuntimeMigrationNames],
  );
  assertAcademyRuntimeMigrationLedger(ledger.rows);
}

function academyDependencyCheck(name: string, errorCode: string,
  probe: (signal: AbortSignal) => Promise<void>): RuntimeDependencyCheck {
  let pending: Promise<void> | undefined;
  return { name, async check() {
    if (pending === undefined) {
      const signal = AbortSignal.timeout(5_000);
      pending = Promise.resolve().then(() => probe(signal)).then(() => signal.throwIfAborted()).finally(() => {
        pending = undefined;
      });
    }
    // A slow probe is shared by HTTP readiness and the dispatch poll. Never
    // overlap it or expose underlying account, database or Redis errors.
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([pending, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(errorCode)), 5_000);
      })]);
    } catch { throw new Error(errorCode); }
    finally { clearTimeout(timer); }
  } };
}

export function createAcademyTestModuleChecks(module: AcademyDispatchModule, repositorySha: string,
  vpsPublicKey: string): readonly RuntimeDependencyCheck[] {
  return [
    academyDependencyCheck("codex-unix", "ACADEMY_TEST_CODEX_UNAVAILABLE", async signal => {
      if (typeof module.checkCodexReadiness !== "function") throw new Error();
      await module.checkCodexReadiness(signal);
    }),
    academyDependencyCheck("independent-attestor", "ACADEMY_TEST_ATTESTOR_UNAVAILABLE", async signal => {
      if (typeof module.signAttestorReadiness !== "function") throw new Error();
      const challenge: AcademyAttestorReadinessChallenge = {
        schemaVersion: "academy-attestor-readiness.v1",
        environment: "TEST",
        repositorySha,
        nonce: randomBytes(32).toString("hex"),
      };
      const bytes = Buffer.from(JSON.stringify(challenge), "utf8");
      const signature = await module.signAttestorReadiness(Object.freeze(challenge), signal);
      if (typeof signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/u.test(signature) ||
          !verify(null, bytes, vpsPublicKey, Buffer.from(signature, "base64"))) throw new Error();
    }),
  ];
}

/** Use the existing dispatch poll, with no production or historical Academy recovery executor. */
export function createAcademyTestDispatchRunner(readiness: RuntimeReadiness, dispatch: (signal: AbortSignal) => Promise<void>,
  onError: (error: unknown) => void, pollIntervalMs = 2_000) {
  return new PreS11DagProgressionRecoveryRunner(undefined, {
    batchSize: 1,
    pollIntervalMs,
    academyDispatch: {
      timeoutMs: 25_000,
      async execute(signal) {
        if (!(await readiness.inspect()).ready) throw new Error("ACADEMY_TEST_DEPENDENCY_UNAVAILABLE");
        signal.throwIfAborted();
        await dispatch(signal);
      },
      onError,
    },
  });
}

export async function runAcademyTestScheduler(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const config = loadAcademyTestSchedulerConfig(env);
  const pool = createDatabasePool({ connectionString: config.databaseUrl, maxConnections: 5 });
  let redis: RedisConnection | undefined;
  let server: RuntimeReadinessServer | undefined;
  const abort = new AbortController();
  const shutdown = () => abort.abort();
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  try {
    const module = await loadAcademyDispatchModule(config.modulePath);
    const context = { pool, ...config.academyRuntime };
    // Use BullMQ's existing connection abstraction only for a read-only
    // Redis probe. No queue metadata, consumer or publisher is created.
    const redisProbe = redis = new RedisConnection(createTelemetryRedisConnection(config.redisConnection, 5_000), {
      blocking: false, shared: false,
    });
    redisProbe.on("error", () => undefined);
    const checks = [
      academyDependencyCheck("academy-test-postgresql-authorities", "ACADEMY_TEST_POSTGRESQL_AUTHORITIES_UNAVAILABLE",
        async () => { await assertAcademyTestDatabase(pool, config.database); }),
      academyDependencyCheck("redis", "ACADEMY_TEST_REDIS_UNAVAILABLE", async () => { await (await redisProbe.client).info(); }),
      ...createAcademyTestModuleChecks(module, context.repositorySha, context.vpsPublicKey),
    ];
    const state = new RuntimeActivationState();
    const mandatory = new RuntimeReadiness(checks);
    let dispatch: ((signal: AbortSignal) => Promise<void>) | undefined;
    const gate = new RuntimeActivationGate(mandatory, {
      async activate() {
        // Only a healthy TEST database and independent attestor may activate
        // the trusted dispatch module with the database pool.
        dispatch = await module.createAcademyDispatchIteration(context);
        if (typeof dispatch !== "function") throw new Error("ACADEMY_DISPATCH_MODULE_INVALID");
      },
      async deactivateAfterFailedActivation() { dispatch = undefined; },
    }, state);
    server = new RuntimeReadinessServer(new RuntimeReadiness([...checks, state]), new RuntimeMetrics(), config.port, "ACADEMY_TEST");
    await server.listen();
    await gate.waitUntilActivated(abort.signal, 5_000);
    if (abort.signal.aborted) return;
    if (dispatch === undefined) throw new Error("ACADEMY_DISPATCH_MODULE_INVALID");
    await createAcademyTestDispatchRunner(mandatory, dispatch, () => console.error(JSON.stringify({
      level: "error", message: "Academy TEST dispatch iteration blocked",
    }))).run(abort.signal);
  } finally {
    process.removeListener("SIGINT", shutdown);
    process.removeListener("SIGTERM", shutdown);
    try { await Promise.all([redis?.close(), server?.close()]); }
    finally { await pool.end(); }
  }
}

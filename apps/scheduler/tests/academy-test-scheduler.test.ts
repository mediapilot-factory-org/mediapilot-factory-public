import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { academyRuntimeMigrationNames } from "@mediapilot/db";
import {
  assertAcademyTestDatabase, createAcademyTestDispatchRunner, createAcademyTestModuleChecks, loadAcademyTestSchedulerConfig, readSchedulerScope,
} from "../src/operations/academy-test-scheduler.js";
import { RuntimeReadiness, RuntimeReadinessServer } from "../src/operations/runtime-readiness-server.js";
import { RuntimeMetrics } from "../src/operations/runtime-metrics.js";
import type { AcademyAttestorReadinessChallenge } from "../src/recovery/academy-codex-dispatch-module.js";

const publicKey = () => generateKeyPairSync("ed25519").publicKey.export({ format: "pem", type: "spki" }).toString();
const config = {
  MEDIAPILOT_SCHEDULER_SCOPE: "ACADEMY_TEST",
  MEDIAPILOT_ACADEMY_RUNTIME_ENABLED: "true",
  MEDIAPILOT_ACADEMY_AUTONOMOUS_DISPATCH_ENABLED: "true",
  MEDIAPILOT_ACADEMY_CODEX_CLOUD_PUBLIC_KEY: publicKey(),
  MEDIAPILOT_ACADEMY_CODEX_VPS_PUBLIC_KEY: publicKey(),
  MEDIAPILOT_ACADEMY_REPOSITORY_SHA: "a".repeat(40),
  MEDIAPILOT_ACADEMY_DISPATCH_MODULE_PATH: "/synthetic/controller.mjs",
  MEDIAPILOT_ACADEMY_TEST_DATABASE: "mediapilot_test",
  DATABASE_URL: "postgresql://localhost/mediapilot_test",
  REDIS_URL: "redis://localhost:6379/1",
};

test("Academy TEST config needs no multimedia dependency and production remains the default", () => {
  assert.equal(readSchedulerScope({}), "PRODUCTION");
  assert.equal(readSchedulerScope(config), "ACADEMY_TEST");
  assert.throws(() => readSchedulerScope({ MEDIAPILOT_SCHEDULER_SCOPE: "LIVE" }), /SCHEDULER_SCOPE_INVALID/);
  const result = loadAcademyTestSchedulerConfig(config);
  assert.equal(result.database, "mediapilot_test");
  assert.equal(result.redisConnection.db, 1);
  assert.equal(result.academyRuntime.repositorySha, "a".repeat(40));
});

test("Academy TEST refuses LIVE, missing trust/dispatch, and multimedia activation", () => {
  for (const changes of [
    { DATABASE_URL: "postgresql://localhost/mediapilot_live" },
    { MEDIAPILOT_ACADEMY_TEST_DATABASE: "mediapilot_live", DATABASE_URL: "postgresql://localhost/mediapilot_live" },
    { MEDIAPILOT_ACADEMY_TEST_DATABASE: "latest", DATABASE_URL: "postgresql://localhost/latest" },
    { MEDIAPILOT_ACADEMY_TEST_DATABASE: "test_live", DATABASE_URL: "postgresql://localhost/test_live" },
    { MEDIAPILOT_ACADEMY_RUNTIME_ENABLED: "false" },
    { MEDIAPILOT_ACADEMY_AUTONOMOUS_DISPATCH_ENABLED: "false" },
    { MEDIAPILOT_ACADEMY_DISPATCH_MODULE_PATH: "" },
    { MEDIAPILOT_ACADEMY_CODEX_VPS_PUBLIC_KEY: config.MEDIAPILOT_ACADEMY_CODEX_CLOUD_PUBLIC_KEY },
    { MEDIAPILOT_S11_PRIVATE_WORKFLOW_ENABLED: "true" },
    { MEDIAPILOT_S12_PRIVATE_TEST_ENABLED: "true" },
    { MEDIAPILOT_DIRECT_IMAGE_INSPECTION_ENABLED: "true" },
    { MEDIAPILOT_DIRECT_VIDEO_INSPECTION_ENABLED: "true" },
  ]) {
    assert.throws(() => loadAcademyTestSchedulerConfig({ ...config, ...changes }), /ACADEMY_/);
  }
});

test("Academy TEST verifies the actual database before reading the authority ledger", async () => {
  const queries: string[] = [];
  const pool = { async query(sql: string) {
    queries.push(sql);
    return { rows: [{ database: "mediapilot_live" }] };
  }} as unknown as Parameters<typeof assertAcademyTestDatabase>[0];
  await assert.rejects(assertAcademyTestDatabase(pool, "mediapilot_test"), /ACADEMY_TEST_DATABASE_MISMATCH/);
  assert.deepEqual(queries, ["SELECT current_database() AS database"]);
});

test("Academy TEST accepts only the existing exact migration ledger", async () => {
  const rows = await Promise.all(academyRuntimeMigrationNames.map(async name => ({
    name,
    checksum: createHash("sha256").update(await readFile(new URL(`../../../packages/db/migrations/${name}.up.sql`, import.meta.url))).digest("hex"),
  })));
  let ledger = rows;
  const pool = { async query(sql: string) {
    return { rows: sql.includes("current_database") ? [{ database: "mediapilot_test" }] : ledger };
  }} as unknown as Parameters<typeof assertAcademyTestDatabase>[0];
  await assertAcademyTestDatabase(pool, "mediapilot_test");
  ledger = rows.slice(1);
  await assert.rejects(assertAcademyTestDatabase(pool, "mediapilot_test"), /ACADEMY_RUNTIME_MIGRATION_LEDGER_INVALID/);
});

test("readiness requires both the authenticated Unix engine and a fresh independent signature", async () => {
  const attestor = generateKeyPairSync("ed25519");
  const other = generateKeyPairSync("ed25519");
  const pem = attestor.publicKey.export({ format: "pem", type: "spki" }).toString();
  let codexReady = true;
  let signatureMode: "fresh" | "wrong-key" | "replay" = "fresh";
  let previousSignature = "";
  const module = {
    async createAcademyDispatchIteration() { assert.fail("readiness must never construct or dispatch a turn"); },
    async checkCodexReadiness() { if (!codexReady) throw new Error("unavailable"); },
    async signAttestorReadiness(challenge: AcademyAttestorReadinessChallenge) {
      assert.equal(challenge.schemaVersion, "academy-attestor-readiness.v1");
      assert.equal(challenge.environment, "TEST");
      assert.equal(challenge.repositorySha, "a".repeat(40));
      if (signatureMode === "replay") return previousSignature;
      const signature = sign(null, Buffer.from(JSON.stringify(challenge)),
        signatureMode === "fresh" ? attestor.privateKey : other.privateKey).toString("base64");
      if (signatureMode === "fresh") previousSignature = signature;
      return signature;
    },
  };
  const readiness = new RuntimeReadiness(createAcademyTestModuleChecks(module, "a".repeat(40), pem));
  assert.equal((await readiness.inspect()).ready, true);
  for (const mode of ["replay", "wrong-key"] as const) {
    signatureMode = mode;
    const snapshot = await readiness.inspect();
    assert.equal(snapshot.ready, false);
    assert.equal(snapshot.dependencies[0]?.ready, true);
    assert.equal(snapshot.dependencies[1]?.incident, "ACADEMY_TEST_ATTESTOR_UNAVAILABLE");
  }
  signatureMode = "fresh";
  codexReady = false;
  const snapshot = await readiness.inspect();
  assert.equal(snapshot.ready, false);
  assert.equal(snapshot.dependencies[0]?.incident, "ACADEMY_TEST_CODEX_UNAVAILABLE");
  assert.equal(snapshot.dependencies[1]?.ready, true);
  const legacy = new RuntimeReadiness(createAcademyTestModuleChecks({
    async createAcademyDispatchIteration() { return async () => {}; },
  }, "a".repeat(40), pem));
  assert.equal((await legacy.inspect()).ready, false);
});

test("only Academy TEST dependencies gate the shared dispatch poll and outages prevent any invocation", async () => {
  for (const unavailable of ["postgresql", "redis", "codex-unix-independent-attestor"]) {
    const abort = new AbortController();
    let invocations = 0;
    let inspections = 0;
    const mandatory = new RuntimeReadiness(["postgresql", "redis", "codex-unix-independent-attestor"].map(name => ({
      name, async check() {
        if (name === unavailable && inspections < 1) throw new Error("unavailable");
      },
    })));
    const runner = createAcademyTestDispatchRunner(mandatory, async () => {
      invocations++;
      abort.abort();
    }, error => {
      assert.match(String(error), /ACADEMY_TEST_DEPENDENCY_UNAVAILABLE/);
      assert.equal(invocations, 0);
      inspections++;
    }, 1);
    await runner.run(abort.signal);
    assert.equal(inspections, 1);
    assert.equal(invocations, 1);
  }
});

test("loss of Academy readiness after a healthy iteration prevents the next dispatch", async () => {
  const abort = new AbortController();
  let healthy = true;
  let invocations = 0;
  const mandatory = new RuntimeReadiness([{ name: "attestor", async check() {
    if (!healthy) throw new Error("unavailable");
  }}]);
  const runner = createAcademyTestDispatchRunner(mandatory, async () => {
    invocations++;
    healthy = false;
  }, () => abort.abort(), 1);
  await runner.run(abort.signal);
  await delay(1);
  assert.equal(invocations, 1);
});

test("Academy TEST HTTP readiness is scoped and production readiness stays unavailable", async () => {
  const socket = createServer();
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", resolve);
  });
  const address = socket.address();
  assert(address && typeof address !== "string");
  await new Promise<void>((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  let healthy = true;
  const server = new RuntimeReadinessServer(new RuntimeReadiness([{ name: "attestor", async check() {
    if (!healthy) throw new Error("unavailable");
  }}]), new RuntimeMetrics(), address.port, "ACADEMY_TEST");
  try {
    await server.listen();
    const url = `http://127.0.0.1:${address.port}`;
    for (const path of ["/ready", "/ready/academy"]) {
      const response = await fetch(url + path);
      assert.equal(response.status, 200);
      assert.equal((await response.json() as { scope: unknown }).scope, "ACADEMY_TEST");
    }
    const production = await fetch(url + "/ready/production");
    assert.equal(production.status, 503);
    assert.equal((await production.json() as { ready: unknown }).ready, false);
    healthy = false;
    const academy = await fetch(url + "/ready/academy");
    assert.equal(academy.status, 503);
    assert.equal((await academy.json() as { ready: unknown }).ready, false);
  } finally { await server.close(); }
});

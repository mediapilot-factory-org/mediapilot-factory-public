import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import {
  readRuntimeRevision,
  RuntimeReadiness,
} from "../src/operations/runtime-readiness-server.js";
import {
  RuntimeActivationGate,
  RuntimeActivationState,
} from "../src/operations/runtime-activation-gate.js";

test("runtime readiness is positive only when every mandatory dependency is healthy", async () => {
  const ready = new RuntimeReadiness([
    { name: "postgresql", async check() {} },
    { name: "redis", async check() {} },
    { name: "authority", async check() {} },
  ]);
  const snapshot = await ready.inspect();
  assert.equal(snapshot.ready, true);
  assert.equal(snapshot.dependencies.every((item) => item.ready), true);
});

test("runtime readiness fails closed with actionable dependency state", async () => {
  const ready = new RuntimeReadiness([
    { name: "postgresql", async check() {} },
    { name: "authority", async check() { throw new Error("authority absent"); } },
  ]);
  const snapshot = await ready.inspect();
  assert.equal(snapshot.ready, false);
  assert.deepEqual(snapshot.dependencies[1], {
    name: "authority",
    ready: false,
    incident: "authority absent",
  });
});

test("runtime revision accepts only an exact lowercase Git SHA", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  assert.equal(readRuntimeRevision({ MEDIAPILOT_RUNTIME_REVISION: sha }), sha);
  assert.equal(readRuntimeRevision({ SOURCE_COMMIT: sha }), sha);
  assert.equal(
    readRuntimeRevision({
      MEDIAPILOT_RUNTIME_REVISION: "unknown",
      SOURCE_COMMIT: sha,
    }),
    null,
  );
  for (const invalid of [
    "",
    "0123456789abcdef0123456789abcdef0123456",
    "0123456789ABCDEF0123456789ABCDEF01234567",
    " 0123456789abcdef0123456789abcdef01234567",
  ]) {
    assert.equal(
      readRuntimeRevision({ MEDIAPILOT_RUNTIME_REVISION: invalid }),
      null,
    );
  }
});

test("production Core and Scheduler containers declare a non-root runtime user", async () => {
  for (const path of [
    resolve(process.cwd(), "../core-api/Dockerfile"),
    resolve(process.cwd(), "Dockerfile"),
  ]) {
    const dockerfile = await readFile(path, "utf8");
    assert.match(dockerfile, /\nUSER node\n/u);
    assert.doesNotMatch(dockerfile, /\nUSER root\n/u);
  }
  const runtimeModel = await readFile(resolve(process.cwd(), "docker-compose.runtime.yml"), "utf8");
  assert.match(runtimeModel, /user: node/u);
  assert.match(runtimeModel, /DOCKER_HOST: unix:\/\/\/var\/run\/docker\.sock/u);
  assert.match(runtimeModel, /source: "\$\{MEDIAPILOT_DOCKER_SOCKET_PATH\}"/u);
  assert.match(runtimeModel, /target: \/var\/run\/docker\.sock/u);
  assert.equal(
    (runtimeModel.match(/MEDIAPILOT_MEDIA_TEMP_ROOT:\?set one canonical shared host path/g) ?? []).length,
    1,
  );
  assert.match(runtimeModel, /source: "\$\{MEDIAPILOT_MEDIA_TEMP_ROOT\}"/u);
  assert.match(runtimeModel, /target: \/data\/coolify\/mediapilot\/media-tmp/u);
});

test("Scheduler Compose build paths are rooted at the Coolify project directory", async () => {
  const runtimeModel = await readFile(resolve(process.cwd(), "docker-compose.runtime.yml"), "utf8");
  assert.match(
    runtimeModel,
    /build:\r?\n      context: \.\r?\n      dockerfile: apps\/scheduler\/Dockerfile/u,
  );
});

test("Scheduler Compose exposes application runtime authorities without build-time guards", async () => {
  const runtimeModel = await readFile(resolve(process.cwd(), "docker-compose.runtime.yml"), "utf8");
  for (const variableName of [
    "DATABASE_URL",
    "REDIS_URL",
    "OPENAI_API_KEY",
    "MEDIAPILOT_LLM_PRICING_POLICY_JSON",
    "GOOGLE_TTS_QUOTA_PROJECT_ID",
    "MEDIAPILOT_TTS_QUOTA_SCOPE_KEY",
    "MEDIAPILOT_TTS_QUOTA_SCOPE_AUTHORITY",
    "MEDIAPILOT_S3_ENDPOINT",
    "MEDIAPILOT_S3_REGION",
    "MEDIAPILOT_S3_BUCKET",
    "MEDIAPILOT_S3_ACCESS_KEY_ID",
    "MEDIAPILOT_S3_SECRET_ACCESS_KEY",
    "MEDIAPILOT_S3_FORCE_PATH_STYLE",
    "MEDIAPILOT_S3_KEY_PREFIX",
    "MEDIAPILOT_YOUTUBE_TOKEN_ACTIVE_KEY_VERSION",
    "MEDIAPILOT_YOUTUBE_TOKEN_KEYS",
    "MEDIAPILOT_ASSET_TERRITORY",
    "MEDIAPILOT_ASSET_TRANSFORMATIONS_JSON",
    "MEDIAPILOT_ASSET_ATTRIBUTION_APPLIED",
  ]) {
    assert.match(
      runtimeModel,
      new RegExp(`^      ${variableName}: "\\$\\{${variableName}\\}"\\r?$`, "mu"),
    );
    assert.doesNotMatch(runtimeModel, new RegExp(`\\$\\{${variableName}:\\?`, "u"));
  }

  assert.doesNotMatch(
    runtimeModel,
    /^      MEDIAPILOT_RUNTIME_REVISION:/mu,
  );
  assert.match(
    runtimeModel,
    /^      GOOGLE_APPLICATION_CREDENTIALS: "\/run\/secrets\/google-tts-service-account\.json"\r?$/mu,
  );
  assert.match(
    runtimeModel,
    /source: "\$\{MEDIAPILOT_GOOGLE_TTS_CREDENTIALS_PATH\}"/u,
  );
  assert.match(
    runtimeModel,
    /target: \/run\/secrets\/google-tts-service-account\.json/u,
  );
  assert.match(runtimeModel, /read_only: true/u);
  assert.doesNotMatch(runtimeModel, /GOOGLE_TTS_ACCESS_TOKEN/u);
});

test("all mandatory dependencies activate business consumption exactly once", async () => {
  const checks = new RuntimeReadiness([
    { name: "postgresql", async check() {} },
    { name: "redis", async check() {} },
    { name: "object-storage", async check() {} },
    { name: "pinned-runtime", async check() {} },
    { name: "openai", async check() {} },
    { name: "google-tts", async check() {} },
  ]);
  const state = new RuntimeActivationState();
  let activations = 0;
  const gate = new RuntimeActivationGate(checks, {
    async activate() { activations += 1; },
    async deactivateAfterFailedActivation() {},
  }, state);
  assert.equal((await gate.attempt()).ready, true);
  assert.equal(state.isActive(), true);
  await gate.attempt();
  assert.equal(activations, 1);
});

test("invalid provider authority is NOT READY and cannot start business consumption", async () => {
  const state = new RuntimeActivationState();
  let activations = 0;
  const gate = new RuntimeActivationGate(new RuntimeReadiness([
    { name: "openai", async check() { throw new Error("OpenAI rejected authority"); } },
    { name: "google-tts", async check() {} },
  ]), {
    async activate() { activations += 1; },
    async deactivateAfterFailedActivation() {},
  }, state);
  const snapshot = await gate.attempt();
  assert.equal(snapshot.ready, false);
  assert.equal(snapshot.dependencies[0]?.incident, "OpenAI rejected authority");
  assert.equal(state.isActive(), false);
  assert.equal(activations, 0);
});

test("PG, Redis, S3, or pinned-runtime failure blocks every business consumer", async (context) => {
  for (const unavailable of ["postgresql", "redis", "object-storage", "pinned-runtime"] as const) {
    await context.test(unavailable, async () => {
      const state = new RuntimeActivationState();
      let activations = 0;
      const checks = ["postgresql", "redis", "object-storage", "pinned-runtime"].map((name) => ({
        name,
        async check() {
          if (name === unavailable) throw new Error(`${name} unavailable`);
        },
      }));
      const gate = new RuntimeActivationGate(new RuntimeReadiness(checks), {
        async activate() { activations += 1; },
        async deactivateAfterFailedActivation() {},
      }, state);
      assert.equal((await gate.attempt()).ready, false);
      assert.equal(activations, 0);
      assert.equal(state.isActive(), false);
    });
  }
});

test("runtime becomes operational only after a later startup gate succeeds", async () => {
  let providerReady = false;
  let activations = 0;
  const state = new RuntimeActivationState();
  const mandatory = new RuntimeReadiness([
    { name: "provider", async check() { if (!providerReady) throw new Error("not authenticated"); } },
  ]);
  const gate = new RuntimeActivationGate(mandatory, {
    async activate() { activations += 1; },
    async deactivateAfterFailedActivation() {},
  }, state);
  const operational = new RuntimeReadiness([
    { name: "provider", async check() { if (!providerReady) throw new Error("not authenticated"); } },
    state,
  ]);
  assert.equal((await gate.attempt()).ready, false);
  assert.equal((await operational.inspect()).ready, false);
  providerReady = true;
  assert.equal((await gate.attempt()).ready, true);
  assert.equal((await operational.inspect()).ready, true);
  assert.equal(activations, 1);
});

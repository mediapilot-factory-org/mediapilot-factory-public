import assert from "node:assert/strict";
import test from "node:test";

import { buildApp } from "../src/app.js";
import { readRuntimeRevision } from "../src/modules/health/health.routes.js";
import { FakeApiActorRepository, testAuthorization } from "./fake-api-actor.js";

test("GET /health/live confirms that the Core process is alive", async (context) => {
  const app = buildApp({ logger: false });

  context.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/health/live",
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    status: "ok",
    service: "mediapilot-core-api",
    version: "0.1.0",
    revision: readRuntimeRevision(),
  });
});

test("GET /health/ready confirms that the Core is ready", async (context) => {
  const app = buildApp({ logger: false });

  context.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/health/ready",
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    status: "ready",
    service: "mediapilot-core-api",
    version: "0.1.0",
    revision: readRuntimeRevision(),
    checks: {
      core: "ok",
    },
  });
});

test("GET /health remains available for backward compatibility", async (context) => {
  const app = buildApp({ logger: false });

  context.after(async () => {
    await app.close();
  });

  const response = await app.inject({
    method: "GET",
    url: "/health",
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().status, "ok");
});

test("GET /health/authenticated rejects missing credentials and returns only a constant status after ApiAccess authentication", async (context) => {
  class Actors extends FakeApiActorRepository {
    public workspaceRoleLookups = 0;
    public channelRoleLookups = 0;

    public override async findWorkspaceRole() {
      this.workspaceRoleLookups += 1;
      return await super.findWorkspaceRole();
    }

    public override async findChannelRole() {
      this.channelRoleLookups += 1;
      return await super.findChannelRole();
    }
  }

  const actors = new Actors();
  const app = buildApp({ logger: false, apiActorRepository: actors });
  context.after(async () => await app.close());

  const rejected = await app.inject({ method: "GET", url: "/health/authenticated" });
  assert.equal(rejected.statusCode, 401);
  assert.deepEqual(rejected.json(), {
    error: {
      code: "API_AUTHENTICATION_REQUIRED",
      message: "A valid Bearer credential is required.",
    },
  });

  const authenticated = await app.inject({
    method: "GET",
    url: "/health/authenticated",
    headers: { authorization: testAuthorization },
  });
  assert.equal(authenticated.statusCode, 200);
  assert.deepEqual(authenticated.json(), { status: "authenticated" });
  assert.equal(actors.workspaceRoleLookups, 0);
  assert.equal(actors.channelRoleLookups, 0);
});

test("GET /health/ready fails closed when a mandatory dependency is unavailable", async (context) => {
  const app = buildApp({
    logger: false,
    readinessChecks: [{
      name: "postgresql-authorities",
      async check() {
        throw new Error("runtime authority unavailable");
      },
    }],
  });
  context.after(async () => app.close());

  const response = await app.inject({ method: "GET", url: "/health/ready" });
  assert.equal(response.statusCode, 503);
  assert.deepEqual(response.json(), {
    status: "not_ready",
    service: "mediapilot-core-api",
    version: "0.1.0",
    revision: readRuntimeRevision(),
    checks: {
      core: "ok",
      "postgresql-authorities": "runtime authority unavailable",
    },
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
    assert.equal(readRuntimeRevision({ MEDIAPILOT_RUNTIME_REVISION: invalid }), null);
  }
});

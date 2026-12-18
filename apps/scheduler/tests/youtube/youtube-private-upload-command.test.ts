import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";

import { StepExecutionError } from "@mediapilot/application";

import {
  loadYoutubePrivateUploadCommandConfig,
  runYoutubePrivateUploadCommand,
  type YoutubePrivateUploadCommandRuntime,
} from "../../src/cli/youtube-private-upload.js";

const commandArguments = Object.freeze([
  "10000000-0000-4000-8000-000000000001",
  "20000000-0000-4000-8000-000000000002",
  "30000000-0000-4000-8000-000000000003",
  "40000000-0000-4000-8000-000000000004",
]);

const key = Buffer.alloc(32, 83).toString("base64url");
const environment = Object.freeze({
  DATABASE_URL: "postgresql://user:password@example.test/mediapilot_test",
  MEDIAPILOT_S3_ENDPOINT: "https://object-storage.example.test",
  MEDIAPILOT_S3_REGION: "us-east-1",
  MEDIAPILOT_S3_BUCKET: "test-bucket",
  MEDIAPILOT_S3_ACCESS_KEY_ID: "test-access-key",
  MEDIAPILOT_S3_SECRET_ACCESS_KEY: "test-secret-key",
  MEDIAPILOT_S3_FORCE_PATH_STYLE: "true",
  MEDIAPILOT_S3_KEY_PREFIX: "media/",
  MEDIAPILOT_MEDIA_TEMP_ROOT: resolve("test-media-tmp"),
  MEDIAPILOT_YOUTUBE_TOKEN_ACTIVE_KEY_VERSION: "v1",
  MEDIAPILOT_YOUTUBE_TOKEN_KEYS: JSON.stringify({ v1: key }),
});

test("command invokes the private upload exactly once with the four explicit UUIDs and closes resources", async () => {
  const calls: unknown[] = [];
  let closeCalls = 0;
  const runtime: YoutubePrivateUploadCommandRuntime = {
    async execute(input) {
      calls.push(input);
      return { status: "COMPLETED", videoId: "abcdefghijk" };
    },
    async close() {
      closeCalls += 1;
    },
  };
  let runtimeCreations = 0;

  const output = await runYoutubePrivateUploadCommand(commandArguments, {
    environment,
    signal: new AbortController().signal,
    createRuntime(config) {
      runtimeCreations += 1;
      assert.equal(config.databaseUrl, environment.DATABASE_URL);
      assert.equal(config.tokenKeyRing.activeKeyVersion, "v1");
      return runtime;
    },
  });

  assert.deepEqual(output, {
    status: "COMPLETED",
    videoId: "abcdefghijk",
  });
  assert.equal(runtimeCreations, 1);
  assert.equal(calls.length, 1);
  const call = calls[0] as Record<string, unknown>;
  assert.deepEqual({
    ...call,
    signal: undefined,
  }, {
    stepRunId: commandArguments[0],
    workspaceId: commandArguments[1],
    productionRunId: commandArguments[2],
    platformConnectionId: commandArguments[3],
    signal: undefined,
  });
  assert.ok(call.signal instanceof AbortSignal);
  assert.equal(closeCalls, 1);
});

test("explicit recovery forwards the same four UUIDs to the existing runtime", async () => {
  let calls=0;
  const result=await runYoutubePrivateUploadCommand([...commandArguments,"--recover-undispatched"], {
    environment,signal:new AbortController().signal,
    createRuntime(){return {async execute(input) {
      calls++;
      assert.equal(input.stepRunId,commandArguments[0]);
      assert.equal(input.workspaceId,commandArguments[1]);
      assert.equal(input.productionRunId,commandArguments[2]);
      assert.equal(input.platformConnectionId,commandArguments[3]);
      assert.equal(input.recoverUndispatchedInitialization,true);
      return {status:"COMPLETED",videoId:"abcdefghijk"};
    },async close(){}};},
  });
  assert.equal(calls,1);
  assert.equal(result.status,"COMPLETED");
});

test("command rejects missing or malformed UUIDs before creating runtime resources", async () => {
  for (const arguments_ of [
    commandArguments.slice(0, 3),
    [...commandArguments, "--ignore-evidence"],
    [...commandArguments, "--recover-undispatched", "--recover-undispatched"],
    ["not-a-uuid", ...commandArguments.slice(1)],
  ]) {
    let runtimeCreations = 0;
    const output = await runYoutubePrivateUploadCommand(arguments_, {
      environment,
      signal: new AbortController().signal,
      createRuntime() {
        runtimeCreations += 1;
        throw new Error("must not create runtime");
      },
    });

    assert.deepEqual(output, {
      status: "FAILED",
      error: {
        code: "YOUTUBE_UPLOAD_COMMAND_INPUT_INVALID",
        message: "YouTube private upload command failed.",
      },
    });
    assert.equal(runtimeCreations, 0);
  }
});

test("command preserves a safe application error code while expurgating messages and closing resources", async () => {
  const secretSentinel = "provider-secret-sentinel";
  let closeCalls = 0;

  const output = await runYoutubePrivateUploadCommand(commandArguments, {
    environment,
    signal: new AbortController().signal,
    createRuntime() {
      return {
        async execute() {
          throw new StepExecutionError({
            classification: "PERMANENT",
            code: "YOUTUBE_OAUTH_REAUTH_REQUIRED",
            message: `must not leak ${secretSentinel}`,
          });
        },
        async close() {
          closeCalls += 1;
        },
      };
    },
  });

  assert.deepEqual(output, {
    status: "FAILED",
    error: {
      code: "YOUTUBE_OAUTH_REAUTH_REQUIRED",
      message: "YouTube private upload command failed.",
    },
  });
  assert.equal(JSON.stringify(output).includes(secretSentinel), false);
  assert.equal(closeCalls, 1);
});

test("command expurgates unexpected execution and resource-closing failures", async () => {
  for (const failurePoint of ["execute", "close"] as const) {
    const secretSentinel = `${failurePoint}-secret-sentinel`;
    const output = await runYoutubePrivateUploadCommand(commandArguments, {
      environment,
      signal: new AbortController().signal,
      createRuntime() {
        return {
          async execute() {
            if (failurePoint === "execute") throw new Error(secretSentinel);
            return { status: "COMPLETED" as const, videoId: "abcdefghijk" };
          },
          async close() {
            if (failurePoint === "close") throw new Error(secretSentinel);
          },
        };
      },
    });

    assert.deepEqual(output, {
      status: "FAILED",
      error: {
        code: "YOUTUBE_UPLOAD_COMMAND_FAILED",
        message: "YouTube private upload command failed.",
      },
    });
    assert.equal(JSON.stringify(output).includes(secretSentinel), false);
  }
});

test("command configuration validates the existing YouTube keyring without exposing its values", () => {
  const config = loadYoutubePrivateUploadCommandConfig(environment);

  assert.equal(config.tokenKeyRing.activeKeyVersion, "v1");
  assert.deepEqual(config.tokenKeyRing.keys, { v1: key });

  for (const overrides of [
    { MEDIAPILOT_YOUTUBE_TOKEN_ACTIVE_KEY_VERSION: undefined },
    { MEDIAPILOT_YOUTUBE_TOKEN_ACTIVE_KEY_VERSION: "missing" },
    { MEDIAPILOT_YOUTUBE_TOKEN_KEYS: "not-json" },
    { MEDIAPILOT_YOUTUBE_TOKEN_KEYS: JSON.stringify({ v1: "invalid" }) },
    { MEDIAPILOT_YOUTUBE_TOKEN_KEYS: `{"__proto__":"${key}"}` },
  ] as const) {
    const candidate: Record<string, string | undefined> = {
      ...environment,
      ...overrides,
    };
    assert.throws(
      () => loadYoutubePrivateUploadCommandConfig(candidate),
      (error: unknown) =>
        error instanceof Error &&
        error.message === "YouTube private upload command configuration is invalid.",
    );
  }
});

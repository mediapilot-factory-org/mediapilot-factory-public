import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  loadYoutubeOAuthConfig,
  loadYoutubeTokenKeyRingConfig,
  YOUTUBE_OAUTH_REDIRECT_URI_V1,
  YOUTUBE_READONLY_SCOPE_V1,
  YOUTUBE_UPLOAD_SCOPE_V1,
  YOUTUBE_METADATA_SCOPE_V1,
  YOUTUBE_OAUTH_SCOPES_V1,
} from "../src/youtube-oauth-config.js";

const completeEnvironment = {
  MEDIAPILOT_YOUTUBE_OAUTH_CLIENT_ID: "synthetic-client-id.apps.googleusercontent.com",
  MEDIAPILOT_YOUTUBE_OAUTH_CLIENT_SECRET: "synthetic-client-secret-for-tests",
  MEDIAPILOT_YOUTUBE_OAUTH_REDIRECT_URI: YOUTUBE_OAUTH_REDIRECT_URI_V1,
};
const completeTokenKeyEnvironment = {
  MEDIAPILOT_YOUTUBE_TOKEN_ACTIVE_KEY_VERSION: "v2",
  MEDIAPILOT_YOUTUBE_TOKEN_KEYS: JSON.stringify({
    v1: Buffer.alloc(32, 13).toString("base64url"),
    v2: Buffer.alloc(32, 17).toString("base64url"),
  }),
};

test("loads the exact complete YouTube OAuth runtime configuration", () => {
  const config = loadYoutubeOAuthConfig(completeEnvironment);

  assert.deepEqual(config, {
    clientId: completeEnvironment.MEDIAPILOT_YOUTUBE_OAUTH_CLIENT_ID,
    clientSecret: completeEnvironment.MEDIAPILOT_YOUTUBE_OAUTH_CLIENT_SECRET,
    redirectUri: YOUTUBE_OAUTH_REDIRECT_URI_V1,
  });
  assert.equal(YOUTUBE_READONLY_SCOPE_V1, "https://www.googleapis.com/auth/youtube.readonly");
  assert.equal(YOUTUBE_UPLOAD_SCOPE_V1, "https://www.googleapis.com/auth/youtube.upload");
  assert.equal(YOUTUBE_METADATA_SCOPE_V1, "https://www.googleapis.com/auth/youtube.force-ssl");
  assert.deepEqual(YOUTUBE_OAUTH_SCOPES_V1, [YOUTUBE_READONLY_SCOPE_V1, YOUTUBE_UPLOAD_SCOPE_V1, YOUTUBE_METADATA_SCOPE_V1]);
});

test("fails closed for every missing blank or partial OAuth variable", () => {
  for (const key of Object.keys(completeEnvironment) as (keyof typeof completeEnvironment)[]) {
    for (const invalidValue of [undefined, "", " ", ` ${completeEnvironment[key]}`, `${completeEnvironment[key]} `]) {
      const environment: Record<string, string | undefined> = { ...completeEnvironment, [key]: invalidValue };
      assert.throws(
        () => loadYoutubeOAuthConfig(environment),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, new RegExp(key));
          for (const value of Object.values(completeEnvironment)) assert.doesNotMatch(error.message, new RegExp(value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")));
          return true;
        },
      );
    }
  }

  assert.throws(
    () => loadYoutubeOAuthConfig({ ...completeEnvironment, MEDIAPILOT_YOUTUBE_OAUTH_CLIENT_ID: "x".repeat(2049) }),
    /MEDIAPILOT_YOUTUBE_OAUTH_CLIENT_ID/u,
  );
});

test("rejects every redirect URI except the exact production callback", () => {
  for (const redirectUri of [
    "http://api.example.invalid/api/v1/connections/youtube/callback",
    "https://api.example.invalid/api/v1/connections/youtube/callback/",
    "https://example.test/api/v1/connections/youtube/callback",
  ]) {
    assert.throws(
      () => loadYoutubeOAuthConfig({ ...completeEnvironment, MEDIAPILOT_YOUTUBE_OAUTH_REDIRECT_URI: redirectUri }),
      /MEDIAPILOT_YOUTUBE_OAUTH_REDIRECT_URI/u,
    );
  }
});

test("loads one bounded canonical token key ring for access and refresh ciphers", () => {
  const config = loadYoutubeTokenKeyRingConfig(completeTokenKeyEnvironment);

  assert.deepEqual(config, {
    activeKeyVersion: "v2",
    keys: JSON.parse(completeTokenKeyEnvironment.MEDIAPILOT_YOUTUBE_TOKEN_KEYS),
  });
  assert.equal(Object.isFrozen(config), true);
  assert.equal(Object.isFrozen(config.keys), true);
});

test("fails closed for malformed key-ring configuration without exposing values", () => {
  const secretSentinel = Buffer.alloc(32, 29).toString("base64url");
  const cases = [
    {},
    { MEDIAPILOT_YOUTUBE_TOKEN_ACTIVE_KEY_VERSION: "v1" },
    { ...completeTokenKeyEnvironment, MEDIAPILOT_YOUTUBE_TOKEN_ACTIVE_KEY_VERSION: "missing" },
    { ...completeTokenKeyEnvironment, MEDIAPILOT_YOUTUBE_TOKEN_ACTIVE_KEY_VERSION: "bad version" },
    { ...completeTokenKeyEnvironment, MEDIAPILOT_YOUTUBE_TOKEN_KEYS: "not-json" },
    { ...completeTokenKeyEnvironment, MEDIAPILOT_YOUTUBE_TOKEN_KEYS: "[]" },
    { ...completeTokenKeyEnvironment, MEDIAPILOT_YOUTUBE_TOKEN_KEYS: JSON.stringify({ v1: "not-base64" }) },
    { ...completeTokenKeyEnvironment, MEDIAPILOT_YOUTUBE_TOKEN_KEYS: JSON.stringify({ v1: secretSentinel }) },
    {
      MEDIAPILOT_YOUTUBE_TOKEN_ACTIVE_KEY_VERSION: "__proto__",
      MEDIAPILOT_YOUTUBE_TOKEN_KEYS: `{"__proto__":"${secretSentinel}"}`,
    },
    { ...completeTokenKeyEnvironment, MEDIAPILOT_YOUTUBE_TOKEN_KEYS: "x".repeat(8193) },
  ];
  for (const environment of cases) {
    assert.throws(
      () => loadYoutubeTokenKeyRingConfig(environment),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /MEDIAPILOT_YOUTUBE_TOKEN_/u);
        assert.doesNotMatch(error.message, new RegExp(secretSentinel));
        return true;
      },
    );
  }
});

test("server fails fast on OAuth configuration before database construction", () => {
  const environment = { ...process.env };
  delete environment.MEDIAPILOT_YOUTUBE_OAUTH_CLIENT_ID;
  delete environment.MEDIAPILOT_YOUTUBE_OAUTH_CLIENT_SECRET;
  delete environment.MEDIAPILOT_YOUTUBE_OAUTH_REDIRECT_URI;
  delete environment.DATABASE_URL;
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.resolve("tsx/cli")), "src/server.ts"],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: environment,
      encoding: "utf8",
      timeout: 15_000,
    },
  );
  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  const output = `${result.stdout}${result.stderr}`;
  assert.match(output, /MEDIAPILOT_YOUTUBE_OAUTH_CLIENT_ID/u);
  assert.doesNotMatch(output, /DATABASE_URL|listening/u);
});

test("server fails fast on token key-ring configuration before database construction", () => {
  const environment: Record<string, string | undefined> = {
    ...process.env,
    ...completeEnvironment,
  };
  delete environment.MEDIAPILOT_YOUTUBE_TOKEN_ACTIVE_KEY_VERSION;
  delete environment.MEDIAPILOT_YOUTUBE_TOKEN_KEYS;
  delete environment.DATABASE_URL;
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.resolve("tsx/cli")), "src/server.ts"],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: environment,
      encoding: "utf8",
      timeout: 15_000,
    },
  );
  assert.equal(result.error, undefined);
  assert.notEqual(result.status, 0);
  const output = `${result.stdout}${result.stderr}`;
  assert.match(output, /MEDIAPILOT_YOUTUBE_TOKEN_ACTIVE_KEY_VERSION/u);
  assert.doesNotMatch(output, /DATABASE_URL|listening/u);
});

test("Analytics consent is explicit opt-in and malformed settings fail closed",()=>{
 assert.equal(loadYoutubeOAuthConfig(completeEnvironment).enableAnalytics,undefined);
 assert.equal(loadYoutubeOAuthConfig({...completeEnvironment,MEDIAPILOT_YOUTUBE_OAUTH_ANALYTICS_ENABLED:"false"}).enableAnalytics,undefined);
 assert.equal(loadYoutubeOAuthConfig({...completeEnvironment,MEDIAPILOT_YOUTUBE_OAUTH_ANALYTICS_ENABLED:"true"}).enableAnalytics,true);
 for(const value of ["TRUE","yes",""," true"])assert.throws(()=>loadYoutubeOAuthConfig({...completeEnvironment,MEDIAPILOT_YOUTUBE_OAUTH_ANALYTICS_ENABLED:value}),/MEDIAPILOT_YOUTUBE_OAUTH_ANALYTICS_ENABLED/);
});

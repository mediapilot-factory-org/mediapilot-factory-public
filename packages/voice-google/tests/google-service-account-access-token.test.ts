import assert from "node:assert/strict";
import {
  generateKeyPairSync,
  verify,
} from "node:crypto";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  GoogleServiceAccountAccessTokenProvider,
  GoogleServiceAccountVoiceProvider,
  googleCloudPlatformScope,
  googleOAuthTokenEndpoint,
} from "../src/index.js";

function createCredentialsFixture(
  overrides: Readonly<Record<string, unknown>> = {},
) {
  const directory = mkdtempSync(join(tmpdir(), "mpf-google-auth-"));
  const path = join(directory, "service-account.json");
  const keys = generateKeyPairSync("rsa", {
    modulusLength: 2_048,
  });
  const privateKey = keys.privateKey.export({
    format: "pem",
    type: "pkcs8",
  }).toString();
  writeFileSync(
    path,
    JSON.stringify({
      type: "service_account",
      project_id: "test-project",
      private_key_id: "test-key-id",
      private_key: privateKey,
      client_email:
        "mpf-tts@test-project.iam.gserviceaccount.com",
      token_uri: googleOAuthTokenEndpoint,
      ...overrides,
    }),
    "utf8",
  );
  return Object.freeze({
    path,
    publicKey: keys.publicKey,
    cleanup() { rmSync(directory, { recursive: true, force: true }); },
  });
}

function tokenResponse(token: string): Response {
  return new Response(
    JSON.stringify({
      access_token: token,
      token_type: "Bearer",
      expires_in: 3_600,
    }),
    {
      status: 200,
      headers: { "content-type": "application/json" },
    },
  );
}

test("signs the canonical service-account JWT, caches it, then refreshes before expiry", async () => {
  const fixture = createCredentialsFixture();
  let nowMs = 1_800_000_000_000;
  let calls = 0;

  try {
    const provider = new GoogleServiceAccountAccessTokenProvider({
      credentialsFilePath: fixture.path,
      now: () => nowMs,
      transport: async (input, init) => {
        calls += 1;
        assert.equal(String(input), googleOAuthTokenEndpoint);
        assert.equal(init?.method, "POST");
        assert.equal(
          new Headers(init?.headers).get("content-type"),
          "application/x-www-form-urlencoded",
        );

        const form = new URLSearchParams(String(init?.body));
        assert.equal(
          form.get("grant_type"),
          "urn:ietf:params:oauth:grant-type:jwt-bearer",
        );
        const assertion = form.get("assertion");
        assert.ok(assertion);
        const parts = assertion.split(".");
        assert.equal(parts.length, 3);
        const header = JSON.parse(
          Buffer.from(parts[0]!, "base64url").toString("utf8"),
        ) as Record<string, unknown>;
        const claims = JSON.parse(
          Buffer.from(parts[1]!, "base64url").toString("utf8"),
        ) as Record<string, unknown>;
        assert.equal(header["alg"], "RS256");
        assert.equal(header["kid"], "test-key-id");
        assert.equal(
          claims["iss"],
          "mpf-tts@test-project.iam.gserviceaccount.com",
        );
        assert.equal(claims["scope"], googleCloudPlatformScope);
        assert.equal(claims["aud"], googleOAuthTokenEndpoint);
        assert.equal(
          Number(claims["exp"]) - Number(claims["iat"]),
          3_600,
        );
        assert.equal(
          verify(
            "RSA-SHA256",
            Buffer.from(`${parts[0]}.${parts[1]}`, "utf8"),
            fixture.publicKey,
            Buffer.from(parts[2]!, "base64url"),
          ),
          true,
        );
        return tokenResponse(`access-${calls}`);
      },
    });

    assert.equal(await provider.getAccessToken(), "access-1");
    assert.equal(await provider.getAccessToken(), "access-1");
    assert.equal(calls, 1);

    nowMs += 3_301_000;
    assert.equal(await provider.getAccessToken(), "access-2");
    assert.equal(calls, 2);
  }
  finally {
    fixture.cleanup();
  }
});

test("coalesces concurrent token refreshes into one OAuth exchange", async () => {
  const fixture = createCredentialsFixture();
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });

  try {
    const provider = new GoogleServiceAccountAccessTokenProvider({
      credentialsFilePath: fixture.path,
      transport: async () => {
        calls += 1;
        await gate;
        return tokenResponse("shared-token");
      },
    });

    const left = provider.getAccessToken();
    const right = provider.getAccessToken();
    release();
    assert.deepEqual(
      await Promise.all([left, right]),
      ["shared-token", "shared-token"],
    );
    assert.equal(calls, 1);
  }
  finally {
    fixture.cleanup();
  }
});

test("rejects credential files that redirect OAuth away from Google", () => {
  const fixture = createCredentialsFixture({
    token_uri: "https://example.invalid/token",
  });
  try {
    assert.throws(
      () => new GoogleServiceAccountAccessTokenProvider({
        credentialsFilePath: fixture.path,
      }),
      /canonical Google OAuth token endpoint/u,
    );
  }
  finally {
    fixture.cleanup();
  }
});

test("service-account voice readiness obtains OAuth automatically and never needs a static token", async () => {
  const fixture = createCredentialsFixture();
  let oauthCalls = 0;
  let voiceCalls = 0;

  try {
    const provider = new GoogleServiceAccountVoiceProvider({
      credentialsFilePath: fixture.path,
      voiceNameByProfileKey: {
        "test-profile": "fr-FR-Neural2-F",
      },
      oauthTransport: async () => {
        oauthCalls += 1;
        return tokenResponse("automatic-token");
      },
      transport: async (_input, init) => {
        voiceCalls += 1;
        assert.equal(
          new Headers(init?.headers).get("authorization"),
          "Bearer automatic-token",
        );
        return new Response(
          JSON.stringify({
            voices: [{ name: "fr-FR-Neural2-F" }],
          }),
          { status: 200 },
        );
      },
    });

    await provider.checkReadiness();
    await provider.checkReadiness();
    assert.equal(oauthCalls, 1);
    assert.equal(voiceCalls, 2);
  }
  finally {
    fixture.cleanup();
  }
});

test("an AUTH rejection invalidates the cached token but never replays the failed physical call", async () => {
  const fixture = createCredentialsFixture();
  let oauthCalls = 0;
  let voiceCalls = 0;

  try {
    const provider = new GoogleServiceAccountVoiceProvider({
      credentialsFilePath: fixture.path,
      voiceNameByProfileKey: {
        "test-profile": "fr-FR-Neural2-F",
      },
      oauthTransport: async () => {
        oauthCalls += 1;
        return tokenResponse(`automatic-token-${oauthCalls}`);
      },
      transport: async (_input, init) => {
        voiceCalls += 1;
        const authorization = new Headers(init?.headers).get("authorization");
        if (voiceCalls === 1) {
          assert.equal(authorization, "Bearer automatic-token-1");
          return new Response("{}", { status: 401 });
        }
        assert.equal(authorization, "Bearer automatic-token-2");
        return new Response(
          JSON.stringify({
            voices: [{ name: "fr-FR-Neural2-F" }],
          }),
          { status: 200 },
        );
      },
    });

    await assert.rejects(
      provider.checkReadiness(),
      (error: unknown) =>
        error instanceof Error && error.name === "VoiceProviderError",
    );
    assert.equal(voiceCalls, 1);
    assert.equal(oauthCalls, 1);

    await provider.checkReadiness();
    assert.equal(voiceCalls, 2);
    assert.equal(oauthCalls, 2);
  }
  finally {
    fixture.cleanup();
  }
});

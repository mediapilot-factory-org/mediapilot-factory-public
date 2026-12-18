import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import {
  parseApiCredentialRecoveryEnvironment,
  readApiCredentialRecoveryBearerToken,
} from "../src/security/api-credential-recovery-config.js";

const token = createHash("sha256").update("api-credential-recovery-config-test").digest("base64url");

const environment = {
  MEDIAPILOT_API_CREDENTIAL_RECOVERY_EXPECTED_DATABASE: "mediapilot_prod",
  MEDIAPILOT_API_CREDENTIAL_RECOVERY_OCCURRED_AT: "2026-09-10T08:05:00.000Z",
  MEDIAPILOT_API_CREDENTIAL_RECOVERY_WORKSPACE_ID: "86000000-0000-4000-8000-000000000001",
  MEDIAPILOT_API_CREDENTIAL_RECOVERY_OWNER_USER_ID: "86000000-0000-4000-8000-000000000002",
  MEDIAPILOT_API_CREDENTIAL_RECOVERY_CURRENT_CREDENTIAL_ID: "86000000-0000-4000-8000-000000000006",
  MEDIAPILOT_API_CREDENTIAL_RECOVERY_REPLACEMENT_CREDENTIAL_ID: "86000000-0000-4000-8000-000000000007",
  MEDIAPILOT_API_CREDENTIAL_RECOVERY_REPLACEMENT_LABEL: "Production operator v2",
  MEDIAPILOT_API_CREDENTIAL_RECOVERY_REASON: "Recover lost production operator credential",
  MEDIAPILOT_API_CREDENTIAL_RECOVERY_CORRELATION_ID: "86000000-0000-4000-8000-000000000008",
};

test("credential recovery secret can be supplied through bounded non-interactive stdin", async () => {
  const stdin = Readable.from([`${token}\n`]) as Readable & { isTTY?: boolean };
  stdin.isTTY = false;
  const value = await readApiCredentialRecoveryBearerToken(
    { MEDIAPILOT_API_CREDENTIAL_RECOVERY_TOKEN_STDIN: "1" },
    stdin,
  );
  assert.equal(value, token);
});

test("credential recovery rejects interactive stdin and ambiguous secret sources", async () => {
  const interactive = Readable.from([token]) as Readable & { isTTY?: boolean };
  interactive.isTTY = true;
  await assert.rejects(
    readApiCredentialRecoveryBearerToken(
      { MEDIAPILOT_API_CREDENTIAL_RECOVERY_TOKEN_STDIN: "1" },
      interactive,
    ),
    /Interactive terminal input is forbidden/,
  );
  await assert.rejects(
    readApiCredentialRecoveryBearerToken(
      {
        MEDIAPILOT_API_CREDENTIAL_RECOVERY_TOKEN_STDIN: "1",
        MEDIAPILOT_API_CREDENTIAL_RECOVERY_TOKEN_FILE: "/secret/token",
      },
      Readable.from([]),
    ),
    /Exactly one/,
  );
});

test("credential recovery environment parses only explicit bounded authority", () => {
  const input = parseApiCredentialRecoveryEnvironment(environment, token);
  assert.equal(input.workspaceId, environment.MEDIAPILOT_API_CREDENTIAL_RECOVERY_WORKSPACE_ID);
  assert.equal(input.ownerUserId, environment.MEDIAPILOT_API_CREDENTIAL_RECOVERY_OWNER_USER_ID);
  assert.equal(input.currentCredentialId, environment.MEDIAPILOT_API_CREDENTIAL_RECOVERY_CURRENT_CREDENTIAL_ID);
  assert.equal(input.replacementCredential.id, environment.MEDIAPILOT_API_CREDENTIAL_RECOVERY_REPLACEMENT_CREDENTIAL_ID);
  assert.equal(input.replacementCredential.rawBearerToken, token);
  assert.equal(input.replacementCredential.expiresAt, null);
});

test("credential recovery generates one exclusive 0600 bearer file without emitting secret material", async () => {
  const module = await import("../src/security/api-credential-recovery-config.js");
  const candidate = Reflect.get(module, "generateApiCredentialRecoveryBearerTokenFile");
  if (typeof candidate !== "function") {
    assert.fail("The governed bearer-file generator is missing.");
  }
  const generate = candidate as (path: string) => Promise<string>;
  const directory = await mkdtemp(join(tmpdir(), "mediapilot-credential-recovery-"));
  try {
    const tokenFile = join(directory, "bearer");
    const originalStdoutWrite = process.stdout.write;
    const originalStderrWrite = process.stderr.write;
    let stdout = "";
    let stderr = "";
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    }) as typeof process.stderr.write;
    let returnedPath: string;
    try {
      returnedPath = await generate(tokenFile);
    } finally {
      process.stdout.write = originalStdoutWrite;
      process.stderr.write = originalStderrWrite;
    }

    const bearer = await readFile(tokenFile, "utf8");
    const metadata = await stat(tokenFile);
    assert.equal(returnedPath, tokenFile);
    assert.equal(/^[A-Za-z0-9_-]{43}$/.test(bearer), true);
    assert.equal(metadata.mode & 0o777, 0o600);
    assert.equal(stdout, "");
    assert.equal(stderr, "");
    assert.ok(!returnedPath.includes(bearer));

    await assert.rejects(
      generate(tokenFile),
      (cause: unknown) => cause instanceof Error && "code" in cause && cause.code === "EEXIST",
    );
    const symlinkPath = join(directory, "bearer-link");
    await symlink(tokenFile, symlinkPath);
    await assert.rejects(
      generate(symlinkPath),
      (cause: unknown) => cause instanceof Error && "code" in cause && cause.code === "EEXIST",
    );
    assert.equal((await readFile(tokenFile, "utf8")) === bearer, true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
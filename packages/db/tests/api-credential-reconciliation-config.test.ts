import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  ApiCredentialReconciliationConfigError,
  formatApiCredentialReconciliationResult,
  parseApiCredentialReconciliationConfig,
} from "../src/security/api-credential-reconciliation-config.js";
import { ApiCredentialReconciliationError } from "../src/security/api-credential-reconciliation.js";
import { canonicalApiBearerPath } from "../src/security/api-credential-secret-file.js";
import { formatCredentialReconciliationFailure } from "../src/cli/reconcile-api-credential.js";

const environment = {
  MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_EXPECTED_DATABASE: "mediapilot_prod",
  MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_WORKSPACE_ID: "87000000-0000-4000-8000-000000000001",
  MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_OWNER_USER_ID: "87000000-0000-4000-8000-000000000002",
  MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_REASON: "Reconcile the designated API credential",
  MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_LABEL: "Production operator",
};

async function executeReconciliationCli(
  environment: Record<string, string>,
): Promise<Readonly<{ exitCode: number | null; stdout: string; stderr: string }>> {
  const cliPath = fileURLToPath(
    new URL("../src/cli/reconcile-api-credential.ts", import.meta.url),
  );
  const child = spawn(process.execPath, ["--import", "tsx", cliPath], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (exitCode) => {
      resolve(Object.freeze({ exitCode, stdout, stderr }));
    });
  });
}

test("reconciliation config rejects missing or invalid designated authority before database work", () => {
  assert.throws(
    () => parseApiCredentialReconciliationConfig({ ...environment, MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_WORKSPACE_ID: undefined }),
    /WORKSPACE_ID/,
  );
  assert.throws(
    () => parseApiCredentialReconciliationConfig({ ...environment, MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_OWNER_USER_ID: "not-a-uuid" }),
    /OWNER_USER_ID/,
  );
});

test("reconciliation config rejects empty expected database, reason, and replacement label", () => {
  for (const name of [
    "MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_EXPECTED_DATABASE",
    "MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_REASON",
    "MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_LABEL",
  ] as const) {
    assert.throws(
      () => parseApiCredentialReconciliationConfig({ ...environment, [name]: "" }),
      new RegExp(name),
    );
  }
});

test("reconciliation config uses only designated non-secret settings", () => {
  const result = parseApiCredentialReconciliationConfig({
    ...environment,
    MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_BEARER: "not-used-by-reconciliation",
  });

  assert.deepEqual(result, {
    expectedDatabaseName: "mediapilot_prod",
    workspaceId: "87000000-0000-4000-8000-000000000001",
    ownerUserId: "87000000-0000-4000-8000-000000000002",
    reason: "Reconcile the designated API credential",
    replacementLabel: "Production operator",
  });
});

test("reconciliation CLI formatter emits only allowlisted non-secret result metadata", () => {
  assert.equal(canonicalApiBearerPath, "/var/lib/mediapilot/secrets/core-api/bearer");

  const output = formatApiCredentialReconciliationResult({
    outcome: "CREDENTIAL_RECOVERED",
    credentialId: "87000000-0000-4000-8000-000000000003",
    previousCredentialId: "87000000-0000-4000-8000-000000000004",
    workspaceId: "87000000-0000-4000-8000-000000000001",
    ownerUserId: "87000000-0000-4000-8000-000000000002",
    correlationId: "87000000-0000-4000-8000-000000000005",
  });

  assert.deepEqual(JSON.parse(output), {
    outcome: "CREDENTIAL_RECOVERED",
    credentialId: "87000000-0000-4000-8000-000000000003",
    previousCredentialId: "87000000-0000-4000-8000-000000000004",
    workspaceId: "87000000-0000-4000-8000-000000000001",
    ownerUserId: "87000000-0000-4000-8000-000000000002",
    correlationId: "87000000-0000-4000-8000-000000000005",
  });
  for (const forbidden of ["rawBearerToken", "authorization", "tokenHash", "fileContent"]) {
    assert.equal(output.includes(forbidden), false);
  }
});

test("reconciliation CLI failure output never serializes sensitive-shaped environment values", async () => {
  const syntheticBearerLikeInput = "synthetic-bearer-like-input";
  const syntheticDatabaseUrl = "postgresql://synthetic-user:synthetic-password@invalid.test:5432/db";
  const result = await executeReconciliationCli({
    ...environment,
    DATABASE_URL: syntheticDatabaseUrl,
    MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_BEARER: syntheticBearerLikeInput,
    MEDIAPILOT_API_CREDENTIAL_RECONCILIATION_WORKSPACE_ID: "invalid-uuid",
  });

  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.deepEqual(JSON.parse(result.stderr), {
    code: "CREDENTIAL_RECONCILIATION_CONFIG_INVALID",
    message: "Credential reconciliation failed.",
  });
  for (const forbidden of [
    syntheticBearerLikeInput,
    syntheticDatabaseUrl,
    "must be a canonical UUID",
  ]) {
    assert.equal(result.stdout.includes(forbidden), false);
    assert.equal(result.stderr.includes(forbidden), false);
  }
});

test("generic filesystem failures expose only the allowlisted technical metadata", () => {
  const error = Object.assign(new Error("Bearer SECRET_VALUE"), {
    code: "EACCES",
    errno: -13,
    syscall: "open",
    path: canonicalApiBearerPath,
    stack: "Bearer SECRET_VALUE",
  });

  assert.deepEqual(JSON.parse(formatCredentialReconciliationFailure(error)), {
    code: "CREDENTIAL_RECONCILIATION_FAILED",
    message: "Credential reconciliation failed.",
    errorClass: "Error",
    underlyingCode: "EACCES",
    errno: -13,
    syscall: "open",
    path: canonicalApiBearerPath,
  });
});

test("generic PostgreSQL failures expose SQLSTATE but omit query diagnostics", () => {
  const error = Object.assign(new Error("Bearer SECRET_VALUE"), {
    name: "DatabaseError",
    code: "42P01",
    schema: "public",
    table: "workspaces",
    column: "status",
    constraint: "workspaces_status_check",
    query: "SELECT secret FROM credentials",
    detail: "Bearer SECRET_VALUE",
    hint: "postgresql://user:password@host/db",
  });

  assert.deepEqual(JSON.parse(formatCredentialReconciliationFailure(error)), {
    code: "CREDENTIAL_RECONCILIATION_FAILED",
    message: "Credential reconciliation failed.",
    errorClass: "DatabaseError",
    underlyingCode: "42P01",
    schema: "public",
    table: "workspaces",
    column: "status",
    constraint: "workspaces_status_check",
  });
});

test("generic failure output never serializes sensitive exception fields or recursive causes", () => {
  const syntheticBearer = "Bearer SECRET_VALUE";
  const syntheticDatabaseUrl = "postgresql://user:password@host/db";
  const error = Object.assign(new Error(syntheticBearer), {
    name: "Error",
    code: "EACCES",
    detail: syntheticBearer,
    hint: syntheticDatabaseUrl,
    stack: syntheticDatabaseUrl,
    cause: { message: syntheticBearer, tokenHash: syntheticDatabaseUrl },
  });

  const output = formatCredentialReconciliationFailure(error);

  for (const forbidden of [syntheticBearer, syntheticDatabaseUrl, "detail", "hint", "stack", "cause", "tokenHash"]) {
    assert.equal(output.includes(forbidden), false);
  }
});

test("typed reconciliation and configuration errors retain their exact legacy failure format", () => {
  for (const [error, code] of [
    [
      new ApiCredentialReconciliationError(
        "CREDENTIAL_RECONCILIATION_AUTHORITY_NOT_FOUND",
        "not emitted",
      ),
      "CREDENTIAL_RECONCILIATION_AUTHORITY_NOT_FOUND",
    ],
    [new ApiCredentialReconciliationConfigError("not emitted"), "CREDENTIAL_RECONCILIATION_CONFIG_INVALID"],
  ] as const) {
    assert.deepEqual(JSON.parse(formatCredentialReconciliationFailure(error)), {
      code,
      message: "Credential reconciliation failed.",
    });
  }
});

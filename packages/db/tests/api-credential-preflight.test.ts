import assert from "node:assert/strict";
import test from "node:test";

import type { Pool } from "pg";

import {
  canonicalApiCredentialSecretDirectory,
  canonicalApiCredentialSecretRootDirectory,
  createApiCredentialPreflightTestHarness,
  createCanonicalApiCredentialSecretMetadataInspectorTestHarness,
  formatApiCredentialPreflightResult,
  type ApiCredentialSecretMetadata,
} from "../src/security/api-credential-preflight.js";

const workspaceId = "87000000-0000-4000-8000-000000000001";
const ownerUserId = "87000000-0000-4000-8000-000000000002";

function reconciliationInput() {
  return {
    expectedDatabaseName: "mediapilot_preflight_test",
    workspaceId,
    ownerUserId,
  };
}

function presentSecretMetadata(): ApiCredentialSecretMetadata {
  return {
    state: "PRESENT",
    regularFile: true,
    symlink: false,
    ownerUid: 20_001,
    ownerGid: 20_001,
    mode: "0600",
  };
}

test("preflight pins authority discovery to a verified read-only PostgreSQL transaction", async () => {
  const statements: string[] = [];
  const client = {
    async query<Row extends object>(statement: string): Promise<{
      rows: Row[];
      rowCount: number;
    }> {
      statements.push(statement);
      if (statement === "SHOW transaction_read_only") {
        return { rows: [{ transaction_read_only: "on" }] as Row[], rowCount: 1 };
      }
      if (statement.includes("current_database()")) {
        return { rows: [{ name: "mediapilot_preflight_test" }] as Row[], rowCount: 1 };
      }
      if (statement.includes("FROM workspaces AS workspace")) {
        return { rows: [{}] as Row[], rowCount: 1 };
      }
      if (statement.includes("FROM api_credentials")) {
        return {
          rows: [{
            credential_id: "87000000-0000-4000-8000-000000000003",
            user_id: ownerUserId,
            workspace_id: workspaceId,
            token_hash: "not-emitted-by-preflight",
            status: "ACTIVE",
            expires_at: null,
          }] as Row[],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
    release(): void {},
  };
  const pool = { connect: async () => client } as unknown as Pool;
  const preflight = createApiCredentialPreflightTestHarness({
    inspectSecret: async () => presentSecretMetadata(),
  });

  const result = await preflight.preflight(pool, reconciliationInput());

  assert.deepEqual(result, {
    outcome: "CREDENTIAL_PREFLIGHT_READY",
    authority: {
      workspace: "ACTIVE",
      owner: "ACTIVE_OWNER",
      activeCredential: "SINGLE",
    },
    secretFile: presentSecretMetadata(),
  });
  assert.equal(statements[0], "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  assert.ok(statements.includes("SHOW transaction_read_only"));
  assert.equal(statements.at(-1), "COMMIT");
  assert.equal(statements.some((statement) => /\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP)\b/u.test(statement)), false);
});

test("canonical secret metadata inspection uses lstat only and does not open bearer material", async () => {
  const inspectedPaths: string[] = [];
  const inspector = createCanonicalApiCredentialSecretMetadataInspectorTestHarness({
    async lstat(path: string) {
      inspectedPaths.push(path);
      if (path === canonicalApiCredentialSecretRootDirectory) {
        return { type: "directory", uid: 0, gid: 0, mode: 0o755 };
      }
      if (path === canonicalApiCredentialSecretDirectory) {
        return { type: "directory", uid: 20_001, gid: 20_001, mode: 0o700 };
      }
      const error = new Error("missing");
      Object.assign(error, { code: "ENOENT" });
      throw error;
    },
  });

  const result = await inspector.inspect("/var/lib/mediapilot/secrets/core-api/bearer");

  assert.deepEqual(result, { state: "MISSING", regularFile: false, symlink: false });
  assert.deepEqual(inspectedPaths, [
    canonicalApiCredentialSecretRootDirectory,
    canonicalApiCredentialSecretDirectory,
    "/var/lib/mediapilot/secrets/core-api/bearer",
  ]);
});

test("preflight output contains only safe authority and file metadata", () => {
  const output = formatApiCredentialPreflightResult({
    outcome: "CREDENTIAL_PREFLIGHT_READY",
    authority: {
      workspace: "ACTIVE",
      owner: "ACTIVE_OWNER",
      activeCredential: "SINGLE",
    },
    secretFile: presentSecretMetadata(),
  });

  assert.deepEqual(JSON.parse(output), {
    outcome: "CREDENTIAL_PREFLIGHT_READY",
    authority: {
      workspace: "ACTIVE",
      owner: "ACTIVE_OWNER",
      activeCredential: "SINGLE",
    },
    secretFile: presentSecretMetadata(),
  });
  assert.doesNotMatch(output, /token|bearer|hash|authorization|secret.*content/iu);
});

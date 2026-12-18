import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildReceiptManifest,
  canonicalJson,
  createSignedEnvelope,
  exportReceiptSnapshot,
  readAndVerifyPackage,
  validateReceiptManifest,
  verifySignedEnvelope,
  writeEncryptedPackage,
} from "../packages/db/scripts/g03-erasure-receipts-lib.mjs";

const migrationChecksum = "a".repeat(64);
const ids = {
  receiptA: "11111111-1111-4111-8111-111111111111",
  receiptB: "22222222-2222-4222-8222-222222222222",
  workspace: "33333333-3333-4333-8333-333333333333",
  channel: "44444444-4444-4444-8444-444444444444",
  connectionA: "55555555-5555-4555-8555-555555555555",
  connectionB: "66666666-6666-4666-8666-666666666666",
  actor: "77777777-7777-4777-8777-777777777777",
};

const rows = [
  {
    id: ids.receiptB,
    workspaceId: ids.workspace,
    channelProfileId: ids.channel,
    platformConnectionId: ids.connectionB,
    requestedBy: null,
    reason: "EXTERNAL_REVOCATION",
    effectiveAt: "2026-10-20T00:00:00.000Z",
    requestedAt: "2026-10-20T00:01:00.000Z",
    deadlineAt: "2026-11-19T00:00:00.000Z",
    revocationStatus: "UNKNOWN",
    localErasedAt: null,
    erasureTxid: null,
  },
  {
    id: ids.receiptA,
    workspaceId: ids.workspace,
    channelProfileId: ids.channel,
    platformConnectionId: ids.connectionA,
    requestedBy: ids.actor,
    reason: "USER_DELETION",
    effectiveAt: "2026-10-19T00:00:00.000Z",
    requestedAt: "2026-10-19T00:02:00.000Z",
    deadlineAt: "2026-10-26T00:00:00.000Z",
    revocationStatus: "CONFIRMED",
    localErasedAt: "2026-10-19T00:03:00.000Z",
    erasureTxid: "9001",
  },
];

function manifest(overrides = {}) {
  return buildReceiptManifest({
    source: {
      databaseName: "mediapilot_receipts_test",
      databaseOid: "16384",
      serverVersionNum: "180004",
      migrationName: "0049_youtube_authorized_data_erasure",
      migrationChecksum,
    },
    snapshot: {
      capturedAt: "2026-10-21T10:00:00.000Z",
      txidSnapshot: "9002:9002:",
    },
    rows,
    ...overrides,
  });
}

test("builds a deterministic complete manifest sorted by internal receipt identity", () => {
  const value = manifest();

  assert.equal(value.schemaVersion, "g03-erasure-receipts-manifest.v1");
  assert.equal(value.coverage.rowCount, 2);
  assert.deepEqual(
    value.receipts.map((row) => row.id),
    [ids.receiptA, ids.receiptB],
  );
  assert.equal(value.coverage.firstRequestedAt, "2026-10-19T00:02:00.000Z");
  assert.equal(value.coverage.lastRequestedAt, "2026-10-20T00:01:00.000Z");
  assert.match(value.coverage.receiptSetSha256, /^[a-f0-9]{64}$/u);
  assert.equal(canonicalJson(value), canonicalJson(manifest()));
  assert.doesNotThrow(() =>
    validateReceiptManifest(value, {
      expectedSourceDatabase: "mediapilot_receipts_test",
    expectedMigrationChecksum: migrationChecksum,
      minimumCapturedAt: "2026-10-21T09:59:59.000Z",
    }),
  );
});

test("rejects incomplete stale malformed or non-test receipt manifests", () => {
  const base = manifest();
  const missing = structuredClone(base);
  missing.receipts.pop();
  assert.throws(
    () => validateReceiptManifest(missing, {
      expectedSourceDatabase: "mediapilot_receipts_test",
    expectedMigrationChecksum: migrationChecksum,
      minimumCapturedAt: "2026-10-21T09:00:00.000Z",
    }),
    /coverage/u,
  );

  assert.throws(
    () => validateReceiptManifest(base, {
      expectedSourceDatabase: "mediapilot_receipts_test",
    expectedMigrationChecksum: migrationChecksum,
      minimumCapturedAt: "2026-10-21T10:00:00.001Z",
    }),
    /old/u,
  );
  assert.throws(
    () => buildReceiptManifest({
      source: { ...base.source, databaseName: "mediapilot_factory" },
      snapshot: base.snapshot,
      rows,
    }),
    /test database/u,
  );
  assert.throws(
    () => buildReceiptManifest({
      source: base.source,
      snapshot: base.snapshot,
      rows: [{ ...rows[0], deadlineAt: "2026-12-01T00:00:00.000Z" }],
    }),
    /deadline/u,
  );
  assert.throws(
    () => buildReceiptManifest({
      source: base.source,
      snapshot: base.snapshot,
      rows: [rows[0], { ...rows[1], platformConnectionId: rows[0].platformConnectionId }],
    }),
    /duplicate/u,
  );
});

test("signs canonical manifests with a separately trusted Ed25519 identity", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const envelope = createSignedEnvelope(manifest(), privateKey);
  const verified = verifySignedEnvelope(envelope, publicKey, {
    expectedSourceDatabase: "mediapilot_receipts_test",
    expectedMigrationChecksum: migrationChecksum,
    minimumCapturedAt: "2026-10-21T10:00:00.000Z",
  });

  assert.deepEqual(verified, manifest());
  assert.match(envelope.signingKeySha256, /^[a-f0-9]{64}$/u);

  const forged = structuredClone(envelope);
  forged.manifest.receipts[0].revocationStatus = "UNKNOWN";
  assert.throws(
    () => verifySignedEnvelope(forged, publicKey, {
      expectedSourceDatabase: "mediapilot_receipts_test",
    expectedMigrationChecksum: migrationChecksum,
      minimumCapturedAt: "2026-10-21T10:00:00.000Z",
    }),
    /digest|signature/u,
  );

  const other = generateKeyPairSync("ed25519");
  assert.throws(
    () => verifySignedEnvelope(envelope, other.publicKey, {
      expectedSourceDatabase: "mediapilot_receipts_test",
    expectedMigrationChecksum: migrationChecksum,
      minimumCapturedAt: "2026-10-21T10:00:00.000Z",
    }),
    /signing key/u,
  );
});

test("writes only an encrypted partial then publishes without overwrite and proves readback", async () => {
  const directory = await mkdtemp(join(tmpdir(), "g03-receipts-"));
  const outputPath = join(directory, "snapshot.json.age");
  const envelope = createSignedEnvelope(
    manifest(),
    generateKeyPairSync("ed25519").privateKey,
  );
  const encrypt = async ({ plaintext, partialPath }) => {
    const { open } = await import("node:fs/promises");
    const handle = await open(partialPath, "wx", 0o600);
    await handle.writeFile(`synthetic-age:${plaintext}`, "utf8");
    await handle.sync();
    await handle.close();
  };

  const proof = await writeEncryptedPackage({
    envelope,
    outputPath,
    ageRecipient: "age1" + "q".repeat(58),
    encrypt,
    now: () => new Date("2026-10-21T10:05:00.000Z"),
  });

  assert.equal(proof.schemaVersion, "g03-erasure-receipts-readback.v1");
  assert.equal(proof.destinationPrefix, "g03-erasure-receipts/mediapilot_factory/");
  assert.equal((await stat(outputPath)).size, proof.ciphertextSizeBytes);
  assert.match(proof.ciphertextSha256, /^[a-f0-9]{64}$/u);
  assert.equal((await readFile(outputPath, "utf8")).startsWith("synthetic-age:"), true);
  assert.equal(await stat(`${outputPath}.proof.json`).then(() => true), true);
  await assert.rejects(
    writeEncryptedPackage({ envelope, outputPath, ageRecipient: "age1" + "q".repeat(58), encrypt }),
    /exists/u,
  );
});

test("leaves a non-final partial and emits no receipt data when age fails", async () => {
  const directory = await mkdtemp(join(tmpdir(), "g03-receipts-fail-"));
  const outputPath = join(directory, "snapshot.json.age");
  const envelope = createSignedEnvelope(manifest(), generateKeyPairSync("ed25519").privateKey);
  const logs = [];

  await assert.rejects(
    writeEncryptedPackage({
      envelope,
      outputPath,
      ageRecipient: "age1" + "q".repeat(58),
      encrypt: async ({ partialPath }) => {
        const { open } = await import("node:fs/promises");
        const handle = await open(partialPath, "wx", 0o600);
        await handle.writeFile("age-partial", "utf8");
        await handle.close();
        throw new Error("synthetic age exit 72");
      },
      log: (line) => logs.push(line),
    }),
    /age exit 72/u,
  );
  await assert.rejects(stat(outputPath), /ENOENT/u);
  assert.equal((await stat(`${outputPath}.part`)).size > 0, true);
  assert.equal(logs.join("\n").includes(ids.receiptA), false);
  assert.equal(logs.join("\n").includes(ids.connectionA), false);
});

test("verifies ciphertext readback signature AEAD boundary source dates and coverage before recovery", async () => {
  const directory = await mkdtemp(join(tmpdir(), "g03-receipts-verify-"));
  const outputPath = join(directory, "snapshot.json.age");
  const keys = generateKeyPairSync("ed25519");
  const envelope = createSignedEnvelope(manifest(), keys.privateKey);
  await writeEncryptedPackage({
    envelope,
    outputPath,
    ageRecipient: "age1" + "q".repeat(58),
    encrypt: async ({ plaintext, partialPath }) => writeFile(partialPath, `synthetic-age:${plaintext}`, { flag: "wx", mode: 0o600 }),
  });
  const decrypt = async ({ inputPath, ageIdentityPath }) => {
    if (ageIdentityPath !== "synthetic-identity") throw new Error("age decryption failed with exit 1");
    const encrypted = await readFile(inputPath, "utf8");
    if (!encrypted.startsWith("synthetic-age:")) throw new Error("age authentication failed");
    return encrypted.slice("synthetic-age:".length);
  };

  const verified = await readAndVerifyPackage({
    inputPath: outputPath,
    proofPath: `${outputPath}.proof.json`,
    ageIdentityPath: "synthetic-identity",
    publicKey: keys.publicKey,
    expectedSigningKeySha256: envelope.signingKeySha256,
    expectedSourceDatabase: "mediapilot_receipts_test",
    expectedMigrationChecksum: migrationChecksum,
    minimumCapturedAt: "2026-10-21T10:00:00.000Z",
    decrypt,
  });
  assert.equal(verified.coverage.rowCount, 2);

  await assert.rejects(
    readAndVerifyPackage({
      inputPath: outputPath,
      proofPath: `${outputPath}.proof.json`,
      ageIdentityPath: "wrong-identity",
      publicKey: keys.publicKey,
      expectedSigningKeySha256: envelope.signingKeySha256,
      expectedSourceDatabase: "mediapilot_receipts_test",
    expectedMigrationChecksum: migrationChecksum,
      minimumCapturedAt: "2026-10-21T10:00:00.000Z",
      decrypt,
    }),
    /decryption failed/u,
  );

  await writeFile(outputPath, "truncated", "utf8");
  await assert.rejects(
    readAndVerifyPackage({
      inputPath: outputPath,
      proofPath: `${outputPath}.proof.json`,
      ageIdentityPath: "synthetic-identity",
      publicKey: keys.publicKey,
      expectedSigningKeySha256: envelope.signingKeySha256,
      expectedSourceDatabase: "mediapilot_receipts_test",
    expectedMigrationChecksum: migrationChecksum,
      minimumCapturedAt: "2026-10-21T10:00:00.000Z",
      decrypt,
    }),
    /readback/u,
  );
});

test("the operator CLI rejects export before database construction unless explicitly authorized", () => {
  const cli = fileURLToPath(new URL("../packages/db/scripts/g03-erasure-receipts.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [cli, "export", "--database-url", "postgres://ignored/mediapilot_test"], {
    encoding: "utf8",
    env: { ...process.env, MEDIAPILOT_G03_RECEIPT_EXPORT_AUTHORIZED: "false" },
  });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /explicit authorization/u);
  assert.doesNotMatch(run.stderr, /postgres:\/\//u);
});

class FakeClient {
  constructor({ missingMigration = false, missingColumn = false, wrongColumnType = false, missingProtectionTrigger = false, extraRows = 0 } = {}) {
    this.commands = [];
    this.missingMigration = missingMigration;
    this.missingColumn = missingColumn;
    this.wrongColumnType = wrongColumnType;
    this.missingProtectionTrigger = missingProtectionTrigger;
    this.extraRows = extraRows;
  }
  async query(sql) {
    this.commands.push(sql.replace(/\s+/gu, " ").trim());
    if (/schema_migrations/u.test(sql)) {
      return { rows: this.missingMigration ? [] : [{ name: "0049_youtube_authorized_data_erasure", checksum: migrationChecksum }] };
    }
    if (/information_schema\.columns/u.test(sql)) {
      const columns = [
        ["id", "uuid", "NO"], ["workspace_id", "uuid", "NO"], ["channel_profile_id", "uuid", "NO"],
        ["platform_connection_id", "uuid", "NO"], ["requested_by", "uuid", "YES"], ["reason", "text", "NO"],
        ["effective_at", "timestamp with time zone", "NO"], ["requested_at", "timestamp with time zone", "NO"],
        ["deadline_at", "timestamp with time zone", "NO"], ["revocation_status", "text", "NO"],
        ["local_erased_at", "timestamp with time zone", "YES"], ["erasure_txid", "bigint", "YES"],
      ];
      if (this.wrongColumnType) columns[0][1] = "text";
      return { rows: (this.missingColumn ? columns.slice(1) : columns).map(([column_name, data_type, is_nullable]) => ({ column_name, data_type, is_nullable })) };
    }
    if (/pg_trigger/u.test(sql)) return { rows: (this.missingProtectionTrigger ? ["youtube_data_erasure_receipt_protected"] : ["youtube_data_erasure_receipt_protected", "youtube_data_erasure_truncate"]).map((trigger_name) => ({ trigger_name })) };
    if (/current_database/u.test(sql)) {
      return { rows: [{ database_name: "mediapilot_receipts_test", database_oid: "16384", server_version_num: "180004", captured_at: new Date("2026-10-21T10:00:00.000Z"), txid_snapshot: "9002:9002:" }] };
    }
    if (/count\(\*\)/u.test(sql)) return { rows: [{ row_count: String(rows.length + this.extraRows) }] };
    if (/FROM (?:public\.)?youtube_data_erasure_requests/u.test(sql)) return { rows: rows.map((row) => ({ ...row })) };
    return { rows: [] };
  }
}

test("exports one complete READ ONLY repeatable-read snapshot and stops on schema or coverage gaps", async () => {
  const client = new FakeClient();
  const value = await exportReceiptSnapshot(client, { migrationChecksum, maxReceipts: 10 });

  assert.equal(value.coverage.rowCount, 2);
  assert.match(client.commands[0], /^BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY DEFERRABLE$/u);
  assert.equal(client.commands.at(-1), "ROLLBACK");

  await assert.rejects(
    exportReceiptSnapshot(new FakeClient({ missingMigration: true }), { migrationChecksum, maxReceipts: 10 }),
    /migration 0049/u,
  );
  await assert.rejects(
    exportReceiptSnapshot(new FakeClient({ missingColumn: true }), { migrationChecksum, maxReceipts: 10 }),
    /table schema/u,
  );
  await assert.rejects(
    exportReceiptSnapshot(new FakeClient({ wrongColumnType: true }), { migrationChecksum, maxReceipts: 10 }),
    /table schema/u,
  );
  await assert.rejects(
    exportReceiptSnapshot(new FakeClient({ missingProtectionTrigger: true }), { migrationChecksum, maxReceipts: 10 }),
    /protection triggers/u,
  );
  await assert.rejects(
    exportReceiptSnapshot(new FakeClient({ extraRows: 1 }), { migrationChecksum, maxReceipts: 10 }),
    /coverage/u,
  );
  await assert.rejects(
    exportReceiptSnapshot(new FakeClient(), { migrationChecksum, maxReceipts: 1 }),
    /limit/u,
  );
});

test("rejects a trusted signature over an incompatible migration revision", () => {
  const keys = generateKeyPairSync("ed25519");
  const value = manifest();
  value.source.migrationChecksum = "b".repeat(64);
  const envelope = createSignedEnvelope(value, keys.privateKey);
  assert.throws(() => verifySignedEnvelope(envelope, keys.publicKey, {
    expectedSourceDatabase: "mediapilot_receipts_test",
    expectedMigrationChecksum: migrationChecksum,
    minimumCapturedAt: "2026-10-21T10:00:00.000Z",
  }), /migration.*checksum/u);
});

test("exports public receipts even when a search_path table shadows them", async () => {
  class ShadowClient extends FakeClient {
    async query(sql) {
      if (/FROM youtube_data_erasure_requests/u.test(sql)) {
        return { rows: /count\(\*\)/u.test(sql) ? [{ row_count: "0" }] : [] };
      }
      return super.query(sql);
    }
  }
  const value = await exportReceiptSnapshot(new ShadowClient(), { migrationChecksum, maxReceipts: 10 });
  assert.equal(value.coverage.rowCount, 2);
  assert.deepEqual(value.receipts.map(row => row.id), [ids.receiptA, ids.receiptB]);
});

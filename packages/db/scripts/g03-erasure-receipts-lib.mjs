import {
  createHash,
  createPublicKey,
  sign,
  verify,
} from "node:crypto";
import {
  access,
  link,
  open,
  readFile,
  unlink,
} from "node:fs/promises";
import { basename } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const RECEIPT_MANIFEST_SCHEMA = "g03-erasure-receipts-manifest.v1";
export const SIGNED_ENVELOPE_SCHEMA = "g03-erasure-receipts-signed.v1";
export const READBACK_SCHEMA = "g03-erasure-receipts-readback.v1";
export const DESTINATION_PREFIX = "g03-erasure-receipts/mediapilot_factory/";
export const MIGRATION_NAME = "0049_youtube_authorized_data_erasure";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const ageRecipientPattern = /^age1[0-9a-z]{58}$/u;
const reasons = new Set(["USER_WITHDRAWAL", "USER_DELETION", "EXTERNAL_REVOCATION", "POLICY_EXPIRY"]);
const revocationStatuses = new Set(["PENDING", "CONFIRMED", "UNKNOWN", "NOT_REQUIRED"]);
const receiptKeys = ["id", "workspaceId", "channelProfileId", "platformConnectionId", "requestedBy", "reason", "effectiveAt", "requestedAt", "deadlineAt", "revocationStatus", "localErasedAt", "erasureTxid"];
const tableSchema = [
  ["id", "uuid", "NO"], ["workspace_id", "uuid", "NO"], ["channel_profile_id", "uuid", "NO"],
  ["platform_connection_id", "uuid", "NO"], ["requested_by", "uuid", "YES"], ["reason", "text", "NO"],
  ["effective_at", "timestamp with time zone", "NO"], ["requested_at", "timestamp with time zone", "NO"],
  ["deadline_at", "timestamp with time zone", "NO"], ["revocation_status", "text", "NO"],
  ["local_erased_at", "timestamp with time zone", "YES"], ["erasure_txid", "bigint", "YES"],
].map(([column_name, data_type, is_nullable]) => ({ column_name, data_type, is_nullable }));

function fail(message) {
  throw new Error(`G03 receipt validation failed: ${message}`);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function canonicalJson(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value !== "object") fail("canonical JSON contains an unsupported value");
  return `{${Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`)
    .join(",")}}`;
}

function exactKeys(value, expected, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail(`${label} must be an object`);
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (canonicalJson(actual) !== canonicalJson(wanted)) fail(`${label} has an incompatible shape`);
}

function canonicalIso(value, label) {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) {
    fail(`${label} must be canonical UTC ISO 8601`);
  }
  return value;
}

function uuid(value, label) {
  if (typeof value !== "string" || !uuidPattern.test(value)) fail(`${label} must be a canonical UUID`);
  return value;
}

function normalizeRow(row) {
  exactKeys(row, receiptKeys, "receipt");
  const normalized = {
    id: uuid(row.id, "receipt.id"),
    workspaceId: uuid(row.workspaceId, "receipt.workspaceId"),
    channelProfileId: uuid(row.channelProfileId, "receipt.channelProfileId"),
    platformConnectionId: uuid(row.platformConnectionId, "receipt.platformConnectionId"),
    requestedBy: row.requestedBy === null ? null : uuid(row.requestedBy, "receipt.requestedBy"),
    reason: row.reason,
    effectiveAt: canonicalIso(row.effectiveAt, "receipt.effectiveAt"),
    requestedAt: canonicalIso(row.requestedAt, "receipt.requestedAt"),
    deadlineAt: canonicalIso(row.deadlineAt, "receipt.deadlineAt"),
    revocationStatus: row.revocationStatus,
    localErasedAt: row.localErasedAt === null ? null : canonicalIso(row.localErasedAt, "receipt.localErasedAt"),
    erasureTxid: row.erasureTxid,
  };
  if (!reasons.has(normalized.reason)) fail("receipt reason is incompatible");
  if (!revocationStatuses.has(normalized.revocationStatus)) fail("receipt revocation status is incompatible");
  if ((normalized.localErasedAt === null) !== (normalized.erasureTxid === null)) fail("local erasure identity is incomplete");
  if (normalized.erasureTxid !== null && (typeof normalized.erasureTxid !== "string" || !/^[1-9][0-9]*$/u.test(normalized.erasureTxid))) {
    fail("erasure transaction identity is invalid");
  }
  const effective = Date.parse(normalized.effectiveAt);
  const requested = Date.parse(normalized.requestedAt);
  const deadline = Date.parse(normalized.deadlineAt);
  if (effective > requested) fail("effective date follows requested date");
  const maximumHours = normalized.reason === "EXTERNAL_REVOCATION" ? 720 : normalized.reason === "POLICY_EXPIRY" ? 0 : 168;
  if (deadline > effective + maximumHours * 3_600_000) fail("deadline exceeds the G03 reason boundary");
  return normalized;
}

function validateSource(source) {
  exactKeys(source, ["databaseName", "databaseOid", "serverVersionNum", "migrationName", "migrationChecksum"], "source");
  if (typeof source.databaseName !== "string" || !/^[a-z0-9_]*test[a-z0-9_]*$/u.test(source.databaseName)) fail("source must be a test database");
  if (typeof source.databaseOid !== "string" || !/^[1-9][0-9]*$/u.test(source.databaseOid)) fail("database OID is invalid");
  if (typeof source.serverVersionNum !== "string" || !/^[1-9][0-9]{4,5}$/u.test(source.serverVersionNum)) fail("server version is invalid");
  if (source.migrationName !== MIGRATION_NAME || !sha256Pattern.test(source.migrationChecksum)) fail("migration 0049 identity is invalid");
}

export function buildReceiptManifest({ source, snapshot, rows }) {
  validateSource(source);
  exactKeys(snapshot, ["capturedAt", "txidSnapshot"], "snapshot");
  const capturedAt = canonicalIso(snapshot.capturedAt, "snapshot.capturedAt");
  if (typeof snapshot.txidSnapshot !== "string" || !/^[0-9]+:[0-9]+:(?:[0-9]+(?:,[0-9]+)*)?$/u.test(snapshot.txidSnapshot)) fail("transaction snapshot is invalid");
  if (!Array.isArray(rows) || rows.length > 100_000) fail("receipt collection exceeds the bounded limit");
  const receipts = rows.map(normalizeRow).sort((left, right) => left.id.localeCompare(right.id));
  const receiptIds = new Set();
  const connections = new Set();
  for (const row of receipts) {
    if (receiptIds.has(row.id) || connections.has(row.platformConnectionId)) fail("duplicate receipt or connection identity");
    receiptIds.add(row.id);
    connections.add(row.platformConnectionId);
  }
  const requested = receipts.map((row) => row.requestedAt).sort();
  return {
    schemaVersion: RECEIPT_MANIFEST_SCHEMA,
    source: { ...source },
    snapshot: { capturedAt, txidSnapshot: snapshot.txidSnapshot },
    coverage: {
      table: "youtube_data_erasure_requests",
      rowCount: receipts.length,
      firstRequestedAt: requested[0] ?? null,
      lastRequestedAt: requested.at(-1) ?? null,
      receiptSetSha256: sha256(canonicalJson(receipts)),
    },
    receipts,
  };
}

export function validateReceiptManifest(value, { expectedSourceDatabase, expectedMigrationChecksum, minimumCapturedAt }) {
  exactKeys(value, ["schemaVersion", "source", "snapshot", "coverage", "receipts"], "manifest");
  if (value.schemaVersion !== RECEIPT_MANIFEST_SCHEMA) fail("manifest schema version is incompatible");
  const rebuilt = buildReceiptManifest({ source: value.source, snapshot: value.snapshot, rows: value.receipts });
  if (canonicalJson(rebuilt.coverage) !== canonicalJson(value.coverage)) fail("manifest coverage is incomplete");
  if (value.source.databaseName !== expectedSourceDatabase) fail("source database identity differs");
  if (!sha256Pattern.test(expectedMigrationChecksum) || value.source.migrationChecksum !== expectedMigrationChecksum) fail("migration checksum differs from the approved revision");
  canonicalIso(minimumCapturedAt, "minimumCapturedAt");
  if (Date.parse(value.snapshot.capturedAt) < Date.parse(minimumCapturedAt)) fail("manifest is too old for recovery");
  return value;
}

function publicKeyFingerprint(key) {
  const publicKey = key?.type === "public" ? key : createPublicKey(key);
  return sha256(publicKey.export({ type: "spki", format: "der" }));
}

export function createSignedEnvelope(manifest, privateKey) {
  const serialized = canonicalJson(manifest);
  const signingKeySha256 = publicKeyFingerprint(privateKey);
  return {
    schemaVersion: SIGNED_ENVELOPE_SCHEMA,
    signingAlgorithm: "Ed25519",
    signingKeySha256,
    manifestSha256: sha256(serialized),
    signatureBase64: sign(null, Buffer.from(serialized, "utf8"), privateKey).toString("base64"),
    manifest,
  };
}

export function verifySignedEnvelope(envelope, publicKey, options) {
  exactKeys(envelope, ["schemaVersion", "signingAlgorithm", "signingKeySha256", "manifestSha256", "signatureBase64", "manifest"], "signed envelope");
  if (envelope.schemaVersion !== SIGNED_ENVELOPE_SCHEMA || envelope.signingAlgorithm !== "Ed25519") fail("signed envelope is incompatible");
  const trustedFingerprint = publicKeyFingerprint(publicKey);
  if (envelope.signingKeySha256 !== trustedFingerprint || (options.expectedSigningKeySha256 && options.expectedSigningKeySha256 !== trustedFingerprint)) {
    fail("signing key identity differs from the trusted key");
  }
  const serialized = canonicalJson(envelope.manifest);
  if (sha256(serialized) !== envelope.manifestSha256) fail("manifest digest differs");
  let signature;
  try {
    signature = Buffer.from(envelope.signatureBase64, "base64");
  } catch {
    fail("signature encoding is invalid");
  }
  if (!verify(null, Buffer.from(serialized, "utf8"), publicKey, signature)) fail("signature is invalid");
  return validateReceiptManifest(envelope.manifest, options);
}

async function mustNotExist(path, label) {
  try {
    await access(path);
  } catch (error) {
    if (error && error.code === "ENOENT") return;
    throw error;
  }
  throw new Error(`${label} already exists`);
}

async function encryptWithAge({ plaintext, partialPath, ageRecipient, ageExecutable = "age" }) {
  const handle = await open(partialPath, "wx", 0o600);
  const output = handle.createWriteStream({ autoClose: false });
  const child = spawn(ageExecutable, ["--encrypt", "--recipient", ageRecipient], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    if (stderr.length < 4096) stderr += chunk.slice(0, 4096 - stderr.length);
  });
  try {
    const input = pipeline(Readable.from([plaintext]), child.stdin).catch((error) => error);
    const copy = pipeline(child.stdout, output).catch((error) => error);
    const [exit] = await once(child, "close");
    const inputResult = await input;
    const copyResult = await copy;
    if (copyResult instanceof Error) throw copyResult;
    await handle.sync();
    if (exit !== 0) throw new Error(`age encryption failed with exit ${exit}: ${stderr.trim() || "no diagnostic"}`);
    if (inputResult instanceof Error) throw inputResult;
  } finally {
    // Release the stream's FileHandle reference even after finish (Node 24).
    // FileHandle.close alone can otherwise wait forever with autoClose:false.
    try {
      const closed = output.closed ? Promise.resolve() : once(output, "close");
      output.destroy();
      await closed;
    } finally {
      await handle.close();
    }
  }
}

export async function writeEncryptedPackage({ envelope, outputPath, ageRecipient, ageExecutable, encrypt = encryptWithAge, now = () => new Date(), log = () => undefined }) {
  if (typeof outputPath !== "string" || !outputPath.endsWith(".json.age")) throw new Error("G03 encrypted output must end in .json.age");
  if (typeof ageRecipient !== "string" || !ageRecipientPattern.test(ageRecipient)) throw new Error("G03 age recipient is missing or invalid");
  const partialPath = `${outputPath}.part`;
  const proofPath = `${outputPath}.proof.json`;
  await mustNotExist(outputPath, "G03 encrypted output");
  await mustNotExist(partialPath, "G03 encrypted partial");
  await mustNotExist(proofPath, "G03 readback proof");
  const plaintext = `${canonicalJson(envelope)}\n`;
  await encrypt({ plaintext, partialPath, ageRecipient, ageExecutable });
  await link(partialPath, outputPath);
  await unlink(partialPath);
  const ciphertext = await readFile(outputPath);
  const proof = {
    schemaVersion: READBACK_SCHEMA,
    destinationPrefix: DESTINATION_PREFIX,
    objectName: outputPath.split(/[\\/]/u).at(-1),
    writtenAt: now().toISOString(),
    ciphertextSizeBytes: ciphertext.byteLength,
    ciphertextSha256: sha256(ciphertext),
    manifestSha256: envelope.manifestSha256,
    signingKeySha256: envelope.signingKeySha256,
  };
  const proofHandle = await open(proofPath, "wx", 0o600);
  try {
    await proofHandle.writeFile(`${canonicalJson(proof)}\n`, "utf8");
    await proofHandle.sync();
  } finally {
    await proofHandle.close();
  }
  log(JSON.stringify({ status: "G03_RECEIPT_EXPORT_WRITTEN", rowCount: envelope.manifest.coverage.rowCount, ciphertextSizeBytes: proof.ciphertextSizeBytes, ciphertextSha256: proof.ciphertextSha256 }));
  return proof;
}

async function decryptWithAge({ inputPath, ageIdentityPath, ageExecutable = "age" }) {
  const child = spawn(ageExecutable, ["--decrypt", "--identity", ageIdentityPath, inputPath], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const chunks = [];
  let size = 0;
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    size += chunk.length;
    if (size > 64 * 1024 * 1024) child.kill();
    else chunks.push(chunk);
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    if (stderr.length < 4096) stderr += chunk.slice(0, 4096 - stderr.length);
  });
  const [exit] = await once(child, "close");
  if (size > 64 * 1024 * 1024) throw new Error("age decrypted package exceeds the bounded limit");
  if (exit !== 0) throw new Error(`age decryption failed with exit ${exit}: ${stderr.trim() || "authentication or identity mismatch"}`);
  return Buffer.concat(chunks).toString("utf8");
}

export async function readAndVerifyPackage({ inputPath, proofPath, ageIdentityPath, ageExecutable, publicKey, expectedSigningKeySha256, expectedSourceDatabase, expectedMigrationChecksum, minimumCapturedAt, decrypt = decryptWithAge }) {
  if (!sha256Pattern.test(expectedSigningKeySha256)) fail("expected signing key identity is invalid");
  const ciphertext = await readFile(inputPath);
  let proof;
  try {
    proof = JSON.parse(await readFile(proofPath, "utf8"));
  } catch (error) {
    throw new Error("G03 readback proof is absent or invalid", { cause: error });
  }
  exactKeys(proof, ["schemaVersion", "destinationPrefix", "objectName", "writtenAt", "ciphertextSizeBytes", "ciphertextSha256", "manifestSha256", "signingKeySha256"], "readback proof");
  if (proof.schemaVersion !== READBACK_SCHEMA || proof.destinationPrefix !== DESTINATION_PREFIX || proof.objectName !== basename(inputPath)) {
    fail("readback proof identity is incompatible");
  }
  canonicalIso(proof.writtenAt, "readback.writtenAt");
  if (!Number.isSafeInteger(proof.ciphertextSizeBytes) || proof.ciphertextSizeBytes <= 0 || proof.ciphertextSizeBytes !== ciphertext.byteLength || proof.ciphertextSha256 !== sha256(ciphertext)) {
    fail("ciphertext readback differs from the recorded proof");
  }
  if (!sha256Pattern.test(proof.manifestSha256) || proof.signingKeySha256 !== expectedSigningKeySha256) fail("readback proof signing identity differs");
  const plaintext = await decrypt({ inputPath, ageIdentityPath, ageExecutable });
  let envelope;
  try {
    envelope = JSON.parse(plaintext);
  } catch (error) {
    throw new Error("G03 decrypted package is not JSON", { cause: error });
  }
  if (envelope.manifestSha256 !== proof.manifestSha256 || envelope.signingKeySha256 !== proof.signingKeySha256) fail("decrypted envelope differs from readback proof");
  return verifySignedEnvelope(envelope, publicKey, {
    expectedSigningKeySha256,
    expectedSourceDatabase,
    expectedMigrationChecksum,
    minimumCapturedAt,
  });
}

function dbIso(value) {
  return value instanceof Date ? value.toISOString() : canonicalIso(value, "database timestamp");
}

export async function exportReceiptSnapshot(client, { migrationChecksum, maxReceipts }) {
  if (!sha256Pattern.test(migrationChecksum)) throw new Error("G03 migration checksum is invalid");
  if (!Number.isInteger(maxReceipts) || maxReceipts < 1 || maxReceipts > 100_000) throw new Error("G03 receipt limit is invalid");
  let begun = false;
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY DEFERRABLE");
    begun = true;
    const migration = await client.query("SELECT name, checksum FROM public.schema_migrations WHERE name = '0049_youtube_authorized_data_erasure'");
    if (migration.rows.length !== 1 || migration.rows[0].name !== MIGRATION_NAME || migration.rows[0].checksum !== migrationChecksum) {
      throw new Error("G03 migration 0049 is absent or has an incompatible checksum");
    }
    const columns = await client.query("SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'youtube_data_erasure_requests' ORDER BY ordinal_position");
    if (canonicalJson(columns.rows) !== canonicalJson(tableSchema)) {
      throw new Error("G03 receipt table schema is absent or incomplete");
    }
    const triggers = await client.query("SELECT tgname AS trigger_name FROM pg_trigger WHERE tgrelid = 'public.youtube_data_erasure_requests'::regclass AND NOT tgisinternal ORDER BY tgname");
    const triggerNames = new Set(triggers.rows.map((row) => row.trigger_name));
    if (!triggerNames.has("youtube_data_erasure_receipt_protected") || !triggerNames.has("youtube_data_erasure_truncate")) {
      throw new Error("G03 receipt protection triggers are absent or incomplete");
    }
    const sourceResult = await client.query(`SELECT current_database() AS database_name, (SELECT oid::text FROM pg_database WHERE datname = current_database()) AS database_oid, current_setting('server_version_num') AS server_version_num, transaction_timestamp() AS captured_at, txid_current_snapshot()::text AS txid_snapshot`);
    const source = sourceResult.rows[0];
    if (!source) throw new Error("G03 PostgreSQL source identity is absent");
    const countResult = await client.query("SELECT count(*)::text AS row_count FROM public.youtube_data_erasure_requests");
    const rowCount = Number(countResult.rows[0]?.row_count);
    if (!Number.isSafeInteger(rowCount) || rowCount < 0) throw new Error("G03 receipt coverage count is invalid");
    if (rowCount > maxReceipts) throw new Error("G03 receipt count exceeds the authorized limit");
    const result = await client.query(`SELECT id::text AS "id", workspace_id::text AS "workspaceId", channel_profile_id::text AS "channelProfileId", platform_connection_id::text AS "platformConnectionId", requested_by::text AS "requestedBy", reason, effective_at AS "effectiveAt", requested_at AS "requestedAt", deadline_at AS "deadlineAt", revocation_status AS "revocationStatus", local_erased_at AS "localErasedAt", erasure_txid::text AS "erasureTxid" FROM public.youtube_data_erasure_requests ORDER BY id`);
    if (result.rows.length !== rowCount) throw new Error("G03 receipt coverage is incomplete in the snapshot");
    const normalizedRows = result.rows.map((row) => ({
      ...row,
      effectiveAt: dbIso(row.effectiveAt),
      requestedAt: dbIso(row.requestedAt),
      deadlineAt: dbIso(row.deadlineAt),
      localErasedAt: row.localErasedAt === null ? null : dbIso(row.localErasedAt),
    }));
    return buildReceiptManifest({
      source: {
        databaseName: source.database_name,
        databaseOid: source.database_oid,
        serverVersionNum: source.server_version_num,
        migrationName: MIGRATION_NAME,
        migrationChecksum,
      },
      snapshot: { capturedAt: dbIso(source.captured_at), txidSnapshot: source.txid_snapshot },
      rows: normalizedRows,
    });
  } finally {
    if (begun) await client.query("ROLLBACK");
  }
}

#!/usr/bin/env node
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createSignedEnvelope,
  exportReceiptSnapshot,
  readAndVerifyPackage,
  writeEncryptedPackage,
} from "./g03-erasure-receipts-lib.mjs";

function parseArguments(values) {
  const command = values[0];
  if (!new Set(["export", "verify"]).has(command)) throw new Error("Usage: g03-erasure-receipts <export|verify> [options]");
  const options = {};
  for (let index = 1; index < values.length; index += 2) {
    const name = values[index];
    const value = values[index + 1];
    if (!name?.startsWith("--") || value === undefined || value.startsWith("--")) throw new Error("G03 CLI options require one explicit value");
    const key = name.slice(2);
    if (options[key] !== undefined) throw new Error(`G03 CLI option --${key} is duplicated`);
    options[key] = value;
  }
  return { command, options };
}

function required(options, name) {
  const value = options[name];
  if (typeof value !== "string" || value.length === 0) throw new Error(`G03 CLI requires --${name}`);
  return value;
}

async function readKey(path, { privateMaterial }) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("G03 key path must be a regular non-symlink file");
  if (privateMaterial && process.platform !== "win32" && (info.mode & 0o077) !== 0) throw new Error("G03 private key file permissions are too broad");
  return readFile(path, "utf8");
}

function assertTestDatabase(connectionString) {
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error("G03 DATABASE_URL is invalid");
  }
  const databaseName = decodeURIComponent(url.pathname.slice(1));
  if (!/^postgres(?:ql)?:$/u.test(url.protocol) || !/^[a-z0-9_]*test[a-z0-9_]*$/u.test(databaseName)) {
    throw new Error("G03 export refuses every non-test PostgreSQL database");
  }
}

async function migrationChecksum() {
  const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const sql = await readFile(resolve(packageRoot, "migrations", "0049_youtube_authorized_data_erasure.up.sql"), "utf8");
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

async function runExport(options) {
  if (process.env.MEDIAPILOT_G03_RECEIPT_EXPORT_AUTHORIZED !== "true") {
    throw new Error("G03 receipt export requires explicit authorization; no database client was constructed");
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("G03 receipt export requires DATABASE_URL for a test database");
  assertTestDatabase(connectionString);
  const outputPath = required(options, "output");
  const signingPrivateKeyPath = required(options, "signing-private-key");
  const ageRecipient = process.env.MEDIAPILOT_G03_AGE_RECIPIENT;
  if (!ageRecipient) throw new Error("G03 receipt export requires MEDIAPILOT_G03_AGE_RECIPIENT");
  const maxReceipts = Number(options["max-receipts"] ?? "100000");
  const signingPrivateKey = await readKey(signingPrivateKeyPath, { privateMaterial: true });
  const { Client } = await import("pg");
  const client = new Client({ connectionString, application_name: "mediapilot-g03-receipt-export" });
  await client.connect();
  try {
    const manifest = await exportReceiptSnapshot(client, {
      migrationChecksum: await migrationChecksum(),
      maxReceipts,
    });
    return writeEncryptedPackage({
      envelope: createSignedEnvelope(manifest, signingPrivateKey),
      outputPath,
      ageRecipient,
      ageExecutable: options["age-bin"] ?? "age",
      log: (line) => process.stdout.write(`${line}\n`),
    });
  } finally {
    await client.end();
  }
}

async function runVerify(options) {
  const inputPath = required(options, "input");
  const proofPath = required(options, "proof");
  const ageIdentityPath = required(options, "age-identity");
  const signingPublicKeyPath = required(options, "signing-public-key");
  const expectedSigningKeySha256 = required(options, "expected-signing-key-sha256");
  const expectedSourceDatabase = required(options, "expected-source-database");
  const minimumCapturedAt = required(options, "minimum-captured-at");
  await readKey(ageIdentityPath, { privateMaterial: true });
  const publicKey = await readKey(signingPublicKeyPath, { privateMaterial: false });
  const manifest = await readAndVerifyPackage({
    inputPath,
    proofPath,
    ageIdentityPath,
    ageExecutable: options["age-bin"] ?? "age",
    publicKey,
    expectedSigningKeySha256,
    expectedSourceDatabase,
    expectedMigrationChecksum: await migrationChecksum(),
    minimumCapturedAt,
  });
  process.stdout.write(`${JSON.stringify({ status: "G03_RECEIPT_PACKAGE_VERIFIED", rowCount: manifest.coverage.rowCount, capturedAt: manifest.snapshot.capturedAt, manifestSha256: createHash("sha256").update(JSON.stringify(manifest)).digest("hex") })}\n`);
}

function safeMessage(error) {
  const message = error instanceof Error ? error.message : "Unknown G03 receipt error";
  return message
    .replace(/postgres(?:ql)?:\/\/[^\s]+/giu, "[REDACTED_DATABASE_URL]")
    .replace(/AGE-SECRET-KEY-1[0-9A-Z]+/gu, "[REDACTED_AGE_IDENTITY]")
    .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/gu, "[REDACTED_KEY]");
}

export async function main(argv = process.argv.slice(2)) {
  const { command, options } = parseArguments(argv);
  if (command === "export") await runExport(options);
  else await runVerify(options);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${safeMessage(error)}\n`);
    process.exitCode = 1;
  });
}

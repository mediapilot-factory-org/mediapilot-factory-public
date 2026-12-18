import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "pg";
import { runMigrations } from "../dist/migrations/migration-runner.js";
import { PILOT_FIXTURES } from "../dist/seed/pilot-fixtures.js";
import { seedPilotProfile } from "../dist/seed/seed-pilot-profile.js";
import { createSignedEnvelope, exportReceiptSnapshot, readAndVerifyPackage, writeEncryptedPackage } from "./g03-erasure-receipts-lib.mjs";

const baseUrl = new URL(process.env.DATABASE_URL ?? "invalid:");
if (process.env.MEDIAPILOT_G03_INTEGRATION_TESTS !== "1" || !/^postgres(?:ql)?:$/u.test(baseUrl.protocol)
  || !/^[a-z0-9_]*test[a-z0-9_]*$/u.test(decodeURIComponent(baseUrl.pathname.slice(1)))) {
  throw new Error("G03 integration requires an explicitly authorized disposable PostgreSQL test database");
}
let ageExecutable;
let ageKeygen;
const helperImage = 'mediapilot-g03-test:' + randomUUID();
const pgContainer = process.env.MEDIAPILOT_POSTGRES_CONTAINER;
if (!pgContainer) throw new Error("G03 disposable PostgreSQL container is required");
const databaseName = "mediapilot_g03_test_" + randomUUID().replaceAll("-", "");
const restoredName = databaseName + "_restored";
const url = new URL(baseUrl); url.pathname = "/" + databaseName;
const admin = new Client({ connectionString: baseUrl.href });
const client = new Client({ connectionString: url.href });
const created = [];
let directory;
let helperBuilt = false;
let connected = false;
let manifest;
let envelope;
let recipient;
let identityPath;
let keys;
let dump;
const checksum = createHash("sha256").update(await readFile(new URL("../migrations/0049_youtube_authorized_data_erasure.up.sql", import.meta.url))).digest("hex");
const pg = (args, input) => execFileSync("docker", ["exec", ...(input ? ["-i"] : []), pgContainer, ...args], { input, timeout: 60000, maxBuffer: 32 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] });

test.before(async () => {
  await admin.connect();
  directory = await mkdtemp(join(tmpdir(), "g03-real-"));
  const supply = JSON.parse(await readFile(new URL("../../../ops/g03/coolify-v4.4.6/source-manifest.json", import.meta.url), "utf8"));
  const archivePath = join(directory, "age.tar.gz");
  execFileSync("curl", ["--fail", "--location", "--silent", "--show-error", supply.age.archiveUrl, "--output", archivePath], { timeout: 60000 });
  assert.equal(createHash("sha256").update(await readFile(archivePath)).digest("hex"), supply.age.linuxAmd64ArchiveSha256);
  execFileSync("tar", ["-xzf", archivePath, "-C", directory]);
  ageExecutable = join(directory, "age", "age");
  ageKeygen = join(directory, "age", "age-keygen");
  assert.equal(execFileSync(ageExecutable, ["--version"], { encoding: "utf8" }).trim(), "v1.3.2");
  execFileSync("docker", ["build", "--platform", "linux/amd64", "--tag", helperImage, "ops/g03/coolify-v4.4.6/age-helper"], { timeout: 120000, stdio: "inherit" });
  helperBuilt = true;
  console.log("G03 helper image", execFileSync("docker", ["image", "inspect", "--format", "{{.Id}}", helperImage], { encoding: "utf8" }).trim());
  for (const name of [databaseName, restoredName]) {
    await admin.query('CREATE DATABASE "' + name + '"');
    created.push(name);
  }
  await runMigrations({ connectionString: url.href, direction: "up" });
  await seedPilotProfile({ connectionString: url.href });
  await client.connect(); connected = true;
  identityPath = join(directory, "recovery.agekey");
  await writeFile(identityPath, execFileSync(ageKeygen, [], { stdio: ["ignore", "pipe", "pipe"] }), { mode: 0o600, flag: "wx" });
  recipient = execFileSync(ageKeygen, ["-y", identityPath], { encoding: "utf8" }).trim();
  keys = generateKeyPairSync("ed25519");
  await addReceipt("81000000-0000-4000-8000-000000000001");
  dump = pg(["pg_dump", "-U", baseUrl.username, "--format=custom", "--no-owner", "--no-acl", databaseName]);
  await addReceipt("81000000-0000-4000-8000-000000000002");
}, { timeout: 240000 });

async function addReceipt(id) {
  await client.query(`INSERT INTO public.platform_connections
    (id, workspace_id, channel_profile_id, platform, external_channel_id, access_token_ciphertext, scopes, status)
    VALUES ($1,$2,$3,'YOUTUBE',$4,$5,'[]'::jsonb,'ACTIVE')`,
    [id, PILOT_FIXTURES.workspace.id, PILOT_FIXTURES.channelProfile.id, "synthetic-" + id, Buffer.from("synthetic-ciphertext")]);
  await client.query("SELECT public.request_youtube_data_erasure($1,$2,$3,$4,'USER_DELETION',clock_timestamp())",
    [PILOT_FIXTURES.workspace.id, PILOT_FIXTURES.channelProfile.id, id, PILOT_FIXTURES.owner.id]);
}

test.after(async () => {
  const errors = [];
  const clean = async (operation) => { try { await operation(); } catch (error) { errors.push(error); } };
  if (connected) await clean(() => client.end());
  for (const name of created.reverse()) await clean(() => admin.query('DROP DATABASE "' + name + '" WITH (FORCE)'));
  await clean(() => admin.end());
  await clean(() => {
    const result = spawnSync("docker", ["image", "rm", "--force", helperImage], { stdio: "ignore" });
    if (helperBuilt && (result.error || result.status !== 0)) throw new Error("G03 helper cleanup failed");
  });
  if (directory) await clean(() => rm(directory, { recursive: true, force: true }));
  if (errors.length) throw new AggregateError(errors, "G03 disposable cleanup failed");
});

test("real PostgreSQL export ignores an empty shadow table and a shadow migration ledger", async () => {
  await client.query("CREATE SCHEMA shadow; CREATE TABLE shadow.youtube_data_erasure_requests (LIKE public.youtube_data_erasure_requests); CREATE TABLE shadow.schema_migrations (LIKE public.schema_migrations); SET search_path=shadow,public");
  manifest = await exportReceiptSnapshot(client, { migrationChecksum: checksum, maxReceipts: 10 });
  assert.equal(manifest.coverage.rowCount, 2);
  assert.deepEqual(manifest.receipts.map(row => row.platformConnectionId).sort(), [
    "81000000-0000-4000-8000-000000000001", "81000000-0000-4000-8000-000000000002",
  ]);
  envelope = createSignedEnvelope(manifest, keys.privateKey);
});

test("real age encrypts and verifies the complete independent PostgreSQL receipt package", { timeout: 30000 }, async () => {
  assert.ok(envelope, "PostgreSQL export must have succeeded");
  const outputPath = join(directory, "receipts.json.age");
  await writeEncryptedPackage({ envelope, outputPath, ageRecipient: recipient, ageExecutable });
  assert.equal((await stat(outputPath)).mode & 0o777, 0o600);
  assert.match(await readFile(outputPath, "utf8"), /^age-encryption.org\/v1/u);
  const options = {
    inputPath: outputPath, proofPath: outputPath + ".proof.json", ageIdentityPath: identityPath,
    ageExecutable, publicKey: keys.publicKey, expectedSigningKeySha256: envelope.signingKeySha256,
    expectedSourceDatabase: databaseName, expectedMigrationChecksum: checksum,
    minimumCapturedAt: manifest.snapshot.capturedAt,
  };
  const verified = await readAndVerifyPackage(options);
  assert.equal(verified.coverage.rowCount, 2);
  await assert.rejects(readAndVerifyPackage({ ...options, expectedMigrationChecksum: "b".repeat(64) }), /migration.*checksum/u);
  const wrongIdentity = join(directory, "wrong.agekey");
  await writeFile(wrongIdentity, execFileSync(ageKeygen, [], { stdio: ["ignore", "pipe", "pipe"] }), { mode: 0o600 });
  await assert.rejects(readAndVerifyPackage({ ...options, ageIdentityPath: wrongIdentity }), /decryption failed/u);
  const damaged = await readFile(outputPath);
  damaged[damaged.length - 1] ^= 1;
  await writeFile(outputPath, damaged);
  await assert.rejects(readAndVerifyPackage(options), /readback/u);
  const proof = JSON.parse(await readFile(options.proofPath, "utf8"));
  proof.ciphertextSha256 = createHash("sha256").update(damaged).digest("hex");
  await writeFile(options.proofPath, JSON.stringify(proof));
  await assert.rejects(readAndVerifyPackage(options), /decryption failed/u);
});

test("real age rejects an invalid recipient without publishing a final receipt package", { timeout: 30000 }, async () => {
  assert.ok(envelope);
  const outputPath = join(directory, "invalid.json.age");
  await assert.rejects(writeEncryptedPackage({ envelope, outputPath, ageRecipient: "age1" + "q".repeat(58), ageExecutable }));
  await assert.rejects(stat(outputPath), /ENOENT/u);
  await assert.rejects(stat(outputPath + ".proof.json"), /ENOENT/u);
});

test("real CUSTOM dump survives helper age encryption, AEAD verification and disposable restore", { timeout: 60000 }, async () => {
  const encrypted = execFileSync("docker", ["run", "--rm", "-i", "--network", "none", "--read-only",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", helperImage,
    "--encrypt", "--recipient", recipient], { input: dump, timeout: 30000, maxBuffer: 32 * 1024 * 1024 });
  const encryptedPath = join(directory, "database.dmp.age");
  await writeFile(encryptedPath, encrypted, { mode: 0o600 });
  const decrypted = execFileSync(ageExecutable, ["--decrypt", "--identity", identityPath, encryptedPath], { timeout: 30000, maxBuffer: 32 * 1024 * 1024 });
  assert.deepEqual(decrypted, dump);
  assert.match(pg(["pg_restore", "--list"], decrypted).toString(), /youtube_data_erasure_requests/u);
  pg(["pg_restore", "-U", baseUrl.username, "--no-owner", "--no-acl", "--exit-on-error", "--dbname", restoredName], decrypted);
  const restored = pg(["psql", "-U", baseUrl.username, "-d", restoredName, "-Atc", "SELECT count(*) FROM public.youtube_data_erasure_requests"]).toString().trim();
  assert.equal(restored, "1");
  assert.equal(manifest.coverage.rowCount, 2, "Independent receipts include the request made after the dump; recovery still requires reconciliation");
});

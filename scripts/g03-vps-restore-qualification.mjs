// Explicit disposable qualification only; never reads a production database or R2.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

if (process.env.G03_VPS_REAL_QUALIFICATION !== "1" || process.env.NODE_ENV === "production" || process.platform !== "linux") {
  throw new Error("Requires explicit disposable Linux G03 qualification mode.");
}
const scratch = mkdtempSync(join(tmpdir(), "mpf-g03-vps-test-"));
chmodSync(scratch, 0o700);
const name = "mpf-g03-vps-test-" + randomUUID();
let container;
function run(command, args, options = {}) {
  const r = spawnSync(command, args, { encoding: "utf8", timeout: 120000, ...options });
  if (r.error || r.status !== 0) throw new Error(command + " failed (exit " + r.status + ")"); // No raw child output/secrets.
  return r.stdout.trim();
}
const digest = file => createHash("sha256").update(readFileSync(file)).digest("hex");
try {
  const archive = join(scratch, "age.tar.gz");
  run("curl", ["--fail", "--silent", "--show-error", "--location", "--max-time", "90",
    "https://github.com/FiloSottile/age/releases/download/v1.3.2/age-v1.3.2-linux-amd64.tar.gz", "-o", archive]);
  assert.equal(digest(archive), "cbe24006683f8eb669266162894b9a522a1af52f2665fbc63a4bb032ed26ac10");
  run("tar", ["-xzf", archive, "-C", scratch]);
  const age = join(scratch, "age/age"), keygen = join(scratch, "age/age-keygen");
  const identity = join(scratch, "synthetic-identity");
  run(keygen, ["-o", identity]); chmodSync(identity, 0o600);
  const recipient = run(keygen, ["-y", identity]);
  assert.match(recipient, /^age1[a-z0-9]{58}$/);
  container = run("docker", ["run", "--detach", "--rm", "--network", "none", "--name", name,
    "--label", "mediapilot.qualification=g03-vps-test",
    "--env", "POSTGRES_HOST_AUTH_METHOD=trust", "--env", "POSTGRES_DB=mediapilot_factory", "postgres:18.4"]);
  assert.match(container, /^[a-f0-9]{64}$/);
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    if (spawnSync("docker", ["exec", container, "pg_isready", "-U", "postgres", "-d", "mediapilot_factory"], { stdio: "ignore", timeout: 5000 }).status === 0) { ready = true; break; }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.equal(ready, true, "Disposable PostgreSQL readiness");
  const sql = (db, query) => run("docker", ["exec", "-i", container, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", db, "-At"], { input: query });
  sql("mediapilot_factory", "CREATE TABLE g03_fixture(id int PRIMARY KEY, value text, payload bytea); INSERT INTO g03_fixture SELECT i, CASE WHEN i=1 THEN NULL ELSE 'Épreuve-東京-'||i END, decode(lpad(to_hex(i),8,'0'),'hex') FROM generate_series(1,1002) i;");
  const query = "SELECT count(*)||':'||md5(string_agg(id::text||':'||coalesce(value,'<NULL>')||':'||encode(payload,'hex'),',' ORDER BY id)) FROM g03_fixture;";
  const expected = sql("mediapilot_factory", query);
  const backup = join(scratch, "backups"); mkdirSync(backup, { mode: 0o700 });
  const bin = join(scratch, "bin"); mkdirSync(bin);
  const upload = join(scratch, "transferred.dmp.age");
  writeFileSync(join(bin, "aws"), '#!/usr/bin/env bash\nset -euo pipefail\n[[ "$5" == *.dmp.age && "$5" != *.part ]]\ncp -- "$5" "$G03_TEST_UPLOAD"\n', { mode: 0o755 });
  const env = { ...process.env, PATH: bin + ":" + join(scratch, "age") + ":" + process.env.PATH,
    G03_POSTGRES_CONTAINER: container, G03_PG_USER: "postgres", G03_AGE_RECIPIENT: recipient,
    G03_BACKUP_DIR: backup, G03_R2_BUCKET: "g03-disposable-test", G03_R2_ENDPOINT: "https://test.invalid", G03_TEST_UPLOAD: upload };
  const result = run("bash", [resolve("ops/g03/vps/backup.sh")], { env });
  assert.match(result, /LOCAL_ENCRYPTED_R2_UPLOAD_REPORTED/);
  const files = readdirSync(backup);
  assert.equal(files.filter(f => f.endsWith(".part") || f.endsWith(".dmp")).length, 0);
  const finals = files.filter(f => f.endsWith(".dmp.age")); assert.equal(finals.length, 1);
  const encrypted = join(backup, finals[0]);
  assert.equal(statSync(backup).mode & 0o777, 0o700);
  assert.equal(statSync(encrypted).mode & 0o777, 0o600);
  assert.equal(digest(encrypted), digest(upload));
  assert.equal(statSync(encrypted).size, statSync(upload).size);
  const dump = join(scratch, "decrypted-test.dmp");
  run(age, ["--decrypt", "-i", identity, "-o", dump, upload]);
  run("docker", ["cp", dump, container + ":/tmp/g03-test.dmp"]);
  const toc = run("docker", ["exec", container, "pg_restore", "--list", "/tmp/g03-test.dmp"]);
  assert.match(toc, /g03_fixture/);
  sql("mediapilot_factory", "CREATE DATABASE g03_vps_restore_test;");
  run("docker", ["exec", container, "pg_restore", "--exit-on-error", "--no-owner", "--no-acl", "-U", "postgres", "-d", "g03_vps_restore_test", "/tmp/g03-test.dmp"]);
  assert.equal(sql("g03_vps_restore_test", query), expected);
  const tampered = join(scratch, "tampered.age"); copyFileSync(upload, tampered);
  const bytes = readFileSync(tampered); bytes[bytes.length - 1] ^= 1; writeFileSync(tampered, bytes);
  assert.notEqual(spawnSync(age, ["--decrypt", "-i", identity, "-o", join(scratch, "rejected-test.dmp"), tampered], { stdio: "ignore", timeout: 10000 }).status, 0);
  console.log(JSON.stringify({ status: "G03_VPS_SYNTHETIC_RESTORE_PASS", age: run(age, ["--version"]),
    pgDump: run("docker", ["exec", container, "pg_dump", "--version"]), restoredRows: 1002,
    ciphertextSha256: digest(encrypted), ciphertextBytes: statSync(encrypted).size,
    contentVerified: true, tamperRejected: true, directoryMode: "0700", archiveMode: "0600",
    postgresNetwork: "none", transfer: "LOCAL_DOUBLE_ONLY_NOT_R2", productionAccess: false }));
} finally {
  if (container) {
    const label = run("docker", ["inspect", "--format", '{{ index .Config.Labels "mediapilot.qualification" }}', container]);
    if (label !== "g03-vps-test") throw new Error("Refusing cleanup of unrelated container");
    run("docker", ["rm", "--force", container]);
  }
  rmSync(scratch, { recursive: true, force: true });
}

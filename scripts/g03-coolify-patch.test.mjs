import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const artifact = (path) => readFile(new URL(path, root), "utf8");

test("the Coolify source artifact is a syntactically valid unified patch", () => {
  const patchPath = new URL(
    "ops/g03/coolify-v4.4.6/DatabaseBackupJob.php.patch",
    root,
  );

  assert.doesNotThrow(() =>
    execFileSync("git", ["apply", "--numstat", fileURLToPath(patchPath)], {
      stdio: "pipe",
    }),
  );
});

test("the Coolify adapter is pinned to the audited source and age supply chain", async () => {
  const manifest = JSON.parse(
    await artifact("ops/g03/coolify-v4.4.6/source-manifest.json"),
  );

  assert.deepEqual(manifest.coolify, {
    version: "4.4.6",
    commit: "f55efc859dfcbbf79274c4907b3df89f9767c11d",
    databaseBackupJobBlob: "99e691af866e58045eaa0ea73f76ef13a5e9ada5",
  });
  assert.equal(manifest.age.version, "1.3.2");
  assert.equal(
    manifest.age.linuxAmd64ArchiveSha256,
    "cbe24006683f8eb669266162894b9a522a1af52f2665fbc63a4bb032ed26ac10",
  );
  assert.equal(
    manifest.builder.baseImage,
    "alpine:3.22.2@sha256:85f2b723e106c34644cd5851d7e81ee87da98ac54672b29947c052a45d31dc2f",
  );
});

test("the patch is fail-closed and scoped to one schedule and mediapilot_factory", async () => {
  const sourcePatch = await artifact(
    "ops/g03/coolify-v4.4.6/DatabaseBackupJob.php.patch",
  );

  assert.match(sourcePatch, /MEDIAPILOT_G03_BACKUP_SCHEDULE_UUID/u);
  assert.match(sourcePatch, /MEDIAPILOT_G03_AGE_RECIPIENT/u);
  assert.match(sourcePatch, /MEDIAPILOT_G03_AGE_HELPER_IMAGE/u);
  assert.match(sourcePatch, /mediapilot_factory/u);
  assert.match(sourcePatch, /@sha256:\[a-f0-9\]/u);
  assert.match(sourcePatch, /\.dmp\.age/u);
  assert.match(sourcePatch, /\.part/u);
  assert.match(sourcePatch, /PIPESTATUS/u);
  assert.match(sourcePatch, /test ! -e .*\|\| exit 70/u);
  assert.match(sourcePatch, /pg_dump=%s age=%s/u);
  assert.match(sourcePatch, /set -e/u);
  assert.match(sourcePatch, /install -d -m 0700/u);
  assert.match(sourcePatch, /umask 077/u);
  assert.match(sourcePatch, /mv --no-clobber/u);
  assert.match(sourcePatch, /docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges/u);
  assert.doesNotMatch(sourcePatch, /fallback/iu);
  assert.doesNotMatch(sourcePatch, /pg_dump[^\n]*>[^\n]*\.dmp(?:\s|['"])/u);
});

test("native S3 upload remains after successful local encryption", async () => {
  const sourcePatch = await artifact(
    "ops/g03/coolify-v4.4.6/DatabaseBackupJob.php.patch",
  );
  const encryption = sourcePatch.indexOf("backup_standalone_postgresql");
  const upload = sourcePatch.indexOf("upload_to_s3");

  assert.ok(encryption >= 0);
  assert.ok(upload > encryption);
  assert.doesNotMatch(sourcePatch, /^\+.*mc cp/mu);
  // Preserve the legacy cleanup for non-G03 backups; the dedicated guarded-cleanup test below
  // verifies that enforced G03 failures cannot delete a pre-existing ciphertext.
});

test("the future deployment runbook states the producer verification boundary", async () => {
  const runbook = await artifact("ops/g03/coolify-v4.4.6/README.md");

  assert.match(runbook, /aucun déploiement/i);
  assert.match(runbook, /clé privée.*absente/i);
  assert.match(runbook, /AEAD.*poste isolé/i);
  assert.match(runbook, /pg_restore --list/u);
  assert.match(runbook, /rollback/i);
  assert.match(runbook, /ne pas désactiver les sauvegardes actuelles/i);
});

// On GNU mv, --no-clobber may return zero without replacing an existing target.
// The final .part existence check prevents falsely reporting SUCCESS/S3 upload.
test("a no-clobber rename collision cannot report backup success", async () => {
  const sourcePatch = await artifact("ops/g03/coolify-v4.4.6/DatabaseBackupJob.php.patch");
  const move = sourcePatch.indexOf("mv --no-clobber {$partial} {$final}");
  const postcondition = sourcePatch.indexOf("test ! -e {$partial}", move);
  assert.ok(move > 0 && postcondition > move && postcondition - move < 100, "the partial must be gone before reporting success");
});

// The upstream local-backup catch used to delete the final path even if a
// concurrent backup had created that path. G03 must preserve it on failure.
test("G03 failure cleanup cannot delete a pre-existing final ciphertext", async () => {
  const sourcePatch = await artifact("ops/g03/coolify-v4.4.6/DatabaseBackupJob.php.patch");
  const guard = sourcePatch.indexOf("if (! $g03AgeBackup)");
  const legacyDelete = sourcePatch.indexOf("deleteBackupsLocally($this->backup_location, $this->server)", guard);
  assert.ok(guard > 0 && legacyDelete > guard && legacyDelete - guard < 180, "legacy cleanup must be disabled for enforced G03 target");
  assert.match(sourcePatch, /Never unlink a pre-existing final G03 ciphertext/u);
});

// The pinned upstream PHP source is LF; CRLF patch hunks cannot be applied by Git.
test("the pinned Coolify patch retains Linux LF bytes", async () => {
  const patch = await artifact("ops/g03/coolify-v4.4.6/DatabaseBackupJob.php.patch");
  assert.doesNotMatch(patch, /\r/u);
});

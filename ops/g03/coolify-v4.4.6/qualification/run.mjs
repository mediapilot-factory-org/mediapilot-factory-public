import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.MEDIAPILOT_G03_INTEGRATION_TESTS !== "1" || process.env.NODE_ENV === "production") {
  throw new Error("Refusing qualification: explicit G03 disposable integration mode is required.");
}
if (process.platform !== "linux") {
  throw new Error("Run this Docker qualification on Linux or in WSL.");
}
const artifact = fileURLToPath(new URL("../", import.meta.url));
const qualification = fileURLToPath(new URL("./", import.meta.url));
const manifest = JSON.parse(readFileSync(join(artifact, "source-manifest.json"), "utf8"));
const scratch = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "mpf-g03-laravel-")));
const source = join(scratch, "source");
const runId = randomUUID();
const image = "mpf-g03-laravel-qualification:" + runId;
const volume = "mpf-g03-laravel-" + runId;
const containers = ["init", "composer", "tests"].map(stage => volume + "-" + stage);
let volumeCreated = false;
const files = [
  "tests/Feature/Jobs/DatabaseBackupJobTest.php",
  "tests/Feature/BackupRunSafetyTest.php",
  "tests/Feature/DatabaseBackupPerDatabaseStateTest.php",
  "tests/Feature/BackupDirectoryPermissionsTest.php",
  "tests/Unit/DatabaseBackupSecurityTest.php",
  "tests/Unit/ScheduledDatabaseBackupExecutionTest.php",
  "tests/Feature/DatabaseBackupUploadValidationTest.php",
  "tests/Feature/BackupTimeoutSecretRedactionTest.php",
  "tests/Feature/G03AgeBackupQualificationTest.php",
];
function run(command, args, { cwd, capture = false } = {}) {
  const result = spawnSync(command, args, {
    cwd, encoding: "utf8", stdio: capture ? "pipe" : "inherit", timeout: 900000,
  });
  if (result.error || result.status !== 0) {
    if (capture && result.stderr) console.error(result.stderr);
    throw result.error ?? new Error(command + " failed with exit " + result.status);
  }
  return capture ? result.stdout.trim() : undefined;
}
try {
  const archive = join(scratch, "coolify.tar.gz");
  run("curl", ["--fail", "--location", "--retry", "2", "--max-time", "120",
    "--output", archive, "https://codeload.github.com/coollabsio/coolify/tar.gz/" + manifest.coolify.commit]);
  assert.equal(createHash("sha256").update(readFileSync(archive)).digest("hex"),
    "bf33753bbd139d36bd850d660501942f4d1892865a9fa6bed3081824f4055938");
  mkdirSync(source);
  run("tar", ["-xzf", archive, "-C", source, "--strip-components=1"]);
  assert.equal(run("git", ["hash-object", "--no-filters", join(source, "app/Jobs/DatabaseBackupJob.php")], { capture: true }),
    manifest.coolify.databaseBackupJobBlob);
  const patch = join(artifact, "DatabaseBackupJob.php.patch");
  run("git", ["apply", "--check", patch], { cwd: source });
  run("git", ["apply", patch], { cwd: source });
  copyFileSync(join(qualification, "G03AgeBackupQualificationTest.php"), join(source, "tests/Feature/G03AgeBackupQualificationTest.php"));
  chmodSync(source, 0o755);
  run("docker", ["build", "--label", "mediapilot.qualification=g03-laravel", "-t", image,
    "-f", join(qualification, "php.Dockerfile"), qualification]);
  run("docker", ["volume", "create", "--label", "mediapilot.qualification=g03-laravel", volume]);
  volumeCreated = true;
  // Host and Docker daemon identities need not map to the same filesystem UID.
  // Only this new Docker volume is writable; the public source bind is read-only.
  run("docker", ["run", "--rm", "--name", containers[0], "--network", "none", "--user", "0",
    "--mount", "type=bind,source=" + source + ",target=/source,readonly",
    "--mount", "type=volume,source=" + volume + ",target=/work", image, "-lc",
    "cp -a /source/. /work/ && chown -R 65534:65534 /work"]);
  const common = ["run", "--rm", "--label", "mediapilot.qualification=g03-laravel",
    "--user", "65534:65534", "--env", "COMPOSER_HOME=/tmp/g03-composer",
    "--mount", "type=volume,source=" + volume + ",target=/work", "--workdir", "/work"];
  run("docker", [...common, "--name", containers[1], image, "-lc", "composer install --no-interaction --no-scripts --prefer-dist"]);
  const environment = [
    "APP_ENV=testing", "APP_KEY=base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    "DB_CONNECTION=testing", "CACHE_DRIVER=array", "SESSION_DRIVER=array",
    "QUEUE_CONNECTION=sync", "BROADCAST_DRIVER=null", "MAIL_MAILER=array",
  ].flatMap(value => ["--env", value]);
  run("docker", [...common, "--name", containers[2], "--network", "none", ...environment, image, "-lc",
    "php artisan package:discover --no-ansi && vendor/bin/pest --colors=never " + files.join(" ")]);
} finally {
  // Also release a container left running if its attached Docker client timed out.
  spawnSync("docker", ["rm", "--force", ...containers], { stdio: "ignore" });
  if (volumeCreated) {
    const cleanup = spawnSync("docker", ["volume", "rm", volume], { encoding: "utf8" });
    if (cleanup.error || cleanup.status !== 0) {
      console.error("Disposable qualification volume cleanup failed: " + volume);
      process.exitCode = 1;
    }
  }
  spawnSync("docker", ["image", "rm", image], { stdio: "ignore" });
  rmSync(scratch, { recursive: true, force: true });
}
if (process.exitCode === 1) throw new Error("Qualification cleanup did not finish.");
console.log("G03 Laravel qualification PASS: real upstream job, SSH/S3 boundaries simulated; no LIVE claim.");

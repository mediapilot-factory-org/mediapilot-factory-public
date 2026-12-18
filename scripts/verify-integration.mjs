import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolveDockerSocketPath } from "./docker-socket-path.mjs";

const requiredVariables = [
  "DATABASE_URL",
  "REDIS_URL",
  "MEDIAPILOT_POSTGRES_CONTAINER",
  "MEDIAPILOT_S3_ENDPOINT",
  "MEDIAPILOT_S3_REGION",
  "MEDIAPILOT_S3_BUCKET",
  "MEDIAPILOT_S3_ACCESS_KEY_ID",
  "MEDIAPILOT_S3_SECRET_ACCESS_KEY",
  "MEDIAPILOT_S3_ADMIN_ACCESS_KEY_ID",
  "MEDIAPILOT_S3_ADMIN_SECRET_ACCESS_KEY",
];

if (process.env.MEDIAPILOT_INTEGRATION_TESTS !== "1") {
  console.error(
    "Refusing integration validation: set MEDIAPILOT_INTEGRATION_TESTS=1 for disposable test infrastructure.",
  );
  process.exit(1);
}

if (process.env.NODE_ENV === "production") {
  console.error("Refusing integration validation with NODE_ENV=production.");
  process.exit(1);
}

for (const variable of requiredVariables) {
  if (!process.env[variable]) {
    console.error(`Missing required environment variable: ${variable}`);
    process.exit(1);
  }
}

let databaseUrl;
try {
  databaseUrl = new URL(process.env.DATABASE_URL);
} catch {
  console.error("DATABASE_URL is not a valid URL.");
  process.exit(1);
}

const databaseName = databaseUrl.pathname.replace(/^\//, "");
if (!databaseName.toLowerCase().includes("test")) {
  console.error(
    `Refusing integration validation: database name must contain "test" (received "${databaseName}").`,
  );
  process.exit(1);
}

const testEnvironment = {
  ...process.env,
  MEDIAPILOT_G03_INTEGRATION_TESTS: "1",
  MEDIAPILOT_DB_TESTS: "1",
  MEDIAPILOT_DB_SEED: "1",
  MEDIAPILOT_DB_BACKUP_TESTS: "1",
  MEDIAPILOT_REDIS_TESTS: "1",
  MEDIAPILOT_S3_INTEGRATION_TESTS: "1",
};

function run(command, args, label) {
  console.log(`\n=== ${label} ===`);
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    env: testEnvironment,
    shell: process.platform === "win32",
    stdio: "inherit",
  });

  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }

  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function capture(command, args, label) {
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    env: testEnvironment,
    encoding: "utf8",
  });
  if (result.error || result.status !== 0) {
    console.error(`\n=== ${label} ===`);
    console.error(result.stderr || result.error?.message || "Command failed");
    process.exit(result.status ?? 1);
  }
  return result.stdout.trim();
}

run(process.execPath, ["ops/g03/coolify-v4.4.6/qualification/run.mjs"], "G03 Laravel/Coolify job qualification");
run(process.execPath, ["--test", "packages/db/scripts/g03-erasure-receipts.integration.test.mjs"], "G03 real age and PostgreSQL qualification");
run("pnpm", ["--filter", "@mediapilot/db", "migrate:up"], "Apply migrations");
run("pnpm", ["--filter", "@mediapilot/db", "test"], "PostgreSQL integration tests");
run("pnpm", ["--filter", "@mediapilot/scheduler", "test"], "Scheduler and Redis tests");
run("pnpm", ["--filter", "@mediapilot/object-storage-s3", "test:integration"], "S3-compatible object-storage integration tests");
run(
  "docker",
  ["build", "-f", "apps/core-api/Dockerfile", "-t", "mediapilot-core-api:verify", "."],
  "Core API Docker build",
);
const schedulerBuild = ["build", "--build-arg", "MEDIAPILOT_CI_HTTPS_APT"];
run(
  "docker",
  [...schedulerBuild, "-f", "apps/scheduler/Dockerfile", "-t", "mediapilot-scheduler:verify", "."],
  "Scheduler Docker build",
);
run(
  "docker",
  [...schedulerBuild, "--platform", "linux/amd64", "--target", "piper-internal", "--output", "type=cacheonly", "-f", "apps/scheduler/Dockerfile", "."],
  "Scheduler Piper internal Docker build and offline qualification",
);
const supertonicEvidenceDirectory = process.env.MEDIAPILOT_SUPERTONIC_EVIDENCE_DIRECTORY;
run(
  "docker",
  [...schedulerBuild, "--platform", "linux/amd64", "--target", "supertonic-smoke", "--output",
    supertonicEvidenceDirectory ? `type=local,dest=${supertonicEvidenceDirectory}` : "type=cacheonly",
    "-f", "apps/scheduler/Dockerfile", "."],
  "Scheduler Supertonic F1 Docker build and offline qualification",
);

const runtimeProof = JSON.parse(
  readFileSync("docs/evidence/s9-004/video-runtime-proof.json", "utf8"),
);
run(
  "docker",
  ["pull", runtimeProof.imageReference],
  "Pinned FFmpeg OCI provisioning",
);
const dockerSocketPath = resolveDockerSocketPath(process.env.DOCKER_HOST);
const scratchRoot = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "mpf-scheduler-runtime-proof-")));
chmodSync(scratchRoot, 0o777);
try {
  const dockerSocketGroup = capture(
    "docker",
    [
      "run", "--rm", "--user", "root",
      "--mount", `type=bind,source=${dockerSocketPath},target=/var/run/docker.sock`,
      "--entrypoint", "stat", "mediapilot-scheduler:verify",
      "-c", "%g", "/var/run/docker.sock",
    ],
    "Docker socket group discovery",
  );
  run(
    "docker",
    [
      "run", "--rm", "--user", "node", "--group-add", dockerSocketGroup,
      "--env", "DOCKER_HOST=unix:///var/run/docker.sock",
      "--env", `MEDIAPILOT_MEDIA_TEMP_ROOT=${scratchRoot}`,
      "--mount", `type=bind,source=${dockerSocketPath},target=/var/run/docker.sock`,
      "--mount", `type=bind,source=${scratchRoot},target=${scratchRoot}`,
      "--entrypoint", "node", "mediapilot-scheduler:verify",
      "dist/operations/docker-runtime-boundary-proof.js",
    ],
    "Scheduler production Docker/runtime boundary proof",
  );
} finally {
  rmSync(scratchRoot, { recursive: true, force: true });
}

if (process.env.CI === "true" && process.env.GITHUB_ACTIONS === "true") {
  run(process.execPath, ["--test", "scripts/ffmpeg-runtime-retention.test.mjs"], "Retention qualification safety and cancellation guards");
  run(process.execPath, ["scripts/qualify-ffmpeg-runtime-retention.mjs"], "Isolated Docker29.6.1 FFmpeg retention qualification");
}

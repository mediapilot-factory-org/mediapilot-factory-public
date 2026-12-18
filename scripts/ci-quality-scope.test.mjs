import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { evaluateQualityScope } from "./ci-quality-scope.mjs";

const baseSha = "a".repeat(40);
const headSha = "b".repeat(40);

function gitFor(paths, { error = null, result = paths } = {}) {
  return {
    isCommit(sha) {
      if (error === "verify") throw new Error("git rev-parse failed");
      return sha === baseSha || sha === headSha;
    },
    changedPaths() {
      if (error === "diff") throw new Error("git diff failed");
      return result;
    },
  };
}

function verdict(paths, options) {
  return evaluateQualityScope({ baseSha, headSha, git: gitFor(paths, options) });
}

test("obsolete MediaPilot Control files use full quality route", () => {
  assert.deepEqual(verdict([
    "tools/mediapilot-control-mcp/src/index.ts",
    "tools/mediapilot-control-mcp/tests/server.test.ts",
    "tools/mediapilot-control-mcp/Dockerfile",
  ]), { ciRoutingOnly: false, g03VpsOnly: false });
});

test("a mixed MediaPilot Control diff fails closed to full quality", () => {
  assert.deepEqual(verdict([
    "tools/mediapilot-control-mcp/src/index.ts",
    "package.json",
  ]), { ciRoutingOnly: false, g03VpsOnly: false });
});

test("the exact CI routing surface selects only the CI routing route", () => {
  assert.deepEqual(verdict([
    ".github/workflows/ci.yml",
    "scripts/ci-quality-scope.mjs",
    "scripts/ci-quality-scope.test.mjs",
  ]), { ciRoutingOnly: true, g03VpsOnly: false });
});

test("a CI routing diff mixed with unrelated code fails closed to full quality", () => {
  assert.deepEqual(verdict([
    ".github/workflows/ci.yml",
    "apps/scheduler/src/index.ts",
  ]), { ciRoutingOnly: false, g03VpsOnly: false });
});

test("empty, invalid, unresolvable, exceptional, and malformed ranges fail closed", () => {
  const closed = { ciRoutingOnly: false, g03VpsOnly: false };
  assert.deepEqual(verdict([]), closed);
  assert.deepEqual(evaluateQualityScope({ baseSha: "invalid", headSha, git: gitFor([]) }), closed);
  assert.deepEqual(verdict([], { error: "verify" }), closed);
  assert.deepEqual(verdict([], { error: "diff" }), closed);
  assert.deepEqual(verdict([], { result: ["../outside"] }), closed);
});

test("a rename from outside into MediaPilot Control fails closed to full quality", () => {
  const repository = mkdtempSync(join(tmpdir(), "mediapilot-ci-scope-"));
  const previousDirectory = process.cwd();

  try {
    execFileSync("git", ["init", "--quiet"], { cwd: repository });
    mkdirSync(join(repository, "apps", "scheduler"), { recursive: true });
    writeFileSync(join(repository, "apps", "scheduler", "moved.ts"), "export {};\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repository });
    execFileSync("git", [
      "-c", "user.name=CI Scope Test",
      "-c", "user.email=ci-scope@example.invalid",
      "commit", "--quiet", "-m", "base",
    ], { cwd: repository });
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repository, encoding: "utf8" }).trim();

    mkdirSync(join(repository, "tools", "mediapilot-control-mcp", "src"), { recursive: true });
    execFileSync("git", [
      "mv",
      "apps/scheduler/moved.ts",
      "tools/mediapilot-control-mcp/src/moved.ts",
    ], { cwd: repository });
    execFileSync("git", [
      "-c", "user.name=CI Scope Test",
      "-c", "user.email=ci-scope@example.invalid",
      "commit", "--quiet", "-m", "rename",
    ], { cwd: repository });
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repository, encoding: "utf8" }).trim();

    process.chdir(repository);
    assert.deepEqual(evaluateQualityScope({ baseSha: base, headSha: head }), {
      ciRoutingOnly: false,
      g03VpsOnly: false,
    });
  } finally {
    process.chdir(previousDirectory);
    rmSync(repository, { recursive: true, force: true });
  }
});

test("only the exact VPS backup and CI proof surface selects G03 qualification", () => {
  assert.deepEqual(verdict(["ops/g03/vps/backup.sh", "scripts/g03-vps-backup.test.mjs", "scripts/g03-vps-restore-qualification.mjs", ".github/workflows/ci.yml", "scripts/ci-quality-scope.mjs", "scripts/ci-quality-scope.test.mjs", "scripts/ci-self-hosted-runner.test.mjs", "ops/g03/README.md", "ops/g03/vps/README.md", "docs/operations/S11-G03-simplification-2026-10-27.md"]),
    { ciRoutingOnly: false, g03VpsOnly: true });
});

test("VPS mixed with app, package, Laravel, unknown or moved paths keeps full quality", () => {
  for (const path of ["apps/core-api/src/index.ts", "package.json", "pnpm-lock.yaml",
    "ops/g03/coolify-v4.4.6/DatabaseBackupJob.php.patch", "scripts/verify-integration.mjs",
    "scripts/g03-vps-unknown.mjs", "../ops/g03/vps/backup.sh"]) {
    assert.deepEqual(verdict(["ops/g03/vps/backup.sh", path]),
      { ciRoutingOnly: false, g03VpsOnly: false });
  }
});

test("G03 job remains required by gate and cannot select full integration", () => {
  // Runtime routing is exercised by classify; the workflow binds its result to the gate.
  const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.match(workflow, /g03_vps:\n/);
  assert.match(workflow, /G03_VPS_RESULT: \$\{\{ needs\.g03_vps\.result \}\}/);
  assert.match(workflow, /\[\[ "\$G03_VPS_RESULT" == "success" \]\]/);
  assert.match(workflow, /node scripts\/g03-vps-restore-qualification\.mjs/);
});

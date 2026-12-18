import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { verifyMinioBuildInfo, minioSourceCommit } from "./ci-minio-provenance.mjs";

const valid = `/tmp/minio: go1.24.9
\tpath\tgithub.com/minio/minio
\tmod\tgithub.com/minio/minio\t(devel)
\tbuild\tCGO_ENABLED=0
\tbuild\tGOARCH=amd64
\tbuild\tGOOS=linux
\tbuild\tvcs=git
\tbuild\tvcs.revision=0d7408fc9969caf07de6a8c3a84f9fbb10a6739e
\tbuild\tvcs.modified=false
`;

test("admits the actual signed-source revision even without an injected release label", () => {
  assert.equal(verifyMinioBuildInfo(valid).revision, minioSourceCommit);
});

test("release labels and DEVELOPMENT.GOGET alone cannot establish source provenance", () => {
  for (const info of ["minio version RELEASE.2025-04-22T22-12-26Z", "minio version DEVELOPMENT.GOGET",
    valid.replace(/\tbuild\tvcs[^\n]*\n/g, "")]) {
    assert.throws(() => verifyMinioBuildInfo(info));
  }
});

test("refuses a different or dirty revision, foreign module, architecture or toolchain", () => {
  for (const [from, to] of [
    [minioSourceCommit, "a".repeat(40)], ["vcs.modified=false", "vcs.modified=true"],
    ["github.com/minio/minio", "example.invalid/minio"], ["GOARCH=amd64", "GOARCH=arm64"],
    ["GOOS=linux", "GOOS=windows"], ["go1.24.9", "go1.24.8"], ["CGO_ENABLED=0", "CGO_ENABLED=1"],
  ]) assert.throws(() => verifyMinioBuildInfo(valid.replaceAll(from, to)));
});

test("refuses missing or conflicting build settings", () => {
  assert.throws(() => verifyMinioBuildInfo(valid.replace("\tbuild\tvcs.modified=false\n", "")));
  assert.throws(() => verifyMinioBuildInfo(valid + "\tbuild\tvcs.revision=" + "a".repeat(40) + "\n"));
});

test("MinIO refuses untrusted and self-hosted contexts before opening Docker", { skip: process.platform === "win32" }, () => {
  for (const runner of ["self-hosted", "unknown"]) {
    const result = spawnSync("bash", ["scripts/prepare-ci-minio.sh"], {
      encoding: "utf8", env: { ...process.env, CI: "true", GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: runner },
    });
    assert.equal(result.status, 64);
    assert.match(result.stderr, /requires a real GitHub-hosted job/);
  }
});

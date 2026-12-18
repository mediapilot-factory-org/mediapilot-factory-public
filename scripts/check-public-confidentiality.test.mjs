import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const policy = fileURLToPath(new URL("./check-public-confidentiality.mjs", import.meta.url));
const generic = "public-project@users.noreply.github.com";
const gitHubService = ["noreply", "github.com"].join("@");

function checkIdentity(name, address) {
  const root = mkdtempSync(join(tmpdir(), "public-confidentiality-test-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  try {
    git("init", "--quiet");
    writeFileSync(join(root, "fixture.txt"), "synthetic qualification fixture\n");
    git("add", "fixture.txt");
    git("-c", `user.name=${name}`, "-c", `user.email=${address}`, "commit", "--quiet", "-m", "fixture");
    return spawnSync(process.execPath, [policy], { cwd: root, encoding: "utf8" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("public noreply and GitHub service metadata are admissible", () => {
  assert.equal(checkIdentity("MediaPilot Factory", generic).status, 0);
  assert.equal(checkIdentity("GitHub", gitHubService).status, 0);
});

test("personal email and falsely attributed GitHub metadata are refused", () => {
  for (const address of ["fixture@example.invalid", gitHubService]) {
    const result = checkIdentity("Fixture Author", address);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /author-email/u);
  }
});

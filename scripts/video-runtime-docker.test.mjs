import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const wrapper = fileURLToPath(new URL("./video-runtime-docker.sh", import.meta.url));
const fakeDocker = `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(process.env.MPF_TEST_DOCKER_CALLS, JSON.stringify(args) + "\\n");
if (args[0] === "info") {
  if (process.env.MPF_TEST_DOCKER_INFO_ERROR === "1") process.exit(1);
  process.stdout.write(process.env.MPF_TEST_DOCKER_SECURITY);
}
`;

function invoke(security, infoError = false, argumentsForRoot = () => ["-version"], prefix = "mpf-runtime-user-test-") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  try {
    const bin = join(root, "bin");
    mkdirSync(bin);
    mkdirSync(join(root, "input"));
    mkdirSync(join(root, "output"));
    const docker = join(bin, "docker");
    writeFileSync(docker, fakeDocker);
    chmodSync(docker, 0o700);
    const log = join(root, "calls.jsonl");
    const result = spawnSync("bash", [wrapper, "ffmpeg", ...argumentsForRoot(root)], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PATH: bin + ":" + process.env.PATH,
        MPF_TEST_DOCKER_CALLS: log, MPF_TEST_DOCKER_SECURITY: security,
        MPF_TEST_DOCKER_INFO_ERROR: infoError ? "1" : "0" },
    });
    assert.ifError(result.error);
    const calls = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    return { ...result, calls, run: calls.find((args) => args[0] === "run") };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("rootful wrapper runs FFmpeg as the actual worker so generated files remain chmod-able", () => {
  const result = invoke("name=seccomp,profile=builtin\nname=cgroupns\n");
  assert.equal(result.status, 0, result.stderr);
  const userIndex = result.run.indexOf("--user");
  assert.ok(userIndex > 0);
  assert.equal(result.run[userIndex + 1], process.getuid() + ":" + process.getgid());
  assert.ok(result.run.includes("--read-only"));
  assert.equal(result.run[result.run.indexOf("--network") + 1], "none");
});

for (const prefix of ["mpf-runtime-user-test-", "mpf-runtime-O'Neil-"]) {
test(`wrapper maps exact attribution paths into its read-only input mount for ${prefix}`, () => {
  const result = invoke("name=seccomp,profile=builtin\nname=cgroupns\n", false,
    (root) => {
      const textPath = (file) => join(root, "input", file).replaceAll("\\", "/").replaceAll("'", "'\\''").replaceAll(":", "\\:");
      return ["-filter_complex", "[0:v]drawtext=textfile='" + textPath("credit-1.txt") + "':expansion=none,drawtext=textfile='" + textPath("disclaimer.txt") + "':expansion=none[v]"];
    }, prefix);
  assert.equal(result.status, 0, result.stderr);
  const filter = result.run[result.run.indexOf("-filter_complex") + 1];
  assert.equal(filter, "[0:v]drawtext=textfile='/input/credit-1.txt':expansion=none,drawtext=textfile='/input/disclaimer.txt':expansion=none[v]");
  assert.equal(result.run[result.run.indexOf("--workdir") + 1], "/output");
});
}

test("rootless wrapper maps container zero to the unprivileged daemon owner", () => {
  const result = invoke("name=seccomp,profile=builtin\nname=rootless\n");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.run[result.run.indexOf("--user") + 1], "0:0");
});

test("wrapper refuses remapped rootful ownership before launching a container", () => {
  const result = invoke("name=seccomp,profile=builtin\nname=userns\n");
  assert.notEqual(result.status, 0);
  assert.equal(result.run, undefined);
});

test("wrapper refuses unobservable Docker ownership before launching a container", () => {
  for (const [security, error] of [["", false], ["name=cgroupns\n", true]]) {
    const result = invoke(security, error);
    assert.notEqual(result.status, 0);
    assert.equal(result.run, undefined);
  }
});

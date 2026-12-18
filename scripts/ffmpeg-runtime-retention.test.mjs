import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

for (const [label, changes, expected] of [
  ["outside CI", { CI: "false" }, "Retention qualification requires CI"],
  ["outside GitHub Actions", { GITHUB_ACTIONS: "false" }, "Use the existing GitHub CI"],
  ["without disposable integration opt-in", { MEDIAPILOT_INTEGRATION_TESTS: "0" }, "0"],
  ["with production environment", { NODE_ENV: "production" }, "production"],
]) {
  test(`retention qualification refuses ${label} before reaching Docker`, () => {
    const result = spawnSync(process.execPath, ["scripts/qualify-ffmpeg-runtime-retention.mjs"], {
      cwd: process.cwd(),
      env: { CI: "true", GITHUB_ACTIONS: "true", MEDIAPILOT_INTEGRATION_TESTS: "1",
        NODE_ENV: "test", PATH: "", ...changes },
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(result.error, undefined);
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes(expected), result.stderr);
    assert.doesNotMatch(result.stderr, /spawnSync docker|ENOENT/u);
  });
}

const realCi = process.env.CI === "true" && process.env.GITHUB_ACTIONS === "true"
  && process.env.MEDIAPILOT_INTEGRATION_TESTS === "1";

for (const signal of ["SIGTERM", "SIGKILL"]) {
  test(`retention daemon and private volume are removed after qualifier ${signal}`,
    { skip: !realCi, timeout: 120_000 }, async () => {
      const child = spawn(process.execPath, ["scripts/qualify-ffmpeg-runtime-retention.mjs", "--cancellation-probe"],
        { cwd: process.cwd(), env: process.env, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      let errors = "";
      let ready;
      let closed = false;
      const result = new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, receivedSignal) => { closed = true; resolve({ code, receivedSignal }); });
      });
      child.stdout.on("data", (chunk) => {
        output += chunk;
        for (const line of output.split("\n")) {
          try { const entry = JSON.parse(line); if (entry.cancellationProbeReady) ready = entry; } catch {}
        }
      });
      child.stderr.on("data", (chunk) => { errors += chunk; });
      try {
        const start = Date.now();
        while (!ready && !closed && Date.now() - start < 60_000) await delay(100);
        assert.ok(ready, `Cancellation fixture did not start: ${errors}`);
        assert.match(ready.daemonName, /^mpf-retention-qualification-[0-9a-f-]{36}$/u);
        assert.ok(Array.isArray(ready.anonymousVolumes) && ready.anonymousVolumes.length > 0);
        child.kill(signal);
        const ended = await result;
        assert.ok(ended.code !== 0 || ended.receivedSignal !== null);
        const deadline = Date.now() + 30_000;
        let exists = true;
        do {
          const inspected = spawnSync("docker", ["container", "inspect", ready.daemonName],
            { encoding: "utf8", timeout: 5_000 });
          assert.equal(inspected.error, undefined);
          exists = inspected.status === 0;
          if (exists) await delay(250);
        } while (exists && Date.now() < deadline);
        assert.equal(exists, false, `Owned daemon remains after ${signal}`);
        for (const volume of ready.anonymousVolumes) {
          const inspected = spawnSync("docker", ["volume", "inspect", volume], { encoding: "utf8", timeout: 5_000 });
          assert.equal(inspected.error, undefined);
          assert.notEqual(inspected.status, 0, `Owned anonymous volume remains after ${signal}`);
        }
      } finally {
        if (!closed) child.kill("SIGTERM");
        await result;
      }
    });
}

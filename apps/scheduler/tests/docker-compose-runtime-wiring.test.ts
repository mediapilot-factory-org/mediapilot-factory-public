import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const composeUrl = new URL("../docker-compose.runtime.yml", import.meta.url);
const pinnedClamAvImage = "docker.io/clamav/clamav:1.4.6-debian13-slim@sha256:f6da737f9399d6a1851c463b2f88d02021a67f969ec42dd6e1751fecf7c3de4f";

test("production compose wires direct IMAGE inspection to a private healthy ClamAV service", async () => {
  const compose = await readFile(composeUrl, "utf8");

  for (const expected of [
    'MEDIAPILOT_DIRECT_IMAGE_INSPECTION_ENABLED: "${MEDIAPILOT_DIRECT_IMAGE_INSPECTION_ENABLED:-true}"',
    'MEDIAPILOT_DIRECT_VIDEO_INSPECTION_ENABLED: "${MEDIAPILOT_DIRECT_VIDEO_INSPECTION_ENABLED:-false}"',
    'MEDIAPILOT_DIRECT_IMAGE_INSPECTION_BATCH_SIZE: "${MEDIAPILOT_DIRECT_IMAGE_INSPECTION_BATCH_SIZE:-2}"',
    'MEDIAPILOT_DIRECT_IMAGE_INSPECTION_POLL_INTERVAL_MS: "${MEDIAPILOT_DIRECT_IMAGE_INSPECTION_POLL_INTERVAL_MS:-2000}"',
    'MEDIAPILOT_CLAMAV_HOST: "${MEDIAPILOT_CLAMAV_HOST:-clamav}"',
    'MEDIAPILOT_CLAMAV_PORT: "${MEDIAPILOT_CLAMAV_PORT:-3310}"',
  ]) {
    assert.ok(compose.includes(expected), `missing runtime wiring: ${expected}`);
  }

  assert.match(
    compose,
    /depends_on:\r?\n\s+clamav:\r?\n\s+condition: service_healthy/u,
  );
  assert.ok(compose.includes(`image: ${pinnedClamAvImage}`));
  assert.match(
    compose,
    /clamav:\r?\n\s+image: .*\r?\n\s+expose:\r?\n\s+- "3310"/u,
  );
  assert.ok(compose.includes('test: ["CMD", "clamdscan", "--ping", "1"]'));
  assert.doesNotMatch(compose, /3310:3310/u);
});

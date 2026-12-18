import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import { createSegmentCacheIdentityV1, type CreateSegmentCacheIdentityV1Input } from "@mediapilot/domain";

const evidence = resolve(import.meta.dirname, "../../../docs/evidence/s9-002");
const expectedFiles = ["README.md", "SHA256SUMS", "cache-scenarios.json", "canonical-identity.json", "manifest-adversarial.json"];
const sha256 = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const canonicalEvidenceBytes = async (name: string): Promise<Uint8Array> => new TextEncoder().encode((await readFile(resolve(evidence, name), "utf8")).replace(/\r\n/gu, "\n"));

test("S9-002 evidence has the exact inventory, valid hashes, and replayable contracts", async () => {
  assert.deepEqual((await readdir(evidence)).sort(), expectedFiles);
  const sums = (await readFile(resolve(evidence, "SHA256SUMS"), "utf8")).trimEnd().split(/\r?\n/u).map((line) => line.split("  "));
  assert.deepEqual(sums.map(([, name]) => name), expectedFiles.filter((name) => name !== "SHA256SUMS"));
  for (const [checksum, name] of sums) { assert(name); assert.equal(sha256(await canonicalEvidenceBytes(name)), checksum); }

  const identity = JSON.parse(await readFile(resolve(evidence, "canonical-identity.json"), "utf8")) as { schemaVersion: string; input: CreateSegmentCacheIdentityV1Input; output: unknown };
  assert.equal(identity.schemaVersion, "s9-002-canonical-identity-proof.v1");
  assert.deepEqual(createSegmentCacheIdentityV1(identity.input), identity.output);

  const scenarios = JSON.parse(await readFile(resolve(evidence, "cache-scenarios.json"), "utf8")) as { schemaVersion: string; cases: Array<{ id: string }> };
  assert.equal(scenarios.schemaVersion, "s9-002-cache-scenarios.v1");
  assert.deepEqual(scenarios.cases.map(({ id }) => id), ["miss", "hit", "media-only-recovery", "manifest-only-recovery", "two-producer-concurrency", "divergent-producer", "uncertain-write-reconciled"]);

  const adversarial = JSON.parse(await readFile(resolve(evidence, "manifest-adversarial.json"), "utf8")) as { schemaVersion: string; expected: unknown; mutations: string[] };
  assert.equal(adversarial.schemaVersion, "s9-002-manifest-adversarial.v1");
  assert.deepEqual(adversarial.expected, { classification: "PERMANENT", code: "SEGMENT_CACHE_OBJECT_DIVERGENT" });
  assert.deepEqual(adversarial.mutations, ["requestContentHash", "media.frameCount", "media.durationMs", "media.width", "runtimeReportHash", "mediaBytes"]);
});

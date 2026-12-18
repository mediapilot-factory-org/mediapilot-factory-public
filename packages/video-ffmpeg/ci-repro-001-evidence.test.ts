import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

const evidence = resolve(import.meta.dirname, "../../docs/evidence/ci-repro-001");
const sha = (value: Uint8Array): string => createHash("sha256").update(value).digest("hex");

test("CI-REPRO-001 durable corpus is exact, sanitized, and records a portable PASS", async () => {
  const expected = ["README.md", "SHA256SUMS", "diagnostic-summary.v1.json"].sort(); assert.deepEqual((await readdir(evidence)).sort(), expected);
  const sums = new Map((await readFile(resolve(evidence, "SHA256SUMS"), "utf8")).trim().split("\n").map((line) => { const match = /^(?<hash>[0-9a-f]{64})  (?<name>[A-Za-z0-9][A-Za-z0-9._-]*)$/u.exec(line); assert(match?.groups); return [match.groups.name!, match.groups.hash!] as const; }));
  assert.deepEqual([...sums.keys()].sort(), ["README.md", "diagnostic-summary.v1.json"]);
  for (const [name, digest] of sums) assert.equal(sha(new Uint8Array(await readFile(resolve(evidence, name)))), digest, name);
  const summary = JSON.parse(await readFile(resolve(evidence, "diagnostic-summary.v1.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual({ schemaVersion: summary.schemaVersion, ticket: summary.ticket, diagnosticRunId: summary.diagnosticRunId, diagnosticHead: summary.diagnosticHead, ffmpegImageReference: summary.ffmpegImageReference, cpuflags: summary.cpuflags, x264Options: summary.x264Options, x264Capabilities: summary.x264Capabilities, appliesTo: summary.appliesTo, recurrence: summary.recurrence, probeCount: summary.probeCount, verdict: summary.verdict }, { schemaVersion: "ci-repro-001-diagnostic-summary.v1", ticket: 0, diagnosticRunId: "fixture-run-a", diagnosticHead: "5e42357f3feddb9de68db34c0d2f9e02f0214be5", ffmpegImageReference: "docker.io/jrottenberg/ffmpeg:8.1.2-ubuntu2404@sha256:57d8a4e1faad52686fb295d84c3e5f2e109404c5161bc26c1ff7557b49de0ee1", cpuflags: "mmx2", x264Options: "asm=1007", x264Capabilities: ["MMX2", "SSE2", "SSSE3", "SSE4.2", "AVX"], appliesTo: ["STATIC", "SLOW_ZOOM_IN", "TEMPLATE_ONLY"], recurrence: { runId: "fixture-run-b", classification: "INTER_RUNNER_DIVERGENCE", movementSegmentSha256: "5e1801ea767e6f0b9bc11de7f201cb434ec7dfbd7048fa8c7f90bf4651798468", movementMasterSha256: "406473d404403b01aa9587f466563078ca403bbeaa3222f3ce725a927f33f696" }, probeCount: 4, verdict: "PASS" });
  assert.deepEqual(summary.distinctCpuProfiles, [{ vendorId: "AuthenticAMD", family: "25", model: "1", modelName: "AMD EPYC 7763 64-Core Processor" }, { vendorId: "AuthenticAMD", family: "25", model: "17", modelName: "AMD EPYC 9V74 80-Core Processor" }]);
  assert.deepEqual(summary.results, { decodeFramemd5: "628f663880b083604abe492599662a05", scaleFramemd5Sha256: "0d742860a51107107416013b27f67ada88ab22a99008c6049daf1e55bcb094d6", preEncodeFramemd5Sha256: "95e034c65c5a896e5fe2f00f18f80467452124565dbc54029669d407b27dc91b", mp4Sha256: "142598d46faf5e25944c4334a526c2060a22bac6adf0589d4a62af7954fb164c", mp4Bytes: 180672, h264Sha256: "b84297a87c307f7315bb28facde0be3c8d34178d39d72ef9facd79a8a0c1fd6d" });
  for (const name of expected.filter((value) => value !== "SHA256SUMS")) assert(!/(?:[A-Za-z]:\\|\/home\/|\/Users\/|api[_-]?key|authorization:\s*bearer|BEGIN [A-Z ]*PRIVATE KEY)/iu.test(await readFile(resolve(evidence, name), "utf8")), name);
});

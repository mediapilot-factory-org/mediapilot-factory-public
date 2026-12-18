import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { createSubtitleTrackV1, officialSubtitleRenderPolicyV1, type SubtitleTrackV1 } from "@mediapilot/domain";
import { BurnSubtitles, SubtitleBurnError, type BurnSubtitlesInput, type ObjectStorageObject, type ObjectStoragePutIfAbsentRequest, type SubtitleBurnFontProofV1, type SubtitleBurnManifestV1, type SubtitleBurnMediaProbeV1, type SubtitleBurnStorage, type SubtitleBurner } from "../src/index.js";
import { createCanonicalSubtitleBurnInput, fixtureMp4 } from "./subtitle-burning-fixture.js";
import { recordS9009ScenarioFragment, type S9AuthorityObservationV1 } from "./s9-009-result-recorder.js";

const hash = (value: Uint8Array | string): string => createHash("sha256").update(value).digest("hex");
const canonical = (value: unknown): string => value === null || typeof value !== "object" ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(",")}]` : `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(",")}}`;
const digest = (character: string): string => character.repeat(64);

const mp4 = fixtureMp4;
function track(): SubtitleTrackV1 {
  const source = createCanonicalSubtitleBurnInput();
  return createSubtitleTrackV1({ scriptVersion: source.scriptVersion, narrativeTiming: source.narrativeTiming, templateVersion: source.templateVersion });
}
const media: SubtitleBurnMediaProbeV1 = Object.freeze({ codecName: "h264", profile: "High", pixelFormat: "yuv420p", width: 1920, height: 1080, frameRate: "30/1", timeBase: "1/90000", durationMs: 3_000, audioStreamCount: 0 });
const font: SubtitleBurnFontProofV1 = Object.freeze({ family: "DejaVu Sans", style: "Book", filePath: "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", fileSha256: "ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280", fallbackUsed: false });
function input(overrides: Partial<BurnSubtitlesInput> = {}): BurnSubtitlesInput { return { ...createCanonicalSubtitleBurnInput(), ...overrides }; }

class MemoryStore implements SubtitleBurnStorage {
  public readonly objects = new Map<string, Readonly<{ object: ObjectStorageObject; bytes: Uint8Array }>>();
  public puts = 0; public committedWrites = 0; public reuseCount = 0; public overwrites = 0; public throwAfterCreate = false; public uncertainAcksRemaining = 0; public throwOnAlreadyExistsAcksRemaining = 0; public headFailure = false;
  public async putIfAbsent(request: ObjectStoragePutIfAbsentRequest) {
    this.puts += 1; const existing = this.objects.get(request.objectKey);
    if (existing !== undefined) { this.reuseCount += 1; if (this.throwOnAlreadyExistsAcksRemaining > 0) { this.throwOnAlreadyExistsAcksRemaining -= 1; throw new Error("uncertain existing acknowledgement"); } return { outcome: "ALREADY_EXISTS" as const, object: existing.object }; }
    const object = Object.freeze({ objectKey: request.objectKey, mimeType: request.mimeType, sizeBytes: request.bytes.byteLength, sha256: request.sha256, metadata: request.metadata });
    this.objects.set(request.objectKey, Object.freeze({ object, bytes: Uint8Array.from(request.bytes) }));
    this.committedWrites += 1;
    if (this.throwAfterCreate || this.uncertainAcksRemaining > 0) { if (this.uncertainAcksRemaining > 0) this.uncertainAcksRemaining -= 1; throw new Error("uncertain acknowledgement"); }
    return { outcome: "CREATED" as const, object };
  }
  public async head(key: string) { if (this.headFailure) throw new Error("HEAD unavailable"); const value = this.objects.get(key); return value === undefined ? { exists: false as const } : { exists: true as const, object: value.object }; }
  public async get(key: string) { const value = this.objects.get(key); if (value === undefined) throw new Error("missing"); return { object: value.object, bytes: Uint8Array.from(value.bytes) }; }
  public copy(key: string, source: MemoryStore) { const value = source.objects.get(key)!; this.objects.set(key, Object.freeze({ object: value.object, bytes: Uint8Array.from(value.bytes) })); }
  public replace(key: string, bytes: Uint8Array) { const previous = this.objects.get(key)!; const sha256 = hash(bytes); const object = Object.freeze({ ...previous.object, sizeBytes: bytes.byteLength, sha256, metadata: Object.freeze({ ...previous.object.metadata, sha256 }) }); this.objects.set(key, Object.freeze({ object, bytes: Uint8Array.from(bytes) })); }
}

function burner(counter: { count: number }, bytes = mp4(9), mediaProof: SubtitleBurnMediaProbeV1 = media): SubtitleBurner { return { async burn(value) { counter.count += 1; return { bytes: Uint8Array.from(bytes), ass: (await import("@mediapilot/domain")).renderSubtitleTrackAssV1(value.track), media: mediaProof, font }; } }; }
function authority(value: Awaited<ReturnType<BurnSubtitles["execute"]>>): S9AuthorityObservationV1 { return { family: "SUBTITLE_BURN", identity: value.identity.identity, contentHash: value.manifest.contentHash, objectStorageKey: value.mediaObjectKey, checksum: value.manifest.outputSha256, idempotencyKey: value.identity.identity }; }
function divergent(error: unknown): boolean { return error instanceof SubtitleBurnError && error.code === "SUBTITLE_BURN_OBJECT_DIVERGENT" && error.classification === "PERMANENT"; }

test("accepts a canonical graph whose ScriptVersion estimate differs from authoritative audio duration", async () => {
  const valid = input(); const calls = { count: 0 };
  assert.equal(valid.scriptVersion.estimatedDurationMs, 4_000); assert.equal(valid.narrativeTiming.audioDurationMs, 3_000);
  const result = await new BurnSubtitles(burner(calls), new MemoryStore()).execute(valid);
  assert.equal(result.manifest.media.durationMs, 3_000); assert.equal(calls.count, 1);
});

test("validates grouped multi-cue coverage for one long authoritative NarrativeTiming unit", async () => {
  const long = "Cette introduction contient plusieurs groupes de mots lisibles pour produire des sous titres segmentes sans depasser les limites publiees";
  const valid = createCanonicalSubtitleBurnInput({ texts: [long, "Corps lisible", "Conclusion finale"], scriptEstimatedDurationMs: 14_000, timingDurationsMs: [10_000, 1_000, 1_000] });
  const derived = createSubtitleTrackV1({ scriptVersion: valid.scriptVersion, narrativeTiming: valid.narrativeTiming, templateVersion: valid.templateVersion });
  assert(derived.cues.filter((cue) => cue.sourceScriptUnitIds[0] === "unit-1").length > 1);
  const calls = { count: 0 }; const longMedia = Object.freeze({ ...media, durationMs: 12_000 }) as SubtitleBurnMediaProbeV1;
  const result = await new BurnSubtitles(burner(calls, mp4(9), longMedia), new MemoryStore()).execute(valid);
  assert.equal(result.manifest.media.durationMs, 12_000); assert.equal(calls.count, 1);
});

test("verified retry reuses the immutable pair without another FFmpeg call or overwrite", async () => {
  const store = new MemoryStore(); const calls = { count: 0 }; const useCase = new BurnSubtitles(burner(calls), store);
  const first = await useCase.execute(input()); const puts = store.puts; const second = await useCase.execute(input());
  assert.equal(first.outcome, "CREATED"); assert.equal(second.outcome, "REUSED"); assert.equal(calls.count, 1); assert.equal(store.puts, puts); assert.equal(store.overwrites, 0); assert.deepEqual(second.bytes, first.bytes); assert(Object.isFrozen(first.manifest.subtitleTrack)); assert(Object.isFrozen(first.manifest.font)); assert(Object.isFrozen(first.manifest.media));
});

test("overlapping independent subtitle retries expose one CREATED winner and one REUSED loser", async () => {
  const store = new MemoryStore(); const calls = { count: 0 }; let arrivals = 0; let release!: () => void;
  const barrier = new Promise<void>((resolvePromise) => { release = resolvePromise; });
  const overlapping: SubtitleBurner = { async burn(value) { calls.count += 1; arrivals += 1; if (arrivals === 2) release(); await barrier; return { bytes: mp4(9), ass: (await import("@mediapilot/domain")).renderSubtitleTrackAssV1(value.track), media, font }; } };
  const [left, right] = await Promise.all([new BurnSubtitles(overlapping, store).execute(input()), new BurnSubtitles(overlapping, store).execute(input())]);
  assert.deepEqual([left.outcome, right.outcome].sort(), ["CREATED", "REUSED"]);
  assert.equal(left.identity.identity, right.identity.identity); assert.equal(left.manifest.contentHash, right.manifest.contentHash);
  assert.equal(calls.count, 2); assert.equal(store.objects.size, 2); assert.equal(store.overwrites, 0);
});

test("overlapping independent subtitle retries with one lost acknowledgement never claim two CREATED outcomes", async () => {
  const store = new MemoryStore(); store.throwOnAlreadyExistsAcksRemaining = 1; const calls = { count: 0 }; let arrivals = 0; let release!: () => void;
  const barrier = new Promise<void>((resolvePromise) => { release = resolvePromise; });
  const overlapping: SubtitleBurner = { async burn(value) { calls.count += 1; arrivals += 1; if (arrivals === 2) release(); await barrier; return { bytes: mp4(9), ass: (await import("@mediapilot/domain")).renderSubtitleTrackAssV1(value.track), media, font }; } };
  const results = await Promise.all([new BurnSubtitles(overlapping, store).execute(input()), new BurnSubtitles(overlapping, store).execute(input())]); const outcomes = results.map((value) => value.outcome).sort();
  assert.deepEqual(outcomes, ["CREATED", "REUSED"]); assert.equal(store.objects.size, 2); assert.equal(store.committedWrites, 2); assert.equal(store.overwrites, 0); assert.equal(results[0]!.identity.identity, results[1]!.identity.identity);
  await recordS9009ScenarioFragment({ scenarioId: "S9-009-013", sourceId: "subtitle-overlap-lost-ack", sourceHarness: "packages/application/tests/subtitle-burning.test.ts", requestAuthority: authority(results[0]!), authorityBefore: authority(results[0]!), authorityAfter: authority(results[1]!), fault: { type: "CONCURRENT_RETRIES_WITH_LOST_ACK", observed: "TWO_INDEPENDENT_RENDERERS_OVERLAPPED_ONE_ACK_UNKNOWN" }, result: { kind: "STORAGE", observed: "AT_MOST_ONE_EXPLICIT_CREATED_ALL_OTHERS_REUSED", classification: "NONE" }, reconciliationOperations: ["HEAD_AFTER_UNKNOWN_ACK", "GET_EXACT_PAIR"], counters: { putAttempts: store.puts, committedWrites: store.committedWrites, reuseOrReconciliationCount: store.reuseCount + 1, overwriteCount: store.overwrites, durableCardinality: store.objects.size / 2 }, states: { afterFault: "ONE_ACK_UNKNOWN", afterReconciliation: "EXACT_PAIR_PROVED", afterRetry: "BOTH_TERMINAL_WITHOUT_DUPLICATE" }, observations: { attemptsActuallyOverlapped: true, producerOutcomes: outcomes, createdClaims: outcomes.filter((value) => value === "CREATED").length, rendererCalls: calls.count, durableObjectCount: store.objects.size } });
});

test("an uncertain successful acknowledgement is reconciled and the next retry is renderer-free", async () => {
  const store = new MemoryStore(); store.throwAfterCreate = true; const calls = { count: 0 }; const useCase = new BurnSubtitles(burner(calls), store);
  const created = await useCase.execute(input()); const retried = await useCase.execute(input());
  assert.equal(created.outcome, "REUSED"); assert.equal(retried.outcome, "REUSED"); assert.equal(calls.count, 1); assert.equal(store.objects.size, 2);
});

test("media-only and manifest-only partial states complete once then become verified hits", async () => {
  const complete = new MemoryStore(); const initial = await new BurnSubtitles(burner({ count: 0 }), complete).execute(input());
  for (const retained of [initial.mediaObjectKey, initial.manifestObjectKey]) {
    const partial = new MemoryStore(); partial.copy(retained, complete); const calls = { count: 0 }; const useCase = new BurnSubtitles(burner(calls), partial);
    await useCase.execute(input()); const hit = await useCase.execute(input()); assert.equal(hit.outcome, "REUSED"); assert.equal(calls.count, 1); assert.equal(partial.objects.size, 2); assert.equal(partial.overwrites, 0);
  }
});

test("divergent media or manifest objects fail permanently without silent overwrite", async () => {
  const complete = new MemoryStore(); const initial = await new BurnSubtitles(burner({ count: 0 }), complete).execute(input());
  const mediaOnly = new MemoryStore(); mediaOnly.copy(initial.mediaObjectKey, complete); await assert.rejects(() => new BurnSubtitles(burner({ count: 0 }, mp4(10)), mediaOnly).execute(input()), divergent); assert.equal(mediaOnly.objects.size, 1); assert.equal(mediaOnly.overwrites, 0);
  const manifestOnly = new MemoryStore(); manifestOnly.copy(initial.manifestObjectKey, complete); await assert.rejects(() => new BurnSubtitles(burner({ count: 0 }, mp4(10)), manifestOnly).execute(input()), divergent); assert.equal(manifestOnly.overwrites, 0);
});

test("identity, policy, template, font and hash divergence in a self-hashed manifest is rejected", async () => {
  const complete = new MemoryStore(); const initial = await new BurnSubtitles(burner({ count: 0 }), complete).execute(input()); const original = JSON.parse(new TextDecoder().decode(complete.objects.get(initial.manifestObjectKey)!.bytes)) as SubtitleBurnManifestV1;
  const mutations: Array<(manifest: Record<string, unknown>) => void> = [
    (manifest) => { ((manifest.identity as Record<string, unknown>).workspaceId) = "foreign-workspace"; },
    (manifest) => { ((manifest.subtitleTrack as Record<string, unknown>).policyContentHash) = digest("a"); },
    (manifest) => { ((manifest.subtitleTrack as Record<string, unknown>).templateVersionHash) = digest("b"); },
    (manifest) => { ((manifest.font as Record<string, unknown>).fileSha256) = digest("c"); },
    (manifest) => { manifest.outputSha256 = digest("d"); },
  ];
  for (const mutate of mutations) {
    const attacked = new MemoryStore(); attacked.copy(initial.mediaObjectKey, complete); attacked.copy(initial.manifestObjectKey, complete); const manifest = structuredClone(original) as unknown as Record<string, unknown>; mutate(manifest); delete manifest.contentHash; manifest.contentHash = hash(canonical(manifest)); attacked.replace(initial.manifestObjectKey, new TextEncoder().encode(canonical(manifest)));
    await assert.rejects(() => new BurnSubtitles(burner({ count: 0 }), attacked).execute(input()), divergent);
  }
});

test("divergent script, timing, template, runtime, master, or audio evidence is rejected before FFmpeg", async () => {
  const calls = { count: 0 }; const valid = input();
  const candidates: BurnSubtitlesInput[] = [
    { ...valid, scriptVersion: { ...valid.scriptVersion, outputHash: digest("f") } },
    { ...valid, narrativeTiming: { ...valid.narrativeTiming, timingHash: digest("e") } },
    { ...valid, templateVersion: { ...valid.templateVersion, contentHash: digest("d") } },
    { ...valid, runtime: { ...valid.runtime, reportHash: digest("c") } },
    { ...valid, videoMaster: { ...valid.videoMaster, file: { ...valid.videoMaster.file, sha256: digest("b") } } },
    { ...valid, videoMaster: { ...valid.videoMaster, manifest: { ...valid.videoMaster.manifest, media: { ...valid.videoMaster.manifest.media, audioStreamCount: 1 as never } } } },
  ];
  for (const candidate of candidates) await assert.rejects(() => new BurnSubtitles(burner(calls), new MemoryStore()).execute(candidate), (error: unknown) => error instanceof SubtitleBurnError && error.code === "SUBTITLE_BURN_EVIDENCE_INVALID");
  assert.equal(calls.count, 0); assert.equal(track().policyContentHash, officialSubtitleRenderPolicyV1.contentHash);
});

test("strictly identical inputs produce identical identity, keys, manifest and media bytes", async () => {
  const left = await new BurnSubtitles(burner({ count: 0 }), new MemoryStore()).execute(input()); const right = await new BurnSubtitles(burner({ count: 0 }), new MemoryStore()).execute(input());
  assert.deepEqual(left.identity, right.identity); assert.equal(left.mediaObjectKey, right.mediaObjectKey); assert.equal(left.manifestObjectKey, right.manifestObjectKey); assert.deepEqual(left.manifest, right.manifest); assert.deepEqual(left.bytes, right.bytes);
});

test("unknown HEAD state is classified for reconciliation and does not call FFmpeg", async () => {
  const store = new MemoryStore(); store.headFailure = true; const calls = { count: 0 };
  await assert.rejects(() => new BurnSubtitles(burner(calls), store).execute(input()), (error: unknown) => error instanceof SubtitleBurnError && error.code === "SUBTITLE_BURN_RECONCILIATION_REQUIRED" && error.classification === "RECONCILIATION_REQUIRED"); assert.equal(calls.count, 0);
});

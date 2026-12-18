import assert from "node:assert/strict";
import test from "node:test";

import { officialAudioMixPolicyV1, type AudioQualityMeasurements } from "@mediapilot/domain";

import {
  AudioMixError,
  MixNarrationAndMusic,
  prepareAudioDuckingReportV1,
  rehydrateAudioMixManifestV1,
  type AudioMixManifestV1,
  type MixAudioInput,
} from "../src/index.js";
import { baseFixture, jsonHash, mixerFor, output, Store, type Json } from "./audio-mixing-test-fixtures.js";

test("narration, short/equal/long music, deterministic identity, concurrency, and retry are nominal", async () => {
  for (const musicDuration of [null, 1_000, 3_000, 5_000]) {
    const input = await baseFixture(musicDuration !== null, musicDuration ?? 1_000);
    const calls = { value: 0 };
    const useCase = new MixNarrationAndMusic(mixerFor(input, calls), new Store());
    const [first, second] = await Promise.all([useCase.execute(input), useCase.execute(input)]);
    const third = await useCase.execute(input);
    assert.equal(first.mixIdentity.mode, musicDuration === null ? "NARRATION_ONLY" : "NARRATION_WITH_MUSIC");
    assert.equal(first.mixIdentity.identity, second.mixIdentity.identity);
    assert.equal(third.outcome, "REUSED");
    assert.equal(calls.value, 1);
  }
});

test("falsified masters, non-READY generation, corrupt narration bytes, foreign music, and expired rights stop before mixer", async () => {
  const base = await baseFixture(true);
  const variants: MixAudioInput[] = [
    { ...base, videoMaster: { manifest: { ...base.videoMaster.manifest, outputSha256: "0".repeat(64) } } },
    { ...base, narration: { ...base.narration, generation: { ...base.narration.generation, status: "INVALID" } } },
    { ...base, narration: { ...base.narration, bytes: Uint8Array.from(base.narration.bytes, (value, index) => index === 50 ? value ^ 1 : value) } },
    { ...base, music: { ...base.music!, authorizedAt: "2026-10-01T00:00:00.000Z" } },
    { ...base, music: { ...base.music!, assetVersion: { ...base.music!.assetVersion, asset: { ...base.music!.assetVersion.asset, workspaceId: "foreign" } } } },
  ];
  for (const variant of variants) {
    let calls = 0;
    await assert.rejects(() => new MixNarrationAndMusic({ async mix() { calls += 1; return output(base); } }, new Store()).execute(variant), (error: unknown) => error instanceof AudioMixError && error.classification === "PERMANENT");
    assert.equal(calls, 0);
  }
});

test("all measured quality gates reject high/low loudness, peak, LRA, clipping, silence, duration, and frames", async () => {
  const input = await baseFixture(false);
  const cases: Partial<AudioQualityMeasurements>[] = [
    { integratedLoudnessLufs: -20 },
    { integratedLoudnessLufs: -26 },
    { truePeakDbtp: 0 },
    { loudnessRangeLu: 20 },
    { fullScaleSampleCount: 1, clippedSampleCount: 1 },
    { entirelySilent: true, integratedLoudnessLufs: null, truePeakDbtp: null, loudnessRangeLu: null },
    { leadingSilenceMs: 1_001, totalSilenceMs: 1_001, silenceRatio: 1_001 / 3_000 },
    { trailingSilenceMs: 1_001, totalSilenceMs: 1_001, silenceRatio: 1_001 / 3_000 },
    { internalSilences: [{ startMs: 500, endMs: 2_001, durationMs: 1_501 }], totalSilenceMs: 1_501, silenceRatio: 1_501 / 3_000 },
    { durationMs: 2_999, sampleFrames: 71_976 },
    { sampleFrames: 72_001 },
  ];
  for (const changes of cases) await assert.rejects(() => new MixNarrationAndMusic(mixerFor(input, { value: 0 }, changes), new Store()).execute(input), (error: unknown) => error instanceof AudioMixError && error.code === "AUDIO_MIX_OUTPUT_INVALID");
});

test("warning-level trailing silence is accepted as WARNING instead of hard failure", async () => {
  const input = await baseFixture(false);
  const result = await new MixNarrationAndMusic(
    mixerFor(input, { value: 0 }, {
      trailingSilenceMs: 677,
      totalSilenceMs: 677,
      silenceRatio: 677 / 3_000,
    }),
    new Store(),
  ).execute(input);
  assert.equal(result.manifest.media.quality.decision, "WARNING");
});

test("uncertain acknowledgement and media-only or manifest-only pairs reconcile, then hit without mixer", async () => {
  const input = await baseFixture(false);
  const uncertain = new Store();
  uncertain.throwAfterWrite = true;
  const uncertainCalls = { value: 0 };
  const reconciled = await new MixNarrationAndMusic(mixerFor(input, uncertainCalls), uncertain).execute(input);
  assert.equal(reconciled.outcome, "REUSED");
  assert.equal(uncertainCalls.value, 1);
  const source = new Store();
  const sourceResult = await new MixNarrationAndMusic(mixerFor(input, { value: 0 }), source).execute(input);
  for (const keep of ["media", "manifest"] as const) {
    const partial = new Store();
    const key = keep === "media" ? sourceResult.mediaObjectKey : sourceResult.manifestObjectKey;
    partial.values.set(key, source.values.get(key)!);
    const calls = { value: 0 };
    const useCase = new MixNarrationAndMusic(mixerFor(input, calls), partial);
    await useCase.execute(input);
    await useCase.execute(input);
    assert.equal(calls.value, 1);
    assert.equal(partial.values.size, 2);
  }
});

test("overlapping AudioMix retries with one lost acknowledgement never claim two CREATED outcomes", async () => {
  const input = await baseFixture(false); const store = new Store(); store.uncertainAcksRemaining = 1;
  let arrivals = 0; let release!: () => void; const barrier = new Promise<void>((resolvePromise) => { release = resolvePromise; });
  const calls = { value: 0 }; const delegate = mixerFor(input, calls);
  const overlapping = { async mix(value: Parameters<typeof delegate.mix>[0]) { arrivals += 1; if (arrivals === 2) release(); await barrier; return await delegate.mix(value); } };
  const results = await Promise.all([new MixNarrationAndMusic(overlapping, store).execute(input), new MixNarrationAndMusic(overlapping, store).execute(input)]);
  const outcomes = results.map((value) => value.outcome).sort();
  assert(outcomes.filter((value) => value === "CREATED").length <= 1); assert.equal(store.values.size, 2); assert.equal(store.overwrites, 0); assert.equal(store.committedWrites, 2); assert.equal(results[0]!.mixIdentity.identity, results[1]!.mixIdentity.identity);
});

test("strict rehydration rejects self-rehashed foreign identity, policy, runtime, bytes, quality, silence, and ducking", async () => {
  const input = await baseFixture(true);
  const result = await new MixNarrationAndMusic(mixerFor(input, { value: 0 }), new Store()).execute(input);
  const original = structuredClone(result.manifest) as AudioMixManifestV1;
  const variants: AudioMixManifestV1[] = [];
  const mutate = (change: (draft: Record<string, unknown>) => void) => {
    const draft = structuredClone(original) as unknown as Record<string, unknown>;
    change(draft);
    delete draft.contentHash;
    variants.push({ ...draft, contentHash: jsonHash(draft as Json) } as unknown as AudioMixManifestV1);
  };
  mutate((draft) => { draft.unknown = true; });
  mutate((draft) => { draft.outputSha256 = "0".repeat(64); });
  mutate((draft) => { draft.mixPolicyContentHash = "0".repeat(64); });
  mutate((draft) => { draft.runtimeReportHash = "0".repeat(64); });
  mutate((draft) => { (draft.identityContent as Record<string, unknown>).workspaceId = "foreign"; });
  mutate((draft) => { (draft.media as Record<string, unknown>).durationMs = 2_999; });
  for (const field of ["integratedLoudnessLufs", "truePeakDbtp", "loudnessRangeLu", "clippedSampleCount", "trailingSilenceMs"] as const) mutate((draft) => { (((draft.media as Record<string, unknown>).quality as Record<string, unknown>).outputMeasurements as Record<string, unknown>)[field] = field === "clippedSampleCount" ? 1 : 99; });
  mutate((draft) => { ((((draft.media as Record<string, unknown>).ducking as Record<string, unknown>).duringNarration) as Record<string, unknown>).baselineMusicRmsDbfs = -30; });
  for (const field of ["preNarrationDeltaDb", "attenuationDb", "returnDeltaDb"] as const) mutate((draft) => { (((draft.media as Record<string, unknown>).ducking as Record<string, unknown>)[field]) = 99; });
  for (const variant of variants) assert.throws(() => rehydrateAudioMixManifestV1(variant, { identity: result.mixIdentity, bytes: result.bytes }), (error: unknown) => error instanceof AudioMixError && error.code === "AUDIO_MIX_OBJECT_DIVERGENT" && error.classification === "PERMANENT");
});

test("two use-case instances share immutable storage without overwrite", async () => {
  const input = await baseFixture(false);
  const store = new Store();
  const calls = { value: 0 };
  const results = await Promise.all([
    new MixNarrationAndMusic(mixerFor(input, calls), store).execute(input),
    new MixNarrationAndMusic(mixerFor(input, calls), store).execute(input),
  ]);
  assert.equal(results[0]!.manifest.contentHash, results[1]!.manifest.contentHash);
  assert.equal(store.values.size, 2);
  assert.ok(calls.value >= 1 && calls.value <= 2);
});

test("ducking rejects pre-roll attenuation, no or insufficient attenuation, slow attack/release, and absent level return", async () => {
  const input = await baseFixture(true);
  const p = officialAudioMixPolicyV1.ducking;
  const cases = [
    { before: -23, during: -30, attack: 40, release: 300, after: -20 },
    { before: -20, during: -20, attack: 40, release: 300, after: -20 },
    { before: -20, during: -25, attack: 40, release: 300, after: -20 },
    { before: -20, during: -30, attack: p.maximumObservedAttackMs + 20, release: 300, after: -20 },
    { before: -20, during: -30, attack: 40, release: p.maximumObservedReleaseMs + 20, after: -20 },
    { before: -20, during: -30, attack: 40, release: 300, after: -23 },
  ];
  for (const candidate of cases) {
    const base = output(input);
    const ducking = prepareAudioDuckingReportV1({
      mode: "MEASURED",
      beforeNarration: { startMs: 300, endMs: 400, baselineMusicRmsDbfs: -20, duckedMusicRmsDbfs: candidate.before, narrationRmsDbfs: -80 },
      narrationRise: { startMs: 400, endMs: 500 },
      duringNarration: { startMs: 600, endMs: 700, baselineMusicRmsDbfs: -20, duckedMusicRmsDbfs: candidate.during, narrationRmsDbfs: -10 },
      narrationEndMs: 2_000,
      afterNarration: { startMs: 2_600, endMs: 2_700, baselineMusicRmsDbfs: -20, duckedMusicRmsDbfs: candidate.after, narrationRmsDbfs: -80 },
      observedAttackMs: candidate.attack,
      observedReleaseMs: candidate.release,
    }, 3_000);
    assert.equal(ducking.verdict, "FAIL");
    await assert.rejects(() => new MixNarrationAndMusic({ async mix() { return { ...base, ducking }; } }, new Store()).execute(input), (error: unknown) => error instanceof AudioMixError && error.code === "AUDIO_MIX_OUTPUT_INVALID");
  }
});

test("complete Audio Master, music, and rights rejection matrix stops before mixer", async () => {
  const base = await baseFixture(true);
  const corruptWav = (length: number) => base.narration.bytes.slice(0, length);
  const variants: MixAudioInput[] = [
    { ...base, narration: null as never },
    { ...base, narration: { ...base.narration, generation: { ...base.narration.generation, workspaceId: "foreign" } } },
    { ...base, narration: { ...base.narration, assessment: null as never } },
    { ...base, narration: { ...base.narration, assessment: { ...base.narration.assessment, workspaceId: "foreign" } } },
    { ...base, narration: { ...base.narration, assessment: { ...base.narration.assessment, assessmentHash: "0".repeat(64) } } },
    { ...base, narration: { ...base.narration, assessment: { ...base.narration.assessment, decision: "FAIL" as never } } },
    { ...base, narration: { ...base.narration, assessment: { ...base.narration.assessment, policyHash: "0".repeat(64) } } },
    { ...base, narration: { ...base.narration, bytes: corruptWav(base.narration.bytes.byteLength - 48_000) } },
    { ...base, narration: { ...base.narration, bytes: Uint8Array.from([...base.narration.bytes, ...new Uint8Array(48_000)]) } },
    { ...base, music: { ...base.music!, assetVersion: { ...base.music!.assetVersion, assetVersionId: "foreign-version" } } },
    { ...base, music: { ...base.music!, assetVersion: { ...base.music!.assetVersion, asset: { ...base.music!.assetVersion.asset, metadata: { ...base.music!.assetVersion.asset.metadata, mimeType: "audio/mpeg" as never } } } } },
    { ...base, music: { ...base.music!, rightsDecision: null as never } },
    { ...base, music: { ...base.music!, rightsDecision: { ...base.music!.rightsDecision, decision: "REVIEW" } } },
    { ...base, music: { ...base.music!, rightsDecision: { ...base.music!.rightsDecision, decision: "BLOCK" } } },
    { ...base, music: { ...base.music!, rightsDecision: { ...base.music!.rightsDecision, workspaceId: "foreign" } } },
  ];
  for (const variant of variants) {
    let calls = 0;
    await assert.rejects(() => new MixNarrationAndMusic({ async mix() { calls += 1; return output(base); } }, new Store()).execute(variant), (error: unknown) => error instanceof AudioMixError && error.classification === "PERMANENT");
    assert.equal(calls, 0);
  }
});

test("pre-promotion failure, partial promotion retry, and divergent objects never overwrite", async () => {
  const input = await baseFixture(false);
  const empty = new Store();
  await assert.rejects(() => new MixNarrationAndMusic({ async mix() { throw new Error("pre-promotion crash"); } }, empty).execute(input), (error: unknown) => error instanceof AudioMixError && error.code === "AUDIO_MIX_PROCESS_FAILED");
  assert.equal(empty.values.size, 0);

  const partial = new Store();
  partial.failManifestOnce = true;
  const partialCalls = { value: 0 };
  const useCase = new MixNarrationAndMusic(mixerFor(input, partialCalls), partial);
  await assert.rejects(() => useCase.execute(input), (error: unknown) => error instanceof AudioMixError && error.code === "AUDIO_MIX_RECONCILIATION_REQUIRED");
  assert.equal(partial.values.size, 1);
  await useCase.execute(input);
  const hit = await useCase.execute(input);
  assert.equal(hit.outcome, "REUSED");
  assert.equal(partialCalls.value, 2);
  assert.equal(partial.values.size, 2);

  const divergent = new Store();
  const first = await new MixNarrationAndMusic(mixerFor(input, { value: 0 }), divergent).execute(input);
  const existing = divergent.values.get(first.mediaObjectKey)!;
  divergent.values.set(first.mediaObjectKey, { object: { ...existing.object, sha256: "0".repeat(64) }, bytes: existing.bytes });
  let divergentCalls = 0;
  await assert.rejects(() => new MixNarrationAndMusic({ async mix() { divergentCalls += 1; return output(input); } }, divergent).execute(input), (error: unknown) => error instanceof AudioMixError && error.code === "AUDIO_MIX_OBJECT_DIVERGENT");
  assert.equal(divergentCalls, 0);
  assert.deepEqual(divergent.values.get(first.mediaObjectKey)!.bytes, existing.bytes);
});

test("identical producers converge while divergent producers cannot overwrite the winning pair", async () => {
  const input = await baseFixture(false);
  const store = new Store();
  const first = new MixNarrationAndMusic({ async mix() { await new Promise((resolve) => setTimeout(resolve, 10)); return output(input); } }, store);
  const second = new MixNarrationAndMusic({ async mix() { return { ...output(input), bytes: new Uint8Array(output(input).bytes).fill(7, 44) }; } }, store);
  const settled = await Promise.allSettled([first.execute(input), second.execute(input)]);
  assert.equal(settled.filter((result) => result.status === "fulfilled").length, 1);
  const rejection = settled.find((result) => result.status === "rejected") as PromiseRejectedResult;
  assert(rejection.reason instanceof AudioMixError);
  assert.equal(rejection.reason.code, "AUDIO_MIX_OBJECT_DIVERGENT");
  assert.equal(store.values.size, 2);
});

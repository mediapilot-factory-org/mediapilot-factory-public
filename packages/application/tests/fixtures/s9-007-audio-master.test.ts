import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  computeNarrativeTimingContentHashV1,
} from "@mediapilot/domain";

import {
  computeNarrativeTimingManifestSha256,
  inspectPcmS16leWav,
  normalizeObjectStorageKey,
} from "../../src/index.js";
import {
  generateS9007AudioMasterFixture,
  rehydrateS9007NarrativeTiming,
  s9007AudioDurationMs,
} from "./s9-007-audio-master.js";

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function authorityProjection(
  fixture: Awaited<
    ReturnType<typeof generateS9007AudioMasterFixture>
  >,
) {
  return {
    scriptVersion: fixture.scriptVersion,
    approvedScript: fixture.approvedScript,
    result: fixture.result,
    retryResult: fixture.retryResult,
    generation: fixture.generation,
    artifact: fixture.artifact,
    narrativeTiming: fixture.narrativeTiming,
    qualityAssessment: fixture.qualityAssessment,
    audioMasterManifest: fixture.audioMasterManifest,
    audioMasterManifestSha256:
      fixture.audioMasterManifestSha256,
    storageProof: fixture.storageProof,
  };
}

function collectStrings(value: unknown): readonly string[] {
  const strings: string[] = [];
  const visit = (child: unknown): void => {
    if (typeof child === "string") {
      strings.push(child);
      return;
    }
    if (
      child === null ||
      typeof child !== "object" ||
      child instanceof Uint8Array ||
      child instanceof Date
    ) {
      return;
    }
    if (Array.isArray(child)) {
      child.forEach(visit);
      return;
    }
    Object.values(child).forEach(visit);
  };
  visit(value);
  return strings;
}

test(
  "S9-007 Audio Master helper is byte-for-byte deterministic",
  async () => {
    const first = await generateS9007AudioMasterFixture();
    const second = await generateS9007AudioMasterFixture();

    assert.deepEqual(first.audioBytes, second.audioBytes);
    assert.deepEqual(
      authorityProjection(first),
      authorityProjection(second),
    );
    assert.equal(first.audioBytes.byteLength, 144_044);
    assert.equal(first.artifact.sha256, sha256(first.audioBytes));
    assert.equal(
      first.audioMasterManifestSha256,
      first.generation.manifestSha256,
    );
  },
);

test(
  "S9-007 normative script change derives new identities and hashes",
  async () => {
    const baseline = await generateS9007AudioMasterFixture();
    const changed = await generateS9007AudioMasterFixture({
      factNarration: "Autorités liées modifiées.",
    });

    assert.notEqual(
      baseline.scriptVersion.outputHash,
      changed.scriptVersion.outputHash,
    );
    assert.notEqual(
      baseline.result.generationKey,
      changed.result.generationKey,
    );
    assert.notEqual(
      baseline.generation.id,
      changed.generation.id,
    );
    assert.notEqual(
      baseline.artifact.id,
      changed.artifact.id,
    );
    assert.notEqual(
      baseline.audioMasterManifestSha256,
      changed.audioMasterManifestSha256,
    );
    assert.equal(
      baseline.artifact.sha256,
      changed.artifact.sha256,
      "the deterministic provider bytes remain an input fixture",
    );
  },
);

test(
  "S9-007 real use case preserves a valid partial-millisecond PCM duration",
  async () => {
    const fixture = await generateS9007AudioMasterFixture({
      audioSampleFrames: 72_001,
    });
    const wav = inspectPcmS16leWav({
      bytes: fixture.audioBytes,
      expectedSampleRateHertz: 24_000,
      expectedChannels: 1,
    });

    assert.equal(wav.sampleFrames, 72_001);
    assert.equal(wav.durationMs, 3_001);
    assert.equal(fixture.audioMasterManifest.sampleFrames, wav.sampleFrames);
    assert.equal(fixture.audioMasterManifest.durationMs, wav.durationMs);
    assert.equal(fixture.artifact.durationMs, wav.durationMs);
    assert.equal(fixture.narrativeTiming.audioDurationMs, wav.durationMs);
    assert.equal(fixture.generation.status, "READY");
  },
);

test(
  "S9-007 runs the real use case to READY and proves CREATED then REUSED",
  async () => {
    const fixture = await generateS9007AudioMasterFixture();

    assert.equal(fixture.result.disposition, "CREATED");
    assert.equal(fixture.retryResult.disposition, "REUSED");
    assert.equal(fixture.generation.status, "READY");
    assert.equal(fixture.narrativeTiming.status, "READY");
    assert.equal(fixture.qualityAssessment.status, "READY");
    assert.equal(fixture.generation.artifactId, fixture.artifact.id);
    assert.equal(
      fixture.audioMasterManifest.audioQualityAssessmentId,
      fixture.qualityAssessment.assessmentId,
    );
    assert.equal(
      fixture.audioMasterManifest.audioQualityAssessmentHash,
      fixture.qualityAssessment.assessmentHash,
    );
    assert.equal(
      fixture.audioMasterManifest.audioQualityManifestSha256,
      fixture.qualityAssessment.manifestSha256,
    );
    assert.equal(fixture.provider.calls, 1);
    assert.equal(fixture.repository.acquireCalls, 2);
    assert.equal(fixture.repository.prepareCalls, 1);
    assert.equal(fixture.repository.finalizeCalls, 1);
    assert.deepEqual(
      fixture.storageProof,
      {
        putCalls: 1,
        headCalls: 2,
        objectKeys: [fixture.artifact.objectKey],
        objectKey: fixture.artifact.objectKey,
        object: fixture.storageProof.object,
        bytesSha256: fixture.artifact.sha256,
      },
    );
    assert.equal(fixture.storage.values.size, 1);
    assert.equal(
      normalizeObjectStorageKey(fixture.artifact.objectKey),
      fixture.artifact.objectKey,
    );
  },
);

test(
  "S9-007 NarrativeTiming is provider-derived, exact and rehydratable",
  async () => {
    const fixture = await generateS9007AudioMasterFixture();
    const timing = rehydrateS9007NarrativeTiming(fixture);

    assert.equal(timing.status, "READY");
    assert.equal(timing.provenance, "PROVIDER_MARKS");
    assert.equal(timing.audioDurationMs, s9007AudioDurationMs);
    assert.equal(timing.unitCount, 3);
    assert.deepEqual(
      timing.units.map((unit) => ({
        startMs: unit.startMs,
        endMs: unit.endMs,
        durationMs: unit.durationMs,
        providerTimeMs: unit.providerTimeMs,
      })),
      [
        {
          startMs: 0,
          endMs: 1_000,
          durationMs: 1_000,
          providerTimeMs: 0,
        },
        {
          startMs: 1_000,
          endMs: 2_000,
          durationMs: 1_000,
          providerTimeMs: 1_000,
        },
        {
          startMs: 2_000,
          endMs: 3_000,
          durationMs: 1_000,
          providerTimeMs: 2_000,
        },
      ],
    );
    assert.equal(
      computeNarrativeTimingContentHashV1(timing),
      timing.timingHash,
    );
    assert.equal(
      computeNarrativeTimingManifestSha256(
        fixture.narrativeTiming.manifest,
      ),
      fixture.narrativeTiming.manifestSha256,
    );
  },
);

test(
  "S9-007 helper evidence contains no credential, host path or historical identity",
  async () => {
    const fixture = await generateS9007AudioMasterFixture();
    const values = collectStrings(authorityProjection(fixture));

    for (const value of values) {
      assert.doesNotMatch(
        value,
        /(?:authorization|bearer|api[-_]?key|secret|token|signature|x-amz)/iu,
      );
      assert.doesNotMatch(value, /^[A-Za-z]:[\\/]/u);
      assert.doesNotMatch(value, /^\\\\/u);
      assert.doesNotMatch(value, /^\//u);
      assert.doesNotMatch(
        value,
        /(?:^|[/\\])(?:scratch|temp)(?:[/\\]|$)/iu,
      );
      assert.doesNotMatch(value, /(?:mix-|s9-005-)/iu);
    }

    assert.equal(
      fixture.artifact.objectKey,
      `workspaces/s9-007-workspace/productions/s9-007-run/audio-masters/${fixture.artifact.id}.wav`,
    );
  },
);

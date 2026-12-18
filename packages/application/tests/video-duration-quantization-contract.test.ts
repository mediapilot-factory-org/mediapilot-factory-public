import assert from "node:assert/strict";
import test from "node:test";

import {
  createVideoMasterIdentityV1,
  renderSubtitleTrackAssV1,
} from "@mediapilot/domain";

import {
  BurnSubtitles,
  MixNarrationAndMusic,
  prepareVideoMasterManifestV1,
  type BurnSubtitlesInput,
  type MixAudioInput,
  type ObjectStorageObject,
  type ObjectStoragePutIfAbsentRequest,
  type SubtitleBurnFontProofV1,
  type SubtitleBurnMediaProbeV1,
  type SubtitleBurnStorage,
  type SubtitleBurner,
  type VideoMasterMediaProbeV1,
} from "../src/index.js";

import {
  baseFixture,
  mixerFor,
  Store as AudioMixStore,
} from "./audio-mixing-test-fixtures.js";

import {
  createCanonicalSubtitleBurnInput,
  fixtureMp4,
} from "./subtitle-burning-fixture.js";

type VideoMasterInput =
  | MixAudioInput["videoMaster"]
  | BurnSubtitlesInput["videoMaster"];

function withOneCfrFrameOfTail<T extends VideoMasterInput>(
  source: T,
): T {
  const current = source.manifest.identityContent;

  assert.ok(current.segments.length > 0);

  const lastIndex = current.segments.length - 1;

  const segments = current.segments.map(
    (segment, index) =>
      index === lastIndex
        ? Object.freeze({
            ...segment,
            frameCount: segment.frameCount + 1,
          })
        : segment,
  );

  const identity = createVideoMasterIdentityV1({
    workspaceId: current.workspaceId,
    channelProfileId: current.channelProfileId,
    renderPlanId: current.renderPlanId,
    freezeIdentity: current.freezeIdentity,
    freezeContentHash: current.freezeContentHash,
    validationReportContentHash:
      current.validationReportContentHash,
    renderProfileContentHash:
      current.renderProfileContentHash,
    concatPolicyContentHash:
      current.concatPolicyContentHash,
    runtimeReportHash:
      current.runtimeReportHash,
    segments,
  });

  const originalMedia = source.manifest.media;

  const frameCount =
    originalMedia.frameCount + 1;

  const durationMs =
    Math.round(frameCount * 1_000 / 30);

  const timeline = originalMedia.timeline;

  const media: VideoMasterMediaProbeV1 =
    Object.freeze({
      ...originalMedia,
      frameCount,
      durationMs,
      timeline: Object.freeze({
        ...timeline,
        packetCount: Math.max(
          timeline.packetCount + 1,
          frameCount,
        ),
        lastDtsTicks:
          (frameCount - 3) * 3_000,
        frameCount,
        lastFrame: Object.freeze({
          index: frameCount - 1,
          timestampTicks:
            (frameCount - 1) * 3_000,
          durationTicks: 3_000 as const,
        }),
      }),
    });

  const manifest =
    prepareVideoMasterManifestV1(
      identity,
      {
        file: {
          sizeBytes: source.manifest.outputBytes,
          sha256: source.manifest.outputSha256,
        },
        media,
      },
    );

  return Object.freeze(
    "file" in source
      ? { manifest, file: source.file }
      : { manifest },
  ) as T;
}

class SubtitleStore
implements SubtitleBurnStorage {
  private readonly objects =
    new Map<
      string,
      Readonly<{
        object: ObjectStorageObject;
        bytes: Uint8Array;
      }>
    >();

  public async putIfAbsent(
    request: ObjectStoragePutIfAbsentRequest,
  ) {
    const existing =
      this.objects.get(request.objectKey);

    if (existing !== undefined) {
      return {
        outcome: "ALREADY_EXISTS" as const,
        object: existing.object,
      };
    }

    const object =
      Object.freeze({
        objectKey: request.objectKey,
        mimeType: request.mimeType,
        sizeBytes: request.bytes.byteLength,
        sha256: request.sha256,
        metadata: request.metadata,
      });

    this.objects.set(
      request.objectKey,
      Object.freeze({
        object,
        bytes: Uint8Array.from(
          request.bytes,
        ),
      }),
    );

    return {
      outcome: "CREATED" as const,
      object,
    };
  }

  public async head(key: string) {
    const stored =
      this.objects.get(key);

    return stored === undefined
      ? { exists: false as const }
      : {
          exists: true as const,
          object: stored.object,
        };
  }

  public async get(key: string) {
    const stored =
      this.objects.get(key);

    if (stored === undefined) {
      throw new Error("missing");
    }

    return {
      object: stored.object,
      bytes: Uint8Array.from(
        stored.bytes,
      ),
    };
  }
}

const subtitleFont:
  SubtitleBurnFontProofV1 =
  Object.freeze({
    family: "DejaVu Sans",
    style: "Book",
    filePath:
      "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    fileSha256:
      "ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280",
    fallbackUsed: false,
  });

function subtitleBurner(
  durationMs: number,
  calls: { value: number },
): SubtitleBurner {
  return {
    async burn(input) {
      calls.value += 1;

      const media:
        SubtitleBurnMediaProbeV1 =
        Object.freeze({
          codecName: "h264",
          profile: "High",
          pixelFormat: "yuv420p",
          width: 1920,
          height: 1080,
          frameRate: "30/1",
          timeBase: "1/90000",
          durationMs,
          audioStreamCount: 0,
        });

      return {
        bytes: fixtureMp4(9),
        ass:
          renderSubtitleTrackAssV1(
            input.track,
          ),
        media,
        font: subtitleFont,
      };
    },
  };
}

test(
  "AudioMix accepts a valid CFR30 VideoMaster within one frame while preserving the exact AudioMaster target",
  async () => {
    const base =
      await baseFixture(false);

    const videoMaster =
      withOneCfrFrameOfTail(
        base.videoMaster,
      );

    const input: MixAudioInput =
      Object.freeze({
        ...base,
        videoMaster,
      });

    const audioDurationMs =
      input.freeze
        .frozenRenderPlan
        .audioMaster
        .durationMs;

    const videoDurationMs =
      input.videoMaster
        .manifest
        .media
        .durationMs;

    assert.equal(
      audioDurationMs,
      3_000,
    );

    assert.equal(
      videoDurationMs,
      3_033,
    );

    assert.ok(
      videoDurationMs -
        audioDurationMs <=
        1_000 / 30,
    );

    const calls = {
      value: 0,
    };

    const result =
      await new MixNarrationAndMusic(
        mixerFor(input, calls),
        new AudioMixStore(),
      ).execute(input);

    assert.equal(
      calls.value,
      1,
    );

    assert.equal(
      result.mixIdentity
        .videoMaster
        .durationMs,
      videoDurationMs,
    );

    assert.equal(
      result.mixIdentity
        .targetDurationMs,
      audioDurationMs,
    );

    assert.equal(
      result.manifest.media.durationMs,
      audioDurationMs,
    );
  },
);

test(
  "SubtitleBurn accepts a valid CFR30 VideoMaster within one frame and preserves the VideoMaster duration",
  async () => {
    const base =
      createCanonicalSubtitleBurnInput();

    const videoMaster =
      withOneCfrFrameOfTail(
        base.videoMaster,
      );

    const input: BurnSubtitlesInput =
      Object.freeze({
        ...base,
        videoMaster,
      });

    const timingDurationMs =
      input.narrativeTiming
        .audioDurationMs;

    const videoDurationMs =
      input.videoMaster
        .manifest
        .media
        .durationMs;

    assert.equal(
      timingDurationMs,
      3_000,
    );

    assert.equal(
      videoDurationMs,
      3_033,
    );

    assert.ok(
      videoDurationMs -
        timingDurationMs <=
        1_000 / 30,
    );

    const calls = {
      value: 0,
    };

    const result =
      await new BurnSubtitles(
        subtitleBurner(
          videoDurationMs,
          calls,
        ),
        new SubtitleStore(),
      ).execute(input);

    assert.equal(
      calls.value,
      1,
    );

    assert.equal(
      result.identity
        .videoMasterDurationMs,
      videoDurationMs,
    );

    assert.equal(
      result.manifest
        .media
        .durationMs,
      videoDurationMs,
    );
  },
);

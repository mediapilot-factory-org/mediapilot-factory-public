import assert from "node:assert/strict";
import test from "node:test";

import {
  assetTypes,
  createAsset,
  DomainError,
  MAX_ASSET_DIMENSION_PIXELS,
  MAX_ASSET_TITLE_LENGTH,
  type AssetType,
  type CreateAssetInput,
} from "../src/index.js";

function assetInput(assetType: AssetType): CreateAssetInput {
  const isVisual = assetType !== "MUSIC";

  return {
    id: "60000000-0000-4000-8000-000000000001",
    workspaceId: "60000000-0000-4000-8000-000000000002",
    assetType,
    title: `${assetType.toLowerCase()}-mvp`,
    metadata: {
      objectKey: `workspaces/60000000/assets/60000000/${assetType.toLowerCase()}`,
      mimeType: assetType === "VIDEO_CLIP" ? "VIDEO/MP4" : isVisual ? "IMAGE/PNG" : "AUDIO/MPEG",
      sizeBytes: 48_044,
      sha256: "a".repeat(64),
      dimensions: isVisual ? { width: 1_920, height: 1_080 } : null,
      durationMs: isVisual && assetType !== "VIDEO_CLIP" ? null : 120_000,
    },
    provenance: {
      source: { status: "KNOWN", value: "MediaPilot stock library" },
      sourceUrl: {
        status: "KNOWN",
        value: "https://ASSETS.example.test:443/library",
      },
      sourceIdentifier: { status: "KNOWN", value: `asset-${assetType.toLowerCase()}-001` },
      occurredAt: { status: "KNOWN", value: new Date("2026-08-01T10:00:00.000Z") },
      author: { status: "KNOWN", value: "MediaPilot Factory" },
    },
    createdAt: new Date("2026-08-02T10:00:00.000Z"),
  };
}

test("creates every supported Asset category with required metadata", () => {
  assert.deepEqual(assetTypes, [
    "IMAGE",
    "LOGO",
    "SCREENSHOT",
    "MUSIC",
    "VIDEO_CLIP",
  ]);

  for (const assetType of assetTypes) {
    const asset = createAsset(assetInput(assetType));

    assert.equal(asset.assetType, assetType);
    assert.equal(
      asset.metadata.mimeType,
      assetType === "VIDEO_CLIP" ? "video/mp4" : assetType === "MUSIC" ? "audio/mpeg" : "image/png",
    );
    assert.ok(Object.isFrozen(asset));
    assert.ok(Object.isFrozen(asset.metadata));
    assert.ok(Object.isFrozen(asset.provenance));
  }
});

test("requires exact MP4, dimensions and duration for a catalogued VIDEO_CLIP", () => {
  const clip = assetInput("VIDEO_CLIP");
  for (const metadata of [
    { ...clip.metadata, mimeType: "image/jpeg" },
    { ...clip.metadata, dimensions: null },
    { ...clip.metadata, durationMs: null },
  ]) assert.throws(() => createAsset({ ...clip, metadata }), (error: unknown) =>
    error instanceof DomainError && error.code === "ASSET_INVALID");
  assert.equal(createAsset(clip).metadata.durationMs, 120_000);
});

test("accepts explicitly unknown and non-applicable provenance fields", () => {
  const asset = createAsset({
    ...assetInput("IMAGE"),
    provenance: {
      source: { status: "UNVERIFIED", value: "Contributor declaration" },
      sourceUrl: { status: "NOT_APPLICABLE", value: null },
      sourceIdentifier: { status: "UNKNOWN", value: null },
      occurredAt: { status: "UNKNOWN", value: null },
      author: { status: "UNKNOWN", value: null },
    },
  });

  assert.deepEqual(asset.provenance, {
    source: { status: "UNVERIFIED", value: "Contributor declaration" },
    sourceUrl: { status: "NOT_APPLICABLE", value: null },
    sourceIdentifier: { status: "UNKNOWN", value: null },
    occurredAt: { status: "UNKNOWN", value: null },
    author: { status: "UNKNOWN", value: null },
  });
});

test("rejects an unknown Asset category", () => {
  assert.throws(
    () =>
      createAsset({
        ...assetInput("IMAGE"),
        assetType: "VIDEO" as unknown as AssetType,
      }),
    (error: unknown) =>
      error instanceof DomainError && error.code === "ASSET_INVALID",
  );
});

test("rejects missing, empty, and out-of-bounds mandatory metadata", () => {
  const candidates: CreateAssetInput[] = [
    {
      ...assetInput("IMAGE"),
      metadata: {
        ...assetInput("IMAGE").metadata,
        objectKey: "",
      },
    },
    {
      ...assetInput("IMAGE"),
      metadata: {
        ...assetInput("IMAGE").metadata,
        dimensions: null,
      },
    },
    {
      ...assetInput("MUSIC"),
      metadata: {
        ...assetInput("MUSIC").metadata,
        durationMs: null,
      },
    },
    {
      ...assetInput("IMAGE"),
      provenance: undefined as unknown as CreateAssetInput["provenance"],
    },
    {
      ...assetInput("IMAGE"),
      provenance: {
        ...assetInput("IMAGE").provenance,
        source: { status: "KNOWN", value: "" },
      },
    },
    {
      ...assetInput("IMAGE"),
      provenance: {
        ...assetInput("IMAGE").provenance,
        author: { status: "UNKNOWN", value: "invented" },
      },
    },
    {
      ...assetInput("IMAGE"),
      provenance: {
        ...assetInput("IMAGE").provenance,
        occurredAt: { status: "KNOWN", value: new Date("invalid") },
      },
    },
    {
      ...assetInput("IMAGE"),
      title: "a".repeat(MAX_ASSET_TITLE_LENGTH + 1),
    },
    {
      ...assetInput("IMAGE"),
      metadata: {
        ...assetInput("IMAGE").metadata,
        dimensions: {
          width: MAX_ASSET_DIMENSION_PIXELS + 1,
          height: 1,
        },
      },
    },
  ];

  for (const candidate of candidates) {
    assert.throws(
      () => createAsset(candidate),
      (error: unknown) =>
        error instanceof DomainError && error.code === "ASSET_INVALID",
    );
  }
});

test("normalizes metadata deterministically and protects mutable inputs", () => {
  const input = assetInput("IMAGE");
  const asset = createAsset(input);
  const mutableInput = input as {
    metadata: {
      dimensions: { width: number; height: number } | null;
    };
    provenance: {
      occurredAt: { value: Date | null };
    };
    createdAt: Date;
  };

  mutableInput.metadata.dimensions = { width: 1, height: 1 };
  mutableInput.provenance.occurredAt.value?.setUTCFullYear(2000);
  mutableInput.createdAt.setUTCFullYear(2000);

  assert.deepEqual(asset.metadata.dimensions, {
    width: 1_920,
    height: 1_080,
  });
  assert.equal(asset.metadata.mimeType, "image/png");
  assert.equal(asset.createdAt.toISOString(), "2026-08-02T10:00:00.000Z");
  assert.equal(
    asset.provenance.sourceUrl.value,
    "https://assets.example.test/library",
  );
  assert.equal(
    asset.provenance.occurredAt.value?.toISOString(),
    "2026-08-01T10:00:00.000Z",
  );
});

test("rejects sensitive URLs, unknown fields, and non-technical metadata values", () => {
  const withUrl: CreateAssetInput = {
    ...assetInput("IMAGE"),
    metadata: {
      ...assetInput("IMAGE").metadata,
      objectKey: "https://storage.example/asset?token=secret",
    },
  };
  const withUnknownField = assetInput("IMAGE");
  const withBinaryValue: CreateAssetInput = {
    ...assetInput("IMAGE"),
    metadata: {
      ...assetInput("IMAGE").metadata,
      dimensions: new Uint8Array([1, 2]) as unknown as {
        readonly width: number;
        readonly height: number;
      },
    },
  };
  const withSignedSourceUrl: CreateAssetInput = {
    ...assetInput("IMAGE"),
    provenance: {
      ...assetInput("IMAGE").provenance,
      sourceUrl: {
        status: "KNOWN",
        value: "https://assets.example.test/library?token=secret",
      },
    },
  };
  const withRawResponse: CreateAssetInput = {
    ...assetInput("IMAGE"),
    provenance: {
      ...assetInput("IMAGE").provenance,
      response: { status: "KNOWN", value: "raw provider payload" },
    } as unknown as CreateAssetInput["provenance"],
  };

  Object.assign(withUnknownField.metadata, {
    providerToken: "secret",
  });

  for (const candidate of [
    withUrl,
    withUnknownField,
    withBinaryValue,
    withSignedSourceUrl,
    withRawResponse,
  ]) {
    assert.throws(
      () => createAsset(candidate),
      (error: unknown) =>
        error instanceof DomainError && error.code === "ASSET_INVALID",
    );
  }
});

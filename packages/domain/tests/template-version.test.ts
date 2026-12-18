import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import {
  assertTemplateVersionIsPublished,
  createTemplateVersionV1,
  DomainError,
  rehydrateTemplateVersionV1,
  templateVersionReference,
} from "../src/index.js";
import type { CreateTemplateVersionV1Input } from "../src/index.js";

const createdAt = "2026-08-03T12:00:00.000Z";

function input(): CreateTemplateVersionV1Input {
  return {
    templateVersionId: "template-standard-v1",
    workspaceId: "81000000-0000-4000-8000-000000000001",
    channelProfileId: "81000000-0000-4000-8000-000000000002",
    versionNumber: 1,
    templateVersion: "1.0.0",
    status: "DRAFT",
    canvas: { width: 1920, height: 1080, aspectRatio: "16:9" },
    duration: {
      formatClass: "STANDARD",
      minimumDesiredMs: 510_000,
      targetMs: 555_000,
      maximumDesiredMs: 600_000,
      audioMasterAuthoritative: true,
    },
    maximumConcurrentAssets: 8,
    zones: [
      {
        name: "INTRO",
        layoutId: "layout-intro",
        typographyId: "type-intro",
        minimumDurationMs: 5_000,
        maximumDurationMs: 30_000,
      },
      {
        name: "BODY",
        layoutId: "layout-body",
        typographyId: "type-body",
        minimumDurationMs: 450_000,
        maximumDurationMs: 570_000,
      },
      {
        name: "OUTRO",
        layoutId: "layout-outro",
        typographyId: "type-outro",
        minimumDurationMs: 5_000,
        maximumDurationMs: 30_000,
      },
    ],
    createdAt,
    publishedBy: null,
    publishedAt: null,
  };
}

function domainError(action: () => unknown, code: string): void {
  assert.throws(action, (error: unknown) =>
    error instanceof DomainError && error.code === code,
  );
}

test("creates an immutable provider-neutral 1080p TemplateVersion v1", () => {
  const version = createTemplateVersionV1(input());

  assert.equal(version.schemaVersion, "template-version.v1");
  assert.deepEqual(version.zones.map((zone) => zone.name), [
    "INTRO",
    "BODY",
    "OUTRO",
  ]);
  assert.equal(version.canvas.width, 1920);
  assert.equal(version.canvas.height, 1080);
  assert.equal(version.duration.audioMasterAuthoritative, true);
  assert.ok(Object.isFrozen(version));
  assert.ok(Object.isFrozen(version.zones));
  assert.ok(Object.isFrozen(version.zones[0]));
});

test("derives a stable content hash independently of lifecycle evidence", () => {
  const draft = createTemplateVersionV1(input());
  const published = createTemplateVersionV1({
    ...input(),
    status: "PUBLISHED",
    publishedBy: "human-reviewer",
    publishedAt: "2026-08-03T12:01:00.000Z",
  });

  assert.equal(draft.contentHash, published.contentHash);
  assert.equal(draft.templateVersion, published.templateVersion);
});

test("changes the content hash when versioned rendering content changes", () => {
  const first = createTemplateVersionV1(input());
  const changed = [
    createTemplateVersionV1({ ...input(), templateVersion: "1.0.1", versionNumber: 2 }),
    createTemplateVersionV1({
      ...input(),
      zones: input().zones.map((zone) =>
        zone.name === "BODY" ? { ...zone, layoutId: "layout-body-alt" } : zone,
      ),
    }),
    createTemplateVersionV1({ ...input(), maximumConcurrentAssets: 7 }),
  ];

  for (const version of changed) {
    assert.notEqual(version.contentHash, first.contentHash);
  }
});

test("rejects missing required zones, non-1080p canvas, and unbounded temporal constraints", () => {
  domainError(
    () => createTemplateVersionV1({ ...input(), zones: input().zones.slice(0, 2) }),
    "TEMPLATE_VERSION_INVALID",
  );
  domainError(
    () => createTemplateVersionV1({
      ...input(),
      canvas: { width: 1280, height: 720, aspectRatio: "16:9" },
    } as unknown as CreateTemplateVersionV1Input),
    "TEMPLATE_VERSION_INVALID",
  );
  domainError(
    () => createTemplateVersionV1({
      ...input(),
      zones: input().zones.map((zone) =>
        zone.name === "BODY"
          ? { ...zone, minimumDurationMs: 570_001, maximumDurationMs: 570_000 }
          : zone,
      ),
    }),
    "TEMPLATE_VERSION_INVALID",
  );
});

test("requires zone bounds that cover every authorized STANDARD Audio Master duration", () => {
  const invalidRanges = [
    { minimumDurationMs: 580_000, maximumDurationMs: 600_000 },
    { minimumDurationMs: 490_000, maximumDurationMs: 540_000 },
    { minimumDurationMs: 500_000, maximumDurationMs: 589_999 },
  ];

  for (const bodyBounds of invalidRanges) {
    domainError(
      () => createTemplateVersionV1({
        ...input(),
        zones: input().zones.map((zone) =>
          zone.name === "BODY" ? { ...zone, ...bodyBounds } : {
            ...zone,
            minimumDurationMs: 5_000,
            maximumDurationMs: 5_000,
          },
        ),
      }),
      "TEMPLATE_VERSION_INVALID",
    );
  }
});

test("rejects provider commands or external resource fields instead of accepting them as template content", () => {
  const withProviderCommand = {
    ...input(),
    zones: input().zones.map((zone, index) => index === 0
      ? { ...zone, ffmpegCommand: "-loop 1" }
      : zone,
    ),
  };

  domainError(
    () => createTemplateVersionV1(withProviderCommand as CreateTemplateVersionV1Input),
    "TEMPLATE_VERSION_INVALID",
  );
});

test("rejects malformed or foreign properties at every runtime contract level", () => {
  const malformed = [
    null,
    [],
    { ...input(), ffmpegCommand: "-loop 1" },
    { ...input(), canvas: null },
    { ...input(), canvas: [] },
    { ...input(), canvas: { ...input().canvas, provider: "renderer" } },
    { ...input(), duration: null },
    { ...input(), duration: [] },
    { ...input(), duration: { ...input().duration, signedUrl: "https://example.test" } },
    { ...input(), zones: [null, ...input().zones.slice(1)] },
    { ...input(), zones: [[], ...input().zones.slice(1)] },
    {
      ...input(),
      zones: input().zones.map((zone, index) => index === 0
        ? { ...zone, secret: "must-not-be-accepted" }
        : zone,
      ),
    },
  ];

  for (const candidate of malformed) {
    domainError(
      () => createTemplateVersionV1(candidate as CreateTemplateVersionV1Input),
      "TEMPLATE_VERSION_INVALID",
    );
  }
});

test("requires explicit human publication evidence before a TemplateVersion is referenced in production", () => {
  const draft = createTemplateVersionV1(input());
  domainError(
    () => assertTemplateVersionIsPublished(draft),
    "TEMPLATE_VERSION_NOT_PUBLISHED",
  );
  domainError(
    () => templateVersionReference(draft),
    "TEMPLATE_VERSION_NOT_PUBLISHED",
  );
  domainError(
    () => createTemplateVersionV1({ ...input(), status: "PUBLISHED" }),
    "TEMPLATE_VERSION_INVALID",
  );

  const published = createTemplateVersionV1({
    ...input(),
    status: "PUBLISHED",
    publishedBy: "human-reviewer",
    publishedAt: "2026-08-03T12:01:00.000Z",
  });
  assert.deepEqual(templateVersionReference(published), {
    templateVersionId: published.templateVersionId,
    templateVersion: published.templateVersion,
    contentHash: published.contentHash,
  });
});

test("public rehydration preserves exact historical TemplateVersionV1 snapshots", () => {
  const published = createTemplateVersionV1({
    ...input(),
    status: "PUBLISHED",
    publishedBy: "human-reviewer",
    publishedAt: "2026-08-03T12:01:00.000Z",
  });

  const rehydrated = rehydrateTemplateVersionV1(structuredClone(published));
  assert.deepEqual(rehydrated, published);
  assert.ok(Object.isFrozen(rehydrated));
  assert.ok(Object.isFrozen(rehydrated.zones));
});

test("public rehydration rejects forged TemplateVersionV1 values", () => {
  const published = createTemplateVersionV1({
    ...input(),
    status: "PUBLISHED",
    publishedBy: "human-reviewer",
    publishedAt: "2026-08-03T12:01:00.000Z",
  });
  const forged = {
    ...published,
    maximumConcurrentAssets: published.maximumConcurrentAssets - 1,
  };

  domainError(
    () => rehydrateTemplateVersionV1(forged),
    "TEMPLATE_VERSION_INVALID",
  );
});

test("public rehydration rejects non-canonical TemplateVersion zone arrays", () => {
  const published = createTemplateVersionV1({
    ...input(),
    status: "PUBLISHED",
    publishedBy: "human-reviewer",
    publishedAt: "2026-08-03T12:01:00.000Z",
  });
  const sparse = [published.zones[0], , published.zones[2]];
  const withProperty = [...published.zones];
  Object.defineProperty(withProperty, "secret", {
    value: "must-not-be-accepted",
    enumerable: true,
  });

  for (const zones of [sparse, withProperty]) {
    domainError(
      () => rehydrateTemplateVersionV1({ ...published, zones }),
      "TEMPLATE_VERSION_INVALID",
    );
  }
});

function documentaryInput() {
  const standard = input();
  return {
    ...standard,
    duration: {
      formatClass: "DOCUMENTARY_LAUNCH",
      minimumDesiredMs: 480_000,
      targetMs: 600_000,
      maximumDesiredMs: 720_000,
      audioMasterAuthoritative: true,
    } as const,
    zones: standard.zones.map((zone) =>
      zone.name === "BODY" ? { ...zone, maximumDurationMs: 660_000 } : zone,
    ),
  };
}

test("publishes and rehydrates the documentary launch duration without rewriting STANDARD evidence", () => {
  const historical = JSON.parse(readFileSync(
    new URL("../../../docs/evidence/s9-005/template-version.json", import.meta.url), "utf8",
  ));
  const standard = rehydrateTemplateVersionV1(historical);
  assert.deepEqual(standard, historical);
  assert.equal(standard.contentHash, "1642b1b30d6025e633fb205457dafd353b111d71fbaae66933bc90d2beb3e47a");

  const launch = documentaryInput();
  const draft = createTemplateVersionV1(launch);
  const published = createTemplateVersionV1({
    ...launch,
    status: "PUBLISHED",
    publishedBy: "human-reviewer",
    publishedAt: "2026-08-03T12:01:00.000Z",
  });
  assert.equal(published.schemaVersion, "template-version.v1");
  assert.deepEqual(published.duration, launch.duration);
  assert.deepEqual(rehydrateTemplateVersionV1(JSON.parse(JSON.stringify(published))), published);
  assert.equal(templateVersionReference(published).contentHash, draft.contentHash);
  assert.notEqual(published.contentHash, createTemplateVersionV1({
    ...launch,
    duration: { ...launch.duration, targetMs: 599_000 },
  }).contentHash);
  domainError(() => rehydrateTemplateVersionV1({
    ...published,
    duration: { ...published.duration, targetMs: 599_000 },
  }), "TEMPLATE_VERSION_INVALID");
});

test("enforces the documentary endpoints, a strictly interior integer target, and complete zone coverage", () => {
  const launch = documentaryInput();
  for (const change of [
    { minimumDesiredMs: 479_999 },
    { minimumDesiredMs: 480_001 },
    { maximumDesiredMs: 719_999 },
    { maximumDesiredMs: 720_001 },
    { targetMs: 480_000 },
    { targetMs: 720_000 },
    { targetMs: 600_000.1 },
    { audioMasterAuthoritative: false },
    { formatClass: "STANDARD" },
  ]) {
    domainError(() => createTemplateVersionV1({
      ...launch,
      duration: { ...launch.duration, ...change },
    } as unknown as CreateTemplateVersionV1Input), "TEMPLATE_VERSION_INVALID");
  }

  for (const change of [
    { minimumDurationMs: 470_001 },
    { maximumDurationMs: 659_999 },
  ]) {
    domainError(() => createTemplateVersionV1({
      ...launch,
      zones: launch.zones.map((zone) =>
        zone.name === "BODY" ? { ...zone, ...change } : zone,
      ),
    }), "TEMPLATE_VERSION_INVALID");
  }
  assert.equal(createTemplateVersionV1({
    ...launch,
    zones: launch.zones.map((zone) =>
      zone.name === "BODY" ? { ...zone, minimumDurationMs: 470_000 } : zone,
    ),
  }).duration.minimumDesiredMs, 480_000);
});

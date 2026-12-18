import assert from "node:assert/strict";
import test from "node:test";

import {
  DomainError,
  createTemplateVersionAuthorityDraftV1,
  createTemplateVersionV1,
  publishTemplateVersionAuthorityV1,
  rehydrateTemplateVersionAuthorityV1,
  requirePublishedTemplateVersionAuthorityV1,
  retireTemplateVersionAuthorityV1,
  type CreateTemplateVersionV1Input,
  type TemplateVersionAuthorityV1,
} from "../src/index.js";

const templateVersionId = "12000000-0000-4000-8000-000000000001";
const workspaceId = "12000000-0000-4000-8000-000000000002";
const channelProfileId = "12000000-0000-4000-8000-000000000003";
const createdAt = "2026-08-19T08:00:00.000Z";
const publishedAt = "2026-08-19T09:00:00.000Z";

function templateInput(): CreateTemplateVersionV1Input {
  return {
    templateVersionId,
    workspaceId,
    channelProfileId,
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

function draft(): TemplateVersionAuthorityV1 {
  return createTemplateVersionAuthorityDraftV1({
    content: createTemplateVersionV1(templateInput()),
    createdBy: "template-owner",
  });
}

function published(): TemplateVersionAuthorityV1 {
  return publishTemplateVersionAuthorityV1(draft(), {
    publishedAt,
    publishedBy: "human-reviewer",
  });
}

function assertDomainError(action: () => unknown, code: string): void {
  assert.throws(
    action,
    (error: unknown) => error instanceof DomainError && error.code === code,
  );
}

test("adds D1 authority metadata without changing TemplateVersionV1 content", () => {
  const content = createTemplateVersionV1(templateInput());
  const authority = createTemplateVersionAuthorityDraftV1({
    content,
    createdBy: "template-owner",
  });

  assert.equal(authority.schemaVersion, "template-version-authority.v1");
  assert.equal(authority.templateVersionId, content.templateVersionId);
  assert.equal(authority.workspaceId, content.workspaceId);
  assert.equal(authority.channelProfileId, content.channelProfileId);
  assert.equal(authority.versionNumber, content.versionNumber);
  assert.equal(authority.createdAt, content.createdAt);
  assert.equal(authority.createdBy, "template-owner");
  assert.equal(authority.contentHash, content.contentHash);
  assert.deepEqual(authority.content, content);
  assert.ok(Object.isFrozen(authority));
  assert.ok(Object.isFrozen(authority.content));
});

test("publication is coherent and preserves the canonical authority hash", () => {
  const initial = draft();
  assertDomainError(
    () => requirePublishedTemplateVersionAuthorityV1(initial),
    "TEMPLATE_VERSION_AUTHORITY_NOT_PUBLISHED",
  );

  const version = publishTemplateVersionAuthorityV1(initial, {
    publishedAt,
    publishedBy: "human-reviewer",
  });
  assert.equal(version.status, "PUBLISHED");
  assert.equal(version.content.status, "PUBLISHED");
  assert.equal(version.contentHash, initial.contentHash);
  assert.equal(version.content.contentHash, initial.content.contentHash);
  assert.equal(version.publishedAt, version.content.publishedAt);
  assert.equal(version.publishedBy, version.content.publishedBy);
  assert.deepEqual(
    requirePublishedTemplateVersionAuthorityV1(structuredClone(version)),
    version,
  );

  assertDomainError(
    () => publishTemplateVersionAuthorityV1(version, {
      publishedAt: "2026-08-19T10:00:00.000Z",
      publishedBy: "another-reviewer",
    }),
    "TEMPLATE_VERSION_AUTHORITY_INVALID",
  );
});

test("published authority is deeply immutable", () => {
  const version = published();
  assert.throws(() => {
    (version as { status: string }).status = "DRAFT";
  }, TypeError);
  assert.throws(() => {
    (
      version.content.zones as unknown as Array<{ layoutId: string }>
    )[0]!.layoutId = "changed";
  }, TypeError);
});

test("retirement preserves captured production identity for history but is not publishable", () => {
  const version = published();
  const captured = Object.freeze({
    templateVersionId: version.templateVersionId,
    workspaceId: version.workspaceId,
    channelProfileId: version.channelProfileId,
    versionNumber: version.versionNumber,
    contentHash: version.contentHash,
  });

  const retired = retireTemplateVersionAuthorityV1(version);
  assert.equal(retired.status, "RETIRED");
  assert.equal(retired.content.status, "RETIRED");
  assert.deepEqual(
    {
      templateVersionId: retired.templateVersionId,
      workspaceId: retired.workspaceId,
      channelProfileId: retired.channelProfileId,
      versionNumber: retired.versionNumber,
      contentHash: retired.contentHash,
    },
    captured,
  );
  assert.equal(retired.content.contentHash, version.content.contentHash);
  assert.equal(retired.publishedAt, version.publishedAt);
  const historical = rehydrateTemplateVersionAuthorityV1(
    structuredClone(retired),
  );
  assert.deepEqual(historical, retired);
  assertDomainError(
    () => requirePublishedTemplateVersionAuthorityV1(historical),
    "TEMPLATE_VERSION_AUTHORITY_NOT_PUBLISHED",
  );
});

test("strict rehydration rejects hash, nested content, metadata, and shape tampering", () => {
  const version = published();
  assert.deepEqual(
    rehydrateTemplateVersionAuthorityV1(structuredClone(version)),
    version,
  );

  const attacks = [
    (candidate: Record<string, unknown>) => {
      candidate.contentHash = "0".repeat(64);
    },
    (candidate: Record<string, unknown>) => {
      candidate.contentHash = undefined;
    },
    (candidate: Record<string, unknown>) => {
      candidate.workspaceId = "12000000-0000-4000-8000-000000000009";
    },
    (candidate: Record<string, unknown>) => {
      (candidate.content as Record<string, unknown>).maximumConcurrentAssets = 7;
    },
    (candidate: Record<string, unknown>) => {
      candidate.secret = "must-not-be-accepted";
    },
  ];

  for (const attack of attacks) {
    const candidate = structuredClone(version) as unknown as Record<string, unknown>;
    attack(candidate);
    assertDomainError(
      () => rehydrateTemplateVersionAuthorityV1(candidate),
      "TEMPLATE_VERSION_AUTHORITY_INVALID",
    );
  }
});

test("fails closed for legacy non-UUID TemplateVersion identities", () => {
  const content = createTemplateVersionV1({
    ...templateInput(),
    templateVersionId: "legacy-template-v1",
  });
  assertDomainError(
    () => createTemplateVersionAuthorityDraftV1({
      content,
      createdBy: "template-owner",
    }),
    "TEMPLATE_VERSION_AUTHORITY_INVALID",
  );
});

test("changing normative TemplateVersion content changes the authority hash", () => {
  const first = draft();
  const second = createTemplateVersionAuthorityDraftV1({
    content: createTemplateVersionV1({
      ...templateInput(),
      maximumConcurrentAssets: 7,
    }),
    createdBy: "template-owner",
  });
  assert.notEqual(second.contentHash, first.contentHash);
});

test("publishes and retires a documentary authority without changing its duration or hash", () => {
  const standard = templateInput();
  const content = createTemplateVersionV1({
    ...standard,
    duration: {
      formatClass: "DOCUMENTARY_LAUNCH",
      minimumDesiredMs: 480_000,
      targetMs: 600_000,
      maximumDesiredMs: 720_000,
      audioMasterAuthoritative: true,
    },
    zones: standard.zones.map((zone) =>
      zone.name === "BODY" ? { ...zone, maximumDurationMs: 660_000 } : zone,
    ),
  });
  const documentary = createTemplateVersionAuthorityDraftV1({ content, createdBy: "template-owner" });
  const publication = publishTemplateVersionAuthorityV1(documentary, { publishedAt, publishedBy: "human-reviewer" });
  const retirement = retireTemplateVersionAuthorityV1(publication);
  assert.deepEqual(requirePublishedTemplateVersionAuthorityV1(JSON.parse(JSON.stringify(publication))), publication);
  assert.deepEqual(retirement.content.duration, documentary.content.duration);
  assert.equal(publication.contentHash, content.contentHash);
  assert.equal(retirement.contentHash, content.contentHash);
});

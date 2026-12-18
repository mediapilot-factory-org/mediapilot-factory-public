import assert from "node:assert/strict";
import test from "node:test";

import {
  DomainError,
  createStrategyVersionDraftV1,
  publishStrategyVersionV1,
  rehydrateStrategyVersionV1,
  requirePublishedStrategyVersionV1,
  retireStrategyVersionV1,
  type CreateStrategyVersionDraftV1Input,
  type StrategyContentV1,
  type StrategyVersionV1,
} from "../src/index.js";

const strategyVersionId = "11000000-0000-4000-8000-000000000001";
const workspaceId = "11000000-0000-4000-8000-000000000002";
const channelProfileId = "11000000-0000-4000-8000-000000000003";
const createdAt = "2026-08-19T08:00:00.000Z";
const publishedAt = "2026-08-19T09:00:00.000Z";

function content(): StrategyContentV1 {
  return {
    editorialLanguage: "fr-FR",
    targetAudience: "Adultes francophones qui veulent comprendre la technologie sans jargon.",
    editorialPromise: "Expliquer un sujet complexe avec des faits sourcés et une conclusion utile.",
    contentPillars: [
      "Intelligence artificielle appliquée",
      "Économie des créateurs",
      "Sécurité numérique",
    ],
    editorialStyle: "Clair, précis, calme et accessible, sans dramatisation artificielle.",
    editorialConstraints: [
      "Distinguer explicitement les faits des hypothèses.",
      "Éviter les titres trompeurs et les promesses absolues.",
    ],
  };
}

function draftInput(): CreateStrategyVersionDraftV1Input {
  return {
    strategyVersionId,
    workspaceId,
    channelProfileId,
    versionNumber: 1,
    content: content(),
    createdAt,
    createdBy: "editorial-owner",
  };
}

function published(): StrategyVersionV1 {
  return publishStrategyVersionV1(createStrategyVersionDraftV1(draftInput()), {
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

test("creates a minimal immutable editorial StrategyVersion draft", () => {
  const version = createStrategyVersionDraftV1(draftInput());

  assert.equal(version.schemaVersion, "strategy-version.v1");
  assert.equal(version.status, "DRAFT");
  assert.match(version.contentHash, /^[0-9a-f]{64}$/u);
  assert.deepEqual(Object.keys(version.content), [
    "editorialLanguage",
    "targetAudience",
    "editorialPromise",
    "contentPillars",
    "editorialStyle",
    "editorialConstraints",
  ]);
  assert.ok(Object.isFrozen(version));
  assert.ok(Object.isFrozen(version.content));
  assert.ok(Object.isFrozen(version.content.contentPillars));
  assert.ok(Object.isFrozen(version.content.editorialConstraints));
});

test("canonicalization and contentHash are deterministic across object key order", () => {
  const first = createStrategyVersionDraftV1(draftInput());
  const reversedContent = Object.fromEntries(
    Object.entries(content()).reverse(),
  ) as unknown as StrategyContentV1;
  const second = createStrategyVersionDraftV1({
    ...draftInput(),
    content: reversedContent,
  });

  assert.equal(
    first.contentHash,
    "869f4ea8ded635d3f3524406afb835eb365a8f6989cad1a0f302ba989171d05a",
  );
  assert.equal(second.contentHash, first.contentHash);
  assert.deepEqual(second, first);
});

test("contentHash covers exactly every normative editorial field", () => {
  const base = createStrategyVersionDraftV1(draftInput());
  const variants = [
    createStrategyVersionDraftV1({
      ...draftInput(),
      content: { ...content(), editorialLanguage: "en-US" },
    }),
    createStrategyVersionDraftV1({
      ...draftInput(),
      content: { ...content(), targetAudience: "Responsables éditoriaux." },
    }),
    createStrategyVersionDraftV1({
      ...draftInput(),
      content: { ...content(), editorialPromise: "Une autre promesse éditoriale." },
    }),
    createStrategyVersionDraftV1({
      ...draftInput(),
      content: { ...content(), contentPillars: ["Science"] },
    }),
    createStrategyVersionDraftV1({
      ...draftInput(),
      content: { ...content(), editorialStyle: "Documentaire et analytique." },
    }),
    createStrategyVersionDraftV1({
      ...draftInput(),
      content: { ...content(), editorialConstraints: [] },
    }),
  ];

  for (const variant of variants) {
    assert.notEqual(variant.contentHash, base.contentHash);
  }
});

test("identity, scope, version, and lifecycle metadata do not change contentHash", () => {
  const base = createStrategyVersionDraftV1(draftInput());
  const metadataVariants = [
    createStrategyVersionDraftV1({
      ...draftInput(),
      strategyVersionId: "11000000-0000-4000-8000-000000000004",
    }),
    createStrategyVersionDraftV1({
      ...draftInput(),
      workspaceId: "11000000-0000-4000-8000-000000000005",
    }),
    createStrategyVersionDraftV1({
      ...draftInput(),
      channelProfileId: "11000000-0000-4000-8000-000000000006",
    }),
    createStrategyVersionDraftV1({ ...draftInput(), versionNumber: 2 }),
    createStrategyVersionDraftV1({
      ...draftInput(),
      createdAt: "2026-08-19T08:30:00.000Z",
      createdBy: "another-editorial-owner",
    }),
  ];

  for (const variant of metadataVariants) {
    assert.equal(variant.contentHash, base.contentHash);
  }
  assert.equal(published().contentHash, base.contentHash);
});

test("publishes only a DRAFT with complete human evidence and keeps its hash", () => {
  const draft = createStrategyVersionDraftV1(draftInput());
  assertDomainError(
    () => requirePublishedStrategyVersionV1(draft),
    "STRATEGY_VERSION_NOT_PUBLISHED",
  );

  const version = publishStrategyVersionV1(draft, {
    publishedAt,
    publishedBy: "human-reviewer",
  });
  assert.equal(version.status, "PUBLISHED");
  assert.equal(version.contentHash, draft.contentHash);
  assert.equal(version.publishedBy, "human-reviewer");
  assert.deepEqual(requirePublishedStrategyVersionV1(version), version);

  assertDomainError(
    () => publishStrategyVersionV1(version, {
      publishedAt: "2026-08-19T10:00:00.000Z",
      publishedBy: "another-reviewer",
    }),
    "STRATEGY_VERSION_INVALID",
  );
  assertDomainError(
    () => publishStrategyVersionV1(draft, {
      publishedAt: "2026-08-19T07:59:59.999Z",
      publishedBy: "human-reviewer",
    }),
    "STRATEGY_VERSION_INVALID",
  );
  assertDomainError(
    () => publishStrategyVersionV1(
      createStrategyVersionDraftV1({
        ...draftInput(),
        createdAt: "+010000-01-01T00:00:00.000Z",
      }),
      {
        publishedAt: "9999-12-31T23:59:59.999Z",
        publishedBy: "human-reviewer",
      },
    ),
    "STRATEGY_VERSION_INVALID",
  );
});

test("a published StrategyVersion is deeply immutable", () => {
  const version = published();

  assert.throws(() => {
    (version as { status: string }).status = "DRAFT";
  }, TypeError);
  assert.throws(() => {
    (version.content.contentPillars as string[])[0] = "Altération";
  }, TypeError);
});

test("retirement preserves the published historical identity and remains verifiable", () => {
  const publishedVersion = published();
  const historicalIdentity = {
    strategyVersionId: publishedVersion.strategyVersionId,
    workspaceId: publishedVersion.workspaceId,
    channelProfileId: publishedVersion.channelProfileId,
    versionNumber: publishedVersion.versionNumber,
    contentHash: publishedVersion.contentHash,
  };
  const retired = retireStrategyVersionV1(publishedVersion);

  assert.equal(publishedVersion.status, "PUBLISHED");
  assert.equal(retired.status, "RETIRED");
  assert.deepEqual(
    {
      strategyVersionId: retired.strategyVersionId,
      workspaceId: retired.workspaceId,
      channelProfileId: retired.channelProfileId,
      versionNumber: retired.versionNumber,
      contentHash: retired.contentHash,
    },
    historicalIdentity,
  );
  assert.deepEqual(retired.content, publishedVersion.content);
  assert.equal(retired.publishedAt, publishedVersion.publishedAt);
  assert.equal(retired.publishedBy, publishedVersion.publishedBy);

  const replayed = rehydrateStrategyVersionV1(structuredClone(retired));
  assert.deepEqual(replayed, retired);
  assert.deepEqual(
    {
      strategyVersionId: replayed.strategyVersionId,
      workspaceId: replayed.workspaceId,
      channelProfileId: replayed.channelProfileId,
      versionNumber: replayed.versionNumber,
      contentHash: replayed.contentHash,
    },
    historicalIdentity,
  );
  assert.ok(Object.isFrozen(replayed));
  assertDomainError(
    () => requirePublishedStrategyVersionV1(replayed),
    "STRATEGY_VERSION_NOT_PUBLISHED",
  );
});

test("strict rehydration preserves an exact snapshot and rejects content tampering", () => {
  const version = published();
  assert.deepEqual(rehydrateStrategyVersionV1(structuredClone(version)), version);

  const attacks = [
    (candidate: Record<string, unknown>) => {
      (candidate.content as Record<string, unknown>).editorialPromise = "Promesse falsifiée.";
    },
    (candidate: Record<string, unknown>) => {
      candidate.contentHash = "0".repeat(64);
    },
    (candidate: Record<string, unknown>) => {
      candidate.contentHash = undefined;
    },
    (candidate: Record<string, unknown>) => {
      candidate.schemaVersion = "strategy-version.v2";
    },
  ];

  for (const attack of attacks) {
    const candidate = structuredClone(version) as unknown as Record<string, unknown>;
    attack(candidate);
    assertDomainError(
      () => rehydrateStrategyVersionV1(candidate),
      "STRATEGY_VERSION_INVALID",
    );
  }
});

test("rejects unknown infrastructure and secret-bearing fields at every contract level", () => {
  const candidates = [
    { ...draftInput(), queueName: "editorial" },
    { ...draftInput(), llmProvider: "provider" },
    { ...draftInput(), apiKey: "must-not-enter-the-domain" },
    { ...draftInput(), content: { ...content(), ffmpeg: ["-i", "input"] } },
    { ...draftInput(), content: { ...content(), oauth: { token: "secret" } } },
    { ...draftInput(), content: { ...content(), retry: { attempts: 3 } } },
  ];

  for (const candidate of candidates) {
    assertDomainError(
      () => createStrategyVersionDraftV1(
        candidate as unknown as CreateStrategyVersionDraftV1Input,
      ),
      "STRATEGY_VERSION_INVALID",
    );
  }
});

test("rejects malformed UUIDs, timestamps, empty text, duplicates, and bounds", () => {
  const candidates = [
    { ...draftInput(), strategyVersionId: "strategy-latest" },
    {
      ...draftInput(),
      workspaceId: "11000000-0000-4000-8000-00000000000A",
    },
    { ...draftInput(), versionNumber: 0 },
    { ...draftInput(), createdAt: "2026-08-19" },
    { ...draftInput(), createdBy: "" },
    { ...draftInput(), content: { ...content(), editorialLanguage: "FR-fr" } },
    { ...draftInput(), content: { ...content(), targetAudience: " " } },
    { ...draftInput(), content: { ...content(), contentPillars: [] } },
    {
      ...draftInput(),
      content: { ...content(), contentPillars: ["Science", "Science"] },
    },
    {
      ...draftInput(),
      content: {
        ...content(),
        editorialConstraints: Array.from(
          { length: 25 },
          (_, index) => `Contrainte ${index + 1}`,
        ),
      },
    },
  ];

  for (const candidate of candidates) {
    assertDomainError(
      () => createStrategyVersionDraftV1(
        candidate as CreateStrategyVersionDraftV1Input,
      ),
      "STRATEGY_VERSION_INVALID",
    );
  }
});

test("rejects non-canonical arrays, foreign properties, and accessors", () => {
  const sparse = Array(1) as string[];
  const pathologicalSparse = Array(2 ** 32 - 1) as string[];
  const withArrayProperty = [...content().contentPillars];
  Object.defineProperty(withArrayProperty, "secret", {
    value: "hidden",
    enumerable: true,
  });
  const withAccessor = { ...draftInput() } as Record<string, unknown>;
  Object.defineProperty(withAccessor, "createdBy", {
    enumerable: true,
    get: () => "actor",
  });

  for (const candidate of [
    { ...draftInput(), content: { ...content(), contentPillars: sparse } },
    {
      ...draftInput(),
      content: { ...content(), editorialConstraints: pathologicalSparse },
    },
    { ...draftInput(), content: { ...content(), contentPillars: withArrayProperty } },
    withAccessor,
  ]) {
    assertDomainError(
      () => createStrategyVersionDraftV1(
        candidate as unknown as CreateStrategyVersionDraftV1Input,
      ),
      "STRATEGY_VERSION_INVALID",
    );
  }
});
